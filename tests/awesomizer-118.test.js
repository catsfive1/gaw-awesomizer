// Unit tests — GAW Awesomizer 1.1.8 (job-1257 gaw-118 v2)
// Runs WITHOUT a browser against a given extension folder:
//   node awesomizer-118.test.js <extension-folder>
//
// DOM tests  : getPostAge / getPostExternalUrl / hoursFromRelative / isSiteHost
//              are extracted from the REAL content.js source (balanced-brace
//              slice + vm eval) and driven against a minimal DOM stub.
// Hover tests: classifyPreviewResponse runs from the REAL background.js
//              (whole file vm-executed with a chrome stub).
// Wiring tests: FOXY_FETCH responds kind/contentType; fetchOG + the
//              GM_xmlhttpRequest shim consume them.
//
// Exit code 0 = all pass. Expected-fail list governs the pre-change run
// (T1, T2, T4, C1..C12, W1, W2 must FAIL on 1.1.7; T3, T5 must PASS).

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const extDir = process.argv[2];
if (!extDir) { console.error('usage: node awesomizer-118.test.js <extension-folder>'); process.exit(2); }
const contentSrc = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');
const bgSrc = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');

// ---------------------------------------------------------------------------
// JS-aware brace matcher (skips comments, strings, templates, regex literals)
// so regex braces like /^\d{5,}$/ don't break function extraction.
// ---------------------------------------------------------------------------
function extractFunction(src, name) {
    const sig = 'function ' + name + '(';
    const start = src.indexOf(sig);
    if (start < 0) return null;
    let i = src.indexOf('{', start);
    if (i < 0) return null;
    let depth = 0, state = 'normal';
    for (; i < src.length; i++) {
        const c = src[i], n = src[i + 1];
        if (state === 'normal') {
            if (c === '/' && n === '/') { state = 'line'; i++; continue; }
            if (c === '/' && n === '*') { state = 'block'; i++; continue; }
            if (c === "'" || c === '"' || c === '`') { state = c; continue; }
            if (c === '/') {
                // regex literal iff previous significant char suggests operand position
                let j = i - 1;
                while (j >= 0 && /\s/.test(src[j])) j--;
                const prev = j >= 0 ? src[j] : '(';
                if ('(,=:[!&|?{};+-*%~^'.includes(prev) || j < 0) { state = 'regex'; continue; }
                continue; // division operator
            }
            if (c === '{') depth++;
            if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
        } else if (state === 'line') { if (c === '\n') state = 'normal'; }
        else if (state === 'block') { if (c === '*' && n === '/') { state = 'normal'; i++; } }
        else if (state === 'regex') {
            if (c === '\\') { i++; continue; }
            if (c === '[') state = 'regexclass';
            else if (c === '/') state = 'normal';
            else if (c === '\n') state = 'normal'; // not a regex after all; bail safe
        } else if (state === 'regexclass') {
            if (c === '\\') { i++; continue; }
            if (c === ']') state = 'regex';
        } else { // string states
            if (c === '\\') { i++; continue; }
            if (c === state) state = 'normal';
            else if (state === '`' && c === '$' && n === '{') { state = 'template'; i++; }
            else if (state === 'template' && c === '}') state = '`';
        }
    }
    return null;
}
function extractLineConst(src, name) {
    const m = src.match(new RegExp('^\\s*(?:const |let |var )(' + name + ' = \\{.*\\});\\s*$', 'm'));
    return m ? 'const ' + m[1] : null;
}

