package com.unpassoallavolta.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import java.util.Calendar

object AlarmScheduler {
    private const val PREFS_NAME = "un_passo_native_prefs"
    private const val KEY_ALARM_ENABLED = "alarm_enabled"
    private const val KEY_ALARM_HOUR = "alarm_hour"
    private const val KEY_ALARM_MINUTE = "alarm_minute"
    private const val KEY_USER_NAME = "user_name"
    private const val KEY_MOOD_ENABLED = "mood_enabled"

    private const val REQ_MORNING_ALARM = 1100
    private const val REQ_MOOD_MORNING = 2101
    private const val REQ_MOOD_AFTERNOON = 2102
    private const val REQ_MOOD_EVENING = 2103

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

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

        val showIntent = Intent(context, MainActivity::class.java).apply {
            putExtra(AlarmReceiver.EXTRA_OPEN_MORNING, true)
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
