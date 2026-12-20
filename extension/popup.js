(async function() {
  const manifest = chrome.runtime.getManifest();
  document.getElementById('version').textContent = 'v' + manifest.version;

  const SITE_RE = /^https?:\/\/((?:www\.)?greatawakening\.win|(?:www\.)?patriots\.win)(?:\/|$)/i;
  const DEFAULTS = {
    enabled: true, maxHours: 8, hideUpvoted: true, hideDownvoted: true, hoverZoom: true,
  };
  const OFFSITE_HINT = 'Open greatawakening.win or patriots.win to use these';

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
    if (!url || typeof url !== 'string' || !SITE_RE.test(url)) return null;
    return /patriots\.win/i.test(url) ? 'pdw' : 'gaw';
  }
  function normalizeConfig(raw) {
    const src = asObject(raw) || {};
    return {
      enabled: asBool(src.enabled, DEFAULTS.enabled),
      hideUpvoted: asBool(src.hideUpvoted, DEFAULTS.hideUpvoted),
      hideDownvoted: asBool(src.hideDownvoted, DEFAULTS.hideDownvoted),
      hoverZoom: asBool(src.hoverZoom, DEFAULTS.hoverZoom),
      maxHours: asHours(src.maxHours),
      _raw: src,
    };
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
    return normalizeConfig(raw);
  }
  function configsDiffer(a, b) {
    const left = normalizeConfig(a);
    const right = normalizeConfig(b);
    return left.enabled !== right.enabled
      || left.hideUpvoted !== right.hideUpvoted
      || left.hideDownvoted !== right.hideDownvoted
      || left.hoverZoom !== right.hoverZoom
      || left.maxHours !== right.maxHours;
  }
  function writeKeys(siteKey) {
    if (siteKey) return ['pe_config_' + siteKey];
    return ['pe_config_gaw', 'pe_config_pdw'];
  }
  function isValidStatus(status) {
    if (!status || typeof status !== 'object' || Array.isArray(status)) return false;
    if (typeof status.enabled !== 'boolean') return false;
    if (!Number.isFinite(Number(status.visible)) || !Number.isFinite(Number(status.hidden))) return false;
    return true;
  }
  function snapshotCfg(cfg) {
    return {
      enabled: !!cfg.enabled,
      hideUpvoted: !!cfg.hideUpvoted,
      hideDownvoted: !!cfg.hideDownvoted,
      hoverZoom: !!cfg.hoverZoom,
      maxHours: cfg.maxHours,
      _raw: cfg._raw,
    };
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
  function showSaveError(on) {
    document.getElementById('saveError').classList.toggle('show', !!on);
  }
  function setPageActions(enabled, hintText) {
    const settingsBtn = document.getElementById('openSettings');
    const helpBtn = document.getElementById('openHelp');
    const hint = document.getElementById('actionHint');
    settingsBtn.disabled = !enabled;
    helpBtn.disabled = !enabled;
    if (enabled) {
      settingsBtn.removeAttribute('title');
      helpBtn.removeAttribute('title');
      hint.hidden = true;
      hint.textContent = OFFSITE_HINT;
    } else {
      const text = hintText || OFFSITE_HINT;
      settingsBtn.title = text;
      helpBtn.title = text;
      hint.textContent = text;
      hint.hidden = text !== OFFSITE_HINT;
    }
  }

  async function storageSet(payload) {
    if (chrome.runtime) chrome.runtime.lastError = null;
    let result;
    try {
      result = chrome.storage.local.set(payload);
      if (result && typeof result.then === 'function') await result;
    } catch (err) {
      throw err;
    }
    const lastError = chrome.runtime && chrome.runtime.lastError;
    if (lastError) throw new Error(lastError.message || 'storage write failed');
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
  const siteTab = !!(tab && tab.id != null && siteKey);
  let cfg = readConfig(store, siteKey);
  paintConfig(cfg);

  const chip = document.getElementById('siteChip');
  const tabHint = document.getElementById('tabHint');
  chip.textContent = 'Active on GAW / PDW';
  tabHint.hidden = true;
  setPageActions(false, siteTab
    ? ((siteKey === 'pdw' ? 'PDW' : 'GAW') + ' tab not loaded — reload page')
    : OFFSITE_HINT);

  if (!siteKey) {
    const gaw = asObject(store.pe_config_gaw);
    const pdw = asObject(store.pe_config_pdw);
    if (gaw && pdw && configsDiffer(gaw, pdw)) {
      document.getElementById('divergeNote').hidden = false;
    }
  }

  let pageLive = false;

  async function persist(patch) {
    const previous = snapshotCfg(cfg);
    const previousStore = {};
    for (const key of writeKeys(siteKey)) previousStore[key] = store[key];
    cfg = { ...cfg, ...patch };
    paintConfig(cfg);
    const payload = {};
    for (const key of writeKeys(siteKey)) {
      const prev = asObject(store[key]) || asObject(cfg._raw) || {};
      payload[key] = { ...prev, ...patch, safeMode: false };
    }
    try {
      await storageSet(payload);
    } catch {
      cfg = previous;
      paintConfig(cfg);
      for (const key of writeKeys(siteKey)) {
        if (previousStore[key] === undefined) delete store[key];
        else store[key] = previousStore[key];
      }
      showSaveError(true);
      return false;
    }
    for (const key of writeKeys(siteKey)) store[key] = payload[key];
    cfg._raw = payload[writeKeys(siteKey)[0]] || cfg._raw;
    showSaveError(false);
    if (pageLive) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_SET_CONFIG', config: patch }); } catch {}
    }
    return true;
  }

  document.getElementById('enabledToggle').onchange = (e) => persist({ enabled: !!e.target.checked });
  document.getElementById('hideUpToggle').onchange = (e) => persist({ hideUpvoted: !!e.target.checked });
  document.getElementById('hideDownToggle').onchange = (e) => persist({ hideDownvoted: !!e.target.checked });
  document.getElementById('hoverToggle').onchange = (e) => persist({ hoverZoom: !!e.target.checked });
  document.querySelectorAll('.hr-btn').forEach((b) => {
    b.onclick = () => persist({ maxHours: Number(b.dataset.h) });
  });
  document.getElementById('openSettings').onclick = async () => {
    if (!pageLive || document.getElementById('openSettings').disabled) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_OPEN_SETTINGS' });
      window.close();
    } catch {
      pageLive = false;
      const label = siteKey === 'pdw' ? 'PDW' : 'GAW';
      chip.textContent = 'Active on GAW / PDW';
      tabHint.hidden = false;
      tabHint.textContent = label + ' tab not loaded — reload page';
      setPageActions(false, label + ' tab not loaded — reload page');
    }
  };
  document.getElementById('openHelp').onclick = async () => {
    if (!pageLive || document.getElementById('openHelp').disabled) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_OPEN_HELP' });
      window.close();
    } catch {
      pageLive = false;
      const label = siteKey === 'pdw' ? 'PDW' : 'GAW';
      chip.textContent = 'Active on GAW / PDW';
      tabHint.hidden = false;
      tabHint.textContent = label + ' tab not loaded — reload page';
      setPageActions(false, label + ' tab not loaded — reload page');
    }
  };

  if (siteTab) {
    const label = siteKey === 'pdw' ? 'PDW' : 'GAW';
    try {
      const status = await chrome.tabs.sendMessage(tab.id, { type: 'FOXY_GET_STATUS' });
      if (chrome.runtime && chrome.runtime.lastError) throw new Error(chrome.runtime.lastError.message || 'no response');
      if (!isValidStatus(status)) throw new Error('empty status');
      pageLive = true;
      chip.textContent = 'Live on ' + label;
      tabHint.hidden = true;
      setPageActions(true);
      document.getElementById('visCount').textContent = String(status.visible);
      document.getElementById('hidCount').textContent = String(status.hidden);
      if (status.maxHours != null) {
        cfg.maxHours = asHours(status.maxHours);
        paintConfig(cfg);
      }
      cfg.enabled = status.enabled;
      paintConfig(cfg);
    } catch {
      pageLive = false;
      chip.textContent = 'Active on GAW / PDW';
      tabHint.hidden = false;
      tabHint.textContent = label + ' tab not loaded — reload page';
      setPageActions(false, label + ' tab not loaded — reload page');
    }
  }
})();
