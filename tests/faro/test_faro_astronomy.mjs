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

// ---------------------------------------------------------------------------
// Test 10 (Fase 3A): Scale temporali UT1/TT e Tempo Siderale (GMST / LST)
// ---------------------------------------------------------------------------
runTest('T10 — Fase 3A: Scale temporali (Delta-T, JD_TT) e Tempo Siderale (Meeus Ex. 12.a/12.b, 6h sideree)', () => {
  // Delta-T 2026 ~ 69.2 s
  const dt2026 = FaroAstronomy.estimateDeltaTSeconds('2026-06-21T12:00:00Z');
  assert.ok(dt2026 >= 68.0 && dt2026 <= 72.0, `Unexpected Delta-T 2026: ${dt2026}`);
  const jdUtc = FaroAstronomy.toJulianDay(Date.parse('2026-06-21T12:00:00Z'));
  const jdTT = FaroAstronomy.toJulianDayTT('2026-06-21T12:00:00Z');
  assert.ok(Math.abs((jdTT - jdUtc) * 86400 - dt2026) < 1e-3);

  // J2000.0: GMST = 280.46061837°
  const gmstJ2000 = FaroAstronomy.getGreenwichSiderealTimeDeg('2000-01-01T12:00:00Z');
  assert.ok(Math.abs(gmstJ2000 - 280.46061837) < 1e-5, `J2000 GMST mismatch: ${gmstJ2000}`);

  // Meeus Example 12.a: 1987-04-10 00:00:00 UT -> 13h 10m 46.3668s = 197.693195°
  const gmst12a = FaroAstronomy.getGreenwichSiderealTimeDeg('1987-04-10T00:00:00Z');
  assert.ok(Math.abs(gmst12a - 197.693195) < 0.001, `Meeus 12.a GMST mismatch: ${gmst12a}`);

  // Meeus Example 12.b: 1987-04-10 19:21:00 UT -> 8h 34m 57.0896s = 128.737873°
  const gmst12b = FaroAstronomy.getGreenwichSiderealTimeDeg('1987-04-10T19:21:00Z');
  assert.ok(Math.abs(gmst12b - 128.737873) < 0.001, `Meeus 12.b GMST mismatch: ${gmst12b}`);

  // Avanzamento di 6 ore sideree (~5h 59m 0.98s solari) -> +90.0°
  const t0 = Date.parse('2026-03-20T21:00:00Z');
  const sixSiderealHoursMs = (6 / 1.00273790935) * 3600000;
  const lst0 = FaroAstronomy.getLocalSiderealTimeDeg(t0, 12.4964);
  const lst6 = FaroAstronomy.getLocalSiderealTimeDeg(t0 + sixSiderealHoursMs, 12.4964);
  const deltaLst = ((lst6 - lst0) % 360 + 360) % 360;
  assert.ok(Math.abs(deltaLst - 90.0) < 0.02, `Expected +90.0° in 6h sidereal, got ${deltaLst}`);

  // Longitudini Est vs Ovest (differenza esatta = Δlon)
  const lstEast = FaroAstronomy.getLocalSiderealTimeDeg(t0, 151.2093);
  const lstWest = FaroAstronomy.getLocalSiderealTimeDeg(t0, -74.0060);
  const expectedDiff = ((151.2093 - (-74.0060)) % 360 + 360) % 360;
  const actualDiff = ((lstEast - lstWest) % 360 + 360) % 360;
  assert.ok(Math.abs(actualDiff - expectedDiff) < 1e-6);
});

