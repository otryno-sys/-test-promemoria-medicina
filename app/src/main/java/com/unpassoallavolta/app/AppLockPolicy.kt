package com.unpassoallavolta.app

import android.content.Context

enum class AppLockReason(val wireValue: String) {
    NONE("none"),
    COLD_START("cold_start"),
    ALARM_TRIGGERED("alarm_triggered"),
    LOCK_PENDING("lock_pending"),
    SCREEN_OFF("screen_off"),
    IMMEDIATE_RETURN("immediate_return"),
    INACTIVITY_TIMEOUT("inactivity_timeout")
}

data class AppLockConfig(
    val pinConfigured: Boolean = false,
    val timeoutSeconds: Long = AppLockPolicy.DEFAULT_TIMEOUT_SECONDS,
    val lockOnScreenOff: Boolean = true
)

data class AppLockDecision(
    val shouldLock: Boolean,
    val reason: AppLockReason
)

/**
 * Pure, JVM-testable native auto-lock policy plus SharedPreferences persistence.
 *
 * Security invariants:
 * - Uses monotonic elapsed time (`SystemClock.elapsedRealtime()`) rather than wall-clock time so
 *   clock/timezone changes cannot bypass inactivity lock.
 * - Screen-off / keyguard-lock events immediately invalidate any transient internal Activity grace
 *   window (ringtone picker, file chooser, share sheet, permission dialog, billing flow).
 * - Morning alarm triggers always force re-authentication regardless of timeout or transient state.
 * - Once a lock is required (`lockPending`), it stays sticky until JS confirms authentication.
 */
object AppLockPolicy {
    private const val PREFS_NAME = "un_passo_native_prefs"
    private const val KEY_PIN_CONFIGURED = "app_lock_pin_configured_v1"
    private const val KEY_TIMEOUT_SECONDS = "app_lock_timeout_seconds_v1"
    private const val KEY_LOCK_ON_SCREEN_OFF = "app_lock_on_screen_off_v1"
    private const val KEY_SCREENSHOT_PROTECTION = "screenshot_protection_enabled_v1"

    const val DEFAULT_TIMEOUT_SECONDS = 60L
    const val DEFAULT_TRANSIENT_GRACE_MS = 90_000L
    const val CALLBACK_TRANSIENT_GRACE_MS = 300_000L
    const val DEFAULT_SCREENSHOT_PROTECTION = true

    val ALLOWED_TIMEOUT_SECONDS = setOf(0L, 30L, 60L, 300L, 900L)

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun sanitizeTimeoutSeconds(rawSeconds: Long): Long {
        return if (ALLOWED_TIMEOUT_SECONDS.contains(rawSeconds)) {
            rawSeconds
        } else {
            DEFAULT_TIMEOUT_SECONDS
        }
    }

    fun saveConfig(
        context: Context,
        pinConfigured: Boolean,
        timeoutSeconds: Long,
        lockOnScreenOff: Boolean
    ) {
        prefs(context).edit()
            .putBoolean(KEY_PIN_CONFIGURED, pinConfigured)
            .putLong(KEY_TIMEOUT_SECONDS, sanitizeTimeoutSeconds(timeoutSeconds))
            .putBoolean(KEY_LOCK_ON_SCREEN_OFF, lockOnScreenOff)
            .apply()
    }

    fun savePinConfigured(context: Context, pinConfigured: Boolean) {
        prefs(context).edit()
            .putBoolean(KEY_PIN_CONFIGURED, pinConfigured)
            .apply()
    }

    fun loadConfig(context: Context): AppLockConfig {
        val p = prefs(context)
        return AppLockConfig(
            pinConfigured = p.getBoolean(KEY_PIN_CONFIGURED, false),
            timeoutSeconds = sanitizeTimeoutSeconds(p.getLong(KEY_TIMEOUT_SECONDS, DEFAULT_TIMEOUT_SECONDS)),
            lockOnScreenOff = p.getBoolean(KEY_LOCK_ON_SCREEN_OFF, true)
        )
    }

