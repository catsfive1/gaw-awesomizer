// tests/popup.test.mjs
//
// Offline popup tests: no interstitial, storage-backed controls on any tab,
// live GAW/PDW status only after a content-script reply, disabled in-page
// actions when the tab cannot answer, and visible save-failure recovery.
//
// Run: node --test tests/*.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const HTML = readFileSync(new URL('../extension/popup.html', import.meta.url), 'utf8');
const JS = readFileSync(new URL('../extension/popup.js', import.meta.url), 'utf8');

function makeChrome({
  url,
  store = {},
  status = null,
  sendFail = false,
  failWrites = false,
  missingTab = false,
} = {}) {
  const writes = [];
  const messages = [];
  const chrome = {
    runtime: {
      lastError: null,
      getManifest: () => ({ version: '1.1.10' }),
    },
    tabs: {
      query: async () => (missingTab ? [{}] : [{ id: 7, url }]),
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
        set: async (obj) => {
          if (failWrites) {
            chrome.runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
            return;
          }
          writes.push(obj);
          Object.assign(store, obj);
        },
      },
    },
  };
  return { chrome, store, writes, messages };
}

async function openPopup(opts = {}) {
  const bag = makeChrome(opts);
  const dom = new JSDOM(HTML, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only' });
  const { window } = dom;
  window.chrome = bag.chrome;
  let closed = false;
  window.close = () => { closed = true; };
  window.eval(JS);
  const start = Date.now();
  while (Date.now() - start < 1500) {
    const wired = typeof window.document.getElementById('enabledToggle')?.onchange === 'function';
    const versioned = window.document.getElementById('version')?.textContent === 'v1.1.10';
    if (wired && versioned) break;
    await new Promise(r => setTimeout(r, 20));
  }
  const siteUrl = typeof opts.url === 'string' && /greatawakening\.win|patriots\.win/i.test(opts.url);
  if (siteUrl) {
    const waitStart = Date.now();
    while (Date.now() - waitStart < 1500) {
      const chip = window.document.getElementById('siteChip')?.textContent || '';
      const hint = window.document.getElementById('tabHint');
      if (chip.startsWith('Live on ') || (hint && !hint.hidden && hint.textContent)) break;
      await new Promise(r => setTimeout(r, 20));
    }
  } else {
    await new Promise(r => setTimeout(r, 40));
  }
  return { dom, window, closed: () => closed, ...bag };
}

function assertPageActionsDisabled(window, hint) {
  const settings = window.document.getElementById('openSettings');
  const help = window.document.getElementById('openHelp');
  assert.equal(settings.disabled, true);
  assert.equal(help.disabled, true);
  assert.equal(settings.title, hint);
  assert.equal(help.title, hint);
  if (hint === 'Open greatawakening.win or patriots.win to use these') {
    assert.equal(window.document.getElementById('actionHint').hidden, false);
    assert.equal(window.document.getElementById('actionHint').textContent, hint);
  } else {
    assert.equal(window.document.getElementById('tabHint').hidden, false);
    assert.equal(window.document.getElementById('tabHint').textContent, hint);
  }
}

test('popup source no longer contains the off-site interstitial', () => {
  assert.doesNotMatch(HTML, /GAW Awesomizer runs on greatawakening\.win and patriots\.win/);
  assert.doesNotMatch(JS, /GAW Awesomizer runs on greatawakening\.win and patriots\.win/);
  assert.doesNotMatch(JS, /renderNotOnSite/);
  assert.doesNotMatch(JS, /Go to greatawakening\.win/);
  assert.doesNotMatch(HTML, /Go to patriots\.win/);
});

test('popup toggles have labels, aria-labels, and a focus-visible outline', () => {
  for (const id of ['enabledToggle', 'hideUpToggle', 'hideDownToggle', 'hoverToggle']) {
    assert.match(HTML, new RegExp(`for="${id}"`));
    assert.match(HTML, new RegExp(`id="${id}"[^>]*aria-label=`));
  }
  assert.match(HTML, /:focus-visible/);
  assert.match(HTML, /outline:\s*2px solid #0f62fe/);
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

test('MJ-1: off-site in-page action buttons are disabled and never silently no-op', async () => {
  const ctx = await openPopup({ url: 'https://example.com/' });
  const { window, messages } = ctx;
  try {
    assertPageActionsDisabled(window, 'Open greatawakening.win or patriots.win to use these');
    window.document.getElementById('openSettings').onclick();
    window.document.getElementById('openHelp').onclick();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(ctx.closed(), false);
    assert.equal(messages.length, 0);
    assert.equal(window.document.getElementById('enabledToggle').disabled, false);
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
    assert.equal(window.document.getElementById('openSettings').disabled, false);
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

test('MJ-2: failed storage write reverts the control and shows Settings not saved', async () => {
  const ctx = await openPopup({
    url: 'https://example.com/',
    store: { pe_config_gaw: { enabled: true, maxHours: 8, hideUpvoted: true, hideDownvoted: true, hoverZoom: true } },
    failWrites: true,
  });
  const { window } = ctx;
  try {
    const toggle = window.document.getElementById('enabledToggle');
    assert.equal(toggle.checked, true);
    toggle.checked = false;
    await toggle.onchange({ target: toggle });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(toggle.checked, true);
    assert.equal(window.document.getElementById('saveError').classList.contains('show'), true);
    assert.equal(window.document.getElementById('saveError').textContent, 'Settings not saved');
    assert.match(HTML, /\.save-error[\s\S]*border:\s*1px solid var\(--red\)/);
  } finally {
    try { window.close(); } catch {}
  }
});

test('MJ-3: unresponsive GAW tab does not claim Live and keeps storage controls usable', async () => {
  const ctx = await openPopup({
    url: 'https://greatawakening.win/',
    store: { pe_config_gaw: { enabled: true, maxHours: 4 } },
    sendFail: true,
  });
  const { window, writes } = ctx;
  try {
    assert.notEqual(window.document.getElementById('siteChip').textContent, 'Live on GAW');
    assert.equal(window.document.getElementById('tabHint').hidden, false);
    assert.equal(window.document.getElementById('tabHint').textContent, 'GAW tab not loaded — reload page');
    assertPageActionsDisabled(window, 'GAW tab not loaded — reload page');
    window.document.getElementById('openSettings').onclick();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(ctx.closed(), false);
    assert.equal(window.document.getElementById('hrsCount').textContent, '4h');
    window.document.querySelector('.hr-btn[data-h="2"]').click();
    await new Promise(r => setTimeout(r, 30));
    assert.ok(writes.some(w => w.pe_config_gaw && w.pe_config_gaw.maxHours === 2));
  } finally {
    try { window.close(); } catch {}
  }
});

test('MJ-3: empty GAW status reply is treated as tab not loaded', async () => {
  const ctx = await openPopup({
    url: 'https://greatawakening.win/',
    status: {},
  });
  try {
    assert.notEqual(ctx.window.document.getElementById('siteChip').textContent, 'Live on GAW');
    assert.equal(ctx.window.document.getElementById('tabHint').textContent, 'GAW tab not loaded — reload page');
    assert.equal(ctx.window.document.getElementById('openSettings').disabled, true);
  } finally {
    try { ctx.window.close(); } catch {}
  }
});

test('MN-1: off-site popup notes when GAW and PDW stored settings differ', async () => {
  const ctx = await openPopup({
    url: 'https://example.com/',
    store: {
      pe_config_gaw: { enabled: true, maxHours: 4, hideUpvoted: true, hideDownvoted: true, hoverZoom: true },
      pe_config_pdw: { enabled: false, maxHours: 12, hideUpvoted: false, hideDownvoted: true, hoverZoom: true },
    },
  });
  try {
    assert.equal(ctx.window.document.getElementById('hrsCount').textContent, '4h');
    assert.equal(ctx.window.document.getElementById('divergeNote').hidden, false);
    assert.equal(ctx.window.document.getElementById('divergeNote').textContent, 'Showing GAW settings; changes apply to both');
  } finally {
    try { ctx.window.close(); } catch {}
  }
});

test('popup on chrome:// and missing tab URL still renders storage-backed controls', async () => {
  const chromeTab = await openPopup({
    url: 'chrome://extensions/',
    store: { pe_config_gaw: { enabled: false, maxHours: 2 } },
  });
  try {
    assert.equal(chromeTab.window.document.getElementById('siteChip').textContent, 'Active on GAW / PDW');
    assert.equal(chromeTab.window.document.getElementById('enabledToggle').checked, false);
    assert.equal(chromeTab.window.document.getElementById('hrsCount').textContent, '2h');
    assertPageActionsDisabled(chromeTab.window, 'Open greatawakening.win or patriots.win to use these');
  } finally {
    try { chromeTab.window.close(); } catch {}
  }

  const missing = await openPopup({
    missingTab: true,
    store: { pe_config_gaw: { enabled: true, maxHours: 12 } },
  });
  try {
    assert.equal(missing.window.document.getElementById('siteChip').textContent, 'Active on GAW / PDW');
    assert.equal(missing.window.document.getElementById('hrsCount').textContent, '12h');
    assert.ok(missing.window.document.getElementById('enabledToggle'));
    assertPageActionsDisabled(missing.window, 'Open greatawakening.win or patriots.win to use these');
  } finally {
    try { missing.window.close(); } catch {}
  }
});

test('popup recovers from corrupt storage and still saves a valid config', async () => {
  const ctx = await openPopup({
    url: 'https://example.com/',
    store: {
      pe_config_gaw: 'totally-corrupt',
      pe_config_pdw: ['nope'],
      pe_config: null,
    },
  });
  const { window, writes } = ctx;
  try {
    assert.equal(window.document.getElementById('enabledToggle').checked, true);
    assert.equal(window.document.getElementById('hrsCount').textContent, '8h');
    window.document.getElementById('hideUpToggle').checked = false;
    await window.document.getElementById('hideUpToggle').onchange({
      target: window.document.getElementById('hideUpToggle'),
    });
    await new Promise(r => setTimeout(r, 30));
    assert.ok(writes.length >= 1);
    assert.equal(writes[0].pe_config_gaw.hideUpvoted, false);
    assert.equal(typeof writes[0].pe_config_gaw, 'object');
  } finally {
    try { window.close(); } catch {}
  }
});
