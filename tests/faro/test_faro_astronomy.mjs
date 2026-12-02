#!/usr/bin/env node
/**
 * Suite di test automatica riproducibile — Tema Faro Fase 1
 * Verifica:
 *   - app/src/main/assets/themes/faro/faro-astronomy.js
 *   - app/src/main/assets/themes/faro/faro-cities.js
 *
 * Comando di esecuzione dalla root del repository:
 *   node tests/faro/test_faro_astronomy.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const astroPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-astronomy.js');
const citiesPath = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro', 'faro-cities.js');

const require = createRequire(import.meta.url);
const FaroAstronomy = require(astroPath);
const FaroCities = require(citiesPath);

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`[FAIL] ${name}`);
    console.error(`       ${err && err.stack ? err.stack : err}`);
  }
}

function hmToMinutes(hm) {
  assert.ok(typeof hm === 'string' && /^\d{2}:\d{2}$/.test(hm), `Invalid HH:MM format: ${hm}`);
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

function assertMinutesClose(actualHM, expectedHM, toleranceMin, label) {
  const diff = Math.abs(hmToMinutes(actualHM) - hmToMinutes(expectedHM));
  assert.ok(
    diff <= toleranceMin,
    `${label}: expected ${expectedHM} (±${toleranceMin}m), got ${actualHM} (diff ${diff}m)`
  );
}

function assertNoNaNDeep(obj, trail = 'root') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `Non-finite number at ${trail}: ${obj}`);
    return;
  }
  if (obj === null || obj === undefined || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoNaNDeep(v, `${trail}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assertNoNaNDeep(v, `${trail}.${k}`);
  }
}

// ---------------------------------------------------------------------------
// Test 1: Effemeridi solari Roma (solstizi, equinozio, durata stagionale)
// ---------------------------------------------------------------------------
runTest('T1 — Effemeridi solari Roma (solstizio estate/inverno, equinozio, variazione stagionale)', () => {
  const roma = FaroCities.getCityById('it-roma');
  assert.ok(roma, 'it-roma must exist');

  // 21 Giugno 2026 (CEST UTC+2): alba ~05:35, tramonto ~20:49
  const summer = FaroAstronomy.getSolarEvents('2026-06-21T12:00:00Z', roma.lat, roma.lon, roma.tz);
  assert.equal(summer.polarState, 'normal');
  assertMinutesClose(summer.sunrise.localHM, '05:35', 3, 'Roma summer sunrise');
  assertMinutesClose(summer.sunset.localHM, '20:49', 3, 'Roma summer sunset');
  assert.ok(summer.daylightMinutes >= 905 && summer.daylightMinutes <= 920, `Unexpected summer daylight: ${summer.daylightMinutes}`);

  // 21 Dicembre 2026 (CET UTC+1): alba ~07:35, tramonto ~16:43
  const winter = FaroAstronomy.getSolarEvents('2026-12-21T12:00:00Z', roma.lat, roma.lon, roma.tz);
  assert.equal(winter.polarState, 'normal');
  assertMinutesClose(winter.sunrise.localHM, '07:35', 3, 'Roma winter sunrise');
  assertMinutesClose(winter.sunset.localHM, '16:43', 3, 'Roma winter sunset');
  assert.ok(winter.daylightMinutes >= 540 && winter.daylightMinutes <= 556, `Unexpected winter daylight: ${winter.daylightMinutes}`);

  // 20 Marzo 2026 (equinozio, CET UTC+1): alba ~06:15, tramonto ~18:23
  const equinox = FaroAstronomy.getSolarEvents('2026-03-20T12:00:00Z', roma.lat, roma.lon, roma.tz);
  assertMinutesClose(equinox.sunrise.localHM, '06:15', 3, 'Roma equinox sunrise');
  assertMinutesClose(equinox.sunset.localHM, '18:23', 3, 'Roma equinox sunset');

  // Ordine cronologico crepuscoli
  assert.ok(summer.astronomicalDawn.utcMs < summer.nauticalDawn.utcMs);
  assert.ok(summer.nauticalDawn.utcMs < summer.civilDawn.utcMs);
  assert.ok(summer.civilDawn.utcMs < summer.sunrise.utcMs);
  assert.ok(summer.sunrise.utcMs < summer.morningGoldenHourEnd.utcMs);
  assert.ok(summer.morningGoldenHourEnd.utcMs < summer.solarNoon.utcMs);
  assert.ok(summer.solarNoon.utcMs < summer.eveningGoldenHourStart.utcMs);
  assert.ok(summer.eveningGoldenHourStart.utcMs < summer.sunset.utcMs);
  assert.ok(summer.sunset.utcMs < summer.civilDusk.utcMs);
  assert.ok(summer.civilDusk.utcMs < summer.nauticalDusk.utcMs);

  // Variazione stagionale > 6 ore
  assert.ok(summer.daylightMinutes - winter.daylightMinutes > 350, 'Expected > 350 min seasonal variation in Rome');
});

// ---------------------------------------------------------------------------
// Test 2: Fusi orari IANA, transizioni DST e ancoraggio data locale
// ---------------------------------------------------------------------------
runTest('T2 — Fusi orari IANA, ora legale (DST) e ancoraggio data civile locale', () => {
  // Roma DST primavera 2026 (cambio domenica 29 marzo 2026)
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes('2026-03-28T12:00:00Z', 'Europe/Rome'), 60);
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes('2026-03-30T12:00:00Z', 'Europe/Rome'), 120);
  // Roma DST autunno 2026 (cambio domenica 25 ottobre 2026)
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes('2026-10-24T12:00:00Z', 'Europe/Rome'), 120);
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes('2026-10-26T12:00:00Z', 'Europe/Rome'), 60);

  // Confronto alba e mezzogiorno solare sui giorni esatti del cambio DST a Roma
  const beforeDst = FaroAstronomy.getSolarEvents('2026-03-28T12:00:00Z', 41.9028, 12.4964, 'Europe/Rome');
  const springDstDay = FaroAstronomy.getSolarEvents('2026-03-29T12:00:00Z', 41.9028, 12.4964, 'Europe/Rome');
  const afterDst = FaroAstronomy.getSolarEvents('2026-03-30T12:00:00Z', 41.9028, 12.4964, 'Europe/Rome');
  const fallDstDay = FaroAstronomy.getSolarEvents('2026-10-25T12:00:00Z', 41.9028, 12.4964, 'Europe/Rome');
  const dstJumpMin = hmToMinutes(afterDst.sunrise.localHM) - hmToMinutes(beforeDst.sunrise.localHM);
  assert.ok(dstJumpMin >= 54 && dstJumpMin <= 62, `Expected ~+57m civil clock shift across DST, got ${dstJumpMin}m`);
  assertMinutesClose(springDstDay.solarNoon.localHM, '13:14', 2, 'Roma exact spring DST solarNoon');
  assertMinutesClose(fallDstDay.solarNoon.localHM, '11:54', 2, 'Roma exact fall DST solarNoon');

  // New York vs Tokyo allo stesso istante UTC (date civili diverse!)
  const instant = '2026-06-21T01:30:00Z';
  const ny = FaroCities.getCityById('us-new-york');
  const tokyo = FaroCities.getCityById('jp-tokyo');
  const nyState = FaroAstronomy.computeSkyState({ date: instant, lat: ny.lat, lon: ny.lon, timeZone: ny.tz });
  const tokyoState = FaroAstronomy.computeSkyState({ date: instant, lat: tokyo.lat, lon: tokyo.lon, timeZone: tokyo.tz });
  assert.equal(nyState.localTime.dateKey, '2026-06-20', 'NY local date must be 2026-06-20');
  assert.equal(tokyoState.localTime.dateKey, '2026-06-21', 'Tokyo local date must be 2026-06-21');
  assert.equal(nyState.solarEvents.dateKey, '2026-06-20');
  assert.equal(tokyoState.solarEvents.dateKey, '2026-06-21');
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes(instant, 'Asia/Tokyo'), 540);
  assert.equal(FaroAstronomy.getTimeZoneOffsetMinutes(instant, 'America/New_York'), -240);

  // Fuso invalido non lancia eccezioni e ripiega in modo sicuro
  assert.equal(FaroAstronomy.isValidTimeZone('Mars/Olympus'), false);
  const safeTz = FaroAstronomy.resolveSafeTimeZone('Mars/Olympus');
  assert.ok(FaroAstronomy.isValidTimeZone(safeTz));
});

// ---------------------------------------------------------------------------
// Test 3: Emisfero Sud (stagioni invertite, sole a Nord, luna ribaltata)
// ---------------------------------------------------------------------------
runTest('T3 — Emisfero Sud (Sydney & Ushuaia: stagioni invertite, azimut Nord, falce lunare)', () => {
  const sydney = FaroCities.getCityById('au-sydney');
  const ushuaia = FaroCities.getCityById('ar-ushuaia');

  const sydDec = FaroAstronomy.getSolarEvents('2026-12-21T02:00:00Z', sydney.lat, sydney.lon, sydney.tz);
  const sydJun = FaroAstronomy.getSolarEvents('2026-06-21T02:00:00Z', sydney.lat, sydney.lon, sydney.tz);
  assert.ok(sydDec.daylightMinutes > 840, `Sydney Dec daylight should be >14h, got ${sydDec.daylightMinutes}`);
  assert.ok(sydJun.daylightMinutes < 610, `Sydney Jun daylight should be <10h10m, got ${sydJun.daylightMinutes}`);
  assertMinutesClose(sydDec.sunrise.localHM, '05:40', 4, 'Sydney Dec sunrise (AEDT)');
  assertMinutesClose(sydDec.sunset.localHM, '20:06', 4, 'Sydney Dec sunset (AEDT)');

  // Ushuaia (-54.8°S): grande escursione stagionale invertita
  const ushDec = FaroAstronomy.getSolarEvents('2026-12-21T15:00:00Z', ushuaia.lat, ushuaia.lon, ushuaia.tz);
  const ushJun = FaroAstronomy.getSolarEvents('2026-06-21T15:00:00Z', ushuaia.lat, ushuaia.lon, ushuaia.tz);
  assert.ok(ushDec.daylightMinutes > 1000, `Ushuaia Dec daylight should be >16h40m, got ${ushDec.daylightMinutes}`);
  assert.ok(ushJun.daylightMinutes < 450, `Ushuaia Jun daylight should be <7h30m, got ${ushJun.daylightMinutes}`);

  // Al mezzogiorno solare a Sydney, il sole è a NORD (azimut vicino a 0°/360°), non a Sud (180°)
  const sydNoonPos = FaroAstronomy.getSolarPosition(sydJun.solarNoon.utcMs, sydney.lat, sydney.lon);
  assert.ok(sydNoonPos.azimuthDeg < 15 || sydNoonPos.azimuthDeg > 345, `Expected North azimuth at Sydney noon, got ${sydNoonPos.azimuthDeg}`);

  // Al mezzogiorno solare a Roma, il sole è a SUD (azimut vicino a 180°)
  const romaJun = FaroAstronomy.getSolarEvents('2026-06-21T12:00:00Z', 41.9028, 12.4964, 'Europe/Rome');
  const romaNoonPos = FaroAstronomy.getSolarPosition(romaJun.solarNoon.utcMs, 41.9028, 12.4964);
  assert.ok(Math.abs(romaNoonPos.azimuthDeg - 180) < 15, `Expected South azimuth at Rome noon, got ${romaNoonPos.azimuthDeg}`);

  // Flag orientamento falce lunare
  const moonSouth = FaroAstronomy.getLunarPosition('2026-06-21T12:00:00Z', sydney.lat, sydney.lon);
  const moonNorth = FaroAstronomy.getLunarPosition('2026-06-21T12:00:00Z', 41.9028, 12.4964);
  assert.equal(moonSouth.southernHemisphereFlip, true);
  assert.equal(moonNorth.southernHemisphereFlip, false);
});

// ---------------------------------------------------------------------------
// Test 4: Casi polari estremi (giorno polare e notte polare, zero NaN)
// ---------------------------------------------------------------------------
runTest('T4 — Casi polari estremi (Tromsø, Longyearbyen, ±89.99° senza NaN)', () => {
  const tromso = FaroCities.getCityById('no-tromso');
  const svalbard = FaroCities.getCityById('sj-longyearbyen');

  // Giorno polare a Tromsø (21 giugno)
  const tromsoSummer = FaroAstronomy.getSolarEvents('2026-06-21T12:00:00Z', tromso.lat, tromso.lon, tromso.tz);
  assert.equal(tromsoSummer.polarState, 'polar_day');
  assert.equal(tromsoSummer.daylightMinutes, 1440);
  assert.equal(tromsoSummer.sunrise, null);
  assert.equal(tromsoSummer.sunset, null);
  assertNoNaNDeep(tromsoSummer, 'tromsoSummer');

  // Verifica 24 ore di giorno polare: mai notte, mai NaN
  for (let h = 0; h < 24; h++) {
    const dt = `2026-06-21T${String(h).padStart(2, '0')}:00:00Z`;
    const st = FaroAstronomy.computeSkyState({ date: dt, lat: tromso.lat, lon: tromso.lon, timeZone: tromso.tz });
    assertNoNaNDeep(st, `tromsoSummer@${h}h`);
    assert.notEqual(st.skyPhase, 'night', `Tromsø summer at ${h}h UTC should never be night`);
    assert.ok(st.solarPosition.apparentElevationDeg > 0, `Midnight sun should stay above horizon at ${h}h`);
  }

  // Notte polare a Longyearbyen (21 dicembre): sole sempre sotto -10° -> sempre 'night', zero NaN
  const svalWinter = FaroAstronomy.getSolarEvents('2026-12-21T12:00:00Z', svalbard.lat, svalbard.lon, svalbard.tz);
  assert.equal(svalWinter.polarState, 'polar_night');
  assert.equal(svalWinter.daylightMinutes, 0);
  assert.equal(svalWinter.sunrise, null);
  assert.equal(svalWinter.sunset, null);
  assertNoNaNDeep(svalWinter, 'svalWinter');

  for (let h = 0; h < 24; h++) {
    const dt = `2026-12-21T${String(h).padStart(2, '0')}:00:00Z`;
    const st = FaroAstronomy.computeSkyState({ date: dt, lat: svalbard.lat, lon: svalbard.lon, timeZone: svalbard.tz });
    assertNoNaNDeep(st, `svalWinter@${h}h`);
    assert.equal(st.skyPhase, 'night', `Longyearbyen winter solstice at ${h}h UTC must stay night`);
  }

  // Estremi geografici ±89.99°
  const northPole = FaroAstronomy.computeSkyState({ date: '2026-06-21T12:00:00Z', lat: 90, lon: 0, timeZone: 'UTC' });
  const southPole = FaroAstronomy.computeSkyState({ date: '2026-06-21T12:00:00Z', lat: -90, lon: 0, timeZone: 'UTC' });
  assertNoNaNDeep(northPole, 'northPole');
  assertNoNaNDeep(southPole, 'southPole');
  assert.equal(northPole.skyPhase, 'day');
  assert.equal(southPole.skyPhase, 'night');
});

// ---------------------------------------------------------------------------
// Test 5: Le 4 fasi cielo sono guidate da astronomia reale (NON orari fissi)
// ---------------------------------------------------------------------------
runTest('T5 — Sequenza astronomica Alba/Giorno/Tramonto/Notte (non orari arbitrari) e pesi continui', () => {
  const roma = FaroCities.getCityById('it-roma');

  function collectPhaseSequence(dateYMD) {
    const startUtc = FaroAstronomy.localDateTimeToUtcMs(
      Number(dateYMD.slice(0, 4)),
      Number(dateYMD.slice(5, 7)),
      Number(dateYMD.slice(8, 10)),
      0, 0, 0, roma.tz
    );
    const seq = [];
    for (let m = 0; m < 1440; m += 10) {
      const st = FaroAstronomy.computeSkyState({
        date: startUtc + m * 60000,
        lat: roma.lat,
        lon: roma.lon,
        timeZone: roma.tz
      });
      assertNoNaNDeep(st);
      const wSum = st.weights.dawn + st.weights.day + st.weights.dusk + st.weights.night;
      assert.ok(Math.abs(wSum - 1.0) < 1e-6, `Weights must sum to 1, got ${wSum}`);
      if (seq.length === 0 || seq[seq.length - 1] !== st.skyPhase) {
        seq.push(st.skyPhase);
      }
    }
    return seq;
  }

  assert.deepEqual(collectPhaseSequence('2026-06-21'), ['night', 'dawn', 'day', 'dusk', 'night']);
  assert.deepEqual(collectPhaseSequence('2026-12-21'), ['night', 'dawn', 'day', 'dusk', 'night']);

  // Stessa ora civile locale (18:30 a Roma): GIORNO a giugno vs NOTTE a dicembre!
  const june1830 = FaroAstronomy.localDateTimeToUtcMs(2026, 6, 21, 18, 30, 0, roma.tz);
  const dec1830 = FaroAstronomy.localDateTimeToUtcMs(2026, 12, 21, 18, 30, 0, roma.tz);
  const stJune = FaroAstronomy.computeSkyState({ date: june1830, lat: roma.lat, lon: roma.lon, timeZone: roma.tz });
  const stDec = FaroAstronomy.computeSkyState({ date: dec1830, lat: roma.lat, lon: roma.lon, timeZone: roma.tz });
  assert.equal(stJune.skyPhase, 'day', 'Roma 18:30 in June MUST be day');
  assert.equal(stDec.skyPhase, 'night', 'Roma 18:30 in December MUST be night');
  assert.equal(stJune.atmosphere.beamIntensity, 0, 'Lighthouse beam off in full daylight');
  assert.equal(stDec.atmosphere.beamIntensity, 1, 'Lighthouse beam full at night');
});

// ---------------------------------------------------------------------------
// Test 6: Fasi lunari reali (Meeus) e indipendenza dalla fase del cielo
// ---------------------------------------------------------------------------
runTest('T6 — Fasi lunari reali su date astronomiche 2026 e indipendenza dalla fase del cielo', () => {
  // Date astronomiche verificate 2026 (UTC):
  // Luna piena: 2026-01-03 10:03 UTC
  const full1 = FaroAstronomy.getLunarPhase('2026-01-03T10:03:00Z');
  assert.equal(full1.key, 'full_moon', `Expected full_moon, got ${full1.key} (phase=${full1.phase})`);
  assert.ok(full1.illumination >= 0.98, `Expected illumination >= 0.98, got ${full1.illumination}`);

  // Luna nuova: 2026-01-18 19:52 UTC
  const new1 = FaroAstronomy.getLunarPhase('2026-01-18T19:52:00Z');
  assert.equal(new1.key, 'new_moon', `Expected new_moon, got ${new1.key} (phase=${new1.phase})`);
  assert.ok(new1.illumination <= 0.02, `Expected illumination <= 0.02, got ${new1.illumination}`);

  // Primo quarto: 2026-01-26 04:47 UTC
  const fq1 = FaroAstronomy.getLunarPhase('2026-01-26T04:47:00Z');
  assert.equal(fq1.key, 'first_quarter', `Expected first_quarter, got ${fq1.key} (phase=${fq1.phase})`);
  assert.equal(fq1.isWaxing, true);
  assert.ok(Math.abs(fq1.illumination - 0.5) < 0.05, `Expected ~0.50 illumination, got ${fq1.illumination}`);

  // Luna piena successiva: 2026-02-01 22:09 UTC
  const full2 = FaroAstronomy.getLunarPhase('2026-02-01T22:09:00Z');
  assert.equal(full2.key, 'full_moon', `Expected full_moon, got ${full2.key}`);
  assert.ok(full2.illumination >= 0.98);

  // Ultimo quarto: 2026-02-09 12:43 UTC
  const lq1 = FaroAstronomy.getLunarPhase('2026-02-09T12:43:00Z');
  assert.equal(lq1.key, 'last_quarter', `Expected last_quarter, got ${lq1.key} (phase=${lq1.phase})`);
  assert.equal(lq1.isWaxing, false);
  assert.ok(Math.abs(lq1.illumination - 0.5) < 0.05);

  // Indipendenza totale dalla fase del cielo: stesso istante UTC su 3 città con fasi cielo diverse!
  const t = '2026-01-03T10:03:00Z';
  const roma = FaroCities.getCityById('it-roma');
  const tokyo = FaroCities.getCityById('jp-tokyo');
  const ny = FaroCities.getCityById('us-new-york');
  const sRoma = FaroAstronomy.computeSkyState({ date: t, lat: roma.lat, lon: roma.lon, timeZone: roma.tz });
  const sTokyo = FaroAstronomy.computeSkyState({ date: t, lat: tokyo.lat, lon: tokyo.lon, timeZone: tokyo.tz });
  const sNy = FaroAstronomy.computeSkyState({ date: t, lat: ny.lat, lon: ny.lon, timeZone: ny.tz });

  assert.equal(sRoma.skyPhase, 'day');
  assert.equal(sTokyo.skyPhase, 'night');
  assert.equal(sNy.skyPhase, 'night');
  assert.deepEqual(sRoma.lunarPhase, sTokyo.lunarPhase, 'Lunar phase must be identical between day (Rome) and night (Tokyo)');
  assert.deepEqual(sRoma.lunarPhase, sNy.lunarPhase, 'Lunar phase must be independent of location & sky phase');
});

// ---------------------------------------------------------------------------
// Test 7: Integrità completa del catalogo città (>=250 città, IANA e calcolo zero NaN)
// ---------------------------------------------------------------------------
runTest('T7 — Integrità catalogo città offline (>= 250 città, ID univoci, coordinate e fusi IANA verificati)', () => {
  assert.ok(FaroCities.COUNT >= 250, `Expected >= 250 cities, got ${FaroCities.COUNT}`);
  assert.equal(FaroCities.CITIES.length, FaroCities.COUNT);

  const ids = new Set();
  let northCount = 0;
  let southCount = 0;
  for (const city of FaroCities.CITIES) {
    assert.ok(!ids.has(city.id), `Duplicate city id: ${city.id}`);
    ids.add(city.id);
    assert.equal(FaroCities.validateCityRecord(city), true, `Invalid city record: ${city.id}`);
    assert.equal(FaroAstronomy.isValidTimeZone(city.tz), true, `Invalid IANA timezone for ${city.id}: ${city.tz}`);
    if (city.lat >= 0) northCount++;
    else southCount++;

    // Verifica esecuzione motore astronomico su ogni singola città del catalogo
    const st = FaroAstronomy.computeSkyState({
      date: '2026-06-21T12:00:00Z',
      lat: city.lat,
      lon: city.lon,
      timeZone: city.tz
    });
    assertNoNaNDeep(st, `city:${city.id}`);
  }
  assert.ok(northCount >= 200, `Expected strong northern coverage, got ${northCount}`);
  assert.ok(southCount >= 20, `Expected southern hemisphere coverage, got ${southCount}`);
});

// ---------------------------------------------------------------------------
// Test 8: Ricerca accent-insensitive, alias IT/EN, omonimie e nearest city offline
// ---------------------------------------------------------------------------
runTest('T8 — Ricerca accent-insensitive, alias bilingui, disambiguazione omonimie e città più vicina', () => {
  // Accent-insensitive
  assert.equal(FaroCities.searchCities('forli')[0].id, 'it-forli');
  assert.equal(FaroCities.searchCities('FORLÌ')[0].id, 'it-forli');
  assert.equal(FaroCities.searchCities('tromso')[0].id, 'no-tromso');
  assert.equal(FaroCities.searchCities('sao paulo')[0].id, 'br-sao-paulo');
  assert.equal(FaroCities.searchCities('bogota')[0].id, 'co-bogota');
  assert.equal(FaroCities.searchCities('malaga')[0].id, 'es-malaga');
  assert.equal(FaroCities.searchCities('aquila')[0].id, 'it-laquila');

  // Alias bilingui IT/EN
  assert.equal(FaroCities.searchCities('Rome')[0].id, 'it-roma');
  assert.equal(FaroCities.searchCities('Londra')[0].id, 'gb-london');
  assert.equal(FaroCities.searchCities('Zurigo')[0].id, 'ch-zurich');
  assert.equal(FaroCities.searchCities('Monaco di Baviera')[0].id, 'de-munich');
  assert.equal(FaroCities.searchCities('Florence')[0].id, 'it-firenze');

  // Omonimie: devono esistere gruppi omonimi e ciascuno deve avere etichetta disambiguata
  const homonyms = FaroCities.getHomonymGroups();
  assert.ok(homonyms.size >= 8, `Expected >= 8 homonym groups, got ${homonyms.size}`);

  const cordobas = FaroCities.searchCities('cordoba');
  const cordobaIds = cordobas.map(c => c.id);
  assert.ok(cordobaIds.includes('es-cordoba') && cordobaIds.includes('ar-cordoba'), 'Both Córdobas must appear');
  const labelsSet = new Set(cordobas.filter(c => c.id === 'es-cordoba' || c.id === 'ar-cordoba').map(c => c.displayLabel));
  assert.equal(labelsSet.size, 2, 'Homonyms must have distinct display labels');
  assert.ok(cordobas.find(c => c.id === 'es-cordoba').isHomonym === true);

  // Query disambiguata composta
  assert.equal(FaroCities.searchCities('cordoba argentina')[0].id, 'ar-cordoba');
  assert.equal(FaroCities.searchCities('cordoba spagna')[0].id, 'es-cordoba');
  assert.equal(FaroCities.searchCities('london ontario')[0].id, 'ca-london-on');
  assert.equal(FaroCities.searchCities('san jose costa rica')[0].id, 'cr-san-jose');
  assert.equal(FaroCities.searchCities('san jose california')[0].id, 'us-san-jose');
  assert.equal(FaroCities.searchCities('valencia venezuela')[0].id, 've-valencia');

  // Nearest city offline (Haversine)
  const nearRome = FaroCities.findNearestCity(41.89, 12.49);
  assert.ok(nearRome && nearRome.city.id === 'it-roma' && nearRome.distanceKm < 5);
  assert.equal(FaroCities.findNearestCity(0, 0, 10), null, 'maxDistanceKm filter respected');
});

// ---------------------------------------------------------------------------
// Test 9: Verifica 100% offline e caricabilità in contesto browser/WebView
// ---------------------------------------------------------------------------
runTest('T9 — Zero chiamate di rete e caricabilità pulita su window (WebView)', () => {
  const astroSrc = fs.readFileSync(astroPath, 'utf8');
  const citiesSrc = fs.readFileSync(citiesPath, 'utf8');
  for (const [label, src] of [['faro-astronomy.js', astroSrc], ['faro-cities.js', citiesSrc]]) {
    assert.ok(!/\bfetch\s*\(/.test(src), `${label} must not call fetch()`);
    assert.ok(!/XMLHttpRequest|WebSocket/.test(src), `${label} must not use XHR/WebSocket`);
    assert.ok(!/https?:\/\//i.test(src), `${label} must not contain external URLs`);
  }

  // Simula esecuzione come <script src="..."> dentro Android WebView
  const browserSandbox = { Intl, Date, Math, Object, Array, Map, Set, Number, String, Boolean, RegExp, JSON };
  browserSandbox.window = browserSandbox;
  browserSandbox.globalThis = browserSandbox;
  const ctx = vm.createContext(browserSandbox);
  vm.runInContext(astroSrc, ctx, { filename: 'faro-astronomy.js' });
  vm.runInContext(citiesSrc, ctx, { filename: 'faro-cities.js' });

  assert.ok(ctx.window.FaroAstronomy && typeof ctx.window.FaroAstronomy.computeSkyState === 'function');
  assert.ok(ctx.window.FaroCities && ctx.window.FaroCities.COUNT >= 250);
  const sample = ctx.window.FaroAstronomy.computeSkyState({
    date: '2026-06-21T10:00:00Z',
    lat: 41.9028,
    lon: 12.4964,
    timeZone: 'Europe/Rome'
  });
  assert.equal(sample.skyPhase, 'day');
});

console.log(`\nRISULTATO FASE 1: ${passed} PASS, ${failed} FAIL (${passed + failed} totali)`);
if (failed > 0) {
  process.exit(1);
}
