#!/usr/bin/env node
'use strict';

/**
 * Reproducible zero-dependency verification suite for Un Passo Alla Volta v2.26.
 * Runs 27 real automated tests (11 regression + 7 SEC-A10 + 9 SEC-A11) using only
 * Node.js built-in modules (node:fs, node:path, node:vm, node:assert, node:crypto).
 *
 * Usage:
 *   node scripts/test/verify_2_26.js
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert');
const { webcrypto } = require('node:crypto');

const REPO = path.resolve(__dirname, '..', '..');
const htmlPath = path.join(REPO, 'app/src/main/assets/index.html');
const mainKtPath = path.join(REPO, 'app/src/main/java/com/unpassoallavolta/app/MainActivity.kt');
const manifestPath = path.join(REPO, 'app/src/main/AndroidManifest.xml');
const buildGradlePath = path.join(REPO, 'app/build.gradle.kts');
const medDebugLogPath = path.join(REPO, 'app/src/main/java/com/unpassoallavolta/app/MedDebugLog.kt');
const privacyPath = path.join(REPO, 'privacy-policy.html');

const html = fs.readFileSync(htmlPath, 'utf8');
const mainKt = fs.readFileSync(mainKtPath, 'utf8');
const manifest = fs.readFileSync(manifestPath, 'utf8');
const buildGradle = fs.readFileSync(buildGradlePath, 'utf8');
const medDebugLog = fs.readFileSync(medDebugLogPath, 'utf8');
const privacyHtml = fs.readFileSync(privacyPath, 'utf8');

const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
assert(scriptMatches.length >= 1, 'No <script> block found in index.html');
const mainScript = scriptMatches.map(m => m[1]).join('\n');

/**
 * Faithful in-memory IndexedDB mock with async microtask delivery,
 * databases() enumeration, getAllKeys(), openCursor(), deleteDatabase() tracking,
 * and configurable QuotaExceededError fault injection.
 */
function createMockIndexedDB(initialDbs = {}, options = {}) {
  const dbs = new Map();
  const deletedDatabases = [];
  const state = {
    failPutWithQuotaForKeys: new Set(options.failPutWithQuotaForKeys || []),
    hideDatabasesApi: Boolean(options.hideDatabasesApi),
  };

  for (const [dbName, storesObj] of Object.entries(initialDbs)) {
    const storeMap = new Map();
    for (const [storeName, entriesObj] of Object.entries(storesObj)) {
      const kv = new Map(Object.entries(entriesObj));
      storeMap.set(storeName, kv);
    }
    dbs.set(dbName, { version: 1, stores: storeMap });
  }

  function makeDbHandle(dbName) {
    const record = dbs.get(dbName);
    return {
      name: dbName,
      version: record.version,
      objectStoreNames: {
        contains: name => record.stores.has(name),
      },
      createObjectStore: name => {
        if (!record.stores.has(name)) {
          record.stores.set(name, new Map());
        }
        return {};
      },
      close: () => {},
      transaction: (storeName, mode = 'readonly') => {
        if (!record.stores.has(storeName)) {
          throw new Error(`Object store not found: ${storeName}`);
        }
        const kv = record.stores.get(storeName);
        let pendingOps = 0;
        let failed = false;
        let finished = false;
        const tx = {
          mode,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            get: key => {
              const req = { result: undefined, error: null, onsuccess: null, onerror: null };
              pendingOps++;
              queueMicrotask(() => {
                if (failed) return;
                req.result = kv.has(key) ? kv.get(key) : undefined;
                if (req.onsuccess) req.onsuccess({ target: req });
                maybeComplete();
              });
              return req;
            },
            put: (val, key) => {
              const req = { result: key, error: null, onsuccess: null, onerror: null };
              pendingOps++;
              queueMicrotask(() => {
                if (failed) return;
                if (mode !== 'readwrite') {
                  failTx(new Error('ReadOnlyError'), req);
                  return;
                }
                if (dbName === 'UnPassoAllaVoltaMediaDB' && state.failPutWithQuotaForKeys.has(String(key))) {
                  const qErr = new Error('Storage quota exceeded');
                  qErr.name = 'QuotaExceededError';
                  failTx(qErr, req);
                  return;
                }
                kv.set(key, val);
                if (req.onsuccess) req.onsuccess({ target: req });
                maybeComplete();
              });
              return req;
            },
            delete: key => {
              const req = { result: undefined, error: null, onsuccess: null, onerror: null };
              pendingOps++;
              queueMicrotask(() => {
                if (failed) return;
                if (mode !== 'readwrite') {
                  failTx(new Error('ReadOnlyError'), req);
                  return;
                }
                kv.delete(key);
                if (req.onsuccess) req.onsuccess({ target: req });
                maybeComplete();
              });
              return req;
            },
            getAllKeys: () => {
              const req = { result: [], error: null, onsuccess: null, onerror: null };
              pendingOps++;
              queueMicrotask(() => {
                if (failed) return;
                req.result = Array.from(kv.keys());
                if (req.onsuccess) req.onsuccess({ target: req });
                maybeComplete();
              });
              return req;
            },
            openCursor: () => {
              const req = { result: null, error: null, onsuccess: null, onerror: null };
              const entries = Array.from(kv.entries());
              let idx = 0;
              pendingOps++;
              function step() {
                if (failed) return;
                if (idx < entries.length) {
                  const [k, v] = entries[idx++];
                  req.result = {
                    key: k,
                    value: v,
                    continue: () => queueMicrotask(step),
                  };
                  if (req.onsuccess) req.onsuccess({ target: req });
                } else {
                  req.result = null;
                  if (req.onsuccess) req.onsuccess({ target: req });
                  maybeComplete();
                }
              }
              queueMicrotask(step);
              return req;
            },
          }),
        };

        function failTx(err, req) {
          failed = true;
          finished = true;
          tx.error = err;
          if (req) {
            req.error = err;
            if (req.onerror) req.onerror({ target: req });
          }
          if (tx.onerror) tx.onerror({ target: tx });
        }

        function maybeComplete() {
          pendingOps--;
          if (pendingOps === 0 && !failed && !finished) {
            finished = true;
            queueMicrotask(() => {
              if (!failed && tx.oncomplete) tx.oncomplete({ target: tx });
            });
          }
        }
        return tx;
      },
    };
  }

  const api = {
    open: (dbName, version = 1) => {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        const existed = dbs.has(dbName);
        if (!existed) {
          dbs.set(dbName, { version, stores: new Map() });
        }
        const handle = makeDbHandle(dbName);
        req.result = handle;
        if (!existed && req.onupgradeneeded) {
          req.onupgradeneeded({ target: req, oldVersion: 0, newVersion: version });
        }
        if (req.onsuccess) {
          req.onsuccess({ target: req });
        }
      });
      return req;
    },
    deleteDatabase: dbName => {
      deletedDatabases.push(dbName);
      const req = { result: undefined, error: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        dbs.delete(dbName);
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };

  if (!state.hideDatabasesApi) {
    api.databases = async () => Array.from(dbs.entries()).map(([name, rec]) => ({ name, version: rec.version }));
  }

  return { api, dbs, deletedDatabases, state };
}

