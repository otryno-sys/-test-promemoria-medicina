package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppAppearanceAndAlarmTest {

    @Test
    fun appearanceMode_resolvesAutomaticLightAndDarkCorrectly() {
        // Automatic follows Android system theme
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.AUTO, systemNightModeActive = false))
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.AUTO, systemNightModeActive = true))

        // Manual Light ignores system night mode
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.LIGHT, systemNightModeActive = false))
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.LIGHT, systemNightModeActive = true))

        // Manual Dark ignores system light mode
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.DARK, systemNightModeActive = false))
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.DARK, systemNightModeActive = true))
    }

    @Test
    fun appearanceMode_parsesWireValuesSafelyWithAutoFallback() {
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire("auto"))
        assertEquals(AppearanceMode.LIGHT, AppearanceMode.fromWire("light"))
        assertEquals(AppearanceMode.DARK, AppearanceMode.fromWire("dark"))
        assertEquals(AppearanceMode.DARK, AppearanceMode.fromWire(" DARK "))
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire(null))
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire("unknown"))
    }

    @Test
    fun morningPhraseRotation_cyclesThroughPhrasesAndHandlesEmptyPool() {
        val phrases = listOf("Frase 1", "Frase 2", "Frase 3")
        val (p0, i0) = AlarmScheduler.selectNextMorningPhrase(phrases, -1)
        assertEquals("Frase 1", p0)
        assertEquals(0, i0)

        val (p1, i1) = AlarmScheduler.selectNextMorningPhrase(phrases, i0)
        assertEquals("Frase 2", p1)
        assertEquals(1, i1)

        val (p2, i2) = AlarmScheduler.selectNextMorningPhrase(phrases, i1)
        assertEquals("Frase 3", p2)
        assertEquals(2, i2)

        // Wrap around
        val (p3, i3) = AlarmScheduler.selectNextMorningPhrase(phrases, i2)
        assertEquals("Frase 1", p3)
        assertEquals(0, i3)

        // Empty pool falls back safely to non-blank phrase
        val (fallback, fbIdx) = AlarmScheduler.selectNextMorningPhrase(emptyList(), 2)
        assertTrue(fallback.isNotBlank())
        assertEquals(0, fbIdx)
    }
}
