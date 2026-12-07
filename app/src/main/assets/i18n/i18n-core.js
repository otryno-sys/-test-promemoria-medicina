/* Un Passo Alla Volta — Centralized Offline Multilingual Engine (IT, EN, ES, FR, DE) */
(function (global) {
  'use strict';

  const SUPPORTED_LANGS = ['it', 'en', 'es', 'fr', 'de'];
  const PREF_AUTO = 'auto';
  const FALLBACK_LANG = 'it';
  const STORAGE_KEY = 'app_lang_v1';

  const LOCALE_BY_LANG = {
    it: 'it-IT',
    en: 'en-GB',
    es: 'es-ES',
    fr: 'fr-FR',
    de: 'de-DE'
  };

  const MONTH_NAMES = {
    it: ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'],
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    es: ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'],
    fr: ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'],
    de: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']
  };

  // JS weekday order: 0 = Sun .. 6 = Sat
  const WEEKDAY_SHORT_SUN0 = {
    it: ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'],
    en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    es: ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'],
    fr: ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'],
    de: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
  };

  // Calendar grid order: Mon .. Sun
  const WEEKDAY_SHORT_MON0 = {
    it: ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'],
    en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    es: ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'],
    fr: ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'],
    de: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
  };

  const LUNAR_PHASES = {
    new_moon:        { it: 'Luna nuova',            en: 'New Moon',        es: 'Luna nueva',          fr: 'Nouvelle lune',        de: 'Neumond' },
    waxing_crescent: { it: 'Luna crescente',        en: 'Waxing Crescent', es: 'Luna creciente',      fr: 'Premier croissant',    de: 'Zunehmende Sichel' },
    first_quarter:   { it: 'Primo quarto',          en: 'First Quarter',   es: 'Cuarto creciente',    fr: 'Premier quartier',     de: 'Erstes Viertel' },
    waxing_gibbous:  { it: 'Gibbosa crescente',     en: 'Waxing Gibbous',  es: 'Gibosa creciente',    fr: 'Gibbeuse croissante',  de: 'Zunehmender Mond' },
    full_moon:       { it: 'Luna piena',            en: 'Full Moon',       es: 'Luna llena',          fr: 'Pleine lune',          de: 'Vollmond' },
    waning_gibbous:  { it: 'Gibbosa calante',       en: 'Waning Gibbous',  es: 'Gibosa menguante',    fr: 'Gibbeuse décroissante',de: 'Abnehmender Mond' },
    last_quarter:    { it: 'Ultimo quarto',         en: 'Last Quarter',    es: 'Cuarto menguante',    fr: 'Dernier quartier',     de: 'Letztes Viertel' },
    waning_crescent: { it: 'Luna calante',          en: 'Waning Crescent', es: 'Luna menguante',      fr: 'Dernier croissant',    de: 'Abnehmende Sichel' }
  };

  const dicts = { en: Object.create(null), es: Object.create(null), fr: Object.create(null), de: Object.create(null) };
  const phDicts = { en: Object.create(null), es: Object.create(null), fr: Object.create(null), de: Object.create(null) };
  const moodMaps = { en: Object.create(null), es: Object.create(null), fr: Object.create(null), de: Object.create(null) };
  const weeklyQuotes = { it: [], en: [], es: [], fr: [], de: [] };
  const genderVariants = { it: null, en: null, es: null, fr: null, de: null };

  function normalizeCode(raw) {
    if (typeof raw !== 'string') return '';
    const clean = raw.trim().toLowerCase();
    if (!clean) return '';
    if (clean === PREF_AUTO) return PREF_AUTO;
    const base = clean.split(/[-_]/)[0];
    return SUPPORTED_LANGS.includes(base) ? base : '';
  }

  function normalizePref(raw) {
    const c = normalizeCode(raw);
    return c || PREF_AUTO;
  }

  function getDeviceLanguage() {
    try {
      if (global.AndroidBridge && typeof global.AndroidBridge.getDeviceLanguage === 'function') {
        const nativeLang = global.AndroidBridge.getDeviceLanguage();
        if (nativeLang && typeof nativeLang === 'string') return nativeLang;
      }
    } catch (_) {}
    try {
      if (global.navigator) {
        if (Array.isArray(global.navigator.languages) && global.navigator.languages.length > 0) {
          return String(global.navigator.languages[0] || '');
        }
        if (global.navigator.language) return String(global.navigator.language);
      }
    } catch (_) {}
    return FALLBACK_LANG;
  }

  function resolveEffectiveLang(pref, deviceLang) {
    const normPref = normalizePref(pref);
    if (normPref !== PREF_AUTO && SUPPORTED_LANGS.includes(normPref)) {
      return normPref;
    }
    const normDev = normalizeCode(deviceLang);
    if (normDev && normDev !== PREF_AUTO && SUPPORTED_LANGS.includes(normDev)) {
      return normDev;
    }
    return FALLBACK_LANG;
  }

  function getPreference() {
    try {
      const raw = global.localStorage ? global.localStorage.getItem(STORAGE_KEY) : null;
      return normalizePref(raw);
    } catch (_) {
      return PREF_AUTO;
    }
  }

  function getEffectiveLang() {
    return resolveEffectiveLang(getPreference(), getDeviceLanguage());
  }

  function getLocaleTag(lang) {
    const eff = normalizeCode(lang) || getEffectiveLang();
    return LOCALE_BY_LANG[eff] || LOCALE_BY_LANG[FALLBACK_LANG];
  }

  function registerLang(lang, bundle) {
    const code = normalizeCode(lang);
    if (!code || code === PREF_AUTO || !bundle || typeof bundle !== 'object') return;
    if (bundle.strings && typeof bundle.strings === 'object' && dicts[code]) {
      Object.assign(dicts[code], bundle.strings);
    }
    if (bundle.placeholders && typeof bundle.placeholders === 'object' && phDicts[code]) {
      Object.assign(phDicts[code], bundle.placeholders);
    }
    if (bundle.mood && typeof bundle.mood === 'object' && moodMaps[code]) {
      Object.assign(moodMaps[code], bundle.mood);
    }
    if (Array.isArray(bundle.weeklyQuotes)) {
      weeklyQuotes[code] = bundle.weeklyQuotes.slice();
    }
    if (bundle.gender && typeof bundle.gender === 'object') {
      genderVariants[code] = bundle.gender;
    }
  }

  function interpolate(str, params) {
    if (!params || typeof str !== 'string') return str;
    return str.replace(/\{(\w+)\}/g, (match, k) => (
      Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : match
    ));
  }

  function t(itText, enFallback, params) {
    if (typeof itText !== 'string') return '';
    const lang = getEffectiveLang();
    let out = itText;
    if (lang === 'en') {
      out = (dicts.en && Object.prototype.hasOwnProperty.call(dicts.en, itText))
        ? dicts.en[itText]
        : (typeof enFallback === 'string' && enFallback ? enFallback : itText);
    } else if (lang !== 'it' && dicts[lang]) {
      if (Object.prototype.hasOwnProperty.call(dicts[lang], itText)) {
        out = dicts[lang][itText];
      } else if (typeof enFallback === 'string' && Object.prototype.hasOwnProperty.call(dicts[lang], enFallback)) {
        out = dicts[lang][enFallback];
      } else {
        out = itText;
      }
    }
    return params ? interpolate(out, params) : out;
  }

  function tf(itTpl, enTpl, args) {
    const raw = t(itTpl, enTpl);
    if (!Array.isArray(args) || !args.length) return raw;
    return raw.replace(/\{(\d+)\}/g, (match, idxStr) => {
      const i = Number(idxStr);
      return (i >= 0 && i < args.length) ? String(args[i]) : match;
    });
  }

  function ph(itPlaceholder, enFallback) {
    if (typeof itPlaceholder !== 'string') return '';
    const lang = getEffectiveLang();
    if (lang === 'it') return itPlaceholder;
    if (lang === 'en') {
      return (phDicts.en && Object.prototype.hasOwnProperty.call(phDicts.en, itPlaceholder))
        ? phDicts.en[itPlaceholder]
        : (enFallback || itPlaceholder);
    }
    if (phDicts[lang] && Object.prototype.hasOwnProperty.call(phDicts[lang], itPlaceholder)) {
      return phDicts[lang][itPlaceholder];
    }
    return itPlaceholder;
  }

  function hasTranslation(lang, itKey) {
    const code = normalizeCode(lang);
    if (code === 'it') return true;
    return Boolean(dicts[code] && Object.prototype.hasOwnProperty.call(dicts[code], itKey));
  }

  function formatMood(itMood, lang) {
    if (!itMood) return '';
    const code = normalizeCode(lang) || getEffectiveLang();
    if (code === 'it') return itMood;
    const map = moodMaps[code];
    return (map && map[itMood]) ? map[itMood] : itMood;
  }

  function getMonthNames(lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    return MONTH_NAMES[code] || MONTH_NAMES.it;
  }

  function getWeekdayShortSun0(lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    return WEEKDAY_SHORT_SUN0[code] || WEEKDAY_SHORT_SUN0.it;
  }

  function getWeekdayShortMon0(lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    return WEEKDAY_SHORT_MON0[code] || WEEKDAY_SHORT_MON0.it;
  }

  function getLunarPhaseLabel(phaseKey, lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    const row = LUNAR_PHASES[phaseKey];
    if (!row) return phaseKey || '';
    return row[code] || row.it;
  }

  function getWeeklyQuotes(lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    return (weeklyQuotes[code] && weeklyQuotes[code].length) ? weeklyQuotes[code] : weeklyQuotes.it;
  }

  function getGenderVariantSet(gender, lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    const g = (gender === 'm' || gender === 'f') ? gender : 'neutral';
    const langSet = genderVariants[code];
    if (langSet) {
      return langSet[g] || langSet.neutral || null;
    }
    return null;
  }

  function getAutoOptionLabel(lang) {
    const code = normalizeCode(lang) || getEffectiveLang();
    switch (code) {
      case 'en': return 'Automatic (device language)';
      case 'es': return 'Automático (idioma del dispositivo)';
      case 'fr': return 'Automatique (langue de l\'appareil)';
      case 'de': return 'Automatisch (Gerätesprache)';
      default: return 'Automatico (lingua del dispositivo)';
    }
  }

  function getAppTitle(lang) {
    // Brand name remains "Un Passo Alla Volta" across all languages
    return 'Un Passo Alla Volta';
  }

  global.AppI18n = {
    SUPPORTED_LANGS,
    PREF_AUTO,
    FALLBACK_LANG,
    STORAGE_KEY,
    LOCALE_BY_LANG,
    dicts,
    phDicts,
    moodMaps,
    weeklyQuotes,
    genderVariants,
    normalizeCode,
    normalizePref,
    getDeviceLanguage,
    resolveEffectiveLang,
    getPreference,
    getEffectiveLang,
    getLocaleTag,
    registerLang,
    t,
    tf,
    ph,
    hasTranslation,
    formatMood,
    getMonthNames,
    getWeekdayShortSun0,
    getWeekdayShortMon0,
    getLunarPhaseLabel,
    getWeeklyQuotes,
    getGenderVariantSet,
    getAutoOptionLabel,
    getAppTitle
  };
})(typeof window !== 'undefined' ? window : globalThis);
