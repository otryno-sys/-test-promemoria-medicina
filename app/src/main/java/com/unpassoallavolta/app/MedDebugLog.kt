package com.unpassoallavolta.app

import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import org.json.JSONArray
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Temporary diagnostic logger for medicine reminders (TAG = UPAV_MED_DEBUG).
 *
 * - Completely inert (neither Logcat nor buffer) in Release builds (FLAG_DEBUGGABLE == 0).
 * - Writes strictly sanitized structural events: never logs medicine names, notes, personal/health
 *   data, raw JSON, custom ringtone titles/URIs, yes/no adherence outcomes, or raw exception messages.
 * - Keeps an in-app 80-line persistent ring buffer exclusively in Debug builds so logs survive
 *   process restarts between scheduling and AlarmReceiver execution and can be copied without a PC.
 * - Safe in pure JVM unit tests where android.util.Log is not mocked.
 */
object MedDebugLog {
    const val TAG = "UPAV_MED_DEBUG"
    const val MAX_LINES = 80

    private const val PREFS_NAME = "un_passo_med_debug_log_v1"
    private const val KEY_LINES_JSON = "lines_json"
    private const val APP_PACKAGE_PREFIX = "com.unpassoallavolta.app."
    private val lock = Any()

    fun isDebuggableFlags(appFlags: Int): Boolean =
        (appFlags and ApplicationInfo.FLAG_DEBUGGABLE) != 0

    fun isDebugBuild(context: Context): Boolean {
        return try {
            isDebuggableFlags(context.applicationContext.applicationInfo.flags)
        } catch (_: Throwable) {
            false
        }
    }

    fun d(context: Context?, message: String) {
        if (context == null || !isDebugBuild(context)) return
        writeLogcat(Log.DEBUG, message)
        appendToBufferLocked(context, "D", message)
    }

    fun w(context: Context?, message: String, tr: Throwable? = null) {
        if (context == null || !isDebugBuild(context)) return
        val full = "$message${formatSafeThrowable(tr)}"
        writeLogcat(Log.WARN, full)
        appendToBufferLocked(context, "W", full)
    }

    fun e(context: Context?, message: String, tr: Throwable? = null) {
        if (context == null || !isDebugBuild(context)) return
        val full = "$message${formatSafeThrowable(tr)}"
        writeLogcat(Log.ERROR, full)
        appendToBufferLocked(context, "E", full)
    }

    fun readBufferedLog(context: Context): String {
        if (!isDebugBuild(context)) return ""
        synchronized(lock) {
            val lines = loadLinesLocked(context)
            return lines.joinToString("\n")
        }
    }

