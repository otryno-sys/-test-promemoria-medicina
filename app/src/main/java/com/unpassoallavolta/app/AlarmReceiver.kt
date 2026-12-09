package com.unpassoallavolta.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

class AlarmReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "AlarmReceiver"
        const val ACTION_MORNING_ALARM = "com.unpassoallavolta.app.ACTION_MORNING_ALARM"
        const val ACTION_STOP_ALARM = "com.unpassoallavolta.app.ACTION_STOP_ALARM"
        const val ACTION_MOOD_MORNING = "com.unpassoallavolta.app.ACTION_MOOD_MORNING"
        const val ACTION_MOOD_AFTERNOON = "com.unpassoallavolta.app.ACTION_MOOD_AFTERNOON"
        const val ACTION_MOOD_EVENING = "com.unpassoallavolta.app.ACTION_MOOD_EVENING"
        const val ACTION_DAILY_REMINDER_TRIGGER = "com.unpassoallavolta.app.ACTION_DAILY_REMINDER_TRIGGER"
        const val ACTION_DAILY_REMINDER_DONE = "com.unpassoallavolta.app.ACTION_DAILY_REMINDER_DONE"
        const val ACTION_DAILY_REMINDER_SNOOZE = "com.unpassoallavolta.app.ACTION_DAILY_REMINDER_SNOOZE"
        const val ACTION_DAILY_REMINDER_DISMISS = "com.unpassoallavolta.app.ACTION_DAILY_REMINDER_DISMISS"
        const val EXTRA_OPEN_MORNING = "open_morning_alarm"
        const val EXTRA_MORNING_PHRASE = "morning_alarm_phrase"
        const val EXTRA_MORNING_USER_NAME = "morning_alarm_user_name"
        const val EXTRA_STOP_SOURCE = "morning_alarm_stop_source"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return

        when (action) {
            ACTION_STOP_ALARM -> {
                MorningAlarmPolicy.executeMorningAlarmStop(
                    onStopAudio = { AlarmSoundPlayer.stop() },
                    onReleaseWakeLock = { AlarmWakeLock.release() },
                    onCancelNotification = { NotificationHelper.cancelMorningAlarmNotification(context) },
                    onFinishActivity = { MorningAlarmActivity.finishIfRunning() }
                )
            }

            ACTION_MORNING_ALARM -> {
                val nowMs = System.currentTimeMillis()
                val (decision, scheduledMs) = AlarmScheduler.evaluateMorningAlarmTrigger(context, intent, nowMs)
                when (decision) {
                    ScheduledTriggerDecision.DELIVER -> {
                        AlarmScheduler.markMorningAlarmDelivered(context, scheduledMs, nowMs)
                        val readiness = NotificationHelper.checkMorningAlarmNotificationReadiness(context)
                        val fullScreenGranted = NotificationHelper.canUseFullScreenIntent(context)
                        if (readiness.canDeliver) {
                            AlarmWakeLock.acquireTemporary(context)
                        }
                        MorningAlarmPolicy.executeMorningAlarmTrigger(
                            readiness = readiness,
                            fullScreenGranted = fullScreenGranted,
                            onMarkReauth = { AlarmScheduler.markAlarmTriggeredRequiringAppLock(context) },
                            onPostNotification = {
                                val userName = AlarmScheduler.getSavedUserName(context)
                                val phrase = AlarmScheduler.nextMorningPhrase(context)
                                // Post notification BEFORE starting looping audio so audio never runs orphaned
                                NotificationHelper.showMorningAlarmNotification(context, userName, phrase)
                            },
                            onStartAudio = { AlarmSoundPlayer.start(context) },
                            onStopAudio = { AlarmSoundPlayer.stop() },
                            onRecordBlocked = { reason ->
                                AlarmScheduler.recordMorningAlarmBlocked(context, reason)
                                Log.w(TAG, "MORNING_ALARM_SKIPPED reason=${reason.wireValue}")
                            },
                            onClearBlocked = { AlarmScheduler.clearMorningAlarmBlocked(context) },
                            onReleaseWakeLock = { AlarmWakeLock.release() },
                            onRescheduleTomorrow = { AlarmScheduler.rescheduleMorningAlarmForTomorrow(context) }
                        )
                    }
                    ScheduledTriggerDecision.SKIP_DISABLED -> {
                        Log.d(TAG, "MORNING_ALARM_IGNORED decision=SKIP_DISABLED")
                        AlarmScheduler.cancelMorningAlarm(context)
                    }
                    ScheduledTriggerDecision.SKIP_EXPIRED,
                    ScheduledTriggerDecision.SKIP_TOO_EARLY,
                    ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED -> {
                        Log.w(TAG, "MORNING_ALARM_IGNORED decision=${decision.name} scheduledMs=${scheduledMs ?: -1L} nowMs=$nowMs")
                        AlarmScheduler.rescheduleMorningAlarmNextFuture(context)
                    }
                }
            }

            ACTION_MOOD_MORNING,
            ACTION_MOOD_AFTERNOON,
            ACTION_MOOD_EVENING -> {
                val nowMs = System.currentTimeMillis()
                val (decision, scheduledMs) = AlarmScheduler.evaluateMoodTrigger(context, action, intent, nowMs)
                when (decision) {
                    ScheduledTriggerDecision.DELIVER -> {
                        AlarmScheduler.markMoodSlotDelivered(context, action, scheduledMs, nowMs)
                        val lang = AlarmScheduler.getSavedLanguage(context)
                        when (action) {
                            ACTION_MOOD_MORNING -> NotificationHelper.showMoodNotification(
                                context,
                                2001,
                                NativeStrings.moodMorningTitle(lang),
                                NativeStrings.moodMorningBody(lang)
                            )
                            ACTION_MOOD_AFTERNOON -> NotificationHelper.showMoodNotification(
                                context,
                                2002,
                                NativeStrings.moodAfternoonTitle(lang),
                                NativeStrings.moodAfternoonBody(lang)
                            )
                            ACTION_MOOD_EVENING -> NotificationHelper.showMoodNotification(
                                context,
                                2003,
                                NativeStrings.moodEveningTitle(lang),
                                NativeStrings.moodEveningBody(lang)
                            )
                        }
                        AlarmScheduler.rescheduleMoodSlotForTomorrow(context, action)
                    }
                    ScheduledTriggerDecision.SKIP_DISABLED -> {
                        Log.d(TAG, "MOOD_IGNORED action=$action decision=SKIP_DISABLED")
                        AlarmScheduler.cancelMoodSlotByAction(context, action)
                    }
                    ScheduledTriggerDecision.SKIP_EXPIRED,
                    ScheduledTriggerDecision.SKIP_TOO_EARLY,
                    ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED -> {
                        Log.w(TAG, "MOOD_IGNORED action=$action decision=${decision.name} scheduledMs=${scheduledMs ?: -1L} nowMs=$nowMs")
                        AlarmScheduler.rescheduleMoodSlotNextFuture(context, action)
                    }
                }
            }

            ACTION_DAILY_REMINDER_TRIGGER -> {
                DailyReminderManager.handleAlarmTrigger(context, intent)
            }

            ACTION_DAILY_REMINDER_DONE,
            ACTION_DAILY_REMINDER_SNOOZE,
            ACTION_DAILY_REMINDER_DISMISS -> {
                DailyReminderManager.handleNotificationAction(context, action, intent)
            }
        }
    }
}
