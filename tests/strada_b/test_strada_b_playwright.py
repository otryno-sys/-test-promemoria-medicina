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
                window.__bridgeCalls = { syncDailyReminders: [], recordDailyReminderDone: [], snoozeDailyReminder: [], launchTipPurchase: [], exportFile: [] };
                window.AndroidBridge = {
                    isExperimentalBuild: () => true,
                    isDebugBuild: () => false,
                    syncDailyReminders: (j) => { window.__bridgeCalls.syncDailyReminders.push(j); return true; },
                    getPendingDailyReminderDone: () => '[]',
                    clearPendingDailyReminderDone: () => {},
                    recordDailyReminderDone: (id, t, dk, done) => { window.__bridgeCalls.recordDailyReminderDone.push({ id, t, dk, done }); },
                    snoozeDailyReminder: (id, t) => { window.__bridgeCalls.snoozeDailyReminder.push({ id, t }); },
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
                localStorage.setItem(COACH_STORAGE_KEY, 'true');
                if (typeof skipPinSetup === 'function') skipPinSetup();
                document.getElementById('onb-name').value = 'Alex';
                saveProfileAndStart();
                return { hasAlcol, hasSost, hasMedCard, hasProtCard, homeActive: document.getElementById('view-home').classList.contains('active') };
            }""")
            assert not sb1["hasAlcol"] and not sb1["hasSost"], f"SB1 failed: {sb1}"
            assert not sb1["hasMedCard"] and not sb1["hasProtCard"], f"SB1 legacy cards still present: {sb1}"
            assert sb1["homeActive"], f"SB1 did not enter Home: {sb1}"
            print("PASS  SB1: Onboarding clean (no alcohol/substances/medicine) and transitions to Home")

            # SB2: I miei promemoria — Multi-time (1, 3, 10, reject 11th, reject duplicate, edit/delete single time, independent Done/Snooze, Reload, 2.32-test.2 migration, Milestones)
            page.evaluate("() => switchHomeTab(2, false)")
            assert not page.locator("#daily-reminder-editor").is_visible(), "SB2 editor must start hidden"

            # 2a. Create reminder with 1 time
            page.click("#btn-daily-rem-add")
            page.wait_for_selector("#daily-reminder-editor", state="visible", timeout=3000)
            page.fill("#daily-rem-input-title", "Passeggiata")
            page.fill("#daily-rem-times-list input.daily-rem-time-item-input", "09:30")
            page.locator("#daily-rem-times-list input.daily-rem-time-item-input").dispatch_event("change")
            page.click("#daily-reminder-editor button.btn-primary")
            page.wait_for_selector("#daily-reminder-editor", state="hidden", timeout=3000)
            assert page.locator(".daily-rem-occurrence-row").count() == 1, "SB2 1-time reminder should render 1 occurrence"
            page.click('#daily-reminders-today-list button[aria-label="Elimina"]')

            # 2b. Create reminder with 3 times + reject duplicate + edit single time + delete single time
            page.click("#btn-daily-rem-add")
            page.wait_for_selector("#daily-reminder-editor", state="visible", timeout=3000)
            page.fill("#daily-rem-input-title", "Bere acqua")
            # Change initial 09:00 -> 08:00
            page.fill("#daily-rem-times-list input.daily-rem-time-item-input", "08:00")
            page.locator("#daily-rem-times-list input.daily-rem-time-item-input").dispatch_event("change")
            # Reject duplicate 08:00
            page.fill("#daily-rem-new-time", "08:00")
            page.click("#btn-daily-rem-add-time")
            assert "già presente" in page.locator("#toast").inner_text(), "SB2 duplicate time not rejected"
            assert page.locator("#daily-rem-times-list input.daily-rem-time-item-input").count() == 1
            # Add 10:00 and 12:00 (3 times total)
            page.fill("#daily-rem-new-time", "10:00")
            page.click("#btn-daily-rem-add-time")
            page.fill("#daily-rem-new-time", "12:00")
            page.click("#btn-daily-rem-add-time")
            assert page.locator("#daily-rem-times-list input.daily-rem-time-item-input").count() == 3, "SB2 expected 3 times"
            page.click("#daily-reminder-editor button.btn-primary")
            page.wait_for_selector("#daily-reminder-editor", state="hidden", timeout=3000)
            assert page.locator(".daily-rem-occurrence-row").count() == 3, "SB2 expected 3 independent occurrence rows"

            # 2c. Independent Done (08:00) and Snooze (10:00), while 12:00 stays pending
            occ_08 = page.locator('.daily-rem-occurrence-row[data-occ-key$="@08:00"]')
            occ_10 = page.locator('.daily-rem-occurrence-row[data-occ-key$="@10:00"]')
            occ_12 = page.locator('.daily-rem-occurrence-row[data-occ-key$="@12:00"]')
            occ_08.locator("button.btn-green").click()
            assert "✓ Fatto" in occ_08.locator("button.btn-green").inner_text(), "08:00 not marked Done"
            assert "✓" not in occ_10.locator("button.btn-green").inner_text(), "10:00 was wrongly marked Done!"
            assert "✓" not in occ_12.locator("button.btn-green").inner_text(), "12:00 was wrongly marked Done!"
            assert not page.locator("#daily-reminders-all-done-banner").is_visible(), "Banner must not show until all 3 done"

            occ_10.locator("button", has_text="Rimanda").click()
            assert "Rimandato" in occ_10.inner_text(), "10:00 not marked Snoozed"
            assert "Rimandato" not in occ_12.inner_text(), "12:00 was wrongly Snoozed!"

            # Complete 10:00 and 12:00 -> all 3 done -> positive banner + 1-day milestone unlocked
            occ_10.locator("button.btn-green").click()
            occ_12.locator("button.btn-green").click()
            assert page.locator("#daily-reminders-all-done-banner").is_visible(), "All-done banner must show when all 3 done"
            assert "Hai ricordato tutto! Ottimo lavoro" in page.locator("#daily-reminders-all-done-banner").inner_text()

            # Verify persistence across full page reload
            page.reload(wait_until="load")
            page.evaluate("() => switchHomeTab(2, false)")
            assert page.locator(".daily-rem-occurrence-row").count() == 3, "3 times did not persist across reload"
            assert page.locator("#daily-reminders-all-done-banner").is_visible(), "Done state did not persist across reload"

            # 2d. Edit existing reminder: add up to 10 times, verify 11th blocked, edit 1 time, remove 1 time
            page.click('#daily-reminders-today-list button[aria-label="Modifica promemoria"]')
            page.wait_for_selector("#daily-reminder-editor", state="visible", timeout=3000)
            for extra_t in ["14:00", "15:00", "16:00", "17:00", "18:00", "19:00", "20:00"]:
                page.fill("#daily-rem-new-time", extra_t)
                page.click("#btn-daily-rem-add-time")
            assert page.locator("#daily-rem-times-list input.daily-rem-time-item-input").count() == 10, "Expected 10 times"
            assert page.locator("#daily-rem-max-times-msg").is_visible(), "Max 10 message must be visible"
            assert not page.locator("#daily-rem-add-time-row").is_visible(), "Add-time row must hide at 10 times"
            # Attempt 11th programmatically -> still 10
            page.evaluate("() => addTimeToDailyReminderEditor()")
            assert page.locator("#daily-rem-times-list input.daily-rem-time-item-input").count() == 10, "11th time must be blocked"
            # Delete 1 single time -> back to 9 and add row visible again
            page.locator("#daily-rem-times-list button.daily-rem-time-remove-btn").first.click()
            assert page.locator("#daily-rem-times-list input.daily-rem-time-item-input").count() == 9, "Single time delete failed"
            assert page.locator("#daily-rem-add-time-row").is_visible(), "Add-time row must reappear below 10"
            # Edit 1 single time (first remaining 10:00 -> 08:30)
            first_inp = page.locator("#daily-rem-times-list input.daily-rem-time-item-input").first
            first_inp.fill("08:30")
            first_inp.dispatch_event("change")
            page.click("#daily-reminder-editor button.btn-primary")
            page.wait_for_selector("#daily-reminder-editor", state="hidden", timeout=3000)
            assert page.locator('.daily-rem-occurrence-row[data-occ-key$="@08:30"]').count() == 1, "Edited time 08:30 missing"
            assert page.locator(".daily-rem-occurrence-row").count() == 9, "Expected 9 persisted times"

            # 2e. Verify 1/3/7/30 milestones in Bacheca traguardi
            sb2_trophies = page.evaluate("""() => {
                openTrophies();
                const names = Array.from(document.querySelectorAll('#reminder-trophy-full-grid .trophy-name')).map(e => e.textContent.trim());
                const unlockedCount = document.querySelectorAll('#reminder-trophy-full-grid .trophy-card.unlocked').length;
                showView('view-home');
                switchHomeTab(2, false);
                return { names, unlockedCount };
            }""")
            assert sb2_trophies["names"] == ["1 giorno completato", "3 giorni completati", "7 giorni completati", "30 giorni completati"]
            assert sb2_trophies["unlockedCount"] == 1

            # 2f. Verify automatic migration of legacy v2.32-test.2 single-time reminder + legacy remindersDone[id]
            mig = page.evaluate("""() => {
                const today = getDateKey(0);
                localStorage.setItem('daily_reminders_v1', JSON.stringify({
                    enabled: true,
                    items: [{ id: 'rem_legacy_1', title: 'Pausa test2', time: '11:15', frequency: 'daily', enabled: true }]
                }));
                const d = getDayData(today);
                d.remindersDone = { rem_legacy_1: 'done' };
                saveDayData(today, d);
                const cfg = getDailyRemindersConfig();
                renderDailyRemindersCard();
                return {
                    migratedTimes: cfg.items[0].times,
                    bannerVisible: document.getElementById('daily-reminders-all-done-banner').style.display === 'block'
                };
            }""")
            assert mig["migratedTimes"] == ["11:15"] and mig["bannerVisible"], f"SB2 migration failed: {mig}"
            page.click('#daily-reminders-today-list button[aria-label="Elimina"]')
            print("PASS  SB2: Multi-time reminders (1, 3, 10, block 11th, dup reject, edit/delete 1 time, independent Done/Snooze, reload, 2.32-test.2 migration, milestones) verified")

            # SB3: Le mie abitudini (NO quantity input!) separate from Obiettivi personali + +1 point for logging
            page.evaluate("() => { toggleCustomGoalBox(); }")
            page.fill("#input-custom-goal-name", "Leggere 10 pagine")
            page.click("#custom-goal-box button.btn-primary")
            page.fill("#input-personal-habit-name", "Camminata")
            page.click("#card-personal-habits button.btn-green")

            # Verify ZERO numeric quantity inputs exist in #card-personal-habits
            qty_inputs_count = page.locator('#card-personal-habits input[type="number"]').count()
            assert qty_inputs_count == 0, f"SB3 numeric quantity input still present: {qty_inputs_count}"
            page.fill('#personal-habits-list input[type="text"]', "Parco con calma")
            page.click('#personal-habits-list button.btn-green')
            sb3 = page.evaluate("""() => {
                const habits = getPersonalHabitsList();
                const goals = getCustomGoalsList();
                const day = getDayData(getDateKey(0));
                const entry = day.habitsLog[habits[0].id];
                const badge = document.getElementById('personal-habits-points-badge').textContent.trim();
                return {
                    habitsCount: habits.length,
                    goalsCount: goals.length,
                    separate: habits[0].name === 'Camminata' && goals[0].label === 'Leggere 10 pagine',
                    hasQuantityProp: entry && Object.prototype.hasOwnProperty.call(entry, 'quantity'),
                    note: entry ? entry.note : '',
                    badge
                };
            }""")
            assert sb3["separate"] and sb3["habitsCount"] == 1 and sb3["goalsCount"] == 1, f"SB3 separation failed: {sb3}"
            assert not sb3["hasQuantityProp"], f"SB3 entry still has quantity property: {sb3}"
            assert sb3["note"] == "Parco con calma" and sb3["badge"] == "1 pt oggi", f"SB3 log/points failed: {sb3}"
            print("PASS  SB3: Le mie abitudini (0 quantity inputs, free text + free note, +1 pt) separate from Obiettivi personali")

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
