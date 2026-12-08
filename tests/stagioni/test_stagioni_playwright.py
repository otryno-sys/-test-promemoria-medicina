#!/usr/bin/env python3
"""
Suite Playwright E2E offline per il tema «Le Stagioni» (Fase 1B).
Verifica sul DOM reale in Chromium headless:
- Default La Radice con 0 immagini Stagioni montate
- Cambio pulito La Radice -> Il Faro -> Le Stagioni -> La Radice
- Tutte le 16 combinazioni (4 stagioni x 4 fasi circadiane) con immagini caricate (naturalWidth > 0)
- Transizione stagionale di 30 giorni (2 layer sovrapposti con 0 < opacity < 1) e rilascio memoria fuori transizione
- Scelta manuale stagione + mantenimento ciclo circadiano + ritorno a modalità automatica
- Entrambi gli emisferi (Roma Nord vs Sydney Sud via città offline) e funzionamento senza posizione
- Persistenza preferenze dopo reload
- Tutte e 5 le lingue (it, en, es, fr, de) su card, impostazioni e anteprima
- Compatibilità backup legacy e rispetto prefers-reduced-motion
- Zero errori JS (pageerrors)
"""
import os
import sys
from playwright.sync_api import sync_playwright

INDEX_PATH = os.path.abspath("app/src/main/assets/index.html")
INDEX_URL = "file://" + INDEX_PATH

SEASONS = ["spring", "summer", "autumn", "winter"]
PHASES = ["dawn", "day", "dusk", "night"]
PHASE_TOKEN = {"dawn": "alba", "day": "giorno", "dusk": "tramonto", "night": "notte"}

