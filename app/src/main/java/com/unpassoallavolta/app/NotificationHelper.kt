package com.unpassoallavolta.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.security.MessageDigest

object AlarmWakeLock {
    private const val TAG = "UnPassoAllaVolta:MorningAlarmTransition"
    const val MAX_TIMEOUT_MILLIS = 8_000L

    private var wakeLock: PowerManager.WakeLock? = null

    @Synchronized
    fun acquireTemporary(context: Context) {
        release()
        try {
            val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, TAG).apply {
                setReferenceCounted(false)
                acquire(MAX_TIMEOUT_MILLIS)
            }
            wakeLock = wl
        } catch (_: Exception) {
            wakeLock = null
        }
    }

    @Synchronized
    fun release() {
        try {
            val wl = wakeLock
            if (wl != null && wl.isHeld) {
                wl.release()
            }
        } catch (_: Exception) {
        } finally {
            wakeLock = null
        }
    }
}

enum class MorningAlarmBlockReason(val wireValue: String) {
    NONE("none"),
    POST_NOTIFICATIONS_DENIED("post_notifications_denied"),
    APP_NOTIFICATIONS_DISABLED("app_notifications_disabled"),
    ALARM_CHANNEL_DISABLED("alarm_channel_disabled"),
    ALARM_CHANNEL_GROUP_BLOCKED("alarm_channel_group_blocked"),
    NOTIFICATION_POST_FAILED("notification_post_failed")
}

data class MorningAlarmNotificationReadiness(
    val postNotificationsGranted: Boolean,
    val appNotificationsEnabled: Boolean,
    val alarmChannelEnabled: Boolean,
    val canDeliver: Boolean,
    val blockReason: MorningAlarmBlockReason
)

enum class NotificationPermissionAction(val wireValue: String) {
    ALREADY_GRANTED("already_granted"),
    REQUEST_SYSTEM_PROMPT("request_system_prompt"),
    OPEN_APP_NOTIFICATION_SETTINGS("open_app_notification_settings"),
    OPEN_ALARM_CHANNEL_SETTINGS("open_alarm_channel_settings")
}

enum class MorningAlarmTriggerOutcome {
    TRIGGERED,
    BLOCKED_NOTIFICATIONS,
    NOTIFICATION_POST_FAILED,
    AUDIO_START_FAILED
}

data class MorningAlarmTriggerResult(
    val outcome: MorningAlarmTriggerOutcome,
    val blockReason: MorningAlarmBlockReason,
    val notificationPosted: Boolean,
    val audioStarted: Boolean,
    val wakeLockReleased: Boolean,
    val rescheduledForTomorrow: Boolean
)

object MorningAlarmPolicy {
    fun isFullScreenIntentGranted(sdkInt: Int, systemCanUseFullScreenIntent: Boolean): Boolean {
        return if (sdkInt < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            true
        } else {
            systemCanUseFullScreenIntent
        }
    }

    fun shouldShowFullScreenPermissionBanner(
        sdkInt: Int,
        alarmEnabled: Boolean,
        systemCanUseFullScreenIntent: Boolean
    ): Boolean {
        return sdkInt >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && alarmEnabled && !systemCanUseFullScreenIntent
    }

    fun shouldShowNotificationDisabledBanner(
        alarmEnabled: Boolean,
        readiness: MorningAlarmNotificationReadiness
    ): Boolean {
        return alarmEnabled && !readiness.canDeliver
    }

    fun shouldHoldTransitionWakeLock(fullScreenGranted: Boolean): Boolean = fullScreenGranted

