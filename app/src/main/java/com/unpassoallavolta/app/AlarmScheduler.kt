package com.unpassoallavolta.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.TimeZone

data class MoodReminderTimes(
    val mattino: String = AlarmScheduler.DEFAULT_MOOD_MATTINO,
    val pomeriggio: String = AlarmScheduler.DEFAULT_MOOD_POMERIGGIO,
    val sera: String = AlarmScheduler.DEFAULT_MOOD_SERA
)

enum class ScheduledTriggerDecision {
    DELIVER,
    SKIP_DISABLED,
    SKIP_EXPIRED,
    SKIP_TOO_EARLY,
    SKIP_ALREADY_DELIVERED
}

enum class RescheduleTriggerSource {
    BOOT_COMPLETED,
    TIME_CHANGED,
    TIMEZONE_CHANGED,
    PACKAGE_REPLACED,
    EXACT_ALARM_PERMISSION_CHANGED
}

object AlarmScheduler {
    private const val PREFS_NAME = "un_passo_native_prefs"
    private const val KEY_ALARM_ENABLED = "alarm_enabled"
    private const val KEY_ALARM_HOUR = "alarm_hour"
    private const val KEY_ALARM_MINUTE = "alarm_minute"
    private const val KEY_USER_NAME = "user_name"
    private const val KEY_MOOD_ENABLED = "mood_enabled"
    private const val KEY_MOOD_TIME_MATTINO = "mood_time_mattino"
    private const val KEY_MOOD_TIME_POMERIGGIO = "mood_time_pomeriggio"
    private const val KEY_MOOD_TIME_SERA = "mood_time_sera"
    private const val KEY_MORNING_LANG = "morning_lang"
    private const val KEY_MORNING_PHRASES_JSON = "morning_phrases_json"
    private const val KEY_MORNING_PHRASE_IDX = "morning_phrase_idx"
    private const val KEY_MORNING_LAST_PHRASE = "morning_last_phrase"
    private const val KEY_ALARM_REQUIRES_REAUTH = "alarm_requires_reauth"
    private const val KEY_ALARM_LAST_BLOCKED_REASON = "alarm_last_blocked_reason"
    private const val KEY_ALARM_LAST_BLOCKED_AT = "alarm_last_blocked_at"
    private const val KEY_NOTIF_PERM_REQUESTED = "notif_perm_requested"
    private const val KEY_ALARM_SCHEDULED_MILLIS = "alarm_scheduled_millis"
    private const val KEY_ALARM_LAST_DELIVERED_MILLIS = "alarm_last_delivered_millis"
    private const val KEY_MOOD_SCHEDULED_PREFIX = "mood_scheduled_millis_"
    private const val KEY_MOOD_LAST_DELIVERED_PREFIX = "mood_last_delivered_millis_"

    const val EXTRA_SCHEDULED_TRIGGER_MILLIS = "scheduled_trigger_millis"
    const val ALARM_VALIDITY_WINDOW_MILLIS: Long = 30L * 60L * 1000L
    const val ALARM_EARLY_TOLERANCE_MILLIS: Long = 60L * 1000L

    const val DEFAULT_MOOD_MATTINO = "10:30"
    const val DEFAULT_MOOD_POMERIGGIO = "16:00"
    const val DEFAULT_MOOD_SERA = "21:30"
    private val TIME_HHMM_REGEX = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

