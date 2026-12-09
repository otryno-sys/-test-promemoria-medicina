#!/usr/bin/env node
/**
 * Suite di test automatica riproducibile — Tema Faro Fase 2B
 * Verifica:
 *   - app/src/main/assets/themes/faro/faro-theme.css
 *   - app/src/main/assets/themes/faro/faro-scene.js
 *   - app/src/main/assets/themes/faro/assets/*.webp
 *   - integrazione 5 schermate (esclusiva Il Faro) in app/src/main/assets/index.html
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
const assetsDir = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'assets');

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
      if (child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    append(...nodes) { nodes.forEach(n => this.appendChild(typeof n === 'string' ? makeElement('', '#text') : n)); },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      if (child && child.parentNode === this) child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
    click() { (listeners.get('click') || []).forEach(fn => fn({ target: el })); },
    focus() {},
    blur() {},
    contains() { return false; },
    pause() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { top: 0, left: 0, width: 412, height: 40, bottom: 40, right: 412 }; }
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
  docEl.clientWidth = 412;
  docEl.clientHeight = 915;
  const bodyEl = makeElement('body', 'body');
  const metaTheme = makeElement('meta-theme', 'meta');

  // Pre-seed views & 5 home tab panels + nav buttons + pips + dedication card single-node slots
  const viewHome = getOrCreateEl('view-home');
  viewHome.classList.add('view', 'active');
  const homeTabPanels = [0, 1, 2, 3, 4].map(n => {
    const p = getOrCreateEl(`home-tab-${n}`);
    p.classList.add('home-tab-panel');
    if (n === 1) p.classList.add('active');
    return p;
  });
  const tabBtns = [0, 1, 2, 3, 4].map(n => {
    const b = makeElement(`btn-tab-${n}`, 'button');
    b.classList.add('bottom-tab-btn');
    b.dataset.tab = String(n);
    if (n === 1) b.classList.add('active');
    return b;
  });
  const tabPips = [0, 1, 2, 3, 4].map(n => {
    const p = makeElement(`pip-${n}`, 'span');
    p.classList.add('tab-dot-pip');
    p.dataset.pip = String(n);
    if (n === 1) p.classList.add('active');
    return p;
  });

  const dedicationOrigin = getOrCreateEl('home-dedication-origin');
  const dedicationWelcomeSlot = getOrCreateEl('faro-welcome-dedication-slot');
  const dedicationCard = getOrCreateEl('dedication-card-main');
  dedicationOrigin.appendChild(dedicationCard);

  // Track images mounted inside #faro-scene-layer
  const faroLayer = getOrCreateEl('faro-scene-layer');
  faroLayer.querySelectorAll = (sel) => {
    if (sel === 'img') {
      const imgs = [];
      for (const id of ['faro-milkyway-img', 'faro-land-a', 'faro-land-b', 'faro-beams-img']) {
        if (elements.has(id) && elements.get(id).getAttribute('src')) {
          imgs.push(elements.get(id));
        }
      }
      return imgs;
    }
    return [];
  };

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

  const navGrid = getOrCreateEl('faro-nav-mode-grid');
  const navBtns = ['show', 'hide'].map(m => {
    const b = makeElement(`btn-nav-${m}`, 'button');
    b.dataset.navmode = m;
    return b;
  });
  navGrid.querySelectorAll = () => navBtns;

  const document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    activeElement: null,
    getElementById(id) { return getOrCreateEl(id); },
    querySelector(sel) {
      if (sel === '.app-container') return getOrCreateEl('__app_container__');
      if (sel === 'meta[name="theme-color"]') return metaTheme;
      if (sel === '.view.active') return viewHome.classList.contains('active') ? viewHome : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.home-tab-panel') return homeTabPanels;
      if (sel === '.bottom-tab-btn') return tabBtns;
      if (sel === '.tab-dot-pip') return tabPips;
      return [];
    },
    createElement(tag) { return makeElement('', tag); },
    createElementNS(ns, tag) { return makeElement('', tag); },
    createTextNode(txt) { const n = makeElement('', '#text'); n.textContent = String(txt); return n; },
    createDocumentFragment() { return { _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } }; },
    createTreeWalker() { return { nextNode() { return null; } }; },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatchEvent(evName, payload) {
      const evObj = Object.assign({ type: evName }, payload || {});
      (docListeners.get(evName) || []).forEach(fn => fn(evObj));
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
    innerWidth: 412,
    innerHeight: 915,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); },
    requestAnimationFrame: (fn) => { if (typeof fn === 'function') fn(); return 1; },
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
    faroLayer,
    dedicationCard,
    dedicationOrigin,
    dedicationWelcomeSlot,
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
// T1: La Radice predefinita, invariata su 4 schermate e ZERO caricamento asset Faro
// ---------------------------------------------------------------------------
await runTest('T1 — La Radice predefinita su 4 schermate con ZERO caricamento o decodifica asset Faro', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  assert.equal(app.ctx.window.FaroTheme.getSavedVisualThemeId(), 'radice');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.getAttribute('data-sky-phase'), null);
  assert.equal(app.docEl.getAttribute('data-faro-welcome'), null);
  assert.equal(app.document.getElementById('settings-radice-box').style.display, 'block');
  assert.equal(app.document.getElementById('settings-faro-box').style.display, 'none');

  // Zero caricamento / decodifica immagini Faro quando è attiva La Radice!
  const diag = app.ctx.window.FaroTheme.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, false, 'No Faro 60s timer runs when La Radice is active');
  assert.equal(diag.sceneMounted, false, 'Faro scene MUST NOT mount in La Radice');
  assert.equal(app.faroLayer.innerHTML, '', '#faro-scene-layer MUST stay empty in La Radice');
  assert.equal(app.faroLayer.querySelectorAll('img').length, 0, 'Zero Faro <img> loaded in La Radice');
  assert.ok(!/url\([^)]*faro-[^)]*\.webp/i.test(faroCss), 'CSS MUST NOT eagerly reference WebP via url(...)');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#E6F0EC', 'La Radice salvia --bg untouched');

  // In La Radice switchHomeTab(0) resta bloccato su tab 1 (4 schermate invariate!)
  app.ctx.switchHomeTab(0);
  assert.equal(app.document.getElementById('home-tab-1').classList.contains('active'), true);
  assert.equal(app.document.getElementById('home-tab-0').classList.contains('active'), false);
  assert.equal(app.dedicationCard.parentNode, app.dedicationOrigin, 'Dedication stays in Oggi in La Radice');
});

// ---------------------------------------------------------------------------
// T2: Persistenza indipendente La Radice <-> Il Faro + rilascio asset su ritorno
// ---------------------------------------------------------------------------
await runTest('T2 — Persistenza indipendente tra La Radice e Il Faro + scarico asset al rientro in La Radice', () => {
  const app = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    selected_theme_id: 'lavanda',
    appearance_mode_v1: 'dark'
  });

  app.ctx.window.FaroTheme.setVisualTheme('faro');
  app.ctx.window.FaroTheme.setSkyMode('always_night');
  app.ctx.window.FaroTheme.selectCityById('es-cordoba');

  assert.equal(app.store.get('visual_theme_id_v1'), 'faro');
  assert.equal(app.ctx.window.FaroTheme.getRuntimeDiagnostics().sceneMounted, true);
  assert.equal(app.store.get('selected_theme_id'), 'lavanda', 'La Radice palette preserved');
  assert.equal(app.store.get('appearance_mode_v1'), 'dark', 'La Radice appearance mode preserved');

  // Torna a La Radice -> ripristina lavanda+dark, libera asset Faro e conserva preferenze Faro!
  app.ctx.window.FaroTheme.setVisualTheme('radice');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.docEl.getAttribute('data-theme'), 'dark');
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#1C1924', 'La Radice lavanda dark restored');
  assert.equal(app.ctx.window.FaroTheme.getRuntimeDiagnostics().sceneMounted, false, 'Faro media unmounted on return to La Radice');
  assert.equal(app.faroLayer.querySelectorAll('img').length, 0, 'Zero Faro <img> retained after returning to La Radice');
  assert.equal(app.store.get('faro_sky_mode_v1'), 'always_night');
  assert.equal(JSON.parse(app.store.get('faro_city_v1')).id, 'es-cordoba');

  // Torna a Il Faro -> ritrova tutte le preferenze intatte!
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

  app.ctx.window.FaroTheme.startPreview('faro');
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), true);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'faro');
  assert.equal(app.document.getElementById('faro-preview-bar').classList.contains('show'), true);
  assert.equal(app.store.get('visual_theme_id_v1'), undefined, 'Preview MUST NOT persist visual_theme_id_v1');

  for (const ph of ['dawn', 'day', 'dusk', 'night']) {
    app.ctx.window.FaroTheme.setPreviewPhase(ph);
    assert.equal(app.docEl.getAttribute('data-sky-phase'), ph);
    assert.equal(app.store.get('visual_theme_id_v1'), undefined, `Preview phase ${ph} must NOT save`);
  }

  // Annulla -> ripristina esattamente La Radice e scarica asset Faro
  app.ctx.window.FaroTheme.cancelPreview();
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(app.ctx.window.FaroTheme.getRuntimeDiagnostics().sceneMounted, false);
  assert.equal(app.docEl.style.getPropertyValue('--bg'), '#E3EFF7');

  // Indietro Android durante anteprima -> annulla anteprima e ripristina La Radice
  app.ctx.window.FaroTheme.startPreview('faro', 'dusk');
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'dusk');
  assert.equal(app.ctx.window.handleAndroidBackButton(), 'handled');
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');

  // Blocco PIN durante anteprima -> annulla anteprima e ripristina La Radice
  await app.ctx.setStoredPinAndExtra('1234', '');
  app.store.set('app_pin_configured_v1', 'set');
  app.ctx.window.FaroTheme.startPreview('faro', 'night');
  app.ctx.window.lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'radice');

  // Sblocca e testa Applica tema -> salva definitivamente!
  app.document.getElementById('pin-input-unlock').value = '1234';
  await app.ctx.submitPinUnlock();
  app.ctx.window.FaroTheme.startPreview('faro', 'dawn');
  app.ctx.window.FaroTheme.applyPreview();
  assert.equal(app.ctx.window.FaroTheme.isPreviewActive(), false);
  assert.equal(app.store.get('visual_theme_id_v1'), 'faro');
  assert.equal(app.docEl.getAttribute('data-visual-theme'), 'faro');
});

// ---------------------------------------------------------------------------
// T4: Le 4 modalità cielo + 4 paesaggi WebP, Via Lattea solo Notte, fasci & lanterna
// ---------------------------------------------------------------------------
await runTest('T4 — 4 modalità cielo, 4 paesaggi WebP distinti, Via Lattea solo Notte, doppio fascio e lanterna', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  F.setVisualTheme('faro');
  F.selectCityById('it-roma');

  // Sempre giorno -> paesaggio giorno, zero Via Lattea, zero fasci, zero lanterna
  F.setSkyMode('always_day');
  let st = F.refreshNow('2026-06-21T23:00:00Z');
  assert.equal(st.skyPhase, 'day');
  assert.equal(app.docEl.getAttribute('data-theme'), 'light');
  assert.equal(st.atmosphere.milkyWayOpacity, 0);
  assert.equal(st.atmosphere.beamOpacity, 0);
  assert.equal(st.atmosphere.lanternOpacity, 0);
  assert.equal(F.getRuntimeDiagnostics().activeLandscapePhase, 'day');

  // Sempre notte -> paesaggio notte, Via Lattea presente, doppio fascio e lanterna accesi
  F.setSkyMode('always_night');
  st = F.refreshNow('2026-06-21T10:00:00Z');
  assert.equal(st.skyPhase, 'night');
  assert.equal(app.docEl.getAttribute('data-theme'), 'dark');
  assert.ok(st.atmosphere.milkyWayOpacity >= 0.85, 'Milky Way active at night');
  assert.ok(st.atmosphere.beamOpacity >= 0.90, 'Dual beams active at night');
  assert.ok(st.atmosphere.lanternOpacity >= 0.85, 'Path lantern active at night');
  assert.equal(F.getRuntimeDiagnostics().activeLandscapePhase, 'night');

  // Segui il telefono
  F.setSkyMode('follow_phone');
  app.setSystemDark(true);
  app.ctx.window.onNativeNightModeChanged(true);
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'night');
  app.setSystemDark(false);
  app.ctx.window.onNativeNightModeChanged(false);
  assert.equal(app.docEl.getAttribute('data-sky-phase'), 'day');

  // Segui la giornata (Roma 21 giugno 2026): attraversa tutte e 4 le fasi paritarie
  F.setSkyMode('follow_day');
  const A = app.ctx.window.FaroAstronomy;
  const tNight1 = A.localDateTimeToUtcMs(2026, 6, 21, 2, 0, 0, 'Europe/Rome');
  const tDawn   = A.localDateTimeToUtcMs(2026, 6, 21, 5, 35, 0, 'Europe/Rome');
  const tDay    = A.localDateTimeToUtcMs(2026, 6, 21, 13, 0, 0, 'Europe/Rome');
  const tDusk   = A.localDateTimeToUtcMs(2026, 6, 21, 20, 48, 0, 'Europe/Rome');
  const tNight2 = A.localDateTimeToUtcMs(2026, 6, 21, 23, 30, 0, 'Europe/Rome');

  const sN1 = F.refreshNow(tNight1);
  const sDa = F.refreshNow(tDawn);
  const sDy = F.refreshNow(tDay);
  const sDu = F.refreshNow(tDusk);
  const sN2 = F.refreshNow(tNight2);

  assert.equal(sN1.skyPhase, 'night');
  assert.equal(sDa.skyPhase, 'dawn');
  assert.equal(sDy.skyPhase, 'day');
  assert.equal(sDu.skyPhase, 'dusk');
  assert.equal(sN2.skyPhase, 'night');

  // Coerenza simbolica Via Lattea (solo Notte) + fasci/lanterna (spenti di giorno, morbidi all'alba, accesi a tramonto/notte)
  assert.equal(sDa.atmosphere.milkyWayOpacity, 0);
  assert.equal(sDy.atmosphere.milkyWayOpacity, 0);
  assert.equal(sDu.atmosphere.milkyWayOpacity, 0);
  assert.ok(sN2.atmosphere.milkyWayOpacity > 0.7);
  assert.ok(sDa.atmosphere.beamOpacity > 0 && sDa.atmosphere.beamOpacity < sDu.atmosphere.beamOpacity);
  assert.equal(sDy.atmosphere.beamOpacity, 0);
  assert.equal(sDy.atmosphere.lanternOpacity, 0);
  assert.ok(sDu.atmosphere.beamOpacity >= 0.45 && sDu.atmosphere.lanternOpacity >= 0.50);
});

// ---------------------------------------------------------------------------
// T5: Luna indipendente dal Sole, VISIBILE ANCHE DI GIORNO se sopra orizzonte,
//     e MAI visibile quando sotto l'orizzonte
// ---------------------------------------------------------------------------
await runTest('T5 — Luna indipendente, visibile anche di Giorno se sopra l\'orizzonte, nascosta se sotto', () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  const A = app.ctx.window.FaroAstronomy;
  F.setVisualTheme('faro');
  F.selectCityById('it-roma');

  // Cerca un istante reale di PIENO GIORNO (es. intorno al Primo/Ultimo Quarto) con Luna alta sopra l'orizzonte!
  // 2026-01-10 è intorno all'Ultimo Quarto -> Luna visibile nel cielo del mattino in pieno giorno!
  let daytimeMoonMs = null;
  let daytimeNoMoonMs = null;
  const startMs = Date.parse('2026-01-10T07:00:00Z');
  for (let h = 0; h < 24 * 6; h++) {
    const ms = startMs + h * 3600000;
    const sky = A.computeSkyState({ date: ms, lat: 41.9028, lon: 12.4964, timeZone: 'Europe/Rome' });
    if (sky.skyPhase === 'day' && sky.lunarPosition.isAboveHorizon && sky.lunarPosition.altitudeDeg > 15 && sky.lunarPhase.illumination > 0.25 && daytimeMoonMs === null) {
      daytimeMoonMs = ms;
    }
    if (sky.skyPhase === 'day' && !sky.lunarPosition.isAboveHorizon && daytimeNoMoonMs === null) {
      daytimeNoMoonMs = ms;
    }
    if (daytimeMoonMs && daytimeNoMoonMs) break;
  }
  assert.ok(daytimeMoonMs !== null, 'Must find a real daytime instant with Moon above horizon');
  assert.ok(daytimeNoMoonMs !== null, 'Must find a real daytime instant with Moon below horizon');

  F.setSkyMode('follow_day');
  // 1) Giorno con Luna sopra l'orizzonte -> VISIBILE con fusione screen realistica!
  const stDayVisible = F.refreshNow(daytimeMoonMs);
  assert.equal(stDayVisible.skyPhase, 'day');
  assert.equal(stDayVisible.moon.isAboveHorizon, true);
  assert.ok(stDayVisible.moon.opacity >= 0.16 && stDayVisible.moon.opacity <= 0.55, `Daytime moon must be visibly rendered, got ${stDayVisible.moon.opacity}`);
  assert.equal(stDayVisible.moon.blendMode, 'screen', 'Daytime moon uses screen blend against blue sky');
  assert.equal(stDayVisible.moon.earthshineOpacity, 0, 'Daytime moon hides dark earthshine disc');
  assert.ok(app.document.getElementById('faro-moon-lit-path').getAttribute('d').length > 10);

  // 2) Giorno con Luna sotto l'orizzonte -> NASCOSTA!
  const stDayHidden = F.refreshNow(daytimeNoMoonMs);
  assert.equal(stDayHidden.moon.isAboveHorizon, false);
  assert.equal(stDayHidden.moon.opacity, 0);

  // 3) Notte con Luna sotto l'orizzonte -> MAI forzata a comparire!
  const baseFullMs = Date.parse('2026-01-03T00:00:00Z');
  let nightAboveMs = null;
  let nightBelowMs = null;
  for (let h = 0; h < 24; h++) {
    const ms = baseFullMs + h * 3600000;
    const pos = A.getLunarPosition(ms, 41.9028, 12.4964);
    if (pos.isAboveHorizon && nightAboveMs === null) nightAboveMs = ms;
    if (!pos.isAboveHorizon && nightBelowMs === null) nightBelowMs = ms;
  }
  F.setSkyMode('always_night');
  const stNightBelow = F.refreshNow(nightBelowMs);
  assert.equal(stNightBelow.moon.isAboveHorizon, false);
  assert.equal(stNightBelow.moon.opacity, 0, 'Moon MUST NOT appear when below horizon even in always_night');

  const stNightAbove = F.refreshNow(nightAboveMs);
  assert.equal(stNightAbove.moon.isAboveHorizon, true);
  assert.ok(stNightAbove.moon.opacity > 0.85, `Night moon above horizon should be bright, got ${stNightAbove.moon.opacity}`);

  // 4) Fase lunare indipendente dalla modalità cielo
  F.setSkyMode('always_day');
  const stSameMomentDay = F.refreshNow(nightAboveMs);
  assert.deepEqual(stSameMomentDay.moon.phase, stNightAbove.moon.phase);
});

// ---------------------------------------------------------------------------
// T6: Movimento continuo Est->Ovest del Sole, scomparsa sotto orizzonte, loop 60s & pausa
// ---------------------------------------------------------------------------
await runTest('T6 — Movimento continuo Est->Ovest Sole, occlusione orizzonte, loop 60s e pausa background/PIN', async () => {
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  const A = app.ctx.window.FaroAstronomy;
  F.setVisualTheme('faro');
  F.selectCityById('it-roma');
  F.setSkyMode('follow_day');

  // Sequenza oraria Roma 21 giugno 2026: 06:00 -> 09:00 -> 13:00 -> 17:00 -> 20:30 -> 23:00
  const hours = [6, 9, 13, 17, 20.5, 23];
  const snaps = hours.map(h => {
    const hh = Math.floor(h);
    const mm = Math.round((h - hh) * 60);
    const ms = A.localDateTimeToUtcMs(2026, 6, 21, hh, mm, 0, 'Europe/Rome');
    return F.refreshNow(ms);
  });

  // Progressione monotona Est -> Ovest del Sole durante tutto il giorno (06:00 -> 20:30)
  for (let i = 1; i < 5; i++) {
    assert.ok(snaps[i].sun.x > snaps[i - 1].sun.x, `Sun X must move continuously East->West: step ${i} (${snaps[i - 1].sun.x} -> ${snaps[i].sun.x})`);
  }
  // Culminazione a mezzogiorno (13:00 più alto di 06:00 e 20:30)
  assert.ok(snaps[2].sun.elevationDeg > snaps[0].sun.elevationDeg);
  assert.ok(snaps[2].sun.elevationDeg > snaps[4].sun.elevationDeg);
  // Scomparsa sotto l'orizzonte alle 23:00 (y < 0 -> dietro L3, opacity 0)
  assert.ok(snaps[5].sun.elevationDeg < -5);
  assert.ok(snaps[5].sun.y < 0, 'Sun sits physically behind L3 below horizon at night');
  assert.equal(snaps[5].sun.opacity, 0);

  // Timer 60s attivo, poi pausa in background e blocco PIN
  let diag = F.getRuntimeDiagnostics();
  assert.equal(diag.timerRunning, true);
  assert.equal(Array.from(app.intervals.values()).filter(t => t.ms === 60000).length, 1);

  app.document.hidden = true;
  app.document.dispatchEvent('visibilitychange');
  assert.equal(F.getRuntimeDiagnostics().timerRunning, false);
  assert.equal(app.docEl.classList.contains('faro-paused'), true);

  app.document.hidden = false;
  app.document.dispatchEvent('visibilitychange');
  assert.equal(F.getRuntimeDiagnostics().timerRunning, true);
  assert.equal(app.docEl.classList.contains('faro-paused'), false);

  await app.ctx.setStoredPinAndExtra('2468', '');
  app.store.set('app_pin_configured_v1', 'set');
  app.ctx.window.lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  assert.equal(F.getRuntimeDiagnostics().timerRunning, false);
  assert.equal(app.docEl.classList.contains('faro-paused'), true);

  app.document.getElementById('pin-input-unlock').value = '2468';
  await app.ctx.submitPinUnlock();
  assert.equal(F.getRuntimeDiagnostics().timerRunning, true);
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

  const exportWithGps = app.ctx.buildSelectedExportPayload();
  const gpsJsonStr = JSON.stringify(exportWithGps);
  assert.ok(!gpsJsonStr.includes('45.12345') && !gpsJsonStr.includes('9.87654'), 'GPS coordinates MUST NEVER be exported');
  assert.equal(exportWithGps.categories.profile.faroLocationMode, 'none');
  assert.equal(exportWithGps.categories.profile.faroCity, null);

  app.ctx.window.FaroTheme.selectCityById('jp-tokyo');
  const exportWithCity = app.ctx.buildSelectedExportPayload();
  assert.equal(exportWithCity.categories.profile.visualThemeId, 'faro');
  assert.equal(exportWithCity.categories.profile.faroCity.id, 'jp-tokyo');

  const app2 = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  app2.setPendingImport(exportWithCity);
  await app2.ctx.confirmPendingImport();
  assert.equal(app2.ctx.window.FaroTheme.getSavedVisualThemeId(), 'faro');
  assert.equal(app2.ctx.window.FaroTheme.getSavedCity().id, 'jp-tokyo');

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
// T8: Parità delle 4 ambientazioni, contrasto WCAG AA & igiene animazioni GPU
// ---------------------------------------------------------------------------
await runTest('T8 — Parità delle 4 ambientazioni, contrasto WCAG AA e igiene GPU CSS', () => {
  const phases = [
    { id: 'dawn',  btnText: '#FFFFFF', orbBg: ['#A44F39', '#6E3324'], orbText: '#FFFFFF' },
    { id: 'day',   btnText: '#FFFFFF', orbBg: ['#1E6B8A', '#144960'], orbText: '#FFFFFF' },
    { id: 'dusk',  btnText: '#131B26', orbBg: ['#F7C9A4', '#F0A36E'], orbText: '#1E1629' },
    { id: 'night', btnText: '#131B26', orbBg: ['#E8C374', '#A9D0EE'], orbText: '#101A28' }
  ];

  const requiredTokens = [
    '--faro-sky-top', '--faro-sky-mid', '--faro-sky-horizon',
    '--faro-glass-blur', '--faro-glass-bg', '--faro-glass-bg-fallback',
    '--faro-glass-border', '--faro-glass-text', '--faro-glass-title',
    '--bg', '--card', '--surface-elevated', '--accent', '--accent-dark', '--text', '--muted'
  ];

  const bgSet = new Set();
  const accentSet = new Set();

  for (const ph of phases) {
    const vars = extractCssPhaseVars(faroCss, ph.id);
    for (const tk of requiredTokens) {
      assert.ok(vars[tk], `Phase "${ph.id}" missing required token ${tk}`);
    }
    assert.equal(vars['--faro-glass-blur'], '8px', `[${ph.id}] initial glass blur must be 8px`);
    bgSet.add(vars['--bg']);
    accentSet.add(vars['--accent']);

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
    assert.ok(cOrb1 >= 4.5 && cOrb2 >= 4.5, `[${ph.id}] .breath-orb contrast below WCAG AA`);
  }

  assert.equal(bgSet.size, 4, 'All 4 phases must have distinct autonomous --bg palettes');
  assert.equal(accentSet.size, 4, 'All 4 phases must have distinct autonomous --accent palettes');

  assert.ok(faroCss.includes('@media (prefers-reduced-motion: reduce)'), 'prefers-reduced-motion supported');
  assert.ok(faroCss.includes('html.faro-paused'), 'Background/lock animation pause supported');
  const keyframeBlocks = [...faroCss.matchAll(/@keyframes\s+[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/gi)].map(m => m[0]);
  assert.ok(keyframeBlocks.length >= 2, 'Expected subtle beam & lantern breathing keyframes');
  for (const kf of keyframeBlocks) {
    assert.ok(!/filter:\s*blur/i.test(kf), 'No animated GPU-heavy filter: blur() inside @keyframes');
  }
  assert.ok(!/navigator\.geolocation|requestOneShotLocation|ACCESS_COARSE_LOCATION/.test(sceneSrc), 'Phase 2B must NOT implement GPS/location permissions');
});

// ---------------------------------------------------------------------------
// T9: Schermata di Accoglienza esclusiva Il Faro (5 schermate, saluto adattivo, deep-link, unicità ID)
// ---------------------------------------------------------------------------
await runTest('T9 — Schermata di Accoglienza (5 schermate esclusive Il Faro), saluto adattivo, deep-link e unicità ID DOM', async () => {
  // 1) Verifica strutturale HTML + unicità assoluta degli ID dedica
  assert.ok(indexHtml.includes('id="home-tab-0"'), '#home-tab-0 must exist');
  assert.ok(indexHtml.includes('id="faro-welcome-112-btn"'), '112 button must exist on welcome screen');
  assert.ok(indexHtml.includes('id="faro-welcome-settings-btn"'), 'Settings icon must exist on welcome screen');
  assert.ok(indexHtml.includes('id="faro-welcome-greeting"'), 'Adaptive greeting must exist on welcome screen');
  assert.ok(indexHtml.includes('data-tab="0"'), 'Tab 0 nav button must exist');
  assert.equal((indexHtml.match(/id="lbl-dedication-text"/g) || []).length, 1, '#lbl-dedication-text MUST be unique in DOM');
  assert.equal((indexHtml.match(/id="add-dedication-box"/g) || []).length, 1, '#add-dedication-box MUST be unique in DOM');
  assert.equal((indexHtml.match(/id="input-new-dedication"/g) || []).length, 1, '#input-new-dedication MUST be unique in DOM');

  // 2) Runtime: attivando Il Faro si attiva Tab 0 Accoglienza + dedica spostata nello slot vetro
  const app = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    user_profile_v1: JSON.stringify({ name: 'Marco', bdayDay: '10', bdayMonth: '05', gender: 'm' })
  });
  await app.ctx.renderHome();
  assert.ok(app.document.getElementById('faro-welcome-greeting').textContent.includes('Marco'), 'Personalized greeting includes user name');

  app.ctx.window.FaroTheme.setVisualTheme('faro');
  assert.equal(app.docEl.getAttribute('data-faro-welcome'), 'true');
  assert.equal(app.document.getElementById('home-tab-0').classList.contains('active'), true);
  assert.equal(app.dedicationCard.parentNode, app.dedicationWelcomeSlot, 'Single dedication card moved into welcome glass slot on Tab 0');

  // Deep-link esistenti preservati: switchHomeTab(1)=Oggi, switchHomeTab(2)=Cura
  app.ctx.switchHomeTab(2, true);
  assert.equal(app.document.getElementById('home-tab-2').classList.contains('active'), true);
  assert.equal(app.docEl.getAttribute('data-faro-welcome'), null);
  assert.equal(app.dedicationCard.parentNode, app.dedicationOrigin, 'Dedication returned to origin slot when leaving Tab 0');

  // Indietro Android torna a Tab 0 in Il Faro
  assert.equal(app.ctx.window.handleAndroidBackButton(), 'handled');
  assert.equal(app.document.getElementById('home-tab-0').classList.contains('active'), true);

  // Ritorno a La Radice -> torna a Tab 1, dedica in #home-dedication-origin, 4 schermate intatte
  app.ctx.window.FaroTheme.setVisualTheme('radice');
  assert.equal(app.document.getElementById('home-tab-1').classList.contains('active'), true);
  assert.equal(app.document.getElementById('home-tab-0').classList.contains('active'), false);
  assert.equal(app.dedicationCard.parentNode, app.dedicationOrigin);

  // 3) Verifica saluto adattivo (contrasto WCAG >= 4.5:1 su tutte le 4 fasi + inversione a testo scuro su cielo molto chiaro)
  const F = app.ctx.window.FaroTheme;
  for (const ph of ['dawn', 'day', 'dusk', 'night']) {
    const tone = F.computeAdaptiveWelcomeTone(ph);
    assert.ok(tone.contrastRatio >= 4.5, `[${ph}] adaptive greeting contrast below WCAG AA: ${tone.contrastRatio}`);
  }
  const veryBrightSkyTone = F.computeAdaptiveWelcomeTone('day', '#D8EEFB', '#EEF7FD');
  assert.equal(veryBrightSkyTone.isDarkText, true, 'Very bright sky switches adaptive greeting to dark text');
  assert.ok(veryBrightSkyTone.contrastRatio >= 7.0);
});

// ---------------------------------------------------------------------------
// T10: Integrità asset WebP su disco, budget dimensioni e contrasto vetro reale
// ---------------------------------------------------------------------------
await runTest('T10 — Integrità dei 7 asset WebP fotorealistici, budget dimensioni (< 1.5 MB) e contrasto vetro', () => {
  const expectedFiles = [
    'faro-landscape-alba.webp',
    'faro-landscape-giorno.webp',
    'faro-landscape-tramonto.webp',
    'faro-landscape-notte.webp',
    'faro-milkyway.webp',
    'faro-beams.webp',
    'faro-beams-notte.webp'
  ];

  let totalBytes = 0;
  for (const fn of expectedFiles) {
    const fp = path.join(assetsDir, fn);
    assert.ok(fs.existsSync(fp), `Missing WebP asset: ${fn}`);
    const buf = fs.readFileSync(fp);
    assert.ok(buf.length > 1000, `Asset ${fn} unexpectedly tiny (${buf.length} bytes)`);
    // Verifica header RIFF....WEBP
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${fn} invalid RIFF header`);
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${fn} invalid WEBP header`);
    totalBytes += buf.length;
  }

  const maxBudgetBytes = 1.5 * 1024 * 1024;
  assert.ok(totalBytes < maxBudgetBytes, `Total WebP assets (${(totalBytes / 1024).toFixed(1)} KB) exceeded 1.5 MB budget`);

  // Verifica contrasto scheda vetro traslucida sui campioni p10/p90 fotografici misurati per le 4 fasi
  const realPhotoBounds = {
    dawn:  { p10: '#212A36', p90: '#9A8B84' },
    day:   { p10: '#495D68', p90: '#AED0DF' },
    dusk:  { p10: '#161C2B', p90: '#81655B' },
    night: { p10: '#111B27', p90: '#35495C' }
  };
  for (const [ph, bounds] of Object.entries(realPhotoBounds)) {
    const vars = extractCssPhaseVars(faroCss, ph);
    const c10 = contrastRatio(vars['--faro-glass-text'], vars['--faro-glass-bg'], bounds.p10);
    const c90 = contrastRatio(vars['--faro-glass-text'], vars['--faro-glass-bg'], bounds.p90);
    assert.ok(Math.min(c10, c90) >= 4.5, `[${ph}] glass dedication contrast on real photo bounds below WCAG AA: p10=${c10.toFixed(2)}, p90=${c90.toFixed(2)}`);
  }
});

// ---------------------------------------------------------------------------
// T11: Intervento 1 (nessun isolamento stage per mix-blend-mode: screen)
//      e Intervento 2 (barra 5 colonne compatta esclusiva Il Faro + swipe intatto)
// ---------------------------------------------------------------------------
await runTest('T11 — Zero isolamento stacking context su stage (fascio screen pulito) + fasci notte/crepuscolo + barra 5 colonne', () => {
  // 1) Verifica che .faro-landscape-stage NON crei alcun contesto di sovrapposizione isolato
  const stageBlocks = [...faroCss.matchAll(/\.faro-landscape-stage\s*\{([^}]*)\}/g)].map(m => m[1]);
  assert.ok(stageBlocks.length >= 2, 'Expected base and responsive .faro-landscape-stage CSS rules');
  for (const blk of stageBlocks) {
    assert.ok(!/\btransform\s*:/i.test(blk), '.faro-landscape-stage MUST NOT set transform (breaks mix-blend-mode: screen)');
    assert.ok(!/\bz-index\s*:/i.test(blk), '.faro-landscape-stage MUST NOT set z-index (creates isolated stacking context)');
    assert.ok(!/\bisolation\s*:\s*isolate/i.test(blk), '.faro-landscape-stage MUST NOT isolate');
    assert.ok(!/\bopacity\s*:/i.test(blk), '.faro-landscape-stage MUST NOT set opacity');
    assert.ok(!/\bfilter\s*:/i.test(blk), '.faro-landscape-stage MUST NOT set filter');
  }

  // Verifica gerarchia z-index, foschia orizzonte solo notte e cross-fade fasci caldi/notturni
  const landImgMatch = faroCss.match(/\.faro-landscape-img\s*\{([^}]*)\}/);
  assert.ok(landImgMatch && /\bz-index\s*:\s*4\b/.test(landImgMatch[1]), '.faro-landscape-img MUST have z-index: 4');
  const mistSkyMatch = faroCss.match(/\.faro-horizon-mist-sky\s*\{([^}]*)\}/);
  assert.ok(mistSkyMatch && /\bz-index\s*:\s*3\b/.test(mistSkyMatch[1]) && /\bopacity\s*:\s*0\b/.test(mistSkyMatch[1]), '.faro-horizon-mist-sky MUST sit at z-index: 3 and default to opacity: 0');
  const seamMatch = faroCss.match(/\.faro-horizon-seam\s*\{([^}]*)\}/);
  assert.ok(seamMatch && /\bz-index\s*:\s*4\b/.test(seamMatch[1]) && /\bopacity\s*:\s*0\b/.test(seamMatch[1]), '.faro-horizon-seam MUST sit at z-index: 4 and default to opacity: 0');
  const beamsMatch = faroCss.match(/\.faro-beams-wrap\s*\{([^}]*)\}/);
  assert.ok(beamsMatch && /\bz-index\s*:\s*5\b/.test(beamsMatch[1]), '.faro-beams-wrap MUST have z-index: 5');
  assert.ok(/\bmix-blend-mode\s*:\s*screen\b/.test(beamsMatch[1]), '.faro-beams-wrap MUST preserve mix-blend-mode: screen');
  assert.ok(/\.faro-beams-img-night\s*\{[^}]*opacity\s*:\s*0/.test(faroCss), '.faro-beams-img-night MUST default to opacity: 0 outside night');
  assert.ok(/html\[data-visual-theme="faro"\]\[data-sky-phase="night"\]\s+\.faro-beams-img-night\s*\{[^}]*opacity\s*:\s*1/.test(faroCss), '.faro-beams-img-night MUST activate in night');
  assert.ok(/html\[data-visual-theme="faro"\]\[data-sky-phase="night"\]\s+\.faro-beams-img-warm\s*\{[^}]*opacity\s*:\s*0/.test(faroCss), '.faro-beams-img-warm MUST cross-fade out in night');
  const lanternMatch = faroCss.match(/\.faro-path-lantern-glow\s*\{([^}]*)\}/);
  assert.ok(lanternMatch && /\bz-index\s*:\s*6\b/.test(lanternMatch[1]), '.faro-path-lantern-glow MUST have z-index: 6');
  assert.ok(/\bmix-blend-mode\s*:\s*screen\b/.test(lanternMatch[1]), '.faro-path-lantern-glow MUST preserve mix-blend-mode: screen');

  // 2) Verifica barra inferiore a 5 colonne compatta ESCLUSIVAMENTE sotto html[data-visual-theme="faro"]
  const faroBarMatch = faroCss.match(/html\[data-visual-theme="faro"\]\s+\.bottom-tab-bar\s*\{([^}]*)\}/);
  assert.ok(faroBarMatch, 'Expected Faro-scoped .bottom-tab-bar rule');
  assert.ok(/grid-template-columns\s*:\s*repeat\(\s*5\s*,/.test(faroBarMatch[1]), 'Faro bottom bar MUST use 5 equal columns');

  const faroBtnMatch = faroCss.match(/html\[data-visual-theme="faro"\]\s+\.bottom-tab-btn\s*\{([^}]*)\}/);
  assert.ok(faroBtnMatch, 'Expected Faro-scoped .bottom-tab-btn rule');
  assert.ok(/min-height\s*:\s*44px/.test(faroBtnMatch[1]), 'Faro tab button MUST keep >= 44px touch height');
  assert.ok(/min-width\s*:\s*44px/.test(faroBtnMatch[1]), 'Faro tab button MUST keep >= 44px touch width');

  assert.ok(
    /html\[data-visual-theme="faro"\]\s+\.bottom-tab-btn:not\(\.active\)\s*>\s*span:not\(\.tab-ico\)/.test(faroCss),
    'Inactive Faro tab labels MUST be visually hidden while active label stays visible'
  );
  assert.ok(
    /html\[data-visual-theme="faro"\]\s+\.app-container\s*\{[^}]*padding-bottom\s*:\s*calc\((?:5[6-9]|6[0-8])px/.test(faroCss),
    'Faro panels MUST reduce bottom padding proportionately'
  );

  // 3) Verifica che La Radice e la logica swipe esistente siano 100% intatte in index.html
  assert.ok(/grid-template-columns:\s*repeat\(4,\s*1fr\);/.test(indexHtml), 'La Radice 4-column bottom-tab-bar MUST remain untouched');
  assert.ok(indexHtml.includes('function initHomeSwipeGestures()'), 'Existing horizontal swipe logic MUST remain intact');

  // 4) Verifica navigazione completa 0..4 in Il Faro e 1..4 in La Radice + deep-link + tasto Indietro
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  app.ctx.window.FaroTheme.setVisualTheme('faro');
  for (const tabIdx of [0, 1, 2, 3, 4]) {
    app.ctx.switchHomeTab(tabIdx, true);
    assert.equal(app.document.getElementById(`home-tab-${tabIdx}`).classList.contains('active'), true, `Tab ${tabIdx} reachable in Il Faro`);
  }
  // Ritorno su La Radice -> 4 schermate intatte
  app.ctx.window.FaroTheme.setVisualTheme('radice');
  app.ctx.switchHomeTab(0, true);
  assert.equal(app.document.getElementById('home-tab-1').classList.contains('active'), true, 'La Radice stays strictly on tabs 1..4');
});

// ---------------------------------------------------------------------------
// T12: Barra di navigazione nascondibile (esclusiva Il Faro), persistenza,
//      swipe con barra nascosta, pulsante flottante 44x44 e integrità La Radice
// ---------------------------------------------------------------------------
await runTest('T12 — Barra nascondibile (default visibile, persistenza, swipe attivo, pulsante flottante 44x44, La Radice intatta)', () => {
  // 1) Markup HTML e CSS richiesti presenti e accessibili
  assert.ok(indexHtml.includes('id="faro-nav-mode-grid"'), 'Nav bar radio setting must exist in Faro settings');
  assert.ok(indexHtml.includes('id="faro-nav-recall-btn"'), 'Floating recall button must exist in #view-home');
  assert.ok(indexHtml.includes('data-no-swipe="true"'), 'Floating recall button excludes accidental swipe');

  const recallMatch = faroCss.match(/\.faro-nav-recall-btn\s*\{([^}]*)\}/);
  assert.ok(recallMatch, 'Expected .faro-nav-recall-btn CSS rule');
  assert.ok(/display\s*:\s*none\b/.test(recallMatch[1]), 'Recall button MUST be hidden by default (invisible in La Radice)');
  assert.ok(/min-width\s*:\s*44px/.test(recallMatch[1]) && /min-height\s*:\s*44px/.test(recallMatch[1]), 'Recall button MUST be >= 44x44 px');
  assert.ok(/env\(safe-area-inset-bottom/.test(recallMatch[1]), 'Recall button MUST respect Android bottom safe area');
  assert.ok(/var\(--faro-glass-bg/.test(recallMatch[1]), 'Recall button MUST adapt to the 4 atmospheres via glass tokens');
  assert.ok(/html\[data-visual-theme="faro"\]\[data-faro-nav-hidden="true"\]\s+\.bottom-tab-bar\s*\{[^}]*display\s*:\s*none\s*!important/.test(faroCss), 'Hidden state MUST hide .bottom-tab-bar completely');
  assert.ok(/html\[data-visual-theme="faro"\]\[data-faro-nav-hidden="true"\]\s+\.app-container\s*\{[^}]*padding-bottom\s*:\s*calc\(14px/.test(faroCss), 'Hidden state MUST return freed bottom space to landscape/content');
  assert.ok(/html\[data-visual-theme="faro"\]\[data-faro-nav-hidden="true"\]\s+\.faro-nav-recall-btn\s*\{[^}]*display\s*:\s*inline-flex/.test(faroCss), 'Hidden state MUST reveal floating recall button');

  // 2) Valore predefinito visibile (show)
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  const F = app.ctx.window.FaroTheme;
  assert.equal(F.getNavBarMode(), 'show', 'Default nav bar mode MUST be show');
  assert.equal(F.isNavBarHidden(), false);
  assert.equal(app.docEl.getAttribute('data-faro-nav-hidden'), null);

  // Attiva Il Faro -> barra visibile per default
  F.setVisualTheme('faro');
  assert.equal(F.isNavBarHidden(), false);
  assert.equal(app.docEl.getAttribute('data-faro-nav-hidden'), null);

  // 3) Nascondi barra -> persiste e imposta data-faro-nav-hidden="true"
  F.setNavBarMode('hide');
  assert.equal(app.store.get('faro_nav_bar_mode_v1'), 'hide', 'Hide choice MUST persist to localStorage');
  assert.equal(F.isNavBarHidden(), true);
  assert.equal(app.docEl.getAttribute('data-faro-nav-hidden'), 'true');

  // 4) Riavvio app simulato con profilo esistente -> si apre su Home Tab 0 con barra nascosta!
  const appRestart = bootFullAppWithFaro({
    app_pin_configured_v1: 'skipped',
    coach_tour_seen_v1: 'true',
    user_profile_v1: JSON.stringify({ name: 'Elena', bdayDay: '05', bdayMonth: '04', gender: 'f' }),
    visual_theme_id_v1: 'faro',
    faro_nav_bar_mode_v1: 'hide'
  });
  appRestart.document.getElementById('view-home').classList.add('active');
  const F2 = appRestart.ctx.window.FaroTheme;
  assert.equal(F2.getNavBarMode(), 'hide');
  assert.equal(F2.isNavBarHidden(), true);
  assert.equal(appRestart.docEl.getAttribute('data-faro-nav-hidden'), 'true');
  assert.equal(appRestart.document.getElementById('home-tab-0').classList.contains('active'), true);

  // 5) Swipe orizzontale continua a funzionare tra le 5 schermate con barra nascosta!
  const swipeTarget = { closest: () => null };
  function simulateSwipe(fromX, toX) {
    appRestart.document.dispatchEvent('touchstart', { touches: [{ clientX: fromX, clientY: 320 }], target: swipeTarget });
    appRestart.document.dispatchEvent('touchend', { changedTouches: [{ clientX: toX, clientY: 324 }], target: swipeTarget });
  }
  simulateSwipe(300, 120); // Tab 0 -> Tab 1
  assert.equal(appRestart.document.getElementById('home-tab-1').classList.contains('active'), true, 'Swipe left works with hidden bar (0 -> 1)');
  simulateSwipe(300, 120); // Tab 1 -> Tab 2
  assert.equal(appRestart.document.getElementById('home-tab-2').classList.contains('active'), true, 'Swipe left works with hidden bar (1 -> 2)');
  simulateSwipe(120, 300); // Tab 2 -> Tab 1
  assert.equal(appRestart.document.getElementById('home-tab-1').classList.contains('active'), true, 'Swipe right works with hidden bar (2 -> 1)');
  simulateSwipe(120, 300); // Tab 1 -> Tab 0
  assert.equal(appRestart.document.getElementById('home-tab-0').classList.contains('active'), true, 'Swipe right works with hidden bar (1 -> 0)');

  // Deep-link e tasto Indietro invariati con barra nascosta
  appRestart.ctx.switchHomeTab(2, true);
  assert.equal(appRestart.document.getElementById('home-tab-2').classList.contains('active'), true);
  assert.equal(appRestart.ctx.window.handleAndroidBackButton(), 'handled');
  assert.equal(appRestart.document.getElementById('home-tab-0').classList.contains('active'), true);

  // 6) Tocco sul pulsante flottante -> la barra ricompare immediatamente!
  F2.showNavBarFromFloatingButton();
  assert.equal(F2.getNavBarMode(), 'show', 'Floating button restores nav bar mode to show');
  assert.equal(F2.isNavBarHidden(), false);
  assert.equal(appRestart.docEl.getAttribute('data-faro-nav-hidden'), null, 'Floating button clears hidden attribute immediately');
  assert.equal(appRestart.store.get('faro_nav_bar_mode_v1'), 'show');

  // 7) Integrità completa di La Radice: anche con faro_nav_bar_mode_v1='hide', La Radice non nasconde mai la sua barra!
  F2.setNavBarMode('hide', { silent: true });
  assert.equal(appRestart.docEl.getAttribute('data-faro-nav-hidden'), 'true');
  F2.setVisualTheme('radice');
  assert.equal(appRestart.docEl.getAttribute('data-visual-theme'), 'radice');
  assert.equal(appRestart.docEl.getAttribute('data-faro-nav-hidden'), null, 'La Radice MUST NEVER hide its bottom bar');
  assert.equal(F2.isNavBarHidden(), false, 'isNavBarHidden MUST be false in La Radice');
  assert.equal(appRestart.store.get('faro_nav_bar_mode_v1'), 'hide', 'Faro nav preference preserved independently while in La Radice');
});

console.log(`\nRISULTATO FASE 2B: ${passed} PASS, ${failed} FAIL (${passed + failed} totali)`);
if (failed > 0) {
  process.exit(1);
}