// ---------------------------------------------------------------------------
// Test 11 (Fase 3A): Precessione J2000 -> Date (Meeus Cap. 21, ortogonalità, poli)
// ---------------------------------------------------------------------------
runTest('T11 — Fase 3A: Precessione J2000 -> Date (Meeus Ex. 21.b, matrice ortogonale, poli celesti)', () => {
  // Matrice a J2000.0 ~ identità
  const mJ2000 = FaroAstronomy.getPrecessionMatrixJ2000ToDate('2000-01-01T12:00:00Z');
  assert.equal(mJ2000.length, 9);
  assert.ok(Math.abs(mJ2000[0] - 1) < 1e-6 && Math.abs(mJ2000[4] - 1) < 1e-6 && Math.abs(mJ2000[8] - 1) < 1e-6);

  // Ortogonalità P^T * P = I nel 2026
  const m2026 = FaroAstronomy.getPrecessionMatrixJ2000ToDate('2026-06-21T12:00:00Z');
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const dot = m2026[r * 3] * m2026[c * 3] + m2026[r * 3 + 1] * m2026[c * 3 + 1] + m2026[r * 3 + 2] * m2026[c * 3 + 2];
      assert.ok(Math.abs(dot - (r === c ? 1 : 0)) < 1e-12, `Precession matrix not orthogonal at (${r},${c}): ${dot}`);
    }
  }

  // Meeus Example 21.b (Theta Persei, pura precessione J2000 -> 2028-11-13.19):
  // RA J2000 = 41.04994167°, Dec J2000 = +49.22846667° -> RA ~ 41.5431°, Dec ~ +49.3492°
  const pTheta = FaroAstronomy.precessEquatorialJ2000ToDate(41.04994167, 49.22846667, '2028-11-13T04:33:36Z');
  assert.ok(Math.abs(pTheta.raDeg - 41.5431) < 0.002, `Theta Persei 2028 RA mismatch: ${pTheta.raDeg}`);
  assert.ok(Math.abs(pTheta.decDeg - 49.3492) < 0.002, `Theta Persei 2028 Dec mismatch: ${pTheta.decDeg}`);

  // Equivalenza data vs matrice precalcolata
  const pByDate = FaroAstronomy.precessEquatorialJ2000ToDate(101.287, -16.716, '2026-06-21T12:00:00Z');
  const pByMat = FaroAstronomy.precessEquatorialJ2000ToDate(101.287, -16.716, m2026);
  assert.ok(Math.abs(pByDate.raDeg - pByMat.raDeg) < 1e-9);
  assert.ok(Math.abs(pByDate.decDeg - pByMat.decDeg) < 1e-9);

  // Nessuna singolarità ai poli celesti (±89.99°)
  const pNorth = FaroAstronomy.precessEquatorialJ2000ToDate(37.95, 89.264, m2026);
  const pSouth = FaroAstronomy.precessEquatorialJ2000ToDate(0, -89.99, m2026);
  assertNoNaNDeep(pNorth, 'precessNorth');
  assertNoNaNDeep(pSouth, 'precessSouth');
  assert.ok(pNorth.decDeg > 89.0 && pNorth.decDeg <= 90.0);
  assert.ok(pSouth.decDeg < -89.0 && pSouth.decDeg >= -90.0);
});

