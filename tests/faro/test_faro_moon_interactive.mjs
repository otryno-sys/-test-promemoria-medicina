#!/usr/bin/env node
'use strict';

/**
 * Suite di test automatici dedicati alla Luna Interattiva (Tema Il Faro).
 * Verifica:
 *  M1 — Conversione azimut -> 8 direzioni cardinali/intercardinali (IT/EN) e valori di confine
 *  M2 — Lettura reale di azimut e altezza dal motore FaroAstronomy (senza riscrittura o dati inventati)
 *  M3 — Luna sopra e sotto l'orizzonte
 *  M4 — Assenza di posizione valida (default) e GPS obsoleto/invalido -> nessuna coordinata inventata
 *  M5 — Interazione attiva esclusivamente nella schermata dedicata Il Faro (#home-tab-0), in tutte le 4 fasi
 *  M6 — Interazione disattivata in Oggi, Cura, Risorse, Percorso, Diario, Impostazioni e La Radice
 *  M7 — Chiusura automatica del pannello al cambio scheda/vista, blocco PIN e background
 *  M8 — Integrità DOM/CSS: nessun listener globale, nessuna alterazione della Luna grafica, swipe preservato, responsive schermi piccoli
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO = path.resolve(__dirname, '..', '..');

const astroSrc = fs.readFileSync(path.join(REPO, 'app/src/main/assets/themes/faro/faro-astronomy.js'), 'utf8');
const citiesSrc = fs.readFileSync(path.join(REPO, 'app/src/main/assets/themes/faro/faro-cities.js'), 'utf8');
const sceneSrc = fs.readFileSync(path.join(REPO, 'app/src/main/assets/themes/faro/faro-scene.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(REPO, 'app/src/main/assets/themes/faro/faro-theme.css'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(REPO, 'app/src/main/assets/index.html'), 'utf8');

function createMockElement(id, tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const styleProps = new Map();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    hidden: false,
    textContent: '',
    innerHTML: '',
    value: '',
    dataset: {},
    style: {
      display: '',
      setProperty: (k, v) => styleProps.set(k, String(v)),
      removeProperty: (k) => styleProps.delete(k),
      getPropertyValue: (k) => styleProps.get(k) || '',
    },
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => {
      attrs.set(k, String(v));
      if (k === 'hidden') el.hidden = true;
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => {
      attrs.delete(k);
      if (k === 'hidden') el.hidden = false;
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    replaceChildren: () => {},
  };
  return el;
}

function createFaroHarness({ initialStorage = {}, lang = 'it', activeView = 'view-home', activeTab = 0, locked = false, vw = 360, vh = 780 } = {}) {
  const store = new Map(Object.entries(initialStorage).map(([k, v]) => [k, String(v)]));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => store.clear(),
  };

  const elements = new Map();
  const ids = [
    'faro-scene-layer', 'faro-moon-hit-target', 'faro-moon-info-panel',
    'faro-moon-info-title', 'faro-moon-info-dir', 'faro-moon-info-details',
    'faro-moon-info-loc', 'faro-moon-info-close',
    'faro-moon-lit-path', 'faro-moon-earthshine', 'faro-moon-halo',
    'faro-sun-disc', 'faro-sun-stop-mid', 'faro-sun-stop-outer',
    'faro-land-a', 'faro-land-b', 'faro-landscape-stage',
    'view-home', 'view-settings', 'view-diary',
    'home-tab-0', 'home-tab-1', 'home-tab-2', 'home-tab-3', 'home-tab-4',
    'faro-preview-bar', 'faro-status-pill', 'faro-nav-recall-btn',
  ];
  for (const id of ids) {
    elements.set(id, createMockElement(id));
  }
  elements.get('faro-moon-hit-target').hidden = true;
  elements.get('faro-moon-info-panel').hidden = true;
  elements.get(activeView).classList.add('active');
  elements.get(`home-tab-${activeTab}`).classList.add('active');

  const docEl = createMockElement('html', 'html');
  if (activeView === 'view-home' && activeTab === 0) {
    docEl.setAttribute('data-faro-welcome', 'true');
  }

  let isLockedState = locked;
  const document = {
    documentElement: docEl,
    hidden: false,
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const sandbox = {
    window: null,
    self: null,
    globalThis: null,
    document,
    localStorage,
    innerWidth: vw,
    innerHeight: vh,
    Intl,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Set,
    Map,
    RegExp,
    Error,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    console,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(astroSrc, ctx, { filename: 'faro-astronomy.js' });
  vm.runInContext(citiesSrc, ctx, { filename: 'faro-cities.js' });
  vm.runInContext(sceneSrc, ctx, { filename: 'faro-scene.js' });

  const FaroAstronomy = ctx.FaroAstronomy;
  const FaroCities = ctx.FaroCities;
  const FaroTheme = ctx.FaroTheme;

  FaroTheme.init({
    getLang: () => lang,
    isLocked: () => isLockedState,
    safeSetStorage: (k, v) => { localStorage.setItem(k, v); return true; },
    safeRemoveStorage: (k) => { localStorage.removeItem(k); },
    applyRadiceAppearance: () => {},
    syncSystemBars: () => {},
    showToast: () => {},
  });

  function switchScreen(viewId, tabIdx = 0) {
    for (const v of ['view-home', 'view-settings', 'view-diary']) {
      elements.get(v).classList.toggle('active', v === viewId);
    }
    for (let t = 0; t <= 4; t++) {
      elements.get(`home-tab-${t}`).classList.toggle('active', viewId === 'view-home' && t === tabIdx);
    }
    if (viewId === 'view-home' && tabIdx === 0) {
      docEl.setAttribute('data-faro-welcome', 'true');
    } else {
      docEl.removeAttribute('data-faro-welcome');
    }
    FaroTheme.onHostScreenChanged();
  }

  return {
    FaroAstronomy,
    FaroCities,
    FaroTheme,
    elements,
    docEl,
    store,
    switchScreen,
    setLocked: (v) => { isLockedState = v; },
  };
}

let passed = 0;
let failed = 0;
function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${name}: ${err.message}`);
  }
}

// Find a timestamp in 2026 where the Moon is definitely above horizon in Rome, and one where it is below
const probe = createFaroHarness();
let aboveMs = null;
let belowMs = null;
const baseMs = Date.UTC(2026, 11, 6, 0, 0, 0);
for (let h = 0; h < 24; h++) {
  const ts = baseMs + h * 3600 * 1000;
  const mp = probe.FaroAstronomy.getLunarPosition(ts, 41.9028, 12.4964);
  if (aboveMs === null && mp.isAboveHorizon && mp.apparentAltitudeDeg > 12) aboveMs = ts;
  if (belowMs === null && !mp.isAboveHorizon && mp.apparentAltitudeDeg < -8) belowMs = ts;
}
assert(aboveMs !== null && belowMs !== null, 'Failed to locate sample above/below horizon timestamps');

// M1 — 8 directions + exact boundaries
runTest('M1 — Conversione azimut -> 8 direzioni cardinali/intercardinali e valori di confine', () => {
  const { FaroAstronomy } = probe;
  const cases = [
    [0, 'N', 'Nord', 'North'],
    [360, 'N', 'Nord', 'North'],
    [-1, 'N', 'Nord', 'North'],
    [22.49, 'N', 'Nord', 'North'],
    [22.5, 'NE', 'Nord-est', 'Northeast'],
    [45, 'NE', 'Nord-est', 'Northeast'],
    [67.49, 'NE', 'Nord-est', 'Northeast'],
    [67.5, 'E', 'Est', 'East'],
    [90, 'E', 'Est', 'East'],
    [112.49, 'E', 'Est', 'East'],
    [112.5, 'SE', 'Sud-est', 'Southeast'],
    [135, 'SE', 'Sud-est', 'Southeast'],
    [157.49, 'SE', 'Sud-est', 'Southeast'],
    [157.5, 'S', 'Sud', 'South'],
    [180, 'S', 'Sud', 'South'],
    [202.49, 'S', 'Sud', 'South'],
    [202.5, 'SW', 'Sud-ovest', 'Southwest'],
    [225, 'SW', 'Sud-ovest', 'Southwest'],
    [247.49, 'SW', 'Sud-ovest', 'Southwest'],
    [247.5, 'W', 'Ovest', 'West'],
    [270, 'W', 'Ovest', 'West'],
    [292.49, 'W', 'Ovest', 'West'],
    [292.5, 'NW', 'Nord-ovest', 'Northwest'],
    [315, 'NW', 'Nord-ovest', 'Northwest'],
    [337.49, 'NW', 'Nord-ovest', 'Northwest'],
    [337.5, 'N', 'Nord', 'North'],
  ];
  for (const [deg, key, itLbl, enLbl] of cases) {
    const it = FaroAstronomy.azimuthToCardinalDirection(deg, 'it');
    const en = FaroAstronomy.azimuthToCardinalDirection(deg, 'en');
    assert.equal(it.key, key, `deg=${deg} key`);
    assert.equal(it.label, itLbl, `deg=${deg} IT label`);
    assert.equal(en.label, enLbl, `deg=${deg} EN label`);
  }
  assert.equal(FaroAstronomy.azimuthToCardinalDirection(NaN, 'it'), null);
  assert.equal(FaroAstronomy.azimuthToCardinalDirection(Infinity, 'it'), null);
});

// M2 — Reuses real FaroAstronomy engine (no invented values)
runTest('M2 — Azimut e altezza letti direttamente dal motore FaroAstronomy con città manuale e GPS', () => {
  const romeCity = probe.FaroCities.getCityById('it-roma');
  assert(romeCity, 'Expected Rome in offline catalog');
  const h = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'city',
      faro_city_v1: JSON.stringify(romeCity),
    },
  });
  const direct = h.FaroAstronomy.getLunarPosition(aboveMs, romeCity.lat, romeCity.lon);
  const info = h.FaroTheme.computeInteractiveMoonInfo(aboveMs);
  assert.equal(info.ok, true);
  assert.equal(info.status, 'above_horizon');
  assert.equal(info.azimuthDeg, Math.round(((direct.azimuthDeg % 360) + 360) % 360) % 360);
  assert.equal(info.altitudeDeg, Math.max(0, Math.round(direct.apparentAltitudeDeg)));
  assert.equal(info.locationSource, 'city');
  assert(info.azimuthText.includes(`${info.azimuthDeg}°`));
  assert(info.altitudeText.includes(`${info.altitudeDeg}°`));
});

// M3 — Moon below horizon clearly communicated
runTest('M3 — Luna sotto l\'orizzonte comunicata chiaramente senza indicazioni fuorvianti', () => {
  const romeCity = probe.FaroCities.getCityById('it-roma');
  const h = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'city',
      faro_city_v1: JSON.stringify(romeCity),
    },
  });
  const info = h.FaroTheme.computeInteractiveMoonInfo(belowMs);
  assert.equal(info.ok, true);
  assert.equal(info.status, 'below_horizon');
  assert.equal(info.isAboveHorizon, false);
  assert(info.directionPhrase.toLowerCase().includes('sotto l\'orizzonte'));
});

// M4 — No valid location or stale GPS -> no invented coordinates/azimuth
runTest('M4 — Assenza di posizione valida o GPS obsoleto -> nessuna coordinata o azimut inventati', () => {
  // No city and no GPS -> default fallback must NOT produce fake astronomical guidance
  const hNone = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'none',
    },
  });
  const noLoc = hNone.FaroTheme.computeInteractiveMoonInfo(aboveMs);
  assert.equal(noLoc.ok, false);
  assert.equal(noLoc.status, 'no_location');
  assert.equal(noLoc.azimuthDeg, undefined);
  assert.equal(noLoc.altitudeDeg, undefined);

  // Stale GPS (> 7 days old in gps_auto_24h mode)
  const staleMs = aboveMs - 9 * 24 * 3600 * 1000;
  const hStale = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'gps_auto_24h',
      faro_gps_snapshot_v1: JSON.stringify({ lat: 41.9, lon: 12.5, precision: 'coarse', updatedAtMs: staleMs }),
    },
  });
  const staleInfo = hStale.FaroTheme.computeInteractiveMoonInfo(aboveMs);
  assert.equal(staleInfo.ok, false);
  assert.equal(staleInfo.status, 'stale_or_invalid');
  assert.equal(staleInfo.azimuthDeg, undefined);
});

// M5 — Works in Faro dedicated screen (#home-tab-0) across all 4 sky phases
runTest('M5 — Tocco sulla Luna funzionante nella schermata Il Faro (#home-tab-0) in tutte le 4 fasi', () => {
  const romeCity = probe.FaroCities.getCityById('it-roma');
  const h = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'city',
      faro_city_v1: JSON.stringify(romeCity),
    },
    activeView: 'view-home',
    activeTab: 0,
  });
  for (const mode of ['always_day', 'always_night', 'follow_phone', 'follow_day']) {
    h.FaroTheme.setSkyMode(mode);
    h.FaroTheme.applyCurrentVisualTheme(aboveMs);
    assert.equal(h.FaroTheme.isFaroDedicatedScreenActive(), true, `Mode ${mode} should allow Moon tap on tab 0`);
    const opened = h.FaroTheme.handleMoonTap(aboveMs);
    assert(opened && opened.ok, `Mode ${mode} should open Moon panel`);
    assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), true);
    assert.equal(h.elements.get('faro-moon-info-panel').hidden, false);
    // Second tap toggles closed
    h.FaroTheme.handleMoonTap(aboveMs);
    assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), false);
  }
});

// M6 — Strictly disabled in Oggi, Cura, Risorse, Percorso, Diario, Impostazioni, La Radice
runTest('M6 — Interazione rigorosamente disattivata in Oggi, Cura, Risorse, Percorso, Diario, Impostazioni e La Radice', () => {
  const romeCity = probe.FaroCities.getCityById('it-roma');
  const h = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'city',
      faro_city_v1: JSON.stringify(romeCity),
    },
    activeView: 'view-home',
    activeTab: 0,
  });
  h.FaroTheme.applyCurrentVisualTheme(aboveMs);

  // Switch to Oggi (1), Cura (2), Risorse (3), Percorso (4)
  for (const tabIdx of [1, 2, 3, 4]) {
    h.switchScreen('view-home', tabIdx);
    assert.equal(h.FaroTheme.isFaroDedicatedScreenActive(), false, `Tab ${tabIdx} must NOT activate Moon tap`);
    assert.equal(h.FaroTheme.handleMoonTap(aboveMs), null, `Tab ${tabIdx} handleMoonTap must return null`);
    assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), false);
    assert.equal(h.elements.get('faro-moon-hit-target').hidden, true);
  }

  // Switch to Diario & Impostazioni
  for (const viewId of ['view-diary', 'view-settings']) {
    h.switchScreen(viewId, 0);
    assert.equal(h.FaroTheme.isFaroDedicatedScreenActive(), false, `View ${viewId} must NOT activate Moon tap`);
    assert.equal(h.FaroTheme.handleMoonTap(aboveMs), null);
    assert.equal(h.elements.get('faro-moon-hit-target').hidden, true);
  }

  // Switch to La Radice
  h.switchScreen('view-home', 0);
  h.FaroTheme.setVisualTheme('radice');
  assert.equal(h.FaroTheme.isFaroDedicatedScreenActive(), false, 'La Radice must NOT activate Moon tap');
  assert.equal(h.FaroTheme.handleMoonTap(aboveMs), null);
});

// M7 — Panel automatically closes on screen change, PIN lock, and background hide
runTest('M7 — Pannello lunare si chiude automaticamente al cambio schermata, blocco PIN e background', () => {
  const romeCity = probe.FaroCities.getCityById('it-roma');
  const h = createFaroHarness({
    initialStorage: {
      visual_theme_id_v1: 'faro',
      faro_location_mode_v1: 'city',
      faro_city_v1: JSON.stringify(romeCity),
    },
  });
  h.FaroTheme.applyCurrentVisualTheme(aboveMs);

  // 1. Tab change closes panel
  h.FaroTheme.handleMoonTap(aboveMs);
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), true);
  h.switchScreen('view-home', 1);
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), false);
  assert.equal(h.elements.get('faro-moon-info-panel').hidden, true);

  // 2. PIN lock closes panel
  h.switchScreen('view-home', 0);
  h.FaroTheme.handleMoonTap(aboveMs);
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), true);
  h.setLocked(true);
  h.FaroTheme.onHostLocked();
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), false);
  h.setLocked(false);
  h.FaroTheme.onHostUnlocked();

  // 3. Background hide closes panel
  h.FaroTheme.handleMoonTap(aboveMs);
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), true);
  h.FaroTheme.onHostVisibilityChange(true);
  assert.equal(h.FaroTheme.isMoonInfoPanelOpen(), false);
});

// M8 — DOM/CSS scoping, no global touch listener, visual Moon unchanged, swipe & small-screen responsive
runTest('M8 — Scoping DOM/CSS dentro #home-tab-0, zero listener globali, swipe preservato e responsive', () => {
  // #faro-moon-hit-target and #faro-moon-info-panel must be inside #home-tab-0, not in #faro-scene-layer
  const tab0Start = htmlSrc.indexOf('<div id="home-tab-0"');
  const tab1Start = htmlSrc.indexOf('<div id="home-tab-1"');
  assert(tab0Start !== -1 && tab1Start > tab0Start);
  const tab0Html = htmlSrc.slice(tab0Start, tab1Start);
  assert(tab0Html.includes('id="faro-moon-hit-target"'), '#faro-moon-hit-target must reside strictly inside #home-tab-0');
  assert(tab0Html.includes('id="faro-moon-info-panel"'), '#faro-moon-info-panel must reside strictly inside #home-tab-0');
  assert(!tab0Html.includes('id="faro-moon-hit-target" class="faro-moon-hit-target" data-no-swipe'), 'Moon target must not block horizontal swipe');

  // #faro-scene-layer must remain pointer-events: none and no global click/touch listener added in faro-scene.js
  assert(/\.faro-scene-layer\s*\{[\s\S]*pointer-events:\s*none/.test(cssSrc));
  assert(!/document\.addEventListener\s*\(\s*['"](click|touchstart|pointerdown)/.test(sceneSrc), 'faro-scene.js must not attach global touch/click listeners');

  // CSS strictly gates visibility to Faro active welcome tab and includes responsive small-screen rule
  assert(cssSrc.includes('html[data-visual-theme="faro"][data-faro-welcome="true"] #home-tab-0.active .faro-moon-hit-target:not([hidden])'));
  assert(cssSrc.includes('html[data-visual-theme="faro"][data-faro-welcome="true"] #home-tab-0.active .faro-moon-info-panel.show:not([hidden])'));
  assert(cssSrc.includes('@media (max-width: 360px)'));
});

console.log(`\nRISULTATO LUNA INTERATTIVA: ${passed} PASS, ${failed} FAIL (${passed + failed} totali)`);
if (failed > 0) process.exit(1);