    /**
     * Evaluates whether the morning alarm notification can actually be shown to the user.
     * Kept pure and JVM-testable; strictly separate from SCHEDULE_EXACT_ALARM and USE_FULL_SCREEN_INTENT.
     */
    fun evaluateNotificationReadiness(
        sdkInt: Int,
        postNotificationsGranted: Boolean,
        appNotificationsEnabled: Boolean,
        alarmChannelImportance: Int,
        alarmChannelGroupBlocked: Boolean = false
    ): MorningAlarmNotificationReadiness {
        val runtimeGranted = if (sdkInt >= Build.VERSION_CODES.TIRAMISU) postNotificationsGranted else true
        val channelEnabled = if (sdkInt >= Build.VERSION_CODES.O) {
            alarmChannelImportance != NotificationManager.IMPORTANCE_NONE && !alarmChannelGroupBlocked
        } else {
            true
        }

        val reason = when {
            !runtimeGranted -> MorningAlarmBlockReason.POST_NOTIFICATIONS_DENIED
            !appNotificationsEnabled -> MorningAlarmBlockReason.APP_NOTIFICATIONS_DISABLED
            sdkInt >= Build.VERSION_CODES.O && alarmChannelGroupBlocked ->
                MorningAlarmBlockReason.ALARM_CHANNEL_GROUP_BLOCKED
            sdkInt >= Build.VERSION_CODES.O && alarmChannelImportance == NotificationManager.IMPORTANCE_NONE ->
                MorningAlarmBlockReason.ALARM_CHANNEL_DISABLED
            else -> MorningAlarmBlockReason.NONE
        }

        return MorningAlarmNotificationReadiness(
            postNotificationsGranted = runtimeGranted,
            appNotificationsEnabled = appNotificationsEnabled,
            alarmChannelEnabled = channelEnabled,
            canDeliver = reason == MorningAlarmBlockReason.NONE,
            blockReason = reason
        )
    }

    /**
     * Resolves the next action when the user asks to enable notifications:
     * - On Android 13+, uses the system runtime prompt only when it can still be displayed.
     * - On permanent denial (already requested and rationale not shown) or app-level toggle off,
     *   directs the user to Android app notification settings.
     * - If only CHANNEL_ALARM is disabled, directs the user to channel notification settings.
     */
    fun resolveNotificationPermissionAction(
        sdkInt: Int,
        postNotificationsGranted: Boolean,
        appNotificationsEnabled: Boolean,
        alarmChannelEnabled: Boolean,
        hasRequestedBefore: Boolean,
        shouldShowRationale: Boolean
    ): NotificationPermissionAction {
        if (sdkInt >= Build.VERSION_CODES.TIRAMISU && !postNotificationsGranted) {
            return if (!hasRequestedBefore || shouldShowRationale) {
                NotificationPermissionAction.REQUEST_SYSTEM_PROMPT
            } else {
                NotificationPermissionAction.OPEN_APP_NOTIFICATION_SETTINGS
            }
        }
        if (!appNotificationsEnabled) {
            return NotificationPermissionAction.OPEN_APP_NOTIFICATION_SETTINGS
        }
        if (sdkInt >= Build.VERSION_CODES.O && !alarmChannelEnabled) {
            return NotificationPermissionAction.OPEN_ALARM_CHANNEL_SETTINGS
        }
        return NotificationPermissionAction.ALREADY_GRANTED
    }

    /**
     * Hardened morning alarm trigger lifecycle:
     * 1. Never starts audio when notifications/channel are disabled.
     * 2. Posts the alarm notification BEFORE starting looping audio.
     * 3. Rolls back audio and releases wakelock on any posting or playback failure.
     * 4. Always reschedules tomorrow's alarm safely.
     */
    fun executeMorningAlarmTrigger(
        readiness: MorningAlarmNotificationReadiness,
        fullScreenGranted: Boolean,
        onMarkReauth: () -> Unit,
        onPostNotification: () -> Boolean,
        onStartAudio: () -> Unit,
        onStopAudio: () -> Unit,
        onRecordBlocked: (MorningAlarmBlockReason) -> Unit,
        onClearBlocked: () -> Unit,
        onReleaseWakeLock: () -> Unit,
        onRescheduleTomorrow: () -> Unit
    ): MorningAlarmTriggerResult {
        var wakeLockReleased = false
        var rescheduled = false

        fun releaseWakeLockOnce() {
            if (!wakeLockReleased) {
                wakeLockReleased = true
                try {
                    onReleaseWakeLock()
                } catch (_: Throwable) {
                }
            }
        }

        fun rescheduleSafely() {
            try {
                onRescheduleTomorrow()
                rescheduled = true
            } catch (_: Throwable) {
                rescheduled = false
            }
        }

        if (!readiness.canDeliver) {
            try {
                onRecordBlocked(readiness.blockReason)
            } catch (_: Throwable) {
            }
            releaseWakeLockOnce()
            rescheduleSafely()
            return MorningAlarmTriggerResult(
                outcome = MorningAlarmTriggerOutcome.BLOCKED_NOTIFICATIONS,
                blockReason = readiness.blockReason,
                notificationPosted = false,
                audioStarted = false,
                wakeLockReleased = wakeLockReleased,
                rescheduledForTomorrow = rescheduled
            )
        }

        val notificationPosted = try {
            onPostNotification()
        } catch (_: Throwable) {
            false
        }

        if (!notificationPosted) {
            try {
                onStopAudio()
            } catch (_: Throwable) {
            }
            try {
                onRecordBlocked(MorningAlarmBlockReason.NOTIFICATION_POST_FAILED)
            } catch (_: Throwable) {
            }
            releaseWakeLockOnce()
            rescheduleSafely()
            return MorningAlarmTriggerResult(
                outcome = MorningAlarmTriggerOutcome.NOTIFICATION_POST_FAILED,
                blockReason = MorningAlarmBlockReason.NOTIFICATION_POST_FAILED,
                notificationPosted = false,
                audioStarted = false,
                wakeLockReleased = wakeLockReleased,
                rescheduledForTomorrow = rescheduled
            )
        }

        try {
            onMarkReauth()
        } catch (_: Throwable) {
        }
        try {
            onClearBlocked()
        } catch (_: Throwable) {
        }

        try {
            onStartAudio()
        } catch (_: Throwable) {
            try {
                onStopAudio()
            } catch (_: Throwable) {
            }
            releaseWakeLockOnce()
            rescheduleSafely()
            return MorningAlarmTriggerResult(
                outcome = MorningAlarmTriggerOutcome.AUDIO_START_FAILED,
                blockReason = MorningAlarmBlockReason.NONE,
                notificationPosted = true,
                audioStarted = false,
                wakeLockReleased = wakeLockReleased,
                rescheduledForTomorrow = rescheduled
            )
        }

        if (!shouldHoldTransitionWakeLock(fullScreenGranted)) {
            releaseWakeLockOnce()
        }
        rescheduleSafely()
        return MorningAlarmTriggerResult(
            outcome = MorningAlarmTriggerOutcome.TRIGGERED,
            blockReason = MorningAlarmBlockReason.NONE,
            notificationPosted = true,
            audioStarted = true,
            wakeLockReleased = wakeLockReleased,
            rescheduledForTomorrow = rescheduled
        )
    }

