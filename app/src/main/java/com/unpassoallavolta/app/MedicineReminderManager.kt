package com.unpassoallavolta.app

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

object MedicineReminderManager {
    // Legacy v1 requestCode ranges (cancelled cleanly once v2 takes over)
    private const val LEGACY_REQ_MED_TRIGGER_BASE = 3100 // 3100..3103
    private const val LEGACY_REQ_MED_EXPIRE_BASE = 3200  // 3200..3203
    private const val LEGACY_MAX_DOSE_SLOTS = 4

    const val EXTRA_MED_ID = "med_id"
    const val EXTRA_MED_SLOT = "med_slot"
    const val EXTRA_DATE_KEY = "med_date_key"
    const val EXTRA_DOSE_INDEX = "med_dose_index"
    const val EXTRA_TIME_HHMM = "med_time_hhmm"
    const val EXTRA_SCHEDULED_MILLIS = "med_scheduled_millis"
    const val EXTRA_TOTAL_DOSES = "med_total_doses"
    const val EXTRA_NOTIF_ID = "med_notif_id"
    const val EXTRA_RESPONSE = "med_response"

    @Volatile
    var onConfirmationsUpdated: (() -> Unit)? = null

    /**
     * Primary v2 sync entrypoint called from WebView JS (`syncMedicineTherapiesV2`).
     * Persists v2 therapies, merges manual today states without overwriting unsynced
     * notification confirmations, cleans up legacy v1 alarms/notifications, and arms all v2 alarms.
     */
    fun syncTherapiesAndRescheduleV2(
        context: Context,
        therapiesJson: String,
        todayStatesJson: String?,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        MedicineReminderStore.ensureMigratedToV2(context, zoneId)
        val fallbackDate = MedicineReminderStore.parseTodayDateKey(nowMillis, zoneId)
        val config = MedicineReminderStore.parseTherapiesFromJsonStringV2OrNull(therapiesJson, fallbackDate, context)
        if (config == null) {
            MedDebugLog.e(context, "THERAPIES_V2_PARSE_ABORT malformed JSON; preserving existing native therapies")
            return
        }
        MedDebugLog.d(context, "THERAPIES_V2_PARSED ${MedDebugLog.sanitizeTherapiesSummaryV2(config)}")
        MedicineReminderStore.saveTherapiesV2(context, config, zoneId)

        val parsedManual = MedicineReminderStore.parseManualStatesJsonV2(todayStatesJson, context)
        MedDebugLog.d(context, "TODAY_STATES_V2_PARSED ${MedDebugLog.sanitizeStatesSummaryV2(parsedManual)}")
        if (parsedManual != null) {
            val (dateKey, byMed) = parsedManual
            MedicineReminderStore.mergeManualStatesFromJsV2(context, dateKey, byMed, nowMillis, zoneId)
            byMed.forEach { (medId, doses) ->
                val medSlot = config.medicines.firstOrNull { it.id == medId }?.slotIndex ?: -1
                doses.forEach { (doseIndex, status) ->
                    if (status == MedicineDoseStatus.YES || status == MedicineDoseStatus.NO) {
                        dismissNotificationForDoseV2(context, dateKey, medId, medSlot, doseIndex)
                    }
                }
            }
        }

        // Clean up any leftover legacy v1 alarms and notifications once v2 is persisted
        cleanupLegacyV1AlarmsAndNotifications(context, nowMillis, zoneId)

        // Dismiss notifications belonging to inactive, deleted, muted, or rescheduled medicines/doses
        dismissNotificationsForInactiveMedicines(context, config, zoneId)

        if (config.hasAnyActiveNotifications()) {
            NotificationHelper.ensureMedicineChannel(context, config.audio)
        }
        rescheduleAllFuture(context, nowMillis, zoneId)
    }

    /**
     * Backward-compatible legacy sync entrypoint (`syncMedicineSchedule`).
     * Updates legacy shadow and delegates cleanly into v2 ONLY if v2 is not yet populated.
     */
    fun syncConfigAndReschedule(
        context: Context,
        configJson: String,
        todayStatesJson: String?,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val fallbackDate = MedicineReminderStore.parseTodayDateKey(nowMillis, zoneId)
        val config = MedicineReminderStore.configFromJsonString(configJson, fallbackDate, context)
        MedDebugLog.d(context, "CONFIG_LEGACY_PARSED ${MedDebugLog.sanitizeConfigSummary(config)}")
        MedicineReminderStore.saveConfig(context, config, zoneId)

        MedicineReminderStore.ensureMigratedToV2(context, zoneId)
        val activeV2 = if (!MedicineReminderStore.hasV2TherapiesSaved(context)) {
            val migratedV2 = MedicineReminderEngine.migrateLegacyConfigToV2(config, fallbackDate)
            MedicineReminderStore.saveTherapiesV2(context, migratedV2, zoneId)
            migratedV2
        } else {
            MedDebugLog.d(context, "CONFIG_LEGACY_SKIP_V2_OVERWRITE v2 therapies already persisted")
            MedicineReminderStore.loadTherapiesV2(context, zoneId)
        }

        val parsedManual = MedicineReminderStore.parseManualStatesJson(todayStatesJson, context)
        MedDebugLog.d(context, "TODAY_STATES_PARSED ${MedDebugLog.sanitizeStatesSummary(parsedManual)}")
        if (parsedManual != null) {
            val (dateKey, statesMap) = parsedManual
            val v2Map = mapOf(MedicineReminderEngine.LEGACY_MED_ID to statesMap)
            MedicineReminderStore.mergeManualStatesFromJsV2(context, dateKey, v2Map, nowMillis, zoneId)
            statesMap.forEach { (doseIndex, status) ->
                if (status == MedicineDoseStatus.YES || status == MedicineDoseStatus.NO) {
                    dismissNotificationForDoseV2(
                        context,
                        dateKey,
                        MedicineReminderEngine.LEGACY_MED_ID,
                        0,
                        doseIndex
                    )
                }
            }
        }

        cleanupLegacyV1AlarmsAndNotifications(context, nowMillis, zoneId)
        if (activeV2.hasAnyActiveNotifications()) {
            NotificationHelper.ensureMedicineChannel(context, activeV2.audio)
        }
        rescheduleAllFuture(context, nowMillis, zoneId)
    }

