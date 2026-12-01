// Unit tests — GAW Awesomizer 1.1.9 R2 (job-1300 / #1295: fix QA-1295 M-1295-1 + m-1295-1..5)
// Runs WITHOUT a browser against a given extension folder:
//   node test-119-r2.mjs <extension-folder>
//
// RED-first contract for this R2: every test in EXPECTED_FAIL_RED must FAIL on
// the 6c19dec parent (the QA-1295 RED findings) — by ASSERTION, never by a
// syntax/import error. P4/S2/A1/A2 are non-regression + virtual-clock guards
// and must PASS on 6c19dec as well as after the fix.
//
//   RED=1 node test-119-r2.mjs <extension-folder>
//     pre-change mode: expected failures are marked, unexpected results are
//     counted (mirrors the 118/119 suite PRECHANGE convention).
//
// Covers:
//   P1/P2/P3  M-1295-1 — a box the USER pinned (click or SPACE) must survive
//             document mouseout / box-leave / document mouseleave past
//             350 ms AND 1500 ms; SPACE must set HOVER._userPinned.
//   P4        non-regression — an auto-pinned tweet box still closes on leave.
//   S1        m-1295-1 — a removed-then-recreated status bar renders non-blank.
//   S2        guard — version stays 1.1.9 in content.js + manifest.json.
//   T1a..T1d  m-1295-2 — teardown() removes the window 'error' listener,
//             restores the console.error wrapper, disconnects the
//             IntersectionObserver + clears _seenTimers, restores the XHR patch.
//   T2        m-1295-2 — teardown -> re-inject leaves exactly one engine's
//             error listener (no accumulation), teardown is idempotent.
//   U1        m-1295-3 — an unpinned box-leave hides on the 350 ms force-hide
//             timeline (consistent, non-leaking), not the legacy 1500 ms soft hide.
//   A1/A2     m-1295-4 — with a VIRTUAL Date.now (mocked clock, not wall-clock),
//             pin-abandon fires after the 3500 ms abandon threshold and not
//             before, for pointer-far (A1) and stale-coords (A2) abandonment.
//
// Exit code 0 = all pass (post-change) / all expected results (RED mode).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const extDir = process.argv[2];
if (!extDir) { console.error('usage: node test-119-r2.mjs <extension-folder>'); process.exit(2); }
const contentSrc = readFileSync(join(extDir, 'content.js'), 'utf8');

// ---------------------------------------------------------------------------
// Selector engine (subset: tag, .class, #id, [attr], [attr=^$*"val"], :not(.x),
// descendant chains, comma lists) — same subset as the 119 suite.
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
// Minimal innerHTML child parser (same subset as the 119 suite).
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
// Harness (MutationObserver registry + RECORDING IntersectionObserver, so
// teardown() can be proven to disconnect it — the 119 suite's no-op stub
// cannot see a dangling observer).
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

    // m-1295-4: VIRTUAL Date.now — content.js's pin-abandon / stale-coords rule
    // must be driven by the mocked clock, never real wall-clock time.
    h.Date = class extends Date { static now() { return h.clock.now; } };

    // Document tree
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

    h.mainEl = null;
    if (opts.main !== false) { h.mainEl = makeElement('main'); h.mainEl.__harness = h; body.appendChild(h.mainEl); }

    h.location = { href: 'https://greatawakening.win/', hostname: 'greatawakening.win', origin: 'https://greatawakening.win', pathname: (opts.pathname || '/') };
    h.navigator = { clipboard: { writeText: async () => {} } };
    h.performance = { now() { h.perfNowCalls++; return h.clock.now; } };
    h.consoleStub = { log() {}, warn() {}, info() {}, debug() {}, table() {}, error(...a) { h.consoleErrs.push(String(a[0]).slice(0, 200)); } };
    // m-1295-2 evidence: pristine references captured BEFORE any engine load.
    h.pristineConsoleError = h.consoleStub.error;
    class ImageStub {
        constructor() { this.onload = null; this.onerror = null; this._src = ''; this.naturalWidth = 0; this.naturalHeight = 0; }
        set src(v) { this._src = v; const s = this; Promise.resolve().then(() => { s.naturalWidth = 800; s.naturalHeight = 600; if (s.onload) s.onload(); }); }
        get src() { return this._src; }
    }
    h.Image = ImageStub;
    h.indexedDB = { open() { const req = {}; Promise.resolve().then(() => { if (req.onerror) req.onerror(); }); return req; } };
    class XHRStub { send() {} open() {} addEventListener() {} }
    h.XMLHttpRequest = XHRStub;
    h.pristineXhrSend = XHRStub.prototype.send;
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
        Date: h.Date, // virtual clock for Date.now() (m-1295-4)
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

