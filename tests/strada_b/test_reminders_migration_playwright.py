#!/usr/bin/env python3
"""
Phase 3A Playwright E2E verification:
- Confirms legacy v2.31 therapy migration & medical disclaimer are permanently removed.
- Verifies «Numero contatto fidato impostato» in all 5 languages (IT/EN/ES/FR/DE).
- Verifies «I miei promemoria» (8 presets + free-text 'Altro', custom weekdays, per-card ON/OFF switch,
  removal of #settings-acc-care, reload persistence, «Le mie abitudini» unchanged).
"""
import http.server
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

            page.goto(url, wait_until="domcontentloaded")
            page.evaluate("""() => {
                localStorage.clear();
                localStorage.setItem('user_profile_v1', JSON.stringify({ name: 'Test', gender: 'neutral', bdayDay: '1', bdayMonth: '1' }));
                localStorage.setItem('app_pin_configured_v1', 'skipped');
                localStorage.setItem('coach_tour_seen_v1', 'true');
            }""")
            page.reload(wait_until="networkidle")

            # 1. Verify legacy migration & Settings medical disclaimer are permanently removed
            cleanup = page.evaluate("""() => ({
                hasMigFn: typeof migrateLegacyTherapyRemindersIfNeeded !== 'undefined',
                hasConvFn: typeof convertLegacyRecordsToDailyReminders !== 'undefined',
                settingsText: document.getElementById('view-settings').textContent,
                hasSettingsCare: document.getElementById('settings-acc-care') !== null,
                hasCuraPerms: document.getElementById('btn-daily-rem-perms') !== null
            })""")
            assert not cleanup["hasMigFn"] and not cleanup["hasConvFn"], f"Legacy migration functions still present: {cleanup}"
            assert "non sostituisce il parere" not in cleanup["settingsText"], "Medical disclaimer note must be removed from Settings"
            assert not cleanup["hasSettingsCare"] and cleanup["hasCuraPerms"], "Settings care accordion must be removed"
            print("PASS  P3A-1: Legacy migration removed, Settings medical disclaimer removed, Settings cleanup verified")

            # 2. Verify Trusted Contact label in all 5 languages (Screenshot 2 fix)
            page.evaluate("""() => {
                localStorage.setItem('emergency_phone', '12345678910');
                renderHome();
            }""")
            expected_trusted = {
                "it": "Numero contatto fidato impostato (12345678910)",
                "en": "Trusted contact number set (12345678910)",
                "es": "Número de contacto de confianza configurado (12345678910)",
                "fr": "Numéro du contact de confiance défini (12345678910)",
                "de": "Vertrauensperson-Kontaktnummer festgelegt (12345678910)"
            }
            for lang, expected in expected_trusted.items():
                page.evaluate("async (l) => { await setLanguage(l); renderHome(); }", lang)
                page.wait_for_timeout(100)
                btn_txt = page.evaluate("document.getElementById('btn-toggle-phone').textContent")
                assert expected in btn_txt, f"{lang}: expected '{expected}' in '{btn_txt}'"
                assert "Numero SOS impostato" not in btn_txt and "SOS number set" not in btn_txt
            page.evaluate("async () => { await setLanguage('it'); }")
            print("PASS  P3A-2: Trusted Contact label verified in all 5 languages (IT/EN/ES/FR/DE)")

            # 3. Create reminder via Preset chip ('Bere acqua') and via 'Altro' free text + custom weekdays
            page.evaluate("switchHomeTab(2, false)")
            page.click("#btn-daily-rem-add")
            assert page.evaluate("document.querySelectorAll('#daily-rem-preset-grid .rem-preset-chip').length === 8")
            page.click('#daily-rem-preset-grid .rem-preset-chip[data-preset="Bere acqua"]')
            page.click('#daily-reminder-editor button.btn-primary')
            assert page.evaluate("getDailyRemindersConfig().items.length === 1")

            page.click("#btn-daily-rem-add")
            page.click('#daily-rem-preset-grid .rem-preset-chip[data-preset="__other__"]')
            page.fill("#daily-rem-input-title", "Leggere 10 pagine la sera")
            page.select_option("#daily-rem-input-freq", "weekdays")
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="2"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="4"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="5"]')
            page.click('#daily-rem-weekdays-grid .rem-weekday-pill[data-dow="0"]')
            page.click('#daily-reminder-editor button.btn-primary')
            custom_item = page.evaluate("getDailyRemindersConfig().items.find(i => i.title === 'Leggere 10 pagine la sera')")
            assert custom_item is not None and sorted(custom_item["weekdays"]) == [0, 1, 3]

            # Per-card ON/OFF switch (OFF preserves item without deleting, ON restores)
            page.evaluate("""() => {
                const row = document.querySelector('[data-reminder-id="' + getDailyRemindersConfig().items[0].id + '"]');
                row.querySelector('input[role="switch"]').click();
            }""")
            assert page.evaluate("getDailyRemindersConfig().items[0].enabled === false && getDailyRemindersConfig().items.length === 2")
            page.evaluate("""() => {
                const row = document.querySelector('[data-reminder-id="' + getDailyRemindersConfig().items[0].id + '"]');
                row.querySelector('input[role="switch"]').click();
            }""")
            assert page.evaluate("getDailyRemindersConfig().items[0].enabled === true")

            # Reload persistence + Le mie abitudini untouched
            page.reload(wait_until="networkidle")
            assert page.evaluate("getDailyRemindersConfig().items.length === 2")
            assert page.evaluate("document.querySelectorAll('#card-personal-habits input[type=\"number\"]').length === 0")
            print("PASS  P3A-3: Presets, free-text 'Altro', custom weekdays, ON/OFF switch, reload persistence & Le mie abitudini verified")

            ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    assert not errors, f"JS errors: {errors}"
    print("ALL PHASE 3A REMINDERS & CLEANUP PLAYWRIGHT TESTS PASSED (0 JS ERRORS)")


if __name__ == "__main__":
    run_tests()