    fun clearBufferedLog(context: Context) {
        if (!isDebugBuild(context)) return
        synchronized(lock) {
            try {
                context.applicationContext
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .remove(KEY_LINES_JSON)
                    .commit()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Pure JVM-testable ring-buffer trimmer capped strictly at [maxLines] (default 80).
     */
    fun appendBounded(existing: List<String>, newLine: String, maxLines: Int = MAX_LINES): List<String> {
        val cap = maxLines.coerceAtLeast(1)
        val combined = ArrayList<String>(existing.size + 1)
        combined.addAll(existing)
        combined.add(newLine)
        return if (combined.size > cap) {
            combined.subList(combined.size - cap, combined.size).toList()
        } else {
            combined
        }
    }

    /**
     * Formats an exception using ONLY its class simple name and first internal app stack frame,
     * intentionally omitting [Throwable.message] so raw JSON fragments or sensitive values can
     * never leak into logs.
     */
    fun formatSafeThrowable(tr: Throwable?): String {
        if (tr == null) return ""
        val cls = tr.javaClass.simpleName.ifBlank { "Throwable" }
        val appFrame = try {
            tr.stackTrace.firstOrNull { it.className.startsWith(APP_PACKAGE_PREFIX) }
        } catch (_: Throwable) {
            null
        }
        val origin = if (appFrame != null) {
            val shortClass = appFrame.className.substringAfterLast('.')
            "@$shortClass.${appFrame.methodName}:${appFrame.lineNumber}"
        } else {
            ""
        }
        return " | ex=$cls$origin"
    }

    /**
     * Produces a privacy-safe summary of [MedicineScheduleConfig] without personal/health data
     * or custom ringtone titles/URIs.
     */
    fun sanitizeConfigSummary(config: MedicineScheduleConfig): String {
        return "enabled=${config.enabled} remindersEnabled=${config.remindersEnabled} " +
            "active=${config.isActiveForNotifications()} mode=${config.mode.wireValue} " +
            "reminderTime=${config.reminderTime} dosesPerDay=${config.dosesPerDay} " +
            "doseTimes=${config.doseTimes} weekdays=${config.weekdays} " +
            "anchorDate=${config.anchorDate} sound=${config.soundEnabled} " +
            "vib=${config.vibrationEnabled} hasCustomRingtone=${config.ringtoneUri.isNotBlank()}"
    }

    /**
     * Produces a privacy-safe summary of today's dose states using only answered/unanswered
     * (never exposing yes/no adherence outcomes).
     */
    fun sanitizeStatesSummary(parsed: Pair<String, Map<Int, MedicineDoseStatus>>?): String {
        if (parsed == null) return "null"
        val (dateKey, map) = parsed
        val formatted = map.entries.sortedBy { it.key }.joinToString(",") { (idx, status) ->
            val stateLabel = if (status == MedicineDoseStatus.NONE) "unanswered" else "answered"
            "$idx=$stateLabel"
        }
        return "dateKey=$dateKey states={$formatted}"
    }

    /**
     * Produces a strictly privacy-safe summary of [MedicineTherapiesConfig] (v2).
     * NEVER logs medicine names, notes, ringtone URIs/titles, or personal health data.
     */
    fun sanitizeTherapiesSummaryV2(config: MedicineTherapiesConfig): String {
        val medsPart = config.medicines.joinToString(";") { med ->
            "${med.id}[slot=${med.slotIndex},st=${med.status.wireValue},rem=${med.remindersEnabled}," +
                "rec=${med.recurrence.wireValue},wk=${med.weekdays},times=${med.doseTimes}]"
        }
        return "v2 enabled=${config.enabled} active=${config.activeMedicines().size}/${config.medicines.size} " +
            "sound=${config.audio.soundEnabled} vib=${config.audio.vibrationEnabled} " +
            "hasCustomRingtone=${config.audio.ringtoneUri.isNotBlank()} meds=[$medsPart]"
    }

    /**
     * Produces a strictly privacy-safe summary of v2 today's dose states using only
     * medId, doseIndex, and answered/unanswered (never medicine names or yes/no values).
     */
    fun sanitizeStatesSummaryV2(
        parsed: Pair<String, Map<String, Map<Int, MedicineDoseStatus>>>?
    ): String {
        if (parsed == null) return "null"
        val (dateKey, byMed) = parsed
        val formatted = byMed.entries.sortedBy { it.key }.joinToString(";") { (medId, doses) ->
            val dStr = doses.entries.sortedBy { it.key }.joinToString(",") { (idx, status) ->
                val stateLabel = if (status == MedicineDoseStatus.NONE) "unanswered" else "answered"
                "$idx=$stateLabel"
            }
            "$medId={$dStr}"
        }
        return "dateKey=$dateKey statesV2=[$formatted]"
    }

    private fun writeLogcat(priority: Int, safeMessage: String) {
        try {
            when (priority) {
                Log.ERROR -> Log.e(TAG, safeMessage)
                Log.WARN -> Log.w(TAG, safeMessage)
                else -> Log.d(TAG, safeMessage)
            }
        } catch (_: Throwable) {
            // Safe no-op in local JVM unit tests where android.util.Log is unmocked
        }
    }

    private fun appendToBufferLocked(context: Context, level: String, safeMessage: String) {
        val ts = try {
            SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(Date())
        } catch (_: Throwable) {
            "00:00:00.000"
        }
        val line = "$ts [$level] $safeMessage"
        synchronized(lock) {
            try {
                val updated = appendBounded(loadLinesLocked(context), line, MAX_LINES)
                val arr = JSONArray()
                updated.forEach { arr.put(it) }
                context.applicationContext
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_LINES_JSON, arr.toString())
                    .commit()
            } catch (_: Throwable) {
            }
        }
    }

    private fun loadLinesLocked(context: Context): List<String> {
        return try {
            val raw = context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_LINES_JSON, null) ?: return emptyList()
            val arr = JSONArray(raw)
            val out = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                out.add(arr.optString(i, ""))
            }
            out
        } catch (_: Throwable) {
            emptyList()
        }
    }
}