    fun refreshChannelAndReschedule(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        if (config.hasAnyActiveNotifications()) {
            NotificationHelper.ensureMedicineChannel(context, config.audio)
        }
        rescheduleAllFuture(context, nowMillis, zoneId)
    }

    fun rescheduleAllFuture(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        cancelAllTriggerAlarmsV2(context)
        cancelAllLegacyTriggerAlarms(context)

        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        val perm = getPermissionStatus(context)
        val canExact = perm.optBoolean("exactAlarmsGranted", false)
        val postNotif = perm.optBoolean("notificationsGranted", false)
        MedDebugLog.d(
            context,
            "V2_CONFIG_FLAGS enabled=${config.enabled} activeMeds=${config.activeMedicines().size} notifMeds=${config.activeMedicinesForNotifications().size}"
        )
        MedDebugLog.d(
            context,
            "PERMISSIONS sdk=${Build.VERSION.SDK_INT} canScheduleExactAlarms=$canExact postNotifGranted=$postNotif zone=${zoneId.id} nowMs=$nowMillis"
        )
        if (!config.hasAnyActiveNotifications()) {
            MedDebugLog.w(context, "RESCHEDULE_V2_ABORT inactive (enabled=${config.enabled})")
            cancelAllActiveNotificationsAndExpiryAlarmsV2(context)
            return
        }

        val todayDate = MedicineReminderStore.parseTodayDateKey(nowMillis, zoneId)
        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeysV2(context, zoneId)
        val answeredTodayCount = answeredKeys.count { it.startsWith("$todayDate|") }
        val upcoming = MedicineReminderEngine.computeAllUpcomingDosesV2(config, nowMillis, answeredKeys, zoneId)
        MedDebugLog.d(
            context,
            "UPCOMING_V2_COMPUTED count=${upcoming.size} today=$todayDate answeredTodayCount=$answeredTodayCount totalAnswered=${answeredKeys.size}"
        )
        upcoming.forEach { dose ->
            scheduleTriggerAlarmV2(context, dose)
        }
    }

    /**
     * Called on BOOT_COMPLETED, MY_PACKAGE_REPLACED, TIME_SET, TIMEZONE_CHANGED,
     * and SCHEDULE_EXACT_ALARM permission change (delegated from AlarmScheduler.kt).
     * Never recovers expired notifications (>= 30 min past scheduled time).
     */
    fun handleBootReschedule(
        context: Context,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
        isBoot: Boolean = false,
        deliverInWindow: Boolean = isBoot
    ) {
        cancelAllTriggerAlarmsV2(context)
        cancelAllExpiryAlarmsV2(context)
        cleanupLegacyV1AlarmsAndNotifications(context, nowMillis, zoneId)

        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        if (!config.hasAnyActiveNotifications()) {
            cancelAllActiveNotificationsAndExpiryAlarmsV2(context)
            return
        }

        NotificationHelper.ensureMedicineChannel(context, config.audio)

        if (isBoot) {
            // Android clears the notification shade on device reboot; reset tracked shade records
            // and allow in-window unanswered doses to be restored cleanly.
            MedicineReminderStore.clearAllActiveNotificationsV2(context)
        }

        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeysV2(context, zoneId)
        val deliveredKeys = if (isBoot) emptySet() else MedicineReminderStore.getDeliveredOccurrenceKeysV2(context, nowMillis)
        val plan = MedicineReminderEngine.computeRebootPlanV2(
            config = config,
            nowMillis = nowMillis,
            answeredDoseKeys = answeredKeys,
            deliveredOccurrenceKeys = deliveredKeys,
            zoneId = zoneId
        )

        // Ensure any expired notifications are cancelled and never recovered
        plan.expiredSkipped.forEach { expiredDose ->
            dismissNotificationForDoseV2(
                context,
                expiredDose.dateKey,
                expiredDose.medId,
                expiredDose.medSlot,
                expiredDose.doseIndex
            )
        }

        // Only deliver in-window doses on device reboot (when OS cleared the shade).
        // Never fire retroactive deliveries on manual clock/timezone changes or app updates.
        if (deliverInWindow) {
            plan.deliverNow.forEach { activeDose ->
                deliverDoseNotificationV2(context, config.audio, activeDose, nowMillis)
            }
        }

        // For non-boot events (TIME_CHANGED, TIMEZONE_CHANGED, MY_PACKAGE_REPLACED, exact-alarm change),
        // re-arm expiry alarms for active notifications that remained in the shade (and dismiss expired/stale ones).
        if (!isBoot) {
            rearmOrDismissTrackedNotificationsAfterReschedule(context, config, answeredKeys, nowMillis, zoneId)
        }

        // Schedule strictly future unanswered doses
        plan.scheduleFuture.forEach { futureDose ->
            scheduleTriggerAlarmV2(context, futureDose)
        }
    }

