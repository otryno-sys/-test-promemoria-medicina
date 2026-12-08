/**
 * Un Passo Alla Volta — Tema «Le Stagioni» (Fase 1B)
 * Controller isolato con due motori temporali indipendenti e matrice fotografica 4×4 (16 WebP):
 * - Motore Circadiano: Alba, Giorno, Tramonto, Notte (riusa in sola lettura FaroAstronomy,
 *   FaroCities e la località già configurata; fallback locale coerente se assente).
 * - Motore Stagionale: Primavera, Estate, Autunno, Inverno (StagioniCalendar offline con
 *   equinozi/solstizi, emisfero Nord/Sud e transizione simmetrica di 30 giorni ±15 gg).
 * - Compositore 16 immagini: fuori transizione monta 1 solo WebP (~2,3 MB RAM); durante la
 *   transizione di 30 giorni sfuma progressivamente i 2 WebP stagionali della stessa fase
 *   circadiana con opacity = w (~4,7 MB RAM); con La Radice/Il Faro attivi: 0 MB RAM.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.StagioniTheme = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const VISUAL_THEME_KEY = 'visual_theme_id_v1';
  const STAGIONI_SEASON_MODE_KEY = 'stagioni_season_mode_v1';
  const STAGIONI_SKY_MODE_KEY = 'stagioni_sky_mode_v1';

  // Chiavi posizione di Faro: SOLO LETTURA (nessuna duplicazione, nessun GPS in background)
  const FARO_LOC_MODE_KEY = 'faro_location_mode_v1';
  const FARO_CITY_KEY = 'faro_city_v1';
  const FARO_GPS_KEY = 'faro_gps_snapshot_v1';

  const VALID_SEASONS = ['spring', 'summer', 'autumn', 'winter'];
  const VALID_SEASON_MODES = ['auto', 'spring', 'summer', 'autumn', 'winter'];
  const VALID_SKY_MODES = ['follow_day', 'always_day', 'always_night', 'follow_phone'];
  const VALID_PHASES = ['dawn', 'day', 'dusk', 'night'];
  const UPDATE_INTERVAL_MS = 60000;

  const DEFAULT_FALLBACK_COORDS = { lat: 41.9028, lon: 12.4964, tz: 'Europe/Rome' };

  const ASSET_BASE = 'themes/stagioni/assets/';
  const PHASE_FILE_TOKEN = {
    dawn: 'alba',
    day: 'giorno',
    dusk: 'tramonto',
    night: 'notte'
  };

  function getAssetPath(season, phase) {
    const s = VALID_SEASONS.indexOf(season) !== -1 ? season : 'spring';
    const p = VALID_PHASES.indexOf(phase) !== -1 ? phase : 'day';
    return ASSET_BASE + 'stagioni-' + s + '-' + PHASE_FILE_TOKEN[p] + '.webp';
  }

  // Costruisce la matrice completa dei 16 percorsi WebP per ispezione e test
  const PHOTO_MATRIX = {};
  for (let i = 0; i < VALID_SEASONS.length; i++) {
    const s = VALID_SEASONS[i];
    PHOTO_MATRIX[s] = {};
    for (let j = 0; j < VALID_PHASES.length; j++) {
      const p = VALID_PHASES[j];
      PHOTO_MATRIX[s][p] = getAssetPath(s, p);
    }
  }

  let hostHooks = {
    getLang: () => 'it',
    isSystemDark: () => false,
    isLocked: () => false,
    applyRadiceAppearance: null,
    syncSystemBars: null,
    onVisualThemeChanged: null,
    showToast: null,
    safeSetStorage: null,
    safeRemoveStorage: null
  };

  let previewState = null; // null | { phaseOverride: null|phase, seasonOverride: null|'auto'|season }
  let sceneMounted = false;
  let currentBaseSrc = '';
  let currentBlendSrc = '';
  let updateTimerId = null;
  let isPausedState = false;
  let lastSnapshot = null;
  let testClockDate = null; // Solo per test automatici in memoria, mai persistito

  function getDoc() {
    return root && root.document ? root.document : null;
  }

  function getStorage() {
    return root && root.localStorage ? root.localStorage : null;
  }

  function getAstro() {
    return root && root.FaroAstronomy ? root.FaroAstronomy : null;
  }

  function getCities() {
    return root && root.FaroCities ? root.FaroCities : null;
  }

  function getCalendar() {
    return root && root.StagioniCalendar ? root.StagioniCalendar : null;
  }

  function getPalettes() {
    return root && root.StagioniPalettes ? root.StagioniPalettes : null;
  }

  function _tr(itText, enFallback) {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.t === 'function') {
      return globalThis.AppI18n.t(itText, enFallback);
    }
    return itText;
  }

  function _tf(itTpl, enTpl, args) {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.tf === 'function') {
      return globalThis.AppI18n.tf(itTpl, enTpl, args);
    }
    if (!Array.isArray(args)) return itTpl;
    return itTpl.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
  }

  function _readStorage(key) {
    const st = getStorage();
    if (!st) return null;
    try {
      return st.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function _writeStorage(key, val) {
    if (typeof hostHooks.safeSetStorage === 'function') {
      hostHooks.safeSetStorage(key, val);
      return;
    }
    const st = getStorage();
    if (!st) return;
    try {
      st.setItem(key, String(val));
    } catch (_) {}
  }

  function _parseJsonSafe(raw) {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function getSavedVisualThemeId() {
    const raw = _readStorage(VISUAL_THEME_KEY);
    if (raw === 'stagioni' || raw === 'faro' || raw === 'radice') return raw;
    return 'radice';
  }

  function isStagioniSaved() {
    return getSavedVisualThemeId() === 'stagioni';
  }

  function isPreviewActive() {
    return previewState !== null;
  }

  function isStagioniRendered() {
    return isPreviewActive() || isStagioniSaved();
  }

  function getSeasonMode() {
    const raw = _readStorage(STAGIONI_SEASON_MODE_KEY);
    return VALID_SEASON_MODES.indexOf(raw) !== -1 ? raw : 'auto';
  }

  function getSkyMode() {
    const raw = _readStorage(STAGIONI_SKY_MODE_KEY);
    return VALID_SKY_MODES.indexOf(raw) !== -1 ? raw : 'follow_day';
  }

  /**
   * Legge in sola lettura la posizione eventualmente configurata in Faro
   * (GPS snapshot locale o città manuale offline). Nessuna richiesta GPS,
   * nessuna modifica a Faro, fallback coerente se non configurata.
   */
  function readSharedLocation() {
    const locMode = _readStorage(FARO_LOC_MODE_KEY) || 'none';
    if (locMode === 'gps_once' || locMode === 'gps_auto_24h') {
      const gps = _parseJsonSafe(_readStorage(FARO_GPS_KEY));
      if (gps && typeof gps.lat === 'number' && Number.isFinite(gps.lat) && typeof gps.lon === 'number' && Number.isFinite(gps.lon)) {
        const tz = (typeof gps.tz === 'string' && gps.tz)
          ? gps.tz
          : (typeof Intl !== 'undefined' && Intl.DateTimeFormat ? Intl.DateTimeFormat().resolvedOptions().timeZone : DEFAULT_FALLBACK_COORDS.tz);
        return { lat: gps.lat, lon: gps.lon, tz: tz || DEFAULT_FALLBACK_COORDS.tz, source: 'gps' };
      }
    }
    const cityRaw = _parseJsonSafe(_readStorage(FARO_CITY_KEY));
    if (cityRaw) {
      let city = cityRaw;
      if (typeof cityRaw === 'string' && getCities() && typeof getCities().findCityById === 'function') {
        city = getCities().findCityById(cityRaw);
      }
      if (city && typeof city.lat === 'number' && Number.isFinite(city.lat) && typeof city.lon === 'number' && Number.isFinite(city.lon)) {
        return { lat: city.lat, lon: city.lon, tz: city.tz || DEFAULT_FALLBACK_COORDS.tz, source: 'city', cityName: city.name || '' };
      }
    }
    const deviceTz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
      ? (Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_FALLBACK_COORDS.tz)
      : DEFAULT_FALLBACK_COORDS.tz;
    return { lat: DEFAULT_FALLBACK_COORDS.lat, lon: DEFAULT_FALLBACK_COORDS.lon, tz: deviceTz, source: 'fallback' };
  }

  /**
   * Motore Circadiano indipendente: calcola la fase giornaliera (dawn | day | dusk | night).
   */
  function computeCircadianPhase(nowDate, location) {
    if (previewState && previewState.phaseOverride && VALID_PHASES.indexOf(previewState.phaseOverride) !== -1) {
      return previewState.phaseOverride;
    }
    const skyMode = getSkyMode();
    if (skyMode === 'always_day') return 'day';
    if (skyMode === 'always_night') return 'night';
    if (skyMode === 'follow_phone') {
      const dark = typeof hostHooks.isSystemDark === 'function' ? Boolean(hostHooks.isSystemDark()) : false;
      return dark ? 'night' : 'day';
    }

    const astro = getAstro();
    if (astro && typeof astro.computeSceneState === 'function') {
      try {
        const res = astro.computeSceneState(nowDate, {
          lat: location.lat,
          lon: location.lon,
          tz: location.tz
        });
        if (res && VALID_PHASES.indexOf(res.phase) !== -1) {
          return res.phase;
        }
      } catch (_) {}
    }

    const h = nowDate.getHours() + nowDate.getMinutes() / 60;
    if (h >= 5.5 && h < 8.0) return 'dawn';
    if (h >= 8.0 && h < 18.0) return 'day';
    if (h >= 18.0 && h < 20.5) return 'dusk';
    return 'night';
  }

  /**
   * Motore Stagionale indipendente: calcola stagione astronomica o manuale + peso transizione 30 gg.
   */
  function computeSeasonalInfo(nowDate, location) {
    const cal = getCalendar();
    const hemisphere = cal ? cal.resolveHemisphere(location.lat) : (location.lat < 0 ? 'south' : 'north');
    const effectiveMode = (previewState && previewState.seasonOverride && VALID_SEASON_MODES.indexOf(previewState.seasonOverride) !== -1)
      ? previewState.seasonOverride
      : getSeasonMode();

    if (effectiveMode !== 'auto') {
      if (cal && typeof cal.createManualSeasonState === 'function') {
        return Object.assign({ mode: effectiveMode }, cal.createManualSeasonState(effectiveMode, hemisphere));
      }
      return {
        mode: effectiveMode,
        hemisphere: hemisphere,
        fromSeason: effectiveMode,
        toSeason: effectiveMode,
        dominantSeason: effectiveMode,
        linearProgress: 0,
        weight: 0,
        inTransition: false,
        activeEvent: null,
        isManual: true
      };
    }

    if (cal && typeof cal.computeSeasonState === 'function') {
      return Object.assign({ mode: 'auto', isManual: false }, cal.computeSeasonState(nowDate, { hemisphere: hemisphere }));
    }

    return {
      mode: 'auto',
      hemisphere: hemisphere,
      fromSeason: 'spring',
      toSeason: 'spring',
      dominantSeason: 'spring',
      linearProgress: 0,
      weight: 0,
      inTransition: false,
      activeEvent: null,
      isManual: false
    };
  }

  /**
   * Calcola lo snapshot completo dei due motori + percorsi WebP attivi + palette risultante.
   */
  function computeState(customDate) {
    const now = customDate instanceof Date
      ? customDate
      : (testClockDate instanceof Date ? testClockDate : new Date());
    const location = readSharedLocation();
    const skyPhase = computeCircadianPhase(now, location);
    const seasonState = computeSeasonalInfo(now, location);
    const palMod = getPalettes();
    const palette = palMod
      ? palMod.resolvePalette(skyPhase, seasonState.fromSeason, seasonState.toSeason, seasonState.weight)
      : null;

    const basePhotoAsset = getAssetPath(seasonState.fromSeason, skyPhase);
    const blendPhotoAsset = seasonState.inTransition && seasonState.toSeason !== seasonState.fromSeason
      ? getAssetPath(seasonState.toSeason, skyPhase)
      : null;

    return {
      timestampMs: now.getTime(),
      location: location,
      skyMode: getSkyMode(),
      skyPhase: skyPhase,
      photoAsset: basePhotoAsset,
      blendPhotoAsset: blendPhotoAsset,
      blendWeight: blendPhotoAsset ? seasonState.weight : 0,
      seasonMode: seasonState.mode,
      season: seasonState,
      palette: palette,
      isDarkUi: palette ? Boolean(palette.isDarkUi) : skyPhase === 'night'
    };
  }

  // ---------------------------------------------------------------------------
  // Gestione DOM scena fotografica 4×4 (lazy mount/unmount a 0 MB se non attivo)
  // ---------------------------------------------------------------------------
  function mountSceneIfNeeded() {
    if (sceneMounted) return true;
    const doc = getDoc();
    if (!doc) return false;
    const layer = doc.getElementById('stagioni-scene-layer');
    if (!layer) return false;

    layer.innerHTML =
      '<div class="stagioni-photo-stack">' +
        '<img id="stagioni-photo-base" class="stagioni-photo-slot stagioni-photo-base visible" alt="" decoding="async" />' +
        '<img id="stagioni-photo-blend" class="stagioni-photo-slot stagioni-photo-blend" alt="" decoding="async" />' +
      '</div>' +
      '<div class="stagioni-scrim" aria-hidden="true"></div>';
    sceneMounted = true;
    currentBaseSrc = '';
    currentBlendSrc = '';
    return true;
  }

  function unmountScene() {
    stopTimer();
    const doc = getDoc();
    if (doc) {
      const layer = doc.getElementById('stagioni-scene-layer');
      if (layer) {
        layer.innerHTML = '';
        layer.classList.remove('active');
      }
      clearCssTokens(doc);
    }
    sceneMounted = false;
    currentBaseSrc = '';
    currentBlendSrc = '';
    lastSnapshot = null;
  }

  function updatePhotoLayers(doc, snap) {
    const baseImg = doc.getElementById('stagioni-photo-base');
    const blendImg = doc.getElementById('stagioni-photo-blend');
    if (!baseImg || !blendImg) return;

    if (currentBaseSrc !== snap.photoAsset) {
      baseImg.src = snap.photoAsset;
      currentBaseSrc = snap.photoAsset;
    }
    baseImg.dataset.phase = snap.skyPhase;
    baseImg.dataset.season = snap.season.fromSeason;
    baseImg.style.opacity = '1';

    if (snap.blendPhotoAsset && snap.blendWeight > 0) {
      if (currentBlendSrc !== snap.blendPhotoAsset) {
        blendImg.src = snap.blendPhotoAsset;
        currentBlendSrc = snap.blendPhotoAsset;
      }
      blendImg.dataset.phase = snap.skyPhase;
      blendImg.dataset.season = snap.season.toSeason;
      blendImg.classList.add('visible');
      blendImg.style.opacity = String(Number(snap.blendWeight.toFixed(4)));
    } else {
      blendImg.classList.remove('visible');
      blendImg.style.opacity = '0';
      if (currentBlendSrc !== '') {
        blendImg.removeAttribute('src');
        currentBlendSrc = '';
      }
    }
  }

  const TOKEN_KEYS = [
    '--stg-bg',
    '--stg-accent',
    '--stg-accent-dark',
    '--stg-secondary-accent',
    '--stg-text',
    '--stg-muted',
    '--stg-surface',
    '--stg-surface-strong',
    '--stg-border',
    '--stg-nav-bg',
    '--stg-scrim-top',
    '--stg-scrim-mid',
    '--stg-scrim-bottom'
  ];

  function applyCssTokens(doc, palette) {
    if (!doc || !palette) return;
    const rootStyle = doc.documentElement.style;
    rootStyle.setProperty('--stg-bg', palette.bg);
    rootStyle.setProperty('--stg-accent', palette.accent);
    rootStyle.setProperty('--stg-accent-dark', palette.accentDark);
    rootStyle.setProperty('--stg-secondary-accent', palette.secondaryAccent);
    rootStyle.setProperty('--stg-text', palette.text);
    rootStyle.setProperty('--stg-muted', palette.muted);
    rootStyle.setProperty('--stg-surface', palette.surfaceCss);
    rootStyle.setProperty('--stg-surface-strong', palette.surfaceStrongCss);
    rootStyle.setProperty('--stg-border', palette.borderCss);
    rootStyle.setProperty('--stg-nav-bg', palette.navBgCss);
    rootStyle.setProperty('--stg-scrim-top', palette.scrimTopCss);
    rootStyle.setProperty('--stg-scrim-mid', palette.scrimMidCss);
    rootStyle.setProperty('--stg-scrim-bottom', palette.scrimBottomCss);

    rootStyle.setProperty('--bg', palette.bg);
    rootStyle.setProperty('--accent', palette.accent);
    rootStyle.setProperty('--accent-dark', palette.accentDark);
  }

  function clearCssTokens(doc) {
    if (!doc) return;
    const rootStyle = doc.documentElement.style;
    for (let i = 0; i < TOKEN_KEYS.length; i++) {
      rootStyle.removeProperty(TOKEN_KEYS[i]);
    }
    doc.documentElement.removeAttribute('data-season');
    doc.documentElement.removeAttribute('data-stagioni-transition');
  }

  function startTimer() {
    if (updateTimerId || isPausedState) return;
    if (typeof setInterval === 'function') {
      updateTimerId = setInterval(function () {
        if (!isPausedState && isStagioniRendered()) {
          renderScene();
        }
      }, UPDATE_INTERVAL_MS);
    }
  }

  function stopTimer() {
    if (updateTimerId) {
      clearInterval(updateTimerId);
      updateTimerId = null;
    }
  }

  function renderScene(customDate) {
    const doc = getDoc();
    if (!doc) return null;

    if (!isStagioniRendered()) {
      if (sceneMounted) unmountScene();
      renderPreviewBar();
      return null;
    }

    mountSceneIfNeeded();
    const snap = computeState(customDate);
    lastSnapshot = snap;

    const layer = doc.getElementById('stagioni-scene-layer');
    if (layer) layer.classList.add('active');

    doc.documentElement.setAttribute('data-visual-theme', 'stagioni');
    doc.documentElement.setAttribute('data-sky-phase', snap.skyPhase);
    doc.documentElement.setAttribute('data-season', snap.season.dominantSeason);
    doc.documentElement.setAttribute('data-stagioni-transition', snap.season.inTransition ? 'true' : 'false');
    doc.documentElement.setAttribute('data-theme', snap.isDarkUi ? 'dark' : 'light');

    updatePhotoLayers(doc, snap);
    if (snap.palette) {
      applyCssTokens(doc, snap.palette);
      const metaTheme = doc.querySelector('meta[name="theme-color"]');
      if (metaTheme) metaTheme.setAttribute('content', snap.palette.bg);
      if (typeof hostHooks.syncSystemBars === 'function') {
        hostHooks.syncSystemBars(snap.palette.bg, snap.isDarkUi);
      }
    }

    startTimer();
    renderSettingsUI();
    renderPreviewBar();
    return snap;
  }

  // ---------------------------------------------------------------------------
  // Localizzazione 5 lingue tramite AppI18n (zero rami binari IT/EN)
  // ---------------------------------------------------------------------------
  function getSeasonLabel(seasonId) {
    if (seasonId === 'spring') return _tr('Primavera', 'Spring');
    if (seasonId === 'summer') return _tr('Estate', 'Summer');
    if (seasonId === 'autumn') return _tr('Autunno', 'Autumn');
    if (seasonId === 'winter') return _tr('Inverno', 'Winter');
    return _tr('Automatica', 'Automatic');
  }

  function getPhaseLabel(phaseId) {
    if (phaseId === 'dawn') return _tr('Alba', 'Dawn');
    if (phaseId === 'day') return _tr('Giorno', 'Day');
    if (phaseId === 'dusk') return _tr('Tramonto', 'Dusk');
    return _tr('Notte', 'Night');
  }

  function renderPreviewBar() {
    const doc = getDoc();
    if (!doc) return;
    const bar = doc.getElementById('stagioni-preview-bar');
    if (!bar) return;

    if (!previewState) {
      bar.classList.remove('show');
      bar.setAttribute('aria-hidden', 'true');
      return;
    }

    bar.classList.add('show');
    bar.setAttribute('aria-hidden', 'false');

    const titleEl = doc.getElementById('stagioni-preview-title');
    if (titleEl) {
      titleEl.textContent = _tr('Anteprima tema: Le Stagioni', 'Theme preview: The Seasons');
    }

    const activePhase = previewState.phaseOverride || (lastSnapshot ? lastSnapshot.skyPhase : 'day');
    const phaseLabels = {
      dawn: _tr('🌅 Alba', '🌅 Dawn'),
      day: _tr('☀️ Giorno', '☀️ Day'),
      dusk: _tr('🌇 Tramonto', '🌇 Dusk'),
      night: _tr('🌌 Notte', '🌌 Night')
    };
    const phasesRow = doc.getElementById('stagioni-preview-phases');
    if (phasesRow) {
      phasesRow.querySelectorAll('.stagioni-preview-phase-btn').forEach(function (btn) {
        const ph = btn.dataset.phase;
        if (phaseLabels[ph]) btn.textContent = phaseLabels[ph];
        const act = ph === activePhase;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-pressed', act ? 'true' : 'false');
      });
    }

    const activeSeason = previewState.seasonOverride || getSeasonMode();
    const seasonLabels = {
      auto: _tr('🔄 Auto', '🔄 Auto'),
      spring: _tr('🌱 Primavera', '🌱 Spring'),
      summer: _tr('☀️ Estate', '☀️ Summer'),
      autumn: _tr('🍂 Autunno', '🍂 Autumn'),
      winter: _tr('❄️ Inverno', '❄️ Winter')
    };
    const seasonsRow = doc.getElementById('stagioni-preview-seasons');
    if (seasonsRow) {
      seasonsRow.querySelectorAll('.stagioni-preview-season-btn').forEach(function (btn) {
        const s = btn.dataset.season;
        if (seasonLabels[s]) btn.textContent = seasonLabels[s];
        const act = s === activeSeason;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-pressed', act ? 'true' : 'false');
      });
    }

    const applyBtn = doc.getElementById('btn-stagioni-preview-apply');
    const cancelBtn = doc.getElementById('btn-stagioni-preview-cancel');
    if (applyBtn) applyBtn.textContent = _tr('✓ Applica tema', '✓ Apply theme');
    if (cancelBtn) cancelBtn.textContent = _tr('✕ Annulla', '✕ Cancel');
  }

  function renderSettingsUI() {
    const doc = getDoc();
    if (!doc) return;

    const saved = getSavedVisualThemeId();
    const rendered = isStagioniRendered();

    const cardStagioni = doc.getElementById('theme-card-stagioni');
    const badgeStagioni = doc.getElementById('theme-badge-stagioni');
    const titleStagioni = doc.getElementById('theme-title-stagioni');
    const descStagioni = doc.getElementById('theme-desc-stagioni');
    const previewBtnStagioni = doc.getElementById('btn-theme-preview-stagioni');
    const applyBtnStagioni = doc.getElementById('btn-theme-use-stagioni');

    if (titleStagioni) titleStagioni.textContent = _tr('Le Stagioni', 'The Seasons');
    if (descStagioni) descStagioni.textContent = _tr('Fotografie reali nel ciclo del giorno che cambiano naturalmente con le quattro stagioni.', 'Real photographs across the daily cycle that naturally evolve with the four seasons.');
    if (previewBtnStagioni) previewBtnStagioni.textContent = _tr('👁️ Anteprima', '👁️ Preview');
    if (applyBtnStagioni) applyBtnStagioni.textContent = _tr('Usa', 'Use');

    if (cardStagioni) cardStagioni.classList.toggle('active', rendered);
    if (badgeStagioni) {
      badgeStagioni.textContent = saved === 'stagioni'
        ? _tr('Attivo', 'Active')
        : _tr('Alternativo', 'Alternative');
    }

    if (rendered) {
      const cardRadice = doc.getElementById('theme-card-radice');
      const cardFaro = doc.getElementById('theme-card-faro');
      const badgeRadice = doc.getElementById('theme-badge-radice');
      const badgeFaro = doc.getElementById('theme-badge-faro');
      if (cardRadice) cardRadice.classList.remove('active');
      if (cardFaro) cardFaro.classList.remove('active');
      if (badgeRadice && saved === 'stagioni') badgeRadice.textContent = _tr('Predefinito', 'Default');
      if (badgeFaro && saved === 'stagioni') badgeFaro.textContent = _tr('Alternativo', 'Alternative');

      const radiceBox = doc.getElementById('settings-radice-box');
      const faroBox = doc.getElementById('settings-faro-box');
      if (radiceBox) radiceBox.style.display = 'none';
      if (faroBox) faroBox.style.display = 'none';
    }

    const stagioniBox = doc.getElementById('settings-stagioni-box');
    if (stagioniBox) {
      stagioniBox.style.display = rendered ? 'flex' : 'none';
    }

    const seasonTitle = doc.getElementById('lbl-stagioni-season-title');
    if (seasonTitle) seasonTitle.textContent = _tr('🍂 Stagione del paesaggio e interfaccia', '🍂 Landscape and interface season');

    const seasonMode = getSeasonMode();
    const seasonButtonsMap = {
      auto: _tr('🔄 Automatica', '🔄 Automatic'),
      spring: _tr('🌱 Primavera', '🌱 Spring'),
      summer: _tr('☀️ Estate', '☀️ Summer'),
      autumn: _tr('🍂 Autunno', '🍂 Autumn'),
      winter: _tr('❄️ Inverno', '❄️ Winter')
    };
    const seasonGrid = doc.getElementById('stagioni-season-grid');
    if (seasonGrid) {
      seasonGrid.setAttribute('aria-label', _tr('Selezione stagione', 'Season selection'));
      seasonGrid.querySelectorAll('.stagioni-opt-btn').forEach(function (btn) {
        const m = btn.dataset.seasonmode;
        if (seasonButtonsMap[m]) btn.textContent = seasonButtonsMap[m];
        const act = m === seasonMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const skyTitle = doc.getElementById('lbl-stagioni-sky-title');
    if (skyTitle) skyTitle.textContent = _tr('🌤️ Ciclo giornaliero (Alba, Giorno, Tramonto, Notte)', '🌤️ Daily cycle (Dawn, Day, Dusk, Night)');

    const skyMode = getSkyMode();
    const skyButtonsMap = {
      follow_day: _tr('🌅 Segui la giornata', '🌅 Follow the day'),
      always_day: _tr('☀️ Sempre giorno', '☀️ Always day'),
      always_night: _tr('🌌 Sempre notte', '🌌 Always night'),
      follow_phone: _tr('📱 Segui il telefono', '📱 Follow phone')
    };
    const skyGrid = doc.getElementById('stagioni-sky-grid');
    if (skyGrid) {
      skyGrid.setAttribute('aria-label', _tr('Ciclo giornaliero Tema Le Stagioni', 'The Seasons daily cycle'));
      skyGrid.querySelectorAll('.stagioni-opt-btn').forEach(function (btn) {
        const m = btn.dataset.skymode;
        if (skyButtonsMap[m]) btn.textContent = skyButtonsMap[m];
        const act = m === skyMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const statusPill = doc.getElementById('stagioni-status-pill');
    if (statusPill && rendered) {
      const snap = lastSnapshot || computeState();
      const phaseTxt = getPhaseLabel(snap.skyPhase);
      const hemiTxt = snap.season.hemisphere === 'south'
        ? _tr('Emisfero Sud', 'Southern Hemisphere')
        : _tr('Emisfero Nord', 'Northern Hemisphere');
      let seasonTxt;
      if (snap.season.isManual) {
        seasonTxt = _tf('{0} (manuale)', '{0} (manual)', [getSeasonLabel(snap.season.dominantSeason)]);
      } else if (snap.season.inTransition) {
        const pct = Math.round(snap.season.weight * 100);
        seasonTxt = _tf('Transizione {0} → {1} ({2}%) · {3}', 'Transition {0} → {1} ({2}%) · {3}', [
          getSeasonLabel(snap.season.fromSeason),
          getSeasonLabel(snap.season.toSeason),
          pct,
          hemiTxt
        ]);
      } else {
        seasonTxt = _tf('{0} · {1}', '{0} · {1}', [getSeasonLabel(snap.season.dominantSeason), hemiTxt]);
      }
      statusPill.textContent = _tf('{0} · {1}', '{0} · {1}', [phaseTxt, seasonTxt]);
    }

    const noteEl = doc.getElementById('lbl-stagioni-loc-note');
    if (noteEl) {
      noteEl.textContent = _tr(
        'La scelta manuale della stagione mantiene attivo il ciclo alba-giorno-tramonto-notte. Posizione ed emisfero riutilizzano in sola lettura la località configurata.',
        'Manual season selection keeps the dawn-day-dusk-night cycle active. Location and hemisphere reuse your configured place in read-only mode.'
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Azioni utente e coordinamento con La Radice / Il Faro
  // ---------------------------------------------------------------------------
  function setVisualTheme(themeId) {
    if (themeId !== 'stagioni') {
      return deactivateTo(themeId === 'faro' ? 'faro' : 'radice');
    }

    previewState = null;

    if (root && root.FaroTheme) {
      try {
        if (typeof root.FaroTheme.isPreviewActive === 'function' && root.FaroTheme.isPreviewActive()) {
          root.FaroTheme.cancelPreview();
        }
        if (typeof root.FaroTheme.isFaroRendered === 'function' && root.FaroTheme.isFaroRendered()) {
          root.FaroTheme.setVisualTheme('radice');
        }
      } catch (_) {}
    }

    _writeStorage(VISUAL_THEME_KEY, 'stagioni');
    const snap = renderScene();
    if (typeof hostHooks.onVisualThemeChanged === 'function') {
      try { hostHooks.onVisualThemeChanged('stagioni', { changed: true }); } catch (_) {}
    }
    if (typeof hostHooks.showToast === 'function') {
      hostHooks.showToast(_tr('Tema Le Stagioni attivato', 'The Seasons theme activated'));
    }
    return snap;
  }

  function deactivateTo(targetThemeId) {
    const cleanTarget = targetThemeId === 'faro' ? 'faro' : 'radice';
    previewState = null;
    if (sceneMounted || getSavedVisualThemeId() === 'stagioni') {
      unmountScene();
    }
    if (root && root.FaroTheme && typeof root.FaroTheme.setVisualTheme === 'function') {
      root.FaroTheme.setVisualTheme(cleanTarget);
    } else {
      _writeStorage(VISUAL_THEME_KEY, cleanTarget);
    }
    renderSettingsUI();
    renderPreviewBar();
  }

  function setSeasonMode(mode) {
    if (VALID_SEASON_MODES.indexOf(mode) === -1) return null;
    _writeStorage(STAGIONI_SEASON_MODE_KEY, mode);
    if (previewState) {
      previewState.seasonOverride = mode;
    }
    return renderScene();
  }

  function setSkyMode(mode) {
    if (VALID_SKY_MODES.indexOf(mode) === -1) return null;
    _writeStorage(STAGIONI_SKY_MODE_KEY, mode);
    if (previewState) {
      previewState.phaseOverride = null;
    }
    return renderScene();
  }

  function startPreview() {
    if (root && root.FaroTheme && typeof root.FaroTheme.isPreviewActive === 'function' && root.FaroTheme.isPreviewActive()) {
      try { root.FaroTheme.cancelPreview(); } catch (_) {}
    }
    const doc = getDoc();
    if (doc) {
      const faroLayer = doc.getElementById('faro-scene-layer');
      if (faroLayer) faroLayer.style.visibility = 'hidden';
    }
    previewState = {
      phaseOverride: null,
      seasonOverride: getSeasonMode()
    };
    return renderScene();
  }

  function setPreviewPhase(phase) {
    if (!previewState || VALID_PHASES.indexOf(phase) === -1) return null;
    previewState.phaseOverride = phase;
    return renderScene();
  }

  function setPreviewSeason(seasonMode) {
    if (!previewState || VALID_SEASON_MODES.indexOf(seasonMode) === -1) return null;
    previewState.seasonOverride = seasonMode;
    return renderScene();
  }

  function applyPreview() {
    if (!previewState) return null;
    const chosenSeason = previewState.seasonOverride;
    if (chosenSeason && VALID_SEASON_MODES.indexOf(chosenSeason) !== -1) {
      _writeStorage(STAGIONI_SEASON_MODE_KEY, chosenSeason);
    }
    const doc = getDoc();
    if (doc) {
      const faroLayer = doc.getElementById('faro-scene-layer');
      if (faroLayer) faroLayer.style.visibility = '';
    }
    return setVisualTheme('stagioni');
  }

  function cancelPreview() {
    if (!previewState) return;
    previewState = null;
    const doc = getDoc();
    if (doc) {
      const faroLayer = doc.getElementById('faro-scene-layer');
      if (faroLayer) faroLayer.style.visibility = '';
    }
    if (isStagioniSaved()) {
      renderScene();
    } else {
      unmountScene();
      const saved = getSavedVisualThemeId();
      if (root && root.FaroTheme && typeof root.FaroTheme.syncFromHost === 'function') {
        if (saved === 'faro') {
          root.FaroTheme.syncFromHost();
        } else {
          if (doc) doc.documentElement.setAttribute('data-visual-theme', 'radice');
          if (typeof hostHooks.applyRadiceAppearance === 'function') {
            hostHooks.applyRadiceAppearance();
          }
          if (typeof root.FaroTheme.renderSettingsUI === 'function') {
            root.FaroTheme.renderSettingsUI();
          }
        }
      }
      renderSettingsUI();
      renderPreviewBar();
    }
  }

  function syncFromHost() {
    if (!isStagioniRendered()) return null;
    return renderScene();
  }

  function onHostVisibilityChange(isHidden) {
    isPausedState = Boolean(isHidden);
    if (isPausedState) {
      stopTimer();
    } else if (isStagioniRendered()) {
      renderScene();
    }
  }

  function onHostLocked() {
    isPausedState = true;
    stopTimer();
    if (previewState) cancelPreview();
  }

  function onHostUnlocked() {
    isPausedState = false;
    if (isStagioniRendered()) {
      renderScene();
    }
  }

  function onHostScreenChanged() {
    if (isStagioniRendered()) {
      renderSettingsUI();
    }
  }

  function init(hooks) {
    if (hooks && typeof hooks === 'object') {
      hostHooks = Object.assign({}, hostHooks, hooks);
    }
    if (isStagioniSaved()) {
      renderScene();
    } else {
      renderSettingsUI();
      renderPreviewBar();
    }
  }

  return {
    VISUAL_THEME_KEY: VISUAL_THEME_KEY,
    STAGIONI_SEASON_MODE_KEY: STAGIONI_SEASON_MODE_KEY,
    STAGIONI_SKY_MODE_KEY: STAGIONI_SKY_MODE_KEY,
    PHOTO_MATRIX: PHOTO_MATRIX,
    VALID_SEASONS: VALID_SEASONS.slice(),
    VALID_SEASON_MODES: VALID_SEASON_MODES.slice(),
    VALID_SKY_MODES: VALID_SKY_MODES.slice(),
    VALID_PHASES: VALID_PHASES.slice(),
    getAssetPath: getAssetPath,
    init: init,
    setVisualTheme: setVisualTheme,
    deactivateTo: deactivateTo,
    setSeasonMode: setSeasonMode,
    setSkyMode: setSkyMode,
    getSeasonMode: getSeasonMode,
    getSkyMode: getSkyMode,
    getSavedVisualThemeId: getSavedVisualThemeId,
    isStagioniSaved: isStagioniSaved,
    isStagioniRendered: isStagioniRendered,
    isPreviewActive: isPreviewActive,
    startPreview: startPreview,
    setPreviewPhase: setPreviewPhase,
    setPreviewSeason: setPreviewSeason,
    applyPreview: applyPreview,
    cancelPreview: cancelPreview,
    computeState: computeState,
    renderScene: renderScene,
    renderSettingsUI: renderSettingsUI,
    syncFromHost: syncFromHost,
    onHostVisibilityChange: onHostVisibilityChange,
    onHostLocked: onHostLocked,
    onHostUnlocked: onHostUnlocked,
    onHostScreenChanged: onHostScreenChanged,
    getSnapshot: function () { return lastSnapshot; },
    setTestDate: function (d) { testClockDate = d instanceof Date ? d : null; }
  };
});
