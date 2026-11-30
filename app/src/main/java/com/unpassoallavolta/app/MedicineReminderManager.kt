package com.unpassoallavolta.app

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.time.ZoneId

object MedicineReminderManager {
    private const val REQ_MED_TRIGGER_BASE = 3100 // 3100..3103
    private const val REQ_MED_EXPIRE_BASE = 3200  // 3200..3203
    private const val MAX_DOSE_SLOTS = 4

    const val EXTRA_DATE_KEY = "med_date_key"
    const val EXTRA_DOSE_INDEX = "med_dose_index"
    const val EXTRA_TIME_HHMM = "med_time_hhmm"
    const val EXTRA_SCHEDULED_MILLIS = "med_scheduled_millis"
    const val EXTRA_TOTAL_DOSES = "med_total_doses"
    const val EXTRA_NOTIF_ID = "med_notif_id"
    const val EXTRA_RESPONSE = "med_response"

    @Volatile
    var onConfirmationsUpdated: (() -> Unit)? = null

    fun syncConfigAndReschedule(
        context: Context,
        configJson: String,
        todayStatesJson: String?,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val fallbackDate = MedicineReminderStore.parseTodayDateKey(nowMillis, zoneId)
        val config = MedicineReminderStore.configFromJsonString(configJson, fallbackDate)
        MedicineReminderStore.saveConfig(context, config, zoneId)

        val parsedManual = MedicineReminderStore.parseManualStatesJson(todayStatesJson)
        if (parsedManual != null) {
            val (dateKey, statesMap) = parsedManual
            MedicineReminderStore.mergeManualStatesFromJs(context, dateKey, statesMap, nowMillis, zoneId)
            // Dismiss active notifications for doses already confirmed manually in JS
            statesMap.forEach { (doseIndex, status) ->
                if (status == MedicineDoseStatus.YES || status == MedicineDoseStatus.NO) {
                    dismissNotificationForDose(context, dateKey, doseIndex)
                }
            }
        }

        if (config.isActiveForNotifications()) {
            NotificationHelper.ensureMedicineChannel(context, config)
        }
        rescheduleAllFuture(context, nowMillis, zoneId)
    }

    fun refreshChannelAndReschedule(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val config = MedicineReminderStore.loadConfig(context, zoneId)
        if (config.isActiveForNotifications()) {
            NotificationHelper.ensureMedicineChannel(context, config)
        }
        rescheduleAllFuture(context, nowMillis, zoneId)
    }

    fun rescheduleAllFuture(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        cancelAllTriggerAlarms(context)
        val config = MedicineReminderStore.loadConfig(context, zoneId)
        if (!config.isActiveForNotifications()) {
            cancelAllActiveNotificationsAndExpiryAlarms(context)
            return
        }

        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeys(context, zoneId)
        val upcoming = MedicineReminderEngine.computeAllUpcomingDoses(config, nowMillis, answeredKeys, zoneId)
        upcoming.forEach { dose ->
            scheduleTriggerAlarm(context, dose)
        }
    }

    /**
     * Called on BOOT_COMPLETED, MY_PACKAGE_REPLACED, TIME_SET, TIMEZONE_CHANGED,
     * and SCHEDULE_EXACT_ALARM permission change.
     * Never recovers expired notifications (>= 30 min past scheduled time).
     */
    fun handleBootReschedule(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        cancelAllTriggerAlarms(context)
        cancelAllExpiryAlarms(context)

        val config = MedicineReminderStore.loadConfig(context, zoneId)
        if (!config.isActiveForNotifications()) {
            cancelAllActiveNotificationsAndExpiryAlarms(context)
            return
        }

        NotificationHelper.ensureMedicineChannel(context, config)

        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeys(context, zoneId)
        val deliveredKeys = MedicineReminderStore.getDeliveredOccurrenceKeys(context, nowMillis)
        val plan = MedicineReminderEngine.computeRebootPlan(
            config = config,
            nowMillis = nowMillis,
            answeredDoseKeys = answeredKeys,
            deliveredOccurrenceKeys = deliveredKeys,
            zoneId = zoneId
        )

        // Ensure any expired notifications are cancelled and never recovered
        plan.expiredSkipped.forEach { expiredDose ->
            dismissNotificationForDose(context, expiredDose.dateKey, expiredDose.doseIndex)
        }

        // Only deliver if strictly inside the 30-minute window, unanswered, and never delivered
        plan.deliverNow.forEach { activeDose ->
            deliverDoseNotification(context, config, activeDose, nowMillis)
        }

        // Schedule strictly future unanswered doses
        plan.scheduleFuture.forEach { futureDose ->
            scheduleTriggerAlarm(context, futureDose)
        }
    }

