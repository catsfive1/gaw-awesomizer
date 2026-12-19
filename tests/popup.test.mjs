// tests/popup.test.mjs
//
// Offline popup tests: no interstitial, storage-backed controls on any tab,
// live GAW/PDW status when the content script answers.
//
// Run: node --test tests/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const HTML = readFileSync(new URL('../extension/popup.html', import.meta.url), 'utf8');
const JS = readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');

function makeChrome({ url, store = {}, status = null, sendFail = false } = {}) {
  const writes = [];
  const messages = [];
  const chrome = {
    runtime: {
      lastError: null,
      getManifest: () => ({ version: '1.1.9' }),
    },
    tabs: {
      query: async () => [{ id: 7, url }],
      sendMessage: async (tabId, msg) => {
        messages.push({ tabId, msg });
        if (sendFail) throw new Error('no receiver');
        if (msg.type === 'FOXY_GET_STATUS') return status;
        if (msg.type === 'FOXY_SET_CONFIG') return { ok: true, ...msg.config };
        return { ok: true };
      },
      create: () => { throw new Error('popup must not open interstitial navigation'); },
    },
    storage: {
      local: {
        get: async () => ({ ...store }),
        set: async (obj) => { writes.push(obj); Object.assign(store, obj); },
      },
    },
  };
  return { chrome, store, writes, messages };
}

async function openPopup(opts) {
  const bag = makeChrome(opts);
  const dom = new JSDOM(HTML, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only' });
  const { window } = dom;
  window.chrome = bag.chrome;
  window.close = () => {};
  window.eval(JS);
  const start = Date.now();
  while (Date.now() - start < 1500) {
    const wired = typeof window.document.getElementById('enabledToggle')?.onchange === 'function';
    const versioned = window.document.getElementById('version')?.textContent === 'v1.1.9';
    if (wired && versioned) break;
    await new Promise(r => setTimeout(r, 20));
  }
  await new Promise(r => setTimeout(r, 40));
  return { dom, window, ...bag };
}

test('popup source no longer contains the off-site interstitial', () => {
  assert.doesNotMatch(HTML, /GAW Awesomizer runs on greatawakening\.win and patriots\.win/);
  assert.doesNotMatch(JS, /GAW Awesomizer runs on greatawakening\.win and patriots\.win/);
  assert.doesNotMatch(JS, /renderNotOnSite/);
  assert.doesNotMatch(JS, /Go to greatawakening\.win/);
  assert.doesNotMatch(HTML, /Go to patriots\.win/);
});

test('popup on a non-GAW tab renders full controls and saves settings', async () => {
  const ctx = await openPopup({
    url: 'https://example.com/',
    store: { pe_config_gaw: { enabled: true, maxHours: 4, hideUpvoted: false, hideDownvoted: true, hoverZoom: true } },
  });
  const { window, writes } = ctx;
  try {
    assert.equal(window.document.getElementById('siteChip').textContent, 'Active on GAW / PDW');
    assert.ok(window.document.getElementById('enabledToggle'));
    assert.ok(window.document.getElementById('hideUpToggle'));
    assert.ok(window.document.getElementById('openSettings'));
    assert.equal(window.document.getElementById('hideUpToggle').checked, false);
    assert.equal(window.document.getElementById('hrsCount').textContent, '4h');
    window.document.getElementById('enabledToggle').checked = false;
    window.document.getElementById('enabledToggle').onchange({ target: window.document.getElementById('enabledToggle') });
    await new Promise(r => setTimeout(r, 30));
    assert.ok(writes.length >= 1);
    assert.equal(writes[0].pe_config_gaw.enabled, false);
    assert.equal(writes[0].pe_config_pdw.enabled, false);
  } finally {
    try { window.close(); } catch {}
  }
});

test('popup on a GAW tab renders live status and pushes setting updates', async () => {
  const ctx = await openPopup({
    url: 'https://greatawakening.win/',
    store: { pe_config_gaw: { enabled: true, maxHours: 8 } },
    status: { enabled: true, visible: 12, hidden: 5, maxHours: 8 },
  });
  const { window, messages, writes } = ctx;
  try {
    assert.equal(window.document.getElementById('siteChip').textContent, 'Live on GAW');
    assert.equal(window.document.getElementById('visCount').textContent, '12');
    assert.equal(window.document.getElementById('hidCount').textContent, '5');
    window.document.querySelector('.hr-btn[data-h="2"]').click();
    await new Promise(r => setTimeout(r, 30));
    assert.ok(writes.some(w => w.pe_config_gaw && w.pe_config_gaw.maxHours === 2));
    assert.ok(messages.some(m => m.msg.type === 'FOXY_GET_STATUS'));
    assert.ok(messages.some(m => m.msg.type === 'FOXY_SET_CONFIG' && m.msg.config.maxHours === 2));
  } finally {
    try { window.close(); } catch {}
  }
});

test('popup on a PDW /u/ tab still renders controls instead of the interstitial', async () => {
  const ctx = await openPopup({
    url: 'https://patriots.win/u/alice/',
    status: { enabled: true, visible: 3, hidden: 0, maxHours: 8 },
  });
  try {
    assert.equal(ctx.window.document.getElementById('siteChip').textContent, 'Live on PDW');
    assert.ok(ctx.window.document.getElementById('enabledToggle'));
    assert.doesNotMatch(ctx.window.document.body.textContent, /Open either site/);
  } finally {
    try { ctx.window.close(); } catch {}
  }
});