    /**
     * Idempotent stop sequence for notification action, notification swipe (deleteIntent),
     * or in-app stop. Safe whether or not MorningAlarmActivity is open.
     */
    fun executeMorningAlarmStop(
        onStopAudio: () -> Unit,
        onReleaseWakeLock: () -> Unit,
        onCancelNotification: () -> Unit,
        onFinishActivity: () -> Unit
    ) {
        try {
            onStopAudio()
        } catch (_: Throwable) {
        }
        try {
            onReleaseWakeLock()
        } catch (_: Throwable) {
        }
        try {
            onCancelNotification()
        } catch (_: Throwable) {
        }
        try {
            onFinishActivity()
        } catch (_: Throwable) {
        }
    }

    /**
     * Complete cancel sequence when disabling the morning alarm from the app:
     * cancels future schedule, stops any active audio, clears notification, and closes MorningAlarmActivity.
     */
    fun executeMorningAlarmCancel(
        onCancelScheduledAlarm: () -> Unit,
        onStopAudio: () -> Unit,
        onReleaseWakeLock: () -> Unit,
        onCancelNotification: () -> Unit,
        onFinishActivity: () -> Unit
    ) {
        try {
            onCancelScheduledAlarm()
        } catch (_: Throwable) {
        }
        executeMorningAlarmStop(
            onStopAudio = onStopAudio,
            onReleaseWakeLock = onReleaseWakeLock,
            onCancelNotification = onCancelNotification,
            onFinishActivity = onFinishActivity
        )
    }
}

object AlarmSoundPlayer {
    private var ringtone: Ringtone? = null

    @Synchronized
    fun start(context: Context) {
        stop()
        try {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val rt = RingtoneManager.getRingtone(context.applicationContext, uri)
            if (rt != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    rt.isLooping = true
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    rt.audioAttributes = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                }
                rt.play()
                ringtone = rt
            }
        } catch (_: Exception) {
            ringtone = null
        }
    }

    @Synchronized
    fun stop() {
        try {
            ringtone?.stop()
        } catch (_: Exception) {
        }
        ringtone = null
        AlarmWakeLock.release()
    }
}

object NotificationHelper {
    private const val LEGACY_CHANNEL_ALARM_V1 = "un_passo_morning_alarm_v1"
    const val CHANNEL_ALARM = "un_passo_morning_alarm_v2"
    const val CHANNEL_MOOD = "un_passo_mood_reminders_v1"
    const val CHANNEL_DAILY_REMINDERS = "un_passo_daily_reminders_v1"
    private const val LEGACY_CHANNEL_MEDICINE_PREFIX = "un_passo_medicine_v1_"
    const val NOTIF_ID_ALARM = 1001
    const val REQ_MORNING_OPEN = 1001
    const val REQ_MORNING_STOP_ACTION = 1002
    const val REQ_MORNING_DELETE = 1003