// ---------------------------------------------------------------------------
// Test 12 (Fase 3A): Equatoriale -> Orizzontale, Rifrazione Bennett, Orizzonte & Emisferi
// ---------------------------------------------------------------------------
runTest('T12 — Fase 3A: Alt/Az, rifrazione Bennett, clipping orizzonte ed emisferi Nord/Sud/Equatore/Poli', () => {
  // Rifrazione Bennett: ~34.4' a h_true = -0.567° (orizzonte apparente), ~29' a h_true = 0°, 0° a zenit e sotto -1°
  const refrAppHoriz = FaroAstronomy.atmosphericRefractionBennettDeg(-0.5667) * 60;
  const refrTrueHoriz = FaroAstronomy.atmosphericRefractionBennettDeg(0.0) * 60;
  assert.ok(refrAppHoriz >= 32.5 && refrAppHoriz <= 36.0, `Expected ~34.4' at h=-0.567°, got ${refrAppHoriz}'`);
  assert.ok(refrTrueHoriz >= 27.5 && refrTrueHoriz <= 30.5, `Expected ~29' at h=0°, got ${refrTrueHoriz}'`);
  assert.equal(FaroAstronomy.atmosphericRefractionBennettDeg(90.0), 0.0);
  assert.equal(FaroAstronomy.atmosphericRefractionBennettDeg(-5.0), 0.0);

  // Al meridiano superiore (H = 0°): Alt_geo = 90° - |lat - dec|
  const merSouth = FaroAstronomy.equatorialToHorizontal(100, 10, 41.9, 100, { applyRefraction: false });
  assert.ok(Math.abs(merSouth.altitudeDeg - (90 - Math.abs(41.9 - 10))) < 1e-6);
  assert.ok(Math.abs(merSouth.azimuthDeg - 180) < 1e-6, `Expected South (180°), got ${merSouth.azimuthDeg}`);

  const merNorth = FaroAstronomy.equatorialToHorizontal(100, 70, 41.9, 100, { applyRefraction: false });
  assert.ok(Math.abs(merNorth.altitudeDeg - (90 - Math.abs(41.9 - 70))) < 1e-6);
  assert.ok(merNorth.azimuthDeg < 1e-6 || merNorth.azimuthDeg > 359.999999, `Expected North (0°), got ${merNorth.azimuthDeg}`);

  // Sorge esattamente a Est (90°) e tramonta esattamente a Ovest (270°) all'Equatore (lat=0, dec=0)
  const risingEq = FaroAstronomy.equatorialToHorizontal(90, 0, 0, 0, { applyRefraction: false }); // H = -90°
  const settingEq = FaroAstronomy.equatorialToHorizontal(270, 0, 0, 0, { applyRefraction: false }); // H = +90°
  assert.ok(Math.abs(risingEq.altitudeDeg) < 1e-6 && Math.abs(risingEq.azimuthDeg - 90) < 1e-6);
  assert.ok(Math.abs(settingEq.altitudeDeg) < 1e-6 && Math.abs(settingEq.azimuthDeg - 270) < 1e-6);

  // Emisfero Nord (Roma 41.9°N) vs Emisfero Sud (Sydney -33.87°S) su coordinate polari matematiche:
  // Punto Nord (Dec=+89.26°) e Punto Sud (Dec=-63.1°) su tutte le 24 ore siderali
  for (let lst = 0; lst < 360; lst += 30) {
    const northFromRome = FaroAstronomy.equatorialToHorizontal(38, 89.26, 41.9028, lst);
    const southFromRome = FaroAstronomy.equatorialToHorizontal(186.6, -63.1, 41.9028, lst);
    assert.equal(northFromRome.isAboveHorizon, true, 'Dec +89.26° must stay circumpolar in Rome');
    assert.ok(Math.abs(northFromRome.altitudeDeg - 41.9) < 1.0);
    assert.equal(southFromRome.isAboveHorizon, false, 'Dec -63.1° must stay always below horizon in Rome');

    const northFromSydney = FaroAstronomy.equatorialToHorizontal(38, 89.26, -33.8688, lst);
    const southFromSydney = FaroAstronomy.equatorialToHorizontal(186.6, -63.1, -33.8688, lst);
    assert.equal(northFromSydney.isAboveHorizon, false, 'Dec +89.26° must stay always below horizon in Sydney');
    assert.equal(southFromSydney.isAboveHorizon, true, 'Dec -63.1° must stay circumpolar in Sydney');
    assert.ok(southFromSydney.azimuthDeg > 140 && southFromSydney.azimuthDeg < 220);

    // Oggetto equatoriale (Dec=0°) culmina a Sud a Roma e a Nord a Sydney
    const eqCulmRome = FaroAstronomy.equatorialToHorizontal(lst, 0, 41.9028, lst);
    const eqCulmSyd = FaroAstronomy.equatorialToHorizontal(lst, 0, -33.8688, lst);
    assert.ok(Math.abs(eqCulmRome.azimuthDeg - 180) < 1e-4);
    assert.ok(eqCulmSyd.azimuthDeg < 1e-4 || eqCulmSyd.azimuthDeg > 359.9999);
  }

  // Estremi Equatore (Quito -0.18°) e Poli (±89.9°): zero NaN
  for (const lat of [-89.9, -0.18, 69.65, 89.9]) {
    const h = FaroAstronomy.equatorialToHorizontal(123.4, -23.5, lat, 210.0);
    assertNoNaNDeep(h, `equatorialToHorizontal@lat=${lat}`);
  }

  // Clipping sferico sull'orizzonte (h = 0°)
  const segBothAbove = FaroAstronomy.clipHorizontalSegmentToHorizon({ altitudeDeg: 10, azimuthDeg: 90 }, { altitudeDeg: 30, azimuthDeg: 120 });
  assert.equal(segBothAbove.visible, true);
  assert.equal(segBothAbove.clipped, false);

  const segBothBelow = FaroAstronomy.clipHorizontalSegmentToHorizon({ altitudeDeg: -10, azimuthDeg: 90 }, { altitudeDeg: -30, azimuthDeg: 120 });
  assert.equal(segBothBelow.visible, false);

  const segCrossing = FaroAstronomy.clipHorizontalSegmentToHorizon({ altitudeDeg: 20, azimuthDeg: 90 }, { altitudeDeg: -20, azimuthDeg: 90 });
  assert.equal(segCrossing.visible, true);
  assert.equal(segCrossing.clipped, true);
  assert.ok(Math.abs(segCrossing.end.altitudeDeg) < 1e-4, `Clipped endpoint must sit at h=0°, got ${segCrossing.end.altitudeDeg}`);
  assert.ok(Math.abs(segCrossing.end.azimuthDeg - 90) < 1e-4);
});