function createSandbox({ bridgeOverrides = {}, initialStorage = {}, initialDbs = {}, idbOptions = {} } = {}) {
  const storage = new Map(Object.entries(initialStorage).map(([k, v]) => [String(k), String(v)]));
  const storageBase = {
    getItem: k => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: k => { storage.delete(String(k)); },
    clear: () => storage.clear(),
    get length() { return storage.size; },
    key: i => Array.from(storage.keys())[i] ?? null,
  };
  const localStorage = new Proxy(storageBase, {
    ownKeys: () => Array.from(storage.keys()),
    getOwnPropertyDescriptor: (_, k) =>
      storage.has(String(k)) ? { enumerable: true, configurable: true, value: storage.get(String(k)) } : undefined,
    get: (target, prop) => (prop in target ? target[prop] : storage.get(String(prop))),
  });

  const elements = new Map();
  function makeEl(id, tag = 'div') {
    const attrs = new Map();
    const classSet = new Set();
    const styleProps = new Map();
    const styleObj = {
      setProperty: (k, v) => styleProps.set(k, String(v)),
      removeProperty: k => styleProps.delete(k),
      getPropertyValue: k => styleProps.get(k) || '',
    };
    const el = {
      id,
      tagName: tag.toUpperCase(),
      style: styleObj,
      textContent: '',
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      inert: false,
      dataset: {},
      children: [],
      classList: {
        add: (...cs) => cs.forEach(c => classSet.add(c)),
        remove: (...cs) => cs.forEach(c => classSet.delete(c)),
        toggle: (c, force) => (force === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : (force ? classSet.add(c) : classSet.delete(c))),
        contains: c => classSet.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      appendChild: c => { el.children.push(c); return c; },
      replaceChildren: (...cs) => { el.children = cs; },
      insertAdjacentHTML: () => {},
      remove: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      contains: () => false,
      focus: () => {},
      blur: () => {},
      click: () => {},
      pause: () => {},
      play: () => Promise.resolve(),
      load: () => {},
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 320, height: 40 }),
    };
    return el;
  }

  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    if (!elements.has(id)) {
      const el = makeEl(id);
      if (id === 'med-debug-log-box') el.style.display = 'none';
      elements.set(id, el);
    }
  }
  const appContainer = makeEl('app-container', 'div');
  appContainer.classList.add('app-container');
  elements.set('__app_container__', appContainer);

  const docEl = makeEl('html', 'html');
  const bodyEl = makeEl('body', 'body');
  const document = {
    documentElement: docEl,
    body: bodyEl,
    head: makeEl('head', 'head'),
    activeElement: null,
    getElementById: id => elements.get(id) || null,
    querySelector: sel => (sel === '.app-container' ? appContainer : null),
    querySelectorAll: () => [],
    createElement: tag => makeEl('', tag),
    createTextNode: txt => ({ nodeType: 3, textContent: String(txt) }),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
  };

  const bridgeCalls = [];
  const defaultBridge = {
    isNativeApp: () => true,
    isDebugBuild: () => false,
    logMedicineDebugEvent: msg => bridgeCalls.push(['logMedicineDebugEvent', msg]),
    getMedicineDebugLog: () => { bridgeCalls.push(['getMedicineDebugLog']); return ''; },
    copyMedicineDebugLog: () => { bridgeCalls.push(['copyMedicineDebugLog']); return false; },
    clearMedicineDebugLog: () => { bridgeCalls.push(['clearMedicineDebugLog']); },
    syncMedicineTherapiesV2: (t, s) => bridgeCalls.push(['syncMedicineTherapiesV2', t, s]),
    syncMedicineSchedule: (c, s) => bridgeCalls.push(['syncMedicineSchedule', c, s]),
    recordManualMedicineResponseV2: (d, m, i, st) => bridgeCalls.push(['recordManualMedicineResponseV2', d, m, i, st]),
    getPendingMedicineConfirmations: () => '[]',
    acknowledgeMedicineConfirmations: ids => bridgeCalls.push(['acknowledgeMedicineConfirmations', ids]),
    getMedicinePermissionStatus: () => JSON.stringify({ notificationsGranted: true, exactAlarmsGranted: true, sdkInt: 35 }),
    getMorningAlarmPermissionStatus: () => JSON.stringify({ notificationsGranted: true, exactAlarmsGranted: true, fullScreenGranted: true, alarmNotificationUsable: true, sdkInt: 35 }),
    getSystemNightMode: () => false,
    setAppearanceMode: m => bridgeCalls.push(['setAppearanceMode', m]),
    setSystemBarAppearance: (bg, dark) => bridgeCalls.push(['setSystemBarAppearance', bg, dark]),
    setPrivacyScreenSecure: en => bridgeCalls.push(['setPrivacyScreenSecure', en]),
    syncAutoLockConfig: (p, t, s) => bridgeCalls.push(['syncAutoLockConfig', p, t, s]),
    notifyLockOverlayReady: () => bridgeCalls.push(['notifyLockOverlayReady']),
    notifyAppLocked: () => bridgeCalls.push(['notifyAppLocked']),
    notifyAppUnlocked: () => bridgeCalls.push(['notifyAppUnlocked']),
    isBiometricAvailable: () => true,
    authenticateBiometric: () => bridgeCalls.push(['authenticateBiometric']),
    saveFile: (name, content, mime) => { bridgeCalls.push(['saveFile', name, content, mime]); return true; },
    ...bridgeOverrides,
  };

  const mockIdb = createMockIndexedDB(initialDbs, idbOptions);

  const windowObj = {
    localStorage,
    document,
    indexedDB: mockIdb.api,
    Blob,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    getComputedStyle: el => ({ getPropertyValue: k => (el && el.style && el.style.getPropertyValue ? el.style.getPropertyValue(k) : '') || '' }),
    AndroidBridge: bridgeOverrides === null ? undefined : defaultBridge,
    navigator: { userAgent: 'Android', language: 'it-IT', clipboard: { writeText: async () => {} } },
    location: { href: 'https://appassets.androidplatform.net/assets/index.html', protocol: 'https:' },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: cb => { if (typeof cb === 'function') cb(); return 1; },
    crypto: webcrypto,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    alert: () => {},
    confirm: () => true,
    scrollTo: () => {},
    innerWidth: 390,
    innerHeight: 844,
    console,
  };
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;

  const ctx = vm.createContext(windowObj);
  vm.runInContext(mainScript, ctx, { filename: 'index.html' });
  return { ctx, storage, elements, appContainer, bridgeCalls, docEl, mockIdb };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// PART 1: REGRESSIONE 2.25, ANDROIDBRIDGE, MANIFEST, DIAGNOSTICA RELEASE (11)
