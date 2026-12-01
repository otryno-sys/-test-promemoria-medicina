package com.unpassoallavolta.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import java.util.Calendar

object AlarmScheduler {
    private const val PREFS_NAME = "un_passo_native_prefs"
    private const val KEY_ALARM_ENABLED = "alarm_enabled"
    private const val KEY_ALARM_HOUR = "alarm_hour"
    private const val KEY_ALARM_MINUTE = "alarm_minute"
    private const val KEY_USER_NAME = "user_name"
    private const val KEY_MOOD_ENABLED = "mood_enabled"
    private const val KEY_MORNING_LANG = "morning_lang"
    private const val KEY_MORNING_PHRASES_JSON = "morning_phrases_json"
    private const val KEY_MORNING_PHRASE_IDX = "morning_phrase_idx"
    private const val KEY_MORNING_LAST_PHRASE = "morning_last_phrase"
    private const val KEY_ALARM_REQUIRES_REAUTH = "alarm_requires_reauth"

    private const val REQ_MORNING_ALARM = 1100
    private const val REQ_MOOD_MORNING = 2101
    private const val REQ_MOOD_AFTERNOON = 2102
    private const val REQ_MOOD_EVENING = 2103

    private val FALLBACK_MORNING_PHRASES_IT = listOf(
        "Buongiorno! Oggi è una pagina nuova: scrivila con calma.",
        "Un nuovo giorno ti aspetta. Parti con un respiro profondo.",
        "Non serve correre: basta fare il primo piccolo passo.",
        "Il sole è sorto anche per te. Buona giornata!",
        "Fai una cosa alla volta: la giornata si costruisce così.",
        "Che oggi porti anche solo un piccolo momento di serenità.",
        "Oggi concediti di andare al tuo ritmo.",
        "Che sia una giornata gentile con te. Buongiorno!"
    )

    private val FALLBACK_MORNING_PHRASES_EN = listOf(
        "Good morning! Today is a new page: write it calmly.",
        "A new day is waiting. Start with a deep breath.",
        "No need to rush: just take the first small step.",
        "The sun rose for you too. Have a good day!",
        "One thing at a time: that's how a day is built.",
        "May today bring at least one small moment of peace.",
        "Today, allow yourself to go at your own pace.",
        "May it be a day that is gentle with you. Good morning!"
    )

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun saveAndScheduleMorningAlarm(context: Context, hour: Int, minute: Int, userName: String) {
        prefs(context).edit()
            .putBoolean(KEY_ALARM_ENABLED, true)
            .putInt(KEY_ALARM_HOUR, hour)
            .putInt(KEY_ALARM_MINUTE, minute)
            .putString(KEY_USER_NAME, userName)
            .apply()
        scheduleMorningAlarmInternal(context, hour, minute)
    }

