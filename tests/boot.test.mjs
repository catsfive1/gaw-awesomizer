// tests/boot.test.mjs
//
// Boots the REAL content.js inside jsdom with a chrome.* shim.
// ZERO live network: fetch and FOXY_FETCH are stubbed to fail closed.
//
// Run: node --test tests/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const CONTENT = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');

function makeChrome(storageSeed = {}, opts = {}) {
  const store = { ...storageSeed };
  const listeners = [];
  const runtime = {
    id: 'test-extension-id',
    lastError: null,
    getManifest: () => ({ version: '1.1.10' }),
    sendMessage: (msg, cb) => {
      if (typeof opts.relay === 'function' && opts.relay(msg, cb)) return;
      if (typeof cb === 'function') cb({ ok: false, error: 'network', status: 0 });
    },
    onMessage: { addListener: (fn) => listeners.push(fn) },
  };
  return {
    store,
    runtime,
    listeners,
    chrome: {
      runtime,
      storage: {
        onChanged: { addListener: () => {} },
        local: {
          get: async (keys) => {
            if (keys == null) return { ...store };
            if (typeof keys === 'string') return { [keys]: store[keys] };
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) out[k] = store[k];
              return out;
            }
            return { ...store };
          },
          set: (obj, cb) => {
            if (opts.failWrites) {
              runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
              if (typeof cb === 'function') cb();
              runtime.lastError = null;
              return;
            }
            Object.assign(store, obj);
            if (typeof cb === 'function') cb();
          },
        },
      },
    },
  };
}

function stubNetwork(window) {
  window.fetch = async () => { throw new Error('offline test: fetch blocked'); };
  window.indexedDB = {
    open() {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: null };
      queueMicrotask(() => { if (req.onerror) req.onerror(); });
      return req;
    },
  };
  if (!window.IntersectionObserver) {
    window.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!window.MutationObserver) {
    window.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
  }
}

function feedHtml(n, ageHours = 1) {
  const dt = new Date(Date.now() - ageHours * 3600000).toISOString();
  let posts = '';
  for (let i = 0; i < n; i++) {
    posts += `<div class="post" data-id="${1000000 + i}" data-author="user${i}">
      <div class="vote">
        <a data-direction="up" href="#"><i class="vote-delta"></i></a>
        <span class="count">10</span>
        <a data-direction="down" href="#"><i class="vote-delta"></i></a>
      </div>
      <div class="thumb"><img src="https://media.scored.co/preview/x.png" width="66" height="66"></div>
      <div class="body"><div class="top"><a class="title" href="/p/uuid${i}/slug/">Post ${i} title</a></div>
      <div class="details"><time datetime="${dt}">${ageHours} hours</time> ago by <a href="/u/user${i}/">user${i}</a></div></div>
    </div>`;
  }
  return `<!DOCTYPE html><html><head></head><body><main>${posts}</main></body></html>`;
}

