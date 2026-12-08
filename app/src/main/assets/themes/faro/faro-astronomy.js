/**
 * Un Passo Alla Volta — Tema Faro (Fase 1)
 * Motore astronomico 100% offline (NOAA Solar Equations & Jean Meeus Astronomical Algorithms).
 *
 * Caratteristiche:
 * - Calcolo offline di alba, tramonto, crepuscoli (civile -6°, nautico -12°, astronomico -18°),
 *   ora d'oro (+6°), mezzogiorno solare e durata del giorno.
 * - Posizione progressiva del sole (elevazione, azimut, coordinate arco cielo).
 * - Fasi lunari reali (Meeus) e posizione topocentrica della luna, indipendenti dalla fase cielo.
 * - Supporto completo fusi orari IANA con gestione automatica ora legale (DST).
 * - Supporto emisfero nord, emisfero sud e casi polari (giorno polare / notte polare senza NaN).
 * - Classificazione astronomica delle 4 fasi paritarie: dawn, day, dusk, night.
 * - Nessuna dipendenza esterna o richiesta di rete.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FaroAstronomy = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const MS_PER_DAY = 86400000;
  const MS_PER_MIN = 60000;
  const SYNODIC_MONTH_DAYS = 29.530588861;

  // Soglie astronomiche standard (gradi rispetto all'orizzonte geometrico)
  const ZENITH_SUNRISE_SET = 90.833;     // -0.833° (34' rifrazione + 16' semidiametro solare)
  const ZENITH_CIVIL = 96.0;             // -6° (confine notte / alba-tramonto)
  const ZENITH_NAUTICAL = 102.0;         // -12°
  const ZENITH_ASTRONOMICAL = 108.0;     // -18°
  const ZENITH_GOLDEN_HOUR = 84.0;       // +6° (confine alba-tramonto / giorno pieno)

  const SKY_PHASE_ELEV_CIVIL = -6.0;
  const SKY_PHASE_ELEV_GOLDEN = 6.0;

  function clamp(val, min, max) {
    if (!Number.isFinite(val)) return min;
    return Math.min(max, Math.max(min, val));
  }

  function normalizeDeg(deg) {
    let r = deg % 360;
    if (r < 0) r += 360;
    return r;
  }

  function normalizeSignedDeg(deg) {
    let r = ((deg + 180) % 360 + 360) % 360 - 180;
    return r;
  }

  function smoothstep(edge0, edge1, x) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function toUtcMs(dateInput) {
    if (dateInput instanceof Date) {
      const ms = dateInput.getTime();
      return Number.isFinite(ms) ? ms : Date.now();
    }
    if (typeof dateInput === 'number' && Number.isFinite(dateInput)) {
      return dateInput;
    }
    if (typeof dateInput === 'string' && dateInput.trim()) {
      const parsed = Date.parse(dateInput);
      if (Number.isFinite(parsed)) return parsed;
    }
    return Date.now();
  }

  function toJulianDay(utcMs) {
    return utcMs / MS_PER_DAY + 2440587.5;
  }

  function toJulianCentury(jd) {
    return (jd - 2451545.0) / 36525.0;
  }

  // ---------------------------------------------------------------------------
  // Fusi orari IANA e ora legale (DST) 100% offline via Intl.DateTimeFormat
  // ---------------------------------------------------------------------------
  const tzFormatterCache = new Map();

  function isValidTimeZone(tz) {
    if (typeof tz !== 'string' || !tz.trim()) return false;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
      return true;
    } catch (_) {
      return false;
    }
  }

  function resolveSafeTimeZone(tz) {
    if (isValidTimeZone(tz)) return tz.trim();
    try {
      const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (isValidTimeZone(sysTz)) return sysTz;
    } catch (_) {}
    return 'UTC';
  }

  function getTzFormatter(timeZone) {
    const cleanTz = resolveSafeTimeZone(timeZone);
    if (!tzFormatterCache.has(cleanTz)) {
      tzFormatterCache.set(cleanTz, new Intl.DateTimeFormat('en-US', {
        timeZone: cleanTz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }));
    }
    return tzFormatterCache.get(cleanTz);
  }

  function getLocalDateParts(dateInput, timeZone) {
    const ms = toUtcMs(dateInput);
    const cleanTz = resolveSafeTimeZone(timeZone);
    const fmt = getTzFormatter(cleanTz);
    const parts = fmt.formatToParts(new Date(ms));
    const out = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0, timeZone: cleanTz };
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type === 'year') out.year = Number(p.value);
      else if (p.type === 'month') out.month = Number(p.value);
      else if (p.type === 'day') out.day = Number(p.value);
      else if (p.type === 'hour') out.hour = Number(p.value) % 24;
      else if (p.type === 'minute') out.minute = Number(p.value);
      else if (p.type === 'second') out.second = Number(p.value);
    }
    return out;
  }

  /**
   * Restituisce l'offset UTC in minuti per il fuso IANA all'istante indicato
   * (es. +60 per Europe/Rome CET, +120 per CEST, -300 per America/New_York EST).
   */
  function getTimeZoneOffsetMinutes(dateInput, timeZone) {
    const ms = toUtcMs(dateInput);
    const msRoundedSec = Math.floor(ms / 1000) * 1000;
    const p = getLocalDateParts(msRoundedSec, timeZone);
    const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((asUtcMs - msRoundedSec) / MS_PER_MIN);
  }

  /**
   * Converte una data/ora civile nel fuso IANA in millisecondi UTC gestendo i salti DST.
   */
  function localDateTimeToUtcMs(year, month, day, hour, minute, second, timeZone) {
    const cleanTz = resolveSafeTimeZone(timeZone);
    const wallUtc = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0);
    let offset1 = getTimeZoneOffsetMinutes(wallUtc, cleanTz);
    let guess = wallUtc - offset1 * MS_PER_MIN;
    let offset2 = getTimeZoneOffsetMinutes(guess, cleanTz);
    if (offset2 !== offset1) {
      guess = wallUtc - offset2 * MS_PER_MIN;
    }
    return guess;
  }

  function formatLocalHM(utcMs, timeZone) {
    if (utcMs === null || utcMs === undefined || !Number.isFinite(utcMs)) return null;
    const p = getLocalDateParts(utcMs, timeZone);
    return String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0');
  }

  function formatLocalDateKey(utcMs, timeZone) {
    const p = getLocalDateParts(utcMs, timeZone);
    return String(p.year).padStart(4, '0') + '-' +
      String(p.month).padStart(2, '0') + '-' +
      String(p.day).padStart(2, '0');
  }

  // ---------------------------------------------------------------------------
  // Effemeridi solari NOAA / Jean Meeus
  // ---------------------------------------------------------------------------
  function computeSolarEphemeris(jd) {
    const T = toJulianCentury(jd);

    // Longitudine media geometrica del Sole (deg)
    const L0 = normalizeDeg(280.46646 + T * (36000.76983 + 0.0003032 * T));
    // Anomalia media del Sole (deg)
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const Mrad = M * DEG2RAD;
    // Eccentricità orbita terrestre
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    // Equazione del centro
    const C = Math.sin(Mrad) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
      Math.sin(2 * Mrad) * (0.019993 - 0.000101 * T) +
      Math.sin(3 * Mrad) * 0.000289;
    // Longitudine vera e apparente
    const trueLong = L0 + C;
    const omega = 125.04 - 1934.136 * T;
    const apparentLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);

    // Obliquità media e corretta dell'eclittica
    const meanObliqSec = 21.448 - T * (46.8150 + T * (0.00059 - T * 0.001813));
    const meanObliq = 23 + (26 + meanObliqSec / 60) / 60;
    const obliqCorr = meanObliq + 0.00256 * Math.cos(omega * DEG2RAD);

    const obliqRad = obliqCorr * DEG2RAD;
    const appLongRad = apparentLong * DEG2RAD;

    // Declinazione solare (rad e deg)
    const sinDec = clamp(Math.sin(obliqRad) * Math.sin(appLongRad), -1, 1);
    const decRad = Math.asin(sinDec);
    const decDeg = decRad * RAD2DEG;

    // Equazione del tempo (minuti)
    const y = Math.tan(obliqRad / 2);
    const y2 = y * y;
    const L0rad = L0 * DEG2RAD;
    const eqTimeRad = y2 * Math.sin(2 * L0rad) -
      2 * e * Math.sin(Mrad) +
      4 * e * y2 * Math.sin(Mrad) * Math.cos(2 * L0rad) -
      0.5 * y2 * y2 * Math.sin(4 * L0rad) -
      1.25 * e * e * Math.sin(2 * Mrad);
    const eqTimeMin = 4 * eqTimeRad * RAD2DEG;

    return {
      jd,
      T,
      L0,
      M: normalizeDeg(M),
      apparentLong: normalizeDeg(apparentLong),
      obliqCorr,
      decRad,
      decDeg,
      eqTimeMin
    };
  }

  function atmosphericRefractionDeg(trueElevationDeg) {
    if (trueElevationDeg > 85.0) return 0.0;
    const eRad = trueElevationDeg * DEG2RAD;
    let refrArcSec = 0;
    if (trueElevationDeg > 5.0) {
      const t = Math.tan(eRad);
      refrArcSec = 58.1 / t - 0.07 / (t * t * t) + 0.000086 / Math.pow(t, 5);
    } else if (trueElevationDeg > -0.575) {
      refrArcSec = 1735.0 + trueElevationDeg * (-518.2 + trueElevationDeg * (103.4 + trueElevationDeg * (-12.79 + trueElevationDeg * 0.711)));
    } else {
      refrArcSec = -20.774 / Math.tan(eRad);
    }
    return refrArcSec / 3600.0;
  }

  function sanitizeCoords(lat, lon) {
    const safeLat = clamp(Number(lat), -89.999, 89.999);
    let safeLon = Number(lon);
    if (!Number.isFinite(safeLon)) safeLon = 0;
    safeLon = ((safeLon + 180) % 360 + 360) % 360 - 180;
    return { lat: safeLat, lon: safeLon };
  }

  /**
   * Calcola la posizione solare istantanea (elevazione reale e apparente, azimut,
   * angolo orario e coordinate normalizzate per il rendering del cielo).
   */
  function getSolarPosition(dateInput, lat, lon) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const jd = toJulianDay(utcMs);
    const eph = computeSolarEphemeris(jd);

    // Minuti trascorsi dalla mezzanotte UTC del giorno
    const utcMinutes = ((utcMs % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY / MS_PER_MIN;
    // Tempo solare vero (minuti 0..1440)
    const trueSolarTimeMin = ((utcMinutes + eph.eqTimeMin + 4 * coords.lon) % 1440 + 1440) % 1440;
    // Angolo orario (-180..+180°; negativo al mattino, 0 al mezzogiorno solare, positivo al pomeriggio)
    const hourAngleDeg = trueSolarTimeMin / 4 - 180;
    const haRad = hourAngleDeg * DEG2RAD;
    const latRad = coords.lat * DEG2RAD;

    const cosZenith = clamp(
      Math.sin(latRad) * Math.sin(eph.decRad) +
      Math.cos(latRad) * Math.cos(eph.decRad) * Math.cos(haRad),
      -1,
      1
    );
    const zenithDeg = Math.acos(cosZenith) * RAD2DEG;
    const trueElevationDeg = 90 - zenithDeg;
    const refrDeg = trueElevationDeg > -1.5 ? atmosphericRefractionDeg(trueElevationDeg) : 0;
    const apparentElevationDeg = trueElevationDeg + refrDeg;

    // Azimut (0°=N, 90°=E, 180°=S, 270°=W)
    const sinZenith = Math.sin(zenithDeg * DEG2RAD);
    let azimuthDeg;
    if (sinZenith < 1e-6) {
      azimuthDeg = coords.lat >= 0 ? 180 : 0;
    } else {
      const cosAz = clamp(
        (Math.sin(eph.decRad) - Math.sin(latRad) * cosZenith) / (Math.cos(latRad) * sinZenith),
        -1,
        1
      );
      const azBase = Math.acos(cosAz) * RAD2DEG;
      azimuthDeg = hourAngleDeg > 0 ? normalizeDeg(360 - azBase) : normalizeDeg(azBase);
    }

    const isRising = hourAngleDeg < 0;
    // Progressione orizzontale morbida nell'arco cielo (est -> ovest: 0.08..0.92)
    const arcNorm = clamp((hourAngleDeg + 105) / 210, 0, 1);
    const sunX = 0.08 + 0.84 * arcNorm;
    const sunY = clamp((apparentElevationDeg + 6) / 76, -0.25, 1.0);

    return {
      elevationDeg: trueElevationDeg,
      apparentElevationDeg,
      zenithDeg,
      azimuthDeg,
      declinationDeg: eph.decDeg,
      equationOfTimeMin: eph.eqTimeMin,
      hourAngleDeg,
      isRising,
      sunX,
      sunY
    };
  }

  /**
   * Calcola l'angolo orario del Sole per una data declinazione e zenit.
   * Restituisce { state: 'normal', haDeg } oppure 'polar_day' / 'polar_night'.
   */
  function computeHourAngleForZenith(latDeg, decRad, zenithDeg) {
    const latRad = clamp(latDeg, -89.999, 89.999) * DEG2RAD;
    const cosH = (Math.cos(zenithDeg * DEG2RAD) - Math.sin(latRad) * Math.sin(decRad)) /
      (Math.cos(latRad) * Math.cos(decRad));
    if (cosH < -1) return { state: 'polar_day', haDeg: null };
    if (cosH > 1) return { state: 'polar_night', haDeg: null };
    return { state: 'normal', haDeg: Math.acos(clamp(cosH, -1, 1)) * RAD2DEG };
  }

  /**
   * Calcola con raffinamento iterativo l'istante UTC di un evento solare (alba/tramonto/crepuscolo)
   * rispetto al mezzogiorno solare della data locale.
   */
  function refineSolarEvent(solarNoonUtcMs, latDeg, lonDeg, zenithDeg, isRising) {
    const noonEph = computeSolarEphemeris(toJulianDay(solarNoonUtcMs));
    const initial = computeHourAngleForZenith(latDeg, noonEph.decRad, zenithDeg);
    if (initial.state !== 'normal') {
      return { utcMs: null, state: initial.state };
    }

    const sign = isRising ? -1 : 1;
    let estMs = solarNoonUtcMs + sign * (initial.haDeg * 4) * MS_PER_MIN;

    // 2 iterazioni di raffinamento con declinazione ed eqTime all'istante dell'evento
    for (let i = 0; i < 2; i++) {
      const evEph = computeSolarEphemeris(toJulianDay(estMs));
      const refined = computeHourAngleForZenith(latDeg, evEph.decRad, zenithDeg);
      if (refined.state !== 'normal') {
        return { utcMs: null, state: refined.state };
      }
      // Ricalcola il mezzogiorno solare raffinato intorno alla stessa giornata
      const dayBaseUtcMs = Math.floor(solarNoonUtcMs / MS_PER_DAY) * MS_PER_DAY;
      let noonMinUtc = 720 - 4 * lonDeg - evEph.eqTimeMin;
      let refinedNoonMs = dayBaseUtcMs + noonMinUtc * MS_PER_MIN;
      // Mantieni il mezzogiorno raffinato entro ±12h dal mezzogiorno iniziale
      while (refinedNoonMs - solarNoonUtcMs > 12 * 3600000) refinedNoonMs -= MS_PER_DAY;
      while (refinedNoonMs - solarNoonUtcMs < -12 * 3600000) refinedNoonMs += MS_PER_DAY;
      estMs = refinedNoonMs + sign * (refined.haDeg * 4) * MS_PER_MIN;
    }

    return { utcMs: Math.round(estMs), state: 'normal' };
  }

  /**
   * Calcola tutti gli eventi solari del giorno civile della località (fuso IANA).
   */
  function getSolarEvents(dateInput, lat, lon, timeZone) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const cleanTz = resolveSafeTimeZone(timeZone);
    const localParts = getLocalDateParts(utcMs, cleanTz);

    // Mezzogiorno civile locale come ancoraggio per trovare il mezzogiorno solare del giorno corretto
    const localMiddayUtcMs = localDateTimeToUtcMs(
      localParts.year, localParts.month, localParts.day, 12, 0, 0, cleanTz
    );

    const midEph = computeSolarEphemeris(toJulianDay(localMiddayUtcMs));
    const utcDayStartMs = Math.floor(localMiddayUtcMs / MS_PER_DAY) * MS_PER_DAY;
    let solarNoonUtcMs = utcDayStartMs + (720 - 4 * coords.lon - midEph.eqTimeMin) * MS_PER_MIN;
    while (solarNoonUtcMs - localMiddayUtcMs > 12 * 3600000) solarNoonUtcMs -= MS_PER_DAY;
    while (solarNoonUtcMs - localMiddayUtcMs < -12 * 3600000) solarNoonUtcMs += MS_PER_DAY;

    // Raffina il mezzogiorno solare una volta in UTC puro (immune ai salti DST di mezzanotte)
    const noonEph = computeSolarEphemeris(toJulianDay(solarNoonUtcMs));
    const noonUtcDayMs = Math.floor(solarNoonUtcMs / MS_PER_DAY) * MS_PER_DAY;
    let refinedNoonUtcMs = noonUtcDayMs + (720 - 4 * coords.lon - noonEph.eqTimeMin) * MS_PER_MIN;
    while (refinedNoonUtcMs - solarNoonUtcMs > 12 * 3600000) refinedNoonUtcMs -= MS_PER_DAY;
    while (refinedNoonUtcMs - solarNoonUtcMs < -12 * 3600000) refinedNoonUtcMs += MS_PER_DAY;
    solarNoonUtcMs = Math.round(refinedNoonUtcMs);

    const sunriseEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_SUNRISE_SET, true);
    const sunsetEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_SUNRISE_SET, false);
    const civilDawnEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_CIVIL, true);
    const civilDuskEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_CIVIL, false);
    const nauticalDawnEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_NAUTICAL, true);
    const nauticalDuskEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_NAUTICAL, false);
    const astroDawnEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_ASTRONOMICAL, true);
    const astroDuskEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_ASTRONOMICAL, false);
    const goldenEndEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_GOLDEN_HOUR, true);
    const goldenStartEv = refineSolarEvent(solarNoonUtcMs, coords.lat, coords.lon, ZENITH_GOLDEN_HOUR, false);

    let polarState = 'normal';
    let daylightMinutes = 0;
    if (sunriseEv.state === 'polar_day' || sunsetEv.state === 'polar_day') {
      polarState = 'polar_day';
      daylightMinutes = 1440;
    } else if (sunriseEv.state === 'polar_night' || sunsetEv.state === 'polar_night') {
      polarState = 'polar_night';
      daylightMinutes = 0;
    } else if (sunriseEv.utcMs !== null && sunsetEv.utcMs !== null) {
      daylightMinutes = clamp(Math.round((sunsetEv.utcMs - sunriseEv.utcMs) / MS_PER_MIN), 0, 1440);
    }

    const wrap = (utcVal) => utcVal === null ? null : {
      utcMs: utcVal,
      iso: new Date(utcVal).toISOString(),
      localHM: formatLocalHM(utcVal, cleanTz)
    };

    const solarNoonPos = getSolarPosition(solarNoonUtcMs, coords.lat, coords.lon);
    const nadirUtcMs = solarNoonUtcMs - 12 * 3600000;

    return {
      dateKey: formatLocalDateKey(localMiddayUtcMs, cleanTz),
      timeZone: cleanTz,
      polarState,
      daylightMinutes,
      maxElevationDeg: solarNoonPos.apparentElevationDeg,
      solarNoon: wrap(solarNoonUtcMs),
      nadir: wrap(nadirUtcMs),
      astronomicalDawn: wrap(astroDawnEv.utcMs),
      nauticalDawn: wrap(nauticalDawnEv.utcMs),
      civilDawn: wrap(civilDawnEv.utcMs),
      sunrise: wrap(sunriseEv.utcMs),
      morningGoldenHourEnd: wrap(goldenEndEv.utcMs),
      eveningGoldenHourStart: wrap(goldenStartEv.utcMs),
      sunset: wrap(sunsetEv.utcMs),
      civilDusk: wrap(civilDuskEv.utcMs),
      nauticalDusk: wrap(nauticalDuskEv.utcMs),
      astronomicalDusk: wrap(astroDuskEv.utcMs)
    };
  }

  // ---------------------------------------------------------------------------
  // Classificazione astronomica delle 4 fasi cielo: dawn, day, dusk, night
  // (strettamente guidata dall'elevazione solare e dalla direzione alba/tramonto)
  // ---------------------------------------------------------------------------
  function classifySkyPhase(solarPos) {
    const elev = Number.isFinite(solarPos.apparentElevationDeg) ? solarPos.apparentElevationDeg : -18;
    const isRising = Boolean(solarPos.isRising);

    let phase;
    if (elev < SKY_PHASE_ELEV_CIVIL) {
      phase = 'night';
    } else if (elev > SKY_PHASE_ELEV_GOLDEN) {
      phase = 'day';
    } else {
      phase = isRising ? 'dawn' : 'dusk';
    }

    // Pesi di transizione continui [0..1] (somma esattamente 1.0) per interpolazioni fluide
    const dayBlend = smoothstep(2.0, 9.0, elev);
    const nightBlend = 1.0 - smoothstep(-10.0, -3.0, elev);
    const twilightBand = clamp(1.0 - dayBlend - nightBlend, 0, 1);

    const wDay = dayBlend;
    const wNight = nightBlend;
    const wDawn = isRising ? twilightBand : 0;
    const wDusk = isRising ? 0 : twilightBand;
    const sum = (wDay + wNight + wDawn + wDusk) || 1;

    // Fattori atmosferici continui derivati dall'elevazione solare
    const starsOpacity = clamp(1.0 - smoothstep(-12.0, -2.5, elev), 0, 1);
    const beamIntensity = clamp(1.0 - smoothstep(-6.0, 1.0, elev), 0, 1);
    const sunVisibility = smoothstep(-2.0, 2.0, elev);
    const daylightFactor = smoothstep(-6.0, 12.0, elev);

    // Progressione all'interno della fase corrente [0..1]
    let phaseProgress = 0.5;
    if (phase === 'dawn') {
      phaseProgress = clamp((elev - SKY_PHASE_ELEV_CIVIL) / (SKY_PHASE_ELEV_GOLDEN - SKY_PHASE_ELEV_CIVIL), 0, 1);
    } else if (phase === 'dusk') {
      phaseProgress = clamp((SKY_PHASE_ELEV_GOLDEN - elev) / (SKY_PHASE_ELEV_GOLDEN - SKY_PHASE_ELEV_CIVIL), 0, 1);
    } else if (phase === 'day') {
      phaseProgress = clamp((elev - SKY_PHASE_ELEV_GOLDEN) / 60.0, 0, 1);
    } else {
      phaseProgress = clamp((-SKY_PHASE_ELEV_CIVIL - elev) / 18.0, 0, 1);
    }

    return {
      phase,
      isDarkUi: phase === 'night' || phase === 'dusk',
      phaseProgress,
      weights: {
        dawn: wDawn / sum,
        day: wDay / sum,
        dusk: wDusk / sum,
        night: wNight / sum
      },
      atmosphere: {
        starsOpacity,
        beamIntensity,
        sunVisibility,
        daylightFactor
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Scale temporali (UT1 / TT / Delta-T) e Tempo Siderale (GMST / LST)
  // Fase 3A — Meeus Cap. 12 & Espenak/Meeus polinomiale Delta-T
  // ---------------------------------------------------------------------------
  const EARTH_RADIUS_KM = 6378.14;
  const OBLIQUITY_J2000_DEG = 23.43928;
  const OBLIQUITY_J2000_RAD = OBLIQUITY_J2000_DEG * DEG2RAD;
  const COS_EPS_J2000 = Math.cos(OBLIQUITY_J2000_RAD);
  const SIN_EPS_J2000 = Math.sin(OBLIQUITY_J2000_RAD);

  /**
   * Stima approssimata di Delta-T = TT - UT1 (in secondi) secondo Espenak & Meeus
   * (NASA Five Millennium Canon), aggiornata all'assenza di leap second 2017-2026 (~69.2 s).
   */
  function estimateDeltaTSeconds(dateInput) {
    const utcMs = toUtcMs(dateInput);
    const d = new Date(utcMs);
    const y = d.getUTCFullYear() + (d.getUTCMonth() + 0.5) / 12.0;

    if (y >= 2017 && y <= 2027) {
      // TAI - UTC = 37 s (dal 2017) + 32.184 s = 69.184 s (TT - UTC), UT1 ~ UTC entro ±0.9 s
      return 69.184 + 0.04 * (y - 2020);
    }
    if (y >= 2005 && y < 2017) {
      const t = y - 2000;
      return 62.92 + 0.32217 * t + 0.005589 * t * t;
    }
    if (y > 2027 && y <= 2050) {
      const t = y - 2027;
      return 69.464 + 0.48 * t + 0.005589 * t * t;
    }
    if (y > 2050 && y <= 2150) {
      const u = (y - 1820) / 100;
      return -20 + 32 * u * u - 0.5628 * (2150 - y);
    }
    if (y >= 1986 && y < 2005) {
      const t = y - 2000;
      return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t * t * t +
        0.000651814 * Math.pow(t, 4) + 0.00002373599 * Math.pow(t, 5);
    }
    if (y >= 1900 && y < 1986) {
      const t = (y - 1900) / 100;
      return -2.79 + 149.41 * t - 59.89 * t * t + 61.96 * t * t * t;
    }
    const u = (y - 1820) / 100;
    return -20 + 32 * u * u;
  }

  /**
   * Restituisce il Giorno Giuliano in Tempo Terrestre (JD_TT ~ JD_TDB).
   */
  function toJulianDayTT(dateInput) {
    const utcMs = toUtcMs(dateInput);
    const jdUtc = toJulianDay(utcMs);
    return jdUtc + estimateDeltaTSeconds(utcMs) / 86400.0;
  }

  /**
   * Tempo Siderale Medio di Greenwich (GMST, gradi 0..360) secondo Meeus Eq. 12.4.
   * Usa rigorosamente JD_UT1 (~ JD_UTC), mai JD_TT.
   */
  function getGreenwichSiderealTimeDeg(dateInput) {
    const jdUtc = toJulianDay(toUtcMs(dateInput));
    const T = toJulianCentury(jdUtc);
    const gmst = 280.46061837 +
      360.98564736629 * (jdUtc - 2451545.0) +
      0.000387933 * T * T -
      (T * T * T) / 38710000.0;
    return normalizeDeg(gmst);
  }

  /**
   * Tempo Siderale Locale (LST, gradi 0..360) per data e longitudine Est positiva.
   */
  function getLocalSiderealTimeDeg(dateInput, lonDeg) {
    const coords = sanitizeCoords(0, lonDeg);
    return normalizeDeg(getGreenwichSiderealTimeDeg(dateInput) + coords.lon);
  }

  // ---------------------------------------------------------------------------
  // Precessione degli equinozi J2000.0 -> Equinozio della data (Meeus Cap. 21)
  // Matrice ortogonale 3x3 priva di singolarità ai poli celesti.
  // ---------------------------------------------------------------------------
  function getPrecessionMatrixJ2000ToDate(dateInput) {
    const jdTT = toJulianDayTT(dateInput);
    const T = toJulianCentury(jdTT);
    const T2 = T * T;
    const T3 = T2 * T;

    // Angoli equatoriali IAU 1976 / Lieske 1977 (Meeus Eq. 21.2, arcosecondi)
    const zeta = (2306.2181 * T + 0.30188 * T2 + 0.017998 * T3) * (DEG2RAD / 3600.0);
    const z = (2306.2181 * T + 1.09468 * T2 + 0.018203 * T3) * (DEG2RAD / 3600.0);
    const theta = (2004.3109 * T - 0.42665 * T2 - 0.041833 * T3) * (DEG2RAD / 3600.0);

    const cZeta = Math.cos(zeta);
    const sZeta = Math.sin(zeta);
    const cZ = Math.cos(z);
    const sZ = Math.sin(z);
    const cT = Math.cos(theta);
    const sT = Math.sin(theta);

    // Matrice 3x3 (row-major) equivalente a Meeus Eq. 21.4:
    // x' = cz*(ct*(cZeta*x - sZeta*y) - st*z) - sz*(sZeta*x + cZeta*y)
    return [
      cZ * cT * cZeta - sZ * sZeta, -cZ * cT * sZeta - sZ * cZeta, -cZ * sT,
      sZ * cT * cZeta + cZ * sZeta, -sZ * cT * sZeta + cZ * cZeta, -sZ * sT,
      sT * cZeta,                   -sT * sZeta,                    cT
    ];
  }

  /**
   * Applica la precessione da J2000.0 all'equinozio della data a (raDeg, decDeg).
   * Accetta una data o una matrice 3x3 precalcolata da getPrecessionMatrixJ2000ToDate().
   */
  function precessEquatorialJ2000ToDate(raDeg, decDeg, dateOrMatrix) {
    const m = Array.isArray(dateOrMatrix) && dateOrMatrix.length === 9
      ? dateOrMatrix
      : getPrecessionMatrixJ2000ToDate(dateOrMatrix);

    const raRad = normalizeDeg(Number(raDeg) || 0) * DEG2RAD;
    const decRad = clamp(Number(decDeg) || 0, -90, 90) * DEG2RAD;
    const cosDec = Math.cos(decRad);

    const x0 = cosDec * Math.cos(raRad);
    const y0 = cosDec * Math.sin(raRad);
    const z0 = Math.sin(decRad);

    const x = m[0] * x0 + m[1] * y0 + m[2] * z0;
    const y = m[3] * x0 + m[4] * y0 + m[5] * z0;
    const z = clamp(m[6] * x0 + m[7] * y0 + m[8] * z0, -1, 1);

    return {
      raDeg: normalizeDeg(Math.atan2(y, x) * RAD2DEG),
      decDeg: Math.asin(z) * RAD2DEG
    };
  }

  // ---------------------------------------------------------------------------
  // Rifrazione atmosferica (Bennett 1982 / Saemundsson, Meeus Eq. 16.4),
  // conversione Equatoriale -> Orizzontale (Alt/Az) e clipping all'orizzonte.
  // ---------------------------------------------------------------------------
  function atmosphericRefractionBennettDeg(trueAltitudeDeg) {
    const h = Number(trueAltitudeDeg);
    if (!Number.isFinite(h) || h <= -1.0 || h >= 90.0) return 0.0;
    const argDeg = h + 10.3 / (h + 5.11);
    const t = Math.tan(argDeg * DEG2RAD);
    if (!Number.isFinite(t) || Math.abs(t) < 1e-9) return 0.0;
    const rArcMin = 1.02 / t;
    return Math.max(0.0, rArcMin / 60.0);
  }

  /**
   * Converte coordinate equatoriali della data (raDeg, decDeg) in coordinate
   * orizzontali locali (Alt, Az: 0°=N, 90°=E, 180°=S, 270°=O) con rifrazione opzionale.
   */
  function equatorialToHorizontal(raDeg, decDeg, latDeg, lstDeg, options) {
    const coords = sanitizeCoords(latDeg, 0);
    const safeRa = normalizeDeg(Number(raDeg) || 0);
    const safeDec = clamp(Number(decDeg) || 0, -90, 90);
    const safeLst = normalizeDeg(Number(lstDeg) || 0);

    const haDeg = normalizeSignedDeg(safeLst - safeRa);
    const haRad = haDeg * DEG2RAD;
    const latRad = coords.lat * DEG2RAD;
    const decRad = safeDec * DEG2RAD;

    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const sinDec = Math.sin(decRad);
    const cosDec = Math.cos(decRad);
    const cosHa = Math.cos(haRad);
    const sinHa = Math.sin(haRad);

    const sinAlt = clamp(sinLat * sinDec + cosLat * cosDec * cosHa, -1, 1);
    const altitudeDeg = Math.asin(sinAlt) * RAD2DEG;

    const y = -sinHa * cosDec;
    const x = cosLat * sinDec - sinLat * cosDec * cosHa;
    let azimuthDeg;
    if (Math.hypot(x, y) < 1e-12) {
      azimuthDeg = coords.lat >= 0 ? 180 : 0;
    } else {
      azimuthDeg = normalizeDeg(Math.atan2(y, x) * RAD2DEG);
    }

    const applyRefraction = !(options && options.applyRefraction === false);
    const refractionDeg = applyRefraction ? atmosphericRefractionBennettDeg(altitudeDeg) : 0.0;
    const apparentAltitudeDeg = altitudeDeg + refractionDeg;
    const isAboveHorizon = apparentAltitudeDeg >= 0.0;

    return {
      altitudeDeg,
      apparentAltitudeDeg,
      refractionDeg,
      azimuthDeg,
      hourAngleDeg: haDeg,
      isAboveHorizon
    };
  }

  function horizontalToUnitVec(altDeg, azDeg) {
    const altRad = altDeg * DEG2RAD;
    const azRad = azDeg * DEG2RAD;
    const c = Math.cos(altRad);
    return [c * Math.cos(azRad), c * Math.sin(azRad), Math.sin(altRad)];
  }

  function unitVecToHorizontal(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    const x = v[0] / len;
    const y = v[1] / len;
    const z = clamp(v[2] / len, -1, 1);
    return {
      altitudeDeg: Math.asin(z) * RAD2DEG,
      azimuthDeg: normalizeDeg(Math.atan2(y, x) * RAD2DEG)
    };
  }

  /**
   * Ritaglia un segmento sferico (pointA -> pointB) sul cerchio di altitudine minAltitudeDeg
   * (predefinito 0° = orizzonte), interpolando sul cerchio massimo senza errori di proiezione.
   */
  function clipHorizontalSegmentToHorizon(pointA, pointB, minAltitudeDeg) {
    const minAlt = Number.isFinite(minAltitudeDeg) ? minAltitudeDeg : 0.0;
    const altA = Number(pointA && (pointA.apparentAltitudeDeg !== undefined ? pointA.apparentAltitudeDeg : pointA.altitudeDeg));
    const azA = Number(pointA && pointA.azimuthDeg);
    const altB = Number(pointB && (pointB.apparentAltitudeDeg !== undefined ? pointB.apparentAltitudeDeg : pointB.altitudeDeg));
    const azB = Number(pointB && pointB.azimuthDeg);

    if (!Number.isFinite(altA) || !Number.isFinite(azA) || !Number.isFinite(altB) || !Number.isFinite(azB)) {
      return { visible: false, clipped: true, start: null, end: null };
    }
    const aAbove = altA >= minAlt;
    const bAbove = altB >= minAlt;
    if (!aAbove && !bAbove) {
      return { visible: false, clipped: true, start: null, end: null };
    }
    if (aAbove && bAbove) {
      return {
        visible: true,
        clipped: false,
        start: { altitudeDeg: altA, azimuthDeg: normalizeDeg(azA) },
        end: { altitudeDeg: altB, azimuthDeg: normalizeDeg(azB) }
      };
    }

    const uA = horizontalToUnitVec(altA, azA);
    const uB = horizontalToUnitVec(altB, azB);
    const targetSin = Math.sin(minAlt * DEG2RAD);

    let lo = 0.0;
    let hi = 1.0;
    for (let i = 0; i < 24; i++) {
      const mid = 0.5 * (lo + hi);
      const vx = (1 - mid) * uA[0] + mid * uB[0];
      const vy = (1 - mid) * uA[1] + mid * uB[1];
      const vz = (1 - mid) * uA[2] + mid * uB[2];
      const norm = Math.hypot(vx, vy, vz) || 1;
      const sinMid = vz / norm;
      const midAbove = sinMid >= targetSin;
      if (midAbove === aAbove) lo = mid;
      else hi = mid;
    }
    const t = 0.5 * (lo + hi);
    const crossed = unitVecToHorizontal([
      (1 - t) * uA[0] + t * uB[0],
      (1 - t) * uA[1] + t * uB[1],
      (1 - t) * uA[2] + t * uB[2]
    ]);
    crossed.altitudeDeg = minAlt;

    return {
      visible: true,
      clipped: true,
      start: aAbove ? { altitudeDeg: altA, azimuthDeg: normalizeDeg(azA) } : crossed,
      end: bAbove ? { altitudeDeg: altB, azimuthDeg: normalizeDeg(azB) } : crossed
    };
  }

  // ---------------------------------------------------------------------------
  // Fasi lunari reali e posizione topocentrica (Jean Meeus, Cap. 40, 47, 48)
  // Completamente indipendenti dalla fase del cielo!
  // ---------------------------------------------------------------------------
  const LUNAR_PHASE_NAMES = [
    { key: 'new_moon', it: 'Luna nuova', en: 'New Moon', es: 'Luna nueva', fr: 'Nouvelle lune', de: 'Neumond' },
    { key: 'waxing_crescent', it: 'Luna crescente', en: 'Waxing Crescent', es: 'Luna creciente', fr: 'Premier croissant', de: 'Zunehmende Sichel' },
    { key: 'first_quarter', it: 'Primo quarto', en: 'First Quarter', es: 'Cuarto creciente', fr: 'Premier quartier', de: 'Erstes Viertel' },
    { key: 'waxing_gibbous', it: 'Gibbosa crescente', en: 'Waxing Gibbous', es: 'Gibosa creciente', fr: 'Gibbeuse croissante', de: 'Zunehmender Mond' },
    { key: 'full_moon', it: 'Luna piena', en: 'Full Moon', es: 'Luna llena', fr: 'Pleine lune', de: 'Vollmond' },
    { key: 'waning_gibbous', it: 'Gibbosa calante', en: 'Waning Gibbous', es: 'Gibosa menguante', fr: 'Gibbeuse décroissante', de: 'Abnehmender Mond' },
    { key: 'last_quarter', it: 'Ultimo quarto', en: 'Last Quarter', es: 'Cuarto menguante', fr: 'Dernier quartier', de: 'Letztes Viertel' },
    { key: 'waning_crescent', it: 'Luna calante', en: 'Waning Crescent', es: 'Luna menguante', fr: 'Dernier croissant', de: 'Abnehmende Sichel' }
  ];

  function computeLunarEphemeris(jdTT) {
    const T = toJulianCentury(jdTT);

    // Elementi medi lunari (Meeus Cap. 47, gradi)
    const Lp = normalizeDeg(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T);
    const D = normalizeDeg(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T);
    const M = normalizeDeg(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T);
    const Mp = normalizeDeg(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T);
    const F = normalizeDeg(93.2720950 + 483202.0175233 * T - 0.0036539 * T * T);

    const Dr = D * DEG2RAD;
    const Mr = M * DEG2RAD;
    const Mpr = Mp * DEG2RAD;
    const Fr = F * DEG2RAD;

    // Termini principali longitudine eclittica geocentrica (gradi)
    const sumL =
      6.288774 * Math.sin(Mpr) +
      1.274027 * Math.sin(2 * Dr - Mpr) +
      0.658314 * Math.sin(2 * Dr) +
      0.213618 * Math.sin(2 * Mpr) -
      0.185116 * Math.sin(Mr) -
      0.114332 * Math.sin(2 * Fr) +
      0.058793 * Math.sin(2 * Dr - 2 * Mpr) +
      0.057066 * Math.sin(2 * Dr - Mr - Mpr) +
      0.053322 * Math.sin(2 * Dr + Mpr) +
      0.045758 * Math.sin(2 * Dr - Mr) -
      0.040923 * Math.sin(Mr - Mpr) -
      0.034720 * Math.sin(Dr) -
      0.030383 * Math.sin(Mr + Mpr);

    // Termini principali latitudine eclittica (gradi)
    const sumB =
      5.128122 * Math.sin(Fr) +
      0.280602 * Math.sin(Mpr + Fr) +
      0.277693 * Math.sin(Mpr - Fr) +
      0.173237 * Math.sin(2 * Dr - Fr) +
      0.055413 * Math.sin(2 * Dr - Mpr + Fr) +
      0.046271 * Math.sin(2 * Dr - Mpr - Fr) +
      0.032573 * Math.sin(2 * Dr + Fr);

    // Termini principali distanza geocentrica Terra-Luna (Meeus Table 47.A, km)
    const distanceKm =
      385000.56 -
      20905.355 * Math.cos(Mpr) -
      3699.111 * Math.cos(2 * Dr - Mpr) -
      2955.968 * Math.cos(2 * Dr) -
      569.925 * Math.cos(2 * Mpr) +
      48.888 * Math.cos(Mr) -
      3.149 * Math.cos(2 * Fr) +
      246.158 * Math.cos(2 * Dr - 2 * Mpr) -
      152.138 * Math.cos(2 * Dr - Mr - Mpr) -
      170.733 * Math.cos(2 * Dr + Mpr) -
      204.586 * Math.cos(2 * Dr - Mr) -
      129.620 * Math.cos(Mr - Mpr) +
      108.743 * Math.cos(Dr) +
      104.755 * Math.cos(Mr + Mpr);

    const horizontalParallaxDeg = Math.asin(clamp(EARTH_RADIUS_KM / distanceKm, -1, 1)) * RAD2DEG;

    const lonDeg = normalizeDeg(Lp + sumL);
    const latDeg = sumB;

    // Angolo di fase i (Meeus Eq. 48.4)
    const phaseAngleDeg = normalizeDeg(
      180 - D -
      6.289 * Math.sin(Mpr) +
      2.100 * Math.sin(Mr) -
      1.274 * Math.sin(2 * Dr - Mpr) -
      0.658 * Math.sin(2 * Dr) -
      0.214 * Math.sin(2 * Mpr) -
      0.110 * Math.sin(Dr)
    );
    const illumination = clamp((1 + Math.cos(phaseAngleDeg * DEG2RAD)) / 2, 0, 1);

    // Elongazione reale Sole-Luna per frazione del ciclo [0..1) (0 = nuova, 0.5 = piena)
    const solarEph = computeSolarEphemeris(jdTT);
    const elongationDeg = normalizeDeg(lonDeg - solarEph.apparentLong);
    const phase = elongationDeg / 360.0;
    const ageDays = phase * SYNODIC_MONTH_DAYS;

    // Coordinate equatoriali (RA, Dec) della Luna e del Sole
    const obliqRad = solarEph.obliqCorr * DEG2RAD;
    const lonRad = lonDeg * DEG2RAD;
    const latRad = latDeg * DEG2RAD;

    const sinDec = clamp(
      Math.sin(latRad) * Math.cos(obliqRad) +
      Math.cos(latRad) * Math.sin(obliqRad) * Math.sin(lonRad),
      -1,
      1
    );
    const decRad = Math.asin(sinDec);
    const raRad = Math.atan2(
      Math.sin(lonRad) * Math.cos(obliqRad) - Math.tan(latRad) * Math.sin(obliqRad),
      Math.cos(lonRad)
    );

    const sunLonRad = solarEph.apparentLong * DEG2RAD;
    const sunRaRad = Math.atan2(Math.cos(obliqRad) * Math.sin(sunLonRad), Math.cos(sunLonRad));
    const sunDecRad = solarEph.decRad;

    // Angolo di posizione del lembo illuminato chi (Meeus Eq. 48.5)
    const dAlpha = sunRaRad - raRad;
    const chiRad = Math.atan2(
      Math.cos(sunDecRad) * Math.sin(dAlpha),
      Math.sin(sunDecRad) * Math.cos(decRad) - Math.cos(sunDecRad) * Math.sin(decRad) * Math.cos(dAlpha)
    );

    return {
      lonDeg,
      latDeg,
      distanceKm,
      horizontalParallaxDeg,
      raDeg: normalizeDeg(raRad * RAD2DEG),
      decRad,
      decDeg: decRad * RAD2DEG,
      brightLimbAngleDeg: normalizeDeg(chiRad * RAD2DEG),
      elongationDeg,
      phaseAngleDeg,
      illumination,
      phase,
      ageDays
    };
  }

  function classifyLunarPhaseIndex(phase) {
    // 8 ottanti centrati sulle 4 fasi principali (0, 0.25, 0.5, 0.75) con ampiezza ±0.035 per le 4 principali
    if (phase < 0.035 || phase >= 0.965) return 0; // new_moon
    if (phase < 0.215) return 1;                   // waxing_crescent
    if (phase < 0.285) return 2;                   // first_quarter
    if (phase < 0.465) return 3;                   // waxing_gibbous
    if (phase < 0.535) return 4;                   // full_moon
    if (phase < 0.715) return 5;                   // waning_gibbous
    if (phase < 0.785) return 6;                   // last_quarter
    return 7;                                      // waning_crescent
  }

  /**
   * Calcola la fase lunare reale per la data fornita (indipendente da coordinate e fase cielo).
   */
  function getLunarPhase(dateInput) {
    const utcMs = toUtcMs(dateInput);
    const jdTT = toJulianDayTT(utcMs);
    const eph = computeLunarEphemeris(jdTT);
    const idx = classifyLunarPhaseIndex(eph.phase);
    const info = LUNAR_PHASE_NAMES[idx];
    const isWaxing = eph.phase < 0.5;

    return {
      phase: eph.phase,                   // 0..1 (0=nuova, 0.25=primo quarto, 0.5=piena, 0.75=ultimo quarto)
      illumination: eph.illumination,     // 0..1 frazione illuminata reale
      phaseAngleDeg: eph.phaseAngleDeg,   // 0..360° angolo di fase
      ageDays: eph.ageDays,               // 0..29.53 giorni dalla luna nuova
      elongationDeg: eph.elongationDeg,
      distanceKm: eph.distanceKm,
      isWaxing,
      phaseIndex: idx,
      key: info.key,
      nameIt: info.it,
      nameEn: info.en
    };
  }

  /**
   * Calcola la posizione topocentrica della Luna (parallasse orizzontale, rifrazione Bennett,
   * altitudine, azimut, angolo del lembo illuminato e coordinate normalizzate cielo).
   */
  function getLunarPosition(dateInput, lat, lon) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const jdTT = toJulianDayTT(utcMs);
    const eph = computeLunarEphemeris(jdTT);
    const lstDeg = getLocalSiderealTimeDeg(utcMs, coords.lon);

    const geoHoriz = equatorialToHorizontal(eph.raDeg, eph.decDeg, coords.lat, lstDeg, { applyRefraction: false });
    const geocentricAltitudeDeg = geoHoriz.altitudeDeg;

    // Correzione topocentrica esatta su sfera terrestre (spostamento osservatore di 1 R_Terra verso lo zenit)
    const rEarthUnits = eph.distanceKm / EARTH_RADIUS_KM;
    const hGeoRad = geocentricAltitudeDeg * DEG2RAD;
    const azGeoRad = geoHoriz.azimuthDeg * DEG2RAD;
    const xG = rEarthUnits * Math.cos(hGeoRad) * Math.cos(azGeoRad);
    const yG = rEarthUnits * Math.cos(hGeoRad) * Math.sin(azGeoRad);
    const zG = rEarthUnits * Math.sin(hGeoRad) - 1.0;
    const rTopo = Math.hypot(xG, yG, zG) || 1;

    const topocentricAltitudeDeg = Math.asin(clamp(zG / rTopo, -1, 1)) * RAD2DEG;
    const azimuthDeg = geoHoriz.azimuthDeg;
    const refractionDeg = atmosphericRefractionBennettDeg(topocentricAltitudeDeg);
    const apparentAltitudeDeg = topocentricAltitudeDeg + refractionDeg;

    // Angolo parallattico q (Meeus Eq. 14.1) per orientare la falce lunare rispetto allo zenit
    const haRad = geoHoriz.hourAngleDeg * DEG2RAD;
    const latRad = coords.lat * DEG2RAD;
    const qRad = Math.atan2(
      Math.sin(haRad),
      Math.tan(latRad) * Math.cos(eph.decRad) - Math.sin(eph.decRad) * Math.cos(haRad)
    );
    const parallacticAngleDeg = normalizeSignedDeg(qRad * RAD2DEG);
    const zenithBrightLimbAngleDeg = normalizeDeg(eph.brightLimbAngleDeg - parallacticAngleDeg);

    const altitudeDeg = topocentricAltitudeDeg;
    const isAboveHorizon = apparentAltitudeDeg > -0.5;
    const arcNorm = clamp((geoHoriz.hourAngleDeg + 105) / 210, 0, 1);
    const moonX = 0.12 + 0.76 * arcNorm;
    const moonY = clamp((altitudeDeg + 5) / 72, -0.2, 1.0);

    return {
      altitudeDeg,
      geocentricAltitudeDeg,
      topocentricAltitudeDeg,
      apparentAltitudeDeg,
      refractionDeg,
      horizontalParallaxDeg: eph.horizontalParallaxDeg,
      distanceKm: eph.distanceKm,
      azimuthDeg,
      raDeg: eph.raDeg,
      decDeg: eph.decDeg,
      hourAngleDeg: geoHoriz.hourAngleDeg,
      brightLimbAngleDeg: eph.brightLimbAngleDeg,
      parallacticAngleDeg,
      zenithBrightLimbAngleDeg,
      isAboveHorizon,
      // Nell'emisfero sud la falce lunare appare ribaltata rispetto al nord
      southernHemisphereFlip: coords.lat < 0,
      moonX,
      moonY
    };
  }

  // ---------------------------------------------------------------------------
  // Posizione apparente dei 5 pianeti visibili a occhio nudo — 100% offline
  // Fonte: NASA/JPL Solar System Dynamics, E. M. Standish & J. G. Williams (1992),
  // "Approximate Positions of the Planets" (ssd.jpl.nasa.gov/planets/approx_pos.html).
  // Table 1 (1800 AD - 2050 AD) + fallback Table 2a/2b (3000 BC - 3000 AD).
  // ---------------------------------------------------------------------------
  const JPL_TABLE_1_MIN_JD = 2378496.5; // 1800-01-01 00:00 TDB
  const JPL_TABLE_1_MAX_JD = 2469807.5; // 2050-01-01 00:00 TDB
  const JPL_TABLE_2_MIN_JD = 625673.5;  // ~3000 BC
  const JPL_TABLE_2_MAX_JD = 2816787.5; // ~3000 AD

  const JPL_PLANET_VALIDITY = Object.freeze({
    table1: { minYear: 1800, maxYear: 2050, minJd: JPL_TABLE_1_MIN_JD, maxJd: JPL_TABLE_1_MAX_JD },
    table2: { minYear: -3000, maxYear: 3000, minJd: JPL_TABLE_2_MIN_JD, maxJd: JPL_TABLE_2_MAX_JD }
  });

  // [a0, e0, I0, L0, wBar0, Omega0, aDot, eDot, IDot, LDot, wBarDot, OmegaDot]
  const JPL_ELEMENTS_TABLE_1 = {
    mercury: [0.38709927, 0.20563593, 7.00497902, 252.25032350, 77.45779628, 48.33076593, 0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081],
    venus:   [0.72333566, 0.00677672, 3.39467605, 181.97909950, 131.60246718, 76.67984255, 0.00000390, -0.00004107, -0.00078890, 58517.81538729, 0.00268329, -0.27769418],
    earth:   [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0],
    mars:    [1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
    jupiter: [5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
    saturn:  [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]
  };

  const JPL_ELEMENTS_TABLE_2A = {
    mercury: [0.38709843, 0.20563661, 7.00559432, 252.25166724, 77.45771895, 48.33961819, 0.00000000, 0.00002123, -0.00590158, 149472.67486623, 0.15940013, -0.12214182],
    venus:   [0.72332102, 0.00676399, 3.39777545, 181.97970850, 131.76755713, 76.67261496, -0.00000026, -0.00005107, 0.00043494, 58517.81560260, 0.05679648, -0.27274174],
    earth:   [1.00000018, 0.01673163, -0.00054346, 100.46691572, 102.93005885, -5.11260389, -0.00000003, -0.00003661, -0.01337178, 35999.37306329, 0.31795260, -0.24123856],
    mars:    [1.52371243, 0.09336511, 1.85181869, -4.56813164, -23.91744784, 49.71320984, 0.00000097, 0.00009149, -0.00724757, 19140.29934243, 0.45223625, -0.26852431],
    jupiter: [5.20248019, 0.04853590, 1.29861416, 34.33479152, 14.27495244, 100.29282654, -0.00002864, 0.00018026, -0.00322699, 3034.90371757, 0.18199196, 0.13024619],
    saturn:  [9.54149883, 0.05550825, 2.49424102, 50.07571329, 92.86136063, 113.63998702, -0.00003065, -0.00032044, 0.00451969, 1222.11494724, 0.54179478, -0.25015002]
  };

  // Termini aggiuntivi Table 2b per Giove e Saturno (3000 BC - 3000 AD): [b, c, s, f]
  const JPL_ELEMENTS_TABLE_2B = {
    jupiter: [-0.00012452, 0.06064060, -0.35635438, 38.35125000],
    saturn:  [0.00025899, -0.13434469, 0.87320147, 38.35125000]
  };

  const NAKED_EYE_PLANETS = [
    { id: 'mercury', nameIt: 'Mercurio', nameEn: 'Mercury' },
    { id: 'venus',   nameIt: 'Venere',   nameEn: 'Venus' },
    { id: 'mars',    nameIt: 'Marte',    nameEn: 'Mars' },
    { id: 'jupiter', nameIt: 'Giove',    nameEn: 'Jupiter' },
    { id: 'saturn',  nameIt: 'Saturno',  nameEn: 'Saturn' }
  ];

  function computePlanetHeliocentricEclipticJ2000(el, extra2b, T) {
    const a = el[0] + el[6] * T;
    const e = el[1] + el[7] * T;
    const I = (el[2] + el[8] * T) * DEG2RAD;
    const L = el[3] + el[9] * T;
    const wBar = el[4] + el[10] * T;
    const Omega = el[5] + el[11] * T;

    const omega = (wBar - Omega) * DEG2RAD;
    const omegaNode = Omega * DEG2RAD;

    let Mdeg = L - wBar;
    if (extra2b) {
      const fT = extra2b[3] * T * DEG2RAD;
      Mdeg += extra2b[0] * T * T + extra2b[1] * Math.cos(fT) + extra2b[2] * Math.sin(fT);
    }
    Mdeg = normalizeSignedDeg(Mdeg);

    // Risoluzione equazione di Keplero M = E - e* sin(E) (Newton-Raphson, tol = 1e-6 deg)
    const eStar = e * RAD2DEG;
    let Edeg = Mdeg + eStar * Math.sin(Mdeg * DEG2RAD);
    for (let iter = 0; iter < 8; iter++) {
      const Erad = Edeg * DEG2RAD;
      const dM = Mdeg - (Edeg - eStar * Math.sin(Erad));
      const dE = dM / (1.0 - e * Math.cos(Erad));
      Edeg += dE;
      if (Math.abs(dE) <= 1e-6) break;
    }
    const Erad = Edeg * DEG2RAD;

    const xPrime = a * (Math.cos(Erad) - e);
    const yPrime = a * Math.sqrt(Math.max(0, 1.0 - e * e)) * Math.sin(Erad);

    const cosW = Math.cos(omega);
    const sinW = Math.sin(omega);
    const cosO = Math.cos(omegaNode);
    const sinO = Math.sin(omegaNode);
    const cosI = Math.cos(I);
    const sinI = Math.sin(I);

    const xEcl = (cosW * cosO - sinW * sinO * cosI) * xPrime + (-sinW * cosO - cosW * sinO * cosI) * yPrime;
    const yEcl = (cosW * sinO + sinW * cosO * cosI) * xPrime + (-sinW * sinO + cosW * cosO * cosI) * yPrime;
    const zEcl = (sinW * sinI) * xPrime + (cosW * sinI) * yPrime;

    return { x: xEcl, y: yEcl, z: zEcl, r: Math.hypot(xEcl, yEcl, zEcl) };
  }

  function estimatePlanetMagnitude(planetId, rAu, deltaAu, phaseAngleDeg) {
    const base = 5.0 * Math.log10(Math.max(1e-6, rAu * deltaAu));
    const i = clamp(phaseAngleDeg, 0, 180);
    if (planetId === 'mercury') return -0.42 + base + 0.0380 * i - 0.000273 * i * i + 0.000002 * i * i * i;
    if (planetId === 'venus') return -4.40 + base + 0.0009 * i + 0.000239 * i * i - 0.00000065 * i * i * i;
    if (planetId === 'mars') return -1.52 + base + 0.016 * i;
    if (planetId === 'jupiter') return -9.40 + base + 0.005 * i;
    if (planetId === 'saturn') return -8.88 + base + 0.044 * i;
    return base;
  }

  /**
   * Calcola le posizioni apparenti locali dei 5 pianeti visibili a occhio nudo
   * (Mercurio, Venere, Marte, Giove, Saturno) 100% offline.
   */
  function getPlanetPositions(dateInput, lat, lon) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const jdTT = toJulianDayTT(utcMs);
    const T = toJulianCentury(jdTT);
    const lstDeg = getLocalSiderealTimeDeg(utcMs, coords.lon);
    const precMat = getPrecessionMatrixJ2000ToDate(utcMs);

    const useTable1 = jdTT >= JPL_TABLE_1_MIN_JD && jdTT <= JPL_TABLE_1_MAX_JD;
    const inValidityRange = jdTT >= JPL_TABLE_2_MIN_JD && jdTT <= JPL_TABLE_2_MAX_JD;
    const tableUsed = useTable1 ? 'JPL_TABLE_1' : 'JPL_TABLE_2';
    const elementsMap = useTable1 ? JPL_ELEMENTS_TABLE_1 : JPL_ELEMENTS_TABLE_2A;

    const earthPos = computePlanetHeliocentricEclipticJ2000(elementsMap.earth, null, T);
    const earthDistAu = earthPos.r;

    const out = [];
    for (let k = 0; k < NAKED_EYE_PLANETS.length; k++) {
      const meta = NAKED_EYE_PLANETS[k];
      const extra2b = useTable1 ? null : (JPL_ELEMENTS_TABLE_2B[meta.id] || null);
      const pPos = computePlanetHeliocentricEclipticJ2000(elementsMap[meta.id], extra2b, T);

      // Coordinate geocentriche eclittiche J2000
      const gx = pPos.x - earthPos.x;
      const gy = pPos.y - earthPos.y;
      const gz = pPos.z - earthPos.z;
      const deltaAu = Math.hypot(gx, gy, gz) || 1e-6;

      // Rotazione eclittica J2000 -> equatoriale J2000 (ICRF)
      const xEq = gx;
      const yEq = COS_EPS_J2000 * gy - SIN_EPS_J2000 * gz;
      const zEq = SIN_EPS_J2000 * gy + COS_EPS_J2000 * gz;

      const raJ2000Deg = normalizeDeg(Math.atan2(yEq, xEq) * RAD2DEG);
      const decJ2000Deg = Math.asin(clamp(zEq / deltaAu, -1, 1)) * RAD2DEG;

      // Precessione J2000 -> Equinozio della data
      const eqDate = precessEquatorialJ2000ToDate(raJ2000Deg, decJ2000Deg, precMat);
      const horiz = equatorialToHorizontal(eqDate.raDeg, eqDate.decDeg, coords.lat, lstDeg);

      // Angolo di fase (Sole-Pianeta-Terra) ed elongazione (Pianeta-Terra-Sole)
      const cosPhase = clamp((pPos.r * pPos.r + deltaAu * deltaAu - earthDistAu * earthDistAu) / (2 * pPos.r * deltaAu), -1, 1);
      const phaseAngleDeg = Math.acos(cosPhase) * RAD2DEG;
      const cosElong = clamp((earthDistAu * earthDistAu + deltaAu * deltaAu - pPos.r * pPos.r) / (2 * earthDistAu * deltaAu), -1, 1);
      const elongationDeg = Math.acos(cosElong) * RAD2DEG;
      const magnitude = estimatePlanetMagnitude(meta.id, pPos.r, deltaAu, phaseAngleDeg);

      out.push({
        id: meta.id,
        nameIt: meta.nameIt,
        nameEn: meta.nameEn,
        tableUsed,
        inValidityRange,
        raJ2000Deg,
        decJ2000Deg,
        raDeg: eqDate.raDeg,
        decDeg: eqDate.decDeg,
        altitudeDeg: horiz.altitudeDeg,
        apparentAltitudeDeg: horiz.apparentAltitudeDeg,
        refractionDeg: horiz.refractionDeg,
        azimuthDeg: horiz.azimuthDeg,
        hourAngleDeg: horiz.hourAngleDeg,
        isAboveHorizon: horiz.isAboveHorizon,
        distanceAu: deltaAu,
        heliocentricDistanceAu: pPos.r,
        phaseAngleDeg,
        elongationDeg,
        magnitude
      });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Via Lattea procedurale basata sul piano galattico standard IAU 1958 (J2000)
  // Nessun dataset esterno: trasformazione analitica pura + profilo procedurale.
  // ---------------------------------------------------------------------------
  const GALACTIC_NGP_RA_J2000_DEG = 192.85948;
  const GALACTIC_NGP_DEC_J2000_DEG = 27.12825;
  const GALACTIC_LNCP_DEG = 122.93192;

  const SIN_DEC_G = Math.sin(GALACTIC_NGP_DEC_J2000_DEG * DEG2RAD);
  const COS_DEC_G = Math.cos(GALACTIC_NGP_DEC_J2000_DEG * DEG2RAD);

  /**
   * Converte coordinate galattiche IAU 1958 (lDeg, bDeg) in equatoriali J2000 (raDeg, decDeg).
   */
  function galacticToEquatorialJ2000(lDeg, bDeg) {
    const l = normalizeDeg(Number(lDeg) || 0);
    const b = clamp(Number(bDeg) || 0, -90, 90);
    const bRad = b * DEG2RAD;
    const dLRad = (GALACTIC_LNCP_DEG - l) * DEG2RAD;

    const sinB = Math.sin(bRad);
    const cosB = Math.cos(bRad);
    const sinDec = clamp(SIN_DEC_G * sinB + COS_DEC_G * cosB * Math.cos(dLRad), -1, 1);
    const decDeg = Math.asin(sinDec) * RAD2DEG;

    const y = cosB * Math.sin(dLRad);
    const x = COS_DEC_G * sinB - SIN_DEC_G * cosB * Math.cos(dLRad);
    const raDeg = normalizeDeg(GALACTIC_NGP_RA_J2000_DEG + Math.atan2(y, x) * RAD2DEG);

    return { raDeg, decDeg };
  }

  /**
   * Genera la spina procedurale della Via Lattea (b = 0°, l = 0°..360°) orientata
   * astronomicamente rispetto a data, ora e località, con segmenti già ritagliati sull'orizzonte.
   */
  function getMilkyWayHorizontalPath(dateInput, lat, lon, options) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const lstDeg = getLocalSiderealTimeDeg(utcMs, coords.lon);
    const precMat = getPrecessionMatrixJ2000ToDate(utcMs);

    const reqNodes = options && Number.isFinite(options.nodeCount) ? Math.round(options.nodeCount) : 36;
    const nodeCount = clamp(reqNodes, 12, 72);
    const stepDeg = 360.0 / nodeCount;
    const nodes = [];

    for (let i = 0; i < nodeCount; i++) {
      const lDeg = i * stepDeg;
      const eqJ2000 = galacticToEquatorialJ2000(lDeg, 0.0);
      const eqDate = precessEquatorialJ2000ToDate(eqJ2000.raDeg, eqJ2000.decDeg, precMat);
      const horiz = equatorialToHorizontal(eqDate.raDeg, eqDate.decDeg, coords.lat, lstDeg);

      // Profilo procedurale: massimo luminoso verso il centro galattico (l = 0°, Sagittario)
      const angleFromCenterRad = normalizeSignedDeg(lDeg) * DEG2RAD;
      const coreWeight = 0.5 * (1.0 + Math.cos(angleFromCenterRad));
      const halfWidthDeg = 6.0 + 9.0 * Math.pow(coreWeight, 1.6);
      const brightness = 0.24 + 0.76 * Math.pow(coreWeight, 1.35);

      nodes.push({
        lDeg,
        bDeg: 0,
        raJ2000Deg: eqJ2000.raDeg,
        decJ2000Deg: eqJ2000.decDeg,
        raDeg: eqDate.raDeg,
        decDeg: eqDate.decDeg,
        altitudeDeg: horiz.altitudeDeg,
        apparentAltitudeDeg: horiz.apparentAltitudeDeg,
        azimuthDeg: horiz.azimuthDeg,
        isAboveHorizon: horiz.isAboveHorizon,
        coreWeight,
        halfWidthDeg,
        brightness
      });
    }

    const visibleSegments = [];
    for (let i = 0; i < nodeCount; i++) {
      const a = nodes[i];
      const b = nodes[(i + 1) % nodeCount];
      const seg = clipHorizontalSegmentToHorizon(a, b, 0.0);
      if (seg.visible) {
        visibleSegments.push({
          start: seg.start,
          end: seg.end,
          clipped: seg.clipped,
          brightness: 0.5 * (a.brightness + b.brightness),
          halfWidthDeg: 0.5 * (a.halfWidthDeg + b.halfWidthDeg)
        });
      }
    }

    return {
      isProcedural: true,
      coordinateSystem: 'IAU_1958_GALACTIC',
      nodeCount,
      nodes,
      visibleSegments,
      galacticCenter: nodes[0]
    };
  }

  // ---------------------------------------------------------------------------
  // Predisposizione contratto e validatore per futuro catalogo stellare esterno
  // (Fase 3A: ZERO dati stellari di terze parti importati o redistribuiti)
  // ---------------------------------------------------------------------------
  const SKY_CATALOG_SCHEMA_VERSION = '1.0.0';

  function createEmptyCatalogDescriptor() {
    return {
      schemaVersion: SKY_CATALOG_SCHEMA_VERSION,
      isRealCatalog: false,
      status: 'not_installed',
      source: null,
      license: null,
      attribution: null,
      epoch: 'J2000',
      starCount: 0,
      constellationCount: 0,
      stars: [],
      constellations: []
    };
  }

  /**
   * Valida un futuro payload JSON (es. faro-stars-data.json autorizzato) prima dell'importazione.
   * Garantisce:
   * - se isRealCatalog === true: metadati fonte/licenza/attribuzione obbligatori;
   * - se isRealCatalog === false: nessuna stella sintetica può portare etichette di stelle reali.
   */
  function validateExternalStarCatalog(payload) {
    const errors = [];
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {
        valid: false,
        errors: ['Catalog payload must be a JSON object.'],
        summary: { isRealCatalog: false, starCount: 0, constellationCount: 0, source: null, license: null }
      };
    }

    if (payload.schemaVersion !== SKY_CATALOG_SCHEMA_VERSION) {
      errors.push(`Unsupported schemaVersion: expected "${SKY_CATALOG_SCHEMA_VERSION}".`);
    }

    const meta = payload._meta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      errors.push('Missing "_meta" object.');
    }

    const isRealCatalog = Boolean(meta && meta.isRealCatalog === true);
    if (meta && typeof meta.isRealCatalog !== 'boolean') {
      errors.push('"_meta.isRealCatalog" must be a boolean.');
    }

    if (isRealCatalog) {
      if (typeof meta.source !== 'string' || !meta.source.trim()) errors.push('Real catalog requires non-empty "_meta.source".');
      if (typeof meta.license !== 'string' || !meta.license.trim()) errors.push('Real catalog requires non-empty "_meta.license".');
      if (typeof meta.attribution !== 'string' || !meta.attribution.trim()) errors.push('Real catalog requires non-empty "_meta.attribution".');
      if (typeof meta.epoch !== 'string' || !meta.epoch.trim()) errors.push('Real catalog requires non-empty "_meta.epoch" (e.g. "J2000").');
    }

    const stars = Array.isArray(payload.stars) ? payload.stars : null;
    if (!stars) {
      errors.push('"stars" must be an array.');
    } else {
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        let ra;
        let dec;
        let mag;
        let bv;
        let label = null;
        if (Array.isArray(s)) {
          ra = s[0];
          dec = s[1];
          mag = s[2];
          bv = s.length > 3 ? s[3] : null;
        } else if (s && typeof s === 'object') {
          ra = s.raDeg;
          dec = s.decDeg;
          mag = s.mag;
          bv = s.bvIndex !== undefined ? s.bvIndex : null;
          label = s.label !== undefined ? s.label : null;
        } else {
          errors.push(`Star[${i}] must be a tuple [ra, dec, mag, bv?] or object.`);
          continue;
        }
        if (typeof ra !== 'number' || !Number.isFinite(ra) || ra < 0 || ra >= 360) {
          errors.push(`Star[${i}].raDeg out of range [0, 360): ${ra}`);
        }
        if (typeof dec !== 'number' || !Number.isFinite(dec) || dec < -90 || dec > 90) {
          errors.push(`Star[${i}].decDeg out of range [-90, 90]: ${dec}`);
        }
        if (typeof mag !== 'number' || !Number.isFinite(mag) || mag < -2 || mag > 12) {
          errors.push(`Star[${i}].mag out of range [-2, 12]: ${mag}`);
        }
        if (bv !== null && bv !== undefined && (typeof bv !== 'number' || !Number.isFinite(bv) || bv < -0.5 || bv > 3.5)) {
          errors.push(`Star[${i}].bvIndex out of range [-0.5, 3.5]: ${bv}`);
        }
        if (!isRealCatalog && label !== null && label !== '') {
          errors.push(`Star[${i}] cannot carry a real star label when isRealCatalog is false.`);
        }
        if (errors.length >= 25) break;
      }
    }

    const constellations = payload.constellations === undefined ? [] : payload.constellations;
    if (!Array.isArray(constellations)) {
      errors.push('"constellations" must be an array when present.');
    } else if (stars) {
      const starLen = stars.length;
      for (let c = 0; c < constellations.length; c++) {
        const item = constellations[c];
        if (!item || typeof item !== 'object' || typeof item.code !== 'string' || !item.code.trim()) {
          errors.push(`Constellation[${c}] missing valid "code".`);
          continue;
        }
        if (!Array.isArray(item.segments)) {
          errors.push(`Constellation[${c}].segments must be an array.`);
          continue;
        }
        for (let k = 0; k < item.segments.length; k++) {
          const seg = item.segments[k];
          if (!Array.isArray(seg) || seg.length !== 2 ||
              !Number.isInteger(seg[0]) || !Number.isInteger(seg[1]) ||
              seg[0] < 0 || seg[0] >= starLen || seg[1] < 0 || seg[1] >= starLen || seg[0] === seg[1]) {
            errors.push(`Constellation[${c}].segments[${k}] contains invalid star index.`);
            break;
          }
        }
        if (errors.length >= 25) break;
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      summary: {
        isRealCatalog,
        starCount: stars ? stars.length : 0,
        constellationCount: Array.isArray(constellations) ? constellations.length : 0,
        source: meta && typeof meta.source === 'string' ? meta.source : null,
        license: meta && typeof meta.license === 'string' ? meta.license : null
      }
    };
  }

  /**
   * Interfaccia di importazione predisposta per un futuro catalogo stellare autorizzato
   * (es. faro-stars-data.json). Parte sempre vuota e 100% priva di dati terzi.
   */
  function createCatalogImporter() {
    let active = createEmptyCatalogDescriptor();

    function normalizeStarRecord(s, isRealCatalog) {
      if (Array.isArray(s)) {
        return {
          raDeg: s[0],
          decDeg: s[1],
          mag: s[2],
          bvIndex: s.length > 3 && Number.isFinite(s[3]) ? s[3] : null,
          label: null
        };
      }
      return {
        raDeg: s.raDeg,
        decDeg: s.decDeg,
        mag: s.mag,
        bvIndex: Number.isFinite(s.bvIndex) ? s.bvIndex : null,
        label: isRealCatalog && typeof s.label === 'string' && s.label.trim() ? s.label.trim() : null
      };
    }

    return {
      schemaVersion: SKY_CATALOG_SCHEMA_VERSION,
      loadFromJsonObject(payload) {
        const check = validateExternalStarCatalog(payload);
        if (!check.valid) {
          return { ok: false, errors: check.errors, descriptor: active };
        }
        const meta = payload._meta;
        const isReal = meta.isRealCatalog === true;
        active = {
          schemaVersion: SKY_CATALOG_SCHEMA_VERSION,
          isRealCatalog: isReal,
          status: isReal ? 'authorized_loaded' : 'synthetic_demo_loaded',
          source: meta.source || null,
          license: meta.license || null,
          attribution: meta.attribution || null,
          epoch: meta.epoch || 'J2000',
          starCount: payload.stars.length,
          constellationCount: Array.isArray(payload.constellations) ? payload.constellations.length : 0,
          stars: payload.stars.map((s) => normalizeStarRecord(s, isReal)),
          constellations: Array.isArray(payload.constellations) ? payload.constellations.slice() : []
        };
        return { ok: true, errors: [], descriptor: active };
      },
      getProvider() {
        return {
          isRealCatalog: active.isRealCatalog,
          getMetadata() {
            return {
              schemaVersion: active.schemaVersion,
              isRealCatalog: active.isRealCatalog,
              status: active.status,
              source: active.source,
              license: active.license,
              attribution: active.attribution,
              epoch: active.epoch,
              starCount: active.starCount,
              constellationCount: active.constellationCount
            };
          },
          getStars() {
            return active.stars;
          },
          getConstellations() {
            return active.constellations;
          }
        };
      },
      reset() {
        active = createEmptyCatalogDescriptor();
        return active;
      }
    };
  }

  /**
   * Calcola lo stato astronomico completo del cielo per data, coordinate e fuso IANA.
   */
  function computeSkyState(params) {
    const p = (params && typeof params === 'object') ? params : {};
    const utcMs = toUtcMs(p.date !== undefined ? p.date : Date.now());
    const coords = sanitizeCoords(
      p.lat !== undefined ? p.lat : 41.9028,
      p.lon !== undefined ? p.lon : 12.4964
    );
    const cleanTz = resolveSafeTimeZone(p.timeZone || 'Europe/Rome');

    const localParts = getLocalDateParts(utcMs, cleanTz);
    const solarPosition = getSolarPosition(utcMs, coords.lat, coords.lon);
    const solarEvents = getSolarEvents(utcMs, coords.lat, coords.lon, cleanTz);
    const sky = classifySkyPhase(solarPosition);
    const lunarPhase = getLunarPhase(utcMs);
    const lunarPosition = getLunarPosition(utcMs, coords.lat, coords.lon);

    return {
      timestampUtcMs: utcMs,
      coords,
      timeZone: cleanTz,
      utcOffsetMinutes: getTimeZoneOffsetMinutes(utcMs, cleanTz),
      localTime: {
        ...localParts,
        dateKey: formatLocalDateKey(utcMs, cleanTz),
        hm: formatLocalHM(utcMs, cleanTz)
      },
      solarPosition,
      solarEvents,
      skyPhase: sky.phase,
      isDarkUi: sky.isDarkUi,
      phaseProgress: sky.phaseProgress,
      weights: sky.weights,
      atmosphere: sky.atmosphere,
      lunarPhase,
      lunarPosition
    };
  }

  // ---------------------------------------------------------------------------
  // Conversione azimut astronomico (rispetto al Nord geografico) -> 8 direzioni
  // ---------------------------------------------------------------------------
  const CARDINAL_DIRECTIONS_8 = [
    { key: 'N',  labelIt: 'Nord',       labelEn: 'North',     phraseIt: 'Guarda verso nord.',        phraseEn: 'Look north.' },
    { key: 'NE', labelIt: 'Nord-est',   labelEn: 'Northeast', phraseIt: 'Guarda tra nord ed est.',   phraseEn: 'Look northeast.' },
    { key: 'E',  labelIt: 'Est',        labelEn: 'East',      phraseIt: 'Guarda verso est.',         phraseEn: 'Look east.' },
    { key: 'SE', labelIt: 'Sud-est',    labelEn: 'Southeast', phraseIt: 'Guarda tra sud ed est.',    phraseEn: 'Look southeast.' },
    { key: 'S',  labelIt: 'Sud',        labelEn: 'South',     phraseIt: 'Guarda verso sud.',         phraseEn: 'Look south.' },
    { key: 'SW', labelIt: 'Sud-ovest',  labelEn: 'Southwest', phraseIt: 'Guarda tra sud e ovest.',   phraseEn: 'Look southwest.' },
    { key: 'W',  labelIt: 'Ovest',      labelEn: 'West',      phraseIt: 'Guarda verso ovest.',       phraseEn: 'Look west.' },
    { key: 'NW', labelIt: 'Nord-ovest', labelEn: 'Northwest', phraseIt: 'Guarda tra nord e ovest.',  phraseEn: 'Look northwest.' }
  ];

  function azimuthToCardinalDirection(azimuthDeg, lang) {
    const raw = Number(azimuthDeg);
    if (!Number.isFinite(raw)) return null;
    const normalized = normalizeDeg(raw);
    const idx = Math.floor(((normalized + 22.5) % 360) / 45) % 8;
    const sector = CARDINAL_DIRECTIONS_8[idx];
    const rawLang = typeof lang === 'string' ? lang.trim().toLowerCase().split(/[-_]/)[0] : '';
    const normCode = (globalThis.AppI18n && typeof globalThis.AppI18n.normalizeCode === 'function')
      ? globalThis.AppI18n.normalizeCode(rawLang)
      : (['it', 'en', 'es', 'fr', 'de'].includes(rawLang) ? rawLang : '');
    const effLang = (normCode && normCode !== 'auto') ? normCode : 'it';
    const langDict = (effLang !== 'it' && globalThis.AppI18n && globalThis.AppI18n.dicts && globalThis.AppI18n.dicts[effLang])
      ? globalThis.AppI18n.dicts[effLang]
      : null;
    const resolveDirText = (itVal, enVal) => {
      if (effLang === 'it') return itVal;
      if (langDict && Object.prototype.hasOwnProperty.call(langDict, itVal)) return langDict[itVal];
      return effLang === 'en' ? enVal : itVal;
    };
    return {
      key: sector.key,
      azimuthDeg: normalized,
      label: resolveDirText(sector.labelIt, sector.labelEn),
      labelIt: sector.labelIt,
      labelEn: sector.labelEn,
      phrase: resolveDirText(sector.phraseIt, sector.phraseEn),
      phraseIt: sector.phraseIt,
      phraseEn: sector.phraseEn
    };
  }

  return {
    VERSION: '1.1.0',
    SYNODIC_MONTH_DAYS,
    SKY_CATALOG_SCHEMA_VERSION,
    JPL_PLANET_VALIDITY,
    isValidTimeZone,
    resolveSafeTimeZone,
    getLocalDateParts,
    getTimeZoneOffsetMinutes,
    localDateTimeToUtcMs,
    formatLocalHM,
    formatLocalDateKey,
    toJulianDay,
    toJulianDayTT,
    estimateDeltaTSeconds,
    getGreenwichSiderealTimeDeg,
    getLocalSiderealTimeDeg,
    getPrecessionMatrixJ2000ToDate,
    precessEquatorialJ2000ToDate,
    atmosphericRefractionBennettDeg,
    equatorialToHorizontal,
    clipHorizontalSegmentToHorizon,
    getSolarPosition,
    getSolarEvents,
    classifySkyPhase,
    getLunarPhase,
    getLunarPosition,
    azimuthToCardinalDirection,
    getPlanetPositions,
    galacticToEquatorialJ2000,
    getMilkyWayHorizontalPath,
    createEmptyCatalogDescriptor,
    validateExternalStarCatalog,
    createCatalogImporter,
    computeSkyState
  };
});
