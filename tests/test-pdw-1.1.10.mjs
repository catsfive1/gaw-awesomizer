// Unit tests — GAW Awesomizer 1.1.10 (job-1302 / #1302: make it actually run
// on PDW patriots.win, including www).
// Runs WITHOUT a browser against a given extension folder:
//   node tests/test-pdw-1.1.10.mjs <extension-folder>
//
// RED-first contract: every test in EXPECTED_FAIL_RED must FAIL on the
// 7183ece parent — by ASSERTION, never by a syntax/import error. The other
// tests (FX*/G1/P2/M1c/P1b/F2) are non-regression guards proving the current
// PDW fixture already feeds the feed scanner + hover-zoom (the selector audit
// found nothing dead on the 2026-12-01 desktop DOM — see
// tests/fixtures/pdw-census-2026-12-01.json), and must PASS on 7183ece too.
//
//   RED=1 node tests/test-pdw-1.1.10.mjs <extension-folder>
//     pre-change mode: expected failures are marked, anything else failing
//     (or an expected test unexpectedly passing) is an error.
//
// Covers (contract tests 1-3):
//   M1a/M1b  manifest matches cover apex + www of both hosts (RED on parent)
//   M1c      an unrelated host is NOT covered by any match pattern
//   P1a      popup SITE_RE accepts www/apex of both hosts (RED on parent)
//   P1b      SITE_RE rejects unrelated hosts incl. a suffix-spoof host
//   P2       popup keeps the /u/ profile-path exclusion
//   F1       a FOREIGN data-pe-engine claim ("Patriots Eternal") must NOT
//            stop Awesomizer from starting on www.patriots.win (RED on parent)
//   F2       a SECOND Awesomizer inject still stands down (exactly one engine)
//   FX1      on the saved current-PDW fixture the feed scanner counts >0
//            posts and the status bar renders live counts (audit lock)
//   FX2a     hover-zoom on a twitter-post thumbnail resolves a TWEET target
//   FX2b     hover-zoom on an image-post thumbnail resolves an IMG hi-res
//   G1       a GAW synthetic feed still scans >0 posts, bar shows [GAW]
//   V1       version is 1.1.10 in manifest.json + content.js (RED on parent)
//
// Exit code 0 = all pass (post-change) / all expected results (RED mode).
//
// Fixture provenance: ONE public read of https://patriots.win/ on 2026-12-01
// (playwright render — curl only gets the 1.9 KB SPA shell), saved verbatim
// by tests/fixtures/fetch-pdw-live.mjs. 28 cards, census alongside.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const extDir = process.argv[2];
if (!extDir) { console.error('usage: node test-pdw-1.1.10.mjs <extension-folder>'); process.exit(2); }
const RED = !!process.env.RED;
const contentSrc = readFileSync(join(extDir, 'content.js'), 'utf8');
const popupSrc = readFileSync(join(extDir, 'popup.js'), 'utf8');
const manifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
const fixtureHtml = readFileSync(new URL('./fixtures/pdw-feed-2026-12-01.html', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Selector engine (subset: tag, .class, #id, [attr], [attr=^$*"val"], :not(.x),
// descendant chains, comma lists) — same subset as the 118/119/R2 suites.
// ---------------------------------------------------------------------------
function parseSimple(s) {
    const out = { tag: null, id: null, classes: [], notClasses: [], attrs: [] };
    const tokens = s.match(/[a-zA-Z][\w-]*|\.[\w-]+|#[\w-]+|\[[^\]]+\]|:not\([^)]+\)/g) || [];
    for (const tk of tokens) {
        if (tk[0] === '.') out.classes.push(tk.slice(1));
        else if (tk[0] === '#') out.id = tk.slice(1);
        else if (tk.startsWith(':not(')) {
            for (const c of (tk.slice(5, -1).match(/\.[\w-]+/g) || [])) out.notClasses.push(c.slice(1));
        } else if (tk[0] === '[') {
            const m = tk.match(/^\[([^\]=~^$*|]+?)(?:([~|^$*])=["']([^"']*)["'])?\]$/);
            if (m) out.attrs.push({ name: m[1].trim(), op: m[2] || null, val: m[3] });
        } else if (!out.tag) out.tag = tk.toLowerCase();
    }
    return out;
}
function clsList(el) { return (el.attrs['class'] || '').split(/\s+/).filter(Boolean); }
function elMatchesSimple(el, simple) {
    if (simple.tag && el.tagName.toLowerCase() !== simple.tag) return false;
    if (simple.id && el.getAttribute('id') !== simple.id) return false;
    if (simple.classes.length) { const c = clsList(el); for (const k of simple.classes) if (!c.includes(k)) return false; }
    if (simple.notClasses.length) { const c = clsList(el); for (const k of simple.notClasses) if (c.includes(k)) return false; }
    for (const a of simple.attrs) {
        const v = el.getAttribute(a.name);
        if (v === null || v === undefined) return false;
        if (a.op === '=' && v !== a.val) return false;
        if (a.op === '^' && !v.startsWith(a.val)) return false;
        if (a.op === '$' && !v.endsWith(a.val)) return false;
        if (a.op === '*' && !v.includes(a.val)) return false;
    }
    return true;
}
function matchChain(el, chain) {
    if (!elMatchesSimple(el, chain[chain.length - 1])) return false;
    let need = chain.length - 2, cur = el.parent;
    while (cur && need >= 0) { if (elMatchesSimple(cur, chain[need])) need--; cur = cur.parent; }
    return need < 0;
}
function selectorMatches(el, sel) {
    for (const alt of sel.split(',')) {
        const chain = alt.trim().split(/\s+/).map(parseSimple);
        if (chain.length && chain[0] && matchChain(el, chain)) return true;
    }
    return false;
}
function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function camelToDash(k) { return k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()); }

// ---------------------------------------------------------------------------
// Elements (same shape as the 119-R2 harness)
// ---------------------------------------------------------------------------
function makeElement(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(),
        parent: null, children: [], attrs: {}, __listeners: {}, __hover: false,
        __inner: '', __innerSet: false, __text: '', __rect: null, width: 0, height: 0,
        style: {},
        get id() { return this.attrs['id'] || ''; },
        set id(v) { this.attrs['id'] = String(v); },
        get className() { return this.attrs['class'] || ''; },
        set className(v) { this.attrs['class'] = String(v); },
        get innerText() { return this.__text; },
        set innerText(v) { this.__text = String(v); },
        get textContent() { return this.__text; },
        set textContent(v) { this.__text = String(v); if (this.__innerSet === false) { this.__inner = escapeHtml(v); } },
        get innerHTML() { return this.__inner; },
        set innerHTML(v) {
            this.__inner = String(v); this.__innerSet = true;
            this.__innerKids = parseHTML(String(v));
            if (this.__harness) fireMutation(this.__harness, this, null);
        },
        getBoundingClientRect() { return this.__rect || { left: 100, top: 100, right: 400, bottom: 300, width: 300, height: 200 }; },
        get offsetWidth() { return 400; },
        get offsetHeight() { return 300; },
        get parentElement() { return this.parent; },
        get dataset() {
            if (!this.__dataset) {
                const self = this;
                this.__dataset = new Proxy({}, {
                    get(_, k) { return self.attrs['data-' + camelToDash(k)]; },
                    set(_, k, v) { self.attrs['data-' + camelToDash(k)] = String(v); return true; },
                    deleteProperty(_, k) { delete self.attrs['data-' + camelToDash(k)]; return true; },
                    has(_, k) { return ('data-' + camelToDash(k)) in self.attrs; },
                });
            }
            return this.__dataset;
        },
        get classList() {
            if (!this.__classList) {
                const self = this;
                this.__classList = {
                    add(...cs) { const s = new Set(clsList(self)); cs.forEach(c => s.add(c)); self.attrs['class'] = [...s].join(' '); },
                    remove(...cs) { const s = new Set(clsList(self)); cs.forEach(c => s.delete(c)); self.attrs['class'] = [...s].join(' '); },
                    contains(c) { return clsList(self).includes(c); },
                    toggle(c, force) { const s = new Set(clsList(self)); const want = force === undefined ? !s.has(c) : !!force; if (want) s.add(c); else s.delete(c); self.attrs['class'] = [...s].join(' '); return want; },
                };
            }
            return this.__classList;
        },
        get isConnected() {
            let cur = this;
            while (cur.parent) cur = cur.parent;
            return !!(cur.__isDocRoot);
        },
        getAttribute(n) { const v = this.attrs[n]; return v === undefined ? null : v; },
        setAttribute(n, v) { this.attrs[n] = String(v); },
        removeAttribute(n) { delete this.attrs[n]; },
        addEventListener(type, fn) { (this.__listeners[type] = this.__listeners[type] || []).push(fn); },
        removeEventListener(type, fn) { const a = this.__listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
        dispatch(type, ev) { for (const fn of [...(this.__listeners[type] || [])]) fn(Object.assign({ type, target: this }, ev)); },
        contains(node) {
            if (!node) return false;
            let cur = node;
            while (cur) { if (cur === this) return true; cur = cur.parent; }
            return false;
        },
        closest(sel) {
            let cur = this;
            while (cur) { if (selectorMatches(cur, sel)) return cur; cur = cur.parent; }
            return null;
        },
        matches(sel) {
            if (sel === ':hover') return this.__hover;
            for (const alt of sel.split(',')) { const s = parseSimple(alt.trim()); if (s && elMatchesSimple(this, s)) return true; }
            return false;
        },
        appendChild(c) { c.parent = this; this.children.push(c); if (this.__harness) fireMutation(this.__harness, this, c); return c; },
        removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parent = null; if (this.__harness) fireMutation(this.__harness, this, null); return c; },
        prepend(c) { c.parent = this; this.children.unshift(c); if (this.__harness) fireMutation(this.__harness, this, c); },
        remove() { if (this.parent) this.parent.removeChild(this); },
        querySelector(sel) { const r = this.querySelectorAll(sel); return r.length ? r[0] : null; },
        querySelectorAll(sel) {
            const out = [];
            (function walk(e) {
                for (const k of (e.__innerKids || [])) { if (selectorMatches(k, sel)) out.push(k); walk(k); }
                for (const c of e.children) { if (selectorMatches(c, sel)) out.push(c); walk(c); }
            })(this);
            return out;
        },
        blur() {}, focus() {},
        play() { this.paused = false; return Promise.resolve(); },
        pause() { this.paused = true; },
        scrollIntoView() {},
        click() {},
    };
    if (el.tagName === 'VIDEO') el.paused = true;
    return el;
}

// ---------------------------------------------------------------------------
// Recursive HTML parser — the real PDW fixture is deeply nested (post-item >
// post > preview-parent > thumb > img), so the flat innerHTML-kids subset the
// older suites used is not enough here. Tokenizes tags (quote-aware), keeps a
// stack, honours void + self-closing tags, drops script/style bodies, decodes
// basic entities, then aggregates descendant text into each element's
// textContent/innerText (the real DOM does this; the stub must too, or
// getPostAge's byline fallback sees nothing).
// ---------------------------------------------------------------------------
const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr']);
function decodeEntities(s) {
    return String(s).replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }[e]));
}
function parseAttrs(attrText) {
    const attrs = {};
    const re = /([\w-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|[^\s"'>]+))?/g;
    let m;
    while ((m = re.exec(attrText))) attrs[m[1]] = decodeEntities(m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '');
    return attrs;
}
function parseHTML(html) {
    const roots = [];
    const stack = [];
    const tagRe = /<\/?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
    let last = 0, m;
    const pushText = (txt) => {
        const t = decodeEntities(txt).replace(/\s+/g, ' ');
        if (t.trim() && stack.length) stack[stack.length - 1].__textParts.push(t);
    };
    while ((m = tagRe.exec(html))) {
        if (m.index > last) pushText(html.slice(last, m.index));
        last = tagRe.lastIndex;
        const [full, name, attrText] = m;
        const lower = name.toLowerCase();
        if (full.startsWith('</')) {
            // close: pop until the matching open (tolerant of implicit closes)
            for (let i = stack.length - 1; i >= 0; i--) {
                if (stack[i].tagName.toLowerCase() === lower) { stack.length = i; break; }
            }
            continue;
        }
        const el = makeElement(name);
        Object.assign(el.attrs, parseAttrs(attrText));
        el.__textParts = [];
        if (lower === 'img') { el.width = 100; el.height = 100; } // rendered thumb stand-in (real thumbs lay out ≥40px; the stub has no layout)
        if (stack.length) stack[stack.length - 1].children.push(el), el.parent = stack[stack.length - 1];
        else roots.push(el);
        const selfClosed = /\/\s*$/.test(attrText);
        if (!selfClosed && !VOID_TAGS.has(lower) && lower !== 'script' && lower !== 'style') stack.push(el);
        else if (lower === 'script' || lower === 'style') {
            // consume raw body up to the matching close tag
            const closeRe = new RegExp('</' + lower + '\\s*>', 'i');
            const rest = html.slice(last);
            const cm = closeRe.exec(rest);
            const consumed = cm ? last + cm.index + cm[0].length : html.length;
            tagRe.lastIndex = consumed; last = consumed;
        }
    }
    if (last < html.length) pushText(html.slice(last));
    // aggregate descendant text bottom-up (real-DOM textContent semantics)
    const agg = (el) => {
        let t = (el.__textParts || []).join('');
        for (const c of el.children) t += agg(c);
        el.__text = t;
        if (el.__textParts) delete el.__textParts;
        return t;
    };
    roots.forEach(agg);
    return roots;
}

// ---------------------------------------------------------------------------
// Virtual clock
// ---------------------------------------------------------------------------
function makeClock(h) {
    let now = 0, seq = 1;
    const timers = new Map();
    const api = {
        setTimeout(fn, ms) { const id = seq++; timers.set(id, { at: now + (Number(ms) || 0), fn, iv: 0 }); return id; },
        clearTimeout(id) { timers.delete(id); },
        setInterval(fn, ms) { const id = seq++; timers.set(id, { at: now + (Number(ms) || 1), fn, iv: Number(ms) || 1 }); return id; },
        clearInterval(id) { timers.delete(id); },
        requestAnimationFrame(fn) { return api.setTimeout(fn, 16); },
        advance(ms) {
            const until = now + ms; let guard = 0;
            while (now < until && guard++ < 500000) {
                let nid = null, nat = Infinity;
                for (const [id, t] of timers) if (t.at < nat) { nat = t.at; nid = id; }
                if (nid === null || nat > until) { now = until; break; }
                now = Math.max(now, nat);
                const t = timers.get(nid);
                if (t.iv) t.at = now + t.iv; else timers.delete(nid);
                try { t.fn(); } catch (e) { h.timerThrows.push(e); }
            }
            if (now < until) now = until;
        },
        async flush() { for (let i = 0; i < 40; i++) await Promise.resolve(); },
        get now() { return now; },
    };
    return api;
}

// ---------------------------------------------------------------------------
// Harness — same shape as the 119-R2 one, plus: recorded chrome onMessage
// listeners (to prove a second inject registers NOTHING), configurable
// location host (www.patriots.win / patriots.win / greatawakening.win).
// ---------------------------------------------------------------------------
function makeHarness(opts = {}) {
    const h = Object.assign({ timerThrows: [], consoleErrs: [], perfNowCalls: 0, routes: [], ioInstances: [] }, opts);
    h.clock = makeClock(h);
    h.activeObservers = [];

    class MutationObserverStub {
        constructor(cb) { this.cb = cb; this.targets = []; }
        observe(t, o) { this.targets.push({ t, subtree: !!(o && o.subtree) }); if (!h.activeObservers.includes(this)) h.activeObservers.push(this); }
        disconnect() { this.targets = []; const i = h.activeObservers.indexOf(this); if (i >= 0) h.activeObservers.splice(i, 1); }
    }
    h.MutationObserver = MutationObserverStub;
    class IntersectionObserverStub {
        constructor(cb) { this.cb = cb; this.observed = []; this.unobserved = []; this.disconnectCount = 0; h.ioInstances.push(this); }
        observe(t) { this.observed.push(t); }
        unobserve(t) { this.unobserved.push(t); }
        disconnect() { this.disconnectCount++; this.observed = []; }
    }
    h.IntersectionObserver = IntersectionObserverStub;
    h.Date = class extends Date { static now() { return h.clock.now; } };

    const docEl = makeElement('html'); docEl.__isDocRoot = true;
    const head = makeElement('head'); const body = makeElement('body');
    docEl.appendChild(head); docEl.appendChild(body);
    h.doc = {
        documentElement: docEl, head, body, hidden: false, readyState: 'complete',
        createElement(tag) { const e = makeElement(tag); e.__harness = h; return e; },
        addEventListener(type, fn) { (this.__listeners[type] = this.__listeners[type] || []).push(fn); },
        removeEventListener(type, fn) { const a = this.__listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
        querySelector(sel) { const r = this.querySelectorAll(sel); return r.length ? r[0] : null; },
        querySelectorAll(sel) {
            const out = [];
            (function walk(e) {
                for (const k of (e.__innerKids || [])) { if (selectorMatches(k, sel)) out.push(k); walk(k); }
                for (const c of e.children) { if (selectorMatches(c, sel)) out.push(c); walk(c); }
            })(docEl);
            return out;
        },
        getElementById(id) {
            let found = null;
            (function walk(e) {
                if (found) return;
                if (e.attrs['id'] === id) { found = e; return; }
                for (const k of (e.__innerKids || [])) { if (k.attrs['id'] === id) { found = k; return; walk(k); } }
                for (const c of e.children) { if (found) return; walk(c); }
            })(docEl);
            return found;
        },
        __listeners: {},
    };
    for (const e of [docEl, head, body]) e.__harness = h;

    h.mainEl = makeElement('main'); h.mainEl.__harness = h; body.appendChild(h.mainEl);

    const host = opts.host || 'www.patriots.win';
    h.location = { href: `https://${host}/`, hostname: host, origin: `https://${host}`, pathname: (opts.pathname || '/') };
    h.navigator = { clipboard: { writeText: async () => {} } };
    h.performance = { now() { h.perfNowCalls++; return h.clock.now; } };
    h.consoleStub = { log() {}, warn() {}, info() {}, debug() {}, table() {}, error(...a) { h.consoleErrs.push(String(a[0]).slice(0, 200)); } };
    class ImageStub {
        constructor() { this.onload = null; this.onerror = null; this._src = ''; this.naturalWidth = 0; this.naturalHeight = 0; }
        set src(v) { this._src = v; const s = this; Promise.resolve().then(() => { s.naturalWidth = 800; s.naturalHeight = 600; if (s.onload) s.onload(); }); }
        get src() { return this._src; }
    }
    h.Image = ImageStub;
    h.indexedDB = { open() { const req = {}; Promise.resolve().then(() => { if (req.onerror) req.onerror(); }); return req; } };
    class XHRStub { send() {} open() {} addEventListener() {} }
    h.XMLHttpRequest = XHRStub;
    h.storageData = {};
    // recorded so F2 can prove a second inject registers nothing at all
    h.onMsgListeners = [];
    h.chrome = {
        storage: { local: { get: async () => ({ ...h.storageData }), set: async (o) => Object.assign(h.storageData, o || {}) } },
        runtime: {
            id: 'gaw-awesomizer-test', lastError: null,
            onMessage: { addListener(fn) { h.onMsgListeners.push(fn); } },
            sendMessage(msg, cb) {
                const route = h.routes.find(r => r.match && r.match(msg && msg.url));
                if (!route) { Promise.resolve().then(() => { h.chrome.runtime.lastError = null; if (cb) cb(undefined); }); return; }
                Promise.resolve(route.respond(msg)).then(resp => { h.chrome.runtime.lastError = null; if (cb) cb(resp); });
            },
        },
    };
    h.winL = {};
    h.docL = h.doc.__listeners;
    return h;
}
function fireMutation(h, target, added) {
    for (const obs of [...h.activeObservers]) {
        for (const { t, subtree } of obs.targets) {
            if (t === target || (subtree && t.contains(target))) {
                obs.cb([{ type: 'childList', target, addedNodes: added ? [added] : [], removedNodes: [] }]);
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Window + content.js loader (fresh isolated "world" per load, shared DOM)
// ---------------------------------------------------------------------------
function makeWindow(h) {
    const win = {
        location: h.location, document: h.doc, navigator: h.navigator,
        innerWidth: 1920, innerHeight: 1080, scrollY: 0,
        addEventListener(type, fn) { (h.winL[type] = h.winL[type] || []).push(fn); },
        removeEventListener(type, fn) { const a = h.winL[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
        open() {}, scrollTo() {}, scrollBy() {},
    };
    return win;
}
function loadExtension(h) {
    const win = makeWindow(h);
    const ctx = {
        window: win, document: h.doc, chrome: h.chrome, console: h.consoleStub,
        performance: h.performance, location: h.location, navigator: h.navigator,
        MutationObserver: h.MutationObserver, IntersectionObserver: h.IntersectionObserver,
        Image: h.Image, indexedDB: h.indexedDB, XMLHttpRequest: h.XMLHttpRequest,
        Date: h.Date,
        setTimeout: h.clock.setTimeout, clearTimeout: h.clock.clearTimeout,
        setInterval: h.clock.setInterval, clearInterval: h.clock.clearInterval,
        requestAnimationFrame: h.clock.requestAnimationFrame, cancelAnimationFrame: h.clock.clearTimeout,
        URL, TextDecoder, DOMParser: class { parseFromString() { throw new Error('DOMParser not stubbed'); } },
    };
    win.window = win;
    vm.createContext(ctx);
    vm.runInContext(contentSrc, ctx, { filename: 'content.js' });
    return { ctx, win };
}

async function wait(h, ms) {
    let done = 0;
    while (done < ms) { const step = Math.min(120, ms - done); h.clock.advance(step); await h.clock.flush(); done += step; }
}

// Boot the real engine over the saved PDW fixture and settle init fully.
async function bootFixture(opts = {}) {
    const h = makeHarness(opts);
    for (const root of parseHTML(fixtureHtml)) { root.__harness = h; h.mainEl.appendChild(root); }
    const loaded = loadExtension(h);
    h.win = loaded.win;
    await wait(h, 11000); // bootstrap 26x200 + delayed rescans 1s/2s/4s + diag 5s
    return h;
}

// A GAW synthetic feed (same conventions as the 118/119 suites).
function makeGawImgPost(h, i, ageText) {
    const post = h.doc.createElement('div'); post.setAttribute('class', 'post');
    const inner = h.doc.createElement('div'); inner.setAttribute('class', 'inner');
    const byline = h.doc.createElement('div'); byline.textContent = `someuser · ${ageText} · 42`;
    const link = h.doc.createElement('a'); link.setAttribute('href', `/p/gawfix${i}x/title/c`); link.textContent = `${i} comments`;
    const thumb = h.doc.createElement('div'); thumb.setAttribute('class', 'thumb');
    const img = h.doc.createElement('img');
    img.setAttribute('src', `https://media.scored.co/preview/g${i}.png`);
    img.width = 100; img.height = 100;
    thumb.appendChild(img); inner.appendChild(byline); inner.appendChild(link);
    post.appendChild(inner); post.appendChild(thumb);
    (h.mainEl || h.doc.body).appendChild(post);
    return { post, thumb, img, link };
}

// ---------------------------------------------------------------------------
// Event dispatch helpers (call the REAL listeners the engine registered)
// ---------------------------------------------------------------------------
function fireDoc(h, type, ev) { for (const fn of [...(h.docL[type] || [])]) fn(Object.assign({ type, target: h.doc.body }, ev)); }
const F = {
    mouseover: (h, target, x = 10, y = 10) => fireDoc(h, 'mouseover', { target, clientX: x, clientY: y, relatedTarget: null }),
    mousemove: (h, target, x, y) => fireDoc(h, 'mousemove', { target, clientX: x, clientY: y, relatedTarget: null }),
};
const tweetRoute = (h) => ({
    match: (u) => typeof u === 'string' && u.includes('api.fxtwitter.com/status/'),
    respond: (msg) => {
        const tid = (msg.url.match(/status\/(\d+)/) || [])[1] || '0';
        return { status: 200, kind: 'json', contentType: 'application/json', text: JSON.stringify({ tweet: { text: 'TWEET-' + tid, author: { name: 'A', screen_name: 'a', avatar_url: '' }, media: { videos: [{ url: 'v' + tid + '.mp4', thumbnail_url: 'th' + tid + '.jpg' }] } } }) };
    },
});

// ---------------------------------------------------------------------------
// Chrome match-pattern translation (M1) — mirrors Chrome's documented
// `*://`/scheme + `*.host` subdomain-including semantics.
// ---------------------------------------------------------------------------
function patternCovers(pattern, url) {
    const m = pattern.match(/^(\*|https?):\/\/([^/]+)\/(.*)$/);
    if (!m) throw new Error('unparseable match pattern: ' + pattern);
    const [, scheme, host, path] = m;
    const u = new URL(url);
    if (scheme !== '*' && u.protocol.replace(':', '') !== scheme) return false;
    const hostRe = host.startsWith('*.')
        ? new RegExp('^(?:[a-z0-9-]+\\.)*' + host.slice(2).replace(/\./g, '\\.') + '$', 'i')
        : new RegExp('^' + host.replace(/\./g, '\\.') + '$', 'i');
    if (!hostRe.test(u.hostname)) return false;
    return new RegExp('^/' + path.replace(/\*/g, '.*') + '$').test(u.pathname);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function theBar(h) { return h.doc.getElementById('pe-status-bar'); }
function theBox(h) { const b = h.doc.querySelectorAll('#pe-hover-box'); return b.length ? b[0] : null; }
function counts(h) { const s = h.win.__PE_DEBUG__.STATE; return { vis: s.visibleCount, hid: s.hiddenCount }; }

// Locate a fixture card by its preview-parent external href prefix.
function cardByExtHref(h, prefix) {
    for (const pp of h.doc.querySelectorAll('.preview-parent[href^="http"]')) {
        if ((pp.getAttribute('href') || '').startsWith(prefix)) return pp;
    }
    return null;
}

const tests = [];

tests.push(['M1a', () => {
    const ms = manifest.content_scripts[0].matches;
    for (const p of ['*://greatawakening.win/*', '*://*.greatawakening.win/*', '*://patriots.win/*', '*://*.patriots.win/*']) {
        assert(ms.includes(p), `manifest matches missing "${p}" (has: ${JSON.stringify(ms)})`);
    }
}]);

tests.push(['M1b', () => {
    const ms = manifest.content_scripts[0].matches;
    for (const url of ['https://www.patriots.win/', 'https://patriots.win/', 'https://www.greatawakening.win/', 'https://greatawakening.win/']) {
        assert(ms.some(p => patternCovers(p, url)), `no manifest match pattern covers ${url} (matches: ${JSON.stringify(ms)})`);
    }
}]);

tests.push(['M1c', () => {
    const ms = manifest.content_scripts[0].matches;
    for (const url of ['https://example.com/', 'https://notpatriots.win/', 'https://patriots.win.evil.attacker.com/']) {
        assert(!ms.some(p => patternCovers(p, url)), `a match pattern wrongly covers unrelated host ${url}`);
    }
}]);

tests.push(['P1a', () => {
    const m = popupSrc.match(/const SITE_RE = (\/.+\/[a-z]*);/);
    assert(m, 'popup.js SITE_RE not found');
    const SITE_RE = new Function('return (' + m[1] + ');')();
    for (const url of ['https://www.patriots.win/', 'https://patriots.win/', 'https://www.greatawakening.win/', 'https://greatawakening.win/']) {
        assert(SITE_RE.test(url), `SITE_RE rejects ${url} (${m[1]})`);
    }
}]);

tests.push(['P1b', () => {
    const m = popupSrc.match(/const SITE_RE = (\/.+\/[a-z]*);/);
    assert(m, 'popup.js SITE_RE not found');
    const SITE_RE = new Function('return (' + m[1] + ');')();
    for (const url of ['https://example.com/', 'https://patriots.win.evil.attacker.com/', 'https://notpatriots.win/']) {
        assert(!SITE_RE.test(url), `SITE_RE wrongly accepts ${url} (${m[1]})`);
    }
}]);

tests.push(['P2', () => {
    assert(/tab\.url\.includes\('\/u\/'\)/.test(popupSrc), 'popup.js lost the /u/ profile-path exclusion');
}]);

tests.push(['F1', async () => {
    const h = makeHarness({ host: 'www.patriots.win' });
    for (const root of parseHTML(fixtureHtml)) { root.__harness = h; h.mainEl.appendChild(root); }
    h.doc.documentElement.setAttribute('data-pe-engine', 'Patriots Eternal'); // foreign userscript already claimed this page
    const loaded = loadExtension(h);
    h.win = loaded.win;
    await wait(h, 11000);
    assert(theBar(h), 'foreign data-pe-engine claim blocked Awesomizer from starting (no #pe-status-bar)');
    const c = counts(h);
    assert(c.vis + c.hid > 0, `engine started but scanned nothing (vis=${c.vis} hid=${c.hid})`);
    const claim = h.doc.documentElement.getAttribute('data-pe-engine');
    assert(claim && claim !== 'Patriots Eternal', `claim still foreign after init ("${claim}")`);
}]);

tests.push(['F2', async () => {
    const h = await bootFixture({ host: 'www.patriots.win' }); // first inject ran clean
    const claimBefore = h.doc.documentElement.getAttribute('data-pe-engine');
    const docOver = (h.docL.mouseover || []).length;
    const onMsgBefore = h.onMsgListeners.length;
    loadExtension(h); // SECOND Awesomizer inject: fresh isolated world, same DOM
    await wait(h, 3000);
    assert((h.docL.mouseover || []).length === docOver, 'second inject added document listeners (engine doubled)');
    assert(h.onMsgListeners.length === onMsgBefore, 'second inject registered a runtime onMessage listener (engine doubled)');
    assert(h.doc.documentElement.getAttribute('data-pe-engine') === claimBefore, 'second inject moved the engine claim');
    assert(h.doc.querySelectorAll('#pe-status-bar').length <= 1, 'second inject created a second status bar');
}]);

tests.push(['FX1', async (h) => {
    await wait(h, 11000);
    const posts = h.doc.querySelectorAll('.post');
    assert(posts.length >= 20, `fixture sanity: only ${posts.length} .post cards parsed`);
    const c = counts(h);
    assert(c.vis + c.hid > 0, `feed scanner found 0 posts on the current-PDW fixture (vis=${c.vis} hid=${c.hid})`);
    assert(c.hid >= 1, `age filter never hid anything on the fixture (vis=${c.vis} hid=${c.hid}) — byline ages not parsed`);
    const bar = theBar(h);
    assert(bar, 'no #pe-status-bar on PDW fixture boot');
    assert(bar.innerHTML.includes('[PDW]'), `status bar does not show the PDW brand ("${bar.innerHTML.slice(0, 80)}")`);
}]);

tests.push(['FX2a', async (h) => {
    h.routes.push(tweetRoute(h));
    await wait(h, 11000);
    const pp = cardByExtHref(h, 'https://twitter.com/');
    assert(pp, 'fixture has no twitter preview-parent card');
    const img = pp.querySelector('.thumb img');
    assert(img, 'twitter card has no .thumb img');
    const tid = (pp.getAttribute('href').match(/status\/(\d+)/) || [])[1];
    F.mouseover(h, img); img.__hover = true;
    await wait(h, 2500);
    const b = theBox(h);
    assert(b, 'no #pe-hover-box after hovering a PDW thumbnail');
    assert(b.classList.contains('pe-visible'), 'hover box not pe-visible after PDW thumbnail hover');
    assert(b.innerHTML.includes('TWEET-' + tid), `box does not show tweet ${tid} (got: "${b.innerHTML.slice(0, 80)}")`);
}]);

tests.push(['FX2b', async (h) => {
    await wait(h, 11000);
    const pp = cardByExtHref(h, 'https://media.scored.co/post/');
    assert(pp, 'fixture has no media.scored.co/post/ preview-parent card');
    const img = pp.querySelector('.thumb img');
    assert(img, 'image card has no .thumb img');
    F.mouseover(h, img); img.__hover = true;
    await wait(h, 2500);
    const b = theBox(h);
    assert(b, 'no #pe-hover-box after hovering a PDW image thumbnail');
    assert(b.classList.contains('pe-visible'), 'hover box not pe-visible after image thumbnail hover');
    const shown = b.querySelector('img');
    assert(shown && /\/post\//.test(shown.getAttribute('src') || ''), `box does not show the hi-res /post/ image (got: "${shown && shown.getAttribute('src')}")`);
}]);

tests.push(['G1', async () => {
    const h = makeHarness({ host: 'greatawakening.win' });
    makeGawImgPost(h, 1, '17 minutes ago');
    makeGawImgPost(h, 2, '2 hours ago');
    makeGawImgPost(h, 3, '9 hours ago');
    const loaded = loadExtension(h);
    h.win = loaded.win;
    await wait(h, 11000);
    const c = counts(h);
    assert(c.vis + c.hid > 0, `GAW regression: scanner found 0 posts (vis=${c.vis} hid=${c.hid})`);
    const bar = theBar(h);
    assert(bar, 'GAW regression: no #pe-status-bar');
    assert(bar.innerHTML.includes('[GAW]'), 'GAW regression: bar does not show the GAW brand');
}]);

tests.push(['V1', () => {
    assert(manifest.version === '1.1.10', `manifest version is ${manifest.version}, expected 1.1.10`);
    assert(/const VERSION = '1\.1\.10'/.test(contentSrc), "content.js VERSION is not '1.1.10'");
}]);

// FX1/FX2a/FX2b boot the fixture via the shared helper; F1/G1 are
// self-contained (foreign-claim preset / synthetic GAW feed).
const HARNESS_TESTS = new Set(['FX1', 'FX2a', 'FX2b']);
const EXPECTED_FAIL_RED = new Set(['M1a', 'M1b', 'P1a', 'F1', 'V1']);

let pass = 0, fail = 0, unexpected = 0;
for (const [name, fn] of tests) {
    let err = null;
    try {
        const h = HARNESS_TESTS.has(name) ? await bootFixture({ host: 'www.patriots.win' }) : null;
        await fn(h);
    } catch (e) { err = e; }
    if (!err) {
        if (RED && EXPECTED_FAIL_RED.has(name)) { console.log(`FAIL  ${name}  UNEXPECTEDLY PASSED (must fail on the parent commit)`); unexpected++; }
        else { console.log(`PASS  ${name}`); pass++; }
    } else {
        if (RED && EXPECTED_FAIL_RED.has(name)) { console.log(`RED   ${name}  expected failure: ${err.message.slice(0, 160)}`); pass++; }
        else { console.log(`FAIL  ${name}  ${err.message.slice(0, 200)}`); fail++; }
    }
}
const bad = fail + unexpected;
console.log(`\nSUMMARY: ${pass} pass, ${fail} fail${RED ? `, ${unexpected} unexpected passes` : ''}${bad ? ' — FAILURES PRESENT' : ''}`);
process.exit(bad ? 1 : 0);