// Boot the real engine and settle init fully (bootstrap loop + delayed rescans).
async function boot(opts = {}) {
    const h = makeHarness(opts);
    const loaded = loadExtension(h);
    h.win = loaded.win;
    await wait(h, 11000); // bootstrap 26x200 + delayed rescans 1s/2s/4s + diag 5s
    h.perfNowCalls = 0;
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

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function boxes(h) { return h.doc.querySelectorAll('#pe-hover-box'); }
function theBox(h) { const b = boxes(h); return b.length ? b[0] : null; }
function assertVisible(h, why) {
    const b = theBox(h);
    assert(b, `${why}: expected a #pe-hover-box`);
    assert(b.classList.contains('pe-visible'), `${why}: box not pe-visible`);
    assert(b.style.visibility !== 'hidden', `${why}: box visibility:hidden`);
}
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
// USER-pin a visible box the way a real user does: click it (pointer on box).
function pinByClick(h) { const b = theBox(h); assert(b, 'pinByClick: no box'); b.dispatch('click', {}); }
// Hover an image post until the box is visible, parked at near coords (10,10)
// (within 150px of the stub box rect 100..400 x 100..300 — pin-abandon's
// distance rule must NOT fire; keep _mAt fresh with a mousemove).
async function hoverVisible(h) {
    const p = makeImgPost(h, 777001);
    F.mouseover(h, p.img);
    p.img.__hover = true; // pointer rests on the thumb — keep the 1.2s liveness
                          // watchdog out of the measurement (119-suite H2 pattern)
    await wait(h, 500);
    F.mousemove(h, h.doc.body, 10, 10);
    await wait(h, 100);
    assertVisible(h, 'hover setup');
    return p;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
const results = [];
const queue = [];
function t(id, name, fn) { queue.push({ id, name, fn }); }
const RED_MODE = process.env.RED === '1';
// Pre-change (6c19dec / QA-1295 RED): these must FAIL by assertion. The rest
// are non-regression guards (P4) / version guards (S2) / virtual-clock
// regression tests for the existing pin-abandon rule (A1, A2) and must PASS
// on 6c19dec as well.
const EXPECTED_FAIL_RED = new Set(['P1', 'P2', 'P3', 'S1', 'T1a', 'T1b', 'T1c', 'T1d', 'T2', 'U1']);

// ---------------------------------------------------------------------------
// P1 — M-1295-1 (click pin): user-pinned box survives document mouseout +
// box-leave past 350 ms AND 1500 ms.
// ---------------------------------------------------------------------------
t('P1', 'click-pinned box stays open past 350ms and 1500ms after pointer leaves (document mouseout + box mouseleave)', async () => {
    const h = await boot();
    await hoverVisible(h);
    pinByClick(h);
    const D = h.win.__PE_DEBUG__;
    assert(D && D.HOVER && D.STATE, 'engine debug hook (window.__PE_DEBUG__) missing');
    assert(D.HOVER._userPinned === true, 'click pin did not set HOVER._userPinned');
    assert(D.STATE.hoverPinned === true, 'click pin did not set STATE.hoverPinned');
    // Pointer leaves the box to the page: real browsers fire BOTH a document
    // mouseout and a box mouseleave for this single movement.
    F.mousemove(h, h.doc.body, 10, 10); // fresh coords, near the box (<150px)
    F.mouseout(h, theBox(h), h.doc.body);
    theBox(h).dispatch('mouseleave', {});
    await wait(h, 400); // > 350 ms
    assertVisible(h, 'user-pinned box closed within 350ms of pointer leave');
    assert(D.HOVER._userPinned === true, 'user pin lost while pointer off the box (350ms)');
    await wait(h, 1600); // total > 1500 ms
    assertVisible(h, 'user-pinned box closed within 1500ms of pointer leave');
    assert(D.HOVER._userPinned === true, 'user pin lost while pointer off the box (1500ms)');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// P2 — M-1295-1 (SPACE pin): SPACE pins as a USER pin (_userPinned === true)
// and the box survives leave past 350/1500 ms.
// ---------------------------------------------------------------------------
t('P2', 'SPACE-pinned box sets _userPinned and stays open past 350ms/1500ms after leave', async () => {
    const h = await boot();
    await hoverVisible(h);
    const D = h.win.__PE_DEBUG__;
    assert(D && D.HOVER && D.STATE, 'engine debug hook (window.__PE_DEBUG__) missing');
    // The engine's SPACE path pins when a video is present (currentVideo).
    // Mirror the real wiring the engine itself uses when a video box renders.
    const fakeVideo = { paused: true, isConnected: true, play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } };
    D.STATE.currentVideo = fakeVideo;
    F.key(h, ' ');
    assert(D.STATE.hoverPinned === true, 'SPACE did not pin the visible box');
    assert(theBox(h).classList.contains('pe-pinned'), 'SPACE did not add pe-pinned');
    assert(D.HOVER._userPinned === true, 'SPACE pin is not a USER pin (HOVER._userPinned !== true)');
    assert(fakeVideo.paused === false, 'SPACE did not start the video');
    // Pointer leaves the box + document mouseout fires.
    F.mousemove(h, h.doc.body, 10, 10);
    F.mouseout(h, theBox(h), h.doc.body);
    theBox(h).dispatch('mouseleave', {});
    await wait(h, 400); // > 350 ms
    assertVisible(h, 'SPACE-pinned box closed within 350ms of pointer leave');
    await wait(h, 1600); // total > 1500 ms
    assertVisible(h, 'SPACE-pinned box closed within 1500ms of pointer leave');
    assert(D.HOVER._userPinned === true, 'SPACE user pin lost while pointer off the box');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// P3 — M-1295-1 (window exit): a user-pinned box survives document mouseleave
// (pointer left the window) and is still dismissible by Escape (explicit close).
// ---------------------------------------------------------------------------
t('P3', 'user-pinned box survives document mouseleave; Escape still closes it', async () => {
    const h = await boot();
    await hoverVisible(h);
    pinByClick(h);
    F.mousemove(h, h.doc.body, 10, 10);
    F.docMouseLeave(h);
    await wait(h, 100);
    assertVisible(h, 'user-pinned box closed on document mouseleave');
    await wait(h, 1500); // still inside the 3500ms abandon window with near coords
    assertVisible(h, 'user-pinned box vanished after mouseleave without dismissal');
    F.key(h, 'Escape');
    const b = theBox(h);
    assert(b, 'Escape removed the box element entirely');
    assert(!b.classList.contains('pe-visible'), 'Escape left the box visible');
    assert(b.style.visibility === 'hidden', 'Escape did not set visibility:hidden');
});

// ---------------------------------------------------------------------------
// P4 — non-regression (contract test 1, second half): an AUTO-pinned box
// (tweet with video) still closes on pointer leave. Must pass on 6c19dec too.
// ---------------------------------------------------------------------------
t('P4', 'auto-pinned tweet box still closes on pointer leave (force-hide)', async () => {
    const h = await boot();
    h.routes.push(tweetRoute(h));
    const p = makeTweetPost(h, 111999333);
    F.mouseover(h, p.img);
    await wait(h, 900);
    assertVisiblePinnedTweet(h, 111999333);
    const D = h.win.__PE_DEBUG__;
    assert(D && D.HOVER, 'engine debug hook missing');
    assert(D.HOVER._userPinned === false, 'auto-pin incorrectly counted as user pin');
    F.mousemove(h, h.doc.body, 10, 10);
    F.mouseout(h, theBox(h), h.doc.body);
    theBox(h).dispatch('mouseleave', {});
    await wait(h, 600);
    assertHidden(h, 'auto-pinned box did not close on leave');
});

// ---------------------------------------------------------------------------
// S1 — m-1295-1: status bar removed from the DOM, then recreated via the
// engine's own sweep -> createStatusBar() must render non-blank HTML.
// ---------------------------------------------------------------------------
t('S1', 'status bar removed + recreated renders non-blank HTML (memo reset in createStatusBar)', async () => {
    const h = await boot();
    const bar = h.doc.getElementById('pe-status-bar');
    assert(bar, 'status bar missing after boot');
    assert(bar.innerHTML.includes('pe-pill-brand'), 'status bar blank after first render');
    bar.remove(); // the page removes it (React re-render, SPA cleanup, ...)
    assert(!h.doc.getElementById('pe-status-bar'), 'bar not removed');
    await wait(h, 30500); // the 30s sweep calls createStatusBar() when the bar is missing
    const bar2 = h.doc.getElementById('pe-status-bar');
    assert(bar2, 'sweep did not recreate the status bar');
    assert(bar2.innerHTML.includes('pe-pill-brand'), `recreated status bar is BLANK (innerHTML="${bar2.innerHTML.slice(0, 60)}")`);
});

// ---------------------------------------------------------------------------
// S2 — guard: version stays in sync (1.1.10 since job-1302; 1.1.9 in job-1300).
// ---------------------------------------------------------------------------
t('S2', 'version stays 1.1.10 in content.js + manifest.json (1.1.10 version-sync, job-1302)', () => {
    assert(/const VERSION = '1\.1\.10'/.test(contentSrc), 'content.js VERSION not 1.1.10');
    const man = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
    assert(man.version === '1.1.10', 'manifest version=' + man.version);
});

// ---------------------------------------------------------------------------
// T1a — m-1295-2: teardown removes the window 'error' listener.
// ---------------------------------------------------------------------------
t('T1a', 'teardown removes the window error listener', async () => {
    const h = await boot();
    assert((h.winL['error'] || []).length === 1, `expected 1 window error listener after boot, got ${(h.winL['error'] || []).length}`);
    const D = h.win.__PE_DEBUG__;
    assert(D && typeof D.teardown === 'function', 'teardown not exposed');
    D.teardown();
    assert((h.winL['error'] || []).length === 0, `window error listener survived teardown (${(h.winL['error'] || []).length} left)`);
});

// ---------------------------------------------------------------------------
// T1b — m-1295-2: teardown restores the console.error wrapper.
// ---------------------------------------------------------------------------
t('T1b', 'teardown restores the console.error wrapper', async () => {
    const h = await boot();
    assert(h.consoleStub.error !== h.pristineConsoleError, 'engine did not wrap console.error (test cannot prove restore)');
    const D = h.win.__PE_DEBUG__;
    D.teardown();
    assert(h.consoleStub.error === h.pristineConsoleError, 'console.error wrapper survived teardown');
});

// ---------------------------------------------------------------------------
// T1c — m-1295-2: teardown disconnects the IntersectionObserver and clears
// every pending _seenTimers entry (a dangling seen-timer must not fire after
// teardown).
// ---------------------------------------------------------------------------
t('T1c', 'teardown disconnects the IntersectionObserver and clears seen-timers', async () => {
    const h = await boot();
    const p = makeCommentsPost(h, 'seenR2A', 445566);
    const io = h.ioInstances[0];
    assert(io, 'engine created no IntersectionObserver (initSeenObserver not run?)');
    assert(io.disconnectCount === 0, 'io.disconnectCount not clean at start');
    // A post scrolled into view for 1s -> engine arms a _seenTimers entry.
    io.cb([{ target: p.post, isIntersecting: true }]);
    await wait(h, 500); // seen-timer fires at 1000ms — must NOT have fired yet
    assert(!p.post.classList.contains('pe-seen'), 'seen-timer fired before its 1s deadline');
    const D = h.win.__PE_DEBUG__;
    D.teardown();
    assert(io.disconnectCount >= 1, 'IntersectionObserver not disconnected by teardown');
    await wait(h, 2000); // past the 1s seen-timer deadline
    assert(!p.post.classList.contains('pe-seen'), 'a seen-timer FIRED after teardown (dangling timer)');
    assert(!D.STATE.seenIDs.has('seenR2A'), 'seenIDs mutated by a dangling timer after teardown');
});

// ---------------------------------------------------------------------------
// T1d — m-1295-2: teardown restores the XHR patch.
// ---------------------------------------------------------------------------
t('T1d', 'teardown restores the XMLHttpRequest send patch', async () => {
    const h = await boot();
    assert(h.XMLHttpRequest.prototype.send !== h.pristineXhrSend, 'engine did not patch XHR send (test cannot prove restore)');
    const D = h.win.__PE_DEBUG__;
    D.teardown();
    assert(h.XMLHttpRequest.prototype.send === h.pristineXhrSend, 'XHR send patch survived teardown');
});

// ---------------------------------------------------------------------------
// T2 — m-1295-2: teardown -> re-inject leaves exactly one engine (no listener
// accumulation), and teardown is idempotent (double call stays clean).
// ---------------------------------------------------------------------------
t('T2', 'teardown -> re-inject: exactly one engine, no error-listener accumulation; double teardown idempotent', async () => {
    const h = await boot();
    const D1 = h.win.__PE_DEBUG__;
    D1.teardown();
    const second = loadExtension(h);
    h.win2 = second.win;
    await wait(h, 11000);
    const D2 = h.win2.__PE_DEBUG__;
    assert(D2 && typeof D2.teardown === 'function', 're-injected engine did not boot');
    assert((h.winL['error'] || []).length === 1, `re-inject left ${(h.winL['error'] || []).length} window error listeners (expected 1)`);
    assert((h.docL['mouseover'] || []).length === 2, `re-inject left ${(h.docL['mouseover'] || []).length} document mouseover listeners (expected 2)`);
    assert(theBox(h), 're-injected engine has no hover box');
    assert(h.clock.activeIntervals() > 0, 're-injected engine has no intervals');
    D2.teardown();
    D2.teardown(); // idempotency: a second call must not throw or re-wrap
    assert((h.winL['error'] || []).length === 0, 'error listeners survived the second engine teardown');
    assert(h.consoleStub.error === h.pristineConsoleError, 'console.error not pristine after double teardown');
    assert(h.XMLHttpRequest.prototype.send === h.pristineXhrSend, 'XHR send not pristine after double teardown');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// U1 — m-1295-3: an unpinned box-leave hides on the 350 ms force-hide
// timeline (consistent with the document mouseout path, non-leaking),
// not the legacy 1500 ms soft hide.
// ---------------------------------------------------------------------------
t('U1', 'unpinned box-leave hides at the 350ms force-hide timeline, not 1500ms', async () => {
    const h = await boot();
    await hoverVisible(h);
    const D = h.win.__PE_DEBUG__;
    assert(D.STATE.hoverPinned === false, 'unpinned precondition');
    F.mousemove(h, h.doc.body, 10, 10);
    F.mouseout(h, theBox(h), h.doc.body);
    theBox(h).dispatch('mouseleave', {});
    await wait(h, 500); // > 350ms
    assertHidden(h, 'unpinned box still visible 500ms after box-leave (legacy 1500ms soft hide)');
    await wait(h, 1200); // > 1500ms — either timeline must have closed it
    assertHidden(h, 'unpinned box still visible 1700ms after box-leave');
});

// ---------------------------------------------------------------------------
// A1 — m-1295-4 (virtual Date.now): pin-abandon fires for a user-pinned box
// with the pointer FAR (>150px) away, only after the 3500ms abandon
// threshold, never before. Must pass on 6c19dec too (guards the dismissal
// path that M-1295-1 now relies on).
// ---------------------------------------------------------------------------
t('A1', 'virtual clock: pin-abandon (pointer far) dismisses after the 3500ms threshold, not before', async () => {
    const h = await boot();
    await hoverVisible(h);
    pinByClick(h);
    F.mousemove(h, h.doc.body, 800, 800); // far: >150px from the box rect
    await wait(h, 3000); // inside the abandon window — must NOT dismiss yet
    assertVisible(h, 'pin-abandon dismissed a user-pinned box BEFORE the 3500ms threshold');
    await wait(h, 3400); // > 3500ms of continuous far-pointer + one watchdog tick
    assertHidden(h, 'pin-abandon did not dismiss the abandoned user-pinned box');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// A2 — m-1295-4 (virtual Date.now): stale coords (no mousemove for >3500ms)
// count as "pointer gone" and dismiss a user-pinned box after the threshold.
// ---------------------------------------------------------------------------
t('A2', 'virtual clock: stale-coords pin-abandon dismisses after the threshold, not before', async () => {
    const h = await boot();
    await hoverVisible(h);
    pinByClick(h);
    // NO mousemove after the pin — coords go stale (>3500ms old) while the
    // pointer sits far from any real interaction.
    await wait(h, 3000); // mAt still fresh (<3500ms) — must NOT dismiss
    assertVisible(h, 'stale-coords abandon dismissed a user-pinned box too early');
    await wait(h, 7400); // mAt now >3500ms stale + abandon window + tick
    assertHidden(h, 'stale-coords pin-abandon did not dismiss the abandoned box');
    assert(h.timerThrows.length === 0, 'timer threw: ' + (h.timerThrows[0] && h.timerThrows[0].message));
});

// ---------------------------------------------------------------------------
// Report (118/119-suite conventions)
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
