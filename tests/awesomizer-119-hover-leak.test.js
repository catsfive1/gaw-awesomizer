// Unit tests — GAW Awesomizer 1.1.9 (job-1295 gaw-119: hoverzoom dismiss + leak)
// Runs WITHOUT a browser against a given extension folder:
//   node awesomizer-119-hover-leak.test.js <extension-folder>
//
// Loads the REAL extension/content.js WHOLE-FILE into a vm context with a
// minimal DOM stub + virtual clock (the "1.1.8 vm DOM stub" route from the
// job brief; jsdom is not a dependency of this repo). Every hover/leave/
// scroll/blur/visibility/Escape/leak scenario below is driven through real
// event listeners the content script registers — no internal stubbing.
//
//   RED=1 node awesomizer-119-hover-leak.test.js <extension-folder>
//     pre-change mode: every test in EXPECTED_FAIL_RED must FAIL on the
//     1.1.8 parent (guards against vacuous tests); any unexpected pass or
//     fail is reported. Mirrors the 118 suite's PRECHANGE convention.
//
// Exit code 0 = all pass.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const extDir = process.argv[2];
if (!extDir) { console.error('usage: node awesomizer-119-hover-leak.test.js <extension-folder>'); process.exit(2); }
const contentSrc = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');

// ---------------------------------------------------------------------------
// Selector engine (subset: tag, .class, #id, [attr], [attr=^$*"val"], :not(.x),
// descendant chains, comma lists)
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
// Elements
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
            this.__innerKids = parseInnerKids(String(v));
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
// Minimal innerHTML child parser: builds stub children for tags later queried
// (video / img / button.pe-hover-action / .pe-hz-comments / .pe-hz-link-body /
// #pe-* buttons), so box.querySelector('video') etc. behave like the real DOM.
function parseInnerKids(html) {
    const kids = [];
    const re = /<(video|img|button|div|span|a|ul|li)\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(html))) {
        const el = makeElement(m[1]);
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(m[2]))) {
            if (am[2] !== undefined) el.attrs[am[1]] = am[2];
        }
        kids.push(el);
    }
    return kids;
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
        activeIntervals() { let n = 0; for (const t of timers.values()) if (t.iv) n++; return n; },
        pending() { return timers.size; },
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
// MutationObserver stub (harness-level registry)
// ---------------------------------------------------------------------------
function makeHarness(opts = {}) {
    const h = Object.assign({ timerThrows: [], consoleErrs: [], boxCreations: 0, perfNowCalls: 0, routes: [] }, opts);
    h.clock = makeClock(h);
    h.activeObservers = [];

    class MutationObserverStub {
        constructor(cb) { this.cb = cb; this.targets = []; }
        observe(t, o) { this.targets.push({ t, subtree: !!(o && o.subtree) }); if (!h.activeObservers.includes(this)) h.activeObservers.push(this); }
        disconnect() { this.targets = []; const i = h.activeObservers.indexOf(this); if (i >= 0) h.activeObservers.splice(i, 1); }
    }
    h.MutationObserver = MutationObserverStub;
    class IntersectionObserverStub { constructor() {} observe() {} unobserve() {} disconnect() {} }
    h.IntersectionObserver = IntersectionObserverStub;

    // Document tree
    const docEl = makeElement('html'); docEl.__isDocRoot = true;
    const head = makeElement('head'); const body = makeElement('body');
    docEl.appendChild(head); docEl.appendChild(body);
    // NOTE: appendChild before harness wiring — no observers yet, safe.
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
                for (const k of (e.__innerKids || [])) { if (k.attrs['id'] === id) { found = k; return; } walk(k); }
                for (const c of e.children) { if (found) return; walk(c); }
            })(docEl);
            return found;
        },
        __listeners: {},
    };
    for (const e of [docEl, head, body]) e.__harness = h;

    // Optional <main> feed root (appended BEFORE engine load; no observers yet).
    h.mainEl = null;
    if (opts.main !== false) { h.mainEl = makeElement('main'); h.mainEl.__harness = h; body.appendChild(h.mainEl); }

    h.location = { href: 'https://greatawakening.win/', hostname: 'greatawakening.win', origin: 'https://greatawakening.win', pathname: (opts.pathname || '/') };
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
    h.chrome = {
        storage: { local: { get: async () => ({ ...h.storageData }), set: async (o) => Object.assign(h.storageData, o || {}) } },
        runtime: {
            id: 'gaw-awesomizer-test', lastError: null,
            onMessage: { addListener() {} },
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

// Body appendChild instrumentation: count #pe-hover-box creations.
function watchBoxes(h) {
    const orig = h.doc.body.appendChild.bind(h.doc.body);
    h.doc.body.appendChild = (el) => {
        if (el && el.getAttribute && el.getAttribute('id') === 'pe-hover-box') h.boxCreations++;
        return orig(el);
    };
}

async function wait(h, ms) {
    let done = 0;
    while (done < ms) { const step = Math.min(120, ms - done); h.clock.advance(step); await h.clock.flush(); done += step; }
}

// Boot the real engine and settle init fully (bootstrap loop + delayed rescans).
async function boot(opts = {}) {
    const h = makeHarness(opts);
    watchBoxes(h);
    const loaded = loadExtension(h);
    h.win = loaded.win;
    await wait(h, 11000); // bootstrap 26x200 + delayed rescans 1s/2s/4s + diag 5s
    h.perfNowCalls = 0;   // scan counter starts clean after init
    return h;
}

// ---------------------------------------------------------------------------
// Event dispatch helpers (call the REAL listeners the engine registered)
// ---------------------------------------------------------------------------
function fireDoc(h, type, ev) { for (const fn of [...(h.docL[type] || [])]) fn(Object.assign({ type, target: h.doc.body }, ev)); }
function fireWin(h, type, ev) { for (const fn of [...(h.winL[type] || [])]) fn(Object.assign({ type }, ev)); }
const F = {
    mouseover: (h, target, x = 10, y = 10) => fireDoc(h, 'mouseover', { target, clientX: x, clientY: y, relatedTarget: null }),
    mousemove: (h, target, x, y) => fireDoc(h, 'mousemove', { target, clientX: x, clientY: y, relatedTarget: null }),
    mouseout: (h, target, relatedTarget) => fireDoc(h, 'mouseout', { target, relatedTarget, clientX: 0, clientY: 0 }),
    docMouseLeave: (h) => fireDoc(h, 'mouseleave', { target: h.doc.body, relatedTarget: null, clientX: 0, clientY: 0 }),
    scroll: (h) => fireWin(h, 'scroll', {}),
    blur: (h) => fireWin(h, 'blur', {}),
    visHidden: (h) => { h.doc.hidden = true; fireDoc(h, 'visibilitychange', {}); h.doc.hidden = false; },
    key: (h, key) => fireDoc(h, 'keydown', { key, target: h.doc.body, ctrlKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {} }),
};

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function makeImgPost(h, i) {
    const post = h.doc.createElement('div'); post.setAttribute('class', 'post');
    const inner = h.doc.createElement('div'); inner.setAttribute('class', 'inner');
    const thumb = h.doc.createElement('div'); thumb.setAttribute('class', 'thumb');
    const img = h.doc.createElement('img');
    img.setAttribute('src', `https://media.scored.co/preview/p${i}.png`);
    img.width = 100; img.height = 100;
    thumb.appendChild(img); post.appendChild(inner); post.appendChild(thumb);
    (h.mainEl || h.doc.body).appendChild(post);
    return { post, thumb, img };
}
function makeTweetPost(h, tid) {
    const post = h.doc.createElement('div'); post.setAttribute('class', 'post');
    const inner = h.doc.createElement('div'); inner.setAttribute('class', 'inner');
    const tweet = h.doc.createElement('div'); tweet.setAttribute('class', 'tweet');
    tweet.setAttribute('data-tweet', String(tid));
    inner.appendChild(tweet);
    const thumb = h.doc.createElement('div'); thumb.setAttribute('class', 'thumb');
    const img = h.doc.createElement('img'); img.setAttribute('src', `https://media.scored.co/preview/t${tid}.png`); img.width = 100; img.height = 100;
    thumb.appendChild(img);
    post.appendChild(inner); post.appendChild(thumb);
    (h.mainEl || h.doc.body).appendChild(post);
    return { post, thumb, img };
}
function makeCommentsPost(h, uuid, dataId) {
    const post = h.doc.createElement('div'); post.setAttribute('class', 'post');
    if (dataId) post.setAttribute('data-id', String(dataId));
    const link = h.doc.createElement('a'); link.setAttribute('href', `/p/${uuid}`);
    link.textContent = '123 comments';
    const thumb = h.doc.createElement('div'); thumb.setAttribute('class', 'thumb');
    const img = h.doc.createElement('img'); img.setAttribute('src', `https://media.scored.co/preview/c-${uuid}.png`); img.width = 100; img.height = 100;
    thumb.appendChild(img);
    post.appendChild(link); post.appendChild(thumb);
    (h.mainEl || h.doc.body).appendChild(post);
    return { post, thumb, img, link };
}
const tweetRoute = (h) => ({
    match: (u) => typeof u === 'string' && u.includes('api.fxtwitter.com/status/'),
    respond: (msg) => {
        const tid = (msg.url.match(/status\/(\d+)/) || [])[1] || '0';
        return { status: 200, kind: 'json', contentType: 'application/json', text: JSON.stringify({ tweet: { text: 'TWEET-' + tid, author: { name: 'A', screen_name: 'a', avatar_url: '' }, media: { videos: [{ url: 'v' + tid + '.mp4', thumbnail_url: 'th' + tid + '.jpg' }] } } }) };
    },
});
function deferred() { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { promise: p, resolve: res, reject: rej }; }

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function boxes(h) { return h.doc.querySelectorAll('#pe-hover-box'); }
function theBox(h) { const b = boxes(h); return b.length ? b[0] : null; }
function assertHidden(h, why) {
    const all = boxes(h);
    assert(all.length <= 1, `${why}: ${all.length} #pe-hover-box elements exist`);
    const b = all[0];
    if (b) {
        assert(!b.classList.contains('pe-visible'), `${why}: box still pe-visible`);
        assert(!b.classList.contains('pe-pinned'), `${why}: box still pe-pinned`);
        assert(b.style.visibility === 'hidden', `${why}: box not visibility:hidden (style.visibility=${b.style.visibility})`);
    }
}
function assertVisiblePinnedTweet(h, tid) {
    const b = theBox(h);
    assert(b, 'expected a #pe-hover-box');
    assert(b.classList.contains('pe-visible'), 'tweet box not pe-visible');
    assert(b.classList.contains('pe-pinned'), 'tweet box not auto-pinned (pe-pinned)');
    assert(b.innerHTML.includes('TWEET-' + tid), 'box does not show tweet ' + tid);
    assert(b.querySelector('video'), 'tweet box has no <video>');
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
const results = [];
const queue = [];
function t(id, name, fn) { queue.push({ id, name, fn }); }
const RED_MODE = process.env.RED === '1';
// Pre-change (1.1.8 parent): every test below must FAIL — the whole suite is
// the RED contract for this job (dismiss paths, leak paths, teardown surface,
// version bump). Unexpected passes in RED mode flag vacuous tests.
const EXPECTED_FAIL_RED = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8', 'H9', 'H10', 'L1', 'K1', 'K2', 'K3', 'K4', 'V1']);

// ---------------------------------------------------------------------------
// H1 — rapid hover/leave: exactly ONE box, none visible after settle
// ---------------------------------------------------------------------------
t('H1', 'rapid hover/leave: at most one box, hidden when not on thumb/box', async () => {
    const h = await boot();
    const posts = [];
    for (let i = 0; i < 6; i++) posts.push(makeImgPost(h, i));
    for (let i = 0; i < 30; i++) {
        const p = posts[i % 6];
        F.mouseover(h, p.img);
        await wait(h, 60);
        F.mouseout(h, p.img, h.doc.body);
        await wait(h, 40);
    }
    await wait(h, 2200);
    assert(h.boxCreations <= 1, `box created ${h.boxCreations} times`);
    assert(boxes(h).length <= 1, `${boxes(h).length} #pe-hover-box present`);
    assertHidden(h, 'rapid hover/leave settle');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// H2 — stray document mouseover must not cancel the leave-hide (1.1.8 bug A)
// ---------------------------------------------------------------------------
t('H2', 'leave thumb, then mouseover on non-anchor content: box hides anyway', async () => {
    const h = await boot();
    const p = makeImgPost(h, 100);
    F.mouseover(h, p.img);
    p.img.__hover = true; // defeat the 1.2s liveness watchdog so the assert
                          // measures the leave-hide timer, not the reaper
    await wait(h, 400); // show (150) + preload + paint
    const b = theBox(h);
    assert(b && b.classList.contains('pe-visible'), 'box should be visible after thumb hover');
    const other = h.doc.createElement('div'); h.doc.body.appendChild(other);
    F.mouseout(h, p.img, other); // leave the thumb to a non-thumb, non-box element
    for (let i = 0; i < 10; i++) { F.mouseover(h, other, 5 + i, 5 + i); await wait(h, 60); }
    await wait(h, 800);
    assertHidden(h, 'stray mouseover kept the box up');
});

// ---------------------------------------------------------------------------
// H3 — scroll dismisses an auto-pinned tweet/video box (1.1.8 bug B)
// ---------------------------------------------------------------------------
t('H3', 'scroll hides auto-pinned tweet box with video', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 111222333444);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 111222333444);
    F.scroll(h);
    await wait(h, 600);
    assertHidden(h, 'scroll did not dismiss auto-pinned tweet');
    assert(boxes(h).length === 1, 'box count changed');
});

// ---------------------------------------------------------------------------
// H4 — window blur dismisses even while pointer parked on the anchor
// ---------------------------------------------------------------------------
t('H4', 'window blur hides auto-pinned tweet box', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 222333444555);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 222333444555);
    p.img.__hover = true; // watchdog would call this "engaged" — blur must beat it
    F.blur(h);
    await wait(h, 600);
    assertHidden(h, 'blur did not dismiss auto-pinned tweet');
});

