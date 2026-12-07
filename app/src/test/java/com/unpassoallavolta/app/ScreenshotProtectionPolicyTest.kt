package com.unpassoallavolta.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenshotProtectionPolicyTest {

    @Test
    fun defaultScreenshotProtectionIsEnabledForNewAndUpgradedInstalls() {
        assertTrue(AppLockPolicy.DEFAULT_SCREENSHOT_PROTECTION)
        assertTrue(AppLockPolicy.shouldApplyScreenshotProtection(AppLockPolicy.DEFAULT_SCREENSHOT_PROTECTION))
    }

    @Test
    fun shouldApplyScreenshotProtectionMatchesExplicitUserChoice() {
        assertTrue(AppLockPolicy.shouldApplyScreenshotProtection(true))
        assertFalse(AppLockPolicy.shouldApplyScreenshotProtection(false))
    }

    @Test
    fun appLockPolicyPinAndScreenOffDecisionsRemainIndependent() {
        val pinConfig = AppLockConfig(pinConfigured = true, timeoutSeconds = 60L, lockOnScreenOff = true)
        val decision = AppLockPolicy.evaluateResumeLock(
            config = pinConfig,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 1_000L,
            nowElapsedMs = 70_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(decision.shouldLock)
        assertTrue(AppLockPolicy.shouldLockImmediatelyOnScreenOff(pinConfig))
    }
}