// ============================================================================

test('REG-01: Valid JavaScript syntax in index.html', () => {
  new vm.Script(mainScript, { filename: 'index.html' });
});

test('REG-02: Multi-medicine v2 supports up to 6 independent medicines & 6 doses/day', () => {
  const { ctx } = createSandbox();
  assert.strictEqual(vm.runInContext('MAX_ACTIVE_MEDICINES_V2', ctx), 6);
  assert.strictEqual(vm.runInContext('MAX_DOSES_PER_MED_V2', ctx), 6);

  const res = JSON.parse(vm.runInContext(`
    const meds = [];
    for (let i = 1; i <= 7; i++) {
      meds.push({
        id: 'med_' + i, name: 'Farmaco ' + i, status: 'active',
        recurrence: i % 2 === 0 ? 'alternate' : 'weekdays',
        weekdays: i === 1 ? [1, 3, 5] : [0, 1, 2, 3, 4, 5, 6],
        doseTimes: ['08:00', '12:00', '16:00', '20:00', '22:00', '23:00', '23:30'],
        remindersEnabled: true, prescribedConfirmed: true
      });
    }
    const norm = sanitizeMedicineTherapiesV2({ version: 2, enabled: true, medicines: meds });
    const active = norm.medicines.filter(m => m.status === 'active');
    const paused = norm.medicines.filter(m => m.status === 'paused');
    JSON.stringify({
      activeCount: active.length,
      pausedCount: paused.length,
      slots: active.map(m => m.slotIndex).sort((a,b) => a-b),
      firstMedDoseCount: active[0].doseTimes.length,
      firstMedWeekdays: active[0].weekdays,
      secondMedRecurrence: active[1].recurrence
    });
  `, ctx));

  assert.strictEqual(res.activeCount, 6);
  assert.strictEqual(res.pausedCount, 1);
  assert.deepStrictEqual(res.slots, [0, 1, 2, 3, 4, 5]);
  assert.strictEqual(res.firstMedDoseCount, 6);
  assert.deepStrictEqual(res.firstMedWeekdays, [1, 3, 5]);
  assert.strictEqual(res.secondMedRecurrence, 'alternate');
});

test('REG-03: Therapy pause/resume, dose recording & prescribedConfirmed safe default false', () => {
  const { ctx } = createSandbox();
  const res = JSON.parse(vm.runInContext(`
    const defNorm = sanitizeMedicineTherapyItemV2({ id: 'm1', name: 'Test', status: 'active' }, '2026-12-02', 'm1', true);
    saveMedicineTherapiesV2({
      version: 2, enabled: true,
      medicines: [{
        id: 'm1', name: 'Cardio', status: 'active', slotIndex: 0,
        recurrence: 'weekdays', weekdays: [0,1,2,3,4,5,6],
        doseTimes: ['08:00', '20:00'], remindersEnabled: true, prescribedConfirmed: true
      }]
    });
    applyMedicineDoseResponseV2ToDay('2026-12-02', 'm1', 0, 'yes', { skipNativeNotify: true });
    applyMedicineDoseResponseV2ToDay('2026-12-02', 'm1', 1, 'no', { skipNativeNotify: true });
    const savedDay = getDayData('2026-12-02');
    pauseMedicineTherapyV2('m1');
    const afterPause = getMedicineTherapiesV2().medicines.find(m => m.id === 'm1');
    resumeMedicineTherapyV2('m1', { prescribedConfirmed: true });
    const afterResume = getMedicineTherapiesV2().medicines.find(m => m.id === 'm1');
    JSON.stringify({
      defaultPrescribed: defNorm.prescribedConfirmed,
      dayDose0: savedDay.medicine_entries_v2.m1.doses['0'],
      dayDose1: savedDay.medicine_entries_v2.m1.doses['1'],
      statusPaused: afterPause.status,
      slotPaused: afterPause.slotIndex,
      statusResumed: afterResume.status,
      slotResumed: afterResume.slotIndex,
      prescribedResumed: afterResume.prescribedConfirmed
    });
  `, ctx));

  assert.strictEqual(res.defaultPrescribed, false);
  assert.strictEqual(res.dayDose0, 'yes');
  assert.strictEqual(res.dayDose1, 'no');
  assert.strictEqual(res.statusPaused, 'paused');
  assert.strictEqual(res.slotPaused, -1);
  assert.strictEqual(res.statusResumed, 'active');
  assert.strictEqual(res.slotResumed, 0);
  assert.strictEqual(res.prescribedResumed, true);
});

