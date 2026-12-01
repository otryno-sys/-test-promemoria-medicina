package com.unpassoallavolta.app

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import androidx.core.view.WindowInsetsControllerCompat

enum class AppearanceMode(val wireValue: String) {
    AUTO("auto"),
    LIGHT("light"),
    DARK("dark");

    companion object {
        fun fromWire(value: String?): AppearanceMode {
            return entries.firstOrNull { it.wireValue == value?.lowercase()?.trim() } ?: AUTO
        }
    }
}

object AppAppearanceHelper {
    private const val PREFS_NAME = "un_passo_native_prefs"
    private const val KEY_APPEARANCE_MODE = "appearance_mode_v1"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /**
     * Pure theme resolution logic (JVM unit-testable):
     * - LIGHT -> false
     * - DARK -> true
     * - AUTO -> follows system night mode
     */
    fun resolveIsDarkTheme(mode: AppearanceMode, systemNightModeActive: Boolean): Boolean {
        return when (mode) {
            AppearanceMode.LIGHT -> false
            AppearanceMode.DARK -> true
            AppearanceMode.AUTO -> systemNightModeActive
        }
    }

    fun isSystemNightMode(context: Context): Boolean {
        val uiMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    fun saveAppearanceMode(context: Context, mode: AppearanceMode) {
        prefs(context).edit().putString(KEY_APPEARANCE_MODE, mode.wireValue).apply()
    }

    fun loadAppearanceMode(context: Context): AppearanceMode {
        val raw = prefs(context).getString(KEY_APPEARANCE_MODE, AppearanceMode.AUTO.wireValue)
        return AppearanceMode.fromWire(raw)
    }

    fun resolveCurrentIsDark(context: Context): Boolean {
        return resolveIsDarkTheme(loadAppearanceMode(context), isSystemNightMode(context))
    }

    @Suppress("DEPRECATION")
    fun applySystemBars(activity: Activity, colorInt: Int, isDark: Boolean) {
        try {
            val window = activity.window
            window.statusBarColor = colorInt
            window.navigationBarColor = colorInt
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        } catch (_: Exception) {
        }
    }
}