async function boot({ url = 'https://greatawakening.win/', html, storage = {}, claim = null, owner = null, failWrites = false, fetchImpl = null, preloadTimeoutMs = null, enableTestHook = true, relay = null } = {}) {
  const dom = new JSDOM(html || feedHtml(40, 1), {
    url,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  stubNetwork(window);
  const fetches = [];
  window.fetch = async (u, opts) => {
    fetches.push(String(u));
    if (typeof fetchImpl === 'function') return fetchImpl(u, opts);
    throw new Error('offline test: fetch blocked');
  };
  if (preloadTimeoutMs) window.__PE_PRELOAD_TIMEOUT_MS = preloadTimeoutMs;
  if (enableTestHook) window.__PE_ENABLE_TEST_HOOK__ = true;
  const bag = makeChrome(storage, { failWrites, relay });
  window.chrome = bag.chrome;
  if (claim) window.document.documentElement.setAttribute('data-pe-engine', claim);
  if (owner) window.document.documentElement.setAttribute('data-pe-owner', owner);
  const clickListeners = [];
  const origAdd = window.document.addEventListener.bind(window.document);
  window.document.addEventListener = function(type, fn, opts) {
    if (type === 'click') clickListeners.push({ fn, opts });
    return origAdd(type, fn, opts);
  };
  window.eval(CONTENT);
  const start = Date.now();
  while (Date.now() - start < 8000) {
    if (claim && claim !== 'awesomizer') break;
    if (!enableTestHook && window.document.getElementById('pe-status-bar')) break;
    if (window.document.getElementById('pe-status-bar')) break;
    if (window.document.querySelector('.post[data-pe-tweaked]')) break;
    await new Promise(r => setTimeout(r, 50));
  }
  // init() waits up to ~5s for posts; give the first scan a beat after hydrate.
  await new Promise(r => setTimeout(r, 250));
  return { dom, window, store: bag.store, runtime: bag.runtime, listeners: bag.listeners, fetches, clickListeners };
}

function shutdown(ctx) {
  try {
    const w = ctx.window;
    const last = w.setTimeout(() => {}, 0);
    for (let i = 0; i <= last; i++) { w.clearTimeout(i); w.clearInterval(i); }
  } catch {}
  try { ctx.window.close(); } catch {}
}

test('boot: feed page injects one status bar and one hover box', async () => {
  const ctx = await boot();
  const { window } = ctx;
  try {
    assert.equal(window.document.querySelectorAll('#pe-status-bar').length, 1);
    assert.equal(window.document.querySelectorAll('#pe-hover-box').length, 1);
    assert.equal(window.document.documentElement.getAttribute('data-pe-engine'), 'awesomizer');
  } finally { shutdown(ctx); }
});

test('boot: duplicate inject stands down and does not add a second hover box', async () => {
  const ctx = await boot();
  const { window } = ctx;
  try {
    window.__PE_INIT = false;
    window.eval(CONTENT);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(window.document.querySelectorAll('#pe-hover-box').length, 1);
    assert.equal(window.document.querySelectorAll('#pe-status-bar').length, 1);
  } finally { shutdown(ctx); }
});

test('boot: foreign engine claim stands down with no UI injection', async () => {
  const ctx = await boot({ claim: 'foxy' });
  const { window } = ctx;
  try {
    assert.equal(window.document.getElementById('pe-status-bar'), null);
    assert.equal(window.document.getElementById('pe-hover-box'), null);
    assert.equal(window.document.documentElement.getAttribute('data-pe-engine'), 'foxy');
  } finally { shutdown(ctx); }
});

test('boot: corrupted storage does not crash and defaults survive', async () => {
  const ctx = await boot({
    storage: {
      pe_config_gaw: 'totally-corrupt',
      pe_upvoted: null,
      pe_downvoted: { nope: true },
      pe_upvote_timestamps: 'bad',
      pe_read: 12,
      pe_read_timestamps: [['ok', 'nope']],
    },
  });
  const { window, store } = ctx;
  try {
    assert.equal(window.document.querySelectorAll('#pe-status-bar').length, 1);
    await new Promise(r => setTimeout(r, 50));
    if (store.pe_config_gaw && typeof store.pe_config_gaw === 'object') {
      assert.equal(typeof store.pe_config_gaw.maxHours, 'number');
    }
  } finally { shutdown(ctx); }
});

test('boot: /search?q=x does not hide old results', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/search?q=constitution',
    html: feedHtml(40, 48),
  });
  try {
    const hidden = ctx.window.document.querySelectorAll('.post.pe-hidden').length;
    assert.equal(hidden, 0, 'search results must stay visible');
  } finally { shutdown(ctx); }
});

test('boot: /SEARCH/ trailing uppercase path is gated', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/SEARCH/',
    html: feedHtml(40, 48),
  });
  try {
    assert.equal(ctx.window.document.querySelectorAll('.post.pe-hidden').length, 0);
  } finally { shutdown(ctx); }
});

test('boot: /p/ thread page does not hide the post', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/p/uuid0/slug/',
    html: feedHtml(40, 48),
  });
  try {
    const post = ctx.window.document.querySelector('.post');
    assert.ok(post);
    assert.equal(post.classList.contains('pe-hidden'), false);
  } finally { shutdown(ctx); }
});

