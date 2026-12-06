package com.unpassoallavolta.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class AlarmReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_MORNING_ALARM = "com.unpassoallavolta.app.ACTION_MORNING_ALARM"
        const val ACTION_STOP_ALARM = "com.unpassoallavolta.app.ACTION_STOP_ALARM"
        const val ACTION_MOOD_MORNING = "com.unpassoallavolta.app.ACTION_MOOD_MORNING"
        const val ACTION_MOOD_AFTERNOON = "com.unpassoallavolta.app.ACTION_MOOD_AFTERNOON"
        const val ACTION_MOOD_EVENING = "com.unpassoallavolta.app.ACTION_MOOD_EVENING"
        const val ACTION_MEDICINE_ALARM = "com.unpassoallavolta.app.ACTION_MEDICINE_ALARM"
        const val ACTION_MEDICINE_EXPIRE = "com.unpassoallavolta.app.ACTION_MEDICINE_EXPIRE"
        const val ACTION_MEDICINE_CONFIRM = "com.unpassoallavolta.app.ACTION_MEDICINE_CONFIRM"
        const val EXTRA_OPEN_MORNING = "open_morning_alarm"
        const val EXTRA_OPEN_MEDICINE_TAB = "open_medicine_tab"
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
                                MedDebugLog.w(context, "MORNING_ALARM_SKIPPED reason=${reason.wireValue}")
                            },
                            onClearBlocked = { AlarmScheduler.clearMorningAlarmBlocked(context) },
                            onReleaseWakeLock = { AlarmWakeLock.release() },
                            onRescheduleTomorrow = { AlarmScheduler.rescheduleMorningAlarmForTomorrow(context) }
                        )
                    }
                    ScheduledTriggerDecision.SKIP_DISABLED -> {
                        MedDebugLog.d(context, "MORNING_ALARM_IGNORED decision=SKIP_DISABLED")
                        AlarmScheduler.cancelMorningAlarm(context)
                    }
                    ScheduledTriggerDecision.SKIP_EXPIRED,
                    ScheduledTriggerDecision.SKIP_TOO_EARLY,
                    ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED -> {
                        MedDebugLog.w(context, "MORNING_ALARM_IGNORED decision=${decision.name} scheduledMs=${scheduledMs ?: -1L} nowMs=$nowMs")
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
                        val en = AlarmScheduler.getSavedLanguage(context) == "en"
                        when (action) {
                            ACTION_MOOD_MORNING -> NotificationHelper.showMoodNotification(
                                context,
                                2001,
                                if (en) "A gentle thought for you" else "Un piccolo pensiero per te",
                                if (en) "How are you feeling this morning? Tap if you feel like noting it down." else "Come ti senti questa mattina? Tocca se ti va di annotarlo."
                            )
                            ACTION_MOOD_AFTERNOON -> NotificationHelper.showMoodNotification(
                                context,
                                2002,
                                if (en) "Afternoon pause" else "Pausa pomeriggio",
                                if (en) "How is your afternoon going? A gentle check-in with no rush." else "Come sta andando il pomeriggio? Un piccolo check senza fretta."
                            )
                            ACTION_MOOD_EVENING -> NotificationHelper.showMoodNotification(
                                context,
                                2003,
                                if (en) "Before sleep" else "Prima di dormire",
                                if (en) "How are you feeling tonight? Jot down a thought before resting." else "Come ti senti stasera? Annota un pensiero prima di riposare."
                            )
                        }
                        AlarmScheduler.rescheduleMoodSlotForTomorrow(context, action)
                    }
                    ScheduledTriggerDecision.SKIP_DISABLED -> {
                        MedDebugLog.d(context, "MOOD_IGNORED action=$action decision=SKIP_DISABLED")
                        AlarmScheduler.cancelMoodSlotByAction(context, action)
                    }
                    ScheduledTriggerDecision.SKIP_EXPIRED,
                    ScheduledTriggerDecision.SKIP_TOO_EARLY,
                    ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED -> {
                        MedDebugLog.w(context, "MOOD_IGNORED action=$action decision=${decision.name} scheduledMs=${scheduledMs ?: -1L} nowMs=$nowMs")
                        AlarmScheduler.rescheduleMoodSlotNextFuture(context, action)
                    }
                }
            }

            ACTION_MEDICINE_ALARM -> {
                val medId = intent.getStringExtra(MedicineReminderManager.EXTRA_MED_ID) ?: "legacy"
                val medSlot = intent.getIntExtra(MedicineReminderManager.EXTRA_MED_SLOT, -1)
                val dk = intent.getStringExtra(MedicineReminderManager.EXTRA_DATE_KEY) ?: "null"
                val idx = intent.getIntExtra(MedicineReminderManager.EXTRA_DOSE_INDEX, -1)
                val tm = intent.getStringExtra(MedicineReminderManager.EXTRA_TIME_HHMM) ?: "null"
                val schedMs = intent.getLongExtra(MedicineReminderManager.EXTRA_SCHEDULED_MILLIS, 0L)
                val nowMs = System.currentTimeMillis()
                val driftSec = if (schedMs > 0L) (nowMs - schedMs) / 1000L else -999999L
                MedDebugLog.d(
                    context,
                    "RECEIVER_RX action=ACTION_MEDICINE_ALARM medId=$medId slot=$medSlot dateKey=$dk doseIndex=$idx time=$tm scheduledMs=$schedMs nowMs=$nowMs driftSec=$driftSec"
                )
                try {
                    MedicineReminderManager.handleAlarmTrigger(context, intent)
                } catch (t: Throwable) {
                    MedDebugLog.e(context, "RECEIVER_MEDICINE_ERROR medId=$medId dateKey=$dk doseIndex=$idx", t)
                }
            }

            ACTION_MEDICINE_EXPIRE -> {
                MedicineReminderManager.handleAlarmExpire(context, intent)
            }

            ACTION_MEDICINE_CONFIRM -> {
                MedicineReminderManager.handleNotificationAction(context, intent)
            }
        }
    }
}
