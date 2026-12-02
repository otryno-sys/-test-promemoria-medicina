#!/usr/bin/env node
/**
 * Suite di test automatica riproducibile — Tema Faro Fase 2
 * Verifica:
 *   - app/src/main/assets/themes/faro/faro-theme.css
 *   - app/src/main/assets/themes/faro/faro-scene.js
 *   - integrazione in app/src/main/assets/index.html
 *
 * Comando di esecuzione dalla root del repository:
 *   node tests/faro/test_faro_theme.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const indexPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'index.html');
const cssPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-theme.css');
const astroPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-astronomy.js');
const citiesPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-cities.js');
const scenePath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-scene.js');

const indexHtml = fs.readFileSync(indexPath, 'utf8');
const faroCss = fs.readFileSync(cssPath, 'utf8');
const astroSrc = fs.readFileSync(astroPath, 'utf8');
const citiesSrc = fs.readFileSync(citiesPath, 'utf8');
const sceneSrc = fs.readFileSync(scenePath, 'utf8');

const inlineScripts = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert.ok(inlineScripts.length >= 1, 'Expected main inline script in index.html');
const mainScript = inlineScripts[inlineScripts.length - 1][1];

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${name}`);
    console.error(`       ${err && err.stack ? err.stack : err}`);
  }
}

// ---------------------------------------------------------------------------
// Harness DOM + Timer tracker per testare index.html + faro-*.js insieme
// ---------------------------------------------------------------------------
function makeElement(id = '', tag = 'div') {
  const classes = new Set();
  const attrs = new Map();
  const styleProps = new Map();
  const listeners = new Map();
  const style = {
    setProperty(k, v) { styleProps.set(String(k), String(v)); },
    getPropertyValue(k) { return styleProps.get(String(k)) || ''; },
    removeProperty(k) { styleProps.delete(String(k)); },
    _props: styleProps
  };
  const el = {
    id,
    tagName: tag.toUpperCase(),
    style,
    dataset: {},
    value: '',
    checked: false,
    disabled: false,
    type: 'text',
    textContent: '',
    innerHTML: '',
    options: [],
    children: [],
    parentNode: null,
    className: '',
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); if (k.startsWith('data-')) delete this.dataset[k.slice(5)]; },
    appendChild(child) {
      if (child && child._isFragment) {
        child.children.forEach(c => this.appendChild(c));
        child.children = [];
        return child;
      }
      if (child) { child.parentNode = this; this.children.push(child); }
      return child;
    },
    append(...nodes) { nodes.forEach(n => this.appendChild(typeof n === 'string' ? makeElement('', '#text') : n)); },
    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
    click() { (listeners.get('click') || []).forEach(fn => fn({ target: el })); },
    focus() {},
    blur() {},
    contains() { return false; },
    pause() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 40, bottom: 40, right: 100 }; }
  };
  return el;
}

function bootFullAppWithFaro(initialStorage = {}, options = {}) {
  const store = new Map(Object.entries(initialStorage));
  const elements = new Map();
  const docListeners = new Map();
  const intervals = new Map();
  let nextTimerId = 1;
  const barCalls = [];
  const toasts = [];
  let systemDark = Boolean(options.systemDark);

  function getOrCreateEl(id) {
    if (!elements.has(id)) {
      const el = makeElement(id);
      if (id.startsWith('exp-')) el.checked = true;
      elements.set(id, el);
    }
    return elements.get(id);
  }

  const localStorage = {
    get length() { return store.size; },
    key(i) { return Array.from(store.keys())[i] ?? null; },
    getItem(k) { return store.has(String(k)) ? String(store.get(String(k))) : null; },
    setItem(k, v) { store.set(String(k), String(v)); },
    removeItem(k) { store.delete(String(k)); },
    clear() { store.clear(); }
  };

  const docEl = makeElement('html', 'html');
  const bodyEl = makeElement('body', 'body');
  const metaTheme = makeElement('meta-theme', 'meta');

  // Pre-seed interactive phase/sky buttons for querySelectorAll inside preview/settings
  const previewPhasesBox = getOrCreateEl('faro-preview-phases');
  const phaseBtns = ['dawn', 'day', 'dusk', 'night'].map(ph => {
    const b = makeElement(`btn-preview-${ph}`, 'button');
    b.dataset.phase = ph;
    return b;
  });
  previewPhasesBox.querySelectorAll = () => phaseBtns;

  const skyGrid = getOrCreateEl('faro-sky-grid');
  const skyBtns = ['always_day', 'always_night', 'follow_phone', 'follow_day'].map(m => {
    const b = makeElement(`btn-sky-${m}`, 'button');
    b.dataset.skymode = m;
    return b;
  });
  skyGrid.querySelectorAll = () => skyBtns;

  const document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    activeElement: null,
    getElementById(id) { return getOrCreateEl(id); },
    querySelector(sel) {
      if (sel === '.app-container') return getOrCreateEl('__app_container__');
      if (sel === 'meta[name="theme-color"]') return metaTheme;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeElement('', tag); },
    createElementNS(ns, tag) { return makeElement('', tag); },
    createTextNode(txt) { const n = makeElement('', '#text'); n.textContent = String(txt); return n; },
    createDocumentFragment() { return { _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } }; },
    createTreeWalker() { return { nextNode() { return null; } }; },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatchEvent(evName) {
      (docListeners.get(evName) || []).forEach(fn => fn({ type: evName }));
    }
  };

  const androidBridge = {
    isNativeApp: () => true,
    isDebugBuild: () => true,
    getSystemNightMode: () => systemDark,
    setAppearanceMode: () => {},
    setSystemBarAppearance: (bg, isDark) => { barCalls.push({ bg, isDark: Boolean(isDark) }); },
    syncMorningAlarmMeta: () => {},
    syncAlarmSchedule: () => {},
    scheduleAlarm: () => {},
    cancelAlarm: () => {},
    setMoodNotifications: () => {},
    setMoodNotificationsWithTimes: () => {},
    syncMedicineTherapiesV2: () => {},
    getPendingMedicineConfirmations: () => '[]',
    getMedicinePermissionStatus: () => '{"notificationsGranted":true,"exactAlarmsGranted":true}',
    getMorningAlarmPermissionStatus: () => '{"notificationsGranted":true,"alarmNotificationUsable":true,"exactAlarmsGranted":true,"fullScreenGranted":true}',
    syncAutoLockConfig: () => {},
    notifyLockOverlayReady: () => {},
    notifyAppLocked: () => {},
    notifyAppUnlocked: () => {},
    isBiometricAvailable: () => false
  };

  const sandbox = {
    console,
    Intl, Date, Math, JSON, Set, Map, Array, Object, Number, String, Boolean, RegExp, Promise,
    Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, Error, TypeError,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); },
    requestAnimationFrame: () => 1,
    localStorage,
    document,
    NodeFilter: { SHOW_TEXT: 4 },
    location: { href: 'https://appassets.androidplatform.net/assets/index.html', hostname: 'appassets.androidplatform.net' },
    navigator: { clipboard: { writeText: async () => {} } },
    crypto: crypto.webcrypto
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.AndroidBridge = androidBridge;
  sandbox.window.scrollTo = () => {};
  sandbox.window.addEventListener = () => {};
  sandbox.window.matchMedia = () => ({ matches: systemDark });

  const ctx = vm.createContext(sandbox);
  // Carica esattamente nell'ordine di index.html: faro-astronomy -> faro-cities -> faro-scene -> main script
  vm.runInContext(astroSrc, ctx, { filename: 'faro-astronomy.js' });
  vm.runInContext(citiesSrc, ctx, { filename: 'faro-cities.js' });
  vm.runInContext(sceneSrc, ctx, { filename: 'faro-scene.js' });
  vm.runInContext(mainScript, ctx, { filename: 'index.html' });

  vm.runInContext(`
    const __origShowToast = showToast;
    showToast = function(msg) {
      __toasts.push(String(msg));
      try { __origShowToast(msg); } catch (e) {}
    };
  `, Object.assign(ctx, { __toasts: toasts }));

  return {
    ctx,
    store,
    docEl,
    document,
    intervals,
    barCalls,
    toasts,
    setSystemDark(v) { systemDark = Boolean(v); },
    setPendingImport(p) {
      ctx.__tmpPayload = p;
      vm.runInContext('pendingImportPayload = __tmpPayload; delete globalThis.__tmpPayload;', ctx);
    }
  };
}

// ---------------------------------------------------------------------------
// Utility WCAG 2.1 Relative Luminance & Contrast Ratio
// ---------------------------------------------------------------------------
function parseColorToRgb(colorStr, backdropHex = '#FFFFFF') {
  const s = String(colorStr || '').trim();
  const hexMatch = s.match(/^#([0-9a-f]{6})$/i);
  if (hexMatch) {
    const n = parseInt(hexMatch[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgbaMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbaMatch) {
    const r = Number(rgbaMatch[1]);
    const g = Number(rgbaMatch[2]);
    const b = Number(rgbaMatch[3]);
    const a = rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1;
    if (a >= 1) return [r, g, b];
    const [br, bg, bb] = parseColorToRgb(backdropHex);
    return [
      Math.round(r * a + br * (1 - a)),
      Math.round(g * a + bg * (1 - a)),
      Math.round(b * a + bb * (1 - a))
    ];
  }
  throw new Error(`Unsupported color string: ${colorStr}`);
}

function relativeLuminance([r, g, b]) {
  const lin = [r, g, b].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(fgStr, bgStr, backdropHex = '#FFFFFF') {
  const l1 = relativeLuminance(parseColorToRgb(fgStr, backdropHex));
  const l2 = relativeLuminance(parseColorToRgb(bgStr, backdropHex));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractCssPhaseVars(cssText, phase) {
  const re = new RegExp(`html\\[data-visual-theme="faro"\\]\\[data-sky-phase="${phase}"\\]\\s*\\{([\\s\\S]*?)\\}`, 'm');
  const m = cssText.match(re);
  assert.ok(m, `Missing CSS block for phase "${phase}" in faro-theme.css`);
  const vars = {};
  for (const vm2 of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[vm2[1]] = vm2[2].trim();
  }
  return vars;
}

// ---------------------------------------------------------------------------
// T1: La Radice resta predefinita e completamente intatta
// ---------------------------------------------------------------------------
await runTest('T1 — La Radice è il tema predefinito e resta invariata all\'avvio', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  assert.equal(app.ctx.window.FaroTheme.getSavedVisualThemeId(), 'radice');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.getAttribute('data-sky-phase'), null);
  assert.equal(app.document.getElementById('settings-radice-box').style.display, 'block');
  assert.equal(app.document.getElementById('settings-faro-box').style.display, 'none');
  assert.equal(app.ctx.window.FaroTheme.getRuntimeDiagnostics().timerRunning, false, 'No Faro 60s timer runs when La Radice is active');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#E6F0EC', 'La Radice salvia --bg untouched');
});

// ---------------------------------------------------------------------------
// T2: Persistenza indipendente La Radice <-> Il Faro
// ---------------------------------------------------------------------------
await runTest('T2 — Persistenza indipendente tra La Radice e Il Faro senza sovrascritture', () => {
  const app = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    selected_theme_id: 'lavanda',
    appearance_mode_v1: 'dark'
  });

  // Passa a Il Faro e configura modalità cielo + città manuale
  app.ctx.window.FaroTheme.setVisualTheme('faro');
  app.ctx.window.FaroTheme.setSkyMode('always_night');
  app.ctx.window.FaroTheme.selectCityById('es-cordoba');

  assert.equal(app.store.get('visual_theme_id_v1'), 'faro');
  assert.equal(app.store.get('selected_theme_id'), 'lavanda', 'La Radice palette preserved');
  assert.equal(app.store.get('appearance_mode_v1'), 'dark', 'La Radice appearance mode preserved');

  // Torna a La Radice -> ripristina esattamente lavanda + dark e conserva le preferenze di Il Faro!
  app.ctx.window.FaroTheme.setVisualTheme('radice');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.getAttribute('data-theme'), 'dark');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#1C1924', 'La Radice lavanda dark restored');
  assert.equal(app.store.get('faro_sky_mode_v1'), 'always_night', 'Faro sky mode preserved while in La Radice');
  assert.equal(JSON.parse(app.store.get('faro_city_v1')).id, 'es-cordoba', 'Faro city preserved while in La Radice');

  // Torna a Il Faro -> ritrova tutte le sue impostazioni intatte!
  app.ctx.window.FaroTheme.setVisualTheme('faro');
  assert.equal(app.ctx.window.FaroTheme.getSkyMode(), 'always_night');
  assert.equal(app.ctx.window.FaroTheme.getSavedCity().id, 'es-cordoba');
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'night');
});

// ---------------------------------------------------------------------------
// T3: Anteprima non salva prima di Applica; Annulla, Indietro e Blocco ripristinano
// ---------------------------------------------------------------------------
await runTest('T3 — Anteprima live senza salvataggio; Annulla, Indietro e Blocco PIN ripristinano il tema salvato', async () => {
  const app = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    selected_theme_id: 'cielo',
    appearance_mode_v1: 'light'
  });

  // 1) Avvia anteprima Il Faro -> DOM cambia ma localStorage NON viene scritto!
  app.ctx.window.FaroTheme.startPreview('faro');
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), true);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'faro');
  assert.equal(app.document.getElementById('faro-preview-bar').classList.contains('show'), true);
  assert.equal(app.store.get('visual_theme_id_v1'), undefined, 'Preview MUST NOT persist visual_theme_id_v1');

  // Esplora tutte e 4 le fasi in anteprima senza scrivere nulla
  for (const ph of ['dawn', 'day', 'dusk', 'night']) {
    app.ctx.window.FaroTheme.setPreviewPhase(ph);
    assert.equal(app.docEl.getAttribute('data-sky-phase'), ph);
    assert.equal(app.store.get('visual_theme_id_v1'), undefined, `Preview phase ${ph} must NOT save`);
  }

  // 2) Annulla -> ripristina esattamente La Radice (cielo/light)
  app.ctx.window.FaroTheme.cancelPreview();
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#E3EFF7', 'La Radice cielo restored after Cancel');
  assert.equal(app.document.getElementById('faro-preview-bar').classList.contains('show'), false);

  // 3) Indietro Android durante anteprima -> annulla anteprima e ripristina La Radice
  app.ctx.window.FaroTheme.startPreview('faro', 'dusk');
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'dusk');
  assert.equal(app.ctx.window.handleAndroidBackButton(), 'handled');
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#E3EFF7', 'La Radice restored after Back');

  // 4) Blocco app (lockAppNow) durante anteprima -> annulla anteprima e ripristina La Radice
  await app.ctx.setStoredPinAndExtra('1234', '');
  app.store.set('app_pin_configured_v1', 'set');
  app.ctx.window.FaroTheme.startPreview('faro', 'night');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'faro');
  app.ctx.window.lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false, 'Lock MUST cancel unsaved preview');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice', 'Lock MUST restore saved theme');

  // Sblocca e testa Applica tema -> ora salva definitivamente!
  app.document.getElementById('pin-input-unlock').value = '1234';
  await app.ctx.submitPinUnlock();
  app.ctx.window.FaroTheme.startPreview('faro', 'dawn');
  app.ctx.window.FaroTheme.applyPreview();
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.store.get('visual_theme_id_v1'), 'faro', 'Apply MUST persist visual_theme_id_v1');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'faro');
});

// ---------------------------------------------------------------------------
// T4: Le 4 modalità cielo + attraversamento astronomico Alba/Giorno/Tramonto/Notte
// ---------------------------------------------------------------------------
await runTest('T4 — Le 4 modalità cielo (Sempre giorno/notte, Segui telefono, Segui giornata con 4 fasi)', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  F.setVisualTheme('faro');
  F.selectCityById('it-roma');

  // 1) Sempre giorno
  F.setSkyMode('always_day');
  let st = F.refreshNow('2026-06-21T23:00:00Z');
  assert.equal(st.skyPhase, 'day');
  assert.equal(app.docEl.getAttribute('data-theme'), 'light');
  assert.equal(st.atmosphere.beamOpacity, 0);
  assert.equal(st.atmosphere.starsOpacity, 0);

  // 2) Sempre notte
  F.setSkyMode('always_night');
  st = F.refreshNow('2026-06-21T10:00:00Z');
  assert.equal(st.skyPhase, 'night');
  assert.equal(app.docEl.getAttribute('data-theme'), 'dark');
  assert.equal(st.atmosphere.beamOpacity, 1);
  assert.equal(st.atmosphere.starsOpacity, 1);

  // 3) Segui il telefono
  F.setSkyMode('follow_phone');
  app.setSystemDark(true);
  app.ctx.window.onNativeNightModeChanged(true);
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'night');
  assert.equal(app.docEl.getAttribute('data-theme'), 'dark');
  app.setSystemDark(false);
  app.ctx.window.onNativeNightModeChanged(false);
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'day');
  assert.equal(app.docEl.getAttribute('data-theme'), 'light');

  // 4) Segui la giornata (Roma 21 giugno 2026 CEST UTC+2): attraversa tutte e 4 le fasi!
  F.setSkyMode('follow_day');
  const A = app.ctx.window.FaroAstronomy;
  const tNight1 = A.localDateTimeToUtcMs(2026, 6, 21, 2, 0, 0, 'Europe/Rome');
  const tDawn   = A.localDateTimeToUtcMs(2026, 6, 21, 5, 35, 0, 'Europe/Rome');
  const tDay    = A.localDateTimeToUtcMs(2026, 6, 21, 13, 0, 0, 'Europe/Rome');
  const tDusk   = A.localDateTimeToUtcMs(2026, 6, 21, 20, 48, 0, 'Europe/Rome');
  const tNight2 = A.localDateTimeToUtcMs(2026, 6, 21, 23, 30, 0, 'Europe/Rome');

  assert.equal(F.refreshNow(tNight1).skyPhase, 'night');
  assert.equal(F.refreshNow(tDawn).skyPhase, 'dawn');
  assert.equal(F.refreshNow(tDay).skyPhase, 'day');
  assert.equal(F.refreshNow(tDusk).skyPhase, 'dusk');
  assert.equal(F.refreshNow(tNight2).skyPhase, 'night');
});

// ---------------------------------------------------------------------------
// T5: Fase lunare indipendente dal cielo & luna MAI visibile sotto l'orizzonte
// ---------------------------------------------------------------------------
await runTest('T5 — Fase lunare indipendente dal cielo e luna nascosta quando sotto l\'orizzonte', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  const A = app.ctx.window.FaroAstronomy;
  F.setVisualTheme('faro');
  F.selectCityById('it-roma');
  F.setSkyMode('always_night');

  // Trova un istante notturno in cui la Luna è SOPRA l'orizzonte e uno in cui è SOTTO l'orizzonte
  const baseMs = Date.parse('2026-01-03T00:00:00Z'); // Luna piena!
  let aboveMs = null;
  let belowMs = null;
  for (let h = 0; h < 24; h++) {
    const ms = baseMs + h * 3600000;
    const pos = A.getLunarPosition(ms, 41.9028, 12.4964);
    if (pos.isAboveHorizon && aboveMs === null) aboveMs = ms;
    if (!pos.isAboveHorizon && belowMs === null) belowMs = ms;
  }
  assert.ok(aboveMs !== null && belowMs !== null, 'Must find both moon-above and moon-below instants');

  // Luna SOTTO l'orizzonte: opacity DEVE essere 0 anche in always_night!
  const stBelow = F.refreshNow(belowMs);
  assert.equal(stBelow.moon.isAboveHorizon, false);
  assert.equal(stBelow.moon.opacity, 0, 'Moon MUST NOT be shown when below horizon');
  assert.equal(app.docEl.style.getPropertyValue('--faro-moon-opacity'), '0.000');

  // Luna SOPRA l'orizzonte di notte: visibile con path SVG reale!
  const stAbove = F.refreshNow(aboveMs);
  assert.equal(stAbove.moon.isAboveHorizon, true);
  assert.ok(stAbove.moon.opacity > 0.9, `Moon should be visible above horizon at night, got ${stAbove.moon.opacity}`);
  assert.ok(app.document.getElementById('faro-moon-lit-path').getAttribute('d').length > 10, 'Moon SVG phase path populated');

  // Indipendenza fase lunare dalla fase del cielo: stessa fase in always_day e always_night
  F.setSkyMode('always_day');
  const stDayMoon = F.refreshNow(aboveMs);
  assert.deepEqual(stDayMoon.moon.phase, stAbove.moon.phase, 'Lunar phase MUST be independent of sky phase');
  assert.equal(stDayMoon.moon.opacity, 0, 'Moon hidden during full daylight');
});

// ---------------------------------------------------------------------------
// T6: Loop 60s, pausa automatica in background/blocco e ricalcolo al rientro
// ---------------------------------------------------------------------------
await runTest('T6 — Loop 60s, sospensione in background e durante blocco PIN, ricalcolo immediato al rientro', async () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  F.setVisualTheme('faro');

  // Attivo e sbloccato -> timer 60s attivo
  let diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, true);
  assert.equal(diag.isPaused, false);
  assert.equal(app.docEl.classList.contains('faro-paused'), false);
  const faroTimers = Array.from(app.intervals.values()).filter(t => t.ms === 60000);
  assert.equal(faroTimers.length, 1, 'Exactly one 60,000 ms astronomical interval active');

  // Va in background (document.hidden = true) -> sospeso!
  app.document.hidden = true;
  app.document.dispatchEvent('visibilitychange');
  diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, false, 'Timer MUST stop when hidden');
  assert.equal(diag.isPaused, true);
  assert.equal(app.docEl.classList.contains('faro-paused'), true, 'CSS animations paused in background');

  // Torna in primo piano -> ricalcola e riparte!
  app.document.hidden = false;
  app.document.dispatchEvent('visibilitychange');
  diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, true, 'Timer MUST restart on foreground return');
  assert.equal(diag.isPaused, false);
  assert.equal(app.docEl.classList.contains('faro-paused'), false);

  // Blocco PIN -> sospende aggiornamenti e animazioni; sblocco PIN -> ricalcola e riparte!
  await app.ctx.setStoredPinAndExtra('2468', '');
  app.store.set('app_pin_configured_v1', 'set');
  app.ctx.window.lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, false, 'Timer MUST stop while locked');
  assert.equal(app.docEl.classList.contains('faro-paused'), true);

  app.document.getElementById('pin-input-unlock').value = '2468';
  await app.ctx.submitPinUnlock();
  diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, true, 'Timer MUST resume immediately after unlock');
  assert.equal(app.docEl.classList.contains('faro-paused'), false);
});

// ---------------------------------------------------------------------------
// T7: Backup & Ripristino (solo città manuale, MAI GPS, compatibilità legacy)
// ---------------------------------------------------------------------------
await runTest('T7 — Backup salva la città manuale, non esporta MAI coordinate GPS e supporta backup legacy', async () => {
  const app = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    visual_theme_id_v1: 'faro',
    faro_sky_mode_v1: 'follow_day',
    faro_location_mode_v1: 'gps',
    faro_gps_snapshot_v1: JSON.stringify({ lat: 45.12345, lon: 9.87654, tz: 'Europe/Rome', updatedAt: 1700000000000 })
  });

  // 1) Con modalità GPS attiva -> export NON deve contenere le coordinate GPS!
  const exportWithGps = app.ctx.buildSelectedExportPayload();
  const gpsJsonStr = JSON.stringify(exportWithGps);
  assert.ok(!gpsJsonStr.includes('45.12345') && !gpsJsonStr.includes('9.87654'), 'GPS coordinates MUST NEVER be exported');
  assert.equal(exportWithGps.categories.profile.faroLocationMode, 'none');
  assert.equal(exportWithGps.categories.profile.faroCity, null);

  // 2) Con città manuale selezionata -> export salva visualThemeId, skyMode e faroCity!
  app.ctx.window.FaroTheme.selectCityById('jp-tokyo');
  const exportWithCity = app.ctx.buildSelectedExportPayload();
  assert.equal(exportWithCity.categories.profile.visualThemeId, 'faro');
  assert.equal(exportWithCity.categories.profile.faroSkyMode, 'follow_day');
  assert.equal(exportWithCity.categories.profile.faroLocationMode, 'city');
  assert.equal(exportWithCity.categories.profile.faroCity.id, 'jp-tokyo');

  // 3) Ripristino su installazione pulita -> ripristina Tema Faro + Tokyo!
  const app2 = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  app2.setPendingImport(exportWithCity);
  await app2.ctx.confirmPendingImport();
  assert.equal(app2.ctx.window.FaroTheme.getSavedVisualThemeId(), 'faro');
  assert.equal(app2.ctx.window.FaroTheme.getSavedCity().id, 'jp-tokyo');
  assert.equal(app2.docEl.getAttribute('data-visual-theme'), 'faro');

  // 4) Ripristino di un backup legacy 2.25/2.26 (senza alcun campo Faro) -> retrocompatibile 100%!
  const appLegacy = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  appLegacy.setPendingImport({
    schemaVersion: 2,
    categories: {
      profile: {
        userProfile: { name: 'Giulia', bdayDay: '14', bdayMonth: '07', gender: 'f' },
        themeId: 'menta',
        appearanceMode: 'light',
        language: 'it'
      }
    }
  });
  await appLegacy.ctx.confirmPendingImport();
  assert.equal(appLegacy.ctx.window.FaroTheme.getSavedVisualThemeId(), 'radice');
  assert.equal(appLegacy.store.get('selected_theme_id'), 'menta');
});

// ---------------------------------------------------------------------------
// T8: Parità delle 4 ambientazioni & Verifica matematica contrasto WCAG AA
// ---------------------------------------------------------------------------
await runTest('T8 — Parità delle 4 ambientazioni (Alba, Giorno, Tramonto, Notte) e contrasto WCAG AA verificato', () => {
  const phases = [
    { id: 'dawn',  isDark: false, btnText: '#FFFFFF', orbBg: ['#A44F39', '#6E3324'], orbText: '#FFFFFF' },
    { id: 'day',   isDark: false, btnText: '#FFFFFF', orbBg: ['#1E6B8A', '#144960'], orbText: '#FFFFFF' },
    { id: 'dusk',  isDark: true,  btnText: '#131B26', orbBg: ['#F7C9A4', '#F0A36E'], orbText: '#1E1629' },
    { id: 'night', isDark: true,  btnText: '#131B26', orbBg: ['#E8C374', '#A9D0EE'], orbText: '#101A28' }
  ];

  const requiredTokens = [
    '--faro-sky-top', '--faro-sky-mid', '--faro-sky-horizon',
    '--faro-sea-top', '--faro-sea-bot',
    '--faro-hill-far', '--faro-hill-mid', '--faro-hill-near',
    '--faro-tower-body', '--faro-tower-band',
    '--bg', '--card', '--surface-elevated', '--accent', '--accent-dark', '--text', '--muted'
  ];

  const bgSet = new Set();
  const accentSet = new Set();

  for (const ph of phases) {
    const vars = extractCssPhaseVars(faroCss, ph.id);
    for (const tk of requiredTokens) {
      assert.ok(vars[tk], `Phase "${ph.id}" missing required token ${tk}`);
    }
    bgSet.add(vars['--bg']);
    accentSet.add(vars['--accent']);

    // Contrasti WCAG 2.1 AA (>= 4.5:1 per testi, >= 4.5:1 su pulsanti principali e .breath-orb)
    const backdrop = vars['--faro-sky-mid'];
    const cTextCard = contrastRatio(vars['--text'], vars['--card'], backdrop);
    const cMutedCard = contrastRatio(vars['--muted'], vars['--card'], backdrop);
    const cHeadCard = contrastRatio(vars['--accent-dark'], vars['--card'], backdrop);
    const cBtn = contrastRatio(ph.btnText, vars['--accent']);
    const cOrb1 = contrastRatio(ph.orbText, ph.orbBg[0]);
    const cOrb2 = contrastRatio(ph.orbText, ph.orbBg[1]);

    assert.ok(cTextCard >= 7.0, `[${ph.id}] --text on --card too low: ${cTextCard.toFixed(2)}`);
    assert.ok(cMutedCard >= 4.5, `[${ph.id}] --muted on --card below WCAG AA: ${cMutedCard.toFixed(2)}`);
    assert.ok(cHeadCard >= 4.5, `[${ph.id}] --accent-dark on --card below WCAG AA: ${cHeadCard.toFixed(2)}`);
    assert.ok(cBtn >= 4.5, `[${ph.id}] button text on --accent below WCAG AA: ${cBtn.toFixed(2)}`);
    assert.ok(cOrb1 >= 4.5 && cOrb2 >= 4.5, `[${ph.id}] .breath-orb contrast below WCAG AA: ${cOrb1.toFixed(2)} / ${cOrb2.toFixed(2)}`);
  }

  assert.equal(bgSet.size, 4, 'All 4 phases must have distinct autonomous --bg palettes');
  assert.equal(accentSet.size, 4, 'All 4 phases must have distinct autonomous --accent palettes');

  // Controlli igiene performance & accessibilità CSS
  assert.ok(faroCss.includes('@media (prefers-reduced-motion: reduce)'), 'prefers-reduced-motion supported');
  assert.ok(faroCss.includes('html.faro-paused'), 'Background/lock animation pause supported');
  const keyframeBlocks = [...faroCss.matchAll(/@keyframes\s+[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/gi)].map(m => m[0]);
  assert.ok(keyframeBlocks.length >= 2, 'Expected star twinkle & lighthouse beam keyframes');
  for (const kf of keyframeBlocks) {
    assert.ok(!/filter:\s*blur/i.test(kf), 'No animated GPU-heavy filter: blur() inside @keyframes');
  }
  assert.ok(!/navigator\.geolocation|requestOneShotLocation|ACCESS_COARSE_LOCATION/.test(sceneSrc), 'Phase 2 must NOT implement GPS/location permissions');
});

console.log(`\nRISULTATO FASE 2: ${passed} PASS, ${failed} FAIL (${passed + failed} totali)`);
if (failed > 0) {
  process.exit(1);
}