    fun canUseFullScreenIntent(context: Context): Boolean {
        val systemAllowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.canUseFullScreenIntent()
        } else {
            true
        }
        return MorningAlarmPolicy.isFullScreenIntentGranted(Build.VERSION.SDK_INT, systemAllowed)
    }

    fun checkMorningAlarmNotificationReadiness(context: Context): MorningAlarmNotificationReadiness {
        try {
            ensureChannels(context)
        } catch (_: Throwable) {
        }
        val postGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val appEnabled = try {
            nm.areNotificationsEnabled()
        } catch (_: Throwable) {
            false
        }
        var channelImportance = NotificationManager.IMPORTANCE_HIGH
        var channelGroupBlocked = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = try {
                nm.getNotificationChannel(CHANNEL_ALARM)
            } catch (_: Throwable) {
                null
            }
            channelImportance = ch?.importance ?: NotificationManager.IMPORTANCE_NONE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && ch != null) {
                val groupId = ch.group
                if (!groupId.isNullOrBlank()) {
                    channelGroupBlocked = try {
                        nm.getNotificationChannelGroup(groupId)?.isBlocked == true
                    } catch (_: Throwable) {
                        false
                    }
                }
            }
        }
        return MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = Build.VERSION.SDK_INT,
            postNotificationsGranted = postGranted,
            appNotificationsEnabled = appEnabled,
            alarmChannelImportance = channelImportance,
            alarmChannelGroupBlocked = channelGroupBlocked
        )
    }

    fun cleanupLegacyMedicineChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notificationChannels
                .filter { it.id.startsWith(LEGACY_CHANNEL_MEDICINE_PREFIX) }
                .forEach { oldCh -> nm.deleteNotificationChannel(oldCh.id) }
        } catch (_: Throwable) {
        }
    }

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val lang = AlarmScheduler.getSavedLanguage(context)

            // Remove legacy v1 alarm channel that played duplicate sound alongside AlarmSoundPlayer
            try {
                if (nm.getNotificationChannel(LEGACY_CHANNEL_ALARM_V1) != null) {
                    nm.deleteNotificationChannel(LEGACY_CHANNEL_ALARM_V1)
                }
            } catch (_: Exception) {
            }

            val alarmChannel = NotificationChannel(
                CHANNEL_ALARM,
                NativeStrings.alarmChannelName(lang),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = NativeStrings.alarmChannelDesc(lang)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                enableVibration(true)
                // Audio is played once via AlarmSoundPlayer (USAGE_ALARM) to prevent double ringing
                setSound(null, null)
            }

            val moodChannel = NotificationChannel(
                CHANNEL_MOOD,
                NativeStrings.moodChannelName(lang),
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = NativeStrings.moodChannelDesc(lang)
            }

            val dailyRemindersChannel = NotificationChannel(
                CHANNEL_DAILY_REMINDERS,
                NativeStrings.dailyRemindersChannelName(lang),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = NativeStrings.dailyRemindersChannelDesc(lang)
                enableVibration(true)
            }

            nm.createNotificationChannel(alarmChannel)
            nm.createNotificationChannel(moodChannel)
            nm.createNotificationChannel(dailyRemindersChannel)
        }
    }

    fun cancelNotification(context: Context, notifId: Int) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(notifId)
        } catch (_: Throwable) {
        }
    }

    fun cancelDailyReminderNotification(context: Context, itemId: String, timeHHMM: String? = null) {
        if (!timeHHMM.isNullOrBlank()) {
            cancelNotification(context, DailyReminderEngine.notificationIdForOccurrence(itemId, timeHHMM))
        }
        cancelNotification(context, DailyReminderEngine.notificationIdFor(itemId))
    }

    fun showDailyReminderNotification(
        context: Context,
        item: DailyReminderItem,
        timeHHMM: String,
        lang: String
    ): Boolean {
        return try {
            ensureChannels(context)
            val occKey = DailyReminderEngine.occurrenceKey(item.id, timeHHMM)
            val notifId = DailyReminderEngine.notificationIdForOccurrence(item.id, timeHHMM)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val openPending = PendingIntent.getActivity(
                context,
                DailyReminderEngine.requestCodeForOccurrence(item.id, timeHHMM, 4),
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            fun actionPending(actionName: String, slotOffset: Int): PendingIntent {
                val i = Intent(context, AlarmReceiver::class.java).apply {
                    action = actionName
                    setPackage(context.packageName)
                    putExtra(DailyReminderManager.EXTRA_REMINDER_ID, item.id)
                    putExtra(DailyReminderManager.EXTRA_REMINDER_TIME, timeHHMM)
                    putExtra(DailyReminderManager.EXTRA_REMINDER_OCC_KEY, occKey)
                    putExtra(DailyReminderManager.EXTRA_REMINDER_TITLE, item.title)
                    putExtra(DailyReminderManager.EXTRA_REMINDER_SNOOZE_MIN, item.snoozeMinutes)
                }
                return PendingIntent.getBroadcast(
                    context,
                    DailyReminderEngine.requestCodeForOccurrence(item.id, timeHHMM, slotOffset),
                    i,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            }

            val donePending = actionPending(AlarmReceiver.ACTION_DAILY_REMINDER_DONE, 1)
            val snoozePending = actionPending(AlarmReceiver.ACTION_DAILY_REMINDER_SNOOZE, 2)
            val dismissPending = actionPending(AlarmReceiver.ACTION_DAILY_REMINDER_DISMISS, 3)

            val displayTitle = "${item.title} ($timeHHMM)"
            val title = NativeStrings.dailyReminderNotifTitle(lang, displayTitle)
            val body = NativeStrings.dailyReminderNotifBody(lang)

            val notif = NotificationCompat.Builder(context, CHANNEL_DAILY_REMINDERS)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .addAction(0, NativeStrings.dailyReminderActionDone(lang), donePending)
                .addAction(0, NativeStrings.dailyReminderActionSnooze(lang), snoozePending)
                .addAction(0, NativeStrings.dailyReminderActionDismiss(lang), dismissPending)
                .build()

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(notifId, notif)
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun showMorningAlarmNotification(context: Context, userName: String, phrase: String = ""): Boolean {
        return try {
            ensureChannels(context)
            val lang = AlarmScheduler.getSavedLanguage(context)
            val resolvedPhrase = phrase.ifBlank { AlarmScheduler.getCurrentOrFallbackMorningPhrase(context) }

            val openIntent = Intent(context, MorningAlarmActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
                putExtra(AlarmReceiver.EXTRA_MORNING_USER_NAME, userName)
                putExtra(AlarmReceiver.EXTRA_MORNING_PHRASE, resolvedPhrase)
            }
            val openPending = PendingIntent.getActivity(
                context,
                REQ_MORNING_OPEN,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val stopIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_STOP_ALARM
                putExtra(AlarmReceiver.EXTRA_STOP_SOURCE, "notification_action")
            }
            val stopPending = PendingIntent.getBroadcast(
                context,
                REQ_MORNING_STOP_ACTION,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            // On Android 14+, non-FGS ongoing notifications can still be swiped away by the user.
            // deleteIntent ensures swiping the notification stops looping alarm audio cleanly.
            val deleteIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_STOP_ALARM
                putExtra(AlarmReceiver.EXTRA_STOP_SOURCE, "notification_dismiss")
            }
            val deletePending = PendingIntent.getBroadcast(
                context,
                REQ_MORNING_DELETE,
                deleteIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val title = NativeStrings.morningGreeting(lang, userName)
            val body = NativeStrings.morningNotifBody(lang)

            val notif = NotificationCompat.Builder(context, CHANNEL_ALARM)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(0)
                .setOnlyAlertOnce(true)
                .setAutoCancel(false)
                .setOngoing(true)
                .setContentIntent(openPending)
                .setFullScreenIntent(openPending, true)
                .setDeleteIntent(deletePending)
                .addAction(0, NativeStrings.turnOffAlarm(lang), stopPending)
                .build()

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_ID_ALARM, notif)
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun cancelMorningAlarmNotification(context: Context) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(NOTIF_ID_ALARM)
        } catch (_: Throwable) {
        }
    }

    fun showMoodNotification(context: Context, notifId: Int, title: String, body: String) {
        try {
            ensureChannels(context)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val openPending = PendingIntent.getActivity(
                context,
                notifId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val notif = NotificationCompat.Builder(context, CHANNEL_MOOD)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .build()

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(notifId, notif)
        } catch (_: Throwable) {
        }
    }
}