// ---------------------------------------------------------------------------
// H5 — visibilitychange hidden dismisses
// ---------------------------------------------------------------------------
t('H5', 'visibilitychange hidden hides auto-pinned tweet box', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 333444555666);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 333444555666);
    p.img.__hover = true;
    F.visHidden(h);
    await wait(h, 600);
    assertHidden(h, 'visibilitychange did not dismiss auto-pinned tweet');
});

// ---------------------------------------------------------------------------
// H6 — pointer leaves the window (document mouseleave) with coords ON the box:
// pin-abandon distance rule cannot rescue; box must die.
// ---------------------------------------------------------------------------
t('H6', 'document mouseleave hides auto-pinned tweet (coords on box, no rescue)', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 444555666777);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 444555666777);
    F.mousemove(h, theBox(h), 200, 200); // park coords inside the box rect (100..400)
    F.docMouseLeave(h);
    await wait(h, 5200); // >> pin-abandon window, distance rule cannot fire
    assertHidden(h, 'mouseleave did not dismiss auto-pinned tweet');
});

// ---------------------------------------------------------------------------
// H7 — Escape dismisses a pinned box immediately (regression guard)
// ---------------------------------------------------------------------------
t('H7', 'Escape hides auto-pinned tweet box immediately', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 555666777888);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 555666777888);
    F.key(h, 'Escape');
    const b = theBox(h);
    assert(b, 'box vanished entirely on Escape');
    assert(!b.classList.contains('pe-visible'), 'Escape left box pe-visible');
    assert(b.style.visibility === 'hidden', 'Escape left box visible (no visibility:hidden)');
});