    /**
     * Handles both v2 trigger intents and any stray legacy v1 trigger intents.
     * Performs idempotent coalescing across all active medicines so simultaneous or nearby
     * doses inside the 30-minute validity window are delivered reliably without duplicates.
     */
    fun handleAlarmTrigger(
        context: Context,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY)
        if (dateKey == null) {
            MedDebugLog.w(context, "TRIGGER_ABORT missing EXTRA_DATE_KEY")
            return
        }
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
            MedDebugLog.w(context, "TRIGGER_ABORT invalid doseIndex=$doseIndex dateKey=$dateKey")
            return
        }
        val scheduledAtMillis = intent.getLongExtra(EXTRA_SCHEDULED_MILLIS, 0L)
        if (scheduledAtMillis <= 0L) {
            MedDebugLog.w(context, "TRIGGER_ABORT invalid scheduledAtMillis=$scheduledAtMillis dateKey=$dateKey doseIdx=$doseIndex")
            return
        }

        val rawMedId = intent.getStringExtra(EXTRA_MED_ID)
        val isLegacyTrigger = rawMedId.isNullOrBlank()
        val medId = if (isLegacyTrigger) MedicineReminderEngine.LEGACY_MED_ID else rawMedId!!
        if (isLegacyTrigger) {
            cancelLegacyTriggerAlarm(context, doseIndex)
        }

        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        val med = config.medicines.firstOrNull { it.id == medId }
        val medSlot = intent.getIntExtra(EXTRA_MED_SLOT, med?.slotIndex ?: -1)
        val timeHHMM = intent.getStringExtra(EXTRA_TIME_HHMM) ?: med?.doseTimes?.getOrNull(doseIndex) ?: "08:30"
        val totalDoses = intent.getIntExtra(EXTRA_TOTAL_DOSES, med?.doseTimes?.size ?: 1)
            .coerceIn(1, MedicineReminderEngine.MAX_DOSES_PER_MEDICINE)

        val answeredKeys = MedicineReminderStore.getAnsweredDoseKeysV2(context, zoneId)
        var deliveredKeys = MedicineReminderStore.getDeliveredOccurrenceKeysV2(context, nowMillis)
        val slotsToRearm = linkedMapOf<Pair<String, Int>, Long>()
        var rearmedEarlyReturn = false
        var shouldRunCoalescing = false

        try {
            if (med != null && medSlot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                val primaryDose = ScheduledDoseV2(
                    medId = med.id,
                    medSlot = medSlot,
                    medName = med.name,
                    dateKey = dateKey,
                    doseIndex = doseIndex,
                    timeHHMM = timeHHMM,
                    scheduledAtMillis = scheduledAtMillis,
                    expiresAtMillis = scheduledAtMillis + MedicineReminderEngine.VALIDITY_WINDOW_MILLIS,
                    totalDosesForMed = totalDoses
                )
                val evaluation = MedicineReminderEngine.evaluateTriggerV2(
                    config = config,
                    dose = primaryDose,
                    nowMillis = nowMillis,
                    answeredDoseKeys = answeredKeys,
                    deliveredOccurrenceKeys = deliveredKeys
                )
                val remainingMs = MedicineReminderEngine.remainingValidityMillis(nowMillis, primaryDose.scheduledAtMillis)
                MedDebugLog.d(
                    context,
                    "TRIGGER_V2_EVAL result=${evaluation.name} medId=${primaryDose.medId} slot=${primaryDose.medSlot} doseIdx=${primaryDose.doseIndex} dateKey=${primaryDose.dateKey} time=${primaryDose.timeHHMM} driftSec=${(nowMillis - primaryDose.scheduledAtMillis) / 1000L} answered=${answeredKeys.contains(primaryDose.doseKey)} delivered=${deliveredKeys.contains(primaryDose.occurrenceKey)} remainingMs=$remainingMs"
                )
                when (evaluation) {
                    TriggerEvaluation.SHOULD_SHOW -> {
                        shouldRunCoalescing = true
                        if (deliverDoseNotificationV2(context, config.audio, primaryDose, nowMillis)) {
                            deliveredKeys = deliveredKeys + primaryDose.occurrenceKey
                        }
                    }
                    TriggerEvaluation.SKIP_TOO_EARLY -> {
                        scheduleTriggerAlarmV2(context, primaryDose)
                        rearmedEarlyReturn = true
                        return
                    }
                    TriggerEvaluation.SKIP_EXPIRED,
                    TriggerEvaluation.SKIP_ALREADY_ANSWERED -> {
                        dismissNotificationForDoseV2(context, primaryDose.dateKey, primaryDose.medId, primaryDose.medSlot, primaryDose.doseIndex)
                    }
                    TriggerEvaluation.SKIP_DISABLED,
                    TriggerEvaluation.SKIP_NOT_DUE,
                    TriggerEvaluation.SKIP_ALREADY_DELIVERED -> {
                        // No-op for primary occurrence
                    }
                }
                if (med.isActiveForNotifications()) {
                    slotsToRearm[med.id to doseIndex] = maxOf(nowMillis, scheduledAtMillis)
                }
            } else {
                MedDebugLog.w(context, "TRIGGER_V2_SKIP unknownOrInactive medId=$medId slot=$medSlot")
            }

            // Idempotent coalescing: only run when a legitimate in-window trigger fired.
            // Expired/stale triggers (e.g. after manual clock advance) must never trigger coalesced bursts.
            if (shouldRunCoalescing) {
                val coalescedDue = MedicineReminderEngine.computeCoalescedDueDosesV2(
                    config = config,
                    nowMillis = nowMillis,
                    answeredDoseKeys = answeredKeys,
                    deliveredOccurrenceKeys = deliveredKeys,
                    zoneId = zoneId
                )
                if (coalescedDue.isNotEmpty()) {
                    MedDebugLog.d(context, "TRIGGER_V2_COALESCE count=${coalescedDue.size}")
                    coalescedDue.forEach { extraDose ->
                        if (deliverDoseNotificationV2(context, config.audio, extraDose, nowMillis)) {
                            deliveredKeys = deliveredKeys + extraDose.occurrenceKey
                        }
                        val slotKey = extraDose.medId to extraDose.doseIndex
                        val prevAfter = slotsToRearm[slotKey] ?: 0L
                        slotsToRearm[slotKey] = maxOf(prevAfter, nowMillis, extraDose.scheduledAtMillis)
                    }
                }
            }
        } finally {
            // Always re-arm next strictly future occurrence even if a notification delivery failed
            if (!rearmedEarlyReturn && config.hasAnyActiveNotifications()) {
                if (med != null && med.isActiveForNotifications() && !slotsToRearm.containsKey(med.id to doseIndex)) {
                    slotsToRearm[med.id to doseIndex] = maxOf(nowMillis, scheduledAtMillis)
                }
                slotsToRearm.forEach { (slotPair, afterForSlot) ->
                    val (mId, dIdx) = slotPair
                    val nextDose = MedicineReminderEngine.computeNextUpcomingDoseV2(
                        config = config,
                        medId = mId,
                        doseIndex = dIdx,
                        afterMillis = afterForSlot,
                        answeredDoseKeys = answeredKeys,
                        zoneId = zoneId
                    )
                    if (nextDose != null) {
                        scheduleTriggerAlarmV2(context, nextDose)
                    }
                }
            }
        }
    }

    fun handleAlarmExpire(context: Context, intent: Intent) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY)
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1)
        val rawMedId = intent.getStringExtra(EXTRA_MED_ID)
        val medSlot = intent.getIntExtra(EXTRA_MED_SLOT, -1)

        if (notifId >= 0) {
            NotificationHelper.cancelNotification(context, notifId)
            if (notifId in 3000..3069) {
                NotificationHelper.cancelLegacyActionPendingIntents(context, notifId)
            }
        }
        if (!dateKey.isNullOrBlank() && doseIndex >= 0) {
            if (!rawMedId.isNullOrBlank()) {
                val doseKey = MedicineReminderEngine.buildDoseKeyV2(dateKey, rawMedId, doseIndex)
                val trackedId = MedicineReminderStore.consumeActiveNotificationIdV2(context, doseKey)
                if (trackedId != null && trackedId != notifId) {
                    NotificationHelper.cancelNotification(context, trackedId)
                }
                if (medSlot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                    NotificationHelper.cancelV2ActionPendingIntents(context, dateKey, medSlot, doseIndex)
                }
            } else {
                // Legacy v1 expiry intent
                val legacyDoseKey = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
                val trackedLegacy = MedicineReminderStore.consumeActiveNotificationId(context, legacyDoseKey)
                if (trackedLegacy != null) {
                    NotificationHelper.cancelNotification(context, trackedLegacy)
                    NotificationHelper.cancelLegacyActionPendingIntents(context, trackedLegacy)
                }
                val trackedV2 = MedicineReminderStore.consumeActiveNotificationIdV2(
                    context,
                    MedicineReminderEngine.buildDoseKeyV2(dateKey, MedicineReminderEngine.LEGACY_MED_ID, doseIndex)
                )
                if (trackedV2 != null && trackedV2 != notifId) {
                    NotificationHelper.cancelNotification(context, trackedV2)
                }
            }
        }
    }

    /**
     * Handles "Assunta" (yes) or "Non assunta" (no) action taps directly from Android notifications
     * (works both when the app is closed and for any legacy v1 notification still in the shade).
     */
    fun handleNotificationAction(
        context: Context,
        intent: Intent,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val dateKey = intent.getStringExtra(EXTRA_DATE_KEY) ?: return
        val doseIndex = intent.getIntExtra(EXTRA_DOSE_INDEX, -1)
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) return
        val scheduledAtMillis = intent.getLongExtra(EXTRA_SCHEDULED_MILLIS, 0L)
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, -1)
        val status = MedicineDoseStatus.fromWire(intent.getStringExtra(EXTRA_RESPONSE))
        if (status != MedicineDoseStatus.YES && status != MedicineDoseStatus.NO) return

        val rawMedId = intent.getStringExtra(EXTRA_MED_ID)
        val isLegacyAction = rawMedId.isNullOrBlank()
        val medId = if (isLegacyAction) MedicineReminderEngine.LEGACY_MED_ID else rawMedId!!

        MedicineReminderStore.ensureMigratedToV2(context, zoneId)
        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        val med = config.medicines.firstOrNull { it.id == medId }
        val medSlot = intent.getIntExtra(EXTRA_MED_SLOT, med?.slotIndex ?: -1)

        // Dismiss the tapped notification immediately (both v2 and legacy shadow if applicable)
        if (notifId >= 0) {
            NotificationHelper.cancelNotification(context, notifId)
            if (notifId in 3000..3069) {
                NotificationHelper.cancelLegacyActionPendingIntents(context, notifId)
            }
        }
        dismissNotificationForDoseV2(context, dateKey, medId, medSlot, doseIndex)
        if (medId == MedicineReminderEngine.LEGACY_MED_ID) {
            dismissLegacyNotificationForDose(context, dateKey, doseIndex)
        }

        // Guard against stale notification actions after doseTimes were edited mid-day
        if (scheduledAtMillis > 0L && med != null && med.isActiveForNotifications()) {
            val currentDose = MedicineReminderEngine.getScheduledDoseV2(dateKey, medId, doseIndex, config, zoneId)
            if (currentDose == null || currentDose.scheduledAtMillis != scheduledAtMillis) {
                MedDebugLog.w(
                    context,
                    "ACTION_V2_STALE_SCHEDULE_SKIP dateKey=$dateKey medId=$medId doseIdx=$doseIndex intentSched=$scheduledAtMillis currentSched=${currentDose?.scheduledAtMillis}"
                )
                return
            }
        }

        // Prevent duplicate or stale overwrite if a legacy v1 notification is tapped after v2 already recorded a response
        val doseKey = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
        val existing = MedicineReminderStore.getAllResponsesV2(context, zoneId)[doseKey]
        if (isLegacyAction && existing != null && (existing.status == MedicineDoseStatus.YES || existing.status == MedicineDoseStatus.NO)) {
            MedDebugLog.d(context, "LEGACY_ACTION_DEDUP_SKIP dateKey=$dateKey medId=$medId doseIdx=$doseIndex")
            onConfirmationsUpdated?.invoke()
            return
        }

        // Persist confirmation synchronously to SharedPreferences (survives process kill)
        MedicineReminderStore.recordResponseV2(
            context = context,
            dateKey = dateKey,
            medId = medId,
            doseIndex = doseIndex,
            status = status,
            source = "notification",
            respondedAtMillis = nowMillis,
            scheduledAtMillis = scheduledAtMillis,
            syncedToJs = false,
            zoneId = zoneId
        )

        MedDebugLog.d(context, "ACTION_V2_RECORDED dateKey=$dateKey medId=$medId slot=$medSlot doseIdx=$doseIndex legacy=$isLegacyAction")

        // Ensure next future dose for this medicine+dose slot is scheduled (skipping the answered one)
        if (config.enabled && med != null && med.isActiveForNotifications()) {
            val answeredKeys = MedicineReminderStore.getAnsweredDoseKeysV2(context, zoneId)
            val nextDose = MedicineReminderEngine.computeNextUpcomingDoseV2(
                config = config,
                medId = med.id,
                doseIndex = doseIndex,
                afterMillis = nowMillis,
                answeredDoseKeys = answeredKeys,
                zoneId = zoneId
            )
            cancelTriggerAlarmV2(context, med.slotIndex, doseIndex)
            if (nextDose != null) {
                scheduleTriggerAlarmV2(context, nextDose)
            }
        }

        onConfirmationsUpdated?.invoke()
    }

    /**
     * Handles manual dose registration from inside the HTML app for a specific [medId] and [doseIndex].
     */
    fun handleManualResponseFromAppV2(
        context: Context,
        dateKey: String,
        medId: String,
        doseIndex: Int,
        statusWire: String,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) return
        if (MedicineReminderEngine.parseDateOrNull(dateKey) == null) return
        val cleanMedId = MedicineReminderEngine.sanitizeMedicineId(medId, "")
        if (cleanMedId.isBlank()) return

        val config = MedicineReminderStore.loadTherapiesV2(context, zoneId)
        val med = config.medicines.firstOrNull { it.id == cleanMedId }
        val scheduledDose = MedicineReminderEngine.getScheduledDoseV2(dateKey, cleanMedId, doseIndex, config, zoneId)
        val status = MedicineDoseStatus.fromWire(statusWire)

        MedicineReminderStore.recordResponseV2(
            context = context,
            dateKey = dateKey,
            medId = cleanMedId,
            doseIndex = doseIndex,
            status = status,
            source = "manual",
            respondedAtMillis = nowMillis,
            scheduledAtMillis = scheduledDose?.scheduledAtMillis ?: 0L,
            syncedToJs = true,
            zoneId = zoneId
        )

        val slot = med?.slotIndex ?: -1
        if (status == MedicineDoseStatus.YES || status == MedicineDoseStatus.NO) {
            dismissNotificationForDoseV2(context, dateKey, cleanMedId, slot, doseIndex)
            if (cleanMedId == MedicineReminderEngine.LEGACY_MED_ID) {
                dismissLegacyNotificationForDose(context, dateKey, doseIndex)
            }
            if (slot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                cancelTriggerAlarmV2(context, slot, doseIndex)
            }
        }

        if (config.enabled && med != null && med.isActiveForNotifications()) {
            val answeredKeys = MedicineReminderStore.getAnsweredDoseKeysV2(context, zoneId)
            val nextDose = MedicineReminderEngine.computeNextUpcomingDoseV2(
                config = config,
                medId = cleanMedId,
                doseIndex = doseIndex,
                afterMillis = nowMillis,
                answeredDoseKeys = answeredKeys,
                zoneId = zoneId
            )
            if (nextDose != null) {
                scheduleTriggerAlarmV2(context, nextDose)
            }
        }
    }

    /**
     * Backward-compatible manual response handler (maps to [MedicineReminderEngine.LEGACY_MED_ID]).
     */
    fun handleManualResponseFromApp(
        context: Context,
        dateKey: String,
        doseIndex: Int,
        statusWire: String,
        nowMillis: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        handleManualResponseFromAppV2(
            context = context,
            dateKey = dateKey,
            medId = MedicineReminderEngine.LEGACY_MED_ID,
            doseIndex = doseIndex,
            statusWire = statusWire,
            nowMillis = nowMillis,
            zoneId = zoneId
        )
    }

    fun getPermissionStatus(context: Context): JSONObject {
        val postNotificationsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val appNotificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val medicineChannelEnabled = NotificationHelper.isMedicineChannelEnabled(context)
        val notificationsGranted = postNotificationsGranted && appNotificationsEnabled && medicineChannelEnabled

        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val exactAlarmsGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.canScheduleExactAlarms()
        } else {
            true
        }
        return JSONObject().apply {
            put("notificationsGranted", notificationsGranted)
            put("postNotificationsGranted", postNotificationsGranted)
            put("appNotificationsEnabled", appNotificationsEnabled)
            put("medicineChannelEnabled", medicineChannelEnabled)
            put("exactAlarmsGranted", exactAlarmsGranted)
            put("sdkInt", Build.VERSION.SDK_INT)
        }
    }

    private fun deliverDoseNotificationV2(
        context: Context,
        audio: MedicineAudioConfig,
        dose: ScheduledDoseV2,
        nowMillis: Long
    ): Boolean {
        val remaining = MedicineReminderEngine.remainingValidityMillis(nowMillis, dose.scheduledAtMillis)
        if (remaining <= 0L) return false

        val notifId = MedicineReminderEngine.computeDeterministicNotificationIdV2(
            dose.dateKey,
            dose.medSlot,
            dose.doseIndex
        )

        // Ensure no conflicting legacy v1 notification stays up for the migrated medicine
        if (dose.medId == MedicineReminderEngine.LEGACY_MED_ID) {
            dismissLegacyNotificationForDose(context, dose.dateKey, dose.doseIndex)
        }

        // Notify FIRST; mark delivered and schedule expiry ONLY if Android actually accepted the notification
        val shown = NotificationHelper.showMedicineReminderNotificationV2(
            context = context,
            audio = audio,
            dose = dose,
            notifId = notifId,
            remainingMillis = remaining
        )
        if (!shown) {
            MedDebugLog.w(
                context,
                "DELIVER_V2_FAILED medId=${dose.medId} slot=${dose.medSlot} doseIdx=${dose.doseIndex} dateKey=${dose.dateKey}"
            )
            return false
        }

        MedicineReminderStore.markOccurrenceDeliveredV2(context, dose.occurrenceKey, nowMillis)
        MedicineReminderStore.trackActiveNotificationV2(
            context = context,
            doseKey = dose.doseKey,
            notifId = notifId,
            scheduledAtMillis = dose.scheduledAtMillis,
            medSlot = dose.medSlot
        )
        scheduleExpiryAlarmV2(context, dose, notifId)
        return true
    }

    private fun scheduleTriggerAlarmV2(context: Context, dose: ScheduledDoseV2) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val reqCode = MedicineReminderEngine.computeTriggerRequestCodeV2(dose.medSlot, dose.doseIndex)
        val nowMs = System.currentTimeMillis()
        MedDebugLog.d(
            context,
            "ALARM_V2_PREPARE type=TRIGGER reqCode=$reqCode medId=${dose.medId} slot=${dose.medSlot} doseIdx=${dose.doseIndex} dateKey=${dose.dateKey} time=${dose.timeHHMM} scheduledMs=${dose.scheduledAtMillis} deltaSec=${(dose.scheduledAtMillis - nowMs) / 1000L}"
        )
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_ALARM
            putExtra(EXTRA_MED_ID, dose.medId)
            putExtra(EXTRA_MED_SLOT, dose.medSlot)
            putExtra(EXTRA_DATE_KEY, dose.dateKey)
            putExtra(EXTRA_DOSE_INDEX, dose.doseIndex)
            putExtra(EXTRA_TIME_HHMM, dose.timeHHMM)
            putExtra(EXTRA_SCHEDULED_MILLIS, dose.scheduledAtMillis)
            putExtra(EXTRA_TOTAL_DOSES, dose.totalDosesForMed)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactOrFallback(
            context,
            am,
            dose.scheduledAtMillis,
            pi,
            "TRIGGER_V2#$reqCode(${dose.medId} ${dose.dateKey} ${dose.timeHHMM})"
        )
    }

    private fun scheduleExpiryAlarmV2(context: Context, dose: ScheduledDoseV2, notifId: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val reqCode = MedicineReminderEngine.computeExpiryRequestCodeV2(dose.medSlot, dose.doseIndex)
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_MEDICINE_EXPIRE
            putExtra(EXTRA_MED_ID, dose.medId)
            putExtra(EXTRA_MED_SLOT, dose.medSlot)
            putExtra(EXTRA_DATE_KEY, dose.dateKey)
            putExtra(EXTRA_DOSE_INDEX, dose.doseIndex)
            putExtra(EXTRA_NOTIF_ID, notifId)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        scheduleExactOrFallback(
            context,
            am,
            dose.expiresAtMillis,
            pi,
            "EXPIRE_V2#$reqCode(${dose.medId} ${dose.dateKey})"
        )
    }

    private fun scheduleExactOrFallback(
        context: Context,
        am: AlarmManager,
        triggerAtMillis: Long,
        pi: PendingIntent,
        label: String
    ) {
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        var fallbackReason = "canScheduleExactAlarms=false"
        if (canExact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
                MedDebugLog.d(context, "ALARM_SET_EXACT_OK label=$label triggerMs=$triggerAtMillis")
                return
            } catch (se: SecurityException) {
                fallbackReason = "SecurityException"
                MedDebugLog.e(context, "ALARM_SET_EXACT_SECURITY_EX label=$label triggerMs=$triggerAtMillis", se)
            } catch (ex: Exception) {
                fallbackReason = ex.javaClass.simpleName
                MedDebugLog.e(context, "ALARM_SET_EXACT_ERROR label=$label triggerMs=$triggerAtMillis", ex)
            }
        }
        MedDebugLog.w(context, "ALARM_FALLBACK_INEXACT_ATTEMPT label=$label reason=$fallbackReason triggerMs=$triggerAtMillis")
        try {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
            MedDebugLog.w(context, "ALARM_FALLBACK_INEXACT_OK label=$label reason=$fallbackReason triggerMs=$triggerAtMillis")
        } catch (ex: Exception) {
            MedDebugLog.e(context, "ALARM_FALLBACK_INEXACT_ERROR label=$label triggerMs=$triggerAtMillis", ex)
        }
    }

    private fun cancelBroadcastAlarmIfPresent(context: Context, action: String, reqCode: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, AlarmReceiver::class.java).apply {
            this.action = action
        }
        val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pi != null) {
            am.cancel(pi)
            pi.cancel()
        }
    }

    private fun cancelTriggerAlarmV2(context: Context, medSlot: Int, doseIndex: Int) {
        if (medSlot !in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) return
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) return
        cancelBroadcastAlarmIfPresent(
            context,
            AlarmReceiver.ACTION_MEDICINE_ALARM,
            MedicineReminderEngine.computeTriggerRequestCodeV2(medSlot, doseIndex)
        )
    }

    private fun cancelExpiryAlarmV2(context: Context, medSlot: Int, doseIndex: Int) {
        if (medSlot !in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) return
        if (doseIndex !in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) return
        cancelBroadcastAlarmIfPresent(
            context,
            AlarmReceiver.ACTION_MEDICINE_EXPIRE,
            MedicineReminderEngine.computeExpiryRequestCodeV2(medSlot, doseIndex)
        )
    }

    private fun cancelAllTriggerAlarmsV2(context: Context) {
        for (m in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
            for (k in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
                cancelTriggerAlarmV2(context, m, k)
            }
        }
    }

    private fun cancelAllExpiryAlarmsV2(context: Context) {
        for (m in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
            for (k in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
                cancelExpiryAlarmV2(context, m, k)
            }
        }
    }

    private fun cancelLegacyTriggerAlarm(context: Context, doseIndex: Int) {
        if (doseIndex !in 0 until LEGACY_MAX_DOSE_SLOTS) return
        cancelBroadcastAlarmIfPresent(context, AlarmReceiver.ACTION_MEDICINE_ALARM, LEGACY_REQ_MED_TRIGGER_BASE + doseIndex)
    }

    private fun cancelLegacyExpiryAlarm(context: Context, doseIndex: Int) {
        if (doseIndex !in 0 until LEGACY_MAX_DOSE_SLOTS) return
        cancelBroadcastAlarmIfPresent(context, AlarmReceiver.ACTION_MEDICINE_EXPIRE, LEGACY_REQ_MED_EXPIRE_BASE + doseIndex)
    }

    private fun cancelAllLegacyTriggerAlarms(context: Context) {
        for (i in 0 until LEGACY_MAX_DOSE_SLOTS) {
            cancelLegacyTriggerAlarm(context, i)
        }
    }

    private fun cancelAllLegacyExpiryAlarms(context: Context) {
        for (i in 0 until LEGACY_MAX_DOSE_SLOTS) {
            cancelLegacyExpiryAlarm(context, i)
        }
    }

    private fun dismissLegacyNotificationForDose(context: Context, dateKey: String, doseIndex: Int) {
        if (doseIndex !in 0 until LEGACY_MAX_DOSE_SLOTS) return
        val legacyDoseKey = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
        val trackedLegacy = MedicineReminderStore.consumeActiveNotificationId(context, legacyDoseKey)
        if (trackedLegacy != null) {
            NotificationHelper.cancelNotification(context, trackedLegacy)
            NotificationHelper.cancelLegacyActionPendingIntents(context, trackedLegacy)
        }
        val detLegacy = MedicineReminderEngine.computeDeterministicNotificationId(dateKey, doseIndex)
        NotificationHelper.cancelNotification(context, detLegacy)
        NotificationHelper.cancelLegacyActionPendingIntents(context, detLegacy)
        cancelLegacyExpiryAlarm(context, doseIndex)
    }

    private fun cleanupLegacyV1AlarmsAndNotifications(
        context: Context,
        nowMillis: Long,
        zoneId: ZoneId
    ) {
        cancelAllLegacyTriggerAlarms(context)
        cancelAllLegacyExpiryAlarms(context)
        val legacyActive = MedicineReminderStore.getAllActiveNotificationIds(context)
        legacyActive.values.forEach { legacyId ->
            NotificationHelper.cancelNotification(context, legacyId)
            NotificationHelper.cancelLegacyActionPendingIntents(context, legacyId)
        }
        if (legacyActive.isNotEmpty()) {
            MedicineReminderStore.clearAllActiveNotifications(context)
        }
        // Also defensively cancel deterministic legacy IDs for today & yesterday
        val today = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        listOf(today.minusDays(1), today).forEach { d ->
            val dk = MedicineReminderEngine.formatDate(d)
            for (idx in 0 until LEGACY_MAX_DOSE_SLOTS) {
                val detId = MedicineReminderEngine.computeDeterministicNotificationId(dk, idx)
                NotificationHelper.cancelNotification(context, detId)
                NotificationHelper.cancelLegacyActionPendingIntents(context, detId)
            }
        }
    }

    private fun dismissNotificationForDoseV2(
        context: Context,
        dateKey: String,
        medId: String,
        medSlot: Int,
        doseIndex: Int
    ) {
        val doseKey = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
        val trackedId = MedicineReminderStore.consumeActiveNotificationIdV2(context, doseKey)
        if (trackedId != null) {
            NotificationHelper.cancelNotification(context, trackedId)
            if (trackedId in 3000..3069) {
                NotificationHelper.cancelLegacyActionPendingIntents(context, trackedId)
            }
        }
        if (medSlot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES &&
            doseIndex in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE
        ) {
            val detId = MedicineReminderEngine.computeDeterministicNotificationIdV2(dateKey, medSlot, doseIndex)
            NotificationHelper.cancelNotification(context, detId)
            NotificationHelper.cancelV2ActionPendingIntents(context, dateKey, medSlot, doseIndex)
            cancelExpiryAlarmV2(context, medSlot, doseIndex)
        }
    }

    private fun dismissNotificationsForInactiveMedicines(
        context: Context,
        config: MedicineTherapiesConfig,
        zoneId: ZoneId = ZoneId.systemDefault()
    ) {
        val activeById = config.activeMedicinesForNotifications().associateBy { it.id }
        val tracked = MedicineReminderStore.getAllActiveNotificationInfoV2(context)
        tracked.forEach { (doseKey, info) ->
            val parts = doseKey.split("|")
            if (parts.size == 3) {
                val dateKey = parts[0]
                val medId = parts[1]
                val doseIdx = parts[2].toIntOrNull() ?: -1
                val med = activeById[medId]
                val currentDose = if (med != null && doseIdx in med.doseTimes.indices) {
                    MedicineReminderEngine.getScheduledDoseV2(dateKey, medId, doseIdx, config, zoneId)
                } else {
                    null
                }
                val scheduleChanged = info.scheduledAtMillis > 0L &&
                    (currentDose == null || currentDose.scheduledAtMillis != info.scheduledAtMillis)
                val shouldCancel = !config.enabled ||
                    med == null ||
                    doseIdx !in med.doseTimes.indices ||
                    scheduleChanged
                if (shouldCancel) {
                    NotificationHelper.cancelNotification(context, info.notifId)
                    MedicineReminderStore.consumeActiveNotificationIdV2(context, doseKey)
                    if (info.notifId in 3000..3069) {
                        NotificationHelper.cancelLegacyActionPendingIntents(context, info.notifId)
                    }
                    val slotToCancel = when {
                        info.medSlot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES -> info.medSlot
                        med != null -> med.slotIndex
                        else -> config.medicines.firstOrNull { it.id == medId }?.slotIndex ?: -1
                    }
                    if (slotToCancel in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES &&
                        doseIdx in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE
                    ) {
                        NotificationHelper.cancelV2ActionPendingIntents(context, dateKey, slotToCancel, doseIdx)
                        cancelExpiryAlarmV2(context, slotToCancel, doseIdx)
                    }
                }
            }
        }
    }

    private fun rearmOrDismissTrackedNotificationsAfterReschedule(
        context: Context,
        config: MedicineTherapiesConfig,
        answeredKeys: Set<String>,
        nowMillis: Long,
        zoneId: ZoneId
    ) {
        val activeById = config.activeMedicinesForNotifications().associateBy { it.id }
        val tracked = MedicineReminderStore.getAllActiveNotificationInfoV2(context)
        tracked.forEach { (doseKey, info) ->
            val parts = doseKey.split("|")
            if (parts.size != 3) return@forEach
            val dateKey = parts[0]
            val medId = parts[1]
            val doseIdx = parts[2].toIntOrNull() ?: -1
            val med = activeById[medId]
            val currentDose = if (med != null && doseIdx in med.doseTimes.indices) {
                MedicineReminderEngine.getScheduledDoseV2(dateKey, medId, doseIdx, config, zoneId)
            } else {
                null
            }
            val remaining = if (currentDose != null) {
                MedicineReminderEngine.remainingValidityMillis(nowMillis, currentDose.scheduledAtMillis)
            } else {
                0L
            }
            val stillValid = config.enabled &&
                med != null &&
                currentDose != null &&
                !answeredKeys.contains(doseKey) &&
                remaining > 0L &&
                (info.scheduledAtMillis <= 0L || info.scheduledAtMillis == currentDose.scheduledAtMillis)
            if (stillValid && currentDose != null) {
                scheduleExpiryAlarmV2(context, currentDose, info.notifId)
            } else {
                val slotToCancel = when {
                    info.medSlot in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES -> info.medSlot
                    med != null -> med.slotIndex
                    else -> config.medicines.firstOrNull { it.id == medId }?.slotIndex ?: -1
                }
                dismissNotificationForDoseV2(context, dateKey, medId, slotToCancel, doseIdx)
                NotificationHelper.cancelNotification(context, info.notifId)
            }
        }
    }

    private fun cancelAllActiveNotificationsAndExpiryAlarmsV2(context: Context) {
        cancelAllExpiryAlarmsV2(context)
        cancelAllLegacyExpiryAlarms(context)
        val activeV2 = MedicineReminderStore.getAllActiveNotificationIdsV2(context)
        activeV2.values.forEach { notifId ->
            NotificationHelper.cancelNotification(context, notifId)
            if (notifId in 3000..3069) {
                NotificationHelper.cancelLegacyActionPendingIntents(context, notifId)
            }
        }
        MedicineReminderStore.clearAllActiveNotificationsV2(context)
        val activeV1 = MedicineReminderStore.getAllActiveNotificationIds(context)
        activeV1.values.forEach { notifId ->
            NotificationHelper.cancelNotification(context, notifId)
            NotificationHelper.cancelLegacyActionPendingIntents(context, notifId)
        }
        MedicineReminderStore.clearAllActiveNotifications(context)
    }
}
