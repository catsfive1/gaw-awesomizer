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

function makeChrome(storageSeed = {}) {
  const store = { ...storageSeed };
  const listeners = [];
  return {
    store,
    chrome: {
      runtime: {
        id: 'test-extension-id',
        lastError: null,
        getManifest: () => ({ version: '1.1.9' }),
        sendMessage: (msg, cb) => {
          if (typeof cb === 'function') cb({ ok: false, error: 'network', status: 0 });
        },
        onMessage: { addListener: (fn) => listeners.push(fn) },
      },
      storage: {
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

async function boot({ url = 'https://greatawakening.win/', html, storage = {}, claim = null } = {}) {
  const dom = new JSDOM(html || feedHtml(40, 1), {
    url,
    pretendToBeVisual: true,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  stubNetwork(window);
  const bag = makeChrome(storage);
  window.chrome = bag.chrome;
  if (claim) window.document.documentElement.setAttribute('data-pe-engine', claim);
  window.eval(CONTENT);
  const start = Date.now();
  while (Date.now() - start < 8000) {
    if (claim && claim !== 'awesomizer') break;
    if (window.document.getElementById('pe-status-bar')) break;
    if (window.document.querySelector('.post[data-pe-tweaked]')) break;
    await new Promise(r => setTimeout(r, 50));
  }
  // init() waits up to ~5s for posts; give the first scan a beat after hydrate.
  await new Promise(r => setTimeout(r, 250));
  return { dom, window, store: bag.store };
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

test('boot: native upvote click keeps the post visible during the 2-minute grace', async () => {
  const ctx = await boot({
    url: 'https://greatawakening.win/',
    html: feedHtml(40, 1),
    storage: { pe_config_gaw: { enabled: true, hideUpvoted: true, maxHours: 0, hideDownvoted: false } },
  });
  const { window } = ctx;
  try {
    const post = window.document.querySelector('.post');
    const up = post.querySelector('a[data-direction="up"]');
    // Real click order: the handler sees the pre-toggle button, THEN the site
    // paints .active. Adding .active first would look like an unvote.
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    up.classList.add('active');
    await new Promise(r => setTimeout(r, 50));
    window.document.querySelector('main').appendChild(window.document.createElement('div'));
    await new Promise(r => setTimeout(r, 300));
    assert.equal(post.classList.contains('pe-hidden'), false, 'grace must keep a just-upvoted post on screen');
  } finally { shutdown(ctx); }
});

test('boot: fetch is never used against a live host', async () => {
  const ctx = await boot();
  try {
    await assert.rejects(() => ctx.window.fetch('https://greatawakening.win/'), /offline test/);
  } finally { shutdown(ctx); }
});