    fun cancelMorningAlarm(context: Context) {
        prefs(context).edit().putBoolean(KEY_ALARM_ENABLED, false).apply()
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MORNING_ALARM
        }
        val pi = PendingIntent.getBroadcast(
            context,
            REQ_MORNING_ALARM,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)
        AlarmSoundPlayer.stop()
        NotificationHelper.cancelMorningAlarmNotification(context)
    }

    fun getSavedUserName(context: Context): String {
        return prefs(context).getString(KEY_USER_NAME, "") ?: ""
    }

    fun getSavedLanguage(context: Context): String {
        val raw = prefs(context).getString(KEY_MORNING_LANG, "it") ?: "it"
        return if (raw == "en") "en" else "it"
    }

    fun saveMorningPhrasesMeta(context: Context, lang: String, phrasesJson: String) {
        val cleanLang = if (lang == "en") "en" else "it"
        prefs(context).edit()
            .putString(KEY_MORNING_LANG, cleanLang)
            .putString(KEY_MORNING_PHRASES_JSON, phrasesJson)
            .apply()
    }

    /**
     * Pure deterministic phrase rotation helper (JVM unit-testable).
     */
    fun selectNextMorningPhrase(phrases: List<String>, lastIndex: Int): Pair<String, Int> {
        val clean = phrases.map { it.trim() }.filter { it.isNotEmpty() }
        if (clean.isEmpty()) {
            return FALLBACK_MORNING_PHRASES_IT.first() to 0
        }
        val nextIndex = if (lastIndex < 0) 0 else (lastIndex + 1) % clean.size
        return clean[nextIndex] to nextIndex
    }

    private fun loadMorningPhrasesPool(context: Context): List<String> {
        val p = prefs(context)
        val raw = p.getString(KEY_MORNING_PHRASES_JSON, null)
        if (!raw.isNullOrBlank()) {
            try {
                val arr = JSONArray(raw)
                val out = mutableListOf<String>()
                for (i in 0 until arr.length()) {
                    val s = arr.optString(i, "").trim()
                    if (s.isNotEmpty()) out.add(s)
                }
                if (out.isNotEmpty()) return out
            } catch (_: Exception) {
            }
        }
        return if (getSavedLanguage(context) == "en") FALLBACK_MORNING_PHRASES_EN else FALLBACK_MORNING_PHRASES_IT
    }

    fun nextMorningPhrase(context: Context): String {
        val p = prefs(context)
        val pool = loadMorningPhrasesPool(context)
        val lastIdx = p.getInt(KEY_MORNING_PHRASE_IDX, -1)
        val (phrase, nextIdx) = selectNextMorningPhrase(pool, lastIdx)
        p.edit()
            .putInt(KEY_MORNING_PHRASE_IDX, nextIdx)
            .putString(KEY_MORNING_LAST_PHRASE, phrase)
            .commit()
        return phrase
    }

    fun getCurrentOrFallbackMorningPhrase(context: Context): String {
        val saved = prefs(context).getString(KEY_MORNING_LAST_PHRASE, null)
        if (!saved.isNullOrBlank()) return saved
        return nextMorningPhrase(context)
    }

    /**
     * Marks that the morning alarm fired; when MainActivity resumes later, it will enforce
     * PIN/biometric re-authentication even if MainActivity was already warm in the background.
     */
    fun markAlarmTriggeredRequiringAppLock(context: Context) {
        prefs(context).edit().putBoolean(KEY_ALARM_REQUIRES_REAUTH, true).commit()
    }

    fun consumeAlarmLockRequired(context: Context): Boolean {
        val p = prefs(context)
        val required = p.getBoolean(KEY_ALARM_REQUIRES_REAUTH, false)
        if (required) {
            p.edit().putBoolean(KEY_ALARM_REQUIRES_REAUTH, false).commit()
        }
        return required
    }

    fun rescheduleMorningAlarmForTomorrow(context: Context) {
        val p = prefs(context)
        if (!p.getBoolean(KEY_ALARM_ENABLED, false)) return
        val hour = p.getInt(KEY_ALARM_HOUR, 8)
        val minute = p.getInt(KEY_ALARM_MINUTE, 0)
        scheduleMorningAlarmInternal(context, hour, minute, forceNextDay = true)
    }

    private fun scheduleMorningAlarmInternal(
        context: Context,
        hour: Int,
        minute: Int,
        forceNextDay: Boolean = false
    ) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val triggerAtMillis = computeNextTriggerMillis(hour, minute, forceNextDay)

        val broadcastIntent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MORNING_ALARM
        }
        val operation = PendingIntent.getBroadcast(
            context,
            REQ_MORNING_ALARM,
            broadcastIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val showIntent = Intent(context, MorningAlarmActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val showPending = PendingIntent.getActivity(
            context,
            REQ_MORNING_ALARM + 1,
            showIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (canExact) {
            try {
                val clockInfo = AlarmManager.AlarmClockInfo(triggerAtMillis, showPending)
                am.setAlarmClock(clockInfo, operation)
                return
            } catch (_: SecurityException) {
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation)
    }

    fun saveAndScheduleMoodReminders(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_MOOD_ENABLED, enabled).apply()
        if (enabled) {
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_MORNING, REQ_MOOD_MORNING, 10, 30, false)
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_AFTERNOON, REQ_MOOD_AFTERNOON, 16, 0, false)
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_EVENING, REQ_MOOD_EVENING, 21, 30, false)
        } else {
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_MORNING, REQ_MOOD_MORNING)
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_AFTERNOON, REQ_MOOD_AFTERNOON)
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_EVENING, REQ_MOOD_EVENING)
        }
    }

    fun rescheduleMoodSlotForTomorrow(context: Context, action: String) {
        if (!prefs(context).getBoolean(KEY_MOOD_ENABLED, false)) return
        when (action) {
            AlarmReceiver.ACTION_MOOD_MORNING ->
                scheduleMoodSlot(context, action, REQ_MOOD_MORNING, 10, 30, true)
            AlarmReceiver.ACTION_MOOD_AFTERNOON ->
                scheduleMoodSlot(context, action, REQ_MOOD_AFTERNOON, 16, 0, true)
            AlarmReceiver.ACTION_MOOD_EVENING ->
                scheduleMoodSlot(context, action, REQ_MOOD_EVENING, 21, 30, true)
        }
    }

    private fun scheduleMoodSlot(
        context: Context,
        action: String,
        reqCode: Int,
        hour: Int,
        minute: Int,
        forceNextDay: Boolean
    ) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val triggerAtMillis = computeNextTriggerMillis(hour, minute, forceNextDay)
        val intent = Intent(context, AlarmReceiver::class.java).apply { this.action = action }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (canExact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
                return
            } catch (_: SecurityException) {
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
    }

    private fun cancelMoodSlot(context: Context, action: String, reqCode: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply { this.action = action }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)
    }

    fun rescheduleAllFromPrefs(context: Context) {
        val p = prefs(context)
        if (p.getBoolean(KEY_ALARM_ENABLED, false)) {
            val hour = p.getInt(KEY_ALARM_HOUR, 8)
            val minute = p.getInt(KEY_ALARM_MINUTE, 0)
            scheduleMorningAlarmInternal(context, hour, minute, forceNextDay = false)
        }
        if (p.getBoolean(KEY_MOOD_ENABLED, false)) {
            saveAndScheduleMoodReminders(context, true)
        }
        MedicineReminderManager.handleBootReschedule(context)
    }

    private fun computeNextTriggerMillis(hour: Int, minute: Int, forceNextDay: Boolean): Long {
        val now = Calendar.getInstance()
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (forceNextDay || cal.timeInMillis <= now.timeInMillis) {
            cal.add(Calendar.DAY_OF_YEAR, 1)
        }
        return cal.timeInMillis
    }
}