// ---------------------------------------------------------------------------
// Test 13 (Fase 3A): Fusi orari, DST e anni bisestili (invarianza istante UTC)
// ---------------------------------------------------------------------------
runTest('T13 — Fase 3A: Invarianza al fuso orario, transizioni DST e anni bisestili (2024/2028)', () => {
  // Stesso istante fisico UTC espresso in ISO Z, +02:00 (CEST) e -04:00 (EDT)
  const isoUtc = '2026-06-21T20:00:00Z';
  const isoRome = '2026-06-21T22:00:00+02:00';
  const isoNy = '2026-06-21T16:00:00-04:00';

  const pUtc = FaroAstronomy.getPlanetPositions(isoUtc, 41.9028, 12.4964);
  const pRome = FaroAstronomy.getPlanetPositions(isoRome, 41.9028, 12.4964);
  const pNy = FaroAstronomy.getPlanetPositions(isoNy, 41.9028, 12.4964);
  for (let i = 0; i < 5; i++) {
    assert.ok(Math.abs(pUtc[i].altitudeDeg - pRome[i].altitudeDeg) < 1e-9);
    assert.ok(Math.abs(pUtc[i].azimuthDeg - pNy[i].azimuthDeg) < 1e-9);
  }

  // Anni bisestili (29 febbraio 2024 e 2028) + giorni esatti cambio DST
  for (const dt of ['2024-02-29T23:59:59Z', '2028-02-29T00:00:01Z', '2026-03-29T01:30:00Z', '2026-10-25T01:30:00Z']) {
    assertNoNaNDeep(FaroAstronomy.getPlanetPositions(dt, 41.9028, 12.4964), `planets@${dt}`);
    assertNoNaNDeep(FaroAstronomy.getLunarPosition(dt, 41.9028, 12.4964), `moon@${dt}`);
    assertNoNaNDeep(FaroAstronomy.getMilkyWayHorizontalPath(dt, 41.9028, 12.4964), `mw@${dt}`);
  }
});

