package com.unpassoallavolta.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * Isolated SharedPreferences store for «I miei promemoria» (non-medical).
 * Completely separate from legacy medicine preferences (which are cleaned up on startup).
 */
object DailyReminderStore {

    const val PREFS_NAME = "un_passo_daily_reminders_v1"
    private const val KEY_CONFIG_JSON = "config_json"
    private const val KEY_PENDING_DONE_JSON = "pending_done_json"
    private const val KEY_LEGACY_CLEANUP_DONE = "legacy_medicine_cleanup_done_v1"

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun saveConfig(context: Context, config: DailyReminderConfig) {
        prefs(context).edit()
            .putString(KEY_CONFIG_JSON, DailyReminderEngine.toJson(config))
            .apply()
    }

    fun loadConfig(context: Context): DailyReminderConfig {
        val raw = prefs(context).getString(KEY_CONFIG_JSON, null)
        return DailyReminderEngine.parseConfig(raw)
    }

    /**
     * Records a lightweight ephemeral notification "Done" tap so the WebView
     * can check off the reminder and show «Hai ricordato tutto! Ottimo lavoro».
     */
    fun appendPendingDone(context: Context, itemId: String, dateKey: String) {
        val p = prefs(context)
        val raw = p.getString(KEY_PENDING_DONE_JSON, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
        // Deduplicate (itemId, dateKey)
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (o.optString("id") == itemId && o.optString("dateKey") == dateKey) return
        }
        val entry = JSONObject()
        entry.put("id", itemId)
        entry.put("dateKey", dateKey)
        arr.put(entry)
        p.edit().putString(KEY_PENDING_DONE_JSON, arr.toString()).commit()
    }

    fun getPendingDoneJson(context: Context): String {
        return prefs(context).getString(KEY_PENDING_DONE_JSON, "[]") ?: "[]"
    }

    fun clearPendingDone(context: Context) {
        prefs(context).edit().putString(KEY_PENDING_DONE_JSON, "[]").apply()
    }

    fun isLegacyCleanupDone(context: Context): Boolean =
        prefs(context).getBoolean(KEY_LEGACY_CLEANUP_DONE, false)

    fun markLegacyCleanupDone(context: Context) {
        prefs(context).edit().putBoolean(KEY_LEGACY_CLEANUP_DONE, true).apply()
    }
}
