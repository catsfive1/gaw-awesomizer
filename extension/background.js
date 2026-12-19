// FOXY background service worker — cross-origin fetch relay.
// Replaces Tampermonkey's GM_xmlhttpRequest: MV3 content scripts are still
// subject to page CORS, but a background service worker with host_permissions
// declared in manifest.json is not, so every cross-origin request the content
// script needs (site API calls, fxtwitter, arbitrary linked-article OG scrape,
// media CDN hi-res lookups) is relayed through here instead.

// decodeBody — charset-aware text decoding.
// Response.text() ALWAYS decodes as UTF-8 per the Fetch/Encoding spec, no matter
// what charset the page actually declares. GM_xmlhttpRequest's responseText (what
// this relay replaces) auto-detects charset from the Content-Type header the same
// way a real browser tab renders a page. Any external site using a legacy encoding
// (windows-1252, iso-8859-1, gbk, shift_jis, euc-kr, ...) rendered as mojibake in
// HOVERZOOM link previews until this was fixed - res.text() was silently mojibaking
// every non-UTF-8 page.
function decodeBody(buffer, contentTypeHeader) {
  const declared = (contentTypeHeader || '').match(/charset=([^;]+)/i);
  let charset = declared ? declared[1].trim().toLowerCase() : null;

  if (!charset) {
    // Sniff a <meta charset> / <meta http-equiv="Content-Type" content="...charset=...">
    // from the first chunk of bytes, same as a browser would before it has the real charset.
    const sniff = new TextDecoder('windows-1252').decode(buffer.slice(0, 2048));
    const metaMatch = sniff.match(/<meta[^>]+charset=["']?\s*([\w-]+)/i);
    if (metaMatch) charset = metaMatch[1].trim().toLowerCase();
  }

  if (!charset || charset === 'utf-8' || charset === 'utf8') {
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer);
  } catch {
    // Unknown/unsupported label - fall back to UTF-8 rather than throwing.
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }
}

// ---------------------------------------------------------------------------
// v1.1.8 (t3674u) — hover-preview binary guard.
// FOXY_FETCH used to text-decode EVERY body, so a link preview whose URL is
// actually an image / pdf / gzip blob arrived in the content script as
// replacement chars and random CJK. classifyPreviewResponse now classifies
// the raw bytes FIRST: only text-ish kinds are decoded (real HTML charset
// handling preserved via decodeBody), everything binary is reported by kind
// with no text payload at all.
// ---------------------------------------------------------------------------

// sniffMagicBytes — signature bytes that must never be text-decoded. Returns
// { kind, contentType } or null when the body doesn't match anything known.
function sniffMagicBytes(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const at = (arr, off = 0) => arr.every((v, i) => bytes[off + i] === v);
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return { kind: 'image', contentType: 'image/jpeg' };              // JPEG
  if (at([0x89, 0x50, 0x4E, 0x47])) return { kind: 'image', contentType: 'image/png' };                                              // PNG
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return { kind: 'image', contentType: 'image/gif' };               // GIF8
  if (bytes[0] === 0x1F && bytes[1] === 0x8B) return { kind: 'binary', contentType: 'application/gzip' };                            // gzip
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return { kind: 'binary', contentType: 'application/pdf' }; // %PDF
  if (bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) return { kind: 'binary', contentType: 'application/zip' }; // PK
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && at([0x57, 0x45, 0x42, 0x50], 8)) return { kind: 'image', contentType: 'image/webp' }; // RIFF....WEBP
  if (at([0x1A, 0x45, 0xDF, 0xA3])) return { kind: 'binary', contentType: 'video/webm' };                                            // EBML (webm/mkv)
  if (at([0x66, 0x74, 0x79, 0x70], 4)) return { kind: 'binary', contentType: 'video/mp4' };                                          // ....ftyp
  if (at([0x4F, 0x67, 0x67, 0x53])) return { kind: 'binary', contentType: 'application/ogg' };                                       // OggS
  if (at([0x49, 0x44, 0x33])) return { kind: 'binary', contentType: 'audio/mpeg' };                                                  // ID3
  if (bytes[0] === 0xFF && (bytes[1] === 0xFB || bytes[1] === 0xF3 || bytes[1] === 0xF2)) return { kind: 'binary', contentType: 'audio/mpeg' }; // MPEG audio frame
  if (at([0x00, 0x00, 0x01, 0x00])) return { kind: 'image', contentType: 'image/x-icon' };                                           // ICO
  return null;
}

