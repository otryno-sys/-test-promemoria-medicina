package com.unpassoallavolta.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Orchestrates independent AlarmManager scheduling and notification actions for every occurrence
 * (itemId + HH:MM) of «I miei promemoria». Zero medical or therapeutic adherence logic.
 */
object DailyReminderManager {

    private const val TAG = "DailyReminderManager"

    const val EXTRA_REMINDER_ID = "daily_reminder_id"
    const val EXTRA_REMINDER_TIME = "daily_reminder_time"
    const val EXTRA_REMINDER_OCC_KEY = "daily_reminder_occ_key"
    const val EXTRA_REMINDER_TITLE = "daily_reminder_title"
    const val EXTRA_REMINDER_SNOOZE_MIN = "daily_reminder_snooze_min"
    const val EXTRA_REMINDER_IS_ONCE = "daily_reminder_is_once"

    fun syncFromWeb(context: Context, rawJson: String?): Boolean {
        val appCtx = context.applicationContext
        val previous = DailyReminderStore.loadConfig(appCtx)
        // Cancel all previous per-occurrence alarms (and legacy single-item alarm if present)
        previous.items.forEach { cancelAllAlarmsForItem(appCtx, it) }

        val next = DailyReminderEngine.parseConfig(rawJson)
        DailyReminderStore.saveConfig(appCtx, next)
        if (next.enabled) {
            scheduleAll(appCtx, next)
        }
        return true
    }

    fun handleBootReschedule(context: Context) {
        val appCtx = context.applicationContext
        cleanupLegacyMedicineArtifactsOnce(appCtx)
        val config = DailyReminderStore.loadConfig(appCtx)
        if (config.enabled) {
            scheduleAll(appCtx, config)
        } else {
            config.items.forEach { cancelAllAlarmsForItem(appCtx, it) }
        }
    }

    fun cleanupLegacyMedicineArtifactsOnce(context: Context) {
        val appCtx = context.applicationContext
        if (DailyReminderStore.isLegacyCleanupDone(appCtx)) return
        try {
            NotificationHelper.cleanupLegacyMedicineChannels(appCtx)
            appCtx.deleteSharedPreferences("un_passo_medicine_store_v1")
            appCtx.deleteSharedPreferences("un_passo_med_debug_log_v1")
        } catch (t: Throwable) {
            Log.w(TAG, "Legacy cleanup warning: ${t.message}")
        } finally {
            DailyReminderStore.markLegacyCleanupDone(appCtx)
        }
    }

    private fun scheduleAll(context: Context, config: DailyReminderConfig) {
        val nowMs = System.currentTimeMillis()
        config.items.forEach { item ->
            if (item.enabled) {
                item.effectiveTimes().forEach { time ->
                    val triggerMs = DailyReminderEngine.nextTriggerAtMillis(item, time, nowMs)
                    if (triggerMs != null) {
                        scheduleExactOrInexact(context, item, time, triggerMs)
                    }
                }
            } else {
                cancelAllAlarmsForItem(context, item)
            }
        }
    }