test('boot: /P/ uppercase thread path is gated', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/P/uuid0/slug/',
    html: feedHtml(40, 48),
  });
  try {
    assert.equal(ctx.window.document.querySelector('.post').classList.contains('pe-hidden'), false);
  } finally { shutdown(ctx); }
});

test('boot: /u/ profile page does not hide old posts', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/',
    html: feedHtml(40, 48),
  });
  try {
    assert.equal(ctx.window.document.querySelectorAll('.post.pe-hidden').length, 0);
  } finally { shutdown(ctx); }
});

test('boot: feed page hides posts older than the default 8h filter', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/',
    html: feedHtml(40, 48),
  });
  try {
    const hidden = ctx.window.document.querySelectorAll('.post.pe-hidden').length;
    assert.ok(hidden > 0, 'old feed posts should hide');
  } finally { shutdown(ctx); }
});

test('boot: untrusted native click does not grant upvote grace', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/',
    html: feedHtml(40, 1),
    storage: { pe_config_gaw: { enabled: true, hideUpvoted: true, maxHours: 0, hideDownvoted: false } },
  });
  const { window } = ctx;
  try {
    const post = window.document.querySelector('.post');
    const up = post.querySelector('a[data-direction="up"]');
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    up.classList.add('active');
    await new Promise(r => setTimeout(r, 800));
    window.document.querySelector('main').appendChild(window.document.createElement('div'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(post.classList.contains('pe-hidden'), true, 'untrusted click must not mint a fresh grace timestamp');
  } finally { shutdown(ctx); }
});

test('boot: MJ-1 reload takes over a stale claim and restores one status bar', async () => {
  const ctx = await boot();
  const { window, runtime } = ctx;
  try {
    assert.equal(window.document.querySelectorAll('#pe-status-bar').length, 1);
    runtime.id = undefined;
    window.__PE_INIT = false;
    window.eval(CONTENT);
    const start = Date.now();
    while (Date.now() - start < 8000) {
      if (window.document.getElementById('pe-status-bar')) break;
      await new Promise(r => setTimeout(r, 50));
    }
    await new Promise(r => setTimeout(r, 250));
    assert.equal(window.document.querySelectorAll('#pe-status-bar').length, 1);
    assert.equal(window.document.documentElement.getAttribute('data-pe-engine'), 'awesomizer');
  } finally { shutdown(ctx); }
});

test('boot: MJ-2 SPA leave /u/ stops profile API fetches and removes counter', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/',
    html: feedHtml(40, 1),
  });
  const { window, fetches } = ctx;
  try {
    await new Promise(r => setTimeout(r, 700));
    const before = fetches.filter(u => u.includes('/api/v2/user/posts.json')).length;
    window.history.pushState({}, '', '/');
    await new Promise(r => setTimeout(r, 800));
    const after = fetches.filter(u => u.includes('/api/v2/user/posts.json')).length;
    assert.equal(after, before, 'leaving /u/ must stop profile API fetches');
    assert.equal(window.document.getElementById('pe-up-counter'), null);
    assert.equal(window.document.getElementById('pe-up-style'), null);
  } finally { shutdown(ctx); }
});

test('boot: MJ-2 SPA enter /u/ starts profile infinite scroll once', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/',
    html: feedHtml(40, 1),
  });
  const { window } = ctx;
  try {
    assert.equal(window.document.getElementById('pe-up-counter'), null);
    window.history.pushState({}, '', '/u/alice/');
    await new Promise(r => setTimeout(r, 700));
    assert.ok(window.document.getElementById('pe-up-style'), 'entering /u/ must start profile scroll');
  } finally { shutdown(ctx); }
});

test('boot: MJ-3 user-pinned hover survives idle pointer rest', async () => {
  const ctx = await boot();
  const { window } = ctx;
  try {
    const hover = window.__PE_TEST__.HOVER;
    hover.init();
    hover.box.classList.add('pe-visible');
    hover.box.innerHTML = '<div>pinned</div>';
    window.__PE_TEST__.STATE.hoverPinned = true;
    hover._userPinned = true;
    hover._pointerOverBox = true;
    hover.box.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }));
    await new Promise(r => setTimeout(r, 7600));
    assert.equal(hover.box.classList.contains('pe-visible'), true);
    assert.equal(window.__PE_TEST__.STATE.hoverPinned, true);
  } finally { shutdown(ctx); }
});