// ---------------------------------------------------------------------------
// Test 14 (Fase 3A): Parallasse topocentrica lunare, distanza e angolo terminatore
// ---------------------------------------------------------------------------
runTest('T14 — Fase 3A: Parallasse topocentrica lunare (~0.9°-1.0°), distanza e orientamento terminatore', () => {
  // 2026-01-03: Luna piena vicino al perigeo (~363.600 km, parallasse ~1.00°)
  const moonPerigee = FaroAstronomy.getLunarPosition('2026-01-03T20:00:00Z', 41.9028, 12.4964);
  assertNoNaNDeep(moonPerigee, 'moonPerigee');
  assert.ok(moonPerigee.distanceKm >= 355000 && moonPerigee.distanceKm <= 372000, `Unexpected perigee distance: ${moonPerigee.distanceKm}`);
  assert.ok(moonPerigee.horizontalParallaxDeg >= 0.96 && moonPerigee.horizontalParallaxDeg <= 1.03);
  // La parallasse topocentrica abbassa sempre l'altitudine rispetto a quella geocentrica
  const parallaxShift = moonPerigee.geocentricAltitudeDeg - moonPerigee.topocentricAltitudeDeg;
  const expectedShift = moonPerigee.horizontalParallaxDeg * Math.cos(moonPerigee.geocentricAltitudeDeg * Math.PI / 180);
  assert.ok(parallaxShift > 0.2 && Math.abs(parallaxShift - expectedShift) < 0.03,
    `Topocentric parallax shift mismatch: actual=${parallaxShift}, expected~${expectedShift}`);
  assert.equal(moonPerigee.altitudeDeg, moonPerigee.topocentricAltitudeDeg);
  assert.ok(moonPerigee.apparentAltitudeDeg >= moonPerigee.topocentricAltitudeDeg);

  // Verifica fase lunare arricchita
  const phase = FaroAstronomy.getLunarPhase('2026-01-03T10:03:00Z');
  assert.ok(Number.isFinite(phase.phaseAngleDeg) && Number.isFinite(phase.distanceKm));

  // Coerenza emisfero Nord vs Sud su angolo del lembo illuminato rispetto allo zenit
  const mNorth = FaroAstronomy.getLunarPosition('2026-01-26T18:00:00Z', 41.9028, 12.4964);
  const mSouth = FaroAstronomy.getLunarPosition('2026-01-26T18:00:00Z', -33.8688, 12.4964);
  assertNoNaNDeep(mNorth, 'mNorth');
  assertNoNaNDeep(mSouth, 'mSouth');
  assert.notEqual(Math.round(mNorth.zenithBrightLimbAngleDeg), Math.round(mSouth.zenithBrightLimbAngleDeg));
});

// ---------------------------------------------------------------------------
// Test 15 (Fase 3A): 5 Pianeti NASA/JPL Standish 1992 (eventi 2026 + Table 2)
// ---------------------------------------------------------------------------
runTest('T15 — Fase 3A: 5 pianeti NASA/JPL Standish offline (eventi 2026 documentati + fallback Table 2a/2b)', () => {
  // 1) Congiunzione Venere-Giove: 2026-06-09 12:35 UTC (stessa RA, separazione ~1°38' = 1.63°, mag V~-4.0, J~-1.9)
  const conj = FaroAstronomy.getPlanetPositions('2026-06-09T12:35:00Z', 41.9028, 12.4964);
  assert.equal(conj.length, 5);
  assertNoNaNDeep(conj, 'planets2026Conj');
  const venusConj = conj.find(p => p.id === 'venus');
  const jupConj = conj.find(p => p.id === 'jupiter');
  assert.equal(venusConj.tableUsed, 'JPL_TABLE_1');
  assert.equal(venusConj.inValidityRange, true);
  assert.ok(Math.abs(venusConj.raDeg - jupConj.raDeg) < 0.25, `Venus-Jupiter conjunction dRA too large: ${venusConj.raDeg - jupConj.raDeg}`);
  assert.ok(Math.abs((venusConj.decDeg - jupConj.decDeg) - 1.633) < 0.25, `Venus-Jupiter dDec expected ~+1.63°, got ${venusConj.decDeg - jupConj.decDeg}`);
  assert.ok(Math.abs(venusConj.magnitude - (-4.0)) < 0.3, `Venus mag mismatch: ${venusConj.magnitude}`);
  assert.ok(Math.abs(jupConj.magnitude - (-1.9)) < 0.3, `Jupiter mag mismatch: ${jupConj.magnitude}`);

  // 2) Opposizione di Saturno: 2026-10-04 12:00 UTC (distanza ~8.43 AU, elongazione > 175°)
  const satOpp = FaroAstronomy.getPlanetPositions('2026-10-04T12:00:00Z', 41.9028, 12.4964).find(p => p.id === 'saturn');
  assert.ok(satOpp.elongationDeg >= 175.0, `Saturn opposition elongation expected >=175°, got ${satOpp.elongationDeg}`);
  assert.ok(Math.abs(satOpp.distanceAu - 8.43) < 0.12, `Saturn opposition distance expected ~8.43 AU, got ${satOpp.distanceAu}`);

  // 3) Massima elongazione Est di Venere: 2026-08-14 (~45.9°, mag ~-4.3)
  const venGee = FaroAstronomy.getPlanetPositions('2026-08-14T12:00:00Z', 41.9028, 12.4964).find(p => p.id === 'venus');
  assert.ok(Math.abs(venGee.elongationDeg - 45.9) < 0.8, `Venus GEE elongation expected ~45.9°, got ${venGee.elongationDeg}`);

  // 4) Congiunzione inferiore di Venere: 2026-10-23 (elongazione < 8°, distanza < 0.30 AU)
  const venInf = FaroAstronomy.getPlanetPositions('2026-10-23T12:00:00Z', 41.9028, 12.4964).find(p => p.id === 'venus');
  assert.ok(venInf.elongationDeg < 8.0 && venInf.distanceAu < 0.30);

  // 5) Opposizione Giove (2026-01-10) & Congiunzione superiore Giove (2026-07-29)
  const jupOpp = FaroAstronomy.getPlanetPositions('2026-01-10T12:00:00Z', 41.9028, 12.4964).find(p => p.id === 'jupiter');
  const jupSup = FaroAstronomy.getPlanetPositions('2026-07-29T12:00:00Z', 41.9028, 12.4964).find(p => p.id === 'jupiter');
  assert.ok(jupOpp.elongationDeg > 177.0, `Jupiter opposition elongation: ${jupOpp.elongationDeg}`);
  assert.ok(jupSup.elongationDeg < 2.0, `Jupiter superior conjunction elongation: ${jupSup.elongationDeg}`);

  // 6) Fallback automatico su Table 2a + 2b fuori 1800-2050 (es. 2075 e 1750)
  const p2075 = FaroAstronomy.getPlanetPositions('2075-06-21T12:00:00Z', 41.9028, 12.4964);
  const p1750 = FaroAstronomy.getPlanetPositions('1750-06-21T12:00:00Z', 41.9028, 12.4964);
  assertNoNaNDeep(p2075, 'planets2075');
  assertNoNaNDeep(p1750, 'planets1750');
  assert.equal(p2075[0].tableUsed, 'JPL_TABLE_2');
  assert.equal(p2075[0].inValidityRange, true);
  assert.equal(p1750[4].tableUsed, 'JPL_TABLE_2');
  assert.equal(p1750[4].inValidityRange, true);
});

