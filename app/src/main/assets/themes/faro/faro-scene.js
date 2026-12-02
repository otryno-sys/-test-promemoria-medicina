/**
 * Un Passo Alla Volta — Tema Faro (Fase 2)
 * Controller scenografico, persistenza indipendente, anteprima live senza salvataggio
 * e ciclo di aggiornamento astronomico ogni 60 secondi con pausa in background/blocco.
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
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  const VISUAL_THEME_KEY = 'visual_theme_id_v1';
  const FARO_SKY_MODE_KEY = 'faro_sky_mode_v1';
  const FARO_LOC_MODE_KEY = 'faro_location_mode_v1';
  const FARO_CITY_KEY = 'faro_city_v1';
  const FARO_GPS_KEY = 'faro_gps_snapshot_v1'; // Riservato Fase 3, mai esportato nel backup

  const VALID_VISUAL_THEMES = ['radice', 'faro'];
  const VALID_SKY_MODES = ['always_day', 'always_night', 'follow_phone', 'follow_day'];
  const VALID_PHASES = ['dawn', 'day', 'dusk', 'night'];
  const UPDATE_INTERVAL_MS = 60000;

  // Palette colori barra di sistema per ciascuna delle 4 ambientazioni paritarie
  const PHASE_BAR_META = {
    dawn:  { bg: '#F3E4DB', isDark: false },
    day:   { bg: '#DCEEF8', isDark: false },
    dusk:  { bg: '#241D35', isDark: true },
    night: { bg: '#0D1829', isDark: true }
  };

  // Fallback offline se l'utente non ha selezionato una città (non blocca mai l'uso)
  const DEFAULT_FALLBACK_COORDS = { lat: 41.9028, lon: 12.4964, tz: 'Europe/Rome' };

  // Stato runtime in memoria (previewState non viene MAI persistito su localStorage)
  let previewState = null; // null | { themeId: 'radice' | 'faro', phaseOverride: null | 'dawn'|'day'|'dusk'|'night' }
  let updateTimerId = null;
  let isPausedState = false;
  let sceneMounted = false;
  let lastComputedSnapshot = null;
  let hostHooks = {
    getLang: () => 'it',
    isSystemDark: () => false,
    isLocked: () => false,
    applyRadiceAppearance: () => {},
    syncSystemBars: () => {},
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
    // Se l'utente cambia modalità cielo durante anteprima, rimuovi l'eventuale fase fissa di anteprima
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
    return (raw === 'city' || raw === 'gps') ? raw : 'none';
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
    // Fallback offline senza obbligo di posizione
    const astro = getAstro();
    let fallbackTz = DEFAULT_FALLBACK_COORDS.tz;
    try {
      const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (astro && astro.isValidTimeZone(sysTz)) {
        fallbackTz = sysTz;
      }
    } catch (_) {}
    return {
      source: 'default',
      label: hostHooks.getLang() === 'en' ? 'Default solar curve (no location set)' : 'Curva solare predefinita (nessuna località)',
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
    hostHooks.showToast(en ? `City set: ${clean.name}` : `Città impostata: ${clean.name}`);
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
    hostHooks.showToast(en ? 'City removed (using default curve)' : 'Città rimossa (curva predefinita attiva)');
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
          ? (en ? 'Theme active: The Lighthouse 🗼' : 'Tema attivo: Il Faro 🗼')
          : (en ? 'Theme active: The Root 🌿' : 'Tema attivo: La Radice 🌿')
      );
    }
    return clean;
  }

  function startPreview(themeId, phaseOverride) {
    const clean = VALID_VISUAL_THEMES.includes(themeId) ? themeId : 'faro';
    const cleanPhase = (clean === 'faro' && VALID_PHASES.includes(phaseOverride)) ? phaseOverride : null;
    previewState = { themeId: clean, phaseOverride: cleanPhase };
    applyCurrentVisualTheme();
    renderSettingsUI();
    renderPreviewBar();
    return { ...previewState };
  }

  function setPreviewPhase(phase) {
    if (!previewState || previewState.themeId !== 'faro') {
      previewState = { themeId: 'faro', phaseOverride: null };
    }
    previewState.phaseOverride = VALID_PHASES.includes(phase) ? phase : null;
    applyCurrentVisualTheme();
    renderPreviewBar();
    return { ...previewState };
  }

  function applyPreview() {
    if (!previewState) return getSavedVisualThemeId();
    const targetTheme = previewState.themeId;
    return setVisualTheme(targetTheme, { silent: false });
  }

  function cancelPreview(options) {
    if (!previewState) return false;
    const opts = (options && typeof options === 'object') ? options : {};
    previewState = null;
    applyCurrentVisualTheme();
    renderSettingsUI();
    renderPreviewBar();
    if (opts.silent !== true) {
      const en = hostHooks.getLang() === 'en';
      hostHooks.showToast(en ? 'Preview canceled, saved theme restored' : 'Anteprima annullata, tema salvato ripristinato');
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Scena SVG costiera condivisa (colline stratificate, mare, faro, sole, luna reale, stelle, fascio)
  // ---------------------------------------------------------------------------
  const STAR_COORDS = [
    // Cohort A
    { x: 42, y: 54, r: 1.4, c: 'a' }, { x: 118, y: 38, r: 1.1, c: 'a' }, { x: 205, y: 74, r: 1.6, c: 'a' },
    { x: 292, y: 42, r: 1.2, c: 'a' }, { x: 378, y: 66, r: 1.5, c: 'a' }, { x: 446, y: 48, r: 1.1, c: 'a' },
    { x: 74, y: 148, r: 1.3, c: 'a' }, { x: 176, y: 126, r: 1.0, c: 'a' }, { x: 332, y: 138, r: 1.5, c: 'a' },
    { x: 428, y: 162, r: 1.2, c: 'a' }, { x: 142, y: 214, r: 1.1, c: 'a' }, { x: 268, y: 196, r: 1.4, c: 'a' },
    // Cohort B
    { x: 26, y: 98, r: 1.1, c: 'b' }, { x: 96, y: 84, r: 1.5, c: 'b' }, { x: 164, y: 48, r: 1.2, c: 'b' },
    { x: 248, y: 34, r: 1.4, c: 'b' }, { x: 338, y: 82, r: 1.1, c: 'b' }, { x: 412, y: 96, r: 1.5, c: 'b' },
    { x: 54, y: 218, r: 1.2, c: 'b' }, { x: 216, y: 166, r: 1.3, c: 'b' }, { x: 304, y: 224, r: 1.0, c: 'b' },
    { x: 394, y: 208, r: 1.3, c: 'b' }, { x: 458, y: 124, r: 1.0, c: 'b' }, { x: 124, y: 274, r: 1.1, c: 'b' },
    // Cohort C
    { x: 64, y: 32, r: 1.0, c: 'c' }, { x: 148, y: 102, r: 1.4, c: 'c' }, { x: 234, y: 112, r: 1.1, c: 'c' },
    { x: 278, y: 86, r: 1.6, c: 'c' }, { x: 356, y: 32, r: 1.2, c: 'c' }, { x: 438, y: 24, r: 1.3, c: 'c' },
    { x: 34, y: 176, r: 1.3, c: 'c' }, { x: 190, y: 242, r: 1.2, c: 'c' }, { x: 254, y: 264, r: 1.0, c: 'c' },
    { x: 368, y: 168, r: 1.4, c: 'c' }, { x: 452, y: 238, r: 1.1, c: 'c' }, { x: 88, y: 298, r: 1.0, c: 'c' }
  ];

  /**
   * Genera il path SVG della porzione illuminata della Luna (raggio R centrato in 0,0)
   * in base alla fase reale [0..1] (0=nuova, 0.25=primo quarto, 0.5=piena, 0.75=ultimo quarto)
   * e all'emisfero (northern vs southern flip).
   */
  function buildMoonPhasePath(phase, southernFlip, radius) {
    const R = radius || 17;
    const p = ((Number(phase) % 1) + 1) % 1;
    // Luna nuova: falce invisibile
    if (p < 0.025 || p > 0.975) return '';
    // Luna piena: disco pieno
    if (Math.abs(p - 0.5) < 0.025) {
      return `M 0 ${-R} A ${R} ${R} 0 1 0 0 ${R} A ${R} ${R} 0 1 0 0 ${-R} Z`;
    }
    const waxing = p < 0.5;
    // Lato illuminato: a destra al nord durante crescente, invertito nell'emisfero sud
    const litOnRight = southernFlip ? !waxing : waxing;
    const rx = Math.max(0.4, Math.abs(Math.cos(p * 2 * Math.PI)) * R);
    const gibbous = p > 0.25 && p < 0.75;

    const outerSweep = litOnRight ? 1 : 0;
    const innerSweep = litOnRight
      ? (gibbous ? 1 : 0)
      : (gibbous ? 0 : 1);

    return `M 0 ${-R} A ${R} ${R} 0 0 ${outerSweep} 0 ${R} A ${rx.toFixed(2)} ${R} 0 0 ${innerSweep} 0 ${-R} Z`;
  }

  function buildCoastalSceneMarkup() {
    const starsA = STAR_COORDS.filter(s => s.c === 'a').map(s => `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="#F6FAFF" />`).join('');
    const starsB = STAR_COORDS.filter(s => s.c === 'b').map(s => `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="#E4F0FF" />`).join('');
    const starsC = STAR_COORDS.filter(s => s.c === 'c').map(s => `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="#FFF7DF" />`).join('');

    return `
      <svg class="faro-scene-svg" viewBox="0 0 480 900" preserveAspectRatio="xMidYMax slice" role="presentation" aria-hidden="true">
        <defs>
          <linearGradient id="faro-sky-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" class="faro-sky-stop-top" />
            <stop offset="56%" class="faro-sky-stop-mid" />
            <stop offset="100%" class="faro-sky-stop-horizon" />
          </linearGradient>
          <linearGradient id="faro-sea-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" class="faro-sea-stop-top" />
            <stop offset="100%" class="faro-sea-stop-bot" />
          </linearGradient>
          <radialGradient id="faro-horizon-rad" cx="50%" cy="68%" r="58%">
            <stop offset="0%" stop-color="var(--faro-horizon-glow-color, #FFE0B2)" stop-opacity="0.72" />
            <stop offset="65%" stop-color="var(--faro-horizon-glow-color, #FFE0B2)" stop-opacity="0.18" />
            <stop offset="100%" stop-color="var(--faro-horizon-glow-color, #FFE0B2)" stop-opacity="0" />
          </radialGradient>
          <radialGradient id="faro-sun-halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#FFF7D6" stop-opacity="0.95" />
            <stop offset="42%" stop-color="#FFE09C" stop-opacity="0.45" />
            <stop offset="100%" stop-color="#FFE09C" stop-opacity="0" />
          </radialGradient>
          <radialGradient id="faro-moon-halo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#E6F1FF" stop-opacity="0.55" />
            <stop offset="55%" stop-color="#BBD7F8" stop-opacity="0.16" />
            <stop offset="100%" stop-color="#BBD7F8" stop-opacity="0" />
          </radialGradient>
          <linearGradient id="faro-beam-left" x1="1" y1="0.5" x2="0" y2="0.5">
            <stop offset="0%" stop-color="#FFE9A8" stop-opacity="0.56" />
            <stop offset="52%" stop-color="#FFE49C" stop-opacity="0.18" />
            <stop offset="100%" stop-color="#FFE49C" stop-opacity="0" />
          </linearGradient>
          <linearGradient id="faro-beam-right" x1="0" y1="0.5" x2="1" y2="0.5">
            <stop offset="0%" stop-color="#FFE9A8" stop-opacity="0.42" />
            <stop offset="60%" stop-color="#FFE49C" stop-opacity="0.12" />
            <stop offset="100%" stop-color="#FFE49C" stop-opacity="0" />
          </linearGradient>
          <radialGradient id="faro-lantern-rad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#FFF7CC" stop-opacity="1" />
            <stop offset="45%" stop-color="#FFD87D" stop-opacity="0.65" />
            <stop offset="100%" stop-color="#FFD87D" stop-opacity="0" />
          </radialGradient>
        </defs>

        <!-- Cielo dinamico -->
        <rect x="0" y="0" width="480" height="680" fill="url(#faro-sky-grad)" />
        <ellipse class="faro-horizon-glow" cx="240" cy="600" rx="340" ry="185" fill="url(#faro-horizon-rad)" />

        <!-- Stelle (visibili solo nelle ore crepuscolari/notturne) -->
        <g id="faro-stars-group" class="faro-stars-group">
          <g class="faro-star-cohort-a">${starsA}</g>
          <g class="faro-star-cohort-b">${starsB}</g>
          <g class="faro-star-cohort-c">${starsC}</g>
        </g>

        <!-- Sole (posizione progressiva astronomica) -->
        <g id="faro-sun-group" class="faro-sun-group">
          <circle cx="0" cy="0" r="56" fill="url(#faro-sun-halo)" />
          <circle cx="0" cy="0" r="21" fill="#FFF8DC" />
        </g>

        <!-- Luna con fase reale (nascosta quando sotto l'orizzonte) -->
        <g id="faro-moon-group" class="faro-moon-group">
          <circle cx="0" cy="0" r="38" fill="url(#faro-moon-halo)" />
          <circle cx="0" cy="0" r="17" fill="#17273C" fill-opacity="0.42" />
          <path id="faro-moon-lit-path" d="" fill="#F4F7FC" />
        </g>

        <!-- Mare costiero e riflessi -->
        <rect x="0" y="612" width="480" height="288" fill="url(#faro-sea-grad)" />
        <g class="faro-water-shimmer">
          <rect x="108" y="630" width="94" height="2.4" rx="1.2" />
          <rect x="132" y="644" width="66" height="2.0" rx="1.0" />
          <rect x="86" y="662" width="118" height="2.2" rx="1.1" />
          <rect x="148" y="684" width="78" height="1.8" rx="0.9" />
          <rect x="112" y="710" width="90" height="1.6" rx="0.8" />
        </g>

        <!-- Colline costiere stratificate (continuità geometrica tra le 4 fasi) -->
        <path class="faro-hill-far" d="M 0 622 Q 95 574 205 606 T 410 594 L 480 604 L 480 900 L 0 900 Z" />
        <path class="faro-hill-mid" d="M 0 670 Q 112 618 228 656 T 480 618 L 480 900 L 0 900 Z" />

        <!-- Fascio luminoso del faro (solo ore notturne / tramonto avanzato) -->
        <g id="faro-beam-wrap" class="faro-beam-wrap">
          <g class="faro-beam-sweep">
            <polygon points="366,536 30,452 24,578 366,544" fill="url(#faro-beam-left)" />
            <polygon points="374,536 480,492 480,572 374,544" fill="url(#faro-beam-right)" />
          </g>
        </g>

        <!-- Promontorio vicino + Faro costiero -->
        <path class="faro-hill-near" d="M 0 742 Q 124 720 226 752 Q 326 656 480 644 L 480 900 L 0 900 Z" />

        <g id="faro-lighthouse-group">
          <!-- Basamento roccioso/muratura -->
          <path class="faro-tower-shade" d="M 340 666 L 400 666 L 406 680 L 334 680 Z" />
          <!-- Corpo torre troncoconico -->
          <polygon class="faro-tower-body" points="353,558 387,558 395,666 345,666" />
          <!-- Ombreggiatura laterale -->
          <polygon class="faro-tower-shade" points="373,558 387,558 395,666 376,666" opacity="0.52" />
          <!-- Fascia marittima -->
          <polygon class="faro-tower-band" points="350,598 390,598 392,622 348,622" />
          <!-- Finestrelle -->
          <rect x="366" y="576" width="8" height="11" rx="4" fill="#1E2C3A" opacity="0.72" />
          <rect x="366" y="636" width="8" height="12" rx="4" fill="#1E2C3A" opacity="0.72" />
          <!-- Galleria superiore -->
          <rect class="faro-tower-dome" x="348" y="551" width="44" height="7" rx="2.5" />
          <!-- Camera della lanterna -->
          <rect x="357" y="531" width="26" height="20" rx="2" fill="#BFD7E8" opacity="0.78" />
          <g class="faro-lantern-core">
            <circle cx="370" cy="541" r="24" fill="url(#faro-lantern-rad)" />
            <rect x="359" y="533" width="22" height="16" rx="2" fill="#FFF4BF" />
          </g>
          <!-- Cupola e parafulmine -->
          <path class="faro-tower-dome" d="M 353 531 Q 370 512 387 531 Z" />
          <rect class="faro-tower-dome" x="368.5" y="509" width="3" height="8" rx="1.5" />
        </g>
      </svg>
    `;
  }

  function ensureSceneMounted() {
    const doc = getDoc();
    if (!doc) return;
    const layer = doc.getElementById('faro-scene-layer');
    if (!layer) return;
    if (!sceneMounted || !layer.innerHTML) {
      layer.innerHTML = buildCoastalSceneMarkup();
      sceneMounted = true;
    }
  }

  // ---------------------------------------------------------------------------
  // Risoluzione dello stato visivo completo (4 modalità cielo + 4 fasi paritarie)
  // ---------------------------------------------------------------------------
  function computeEffectiveVisualState(nowInput) {
    const astro = getAstro();
    const nowDate = nowInput !== undefined ? nowInput : Date.now();
    const loc = resolveActiveLocation();
    const skyMode = getSkyMode();

    // Calcola SEMPRE lo stato astronomico reale (inclusa fase lunare indipendente e orizzonte luna!)
    const realAstro = astro
      ? astro.computeSkyState({ date: nowDate, lat: loc.lat, lon: loc.lon, timeZone: loc.tz })
      : {
          skyPhase: 'day',
          isDarkUi: false,
          solarPosition: { sunX: 0.5, sunY: 0.65, apparentElevationDeg: 40, isRising: false },
          solarEvents: { polarState: 'normal', sunrise: null, sunset: null, daylightMinutes: 720 },
          atmosphere: { starsOpacity: 0, beamIntensity: 0, sunVisibility: 1, daylightFactor: 1 },
          lunarPhase: { phase: 0.25, illumination: 0.5, key: 'first_quarter', nameIt: 'Primo quarto', nameEn: 'First Quarter', isWaxing: true },
          lunarPosition: { isAboveHorizon: false, altitudeDeg: -10, southernHemisphereFlip: false, moonX: 0.3, moonY: 0.2 }
        };

    // Determina la fase cielo effettiva (anteprima esplicita > modalità cielo)
    let phase = realAstro.skyPhase;
    let sunX = realAstro.solarPosition.sunX;
    let sunY = realAstro.solarPosition.sunY;
    let sunOpacity = realAstro.atmosphere.sunVisibility;
    let starsOpacity = realAstro.atmosphere.starsOpacity;
    let beamOpacity = realAstro.atmosphere.beamIntensity;
    let lanternOpacity = realAstro.atmosphere.beamIntensity;
    let horizonGlowOpacity = phase === 'dawn' || phase === 'dusk' ? 0.72 : (phase === 'day' ? 0.36 : 0.16);

    const previewPhaseOverride = (previewState && previewState.themeId === 'faro') ? previewState.phaseOverride : null;

    if (previewPhaseOverride) {
      phase = previewPhaseOverride;
      if (phase === 'dawn') {
        sunX = 0.22; sunY = 0.14; sunOpacity = 0.92; starsOpacity = 0.08; beamOpacity = 0.12; lanternOpacity = 0.25; horizonGlowOpacity = 0.78;
      } else if (phase === 'day') {
        sunX = 0.52; sunY = 0.72; sunOpacity = 1.0; starsOpacity = 0; beamOpacity = 0; lanternOpacity = 0; horizonGlowOpacity = 0.36;
      } else if (phase === 'dusk') {
        sunX = 0.78; sunY = 0.12; sunOpacity = 0.88; starsOpacity = 0.22; beamOpacity = 0.42; lanternOpacity = 0.68; horizonGlowOpacity = 0.80;
      } else {
        sunX = 0.50; sunY = -0.2; sunOpacity = 0; starsOpacity = 1.0; beamOpacity = 1.0; lanternOpacity = 1.0; horizonGlowOpacity = 0.16;
      }
    } else if (skyMode === 'always_day') {
      phase = 'day';
      sunX = 0.52; sunY = 0.70; sunOpacity = 1.0; starsOpacity = 0; beamOpacity = 0; lanternOpacity = 0; horizonGlowOpacity = 0.38;
    } else if (skyMode === 'always_night') {
      phase = 'night';
      sunX = 0.50; sunY = -0.2; sunOpacity = 0; starsOpacity = 1.0; beamOpacity = 1.0; lanternOpacity = 1.0; horizonGlowOpacity = 0.16;
    } else if (skyMode === 'follow_phone') {
      const sysDark = Boolean(hostHooks.isSystemDark());
      if (sysDark) {
        phase = 'night';
        sunX = 0.50; sunY = -0.2; sunOpacity = 0; starsOpacity = 1.0; beamOpacity = 1.0; lanternOpacity = 1.0; horizonGlowOpacity = 0.16;
      } else {
        phase = 'day';
        sunX = 0.52; sunY = 0.70; sunOpacity = 1.0; starsOpacity = 0; beamOpacity = 0; lanternOpacity = 0; horizonGlowOpacity = 0.38;
      }
    }
    // else skyMode === 'follow_day' -> mantiene al 100% i valori astronomici reali!

    // Regola ferrea: la fase lunare è sempre reale e indipendente dal cielo;
    // la luna NON viene MAI mostrata quando è sotto l'orizzonte!
    const moonAbove = Boolean(realAstro.lunarPosition && realAstro.lunarPosition.isAboveHorizon);
    const skyAllowsMoon = phase === 'night' || phase === 'dusk' || (phase === 'dawn' && starsOpacity > 0.05);
    const moonOpacity = (moonAbove && skyAllowsMoon)
      ? (phase === 'night' ? 0.96 : (phase === 'dusk' ? 0.68 : 0.42))
      : 0;

    const barMeta = PHASE_BAR_META[phase] || PHASE_BAR_META.day;

    return {
      visualThemeId: getEffectiveVisualThemeId(),
      skyMode,
      previewPhaseOverride,
      location: loc,
      skyPhase: phase,
      isDarkUi: barMeta.isDark,
      barBgHex: barMeta.bg,
      sun: { x: sunX, y: sunY, opacity: sunOpacity },
      moon: {
        x: realAstro.lunarPosition ? realAstro.lunarPosition.moonX : 0.25,
        y: realAstro.lunarPosition ? realAstro.lunarPosition.moonY : 0.25,
        opacity: moonOpacity,
        isAboveHorizon: moonAbove,
        southernHemisphereFlip: Boolean(realAstro.lunarPosition && realAstro.lunarPosition.southernHemisphereFlip),
        phase: realAstro.lunarPhase
      },
      atmosphere: {
        starsOpacity,
        beamOpacity,
        lanternOpacity,
        horizonGlowOpacity
      },
      realAstro
    };
  }

  function applySceneVariablesToDOM(state) {
    const doc = getDoc();
    if (!doc) return;
    const rootEl = doc.documentElement;
    ensureSceneMounted();

    // Rimozione di eventuali override inline di La Radice così i token CSS di faro-theme.css comandano pulitamente
    rootEl.style.removeProperty('--bg');
    rootEl.style.removeProperty('--accent');
    rootEl.style.removeProperty('--accent-dark');

    rootEl.setAttribute('data-visual-theme', 'faro');
    rootEl.setAttribute('data-sky-phase', state.skyPhase);
    rootEl.setAttribute('data-theme', state.isDarkUi ? 'dark' : 'light');

    // Mappatura coordinate normalizzate [0..1] in pixel del viewBox SVG 480x900 (orizzonte ~y=585)
    const sunPxX = Math.round(state.sun.x * 480);
    const sunPxY = Math.round(585 - state.sun.y * 455);
    const moonPxX = Math.round(state.moon.x * 480);
    const moonPxY = Math.round(560 - Math.max(0, state.moon.y) * 430);
    const glowShiftX = Math.round((state.sun.x - 0.5) * 180);

    rootEl.style.setProperty('--faro-sun-x', `${sunPxX}px`);
    rootEl.style.setProperty('--faro-sun-y', `${sunPxY}px`);
    rootEl.style.setProperty('--faro-sun-opacity', state.sun.opacity.toFixed(3));
    rootEl.style.setProperty('--faro-moon-x', `${moonPxX}px`);
    rootEl.style.setProperty('--faro-moon-y', `${moonPxY}px`);
    rootEl.style.setProperty('--faro-moon-opacity', state.moon.opacity.toFixed(3));
    rootEl.style.setProperty('--faro-stars-opacity', state.atmosphere.starsOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-beam-opacity', state.atmosphere.beamOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-lantern-opacity', state.atmosphere.lanternOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-horizon-glow-opacity', state.atmosphere.horizonGlowOpacity.toFixed(3));
    rootEl.style.setProperty('--faro-glow-shift-x', `${glowShiftX}px`);

    const moonPathEl = doc.getElementById('faro-moon-lit-path');
    if (moonPathEl && state.moon.phase) {
      const d = buildMoonPhasePath(state.moon.phase.phase, state.moon.southernHemisphereFlip, 17);
      moonPathEl.setAttribute('d', d);
    }

    const metaTheme = doc.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', state.barBgHex);
    hostHooks.syncSystemBars(state.barBgHex, state.isDarkUi);
  }

  function clearFaroDOMAttributes() {
    const doc = getDoc();
    if (!doc) return;
    const rootEl = doc.documentElement;
    rootEl.setAttribute('data-visual-theme', 'radice');
    rootEl.removeAttribute('data-sky-phase');
    rootEl.classList.remove('faro-paused');
  }

  function applyCurrentVisualTheme(nowInput) {
    const effective = getEffectiveVisualThemeId();
    if (effective !== 'faro') {
      stopUpdateTimer();
      clearFaroDOMAttributes();
      lastComputedSnapshot = null;
      hostHooks.applyRadiceAppearance();
      return null;
    }

    const state = computeEffectiveVisualState(nowInput);
    lastComputedSnapshot = state;
    applySceneVariablesToDOM(state);
    syncPauseAndTimerState();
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
      sunText = en ? 'Polar day (24h sun)' : 'Giorno polare (sole 24h)';
    } else if (ev && ev.polarState === 'polar_night') {
      sunText = en ? 'Polar night' : 'Notte polare';
    } else if (ev && ev.sunrise && ev.sunset) {
      sunText = en
        ? `Sunrise ${ev.sunrise.localHM} · Sunset ${ev.sunset.localHM}`
        : `Alba ${ev.sunrise.localHM} · Tramonto ${ev.sunset.localHM}`;
    }

    const lp = st.moon.phase;
    const moonName = lp ? (en ? lp.nameEn : lp.nameIt) : '';
    const moonPct = lp ? Math.round(lp.illumination * 100) : 0;
    const moonHorizonTxt = st.moon.isAboveHorizon
      ? (en ? 'above horizon' : "sopra l'orizzonte")
      : (en ? 'below horizon' : "sotto l'orizzonte");

    const parts = [
      `${en ? 'Atmosphere' : 'Ambientazione'}: ${phaseLabels[st.skyPhase] || st.skyPhase}`,
      sunText,
      moonName ? `${en ? 'Moon' : 'Luna'}: ${moonName} (${moonPct}%, ${moonHorizonTxt})` : ''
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
      ? (en ? 'The Lighthouse' : 'Il Faro')
      : (en ? 'The Root' : 'La Radice');
    if (titleEl) {
      titleEl.textContent = en
        ? `👁️ Preview: ${themeName} (unsaved)`
        : `👁️ Anteprima: ${themeName} (non salvato)`;
    }
    if (applyBtn) applyBtn.textContent = en ? '✓ Apply theme' : '✓ Applica tema';
    if (cancelBtn) cancelBtn.textContent = en ? '✕ Cancel' : '✕ Annulla';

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
        ? (en ? 'Active' : 'Attivo')
        : (en ? 'Default' : 'Predefinito');
    }
    if (badgeFaro) {
      badgeFaro.textContent = savedTheme === 'faro'
        ? (en ? 'Active' : 'Attivo')
        : (en ? 'Alternative' : 'Alternativo');
    }

    const radiceBox = doc.getElementById('settings-radice-box');
    const faroBox = doc.getElementById('settings-faro-box');
    if (radiceBox) radiceBox.style.display = effectiveTheme === 'radice' ? 'block' : 'none';
    if (faroBox) faroBox.style.display = effectiveTheme === 'faro' ? 'flex' : 'none';

    const skyTitle = doc.getElementById('lbl-faro-sky-title');
    if (skyTitle) skyTitle.textContent = en ? '🗼 Sky & Atmosphere Mode' : '🗼 Modalità cielo e atmosfera';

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

    const cityBox = doc.getElementById('faro-city-box');
    if (cityBox) {
      cityBox.style.display = skyMode === 'follow_day' ? 'flex' : 'none';
    }

    const cityTitle = doc.getElementById('lbl-faro-city-title');
    if (cityTitle) cityTitle.textContent = en ? '📍 City for solar cycle (optional, offline)' : '📍 Città per il ciclo solare (facoltativa, offline)';

    const cityCurrent = doc.getElementById('faro-city-current');
    const clearBtn = doc.getElementById('btn-faro-city-clear');
    const savedCity = getSavedCity();
    const locMode = getLocationMode();
    if (cityCurrent) {
      if (locMode === 'city' && savedCity) {
        const label = getCities() ? getCities().formatCityLabel(savedCity, hostHooks.getLang()) : savedCity.name;
        cityCurrent.textContent = en
          ? `Selected city: ${label} (${savedCity.tz})`
          : `Città selezionata: ${label} (${savedCity.tz})`;
      } else {
        cityCurrent.textContent = en
          ? 'No city selected — using default local solar curve.'
          : 'Nessuna città selezionata — curva solare predefinita attiva.';
      }
    }
    if (clearBtn) {
      clearBtn.style.display = (locMode === 'city' && savedCity) ? 'inline-block' : 'none';
      clearBtn.textContent = en ? 'Remove city' : 'Rimuovi città';
    }

    const searchInp = doc.getElementById('faro-city-search');
    if (searchInp) {
      searchInp.placeholder = en ? 'Search city (e.g. Rome, London, Tokyo...)' : 'Cerca città (es. Roma, Milano, Córdoba, Tokyo...)';
    }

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
    const locMode = getLocationMode();
    const savedCity = getSavedCity();
    // Privacy vincolante: esporta solo la città scelta manualmente, MAI coordinate GPS rilevate automaticamente
    const exportCity = (locMode === 'city' && savedCity) ? sanitizeCityObject(savedCity) : null;
    return {
      visualThemeId,
      faroSkyMode,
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
    if (profileObj.faroLocationMode === 'city' && profileObj.faroCity) {
      const cleanCity = sanitizeCityObject(profileObj.faroCity);
      if (cleanCity) {
        hostHooks.safeSetStorage(FARO_CITY_KEY, JSON.stringify(cleanCity));
        hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'city');
      }
    } else if (profileObj.faroLocationMode === 'none') {
      hostHooks.safeSetStorage(FARO_LOC_MODE_KEY, 'none');
    }
    // Non importa né sovrascrive mai faro_gps_snapshot_v1
    previewState = null;
    applyCurrentVisualTheme();
    renderSettingsUI();
  }

  // ---------------------------------------------------------------------------
  // Inizializzazione & collegamento con l'host (index.html)
  // ---------------------------------------------------------------------------
  function init(hooks) {
    if (hooks && typeof hooks === 'object') {
      hostHooks = { ...hostHooks, ...hooks };
    }
    applyCurrentVisualTheme();
    renderSettingsUI();
  }

  function onHostLocked() {
    if (previewState) {
      cancelPreview({ silent: true });
    }
    pauseUpdates();
  }

  function onHostUnlocked() {
    resumeUpdates();
  }

  function onHostVisibilityChange(isHidden) {
    if (isHidden) {
      pauseUpdates();
    } else {
      resumeUpdates();
    }
  }

  function getRuntimeDiagnostics() {
    return {
      savedVisualThemeId: getSavedVisualThemeId(),
      effectiveVisualThemeId: getEffectiveVisualThemeId(),
      skyMode: getSkyMode(),
      locationMode: getLocationMode(),
      isPreviewActive: isPreviewActive(),
      isPaused: isPausedState,
      timerRunning: updateTimerId !== null,
      updateIntervalMs: UPDATE_INTERVAL_MS,
      lastSnapshot: lastComputedSnapshot
    };
  }

  return {
    VERSION: '2.0.0',
    UPDATE_INTERVAL_MS,
    VISUAL_THEME_KEY,
    FARO_SKY_MODE_KEY,
    FARO_LOC_MODE_KEY,
    FARO_CITY_KEY,
    FARO_GPS_KEY,
    PHASE_BAR_META,
    init,
    getSavedVisualThemeId,
    getEffectiveVisualThemeId,
    isPreviewActive,
    getPreviewState,
    isFaroRendered,
    getSkyMode,
    setSkyMode,
    getLocationMode,
    getSavedCity,
    resolveActiveLocation,
    selectCityById,
    clearSelectedCity,
    setVisualTheme,
    startPreview,
    setPreviewPhase,
    applyPreview,
    cancelPreview,
    buildMoonPhasePath,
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
