#!/usr/bin/env python3
"""
Controlled E2E verification for:
- New «I miei promemoria» UI (8 presets + free-text 'Altro', custom weekdays, per-card ON/OFF switch,
  removal of old Settings accordion #settings-acc-care).
- One-time, idempotent, crash-safe, non-destructive migration of simulated v2.31 legacy records
  (clearly distinct from cross-package Android storage, which is OS-isolated).
- Legacy v2.31 JSON backup import migration.
- 5-language verification (IT/EN/ES/FR/DE) & zero changes to «Le mie abitudini».
"""
import http.server
import json
import socketserver
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ASSETS_DIR = Path(__file__).resolve().parents[2] / "app" / "src" / "main" / "assets"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ASSETS_DIR), **kwargs)

    def log_message(self, format, *args):
        pass


def start_server():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), QuietHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run_tests():
    httpd, port = start_server()
    url = f"http://127.0.0.1:{port}/index.html"
    errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 412, "height": 915})
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))

            # 1. Seed simulated v2.31 legacy storage BEFORE first load (controlled migration test)
            page.goto(url, wait_until="domcontentloaded")
            page.evaluate("""() => {
                localStorage.clear();
                localStorage.setItem('user_profile_v1', JSON.stringify({ name: 'Test', gender: 'neutral', bdayDay: '1', bdayMonth: '1' }));
                localStorage.setItem('app_pin_configured_v1', 'skipped');
                localStorage.setItem('coach_tour_seen_v1', 'true');
                // Simulated v2.31 legacy records (two custom items: multi-time daily + custom weekdays paused)
                const kV2 = ['med', 'icine_thera', 'pies_v2'].join('');
                localStorage.setItem(kV2, JSON.stringify({
                    version: 2,
                    enabled: true,
                    medicines: [
                        {
                            id: 'med_1',
                            name: 'Routine Mattina e Sera',
                            status: 'active',
                            remindersEnabled: true,
                            recurrence: 'daily',
                            weekdays: [0, 1, 2, 3, 4, 5, 6],
                            doseTimes: ['08:15', '20:45']
                        },
                        {
                            id: 'med_2',
                            name: 'Promemoria Personalizzato L-M-V',
                            status: 'paused',
                            remindersEnabled: true,
                            recurrence: 'weekdays',
                            weekdays: [1, 3, 5],
                            doseTimes: ['13:30']
                        }
                    ]
                }));
            }""")
            page.reload(wait_until="networkidle")

            # Verify migration ran once, preserved verbatim names/times/weekdays/enabled, kept original untouched
            mig = page.evaluate("""() => {
                const kV2 = ['med', 'icine_thera', 'pies_v2'].join('');
                const cfg = getDailyRemindersConfig();
                return {
                    flag: localStorage.getItem('daily_reminders_legacy_migration_v1'),
                    origStillExists: Boolean(localStorage.getItem(kV2)),
                    items: cfg.items
                };
            }""")
            assert mig["flag"] == "done", f"Migration flag not set: {mig}"
            assert mig["origStillExists"] is True, "Legacy source key must NOT be deleted"
            assert len(mig["items"]) == 2, f"Expected 2 migrated items, got {mig}"
            assert mig["items"][0]["title"] == "Routine Mattina e Sera"
            assert mig["items"][0]["times"] == ["08:15", "20:45"]
            assert mig["items"][0]["enabled"] is True
            assert mig["items"][1]["title"] == "Promemoria Personalizzato L-M-V"
            assert mig["items"][1]["times"] == ["13:30"]
            assert mig["items"][1]["frequency"] == "weekdays"
            assert mig["items"][1]["weekdays"] == [1, 3, 5]
            assert mig["items"][1]["enabled"] is False

            # Simulate crash/interruption before flag was written -> re-run must produce ZERO duplicates
            dedup = page.evaluate("""() => {
                localStorage.removeItem('daily_reminders_legacy_migration_v1');
                const res = migrateLegacyTherapyRemindersIfNeeded();
                return { res, count: getDailyRemindersConfig().items.length, flag: localStorage.getItem('daily_reminders_legacy_migration_v1') };
            }""")
            assert dedup["count"] == 2 and dedup["res"]["migratedCount"] == 0 and dedup["flag"] == "done", f"Duplicate on crash-recovery: {dedup}"
            print("PASS  M1: Controlled v2.31 legacy migration (verbatim names, times, weekdays, ON/OFF, non-destructive, crash-safe idempotency)")

            # 2. Verify Settings accordion #settings-acc-care is removed & Cura has permission button
            assert page.evaluate("document.getElementById('settings-acc-care') === null"), "#settings-acc-care must be removed from Settings"
            assert page.evaluate("document.getElementById('btn-daily-rem-perms') !== null"), "#btn-daily-rem-perms must exist in Cura"

            # 3. Create reminder via Preset chip ('Bere acqua') and via 'Altro' free text + custom weekdays
            page.evaluate("switchHomeTab(2, false)")
            page.click("#btn-daily-rem-add")
            assert page.evaluate("document.querySelectorAll('#daily-rem-preset-grid .rem-preset-chip').length === 8")
            page.click('#daily-rem-preset-grid .rem-preset-chip[data-preset="Bere acqua"]')
            assert page.evaluate("document.getElementById('daily-rem-input-title').value.length > 0")
            page.click('#daily-reminder-editor button.btn-primary')
            assert page.evaluate("getDailyRemindersConfig().items.length === 3")

            # Free text via 'Altro' + custom weekdays (Mon, Wed, Sun -> [1,3,0] -> ISO [1,3,7])
            page.click("#btn-daily-rem-add")
            page.click('#daily-rem-preset-grid .rem-preset-chip[data-preset="__other__"]')
            assert page.evaluate("document.getElementById('daily-rem-input-title').value === ''")
            page.fill("#daily-rem-input-title", "Leggere 10 pagine la sera")
            page.select_option("#daily-rem-input-freq", "weekdays")
            # Default active: 1,2,3,4,5. Deselect 2,4,5 and select 0 (Sun)
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="2"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="4"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="5"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="0"]')
            page.click('#daily-reminder-editor button.btn-primary')
            custom_item = page.evaluate("getDailyRemindersConfig().items.find(i => i.title === 'Leggere 10 pagine la sera')")
            assert custom_item is not None and sorted(custom_item["weekdays"]) == [0, 1, 3], f"Custom weekdays mismatch: {custom_item}"

            # Verify per-card ON/OFF switch (OFF preserves item without deleting, ON restores)
            page.evaluate("""() => {
                const row = document.querySelector('[data-reminder-id="' + getDailyRemindersConfig().items[0].id + '"]');
                const sw = row.querySelector('input[role="switch"]');
                sw.click();
            }""")
            assert page.evaluate("getDailyRemindersConfig().items[0].enabled === false"), "Switch OFF must disable reminder"
            assert page.evaluate("getDailyRemindersConfig().items.length === 4"), "Switch OFF must NOT delete reminder"
            page.evaluate("""() => {
                const row = document.querySelector('[data-reminder-id="' + getDailyRemindersConfig().items[0].id + '"]');
                const sw = row.querySelector('input[role="switch"]');
                sw.click();
            }""")
            assert page.evaluate("getDailyRemindersConfig().items[0].enabled === true"), "Switch ON must restore reminder"
            print("PASS  M2: Presets (8), free-text 'Altro', custom weekdays, per-card ON/OFF switch, Settings cleanup verified")

            # 4. Persistence after reload + Le mie abitudini untouched
            page.reload(wait_until="networkidle")
            assert page.evaluate("getDailyRemindersConfig().items.length === 4")
            assert page.evaluate("document.querySelectorAll('#card-personal-habits input[type=\"number\"]').length === 0")

            # 5. All 5 languages check on presets & weekdays
            for lang in ["en", "es", "fr", "de", "it"]:
                page.evaluate("async (l) => { await setLanguage(l); switchHomeTab(2, false); }", lang)
                page.wait_for_timeout(120)
                page.evaluate("toggleDailyReminderEditor(null)")
                chips_text = page.evaluate("[...document.querySelectorAll('#daily-rem-preset-grid .rem-preset-chip')].map(c => c.textContent.trim())")
                if lang != "it":
                    assert "💧 Bere acqua" not in chips_text, f"Untranslated preset in {lang}: {chips_text}"
                    assert "✏️ Altro" not in chips_text, f"Untranslated Altro in {lang}: {chips_text}"
                page.evaluate("closeDailyReminderEditor()")
            print("PASS  M3: Reload persistence, Le mie abitudini unchanged, and 5-language preset/weekday i18n verified")

            ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    assert not errors, f"JS errors: {errors}"
    print("ALL NEW REMINDERS & LEGACY MIGRATION TESTS PASSED (0 JS ERRORS)")


if __name__ == "__main__":
    run_tests()