// ---------------------------------------------------------------------------
// Test 16 (Fase 3A): Via Lattea procedurale IAU 1958 (Nord vs Sud e clipping)
// ---------------------------------------------------------------------------
runTest('T16 — Fase 3A: Via Lattea procedurale IAU 1958 (Centro Galattico, emisferi Nord/Sud, clipping orizzonte)', () => {
  // Centro Galattico (l=0°, b=0°) -> RA ~ 266.405° (17h45m37s), Dec ~ -28.936°
  const gc = FaroAstronomy.galacticToEquatorialJ2000(0, 0);
  assert.ok(Math.abs(gc.raDeg - 266.405) < 0.05, `Galactic Center RA mismatch: ${gc.raDeg}`);
  assert.ok(Math.abs(gc.decDeg - (-28.936)) < 0.05, `Galactic Center Dec mismatch: ${gc.decDeg}`);

  // Anticentro (l=180°, b=0°) -> RA ~ 86.405°, Dec ~ +28.936°
  const ac = FaroAstronomy.galacticToEquatorialJ2000(180, 0);
  assert.ok(Math.abs(ac.raDeg - 86.405) < 0.05);
  assert.ok(Math.abs(ac.decDeg - 28.936) < 0.05);

  // Polo Nord Galattico (b=+90°) -> RA ~ 192.859°, Dec ~ +27.128°
  const ngp = FaroAstronomy.galacticToEquatorialJ2000(0, 90);
  assert.ok(Math.abs(ngp.raDeg - 192.8595) < 0.01);
  assert.ok(Math.abs(ngp.decDeg - 27.1283) < 0.01);

  // 21 Giugno 2026 22:00 UTC a Roma (mezzanotte estiva): il Centro Galattico (Sagittario) è sopra l'orizzonte a Sud!
  const mwRome = FaroAstronomy.getMilkyWayHorizontalPath('2026-06-21T22:00:00Z', 41.9028, 12.4964);
  assertNoNaNDeep(mwRome, 'mwRome');
  assert.equal(mwRome.isProcedural, true);
  assert.equal(mwRome.coordinateSystem, 'IAU_1958_GALACTIC');
  assert.equal(mwRome.nodes.length, 36);
  assert.equal(mwRome.galacticCenter.isAboveHorizon, true, 'Galactic Center should be visible at midnight in Rome in June');
  assert.ok(mwRome.galacticCenter.azimuthDeg > 150 && mwRome.galacticCenter.azimuthDeg < 210,
    `Galactic Center in Rome midnight June should be near South, got az=${mwRome.galacticCenter.azimuthDeg}`);
  assert.ok(mwRome.galacticCenter.brightness > mwRome.nodes[18].brightness, 'Galactic Center must be brighter than Anticenter');
  assert.ok(mwRome.visibleSegments.length > 0);
  for (const seg of mwRome.visibleSegments) {
    assert.ok(seg.start.altitudeDeg >= -1e-4 && seg.end.altitudeDeg >= -1e-4, 'Visible Milky Way segments must stay >= horizon');
  }

  // A Sydney (-33.87°S) quando il Centro Galattico culmina (2026-06-21T13:00Z), è quasi allo zenit (Alt > 80°)!
  const mwSydney = FaroAstronomy.getMilkyWayHorizontalPath('2026-06-21T13:00:00Z', -33.8688, 151.2093);
  assertNoNaNDeep(mwSydney, 'mwSydney');
  assert.ok(mwSydney.galacticCenter.altitudeDeg > 75, `Galactic Center should pass near zenith in Sydney, got ${mwSydney.galacticCenter.altitudeDeg}`);
});