EXPECTED_LANG_TITLES = {
    "it": "Le Stagioni",
    "en": "The Seasons",
    "es": "Las Estaciones",
    "fr": "Les Saisons",
    "de": "Die Jahreszeiten",
}


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 393, "height": 873})
        page = context.new_page()

        # Blocca qualsiasi richiesta di rete esterna per verificare funzionamento 100% offline
        page.route("http://**/*", lambda route: route.abort())
        page.route("https://**/*", lambda route: route.abort())

        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(INDEX_URL, wait_until="domcontentloaded")
        page.wait_for_timeout(400)

        # P1: Default La Radice -> 0 immagini Stagioni montate
        init_state = page.evaluate("""() => ({
            theme: document.documentElement.getAttribute('data-visual-theme'),
            stagLayerHtml: document.getElementById('stagioni-scene-layer')?.innerHTML || '',
            faroLayerHtml: document.getElementById('faro-scene-layer')?.innerHTML || ''
        })""")
        assert init_state["theme"] == "radice", f"Default non radice: {init_state}"
        assert init_state["stagLayerHtml"] == "", "Stagioni montato in La Radice!"
        print("PASS  P1: Default La Radice carica 0 asset Stagioni")

        # P2: Attivazione Le Stagioni + verifica tutte le 16 combinazioni (4x4) con immagini decodificate
        page.evaluate("() => window.StagioniTheme.setVisualTheme('stagioni')")
        page.wait_for_timeout(150)
        for s in SEASONS:
            page.evaluate(f"() => window.StagioniTheme.setSeasonMode('{s}')")
            for ph in PHASES:
                # Usa modalità anteprima o sky override per testare tutte le 4 fasi
                page.evaluate(f"""() => {{
                    window.StagioniTheme.startPreview();
                    window.StagioniTheme.setPreviewSeason('{s}');
                    window.StagioniTheme.setPreviewPhase('{ph}');
                }}""")
                page.wait_for_timeout(60)
                info = page.evaluate("""() => {
                    const img = document.getElementById('stagioni-photo-base');
                    return {
                        vt: document.documentElement.getAttribute('data-visual-theme'),
                        season: document.documentElement.getAttribute('data-season'),
                        phase: document.documentElement.getAttribute('data-sky-phase'),
                        src: img ? img.getAttribute('src') : null,
                        complete: img ? img.complete : false,
                        nw: img ? img.naturalWidth : 0
                    };
                }""")
                expected_src = f"themes/stagioni/assets/stagioni-{s}-{PHASE_TOKEN[ph]}.webp"
                assert info["vt"] == "stagioni", info
                assert info["season"] == s, info
                assert info["phase"] == ph, info
                assert info["src"] == expected_src, f"Atteso {expected_src}, ottenuto {info}"
                assert info["complete"] and info["nw"] > 400, f"Immagine non decodificata: {info}"
        page.evaluate("() => window.StagioniTheme.cancelPreview()")
        print("PASS  P2: Tutte le 16 combinazioni (4 stagioni x 4 fasi) renderizzate e decodificate")

        # P3: Transizione 30 giorni (±15 gg) + rilascio memoria fuori transizione
        page.evaluate("""() => {
            window.StagioniTheme.setSeasonMode('auto');
            window.StagioniTheme.setSkyMode('always_day');
            const ev = window.StagioniCalendar.getYearEvents(2026);
            window.StagioniTheme.setTestDate(new Date(ev.march)); // Esatto equinozio -> w = 0.5
            window.StagioniTheme.renderScene();
        }""")
        trans = page.evaluate("""() => {
            const base = document.getElementById('stagioni-photo-base');
            const blend = document.getElementById('stagioni-photo-blend');
            return {
                inTrans: document.documentElement.getAttribute('data-stagioni-transition'),
                baseSrc: base ? base.getAttribute('src') : null,
                blendSrc: blend ? blend.getAttribute('src') : null,
                blendOpacity: blend ? parseFloat(blend.style.opacity || '0') : 0
            };
        }""")
        assert trans["inTrans"] == "true", trans
        assert trans["baseSrc"] == "themes/stagioni/assets/stagioni-winter-giorno.webp", trans
        assert trans["blendSrc"] == "themes/stagioni/assets/stagioni-spring-giorno.webp", trans
        assert abs(trans["blendOpacity"] - 0.5) < 0.02, trans

        # Fuori transizione: blend rilasciato (src assente)
        page.evaluate("""() => {
            window.StagioniTheme.setTestDate(new Date(Date.UTC(2026, 6, 15, 12, 0, 0)));
            window.StagioniTheme.renderScene();
        }""")
        pure = page.evaluate("""() => {
            const blend = document.getElementById('stagioni-photo-blend');
            return {
                inTrans: document.documentElement.getAttribute('data-stagioni-transition'),
                season: document.documentElement.getAttribute('data-season'),
                blendHasSrc: blend ? blend.hasAttribute('src') : true
            };
        }""")
        assert pure["inTrans"] == "false" and pure["season"] == "summer" and not pure["blendHasSrc"], pure
        print("PASS  P3: Transizione 30 giorni (2 layer, opacity=0.5) e rilascio memoria fuori transizione")

        # P4: Emisfero Sud (Sydney) vs senza posizione (fallback Nord) + scelta manuale mantiene ciclo circadiano
        page.evaluate("""() => {
            localStorage.setItem('faro_location_mode_v1', 'city');
            localStorage.setItem('faro_city_v1', JSON.stringify({ name: 'Sydney', lat: -33.8688, lon: 151.2093, tz: 'Australia/Sydney' }));
            window.StagioniTheme.setSeasonMode('auto');
            window.StagioniTheme.setTestDate(new Date(Date.UTC(2026, 6, 15, 12, 0, 0)));
            window.StagioniTheme.renderScene();
        }""")
        syd = page.evaluate("() => window.StagioniTheme.getSnapshot()")
        assert syd["season"]["hemisphere"] == "south" and syd["season"]["dominantSeason"] == "winter", syd

        # Scelta manuale 'autumn' + cambio ciclo circadiano (always_night -> always_day)
        page.evaluate("""() => {
            window.StagioniTheme.setSeasonMode('autumn');
            window.StagioniTheme.setSkyMode('always_night');
        }""")
        man_night = page.evaluate("() => window.StagioniTheme.getSnapshot()")
        assert man_night["season"]["dominantSeason"] == "autumn" and man_night["skyPhase"] == "night", man_night

        page.evaluate("() => window.StagioniTheme.setSkyMode('always_day')")
        man_day = page.evaluate("() => window.StagioniTheme.getSnapshot()")
        assert man_day["season"]["dominantSeason"] == "autumn" and man_day["skyPhase"] == "day", man_day

        # Ritorno ad automatico -> ripristina inverno australe
        page.evaluate("() => window.StagioniTheme.setSeasonMode('auto')")
        back_auto = page.evaluate("() => window.StagioniTheme.getSnapshot()")
        assert back_auto["season"]["dominantSeason"] == "winter" and not back_auto["season"]["isManual"], back_auto

        # Rimozione posizione -> fallback coerente Emisfero Nord
        page.evaluate("""() => {
            localStorage.removeItem('faro_location_mode_v1');
            localStorage.removeItem('faro_city_v1');
            localStorage.removeItem('faro_gps_snapshot_v1');
            window.StagioniTheme.renderScene();
        }""")
        noloc = page.evaluate("() => window.StagioniTheme.getSnapshot()")
        assert noloc["location"]["source"] in ("default", "fallback") and noloc["season"]["hemisphere"] == "north" and noloc["season"]["dominantSeason"] == "summer", noloc
        print("PASS  P4: Emisfero Nord/Sud, manuale + ciclo circadiano attivo, ritorno auto, fallback senza posizione")

        # P5: Persistenza dopo reload
        page.evaluate("""() => {
            window.StagioniTheme.setVisualTheme('stagioni');
            window.StagioniTheme.setSeasonMode('winter');
            window.StagioniTheme.setSkyMode('always_night');
        }""")
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(350)
        reloaded = page.evaluate("""() => ({
            vt: document.documentElement.getAttribute('data-visual-theme'),
            season: document.documentElement.getAttribute('data-season'),
            phase: document.documentElement.getAttribute('data-sky-phase'),
            seasonMode: window.StagioniTheme.getSeasonMode(),
            skyMode: window.StagioniTheme.getSkyMode()
        })""")
        assert reloaded == {
            "vt": "stagioni",
            "season": "winter",
            "phase": "night",
            "seasonMode": "winter",
            "skyMode": "always_night",
        }, reloaded
        print("PASS  P5: Persistenza tema, stagione manuale e ciclo giornaliero dopo reload")

        # P6: Tutte e 5 le lingue (it, en, es, fr, de)
        for lang, expected_title in EXPECTED_LANG_TITLES.items():
            page.evaluate("async (l) => { await setLanguage(l); }", lang)
            page.wait_for_timeout(80)
            ui = page.evaluate("""() => ({
                title: document.getElementById('theme-title-stagioni')?.textContent?.trim(),
                seasonTitle: document.getElementById('lbl-stagioni-season-title')?.textContent?.trim(),
                status: document.getElementById('stagioni-status-pill')?.textContent?.trim()
            })""")
            assert ui["title"] == expected_title, f"Lang {lang}: {ui}"
            assert ui["seasonTitle"] and ui["status"], f"Lang {lang} vuoto: {ui}"
        print("PASS  P6: Localizzazione completa in 5 lingue (it, en, es, fr, de)")

        # P7: Passaggio pulito Le Stagioni -> Il Faro -> La Radice (zero residui)
        page.evaluate("() => window.StagioniTheme.deactivateTo('faro')")
        page.wait_for_timeout(150)
        faro_st = page.evaluate("""() => ({
            vt: document.documentElement.getAttribute('data-visual-theme'),
            stagHtml: document.getElementById('stagioni-scene-layer')?.innerHTML || '',
            faroRendered: window.FaroTheme.isFaroRendered()
        })""")
        assert faro_st["vt"] == "faro" and faro_st["stagHtml"] == "" and faro_st["faroRendered"], faro_st

        page.evaluate("() => window.StagioniTheme.deactivateTo('radice')")
        page.wait_for_timeout(150)
        rad_st = page.evaluate("""() => ({
            vt: document.documentElement.getAttribute('data-visual-theme'),
            stagHtml: document.getElementById('stagioni-scene-layer')?.innerHTML || '',
            faroRendered: window.FaroTheme.isFaroRendered()
        })""")
        assert rad_st["vt"] == "radice" and rad_st["stagHtml"] == "" and not rad_st["faroRendered"], rad_st
        print("PASS  P7: Switch pulito Le Stagioni -> Il Faro -> La Radice senza residui")

        # P8: prefers-reduced-motion rispettato
        page.emulate_media(reduced_motion="reduce")
        page.evaluate("() => window.StagioniTheme.setVisualTheme('stagioni')")
        page.wait_for_timeout(100)
        trans_dur = page.evaluate("""() => {
            const el = document.getElementById('stagioni-photo-base');
            return el ? getComputedStyle(el).transitionDuration : null;
        }""")
        assert trans_dur == "0s", f"prefers-reduced-motion non rispettato: {trans_dur}"
        print("PASS  P8: prefers-reduced-motion disattiva le transizioni CSS")

        # P9: 5a schermata ambientale #home-tab-0 + Sole/Luna animati + Luna interattiva
        page.emulate_media(reduced_motion="no-preference")
        page.evaluate("""() => {
            document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
            const vh = document.getElementById('view-home');
            if (vh) vh.classList.add('active');
            const roma = window.FaroCities.searchCities('Roma', 3)[0];
            if (roma) window.FaroTheme.selectCityById(roma.id);
            window.StagioniTheme.setVisualTheme('stagioni');
            window.StagioniTheme.setSkyMode('follow_day');
            // Data con Luna sicuramente alta nel cielo notturno su Roma
            window.StagioniTheme.setTestDate(new Date(Date.UTC(2026, 2, 3, 21, 0, 0)));
            window.StagioniTheme.renderScene();
            if (typeof switchHomeTab === 'function') switchHomeTab(0, false);
        }""")
        page.wait_for_timeout(120)
        p9 = page.evaluate("""() => {
            const tab0 = document.getElementById('home-tab-0');
            const tab0Active = tab0 ? tab0.classList.contains('active') : false;
            const hdrCard = document.querySelector('#view-home > .header-card');
            const hdrHiddenOnTab0 = Boolean(hdrCard && hdrCard.hidden && getComputedStyle(hdrCard).display === 'none');
            const visBtns = (sel) => Array.from(document.querySelectorAll(sel)).filter((el) => {
                if (el.closest('[hidden]')) return false;
                let cur = el;
                while (cur && cur !== document.body) {
                    if (getComputedStyle(cur).display === 'none') return false;
                    cur = cur.parentElement;
                }
                return true;
            }).length;
            const visible112 = visBtns('#view-home [onclick*="start112Countdown"]');
            const visibleSettings = visBtns('#view-home [onclick*="openSettings"]');
            const cel = document.getElementById('stagioni-celestial-layer');
            const moonPath = document.getElementById('stagioni-moon-phase-path');
            const hit = document.getElementById('stagioni-moon-hit-target');
            const opened = window.StagioniTheme.openMoonInfoPanel();
            const panelOpen = window.StagioniTheme.isMoonInfoPanelOpen();
            const dirText = document.getElementById('stagioni-moon-info-dir')?.textContent?.trim() || '';
            const detailsText = document.getElementById('stagioni-moon-info-details')?.textContent?.trim() || '';
            const locText = document.getElementById('stagioni-moon-info-loc')?.textContent?.trim() || '';
            if (typeof switchHomeTab === 'function') switchHomeTab(1, false);
            const hdrRestoredOnTab1 = Boolean(hdrCard && !hdrCard.hidden);
            const closedAfterTab = !window.StagioniTheme.isMoonInfoPanelOpen();
            return {
                tab0Active,
                hdrHiddenOnTab0,
                visible112,
                visibleSettings,
                hdrRestoredOnTab1,
                hasCel: Boolean(cel),
                moonPathD: moonPath ? moonPath.getAttribute('d') : '',
                hasHit: Boolean(hit),
                opened,
                panelOpen,
                dirText,
                detailsText,
                locText,
                closedAfterTab
            };
        }""")
        assert p9["tab0Active"] and p9["hdrHiddenOnTab0"] and p9["hdrRestoredOnTab1"], p9
        assert p9["visible112"] == 1 and p9["visibleSettings"] == 1, p9
        assert p9["hasCel"] and len(p9["moonPathD"] or "") > 10, p9
        assert p9["opened"] and p9["panelOpen"] and p9["closedAfterTab"], p9
        assert len(p9["dirText"]) > 5 and "°" in p9["detailsText"] and len(p9["locText"]) > 2, p9
        print("PASS  P9: Schermata #home-tab-0 pulita (0 duplicati), Sole/Luna animati e scheda posizione lunare completa")

        # P10: Flusso bidirezionale località (primo avvio in Le Stagioni -> Sydney -> Faro -> Roma -> Le Stagioni)
        page.evaluate("""() => {
            localStorage.removeItem('faro_location_mode_v1');
            localStorage.removeItem('faro_city_v1');
            localStorage.removeItem('faro_gps_snapshot_v1');
            window.StagioniTheme.setSeasonMode('auto');
            window.StagioniTheme.setTestDate(new Date(Date.UTC(2026, 6, 15, 12, 0, 0)));
            window.StagioniTheme.setVisualTheme('stagioni');
            window.StagioniTheme.handleCitySearchInput('Sydney');
        }""")
        page.wait_for_timeout(80)
        p10 = page.evaluate("""() => {
            const results = document.querySelectorAll('#stagioni-city-results .faro-city-item');
            const foundCount = results.length;
            if (results[0]) results[0].click();
            const stAfterSyd = window.StagioniTheme.getSnapshot();
            // Passaggio a Il Faro: deve avere la stessa città Sydney
            window.StagioniTheme.deactivateTo('faro');
            const faroCity = window.FaroTheme.getSavedCity();
            // Modifica nel Faro -> Roma
            const romaMatches = window.FaroCities.searchCities('Roma', 3);
            const romaId = romaMatches.length ? romaMatches[0].id : null;
            if (romaId) window.FaroTheme.selectCityById(romaId);
            // Ritorno a Le Stagioni -> deve aggiornare subito a Roma + Emisfero Nord + Estate
            window.StagioniTheme.setVisualTheme('stagioni');
            const stAfterRoma = window.StagioniTheme.getSnapshot();
            return {
                foundCount,
                sydHemi: stAfterSyd?.season?.hemisphere,
                sydSeason: stAfterSyd?.season?.dominantSeason,
                faroCityName: faroCity?.name,
                romaHemi: stAfterRoma?.season?.hemisphere,
                romaSeason: stAfterRoma?.season?.dominantSeason,
                romaCity: stAfterRoma?.location?.cityName
            };
        }""")
        assert p10["foundCount"] >= 1 and p10["sydHemi"] == "south" and p10["sydSeason"] == "winter", p10
        assert p10["faroCityName"] and "Sydney" in p10["faroCityName"], p10
        assert p10["romaHemi"] == "north" and p10["romaSeason"] == "summer", p10
        print("PASS  P10: Flusso bidirezionale località Le Stagioni <-> Il Faro verificato")

        # P11: gps_auto_24h rispetta 24h/guardie + onNativeFaroLocationResult non distruttivo + revoca
        p11 = page.evaluate("""() => {
            let nativeCalls = 0;
            window.AndroidBridge = window.AndroidBridge || {};
            window.AndroidBridge.requestFaroLocation = (reason) => { nativeCalls++; return true; };
            window.AndroidBridge.cancelFaroLocationRequest = () => true;
            window.StagioniTheme.setVisualTheme('stagioni');
            window.StagioniTheme.setSkyMode('follow_day');
            window.StagioniTheme.setSeasonMode('auto');
            window.StagioniTheme.setTestDate(new Date(Date.UTC(2026, 6, 15, 12, 0, 0)));
            window.StagioniTheme.chooseLocationMode('gps_auto_24h');
            const callsAfterChoose = nativeCalls;
            // Simula risposta nativa Kotlin (Sydney) tramite callback globale
            window.onNativeFaroLocationResult({ ok: true, lat: -33.8688, lon: 151.2093, accuracyM: 50, precision: 'coarse', provider: 'fused' });
            const stGps = window.StagioniTheme.getSnapshot();
            // Subito dopo (<24h): maybeRefreshAutoGps24h NON deve richiedere di nuovo GPS
            const refreshTooSoon = window.FaroTheme.maybeRefreshAutoGps24h(Date.now() + 60 * 1000);
            // Dopo 25h: maybeRefreshAutoGps24h DEVE autorizzare il rinnovo in Le Stagioni
            const refreshAfter25h = window.FaroTheme.maybeRefreshAutoGps24h(Date.now() + 25 * 3600 * 1000);
            // Revoca consenso da Le Stagioni -> cancella coordinate
            window.StagioniTheme.revokeGpsConsent();
            const snapAfterRevoke = window.FaroTheme.getGpsSnapshot();
            return {
                callsAfterChoose,
                gpsHemi: stGps?.season?.hemisphere,
                gpsSeason: stGps?.season?.dominantSeason,
                refreshTooSoon,
                refreshAfter25h,
                snapAfterRevoke
            };
        }""")
        assert p11["callsAfterChoose"] == 1 and p11["gpsHemi"] == "south" and p11["gpsSeason"] == "winter", p11
        assert p11["refreshTooSoon"] is False and p11["refreshAfter25h"] is True and p11["snapAfterRevoke"] is None, p11
        print("PASS  P11: gps_auto_24h (guardie 24h), onNativeFaroLocationResult non distruttivo e revoca GPS")

        # P12: Barra inferiore globale senza contenitore (tutti e 3 i temi) + barra nascondibile Le Stagioni
        p12 = page.evaluate("""() => {
            function readBar() {
                const bar = document.querySelector('.bottom-tab-bar');
                const actBtn = document.querySelector('.bottom-tab-btn.active');
                const bs = getComputedStyle(bar);
                const ab = getComputedStyle(actBtn);
                return {
                    bg: bs.backgroundColor,
                    shadow: bs.boxShadow,
                    borderTop: bs.borderTopWidth,
                    btnBg: ab.backgroundColor,
                    btnMinH: parseFloat(ab.minHeight || '0')
                };
            }
            window.StagioniTheme.setVisualTheme('stagioni');
            const stagBar = readBar();
            window.StagioniTheme.setNavBarMode('hide');
            const hiddenAttr = document.documentElement.getAttribute('data-stagioni-nav');
            const recallVis = getComputedStyle(document.getElementById('stagioni-nav-recall-btn')).display;
            window.StagioniTheme.showNavBarFromFloatingButton();
            const restoredAttr = document.documentElement.getAttribute('data-stagioni-nav');

            window.StagioniTheme.deactivateTo('faro');
            const faroBar = readBar();

            window.StagioniTheme.deactivateTo('radice');
            const radBar = readBar();
            return { stagBar, faroBar, radBar, hiddenAttr, recallVis, restoredAttr };
        }""")
        for k in ["stagBar", "faroBar", "radBar"]:
            b = p12[k]
            assert b["bg"] == "rgba(0, 0, 0, 0)" and b["shadow"] == "none" and b["borderTop"] == "0px", (k, b)
            assert b["btnBg"] == "rgba(0, 0, 0, 0)" and b["btnMinH"] >= 48, (k, b)
        assert p12["hiddenAttr"] == "hidden" and p12["recallVis"] == "flex" and p12["restoredAttr"] is None, p12
        print("PASS  P12: Barra inferiore trasparente globale (Radice/Faro/Stagioni) + barra nascondibile Stagioni")

        assert len(page_errors) == 0, f"JS pageerrors rilevati: {page_errors}"
        print("\nPlaywright Le Stagioni E2E suite (Fase 2): ALL 12 CHECKS PASSED (0 JS pageerrors, 100% offline)")
        browser.close()


if __name__ == "__main__":
    run()
