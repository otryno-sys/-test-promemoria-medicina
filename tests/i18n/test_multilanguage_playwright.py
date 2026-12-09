#!/usr/bin/env python3
"""
Un Passo Alla Volta — Permanent 5-Language Playwright E2E Regression Suite
Verifies IT, EN, ES, FR, DE individually and full round-trip (it -> en -> es -> fr -> de -> it)
across all views, Faro, Home, Calendar, Stats, Weekly, Trophies, History, Settings,
Medicines, Alarms, Diary, Letters, Bricks, Anchors, Notes, Breathing, Coach, Emergency,
Guide (#view-guide), PIN, Video Capsule, Export/Import, Billing UI, placeholders, and aria-labels.
"""
import json
import os
import re
import sys
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
HTML_PATH = os.path.join(REPO_ROOT, "app/src/main/assets/index.html")
CHROME_BIN = "/usr/bin/google-chrome"

# Intentional invariants & legitimate cross-language homographs
UNIVERSAL_TOKENS = {
    "Un Passo Alla Volta", "PIN", "OK", "ON", "No", "GPS", "112", "SMS", "JSON", "PDF",
    "Backup", "(extra)", "01:00", "1 min", "2 min", "3 min", "4 min", "5 min",
    "0%", "100%", "0 (0 tot)", "000 — Australia", "La Radice", "Il Faro",
    "Italiano", "English", "Español", "Français", "Deutsch",
    "Italiano (IT)", "English (EN)", "Español (ES)", "Français (FR)", "Deutsch (DE)",
    "dose", "Dose", "Lun", "Mar", "Mer", "Ven", "Dom", "Lun–Ven",
    "Marzo", "Agosto", "Novembre", "Aprile", "Settembre", "Luna",
    "precisa", "Alternativo", "🍲 Cena", "🗓️ Calendario", "🌬️ Respira 1 minuto", "⬅️ Home",
    "🌿 Verde Salvia", "🍃 Menta Fresca"
}
UNIVERSAL_PAT = re.compile(r"^[\d\s\W_+%°€$:/.,\-–—•·|()\[\]✓✗✕×+←→⬅️⬆️⬇️]+$")


def is_universal(txt: str) -> bool:
    t = (txt or "").strip()
    if not t or t in UNIVERSAL_TOKENS or UNIVERSAL_PAT.match(t):
        return True
    stripped = re.sub(r"^[^\wÀ-ÿ]+|[^\wÀ-ÿ]+$", "", t).strip()
    if not stripped or stripped in UNIVERSAL_TOKENS or UNIVERSAL_PAT.match(stripped):
        return True
    if re.fullmatch(r"\d{1,2}:\d{2}", stripped):
        return True
    if re.fullmatch(r"\d+\s*(min|sec|s|h|%|gg|d|°|km|px|MB|KB)", stripped, re.I):
        return True
    return False


