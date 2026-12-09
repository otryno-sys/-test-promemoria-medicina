package com.unpassoallavolta.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

/**
 * Orchestrates AlarmManager scheduling and notification actions for «I miei promemoria».
 * Zero medical or therapeutic adherence logic.
 */
object DailyReminderManager {

    private const val TAG = "DailyReminderManager"

    const val EXTRA_REMINDER_ID = "daily_reminder_id"
    const val EXTRA_REMINDER_TITLE = "daily_reminder_title"
    const val EXTRA_REMINDER_SNOOZE_MIN = "daily_reminder_snooze_min"
    const val EXTRA_REMINDER_IS_ONCE = "daily_reminder_is_once"

    fun syncFromWeb(context: Context, rawJson: String?): Boolean {
        val appCtx = context.applicationContext
        val previous = DailyReminderStore.loadConfig(appCtx)
        // Cancel previous alarms first
        previous.items.forEach { cancelItemAlarm(appCtx, it.id) }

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
            config.items.forEach { cancelItemAlarm(appCtx, it.id) }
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
                val triggerMs = DailyReminderEngine.nextTriggerAtMillis(item, nowMs)
                if (triggerMs != null) {
                    scheduleExactOrInexact(context, item, triggerMs)
                }
            } else {
                cancelItemAlarm(context, item.id)
            }
        }
    }

    private fun scheduleExactOrInexact(context: Context, item: DailyReminderItem, triggerAtMillis: Long) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pi = buildTriggerPendingIntent(context, item)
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
            Log.w(TAG, "Unable to schedule reminder ${item.id}: ${t.message}")
        }
    }

    private fun buildTriggerPendingIntent(context: Context, item: DailyReminderItem): PendingIntent {
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_DAILY_REMINDER_TRIGGER
            setPackage(context.packageName)
            putExtra(EXTRA_REMINDER_ID, item.id)
            putExtra(EXTRA_REMINDER_TITLE, item.title)
            putExtra(EXTRA_REMINDER_SNOOZE_MIN, item.snoozeMinutes)
            putExtra(EXTRA_REMINDER_IS_ONCE, item.frequency == "once")
        }
        return PendingIntent.getBroadcast(
            context,
            DailyReminderEngine.requestCodeFor(item.id, 0),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun cancelItemAlarm(context: Context, itemId: String) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_DAILY_REMINDER_TRIGGER
            setPackage(context.packageName)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            DailyReminderEngine.requestCodeFor(itemId, 0),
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

        val lang = AlarmScheduler.getSavedLanguage(appCtx)
        NotificationHelper.showDailyReminderNotification(
            context = appCtx,
            item = item,
            lang = lang
        )

        // Schedule next occurrence if recurring
        if (item.frequency != "once") {
            val nextMs = DailyReminderEngine.nextTriggerAtMillis(item, System.currentTimeMillis() + 1_000L)
            if (nextMs != null) {
                scheduleExactOrInexact(appCtx, item, nextMs)
            }
        }
    }

    fun handleNotificationAction(context: Context, action: String, intent: Intent) {
        val appCtx = context.applicationContext
        val itemId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
        NotificationHelper.cancelDailyReminderNotification(appCtx, itemId)

        when (action) {
            AlarmReceiver.ACTION_DAILY_REMINDER_DONE -> {
                val dateKey = DailyReminderEngine.todayDateKey(System.currentTimeMillis())
                DailyReminderStore.appendPendingDone(appCtx, itemId, dateKey)
            }
            AlarmReceiver.ACTION_DAILY_REMINDER_SNOOZE -> {
                val config = DailyReminderStore.loadConfig(appCtx)
                val item = config.items.firstOrNull { it.id == itemId } ?: return
                val snoozeMs = DailyReminderEngine.computeSnoozeTriggerMillis(
                    System.currentTimeMillis(),
                    item.snoozeMinutes
                )
                scheduleExactOrInexact(appCtx, item, snoozeMs)
            }
            AlarmReceiver.ACTION_DAILY_REMINDER_DISMISS -> {
                // Notification already dismissed; no penalty or tracking recorded.
            }
        }
    }
}
