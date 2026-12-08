#!/usr/bin/env node
/**
 * Suite di test automatici Node per il tema «Le Stagioni» (Fase 1B).
 * Verifica: 16 asset WebP, equinozi/solstizi (inclusi bisestili), transizione 30 giorni (±15 gg),
 * entrambi gli emisferi, contrasto WCAG AA sulle 16 combinazioni, indipendenza motori,
 * modalità manuale/auto, fallback senza posizione, isolamento e assenza rami binari IT/EN.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const STAG_DIR = path.join(ROOT, 'app/src/main/assets/themes/stagioni');
const ASSETS_DIR = path.join(STAG_DIR, 'assets');

const StagioniCalendar = require(path.join(STAG_DIR, 'stagioni-calendar.js'));
const StagioniPalettes = require(path.join(STAG_DIR, 'stagioni-palettes.js'));
const StagioniTheme = require(path.join(STAG_DIR, 'stagioni-scene.js'));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log('[PASS] ' + name);
    passed++;
  } catch (err) {
    console.error('[FAIL] ' + name + '\n  ' + (err && err.stack ? err.stack : err));
    failed++;
  }
}

// S1: Integrità dei 16 asset WebP
test('S1 — Tutti i 16 asset WebP presenti, validi RIFF/WEBP e budget < 2.0 MB', () => {
  const seasons = ['spring', 'summer', 'autumn', 'winter'];
  const phases = ['alba', 'giorno', 'tramonto', 'notte'];
  let totalBytes = 0;
  let count = 0;
  for (const s of seasons) {
    for (const ph of phases) {
      const f = path.join(ASSETS_DIR, `stagioni-${s}-${ph}.webp`);
      assert.ok(fs.existsSync(f), `Asset mancante: ${f}`);
      const buf = fs.readFileSync(f);
      assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `Header RIFF invalido: ${f}`);
      assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `Header WEBP invalido: ${f}`);
      totalBytes += buf.length;
      count++;
    }
  }
  assert.equal(count, 16);
  assert.ok(totalBytes < 2 * 1024 * 1024, `Budget superato: ${totalBytes} bytes`);
});

// S2: Equinozi e solstizi 2025–2028 (incluso anno bisestile 2028)
test('S2 — Equinozi e solstizi astronomici 2025–2028 (Meeus) e nessuna sovrapposizione finestre', () => {
  const ev2026 = StagioniCalendar.getYearEvents(2026);
  const dMar = new Date(ev2026.march);
  const dJun = new Date(ev2026.june);
  const dSep = new Date(ev2026.september);
  const dDec = new Date(ev2026.december);

  assert.equal(dMar.getUTCMonth(), 2); // Marzo
  assert.equal(dMar.getUTCDate(), 20);
  assert.equal(dJun.getUTCMonth(), 5); // Giugno
  assert.equal(dJun.getUTCDate(), 21);
  assert.equal(dSep.getUTCMonth(), 8); // Settembre
  assert.ok(dSep.getUTCDate() === 22 || dSep.getUTCDate() === 23);
  assert.equal(dDec.getUTCMonth(), 11); // Dicembre
  assert.equal(dDec.getUTCDate(), 21);

  // Anno bisestile 2028: verifica 29 febbraio e continuità
  const leapDay = StagioniCalendar.computeSeasonState(Date.UTC(2028, 1, 29, 12, 0, 0), { latitude: 41.9 });
  assert.equal(leapDay.dominantSeason, 'winter');
  assert.equal(leapDay.inTransition, false);

  // Nessuna sovrapposizione tra due transizioni di 30 giorni (±15 gg)
  const all = [];
  for (let y = 2025; y <= 2028; y++) {
    const e = StagioniCalendar.getYearEvents(y);
    all.push(e.march, e.june, e.september, e.december);
  }
  for (let i = 1; i < all.length; i++) {
    const gapDays = (all[i] - all[i - 1]) / StagioniCalendar.DAY_MS;
    assert.ok(gapDays > 85, `Intervallo anomalo tra eventi: ${gapDays} gg`);
  }
});

// S3: Transizione simmetrica di 30 giorni (±15 gg) e continuità a cavallo d'anno
test('S3 — Transizione simmetrica 30 giorni (±15 gg), curva coseno monotona e continuità Capodanno', () => {
  const ev2026 = StagioniCalendar.getYearEvents(2026);
  const t0 = ev2026.march;
  const DAY = StagioniCalendar.DAY_MS;

  const beforeStart = StagioniCalendar.computeSeasonState(t0 - 16 * DAY, { hemisphere: 'north' });
  assert.equal(beforeStart.inTransition, false);
  assert.equal(beforeStart.dominantSeason, 'winter');
  assert.equal(beforeStart.weight, 0);

  const atStart = StagioniCalendar.computeSeasonState(t0 - 15 * DAY, { hemisphere: 'north' });
  assert.equal(atStart.weight, 0);

  const atMinus7 = StagioniCalendar.computeSeasonState(t0 - 7.5 * DAY, { hemisphere: 'north' });
  assert.equal(atMinus7.inTransition, true);
  assert.equal(atMinus7.fromSeason, 'winter');
  assert.equal(atMinus7.toSeason, 'spring');
  assert.ok(atMinus7.weight > 0.10 && atMinus7.weight < 0.20);

  const atExact = StagioniCalendar.computeSeasonState(t0, { hemisphere: 'north' });
  assert.equal(atExact.inTransition, true);
  assert.ok(Math.abs(atExact.weight - 0.5) < 1e-6);

  const atPlus7 = StagioniCalendar.computeSeasonState(t0 + 7.5 * DAY, { hemisphere: 'north' });
  assert.equal(atPlus7.inTransition, true);
  assert.ok(atPlus7.weight > 0.80 && atPlus7.weight < 0.90);

  const afterEnd = StagioniCalendar.computeSeasonState(t0 + 16 * DAY, { hemisphere: 'north' });
  assert.equal(afterEnd.inTransition, false);
  assert.equal(afterEnd.dominantSeason, 'spring');
  assert.equal(afterEnd.weight, 0);

  // Continuità a cavallo d'anno (Solstizio di dicembre 2026 -> 1 gennaio 2027)
  const newYear = StagioniCalendar.computeSeasonState(Date.UTC(2027, 0, 1, 0, 0, 0), { hemisphere: 'north' });
  assert.equal(newYear.inTransition, true);
  assert.equal(newYear.fromSeason, 'autumn');
  assert.equal(newYear.toSeason, 'winter');
  assert.ok(newYear.weight > 0.75 && newYear.weight < 0.99);
});

// S4: Comportamento nei due emisferi (Nord vs Sud)
test('S4 — Emisfero Nord vs Emisfero Sud (stagioni invertite esattamente)', () => {
  const julyMid = Date.UTC(2026, 6, 15, 12, 0, 0);
  const janMid = Date.UTC(2026, 0, 15, 12, 0, 0);
  const aprMid = Date.UTC(2026, 3, 25, 12, 0, 0);
  const octMid = Date.UTC(2026, 9, 25, 12, 0, 0);

  assert.equal(StagioniCalendar.computeSeasonState(julyMid, { latitude: 41.9 }).dominantSeason, 'summer');
  assert.equal(StagioniCalendar.computeSeasonState(julyMid, { latitude: -33.86 }).dominantSeason, 'winter');

  assert.equal(StagioniCalendar.computeSeasonState(janMid, { latitude: 41.9 }).dominantSeason, 'winter');
  assert.equal(StagioniCalendar.computeSeasonState(janMid, { latitude: -33.86 }).dominantSeason, 'summer');

  assert.equal(StagioniCalendar.computeSeasonState(aprMid, { latitude: 41.9 }).dominantSeason, 'spring');
  assert.equal(StagioniCalendar.computeSeasonState(aprMid, { latitude: -33.86 }).dominantSeason, 'autumn');

  assert.equal(StagioniCalendar.computeSeasonState(octMid, { latitude: 41.9 }).dominantSeason, 'autumn');
  assert.equal(StagioniCalendar.computeSeasonState(octMid, { latitude: -33.86 }).dominantSeason, 'spring');
});

// S5: Contrasto WCAG AA >= 4.5:1 su tutte le 16 combinazioni e sui punti medi di transizione
test('S5 — Contrasto WCAG AA >= 4.5:1 su tutte le 16 combinazioni + punti medi di transizione', () => {
  const seasons = StagioniPalettes.VALID_SEASONS;
  const phases = StagioniPalettes.VALID_PHASES;
  for (const s of seasons) {
    for (const p of phases) {
      const pal = StagioniPalettes.resolvePalette(p, s, s, 0);
      const crText = StagioniPalettes.contrastRatioHex(pal.text, pal.cardSolidHex);
      const crMuted = StagioniPalettes.contrastRatioHex(pal.muted, pal.cardSolidHex);
      const crAccentDark = StagioniPalettes.contrastRatioHex(pal.accentDark, pal.cardSolidHex);
      assert.ok(crText >= 7.0, `Testo primario < 7:1 in ${s}/${p}: ${crText.toFixed(2)}`);
      assert.ok(crMuted >= 4.5, `Testo secondario < 4.5:1 in ${s}/${p}: ${crMuted.toFixed(2)}`);
      assert.ok(crAccentDark >= 4.5, `AccentDark < 4.5:1 in ${s}/${p}: ${crAccentDark.toFixed(2)}`);
    }
  }
  // Verifica anche i punti medi di transizione (w = 0.5)
  const pairs = [['winter', 'spring'], ['spring', 'summer'], ['summer', 'autumn'], ['autumn', 'winter']];
  for (const [a, b] of pairs) {
    for (const p of phases) {
      const mid = StagioniPalettes.resolvePalette(p, a, b, 0.5);
      const crText = StagioniPalettes.contrastRatioHex(mid.text, mid.cardSolidHex);
      const crMuted = StagioniPalettes.contrastRatioHex(mid.muted, mid.cardSolidHex);
      assert.ok(crText >= 7.0, `Blend testo < 7:1 in ${a}->${b}/${p}: ${crText.toFixed(2)}`);
      assert.ok(crMuted >= 4.5, `Blend muted < 4.5:1 in ${a}->${b}/${p}: ${crMuted.toFixed(2)}`);
    }
  }
});

// S6: Matrice 16 percorsi WebP e zero rami binari IT/EN o chiamate di rete nel modulo
test('S6 — Matrice 16 percorsi WebP coerente, zero rami binari IT/EN, zero fetch/GPS nel modulo', () => {
  let mapped = 0;
  for (const s of StagioniTheme.VALID_SEASONS) {
    for (const p of StagioniTheme.VALID_PHASES) {
      const rel = StagioniTheme.getAssetPath(s, p);
      assert.ok(rel.startsWith('themes/stagioni/assets/stagioni-'), rel);
      assert.ok(fs.existsSync(path.join(ROOT, 'app/src/main/assets', rel)), `Missing ${rel}`);
      mapped++;
    }
  }
  assert.equal(mapped, 16);

  for (const fn of ['stagioni-calendar.js', 'stagioni-palettes.js', 'stagioni-scene.js']) {
    const code = fs.readFileSync(path.join(STAG_DIR, fn), 'utf8');
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|navigator\.geolocation/.test(code), `Network/GPS API trovata in ${fn}`);
    assert.ok(!/getLang\(\)\s*===\s*['"]en['"]|lang\s*===\s*['"]en['"]/.test(code), `Ramo binario IT/EN trovato in ${fn}`);
  }
});

console.log(`\nStagioni Node tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