// ---------------------------------------------------------------------------
// Minimal DOM stub — supports exactly the selectors the ported helpers use.
// ---------------------------------------------------------------------------
function parseSimple(s) {
    const out = { tag: null, classes: [], attrs: [] };
    const tokens = s.match(/[a-zA-Z][\w-]*|\.[\w-]+|\[[^\]]+\]/g) || [];
    for (const tk of tokens) {
        if (tk[0] === '.') out.classes.push(tk.slice(1));
        else if (tk[0] === '[') {
            const m = tk.match(/^\[([^\]=~^$*|]+)(?:([~|^$*])="([^"]*)")?\]$/);
            if (m) out.attrs.push({ name: m[1].trim(), op: m[2] || null, val: m[3] });
        } else if (!out.tag) out.tag = tk.toLowerCase();
    }
    return out;
}
function simpleMatch(el, simple) {
    if (simple.tag && el.tagName.toLowerCase() !== simple.tag) return false;
    if (simple.classes.length) {
        const cls = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
        for (const c of simple.classes) if (!cls.includes(c)) return false;
    }
    for (const a of simple.attrs) {
        const v = el.getAttribute(a.name);
        if (v === null) return false;
        if (a.op === '=' && v !== a.val) return false;
        if (a.op === '^' && !v.startsWith(a.val)) return false;
        if (a.op === '*' && !v.includes(a.val)) return false;
        if (a.op === '$' && !v.endsWith(a.val)) return false;
    }
    return true;
}
function chainMatch(el, chain, root) {
    if (!simpleMatch(el, chain[chain.length - 1])) return false;
    let need = chain.length - 2;
    let cur = el.parent;
    while (cur && need >= 0) {
        if (simpleMatch(cur, chain[need])) need--;
        if (cur === root) break;
        cur = cur.parent;
    }
    return need < 0;
}
function descendants(root) {
    const out = [];
    (function walk(e) { for (const c of e.children) { out.push(c); walk(c); } })(root);
    return out;
}
function qsel(root, sel) {
    const res = [];
    for (const alt of sel.split(',')) {
        const chain = alt.trim().split(/\s+/).map(parseSimple);
        if (!chain.length) continue;
        for (const d of descendants(root)) if (chainMatch(d, chain, root)) res.push(d);
    }
    return res;
}
function E(tag, attrs = {}, children = [], extras = {}) {
    const el = {
        tagName: (tag || 'div').toUpperCase(),
        attrs: Object.assign({}, attrs), children: [],
        parent: null, dataset: {},
        innerText: extras.innerText !== undefined ? extras.innerText : '',
        textContent: extras.textContent !== undefined ? extras.textContent : '',
        getAttribute(n) { const v = this.attrs[n]; return v === undefined ? null : v; },
        setAttribute(n, v) { this.attrs[n] = String(v); },
        querySelector(sel) { const r = qsel(this, sel); return r.length ? r[0] : null; },
        querySelectorAll(sel) { return qsel(this, sel); },
    };
    for (const c of children) { c.parent = el; el.children.push(c); }
    return el;
}

// ---------------------------------------------------------------------------
// Load content.js pieces (real source) + background.js (whole file).
// ---------------------------------------------------------------------------
const RE_SRC = extractLineConst(contentSrc, 'RE');
const FN_NAMES = ['getPostUUID', 'hoursFromDate', 'hoursFromRelative', 'getPostAge', 'isSiteHost', 'getPostExternalUrl'];
const fnSrc = {};
for (const n of FN_NAMES) fnSrc[n] = extractFunction(contentSrc, n);

const bgSandbox = {
    console, TextDecoder, setTimeout, clearTimeout,
    chrome: { runtime: { onMessage: { addListener() {} } } },
};
let classifyFn = null, bgLoaded = false, bgError = null;
try {
    vm.createContext(bgSandbox);
    vm.runInContext(bgSrc, bgSandbox, { filename: 'background.js' });
    classifyFn = bgSandbox.classifyPreviewResponse;
    bgLoaded = true;
} catch (e) { bgError = e; }

