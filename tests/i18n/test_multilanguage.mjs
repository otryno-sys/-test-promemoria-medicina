#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const ASSETS = path.join(REPO_ROOT, 'app/src/main/assets');
const I18N_DIR = path.join(ASSETS, 'i18n');

function loadI18nContext({ pref = null, deviceLang = 'it-IT', nativeLang = null } = {}) {
  const storage = new Map();
  if (pref !== null) storage.set('app_lang_v1', pref);
  const sandbox = {
    window: null,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    navigator: { language: deviceLang, languages: [deviceLang] },
    AndroidBridge: nativeLang ? { getDeviceLanguage: () => nativeLang } : undefined,
    console
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n-core.js', 'lang-en.js', 'lang-es.js', 'lang-fr.js', 'lang-de.js']) {
    vm.runInContext(fs.readFileSync(path.join(I18N_DIR, file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('M1: Auto-detection resolves IT, EN, ES, FR, DE from device/native locale and falls back to Italian', () => {
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'it-IT' }).AppI18n.getEffectiveLang(), 'it');
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'en-US' }).AppI18n.getEffectiveLang(), 'en');
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'es-MX' }).AppI18n.getEffectiveLang(), 'es');
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'fr-CA' }).AppI18n.getEffectiveLang(), 'fr');
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'de-AT' }).AppI18n.getEffectiveLang(), 'de');
  // Unset preference behaves as auto
  assert.equal(loadI18nContext({ pref: null, deviceLang: 'fr-FR' }).AppI18n.getEffectiveLang(), 'fr');
  // Native AndroidBridge.getDeviceLanguage overrides navigator when in auto mode
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'en-US', nativeLang: 'de' }).AppI18n.getEffectiveLang(), 'de');
  // Unsupported language -> deterministic Italian fallback
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'pt-BR' }).AppI18n.getEffectiveLang(), 'it');
  assert.equal(loadI18nContext({ pref: 'auto', deviceLang: 'ja-JP' }).AppI18n.getEffectiveLang(), 'it');
});

test('M2: Manual language preference always overrides device language and supports returning to auto', () => {
  const sb = loadI18nContext({ pref: 'es', deviceLang: 'en-US', nativeLang: 'en' });
  assert.equal(sb.AppI18n.getPreference(), 'es');
  assert.equal(sb.AppI18n.getEffectiveLang(), 'es');
  assert.equal(sb.AppI18n.getLocaleTag(), 'es-ES');

  // Switch back to auto -> follows device language (en)
  sb.localStorage.setItem('app_lang_v1', 'auto');
  assert.equal(sb.AppI18n.getPreference(), 'auto');
  assert.equal(sb.AppI18n.getEffectiveLang(), 'en');
  assert.equal(sb.AppI18n.getLocaleTag(), 'en-GB');
});

test('M3: 100% key parity across EN, ES, FR, DE dictionaries (strings, placeholders, mood, weeklyQuotes)', () => {
  const sb = loadI18nContext({ pref: 'it' });
  const { dicts, phDicts, moodMaps, weeklyQuotes } = sb.AppI18n;
  const enKeys = Object.keys(dicts.en);
  const enPhKeys = Object.keys(phDicts.en);
  assert.ok(enKeys.length >= 780, `Expected >= 780 keys, got ${enKeys.length}`);
  assert.ok(enPhKeys.length >= 25, `Expected >= 25 placeholder keys, got ${enPhKeys.length}`);

  for (const lang of ['es', 'fr', 'de']) {
    const missing = enKeys.filter(k => !Object.prototype.hasOwnProperty.call(dicts[lang], k) || !dicts[lang][k].trim());
    assert.equal(missing.length, 0, `${lang} missing/empty string keys: ${missing.slice(0, 5).join(', ')}`);
    const missingPh = enPhKeys.filter(k => !Object.prototype.hasOwnProperty.call(phDicts[lang], k) || !phDicts[lang][k].trim());
    assert.equal(missingPh.length, 0, `${lang} missing/empty placeholder keys: ${missingPh.join(', ')}`);
    assert.equal(Object.keys(moodMaps[lang]).length, 4, `${lang} must have 4 mood mappings`);
    assert.equal(weeklyQuotes[lang].length, 5, `${lang} must have 5 weekly quotes`);
  }
});