test('REG-04: Non-destructive idempotent migration from 2.24 (medicine_schedule_v1 -> v2)', () => {
  const { ctx } = createSandbox({
    initialStorage: {
      track_medicine_v1: 'true',
      medicine_schedule_v1: JSON.stringify({
        mode: 'multidose', dosesPerDay: 2, doseTimes: ['08:30', '20:30'],
        remindersEnabled: true, soundEnabled: true, vibrationEnabled: true
      }),
      all_dates_v3: JSON.stringify(['2026-11-30']),
      day_v3_2026_skip: '',
      'day_v3_2026-11-30': JSON.stringify({
        mood: 4, medicine: 'yes', medicine_doses: [0],
        medicine_dose_states: { '0': 'yes', '1': 'no' }
      }),
    },
  });
  const res = JSON.parse(vm.runInContext(`
    const m1 = ensureMedicineTherapiesV2Migrated();
    const m2 = ensureMedicineTherapiesV2Migrated();
    const dayAfter = JSON.parse(localStorage.getItem('day_v3_2026-11-30'));
    JSON.stringify({
      count1: m1.medicines.length,
      count2: m2.medicines.length,
      medId: m1.medicines[0].id,
      doseTimes: m1.medicines[0].doseTimes,
      prescribed: m1.medicines[0].prescribedConfirmed,
      moodPreserved: dayAfter.mood,
      v2Doses: dayAfter.medicine_entries_v2 && dayAfter.medicine_entries_v2.med_legacy_1 && dayAfter.medicine_entries_v2.med_legacy_1.doses
    });
  `, ctx));

  assert.strictEqual(res.count1, 1);
  assert.strictEqual(res.count2, 1);
  assert.strictEqual(res.medId, 'med_legacy_1');
  assert.deepStrictEqual(res.doseTimes, ['08:30', '20:30']);
  assert.strictEqual(res.prescribed, false);
  assert.strictEqual(res.moodPreserved, 4);
  assert.deepStrictEqual(res.v2Doses, { '0': 'yes', '1': 'no' });
});

test('REG-05: Backup JSON v1/v2 sanitization & PIN never overwritten', () => {
  const { ctx } = createSandbox({ initialStorage: { app_pin_hash_v1: 'pbkdf2_v2:keep_me' } });
  const res = JSON.parse(vm.runInContext(`
    const cleanV2 = sanitizeDayRecordFromImport({
      mood: 4,
      medicine_entries_v2: { med_a: { medName: 'Vitamina D', doses: { '0': 'yes' }, doseTimes: ['09:00'] } }
    }, 0);
    const cleanV1 = sanitizeDayRecordFromImport({
      mood: 3, medicine: 'yes', medicine_doses: [0], medicine_dose_states: { '0': 'yes' }
    }, 0);
    JSON.stringify({
      v2: cleanV2.medicine_entries_v2.med_a.doses['0'],
      v1: cleanV1.medicine_dose_states['0'],
      pin: localStorage.getItem('app_pin_hash_v1')
    });
  `, ctx));

  assert.strictEqual(res.v2, 'yes');
  assert.strictEqual(res.v1, 'yes');
  assert.strictEqual(res.pin, 'pbkdf2_v2:keep_me');
});

test('REG-06: 6 graphic themes, Auto/Light/Dark mode & dark CSS fixes preserved', () => {
  const { ctx, docEl } = createSandbox();
  const themes = JSON.parse(vm.runInContext('JSON.stringify(SERENITY_THEMES.map(t => t.id))', ctx));
  assert.strictEqual(themes.length, 6);
  vm.runInContext(`setAppearanceMode('dark'); applyAppearanceMode();`, ctx);
  assert.strictEqual(docEl.getAttribute('data-theme'), 'dark');
  vm.runInContext(`setAppearanceMode('light'); applyAppearanceMode();`, ctx);
  assert.strictEqual(docEl.getAttribute('data-theme'), 'light');

  assert(html.includes('html[data-theme="dark"] #med-confirm-overlay'));
  assert(html.includes('html[data-theme="dark"] .trophy-card'));
  assert(html.includes('html[data-theme="dark"] .brick-wall'));
  assert(html.includes('html[data-theme="dark"] .emergency-box'));
  assert(/html\[data-theme="dark"\][\s\S]*breath/i.test(html));
});