test('boot: MJ-4 preload timeout is not a permanent negative cache', async () => {
  const ctx = await boot({ preloadTimeoutMs: 40 });
  const { window } = ctx;
  try {
    const pending = [];
    window.Image = class {
      constructor() { this.naturalWidth = 400; this.naturalHeight = 300; }
      set src(v) { this._src = v; pending.push(this); }
      get src() { return this._src; }
    };
    const first = window.__PE_TEST__.preloadImage('https://media.scored.co/post/x.png');
    const timed = await first;
    assert.equal(timed.loaded, false);
    assert.equal(timed.timedOut, true);
    assert.equal(window.__PE_TEST__.cachedPreload('https://media.scored.co/post/x.png'), null);
    pending[0].onload();
    const late = window.__PE_TEST__.cachedPreload('https://media.scored.co/post/x.png');
    assert.equal(late.loaded, true);
  } finally { shutdown(ctx); }
});

test('boot: MJ-5 modified and middle clicks do not record votes', async () => {
  const ctx = await boot({
    storage: { pe_config_gaw: { enabled: true, hideUpvoted: true, maxHours: 0, hideDownvoted: false } },
  });
  const { window } = ctx;
  try {
    const post = window.document.querySelector('.post');
    const up = post.querySelector('a[data-direction="up"]');
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 1 }));
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true }));
    up.classList.add('active');
    await new Promise(r => setTimeout(r, 800));
    window.document.querySelector('main').appendChild(window.document.createElement('div'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(post.classList.contains('pe-hidden'), true);
  } finally { shutdown(ctx); }
});

test('boot: MN-1 mixed mutation batch still rescans a newly added post', async () => {
  const ctx = await boot();
  const { window } = ctx;
  try {
    const ui = window.document.createElement('div');
    ui.id = 'pe-snack';
    const post = window.document.createElement('div');
    post.className = 'post';
    post.setAttribute('data-id', '1999999');
    post.innerHTML = '<a class="title" href="/p/uuidNEW/slug/">Brand new</a><time datetime="' + new Date().toISOString() + '">1 hour</time>';
    const main = window.document.querySelector('main');
    main.appendChild(ui);
    main.appendChild(post);
    await new Promise(r => setTimeout(r, 400));
    assert.equal(post.dataset.peTweaked, '1');
  } finally { shutdown(ctx); }
});

test('boot: MN-3 storage write failure shows Settings not saved', async () => {
  const ctx = await boot({ failWrites: true });
  const { window } = ctx;
  try {
    window.__PE_TEST__.noticeSaveFailed();
    await new Promise(r => setTimeout(r, 30));
    const snack = window.document.getElementById('pe-snack');
    assert.ok(snack);
    assert.match(snack.textContent, /Settings not saved/);
  } finally { shutdown(ctx); }
});

test('boot: MN-4 malformed import JSON shows failure and does not throw', async () => {
  const ctx = await boot();
  const { window } = ctx;
  try {
    const before = window.__PE_TEST__.CONFIG.maxHours;
    const inputClick = window.HTMLInputElement.prototype.click;
    window.HTMLInputElement.prototype.click = function() {
      const file = new window.File(['{nope'], 'bad.json', { type: 'application/json' });
      Object.defineProperty(this, 'files', { value: [file] });
      this.onchange({ target: this });
    };
    window.__PE_TEST__.importConfig();
    await new Promise(r => setTimeout(r, 80));
    window.HTMLInputElement.prototype.click = inputClick;
    const snack = window.document.getElementById('pe-snack');
    assert.ok(snack);
    assert.match(snack.textContent, /Import failed/);
    assert.equal(window.__PE_TEST__.CONFIG.maxHours, before);
  } finally { shutdown(ctx); }
});