test('M4: Grammatical gender variants present for ES/FR (m/f/neutral) and natural inclusive for EN/DE', () => {
  const sb = loadI18nContext({ pref: 'it' });
  const reqKeys = ['bricksBtnSuffix', 'bricksIntroSuffix', 'brickPrompt', 'brickPlaceholder', 'brickEmptyToast', 'letterTitlePlaceholder', 'progressUnder70', 'paroleDefault', 'incoraggiamento', 'buongiorno', 'settimanali'];

  for (const lang of ['en', 'es', 'fr', 'de']) {
    for (const g of ['neutral', 'm', 'f']) {
      const set = sb.AppI18n.getGenderVariantSet(g, lang);
      assert.ok(set, `Missing gender set for ${lang}/${g}`);
      for (const k of reqKeys) {
        assert.ok(set[k], `Missing ${lang}/${g}.${k}`);
      }
    }
  }
  // ES and FR must actually differentiate masculine and feminine forms
  assert.notEqual(
    sb.AppI18n.getGenderVariantSet('m', 'es').bricksBtnSuffix,
    sb.AppI18n.getGenderVariantSet('f', 'es').bricksBtnSuffix
  );
  assert.notEqual(
    sb.AppI18n.getGenderVariantSet('m', 'fr').bricksBtnSuffix,
    sb.AppI18n.getGenderVariantSet('f', 'fr').bricksBtnSuffix
  );
  // EN and DE use natural inclusive phrasing without forced artificial m/f splits
  assert.equal(
    sb.AppI18n.getGenderVariantSet('m', 'en').bricksBtnSuffix,
    sb.AppI18n.getGenderVariantSet('f', 'en').bricksBtnSuffix
  );
  assert.equal(
    sb.AppI18n.getGenderVariantSet('m', 'de').bricksBtnSuffix,
    sb.AppI18n.getGenderVariantSet('f', 'de').bricksBtnSuffix
  );
});

test('M5: Months, weekdays, lunar phases, positional formatting, and Faro city country labels work in all 5 languages', () => {
  const sb = loadI18nContext({ pref: 'de' });
  for (const lang of ['it', 'en', 'es', 'fr', 'de']) {
    assert.equal(sb.AppI18n.getMonthNames(lang).length, 12);
    assert.equal(sb.AppI18n.getWeekdayShortSun0(lang).length, 7);
    assert.equal(sb.AppI18n.getWeekdayShortMon0(lang).length, 7);
    assert.ok(sb.AppI18n.getLunarPhaseLabel('full_moon', lang).length > 0);
    assert.ok(sb.AppI18n.getAutoOptionLabel(lang).length > 0);
  }
  assert.equal(sb.AppI18n.getLunarPhaseLabel('full_moon', 'de'), 'Vollmond');
  assert.equal(sb.AppI18n.getLunarPhaseLabel('full_moon', 'fr'), 'Pleine lune');
  assert.equal(sb.AppI18n.getLunarPhaseLabel('full_moon', 'es'), 'Luna llena');

  // Positional template formatting
  assert.equal(sb.AppI18n.tf('Lingua impostata su {0}', 'Language set to {0}', ['Deutsch']), 'Sprache eingestellt auf Deutsch');

  // Faro cities localized country label
  const citiesSb = { window: null, Intl, console };
  citiesSb.window = citiesSb;
  vm.createContext(citiesSb);
  vm.runInContext(fs.readFileSync(path.join(ASSETS, 'themes/faro/faro-cities.js'), 'utf8'), citiesSb);
  const roma = citiesSb.FaroCities.CITIES.find(c => c.countryCode === 'IT' && /roma/i.test(c.name));
  assert.ok(roma);
  assert.match(citiesSb.FaroCities.formatCityLabel(roma, 'de'), /Italien|Italy/i);
  assert.match(citiesSb.FaroCities.formatCityLabel(roma, 'fr'), /Italie|Italy/i);
  assert.match(citiesSb.FaroCities.formatCityLabel(roma, 'es'), /Italia|Italy/i);
});