test('REG-07: MedDebugLog & diagnostic card completely hidden and inert in Release', () => {
  const rel = createSandbox({ bridgeOverrides: { isDebugBuild: () => false } });
  vm.runInContext('renderMedicineDebugBox(); copyMedicineDebugLog(); toggleMedicineDebugLogPreview(); clearMedicineDebugLog();', rel.ctx);
  assert.strictEqual(rel.elements.get('med-debug-log-box').style.display, 'none');
  assert.strictEqual(rel.bridgeCalls.filter(c => c[0].includes('DebugLog') || c[0].includes('DebugEvent')).length, 0);

  const web = createSandbox({ bridgeOverrides: null });
  vm.runInContext('renderMedicineDebugBox();', web.ctx);
  assert.strictEqual(web.elements.get('med-debug-log-box').style.display, 'none');

  const dbg = createSandbox({ bridgeOverrides: { isDebugBuild: () => true } });
  vm.runInContext('renderMedicineDebugBox();', dbg.ctx);
  assert.strictEqual(dbg.elements.get('med-debug-log-box').style.display, 'block');

  assert(medDebugLog.includes('ApplicationInfo.FLAG_DEBUGGABLE'));
  for (const fn of ['fun d(', 'fun w(', 'fun e(', 'fun readBufferedLog(', 'fun clearBufferedLog(']) {
    const idx = medDebugLog.indexOf(fn);
    assert(idx !== -1, `Missing ${fn}`);
    assert(medDebugLog.slice(idx, idx + 160).includes('!isDebugBuild(context)'), `${fn} must guard with !isDebugBuild`);
  }
});

test('REG-08: AndroidBridge JS<->Kotlin bi-directional contract matches 100%', () => {
  const faroScenePath = path.join(REPO, 'app/src/main/assets/themes/faro/faro-scene.js');
  const faroSceneJs = fs.existsSync(faroScenePath) ? fs.readFileSync(faroScenePath, 'utf8') : '';
  const allWebJs = html + '\n' + faroSceneJs;
  const ktMethods = new Set([...mainKt.matchAll(/@JavascriptInterface\s+fun\s+(\w+)/g)].map(m => m[1]));
  const jsCalls = new Set([...allWebJs.matchAll(/(?:window|root)\.AndroidBridge\.(\w+)/g)].map(m => m[1]));
  const missingInKt = [...jsCalls].filter(m => !ktMethods.has(m));
  assert.deepStrictEqual(missingInKt, [], `Missing Kotlin @JavascriptInterface: ${missingInKt.join(', ')}`);

  const ktCbs = new Set([...mainKt.matchAll(/window\.(\w+)\s*&&\s*window\.\1\(/g)].map(m => m[1]));
  const missingInJs = [...ktCbs].filter(cb => !new RegExp(`((?:window|root)\\.${cb}\\s*=|function\\s+${cb}\\s*\\()`).test(allWebJs));
  assert.deepStrictEqual(missingInJs, [], `Missing JS callbacks: ${missingInJs.join(', ')}`);
});

test('REG-09: Pre-existing 2.25 features & global entrypoints preserved', () => {
  const { ctx } = createSandbox();
  for (const fn of [
    'lockAppNow', 'triggerBiometricUnlock', 'isBiometricEnabledByUser', 'isNativeBiometricAvailable',
    'exportDataAsJSON', 'importDataFromJSON', 'exportDataAsHTML',
    'renderAlarmUI', 'renderAlarmPermissionBanner', 'requestAlarmFullScreenPermission',
    'openBricks', 'renderMedicinePermissionBanner', 'syncNativeMedicineConfirmations'
  ]) {
    assert.strictEqual(vm.runInContext(`typeof ${fn}`, ctx), 'function', `Missing global function ${fn}`);
  }
});

test('REG-10: Version >= 26, applicationId, signingConfigs, Manifest & privacy-policy intact', () => {
  assert(buildGradle.includes('applicationId = "com.unpassoallavolta.app"'));
  const vcMatch = buildGradle.match(/versionCode\s*=\s*(\d+)/);
  const vnMatch = buildGradle.match(/versionName\s*=\s*"([^"]+)"/);
  assert(vcMatch && Number(vcMatch[1]) >= 26, 'Expected versionCode >= 26');
  assert(vnMatch && /^2\.\d+/.test(vnMatch[1]), 'Expected versionName 2.x');
  assert(buildGradle.includes('storeFile = file("../release.jks")'));
  assert(buildGradle.includes('System.getenv("KEYSTORE_PASSWORD")'));
  assert(buildGradle.includes('System.getenv("KEY_ALIAS")'));
  assert(buildGradle.includes('System.getenv("KEY_PASSWORD")'));
  assert(!fs.existsSync(path.join(REPO, '.github/workflows/build-debug-apk.yml')));
  assert(fs.existsSync(path.join(REPO, '.github/workflows/build-apk.yml')));
  assert(manifest.includes('android:name=".MorningAlarmActivity"'));
  assert(manifest.includes('android:name=".AlarmReceiver"'));
  assert(manifest.includes('android:name=".BootReceiver"'));
  assert(privacyHtml.includes('PBKDF2-SHA256') && privacyHtml.includes('FLAG_SECURE'));
});

test('REG-11: Morning alarm permission banner reacts to API 34+ Full-Screen Intent state', () => {
  const { ctx, elements } = createSandbox({ initialStorage: { alarm_enabled: 'true' } });
  vm.runInContext(`
    window.onNativeAlarmPermissionChanged(JSON.stringify({
      sdkInt: 35, notificationsGranted: true, alarmNotificationUsable: true,
      exactAlarmsGranted: true, fullScreenGranted: false
    }));
  `, ctx);
  assert.strictEqual(elements.get('alarm-fsi-banner').style.display, 'block');
  vm.runInContext(`
    window.onNativeAlarmPermissionChanged(JSON.stringify({
      sdkInt: 35, notificationsGranted: true, alarmNotificationUsable: true,
      exactAlarmsGranted: true, fullScreenGranted: true
    }));
  `, ctx);
  assert.strictEqual(elements.get('alarm-fsi-banner').style.display, 'none');
});

// ============================================================================
// PART 2: SEC-A10 — AUTO-LOCK, PRIVACY CURTAIN, DOM PROTECTION & PBKDF2 (7)
// ============================================================================