test('boot: fetch is never used against a live host', async () => {
  const ctx = await boot();
  try {
    await assert.rejects(() => ctx.window.fetch('https://greatawakening.win/'), /offline test/);
  } finally { shutdown(ctx); }
});

test('boot: MJ-2a delayed profile fetch after leaving /u/ appends 0 profile posts', async () => {
  let release;
  const held = new Promise(r => { release = r; });
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/',
    html: feedHtml(40, 1),
    fetchImpl: async (u) => {
      if (String(u).includes('/api/v2/user/posts.json')) {
        await held;
        return {
          ok: true,
          json: async () => ({ posts: [{ uuid: 'profX', id: 9, title: 'SHOULD NOT APPEND', created: 1, score: 1, comment_count: 0 }] }),
        };
      }
      throw new Error('offline test: fetch blocked');
    },
  });
  const { window, fetches } = ctx;
  try {
    const start = Date.now();
    while (Date.now() - start < 3000 && !fetches.some(u => u.includes('/api/v2/user/posts.json'))) {
      await new Promise(r => setTimeout(r, 40));
    }
    assert.ok(fetches.some(u => u.includes('/api/v2/user/posts.json')), 'profile fetch should start');
    window.history.pushState({}, '', '/');
    await new Promise(r => setTimeout(r, 400));
    release();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(window.document.querySelectorAll('.pe-api-post').length, 0);
    assert.equal([...window.document.querySelectorAll('.post')].some(p => (p.textContent || '').includes('SHOULD NOT APPEND')), false);
  } finally { shutdown(ctx); }
});

test('boot: MJ-2b pathname change without history methods tears down and restarts /u/ scroll', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/',
    html: feedHtml(40, 1),
  });
  const { window, dom } = ctx;
  try {
    await new Promise(r => setTimeout(r, 400));
    assert.ok(window.document.getElementById('pe-up-style'));
    const push = window.history.pushState;
    const replace = window.history.replaceState;
    dom.reconfigure({ url: 'https://greatawakening.win/' });
    assert.equal(window.history.pushState, push);
    assert.equal(window.history.replaceState, replace);
    await new Promise(r => setTimeout(r, 500));
    assert.equal(window.location.pathname, '/');
    assert.equal(window.document.getElementById('pe-up-style'), null);
    assert.equal(window.document.getElementById('pe-up-counter'), null);
    dom.reconfigure({ url: 'https://greatawakening.win/u/bob/' });
    await new Promise(r => setTimeout(r, 500));
    assert.ok(window.document.getElementById('pe-up-style'), 're-entering /u/ without history methods must restart scroll');
  } finally { shutdown(ctx); }
});

test('boot: MN-5 spoofed data-pe-owner without a live owner does not disable the extension', async () => {
  const ctx = await boot({ claim: 'awesomizer', owner: 'spoofed-page-script' });
  try {
    assert.equal(ctx.window.document.querySelectorAll('#pe-status-bar').length, 1);
    assert.notEqual(ctx.window.document.documentElement.getAttribute('data-pe-owner'), 'spoofed-page-script');
  } finally { shutdown(ctx); }
});

test('boot: MN-6 production build does not expose __PE_TEST__', async () => {
  const ctx = await boot({ enableTestHook: false });
  try {
    assert.equal(ctx.window.__PE_TEST__, undefined);
    assert.equal(ctx.window.document.querySelectorAll('#pe-status-bar').length, 1);
  } finally { shutdown(ctx); }
});