// ---------------------------------------------------------------------------
// H8 — hover target removed from the DOM: watchdog must dismiss even pinned
// ---------------------------------------------------------------------------
t('H8', 'target removal mid-hover hides auto-pinned tweet box', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 666777888999);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 666777888999);
    F.mousemove(h, theBox(h), 200, 200); // pin-abandon distance cannot fire
    p.post.remove();
    await wait(h, 2600); // > 2 watchdog ticks
    assertHidden(h, 'target removal did not dismiss auto-pinned tweet');
});

// ---------------------------------------------------------------------------
// H9 — delayed innerHTML wipe must not blank a later show (1.1.8 bug B)
// ---------------------------------------------------------------------------
t('H9', 'hide->reshow within 400ms: delayed wipe does not blank the new show', async () => {
    const h = await boot();
    const a = makeImgPost(h, 700); const b = makeImgPost(h, 701);
    F.mouseover(h, a.img);
    a.img.__hover = true;  // keep the watchdog out of this measurement
    await wait(h, 500);
    assert(theBox(h).classList.contains('pe-visible'), 'A should be visible');
    F.scroll(h);           // force-hide: wipe timer armed (400ms)
    F.mouseover(h, b.img); // immediately re-hover another thumb
    b.img.__hover = true;
    await wait(h, 700);    // show B, then pass the 400ms wipe deadline
    const box = theBox(h);
    assert(box.classList.contains('pe-visible'), 'B should be visible');
    assert(box.innerHTML.includes('p701'), 'box content was wiped by the delayed clear (got: ' + box.innerHTML.slice(0, 80) + ')');
});