test('SEC-A10-01: Locking sets inert=true & aria-hidden=true on container and all 5 secondary overlays', () => {
  const { ctx, elements, appContainer } = createSandbox();
  vm.runInContext('setAppContainerVisibility(false);', ctx);
  assert.strictEqual(appContainer.inert, true);
  assert.strictEqual(appContainer.getAttribute('aria-hidden'), 'true');
  for (const id of ['sos112-overlay', 'med-confirm-overlay', 'import-confirm-overlay', 'easter-egg-overlay', 'coach-overlay']) {
    const el = elements.get(id);
    assert.strictEqual(el.inert, true, `${id} must be inert while locked`);
    assert.strictEqual(el.getAttribute('aria-hidden'), 'true', `${id} must have aria-hidden="true" while locked`);
  }
});

test('SEC-A10-02: Unlocking restores inert=false and removes aria-hidden on container and overlays', () => {
  const { ctx, elements, appContainer } = createSandbox();
  vm.runInContext('setAppContainerVisibility(false); setAppContainerVisibility(true);', ctx);
  assert.strictEqual(appContainer.inert, false);
  assert.strictEqual(appContainer.getAttribute('aria-hidden'), null);
  for (const id of ['sos112-overlay', 'med-confirm-overlay', 'import-confirm-overlay', 'easter-egg-overlay', 'coach-overlay']) {
    const el = elements.get(id);
    assert.strictEqual(el.inert, false, `${id} must not remain inert after unlock`);
    assert.strictEqual(el.getAttribute('aria-hidden'), null);
  }
});

test('SEC-A10-03: Native handshake signals notifyLockOverlayReady & notifyAppLocked on lock, notifyAppUnlocked on unlock', () => {
  const { ctx, bridgeCalls } = createSandbox();
  vm.runInContext(`
    localStorage.setItem('app_pin_hash_v1', 'pbkdf2_v2:150000:00112233445566778899aabbccddeeff:0011');
    lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  `, ctx);
  const lockEvents = bridgeCalls.map(c => c[0]);
  assert(lockEvents.includes('notifyLockOverlayReady'), 'lockAppNow must call notifyLockOverlayReady');
  assert(lockEvents.includes('notifyAppLocked'), 'lockAppNow must call notifyAppLocked');

  bridgeCalls.length = 0;
  vm.runInContext('closePinOverlay();', ctx);
  assert(bridgeCalls.some(c => c[0] === 'notifyAppUnlocked'), 'closePinOverlay must call notifyAppUnlocked');
});

test('SEC-A10-04: lockAppNow activates unlock overlay, protects DOM & respects autoBiometric flag', () => {
  const { ctx, elements, appContainer, bridgeCalls } = createSandbox();
  vm.runInContext(`
    localStorage.setItem('app_pin_hash_v1', 'pbkdf2_v2:150000:00112233445566778899aabbccddeeff:0011');
    lockAppNow({ autoBiometric: false, reason: 'screen_off' });
  `, ctx);
  assert.strictEqual(elements.get('pin-overlay').classList.contains('show'), true);
  assert.strictEqual(appContainer.inert, true);
  assert(bridgeCalls.some(c => c[0] === 'notifyLockOverlayReady'));
  assert(!bridgeCalls.some(c => c[0] === 'authenticateBiometric'), 'autoBiometric=false must not immediately trigger biometrics');
});

test('SEC-A10-05: PIN setup/clear syncs autoLockConfig (and falls back to setPrivacyScreenSecure FLAG_SECURE)', async () => {
  const { ctx, bridgeCalls } = createSandbox();
  await vm.runInContext(`(async () => { await setStoredPinAndExtra('1234', ''); syncNativePrivacyScreenSecure(); })()`, ctx);
  assert(bridgeCalls.some(c => c[0] === 'syncAutoLockConfig' && c[1] === true), 'Setting PIN must sync autoLockConfig pinConfigured=true');

  bridgeCalls.length = 0;
  await vm.runInContext(`(async () => { await clearStoredPin(); })()`, ctx);
  assert(bridgeCalls.some(c => c[0] === 'syncAutoLockConfig' && c[1] === false), 'Clearing PIN must sync autoLockConfig pinConfigured=false');

  // Verify fallback path to setPrivacyScreenSecure when syncAutoLockConfig is unavailable
  const fb = createSandbox({ bridgeOverrides: { syncAutoLockConfig: undefined } });
  await vm.runInContext(`(async () => { await setStoredPinAndExtra('1234', ''); syncNativePrivacyScreenSecure(); })()`, fb.ctx);
  assert(fb.bridgeCalls.some(c => c[0] === 'setPrivacyScreenSecure' && c[1] === true), 'Fallback must enable FLAG_SECURE');
});

test('SEC-A10-06: Legacy 2.25 SHA-256 PIN verifies and upgrades transparently to PBKDF2-SHA256 without lockout', async () => {
  const { ctx, storage } = createSandbox();
  const res = await vm.runInContext(`(async () => {
    const legacyHash = await computeLegacySha256(PIN_HASH_SALT_V1, '4829');
    localStorage.setItem('app_pin_hash_v1', legacyHash);
    const badOk = await verifyStoredPinAndExtra('0000', '');
    const goodOk = await verifyStoredPinAndExtra('4829', '');
    const upgradedHash = localStorage.getItem('app_pin_hash_v1');
    const postUpgradeOk = await verifyStoredPinAndExtra('4829', '');
    return JSON.stringify({
      legacyPrefix: legacyHash.slice(0, 7),
      badOk,
      goodOk,
      upgradedPrefix: upgradedHash.slice(0, 10),
      postUpgradeOk
    });
  })()`, ctx);
  const parsed = JSON.parse(res);
  assert.strictEqual(parsed.badOk, false);
  assert.strictEqual(parsed.goodOk, true, 'Legacy 2.25 PIN must unlock without lockout');
  assert(parsed.upgradedPrefix.startsWith('pbkdf2'), `Expected PBKDF2 upgrade, got ${parsed.upgradedPrefix}`);
  assert.strictEqual(parsed.postUpgradeOk, true, 'Upgraded PBKDF2 PIN must verify cleanly');
  assert(!storage.get('app_pin_hash_v1').includes('4829'), 'Raw PIN must never be stored');
});

