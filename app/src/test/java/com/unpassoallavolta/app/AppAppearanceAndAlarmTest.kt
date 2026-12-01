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

    @Test
    fun morningAlarmPolicy_handlesAndroid14FullScreenIntentAndLegacyFallback() {
        // Pre-Android 14 (API 26..33): Full-Screen Intent is granted by manifest permission
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 26, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 29, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 33, systemCanUseFullScreenIntent = false))

        // Android 14+ (API 34+): follows system canUseFullScreenIntent() result
        assertFalse(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 34, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 34, systemCanUseFullScreenIntent = true))
        assertFalse(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 35, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 35, systemCanUseFullScreenIntent = true))
    }

    @Test
    fun morningAlarmPolicy_showsPermissionBannerOnlyWhenAlarmEnabledAndDeniedOnApi34Plus() {
        // Hidden before Android 14
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(33, alarmEnabled = true, systemCanUseFullScreenIntent = false))
        // Hidden when alarm is disabled
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = false, systemCanUseFullScreenIntent = false))
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = false, systemCanUseFullScreenIntent = false))
        // Hidden when already granted
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = true, systemCanUseFullScreenIntent = true))
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = true, systemCanUseFullScreenIntent = true))
        // Shown only on Android 14+ when alarm is active and permission is missing
        assertTrue(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = true, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = true, systemCanUseFullScreenIntent = false))
    }

    @Test
    fun morningAlarmPolicy_holdsTemporaryWakeLockOnlyWhenFullScreenIntentGrantedAndWithinBounds() {
        assertTrue(MorningAlarmPolicy.shouldHoldTransitionWakeLock(fullScreenGranted = true))
        assertFalse(MorningAlarmPolicy.shouldHoldTransitionWakeLock(fullScreenGranted = false))
        assertTrue(
            "Transition WakeLock timeout must be short and bounded",
            AlarmWakeLock.MAX_TIMEOUT_MILLIS in 1_000L..15_000L
        )
        assertEquals("un_passo_morning_alarm_v2", NotificationHelper.CHANNEL_ALARM)
    }
}