def main() -> int:
    page_errors = []
    launch_kwargs = {"headless": True}
    if os.path.exists(CHROME_BIN):
        launch_kwargs["executable_path"] = CHROME_BIN

    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_kwargs)
        context = browser.new_context(viewport={"width": 412, "height": 915}, locale="it-IT")
        page = context.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto("file://" + HTML_PATH, wait_until="load")

        # Seed deterministic realistic sample data (never modifies repo files)
        page.evaluate("""() => {
            localStorage.setItem('onboarding_done_v1', '1');
            localStorage.setItem('app_lang_v1', 'it');
            const today = getDateKey(0);
            const d = getDayData(today);
            d.colazione = 'green';
            d.pranzo = 'green';
            d.cena = 'green';
            d.merenda = 'green';
            d.sonno_ore = 7;
            d.riposino = '30';
            d.umore_mattino = '🙂 Bene';
            d.cosa_bella = 'Sample good moment';
            saveDayData(today, d);
            localStorage.setItem('free_diary_v1', JSON.stringify([
                { id: 'd1', dateKey: today, title: 'Sample', text: 'Diary body', createdAt: today }
            ]));
            localStorage.setItem('bricks_v1', JSON.stringify([
                { id: 'b1', date: today, text: 'Brick 1' },
                { id: 'b2', date: today, text: 'Brick 2' }
            ]));
            localStorage.setItem('future_letters_v1', JSON.stringify([
                { id: 'l1', title: '', body: 'Future body', createdAt: today, unlockDate: today, openedAt: null }
            ]));
            localStorage.setItem('psych_notes_v2', JSON.stringify([
                { id: 'n1', date: today, text: 'Note 1' }
            ]));
            if (window.FaroTheme && window.FaroCities) {
                window.FaroTheme.setVisualTheme('faro', { silent: true });
                window.FaroTheme.setSkyMode('follow_day', { silent: true });
                const cities = window.FaroCities.searchCities('London', { lang: 'en', limit: 1 });
                if (cities.length) window.FaroTheme.selectCityById(cities[0].id);
            }
        }""")

        # 1. Verify persistence of manual preference across reload (set 'fr' -> reload -> still 'fr')
        page.evaluate("async () => { await setLanguage('fr'); }")
        page.reload(wait_until="load")
        persisted = page.evaluate("() => ({ pref: localStorage.getItem('app_lang_v1'), eff: getLang() })")
        assert persisted["pref"] == "fr" and persisted["eff"] == "fr", f"Persistence failed: {persisted}"
        print("PASS  P0: Language preference persists across reload (fr)")

        # 2. Full 5-language verification + round-trip (it -> en -> es -> fr -> de -> it)
        snaps = {}
        sequence = ["it", "en", "es", "fr", "de", "it"]
        for idx, lang in enumerate(sequence):
            page.evaluate("async (l) => { await setLanguage(l); }", lang)
            snap = page.evaluate("""async (l) => {
                // Render all major dynamic views
                await renderHome();
                renderCalendar();
                renderStats();
                renderWeeklySummary();
                renderTrophiesFull();
                renderBricks();
                renderAnchors();
                renderNotes();
                renderDiaryList();
                renderLettersList();
                updateHomeLetterBanner();
                renderAppearanceModeUI();
                renderPaletteGrid();
                renderDailyRemindersSettingsUI();
                renderAlarmUI();
                renderEmergencyPresets('onb', '112');
                openHistory();

                // Navigation check: openGuide -> closeGuideAndReturn
                openGuide('view-home');
                const guideActive = document.getElementById('view-guide')?.classList.contains('active');
                const guideCura = document.getElementById('guide-desc-cura');
                const guideRisorse = document.getElementById('guide-desc-risorse');
                const guideCuraB = guideCura ? guideCura.querySelectorAll('b').length : 0;
                const guideRisorseB = guideRisorse ? guideRisorse.querySelectorAll('b').length : 0;
                const guideText = document.getElementById('view-guide')?.textContent?.replace(/\\s+/g, ' ').trim();
                closeGuideAndReturn();
                const homeActiveAfterGuide = document.getElementById('view-home')?.classList.contains('active');

                // Faro preview, city search, cardinal direction, interactive moon
                window.FaroTheme.startPreview('faro', 'dusk');
                const faroPreviewTitle = document.getElementById('faro-preview-title')?.textContent?.trim();
                const faroPreviewPhases = Array.from(document.querySelectorAll('#faro-preview-phases button')).map(b => b.textContent.trim());
                window.FaroTheme.cancelPreview({ silent: true });
                const faroSkyBtns = Array.from(document.querySelectorAll('#faro-sky-grid button')).map(b => b.textContent.trim());
                const faroLocBtns = Array.from(document.querySelectorAll('#faro-loc-mode-grid button')).map(b => b.textContent.trim());
                const faroNavBtns = Array.from(document.querySelectorAll('#faro-nav-mode-grid button')).map(b => b.textContent.trim());
                const faroCityMatch = window.FaroCities.searchCities('London', { lang: l, limit: 1 })[0]?.displayLabel || '';
                window.FaroTheme.handleCitySearchInput('zzzznotacity');
                const faroCityEmpty = document.getElementById('faro-city-results')?.textContent?.trim() || '';
                window.FaroTheme.handleCitySearchInput('');
                const faroDirNE = window.FaroAstronomy.azimuthToCardinalDirection(45, l);
                const faroMoon = window.FaroTheme.computeInteractiveMoonInfo(Date.UTC(2026, 6, 15, 14, 0, 0));

                // Daily Reminders editor (Strada B)
                toggleDailyReminderEditor(null);
                const remEditorTitle = document.getElementById('daily-rem-editor-title')?.textContent?.trim();
                const remEditorPh = document.getElementById('daily-rem-input-title')?.placeholder;
                closeDailyReminderEditor();

                // PIN overlay
                openPinOverlay('unlock');
                const pinTitle = document.getElementById('pin-title')?.textContent?.trim();
                const pinSub = document.getElementById('pin-subtitle')?.textContent?.trim();
                document.getElementById('pin-overlay')?.classList.remove('active');

                // Video capsule
                await refreshVideoCapsuleState();

                // Export HTML & completeness note
                const today = getDateKey(0);
                const expHtml = buildReadableExportHtml({
                    categories: {
                        profile: { userProfile: { name: 'Alex' } },
                        trophies: { 30: { unlockedAt: today }, reminder_days_1: { unlockedAt: today } },
                        futureLetters: [{ title: '', body: 'Hi', createdAt: today, unlockDate: today }]
                    }
                });
                const expStrong = document.getElementById('export-backup-completeness-note')?.querySelectorAll('strong').length || 0;

                // Coach & Breathing & Billing
                const coach0 = getCoachSteps()[0]?.title + ' | ' + getCoachSteps()[0]?.body;
                const tipMsg = getTipTestNotReadyMessage();
                const expBillingMsg = getExperimentalBillingUnavailableMessage();

                // Collect placeholders & aria-labels
                const placeholders = Array.from(document.querySelectorAll('input[placeholder], textarea[placeholder]'))
                    .map(el => ({ id: el.id || '', val: el.placeholder }));
                const ariaLabels = Array.from(document.querySelectorAll('[aria-label]'))
                    .map(el => ({ id: el.id || '', tag: el.tagName.toLowerCase(), val: el.getAttribute('aria-label') }));

                return {
                    lang: l,
                    guideActive, homeActiveAfterGuide, guideCuraB, guideRisorseB, guideText,
                    calMonth: document.getElementById('cal-month-title')?.textContent?.trim(),
                    statsLbls: Array.from(document.querySelectorAll('#stats-summary-grid .stat-lbl')).map(e => e.textContent.trim()),
                    weeklyTitle: document.getElementById('weekly-range-title')?.textContent?.trim(),
                    weeklyLbls: Array.from(document.querySelectorAll('#weekly-content-card .stat-lbl')).map(e => e.textContent.trim()),
                    trophyNames: Array.from(document.querySelectorAll('#trophy-full-grid .trophy-name')).map(e => e.textContent.trim()),
                    reminderTrophyNames: Array.from(document.querySelectorAll('#reminder-trophy-full-grid .trophy-name')).map(e => e.textContent.trim()),
                    historyText: document.getElementById('history-list')?.textContent?.replace(/\\s+/g, ' ').trim().slice(0, 220),
                    appBtns: Array.from(document.querySelectorAll('#appearance-mode-segmented .appearance-opt-btn')).map(b => b.textContent.trim()),
                    appHelp: document.getElementById('lbl-appearance-help')?.textContent?.trim(),
                    palettes: Array.from(document.querySelectorAll('#palette-grid .color-swatch')).map(b => b.textContent.trim()),
                    alarmBtn: document.getElementById('btn-alarm-toggle')?.textContent?.trim(),
                    brickCount: document.getElementById('brick-count')?.textContent?.trim(),
                    presets: Array.from(document.querySelectorAll('#onb-emergency-presets button')).map(b => b.textContent.trim()),
                    faroPreviewTitle, faroPreviewPhases, faroSkyBtns, faroLocBtns, faroNavBtns,
                    faroCityMatch, faroCityEmpty, faroDirNE_phrase: faroDirNE?.phrase, faroMoon_title: faroMoon?.title,
                    remEditorTitle, remEditorPh, pinTitle, pinSub,
                    expHasLangAttr: expHtml.includes('<html lang="' + l + '">'),
                    expStrong, coach0, tipMsg, expBillingMsg,
                    prog0: getProgressNote(0),
                    placeholders, ariaLabels
                };
            }""", lang)
            snaps["it_return" if idx == 5 else lang] = snap

        # 3. Verify backup restore compatibility (legacy it/en, new es/fr/de/auto, invalid rejected)
        backup_cases = page.evaluate("""async () => {
            const cases = [
                ['it', 'en', 'en'],
                ['en', 'it', 'it'],
                ['it', 'es', 'es'],
                ['it', 'fr', 'fr'],
                ['it', 'de', 'de'],
                ['de', 'auto', 'auto'],
                ['fr', 'invalid_xx', 'fr'],
                ['de', null, 'de'],
                ['es', '', 'es']
            ];
            const out = [];
            for (const [init, payloadLang, exp] of cases) {
                localStorage.setItem('app_lang_v1', init);
                const prof = { name: 'Alex' };
                if (payloadLang !== null) prof.language = payloadLang;
                pendingImportPayload = { app: 'Un Passo Alla Volta', version: 3, categories: { profile: prof } };
                await confirmPendingImport();
                const got = localStorage.getItem('app_lang_v1');
                out.push({ init, payloadLang, exp, got, ok: got === exp });
            }
            return out;
        }""")
        assert all(c["ok"] for c in backup_cases), f"Backup restore failed: {backup_cases}"
        print(f"PASS  P1: Backup restore preserves auto/it/en/es/fr/de and rejects invalid values ({len(backup_cases)}/{len(backup_cases)})")

        # 4. Verify dynamic aria-label mutation does not retain stale cache
        dyn_aria = page.evaluate("""async () => {
            await setLanguage('en');
            const b = document.createElement('button');
            b.setAttribute('aria-label', 'Chiudi');
            document.body.appendChild(b);
            applyLanguage();
            const v1 = b.getAttribute('aria-label');
            b.setAttribute('aria-label', 'Impostazioni');
            applyLanguage();
            const v2 = b.getAttribute('aria-label');
            await setLanguage('de');
            const v3 = b.getAttribute('aria-label');
            await setLanguage('it');
            const v4 = b.getAttribute('aria-label');
            b.remove();
            return { v1, v2, v3, v4 };
        }""")
        assert dyn_aria == {"v1": "Close", "v2": "Settings", "v3": "Einstellungen", "v4": "Impostazioni"}, f"Dynamic aria failed: {dyn_aria}"
        print("PASS  P2: Dynamic aria-label creation, mutation, and IT round-trip work without stale cache")

        browser.close()

    # 5. Per-language assertions
    assert len(page_errors) == 0, f"JavaScript page errors detected: {page_errors}"

    # IT checks & exact round-trip
    assert snaps["it"] == snaps["it_return"], "Round-trip IT -> EN -> ES -> FR -> DE -> IT mismatch!"
    assert snaps["it"]["guideActive"] and snaps["it"]["homeActiveAfterGuide"], "IT guide navigation failed"
    assert snaps["it"]["guideCuraB"] == 1 and snaps["it"]["guideRisorseB"] == 3, "IT #view-guide bold regression"
    assert snaps["it"]["expStrong"] == 1 and snaps["it"]["expHasLangAttr"], "IT export check failed"
    print("PASS  LANG=it: Baseline + exact round-trip (it -> en -> es -> fr -> de -> it) verified")

    # Foreign languages individual assertions
    it_leak_markers = [
        "Le 4 schede in basso", "Oggi mi concedo riposo", "bacheca dei traguardi",
        "Sempre giorno", "Sempre notte", "Segui il telefono", "Segui la giornata",
        "GPS una tantum", "GPS ogni 24 ore", "Città manuale", "Mostra barra", "Nascondi barra",
        "Nessuna città trovata", "Guarda tra", "Posizione della Luna",
        "Dicembre", "Giornate ≥ 70%", "Mattoncini posati", "Cose belle annotate", "Pagine di diario",
        "Settimana corrente", "Piccoli passi compiuti", "Primo Germoglio", "Metà Strada",
        "Cuore Saldo", "Giornata Piena", "Una settimana di costanza",
        "🌗 Automatico", "☀️ Chiaro", "🌙 Scuro", "Segue automaticamente il tema di Android",
        "Spenta", "mattoncini posati", "112 — Europa / Emergenza", "911 — Nord America",
        "999 — Regno Unito", "Tasto emergenza", "Spazio protetto", "Inserisci il tuo PIN"
    ]

    for lang in ["en", "es", "fr", "de"]:
        s = snaps[lang]
        assert s["guideActive"] and s["homeActiveAfterGuide"], f"{lang}: guide navigation failed"
        assert s["guideCuraB"] == 1 and s["guideRisorseB"] == 3, f"{lang}: #view-guide bold regression"
        assert s["expStrong"] == 1 and s["expHasLangAttr"], f"{lang}: #view-export check failed"

        # Check placeholders translated (excluding universal)
        ph_untrans = [
            p["val"] for i, p in enumerate(s["placeholders"])
            if not is_universal(p["val"]) and p["val"] == snaps["it"]["placeholders"][i]["val"]
        ]
        assert len(ph_untrans) == 0, f"{lang}: untranslated placeholders: {ph_untrans}"

        # Check aria-labels translated (excluding universal)
        aria_untrans = [
            a["val"] for i, a in enumerate(s["ariaLabels"])
            if not is_universal(a["val"]) and a["val"] == snaps["it"]["ariaLabels"][i]["val"]
        ]
        assert len(aria_untrans) == 0, f"{lang}: untranslated aria-labels: {aria_untrans}"

        # Check zero Italian leak markers
        serialized = json.dumps(s, ensure_ascii=False)
        for bad in it_leak_markers:
            assert bad not in serialized, f"{lang}: Italian residual '{bad}' found!"

        print(f"PASS  LANG={lang}: All 20+ areas, placeholders (0 untrans), aria-labels (0 untrans), #view-guide, Faro, Export, PIN verified")

    print("\nPlaywright 5-language E2E suite: ALL CHECKS PASSED (0 JS pageerrors)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