    internal const val REQ_MORNING_ALARM = 1100
    internal const val REQ_MORNING_SHOW = 1101
    internal const val REQ_MOOD_MORNING = 2101
    internal const val REQ_MOOD_AFTERNOON = 2102
    internal const val REQ_MOOD_EVENING = 2103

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
        MorningAlarmPolicy.executeMorningAlarmCancel(
            onCancelScheduledAlarm = {
                prefs(context).edit()
                    .putBoolean(KEY_ALARM_ENABLED, false)
                    .remove(KEY_ALARM_LAST_BLOCKED_REASON)
                    .remove(KEY_ALARM_LAST_BLOCKED_AT)
                    .remove(KEY_ALARM_SCHEDULED_MILLIS)
                    .apply()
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
            },
            onStopAudio = { AlarmSoundPlayer.stop() },
            onReleaseWakeLock = { AlarmWakeLock.release() },
            onCancelNotification = { NotificationHelper.cancelMorningAlarmNotification(context) },
            onFinishActivity = { MorningAlarmActivity.finishIfRunning() }
        )
    }

    fun recordMorningAlarmBlocked(context: Context, reason: MorningAlarmBlockReason) {
        if (reason == MorningAlarmBlockReason.NONE) return
        prefs(context).edit()
            .putString(KEY_ALARM_LAST_BLOCKED_REASON, reason.wireValue)
            .putLong(KEY_ALARM_LAST_BLOCKED_AT, System.currentTimeMillis())
            .apply()
    }

    fun clearMorningAlarmBlocked(context: Context) {
        val p = prefs(context)
        if (p.contains(KEY_ALARM_LAST_BLOCKED_REASON) || p.contains(KEY_ALARM_LAST_BLOCKED_AT)) {
            p.edit()
                .remove(KEY_ALARM_LAST_BLOCKED_REASON)
                .remove(KEY_ALARM_LAST_BLOCKED_AT)
                .apply()
        }
    }

    fun getLastMorningAlarmBlockedReason(context: Context): String {
        return prefs(context).getString(KEY_ALARM_LAST_BLOCKED_REASON, "") ?: ""
    }

    fun hasRequestedNotificationPermission(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_NOTIF_PERM_REQUESTED, false)
    }

    fun markNotificationPermissionRequested(context: Context) {
        prefs(context).edit().putBoolean(KEY_NOTIF_PERM_REQUESTED, true).apply()
    }

    fun getSavedUserName(context: Context): String {
        return prefs(context).getString(KEY_USER_NAME, "") ?: ""
    }

    private const val KEY_LANG_PREF = "app_lang_pref_v1"

    fun saveLanguagePreference(context: Context, pref: String) {
        val norm = NativeStrings.normalizePreference(pref)
        val effective = NativeStrings.resolveEffectiveLanguage(norm)
        prefs(context).edit()
            .putString(KEY_LANG_PREF, norm)
            .putString(KEY_MORNING_LANG, effective)
            .apply()
    }

    fun getSavedLanguagePreference(context: Context): String {
        val p = prefs(context)
        val storedPref = p.getString(KEY_LANG_PREF, null)
        if (!storedPref.isNullOrBlank()) {
            return NativeStrings.normalizePreference(storedPref)
        }
        val legacy = p.getString(KEY_MORNING_LANG, null)
        return if (!legacy.isNullOrBlank()) NativeStrings.normalizePreference(legacy) else NativeStrings.PREF_AUTO
    }

    fun getSavedLanguage(context: Context): String {
        return NativeStrings.resolveEffectiveLanguage(getSavedLanguagePreference(context))
    }

    fun saveMorningPhrasesMeta(context: Context, lang: String, phrasesJson: String) {
        val normPref = NativeStrings.normalizePreference(lang)
        val effective = NativeStrings.resolveEffectiveLanguage(normPref)
        val editor = prefs(context).edit()
            .putString(KEY_MORNING_LANG, effective)
            .putString(KEY_MORNING_PHRASES_JSON, phrasesJson)
        if (normPref == NativeStrings.PREF_AUTO || NativeStrings.SUPPORTED_LANGS.contains(normPref)) {
            if (!prefs(context).contains(KEY_LANG_PREF)) {
                editor.putString(KEY_LANG_PREF, normPref)
            }
        }
        editor.apply()
    }

    /**
     * Pure deterministic phrase rotation helper (JVM unit-testable).
     */
    fun selectNextMorningPhrase(phrases: List<String>, lastIndex: Int): Pair<String, Int> {
        val clean = phrases.map { it.trim() }.filter { it.isNotEmpty() }
        if (clean.isEmpty()) {
            return NativeStrings.fallbackMorningPhrases(NativeStrings.FALLBACK_LANG).first() to 0
        }
        val nextIndex = if (lastIndex < 0) 0 else (lastIndex + 1) % clean.size
        return clean[nextIndex] to nextIndex
    }

    private fun loadMorningPhrasesPool(context: Context): List<String> {
        val p = prefs(context)
        val effectiveLang = getSavedLanguage(context)
        val storedPoolLang = p.getString(KEY_MORNING_LANG, null)
        val raw = p.getString(KEY_MORNING_PHRASES_JSON, null)
        if (!raw.isNullOrBlank() && storedPoolLang == effectiveLang) {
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
        return NativeStrings.fallbackMorningPhrases(effectiveLang)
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

    fun rescheduleMorningAlarmNextFuture(context: Context) {
        val p = prefs(context)
        if (!p.getBoolean(KEY_ALARM_ENABLED, false)) return
        val hour = p.getInt(KEY_ALARM_HOUR, 8)
        val minute = p.getInt(KEY_ALARM_MINUTE, 0)
        scheduleMorningAlarmInternal(context, hour, minute, forceNextDay = false)
    }

    private fun scheduleMorningAlarmInternal(
        context: Context,
        hour: Int,
        minute: Int,
        forceNextDay: Boolean = false
    ) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val triggerAtMillis = computeNextTriggerMillis(hour, minute, forceNextDay)
        prefs(context).edit().putLong(KEY_ALARM_SCHEDULED_MILLIS, triggerAtMillis).apply()

        val broadcastIntent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MORNING_ALARM
            putExtra(EXTRA_SCHEDULED_TRIGGER_MILLIS, triggerAtMillis)
        }
        val operation = PendingIntent.getBroadcast(
            context,
            REQ_MORNING_ALARM,
            broadcastIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(operation)

        val showIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val showPending = PendingIntent.getActivity(
            context,
            REQ_MORNING_SHOW,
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

    fun isValidTimeHHMM(raw: String?): Boolean {
        return raw != null && TIME_HHMM_REGEX.matches(raw.trim())
    }

    fun parseHourMinute(timeHHMM: String, fallbackHour: Int, fallbackMinute: Int): Pair<Int, Int> {
        val clean = timeHHMM.trim()
        if (!isValidTimeHHMM(clean)) return fallbackHour to fallbackMinute
        val parts = clean.split(":")
        return parts[0].toInt() to parts[1].toInt()
    }

    /**
     * Pure JVM-testable atomic resolver for custom mood reminder times.
     * - Updates all 3 slots ONLY if [timesJson] is a valid JSON object containing all 3 keys
     *   ("mattino", "pomeriggio", "sera") as valid HH:MM strings.
     * - If [timesJson] is null, blank, malformed, incomplete, contains non-string values, or has
     *   even a single invalid/out-of-range time, returns [existing] completely unchanged.
     */
    fun resolveMoodTimes(existing: MoodReminderTimes, timesJson: String?): MoodReminderTimes {
        if (timesJson.isNullOrBlank()) return existing
        val obj = try {
            JSONObject(timesJson)
        } catch (_: Exception) {
            return existing
        }
        fun extractStrict(key: String): String? {
            if (!obj.has(key) || obj.isNull(key)) return null
            val raw = obj.opt(key) as? String ?: return null
            val trimmed = raw.trim()
            return if (isValidTimeHHMM(trimmed)) trimmed else null
        }
        val m = extractStrict("mattino") ?: return existing
        val p = extractStrict("pomeriggio") ?: return existing
        val s = extractStrict("sera") ?: return existing
        return MoodReminderTimes(mattino = m, pomeriggio = p, sera = s)
    }

    fun loadSavedMoodTimes(context: Context): MoodReminderTimes {
        val p = prefs(context)
        val rawM = p.getString(KEY_MOOD_TIME_MATTINO, null)
        val rawP = p.getString(KEY_MOOD_TIME_POMERIGGIO, null)
        val rawS = p.getString(KEY_MOOD_TIME_SERA, null)
        return MoodReminderTimes(
            mattino = if (isValidTimeHHMM(rawM)) rawM!!.trim() else DEFAULT_MOOD_MATTINO,
            pomeriggio = if (isValidTimeHHMM(rawP)) rawP!!.trim() else DEFAULT_MOOD_POMERIGGIO,
            sera = if (isValidTimeHHMM(rawS)) rawS!!.trim() else DEFAULT_MOOD_SERA
        )
    }

    fun saveAndScheduleMoodReminders(context: Context, enabled: Boolean, timesJson: String? = null) {
        val current = loadSavedMoodTimes(context)
        val resolved = resolveMoodTimes(current, timesJson)
        val editor = prefs(context).edit().putBoolean(KEY_MOOD_ENABLED, enabled)
        if (!timesJson.isNullOrBlank()) {
            editor
                .putString(KEY_MOOD_TIME_MATTINO, resolved.mattino)
                .putString(KEY_MOOD_TIME_POMERIGGIO, resolved.pomeriggio)
                .putString(KEY_MOOD_TIME_SERA, resolved.sera)
        }
        editor.commit()

        // Always cancel previous alarms for all 3 slots before rescheduling (or leaving cancelled)
        cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_MORNING, REQ_MOOD_MORNING)
        cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_AFTERNOON, REQ_MOOD_AFTERNOON)
        cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_EVENING, REQ_MOOD_EVENING)

        if (enabled) {
            val (mH, mM) = parseHourMinute(resolved.mattino, 10, 30)
            val (pH, pM) = parseHourMinute(resolved.pomeriggio, 16, 0)
            val (sH, sM) = parseHourMinute(resolved.sera, 21, 30)
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_MORNING, REQ_MOOD_MORNING, mH, mM, false)
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_AFTERNOON, REQ_MOOD_AFTERNOON, pH, pM, false)
            scheduleMoodSlot(context, AlarmReceiver.ACTION_MOOD_EVENING, REQ_MOOD_EVENING, sH, sM, false)
        }
    }

    fun rescheduleMoodSlotForTomorrow(context: Context, action: String) {
        rescheduleMoodSlotInternal(context, action, forceNextDay = true)
    }

    fun rescheduleMoodSlotNextFuture(context: Context, action: String) {
        rescheduleMoodSlotInternal(context, action, forceNextDay = false)
    }

    private fun rescheduleMoodSlotInternal(context: Context, action: String, forceNextDay: Boolean) {
        if (!prefs(context).getBoolean(KEY_MOOD_ENABLED, false)) return
        val saved = loadSavedMoodTimes(context)
        when (action) {
            AlarmReceiver.ACTION_MOOD_MORNING -> {
                val (h, m) = parseHourMinute(saved.mattino, 10, 30)
                scheduleMoodSlot(context, action, REQ_MOOD_MORNING, h, m, forceNextDay)
            }
            AlarmReceiver.ACTION_MOOD_AFTERNOON -> {
                val (h, m) = parseHourMinute(saved.pomeriggio, 16, 0)
                scheduleMoodSlot(context, action, REQ_MOOD_AFTERNOON, h, m, forceNextDay)
            }
            AlarmReceiver.ACTION_MOOD_EVENING -> {
                val (h, m) = parseHourMinute(saved.sera, 21, 30)
                scheduleMoodSlot(context, action, REQ_MOOD_EVENING, h, m, forceNextDay)
            }
        }
    }

    fun cancelMoodSlotByAction(context: Context, action: String) {
        when (action) {
            AlarmReceiver.ACTION_MOOD_MORNING -> cancelMoodSlot(context, action, REQ_MOOD_MORNING)
            AlarmReceiver.ACTION_MOOD_AFTERNOON -> cancelMoodSlot(context, action, REQ_MOOD_AFTERNOON)
            AlarmReceiver.ACTION_MOOD_EVENING -> cancelMoodSlot(context, action, REQ_MOOD_EVENING)
        }
    }

    private fun moodSlotKey(action: String): String = when (action) {
        AlarmReceiver.ACTION_MOOD_MORNING -> "morning"
        AlarmReceiver.ACTION_MOOD_AFTERNOON -> "afternoon"
        AlarmReceiver.ACTION_MOOD_EVENING -> "evening"
        else -> "unknown"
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
        prefs(context).edit().putLong(KEY_MOOD_SCHEDULED_PREFIX + moodSlotKey(action), triggerAtMillis).apply()
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            this.action = action
            putExtra(EXTRA_SCHEDULED_TRIGGER_MILLIS, triggerAtMillis)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)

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
        prefs(context).edit().remove(KEY_MOOD_SCHEDULED_PREFIX + moodSlotKey(action)).apply()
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

    /**
     * Pure JVM-testable policy: determines whether in-window medicine notifications
     * may be delivered immediately during a system reschedule.
     * Only BOOT_COMPLETED restores active notifications cleared by device reboot.
     * Clock/timezone changes, app updates, or permission changes never fire retroactive bursts.
     */
    internal fun shouldDeliverInWindowMedicinesOnReschedule(source: RescheduleTriggerSource): Boolean {
        return source == RescheduleTriggerSource.BOOT_COMPLETED
    }

    /**
     * Pure JVM-testable staleness & deduplication gate for morning alarm and mood reminders.
     * Prevents stale RTC_WAKEUP alarms (e.g. fired immediately after advancing the system clock
     * by days or hours) and duplicate deliveries from triggering obsolete notifications.
     */
    internal fun evaluateScheduledAlarmTrigger(
        enabled: Boolean,
        scheduledAtMillis: Long?,
        nowMillis: Long,
        lastDeliveredOccurrenceMillis: Long?,
        slotHour: Int? = null,
        slotMinute: Int? = null,
        timeZone: TimeZone = TimeZone.getDefault(),
        validityWindowMillis: Long = ALARM_VALIDITY_WINDOW_MILLIS,
        earlyToleranceMillis: Long = ALARM_EARLY_TOLERANCE_MILLIS
    ): ScheduledTriggerDecision {
        if (!enabled) return ScheduledTriggerDecision.SKIP_DISABLED
        if (scheduledAtMillis != null && scheduledAtMillis > 0L) {
            if (lastDeliveredOccurrenceMillis != null && lastDeliveredOccurrenceMillis == scheduledAtMillis) {
                return ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED
            }
            if (nowMillis >= scheduledAtMillis + validityWindowMillis) {
                return ScheduledTriggerDecision.SKIP_EXPIRED
            }
            if (nowMillis < scheduledAtMillis - earlyToleranceMillis) {
                return ScheduledTriggerDecision.SKIP_TOO_EARLY
            }
            return ScheduledTriggerDecision.DELIVER
        }
        // Fallback for legacy PendingIntents scheduled before EXTRA_SCHEDULED_TRIGGER_MILLIS existed:
        // verify that current local clock is within [slot - earlyTolerance, slot + validityWindow).
        if (slotHour != null && slotMinute != null) {
            if (!isWithinDailySlotWindow(slotHour, slotMinute, nowMillis, timeZone, validityWindowMillis, earlyToleranceMillis)) {
                return ScheduledTriggerDecision.SKIP_EXPIRED
            }
        }
        return ScheduledTriggerDecision.DELIVER
    }

    internal fun isWithinDailySlotWindow(
        hour: Int,
        minute: Int,
        nowMillis: Long,
        timeZone: TimeZone = TimeZone.getDefault(),
        validityWindowMillis: Long = ALARM_VALIDITY_WINDOW_MILLIS,
        earlyToleranceMillis: Long = ALARM_EARLY_TOLERANCE_MILLIS
    ): Boolean {
        val base = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMillis
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        // Check yesterday, today, tomorrow to handle midnight rollover (e.g. 23:55 slot at 00:10)
        for (dayOffset in -1..1) {
            val candidate = (base.clone() as Calendar).apply { add(Calendar.DAY_OF_YEAR, dayOffset) }.timeInMillis
            if (nowMillis >= candidate - earlyToleranceMillis && nowMillis < candidate + validityWindowMillis) {
                return true
            }
        }
        return false
    }

    fun evaluateMorningAlarmTrigger(
        context: Context,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis()
    ): Pair<ScheduledTriggerDecision, Long?> {
        val p = prefs(context)
        val enabled = p.getBoolean(KEY_ALARM_ENABLED, false)
        val extraMs = intent.getLongExtra(EXTRA_SCHEDULED_TRIGGER_MILLIS, -1L)
        val storedMs = p.getLong(KEY_ALARM_SCHEDULED_MILLIS, -1L)
        val scheduledMs = when {
            extraMs > 0L -> extraMs
            storedMs > 0L -> storedMs
            else -> null
        }
        val lastDelivered = p.getLong(KEY_ALARM_LAST_DELIVERED_MILLIS, -1L).takeIf { it > 0L }
        val hour = p.getInt(KEY_ALARM_HOUR, 8)
        val minute = p.getInt(KEY_ALARM_MINUTE, 0)
        val decision = evaluateScheduledAlarmTrigger(
            enabled = enabled,
            scheduledAtMillis = scheduledMs,
            nowMillis = nowMillis,
            lastDeliveredOccurrenceMillis = lastDelivered,
            slotHour = hour,
            slotMinute = minute
        )
        return decision to scheduledMs
    }

    fun markMorningAlarmDelivered(context: Context, scheduledAtMillis: Long?, nowMillis: Long = System.currentTimeMillis()) {
        val value = scheduledAtMillis?.takeIf { it > 0L } ?: nowMillis
        prefs(context).edit().putLong(KEY_ALARM_LAST_DELIVERED_MILLIS, value).apply()
    }

    fun evaluateMoodTrigger(
        context: Context,
        action: String,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis()
    ): Pair<ScheduledTriggerDecision, Long?> {
        val p = prefs(context)
        val enabled = p.getBoolean(KEY_MOOD_ENABLED, false)
        val slotKey = moodSlotKey(action)
        val extraMs = intent.getLongExtra(EXTRA_SCHEDULED_TRIGGER_MILLIS, -1L)
        val storedMs = p.getLong(KEY_MOOD_SCHEDULED_PREFIX + slotKey, -1L)
        val scheduledMs = when {
            extraMs > 0L -> extraMs
            storedMs > 0L -> storedMs
            else -> null
        }
        val lastDelivered = p.getLong(KEY_MOOD_LAST_DELIVERED_PREFIX + slotKey, -1L).takeIf { it > 0L }
        val saved = loadSavedMoodTimes(context)
        val (hour, minute) = when (action) {
            AlarmReceiver.ACTION_MOOD_MORNING -> parseHourMinute(saved.mattino, 10, 30)
            AlarmReceiver.ACTION_MOOD_AFTERNOON -> parseHourMinute(saved.pomeriggio, 16, 0)
            AlarmReceiver.ACTION_MOOD_EVENING -> parseHourMinute(saved.sera, 21, 30)
            else -> 10 to 30
        }
        val decision = evaluateScheduledAlarmTrigger(
            enabled = enabled,
            scheduledAtMillis = scheduledMs,
            nowMillis = nowMillis,
            lastDeliveredOccurrenceMillis = lastDelivered,
            slotHour = hour,
            slotMinute = minute
        )
        return decision to scheduledMs
    }

    fun markMoodSlotDelivered(context: Context, action: String, scheduledAtMillis: Long?, nowMillis: Long = System.currentTimeMillis()) {
        val value = scheduledAtMillis?.takeIf { it > 0L } ?: nowMillis
        prefs(context).edit().putLong(KEY_MOOD_LAST_DELIVERED_PREFIX + moodSlotKey(action), value).apply()
    }

    fun rescheduleAllFromPrefs(
        context: Context,
        isBoot: Boolean = false,
        source: RescheduleTriggerSource = if (isBoot) RescheduleTriggerSource.BOOT_COMPLETED else RescheduleTriggerSource.EXACT_ALARM_PERMISSION_CHANGED
    ) {
        val p = prefs(context)
        if (p.getBoolean(KEY_ALARM_ENABLED, false)) {
            val hour = p.getInt(KEY_ALARM_HOUR, 8)
            val minute = p.getInt(KEY_ALARM_MINUTE, 0)
            scheduleMorningAlarmInternal(context, hour, minute, forceNextDay = false)
        } else {
            cancelMorningAlarm(context)
        }
        if (p.getBoolean(KEY_MOOD_ENABLED, false)) {
            saveAndScheduleMoodReminders(context, true)
        } else {
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_MORNING, REQ_MOOD_MORNING)
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_AFTERNOON, REQ_MOOD_AFTERNOON)
            cancelMoodSlot(context, AlarmReceiver.ACTION_MOOD_EVENING, REQ_MOOD_EVENING)
        }
        val deliverInWindow = shouldDeliverInWindowMedicinesOnReschedule(source)
        MedicineReminderManager.handleBootReschedule(
            context,
            isBoot = isBoot,
            deliverInWindow = deliverInWindow
        )
    }

    /**
     * Pure JVM-testable next-trigger calculator.
     * Prevents 48h skip when a late-night alarm (e.g. 23:55) fires slightly after midnight (e.g. 00:02)
     * with `forceNextDay = true`: if today's slot is already >= 12h in the future, it is already
     * the next day's occurrence relative to the fired alarm.
     */
    internal fun computeNextTriggerMillis(
        hour: Int,
        minute: Int,
        forceNextDay: Boolean,
        nowMillis: Long,
        timeZone: TimeZone = TimeZone.getDefault()
    ): Long {
        val cal = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMillis
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val delta = cal.timeInMillis - nowMillis
        val twelveHoursMs = 12L * 60L * 60L * 1000L
        if (delta <= 0L || (forceNextDay && delta < twelveHoursMs)) {
            cal.add(Calendar.DAY_OF_YEAR, 1)
        }
        return cal.timeInMillis
    }

    private fun computeNextTriggerMillis(hour: Int, minute: Int, forceNextDay: Boolean): Long {
        return computeNextTriggerMillis(hour, minute, forceNextDay, System.currentTimeMillis())
    }
}
