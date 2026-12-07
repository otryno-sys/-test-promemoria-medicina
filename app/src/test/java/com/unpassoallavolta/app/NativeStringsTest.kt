package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class NativeStringsTest {

    @Test
    fun resolveEffectiveLanguage_autoDetectsFiveSupportedLanguagesAndFallsBackToItalian() {
        assertEquals("it", NativeStrings.resolveEffectiveLanguage("auto", Locale.ITALY))
        assertEquals("en", NativeStrings.resolveEffectiveLanguage("auto", Locale.US))
        assertEquals("en", NativeStrings.resolveEffectiveLanguage("auto", Locale.UK))
        assertEquals("es", NativeStrings.resolveEffectiveLanguage("auto", Locale("es", "MX")))
        assertEquals("fr", NativeStrings.resolveEffectiveLanguage("auto", Locale.CANADA_FRENCH))
        assertEquals("de", NativeStrings.resolveEffectiveLanguage("auto", Locale("de", "AT")))

        // Unsupported device languages fall back deterministically to Italian
        assertEquals("it", NativeStrings.resolveEffectiveLanguage("auto", Locale("pt", "BR")))
        assertEquals("it", NativeStrings.resolveEffectiveLanguage("auto", Locale.JAPAN))
        assertEquals("it", NativeStrings.resolveEffectiveLanguage(null, Locale("zh", "CN")))
    }

    @Test
    fun resolveEffectiveLanguage_manualPreferenceAlwaysOverridesDeviceLocale() {
        assertEquals("de", NativeStrings.resolveEffectiveLanguage("de", Locale.ITALY))
        assertEquals("fr", NativeStrings.resolveEffectiveLanguage("fr", Locale.US))
        assertEquals("es", NativeStrings.resolveEffectiveLanguage("es", Locale.GERMANY))
        assertEquals("it", NativeStrings.resolveEffectiveLanguage("it", Locale.FRANCE))
        assertEquals("en", NativeStrings.resolveEffectiveLanguage("en", Locale("es", "ES")))

        // Regional or uppercase preference normalizes safely
        assertEquals("fr", NativeStrings.resolveEffectiveLanguage("FR-CA", Locale.ITALY))
        // Unknown preference falls back to auto detection
        assertEquals("es", NativeStrings.resolveEffectiveLanguage("xx", Locale("es", "ES")))
    }

    @Test
    fun allFiveLanguages_provideNonBlankDistinctTranslationsForCoreStrings() {
        val langs = listOf("it", "en", "es", "fr", "de")
        for (lang in langs) {
            val phrases = NativeStrings.fallbackMorningPhrases(lang)
            assertEquals("Expected 8 fallback morning phrases for $lang", 8, phrases.size)
            assertTrue(phrases.all { it.isNotBlank() })

            assertTrue(NativeStrings.alarmChannelName(lang).isNotBlank())
            assertTrue(NativeStrings.moodChannelName(lang).isNotBlank())
            assertTrue(NativeStrings.medicineChannelName(lang).isNotBlank())
            assertTrue(NativeStrings.morningGreeting(lang, "Alex").contains("Alex"))
            assertTrue(NativeStrings.turnOffAlarm(lang).isNotBlank())
            assertTrue(NativeStrings.moodMorningTitle(lang).isNotBlank())
            assertTrue(NativeStrings.moodAfternoonTitle(lang).isNotBlank())
            assertTrue(NativeStrings.moodEveningTitle(lang).isNotBlank())
            assertTrue(NativeStrings.medicineReminderTitle(lang).isNotBlank())
            assertTrue(NativeStrings.medicineDoseBodyV2(lang, "Vitamina D").contains("Vitamina D"))
            assertTrue(NativeStrings.actionTaken(lang).isNotBlank())
            assertTrue(NativeStrings.actionNotTaken(lang).isNotBlank())
            assertTrue(NativeStrings.biometricTitle(lang, true).isNotBlank())
            assertTrue(NativeStrings.biometricTitle(lang, false).isNotBlank())
            assertTrue(NativeStrings.biometricUsePin(lang).isNotBlank())
            assertTrue(NativeStrings.billingThankYou(lang).isNotBlank())
            assertTrue(NativeStrings.selectFile(lang).isNotBlank())
            assertTrue(NativeStrings.shareTitle(lang).isNotBlank())
        }

        // Non-Italian languages must not silently return Italian strings for key UI labels
        for (lang in listOf("en", "es", "fr", "de")) {
            assertNotEquals(NativeStrings.turnOffAlarm("it"), NativeStrings.turnOffAlarm(lang))
            assertNotEquals(NativeStrings.alarmChannelName("it"), NativeStrings.alarmChannelName(lang))
            assertNotEquals(NativeStrings.actionTaken("it"), NativeStrings.actionTaken(lang))
        }
    }

    @Test
    fun localeForLang_returnsMatchingLocaleForAllFiveLanguages() {
        assertEquals("it", NativeStrings.localeForLang("it").language)
        assertEquals("en", NativeStrings.localeForLang("en").language)
        assertEquals("es", NativeStrings.localeForLang("es").language)
        assertEquals("fr", NativeStrings.localeForLang("fr").language)
        assertEquals("de", NativeStrings.localeForLang("de").language)
        assertEquals("it", NativeStrings.localeForLang("unknown").language)
    }
}
