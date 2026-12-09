#!/usr/bin/env python3
"""
Playwright E2E verification for UI & Guide Revision:
1. Bottom navigation bar positioning on small (360x640) and large (412x915) viewports
   across La Radice, Il Faro, and Le Stagioni.
2. WCAG contrast ratio & functional verification for #sos112-overlay and
   #screenshot-protect-confirm-overlay across Day & Night modes in all 3 themes.
3. Progressive 7-step Guide (#view-guide): first run, navigation 1..7, skip & resume,
   complete & reopen, Settings access, no overlap with #coach-overlay, and all 5 languages.
"""
import http.server
import os
import socketserver
import threading
import time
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

            # ------------------------------------------------------------------
            # 1. BOTTOM NAV GEOMETRY (small 360x640 & large 412x915, 3 themes)
            # ------------------------------------------------------------------
            for label, vp in [("small_360x640", {"width": 360, "height": 640}), ("large_412x915", {"width": 412, "height": 915})]:
                ctx = browser.new_context(viewport=vp)
                page = ctx.new_page()
                page.on("pageerror", lambda e: errors.append(f"[{label}] pageerror: {e}"))
                page.goto(url, wait_until="domcontentloaded")
                page.evaluate("""() => {
                    localStorage.setItem('user_profile_v1', JSON.stringify({ name: 'Test', gender: 'neutral', bdayDay: '1', bdayMonth: '1' }));
                    localStorage.setItem('app_pin_configured_v1', 'skipped');
                    localStorage.setItem('coach_tour_seen_v1', 'true');
                }""")
                page.reload(wait_until="networkidle")

                for theme in ["radice", "faro", "stagioni"]:
                    page.evaluate("""(t) => {
                        if (t === 'stagioni' && window.StagioniTheme) {
                            window.StagioniTheme.setVisualTheme('stagioni');
                        } else if (t === 'faro') {
                            if (window.StagioniTheme) window.StagioniTheme.deactivateTo('faro');
                            else if (window.FaroTheme) window.FaroTheme.setVisualTheme('faro');
                        } else {
                            if (window.StagioniTheme) window.StagioniTheme.deactivateTo('radice');
                            else if (window.FaroTheme) window.FaroTheme.setVisualTheme('radice');
                        }
                    }""", theme)
                    page.wait_for_timeout(150)
                    metrics = page.evaluate("""() => {
                        const nav = document.querySelector('.bottom-tab-bar');
                        const rect = nav.getBoundingClientRect();
                        const btns = [...nav.querySelectorAll('.bottom-tab-btn')].filter(b => getComputedStyle(b).display !== 'none');
                        const minBtnH = Math.min(...btns.map(b => b.getBoundingClientRect().height));
                        const distFromBottom = Math.round(window.innerHeight - rect.bottom);
                        const navHeight = Math.round(rect.height);
                        return { distFromBottom, navHeight, visibleTabs: btns.length, minBtnH: Math.round(minBtnH) };
                    }""")
                    expected_tabs = 4 if theme == "radice" else 5
                    assert metrics["visibleTabs"] == expected_tabs, f"{label}/{theme}: expected {expected_tabs} tabs, got {metrics}"
                    assert metrics["distFromBottom"] <= 2, f"{label}/{theme}: bottom nav too far from bottom: {metrics}"
                    assert metrics["navHeight"] <= 68, f"{label}/{theme}: bottom nav too tall: {metrics}"
                    assert metrics["minBtnH"] >= 44, f"{label}/{theme}: touch target < 44px: {metrics}"
                print(f"PASS  Bottom nav geometry ({label}): radice(4), faro(5), stagioni(5) flush & >=44px")
                ctx.close()

            # ------------------------------------------------------------------
            # 2. ALERT MODALS CONTRAST & BEHAVIOR (Day & Night, all 3 themes)
            # ------------------------------------------------------------------
            ctx = browser.new_context(viewport={"width": 412, "height": 915})
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(f"[modals] pageerror: {e}"))
            page.goto(url, wait_until="domcontentloaded")
            page.evaluate("""() => {
                localStorage.setItem('user_profile_v1', JSON.stringify({ name: 'Test', gender: 'neutral', bdayDay: '1', bdayMonth: '1' }));
                localStorage.setItem('app_pin_configured_v1', 'skipped');
                localStorage.setItem('coach_tour_seen_v1', 'true');
            }""")
            page.reload(wait_until="networkidle")

            contrast_helper = """() => {
                function parseRgb(str) {
                    const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
                    if (!m) return [255, 255, 255, 1];
                    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
                }
                function blend(fg, bg) {
                    const a = fg[3];
                    return [
                        Math.round(fg[0] * a + bg[0] * (1 - a)),
                        Math.round(fg[1] * a + bg[1] * (1 - a)),
                        Math.round(fg[2] * a + bg[2] * (1 - a)),
                        1
                    ];
                }
                function relLum(rgb) {
                    const [r, g, b] = rgb.slice(0, 3).map(v => {
                        const s = v / 255;
                        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                    });
                    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
                }
                function ratio(fgStr, bgStr) {
                    const bg = parseRgb(bgStr);
                    const fg = blend(parseRgb(fgStr), bg);
                    const l1 = relLum(fg), l2 = relLum(bg);
                    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                }
                window.__checkContrast = (el, bgEl) => {
                    const cs = getComputedStyle(el);
                    const bcs = getComputedStyle(bgEl || el);
                    return Number(ratio(cs.color, bcs.backgroundColor).toFixed(2));
                };
            }"""
            page.evaluate(contrast_helper)

            for theme in ["radice", "faro", "stagioni"]:
                for mode in ["day", "night"]:
                    page.evaluate("""({ theme, mode }) => {
                        document.documentElement.setAttribute('data-visual-theme', theme);
                        document.documentElement.setAttribute('data-theme', mode === 'night' ? 'dark' : 'light');
                        document.documentElement.setAttribute('data-sky-phase', mode === 'night' ? 'night' : 'day');
                    }""", {"theme": theme, "mode": mode})

                    # 2.1 Open 112 countdown modal
                    page.evaluate("start112Countdown()")
                    page.wait_for_timeout(120)
                    c112 = page.evaluate("""() => {
                        const ov = document.getElementById('sos112-overlay');
                        const box = ov.querySelector('.sos-box');
                        const h3 = box.querySelector('h3');
                        const p = box.querySelector('p');
                        const cnt = document.getElementById('sos112-count');
                        const yes = box.querySelector('.sos-yes');
                        const no = box.querySelector('.sos-no');
                        return {
                            open: ov.classList.contains('show'),
                            h3: window.__checkContrast(h3, box),
                            p: window.__checkContrast(p, box),
                            cnt: window.__checkContrast(cnt, cnt),
                            yes: window.__checkContrast(yes, yes),
                            no: window.__checkContrast(no, no),
                            countVal: Number(cnt.textContent)
                        };
                    }""")
                    assert c112["open"], f"{theme}/{mode}: 112 modal did not open"
                    assert c112["h3"] >= 4.5 and c112["p"] >= 7.0, f"{theme}/{mode}: 112 text contrast too low: {c112}"
                    assert c112["cnt"] >= 4.5 and c112["yes"] >= 4.5 and c112["no"] >= 4.5, f"{theme}/{mode}: 112 btn/count contrast too low: {c112}"
                    page.evaluate("cancelCall112()")

                    # 2.2 Open screenshot protection disable modal
                    page.evaluate("document.getElementById('screenshot-protect-confirm-overlay').classList.add('show')")
                    page.wait_for_timeout(80)
                    cScr = page.evaluate("""() => {
                        const ov = document.getElementById('screenshot-protect-confirm-overlay');
                        const box = ov.querySelector('.sos-box');
                        const h3 = document.getElementById('screenshot-protect-confirm-title');
                        const p = document.getElementById('screenshot-protect-confirm-text');
                        const yes = document.getElementById('btn-screenshot-protect-confirm');
                        const no = document.getElementById('btn-screenshot-protect-cancel');
                        return {
                            open: ov.classList.contains('show'),
                            h3: window.__checkContrast(h3, box),
                            p: window.__checkContrast(p, box),
                            yes: window.__checkContrast(yes, yes),
                            no: window.__checkContrast(no, no)
                        };
                    }""")
                    assert cScr["open"], f"{theme}/{mode}: screenshot modal did not open"
                    assert cScr["h3"] >= 4.5 and cScr["p"] >= 7.0, f"{theme}/{mode}: screenshot text contrast too low: {cScr}"
                    assert cScr["yes"] >= 4.5 and cScr["no"] >= 4.5, f"{theme}/{mode}: screenshot btn contrast too low: {cScr}"
                    page.evaluate("document.getElementById('screenshot-protect-confirm-overlay').classList.remove('show')")

            # Functional countdown tick + cancel test
            page.evaluate("start112Countdown()")
            time.sleep(1.25)
            after_tick = page.evaluate("Number(document.getElementById('sos112-count').textContent)")
            assert after_tick < 15, f"112 countdown did not tick down: {after_tick}"
            page.click("#sos112-overlay .sos-no")
            assert not page.evaluate("document.getElementById('sos112-overlay').classList.contains('show')")

            # Functional screenshot toggle cancel & confirm test
            page.evaluate("showView('view-settings'); const d = document.getElementById('settings-screenshot-protection-toggle')?.closest('details'); if (d) d.open = true;")
            page.evaluate("""() => {
                const cb = document.getElementById('settings-screenshot-protection-toggle');
                cb.checked = false;
                onScreenshotProtectionToggleChanged(cb);
            }""")
            assert page.evaluate("document.getElementById('screenshot-protect-confirm-overlay').classList.contains('show')")
            page.click("#btn-screenshot-protect-cancel")
            assert page.evaluate("document.getElementById('settings-screenshot-protection-toggle').checked === true"), "Cancel must keep screenshot protection ON"
            page.evaluate("""() => {
                const cb = document.getElementById('settings-screenshot-protection-toggle');
                cb.checked = false;
                onScreenshotProtectionToggleChanged(cb);
            }""")
            page.click("#btn-screenshot-protect-confirm")
            assert page.evaluate("document.getElementById('settings-screenshot-protection-toggle').checked === false"), "Confirm must disable screenshot protection"
            print("PASS  Alert modals (#sos112-overlay & #screenshot-protect-confirm-overlay): WCAG AAA contrast in Day/Night x 3 themes + countdown & toggle logic OK")

            # ------------------------------------------------------------------
            # 3. PROGRESSIVE 7-STEP GUIDE LIFECYCLE & 5 LANGUAGES
            # ------------------------------------------------------------------
            page.evaluate("localStorage.removeItem('guide_progress_v2'); openGuide('view-settings');")
            page.wait_for_timeout(100)
            assert page.evaluate("document.getElementById('view-guide').classList.contains('active')")
            assert page.evaluate("document.querySelectorAll('#guide-wizard .guide-step-panel').length === 7")
            assert page.evaluate("document.getElementById('guide-step-counter').textContent.includes('1')")

            # Advance to step 3 (index 2), then skip -> verify resume at step 3
            page.click("#guide-btn-next")
            page.click("#guide-btn-next")
            assert page.evaluate("document.getElementById('guide-step-counter').textContent.includes('3')")
            page.click("#guide-btn-skip")
            assert page.evaluate("document.getElementById('view-settings').classList.contains('active')"), "Skip should return to Settings"

            # Reopen -> should resume at step 3
            page.evaluate("const d = document.getElementById('btn-settings-open-guide')?.closest('details'); if (d) d.open = true;")
            page.click("#btn-settings-open-guide")
            assert page.evaluate("document.getElementById('guide-step-counter').textContent.includes('3')"), "Should resume skipped guide at step 3"

            # Navigate to step 7 and complete
            for _ in range(4):
                page.click("#guide-btn-next")
            assert page.evaluate("document.getElementById('guide-step-counter').textContent.includes('7')")
            page.click("#guide-btn-next")  # completeGuide()
            assert page.evaluate("JSON.parse(localStorage.getItem('guide_progress_v2')).status === 'completed'")

            # Reopen after completion -> starts cleanly at step 1
            page.evaluate("const d = document.getElementById('btn-settings-open-guide')?.closest('details'); if (d) d.open = true;")
            page.click("#btn-settings-open-guide")
            assert page.evaluate("document.getElementById('guide-step-counter').textContent.includes('1')")

            # Non-overlap with coach tour
            page.evaluate("localStorage.removeItem('coach_tour_seen_v1'); maybeStartFirstRunCoach();")
            page.wait_for_timeout(450)
            assert not page.evaluate("document.getElementById('coach-overlay').classList.contains('show')"), "Coach tour must NOT overlap #view-guide"

            # Verify all 5 languages in #view-guide across all 7 steps
            italian_sentinels = [
                "Uno spazio personale, al tuo ritmo",
                "Barra inferiore e swipe laterale",
                "I tuoi strumenti personali",
                "Personalizzazione e temi",
                "Privacy, sicurezza e backup",
                "Tutto pronto, un passo alla volta",
                "Passaggio 1 di 7"
            ]
            for lang in ["en", "es", "fr", "de", "it"]:
                page.evaluate("async (l) => { await setLanguage(l); goToGuideStep(0); }", lang)
                page.wait_for_timeout(150)
                full_text = page.evaluate("document.getElementById('view-guide').textContent")
                if lang != "it":
                    leaked = [s for s in italian_sentinels if s in full_text]
                    assert not leaked, f"Italian strings leaked in {lang} #view-guide: {leaked}"
                else:
                    assert "Passaggio 1 di 7" in full_text
            print("PASS  Progressive 7-step Guide: lifecycle, skip/resume, complete/reopen, Settings access, no coach overlap, all 5 languages (IT/EN/ES/FR/DE) OK")

            ctx.close()
            browser.close()
    finally:
        httpd.shutdown()

    assert not errors, f"JS errors detected: {errors}"
    print("ALL UI & GUIDE REVISION PLAYWRIGHT TESTS PASSED (0 JS ERRORS)")


if __name__ == "__main__":
    run_tests()
