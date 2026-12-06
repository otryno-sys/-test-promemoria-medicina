#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'app/src/main/assets/index.html');
const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// Extract the video capsule logic block from index.html to test it directly in a clean VM sandbox.
function createCapsuleSandbox(initialToday, initialStorage = {}, initialVideo = null, lang = 'it') {
  const startMarker = '// --- CAPSULA VIDEO: INVITO OGNI 10 GIORNI DI CALENDARIO';
  const endMarker = '// --- UTILITY DATE, NOTIFICHE E SUONO ---';
  const startIdx = html.indexOf(startMarker);
  const endIdx = html.indexOf(endMarker);
  assert.ok(startIdx > 0 && endIdx > startIdx, 'Video capsule section not found in index.html');
  const capsuleCode = html.slice(startIdx, endIdx);

  const storageMap = new Map(Object.entries(initialStorage));
  let todayKey = initialToday;
  let savedVideo = initialVideo;
  let lastView = null;
  let lastToast = null;

  const makeEl = () => ({
    textContent: '',
    style: {},
    src: '',
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    }
  });
  const elements = {
    'banner-video-capsule': makeEl(),
    'banner-video-title': makeEl(),
    'banner-video-desc': makeEl(),
    'btn-banner-video-action': makeEl(),
    'video-playback-section': makeEl(),
    'video-record-section': makeEl(),
    'lbl-video-title': makeEl(),
    'lbl-video-subtitle': makeEl(),
    'capsule-video-player': makeEl()
  };

  const sandbox = {
    currentSavedVideoRecord: null,
    currentVideoObjectUrl: null,
    URL: {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL: () => {}
    },
    localStorage: {
      get length() { return storageMap.size; },
      key(i) { return Array.from(storageMap.keys())[i] ?? null; },
      getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      setItem(k, v) { storageMap.set(k, String(v)); },
      removeItem(k) { storageMap.delete(k); }
    },
    document: {
      getElementById(id) { return elements[id] || null; }
    },
    getDateKey(offset = 0) {
      if (offset === 0) return todayKey;
      const [y, m, d] = todayKey.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d + offset));
      return dt.toISOString().slice(0, 10);
    },
    getLang: () => lang,
    safeSetStorageItem(k, v) { storageMap.set(k, String(v)); return true; },
    safeReadStorageJSON(k, fallback, validator) {
      if (!storageMap.has(k)) return fallback;
      try {
        const parsed = JSON.parse(storageMap.get(k));
        if (validator && !validator(parsed)) return fallback;
        return parsed;
      } catch {
        return fallback;
      }
    },
    async dbGet(k) { return k === 'future_video' ? savedVideo : null; },
    async dbPut(k, val) { if (k === 'future_video') savedVideo = val; },
    showToast(msg) { lastToast = msg; },
    showView(v) { lastView = v; },
    isQuotaExceededError: () => false,
    // Helper controls for tests
    __setToday(dk) { todayKey = dk; },
    __setVideo(v) { savedVideo = v; },
    __getVideo() { return savedVideo; },
    __getStorage(k) { return storageMap.get(k); },
    __elements: elements,
    __getLastToast: () => lastToast,
    __getLastView: () => lastView
  };

  vm.createContext(sandbox);
  vm.runInContext(capsuleCode, sandbox);
  return sandbox;
}

// --- BUG A TESTS: VIDEO CAPSULE ---

test('A1: New user gets first_use_date_v1 = today, no invite on day 0..9, invite on day 10 and stays available on day 15', async () => {
  const sb = createCapsuleSandbox('2026-12-01');
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__getStorage('first_use_date_v1'), '2026-12-01');
  assert.equal(sb.__elements['banner-video-capsule'].classList.contains('visible'), false);

  sb.__setToday('2026-12-10'); // +9 days
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__elements['banner-video-capsule'].classList.contains('visible'), false);

  sb.__setToday('2026-12-11'); // +10 days
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__elements['banner-video-capsule'].classList.contains('visible'), true);
  assert.match(sb.__elements['banner-video-title'].textContent, /messaggio per il tuo io futuro/i);

  sb.__setToday('2026-12-16'); // +15 days, still available until recorded
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__elements['banner-video-capsule'].classList.contains('visible'), true);
});

