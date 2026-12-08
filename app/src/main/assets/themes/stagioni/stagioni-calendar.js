/**
 * Un Passo Alla Volta — Tema «Le Stagioni» (Fase 1B)
 * Motore astronomico stagionale offline (equinozi e solstizi, Jean Meeus Cap. 27).
 *
 * Caratteristiche:
 * - Calcolo esatto offline di Equinozio di marzo, Solstizio di giugno,
 *   Equinozio di settembre e Solstizio di dicembre (accuratezza ~1 minuto, 1900–2100).
 * - Riconoscimento automatico dell'emisfero geografico (Nord: lat >= 0, Sud: lat < 0).
 * - Transizione simmetrica di 30 giorni (±15 giorni attorno a ogni evento astronomico)
 *   con curva coseno morbida C¹ (zero scatti, zero sovrapposizioni, continuità a cavallo
 *   d'anno e negli anni bisestili).
 * - Nessuna dipendenza di rete o esterna.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.StagioniCalendar = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const TRANSITION_HALF_DAYS = 15;
  const TRANSITION_TOTAL_DAYS = TRANSITION_HALF_DAYS * 2; // 30 giorni complessivi
  const TRANSITION_HALF_MS = TRANSITION_HALF_DAYS * DAY_MS;
  const TRANSITION_TOTAL_MS = TRANSITION_TOTAL_DAYS * DAY_MS;

  const VALID_SEASONS = ['spring', 'summer', 'autumn', 'winter'];
  const DEG2RAD = Math.PI / 180;

  // Tabella 27.C di Jean Meeus (Astronomical Algorithms, 2ª ed.) — 24 termini periodici
  const MEEUS_TERMS = [
    [485, 324.96, 1934.136],
    [203, 337.23, 32964.467],
    [199, 342.08, 20.186],
    [182, 27.85, 445267.112],
    [156, 73.14, 45036.886],
    [136, 171.52, 22518.443],
    [77, 222.54, 65928.934],
    [74, 296.72, 3034.906],
    [70, 243.58, 9037.513],
    [58, 119.81, 33718.147],
    [52, 297.17, 150.678],
    [50, 21.02, 2281.226],
    [45, 247.54, 29929.562],
    [44, 325.15, 31555.956],
    [29, 60.93, 4443.417],
    [18, 155.12, 67555.328],
    [17, 288.79, 4562.452],
    [16, 198.04, 62894.029],
    [14, 199.76, 31436.921],
    [12, 95.39, 14577.848],
    [12, 287.11, 31931.756],
    [12, 320.81, 34777.259],
    [9, 227.73, 1222.114],
    [8, 15.45, 16859.074]
  ];

  function clamp(v, min, max) {
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function estimateDeltaTSeconds(year) {
    const y = Number(year);
    if (!Number.isFinite(y)) return 69.2;
    if (y >= 2005 && y <= 2050) {
      const t = y - 2000;
      return 62.92 + 0.32217 * t + 0.005589 * t * t;
    }
    if (y > 2050 && y <= 2150) {
      const u = (y - 1820) / 100;
      return -20 + 32 * u * u - 0.5628 * (2150 - y);
    }
    return 69.2;
  }

  function computeAstronomicalEventMs(year, eventType) {
    const Y = (year - 2000) / 1000;
    const Y2 = Y * Y;
    const Y3 = Y2 * Y;
    const Y4 = Y3 * Y;
    let jde0;
    if (eventType === 'march') {
      jde0 = 2451623.80984 + 365242.37404 * Y + 0.05169 * Y2 - 0.00411 * Y3 - 0.00057 * Y4;
    } else if (eventType === 'june') {
      jde0 = 2451716.56767 + 365241.62603 * Y + 0.00325 * Y2 + 0.00888 * Y3 - 0.00030 * Y4;
    } else if (eventType === 'september') {
      jde0 = 2451810.21715 + 365242.01767 * Y - 0.11575 * Y2 + 0.00337 * Y3 + 0.00078 * Y4;
    } else {
      jde0 = 2451900.05952 + 365242.74049 * Y - 0.06223 * Y2 - 0.00823 * Y3 + 0.00032 * Y4;
    }

    const T = (jde0 - 2451545.0) / 36525.0;
    const W = (35999.373 * T - 2.47) * DEG2RAD;
    const dLambda = 1 + 0.0334 * Math.cos(W) + 0.0007 * Math.cos(2 * W);

    let S = 0;
    for (let i = 0; i < MEEUS_TERMS.length; i++) {
      const term = MEEUS_TERMS[i];
      S += term[0] * Math.cos((term[1] + term[2] * T) * DEG2RAD);
    }

    const jde = jde0 + (0.00001 * S) / dLambda;
    const deltaTMs = estimateDeltaTSeconds(year) * 1000;
    return Math.round((jde - 2440587.5) * DAY_MS - deltaTMs);
  }

  function getYearEvents(year) {
    const y = Math.trunc(Number(year));
    return {
      year: y,
      march: computeAstronomicalEventMs(y, 'march'),
      june: computeAstronomicalEventMs(y, 'june'),
      september: computeAstronomicalEventMs(y, 'september'),
      december: computeAstronomicalEventMs(y, 'december')
    };
  }

  function resolveHemisphere(latitude) {
    if (typeof latitude === 'number' && Number.isFinite(latitude) && latitude < 0) {
      return 'south';
    }
    return 'north';
  }

  function getEventSeasonPair(eventType, hemisphere) {
    const isSouth = hemisphere === 'south';
    if (eventType === 'march') {
      return isSouth ? { from: 'summer', to: 'autumn' } : { from: 'winter', to: 'spring' };
    }
    if (eventType === 'june') {
      return isSouth ? { from: 'autumn', to: 'winter' } : { from: 'spring', to: 'summer' };
    }
    if (eventType === 'september') {
      return isSouth ? { from: 'winter', to: 'spring' } : { from: 'summer', to: 'autumn' };
    }
    return isSouth ? { from: 'spring', to: 'summer' } : { from: 'autumn', to: 'winter' };
  }

  function smoothCosineWeight(u) {
    const t = clamp(u, 0, 1);
    return 0.5 - 0.5 * Math.cos(Math.PI * t);
  }

  function computeSeasonState(dateOrMs, options) {
    const opts = options || {};
    const tMs = (dateOrMs instanceof Date)
      ? dateOrMs.getTime()
      : (typeof dateOrMs === 'number' && Number.isFinite(dateOrMs) ? dateOrMs : Date.now());
    const safeMs = Number.isFinite(tMs) ? tMs : Date.now();
    const hemisphere = opts.hemisphere === 'south'
      ? 'south'
      : (opts.hemisphere === 'north' ? 'north' : resolveHemisphere(opts.latitude));

    const refYear = new Date(safeMs).getUTCFullYear();
    const timeline = [];
    const eventKeys = ['march', 'june', 'september', 'december'];

    for (let y = refYear - 1; y <= refYear + 1; y++) {
      const evs = getYearEvents(y);
      for (let i = 0; i < eventKeys.length; i++) {
        const key = eventKeys[i];
        const pair = getEventSeasonPair(key, hemisphere);
        const eventMs = evs[key];
        timeline.push({
          year: y,
          eventType: key,
          eventMs: eventMs,
          windowStartMs: eventMs - TRANSITION_HALF_MS,
          windowEndMs: eventMs + TRANSITION_HALF_MS,
          fromSeason: pair.from,
          toSeason: pair.to
        });
      }
    }

    for (let i = 0; i < timeline.length; i++) {
      const ev = timeline[i];
      if (safeMs >= ev.windowStartMs && safeMs <= ev.windowEndMs) {
        const linearProgress = clamp((safeMs - ev.windowStartMs) / TRANSITION_TOTAL_MS, 0, 1);
        const weight = smoothCosineWeight(linearProgress);
        const inTransition = linearProgress > 0 && linearProgress < 1;
        const dominantSeason = weight < 0.5 ? ev.fromSeason : ev.toSeason;
        return {
          timestampMs: safeMs,
          hemisphere: hemisphere,
          fromSeason: ev.fromSeason,
          toSeason: ev.toSeason,
          dominantSeason: dominantSeason,
          linearProgress: linearProgress,
          weight: weight,
          inTransition: inTransition,
          activeEvent: {
            type: ev.eventType,
            year: ev.year,
            eventMs: ev.eventMs,
            windowStartMs: ev.windowStartMs,
            windowEndMs: ev.windowEndMs
          }
        };
      }
    }

    let lastEvent = timeline[0];
    for (let i = 0; i < timeline.length; i++) {
      if (timeline[i].eventMs <= safeMs) {
        lastEvent = timeline[i];
      } else {
        break;
      }
    }

    return {
      timestampMs: safeMs,
      hemisphere: hemisphere,
      fromSeason: lastEvent.toSeason,
      toSeason: lastEvent.toSeason,
      dominantSeason: lastEvent.toSeason,
      linearProgress: 0,
      weight: 0,
      inTransition: false,
      activeEvent: null
    };
  }

  function createManualSeasonState(seasonId, hemisphere) {
    const clean = VALID_SEASONS.indexOf(seasonId) !== -1 ? seasonId : 'spring';
    return {
      timestampMs: Date.now(),
      hemisphere: hemisphere === 'south' ? 'south' : 'north',
      fromSeason: clean,
      toSeason: clean,
      dominantSeason: clean,
      linearProgress: 0,
      weight: 0,
      inTransition: false,
      activeEvent: null,
      isManual: true
    };
  }

  return {
    DAY_MS: DAY_MS,
    TRANSITION_HALF_DAYS: TRANSITION_HALF_DAYS,
    TRANSITION_TOTAL_DAYS: TRANSITION_TOTAL_DAYS,
    VALID_SEASONS: VALID_SEASONS.slice(),
    computeAstronomicalEventMs: computeAstronomicalEventMs,
    getYearEvents: getYearEvents,
    resolveHemisphere: resolveHemisphere,
    smoothCosineWeight: smoothCosineWeight,
    computeSeasonState: computeSeasonState,
    createManualSeasonState: createManualSeasonState
  };
});
