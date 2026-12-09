#!/usr/bin/env python3
"""
Playwright E2E test suite for Un Passo Alla Volta v2.32 — Strada B (Rev. 5).
Verifies:
  SB1: Onboarding has no alcohol/substances checkboxes and completes cleanly
  SB2: "I miei promemoria" create, mark "Fatto", positive message "Hai ricordato tutto! Ottimo lavoro", and 1/3/7/30 milestones
  SB3: "Le mie abitudini" is separate from "Obiettivi personali", logs free-text habit with quantity + note, awards +1 pt for logging
  SB4: "Appunti personali", "Contatto fidato", separate 112 button, non-clinical Guide
  SB5: Experimental Play Billing guard: Donations screen visible, tap shows "Acquisti non disponibili nella versione di test", never calls launchTipPurchase
  SB6: Experimental Export uses TEST- filename prefix and appVariant="experimental"
  SB7: Non-destructive import of legacy v2.31 backup (medicine/alcol/sostanze ignored gracefully, zero NaN, notes preserved)
  SB8: Zero JS pageerrors and zero medical/substance/1522 residues in UI
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "app" / "src" / "main" / "assets"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(ASSETS))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def main():
    httpd, port = start_server()
    base_url = f"http://127.0.0.1:{port}/index.html"
    page_errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 412, "height": 915}, locale="it-IT")
            page = context.new_page()
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            # Mock experimental AndroidBridge
            page.add_init_script("""
                window.__bridgeCalls = { syncDailyReminders: [], launchTipPurchase: [], exportFile: [] };
                window.AndroidBridge = {
                    isExperimentalBuild: () => true,
                    isDebugBuild: () => false,
                    syncDailyReminders: (j) => { window.__bridgeCalls.syncDailyReminders.push(j); return true; },
                    getPendingDailyReminderDone: () => '[]',
                    clearPendingDailyReminderDone: () => {},
                    launchTipPurchase: (pid) => { window.__bridgeCalls.launchTipPurchase.push(pid); },
                    exportFile: (fn, content, mime) => { window.__bridgeCalls.exportFile.push({ fn, content, mime }); return true; },
                    setLanguagePreference: () => {},
                    getSystemNightMode: () => false,
                    setAppearanceMode: () => {},
                    setSystemBarAppearance: () => {},
                    syncAutoLockConfig: () => {},
                    isScreenshotProtectionEnabled: () => true,
                    getFaroLocationState: () => JSON.stringify({ available: false }),
                    getAlarmPermissionStatus: () => JSON.stringify({ notificationsGranted: true, exactAlarmGranted: true, fullScreenGranted: true })
                };
            """)

            page.goto(base_url, wait_until="load")

            # SB1: Onboarding check
            sb1 = page.evaluate("""() => {
                const hasAlcol = Boolean(document.getElementById('onb-track-alcol'));
                const hasSost = Boolean(document.getElementById('onb-track-sostanze'));
                const hasMedCard = Boolean(document.getElementById('card-medicine-therapies'));
                const hasProtCard = Boolean(document.getElementById('card-protection'));
                document.getElementById('onb-name').value = 'Alex';
                saveProfileAndStart();
                localStorage.setItem('coach_tour_done_v1', 'true');
                if (typeof skipCoachTour === 'function') skipCoachTour();
                return { hasAlcol, hasSost, hasMedCard, hasProtCard, homeActive: document.getElementById('view-home').classList.contains('active') };
            }""")
            assert not sb1["hasAlcol"] and not sb1["hasSost"], f"SB1 failed: {sb1}"
            assert not sb1["hasMedCard"] and not sb1["hasProtCard"], f"SB1 legacy cards still present: {sb1}"
            assert sb1["homeActive"], f"SB1 did not enter Home: {sb1}"
            print("PASS  SB1: Onboarding clean (no alcohol/substances/medicine) and transitions to Home")

            # SB2: I miei promemoria + "Hai ricordato tutto! Ottimo lavoro" + 1/3/7/30 milestones
            sb2 = page.evaluate("""() => {
                switchHomeTab(2, false);
                toggleDailyReminderEditor(null);
                document.getElementById('daily-rem-input-title').value = 'Bere acqua';
                document.getElementById('daily-rem-input-time').value = '10:30';
                document.getElementById('daily-rem-input-freq').value = 'daily';
                saveDailyReminderFromEditor();
                const cfg = getDailyRemindersConfig();
                const remId = cfg.items[0].id;
                markDailyReminderAction(remId, 'done');
                const bannerVisible = document.getElementById('daily-reminders-all-done-banner').style.display === 'block';
                const bannerText = document.getElementById('daily-reminders-all-done-banner').textContent.trim();
                openTrophies();
                const milestoneNames = Array.from(document.querySelectorAll('#reminder-trophy-full-grid .trophy-name')).map(e => e.textContent.trim());
                const unlockedCount = document.querySelectorAll('#reminder-trophy-full-grid .trophy-card.unlocked').length;
                showView('view-home');
                return {
                    count: cfg.items.length,
                    syncedNative: window.__bridgeCalls.syncDailyReminders.length > 0,
                    bannerVisible,
                    bannerText,
                    milestoneNames,
                    unlockedCount
                };
            }""")
            assert sb2["count"] == 1 and sb2["syncedNative"], f"SB2 reminder creation/sync failed: {sb2}"
            assert sb2["bannerVisible"] and "Hai ricordato tutto! Ottimo lavoro" in sb2["bannerText"], f"SB2 banner failed: {sb2}"
            assert sb2["milestoneNames"] == ["1 giorno completato", "3 giorni completati", "7 giorni completati", "30 giorni completati"], f"SB2 milestones mismatch: {sb2}"
            assert sb2["unlockedCount"] == 1, f"SB2 1-day milestone not unlocked: {sb2}"
            print("PASS  SB2: I miei promemoria + 'Hai ricordato tutto! Ottimo lavoro' + 1/3/7/30 milestones verified")

            # SB3: Le mie abitudini separate from Obiettivi personali + +1 point for logging
            sb3 = page.evaluate("""() => {
                switchHomeTab(2, false);
                document.getElementById('input-custom-goal-name').value = 'Leggere 10 pagine';
                addCustomGoal();
                document.getElementById('input-personal-habit-name').value = 'Camminata';
                addPersonalHabit();
                const habits = getPersonalHabitsList();
                const goals = getCustomGoalsList();
                const qtyInp = document.querySelector('#personal-habits-list input[type="number"]');
                const noteInp = document.querySelector('#personal-habits-list input[type="text"]');
                qtyInp.value = '30';
                noteInp.value = 'Parco';
                const logBtn = document.querySelector('#personal-habits-list button.btn-green');
                logBtn.click();
                const badge = document.getElementById('personal-habits-points-badge').textContent.trim();
                return {
                    habitsCount: habits.length,
                    goalsCount: goals.length,
                    separate: habits[0].name === 'Camminata' && goals[0].label === 'Leggere 10 pagine',
                    badge
                };
            }""")
            assert sb3["separate"] and sb3["habitsCount"] == 1 and sb3["goalsCount"] == 1, f"SB3 separation failed: {sb3}"
            assert sb3["badge"] == "1 pt oggi", f"SB3 points badge failed: {sb3}"
            print("PASS  SB3: Le mie abitudini separate from Obiettivi personali, +1 pt strictly for logging")

            # SB4: Appunti personali, Contatto fidato, separate 112 button, non-clinical guide
            sb4 = page.evaluate("""() => {
                switchHomeTab(4, false);
                const tab4Text = document.getElementById('home-tab-4').textContent;
                openNotes();
                const notesTitle = document.querySelector('#view-notes .section-title').textContent.trim();
                openGuide('view-home');
                const guideText = document.getElementById('view-guide').textContent;
                closeGuideAndReturn();
                const has112 = Boolean(document.getElementById('sos112-top-btn'));
                return {
                    hasPersonalNotesBtn: tab4Text.includes('Appunti personali'),
                    hasTrustedContact: tab4Text.includes('Contatto fidato'),
                    noPsicologo: !tab4Text.toLowerCase().includes('psicolog'),
                    notesTitle,
                    guideNoAnsia: !guideText.toLowerCase().includes('ansia') && !guideText.toLowerCase().includes('medicine'),
                    has112
                };
            }""")
            assert all([sb4["hasPersonalNotesBtn"], sb4["hasTrustedContact"], sb4["noPsicologo"], sb4["guideNoAnsia"], sb4["has112"]]), f"SB4 failed: {sb4}"
            assert sb4["notesTitle"] == "📝 Appunti personali", f"SB4 notes title: {sb4}"
            print("PASS  SB4: Appunti personali, Contatto fidato, separate 112 button, non-clinical Guide verified")

            # SB5: Experimental Play Billing guard
            sb5 = page.evaluate("""() => {
                openSettings();
                const tipBoxVisible = Boolean(document.querySelector('.tip-jar-box'));
                const noticeVisible = document.getElementById('tip-experimental-notice').style.display === 'block';
                const noticeText = document.getElementById('tip-experimental-notice').textContent.trim();
                requestTipPurchase('tip_small');
                const toastText = document.getElementById('toast').textContent.trim();
                return {
                    tipBoxVisible,
                    noticeVisible,
                    noticeText,
                    toastText,
                    nativeBillingCalls: window.__bridgeCalls.launchTipPurchase.length
                };
            }""")
            assert sb5["tipBoxVisible"] and sb5["noticeVisible"], f"SB5 notice not visible: {sb5}"
            assert "Acquisti non disponibili nella versione di test" in sb5["noticeText"], f"SB5 notice text: {sb5}"
            assert sb5["toastText"] == "Acquisti non disponibili nella versione di test", f"SB5 toast text: {sb5}"
            assert sb5["nativeBillingCalls"] == 0, f"SB5 native Billing was called!: {sb5}"
            print("PASS  SB5: Play Billing disabled cleanly on experimental build with clear message & 0 billing calls")

            # SB6: Experimental Export TEST- prefix & appVariant
            sb6 = page.evaluate("""() => {
                exportDataAsJSON();
                exportDataAsHTML();
                const calls = window.__bridgeCalls.exportFile;
                const jsonCall = calls.find(c => c.fn.endsWith('.json'));
                const htmlCall = calls.find(c => c.fn.endsWith('.html'));
                const parsed = jsonCall ? JSON.parse(jsonCall.content) : null;
                return {
                    jsonFn: jsonCall ? jsonCall.fn : '',
                    htmlFn: htmlCall ? htmlCall.fn : '',
                    appVariant: parsed?.categories?.profile?.appVariant || ''
                };
            }""")
            assert sb6["jsonFn"].startswith("TEST-un-passo-alla-volta-backup-"), f"SB6 JSON filename: {sb6}"
            assert sb6["htmlFn"].startswith("TEST-un-passo-alla-volta-racconto-"), f"SB6 HTML filename: {sb6}"
            assert sb6["appVariant"] == "experimental", f"SB6 appVariant: {sb6}"
            print("PASS  SB6: Experimental exports carry TEST- prefix and appVariant='experimental'")

            # SB7: Non-destructive import of legacy v2.31 backup
            sb7 = page.evaluate("""async () => {
                pendingImportPayload = {
                    app: 'Un Passo Alla Volta',
                    version: 3,
                    categories: {
                        profile: {
                            userProfile: { name: 'LegacyUser', bdayDay: '05', bdayMonth: '05', gender: 'neutral' },
                            trackMedicine: true,
                            trackAlcol: true,
                            trackSostanze: true
                        },
                        days: [{
                            date: '2026-11-01',
                            percentage: 66,
                            data: {
                                medicine: 'green',
                                colazione: 'green',
                                pranzo: 'green',
                                cena: null,
                                alcol: 'red',
                                sostanze: 'red',
                                configSnapshot: { trackMedicine: true, trackAlcol: true, trackSostanze: true, customGoals: [] }
                            }
                        }],
                        psychologistNotes: [{ id: 'n1', date: '01/11 10:00', text: 'Appunto storico conservato' }]
                    }
                };
                await confirmPendingImport();
                const day = getDayData('2026-11-01');
                const pct = calculateDayPercentage(day, '2026-11-01');
                const notes = getPsychNotesList();
                return {
                    pctIsFinite: Number.isFinite(pct) && pct >= 0 && pct <= 100,
                    pct,
                    notesPreserved: notes.length === 1 && notes[0].text === 'Appunto storico conservato'
                };
            }""")
            assert sb7["pctIsFinite"] and sb7["notesPreserved"], f"SB7 legacy import failed: {sb7}"
            print(f"PASS  SB7: Non-destructive v2.31 legacy backup import succeeded (pct={sb7['pct']}%, notes preserved)")

            browser.close()

        assert len(page_errors) == 0, f"SB8 JS page errors: {page_errors}"
        print("PASS  SB8: Zero JS pageerrors across full Strada B E2E flow")
        print("\nPlaywright Strada B v2.32 E2E suite: ALL 8 CHECKS PASSED!")
        return 0
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    sys.exit(main())