// ---------------------------------------------------------------------------
// H10 — async resolveTarget race: stale completion must not hijack the show
// ---------------------------------------------------------------------------
t('H10', 'stale async resolveTarget completion loses to a newer hover', async () => {
    const h = await boot();
    const slow = deferred();
    // Post A: numeric-id fetch hangs until released.
    h.routes.push({ match: (u) => typeof u === 'string' && u.includes('/p/uuidA'), respond: () => slow.promise });
    // Post B: fast numeric id + its comments.
    h.routes.push({ match: (u) => typeof u === 'string' && u.includes('/p/uuidB'), respond: async () => ({ status: 200, kind: 'json', contentType: 'application/json', text: '{"id": 7654321}' }) });
    h.routes.push({
        match: (u) => typeof u === 'string' && u.includes('id=7654321'),
        respond: async () => ({ status: 200, kind: 'json', contentType: 'application/json', text: JSON.stringify({ comments: [{ author: 'bobB', score: 5, raw_content: 'hello bob', comment_parent_id: 0 }] }) }),
    });
    h.routes.push({
        match: (u) => typeof u === 'string' && u.includes('id=9998888'),
        respond: async () => ({ status: 200, kind: 'json', contentType: 'application/json', text: JSON.stringify({ comments: [{ author: 'aliceA', score: 5, raw_content: 'hello alice', comment_parent_id: 0 }] }) }),
    });
    const A = makeCommentsPost(h, 'uuidA');
    const B = makeCommentsPost(h, 'uuidB', 7654321);
    F.mouseover(h, A.link);          // enters resolveTarget, awaits the hanging fetch
    await wait(h, 100);
    F.mouseover(h, B.link);          // newer hover: resolves fast, shows bobB
    B.link.__hover = true;          // pointer rests on B: watchdog must not reap it
    await wait(h, 800);
    const box = theBox(h);
    assert(box && box.classList.contains('pe-visible'), 'B should be visible');
    assert(box.innerHTML.includes('bobB'), 'box should show comment bobB (got: ' + box.innerHTML.slice(0, 80) + ')');
    slow.resolve({ status: 200, kind: 'json', contentType: 'application/json', text: '{"id": 9998888}' });
    await wait(h, 900);              // A's chain completes late
    const box2 = theBox(h);
    assert(box2.innerHTML.includes('bobB') && !box2.innerHTML.includes('aliceA'),
        'stale A completion hijacked the box (got: ' + box2.innerHTML.slice(0, 80) + ')');
});