const cSandbox = { STATE: { postLinkCache: new Map() } };
let contentLoaded = false, contentError = null;
try {
    vm.createContext(cSandbox);
    const prelude = [];
    if (RE_SRC) prelude.push(RE_SRC);
    for (const n of FN_NAMES) if (fnSrc[n]) prelude.push(fnSrc[n]);
    vm.runInContext(prelude.join('\n'), cSandbox, { filename: 'content-extract.js' });
    contentLoaded = true;
} catch (e) { contentError = e; }

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------
const results = [];
const EXPECTED_FAIL_PRE = new Set(['T1', 'T2', 'T4', 'T6', 'T7', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'C11', 'C12', 'W1', 'W2', 'W3']);
function t(id, name, fn) {
    let ok = true, detail = '';
    try { fn(); } catch (e) { ok = false; detail = (e && e.message) || String(e); }
    results.push({ id, name, ok, detail });
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

// --- DOM fixtures ---
const tweetPost = E('div', { class: 'post' }, [
    E('div', { class: 'inner' }, [E('div', { class: 'tweet', 'data-tweet': '1234567890' })]),
]);
const agePost = E('div', { class: 'post' }, [
    E('div', { class: 'meta' }, [E('time', { class: 'timeago' }, [], { textContent: '6 hours' })]),
], { innerText: '6 hours' });
const emptyAgePost = E('div', { class: 'post' }, [], { innerText: '' });
const previewParentPost = E('div', { class: 'post' }, [
    E('div', { class: 'preview-parent', href: 'https://example.com/article' }),
]);
const titleLinkPost = E('div', { class: 'post' }, [
    E('div', { class: 'title' }, [E('a', { href: 'https://example.org/old-skin' })]),
]);

t('T1', 'getPostExternalUrl: div.tweet[data-tweet] -> twitter status URL', () => {
    const f = cSandbox.getPostExternalUrl;
    assert(typeof f === 'function', 'getPostExternalUrl not extracted');
    const u = f(tweetPost);
    assert(u === 'https://twitter.com/i/status/1234567890', 'got ' + JSON.stringify(u));
});
t('T2', 'getPostAge: "6 hours" with no "ago" (time.timeago text) -> 6', () => {
    const f = cSandbox.getPostAge;
    assert(typeof f === 'function', 'getPostAge not extracted');
    const a = f(agePost);
    assert(a === 6, 'got ' + JSON.stringify(a));
});
t('T3', 'getPostExternalUrl: leftover .preview-parent[href] still resolves', () => {
    const f = cSandbox.getPostExternalUrl;
    const u = f(previewParentPost);
    assert(u === 'https://example.com/article', 'got ' + JSON.stringify(u));
});
t('T4', 'getPostAge(null) bad-input -> 0, no throw', () => {
    const f = cSandbox.getPostAge;
    assert(typeof f === 'function', 'getPostAge not extracted');
    const a = f(null);
    assert(a === 0, 'got ' + JSON.stringify(a));
});
t('T5', 'getPostAge(empty post) bad-input -> 0, no throw', () => {
    const f = cSandbox.getPostAge;
    const a = f(emptyAgePost);
    assert(a === 0, 'got ' + JSON.stringify(a));
});
t('T6', 'RE.AGE_TEXT accepts " ago"-optional units (hoursFromDate/hoursFromRelative sane)', () => {
    assert(RE_SRC && RE_SRC.includes('AGE_TEXT'), 'RE const not extracted');
    const hf = cSandbox.hoursFromRelative;
    assert(typeof hf === 'function', 'hoursFromRelative missing');
    assert(hf('2 days') === 48, 'days: ' + hf('2 days'));
    assert(hf('just now') === 0, 'just now: ' + hf('just now'));
    const fd = cSandbox.hoursFromDate;
    assert(typeof fd === 'function', 'hoursFromDate missing');
    assert(fd(Date.now() - 3600000) > 0.9 && fd(Date.now() - 3600000) < 1.1, '1h-ago ms -> ~1');
});
t('T7', 'isSiteHost: internal/share hosts true, external false', () => {
    const f = cSandbox.isSiteHost;
    assert(typeof f === 'function', 'isSiteHost missing');
    assert(f('https://patriots.win/p/x') === true, 'patriots');
    assert(f('https://scored.co/p/x') === true, 'scored');
    assert(f('https://twitter.com/share?x') === true, 'twitter/share');
    assert(f('https://nypost.com/2026/x') === false, 'nypost');
    assert(f('https://rumble.com/vabc') === false, 'rumble');
});
t('T8', 'getPostExternalUrl: title <a> old-skin fallback still resolves', () => {
    const f = cSandbox.getPostExternalUrl;
    const u = f(titleLinkPost);
    assert(u === 'https://example.org/old-skin', 'got ' + JSON.stringify(u));
});

// --- classify fixtures (bytes) ---
const u8 = (arr) => new Uint8Array(arr);
const JPEG = u8([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]);
const PNG = u8([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]);
const GZIP = u8([0x1F, 0x8B, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]);
const utf8Enc = (s) => u8(Buffer.from(s, 'utf8'));
const w1252Enc = (s) => u8(Buffer.from(s, 'latin1'));
const metaW1252 = '<html><head><meta charset="windows-1252"></head><body>caf\u00e9 menu</body></html>';
const utf8Html = '<html><head><title>t</title></head><body>caf\u00e9 \u4e2d\u6587</body></html>';
const garbageBytes = (() => { const a = new Uint8Array(1000); for (let i = 0; i < a.length; i += 2) { a[i] = 0xC0; a[i + 1] = 0xAF; } return a; })();
const ctrlBytes = (() => { const a = new Uint8Array(1000); for (let i = 0; i < a.length; i++) a[i] = (i % 2 === 0) ? 0x61 : 0x01; return a; })();

t('C1', 'classify: declared image/jpeg -> kind image, no text', () => {
    assert(bgLoaded, 'background.js failed to load: ' + bgError);
    const r = classifyFn(JPEG, 'image/jpeg');
    assert(r.kind === 'image', 'kind=' + r.kind);
    assert(r.text === undefined, 'binary leaked as text');
});
t('C2', 'classify: JPEG magic, no content-type -> kind image', () => {
    const r = classifyFn(JPEG, '');
    assert(r.kind === 'image', 'kind=' + r.kind);
    assert(r.text === undefined, 'binary leaked as text');
});
t('C3', 'classify: PNG magic, no content-type -> kind image', () => {
    const r = classifyFn(PNG, '');
    assert(r.kind === 'image', 'kind=' + r.kind);
    assert(r.text === undefined, 'binary leaked as text');
});
t('C4', 'classify: application/pdf -> not text', () => {
    const r = classifyFn(u8(Buffer.from('%PDF-1.4 fake')), 'application/pdf');
    assert(r.kind !== 'html' && r.kind !== 'text' && r.kind !== 'json', 'kind=' + r.kind);
    assert(r.text === undefined, 'pdf leaked as text');
});
t('C5', 'classify: application/octet-stream (HTML-looking body) -> binary, no text', () => {
    const r = classifyFn(utf8Enc('<html><body>not really</body></html>'), 'application/octet-stream');
    assert(r.kind === 'binary', 'kind=' + r.kind);
    assert(r.text === undefined, 'octet-stream leaked as text');
});
t('C6', 'classify: text/html utf-8 decodes (é + CJK intact)', () => {
    const r = classifyFn(utf8Enc(utf8Html), 'text/html; charset=utf-8');
    assert(r.kind === 'html', 'kind=' + r.kind);
    assert(r.text === utf8Html, 'text mismatch: ' + JSON.stringify(r.text && r.text.slice(0, 60)));
});
t('C7', 'classify: text/html, meta-sniffed windows-1252 decodes é', () => {
    const r = classifyFn(w1252Enc(metaW1252), 'text/html');
    assert(r.kind === 'html', 'kind=' + r.kind);
    assert(r.text.includes('caf\u00e9'), 'mojibake: ' + JSON.stringify(r.text && r.text.slice(0, 80)));
});
t('C8', 'classify: text/plain with declared windows-1252 decodes é', () => {
    const r = classifyFn(w1252Enc('caf\u00e9 plain'), 'text/plain; charset=windows-1252');
    assert(r.kind === 'text', 'kind=' + r.kind);
    assert(r.text === 'caf\u00e9 plain', 'text: ' + JSON.stringify(r.text));
});
t('C9', 'classify: text/html full of U+FFFD -> garbage, no text', () => {
    const r = classifyFn(garbageBytes, 'text/html');
    assert(r.kind === 'garbage', 'kind=' + r.kind);
    assert(r.text === undefined, 'garbage leaked as text');
});
t('C10', 'classify: text/plain high C0-control ratio -> garbage, no text', () => {
    const r = classifyFn(ctrlBytes, 'text/plain');
    assert(r.kind === 'garbage', 'kind=' + r.kind);
    assert(r.text === undefined, 'garbage leaked as text');
});
t('C11', 'classify: gzip magic, no content-type -> binary, never decoded', () => {
    const r = classifyFn(GZIP, '');
    assert(r.kind === 'binary', 'kind=' + r.kind);
    assert(r.text === undefined, 'gzip leaked as text');
});
t('C12', 'classify: application/json -> kind json WITH text (APIs keep working)', () => {
    const r = classifyFn(utf8Enc('{"posts":[]}'), 'application/json');
    assert(r.kind === 'json', 'kind=' + r.kind);
    assert(r.text === '{"posts":[]}', 'json text missing');
});

// --- wiring assertions ---
t('W1', 'FOXY_FETCH responds with kind + contentType (classify wired in background)', () => {
    assert(bgLoaded, 'background.js failed to load: ' + bgError);
    const calls = (bgSrc.match(/classifyPreviewResponse\s*\(/g) || []).length;
    assert(calls >= 2, 'classifyPreviewResponse defined-but-uncalled or absent (calls=' + calls + ')');
    const handler = bgSrc.slice(bgSrc.indexOf('FOXY_FETCH'));
    assert(/kind\s*:/.test(handler), 'handler response has no kind');
    assert(/contentType\s*:/.test(handler), 'handler response has no contentType');
});
t('W2', 'content.js consumes kind: shim passes it, fetchOG branches on it', () => {
    const shim = extractFunction(contentSrc, 'GM_xmlhttpRequest') || '';
    assert(/response\.kind/.test(shim), 'GM_xmlhttpRequest shim does not forward response.kind');
    const og = extractFunction(contentSrc, 'fetchOG') || '';
    assert(/kind\s*===?\s*['"]image['"]/.test(og), 'fetchOG does not branch on kind image');
    assert(/kind\s*===?\s*['"](?:binary|garbage)['"]/.test(og), 'fetchOG does not reject binary/garbage');
});
t('W3', 'version bumped to 1.1.10 in content.js + manifest.json (1.1.10 version-sync, job-1302)', () => {
    assert(/const VERSION = '1\.1\.10'/.test(contentSrc), 'content.js VERSION not 1.1.10');
    const man = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
    assert(man.version === '1.1.10', 'manifest version=' + man.version);
});

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const pass = results.filter(r => r.ok).length;
const fail = results.length - pass;
const preMode = process.env.PRECHANGE === '1';
let unexpected = 0;
for (const r of results) {
    const expected = preMode && EXPECTED_FAIL_PRE.has(r.id);
    const tag = r.ok ? 'PASS' : 'FAIL';
    const mark = (!r.ok && expected) ? '  [expected-fail pre-change]' : (!r.ok ? '  [UNEXPECTED]' : '');
    if (!r.ok && !expected) unexpected++;
    console.log(`${tag}  ${r.id}  ${r.name}${mark}${r.ok ? '' : '  -- ' + r.detail.slice(0, 200)}`);
}
console.log(`\nSUMMARY: ${pass}/${results.length} pass, ${fail} fail` + (preMode ? ` (pre-change run; expected failures: ${fail - unexpected}, unexpected: ${unexpected})` : ` (unexpected failures: ${unexpected})`));
process.exit(unexpected === 0 ? 0 : 1);
