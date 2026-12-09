package com.unpassoallavolta.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * Isolated SharedPreferences store for «I miei promemoria» (non-medical).
 * Tracks per-occurrence completion to prevent duplicate notifications for already-completed occurrences.
 */
object DailyReminderStore {

    const val PREFS_NAME = "un_passo_daily_reminders_v1"
    private const val KEY_CONFIG_JSON = "config_json"
    private const val KEY_PENDING_DONE_JSON = "pending_done_json"
    private const val KEY_DONE_TODAY_DATE = "done_today_date"
    private const val KEY_DONE_TODAY_KEYS = "done_today_keys_json"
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
     * Records a lightweight ephemeral notification "Done" tap for a specific occurrence (itemId + timeHHMM)
     * so the WebView can check off ONLY that occurrence and show «Hai ricordato tutto! Ottimo lavoro».
     */
    fun appendPendingDone(context: Context, itemId: String, timeHHMM: String, dateKey: String) {
        val occKey = DailyReminderEngine.occurrenceKey(itemId, timeHHMM)
        markDoneOnDate(context, occKey, dateKey)
        val p = prefs(context)
        val raw = p.getString(KEY_PENDING_DONE_JSON, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (o.optString("occKey") == occKey && o.optString("dateKey") == dateKey) return
        }
        val entry = JSONObject()
        entry.put("id", itemId)
        entry.put("time", timeHHMM)
        entry.put("occKey", occKey)
        entry.put("dateKey", dateKey)
        arr.put(entry)
        p.edit().putString(KEY_PENDING_DONE_JSON, arr.toString()).commit()
    }

    fun markDoneOnDate(context: Context, occKey: String, dateKey: String) {
        val p = prefs(context)
        val savedDate = p.getString(KEY_DONE_TODAY_DATE, "") ?: ""
        val keys = mutableSetOf<String>()
        if (savedDate == dateKey) {
            val raw = p.getString(KEY_DONE_TODAY_KEYS, "[]") ?: "[]"
            val arr = try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
            for (i in 0 until arr.length()) {
                val s = arr.optString(i, "")
                if (s.isNotBlank()) keys.add(s)
            }
        }
        keys.add(occKey)
        val out = JSONArray()
        keys.forEach { out.put(it) }
        p.edit()
            .putString(KEY_DONE_TODAY_DATE, dateKey)
            .putString(KEY_DONE_TODAY_KEYS, out.toString())
            .commit()
    }

    fun unmarkDoneOnDate(context: Context, occKey: String, dateKey: String) {
        val p = prefs(context)
        val savedDate = p.getString(KEY_DONE_TODAY_DATE, "") ?: ""
        if (savedDate != dateKey) return
        val raw = p.getString(KEY_DONE_TODAY_KEYS, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
        val out = JSONArray()
        for (i in 0 until arr.length()) {
            val s = arr.optString(i, "")
            if (s.isNotBlank() && s != occKey) out.put(s)
        }
        p.edit().putString(KEY_DONE_TODAY_KEYS, out.toString()).apply()
    }

    fun isDoneOnDate(context: Context, occKey: String, dateKey: String): Boolean {
        val p = prefs(context)
        val savedDate = p.getString(KEY_DONE_TODAY_DATE, "") ?: ""
        if (savedDate != dateKey) return false
        val raw = p.getString(KEY_DONE_TODAY_KEYS, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
        for (i in 0 until arr.length()) {
            if (arr.optString(i, "") == occKey) return true
        }
        return false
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
