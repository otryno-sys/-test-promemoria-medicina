/**
 * Un Passo Alla Volta — Tema Faro (Fase 2B)
 * Controller scenografico fotorealistico a livelli indipendenti (L0–L6),
 * movimento continuo di Sole e Luna (inclusa Luna diurna quando sopra l'orizzonte),
 * tono adattivo del saluto, montaggio lazy a 0 MB per La Radice, persistenza
 * indipendente, anteprima live senza salvataggio e ciclo di aggiornamento 60s.
 *
 * Dipende localmente da window.FaroAstronomy e window.FaroCities (Fase 1).
 * Nessuna dipendenza di rete, nessuna modifica a La Radice o MediaDB.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FaroTheme = api;
    // Callback nativi (bridge controllato: nessuna API geolocation della WebView)
    root.onNativeFaroLocationResult = function (payload) {
      try { api.handleNativeLocationResult(payload); } catch (_) {}
    };
    root.onNativeAppForeground = function () {
      try { api.onNativeAppForeground(); } catch (_) {}
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const VISUAL_THEME_KEY = 'visual_theme_id_v1';
  const FARO_SKY_MODE_KEY = 'faro_sky_mode_v1';
  const FARO_NAV_BAR_KEY = 'faro_nav_bar_mode_v1';
  const FARO_LOC_MODE_KEY = 'faro_location_mode_v1';
  const FARO_CITY_KEY = 'faro_city_v1';
  // Snapshot GPS: SOLO locale al dispositivo, MAI incluso in backup/esportazioni
  const FARO_GPS_KEY = 'faro_gps_snapshot_v1';
  const VALID_LOCATION_MODES = ['none', 'city', 'gps_once', 'gps_auto_24h'];
  const GPS_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const GPS_RETRY_BACKOFF_MS = 10 * 60 * 1000;
  const GPS_INFLIGHT_STALE_MS = 120 * 1000;
  const GPS_ATTEMPT_THROTTLE_MS = 30 * 1000;

  const VALID_VISUAL_THEMES = ['radice', 'faro'];
  const VALID_SKY_MODES = ['always_day', 'always_night', 'follow_phone', 'follow_day'];
  const VALID_NAV_BAR_MODES = ['show', 'hide'];
  const VALID_PHASES = ['dawn', 'day', 'dusk', 'night'];
  const UPDATE_INTERVAL_MS = 60000;

  // Asset WebP fotorealistici (caricati SOLO quando Il Faro è attivo o in anteprima)
  const ASSET_BASE = 'themes/faro/assets/';
  const LANDSCAPE_ASSETS = {
    dawn: ASSET_BASE + 'faro-landscape-alba.webp',
    day: ASSET_BASE + 'faro-landscape-giorno.webp',
    dusk: ASSET_BASE + 'faro-landscape-tramonto.webp',
    night: ASSET_BASE + 'faro-landscape-notte.webp'
  };
  const MILKYWAY_ASSET = ASSET_BASE + 'faro-milkyway.webp';
  const BEAMS_ASSET = ASSET_BASE + 'faro-beams.webp';
  const BEAMS_NIGHT_ASSET = ASSET_BASE + 'faro-beams-notte.webp';

  // Geometria esatta misurata sugli asset 1080x1320 (orizzonte marino a 27.67% dall'alto dello stage)
  const STAGE_ASPECT = 1080 / 1320;
  const STAGE_HORIZON_RATIO = 0.2767;

  // Palette colori barra di sistema e cielo base per ciascuna delle 4 ambientazioni paritarie
  const PHASE_BAR_META = {
    dawn:  { bg: '#F3E4DB', isDark: false },
    day:   { bg: '#DCEEF8', isDark: false },
    dusk:  { bg: '#241D35', isDark: true },
    night: { bg: '#0D1829', isDark: true }
  };

  const PHASE_SKY_PALETTES = {
    dawn:  { top: '#6C84B2', mid: '#D8ADAA', horizon: '#F9D4B2' },
    day:   { top: '#2B8AE0', mid: '#6CB8EE', horizon: '#CEEBF9' },
    dusk:  { top: '#2C3F67', mid: '#9C6C80', horizon: '#F0985C' },
    night: { top: '#060B15', mid: '#0B1426', horizon: '#142540' }
  };

  // Fallback offline se l'utente non ha selezionato una città (non blocca mai l'uso)
  const DEFAULT_FALLBACK_COORDS = { lat: 41.9028, lon: 12.4964, tz: 'Europe/Rome' };

  // Stato runtime in memoria (previewState non viene MAI persistito su localStorage)
  let previewState = null; // null | { themeId: 'radice' | 'faro', phaseOverride: null | 'dawn'|'day'|'dusk'|'night' }
  let updateTimerId = null;
  let resizeTimerId = null;
  let resizeBound = false;
  let isPausedState = false;
  let sceneMounted = false;
  let activeLandscapeSlot = 'a';
  let activeLandscapePhase = null;
  let lastEffectiveThemeId = null;
  let lastComputedSnapshot = null;
  let gpsInFlightSinceMs = 0;
  let gpsLastAttemptMs = 0;
  let gpsLastFailureMs = 0;
  let gpsLastError = null; // { error, permission, locationEnabled } solo in memoria
  function _faroLang() {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.getEffectiveLang === 'function') {
      return globalThis.AppI18n.getEffectiveLang();
    }
    return hostHooks.getLang ? hostHooks.getLang() : 'it';
  }
  function _tr(itText, enFallback) {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.t === 'function') {
      return globalThis.AppI18n.t(itText, enFallback);
    }
    return _faroLang() === 'en' ? (enFallback || itText) : itText;
  }
  function _tf(itTpl, enTpl, args) {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.tf === 'function') {
      return globalThis.AppI18n.tf(itTpl, enTpl, args);
    }
    const raw = _faroLang() === 'en' ? (enTpl || itTpl) : itTpl;
    if (!Array.isArray(args)) return raw;
    return raw.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
  }
  function _locale() {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.getLocaleTag === 'function') {
      return globalThis.AppI18n.getLocaleTag(_faroLang());
    }
    return _faroLang() === 'en' ? 'en-GB' : 'it-IT';
  }

  let hostHooks = {
    getLang: () => 'it',
    isSystemDark: () => false,
    isLocked: () => false,
    applyRadiceAppearance: () => {},
    syncSystemBars: () => {},
    onVisualThemeChanged: () => {},
    showToast: () => {},
    safeSetStorage: (k, v) => { try { root.localStorage.setItem(k, String(v)); return true; } catch (_) { return false; } },
    safeRemoveStorage: (k) => { try { root.localStorage.removeItem(k); return true; } catch (_) { return false; } }
  };

  function getAstro() {
    return root && root.FaroAstronomy ? root.FaroAstronomy : null;
  }

  function getCities() {
    return root && root.FaroCities ? root.FaroCities : null;
  }

  function getStorage() {
    return root && root.localStorage ? root.localStorage : null;
  }

  function getDoc() {
    return root && root.document ? root.document : null;
  }

  function clamp(val, min, max) {
    if (!Number.isFinite(val)) return min;
    return Math.min(max, Math.max(min, val));
  }

  function smoothstep(edge0, edge1, x) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ---------------------------------------------------------------------------
  // Utilità colore e contrasto WCAG per il saluto adattivo (bianco <-> nero)
  // ---------------------------------------------------------------------------
  function hexToRgb(hex) {
    const clean = String(hex || '#000000').replace('#', '').trim();
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16),
        parseInt(clean[1] + clean[1], 16),
        parseInt(clean[2] + clean[2], 16)
      ];
    }
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0
    ];
  }

  function rgbToHex(r, g, b) {
    const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  function mixRgb(a, b, t) {
    const u = clamp(t, 0, 1);
    return [
      a[0] + (b[0] - a[0]) * u,
      a[1] + (b[1] - a[1]) * u,
      a[2] + (b[2] - a[2]) * u
    ];
  }

  function relativeLuminance(rgb) {
    const conv = (v) => {
      const s = clamp(v, 0, 255) / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * conv(rgb[0]) + 0.7152 * conv(rgb[1]) + 0.0722 * conv(rgb[2]);
  }

  function contrastRatio(rgb1, rgb2) {
    const l1 = relativeLuminance(rgb1);
    const l2 = relativeLuminance(rgb2);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  /**
   * Calcola il colore del saluto adattivo (scala dal bianco al nero-ardesia)
   * rispetto al cielo effettivo dietro la fascia superiore (y ~ 11%–22%).
   */
  function computeAdaptiveWelcomeTone(skyPhase, skyTopHex, skyMidHex) {
    const pal = PHASE_SKY_PALETTES[skyPhase] || PHASE_SKY_PALETTES.day;
    const topRgb = hexToRgb(skyTopHex || pal.top);
    const midRgb = hexToRgb(skyMidHex || pal.mid);
    // Fascia del saluto: ~68% skyTop + 32% skyMid
    const sampleRgb = mixRgb(topRgb, midRgb, 0.32);

    const lightCandidate = (skyPhase === 'dusk' || skyPhase === 'dawn') ? '#FFF8F2' : '#F8FAFC';
    const darkCandidate = '#0E1A2B';
    const lightRgb = hexToRgb(lightCandidate);
    const darkRgb = hexToRgb(darkCandidate);

    const crLight = contrastRatio(sampleRgb, lightRgb);
    const crDark = contrastRatio(sampleRgb, darkRgb);

    // Sceglie la polarità che massimizza il contrasto WCAG (bianco su cieli scuri/saturi, nero-ardesia su cieli chiari)
    const useDarkText = crDark > crLight;
    const textColor = useDarkText ? darkCandidate : lightCandidate;
    const contrast = useDarkText ? crDark : crLight;

    return {
      textColor,
      isDarkText: useDarkText,
      contrastRatio: Number(contrast.toFixed(2)),
      skyLuminance: Number(relativeLuminance(sampleRgb).toFixed(4)),
      textShadow: useDarkText
        ? '0 1px 10px rgba(255, 250, 245, 0.52)'
        : (skyPhase === 'day'
            ? '0 1px 10px rgba(10, 42, 82, 0.38)'
            : '0 1px 10px rgba(4, 10, 22, 0.52)'),
      btnBg: useDarkText
        ? 'rgba(255, 255, 255, 0.36)'
        : 'rgba(12, 22, 38, 0.28)',
      btnBorder: useDarkText
        ? 'rgba(14, 26, 43, 0.22)'
        : 'rgba(255, 255, 255, 0.28)'
    };
  }

  function blendSkyColorsByWeights(weights, fallbackPhase) {
    const pal = PHASE_SKY_PALETTES[fallbackPhase] || PHASE_SKY_PALETTES.day;
    if (!weights || typeof weights !== 'object') {
      return { ...pal };
    }
    const keys = ['dawn', 'day', 'dusk', 'night'];
    let sum = 0;
    const wMap = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const w = Number.isFinite(weights[k]) ? Math.max(0, weights[k]) : 0;
      wMap[k] = w;
      sum += w;
    }
    if (sum <= 0.0001) return { ...pal };

    const blendSlot = (slotName) => {
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const rgb = hexToRgb(PHASE_SKY_PALETTES[k][slotName]);
        const wn = wMap[k] / sum;
        r += rgb[0] * wn;
        g += rgb[1] * wn;
        b += rgb[2] * wn;
      }
      return rgbToHex(r, g, b);
    };

    return {
      top: blendSlot('top'),
      mid: blendSlot('mid'),
      horizon: blendSlot('horizon')
    };
  }

  // ---------------------------------------------------------------------------
  // Persistenza indipendente (non tocca MAI le chiavi di La Radice)
  // ---------------------------------------------------------------------------
  function getSavedVisualThemeId() {
    const ls = getStorage();
    if (!ls) return 'radice';
    const raw = String(ls.getItem(VISUAL_THEME_KEY) || 'radice').trim().toLowerCase();
    return VALID_VISUAL_THEMES.includes(raw) ? raw : 'radice';
  }

  function getEffectiveVisualThemeId() {
    return previewState ? previewState.themeId : getSavedVisualThemeId();
  }

  function isPreviewActive() {
    return Boolean(previewState);
  }

  function getPreviewState() {
    return previewState ? { ...previewState } : null;
  }

  function isFaroRendered() {
    return getEffectiveVisualThemeId() === 'faro';
  }

  function getSkyMode() {
    const ls = getStorage();
    if (!ls) return 'follow_day';
    const raw = String(ls.getItem(FARO_SKY_MODE_KEY) || 'follow_day').trim().toLowerCase();
    return VALID_SKY_MODES.includes(raw) ? raw : 'follow_day';
  }

  function setSkyMode(mode, options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const clean = VALID_SKY_MODES.includes(mode) ? mode : 'follow_day';
    hostHooks.safeSetStorage(FARO_SKY_MODE_KEY, clean);
    if (previewState && previewState.themeId === 'faro') {
      previewState.phaseOverride = null;
    }
    refreshNow();
    renderSettingsUI();
    renderPreviewBar();
    if (opts.silent !== true) {
      const en = hostHooks.getLang() === 'en';
      const labels = en
        ? { always_day: 'Sky: Always Day', always_night: 'Sky: Always Night', follow_phone: 'Sky: Follow Phone', follow_day: 'Sky: Follow the Day' }
        : { always_day: 'Cielo: Sempre giorno', always_night: 'Cielo: Sempre notte', follow_phone: 'Cielo: Segui il telefono', follow_day: 'Cielo: Segui la giornata' };
      hostHooks.showToast(labels[clean]);
    }
    return clean;
  }

  function getLocationMode() {
    const ls = getStorage();
    if (!ls) return 'none';
    const raw = String(ls.getItem(FARO_LOC_MODE_KEY) || 'none').trim().toLowerCase();
    if (raw === 'gps') return 'gps_once'; // valore legacy
    return VALID_LOCATION_MODES.includes(raw) ? raw : 'none';
  }

  function isGpsMode(mode) {
    return mode === 'gps_once' || mode === 'gps_auto_24h';
  }

  function sanitizeGpsSnapshot(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) return null;
    if (lat === 0 && lon === 0) return null;
    const updatedAtMs = Number(raw.updatedAtMs !== undefined ? raw.updatedAtMs : raw.updatedAt);
    if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return null;
    const acc = Number(raw.accuracyM);
    const provider = ['gps', 'network', 'fused'].includes(raw.provider) ? raw.provider : 'other';
    return {
      lat,
      lon,
      accuracyM: Number.isFinite(acc) && acc >= 0 ? acc : null,
      precision: raw.precision === 'fine' ? 'fine' : 'coarse',
      provider,
      updatedAtMs
    };
  }

  function getGpsSnapshot() {
    const ls = getStorage();
    if (!ls) return null;
    const rawStr = ls.getItem(FARO_GPS_KEY);
    if (!rawStr) return null;
    try {
      return sanitizeGpsSnapshot(JSON.parse(rawStr));
    } catch (_) {
      return null;
    }
  }

  function getDeviceTimeZone() {
    const astro = getAstro();
    try {
      const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (sysTz && (!astro || astro.isValidTimeZone(sysTz))) return sysTz;
    } catch (_) {}
    return DEFAULT_FALLBACK_COORDS.tz;
  }

  function sanitizeCityObject(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) return null;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
    const tz = typeof raw.tz === 'string' ? raw.tz.trim().slice(0, 64) : '';
    const astro = getAstro();
    if (!name || !tz || (astro && !astro.isValidTimeZone(tz))) return null;
    return {
      id: typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '',
      name,
      region: typeof raw.region === 'string' ? raw.region.trim().slice(0, 80) : '',
      countryCode: typeof raw.countryCode === 'string' ? raw.countryCode.trim().toUpperCase().slice(0, 4) : '',
      countryIt: typeof raw.countryIt === 'string' ? raw.countryIt.trim().slice(0, 64) : '',
      countryEn: typeof raw.countryEn === 'string' ? raw.countryEn.trim().slice(0, 64) : '',
      lat,
      lon,
      tz
    };
  }

  function getSavedCity() {
    const ls = getStorage();
    if (!ls) return null;
    const rawStr = ls.getItem(FARO_CITY_KEY);
    if (!rawStr) return null;
    try {
      return sanitizeCityObject(JSON.parse(rawStr));
    } catch (_) {
      return null;
    }
  }

  function resolveActiveLocation() {
    const locMode = getLocationMode();
    const savedCity = getSavedCity();
    if (locMode === 'city' && savedCity) {
      return {
        source: 'city',
        label: getCities() ? getCities().formatCityLabel(savedCity, hostHooks.getLang()) : savedCity.name,
        lat: savedCity.lat,
        lon: savedCity.lon,
        tz: savedCity.tz,
        city: savedCity
      };
    }
    if (isGpsMode(locMode)) {
      const gps = getGpsSnapshot();
      if (gps) {
        const enG = hostHooks.getLang() === 'en';
        const approx = gps.precision !== 'fine';
        return {
          source: 'gps',
          label: enG
            ? (approx ? 'GPS location (approximate)' : 'GPS location (precise)')
            : (approx ? 'Posizione GPS (approssimativa)' : 'Posizione GPS (precisa)'),
          lat: gps.lat,
          lon: gps.lon,
          tz: getDeviceTimeZone(),
          city: null
        };
      }
      if (savedCity) {
        return {
          source: 'city',
          label: getCities() ? getCities().formatCityLabel(savedCity, hostHooks.getLang()) : savedCity.name,
          lat: savedCity.lat,
          lon: savedCity.lon,
          tz: savedCity.tz,
          city: savedCity
        };
      }
    }
    const fallbackTz = getDeviceTimeZone();
    return {
      source: 'default',
      label: _tr("Curva solare predefinita (nessuna località)", "Default solar curve (no location set)"),
      lat: DEFAULT_FALLBACK_COORDS.lat,
      lon: DEFAULT_FALLBACK_COORDS.lon,
      tz: fallbackTz,
      city: null
    };
  }

  function selectCityById(cityId) {
    const cities = getCities();
    if (!cities) return null;
    const found = cities.getCityById(cityId);
    if (!found) return null;
    const clean = sanitizeCityObject(found);
    if (!clean) return null;
    dropGpsData();
    hostHooks.safeSetStorage(FARO_CITY_KEY, JSON.stringify(clean));
    hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'city');
    const searchInp = getDoc() && getDoc().getElementById('faro-city-search');
    if (searchInp) searchInp.value = '';
    const resBox = getDoc() && getDoc().getElementById('faro-city-results');
    if (resBox) {
      resBox.replaceChildren();
      resBox.style.display = 'none';
    }
    refreshNow();
    renderSettingsUI();
    const en = hostHooks.getLang() === 'en';
    hostHooks.showToast(_tf("Città impostata: {0}", "City set: {0}", [clean.name]));
    return clean;
  }

  function clearSelectedCity() {
    hostHooks.safeRemoveStorage(FARO_CITY_KEY);
    if (getLocationMode() === 'city') {
      hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'none');
    }
    refreshNow();
    renderSettingsUI();
    const en = hostHooks.getLang() === 'en';
    hostHooks.showToast(_tr("Città rimossa (curva predefinita attiva)", "City removed (using default curve)"));
  }

  // ---------------------------------------------------------------------------
  // Posizione GPS facoltativa (una tantum / ogni 24 ore) — rilevamenti SINGOLI,
  // solo in primo piano e ad app sbloccata. Nessun tracciamento in background.
  // ---------------------------------------------------------------------------
  function getBridge() {
    const b = root && root.AndroidBridge;
    return (b && typeof b.requestFaroLocation === 'function') ? b : null;
  }

  function dropGpsData() {
    hostHooks.safeRemoveStorage(FARO_GPS_KEY);
    gpsLastError = null;
    gpsInFlightSinceMs = 0;
    gpsLastFailureMs = 0;
    const b = root && root.AndroidBridge;
    if (b && typeof b.cancelFaroLocation === 'function') {
      try { b.cancelFaroLocation(); } catch (_) {}
    }
  }

  function isGpsInFlight(nowMs) {
    if (!gpsInFlightSinceMs) return false;
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (now - gpsInFlightSinceMs > GPS_INFLIGHT_STALE_MS) {
      gpsInFlightSinceMs = 0;
      return false;
    }
    return true;
  }

  function isAutoGpsDue(lastFixMs, nowMs) {
    if (!Number.isFinite(lastFixMs) || lastFixMs <= 0) return true;
    if (lastFixMs > nowMs + 5 * 60 * 1000) return true; // orologio spostato: ricalcola
    return nowMs - lastFixMs >= GPS_INTERVAL_MS;
  }

  function requestGpsInternal(reason, nowMs) {
    const mode = getLocationMode();
    if (!isGpsMode(mode)) return false;
    if (hostHooks.isLocked()) return false;
    const bridge = getBridge();
    if (!bridge) {
      gpsLastError = { error: 'unavailable', permission: 'unknown', locationEnabled: true };
      renderLocationUI();
      return false;
    }
    if (isGpsInFlight(nowMs)) return false;
    const snap = getGpsSnapshot();
    gpsInFlightSinceMs = nowMs;
    gpsLastAttemptMs = nowMs;
    try {
      bridge.requestFaroLocation(reason, snap ? snap.updatedAtMs : 0);
    } catch (_) {
      gpsInFlightSinceMs = 0;
      gpsLastError = { error: 'error', permission: 'unknown', locationEnabled: true };
    }
    renderLocationUI();
    return true;
  }

  /** Su richiesta esplicita dell'utente (pulsante "Rileva posizione ora"). */
  function requestGpsNow(nowInput) {
    const nowMs = Number.isFinite(nowInput) ? nowInput : Date.now();
    return requestGpsInternal('manual', nowMs);
  }

  /**
   * Modalità GPS ogni 24 ore: chiamata solo quando l'app si apre / torna in primo piano
   * o viene sbloccata. Nessun timer, nessun lavoro in background.
   */
  function maybeRefreshAutoGps24h(nowInput) {
    const nowMs = Number.isFinite(nowInput) ? nowInput : Date.now();
    if (getLocationMode() !== 'gps_auto_24h') return false;
    if (getSavedVisualThemeId() !== 'faro' || getSkyMode() !== 'follow_day') return false;
    const doc = getDoc();
    if (doc && doc.hidden) return false;
    if (hostHooks.isLocked()) return false;
    const snap = getGpsSnapshot();
    if (!isAutoGpsDue(snap ? snap.updatedAtMs : 0, nowMs)) return false;
    if (gpsLastFailureMs && nowMs >= gpsLastFailureMs && nowMs - gpsLastFailureMs < GPS_RETRY_BACKOFF_MS) return false;
    if (gpsLastAttemptMs && nowMs >= gpsLastAttemptMs && nowMs - gpsLastAttemptMs < GPS_ATTEMPT_THROTTLE_MS) return false;
    return requestGpsInternal('auto_24h', nowMs);
  }

  function onNativeAppForeground() {
    return maybeRefreshAutoGps24h();
  }

  function handleNativeLocationResult(payload) {
    let p = payload;
    if (typeof p === 'string') {
      try { p = JSON.parse(p); } catch (_) { return false; }
    }
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
    gpsInFlightSinceMs = 0;
    const mode = getLocationMode();
    if (!isGpsMode(mode)) {
      // Risposta tardiva dopo revoca / cambio modalità: le coordinate vengono scartate
      renderLocationUI();
      return false;
    }
    if (p.ok === true) {
      const snap = sanitizeGpsSnapshot({
        lat: p.lat,
        lon: p.lon,
        accuracyM: p.accuracyM,
        precision: p.precision,
        provider: p.provider,
        updatedAtMs: Date.now()
      });
      if (!snap) {
        gpsLastError = { error: 'error', permission: String(p.permission || ''), locationEnabled: true };
        gpsLastFailureMs = Date.now();
        renderLocationUI();
        return false;
      }
      hostHooks.safeSetStorage(FARO_GPS_KEY, JSON.stringify(snap));
      gpsLastError = null;
      gpsLastFailureMs = 0;
      refreshNow();
      renderSettingsUI();
      return true;
    }
    const errCode = typeof p.error === 'string' ? p.error.slice(0, 40) : 'error';
    gpsLastError = {
      error: errCode,
      permission: typeof p.permission === 'string' ? p.permission.slice(0, 30) : '',
      locationEnabled: p.locationEnabled !== false
    };
    if (errCode !== 'cancelled' && errCode !== 'app_locked' && errCode !== 'too_soon' && errCode !== 'not_foreground') {
      gpsLastFailureMs = Date.now();
    }
    // Errore: l'ultima posizione valida resta intatta
    renderSettingsUI();
    return false;
  }

  function chooseLocationMode(mode) {
    if (!VALID_LOCATION_MODES.includes(mode) || mode === 'none') return false;
    const current = getLocationMode();
    if (mode === 'city') {
      dropGpsData();
      hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, getSavedCity() ? 'city' : 'none');
      refreshNow();
      renderSettingsUI();
      return true;
    }
    if (hostHooks.isLocked()) return false;
    hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, mode);
    gpsLastError = null;
    gpsLastFailureMs = 0;
    refreshNow();
    renderSettingsUI();
    if (current === mode && getGpsSnapshot()) return true;
    // Scelta esplicita dell'utente: primo rilevamento (con eventuale richiesta permesso)
    requestGpsInternal('manual', Date.now());
    return true;
  }

  function revokeGpsConsent() {
    dropGpsData();
    if (isGpsMode(getLocationMode())) {
      hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, getSavedCity() ? 'city' : 'none');
    }
    refreshNow();
    renderSettingsUI();
    const en = hostHooks.getLang() === 'en';
    hostHooks.showToast(_tr("Consenso GPS revocato e coordinate cancellate", "GPS consent revoked and coordinates deleted"));
    return true;
  }

  function openLocationSettings() {
    const b = root && root.AndroidBridge;
    if (b && typeof b.openFaroLocationSettings === 'function') {
      try { b.openFaroLocationSettings(); } catch (_) {}
    }
  }

  function openAppPermissionSettings() {
    const b = root && root.AndroidBridge;
    if (b && typeof b.openFaroAppSettings === 'function') {
      try { b.openFaroAppSettings(); } catch (_) {}
    }
  }

  function formatGpsDate(ms) {
    try {
      const lang = _locale();
      return new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
    } catch (_) {
      return new Date(ms).toISOString();
    }
  }

  function describeGpsError(err, en) {
    switch (err.error) {
      case 'permission_denied':
        return _tr("Permesso di posizione negato.", "Location permission denied.");
      case 'permission_permanently_denied':
        return _tr("Permesso di posizione bloccato: abilitalo dalle impostazioni dell'app.", "Location permission blocked: enable it in app settings.");
      case 'gps_disabled':
        return _tr("I servizi di localizzazione del dispositivo sono disattivati.", "Device location services are turned off.");
      case 'provider_unavailable':
        return _tr("Nessun sistema di localizzazione disponibile.", "No location provider available.");
      case 'timeout':
        return _tr("Posizione non disponibile al momento (timeout).", "Location not available right now (timeout).");
      case 'app_locked':
        return _tr("Sblocca l'app per rilevare la posizione.", "Unlock the app to detect your location.");
      case 'unavailable':
        return _tr("GPS non disponibile in questo ambiente.", "GPS is not available in this environment.");
      case 'cancelled':
        return _tr("Rilevamento annullato.", "Detection cancelled.");
      default:
        return _tr("Impossibile rilevare la posizione.", "Unable to detect location.");
    }
  }

  function renderLocationUI() {
    const doc = getDoc();
    if (!doc) return;
    const en = hostHooks.getLang() === 'en';
    const mode = getLocationMode();
    const gpsOn = isGpsMode(mode);
    const snap = getGpsSnapshot();
    const err = gpsLastError;

    const title = doc.getElementById('lbl-faro-loc-title');
    if (title) title.textContent = _tr("📍 Posizione per il ciclo solare", "📍 Location for the solar cycle");

    const labels = en
      ? { gps_once: '📡 GPS once', gps_auto_24h: '🔄 GPS every 24 hours', city: '🏙️ Manual city' }
      : { gps_once: '📡 GPS una tantum', gps_auto_24h: '🔄 GPS ogni 24 ore', city: '🏙️ Città manuale' };
    const activeMode = gpsOn ? mode : 'city';
    const grid = doc.getElementById('faro-loc-mode-grid');
    if (grid && typeof grid.querySelectorAll === 'function') {
      grid.querySelectorAll('.faro-sky-btn').forEach((btn) => {
        const m = btn.dataset.locmode;
        if (labels[m]) btn.textContent = labels[m];
        const act = m === activeMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const st = doc.getElementById('faro-loc-status');
    if (st) {
      const lines = [];
      if (gpsOn) {
        if (snap) {
          const kind = snap.precision === 'fine' ? (_tr("precisa", "precise")) : (_tr("approssimativa", "approximate"));
          lines.push(_tf("Posizione GPS ({0}) aggiornata il {1}.", "GPS location ({0}) updated on {1}.", [kind, formatGpsDate(snap.updatedAtMs)]));
        } else {
          lines.push(_tr("Nessuna posizione GPS ancora — curva predefinita attiva.", "No GPS position yet — using the default curve."));
        }
        if (mode === 'gps_auto_24h') {
          lines.push(_tr("Si aggiorna quando apri l'app, al massimo una volta ogni 24 ore. Mai in background.", "Refreshes when you open the app, at most once every 24 hours. Never in background."));
        }
        if (isGpsInFlight()) lines.push(_tr("Rilevamento in corso…", "Detecting location…"));
        if (err) lines.push(describeGpsError(err, en) + (snap ? (_tr(" Mantenuta l'ultima posizione valida.", " Last valid position kept.")) : ''));
      } else {
        lines.push(_tr("GPS non attivo. Scegli una modalità GPS solo se vuoi usare la tua posizione (nessuna richiesta finché non lo fai).", "GPS is off. Choose a GPS mode only if you want to use your position (no request is made until then)."));
      }
      st.textContent = lines.join(' ');
    }

    const showBtn = (id, visible, text) => {
      const b = doc.getElementById(id);
      if (!b) return;
      b.style.display = visible ? 'inline-block' : 'none';
      if (text) b.textContent = text;
    };
    const permProblem = Boolean(err && (err.error === 'permission_denied' || err.error === 'permission_permanently_denied'));
    showBtn('btn-faro-loc-detect', gpsOn, _tr("Rileva posizione ora", "Detect location now"));
    showBtn('btn-faro-loc-settings', gpsOn && Boolean(err && err.error === 'gps_disabled'), _tr("Apri impostazioni posizione", "Open location settings"));
    showBtn('btn-faro-loc-app-settings', gpsOn && permProblem, _tr("Apri permessi app", "Open app permissions"));
    showBtn('btn-faro-loc-revoke', gpsOn || Boolean(snap), _tr("Revoca consenso e cancella coordinate", "Revoke consent and delete coordinates"));
  }

  // ---------------------------------------------------------------------------
  // Selezione definitiva & Modalità Anteprima live (zero scritture fino a Applica)
  // ---------------------------------------------------------------------------
  function setVisualTheme(themeId, options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const clean = VALID_VISUAL_THEMES.includes(themeId) ? themeId : 'radice';
    previewState = null;
    hostHooks.safeSetStorage(VISUAL_THEME_KEY, clean);
    applyCurrentVisualTheme(opts.now);
    renderSettingsUI();
    renderPreviewBar();
    if (opts.silent !== true) {
      const en = hostHooks.getLang() === 'en';
      hostHooks.showToast(
        clean === 'faro'
          ? (_tr("Tema attivo: Il Faro 🗼", "Theme active: The Lighthouse 🗼"))
          : (_tr("Tema attivo: La Radice 🌿", "Theme active: The Root 🌿"))
      );
    }
    return clean;
  }

  function startPreview(themeId, phaseOverride) {
    const clean = VALID_VISUAL_THEMES.includes(themeId) ? themeId : 'faro';
    const validPhase = (clean === 'faro' && VALID_PHASES.includes(phaseOverride)) ? phaseOverride : null;
    previewState = { themeId: clean, phaseOverride: validPhase };
    applyCurrentVisualTheme();
    renderSettingsUI();
    renderPreviewBar();
    return getPreviewState();
  }

  function setPreviewPhase(phase) {
    if (!VALID_PHASES.includes(phase)) return null;
    if (!previewState || previewState.themeId !== 'faro') {
      previewState = { themeId: 'faro', phaseOverride: phase };
    } else {
      previewState.phaseOverride = phase;
    }
    applyCurrentVisualTheme();
    renderSettingsUI();
    renderPreviewBar();
    return getPreviewState();
  }

  function applyPreview(options) {
    if (!previewState) return getSavedVisualThemeId();
    const chosen = previewState.themeId;
    previewState = null;
    return setVisualTheme(chosen, options);
  }

  function cancelPreview(options) {
    const opts = (options && typeof options === 'object') ? options : {};
    if (!previewState) return false;
    previewState = null;
    applyCurrentVisualTheme();
    renderSettingsUI();
    renderPreviewBar();
    if (opts.silent !== true) {
      const en = hostHooks.getLang() === 'en';
      hostHooks.showToast(_tr("Anteprima annullata — tema salvato ripristinato", "Preview canceled — saved theme restored"));
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Generazione geometrica della fase lunare reale (SVG path terminatore)
  // ---------------------------------------------------------------------------
  function buildMoonPhasePath(phaseFraction, southernHemisphereFlip, radius) {
    const r = radius || 18;
    const p = ((Number(phaseFraction) || 0) % 1 + 1) % 1;
    if (p < 0.015 || p > 0.985) return '';
    if (Math.abs(p - 0.5) < 0.015) {
      return `M 0 ${-r} A ${r} ${r} 0 1 1 0 ${r} A ${r} ${r} 0 1 1 0 ${-r} Z`;
    }
    const waxing = p < 0.5;
    const effectiveRightLit = southernHemisphereFlip ? !waxing : waxing;
    const sweepOuter = effectiveRightLit ? 1 : 0;
    const k = Math.cos(p * 2 * Math.PI);
    const rx = Math.max(0.4, Math.abs(k) * r);
    const isGibbous = p > 0.25 && p < 0.75;
    const sweepInner = isGibbous ? sweepOuter : (1 - sweepOuter);
    return `M 0 ${-r} A ${r} ${r} 0 0 ${sweepOuter} 0 ${r} A ${rx.toFixed(2)} ${r} 0 0 ${sweepInner} 0 ${-r} Z`;
  }

  // ---------------------------------------------------------------------------
  // Scena Fotorealistica a 7 livelli (L0–L6) — Montaggio lazy + Unmount pulito
  // ---------------------------------------------------------------------------
  function buildPhotorealisticSceneMarkup() {
    return `
      <div id="faro-sky-layer" class="faro-sky-layer"></div>
      <img id="faro-milkyway-img" class="faro-milkyway-layer" alt="" decoding="async" />
      <div id="faro-celestial-layer" class="faro-celestial-layer">
        <div id="faro-sun-actor" class="faro-sun-actor">
          <svg viewBox="-58 -58 116 116" aria-hidden="true" focusable="false">
            <defs>
              <radialGradient id="faro-sun-halo-grad" cx="50%" cy="50%" r="50%">
                <stop id="faro-sun-stop-core" offset="0%" stop-color="#FFFDF5" stop-opacity="1" />
                <stop id="faro-sun-stop-mid" offset="28%" stop-color="#FFE8A8" stop-opacity="0.72" />
                <stop id="faro-sun-stop-outer" offset="68%" stop-color="#FFD482" stop-opacity="0.18" />
                <stop offset="100%" stop-color="#FFD482" stop-opacity="0" />
              </radialGradient>
            </defs>
            <circle cx="0" cy="0" r="56" fill="url(#faro-sun-halo-grad)" />
            <circle id="faro-sun-disc" cx="0" cy="0" r="16" fill="#FFFDF4" />
          </svg>
        </div>
        <div id="faro-moon-actor" class="faro-moon-actor">
          <svg viewBox="-34 -34 68 68" aria-hidden="true" focusable="false">
            <defs>
              <radialGradient id="faro-moon-halo-grad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#F6F9FF" stop-opacity="0.48" />
                <stop offset="52%" stop-color="#D8E8FA" stop-opacity="0.16" />
                <stop offset="100%" stop-color="#D8E8FA" stop-opacity="0" />
              </radialGradient>
            </defs>
            <circle id="faro-moon-halo" cx="0" cy="0" r="32" fill="url(#faro-moon-halo-grad)" />
            <circle id="faro-moon-earthshine" cx="0" cy="0" r="17" fill="#182C46" opacity="0.16" />
            <path id="faro-moon-lit-path" d="" fill="#F7F5EA" />
          </svg>
        </div>
      </div>
      <div id="faro-landscape-stage" class="faro-landscape-stage">
        <div id="faro-horizon-mist-sky" class="faro-horizon-mist-sky"></div>
        <img id="faro-land-a" class="faro-landscape-img" alt="" decoding="async" />
        <img id="faro-land-b" class="faro-landscape-img" alt="" decoding="async" />
        <div id="faro-horizon-seam" class="faro-horizon-seam"></div>
        <div id="faro-beam-wrap" class="faro-beams-wrap">
          <div class="faro-beams-breathe">
            <img id="faro-beams-img" class="faro-beams-img faro-beams-img-warm" alt="" decoding="async" />
            <img id="faro-beams-img-night" class="faro-beams-img faro-beams-img-night" alt="" decoding="async" />
          </div>
        </div>
        <div id="faro-path-lantern-glow" class="faro-path-lantern-glow"></div>
      </div>
      <div id="faro-ui-scrim" class="faro-ui-scrim"></div>
    `;
  }

  function attachImageFallback(imgEl) {
    if (!imgEl || typeof imgEl.addEventListener !== 'function') return;
    imgEl.addEventListener('error', () => {
      imgEl.style.visibility = 'hidden';
    });
    imgEl.addEventListener('load', () => {
      imgEl.style.visibility = 'visible';
    });
  }

  function bindResizeListenerOnce() {
    if (resizeBound || !root || typeof root.addEventListener !== 'function') return;
    resizeBound = true;
    root.addEventListener('resize', () => {
      if (!isFaroRendered()) return;
      if (resizeTimerId !== null) {
        try { clearTimeout(resizeTimerId); } catch (_) {}
      }
      resizeTimerId = setTimeout(() => {
        resizeTimerId = null;
        if (isFaroRendered()) refreshNow();
      }, 120);
    }, { passive: true });
  }

  function ensureSceneMounted() {
    const doc = getDoc();
    if (!doc) return false;
    const layer = doc.getElementById('faro-scene-layer');
    if (!layer) return false;
    if (!sceneMounted || !layer.innerHTML) {
      if (layer.classList) layer.classList.add('faro-no-transition');
      layer.innerHTML = buildPhotorealisticSceneMarkup();
      sceneMounted = true;
      activeLandscapeSlot = 'a';
      activeLandscapePhase = null;

      const mwImg = doc.getElementById('faro-milkyway-img');
      const beamsImg = doc.getElementById('faro-beams-img');
      const beamsNightImg = doc.getElementById('faro-beams-img-night');
      const landA = doc.getElementById('faro-land-a');
      const landB = doc.getElementById('faro-land-b');

      if (mwImg) {
        attachImageFallback(mwImg);
        mwImg.setAttribute('src', MILKYWAY_ASSET);
      }
      if (beamsImg) {
        attachImageFallback(beamsImg);
        beamsImg.setAttribute('src', BEAMS_ASSET);
      }
      if (beamsNightImg) {
        attachImageFallback(beamsNightImg);
        beamsNightImg.setAttribute('src', BEAMS_NIGHT_ASSET);
      }
      if (landA) attachImageFallback(landA);
      if (landB) attachImageFallback(landB);

      bindResizeListenerOnce();

      // Riabilita le transizioni fluide al frame successivo così gli astri non "volano" al primo mount
      const raf = typeof root.requestAnimationFrame === 'function'
        ? root.requestAnimationFrame.bind(root)
        : (fn) => setTimeout(fn, 16);
      raf(() => {
        if (layer.classList) layer.classList.remove('faro-no-transition');
      });
      return true; // appena montato
    }
    return false;
  }

  /**
   * Scarica esplicitamente ogni <img> quando l'utente torna a La Radice:
   * 0 byte caricati e 0 texture VRAM occupate mentre è attiva La Radice!
   */
  function unmountSceneMedia() {
    const doc = getDoc();
    if (!doc) return;
    const layer = doc.getElementById('faro-scene-layer');
    if (layer) {
      if (typeof layer.querySelectorAll === 'function') {
        layer.querySelectorAll('img').forEach((img) => {
          try { img.removeAttribute('src'); } catch (_) {}
        });
      }
      layer.innerHTML = '';
    }
    sceneMounted = false;
    activeLandscapeSlot = 'a';
    activeLandscapePhase = null;
  }

  function updateLandscapePhaseAsset(phase) {
    const doc = getDoc();
    if (!doc) return;
    const cleanPhase = VALID_PHASES.includes(phase) ? phase : 'day';
    const targetSrc = LANDSCAPE_ASSETS[cleanPhase];
    const slotA = doc.getElementById('faro-land-a');
    const slotB = doc.getElementById('faro-land-b');
    if (!slotA || !slotB) return;

    if (!activeLandscapePhase) {
      slotA.setAttribute('src', targetSrc);
      if (slotA.classList) slotA.classList.add('visible');
      if (slotB.classList) slotB.classList.remove('visible');
      activeLandscapeSlot = 'a';
      activeLandscapePhase = cleanPhase;
      return;
    }

    if (activeLandscapePhase === cleanPhase) return;

    const nextSlot = activeLandscapeSlot === 'a' ? slotB : slotA;
    const prevSlot = activeLandscapeSlot === 'a' ? slotA : slotB;

    nextSlot.setAttribute('src', targetSrc);
    if (nextSlot.classList) nextSlot.classList.add('visible');
    if (prevSlot.classList) prevSlot.classList.remove('visible');
    activeLandscapeSlot = activeLandscapeSlot === 'a' ? 'b' : 'a';
    activeLandscapePhase = cleanPhase;
  }

  function computeViewportHorizonGeometry() {
    const doc = getDoc();
    const docEl = doc && doc.documentElement;
    const vw = (root && Number(root.innerWidth)) || (docEl && Number(docEl.clientWidth)) || 412;
    const vh = (root && Number(root.innerHeight)) || (docEl && Number(docEl.clientHeight)) || 915;

    let horizonY = null;
    const stage = doc && doc.getElementById('faro-landscape-stage');
    if (stage && typeof stage.getBoundingClientRect === 'function') {
      const rect = stage.getBoundingClientRect();
      if (rect && rect.height > 60) {
        horizonY = rect.top + rect.height * STAGE_HORIZON_RATIO;
      }
    }
    if (horizonY === null) {
      // Calcolo analitico coerente con .faro-landscape-stage (su 9:20 ~60.5%, su 9:16 ~50.8%)
      const stageH = (vw / vh) >= (9 / 14) ? (vh * 0.82) : (vw / STAGE_ASPECT);
      const stageTop = vh - stageH;
      horizonY = stageTop + stageH * STAGE_HORIZON_RATIO;
    }

    const skyTopSafe = Math.max(84, vh * 0.21);
    return { vw, vh, horizonY, skyTopSafe };
  }

  // ---------------------------------------------------------------------------
  // Risoluzione dello stato visivo completo (4 modalità cielo + 4 fasi paritarie)
  // ---------------------------------------------------------------------------
  function computeEffectiveVisualState(nowInput) {
    const astro = getAstro();
    const nowDate = nowInput !== undefined ? nowInput : Date.now();
    const loc = resolveActiveLocation();
    const skyMode = getSkyMode();

    const realAstro = astro
      ? astro.computeSkyState({ date: nowDate, lat: loc.lat, lon: loc.lon, timeZone: loc.tz })
      : {
          timestampUtcMs: Date.now(),
          skyPhase: 'day',
          isDarkUi: false,
          weights: { dawn: 0, day: 1, dusk: 0, night: 0 },
          solarPosition: { sunX: 0.5, sunY: 0.65, apparentElevationDeg: 40, hourAngleDeg: 0, isRising: false },
          solarEvents: { polarState: 'normal', sunrise: null, sunset: null, daylightMinutes: 720 },
          atmosphere: { starsOpacity: 0, beamIntensity: 0, sunVisibility: 1, daylightFactor: 1 },
          lunarPhase: { phase: 0.25, illumination: 0.5, key: 'first_quarter', nameIt: 'Primo quarto', nameEn: 'First Quarter', isWaxing: true },
          lunarPosition: { isAboveHorizon: false, altitudeDeg: -10, hourAngleDeg: -45, southernHemisphereFlip: false, moonX: 0.3, moonY: 0.2 }
        };

    // Calcola posizione solare Est -> Ovest continua dai dati astronomici reali
    const solPos = realAstro.solarPosition || {};
    const solEv = realAstro.solarEvents || {};
    let realSunX = Number.isFinite(solPos.sunX) ? solPos.sunX : 0.5;
    if (solEv.sunrise && solEv.sunset && Number.isFinite(solEv.sunrise.utcMs) && Number.isFinite(solEv.sunset.utcMs)) {
      const span = solEv.sunset.utcMs - solEv.sunrise.utcMs;
      if (span > 600000) {
        const tDay = (realAstro.timestampUtcMs - solEv.sunrise.utcMs) / span;
        realSunX = clamp(0.08 + 0.84 * tDay, 0.04, 0.96);
      }
    }
    const realSunElev = Number.isFinite(solPos.apparentElevationDeg) ? solPos.apparentElevationDeg : 20;

    let phase = realAstro.skyPhase;
    let sunX = realSunX;
    let sunElevDeg = realSunElev;
    let sunOpacity = smoothstep(-2.2, 1.2, realSunElev);
    let milkyWayOpacity = phase === 'night' ? clamp((realAstro.atmosphere ? realAstro.atmosphere.starsOpacity : 1) * 0.90, 0, 0.92) : 0;
    let beamOpacity = realAstro.atmosphere ? realAstro.atmosphere.beamIntensity : 0;
    let lanternOpacity = realAstro.atmosphere ? realAstro.atmosphere.beamIntensity : 0;
    let skyColors = blendSkyColorsByWeights(realAstro.weights, phase);

    // Raffina intensità fasci e lanterna nei crepuscoli in modo coerente con la scheda narrativa
    if (phase === 'dawn') {
      beamOpacity = Math.max(beamOpacity, 0.24) * 0.45;
      lanternOpacity = Math.max(lanternOpacity, 0.30) * 0.55;
      milkyWayOpacity = 0;
    } else if (phase === 'day') {
      beamOpacity = 0;
      lanternOpacity = 0;
      milkyWayOpacity = 0;
    } else if (phase === 'dusk') {
      beamOpacity = clamp(Math.max(beamOpacity, 0.52), 0.45, 0.78);
      lanternOpacity = clamp(Math.max(lanternOpacity, 0.58), 0.52, 0.82);
      milkyWayOpacity = 0;
    } else if (phase === 'night') {
      beamOpacity = clamp(Math.max(beamOpacity, 0.92), 0.88, 0.98);
      lanternOpacity = clamp(Math.max(lanternOpacity, 0.90), 0.86, 0.96);
    }

    const previewPhaseOverride = (previewState && previewState.themeId === 'faro') ? previewState.phaseOverride : null;

    if (previewPhaseOverride) {
      phase = previewPhaseOverride;
      skyColors = { ...PHASE_SKY_PALETTES[phase] };
      if (phase === 'dawn') {
        sunX = 0.20; sunElevDeg = 1.8; sunOpacity = 0.92; milkyWayOpacity = 0; beamOpacity = 0.28; lanternOpacity = 0.34;
      } else if (phase === 'day') {
        sunX = 0.48; sunElevDeg = 46; sunOpacity = 1.0; milkyWayOpacity = 0; beamOpacity = 0; lanternOpacity = 0;
      } else if (phase === 'dusk') {
        sunX = 0.80; sunElevDeg = 1.4; sunOpacity = 0.90; milkyWayOpacity = 0; beamOpacity = 0.68; lanternOpacity = 0.74;
      } else {
        sunX = 0.50; sunElevDeg = -18; sunOpacity = 0; milkyWayOpacity = 0.90; beamOpacity = 0.96; lanternOpacity = 0.92;
      }
    } else if (skyMode === 'always_day') {
      phase = 'day';
      skyColors = { ...PHASE_SKY_PALETTES.day };
      sunX = 0.48; sunElevDeg = 46; sunOpacity = 1.0; milkyWayOpacity = 0; beamOpacity = 0; lanternOpacity = 0;
    } else if (skyMode === 'always_night') {
      phase = 'night';
      skyColors = { ...PHASE_SKY_PALETTES.night };
      sunX = 0.50; sunElevDeg = -18; sunOpacity = 0; milkyWayOpacity = 0.90; beamOpacity = 0.96; lanternOpacity = 0.92;
    } else if (skyMode === 'follow_phone') {
      const sysDark = Boolean(hostHooks.isSystemDark());
      if (sysDark) {
        phase = 'night';
        skyColors = { ...PHASE_SKY_PALETTES.night };
        sunX = 0.50; sunElevDeg = -18; sunOpacity = 0; milkyWayOpacity = 0.90; beamOpacity = 0.96; lanternOpacity = 0.92;
      } else {
        phase = 'day';
        skyColors = { ...PHASE_SKY_PALETTES.day };
        sunX = 0.48; sunElevDeg = 46; sunOpacity = 1.0; milkyWayOpacity = 0; beamOpacity = 0; lanternOpacity = 0;
      }
    }

    // FASE 2B — Regola astronomica fedele per la Luna:
    // - Indipendente dal Sole e dalla fase del cielo.
    // - VISIBILE ANCHE DI GIORNO quando isAboveHorizon === true!
    // - MAI mostrata quando isAboveHorizon === false!
    const moonPos = realAstro.lunarPosition || {};
    const moonPhase = realAstro.lunarPhase || { phase: 0.25, illumination: 0.5 };
    const moonAbove = Boolean(moonPos.isAboveHorizon);
    const moonAltDeg = Number.isFinite(moonPos.altitudeDeg) ? moonPos.altitudeDeg : -15;
    const moonIll = clamp(Number(moonPhase.illumination), 0, 1);

    let moonOpacity = 0;
    let moonEarthshine = 0;
    let moonBlend = 'normal';

    if (moonAbove) {
      const horizonFade = smoothstep(-0.5, 4.0, moonAltDeg);
      if (phase === 'night') {
        moonOpacity = clamp((0.84 + 0.14 * moonIll) * horizonFade, 0, 0.98);
        moonEarthshine = 0.16;
        moonBlend = 'normal';
      } else if (phase === 'dusk' || phase === 'dawn') {
        moonOpacity = clamp((0.54 + 0.24 * moonIll) * horizonFade, 0, 0.82);
        moonEarthshine = 0.05;
        moonBlend = 'screen';
      } else {
        // Giorno: Luna diurna realistica (invisibile solo in Luna Nuova < 3% illuminazione)
        if (moonIll >= 0.03) {
          const altBoost = 0.45 + 0.55 * smoothstep(2, 22, moonAltDeg);
          moonOpacity = clamp((0.20 + 0.30 * moonIll) * altBoost * horizonFade, 0.16, 0.50);
        }
        moonEarthshine = 0;
        moonBlend = 'screen';
      }
    }

    const sunYNorm = clamp(sunElevDeg / 68, -0.22, 1.0);
    const moonYNorm = moonAbove ? clamp(moonAltDeg / 68, -0.08, 1.0) : -0.18;

    const welcomeTone = computeAdaptiveWelcomeTone(phase, skyColors.top, skyColors.mid);
    const barMeta = PHASE_BAR_META[phase] || PHASE_BAR_META.day;

    return {
      visualThemeId: getEffectiveVisualThemeId(),
      skyMode,
      previewPhaseOverride,
      location: loc,
      skyPhase: phase,
      isDarkUi: barMeta.isDark,
      barBgHex: barMeta.bg,
      skyColors,
      welcomeTone,
      sun: {
        x: sunX,
        y: sunYNorm,
        elevationDeg: sunElevDeg,
        opacity: sunOpacity
      },
      moon: {
        x: Number.isFinite(moonPos.moonX) ? moonPos.moonX : 0.22,
        y: moonYNorm,
        altitudeDeg: moonAltDeg,
        apparentAltitudeDeg: Number.isFinite(moonPos.apparentAltitudeDeg) ? moonPos.apparentAltitudeDeg : moonAltDeg,
        azimuthDeg: Number.isFinite(moonPos.azimuthDeg) ? moonPos.azimuthDeg : null,
        opacity: moonOpacity,
        earthshineOpacity: moonEarthshine,
        blendMode: moonBlend,
        isAboveHorizon: moonAbove,
        southernHemisphereFlip: Boolean(moonPos.southernHemisphereFlip),
        phase: moonPhase
      },
      atmosphere: {
        starsOpacity: milkyWayOpacity,
        milkyWayOpacity,
        beamOpacity,
        lanternOpacity
      },
      realAstro
    };
  }

  function applySceneVariablesToDOM(state) {
    const doc = getDoc();
    if (!doc) return;
    const rootEl = doc.documentElement;
    ensureSceneMounted();

    // Rimuove eventuali override inline di La Radice così comandano i token di faro-theme.css
    rootEl.style.removeProperty('--bg');
    rootEl.style.removeProperty('--accent');
    rootEl.style.removeProperty('--accent-dark');

    rootEl.setAttribute('data-visual-theme', 'faro');
    rootEl.setAttribute('data-sky-phase', state.skyPhase);
    rootEl.setAttribute('data-theme', state.isDarkUi ? 'dark' : 'light');

    // Aggiorna gradiente cielo dinamico (L0)
    if (state.skyColors) {
      rootEl.style.setProperty('--faro-sky-top', state.skyColors.top);
      rootEl.style.setProperty('--faro-sky-mid', state.skyColors.mid);
      rootEl.style.setProperty('--faro-sky-horizon', state.skyColors.horizon);
    }

    // Aggiorna colore adattivo del saluto e dei controlli top (senza card)
    if (state.welcomeTone) {
      rootEl.style.setProperty('--faro-welcome-text', state.welcomeTone.textColor);
      rootEl.style.setProperty('--faro-welcome-shadow', state.welcomeTone.textShadow);
      rootEl.style.setProperty('--faro-welcome-btn-bg', state.welcomeTone.btnBg);
      rootEl.style.setProperty('--faro-welcome-btn-border', state.welcomeTone.btnBorder);
    }

    // Aggiorna L3 (paesaggio fotografico scontornato con cross-fade fluido)
    updateLandscapePhaseAsset(state.skyPhase);

    // Mappatura coordinate astronomiche reali rispetto alla linea dell'orizzonte di L3
    const geo = computeViewportHorizonGeometry();
    const skySpan = Math.max(80, geo.horizonY - geo.skyTopSafe);
    const sunPxX = Math.round(state.sun.x * geo.vw);
    const sunPxY = Math.round(geo.horizonY - state.sun.y * skySpan);
    const moonPxX = Math.round(state.moon.x * geo.vw);
    const moonPxY = Math.round(geo.horizonY - state.moon.y * skySpan);

    rootEl.style.setProperty('--faro-sun-x', `${sunPxX}px`);
    rootEl.style.setProperty('--faro-sun-y', `${sunPxY}px`);
    rootEl.style.setProperty('--faro-sun-opacity', state.sun.opacity.toFixed(3));
    rootEl.style.setProperty('--faro-moon-x', `${moonPxX}px`);
    rootEl.style.setProperty('--faro-moon-y', `${moonPxY}px`);
    rootEl.style.setProperty('--faro-moon-opacity', state.moon.opacity.toFixed(3));
    rootEl.style.setProperty('--faro-moon-blend', state.moon.blendMode || 'normal');
    rootEl.style.setProperty('--faro-milkyway-opacity', state.atmosphere.milkyWayOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-stars-opacity', state.atmosphere.starsOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-beam-opacity', state.atmosphere.beamOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-lantern-opacity', state.atmosphere.lanternOpacity.toFixed(3));

    // Tonalità del disco solare: calda vicino all'orizzonte, limpida più in alto
    const isLowSun = state.sun.elevationDeg < 11;
    const sunDisc = doc.getElementById('faro-sun-disc');
    const sunMid = doc.getElementById('faro-sun-stop-mid');
    const sunOuter = doc.getElementById('faro-sun-stop-outer');
    if (sunDisc) sunDisc.setAttribute('fill', isLowSun ? '#FFE6BA' : '#FFFDF4');
    if (sunMid) sunMid.setAttribute('stop-color', isLowSun ? '#FFB46E' : '#FFE8A8');
    if (sunOuter) sunOuter.setAttribute('stop-color', isLowSun ? '#F48A4E' : '#FFD482');

    // Fase lunare reale + earthshine (spento di giorno per fusione screen naturale)
    const moonPathEl = doc.getElementById('faro-moon-lit-path');
    if (moonPathEl && state.moon.phase) {
      const d = buildMoonPhasePath(state.moon.phase.phase, state.moon.southernHemisphereFlip, 17);
      moonPathEl.setAttribute('d', d);
    }
    const moonEarthEl = doc.getElementById('faro-moon-earthshine');
    if (moonEarthEl) {
      moonEarthEl.setAttribute('opacity', String(state.moon.earthshineOpacity));
    }
    const moonHaloEl = doc.getElementById('faro-moon-halo');
    if (moonHaloEl) {
      moonHaloEl.setAttribute('opacity', state.skyPhase === 'day' ? '0.18' : '1');
    }

    const metaTheme = doc.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', state.barBgHex);
    hostHooks.syncSystemBars(state.barBgHex, state.isDarkUi);
    syncNavBarDOM();
    syncMoonHitTargetDOM(state);
  }

  function getNavBarMode() {
    const ls = getStorage();
    if (!ls) return 'show';
    const raw = String(ls.getItem(FARO_NAV_BAR_KEY) || 'show').trim().toLowerCase();
    return VALID_NAV_BAR_MODES.includes(raw) ? raw : 'show';
  }

  function isNavBarHidden() {
    return Boolean(isFaroRendered() && getNavBarMode() === 'hide');
  }

  function syncNavBarDOM() {
    const doc = getDoc();
    if (!doc || !doc.documentElement) return;
    const rootEl = doc.documentElement;
    if (isNavBarHidden()) {
      rootEl.setAttribute('data-faro-nav-hidden', 'true');
    } else if (typeof rootEl.removeAttribute === 'function') {
      rootEl.removeAttribute('data-faro-nav-hidden');
    }
  }

  function setNavBarMode(mode, options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const clean = VALID_NAV_BAR_MODES.includes(mode) ? mode : 'show';
    hostHooks.safeSetStorage(FARO_NAV_BAR_KEY, clean);
    syncNavBarDOM();
    renderSettingsUI();
    if (opts.silent !== true) {
      const en = hostHooks.getLang() === 'en';
      hostHooks.showToast(
        clean === 'hide'
          ? (_tr("Barra nascosta — scorri tra le schede o tocca in basso a destra", "Navigation bar hidden — swipe or tap bottom-right to show"))
          : (_tr("Barra di navigazione visibile", "Navigation bar visible"))
      );
    }
    return clean;
  }

  function showNavBarFromFloatingButton() {
    return setNavBarMode('show');
  }

  function clearFaroDOMAttributes() {
    const doc = getDoc();
    if (!doc) return;
    const rootEl = doc.documentElement;
    rootEl.setAttribute('data-visual-theme', 'radice');
    rootEl.removeAttribute('data-sky-phase');
    rootEl.removeAttribute('data-faro-welcome');
    if (typeof rootEl.removeAttribute === 'function') {
      rootEl.removeAttribute('data-faro-nav-hidden');
    }
    rootEl.classList.remove('faro-paused');
  }

  function applyCurrentVisualTheme(nowInput) {
    const effective = getEffectiveVisualThemeId();
    const prevEffective = lastEffectiveThemeId;
    lastEffectiveThemeId = effective;

    if (effective !== 'faro') {
      closeMoonInfoPanel();
      syncMoonHitTargetDOM(null);
      stopUpdateTimer();
      unmountSceneMedia();
      clearFaroDOMAttributes();
      lastComputedSnapshot = null;
      hostHooks.applyRadiceAppearance();
      if (typeof hostHooks.onVisualThemeChanged === 'function') {
        hostHooks.onVisualThemeChanged('radice', {
          isPreview: isPreviewActive(),
          changed: prevEffective !== 'radice'
        });
      }
      return null;
    }

    const state = computeEffectiveVisualState(nowInput);
    lastComputedSnapshot = state;
    applySceneVariablesToDOM(state);
    syncPauseAndTimerState();
    if (typeof hostHooks.onVisualThemeChanged === 'function') {
      hostHooks.onVisualThemeChanged('faro', {
        isPreview: isPreviewActive(),
        changed: prevEffective !== 'faro'
      });
    }
    return state;
  }

  // ---------------------------------------------------------------------------
  // Ciclo di aggiornamento ogni 60 secondi con pausa in background / blocco
  // ---------------------------------------------------------------------------
  function shouldRunLiveUpdates() {
    const doc = getDoc();
    if (!isFaroRendered()) return false;
    if (doc && doc.hidden) return false;
    if (hostHooks.isLocked()) return false;
    return true;
  }

  function stopUpdateTimer() {
    if (updateTimerId !== null) {
      try { clearInterval(updateTimerId); } catch (_) {}
      updateTimerId = null;
    }
  }

  function syncPauseAndTimerState() {
    const doc = getDoc();
    const active = shouldRunLiveUpdates();
    isPausedState = !active;
    if (doc && doc.documentElement) {
      doc.documentElement.classList.toggle('faro-paused', !active && isFaroRendered());
    }
    if (active) {
      if (updateTimerId === null) {
        updateTimerId = setInterval(() => {
          if (shouldRunLiveUpdates()) {
            refreshNow();
          } else {
            pauseUpdates();
          }
        }, UPDATE_INTERVAL_MS);
      }
    } else {
      stopUpdateTimer();
    }
  }

  function pauseUpdates() {
    isPausedState = true;
    stopUpdateTimer();
    const doc = getDoc();
    if (doc && doc.documentElement && isFaroRendered()) {
      doc.documentElement.classList.add('faro-paused');
    }
  }

  function resumeUpdates(nowInput) {
    if (!isFaroRendered()) {
      stopUpdateTimer();
      return null;
    }
    if (!shouldRunLiveUpdates()) {
      pauseUpdates();
      return null;
    }
    isPausedState = false;
    const doc = getDoc();
    if (doc && doc.documentElement) {
      doc.documentElement.classList.remove('faro-paused');
    }
    const state = refreshNow(nowInput);
    syncPauseAndTimerState();
    return state;
  }

  function refreshNow(nowInput) {
    if (!isFaroRendered()) return null;
    const state = computeEffectiveVisualState(nowInput);
    lastComputedSnapshot = state;
    applySceneVariablesToDOM(state);
    renderAstroStatusPill(state);
    return state;
  }

  function syncFromHost(nowInput) {
    return applyCurrentVisualTheme(nowInput);
  }

  // ---------------------------------------------------------------------------
  // Rendering UI Impostazioni, barra Anteprima e ricerca città offline
  // ---------------------------------------------------------------------------
  function renderAstroStatusPill(state) {
    const doc = getDoc();
    if (!doc) return;
    const pill = doc.getElementById('faro-status-pill');
    if (!pill) return;
    const st = state || lastComputedSnapshot || computeEffectiveVisualState();
    const en = hostHooks.getLang() === 'en';

    const phaseLabels = en
      ? { dawn: '🌅 Dawn', day: '☀️ Day', dusk: '🌇 Dusk', night: '🌌 Night' }
      : { dawn: '🌅 Alba', day: '☀️ Giorno', dusk: '🌇 Tramonto', night: '🌌 Notte' };

    const ev = st.realAstro && st.realAstro.solarEvents;
    let sunText = '';
    if (ev && ev.polarState === 'polar_day') {
      sunText = _tr("Giorno polare (sole 24h)", "Polar day (24h sun)");
    } else if (ev && ev.polarState === 'polar_night') {
      sunText = _tr("Notte polare", "Polar night");
    } else if (ev && ev.sunrise && ev.sunset) {
      sunText = _tf("Alba {0} · Tramonto {1}", "Sunrise {0} · Sunset {1}", [ev.sunrise.localHM, ev.sunset.localHM]);
    }

    const lp = st.moon.phase;
    const moonName = lp
      ? ((globalThis.AppI18n && lp.key && globalThis.AppI18n.getLunarPhaseLabel(lp.key, _faroLang())) || (en ? lp.nameEn : lp.nameIt))
      : '';
    const moonPct = lp ? Math.round(lp.illumination * 100) : 0;
    const moonHorizonTxt = st.moon.isAboveHorizon
      ? (_tr("sopra l'orizzonte", "above horizon"))
      : (_tr("sotto l'orizzonte", "below horizon"));

    const parts = [
      `${_tr("Ambientazione", "Atmosphere")}: ${phaseLabels[st.skyPhase] || st.skyPhase}`,
      sunText,
      moonName ? `${_tr("Luna", "Moon")}: ${moonName} (${moonPct}%, ${moonHorizonTxt})` : ''
    ].filter(Boolean);
    pill.textContent = parts.join(' · ');
  }

  function renderPreviewBar() {
    const doc = getDoc();
    if (!doc) return;
    const bar = doc.getElementById('faro-preview-bar');
    if (!bar) return;
    if (!previewState) {
      bar.classList.remove('show');
      return;
    }
    const en = hostHooks.getLang() === 'en';
    const titleEl = doc.getElementById('faro-preview-title');
    const phasesRow = doc.getElementById('faro-preview-phases');
    const applyBtn = doc.getElementById('btn-faro-preview-apply');
    const cancelBtn = doc.getElementById('btn-faro-preview-cancel');

    const themeName = previewState.themeId === 'faro'
      ? (_tr("Il Faro", "The Lighthouse"))
      : (_tr("La Radice", "The Root"));
    if (titleEl) {
      titleEl.textContent = _tf("👁️ Anteprima: {0} (non salvato)", "👁️ Preview: {0} (unsaved)", [themeName]);
    }
    if (applyBtn) applyBtn.textContent = _tr("✓ Applica tema", "✓ Apply theme");
    if (cancelBtn) cancelBtn.textContent = _tr("✕ Annulla", "✕ Cancel");

    if (phasesRow) {
      const showPhases = previewState.themeId === 'faro';
      phasesRow.style.display = showPhases ? 'grid' : 'none';
      const activePhase = previewState.phaseOverride || (lastComputedSnapshot ? lastComputedSnapshot.skyPhase : 'day');
      const labels = en
        ? { dawn: '🌅 Dawn', day: '☀️ Day', dusk: '🌇 Dusk', night: '🌌 Night' }
        : { dawn: '🌅 Alba', day: '☀️ Giorno', dusk: '🌇 Tramonto', night: '🌌 Notte' };
      phasesRow.querySelectorAll('.faro-preview-phase-btn').forEach((btn) => {
        const ph = btn.dataset.phase;
        if (labels[ph]) btn.textContent = labels[ph];
        const isAct = ph === activePhase;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      });
    }
    bar.classList.add('show');
  }

  function renderSettingsUI() {
    const doc = getDoc();
    if (!doc) return;
    const en = hostHooks.getLang() === 'en';
    const savedTheme = getSavedVisualThemeId();
    const effectiveTheme = getEffectiveVisualThemeId();
    const skyMode = getSkyMode();

    const cardRadice = doc.getElementById('theme-card-radice');
    const cardFaro = doc.getElementById('theme-card-faro');
    const badgeRadice = doc.getElementById('theme-badge-radice');
    const badgeFaro = doc.getElementById('theme-badge-faro');

    if (cardRadice) cardRadice.classList.toggle('active', effectiveTheme === 'radice');
    if (cardFaro) cardFaro.classList.toggle('active', effectiveTheme === 'faro');
    if (badgeRadice) {
      badgeRadice.textContent = savedTheme === 'radice'
        ? (_tr("Attivo", "Active"))
        : (_tr("Predefinito", "Default"));
    }
    if (badgeFaro) {
      badgeFaro.textContent = savedTheme === 'faro'
        ? (_tr("Attivo", "Active"))
        : (_tr("Alternativo", "Alternative"));
    }

    const radiceBox = doc.getElementById('settings-radice-box');
    const faroBox = doc.getElementById('settings-faro-box');
    if (radiceBox) radiceBox.style.display = effectiveTheme === 'radice' ? 'block' : 'none';
    if (faroBox) faroBox.style.display = effectiveTheme === 'faro' ? 'flex' : 'none';

    const skyTitle = doc.getElementById('lbl-faro-sky-title');
    if (skyTitle) skyTitle.textContent = _tr("🗼 Modalità cielo e atmosfera", "🗼 Sky & Atmosphere Mode");

    const skyLabels = en
      ? { always_day: '☀️ Always day', always_night: '🌌 Always night', follow_phone: '📱 Follow phone', follow_day: '🌅 Follow the day' }
      : { always_day: '☀️ Sempre giorno', always_night: '🌌 Sempre notte', follow_phone: '📱 Segui il telefono', follow_day: '🌅 Segui la giornata' };

    const skyGrid = doc.getElementById('faro-sky-grid');
    if (skyGrid) {
      skyGrid.querySelectorAll('.faro-sky-btn').forEach((btn) => {
        const m = btn.dataset.skymode;
        if (skyLabels[m]) btn.textContent = skyLabels[m];
        const act = m === skyMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const locBox = doc.getElementById('faro-location-box');
    if (locBox) {
      locBox.style.display = skyMode === 'follow_day' ? 'flex' : 'none';
    }
    const cityBox = doc.getElementById('faro-city-box');
    if (cityBox) {
      cityBox.style.display = (skyMode === 'follow_day' && !isGpsMode(getLocationMode())) ? 'flex' : 'none';
    }

    const cityTitle = doc.getElementById('lbl-faro-city-title');
    if (cityTitle) cityTitle.textContent = _tr("📍 Città per il ciclo solare (facoltativa, offline)", "📍 City for solar cycle (optional, offline)");

    const cityCurrent = doc.getElementById('faro-city-current');
    const clearBtn = doc.getElementById('btn-faro-city-clear');
    const savedCity = getSavedCity();
    const locMode = getLocationMode();
    if (cityCurrent) {
      if (locMode === 'city' && savedCity) {
        const label = getCities() ? getCities().formatCityLabel(savedCity, hostHooks.getLang()) : savedCity.name;
        cityCurrent.textContent = _tf("Città selezionata: {0} ({1})", "Selected city: {0} ({1})", [label, savedCity.tz]);
      } else {
        cityCurrent.textContent = _tr("Nessuna città selezionata — curva solare predefinita attiva.", "No city selected — using default local solar curve.");
      }
    }
    if (clearBtn) {
      clearBtn.style.display = (locMode === 'city' && savedCity) ? 'inline-block' : 'none';
      clearBtn.textContent = _tr("Rimuovi città", "Remove city");
    }

    const searchInp = doc.getElementById('faro-city-search');
    if (searchInp) {
      searchInp.placeholder = _tr("Cerca città (es. Roma, Milano, Córdoba, Tokyo...)", "Search city (e.g. Rome, London, Tokyo...)");
    }

    const navTitle = doc.getElementById('lbl-faro-nav-title');
    if (navTitle) navTitle.textContent = _tr("🧭 Barra di navigazione", "🧭 Navigation bar");

    const navMode = getNavBarMode();
    const navLabels = en
      ? { show: '👁️ Show bar', hide: '🙈 Hide bar' }
      : { show: '👁️ Mostra barra', hide: '🙈 Nascondi barra' };
    const navGrid = doc.getElementById('faro-nav-mode-grid');
    if (navGrid && typeof navGrid.querySelectorAll === 'function') {
      navGrid.querySelectorAll('.faro-sky-btn').forEach((btn) => {
        const m = btn.dataset.navmode;
        if (navLabels[m]) btn.textContent = navLabels[m];
        const act = m === navMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const recallBtn = doc.getElementById('faro-nav-recall-btn');
    if (recallBtn) {
      recallBtn.setAttribute('aria-label', _tr("Mostra barra di navigazione", "Show navigation bar"));
    }

    renderLocationUI();
    renderAstroStatusPill(lastComputedSnapshot);
    renderPreviewBar();
  }

  function handleCitySearchInput(query) {
    const doc = getDoc();
    const cities = getCities();
    if (!doc || !cities) return;
    const resBox = doc.getElementById('faro-city-results');
    if (!resBox) return;
    const q = String(query || '').trim();
    if (!q) {
      resBox.replaceChildren();
      resBox.style.display = 'none';
      return;
    }
    const lang = hostHooks.getLang();
    const matches = cities.searchCities(q, { lang, limit: 12 });
    resBox.replaceChildren();
    if (matches.length === 0) {
      const empty = doc.createElement('div');
      empty.style.fontSize = '0.78rem';
      empty.style.color = 'var(--muted)';
      empty.textContent = lang === 'en' ? 'No matching city found in offline catalog.' : 'Nessuna città trovata nel catalogo offline.';
      resBox.appendChild(empty);
      resBox.style.display = 'flex';
      return;
    }
    matches.forEach((c) => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'faro-city-item';
      btn.textContent = `${c.displayLabel} · ${c.tz}`;
      btn.addEventListener('click', () => selectCityById(c.id));
      resBox.appendChild(btn);
    });
    resBox.style.display = 'flex';
  }

  // ---------------------------------------------------------------------------
  // Compatibilità Backup & Ripristino (esporta solo città manuale, MAI GPS!)
  // ---------------------------------------------------------------------------
  function getBackupExportFields() {
    const visualThemeId = getSavedVisualThemeId();
    const faroSkyMode = getSkyMode();
    const faroNavBarMode = getNavBarMode();
    const locMode = getLocationMode();
    const savedCity = getSavedCity();
    const exportCity = (locMode === 'city' && savedCity) ? sanitizeCityObject(savedCity) : null;
    return {
      visualThemeId,
      faroSkyMode,
      faroNavBarMode,
      faroLocationMode: exportCity ? 'city' : 'none',
      faroCity: exportCity
    };
  }

  function applyBackupImportFields(profileObj) {
    if (!profileObj || typeof profileObj !== 'object' || Array.isArray(profileObj)) return;
    if (typeof profileObj.visualThemeId === 'string' && VALID_VISUAL_THEMES.includes(profileObj.visualThemeId)) {
      hostHooks.safeSetStorage(VISUAL_THEME_KEY, profileObj.visualThemeId);
    }
    if (typeof profileObj.faroSkyMode === 'string' && VALID_SKY_MODES.includes(profileObj.faroSkyMode)) {
      hostHooks.safeSetStorage(FARO_SKY_MODE_KEY, profileObj.faroSkyMode);
    }
    if (typeof profileObj.faroNavBarMode === 'string' && VALID_NAV_BAR_MODES.includes(profileObj.faroNavBarMode)) {
      hostHooks.safeSetStorage(FARO_NAV_BAR_KEY, profileObj.faroNavBarMode);
    }
    if (profileObj.faroLocationMode === 'city' && profileObj.faroCity) {
      const cleanCity = sanitizeCityObject(profileObj.faroCity);
      if (cleanCity) {
        dropGpsData();
        hostHooks.safeSetStorage(FARO_CITY_KEY, JSON.stringify(cleanCity));
        hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'city');
      }
    } else if (profileObj.faroLocationMode === 'none') {
      // Un backup non può mai attivare il GPS: modalità e coordinate GPS non vengono importate
      dropGpsData();
      hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'none');
    }
    previewState = null;
    applyCurrentVisualTheme();
    renderSettingsUI();
  }

  // ---------------------------------------------------------------------------
  // Luna interattiva — attiva ESCLUSIVAMENTE nella schermata dedicata Il Faro
  // ---------------------------------------------------------------------------
  const MOON_GPS_STALE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 giorni senza refresh in gps_24h
  let moonInfoPanelOpen = false;
  let lastMoonInfoData = null;

  function isFaroDedicatedScreenActive() {
    if (getEffectiveVisualThemeId() !== 'faro') return false;
    if (isPreviewActive()) return false;
    if (isPausedState || hostHooks.isLocked()) return false;
    const doc = getDoc();
    if (!doc) return false;
    const homeView = doc.getElementById('view-home');
    if (homeView && homeView.classList && !homeView.classList.contains('active')) return false;
    const faroTab = doc.getElementById('home-tab-0');
    if (!faroTab || !faroTab.classList || !faroTab.classList.contains('active')) return false;
    return true;
  }

  function computeInteractiveMoonInfo(nowInput) {
    const en = hostHooks.getLang() === 'en';
    const astro = getAstro();
    const nowMs = nowInput instanceof Date
      ? nowInput.getTime()
      : (typeof nowInput === 'number' ? nowInput : Date.now());
    if (!astro || typeof astro.getLunarPosition !== 'function' || !Number.isFinite(nowMs)) {
      return {
        ok: false,
        status: 'invalid',
        title: _tr("Posizione della Luna", "Moon position"),
        message: _tr("Impossibile calcolare la posizione della Luna in questo momento.", "Unable to calculate the Moon position right now.")
      };
    }

    const loc = resolveActiveLocation();
    if (!loc || loc.source === 'default') {
      return {
        ok: false,
        status: 'no_location',
        title: _tr("Posizione della Luna", "Moon position"),
        message: _tr("Imposta una città o attiva il GPS nelle Impostazioni per conoscere la posizione reale della Luna nel cielo.", "Set a city or enable GPS location in Settings to know the real position of the Moon in the sky.")
      };
    }

    const lat = Number(loc.lat);
    const lon = Number(loc.lon);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return {
        ok: false,
        status: 'invalid',
        title: _tr("Posizione della Luna", "Moon position"),
        message: _tr("I dati della posizione non sono validi. Aggiorna la località nelle Impostazioni.", "Location data is not valid. Please update your location in Settings.")
      };
    }

    if (loc.source === 'gps') {
      const gps = getGpsSnapshot();
      const locMode = getLocationMode();
      if (!gps || !Number.isFinite(gps.updatedAtMs) || gps.updatedAtMs > nowMs + 60000) {
        return {
          ok: false,
          status: 'stale_or_invalid',
          title: _tr("Posizione della Luna", "Moon position"),
          message: _tr("I dati GPS sono obsoleti o non attendibili. Aggiorna la posizione nelle Impostazioni.", "GPS data is out of date or unavailable. Update your location in Settings.")
        };
      }
      if (locMode === 'gps_auto_24h' && (nowMs - gps.updatedAtMs) > MOON_GPS_STALE_MAX_AGE_MS) {
        return {
          ok: false,
          status: 'stale_or_invalid',
          title: _tr("Posizione della Luna", "Moon position"),
          message: _tr("La posizione GPS salvata è datata. Aggiorna la posizione nelle Impostazioni per indicazioni attendibili.", "Your saved GPS location is outdated. Update your location in Settings for reliable sky guidance.")
        };
      }
    }

    const moonPos = astro.getLunarPosition(nowMs, lat, lon);
    if (!moonPos || !Number.isFinite(moonPos.azimuthDeg) || !Number.isFinite(moonPos.apparentAltitudeDeg)) {
      return {
        ok: false,
        status: 'invalid',
        title: _tr("Posizione della Luna", "Moon position"),
        message: _tr("Calcolo astronomico non disponibile.", "Astronomical calculation unavailable.")
      };
    }

    const dir = typeof astro.azimuthToCardinalDirection === 'function'
      ? astro.azimuthToCardinalDirection(moonPos.azimuthDeg, en ? 'en' : 'it')
      : null;
    if (!dir) {
      return {
        ok: false,
        status: 'invalid',
        title: _tr("Posizione della Luna", "Moon position"),
        message: _tr("Calcolo astronomico non disponibile.", "Astronomical calculation unavailable.")
      };
    }

    const azRounded = Math.round(dir.azimuthDeg) % 360;
    const altRounded = Math.round(moonPos.apparentAltitudeDeg);
    const isAbove = Boolean(moonPos.isAboveHorizon);

    if (!isAbove) {
      return {
        ok: true,
        status: 'below_horizon',
        isAboveHorizon: false,
        title: _tr("Posizione della Luna", "Moon position"),
        directionKey: dir.key,
        directionLabel: dir.label,
        directionPhrase: _tr("La Luna è attualmente sotto l'orizzonte.", "The Moon is currently below the horizon."),
        azimuthDeg: azRounded,
        altitudeDeg: altRounded,
        azimuthText: _tf("Azimut: {0}° ({1})", "Azimuth: {0}° ({1})", [azRounded, dir.label]),
        altitudeText: _tf("Altezza: {0}° sotto l'orizzonte.", "Altitude: {0}° below the horizon.", [Math.abs(altRounded)]),
        locationSource: loc.source,
        locationLabel: loc.label,
        timestampUtcMs: nowMs
      };
    }

    const altDisplay = Math.max(0, altRounded);
    return {
      ok: true,
      status: 'above_horizon',
      isAboveHorizon: true,
      title: _tr("Posizione della Luna", "Moon position"),
      directionKey: dir.key,
      directionLabel: dir.label,
      directionPhrase: dir.phrase,
      azimuthDeg: azRounded,
      altitudeDeg: altDisplay,
      azimuthText: _tf("Azimut: {0}° ({1})", "Azimuth: {0}° ({1})", [azRounded, dir.label]),
      altitudeText: _tf("Altezza: {0}° sopra l'orizzonte.", "Altitude: {0}° above the horizon.", [altDisplay]),
      locationSource: loc.source,
      locationLabel: loc.label,
      timestampUtcMs: nowMs
    };
  }

  function syncMoonHitTargetDOM(state) {
    const doc = getDoc();
    if (!doc) return;
    const btn = doc.getElementById('faro-moon-hit-target');
    if (!btn) return;
    const active = isFaroDedicatedScreenActive() &&
      Boolean(state && state.moon && state.moon.isAboveHorizon && state.moon.opacity > 0.05);
    if (!active) {
      btn.hidden = true;
      btn.setAttribute('hidden', '');
      btn.setAttribute('aria-hidden', 'true');
      btn.setAttribute('tabindex', '-1');
      if (moonInfoPanelOpen) closeMoonInfoPanel();
      return;
    }
    const en = hostHooks.getLang() === 'en';
    btn.hidden = false;
    btn.removeAttribute('hidden');
    btn.removeAttribute('aria-hidden');
    btn.removeAttribute('tabindex');
    btn.setAttribute(
      'aria-label',
      _tr("Luna: tocca per conoscere la sua posizione nel cielo", "Moon: tap for its real position in the sky")
    );
    btn.setAttribute('aria-expanded', moonInfoPanelOpen ? 'true' : 'false');
  }

  function renderMoonInfoPanel(info) {
    const doc = getDoc();
    if (!doc) return;
    const panel = doc.getElementById('faro-moon-info-panel');
    if (!panel) return;
    const titleEl = doc.getElementById('faro-moon-info-title');
    const dirEl = doc.getElementById('faro-moon-info-dir');
    const detailsEl = doc.getElementById('faro-moon-info-details');
    const locEl = doc.getElementById('faro-moon-info-loc');
    const closeBtn = doc.getElementById('faro-moon-info-close');
    const en = hostHooks.getLang() === 'en';

    if (titleEl) titleEl.textContent = info.title || (_tr("Posizione della Luna", "Moon position"));
    if (closeBtn) closeBtn.setAttribute('aria-label', _tr("Chiudi", "Close"));

    if (!info.ok) {
      if (dirEl) dirEl.textContent = info.message || '';
      if (detailsEl) {
        detailsEl.textContent = '';
        detailsEl.style.display = 'none';
      }
      if (locEl) {
        locEl.textContent = '';
        locEl.style.display = 'none';
      }
    } else {
      if (dirEl) dirEl.textContent = info.directionPhrase || '';
      if (detailsEl) {
        detailsEl.style.display = '';
        detailsEl.textContent = `${info.azimuthText}\n${info.altitudeText}`;
      }
      if (locEl) {
        locEl.style.display = info.locationLabel ? '' : 'none';
        locEl.textContent = info.locationLabel || '';
      }
    }

    panel.hidden = false;
    panel.removeAttribute('hidden');
    if (panel.classList) panel.classList.add('show');
  }

  function openMoonInfoPanel(nowInput) {
    if (!isFaroDedicatedScreenActive()) {
      closeMoonInfoPanel();
      return null;
    }
    const info = computeInteractiveMoonInfo(nowInput);
    lastMoonInfoData = info;
    moonInfoPanelOpen = true;
    renderMoonInfoPanel(info);
    const doc = getDoc();
    const btn = doc && doc.getElementById('faro-moon-hit-target');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    return info;
  }

  function closeMoonInfoPanel() {
    moonInfoPanelOpen = false;
    const doc = getDoc();
    if (!doc) return;
    const panel = doc.getElementById('faro-moon-info-panel');
    if (panel) {
      panel.hidden = true;
      panel.setAttribute('hidden', '');
      if (panel.classList) panel.classList.remove('show');
    }
    const btn = doc.getElementById('faro-moon-hit-target');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function handleMoonTap(nowInput) {
    if (!isFaroDedicatedScreenActive()) {
      closeMoonInfoPanel();
      return null;
    }
    if (moonInfoPanelOpen) {
      closeMoonInfoPanel();
      return null;
    }
    return openMoonInfoPanel(nowInput);
  }

  function isMoonInfoPanelOpen() {
    return moonInfoPanelOpen;
  }

  function onHostScreenChanged() {
    if (!isFaroDedicatedScreenActive()) {
      closeMoonInfoPanel();
    }
    syncMoonHitTargetDOM(lastComputedSnapshot);
  }

  // ---------------------------------------------------------------------------
  // Inizializzazione & collegamento con l'host (index.html)
  // ---------------------------------------------------------------------------
  function init(hooks) {
    if (hooks && typeof hooks === 'object') {
      hostHooks = { ...hostHooks, ...hooks };
    }
    lastEffectiveThemeId = null;
    applyCurrentVisualTheme();
    renderSettingsUI();
    maybeRefreshAutoGps24h();
  }

  function onHostLocked() {
    closeMoonInfoPanel();
    if (previewState) {
      cancelPreview({ silent: true });
    }
    const b = root && root.AndroidBridge;
    if (gpsInFlightSinceMs && b && typeof b.cancelFaroLocation === 'function') {
      try { b.cancelFaroLocation(); } catch (_) {}
    }
    gpsInFlightSinceMs = 0;
    pauseUpdates();
    syncMoonHitTargetDOM(null);
  }

  function onHostUnlocked() {
    resumeUpdates();
    syncMoonHitTargetDOM(lastComputedSnapshot);
    maybeRefreshAutoGps24h();
  }

  function onHostVisibilityChange(isHidden) {
    if (isHidden) {
      closeMoonInfoPanel();
      pauseUpdates();
    } else {
      resumeUpdates();
      syncMoonHitTargetDOM(lastComputedSnapshot);
      maybeRefreshAutoGps24h();
    }
  }

  function getRuntimeDiagnostics() {
    return {
      savedVisualThemeId: getSavedVisualThemeId(),
      effectiveVisualThemeId: getEffectiveVisualThemeId(),
      skyMode: getSkyMode(),
      navBarMode: getNavBarMode(),
      isNavBarHidden: isNavBarHidden(),
      locationMode: getLocationMode(),
      isPreviewActive: isPreviewActive(),
      isPaused: isPausedState,
      sceneMounted,
      activeLandscapePhase,
      moonInfoPanelOpen,
      lastMoonInfoData,
      timerRunning: updateTimerId !== null,
      updateIntervalMs: UPDATE_INTERVAL_MS,
      lastSnapshot: lastComputedSnapshot
    };
  }

  return {
    VERSION: '2.2.0',
    UPDATE_INTERVAL_MS,
    VISUAL_THEME_KEY,
    FARO_SKY_MODE_KEY,
    FARO_NAV_BAR_KEY,
    FARO_LOC_MODE_KEY,
    FARO_CITY_KEY,
    FARO_GPS_KEY,
    PHASE_BAR_META,
    LANDSCAPE_ASSETS,
    MILKYWAY_ASSET,
    BEAMS_ASSET,
    BEAMS_NIGHT_ASSET,
    init,
    getSavedVisualThemeId,
    getEffectiveVisualThemeId,
    isPreviewActive,
    getPreviewState,
    isFaroRendered,
    getSkyMode,
    setSkyMode,
    getNavBarMode,
    setNavBarMode,
    isNavBarHidden,
    showNavBarFromFloatingButton,
    getLocationMode,
    getSavedCity,
    resolveActiveLocation,
    selectCityById,
    clearSelectedCity,
    GPS_INTERVAL_MS,
    VALID_LOCATION_MODES,
    getGpsSnapshot,
    chooseLocationMode,
    requestGpsNow,
    maybeRefreshAutoGps24h,
    onNativeAppForeground,
    handleNativeLocationResult,
    revokeGpsConsent,
    openLocationSettings,
    openAppPermissionSettings,
    renderLocationUI,
    isFaroDedicatedScreenActive,
    computeInteractiveMoonInfo,
    handleMoonTap,
    openMoonInfoPanel,
    closeMoonInfoPanel,
    isMoonInfoPanelOpen,
    onHostScreenChanged,
    setVisualTheme,
    startPreview,
    setPreviewPhase,
    applyPreview,
    cancelPreview,
    buildMoonPhasePath,
    computeAdaptiveWelcomeTone,
    computeEffectiveVisualState,
    applyCurrentVisualTheme,
    syncFromHost,
    refreshNow,
    pauseUpdates,
    resumeUpdates,
    onHostLocked,
    onHostUnlocked,
    onHostVisibilityChange,
    renderSettingsUI,
    renderPreviewBar,
    handleCitySearchInput,
    getBackupExportFields,
    applyBackupImportFields,
    getRuntimeDiagnostics
  };
});