test('A2: Existing user upgrading reconstructs original date from historical keys (day_v3_, day_v2_, trophies, therapies, diary, letters, bricks)', async () => {
  const sb = createCapsuleSandbox('2026-12-06', {
    'day_v3_2026-11-28': JSON.stringify({ umore: 4 }),
    'day_v2_2026-11-20': JSON.stringify({ umore: 3 }),
    'unlocked_trophies_v1': JSON.stringify({ 30: { unlockedAt: '2026-11-25' } }),
    'medicine_therapies_v2': JSON.stringify({ medicines: [{ createdAt: '2026-11-22' }] }),
    'free_diary_v1': JSON.stringify([{ dateKey: '2026-11-18', text: 'hi' }]),
    'future_letters_v1': JSON.stringify([{ dateKey: '2026-11-24' }]),
    'my_bricks_v1': JSON.stringify([{ date: '2026-11-26' }])
  });
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__getStorage('first_use_date_v1'), '2026-11-18');
  // 18 Nov -> 6 Dec = 18 days >= 10 -> invite immediately due, NOT delayed by 10 days from update
  assert.equal(sb.__elements['banner-video-capsule'].classList.contains('visible'), true);
});

test('A3: Subsequent app updates never reset or shift first_use_date_v1; clock backward never lowers first_use_date_v1', async () => {
  const sb = createCapsuleSandbox('2026-12-06', {
    'first_use_date_v1': '2026-12-01'
  });
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__getStorage('first_use_date_v1'), '2026-12-01');

  // Clock moved backward to Nov 25: must NOT corrupt first_use_date_v1 to 2026-11-25
  sb.__setToday('2026-11-25');
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.__getStorage('first_use_date_v1'), '2026-12-01');
  assert.equal(sb.isCapsuleInviteDue(null), false);

  // Clock restored to Dec 11 (+10 days from Dec 1): invite is due
  sb.__setToday('2026-12-11');
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.isCapsuleInviteDue(null), true);
});

test('A4: Recording a capsule saves recordedAtDate without streak/milestone and starts a fresh 10-day cycle', async () => {
  const sb = createCapsuleSandbox('2026-12-11', {
    'first_use_date_v1': '2026-12-01',
    'streak_count_v3': '0'
  });
  await sb.handleVideoSelected({ target: { files: [{ size: 123, type: 'video/mp4' }], value: 'x' } });
  const rec = sb.__getVideo();
  assert.equal(rec.recordedAtDate, '2026-12-11');
  assert.equal(rec.recordedAtStreak, undefined);
  assert.equal(sb.isCapsuleInviteDue(rec), false);

  // Day +9 (Dec 20): not due yet, banner shows saved message access
  sb.__setToday('2026-12-20');
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.isCapsuleInviteDue(rec), false);
  assert.match(sb.__elements['banner-video-title'].textContent, /salvato/i);

  // Day +10 (Dec 21): new invite is due and stays due on Dec 25
  sb.__setToday('2026-12-21');
  await sb.refreshVideoCapsuleState();
  assert.equal(sb.isCapsuleInviteDue(rec), true);
  assert.match(sb.__elements['banner-video-title'].textContent, /pronto/i);

  sb.__setToday('2026-12-25');
  assert.equal(sb.isCapsuleInviteDue(rec), true);
});

test('A5: Legacy capsule without reliable recordedAtDate does NOT trigger automatic invite; cycle resumes after next recording', async () => {
  const legacyRec = { blob: { size: 500, type: 'video/mp4' }, recordedAtStreak: 10, recordedAtMilestone: 10 };
  const sb = createCapsuleSandbox('2026-12-25', {
    'first_use_date_v1': '2026-11-01',
    'streak_count_v3': '30'
  }, legacyRec);
  await sb.refreshVideoCapsuleState();
  // Must NOT auto-invite
  assert.equal(sb.isCapsuleInviteDue(legacyRec), false);
  assert.match(sb.__elements['banner-video-title'].textContent, /salvato/i);

  // User manually records a new video on Dec 25 -> cycle resumes from Dec 25
  await sb.handleVideoSelected({ target: { files: [{ size: 600, type: 'video/mp4' }], value: 'y' } });
  const newRec = sb.__getVideo();
  assert.equal(newRec.recordedAtDate, '2026-12-25');
  sb.__setToday('2027-01-03'); // +9 days
  assert.equal(sb.isCapsuleInviteDue(newRec), false);
  sb.__setToday('2027-01-04'); // +10 days across year boundary
  assert.equal(sb.isCapsuleInviteDue(newRec), true);
});

test('A6: Calendar day math handles DST transitions and leap years accurately (YYYY-MM-DD)', () => {
  const sb = createCapsuleSandbox('2026-03-31');
  // Europe DST spring-forward is last Sunday of March (2026-03-29): 2026-03-25 -> 2026-04-04 must be exactly 10 days
  assert.equal(sb.capsuleDaysBetween('2026-03-25', '2026-04-04'), 10);
  // Europe DST fall-back is last Sunday of October (2026-10-25): 2026-10-20 -> 2026-10-30 must be exactly 10 days
  assert.equal(sb.capsuleDaysBetween('2026-10-20', '2026-10-30'), 10);
  // Leap year Feb 29 (2028)
  assert.equal(sb.capsuleDaysBetween('2028-02-24', '2028-03-05'), 10);
  // Invalid date rejected
  assert.equal(sb.capsuleDayNumber('2026-02-30'), null);
});

