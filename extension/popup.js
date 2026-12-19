(async function() {
  const manifest = chrome.runtime.getManifest();
  document.getElementById('version').textContent = 'v' + manifest.version;

  const SITE_RE = /^https?:\/\/((?:www\.)?greatawakening\.win|(?:www\.)?patriots\.win)(?:\/|$)/i;
  const DEFAULTS = {
    enabled: true, maxHours: 8, hideUpvoted: true, hideDownvoted: true, hoverZoom: true,
  };

  function asObject(v) {
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  }
  function asBool(v, def) {
    if (typeof v === 'boolean') return v;
    if (v === 1 || v === 'true' || v === '1') return true;
    if (v === 0 || v === 'false' || v === '0' || v === '') return false;
    return def;
  }
  function asHours(v) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULTS.maxHours;
  }
  function siteKeyFromUrl(url) {
    if (!url || !SITE_RE.test(url)) return null;
    return /patriots\.win/i.test(url) ? 'pdw' : 'gaw';
  }
  function readConfig(store, siteKey) {
    const keys = siteKey
      ? ['pe_config_' + siteKey, 'pe_config']
      : ['pe_config_gaw', 'pe_config_pdw', 'pe_config'];
    let raw = null;
    for (const k of keys) {
      const obj = asObject(store[k]);
      if (obj) { raw = obj; break; }
    }
    const src = raw || {};
    return {
      enabled: asBool(src.enabled, DEFAULTS.enabled),
      hideUpvoted: asBool(src.hideUpvoted, DEFAULTS.hideUpvoted),
      hideDownvoted: asBool(src.hideDownvoted, DEFAULTS.hideDownvoted),
      hoverZoom: asBool(src.hoverZoom, DEFAULTS.hoverZoom),
      maxHours: asHours(src.maxHours),
      _raw: src,
    };
  }
  function writeKeys(siteKey) {
    if (siteKey) return ['pe_config_' + siteKey];
    return ['pe_config_gaw', 'pe_config_pdw'];
  }

  function paintConfig(cfg) {
    document.getElementById('enabledToggle').checked = !!cfg.enabled;
    document.getElementById('hideUpToggle').checked = !!cfg.hideUpvoted;
    document.getElementById('hideDownToggle').checked = !!cfg.hideDownvoted;
    document.getElementById('hoverToggle').checked = !!cfg.hoverZoom;
    document.getElementById('hrsCount').textContent = cfg.maxHours + 'h';
    document.querySelectorAll('.hr-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.h) === Number(cfg.maxHours));
    });
  }

  let store = {};
  try {
    const snap = await chrome.storage.local.get(null);
    if (snap && typeof snap === 'object' && !Array.isArray(snap)) store = snap;
  } catch {}

  let tab = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs[0] ? tabs[0] : null;
  } catch {}

  const siteKey = siteKeyFromUrl(tab && tab.url);
  const liveTab = !!(tab && tab.id != null && siteKey);
  let cfg = readConfig(store, siteKey);
  paintConfig(cfg);

  const chip = document.getElementById('siteChip');
  chip.textContent = liveTab ? (siteKey === 'pdw' ? 'Live on PDW' : 'Live on GAW') : 'Active on GAW / PDW';

  async function persist(patch) {
    cfg = { ...cfg, ...patch };
    paintConfig(cfg);
    const payload = {};
    for (const key of writeKeys(siteKey)) {
      const prev = asObject(store[key]) || asObject(cfg._raw) || {};
      payload[key] = { ...prev, ...patch, safeMode: false };
      store[key] = payload[key];
    }
    cfg._raw = payload[writeKeys(siteKey)[0]] || cfg._raw;
    try { await chrome.storage.local.set(payload); } catch {}
    if (liveTab) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_SET_CONFIG', config: patch }); } catch {}
    }
  }

  document.getElementById('enabledToggle').onchange = (e) => persist({ enabled: !!e.target.checked });
  document.getElementById('hideUpToggle').onchange = (e) => persist({ hideUpvoted: !!e.target.checked });
  document.getElementById('hideDownToggle').onchange = (e) => persist({ hideDownvoted: !!e.target.checked });
  document.getElementById('hoverToggle').onchange = (e) => persist({ hoverZoom: !!e.target.checked });
  document.querySelectorAll('.hr-btn').forEach((b) => {
    b.onclick = () => persist({ maxHours: Number(b.dataset.h) });
  });
  document.getElementById('openSettings').onclick = async () => {
    if (liveTab) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_OPEN_SETTINGS' }); } catch {}
      window.close();
    }
  };
  document.getElementById('openHelp').onclick = async () => {
    if (liveTab) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_OPEN_HELP' }); } catch {}
      window.close();
    }
  };

  if (liveTab) {
    try {
      const status = await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_GET_STATUS' });
      if (status) {
        if (status.visible != null) document.getElementById('visCount').textContent = String(status.visible);
        if (status.hidden != null) document.getElementById('hidCount').textContent = String(status.hidden);
        if (status.maxHours != null) {
          cfg.maxHours = asHours(status.maxHours);
          paintConfig(cfg);
        }
        if (typeof status.enabled === 'boolean') {
          cfg.enabled = status.enabled;
          paintConfig(cfg);
        }
      }
    } catch {}
  }
})();
