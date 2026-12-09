#!/usr/bin/env node
/**
 * Suite di test — Tema Faro: geolocalizzazione facoltativa (GPS una tantum / ogni 24 ore / città manuale).
 * Esecuzione dalla root del repository:  node tests/faro/test_faro_geolocation.mjs
 *
 * L'harness DOM (makeElement/bootFullAppWithFaro) è identico a quello di test_faro_theme.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const assets = path.join(repoRoot, 'app', 'src', 'main', 'assets');
const read = (p) => fs.readFileSync(p, 'utf8');
const indexHtml = read(path.join(assets, 'index.html'));
const astroSrc = read(path.join(assets, 'themes', 'faro', 'faro-astronomy.js'));
const citiesSrc = read(path.join(assets, 'themes', 'faro', 'faro-cities.js'));
const sceneSrc = read(path.join(assets, 'themes', 'faro', 'faro-scene.js'));
const kt = path.join(repoRoot, 'app', 'src', 'main', 'java', 'com', 'unpassoallavolta', 'app');
const manifest = read(path.join(repoRoot, 'app', 'src', 'main', 'AndroidManifest.xml'));
const mainActivity = read(path.join(kt, 'MainActivity.kt'));
const helperSrc = read(path.join(kt, 'FaroLocationHelper.kt'));
const gradleSrc = read(path.join(repoRoot, 'app', 'build.gradle.kts'));
const privacy = read(path.join(repoRoot, 'privacy-policy.html'));

const inlineScripts = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainScript = inlineScripts[inlineScripts.length - 1][1];

let passed = 0;
let failed = 0;
async function runTest(name, fn) {
  try { await fn(); passed++; console.log(`[PASS] ${name}`); }
  catch (err) { failed++; console.error(`[FAIL] ${name}`); console.error(`       ${err && err.stack ? err.stack : err}`); }
}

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

const H = 3600000;
const GPS_STORE = 'faro_gps_snapshot_v1';
const BASE = { app_pin_configured_v1: 'skipped', visual_theme_id_v1: 'faro', faro_sky_mode_v1: 'follow_day' };

function attachBridge(app) {
  const calls = [];
  const b = app.ctx.window.AndroidBridge;
  b.requestFaroLocation = (reason, last) => { calls.push({ fn: 'request', reason, last }); };
  b.cancelFaroLocation = () => { calls.push({ fn: 'cancel' }); };
  b.openFaroLocationSettings = () => { calls.push({ fn: 'openLoc' }); };
  b.openFaroAppSettings = () => { calls.push({ fn: 'openApp' }); };
  return calls;
}
const okPayload = (o = {}) => JSON.stringify({ ok: true, reason: 'manual', lat: 45.464, lon: 9.191, accuracyM: 12.5, precision: 'fine', provider: 'gps', fixTimeMs: Date.now(), ...o });
const errPayload = (error, o = {}) => JSON.stringify({ ok: false, reason: 'manual', error, permission: 'denied', locationEnabled: true, ...o });
const reqs = (calls) => calls.filter(c => c.fn === 'request');
const setLocked = (app, v) => vm.runInContext(`isAppLockedState = ${v ? 'true' : 'false'};`, app.ctx);

await runTest('G1 — Nessuna richiesta GPS finché l\'utente non sceglie una modalità GPS; GPS una tantum salva snapshot locale', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  assert.equal(reqs(calls).length, 0, 'no request at boot');
  T.maybeRefreshAutoGps24h(Date.now() + 100 * H);
  T.renderSettingsUI();
  assert.equal(reqs(calls).length, 0, 'no request from render / foreground when mode is none');
  assert.equal(T.getLocationMode(), 'none');
  assert.equal(T.resolveActiveLocation().source, 'default');

  assert.equal(T.chooseLocationMode('gps_once'), true);
  assert.equal(T.getLocationMode(), 'gps_once');
  assert.deepEqual(reqs(calls).map(c => c.reason), ['manual']);
  assert.equal(T.handleNativeLocationResult(okPayload()), true);
  const snap = JSON.parse(app.store.get(GPS_STORE));
  assert.equal(snap.lat, 45.464); assert.equal(snap.lon, 9.191);
  assert.equal(snap.precision, 'fine');
  assert.ok(snap.updatedAtMs > 0);
  const loc = T.resolveActiveLocation();
  assert.equal(loc.source, 'gps'); assert.equal(loc.lat, 45.464);
  assert.ok(typeof loc.tz === 'string' && loc.tz.length > 0);
  T.maybeRefreshAutoGps24h(Date.now() + 100 * H);
  T.onNativeAppForeground();
  T.onHostVisibilityChange(false);
  assert.equal(reqs(calls).length, 1, 'gps_once never refreshes automatically');
  T.requestGpsNow();
  assert.deepEqual(reqs(calls).map(c => c.reason), ['manual', 'manual']);
});

await runTest('G2 — GPS ogni 24 ore: solo in primo piano, solo dopo >= 24 h, mai in background/bloccata, nessun timer', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  T.chooseLocationMode('gps_auto_24h');
  assert.deepEqual(reqs(calls).map(c => c.reason), ['manual'], 'first fix after consent is explicit/manual');
  T.handleNativeLocationResult(okPayload({ precision: 'coarse', lat: 45.46, lon: 9.19 }));
  const t0 = JSON.parse(app.store.get(GPS_STORE)).updatedAtMs;
  assert.equal(JSON.parse(app.store.get(GPS_STORE)).precision, 'coarse', 'approximate location supported');

  assert.equal(T.maybeRefreshAutoGps24h(t0 + 23 * H + 59 * 60000), false);
  assert.equal(reqs(calls).length, 1, '<24h: no request');
  assert.equal(T.maybeRefreshAutoGps24h(t0 + 24 * H), true);
  assert.deepEqual(reqs(calls).map(c => c.reason), ['manual', 'auto_24h']);
  assert.equal(reqs(calls)[1].last, t0, 'native receives last fix for defence-in-depth');
  assert.equal(T.maybeRefreshAutoGps24h(t0 + 24 * H + 40000), false, 'in-flight guard');
  T.handleNativeLocationResult(okPayload({ reason: 'auto_24h' }));
  const t1 = JSON.parse(app.store.get(GPS_STORE)).updatedAtMs;

  setLocked(app, true);
  assert.equal(T.maybeRefreshAutoGps24h(t1 + 48 * H), false, 'locked');
  setLocked(app, false);
  app.document.hidden = true;
  assert.equal(T.maybeRefreshAutoGps24h(t1 + 48 * H), false, 'background/hidden');
  app.document.hidden = false;
  app.store.set('faro_sky_mode_v1', 'always_night');
  assert.equal(T.maybeRefreshAutoGps24h(t1 + 48 * H), false, 'sky mode not follow_day');
  app.store.set('faro_sky_mode_v1', 'follow_day');
  app.store.set('visual_theme_id_v1', 'radice');
  assert.equal(T.maybeRefreshAutoGps24h(t1 + 48 * H), false, 'La Radice active');
  app.store.set('visual_theme_id_v1', 'faro');
  assert.equal(reqs(calls).length, 2);
  assert.ok(!/setInterval\([^)]*(requestFaroLocation|requestGps|maybeRefreshAutoGps24h)/.test(sceneSrc), 'no polling timer for GPS');

  // snapshot invecchiato di 30 h rispetto all'ora reale -> dovuto; dopo un errore scatta il backoff
  const old30 = { ...JSON.parse(app.store.get(GPS_STORE)), updatedAtMs: Date.now() - 30 * H };
  app.store.set(GPS_STORE, JSON.stringify(old30));
  assert.equal(T.maybeRefreshAutoGps24h(Date.now() + 60000), true);
  T.handleNativeLocationResult(errPayload('timeout', { reason: 'auto_24h' }));
  assert.equal(T.maybeRefreshAutoGps24h(Date.now() + 2 * 60000), false, 'backoff after failure');
  assert.equal(T.maybeRefreshAutoGps24h(Date.now() + 11 * 60000), true, 'retry allowed after backoff');
});

await runTest('G3 — Città manuale: nessun permesso, cancella dati GPS, offline, resta fino a cambio esplicito', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  T.chooseLocationMode('gps_once');
  T.handleNativeLocationResult(okPayload());
  assert.ok(app.store.has(GPS_STORE));
  T.chooseLocationMode('city');
  assert.ok(!app.store.has(GPS_STORE), 'switching to city deletes GPS coordinates');
  assert.equal(T.getLocationMode(), 'none', 'no city yet');
  T.selectCityById('jp-tokyo');
  assert.equal(T.getLocationMode(), 'city');
  assert.equal(T.resolveActiveLocation().source, 'city');
  assert.equal(reqs(calls).length, 1, 'city never triggers GPS');
  T.maybeRefreshAutoGps24h(Date.now() + 100 * H);
  T.onHostUnlocked();
  assert.equal(reqs(calls).length, 1);
  assert.equal(JSON.parse(app.store.get('faro_city_v1')).id, 'jp-tokyo');
  T.chooseLocationMode('gps_auto_24h');
  T.handleNativeLocationResult(okPayload());
  assert.ok(app.store.has(GPS_STORE));
  assert.equal(T.resolveActiveLocation().source, 'gps');
  T.selectCityById('it-roma');
  assert.ok(!app.store.has(GPS_STORE));
  assert.equal(T.getLocationMode(), 'city');
});

await runTest('G4 — Errori: ultima posizione valida preservata e stato chiaro; payload invalidi ignorati', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  T.chooseLocationMode('gps_once');
  T.handleNativeLocationResult(okPayload());
  const before = app.store.get(GPS_STORE);
  for (const e of ['permission_denied', 'permission_permanently_denied', 'gps_disabled', 'timeout', 'provider_unavailable', 'app_locked', 'cancelled', 'error', 'weird_code']) {
    assert.equal(T.handleNativeLocationResult(errPayload(e)), false);
    assert.equal(app.store.get(GPS_STORE), before, `snapshot preserved after ${e}`);
    assert.equal(T.resolveActiveLocation().source, 'gps');
  }
  T.handleNativeLocationResult(errPayload('gps_disabled'));
  const st = app.document.getElementById('faro-loc-status').textContent;
  assert.ok(/disattivat/.test(st), 'status explains location services are off: ' + st);
  assert.equal(app.document.getElementById('btn-faro-loc-settings').style.display, 'inline-block');
  T.handleNativeLocationResult(errPayload('permission_permanently_denied'));
  assert.equal(app.document.getElementById('btn-faro-loc-app-settings').style.display, 'inline-block');
  T.openLocationSettings(); T.openAppPermissionSettings();
  assert.ok(calls.some(c => c.fn === 'openLoc') && calls.some(c => c.fn === 'openApp'));
  for (const bad of ['not json', '[]', 'null', JSON.stringify({ ok: true, lat: 999, lon: 1 }), JSON.stringify({ ok: true, lat: 'x', lon: 1 }), JSON.stringify({ ok: true, lat: 0, lon: 0 })]) {
    T.handleNativeLocationResult(bad);
    assert.equal(app.store.get(GPS_STORE), before, 'invalid payload ignored: ' + bad);
  }
  const app2 = bootFullAppWithFaro({ ...BASE });
  attachBridge(app2);
  const T2 = app2.ctx.window.FaroTheme;
  T2.chooseLocationMode('gps_once');
  T2.handleNativeLocationResult(errPayload('permission_denied'));
  assert.equal(T2.resolveActiveLocation().source, 'default');
  T2.chooseLocationMode('city');
  T2.handleNativeLocationResult(okPayload());
  assert.ok(!app2.store.has(GPS_STORE), 'late result after leaving GPS mode is discarded');
  const app3 = bootFullAppWithFaro({ ...BASE });
  const T3 = app3.ctx.window.FaroTheme;
  T3.chooseLocationMode('gps_once');
  assert.ok(/non disponibile/i.test(app3.document.getElementById('faro-loc-status').textContent));
});

await runTest('G5 — Revoca consenso: cancella subito le coordinate, annulla il rilevamento nativo, torna a none', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  T.chooseLocationMode('gps_auto_24h');
  T.handleNativeLocationResult(okPayload());
  assert.ok(app.store.has(GPS_STORE));
  const n = calls.filter(c => c.fn === 'cancel').length;
  T.revokeGpsConsent();
  assert.ok(!app.store.has(GPS_STORE));
  assert.ok(calls.filter(c => c.fn === 'cancel').length > n);
  assert.equal(T.getLocationMode(), 'none');
  assert.equal(T.resolveActiveLocation().source, 'default');
  T.handleNativeLocationResult(okPayload());
  assert.ok(!app.store.has(GPS_STORE), 'in-flight result after revoke is dropped');
  const c2 = reqs(calls).length;
  T.maybeRefreshAutoGps24h(Date.now() + 100 * H);
  assert.equal(reqs(calls).length, c2, 'no auto request after revoke');
});

await runTest('G6 — BACKUP: le coordinate GPS non entrano mai nell\'export; il backup non può attivare il GPS', async () => {
  const app = bootFullAppWithFaro({ ...BASE });
  attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  for (const mode of ['gps_once', 'gps_auto_24h']) {
    T.chooseLocationMode(mode);
    T.handleNativeLocationResult(okPayload({ lat: 41.12345, lon: 8.54321 }));
    const exp = app.ctx.buildSelectedExportPayload();
    const json = JSON.stringify(exp);
    assert.ok(!json.includes('41.123') && !json.includes('8.543'), 'no coordinates in export');
    assert.ok(!json.includes('faro_gps_snapshot') && !/gps_once|gps_auto_24h/.test(json), 'no GPS mode/keys in export');
    assert.equal(exp.categories.profile.faroLocationMode, 'none');
    assert.equal(exp.categories.profile.faroCity, null);
    assert.ok(!('faroGps' in exp.categories.profile));
  }
  const app2 = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  attachBridge(app2);
  app2.setPendingImport({ schemaVersion: 2, categories: { profile: { visualThemeId: 'faro', faroSkyMode: 'follow_day',
    faroLocationMode: 'gps_auto_24h', faroGps: { lat: 10.5, lon: 20.5 }, faro_gps_snapshot_v1: { lat: 10.5, lon: 20.5, updatedAtMs: 1 },
    userProfile: { name: 'Giulia', bdayDay: '14', bdayMonth: '07', gender: 'f' }, language: 'it' } } });
  await app2.ctx.confirmPendingImport();
  assert.ok(!app2.store.has(GPS_STORE), 'import never writes GPS snapshot');
  assert.ok(!['gps_once', 'gps_auto_24h'].includes(app2.ctx.window.FaroTheme.getLocationMode()), 'import never enables GPS');
  const app3 = bootFullAppWithFaro({ ...BASE });
  attachBridge(app3);
  app3.ctx.window.FaroTheme.chooseLocationMode('gps_once');
  app3.ctx.window.FaroTheme.handleNativeLocationResult(okPayload());
  app3.ctx.window.FaroTheme.selectCityById('jp-tokyo');
  const withCity = app3.ctx.buildSelectedExportPayload();
  const app4 = bootFullAppWithFaro({ ...BASE });
  attachBridge(app4);
  app4.ctx.window.FaroTheme.chooseLocationMode('gps_once');
  app4.ctx.window.FaroTheme.handleNativeLocationResult(okPayload());
  app4.setPendingImport(withCity);
  await app4.ctx.confirmPendingImport();
  assert.ok(!app4.store.has(GPS_STORE));
  assert.equal(app4.ctx.window.FaroTheme.getLocationMode(), 'city');
  const fnSrc = sceneSrc.slice(sceneSrc.indexOf('function getBackupExportFields'), sceneSrc.indexOf('function applyBackupImportFields'));
  assert.ok(!/GPS_KEY|gps/i.test(fnSrc), 'export fields source does not touch GPS');
  assert.ok(!indexHtml.includes('faro_gps_snapshot'), 'index.html never touches the GPS key');
});

await runTest('G7 — PIN / blocco: richiesta rifiutata da bloccata, rilevamento in corso annullato al blocco', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  const calls = attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  setLocked(app, true);
  assert.equal(T.chooseLocationMode('gps_once'), false);
  assert.equal(T.requestGpsNow(), false);
  assert.equal(reqs(calls).length, 0);
  assert.equal(T.getLocationMode(), 'none', 'GPS mode not enabled while locked');
  setLocked(app, false);
  T.chooseLocationMode('gps_once');
  const n = calls.filter(c => c.fn === 'cancel').length;
  T.onHostLocked();
  assert.ok(calls.filter(c => c.fn === 'cancel').length > n, 'lock cancels in-flight native fix');
});

await runTest('G8 — UI: tre modalità, etichette IT/EN, nessuna coordinata mostrata, riquadro solo Il Faro', () => {
  const app = bootFullAppWithFaro({ ...BASE });
  attachBridge(app);
  const T = app.ctx.window.FaroTheme;
  for (const m of ['gps_once', 'gps_auto_24h', 'city']) {
    assert.ok(indexHtml.includes(`data-locmode="${m}"`), `button for ${m}`);
  }
  const box = indexHtml.slice(indexHtml.indexOf('id="settings-faro-box"'), indexHtml.indexOf('id="faro-nav-pref-box"'));
  assert.ok(box.includes('id="faro-location-box"'), 'location UI inside settings-faro-box (Faro only)');
  T.chooseLocationMode('gps_once');
  T.handleNativeLocationResult(okPayload({ lat: 41.12345, lon: 8.54321 }));
  const st = app.document.getElementById('faro-loc-status').textContent;
  assert.ok(/aggiornata il/.test(st) && /precisa/.test(st), st);
  assert.ok(!st.includes('41.12') && !st.includes('8.54'), 'UI never prints coordinates');
  const ids = [...indexHtml.matchAll(/id="(faro-loc[^"]*|btn-faro-loc[^"]*|faro-location-box|lbl-faro-loc-title)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'unique DOM ids');
  assert.ok(sceneSrc.includes('GPS location (precise)') && sceneSrc.includes('Revoke consent and delete coordinates'), 'EN strings present');
  assert.ok(sceneSrc.includes('Revoca consenso e cancella coordinate'), 'IT strings present');
  assert.ok(/\.faro-loc-grid/.test(read(path.join(assets, 'themes', 'faro', 'faro-theme.css'))));
});

await runTest('G9 — Sicurezza statica: permessi foreground soli, niente background/WorkManager/Play Services/WebView geolocation', () => {
  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(m => m[1]);
  assert.ok(perms.includes('android.permission.ACCESS_COARSE_LOCATION'));
  assert.ok(perms.includes('android.permission.ACCESS_FINE_LOCATION'));
  assert.ok(!perms.some(p => /BACKGROUND_LOCATION|FOREGROUND_SERVICE/.test(p)), 'no background location / foreground service');
  assert.ok(!/<service/.test(manifest), 'no service declared');
  assert.ok(!/androidx\.work|play-services|gms/i.test(gradleSrc), 'no WorkManager / Play Services dependency');
  assert.ok(!/androidx\.work|com\.google\.android\.gms/.test(mainActivity + helperSrc), 'no WorkManager/GMS imports');
  assert.ok(/setGeolocationEnabled\(false\)/.test(mainActivity), 'WebView geolocation explicitly disabled');
  assert.ok(!/onGeolocationPermissionsShowPrompt/.test(mainActivity), 'no WebView geolocation prompt');
  assert.ok(!/requestLocationUpdates/.test(helperSrc + mainActivity), 'no continuous updates');
  assert.ok(/getCurrentLocation/.test(helperSrc) && /requestSingleUpdate/.test(helperSrc), 'one-shot APIs only');
  assert.ok(!/navigator\.geolocation/.test(sceneSrc + indexHtml), 'JS never uses navigator.geolocation');
  assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon/.test(sceneSrc), 'scene never uses network');
});

await runTest('G10 — Integrazione Kotlin: permesso = flusso interno temporaneo, PIN rispettato, annullamento su onStop', () => {
  const launcher = mainActivity.slice(mainActivity.indexOf('faroLocationPermissionLauncher = registerForActivityResult'), mainActivity.indexOf('ringtonePickerLauncher'));
  assert.ok(/clearTransientInternalFlow\(\)/.test(launcher), 'launcher result clears transient flow');
  assert.ok(/isFaroLocationBlockedByLock\(\)/.test(launcher), 'result re-checks lock');
  assert.ok(/RequestMultiplePermissions/.test(launcher));
  const req = mainActivity.slice(mainActivity.indexOf('FaroLocationAction.REQUEST_PERMISSION ->'), mainActivity.indexOf('FaroLocationAction.REJECT ->'));
  assert.ok(/markTransientInternalFlow\(hasCallback = true\)/.test(req), 'permission prompt is a transient internal flow with callback');
  assert.ok(req.indexOf('markTransientInternalFlow') < req.indexOf('faroLocationPermissionLauncher.launch'), 'flag set before launching');
  const onStop = mainActivity.slice(mainActivity.indexOf('override fun onStop()'), mainActivity.indexOf('override fun onWindowFocusChanged'));
  assert.ok(/cancelFaroLocationFixInternal\(\)/.test(onStop), 'onStop cancels fix');
  assert.ok(/fun handleScreenTurnedOff\(\)[\s\S]{0,260}cancelFaroLocationFixInternal\(\)/.test(mainActivity), 'screen-off cancels fix');
  assert.ok(/!decision\.shouldLock && !isFaroLocationBlockedByLock\(\)[\s\S]{0,200}pushAppForegroundToJs\(\)/.test(mainActivity), 'foreground push only when unlocked');
  assert.ok(/isFaroLocationBlockedByLock\(\): Boolean \{\s*return appLockConfig\.pinConfigured && \(lockPending \|\| !isSessionUnlocked\)/.test(mainActivity));
  assert.ok(/Success -> \{[\s\S]{0,200}isFaroLocationBlockedByLock\(\)/.test(mainActivity), 'coordinates discarded if locked on arrival');
  assert.ok(!/putString\([^)]*(lat|lon)/i.test(mainActivity), 'native side never persists coordinates');
  for (const m of ['getFaroLocationState', 'requestFaroLocation', 'cancelFaroLocation', 'openFaroLocationSettings', 'openFaroAppSettings']) {
    assert.ok(new RegExp(`@JavascriptInterface\\s+fun ${m}\\(`).test(mainActivity), `bridge method ${m}`);
  }
});

await runTest('G11 — Informativa privacy IT + EN aggiornata (nessun background, nessun backup, revoca)', () => {
  assert.ok(/Posizione \(facoltativa, solo temi/.test(privacy));
  assert.ok(/nessuna posizione viene rilevata in background/i.test(privacy));
  assert.ok(/non sono incluse nei backup/i.test(privacy));
  assert.ok(/Revoca consenso e cancella coordinate/.test(privacy));
  assert.ok(/Optional location \(Il Faro &amp; Le Stagioni themes only\)/.test(privacy));
  assert.ok(/no background location/i.test(privacy));
  assert.ok(/never included in backups or exports/i.test(privacy));
  assert.ok(/revoke consent and delete coordinates/i.test(privacy));
  assert.ok(/<html lang="it">/.test(privacy) && /<\/html>/.test(privacy));
});

await runTest('G12 — Integrità index.html (script chiusi, funzioni chiave) e La Radice invariata', () => {
  assert.ok(indexHtml.trimEnd().endsWith('</html>'));
  assert.equal((indexHtml.match(/<script\b/g) || []).length, (indexHtml.match(/<\/script>/g) || []).length);
  for (const fn of ['buildSelectedExportPayload', 'confirmPendingImport', 'initPinProtection', 'isAppCurrentlyLocked', 'syncNativeDailyReminders', 'switchHomeTab']) {
    assert.ok(indexHtml.includes(`function ${fn}`), `function ${fn} present`);
  }
  new vm.Script(mainScript, { filename: 'index-main-script' });
  const app = bootFullAppWithFaro({ app_pin_configured_v1: 'skipped' });
  assert.equal(app.ctx.window.FaroTheme.getEffectiveVisualThemeId(), 'radice');
  assert.equal(app.ctx.window.FaroTheme.getLocationMode(), 'none');
  assert.ok(!app.store.has(GPS_STORE));
});

console.log(`\nGeolocation tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