    private fun scheduleExactOrInexact(
        context: Context,
        item: DailyReminderItem,
        time: DailyReminderTime,
        triggerAtMillis: Long
    ) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pi = buildTriggerPendingIntent(context, item, time)
        try {
            val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.canScheduleExactAlarms()
            } else {
                true
            }
            if (canExact) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            }
        } catch (se: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
        } catch (t: Throwable) {
            Log.w(TAG, "Unable to schedule reminder ${item.id}@${time.toHHMM()}: ${t.message}")
        }
    }

    private fun buildTriggerPendingIntent(
        context: Context,
        item: DailyReminderItem,
        time: DailyReminderTime
    ): PendingIntent {
        val timeHHMM = time.toHHMM()
        val occKey = DailyReminderEngine.occurrenceKey(item.id, timeHHMM)
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_DAILY_REMINDER_TRIGGER
            setPackage(context.packageName)
            putExtra(EXTRA_REMINDER_ID, item.id)
            putExtra(EXTRA_REMINDER_TIME, timeHHMM)
            putExtra(EXTRA_REMINDER_OCC_KEY, occKey)
            putExtra(EXTRA_REMINDER_TITLE, item.title)
            putExtra(EXTRA_REMINDER_SNOOZE_MIN, item.snoozeMinutes)
            putExtra(EXTRA_REMINDER_IS_ONCE, item.frequency == "once")
        }
        return PendingIntent.getBroadcast(
            context,
            DailyReminderEngine.requestCodeForOccurrence(item.id, timeHHMM, 0),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun cancelAllAlarmsForItem(context: Context, item: DailyReminderItem) {
        item.effectiveTimes().forEach { t ->
            cancelOccurrenceAlarm(context, item.id, t.toHHMM())
        }
        // Also cancel any legacy single-item request code from 2.32-test.2
        cancelByRequestCode(context, DailyReminderEngine.requestCodeFor(item.id, 0))
    }

    fun cancelOccurrenceAlarm(context: Context, itemId: String, timeHHMM: String) {
        cancelByRequestCode(context, DailyReminderEngine.requestCodeForOccurrence(itemId, timeHHMM, 0))
    }

    private fun cancelByRequestCode(context: Context, reqCode: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_DAILY_REMINDER_TRIGGER
            setPackage(context.packageName)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pi != null) {
            am.cancel(pi)
            pi.cancel()
        }
    }

    fun handleAlarmTrigger(context: Context, intent: Intent) {
        val appCtx = context.applicationContext
        val itemId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
        val config = DailyReminderStore.loadConfig(appCtx)
        val item = config.items.firstOrNull { it.id == itemId } ?: return
        if (!config.enabled || !item.enabled) return

        val timeStr = intent.getStringExtra(EXTRA_REMINDER_TIME)
        val timeObj = DailyReminderTime.parseHHMM(timeStr) ?: item.effectiveTimes().firstOrNull() ?: return
        val timeHHMM = timeObj.toHHMM()
        val occKey = DailyReminderEngine.occurrenceKey(item.id, timeHHMM)
        val todayKey = DailyReminderEngine.todayDateKey(System.currentTimeMillis())

        // Skip duplicate notification if this exact occurrence was already marked Done today
        if (!DailyReminderStore.isDoneOnDate(appCtx, occKey, todayKey)) {
            val lang = AlarmScheduler.getSavedLanguage(appCtx)
            NotificationHelper.showDailyReminderNotification(
                context = appCtx,
                item = item,
                timeHHMM = timeHHMM,
                lang = lang
            )
        }

        // Schedule next occurrence for THIS specific time only (does not touch other times of the reminder)
        if (item.frequency != "once") {
            val nextMs = DailyReminderEngine.nextTriggerAtMillis(item, timeObj, System.currentTimeMillis() + 1_000L)
            if (nextMs != null) {
                scheduleExactOrInexact(appCtx, item, timeObj, nextMs)
            }
        }
    }

    fun handleNotificationAction(context: Context, action: String, intent: Intent) {
        val appCtx = context.applicationContext
        val itemId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
        val config = DailyReminderStore.loadConfig(appCtx)
        val item = config.items.firstOrNull { it.id == itemId }
        val timeStr = intent.getStringExtra(EXTRA_REMINDER_TIME)
        val timeObj = DailyReminderTime.parseHHMM(timeStr) ?: item?.effectiveTimes()?.firstOrNull()
        val timeHHMM = timeObj?.toHHMM() ?: (timeStr ?: "09:00")

        NotificationHelper.cancelDailyReminderNotification(appCtx, itemId, timeHHMM)

        when (action) {
            AlarmReceiver.ACTION_DAILY_REMINDER_DONE -> {
                val dateKey = DailyReminderEngine.todayDateKey(System.currentTimeMillis())
                DailyReminderStore.appendPendingDone(appCtx, itemId, timeHHMM, dateKey)
            }
            AlarmReceiver.ACTION_DAILY_REMINDER_SNOOZE -> {
                if (item != null && timeObj != null) {
                    val snoozeMs = DailyReminderEngine.computeSnoozeTriggerMillis(
                        System.currentTimeMillis(),
                        item.snoozeMinutes
                    )
                    scheduleExactOrInexact(appCtx, item, timeObj, snoozeMs)
                }
            }
            AlarmReceiver.ACTION_DAILY_REMINDER_DISMISS -> {
                // Notification already dismissed; no penalty or tracking recorded.
            }
        }
    }

    /**
     * Called from WebView when the user marks an occurrence Done / undone in-app,
     * keeping native duplicate-suppression and active notifications in sync.
     */
    fun recordOccurrenceDoneFromWeb(context: Context, itemId: String, timeHHMM: String, dateKey: String, isDone: Boolean) {
        val appCtx = context.applicationContext
        val occKey = DailyReminderEngine.occurrenceKey(itemId, timeHHMM)
        if (isDone) {
            DailyReminderStore.markDoneOnDate(appCtx, occKey, dateKey)
            NotificationHelper.cancelDailyReminderNotification(appCtx, itemId, timeHHMM)
        } else {
            DailyReminderStore.unmarkDoneOnDate(appCtx, occKey, dateKey)
        }
    }

    /**
     * Called from WebView when the user taps "Rimanda" on a specific occurrence in-app.
     */
    fun snoozeOccurrenceFromWeb(context: Context, itemId: String, timeHHMM: String) {
        val appCtx = context.applicationContext
        val config = DailyReminderStore.loadConfig(appCtx)
        val item = config.items.firstOrNull { it.id == itemId } ?: return
        val timeObj = DailyReminderTime.parseHHMM(timeHHMM) ?: return
        NotificationHelper.cancelDailyReminderNotification(appCtx, itemId, timeHHMM)
        val snoozeMs = DailyReminderEngine.computeSnoozeTriggerMillis(System.currentTimeMillis(), item.snoozeMinutes)
        scheduleExactOrInexact(appCtx, item, timeObj, snoozeMs)
    }
}