    fun handleAlarmTrigger(
        context: Context,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY) ?: return
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        if (doseIndex !in 0 until MAX_DOSE_SLOTS) return
        val timeHHMM = intent.getStringExtra(EXTRA_TIME_HHMM) ?: "08:30"
        val scheduledAtMillis = intent.getLongExtra(EXTRA_SCHEDULED_MILLIS, 0L)
        val totalDoses = intent.getIntExtra(EXTRA_TOTAL_DOSES, 1).coerceIn(1, MAX_DOSE_SLOTS)
        if (scheduledAtMillis <= 0L) return

        val dose = ScheduledDose(
            dateKey = dateKey,
            doseIndex = doseIndex,
            timeHHMM = timeHHMM,
            scheduledAtMillis = scheduledAtMillis,
            expiresAtMillis = scheduledAtMillis + MedicineReminderEngine.VALIDITY_WINDOW_MILLIS,
            totalDosesForDay = totalDoses
        )

        val config = MedicineReminderStore.loadConfig(context, zoneId)
        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeys(context, zoneId)
        val deliveredKeys = MedicineReminderStore.getDeliveredOccurrenceKeys(context, nowMillis)

        val evaluation = MedicineReminderEngine.evaluateTrigger(
            config = config,
            dose = dose,
            nowMillis = nowMillis,
            answeredDoseKeys = answeredKeys,
            deliveredOccurrenceKeys = deliveredKeys
        )

        when (evaluation) {
            TriggerEvaluation.SHOULD_SHOW -> {
                deliverDoseNotification(context, config, dose, nowMillis)
            }
            TriggerEvaluation.SKIP_TOO_EARLY -> {
                // Re-arm exact time without firing prematurely
                scheduleTriggerAlarm(context, dose)
                return
            }
            TriggerEvaluation.SKIP_EXPIRED,
            TriggerEvaluation.SKIP_ALREADY_ANSWERED -> {
                dismissNotificationForDose(context, dose.dateKey, dose.doseIndex)
            }
            TriggerEvaluation.SKIP_DISABLED,
            TriggerEvaluation.SKIP_NOT_DUE,
            TriggerEvaluation.SKIP_ALREADY_DELIVERED -> {
                // Do nothing for this occurrence
            }
        }