// ---------------------------------------------------------------------------
// Test 17 (Fase 3A): Schema, validatore e importer catalogo stellare futuro
// ---------------------------------------------------------------------------
runTest('T17 — Fase 3A: Contratto, validatore e importer futuro catalogo stellare (zero dati terzi, anti-fake-label)', () => {
  const empty = FaroAstronomy.createEmptyCatalogDescriptor();
  assert.equal(empty.schemaVersion, FaroAstronomy.SKY_CATALOG_SCHEMA_VERSION);
  assert.equal(empty.isRealCatalog, false);
  assert.equal(empty.status, 'not_installed');
  assert.equal(empty.starCount, 0);
  assert.deepEqual(empty.stars, []);

  // 1) Rifiuto di catalogo reale privo di licenza/attribuzione/fonte
  const badReal = FaroAstronomy.validateExternalStarCatalog({
    schemaVersion: '1.0.0',
    _meta: { isRealCatalog: true, source: '', license: '', attribution: '', epoch: 'J2000' },
    stars: [[10.0, 20.0, 2.5, 0.2]]
  });
  assert.equal(badReal.valid, false);
  assert.ok(badReal.errors.length >= 3);

  // 2) Rifiuto OBBLIGATORIO di stelle sintetiche (isRealCatalog: false) con etichetta/nome di stella reale!
  const fakeLabeledSynth = FaroAstronomy.validateExternalStarCatalog({
    schemaVersion: '1.0.0',
    _meta: { isRealCatalog: false, source: 'synthetic-demo' },
    stars: [{ raDeg: 101.28, decDeg: -16.71, mag: -1.46, bvIndex: 0.0, label: 'Sirius' }]
  });
  assert.equal(fakeLabeledSynth.valid, false, 'Synthetic stars MUST NEVER carry real star labels');

  // 3) Accettazione di stelle sintetiche dimostrative SENZA nomi reali
  const validSynth = FaroAstronomy.validateExternalStarCatalog({
    schemaVersion: '1.0.0',
    _meta: { isRealCatalog: false, source: 'procedural-demo' },
    stars: [[12.5, 34.0, 3.2, 0.1], [220.0, -45.5, 4.1, 1.2]]
  });
  assert.equal(validSynth.valid, true, `Expected valid synthetic schema, errors: ${validSynth.errors.join('; ')}`);

  // 4) Accettazione di catalogo reale mock autorizzato completo + rifiuto indici costellazione fuori range
  const validAuthorizedMock = {
    schemaVersion: '1.0.0',
    _meta: {
      isRealCatalog: true,
      source: 'ESA Authorized Extract (Test Mock)',
      license: 'ESA Written Commercial Authorization (Mock)',
      attribution: 'Credit: ESA (Test Mock)',
      epoch: 'J2000'
    },
    stars: [
      { raDeg: 10.0, decDeg: 20.0, mag: 1.5, bvIndex: 0.1, label: 'MockAlpha' },
      { raDeg: 15.0, decDeg: 22.0, mag: 2.8, bvIndex: 0.9, label: 'MockBeta' }
    ],
    constellations: [{ code: 'TST', segments: [[0, 1]] }]
  };
  const importer = FaroAstronomy.createCatalogImporter();
  assert.equal(importer.getProvider().getStars().length, 0);
  const resOk = importer.loadFromJsonObject(validAuthorizedMock);
  assert.equal(resOk.ok, true);
  assert.equal(importer.getProvider().isRealCatalog, true);
  assert.equal(importer.getProvider().getStars().length, 2);
  assert.equal(importer.getProvider().getMetadata().status, 'authorized_loaded');

  // Indice costellazione fuori range rifiutato senza corrompere lo stato attivo
  const resBad = importer.loadFromJsonObject({
    ...validAuthorizedMock,
    constellations: [{ code: 'BAD', segments: [[0, 99]] }]
  });
  assert.equal(resBad.ok, false);
  assert.equal(importer.getProvider().getStars().length, 2);

  importer.reset();
  assert.equal(importer.getProvider().getStars().length, 0);
  assert.equal(importer.getProvider().isRealCatalog, false);
});