test('A7: Capsule logic has zero references to streak, milestone, or completion percentages', () => {
  const startIdx = html.indexOf('// --- CAPSULA VIDEO: INVITO OGNI 10 GIORNI DI CALENDARIO');
  const endIdx = html.indexOf('// --- UTILITY DATE, NOTIFICHE E SUONO ---');
  const block = html.slice(startIdx, endIdx);
  assert.ok(!block.includes('checkStreakOnLoad'), 'Must not call checkStreakOnLoad');
  assert.ok(!block.includes('streak_count'), 'Must not read streak_count');
  assert.ok(!block.includes('getCurrentTenDayMilestone'), 'Must not use milestone helper');
  assert.ok(!block.includes('calculateDayPercentage'), 'Must not use completion percentage');
});

// --- BUG C TESTS: CURA PRESENTATION ---

test('C1: #card-medicine-adherence is hidden at presentation layer only, while data/logic and Storico giorni remain intact', () => {
  assert.ok(
    html.includes('#card-medicine-adherence.cura-hidden-presentation {\n      display: none !important;\n    }'),
    'CSS presentation-only hide rule must exist'
  );
  assert.ok(
    html.includes('<div id="card-medicine-adherence" class="card cura-hidden-presentation" style="display: none;" aria-hidden="true">'),
    '#card-medicine-adherence must carry cura-hidden-presentation and aria-hidden=true'
  );
  // Internal IDs and functions must remain untouched
  for (const id of [
    'card-medicine-therapies',
    'med-v2-today-list',
    'row-medicine',
    'adh-overall-box',
    'adh-per-med-list',
    'adh-history-med-filter',
    'adh-history-list',
    'view-calendar'
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Required element id="${id}" must be preserved`);
  }
  assert.ok(html.includes('function computeTherapeuticAdherenceStats('), 'computeTherapeuticAdherenceStats must remain intact');
  assert.ok(html.includes('function renderTherapeuticAdherenceCard('), 'renderTherapeuticAdherenceCard must remain intact');
});

// --- BUG D TESTS: COLLAPSIBLE SETTINGS ---

test('D1: #view-settings organizes all sections into 5 collapsible <details> groups preserving all IDs and handlers', () => {
  const settingsStart = html.indexOf('<div id="view-settings" class="view">');
  const settingsEnd = html.indexOf('<!-- 2. SCHERMATA LE MIE ANCORE -->');
  assert.ok(settingsStart > 0 && settingsEnd > settingsStart);
  const settingsHtml = html.slice(settingsStart, settingsEnd);

  const expectedGroups = [
    'settings-acc-look',
    'settings-acc-profile',
    'settings-acc-care',
    'settings-acc-data',
    'settings-acc-support'
  ];
  for (const gid of expectedGroups) {
    assert.ok(settingsHtml.includes(`id="${gid}" class="settings-accordion"`), `Accordion ${gid} missing`);
  }

  // Verify every critical existing Settings ID is still present inside #view-settings
  const preservedIds = [
    'lbl-settings-group-look',
    'visual-theme-selector',
    'theme-card-radice',
    'theme-card-faro',
    'settings-radice-box',
    'appearance-mode-segmented',
    'palette-grid',
    'settings-faro-box',
    'faro-sky-grid',
    'faro-location-box',
    'faro-loc-mode-grid',
    'btn-faro-loc-detect',
    'btn-faro-loc-revoke',
    'faro-city-box',
    'faro-city-search',
    'faro-nav-pref-box',
    'lbl-settings-group-profile',
    'settings-emergency-box',
    'settings-emergency-number',
    'settings-gender',
    'settings-autolock-box',
    'settings-autolock-timeout',
    'settings-autolock-screen-off',
    'toggle-track-alcol',
    'toggle-track-sostanze',
    'toggle-track-medicine',
    'med-schedule-settings-box',
    'med-v2-editor',
    'med-v2-list',
    'med-notif-settings-wrap',
    'med-sound-enabled',
    'med-vibration-enabled',
    'settings-lang',
    'tip-price-tip_small',
    'tip-price-tip_medium',
    'tip-price-tip_large'
  ];
  for (const id of preservedIds) {
    assert.ok(settingsHtml.includes(`id="${id}"`), `Settings ID "${id}" must be preserved`);
  }

  // Bilingual labels in applyAppearanceUI
  for (const lbl of ['lbl-settings-group-care', 'lbl-settings-group-data', 'lbl-settings-group-support']) {
    assert.ok(html.includes(`getElementById('${lbl}')`), `i18n update for ${lbl} missing`);
  }
});

let passed = 0;
let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`PASS  ${t.name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL  ${t.name}\n      ${err && err.stack ? err.stack : err}`);
    failed++;
  }
}
console.log(`\nBugfix sperimentale tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
