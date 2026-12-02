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
  // Fasi lunari reali e posizione topocentrica (Jean Meeus, Cap. 47-48)
  // Completamente indipendenti dalla fase del cielo!
  // ---------------------------------------------------------------------------
  const LUNAR_PHASE_NAMES = [
    { key: 'new_moon', it: 'Luna nuova', en: 'New Moon' },
    { key: 'waxing_crescent', it: 'Luna crescente', en: 'Waxing Crescent' },
    { key: 'first_quarter', it: 'Primo quarto', en: 'First Quarter' },
    { key: 'waxing_gibbous', it: 'Gibbosa crescente', en: 'Waxing Gibbous' },
    { key: 'full_moon', it: 'Luna piena', en: 'Full Moon' },
    { key: 'waning_gibbous', it: 'Gibbosa calante', en: 'Waning Gibbous' },
    { key: 'last_quarter', it: 'Ultimo quarto', en: 'Last Quarter' },
    { key: 'waning_crescent', it: 'Luna calante', en: 'Waning Crescent' }
  ];

  function computeLunarEphemeris(jd) {
    const T = toJulianCentury(jd);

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
    const solarEph = computeSolarEphemeris(jd);
    const elongationDeg = normalizeDeg(lonDeg - solarEph.apparentLong);
    const phase = elongationDeg / 360.0;
    const ageDays = phase * SYNODIC_MONTH_DAYS;

    // Coordinate equatoriali (RA, Dec)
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

    return {
      lonDeg,
      latDeg,
      raDeg: normalizeDeg(raRad * RAD2DEG),
      decRad,
      decDeg: decRad * RAD2DEG,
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
    const jd = toJulianDay(utcMs);
    const eph = computeLunarEphemeris(jd);
    const idx = classifyLunarPhaseIndex(eph.phase);
    const info = LUNAR_PHASE_NAMES[idx];
    const isWaxing = eph.phase < 0.5;

    return {
      phase: eph.phase,                   // 0..1 (0=nuova, 0.25=primo quarto, 0.5=piena, 0.75=ultimo quarto)
      illumination: eph.illumination,     // 0..1 frazione illuminata reale
      ageDays: eph.ageDays,               // 0..29.53 giorni dalla luna nuova
      elongationDeg: eph.elongationDeg,
      isWaxing,
      phaseIndex: idx,
      key: info.key,
      nameIt: info.it,
      nameEn: info.en
    };
  }

  /**
   * Calcola la posizione topocentrica della Luna (altitudine, azimut e coordinate cielo).
   */
  function getLunarPosition(dateInput, lat, lon) {
    const utcMs = toUtcMs(dateInput);
    const coords = sanitizeCoords(lat, lon);
    const jd = toJulianDay(utcMs);
    const eph = computeLunarEphemeris(jd);
    const T = toJulianCentury(jd);

    // Tempo siderale medio di Greenwich (Meeus Eq. 12.4, gradi)
    const gmstDeg = normalizeDeg(
      280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T
    );
    const lstDeg = normalizeDeg(gmstDeg + coords.lon);
    const haDeg = normalizeSignedDeg(lstDeg - eph.raDeg);
    const haRad = haDeg * DEG2RAD;
    const latRad = coords.lat * DEG2RAD;

    const sinAlt = clamp(
      Math.sin(latRad) * Math.sin(eph.decRad) +
      Math.cos(latRad) * Math.cos(eph.decRad) * Math.cos(haRad),
      -1,
      1
    );
    const altitudeDeg = Math.asin(sinAlt) * RAD2DEG;
    const cosAlt = Math.cos(altitudeDeg * DEG2RAD);

    let azimuthDeg;
    if (cosAlt < 1e-6) {
      azimuthDeg = coords.lat >= 0 ? 180 : 0;
    } else {
      const cosAz = clamp(
        (Math.sin(eph.decRad) - Math.sin(latRad) * sinAlt) / (Math.cos(latRad) * cosAlt),
        -1,
        1
      );
      const azBase = Math.acos(cosAz) * RAD2DEG;
      azimuthDeg = haDeg > 0 ? normalizeDeg(360 - azBase) : normalizeDeg(azBase);
    }

    const isAboveHorizon = altitudeDeg > -0.5;
    const arcNorm = clamp((haDeg + 105) / 210, 0, 1);
    const moonX = 0.12 + 0.76 * arcNorm;
    const moonY = clamp((altitudeDeg + 5) / 72, -0.2, 1.0);

    return {
      altitudeDeg,
      azimuthDeg,
      hourAngleDeg: haDeg,
      isAboveHorizon,
      // Nell'emisfero sud la falce lunare appare ribaltata rispetto al nord
      southernHemisphereFlip: coords.lat < 0,
      moonX,
      moonY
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

  return {
    VERSION: '1.0.0',
    SYNODIC_MONTH_DAYS,
    isValidTimeZone,
    resolveSafeTimeZone,
    getLocalDateParts,
    getTimeZoneOffsetMinutes,
    localDateTimeToUtcMs,
    formatLocalHM,
    formatLocalDateKey,
    toJulianDay,
    getSolarPosition,
    getSolarEvents,
    classifySkyPhase,
    getLunarPhase,
    getLunarPosition,
    computeSkyState
  };
});