// ---------------------------------------------------------------------------
// L1 — 200 childList mutations: no listener/observer/box growth, no scan storm
// ---------------------------------------------------------------------------
t('L1', '200 mutations: no new listeners/observer/box; scan loop is bounded', async () => {
    const h = await boot({ main: false }); // body fallback = the storm configuration
    const mouseoversBefore = (h.docL['mouseover'] || []).length;
    const observersBefore = h.activeObservers.length;
    const bar = h.doc.getElementById('pe-status-bar');
    assert(bar, 'status bar missing');
    // 100 feed-style childList mutations
    for (let i = 0; i < 100; i++) { const d = h.doc.createElement('div'); h.doc.body.appendChild(d); d.remove(); }
    // 100 status-bar-style UI rewrites inside the observed subtree
    for (let i = 0; i < 100; i++) { bar.innerHTML = '<span>x' + i + '</span>'; }
    await wait(h, 500);
    const scans1 = h.perfNowCalls / 2;
    await wait(h, 3000); // quiet window: nothing must keep scanning
    const scans2 = h.perfNowCalls / 2;
    assert((h.docL['mouseover'] || []).length === mouseoversBefore, 'mouseover listeners grew');
    assert(h.activeObservers.length === observersBefore, 'MutationObserver count grew');
    assert(boxes(h).length <= 1, 'more than one #pe-hover-box');
    assert(scans2 - scans1 <= 2, `unbounded scan loop: ${scans2 - scans1} scans during 3s quiet window (total ${scans2})`);
});