test('boot: MN-6 trusted unmodified left click records upvote grace', async () => {
  const ctx = await boot({
    storage: { pe_config_gaw: { enabled: true, hideUpvoted: true, maxHours: 0, hideDownvoted: false } },
  });
  const { window } = ctx;
  try {
    const post = window.document.querySelector('.post');
    const up = post.querySelector('a[data-direction="up"]');
    window.__PE_TEST__.onNativeVoteClick({
      isTrusted: true, button: 0, target: up,
      ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    });
    up.classList.add('active');
    await new Promise(r => setTimeout(r, 800));
    window.document.querySelector('main').appendChild(window.document.createElement('div'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(post.classList.contains('pe-hidden'), false, 'trusted click + .active must keep grace');
    assert.equal(window.__PE_TEST__.STATE.upvotedIDs.has('uuid0'), true);
    const ts = window.__PE_TEST__.STATE.upvoteTimestamps.get('uuid0');
    assert.ok(ts && Date.now() - ts < 5000);
  } finally { shutdown(ctx); }
});

test('boot: MN-8 document click listener is registered and fires onNativeVoteClick', async () => {
  const ctx = await boot();
  const { window, clickListeners } = ctx;
  try {
    const registered = clickListeners.find(l => l.fn === window.__PE_TEST__.onNativeVoteClick);
    assert.ok(registered, 'onNativeVoteClick must be registered on document');
    assert.equal(registered.opts, true);
    const before = window.__PE_TEST__.getNativeVoteClickFires();
    const up = window.document.querySelector('.post a[data-direction="up"]');
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(window.__PE_TEST__.getNativeVoteClickFires(), before + 1);
  } finally { shutdown(ctx); }
});

test('boot: MN-7 inflight profile loader is removed after leaving /u/', async () => {
  let release;
  const held = new Promise(r => { release = r; });
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/',
    html: feedHtml(40, 1),
    fetchImpl: async (u) => {
      if (String(u).includes('/api/v2/user/posts.json')) {
        await held;
        return { ok: true, json: async () => ({ posts: [] }) };
      }
      throw new Error('offline test: fetch blocked');
    },
  });
  const { window, fetches } = ctx;
  try {
    const start = Date.now();
    while (Date.now() - start < 3000 && !fetches.some(u => u.includes('/api/v2/user/posts.json'))) {
      await new Promise(r => setTimeout(r, 40));
    }
    assert.ok(window.document.querySelector('.pe-up-loader'), 'loader should be visible while fetch is held');
    window.history.pushState({}, '', '/');
    await new Promise(r => setTimeout(r, 400));
    release();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(window.document.querySelectorAll('.pe-up-loader').length, 0);
  } finally { shutdown(ctx); }
});

test('boot: popup FOXY_GET_STATUS and FOXY_SET_CONFIG talk to the live tab', async () => {
  const ctx = await boot({
    storage: { pe_config_gaw: { enabled: true, hideUpvoted: true, maxHours: 8, hideDownvoted: true } },
  });
  const { window, listeners } = ctx;
  try {
    assert.ok(listeners.length >= 1, 'content script should register a runtime message listener');
    const handler = listeners[listeners.length - 1];
    const status = await new Promise((resolve) => {
      handler({ type: 'FOXY_GET_STATUS' }, {}, resolve);
    });
    assert.equal(status.enabled, true);
    assert.equal(typeof status.visible, 'number');
    assert.equal(typeof status.hidden, 'number');
    assert.equal(status.maxHours, 8);
    const applied = await new Promise((resolve) => {
      handler({ type: 'FOXY_SET_CONFIG', config: { enabled: false, maxHours: 2 } }, {}, resolve);
    });
    assert.equal(applied.ok, true);
    const after = await new Promise((resolve) => {
      handler({ type: 'FOXY_GET_STATUS' }, {}, resolve);
    });
    assert.equal(after.enabled, false);
    assert.equal(after.maxHours, 2);
  } finally { shutdown(ctx); }
});

function commentRelay(msg, cb) {
  if (!msg || msg.type !== 'FOXY_FETCH') return false;
  const url = String(msg.url || '');
  if (url.includes('comments=true')) {
    cb({
      status: 200,
      kind: 'json',
      text: JSON.stringify({
        comments: [{ author: 'bob', score: 7, raw_content: 'Hovered profile comment preview text', comment_parent_id: 0 }],
      }),
    });
    return true;
  }
  if (/\/p\//.test(url)) {
    cb({ status: 200, kind: 'html', text: '<html><body>{"id": 4242424}</body></html>' });
    return true;
  }
  return false;
}