test('M6: Brand name preserved, #settings-lang has 6 options, and privacy-policy.html covers all 5 languages', () => {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('<option value="auto" id="opt-lang-auto">'), 'auto option missing');
  for (const code of ['it', 'en', 'es', 'fr', 'de']) {
    assert.ok(html.includes(`<option value="${code}">`), `language option ${code} missing`);
  }
  assert.ok(html.includes("document.title = 'Un Passo Alla Volta';"), 'brand title must stay Un Passo Alla Volta');

  const priv = fs.readFileSync(path.join(REPO_ROOT, 'privacy-policy.html'), 'utf8');
  for (const langAttr of ['lang="it"', 'lang="en"', 'lang="es"', 'lang="fr"', 'lang="de"']) {
    assert.ok(priv.includes(langAttr), `privacy-policy.html missing section ${langAttr}`);
  }
});

test('M7: #view-guide has complete 5-language translations including bold Cura/Risorse paragraphs and TreeWalker guard', () => {
  const sb = loadI18nContext({ pref: 'it' });
  const { dicts } = sb.AppI18n;
  const guideKeys = [
    '🌿 Oggi',
    'Trovi un pensiero gentile per te e il pulsante per segnare come ti senti al mattino, al pomeriggio o alla sera.',
    '🍽️ Cura',
    "Segna i piccoli gesti quotidiani (pasti, eventuali medicine, sonno, sveglia). Se oggi non riesci o sei stanco, non c'è penalità: puoi anche attivare **Oggi mi concedo riposo** in alto.",
    '🧱 Risorse',
    'Salva una cosa bella della giornata, le tue **ancore**, i **mattoncini** di cui sei fiero e guarda la **bacheca dei traguardi**.',
    '🧭 Percorso',
    'Raccoglie calendario, statistiche, riepilogo settimanale, diario libero, lettere al futuro, appunti, esercizi di respiro e i contatti di supporto.',
    'Pulsante rosso in alto (es. 112)',
    'Serve per le emergenze: apre una conferma con conto alla rovescia di 15 secondi così non parte per sbaglio.',
    '🍁 Impostazioni (in alto a destra)',
    'Da qui puoi cambiare colori, lingua, numero di emergenza, PIN/biometria, sezioni visibili e scaricare un backup dei tuoi dati.'
  ];
  for (const lang of ['en', 'es', 'fr', 'de']) {
    for (const k of guideKeys) {
      const val = dicts[lang][k];
      assert.ok(typeof val === 'string' && val.trim().length > 0, `Missing #view-guide key in ${lang}: ${k}`);
      assert.notEqual(val.trim(), k.trim(), `Untranslated #view-guide key in ${lang}: ${k}`);
      const expectedBoldPairs = (k.match(/\*\*[^*]+\*\*/g) || []).length;
      const actualBoldPairs = (val.match(/\*\*[^*]+\*\*/g) || []).length;
      assert.equal(actualBoldPairs, expectedBoldPairs, `Bold marker count mismatch in ${lang} for: ${k}`);
    }
  }
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('id="guide-desc-cura" data-i18n-managed="1"'), 'guide-desc-cura managed marker missing');
  assert.ok(html.includes('id="guide-desc-risorse" data-i18n-managed="1"'), 'guide-desc-risorse managed marker missing');
  assert.ok(html.includes("p.closest('[data-i18n-managed=\"1\"]')"), 'TreeWalker must skip data-i18n-managed="1" subtrees');
});

