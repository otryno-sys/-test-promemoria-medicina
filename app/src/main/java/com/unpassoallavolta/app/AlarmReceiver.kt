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
        const val EXTRA_OPEN_MORNING = "open_morning_alarm"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return

        when (action) {
            ACTION_STOP_ALARM -> {
                AlarmSoundPlayer.stop()
                NotificationHelper.cancelMorningAlarmNotification(context)
            }

            ACTION_MORNING_ALARM -> {
                val userName = AlarmScheduler.getSavedUserName(context)
                AlarmSoundPlayer.start(context)
                NotificationHelper.showMorningAlarmNotification(context, userName)
                AlarmScheduler.rescheduleMorningAlarmForTomorrow(context)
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
        }
    }
}
