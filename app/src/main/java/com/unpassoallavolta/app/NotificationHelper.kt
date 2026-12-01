package com.unpassoallavolta.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationCompat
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

    fun shouldHoldTransitionWakeLock(fullScreenGranted: Boolean): Boolean = fullScreenGranted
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

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            // Remove legacy v1 alarm channel that played duplicate sound alongside AlarmSoundPlayer
            try {
                if (nm.getNotificationChannel(LEGACY_CHANNEL_ALARM_V1) != null) {
                    nm.deleteNotificationChannel(LEGACY_CHANNEL_ALARM_V1)
                }
            } catch (_: Exception) {
            }

            val alarmChannel = NotificationChannel(
                CHANNEL_ALARM,
                "Sveglia Buongiorno",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Sveglia mattutina gentile di Un Passo Alla Volta"
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                enableVibration(true)
                // Audio is played once via AlarmSoundPlayer (USAGE_ALARM) to prevent double ringing
                setSound(null, null)
            }

            val moodChannel = NotificationChannel(
                CHANNEL_MOOD,
                "Promemoria Umore",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Promemoria gentili per annotare come ti senti"
            }

            nm.createNotificationChannel(alarmChannel)
            nm.createNotificationChannel(moodChannel)
        }
        ensureMedicineChannel(context, MedicineReminderStore.loadConfig(context))
    }

    fun computeMedicineChannelId(config: MedicineScheduleConfig): String {
        val raw = "${config.soundEnabled}|${config.vibrationEnabled}|${config.ringtoneUri}"
        val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        val hex = digest.take(6).joinToString("") { "%02x".format(it) }
        return "$CHANNEL_MEDICINE_PREFIX$hex"
    }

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

    fun ensureMedicineChannel(context: Context, config: MedicineScheduleConfig): String {
        val channelId = computeMedicineChannelId(config)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
                    "Promemoria Medicinali",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Promemoria per l'assunzione dei medicinali con conferma SÌ / NO"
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
    ) {
        if (remainingMillis <= 0L) {
            MedDebugLog.w(
                context,
                "NOTIF_SKIP_NON_POSITIVE_REMAINING notifId=$notifId doseKey=${dose.doseKey} remainingMs=$remainingMillis"
            )
            return
        }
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
            "Promemoria medicina · Dose ${dose.doseIndex + 1} (${dose.timeHHMM})"
        } else {
            "Promemoria medicina (${dose.timeHHMM})"
        }
        val body = "Hai assunto questa dose? Scegli SÌ o NO (valida per 30 minuti)."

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
            .addAction(0, "SÌ", yesPending)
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
        try {
            nm.notify(notifId, builder.build())
            MedDebugLog.d(context, "NOTIF_POST_OK notifId=$notifId channelId=$channelId")
        } catch (t: Throwable) {
            MedDebugLog.e(context, "NOTIF_POST_ERROR notifId=$notifId channelId=$channelId", t)
            throw t
        }
    }

    fun cancelNotification(context: Context, notifId: Int) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(notifId)
    }

    fun showMorningAlarmNotification(context: Context, userName: String, phrase: String = "") {
        ensureChannels(context)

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
            1001,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_STOP_ALARM
        }
        val stopPending = PendingIntent.getBroadcast(
            context,
            1002,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (userName.isNotBlank()) "Buongiorno, $userName!" else "Buongiorno!"
        val body = "Tocca per spegnere la sveglia e leggere il pensiero di oggi."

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
            .addAction(0, "Spegni sveglia", stopPending)
            .build()

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID_ALARM, notif)
    }

    fun cancelMorningAlarmNotification(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(NOTIF_ID_ALARM)
    }

    fun showMoodNotification(context: Context, notifId: Int, title: String, body: String) {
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
    }
}