    fun isPinConfigured(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_PIN_CONFIGURED, false)
    }

    fun isScreenshotProtectionEnabled(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_SCREENSHOT_PROTECTION, DEFAULT_SCREENSHOT_PROTECTION)
    }

    fun saveScreenshotProtectionEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit()
            .putBoolean(KEY_SCREENSHOT_PROTECTION, enabled)
            .apply()
    }

    fun shouldApplyScreenshotProtection(enabled: Boolean): Boolean {
        return enabled
    }

    /**
     * Determines whether `MainActivity` should immediately raise the opaque native privacy curtain
     * when leaving foreground (`onStop` / screen-off), preventing any frame flash on return.
     */
    fun shouldShieldOnBackground(
        config: AppLockConfig,
        screenOffOrLocked: Boolean,
        transientFlowActive: Boolean
    ): Boolean {
        if (!config.pinConfigured) return false
        if (screenOffOrLocked) return true
        if (transientFlowActive) return false
        return true
    }

    /**
     * Determines whether a screen-off event immediately invalidates the active unlocked session.
     */
    fun shouldLockImmediatelyOnScreenOff(config: AppLockConfig): Boolean {
        if (!config.pinConfigured) return false
        return config.lockOnScreenOff || config.timeoutSeconds <= 0L
    }

    /**
     * Pure lifecycle resume evaluator (JVM unit-testable).
     */
    fun evaluateResumeLock(
        config: AppLockConfig,
        sessionUnlocked: Boolean,
        lockPending: Boolean,
        alarmLockRequired: Boolean,
        backgroundSinceElapsedMs: Long?,
        nowElapsedMs: Long,
        screenTurnedOffDuringBackground: Boolean,
        transientFlowActive: Boolean,
        transientFlowStartedAtElapsedMs: Long?,
        transientFlowHasCallback: Boolean,
        maxTransientGraceMs: Long = DEFAULT_TRANSIENT_GRACE_MS
    ): AppLockDecision {
        if (!config.pinConfigured) {
            return AppLockDecision(false, AppLockReason.NONE)
        }
        if (alarmLockRequired) {
            return AppLockDecision(true, AppLockReason.ALARM_TRIGGERED)
        }
        if (lockPending) {
            return AppLockDecision(true, AppLockReason.LOCK_PENDING)
        }
        if (!sessionUnlocked) {
            return AppLockDecision(true, AppLockReason.COLD_START)
        }

        // Screen off / keyguard lock ALWAYS invalidates any transient picker grace
        if (screenTurnedOffDuringBackground) {
            if (config.lockOnScreenOff || config.timeoutSeconds <= 0L) {
                return AppLockDecision(true, AppLockReason.SCREEN_OFF)
            }
            if (backgroundSinceElapsedMs != null) {
                val elapsedMs = (nowElapsedMs - backgroundSinceElapsedMs).coerceAtLeast(0L)
                if (elapsedMs >= config.timeoutSeconds * 1000L) {
                    return AppLockDecision(true, AppLockReason.INACTIVITY_TIMEOUT)
                }
            }
            return AppLockDecision(false, AppLockReason.NONE)
        }

        // Transient internal Activity/dialog with screen staying ON -> avoid spurious lock loops
        if (transientFlowActive) {
            val graceLimit = if (transientFlowHasCallback) CALLBACK_TRANSIENT_GRACE_MS else maxTransientGraceMs
            val transientElapsed = if (transientFlowStartedAtElapsedMs != null) {
                (nowElapsedMs - transientFlowStartedAtElapsedMs).coerceAtLeast(0L)
            } else {
                0L
            }
            if (transientElapsed <= graceLimit) {
                return AppLockDecision(false, AppLockReason.NONE)
            }
        }

        // Normal background return
        if (backgroundSinceElapsedMs != null) {
            if (config.timeoutSeconds <= 0L) {
                return AppLockDecision(true, AppLockReason.IMMEDIATE_RETURN)
            }
            val elapsedMs = (nowElapsedMs - backgroundSinceElapsedMs).coerceAtLeast(0L)
            if (elapsedMs >= config.timeoutSeconds * 1000L) {
                return AppLockDecision(true, AppLockReason.INACTIVITY_TIMEOUT)
            }
        }

        return AppLockDecision(false, AppLockReason.NONE)
    }
}