test('M8: Phase 1 static strings, #view-export strong note, placeholders, aria-labels, safeWriteOrWarn, and backup language restore', () => {
  const { AppI18n } = loadI18nContext({ deviceLang: 'it-IT' });
  const dicts = AppI18n.dicts;
  const phDicts = AppI18n.phDicts;
  const phase1Strings = [
    'I tuoi dati restano sul tuo dispositivo in formato non cifrato (localStorage/IndexedDB) e non vengono mai inviati a server esterni. Scegli cosa includere:',
    '👤 Profilo, impostazioni, SOS e promemoria',
    'ℹ️ Nota sulla completezza del backup: per limiti tecnici e sicurezza, il file JSON **non include** la foto di sfondo, i videomessaggi salvati in IndexedDB e il PIN/chiave di recupero.',
    'Seleziona un file .json salvato in precedenza: ti verrà chiesta conferma prima di sovrascrivere i dati attuali.',
    '🛡️ Protezione delle schermate',
    "Disattivando questa protezione, potrai acquisire e registrare le schermate dell'app. Anche informazioni personali potrebbero essere fotografate o condivise. Vuoi continuare?",
    'Disattiva protezione',
    'Impedisce screenshot e registrazioni dello schermo per proteggere i tuoi contenuti personali.',
    '✨ Rivedi guida rapida sullo schermo',
    '🔔 Suono, vibrazione e autorizzazioni promemoria',
    '🛠️ Diagnostica promemoria (solo Debug · max 80 righe)',
    'Mostra / Aggiorna',
    'Copia log diagnostici',
    'Pulisci',
    '🗓️ Storico individuale somministrazioni',
    'Pausa prevista oggi secondo lo schema impostato: nessun peso sulla percentuale di oggi.',
    '👁️ Anteprima: Il Faro (non salvato)',
    '🌅 Alba',
    '☀️ Giorno',
    '🌇 Tramonto',
    '🌌 Notte',
    '“Nata per Martina, costruita un passo alla volta per chiunque ne abbia bisogno.”',
    'Anteprima tema',
    'Chiama 112',
    'Accoglienza',
    'Navigazione principale',
    'Identità grafica',
    'Tema applicazione',
    'Modalità cielo Tema Faro',
    'Modalità posizione',
    'Barra di navigazione',
    'Conferma chiamata emergenza',
    'Mostra o nascondi PIN',
    'Mostra o nascondi testo aggiuntivo',
    'Mostra o nascondi nuovo PIN',
    'Mostra o nascondi conferma PIN',
    'Mostra o nascondi PIN attuale',
    'Mostra o nascondi testo aggiuntivo attuale',
    'Mostra o nascondi conferma nuovo PIN',
    'Dedica speciale'
  ];
  const phase1Ph = [
    'Cerca città (es. Roma, Milano, Córdoba, Tokyo...)',
    'Es. Vitamina D, Eutirox...',
    'PIN (4-6 numeri)'
  ];
  for (const lang of ['en', 'es', 'fr', 'de']) {
    for (const k of phase1Strings) {
      const val = dicts[lang][k];
      assert.ok(typeof val === 'string' && val.trim().length > 0, `Missing Phase 1 key in ${lang}: ${k}`);
      assert.notEqual(val.trim(), k.trim(), `Untranslated Phase 1 key in ${lang}: ${k}`);
      const expectedBold = (k.match(/\*\*[^*]+\*\*/g) || []).length;
      const actualBold = (val.match(/\*\*[^*]+\*\*/g) || []).length;
      assert.equal(actualBold, expectedBold, `Bold marker count mismatch in ${lang} for: ${k}`);
    }
    for (const pk of phase1Ph) {
      const pval = phDicts[lang][pk];
      assert.ok(typeof pval === 'string' && pval.trim().length > 0, `Missing Phase 1 placeholder in ${lang}: ${pk}`);
      assert.notEqual(pval.trim(), pk.trim(), `Untranslated Phase 1 placeholder in ${lang}: ${pk}`);
    }
  }
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  assert.ok(html.includes('id="export-backup-completeness-note" data-i18n-managed="1"'), 'export-backup-completeness-note managed marker missing');
  assert.ok(html.includes("document.querySelectorAll('[aria-label]')"), 'applyLanguage must translate [aria-label]');
  assert.ok(html.includes('el.__ariaLast'), 'aria-label loop must invalidate stale cache on dynamic updates');
  assert.ok(!html.includes("const en = (localStorage.getItem('app_lang_v1') === 'en');"), 'safeWriteOrWarn must not use binary en check');
  assert.ok(!html.includes("if (p.language === 'en' || p.language === 'it') trackSet('app_lang_v1', p.language);"), 'confirmPendingImport must not restrict language to en|it only');

  // Verify backup language normalization semantics (auto/it/en/es/fr/de accepted; invalid/missing ignored)
  for (const valid of ['auto', 'it', 'en', 'es', 'fr', 'de', 'es-ES', 'FR', ' de ']) {
    assert.ok(AppI18n.normalizeCode(valid).length > 0, `Expected valid backup language: ${valid}`);
  }
  for (const invalid of ['', '   ', 'pt', 'zh', 'invalid', 'xx-YY', null, undefined, 123]) {
    assert.equal(AppI18n.normalizeCode(invalid), '', `Expected invalid backup language to be rejected: ${invalid}`);
  }
});

