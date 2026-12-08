/**
 * Un Passo Alla Volta — Tema «Le Stagioni» (Fase 2 — Parità Funzionale Completa con Il Faro)
 *
 * Architettura isolata con due motori temporali indipendenti + parità 100% con Il Faro:
 * - Motore Circadiano & Astri: 4 fasi (Alba, Giorno, Tramonto, Notte) + Sole e Luna animati
 *   con movimento astronomico reale, fase lunare SVG, Luna diurna, occlusione dietro le colline
 *   e Luna interattiva su #home-tab-0 (riusa FaroAstronomy, FaroCities e FaroTheme).
 * - Motore Stagionale: 4 stagioni astronomiche (Meeus Cap. 27), emisfero Nord/Sud,
 *   transizione graduale simmetrica di 30 giorni (±15 gg) sui 16 WebP e sulle 16 palette WCAG AA.
 * - Gestione autonoma della località in #settings-stagioni-box (città offline, GPS una tantum,
 *   GPS ogni 24 ore, permessi e revoca) delegata a FaroTheme come unica fonte di verità.
 * - Barra di navigazione nascondibile + pulsante flottante 44×44 + anteprima live su #home-tab-0.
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
  const STAGIONI_NAV_BAR_KEY = 'stagioni_nav_bar_mode_v1';

  // Chiavi posizione globali gestite da FaroTheme (unica fonte di verità)
  const FARO_LOC_MODE_KEY = 'faro_location_mode_v1';
  const FARO_CITY_KEY = 'faro_city_v1';
  const FARO_GPS_KEY = 'faro_gps_snapshot_v1';

  const VALID_SEASONS = ['spring', 'summer', 'autumn', 'winter'];
  const VALID_SEASON_MODES = ['auto', 'spring', 'summer', 'autumn', 'winter'];
  const VALID_SKY_MODES = ['follow_day', 'always_day', 'always_night', 'follow_phone'];
  const VALID_NAV_BAR_MODES = ['show', 'hide'];
  const VALID_PHASES = ['dawn', 'day', 'dusk', 'night'];
  const UPDATE_INTERVAL_MS = 60000;

  const DEFAULT_FALLBACK_COORDS = { lat: 41.9028, lon: 12.4964, tz: 'Europe/Rome' };

  // Orizzonte reale misurato sulle 16 fotografie (per occlusione naturale Sole/Luna dietro le colline)
  const HORIZON_Y_PCT = {
    dawn: 47.8,
    day: 55.0,
    dusk: 47.0,
    night: 47.4
  };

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
  let moonInfoOpen = false;
  let nativeCallbacksWrapped = false;

  function getDoc() {
    return root && root.document ? root.document : null;
  }

  function getStorage() {
    return root && root.localStorage ? root.localStorage : null;
  }

  function getFaro() {
    return root && root.FaroTheme ? root.FaroTheme : null;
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

  function clamp(v, min, max) {
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function _lang() {
    if (globalThis.AppI18n && typeof globalThis.AppI18n.getEffectiveLang === 'function') {
      return globalThis.AppI18n.getEffectiveLang();
    }
    return hostHooks.getLang ? hostHooks.getLang() : 'it';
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

  function getNavBarMode() {
    const raw = _readStorage(STAGIONI_NAV_BAR_KEY);
    return VALID_NAV_BAR_MODES.indexOf(raw) !== -1 ? raw : 'show';
  }

  function isNavBarHidden() {
    return isStagioniRendered() && getNavBarMode() === 'hide';
  }

  /**
   * Legge la posizione globale dall'unica fonte di verità (FaroTheme / chiavi globali).
   */
  function readSharedLocation() {
    const faro = getFaro();
    if (faro && typeof faro.resolveActiveLocation === 'function') {
      try {
        const res = faro.resolveActiveLocation();
        if (res && typeof res.lat === 'number' && Number.isFinite(res.lat) && typeof res.lon === 'number' && Number.isFinite(res.lon)) {
          return {
            lat: res.lat,
            lon: res.lon,
            tz: res.tz || DEFAULT_FALLBACK_COORDS.tz,
            source: res.source || 'fallback',
            cityName: res.city ? (res.city.name || '') : '',
            city: res.city || null
          };
        }
      } catch (_) {}
    }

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
        return { lat: city.lat, lon: city.lon, tz: city.tz || DEFAULT_FALLBACK_COORDS.tz, source: 'city', cityName: city.name || '', city: city };
      }
    }
    const deviceTz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
      ? (Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_FALLBACK_COORDS.tz)
      : DEFAULT_FALLBACK_COORDS.tz;
    return { lat: DEFAULT_FALLBACK_COORDS.lat, lon: DEFAULT_FALLBACK_COORDS.lon, tz: deviceTz, source: 'fallback' };
  }

  function formatTimeInTz(dateObj, tz) {
    if (!(dateObj instanceof Date) || !Number.isFinite(dateObj.getTime())) return null;
    try {
      return new Intl.DateTimeFormat(_lang() === 'en' ? 'en-GB' : _lang(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: tz || undefined
      }).format(dateObj);
    } catch (_) {
      const hh = String(dateObj.getHours()).padStart(2, '0');
      const mm = String(dateObj.getMinutes()).padStart(2, '0');
      return hh + ':' + mm;
    }
  }

  /**
   * Calcola lo stato astronomico completo (fase, Sole, Luna, alba/tramonto) da FaroAstronomy.
   */
  function computeAstroSnapshot(nowDate, location) {
    const astro = getAstro();
    if (astro && typeof astro.computeSkyState === 'function') {
      try {
        return astro.computeSkyState({
          date: nowDate,
          lat: location.lat,
          lon: location.lon,
          timeZone: location.tz
        });
      } catch (_) {}
    }
    return null;
  }

  /**
   * Motore Circadiano indipendente: fase fotografica (dawn | day | dusk | night).
   */
  function computeCircadianPhase(nowDate, astroSnap) {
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
    if (astroSnap && VALID_PHASES.indexOf(astroSnap.skyPhase) !== -1) {
      return astroSnap.skyPhase;
    }
    const h = nowDate.getHours() + nowDate.getMinutes() / 60;
    if (h >= 5.5 && h < 8.0) return 'dawn';
    if (h >= 8.0 && h < 18.0) return 'day';
    if (h >= 18.0 && h < 20.5) return 'dusk';
    return 'night';
  }

  /**
   * Proietta azimut (0..360°) e altitudine (-90..90°) in coordinate percentuali (xPct, yPct)
   * rispetto all'orizzonte reale della fotografia attiva (Est a sinistra -> Ovest a destra).
   */
  function projectCelestialToStage(azDeg, altDeg, hemisphere, horizonYPct) {
    const az = ((Number(azDeg) % 360) + 360) % 360;
    const alt = Number.isFinite(altDeg) ? altDeg : -20;
    let xNorm;
    if (hemisphere === 'south') {
      const shifted = (90 - az + 360) % 360;
      xNorm = shifted <= 180 ? shifted / 180 : (360 - shifted) / 180;
    } else {
      const shifted = (az - 90 + 360) % 360;
      xNorm = shifted <= 180 ? shifted / 180 : (360 - shifted) / 180;
    }
    const xPct = clamp(10 + xNorm * 80, 6, 94);
    const skySpan = Math.max(24, horizonYPct - 9);
    const yPct = horizonYPct - (clamp(alt, -12, 72) / 68) * skySpan;
    return {
      xPct: Number(xPct.toFixed(2)),
      yPct: Number(yPct.toFixed(2)),
      aboveHorizon: alt > -0.8
    };
  }

  /**
   * Motore Stagionale indipendente: stagione astronomica o manuale + peso transizione 30 gg.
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
   * Calcola lo snapshot completo dei due motori + astri Sole/Luna + percorsi WebP + palette.
   */
  function computeState(customDate) {
    const now = customDate instanceof Date
      ? customDate
      : (testClockDate instanceof Date ? testClockDate : new Date());
    const location = readSharedLocation();
    const astroSnap = computeAstroSnapshot(now, location);
    const skyPhase = computeCircadianPhase(now, astroSnap);
    const seasonState = computeSeasonalInfo(now, location);
    const palMod = getPalettes();
    const palette = palMod
      ? palMod.resolvePalette(skyPhase, seasonState.fromSeason, seasonState.toSeason, seasonState.weight)
      : null;

    const horizonY = HORIZON_Y_PCT[skyPhase] || 48.0;

    // Dati Sole e Luna reali da FaroAstronomy.computeSkyState (anche con stagione manuale!)
    const sunRaw = astroSnap && astroSnap.solarPosition ? astroSnap.solarPosition : null;
    const moonPosRaw = astroSnap && astroSnap.lunarPosition ? astroSnap.lunarPosition : null;
    const moonPhaseRaw = astroSnap && astroSnap.lunarPhase ? astroSnap.lunarPhase : null;

    const sunAz = sunRaw && Number.isFinite(sunRaw.azimuthDeg) ? sunRaw.azimuthDeg : (skyPhase === 'dawn' ? 95 : (skyPhase === 'dusk' ? 265 : 180));
    const sunAlt = sunRaw && Number.isFinite(sunRaw.apparentElevationDeg) ? sunRaw.apparentElevationDeg : (skyPhase === 'night' ? -25 : (skyPhase === 'day' ? 42 : 4));
    const sunPos = projectCelestialToStage(sunAz, sunAlt, seasonState.hemisphere, horizonY);

    const moonAz = moonPosRaw && Number.isFinite(moonPosRaw.azimuthDeg) ? moonPosRaw.azimuthDeg : 150;
    const moonAlt = moonPosRaw && Number.isFinite(moonPosRaw.apparentAltitudeDeg) ? moonPosRaw.apparentAltitudeDeg : (skyPhase === 'night' ? 32 : -15);
    const moonPos = projectCelestialToStage(moonAz, moonAlt, seasonState.hemisphere, horizonY);
    const moonIllum = moonPhaseRaw && Number.isFinite(moonPhaseRaw.illumination) ? moonPhaseRaw.illumination : 0.68;
    const moonWaxing = moonPhaseRaw && typeof moonPhaseRaw.isWaxing === 'boolean' ? moonPhaseRaw.isWaxing : true;

    const sunriseText = astroSnap && astroSnap.solarEvents && astroSnap.solarEvents.sunrise ? astroSnap.solarEvents.sunrise.localHM : null;
    const sunsetText = astroSnap && astroSnap.solarEvents && astroSnap.solarEvents.sunset ? astroSnap.solarEvents.sunset.localHM : null;

    const basePhotoAsset = getAssetPath(seasonState.fromSeason, skyPhase);
    const blendPhotoAsset = seasonState.inTransition && seasonState.toSeason !== seasonState.fromSeason
      ? getAssetPath(seasonState.toSeason, skyPhase)
      : null;

    return {
      timestampMs: now.getTime(),
      location: location,
      skyMode: getSkyMode(),
      skyPhase: skyPhase,
      horizonYPct: horizonY,
      sunriseText: sunriseText,
      sunsetText: sunsetText,
      sun: {
        azimuthDeg: sunAz,
        altitudeDeg: sunAlt,
        xPct: sunPos.xPct,
        yPct: sunPos.yPct,
        visible: sunPos.aboveHorizon && skyPhase !== 'night'
      },
      moon: {
        azimuthDeg: moonAz,
        altitudeDeg: moonAlt,
        xPct: moonPos.xPct,
        yPct: moonPos.yPct,
        phaseFraction: moonPhaseRaw && Number.isFinite(moonPhaseRaw.phase) ? moonPhaseRaw.phase : 0.35,
        illumination: moonIllum,
        waxing: moonWaxing,
        visible: moonPos.aboveHorizon,
        phaseName: moonPhaseRaw ? (moonPhaseRaw.nameIt || '') : ''
      },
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
  // Schermata dedicata #home-tab-0 & Luna interattiva
  // ---------------------------------------------------------------------------
  function isStagioniDedicatedScreenActive() {
    if (!isStagioniRendered()) return false;
    const doc = getDoc();
    if (!doc) return false;
    const homeView = doc.getElementById('view-home');
    const tab0 = doc.getElementById('home-tab-0');
    if (!tab0 || !tab0.classList.contains('active')) return false;
    if (homeView && !homeView.classList.contains('active')) return false;
    return true;
  }

  function closeMoonInfoPanel() {
    moonInfoOpen = false;
    const doc = getDoc();
    if (!doc) return;
    const panel = doc.getElementById('stagioni-moon-info-panel');
    if (panel) {
      panel.hidden = true;
      panel.classList.remove('open');
    }
  }

  function computeMoonInfoForPanel(customDate) {
    const faro = getFaro();
    if (faro && typeof faro.computeInteractiveMoonInfo === 'function') {
      try {
        return faro.computeInteractiveMoonInfo(customDate instanceof Date ? customDate : (testClockDate || new Date()));
      } catch (_) {}
    }
    return null;
  }

  function openMoonInfoPanel() {
    if (!isStagioniDedicatedScreenActive()) return false;
    const doc = getDoc();
    if (!doc) return false;
    const panel = doc.getElementById('stagioni-moon-info-panel');
    if (!panel) return false;
    const info = computeMoonInfoForPanel();
    const titleEl = doc.getElementById('stagioni-moon-info-title');
    const dirEl = doc.getElementById('stagioni-moon-info-dir');
    const detailsEl = doc.getElementById('stagioni-moon-info-details');
    const locEl = doc.getElementById('stagioni-moon-info-loc');
    const closeEl = doc.getElementById('stagioni-moon-info-close');

    if (titleEl) titleEl.textContent = _tr('Posizione della Luna', 'Moon position');
    if (closeEl) closeEl.setAttribute('aria-label', _tr('Chiudi', 'Close'));
    if (info) {
      if (titleEl) titleEl.textContent = info.title || _tr('Posizione della Luna', 'Moon position');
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
          detailsEl.textContent = (info.azimuthText || '') + (info.altitudeText ? '\n' + info.altitudeText : '');
        }
        if (locEl) {
          locEl.style.display = info.locationLabel ? '' : 'none';
          locEl.textContent = info.locationLabel || '';
        }
      }
    } else if (lastSnapshot && lastSnapshot.moon) {
      if (dirEl) dirEl.textContent = _tf('Altezza {0}°', 'Altitude {0}°', [Math.round(lastSnapshot.moon.altitudeDeg)]);
      if (detailsEl) {
        detailsEl.style.display = '';
        detailsEl.textContent = _tf('Illuminazione {0}%', 'Illumination {0}%', [Math.round(lastSnapshot.moon.illumination * 100)]);
      }
      if (locEl) {
        locEl.textContent = '';
        locEl.style.display = 'none';
      }
    }
    panel.hidden = false;
    panel.classList.add('open');
    moonInfoOpen = true;
    return true;
  }

  function handleMoonTap() {
    if (!isStagioniDedicatedScreenActive()) return false;
    if (moonInfoOpen) {
      closeMoonInfoPanel();
      return false;
    }
    return openMoonInfoPanel();
  }

  // ---------------------------------------------------------------------------
  // Montaggio DOM lazy (0 MB quando inattivo) + Astri Sole/Luna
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
      '<div id="stagioni-celestial-layer" class="stagioni-celestial-layer" aria-hidden="true">' +
        '<div id="stagioni-sun" class="stagioni-sun"></div>' +
        '<div id="stagioni-moon" class="stagioni-moon">' +
          '<svg id="stagioni-moon-svg" viewBox="-32 -32 64 64" width="38" height="38" aria-hidden="true">' +
            '<circle cx="0" cy="0" r="24" fill="rgba(16, 24, 38, 0.32)" />' +
            '<path id="stagioni-moon-phase-path" d="" fill="#F7F5E8" />' +
          '</svg>' +
        '</div>' +
      '</div>' +
      '<div class="stagioni-scrim" aria-hidden="true"></div>';
    sceneMounted = true;
    currentBaseSrc = '';
    currentBlendSrc = '';
    return true;
  }

  function unmountScene() {
    stopTimer();
    closeMoonInfoPanel();
    const doc = getDoc();
    if (doc) {
      const layer = doc.getElementById('stagioni-scene-layer');
      if (layer) {
        layer.innerHTML = '';
        layer.classList.remove('active');
      }
      const moonBtn = doc.getElementById('stagioni-moon-hit-target');
      if (moonBtn) {
        moonBtn.hidden = true;
        moonBtn.setAttribute('aria-hidden', 'true');
        moonBtn.tabIndex = -1;
      }
      doc.documentElement.removeAttribute('data-stagioni-nav');
      clearCssTokens(doc);
      restoreTab0DefaultLabel(doc);
    }
    sceneMounted = false;
    currentBaseSrc = '';
    currentBlendSrc = '';
    lastSnapshot = null;
  }

  function restoreTab0DefaultLabel(doc) {
    const ico = doc.getElementById('ico-tab-ambient');
    const lbl = doc.getElementById('lbl-tab-faro');
    if (ico) ico.textContent = '🗼';
    if (lbl) lbl.textContent = _tr('Faro', 'Lighthouse');
  }

  function updateTab0StagioniLabel(doc, seasonId) {
    const ico = doc.getElementById('ico-tab-ambient');
    const lbl = doc.getElementById('lbl-tab-faro');
    const seasonIcons = { spring: '🌱', summer: '☀️', autumn: '🍂', winter: '❄️' };
    if (ico) ico.textContent = seasonIcons[seasonId] || '🍂';
    if (lbl) lbl.textContent = _tr('Stagioni', 'Seasons');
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

  function buildFallbackMoonPath(illum, waxing) {
    const f = clamp(illum, 0, 1);
    const r = 24;
    const rx = Math.abs(1 - 2 * f) * r;
    const sweepOuter = waxing ? 1 : 0;
    const sweepInner = f > 0.5 ? (waxing ? 1 : 0) : (waxing ? 0 : 1);
    return 'M 32 8 A 24 24 0 0 ' + sweepOuter + ' 32 56 A ' + rx.toFixed(2) + ' 24 0 0 ' + sweepInner + ' 32 8 Z';
  }

  function updateCelestialLayer(doc, snap) {
    const cel = doc.getElementById('stagioni-celestial-layer');
    const sunEl = doc.getElementById('stagioni-sun');
    const moonEl = doc.getElementById('stagioni-moon');
    const moonPathEl = doc.getElementById('stagioni-moon-phase-path');
    const moonHitBtn = doc.getElementById('stagioni-moon-hit-target');
    if (!cel || !sunEl || !moonEl) return;

    cel.style.setProperty('--stg-horizon-y', snap.horizonYPct + '%');

    // Sole animato lungo l'arco astronomico (modulato per integrarsi con le foto)
    sunEl.style.left = snap.sun.xPct + '%';
    sunEl.style.top = snap.sun.yPct + '%';
    if (snap.sun.visible) {
      const sunOpacity = snap.skyPhase === 'day' ? '0.42' : (snap.skyPhase === 'dusk' ? '0.52' : '0.78');
      sunEl.style.opacity = sunOpacity;
      sunEl.classList.add('visible');
    } else {
      sunEl.style.opacity = '0';
      sunEl.classList.remove('visible');
    }

    // Luna astronomica reale (fase SVG + visibile anche di giorno se sopra l'orizzonte)
    moonEl.style.left = snap.moon.xPct + '%';
    moonEl.style.top = snap.moon.yPct + '%';
    if (moonPathEl) {
      const faro = getFaro();
      const d = (faro && typeof faro.buildMoonPhasePath === 'function')
        ? faro.buildMoonPhasePath(snap.moon.phaseFraction, snap.season.hemisphere === 'south', 24)
        : buildFallbackMoonPath(snap.moon.illumination, snap.moon.waxing);
      if (d) moonPathEl.setAttribute('d', d);
    }

    if (snap.moon.visible) {
      const moonOpacity = snap.skyPhase === 'night' ? '0.96' : (snap.skyPhase === 'day' ? '0.52' : '0.76');
      moonEl.style.opacity = moonOpacity;
      moonEl.classList.add('visible');
    } else {
      moonEl.style.opacity = '0';
      moonEl.classList.remove('visible');
    }

    // Target interattivo della Luna (attivo SOLO sulla schermata ambientale #home-tab-0)
    if (moonHitBtn) {
      const activeHit = snap.moon.visible && isStagioniDedicatedScreenActive();
      moonHitBtn.style.left = snap.moon.xPct + '%';
      moonHitBtn.style.top = snap.moon.yPct + '%';
      moonHitBtn.hidden = !activeHit;
      moonHitBtn.setAttribute('aria-hidden', activeHit ? 'false' : 'true');
      moonHitBtn.tabIndex = activeHit ? 0 : -1;
      moonHitBtn.setAttribute('aria-label', _tr('Luna: tocca per conoscere la sua posizione nel cielo', 'Moon: tap to see its position in the sky'));
    }

    // Saluto adattivo su #home-tab-0 (contrasto WCAG garantito sulla fascia cielo)
    const greetEl = doc.getElementById('faro-welcome-greeting');
    if (greetEl && isStagioniRendered()) {
      const isDarkSky = snap.skyPhase === 'night' || snap.skyPhase === 'dusk';
      greetEl.style.color = isDarkSky ? '#F8FAFC' : '#12202A';
      greetEl.style.textShadow = isDarkSky
        ? '0 2px 14px rgba(0, 0, 0, 0.55)'
        : '0 1px 12px rgba(255, 255, 255, 0.55)';
    }
  }

  const TOKEN_KEYS = [
    '--stg-bg', '--stg-accent', '--stg-accent-dark', '--stg-secondary-accent',
    '--stg-text', '--stg-muted', '--stg-surface', '--stg-surface-strong',
    '--stg-border', '--stg-nav-bg', '--stg-scrim-top', '--stg-scrim-mid', '--stg-scrim-bottom'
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
    if (getNavBarMode() === 'hide') {
      doc.documentElement.setAttribute('data-stagioni-nav', 'hidden');
    } else {
      doc.documentElement.removeAttribute('data-stagioni-nav');
    }

    updatePhotoLayers(doc, snap);
    updateCelestialLayer(doc, snap);
    updateTab0StagioniLabel(doc, snap.season.dominantSeason);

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

  function renderLocationUI(doc) {
    const faro = getFaro();
    const locMode = (faro && typeof faro.getLocationMode === 'function')
      ? faro.getLocationMode()
      : (_readStorage(FARO_LOC_MODE_KEY) || 'none');
    const isGps = locMode === 'gps_once' || locMode === 'gps_auto_24h';
    const savedCity = (faro && typeof faro.getSavedCity === 'function') ? faro.getSavedCity() : null;
    const gpsSnap = (faro && typeof faro.getGpsSnapshot === 'function') ? faro.getGpsSnapshot() : null;
    const skyMode = getSkyMode();

    const locBox = doc.getElementById('stagioni-location-box');
    const cityBox = doc.getElementById('stagioni-city-box');
    if (locBox) locBox.style.display = skyMode === 'follow_day' ? 'flex' : 'none';
    if (cityBox) cityBox.style.display = (skyMode === 'follow_day' && !isGps) ? 'flex' : 'none';

    const locTitle = doc.getElementById('lbl-stagioni-loc-title');
    if (locTitle) locTitle.textContent = _tr('📍 Posizione per ciclo solare e stagioni', '📍 Location for solar cycle and seasons');

    const locLabels = {
      gps_once: _tr('📡 GPS una tantum', '📡 One-time GPS'),
      gps_auto_24h: _tr('🔄 GPS ogni 24 ore', '🔄 GPS every 24h'),
      city: _tr('🏙️ Città manuale', '🏙️ Manual city')
    };
    const locGrid = doc.getElementById('stagioni-loc-mode-grid');
    if (locGrid) {
      locGrid.setAttribute('aria-label', _tr('Modalità posizione', 'Location mode'));
      const activeBtnMode = isGps ? locMode : 'city';
      locGrid.querySelectorAll('.stagioni-opt-btn').forEach(function (btn) {
        const m = btn.dataset.locmode;
        if (locLabels[m]) btn.textContent = locLabels[m];
        const act = m === activeBtnMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }

    const locStatus = doc.getElementById('stagioni-loc-status');
    if (locStatus) {
      if (isGps && gpsSnap) {
        const modeTxt = locMode === 'gps_auto_24h' ? _tr('GPS ogni 24 ore', 'GPS every 24h') : _tr('GPS una tantum', 'One-time GPS');
        const hemiTxt = gpsSnap.lat < 0 ? _tr('Emisfero Sud', 'Southern Hemisphere') : _tr('Emisfero Nord', 'Northern Hemisphere');
        locStatus.textContent = _tf('Posizione GPS locale attiva ({0} · {1}). Solo sul dispositivo, mai nei backup.', 'Local GPS position active ({0} · {1}). Device-only, never in backups.', [modeTxt, hemiTxt]);
      } else if (isGps) {
        locStatus.textContent = _tr('Modalità GPS selezionata — tocca "Rileva posizione ora" per ottenere posizione ed emisfero.', 'GPS mode selected — tap "Detect location now" to obtain position and hemisphere.');
      } else if (savedCity) {
        const label = getCities() ? getCities().formatCityLabel(savedCity, _lang()) : savedCity.name;
        locStatus.textContent = _tf('Modalità città manuale attiva: {0}.', 'Manual city mode active: {0}.', [label]);
      } else {
        locStatus.textContent = _tr('Modalità città manuale (offline) — nessuna città selezionata, curva solare predefinita attiva.', 'Manual city mode (offline) — no city selected, default solar curve active.');
      }
    }

    const btnDetect = doc.getElementById('btn-stagioni-loc-detect');
    const btnSettings = doc.getElementById('btn-stagioni-loc-settings');
    const btnAppPerm = doc.getElementById('btn-stagioni-loc-app-settings');
    const btnRevoke = doc.getElementById('btn-stagioni-loc-revoke');
    if (btnDetect) {
      btnDetect.style.display = isGps ? 'inline-block' : 'none';
      btnDetect.textContent = _tr('Rileva posizione ora', 'Detect location now');
    }
    if (btnSettings) {
      btnSettings.style.display = isGps ? 'inline-block' : 'none';
      btnSettings.textContent = _tr('Apri impostazioni posizione', 'Open location settings');
    }
    if (btnAppPerm) {
      btnAppPerm.style.display = isGps ? 'inline-block' : 'none';
      btnAppPerm.textContent = _tr('Apri permessi app', 'Open app permissions');
    }
    if (btnRevoke) {
      btnRevoke.style.display = (isGps || Boolean(gpsSnap)) ? 'inline-block' : 'none';
      btnRevoke.textContent = _tr('Revoca consenso e cancella coordinate', 'Revoke consent and delete coordinates');
    }

    const cityTitle = doc.getElementById('lbl-stagioni-city-title');
    if (cityTitle) cityTitle.textContent = _tr('📍 Città per il ciclo solare (facoltativa, offline)', '📍 City for solar cycle (optional, offline)');

    const cityCurrent = doc.getElementById('stagioni-city-current');
    const cityClear = doc.getElementById('btn-stagioni-city-clear');
    if (cityCurrent) {
      if (locMode === 'city' && savedCity) {
        const label = getCities() ? getCities().formatCityLabel(savedCity, _lang()) : savedCity.name;
        cityCurrent.textContent = _tf('Città selezionata: {0} ({1})', 'Selected city: {0} ({1})', [label, savedCity.tz]);
      } else {
        cityCurrent.textContent = _tr('Nessuna città selezionata — curva solare predefinita attiva.', 'No city selected — using default local solar curve.');
      }
    }
    if (cityClear) {
      cityClear.style.display = (locMode === 'city' && savedCity) ? 'inline-block' : 'none';
      cityClear.textContent = _tr('Rimuovi città', 'Remove city');
    }
    const searchInp = doc.getElementById('stagioni-city-search');
    if (searchInp) {
      searchInp.placeholder = _tr('Cerca città (es. Roma, Milano, Córdoba, Tokyo...)', 'Search city (e.g. Rome, London, Tokyo...)');
    }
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

    const navTitle = doc.getElementById('lbl-stagioni-nav-title');
    if (navTitle) navTitle.textContent = _tr('🧭 Barra di navigazione', '🧭 Navigation bar');
    const navMode = getNavBarMode();
    const navLabels = {
      show: _tr('👁️ Mostra barra', '👁️ Show bar'),
      hide: _tr('🙈 Nascondi barra', '🙈 Hide bar')
    };
    const navGrid = doc.getElementById('stagioni-nav-mode-grid');
    if (navGrid) {
      navGrid.querySelectorAll('.stagioni-opt-btn').forEach(function (btn) {
        const m = btn.dataset.navmode;
        if (navLabels[m]) btn.textContent = navLabels[m];
        const act = m === navMode;
        btn.classList.toggle('active', act);
        btn.setAttribute('aria-checked', act ? 'true' : 'false');
      });
    }
    const recallBtn = doc.getElementById('stagioni-nav-recall-btn');
    if (recallBtn) {
      recallBtn.setAttribute('aria-label', _tr('Mostra barra di navigazione', 'Show navigation bar'));
    }

    renderLocationUI(doc);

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
      const sunTimesTxt = (snap.sunriseText && snap.sunsetText)
        ? ' · ' + _tf('Alba {0} / Tramonto {1}', 'Sunrise {0} / Sunset {1}', [snap.sunriseText, snap.sunsetText])
        : '';
      statusPill.textContent = _tf('{0} · {1}', '{0} · {1}', [phaseTxt, seasonTxt]) + sunTimesTxt;
    }

    const noteEl = doc.getElementById('lbl-stagioni-loc-note');
    if (noteEl) {
      noteEl.textContent = _tr(
        'La scelta manuale della stagione mantiene attivo il ciclo giornaliero di Sole e Luna. La località è sincronizzata globalmente con Il Faro.',
        'Manual season selection keeps the daily Sun and Moon cycle active. Location is globally synced with The Lighthouse.'
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Azioni località autonome (delega diretta a FaroTheme — unica fonte di verità)
  // ---------------------------------------------------------------------------
  function chooseLocationMode(mode) {
    const faro = getFaro();
    const ok = (faro && typeof faro.chooseLocationMode === 'function') ? faro.chooseLocationMode(mode) : false;
    if (isStagioniRendered()) renderScene();
    return ok;
  }

  function requestGpsNow(nowInput) {
    const faro = getFaro();
    const ok = (faro && typeof faro.requestGpsNow === 'function') ? faro.requestGpsNow(nowInput) : false;
    if (isStagioniRendered()) renderSettingsUI();
    return ok;
  }

  function revokeGpsConsent() {
    const faro = getFaro();
    const ok = (faro && typeof faro.revokeGpsConsent === 'function') ? faro.revokeGpsConsent() : false;
    if (isStagioniRendered()) renderScene();
    return ok;
  }

  function openLocationSettings() {
    const faro = getFaro();
    if (faro && typeof faro.openLocationSettings === 'function') return faro.openLocationSettings();
    return false;
  }

  function openAppPermissionSettings() {
    const faro = getFaro();
    if (faro && typeof faro.openAppPermissionSettings === 'function') return faro.openAppPermissionSettings();
    return false;
  }

  function handleCitySearchInput(query) {
    const doc = getDoc();
    const cities = getCities();
    if (!doc || !cities) return;
    const resultsEl = doc.getElementById('stagioni-city-results');
    if (!resultsEl) return;
    const q = String(query || '').trim();
    if (q.length < 2) {
      resultsEl.style.display = 'none';
      resultsEl.innerHTML = '';
      return;
    }
    const matches = typeof cities.searchCities === 'function' ? cities.searchCities(q, 8) : [];
    if (!matches.length) {
      resultsEl.style.display = 'block';
      resultsEl.innerHTML = '<div style="padding:8px 10px;font-size:0.8rem;color:var(--muted);">' +
        _tr('Nessuna città trovata', 'No city found') + '</div>';
      return;
    }
    resultsEl.innerHTML = '';
    for (let i = 0; i < matches.length; i++) {
      const c = matches[i];
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'faro-city-item';
      btn.textContent = typeof cities.formatCityLabel === 'function' ? cities.formatCityLabel(c, _lang()) : c.name;
      btn.onclick = (function (cid) {
        return function () { selectCityById(cid); };
      })(c.id);
      resultsEl.appendChild(btn);
    }
    resultsEl.style.display = 'block';
  }

  function selectCityById(cityId) {
    const faro = getFaro();
    const ok = (faro && typeof faro.selectCityById === 'function') ? faro.selectCityById(cityId) : false;
    const doc = getDoc();
    if (doc) {
      const resEl = doc.getElementById('stagioni-city-results');
      const inp = doc.getElementById('stagioni-city-search');
      if (resEl) { resEl.style.display = 'none'; resEl.innerHTML = ''; }
      if (inp) inp.value = '';
    }
    if (isStagioniRendered()) renderScene();
    return ok;
  }

  function clearSelectedCity() {
    const faro = getFaro();
    const ok = (faro && typeof faro.clearSelectedCity === 'function') ? faro.clearSelectedCity() : false;
    if (isStagioniRendered()) renderScene();
    return ok;
  }

  // ---------------------------------------------------------------------------
  // Azioni tema, barra navigazione e coordinamento con La Radice / Il Faro
  // ---------------------------------------------------------------------------
  function setNavBarMode(mode) {
    if (VALID_NAV_BAR_MODES.indexOf(mode) === -1) return null;
    _writeStorage(STAGIONI_NAV_BAR_KEY, mode);
    return renderScene();
  }

  function showNavBarFromFloatingButton() {
    return setNavBarMode('show');
  }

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
    const snap = renderScene();
    if (typeof hostHooks.onVisualThemeChanged === 'function') {
      try { hostHooks.onVisualThemeChanged('stagioni', { changed: true, preview: true }); } catch (_) {}
    }
    return snap;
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
      if (typeof hostHooks.onVisualThemeChanged === 'function') {
        try { hostHooks.onVisualThemeChanged(saved, { changed: true }); } catch (_) {}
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
      closeMoonInfoPanel();
    } else if (isStagioniRendered()) {
      const faro = getFaro();
      if (faro && typeof faro.maybeRefreshAutoGps24h === 'function') {
        try { faro.maybeRefreshAutoGps24h(); } catch (_) {}
      }
      renderScene();
    }
  }

  function onHostLocked() {
    isPausedState = true;
    stopTimer();
    closeMoonInfoPanel();
    if (previewState) cancelPreview();
  }

  function onHostUnlocked() {
    isPausedState = false;
    if (isStagioniRendered()) {
      const faro = getFaro();
      if (faro && typeof faro.maybeRefreshAutoGps24h === 'function') {
        try { faro.maybeRefreshAutoGps24h(); } catch (_) {}
      }
      renderScene();
    }
  }

  function onHostScreenChanged() {
    if (!isStagioniDedicatedScreenActive()) {
      closeMoonInfoPanel();
    }
    if (isStagioniRendered()) {
      const doc = getDoc();
      if (doc && lastSnapshot) updateCelestialLayer(doc, lastSnapshot);
      renderSettingsUI();
    }
  }

  /**
   * Incapsulamento NON distruttivo del callback nativo onNativeFaroLocationResult:
   * mantiene integralmente il comportamento originale di FaroTheme e del bridge Kotlin,
   * aggiornando anche Le Stagioni quando attivo.
   */
  function wrapNativeLocationCallbackOnce() {
    if (nativeCallbacksWrapped || !root) return;
    nativeCallbacksWrapped = true;
    const origOnLocation = root.onNativeFaroLocationResult;
    if (typeof origOnLocation === 'function') {
      root.onNativeFaroLocationResult = function (payload) {
        let res;
        try {
          res = origOnLocation.call(root, payload);
        } catch (_) {}
        if (isStagioniRendered()) {
          try { renderScene(); } catch (_) {}
        }
        return res;
      };
    }
  }

  function init(hooks) {
    if (hooks && typeof hooks === 'object') {
      hostHooks = Object.assign({}, hostHooks, hooks);
    }
    wrapNativeLocationCallbackOnce();
    if (isStagioniSaved()) {
      renderScene();
      const faro = getFaro();
      if (faro && typeof faro.maybeRefreshAutoGps24h === 'function') {
        try { faro.maybeRefreshAutoGps24h(); } catch (_) {}
      }
    } else {
      renderSettingsUI();
      renderPreviewBar();
    }
  }

  return {
    VISUAL_THEME_KEY: VISUAL_THEME_KEY,
    STAGIONI_SEASON_MODE_KEY: STAGIONI_SEASON_MODE_KEY,
    STAGIONI_SKY_MODE_KEY: STAGIONI_SKY_MODE_KEY,
    STAGIONI_NAV_BAR_KEY: STAGIONI_NAV_BAR_KEY,
    PHOTO_MATRIX: PHOTO_MATRIX,
    VALID_SEASONS: VALID_SEASONS.slice(),
    VALID_SEASON_MODES: VALID_SEASON_MODES.slice(),
    VALID_SKY_MODES: VALID_SKY_MODES.slice(),
    VALID_NAV_BAR_MODES: VALID_NAV_BAR_MODES.slice(),
    VALID_PHASES: VALID_PHASES.slice(),
    getAssetPath: getAssetPath,
    init: init,
    setVisualTheme: setVisualTheme,
    deactivateTo: deactivateTo,
    setSeasonMode: setSeasonMode,
    setSkyMode: setSkyMode,
    getSeasonMode: getSeasonMode,
    getSkyMode: getSkyMode,
    getNavBarMode: getNavBarMode,
    setNavBarMode: setNavBarMode,
    isNavBarHidden: isNavBarHidden,
    showNavBarFromFloatingButton: showNavBarFromFloatingButton,
    chooseLocationMode: chooseLocationMode,
    requestGpsNow: requestGpsNow,
    revokeGpsConsent: revokeGpsConsent,
    openLocationSettings: openLocationSettings,
    openAppPermissionSettings: openAppPermissionSettings,
    handleCitySearchInput: handleCitySearchInput,
    selectCityById: selectCityById,
    clearSelectedCity: clearSelectedCity,
    isStagioniDedicatedScreenActive: isStagioniDedicatedScreenActive,
    handleMoonTap: handleMoonTap,
    openMoonInfoPanel: openMoonInfoPanel,
    closeMoonInfoPanel: closeMoonInfoPanel,
    isMoonInfoPanelOpen: function () { return moonInfoOpen; },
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
