package com.unpassoallavolta.app

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_LOCALE_CHANGED) {
            NotificationHelper.ensureChannels(context)
            return
        }
        val source = when (action) {
            Intent.ACTION_BOOT_COMPLETED -> RescheduleTriggerSource.BOOT_COMPLETED
            Intent.ACTION_MY_PACKAGE_REPLACED -> RescheduleTriggerSource.PACKAGE_REPLACED
            Intent.ACTION_TIME_CHANGED -> RescheduleTriggerSource.TIME_CHANGED
            Intent.ACTION_TIMEZONE_CHANGED -> RescheduleTriggerSource.TIMEZONE_CHANGED
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> RescheduleTriggerSource.EXACT_ALARM_PERMISSION_CHANGED
            else -> return
        }
        val isBoot = source == RescheduleTriggerSource.BOOT_COMPLETED
        AlarmScheduler.rescheduleAllFromPrefs(context, isBoot = isBoot, source = source)
    }
}