test('M9: Zero application binary IT/EN branches in index.html & themes/faro/, and NativeStrings.kt 5-language alignment', () => {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  const htmlLines = html.split('\n');
  const allowedCoreShimFuncs = new Set([
    'applyGenderTextsToDOM', 'getLocaleTag', '_tr', '_tf', 't', 'formatMoodDisplay'
  ]);
  const funcRe = /^\s*(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(|^\s*window\.([A-Za-z0-9_$]+)\s*=\s*(?:async\s+)?function/;
  let curFunc = '<top>';
  const unexpectedHtmlBranches = [];
  for (let i = 0; i < htmlLines.length; i++) {
    const m = htmlLines[i].match(funcRe);
    if (m) curFunc = m[1] || m[2];
    if (htmlLines[i].includes("getLang() === 'en'") && !allowedCoreShimFuncs.has(curFunc)) {
      unexpectedHtmlBranches.push(`L${i + 1} (${curFunc})`);
    }
  }
  assert.equal(
    unexpectedHtmlBranches.length,
    0,
    `Unexpected binary getLang()==='en' branches in index.html: ${unexpectedHtmlBranches.join(', ')}`
  );

  for (const faroFile of ['faro-scene.js', 'faro-astronomy.js', 'faro-cities.js']) {
    const fSrc = fs.readFileSync(path.join(ASSETS, 'themes/faro', faroFile), 'utf8');
    assert.ok(!fSrc.includes("hostHooks.getLang() === 'en'"), `Binary hostHooks.getLang() === 'en' found in ${faroFile}`);
    assert.ok(!fSrc.includes("opts.lang === 'en'"), `Binary opts.lang === 'en' found in ${faroFile}`);
  }

  const nativeSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'app/src/main/java/com/unpassoallavolta/app/NativeStrings.kt'),
    'utf8'
  );
  assert.ok(nativeSrc.includes('linkedSetOf("it", "en", "es", "fr", "de")'), 'NativeStrings.kt must support all 5 languages');
  assert.ok(nativeSrc.includes('const val PREF_AUTO = "auto"'), 'NativeStrings.kt must define PREF_AUTO = "auto"');
  assert.ok(nativeSrc.includes('const val FALLBACK_LANG = "it"'), 'NativeStrings.kt must define FALLBACK_LANG = "it"');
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
console.log(`\nMultilanguage tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