test('SEC-A10-07: MainActivity registers ACTION_SCREEN_OFF with RECEIVER_NOT_EXPORTED & defers notification tab while locked', () => {
  assert(mainKt.includes('IntentFilter(Intent.ACTION_SCREEN_OFF)'), 'MainActivity must register ACTION_SCREEN_OFF');
  assert(mainKt.includes('Context.RECEIVER_NOT_EXPORTED'), 'Dynamic receiver must use RECEIVER_NOT_EXPORTED on API 33+');
  assert(mainKt.includes('pendingOpenMedicineTab && isSessionUnlocked && !lockPending'), 'Notification medicine tab open must be gated until unlocked');
  assert(mainKt.includes('private lateinit var privacyCurtain: View'), 'Native privacyCurtain view must exist');
});

// ============================================================================
// PART 3: SEC-A11 — NON-DESTRUCTIVE MEDIADB MIGRATION (9)
// ============================================================================

test('SEC-A11-01: Migrates bg_photo, future_video (with metadata) and extra keys from MartinaMediaDB to UnPassoAllaVoltaMediaDB', async () => {
  const photoBlob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])], { type: 'image/png' });
  const videoBlob = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: 'video/mp4' });
  const videoRec = { blob: videoBlob, recordedAtStreak: 7, recordedAtMilestone: 14, targetMilestone: 30 };

  const { ctx, mockIdb } = createSandbox({
    initialDbs: {
      MartinaMediaDB: {
        media: {
          bg_photo: photoBlob,
          future_video: videoRec,
          custom_extra: { note: 'keep-me' },
        },
      },
    },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded();
    const gotPhoto = await dbGet('bg_photo');
    const gotVideo = await dbGet('future_video');
    const gotExtra = await dbGet('custom_extra');
    return JSON.stringify({
      status: st.status,
      migratedKeys: st.migratedKeys.slice().sort(),
      photoSize: gotPhoto && gotPhoto.size,
      photoType: gotPhoto && gotPhoto.type,
      videoSize: gotVideo && gotVideo.blob && gotVideo.blob.size,
      videoMeta: gotVideo && [gotVideo.recordedAtStreak, gotVideo.recordedAtMilestone, gotVideo.targetMilestone],
      extraNote: gotExtra && gotExtra.note
    });
  })()`, ctx));

  assert.strictEqual(out.status, 'completed');
  assert.deepStrictEqual(out.migratedKeys, ['bg_photo', 'custom_extra', 'future_video']);
  assert.strictEqual(out.photoSize, 8);
  assert.strictEqual(out.photoType, 'image/png');
  assert.strictEqual(out.videoSize, 8);
  assert.deepStrictEqual(out.videoMeta, [7, 14, 30]);
  assert.strictEqual(out.extraNote, 'keep-me');
  assert.strictEqual(mockIdb.deletedDatabases.length, 0, 'MartinaMediaDB MUST NEVER be deleted');
  assert(mockIdb.dbs.has('MartinaMediaDB'), 'MartinaMediaDB must remain intact');
});

test('SEC-A11-02: Migration is strictly idempotent on repeated invocations', async () => {
  const photoBlob = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/jpeg' });
  const { ctx, mockIdb } = createSandbox({
    initialDbs: { MartinaMediaDB: { media: { bg_photo: photoBlob } } },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    const s1 = await migrateLegacyMediaDBIfNeeded();
    const s2 = await migrateLegacyMediaDBIfNeeded();
    const s3 = await migrateLegacyMediaDBIfNeeded({ force: true });
    return JSON.stringify({ s1: s1.status, s2: s2.status, s3: s3.status, keys: s3.migratedKeys });
  })()`, ctx));

  assert.strictEqual(out.s1, 'completed');
  assert.strictEqual(out.s2, 'completed');
  assert.strictEqual(out.s3, 'completed');
  assert.deepStrictEqual(out.keys, ['bg_photo']);
  assert.strictEqual(mockIdb.deletedDatabases.length, 0);
});

test('SEC-A11-03: Collision handling NEVER overwrites existing valid record in UnPassoAllaVoltaMediaDB', async () => {
  const legacyPhoto = new Blob([new Uint8Array([1, 1, 1])], { type: 'image/jpeg' });
  const newerPhoto = new Blob([new Uint8Array([9, 9, 9, 9, 9, 9])], { type: 'image/png' });

  const { ctx } = createSandbox({
    initialDbs: {
      MartinaMediaDB: { media: { bg_photo: legacyPhoto } },
      UnPassoAllaVoltaMediaDB: { media: { bg_photo: newerPhoto } },
    },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded({ force: true });
    const dstPhoto = await dbGet('bg_photo');
    return JSON.stringify({
      status: st.status,
      skippedExistingKeys: st.skippedExistingKeys,
      dstSize: dstPhoto.size,
      dstType: dstPhoto.type
    });
  })()`, ctx));

  assert.strictEqual(out.status, 'completed');
  assert.deepStrictEqual(out.skippedExistingKeys, ['bg_photo']);
  assert.strictEqual(out.dstSize, 6, 'Existing valid destination record must be preserved');
  assert.strictEqual(out.dstType, 'image/png');
});

test('SEC-A11-04: Repairs corrupted destination record when legacy source record is valid', async () => {
  const validLegacy = new Blob([new Uint8Array([5, 6, 7, 8])], { type: 'image/png' });
  const corruptDst = new Blob([], { type: 'image/png' }); // size 0 -> invalid for bg_photo

  const { ctx } = createSandbox({
    initialDbs: {
      MartinaMediaDB: { media: { bg_photo: validLegacy } },
      UnPassoAllaVoltaMediaDB: { media: { bg_photo: corruptDst } },
    },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded({ force: true });
    const dstPhoto = await dbGet('bg_photo');
    return JSON.stringify({ status: st.status, dstSize: dstPhoto.size });
  })()`, ctx));

  assert.strictEqual(out.status, 'completed');
  assert.strictEqual(out.dstSize, 4, 'Corrupt destination should be repaired from valid legacy source');
});