// isGarbageText — a body CLAIMING to be text but carrying a high ratio of
// U+FFFD replacement chars (bad decode) or C0 control bytes (binary payload)
// is garbage; show "Preview unavailable", never the decoded bytes.
// \t \n \r are normal text whitespace and exempt.
function isGarbageText(text) {
  if (!text) return false;
  const sample = text.length > 8192 ? text.slice(0, 8192) : text;
  const n = sample.length;
  if (!n) return false;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = sample.charCodeAt(i);
    if (c === 0xFFFD || (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D)) bad++;
  }
  return (bad / n) > 0.05;
}

// classifyPreviewResponse(buffer, contentTypeHeader) ->
//   { kind, contentType[, text] }
// kind: 'html' | 'text' | 'json'  — text present (charset-aware decode)
//       'image' | 'binary'        — no text, never decoded
//       'garbage'                 — claimed text, unreadable bytes; no text
function classifyPreviewResponse(buffer, contentTypeHeader) {
  const bytes = new Uint8Array(buffer || 0);
  const ct = String(contentTypeHeader || '');
  const mime = (ct.split(';')[0] || '').trim().toLowerCase();

  // Declared non-text types: report by kind, decode nothing.
  if (/^image\//.test(mime)) return { kind: 'image', contentType: mime };
  if (/^(video|audio)\//.test(mime)) return { kind: 'binary', contentType: mime };
  // octet-stream / missing type: sniff magic FIRST so a PNG served as
  // application/octet-stream is still an image, not a generic binary blob.
  if (!mime || mime === 'application/octet-stream') {
    const sniffedUnknown = sniffMagicBytes(bytes);
    if (sniffedUnknown) return sniffedUnknown;
  }
  if (/^(?:application\/(?:pdf|octet-stream|zip|x-zip-compressed|gzip|x-gzip|x-tar|tar|wasm|x-msdownload|x-shockwave-flash|x-7z-compressed|x-rar-compressed|rar|x-compress|compress|msword|vnd\.ms-[\w.]+|vnd\.openxmlformats-officedocument\.[\w.]+))/.test(mime)) return { kind: 'binary', contentType: mime };

  // Text-ish allowlist (or no/unknown type: try the magic bytes first).
  let kind = null;
  if (!mime || !/^(?:text\/|application\/(?:json|[\w.+-]+\+json|[\w.+-]+\+xml|xml|xhtml\+xml|javascript|ecmascript|x-javascript|rss\+xml|atom\+xml))/.test(mime)) {
    const sniffed = sniffMagicBytes(bytes);
    if (sniffed) return sniffed;
    kind = null; // decide from the decoded shape below
  } else if (/json|javascript|ecmascript/.test(mime)) {
    kind = 'json';
  } else if (/html|xml/.test(mime)) {
    kind = 'html';
  } else {
    kind = 'text'; // text/* (text/plain, text/css, ...)
  }

  // bytes.buffer: normalized ArrayBuffer view (empty for null/undefined body)
  // so decodeBody never sees a null buffer on bad input.
  const text = decodeBody(bytes.buffer, ct);
  if (isGarbageText(text)) return { kind: 'garbage', contentType: mime };
  if (!kind) {
    // No content-type and no magic match: shape-sniff the decoded text.
    const head = text.slice(0, 512).trimStart().toLowerCase();
    kind = (head.startsWith('<!doctype html') || head.startsWith('<html')) ? 'html' : 'text';
  }
  return { kind, contentType: mime, text };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'FOXY_FETCH') return false;

  const { url, method, headers, timeout } = msg;
  const reply = (payload) => { try { sendResponse(payload); } catch {} };
  if (!url || typeof url !== 'string') {
    reply({ ok: false, error: 'network' });
    return false;
  }
  const controller = new AbortController();
  const ms = Number(timeout) > 0 ? Number(timeout) : 12000;
  const timer = setTimeout(() => controller.abort(), ms);

  fetch(url, { method: method || 'GET', headers: headers || undefined, signal: controller.signal })
    .then(async (res) => {
      // Keep the abort timer armed until the BODY is fully read. Clearing it
      // after headers let a hung arrayBuffer() stall hover-preview forever.
      const buffer = await res.arrayBuffer();
      clearTimeout(timer);
      const ct = res.headers.get('content-type');
      const cls = classifyPreviewResponse(buffer, ct);
      const payload = { ok: res.status >= 200 && res.status < 400, status: res.status, kind: cls.kind, contentType: cls.contentType || ct || '' };
      if (cls.text !== undefined) payload.text = cls.text;
      reply(payload);
    })
    .catch((err) => {
      clearTimeout(timer);
      const isAbort = err && err.name === 'AbortError';
      reply({ ok: false, error: isAbort ? 'timeout' : 'network' });
    });

  return true; // keep the message channel open for the async sendResponse
});