function profilePostHtml({ linkedCount = true, commentRow = false } = {}) {
  const count = linkedCount
    ? '<a class="comments" href="/p/uuidProf/slug/">6 comments</a>'
    : '<span class="comment-count">6 comments</span>';
  if (commentRow) {
    return `<!DOCTYPE html><html><head></head><body><main>
      <div class="comment">
        <a href="/p/uuidProf/slug/99">parent post</a>
        <div class="body">a profile comment body</div>
        ${count}
      </div>
    </main></body></html>`;
  }
  return `<!DOCTYPE html><html><head></head><body><main>
    <div class="post" data-id="4242424" data-author="alice">
      <div class="body">
        <a class="title" href="/p/uuidProf/slug/">Profile post title</a>
        <div class="details">${count}</div>
      </div>
    </div>
  </main></body></html>`;
}

async function waitForHoverBox(window) {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    if (window.document.getElementById('pe-hover-box') && window.__PE_TEST__ && window.__PE_TEST__.HOVER) return;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error('hover box never initialized');
}

async function hoverAndWaitForComments(window, el) {
  el.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true, clientX: 24, clientY: 24 }));
  const start = Date.now();
  while (Date.now() - start < 2500) {
    const box = window.document.getElementById('pe-hover-box');
    const text = box ? (box.textContent || '') : '';
    if (text.includes('Hovered profile comment preview text') || text.includes('TOP ')) return text;
    await new Promise(r => setTimeout(r, 40));
  }
  const box = window.document.getElementById('pe-hover-box');
  return box ? (box.textContent || '') : '';
}

test('boot: /u/<name> comment-count hover opens the same comments preview as the feed', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/?tab=posts#top',
    html: profilePostHtml({ linkedCount: true }),
    relay: commentRelay,
  });
  const { window } = ctx;
  try {
    await waitForHoverBox(window);
    const link = window.document.querySelector('a.comments');
    assert.ok(link);
    const text = await hoverAndWaitForComments(window, link);
    assert.match(text, /Hovered profile comment preview text/);
  } finally { shutdown(ctx); }
});

test('boot: /u/<name>/posts unlinked comment count still opens the comments preview', async () => {
  const ctx = await boot({
    url: 'https://patriots.win/u/alice/posts',
    html: profilePostHtml({ linkedCount: false }),
    relay: commentRelay,
  });
  const { window } = ctx;
  try {
    await waitForHoverBox(window);
    const count = window.document.querySelector('.comment-count');
    const text = await hoverAndWaitForComments(window, count);
    assert.match(text, /Hovered profile comment preview text/);
  } finally { shutdown(ctx); }
});

test('boot: /u/<name>/comments comment-count hover resolves the parent post', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/u/alice/comments?sort=new#list',
    html: profilePostHtml({ linkedCount: true, commentRow: true }),
    relay: commentRelay,
  });
  const { window } = ctx;
  try {
    await waitForHoverBox(window);
    const link = window.document.querySelector('a.comments');
    const text = await hoverAndWaitForComments(window, link);
    assert.match(text, /Hovered profile comment preview text/);
  } finally { shutdown(ctx); }
});

test('boot: feed comment-count hover still works and post titles still do not open comments', async () => {
  const html = `<!DOCTYPE html><html><head></head><body><main>
    <div class="post" data-id="4242424" data-author="alice">
      <div class="thumb"><img src="https://media.scored.co/preview/x.png" width="66" height="66"></div>
      <div class="body">
        <a class="title" href="/p/uuidProf/slug/">Feed post title</a>
        <a class="comments" href="/p/uuidProf/slug/">6 comments</a>
      </div>
    </div>
  </main></body></html>`;
  const ctx = await boot({ url: 'https://greatawakening.win/', html, relay: commentRelay });
  const { window } = ctx;
  try {
    await waitForHoverBox(window);
    const title = window.document.querySelector('a.title');
    title.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true, clientX: 24, clientY: 24 }));
    await new Promise(r => setTimeout(r, 350));
    const box = window.document.getElementById('pe-hover-box');
    assert.equal((box.textContent || '').includes('Hovered profile comment preview text'), false);
    const text = await hoverAndWaitForComments(window, window.document.querySelector('a.comments'));
    assert.match(text, /Hovered profile comment preview text/);
  } finally { shutdown(ctx); }
});