// ---------------------------------------------------------------------------
// Test 18 (Fase 3A): Conformità licenze, assenza cataloghi terzi e budget
// ---------------------------------------------------------------------------
runTest('T18 — Fase 3A: Assenza totale cataloghi terzi in assets, THIRD_PARTY_NOTICES.md e API WebView', () => {
  const faroDir = path.join(repoRoot, 'app', 'src', 'main', 'assets', 'themes', 'faro');
  const files = fs.readdirSync(faroDir);
  for (const f of files) {
    assert.ok(!/stars|catalog|hyg|hipparcos|bsc5|gaia|celestial|constellation/i.test(f),
      `Unexpected third-party catalog file in Phase 3A assets: ${f}`);
  }

  // Verifica presenza THIRD_PARTY_NOTICES.md con citazione NASA/JPL e dichiarazione assenza cataloghi terzi
  const noticesPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.md');
  assert.ok(fs.existsSync(noticesPath), 'THIRD_PARTY_NOTICES.md must exist');
  const notices = fs.readFileSync(noticesPath, 'utf8');
  assert.ok(notices.includes('Standish') && notices.includes('ssd.jpl.nasa.gov/planets/approx_pos.html'));
  assert.ok(notices.includes('NONE INCLUDED'));

  // Verifica tutte le nuove API in contesto browser/WebView
  const astroSrc = fs.readFileSync(astroPath, 'utf8');
  const browserSandbox = { Intl, Date, Math, Object, Array, Map, Set, Number, String, Boolean, RegExp, JSON };
  browserSandbox.window = browserSandbox;
  browserSandbox.globalThis = browserSandbox;
  const ctx = vm.createContext(browserSandbox);
  vm.runInContext(astroSrc, ctx, { filename: 'faro-astronomy.js' });
  const api = ctx.window.FaroAstronomy;
  for (const fnName of [
    'toJulianDayTT', 'estimateDeltaTSeconds', 'getGreenwichSiderealTimeDeg', 'getLocalSiderealTimeDeg',
    'getPrecessionMatrixJ2000ToDate', 'precessEquatorialJ2000ToDate', 'atmosphericRefractionBennettDeg',
    'equatorialToHorizontal', 'clipHorizontalSegmentToHorizon', 'getPlanetPositions',
    'galacticToEquatorialJ2000', 'getMilkyWayHorizontalPath',
    'createEmptyCatalogDescriptor', 'validateExternalStarCatalog', 'createCatalogImporter'
  ]) {
    assert.equal(typeof api[fnName], 'function', `Missing WebView API: FaroAstronomy.${fnName}`);
  }
});

console.log(`\nRISULTATO FASE 1 + SUB-FASE 3A: ${passed} PASS, ${failed} FAIL (${passed + failed} totali)`);
if (failed > 0) {
  process.exit(1);
}
