#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const html = fs.readFileSync(path.join(ROOT, 'app/src/main/assets/index.html'), 'utf8');
const mainKt = fs.readFileSync(path.join(ROOT, 'app/src/main/java/com/unpassoallavolta/app/MainActivity.kt'), 'utf8');
const policyKt = fs.readFileSync(path.join(ROOT, 'app/src/main/java/com/unpassoallavolta/app/AppLockPolicy.kt'), 'utf8');
const morningKt = fs.readFileSync(path.join(ROOT, 'app/src/main/java/com/unpassoallavolta/app/MorningAlarmActivity.kt'), 'utf8');
const manifest = fs.readFileSync(path.join(ROOT, 'app/src/main/AndroidManifest.xml'), 'utf8');
const gradle = fs.readFileSync(path.join(ROOT, 'app/build.gradle.kts'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}\n  ${err.message}`);
    process.exitCode = 1;
  }
}

test('SP-01: Settings UI has exact title, description, and default-checked ON/OFF switch', () => {
  assert.ok(html.includes('Protezione delle schermate'), 'Missing setting title');
  assert.ok(
    html.includes('Impedisce screenshot e registrazioni dello schermo per proteggere i tuoi contenuti personali.'),
    'Missing exact setting description'
  );
  assert.ok(html.includes('id="settings-screenshot-protection-toggle"'), 'Missing toggle input');
  assert.ok(html.includes('id="settings-screenshot-protection-state"'), 'Missing ON/OFF state label');
  assert.match(
    html,
    /id="settings-screenshot-protection-toggle"[^>]*checked/,
    'Toggle must be checked (ON) by default'
  );
});

test('SP-02: Confirmation dialog has exact warning text and exact Cancel / Disable buttons', () => {
  assert.ok(html.includes('id="screenshot-protect-confirm-overlay"'), 'Missing confirmation overlay');
  assert.ok(
    html.includes(
      "Disattivando questa protezione, potrai acquisire e registrare le schermate dell'app. Anche informazioni personali potrebbero essere fotografate o condivise. Vuoi continuare?"
    ),
    'Missing exact confirmation message'
  );
  assert.ok(html.includes('>Annulla</button>'), 'Missing Annulla button');
  assert.ok(html.includes('>Disattiva protezione</button>'), 'Missing Disattiva protezione button');
  assert.ok(html.includes("'screenshot-protect-confirm-overlay'"), 'Overlay must be protected in SECONDARY_OVERLAY_IDS');
});

test('SP-03: Native AppLockPolicy defaults screenshot protection to ON and persists in private SharedPreferences', () => {
  assert.ok(policyKt.includes('const val DEFAULT_SCREENSHOT_PROTECTION = true'), 'Default must be true');
  assert.ok(policyKt.includes('KEY_SCREENSHOT_PROTECTION'), 'Missing SharedPreferences key');
  assert.ok(policyKt.includes('fun isScreenshotProtectionEnabled(context: Context): Boolean'), 'Missing getter');
  assert.ok(policyKt.includes('fun saveScreenshotProtectionEnabled(context: Context, enabled: Boolean)'), 'Missing setter');
});

test('SP-04: MainActivity applies and restores FLAG_SECURE on create, resume, window focus, newIntent, and bridge calls', () => {
  assert.ok(mainKt.includes('WindowManager.LayoutParams.FLAG_SECURE'), 'Missing FLAG_SECURE');
  assert.ok(mainKt.includes('fun isScreenshotProtectionEnabled(): Boolean'), 'Missing JS bridge getter');
  assert.ok(mainKt.includes('fun setScreenshotProtectionEnabled(enabled: Boolean)'), 'Missing JS bridge setter');
  const applyCalls = (mainKt.match(/applyScreenshotProtectionFlag\(/g) || []).length;
  assert.ok(applyCalls >= 7, `Expected >= 7 applyScreenshotProtectionFlag calls across lifecycle & bridge, got ${applyCalls}`);
});

test('SP-05: MorningAlarmActivity also enforces FLAG_SECURE on create, resume, and newIntent', () => {
  assert.ok(morningKt.includes('WindowManager.LayoutParams.FLAG_SECURE'), 'MorningAlarmActivity must apply FLAG_SECURE');
  assert.ok(morningKt.includes('AppLockPolicy.isScreenshotProtectionEnabled(this)'), 'MorningAlarmActivity must read persisted preference');
});

test('SP-06: Backup JSON does not include screenshot protection preference and no new Android permissions added', () => {
  const backupMatch = html.match(/function buildBackupPayload[\s\S]*?^  \}/m);
  if (backupMatch) {
    assert.ok(!backupMatch[0].includes('screenshot_protection_enabled_v1'), 'Backup must not export screenshot preference');
  }
  const perms = manifest.match(/<uses-permission[^>]+>/g) || [];
  assert.ok(!manifest.includes('READ_MEDIA_') && !manifest.includes('SYSTEM_ALERT_WINDOW'), 'No extra dangerous permissions');
  assert.ok(perms.length <= 10, `Unexpected permission growth: ${perms.length}`);
});

test('SP-07: Version >= 2.29 (versionCode >= 29) preserving applicationId and targetSdk >= 35', () => {
  assert.ok(gradle.includes('applicationId = "com.unpassoallavolta.app"'), 'applicationId changed');
  const targetMatch = gradle.match(/targetSdk\s*=\s*(\d+)/);
  assert.ok(targetMatch && Number(targetMatch[1]) >= 35, 'targetSdk must be >= 35');
  const vcMatch = gradle.match(/versionCode\s*=\s*(\d+)/);
  assert.ok(vcMatch && Number(vcMatch[1]) >= 29, 'versionCode must be >= 29');
  assert.match(gradle, /versionName\s*=\s*"2\.\d+"/, 'versionName must be 2.x');
});

console.log(`\nScreenshot protection tests: ${passed} passed`);
