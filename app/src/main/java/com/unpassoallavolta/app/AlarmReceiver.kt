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
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return

        when (action) {
            ACTION_STOP_ALARM -> {
                AlarmSoundPlayer.stop()
                AlarmWakeLock.release()
                NotificationHelper.cancelMorningAlarmNotification(context)
                MorningAlarmActivity.finishIfRunning()
            }

            ACTION_MORNING_ALARM -> {
                val fullScreenGranted = NotificationHelper.canUseFullScreenIntent(context)
                var notificationPosted = false
                AlarmWakeLock.acquireTemporary(context)
                try {
                    val userName = AlarmScheduler.getSavedUserName(context)
                    val phrase = AlarmScheduler.nextMorningPhrase(context)
                    AlarmScheduler.markAlarmTriggeredRequiringAppLock(context)
                    AlarmSoundPlayer.start(context)
                    // Let Android launch MorningAlarmActivity via Full-Screen Intent without double starts
                    NotificationHelper.showMorningAlarmNotification(context, userName, phrase)
                    notificationPosted = true
                    AlarmScheduler.rescheduleMorningAlarmForTomorrow(context)
                } finally {
                    // Release immediately if Full-Screen Intent is not allowed or posting failed;
                    // otherwise MorningAlarmActivity releases it on launch (max 8s timeout safety net).
                    if (!notificationPosted || !MorningAlarmPolicy.shouldHoldTransitionWakeLock(fullScreenGranted)) {
                        AlarmWakeLock.release()
                    }
                }
            }

            ACTION_MOOD_MORNING -> {
                NotificationHelper.showMoodNotification(
                    context,
                    2001,
                    "Un piccolo pensiero per te",
                    "Come ti senti questa mattina? Tocca se ti va di annotarlo."
                )
                AlarmScheduler.rescheduleMoodSlotForTomorrow(context, action)
            }

            ACTION_MOOD_AFTERNOON -> {
                NotificationHelper.showMoodNotification(
                    context,
                    2002,
                    "Pausa pomeriggio",
                    "Come sta andando il pomeriggio? Un piccolo check senza fretta."
                )
                AlarmScheduler.rescheduleMoodSlotForTomorrow(context, action)
            }

            ACTION_MOOD_EVENING -> {
                NotificationHelper.showMoodNotification(
                    context,
                    2003,
                    "Prima di dormire",
                    "Come ti senti stasera? Annota un pensiero prima di riposare."
                )
                AlarmScheduler.rescheduleMoodSlotForTomorrow(context, action)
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
                    throw t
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