// ---------------------------------------------------------------------------
// K1 — caches stay at CACHE_LIMITS
// ---------------------------------------------------------------------------
t('K1', 'LRU caches respect CACHE_LIMITS under bulk hovers', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const D = h.win.__PE_DEBUG__;
    assert(D && D.STATE && D.CACHE_LIMITS, 'engine debug/teardown hook (window.__PE_DEBUG__) missing');
    const L = D.CACHE_LIMITS;
    for (let i = 0; i < L.images + 50; i++) {
        const p = makeImgPost(h, 4000 + i);
        F.mouseover(h, p.img);
        await wait(h, 400);
    }
    for (let i = 0; i < L.tweets + 20; i++) {
        const p = makeTweetPost(h, 900000000000 + i);
        F.mouseover(h, p.img);
        await wait(h, 400);
        F.scroll(h); // auto-pinned: dismiss + unpin before next hover
        await wait(h, 100);
    }
    assert(D.STATE.prefetchedImages.size <= L.images, `prefetchedImages ${D.STATE.prefetchedImages.size} > ${L.images}`);
    assert(D.STATE.tweetCache.size <= L.tweets, `tweetCache ${D.STATE.tweetCache.size} > ${L.tweets}`);
});

// ---------------------------------------------------------------------------
// K2 — second engine load with data-pe-engine=awesomizer must stand down
// ---------------------------------------------------------------------------
t('K2', 'second init with data-pe-engine=GAW Awesomizer stands down completely (1.1.10 claim-value sync, job-1302)', async () => {
    const h = await boot();
    const D = h.win.__PE_DEBUG__;
    assert(D, 'engine debug/teardown hook missing');
    assert(h.doc.documentElement.getAttribute('data-pe-engine') === 'GAW Awesomizer', 'first engine did not claim'); // 1.1.10 claim-value sync (job-1302): distinct claim literal
    const boxBefore = theBox(h);
    assert(boxBefore, 'first engine box missing');
    const intervalsBefore = h.clock.activeIntervals();
    const observersBefore = h.activeObservers.length;
    const mouseoversBefore = (h.docL['mouseover'] || []).length;
    const keydownsBefore = (h.docL['keydown'] || []).length;
    // Fresh isolated "world" (fresh window.__PE_INIT), SHARED DOM — the
    // duplicate-inject scenario from the brief.
    const second = loadExtension(h);
    h.win2 = second.win;
    await wait(h, 11000);
    assert(h.clock.activeIntervals() === intervalsBefore, `second engine added intervals (${h.clock.activeIntervals() - intervalsBefore})`);
    assert(h.activeObservers.length === observersBefore, 'second engine added a MutationObserver');
    assert((h.docL['mouseover'] || []).length === mouseoversBefore, 'second engine added mouseover listeners');
    assert((h.docL['keydown'] || []).length === keydownsBefore, 'second engine added keydown listeners');
    assert(theBox(h) === boxBefore, 'second engine replaced the hover box');
    assert(h.boxCreations <= 1, `second engine created another box (creations=${h.boxCreations})`);
});