test('SEC-A11-05: Handles QuotaExceededError cleanly, preserves legacy data, and completes on retry', async () => {
  const photoBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  const videoBlob = new Blob([new Uint8Array([9, 8, 7, 6, 5])], { type: 'video/mp4' });
  const videoRec = { blob: videoBlob, recordedAtStreak: 3, recordedAtMilestone: 7, targetMilestone: 14 };

  const { ctx, mockIdb } = createSandbox({
    initialDbs: {
      MartinaMediaDB: { media: { bg_photo: photoBlob, future_video: videoRec } },
    },
    idbOptions: { failPutWithQuotaForKeys: ['future_video'] },
  });

  const firstRun = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded();
    return JSON.stringify(st);
  })()`, ctx));

  assert.notStrictEqual(firstRun.status, 'completed', 'Partial failure must not mark migration completed');
  assert(firstRun.migratedKeys.includes('bg_photo'), 'Already-copied key must be tracked');
  assert.strictEqual(mockIdb.deletedDatabases.length, 0);

  // Clear simulated quota error and retry
  mockIdb.state.failPutWithQuotaForKeys.clear();
  const retryRun = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded();
    const v = await dbGet('future_video');
    return JSON.stringify({ status: st.status, keys: st.migratedKeys.slice().sort(), videoSize: v && v.blob && v.blob.size });
  })()`, ctx));

  assert.strictEqual(retryRun.status, 'completed');
  assert.deepStrictEqual(retryRun.keys, ['bg_photo', 'future_video']);
  assert.strictEqual(retryRun.videoSize, 5);
  assert.strictEqual(mockIdb.deletedDatabases.length, 0);
});

test('SEC-A11-06: Respects user-deleted keys (media_deleted_keys_v1) without resurrecting them from legacy DB', async () => {
  const photoBlob = new Blob([new Uint8Array([4, 3, 2, 1])], { type: 'image/png' });
  const { ctx, mockIdb } = createSandbox({
    initialDbs: { MartinaMediaDB: { media: { bg_photo: photoBlob } } },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    await migrateLegacyMediaDBIfNeeded();
    await dbDelete('bg_photo');
    await migrateLegacyMediaDBIfNeeded({ force: true });
    const afterForce = await dbGet('bg_photo');
    const deletedList = Array.from(getDeletedMediaKeysSet());
    return JSON.stringify({ afterForce: afterForce === undefined ? null : 'PRESENT', deletedList });
  })()`, ctx));

  assert.strictEqual(out.afterForce, null, 'User-deleted media must not be resurrected from legacy DB');
  assert.deepStrictEqual(out.deletedList, ['bg_photo']);
  assert(mockIdb.dbs.has('MartinaMediaDB'), 'Legacy DB must still exist untouched');
});

test('SEC-A11-07: Read-only fallback reads from MartinaMediaDB when migration is incomplete/blocked', async () => {
  const photoBlob = new Blob([new Uint8Array([7, 7, 7, 7, 7])], { type: 'image/jpeg' });
  const { ctx, mockIdb } = createSandbox({
    initialDbs: { MartinaMediaDB: { media: { bg_photo: photoBlob } } },
    idbOptions: { failPutWithQuotaForKeys: ['bg_photo'] },
  });

  const out = JSON.parse(await vm.runInContext(`(async () => {
    const got = await dbGet('bg_photo');
    return JSON.stringify({ size: got && got.size, type: got && got.type, status: getMediaMigrationState().status });
  })()`, ctx));

  assert.strictEqual(out.size, 5, 'dbGet must fall back read-only to MartinaMediaDB');
  assert.strictEqual(out.type, 'image/jpeg');
  assert.notStrictEqual(out.status, 'completed');
  assert.strictEqual(mockIdb.deletedDatabases.length, 0);
});

test('SEC-A11-08: Zero deleteDatabase calls exist anywhere in index.html & absent legacy DB is never created', async () => {
  assert(!html.includes('deleteDatabase'), 'index.html MUST NOT contain any indexedDB.deleteDatabase call');

  const { ctx, mockIdb } = createSandbox({ initialDbs: {} });
  const out = JSON.parse(await vm.runInContext(`(async () => {
    const st = await migrateLegacyMediaDBIfNeeded();
    return JSON.stringify({ status: st.status, legacyPresent: st.legacyPresent });
  })()`, ctx));

  assert.strictEqual(out.status, 'completed');
  assert.strictEqual(out.legacyPresent, false);
  assert(!mockIdb.dbs.has('MartinaMediaDB'), 'Fresh install must never create MartinaMediaDB');
});

test('SEC-A11-09: JSON backup explicitly excludes IndexedDB media and PIN and preserves user notice', () => {
  assert(html.includes("'bg_photo (IndexedDB)'"));
  assert(html.includes("'future_video (IndexedDB)'"));
  assert(html.includes('non include</strong> la foto di sfondo, i videomessaggi salvati in IndexedDB'));
});

// ============================================================================
// RUNNER
// ============================================================================

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL: ${t.name} -> ${err && err.stack ? err.message : err}`);
    }
  }
  console.log(`\nTOTAL: ${passed} passed, ${failed} failed (expected 27 tests)`);
  if (tests.length !== 27 || failed > 0) {
    process.exit(1);
  }
})();
