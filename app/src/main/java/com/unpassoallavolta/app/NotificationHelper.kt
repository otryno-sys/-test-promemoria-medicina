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
    const val CHANNEL_MEDICINE_PREFIX = "un_passo_medicine_v1_"
    const val NOTIF_ID_ALARM = 1001
    const val REQ_MORNING_OPEN = 1001
    const val REQ_MORNING_STOP_ACTION = 1002
    const val REQ_MORNING_DELETE = 1003

    private val MEDICINE_VIBRATION_PATTERN = longArrayOf(0L, 250L, 150L, 250L)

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

    fun getActiveMedicineChannelId(context: Context): String {
        val v2Audio = MedicineReminderStore.loadTherapiesV2(context).toLegacyAudioShadow()
        return ensureMedicineChannel(context, v2Audio)
    }

    fun isMedicineChannelEnabled(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return try {
            val channelId = getActiveMedicineChannelId(context)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = nm.getNotificationChannel(channelId) ?: return false
            if (ch.importance == NotificationManager.IMPORTANCE_NONE) return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val groupId = ch.group
                if (!groupId.isNullOrBlank() && nm.getNotificationChannelGroup(groupId)?.isBlocked == true) {
                    return false
                }
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val en = AlarmScheduler.getSavedLanguage(context) == "en"

            // Remove legacy v1 alarm channel that played duplicate sound alongside AlarmSoundPlayer
            try {
                if (nm.getNotificationChannel(LEGACY_CHANNEL_ALARM_V1) != null) {
                    nm.deleteNotificationChannel(LEGACY_CHANNEL_ALARM_V1)
                }
            } catch (_: Exception) {
            }

            val alarmChannel = NotificationChannel(
                CHANNEL_ALARM,
                if (en) "Morning Alarm" else "Sveglia Buongiorno",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = if (en) {
                    "Gentle morning alarm for Un Passo Alla Volta"
                } else {
                    "Sveglia mattutina gentile di Un Passo Alla Volta"
                }
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                enableVibration(true)
                // Audio is played once via AlarmSoundPlayer (USAGE_ALARM) to prevent double ringing
                setSound(null, null)
            }

            val moodChannel = NotificationChannel(
                CHANNEL_MOOD,
                if (en) "Mood Reminders" else "Promemoria Umore",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = if (en) {
                    "Gentle reminders to note how you feel"
                } else {
                    "Promemoria gentili per annotare come ti senti"
                }
            }

            nm.createNotificationChannel(alarmChannel)
            nm.createNotificationChannel(moodChannel)
        }
        val v2Audio = MedicineReminderStore.loadTherapiesV2(context).toLegacyAudioShadow()
        ensureMedicineChannel(context, v2Audio)
    }

    fun computeMedicineChannelId(config: MedicineScheduleConfig): String {
        val raw = "${config.soundEnabled}|${config.vibrationEnabled}|${config.ringtoneUri}|priv"
        val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        val hex = digest.take(6).joinToString("") { "%02x".format(it) }
        return "$CHANNEL_MEDICINE_PREFIX$hex"
    }

    fun computeMedicineChannelId(audio: MedicineAudioConfig): String =
        computeMedicineChannelId(
            MedicineScheduleConfig(
                soundEnabled = audio.soundEnabled,
                vibrationEnabled = audio.vibrationEnabled,
                ringtoneUri = audio.ringtoneUri,
                ringtoneTitle = audio.ringtoneTitle
            )
        )

    fun resolveMedicineSoundUri(config: MedicineScheduleConfig): Uri? {
        if (!config.soundEnabled) return null
        if (config.ringtoneUri.isNotBlank()) {
            return try {
                Uri.parse(config.ringtoneUri)
            } catch (_: Exception) {
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            }
        }
        return RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    }

    fun ensureMedicineChannel(context: Context, audio: MedicineAudioConfig): String =
        ensureMedicineChannel(
            context,
            MedicineScheduleConfig(
                soundEnabled = audio.soundEnabled,
                vibrationEnabled = audio.vibrationEnabled,
                ringtoneUri = audio.ringtoneUri,
                ringtoneTitle = audio.ringtoneTitle
            )
        )

    fun ensureMedicineChannel(context: Context, config: MedicineScheduleConfig): String {
        val channelId = computeMedicineChannelId(config)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val en = AlarmScheduler.getSavedLanguage(context) == "en"
            val chName = if (en) "Medicine Reminders" else "Promemoria Medicinali"
            val chDesc = if (en) {
                "Medication reminders with Taken / Not taken confirmation"
            } else {
                "Promemoria per l'assunzione dei medicinali con conferma Assunta / Non assunta"
            }
            val existing = nm.getNotificationChannel(channelId)
            if (existing == null) {
                // Remove obsolete medicine channels when sound/vibration/ringtone settings change
                val prevId = MedicineReminderStore.getLastChannelId(context)
                if (!prevId.isNullOrBlank() && prevId != channelId && prevId.startsWith(CHANNEL_MEDICINE_PREFIX)) {
                    try {
                        nm.deleteNotificationChannel(prevId)
                    } catch (_: Exception) {
                    }
                }
                try {
                    nm.notificationChannels
                        .filter { it.id.startsWith(CHANNEL_MEDICINE_PREFIX) && it.id != channelId }
                        .forEach { oldCh -> nm.deleteNotificationChannel(oldCh.id) }
                } catch (_: Exception) {
                }

                val soundUri = resolveMedicineSoundUri(config)
                val channel = NotificationChannel(
                    channelId,
                    chName,
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = chDesc
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                    enableVibration(config.vibrationEnabled)
                    if (config.vibrationEnabled) {
                        vibrationPattern = MEDICINE_VIBRATION_PATTERN
                    } else {
                        vibrationPattern = longArrayOf(0L)
                    }
                    if (soundUri != null) {
                        setSound(
                            soundUri,
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        )
                    } else {
                        setSound(null, null)
                    }
                }
                nm.createNotificationChannel(channel)
            } else if (existing.name?.toString() != chName || existing.description != chDesc) {
                // Keep localized channel name/description in sync without changing channel settings
                try {
                    val updated = NotificationChannel(channelId, chName, existing.importance).apply {
                        description = chDesc
                    }
                    nm.createNotificationChannel(updated)
                } catch (_: Exception) {
                }
            }
            MedicineReminderStore.setLastChannelId(context, channelId)
        }
        return channelId
    }

    fun showMedicineReminderNotification(
        context: Context,
        config: MedicineScheduleConfig,
        dose: ScheduledDose,
        notifId: Int,
        remainingMillis: Long
    ): Boolean {
        if (remainingMillis <= 0L) {
            MedDebugLog.w(
                context,
                "NOTIF_SKIP_NON_POSITIVE_REMAINING notifId=$notifId doseKey=${dose.doseKey} remainingMs=$remainingMillis"
            )
            return false
        }
        return try {
            val en = AlarmScheduler.getSavedLanguage(context) == "en"
            val channelId = ensureMedicineChannel(context, config)
            val slotOffset = (notifId - 3000).coerceAtLeast(0)

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(AlarmReceiver.EXTRA_OPEN_MEDICINE_TAB, true)
            }
            val openPending = PendingIntent.getActivity(
                context,
                4000 + slotOffset,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val yesIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
                putExtra(MedicineReminderManager.EXTRA_DATE_KEY, dose.dateKey)
                putExtra(MedicineReminderManager.EXTRA_DOSE_INDEX, dose.doseIndex)
                putExtra(MedicineReminderManager.EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
                putExtra(MedicineReminderManager.EXTRA_NOTIF_ID, notifId)
                putExtra(MedicineReminderManager.EXTRA_RESPONSE, MedicineDoseStatus.YES.wireValue)
            }
            val yesPending = PendingIntent.getBroadcast(
                context,
                4100 + slotOffset,
                yesIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val noIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
                putExtra(MedicineReminderManager.EXTRA_DATE_KEY, dose.dateKey)
                putExtra(MedicineReminderManager.EXTRA_DOSE_INDEX, dose.doseIndex)
                putExtra(MedicineReminderManager.EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
                putExtra(MedicineReminderManager.EXTRA_NOTIF_ID, notifId)
                putExtra(MedicineReminderManager.EXTRA_RESPONSE, MedicineDoseStatus.NO.wireValue)
            }
            val noPending = PendingIntent.getBroadcast(
                context,
                4200 + slotOffset,
                noIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val title = if (dose.totalDosesForDay > 1) {
                if (en) "Medicine reminder · Dose ${dose.doseIndex + 1} (${dose.timeHHMM})"
                else "Promemoria medicina · Dose ${dose.doseIndex + 1} (${dose.timeHHMM})"
            } else {
                if (en) "Medicine reminder (${dose.timeHHMM})"
                else "Promemoria medicina (${dose.timeHHMM})"
            }
            val body = if (en) {
                "Did you take this dose? Choose YES or NO (valid for 30 minutes)."
            } else {
                "Hai assunto questa dose? Scegli SÌ o NO (valida per 30 minuti)."
            }

            val builder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(false)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter(remainingMillis)
                .setContentIntent(openPending)
                .addAction(0, if (en) "YES" else "SÌ", yesPending)
                .addAction(0, "NO", noPending)

            val soundUri = resolveMedicineSoundUri(config)
            if (soundUri != null) {
                builder.setSound(soundUri)
            } else {
                builder.setSound(null)
            }
            if (config.vibrationEnabled) {
                builder.setVibrate(MEDICINE_VIBRATION_PATTERN)
            } else {
                builder.setVibrate(longArrayOf(0L))
            }
            if (!config.soundEnabled && !config.vibrationEnabled) {
                builder.setSilent(true)
            }

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val appNotifsEnabled = nm.areNotificationsEnabled()
            val channelImportance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.getNotificationChannel(channelId)?.importance ?: -1
            } else {
                -1
            }
            MedDebugLog.d(
                context,
                "NOTIF_POST_ATTEMPT notifId=$notifId doseKey=${dose.doseKey} channelId=$channelId remainingMs=$remainingMillis appNotifsEnabled=$appNotifsEnabled channelImportance=$channelImportance"
            )
            nm.notify(notifId, builder.build())
            MedDebugLog.d(context, "NOTIF_POST_OK notifId=$notifId channelId=$channelId")
            true
        } catch (t: Throwable) {
            MedDebugLog.e(context, "NOTIF_POST_ERROR notifId=$notifId", t)
            false
        }
    }

    fun cancelNotification(context: Context, notifId: Int) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(notifId)
        } catch (_: Throwable) {
        }
    }

    /**
     * Shows a v2 per-medicine notification with strict lock-screen privacy:
     * - Private view (unlocked): shows medicine name, dose index (if multidose), time, and
     *   independent "Assunta"/"Taken" & "Non assunta"/"Not taken" actions.
     * - Public view (lock screen): generic localized reminder text with ZERO medicine name or dose details.
     */
    fun showMedicineReminderNotificationV2(
        context: Context,
        audio: MedicineAudioConfig,
        dose: ScheduledDoseV2,
        notifId: Int,
        remainingMillis: Long
    ): Boolean {
        if (remainingMillis <= 0L) {
            MedDebugLog.w(
                context,
                "NOTIF_V2_SKIP_NON_POSITIVE_REMAINING notifId=$notifId medId=${dose.medId} slot=${dose.medSlot} doseIdx=${dose.doseIndex} remainingMs=$remainingMillis"
            )
            return false
        }
        return try {
            val en = AlarmScheduler.getSavedLanguage(context) == "en"
            val audioShadow = MedicineScheduleConfig(
                soundEnabled = audio.soundEnabled,
                vibrationEnabled = audio.vibrationEnabled,
                ringtoneUri = audio.ringtoneUri,
                ringtoneTitle = audio.ringtoneTitle
            )
            val channelId = ensureMedicineChannel(context, audioShadow)

            val openReq = MedicineReminderEngine.computeOpenRequestCodeV2(dose.dateKey, dose.medSlot, dose.doseIndex)
            val yesReq = MedicineReminderEngine.computeYesRequestCodeV2(dose.dateKey, dose.medSlot, dose.doseIndex)
            val noReq = MedicineReminderEngine.computeNoRequestCodeV2(dose.dateKey, dose.medSlot, dose.doseIndex)

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(AlarmReceiver.EXTRA_OPEN_MEDICINE_TAB, true)
            }
            val openPending = PendingIntent.getActivity(
                context,
                openReq,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val yesIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
                putExtra(MedicineReminderManager.EXTRA_MED_ID, dose.medId)
                putExtra(MedicineReminderManager.EXTRA_MED_SLOT, dose.medSlot)
                putExtra(MedicineReminderManager.EXTRA_DATE_KEY, dose.dateKey)
                putExtra(MedicineReminderManager.EXTRA_DOSE_INDEX, dose.doseIndex)
                putExtra(MedicineReminderManager.EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
                putExtra(MedicineReminderManager.EXTRA_NOTIF_ID, notifId)
                putExtra(MedicineReminderManager.EXTRA_RESPONSE, MedicineDoseStatus.YES.wireValue)
            }
            val yesPending = PendingIntent.getBroadcast(
                context,
                yesReq,
                yesIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val noIntent = Intent(context, AlarmReceiver::class.java).apply {
                action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
                putExtra(MedicineReminderManager.EXTRA_MED_ID, dose.medId)
                putExtra(MedicineReminderManager.EXTRA_MED_SLOT, dose.medSlot)
                putExtra(MedicineReminderManager.EXTRA_DATE_KEY, dose.dateKey)
                putExtra(MedicineReminderManager.EXTRA_DOSE_INDEX, dose.doseIndex)
                putExtra(MedicineReminderManager.EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
                putExtra(MedicineReminderManager.EXTRA_NOTIF_ID, notifId)
                putExtra(MedicineReminderManager.EXTRA_RESPONSE, MedicineDoseStatus.NO.wireValue)
            }
            val noPending = PendingIntent.getBroadcast(
                context,
                noReq,
                noIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            // Generic lock-screen public version (NEVER exposes medicine name)
            val publicNotification = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(if (en) "Medicine reminder" else "Promemoria medicina")
                .setContentText(if (en) "Unlock to confirm your dose" else "Sblocca per confermare la dose")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(false)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter(remainingMillis)
                .setContentIntent(openPending)
                .build()

            val title = if (dose.totalDosesForMed > 1) {
                "${dose.medName} · Dose ${dose.doseIndex + 1} (${dose.timeHHMM})"
            } else {
                "${dose.medName} (${dose.timeHHMM})"
            }
            val body = if (en) {
                "Did you take this dose? Confirm Taken or Not taken (valid 30 min)."
            } else {
                "Hai assunto questa dose? Conferma Assunta o Non assunta (valida 30 min)."
            }

            val builder = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.drawable.ic_notif_leaf)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(publicNotification)
                .setAutoCancel(false)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter(remainingMillis)
                .setContentIntent(openPending)
                .addAction(0, if (en) "Taken" else "Assunta", yesPending)
                .addAction(0, if (en) "Not taken" else "Non assunta", noPending)

            val soundUri = resolveMedicineSoundUri(audioShadow)
            if (soundUri != null) {
                builder.setSound(soundUri)
            } else {
                builder.setSound(null)
            }
            if (audioShadow.vibrationEnabled) {
                builder.setVibrate(MEDICINE_VIBRATION_PATTERN)
            } else {
                builder.setVibrate(longArrayOf(0L))
            }
            if (!audioShadow.soundEnabled && !audioShadow.vibrationEnabled) {
                builder.setSilent(true)
            }

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val appNotifsEnabled = nm.areNotificationsEnabled()
            val channelImportance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.getNotificationChannel(channelId)?.importance ?: -1
            } else {
                -1
            }
            MedDebugLog.d(
                context,
                "NOTIF_V2_POST_ATTEMPT notifId=$notifId medId=${dose.medId} slot=${dose.medSlot} doseIdx=${dose.doseIndex} dateKey=${dose.dateKey} channelId=$channelId remainingMs=$remainingMillis appNotifsEnabled=$appNotifsEnabled channelImportance=$channelImportance"
            )
            nm.notify(notifId, builder.build())
            MedDebugLog.d(context, "NOTIF_V2_POST_OK notifId=$notifId medId=${dose.medId} slot=${dose.medSlot} doseIdx=${dose.doseIndex}")
            true
        } catch (t: Throwable) {
            MedDebugLog.e(context, "NOTIF_V2_POST_ERROR notifId=$notifId medId=${dose.medId}", t)
            false
        }
    }

    /**
     * Cancels legacy v1 notification action PendingIntents in range 4000..4269 for a given legacy notifId (3000..3069).
     */
    fun cancelLegacyActionPendingIntents(context: Context, legacyNotifId: Int) {
        if (legacyNotifId !in 3000..3069) return
        val slotOffset = legacyNotifId - 3000
        val openIntent = Intent(context, MainActivity::class.java)
        PendingIntent.getActivity(
            context,
            4000 + slotOffset,
            openIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()

        val confirmIntent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
        }
        PendingIntent.getBroadcast(
            context,
            4100 + slotOffset,
            confirmIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()
        PendingIntent.getBroadcast(
            context,
            4200 + slotOffset,
            confirmIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()
    }

    fun cancelV2ActionPendingIntents(context: Context, dateKey: String, medSlot: Int, doseIndex: Int) {
        if (medSlot !in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) return
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) return
        val openReq = MedicineReminderEngine.computeOpenRequestCodeV2(dateKey, medSlot, doseIndex)
        val yesReq = MedicineReminderEngine.computeYesRequestCodeV2(dateKey, medSlot, doseIndex)
        val noReq = MedicineReminderEngine.computeNoRequestCodeV2(dateKey, medSlot, doseIndex)

        val openIntent = Intent(context, MainActivity::class.java)
        PendingIntent.getActivity(
            context,
            openReq,
            openIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()

        val confirmIntent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_CONFIRM
        }
        PendingIntent.getBroadcast(
            context,
            yesReq,
            confirmIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()
        PendingIntent.getBroadcast(
            context,
            noReq,
            confirmIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )?.cancel()
    }

    fun showMorningAlarmNotification(context: Context, userName: String, phrase: String = ""): Boolean {
        return try {
            ensureChannels(context)
            val en = AlarmScheduler.getSavedLanguage(context) == "en"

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

            val title = when {
                en && userName.isNotBlank() -> "Good morning, $userName!"
                en -> "Good morning!"
                userName.isNotBlank() -> "Buongiorno, $userName!"
                else -> "Buongiorno!"
            }
            val body = if (en) {
                "Tap to turn off the alarm and read today's thought."
            } else {
                "Tocca per spegnere la sveglia e leggere il pensiero di oggi."
            }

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
                .addAction(0, if (en) "Turn off alarm" else "Spegni sveglia", stopPending)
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