// ---------------------------------------------------------------------------
// K3 — teardown clears timers, observers, listeners and the box
// ---------------------------------------------------------------------------
t('K3', 'teardown clears intervals/observers/listeners/box; engine stays dead', async () => {
    const h = await boot();
    const D = h.win.__PE_DEBUG__;
    assert(D && typeof D.teardown === 'function', 'teardown not exposed');
    assert(h.clock.activeIntervals() > 0, 'expected running intervals before teardown');
    assert(h.activeObservers.length > 0, 'expected an active observer before teardown');
    assert(theBox(h), 'expected a box before teardown');
    D.teardown();
    assert(h.clock.activeIntervals() === 0, 'intervals survived teardown');
    assert(h.activeObservers.length === 0, 'observers survived teardown');
    assert(!theBox(h), 'box survived teardown');
    assert(!h.doc.getElementById('pe-status-bar'), 'status bar survived teardown');
    assert((h.docL['mouseover'] || []).length === 0, 'mouseover listeners survived teardown');
    assert((h.docL['keydown'] || []).length === 0, 'keydown listeners survived teardown');
    const p = makeImgPost(h, 999);
    F.mouseover(h, p.img);
    await wait(h, 2500);
    assert(!theBox(h), 'box recreated after teardown');
    const scans = h.perfNowCalls / 2;
    assert(scans === 0, `engine scanned after teardown (${scans} scans)`);
    assert(h.timerThrows.length === 0, 'timer threw after teardown: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// K4 — bad input: no throw, no box
// ---------------------------------------------------------------------------
t('K4', 'bad input: hide() with null box, resolveTarget(null), null mutation target', async () => {
    const h = await boot();
    const D = h.win.__PE_DEBUG__;
    assert(D && D.HOVER, 'HOVER not exposed via debug hook');
    const obs = h.activeObservers[0];
    assert(obs, 'no observer to feed a null mutation target');
    D.teardown(); // box is now null
    let threw = null;
    try {
        D.HOVER.hide(true);
        D.HOVER.hide();
        D.HOVER.hide(true);
    } catch (e) { threw = e; }
    assert(!threw, 'hide() with null box threw: ' + (threw && threw.message));
    assert(!theBox(h), 'hide() with null box created a box');
    let resolveErr = null;
    try { const r = await D.HOVER.resolveTarget(null); assert(r === null, 'resolveTarget(null) should return null'); }
    catch (e) { resolveErr = e; }
    assert(!resolveErr, 'resolveTarget(null) threw: ' + (resolveErr && resolveErr.message));
    let mutErr = null;
    try { obs.cb([{ type: 'childList', target: null, addedNodes: [], removedNodes: [] }]); }
    catch (e) { mutErr = e; }
    assert(!mutErr, 'null mutation target threw synchronously: ' + (mutErr && mutErr.message));
    await wait(h, 300);
    assert(h.timerThrows.length === 0, 'null mutation target threw in a timer: ' + (h.timerThrows[0] && h.timerThrows[0].message));
    assert(!theBox(h), 'null mutation created a box');
});

// ---------------------------------------------------------------------------
// V1 — version bump
// ---------------------------------------------------------------------------
t('V1', 'version bumped to 1.1.10 in content.js + manifest.json (1.1.10 version-sync, job-1302)', () => {
    assert(/const VERSION = '1\.1\.10'/.test(contentSrc), 'content.js VERSION not 1.1.10');
    const man = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
    assert(man.version === '1.1.10', 'manifest version=' + man.version);
});

// ---------------------------------------------------------------------------
// Report (118-suite conventions)
// ---------------------------------------------------------------------------
(async function run() {
    for (const { id, name, fn } of queue) {
        let ok = true, detail = '';
        try { await fn(); } catch (e) { ok = false; detail = (e && e.message) || String(e); }
        results.push({ id, name, ok, detail });
    }
    const pass = results.filter(r => r.ok).length;
    const fail = results.length - pass;
    let unexpected = 0;
    for (const r of results) {
        const expectedFail = RED_MODE && EXPECTED_FAIL_RED.has(r.id);
        const tag = r.ok ? 'PASS' : 'FAIL';
        const mark = (!r.ok && expectedFail) ? '  [expected-fail pre-change]' : (!r.ok ? '  [UNEXPECTED]' : (r.ok && expectedFail ? '  [UNEXPECTED-PASS pre-change]' : ''));
        if ((!r.ok && !expectedFail) || (r.ok && expectedFail)) unexpected++;
        console.log(`${tag}  ${r.id}  ${r.name}${mark}${r.ok ? '' : '  -- ' + r.detail.slice(0, 220)}`);
    }
    console.log(`\nSUMMARY: ${pass}/${results.length} pass, ${fail} fail` + (RED_MODE ? ` (pre-change RED run; expected failures: ${fail - countUnexpected()}, unexpected: ${unexpected})` : ` (unexpected failures: ${unexpected})`));
    function countUnexpected() { return results.filter(r => (!r.ok && !EXPECTED_FAIL_RED.has(r.id)) || (r.ok && EXPECTED_FAIL_RED.has(r.id))).length; }
    process.exit(unexpected === 0 ? 0 : 1);
})().catch(e => { console.error('RUNNER ERROR', e); process.exit(3); });