        // Schedule the next strictly future occurrence for this slot
        if (config.isActiveForNotifications()) {
            val after = maxOf(nowMillis, dose.scheduledAtMillis)
            val nextDose = MedicineReminderEngine.computeNextUpcomingDose(
                config = config,
                doseIndex = doseIndex,
                afterMillis = after,
                answeredDoseKeys = answeredKeys,
                zoneId = zoneId
            )
            if (nextDose != null) {
                scheduleTriggerAlarm(context, nextDose)
            }
        }
    }

    fun handleAlarmExpire(context: Context, intent: Intent) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY)
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1)

        if (notifId >= 0) {
            NotificationHelper.cancelNotification(context, notifId)
        }
        if (!dateKey.isNullOrBlank() && doseIndex >= 0) {
            val trackedId = MedicineReminderStore.consumeActiveNotificationId(
                context,
                MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
            )
            if (trackedId != null && trackedId != notifId) {
                NotificationHelper.cancelNotification(context, trackedId)
            }
        }
    }

    /**
     * Handles SÌ or NO button tap directly from the Android notification (even when the app is closed).
     */
    fun handleNotificationAction(
        context: Context,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY) ?: return
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        if (doseIndex !in 0 until MAX_DOSE_SLOTS) return
        val scheduledAtMillis = intent.getLongExtra(EXTRA_SCHEDULED_MILLIS, 0L)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1)
        val status = MedicineDoseStatus.fromWire(intent.getStringExtra(EXTRA_RESPONSE))
        if (status != MedicineDoseStatus.YES && status != MedicineDoseStatus.NO) return

        // Dismiss notification and cancel its expiry timer immediately
        if (notifId >= 0) {
            NotificationHelper.cancelNotification(context, notifId)
        }
        dismissNotificationForDose(context, dateKey, doseIndex)

        // Persist confirmation synchronously to SharedPreferences (survives process kill)
        MedicineReminderStore.recordResponse(
            context = context,
            dateKey = dateKey,
            doseIndex = doseIndex,
            status = status,
            source = "notification",
            respondedAtMillis = nowMillis,
            scheduledAtMillis = scheduledAtMillis,
            syncedToJs = false,
            zoneId = zoneId
        )

        // Ensure next future dose for this slot is scheduled (skipping the answered one)
        val config = MedicineReminderStore.loadConfig(context, zoneId)
        if (config.isActiveForNotifications()) {
            val answeredKeys = MedicineReminderStore.getAnsweredDoseKeys(context, zoneId)
            val nextDose = MedicineReminderEngine.computeNextUpcomingDose(
                config = config,
                doseIndex = doseIndex,
                afterMillis = nowMillis,
                answeredDoseKeys = answeredKeys,
                zoneId = zoneId
            )
            cancelTriggerAlarm(context, doseIndex)
            if (nextDose != null) {
                scheduleTriggerAlarm(context, nextDose)
            }
        }

        // Push live sync if MainActivity is currently open
        onConfirmationsUpdated?.invoke()
    }

    /**
     * Handles manual dose registration from inside the HTML app.
     * - If logged in the 30 min BEFORE scheduled time: cancels the pending trigger alarm.
     * - If logged in the 30 min AFTER scheduled time: dismisses the active notification & cancels expiry alarm.
     * - If cleared back to NONE before scheduled time: re-arms upcoming trigger alarm.
     */
    fun handleManualResponseFromApp(
        context: Context,
        dateKey: String,
        doseIndex: Int,
        statusWire: String,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        if (doseIndex !in 0 until MAX_DOSE_SLOTS) return
        if (MedicineReminderEngine.parseDateOrNull(dateKey) == null) return

        val config = MedicineReminderStore.loadConfig(context, zoneId)
        val scheduledDose = MedicineReminderEngine.getScheduledDose(dateKey, doseIndex, config, zoneId)
        val status = MedicineDoseStatus.fromWire(statusWire)

        MedicineReminderStore.recordResponse(
            context = context,
            dateKey = dateKey,
            doseIndex = doseIndex,
            status = status,
            source = "manual",
            respondedAtMillis = nowMillis,
            scheduledAtMillis = scheduledDose?.scheduledAtMillis ?: 0L,
            syncedToJs = true,
            zoneId = zoneId
        )

        if (status == MedicineDoseStatus.YES || status == MedicineDoseStatus.NO) {
            // Cancel active notification (30 min AFTER) and pending alarm (30 min BEFORE)
            dismissNotificationForDose(context, dateKey, doseIndex)
            cancelTriggerAlarm(context, doseIndex)
        }

        // Recompute next strictly future unanswered dose for this slot
        if (config.isActiveForNotifications()) {
            val answeredKeys = MedicineReminderStore.getAnsweredDoseKeys(context, zoneId)
            val nextDose = MedicineReminderEngine.computeNextUpcomingDose(
                config = config,
                doseIndex = doseIndex,
                afterMillis = nowMillis,
                answeredDoseKeys = answeredKeys,
                zoneId = zoneId
            )
            if (nextDose != null) {
                scheduleTriggerAlarm(context, nextDose)
            }
        }
    }

    fun getPermissionStatus(context: Context): JSONObject {
        val notificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val exactAlarmsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.canScheduleExactAlarms()
        } else {
            true
        }
        return JSONObject().apply {
            put("notificationsGranted", notificationsGranted)
            put("exactAlarmsGranted", exactAlarmsGranted)
            put("sdkInt", Build.VERSION.SDK_INT)
        }
    }

    private fun deliverDoseNotification(
        context: Context,
        config: MedicineScheduleConfig,
        dose: ScheduledDose,
        nowMillis: Long
    ) {
        val remaining = MedicineReminderEngine.remainingValidityMillis(nowMillis, dose.scheduledAtMillis)
        if (remaining <= 0L) return

        val notifId = MedicineReminderEngine.computeDeterministicNotificationId(dose.dateKey, dose.doseIndex)
        MedicineReminderStore.markOccurrenceDelivered(context, dose.occurrenceKey, nowMillis)
        MedicineReminderStore.trackActiveNotification(context, dose.doseKey, notifId)

        NotificationHelper.showMedicineReminderNotification(
            context = context,
            config = config,
            dose = dose,
            notifId = notifId,
            remainingMillis = remaining
        )

        scheduleExpiryAlarm(context, dose, notifId)
    }

    private fun scheduleTriggerAlarm(context: Context, dose: ScheduledDose) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_ALARM
            putExtra(EXTRA_DATE_KEY, dose.dateKey)
            putExtra(EXTRA_DOSE_INDEX, dose.doseIndex)
            putExtra(EXTRA_TIME_HHMM, dose.timeHHMM)
            putExtra(EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
            putExtra(EXTRA_TOTAL_DOSES, dose.totalDosesForDay)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            REQ_MED_TRIGGER_BASE + dose.doseIndex,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactOrFallback(am, dose.scheduledAtMillis, pi)
    }

    private fun scheduleExpiryAlarm(context: Context, dose: ScheduledDose, notifId: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_EXPIRE
            putExtra(EXTRA_DATE_KEY, dose.dateKey)
            putExtra(EXTRA_DOSE_INDEX, dose.doseIndex)
            putExtra(EXTRA_NOTIF_ID, notifId)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            REQ_MED_EXPIRE_BASE + dose.doseIndex,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactOrFallback(am, dose.expiresAtMillis, pi)
    }

    private fun scheduleExactOrFallback(am: AlarmManager, triggerAtMillis: Long, pi: PendingIntent) {
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (canExact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
                return
            } catch (_: SecurityException) {
            }
        }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
    }

    private fun cancelTriggerAlarm(context: Context, doseIndex: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_ALARM
        }
        val pi = PendingIntent.getBroadcast(
            context,
            REQ_MED_TRIGGER_BASE + doseIndex,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)
    }

    private fun cancelExpiryAlarm(context: Context, doseIndex: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_EXPIRE
        }
        val pi = PendingIntent.getBroadcast(
            context,
            REQ_MED_EXPIRE_BASE + doseIndex,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)
    }

    private fun dismissNotificationForDose(context: Context, dateKey: String, doseIndex: Int) {
        val doseKey = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
        val trackedId = MedicineReminderStore.consumeActiveNotificationId(context, doseKey)
        if (trackedId != null) {
            NotificationHelper.cancelNotification(context, trackedId)
        }
        val deterministicId = MedicineReminderEngine.computeDeterministicNotificationId(dateKey, doseIndex)
        NotificationHelper.cancelNotification(context, deterministicId)
        cancelExpiryAlarm(context, doseIndex)
    }

    private fun cancelAllTriggerAlarms(context: Context) {
        for (i in 0 until MAX_DOSE_SLOTS) {
            cancelTriggerAlarm(context, i)
        }
    }

    private fun cancelAllExpiryAlarms(context: Context) {
        for (i in 0 until MAX_DOSE_SLOTS) {
            cancelExpiryAlarm(context, i)
        }
    }

    private fun cancelAllActiveNotificationsAndExpiryAlarms(context: Context) {
        cancelAllExpiryAlarms(context)
        val active = MedicineReminderStore.getAllActiveNotificationIds(context)
        active.values.forEach { notifId ->
            NotificationHelper.cancelNotification(context, notifId)
        }
        MedicineReminderStore.clearAllActiveNotifications(context)
    }
}
