package com.unpassoallavolta.app

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import kotlin.math.abs

enum class MedicineMode(val wireValue: String) {
    DAILY("daily"),
    WEEKDAYS("weekdays"),
    ALTERNATE("alternate"),
    MULTIDOSE("multidose");

    companion object {
        fun fromWire(value: String?): MedicineMode {
            return entries.firstOrNull { it.wireValue == value } ?: DAILY
        }
    }
}

enum class MedicineDoseStatus(val wireValue: String) {
    YES("yes"),
    NO("no"),
    NONE("none");

    companion object {
        fun fromWire(value: String?): MedicineDoseStatus {
            return when (value?.lowercase()) {
                "yes", "green", "si", "sì" -> YES
                "no", "red" -> NO
                else -> NONE
            }
        }
    }
}

data class MedicineScheduleConfig(
    val enabled: Boolean = true,
    val remindersEnabled: Boolean = true,
    val mode: MedicineMode = MedicineMode.DAILY,
    val weekdays: List<Int> = listOf(1, 2, 3, 4, 5), // JS convention: 0=Sun, 1=Mon..6=Sat
    val dosesPerDay: Int = 2,
    val anchorDate: String = "",
    val reminderTime: String = "08:30",
    val doseTimes: List<String> = DEFAULT_DOSE_TIMES,
    val soundEnabled: Boolean = true,
    val vibrationEnabled: Boolean = true,
    val ringtoneUri: String = "",
    val ringtoneTitle: String = ""
) {
    companion object {
        val DEFAULT_DOSE_TIMES = listOf("08:00", "14:00", "20:00", "22:00")
    }

    fun sanitized(fallbackAnchorDate: String): MedicineScheduleConfig {
        val cleanWeekdays = weekdays.filter { it in 0..6 }.distinct().sorted()
            .ifEmpty { listOf(1, 2, 3, 4, 5) }
        val cleanDoses = if (dosesPerDay in 2..4) dosesPerDay else 2
        val cleanAnchor = if (MedicineReminderEngine.parseDateOrNull(anchorDate) != null) {
            anchorDate
        } else {
            fallbackAnchorDate
        }
        val cleanReminderTime = MedicineReminderEngine.sanitizeTimeHHMM(reminderTime, "08:30")
        val cleanDoseTimes = (0 until 4).map { idx ->
            val raw = doseTimes.getOrNull(idx)
            MedicineReminderEngine.sanitizeTimeHHMM(raw, DEFAULT_DOSE_TIMES[idx])
        }
        return copy(
            weekdays = cleanWeekdays,
            dosesPerDay = cleanDoses,
            anchorDate = cleanAnchor,
            reminderTime = cleanReminderTime,
            doseTimes = cleanDoseTimes
        )
    }

    fun isActiveForNotifications(): Boolean = enabled && remindersEnabled
}

data class ScheduledDose(
    val dateKey: String,
    val doseIndex: Int,
    val timeHHMM: String,
    val scheduledAtMillis: Long,
    val expiresAtMillis: Long,
    val totalDosesForDay: Int
) {
    val doseKey: String get() = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
    val occurrenceKey: String get() = MedicineReminderEngine.buildOccurrenceKey(dateKey, doseIndex, scheduledAtMillis)
}

data class DoseResponseRecord(
    val id: String,
    val dateKey: String,
    val doseIndex: Int,
    val status: MedicineDoseStatus,
    val source: String, // "notification" or "manual"
    val respondedAtMillis: Long,
    val scheduledAtMillis: Long,
    val syncedToJs: Boolean
) {
    val doseKey: String get() = MedicineReminderEngine.buildDoseKey(dateKey, doseIndex)
}

enum class TriggerEvaluation {
    SHOULD_SHOW,
    SKIP_DISABLED,
    SKIP_NOT_DUE,
    SKIP_ALREADY_ANSWERED,
    SKIP_ALREADY_DELIVERED,
    SKIP_EXPIRED,
    SKIP_TOO_EARLY
}

data class RebootPlan(
    val deliverNow: List<ScheduledDose>,
    val scheduleFuture: List<ScheduledDose>,
    val expiredSkipped: List<ScheduledDose>
)

object MedicineReminderEngine {
    const val VALIDITY_WINDOW_MILLIS: Long = 30L * 60L * 1000L // 30 minutes
    const val EARLY_TOLERANCE_MILLIS: Long = 60L * 1000L // 1 minute alarm jitter tolerance
    const val MAX_LOOKAHEAD_DAYS: Int = 35

    private val DATE_FORMATTER: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE
    private val TIME_REGEX = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

    fun buildDoseKey(dateKey: String, doseIndex: Int): String = "$dateKey#$doseIndex"

    fun buildOccurrenceKey(dateKey: String, doseIndex: Int, scheduledAtMillis: Long): String =
        "$dateKey#$doseIndex#$scheduledAtMillis"

    fun sanitizeTimeHHMM(raw: String?, fallback: String): String {
        val trimmed = raw?.trim().orEmpty()
        return if (TIME_REGEX.matches(trimmed)) trimmed else fallback
    }

    fun parseDateOrNull(dateKey: String?): LocalDate? {
        if (dateKey.isNullOrBlank()) return null
        return try {
            LocalDate.parse(dateKey.trim(), DATE_FORMATTER)
        } catch (_: Exception) {
            null
        }
    }

    fun formatDate(date: LocalDate): String = date.format(DATE_FORMATTER)

    fun parseTimeOrDefault(timeHHMM: String, fallback: String = "08:30"): LocalTime {
        val clean = sanitizeTimeHHMM(timeHHMM, fallback)
        val parts = clean.split(":")
        return LocalTime.of(parts[0].toInt(), parts[1].toInt())
    }

    /**
     * Converts java.time.DayOfWeek to JS Date.getDay() convention:
     * Sunday = 0, Monday = 1, ..., Saturday = 6.
     */
    fun toJsWeekday(dayOfWeek: DayOfWeek): Int = when (dayOfWeek) {
        DayOfWeek.SUNDAY -> 0
        DayOfWeek.MONDAY -> 1
        DayOfWeek.TUESDAY -> 2
        DayOfWeek.WEDNESDAY -> 3
        DayOfWeek.THURSDAY -> 4
        DayOfWeek.FRIDAY -> 5
        DayOfWeek.SATURDAY -> 6
    }

    /**
     * Determines whether medicines are due on [date].
     * Intentionally completely independent of rest days (`riposo: true`).
     */
    fun isMedicineDueOnDate(date: LocalDate, config: MedicineScheduleConfig): Boolean {
        if (!config.enabled) return false
        return when (config.mode) {
            MedicineMode.DAILY, MedicineMode.MULTIDOSE -> true
            MedicineMode.WEEKDAYS -> config.weekdays.contains(toJsWeekday(date.dayOfWeek))
            MedicineMode.ALTERNATE -> {
                val anchor = parseDateOrNull(config.anchorDate) ?: date
                val diffDays = ChronoUnit.DAYS.between(anchor, date)
                abs(diffDays) % 2L == 0L
            }
        }
    }

    fun getActiveDoseCount(config: MedicineScheduleConfig): Int {
        return if (config.mode == MedicineMode.MULTIDOSE) {
            config.dosesPerDay.coerceIn(2, 4)
        } else {
            1
        }
    }

    fun getDoseTimesForConfig(config: MedicineScheduleConfig): List<String> {
        return if (config.mode == MedicineMode.MULTIDOSE) {
            val count = getActiveDoseCount(config)
            (0 until count).map { idx ->
                sanitizeTimeHHMM(
                    config.doseTimes.getOrNull(idx),
                    MedicineScheduleConfig.DEFAULT_DOSE_TIMES[idx]
                )
            }
        } else {
            listOf(sanitizeTimeHHMM(config.reminderTime, "08:30"))
        }
    }

    fun getScheduledDosesForDate(
        date: LocalDate,
        config: MedicineScheduleConfig,
        zoneId: ZoneId
    ): List<ScheduledDose> {
        if (!isMedicineDueOnDate(date, config)) return emptyList()
        val times = getDoseTimesForConfig(config)
        val dateKey = formatDate(date)
        return times.mapIndexed { idx, timeStr ->
            val lt = parseTimeOrDefault(timeStr)
            val zdt = ZonedDateTime.of(date, lt, zoneId)
            val scheduledMs = zdt.toInstant().toEpochMilli()
            ScheduledDose(
                dateKey = dateKey,
                doseIndex = idx,
                timeHHMM = timeStr,
                scheduledAtMillis = scheduledMs,
                expiresAtMillis = scheduledMs + VALIDITY_WINDOW_MILLIS,
                totalDosesForDay = times.size
            )
        }
    }

    fun getScheduledDose(
        dateKey: String,
        doseIndex: Int,
        config: MedicineScheduleConfig,
        zoneId: ZoneId
    ): ScheduledDose? {
        val date = parseDateOrNull(dateKey) ?: return null
        return getScheduledDosesForDate(date, config, zoneId)
            .firstOrNull { it.doseIndex == doseIndex }
    }

    /**
     * True if [nowMillis] is within the 30 minutes BEFORE [scheduledAtMillis]:
     * [scheduledAtMillis - 30m, scheduledAtMillis).
     */
    fun isWithinPreWindow(nowMillis: Long, scheduledAtMillis: Long): Boolean {
        return nowMillis >= (scheduledAtMillis - VALIDITY_WINDOW_MILLIS) && nowMillis < scheduledAtMillis
    }

    /**
     * True if [nowMillis] is within the 30 minutes AFTER [scheduledAtMillis]:
     * [scheduledAtMillis, scheduledAtMillis + 30m).
     */
    fun isWithinPostWindow(nowMillis: Long, scheduledAtMillis: Long): Boolean {
        return nowMillis >= scheduledAtMillis && nowMillis < (scheduledAtMillis + VALIDITY_WINDOW_MILLIS)
    }

    /**
     * True if the 30-minute validity window has elapsed:
     * nowMillis >= scheduledAtMillis + 30m.
     */
    fun isExpired(nowMillis: Long, scheduledAtMillis: Long): Boolean {
        return nowMillis >= (scheduledAtMillis + VALIDITY_WINDOW_MILLIS)
    }

    fun remainingValidityMillis(nowMillis: Long, scheduledAtMillis: Long): Long {
        val rem = (scheduledAtMillis + VALIDITY_WINDOW_MILLIS) - nowMillis
        return if (rem > 0L) rem else 0L
    }

    /**
     * Evaluates whether a notification should be shown when an alarm fires at [nowMillis].
     */
    fun evaluateTrigger(
        config: MedicineScheduleConfig,
        dose: ScheduledDose,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        deliveredOccurrenceKeys: Set<String>
    ): TriggerEvaluation {
        if (!config.isActiveForNotifications()) return TriggerEvaluation.SKIP_DISABLED
        val date = parseDateOrNull(dose.dateKey) ?: return TriggerEvaluation.SKIP_NOT_DUE
        if (!isMedicineDueOnDate(date, config)) return TriggerEvaluation.SKIP_NOT_DUE
        if (answeredDoseKeys.contains(dose.doseKey)) return TriggerEvaluation.SKIP_ALREADY_ANSWERED
        if (deliveredOccurrenceKeys.contains(dose.occurrenceKey)) return TriggerEvaluation.SKIP_ALREADY_DELIVERED
        if (isExpired(nowMillis, dose.scheduledAtMillis)) return TriggerEvaluation.SKIP_EXPIRED
        if (nowMillis < dose.scheduledAtMillis - EARLY_TOLERANCE_MILLIS) return TriggerEvaluation.SKIP_TOO_EARLY
        return TriggerEvaluation.SHOULD_SHOW
    }

    /**
     * Computes the next strictly future unanswered occurrence for [doseIndex] after [afterMillis].
     * Any dose already answered (e.g., manually logged in the 30 minutes before) is skipped.
     */
    fun computeNextUpcomingDose(
        config: MedicineScheduleConfig,
        doseIndex: Int,
        afterMillis: Long,
        answeredDoseKeys: Set<String>,
        zoneId: ZoneId
    ): ScheduledDose? {
        if (!config.isActiveForNotifications()) return null
        val activeCount = getActiveDoseCount(config)
        if (doseIndex < 0 || doseIndex >= activeCount) return null

        val startDate = Instant.ofEpochMilli(afterMillis).atZone(zoneId).toLocalDate()
        for (offset in 0..MAX_LOOKAHEAD_DAYS) {
            val candidateDate = startDate.plusDays(offset.toLong())
            val doses = getScheduledDosesForDate(candidateDate, config, zoneId)
            val match = doses.firstOrNull { it.doseIndex == doseIndex } ?: continue
            if (match.scheduledAtMillis <= afterMillis) continue
            if (answeredDoseKeys.contains(match.doseKey)) continue
            return match
        }
        return null
    }

    /**
     * Computes the next upcoming future dose for every active dose slot (0..activeCount-1).
     */
    fun computeAllUpcomingDoses(
        config: MedicineScheduleConfig,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        zoneId: ZoneId
    ): List<ScheduledDose> {
        if (!config.isActiveForNotifications()) return emptyList()
        val count = getActiveDoseCount(config)
        return (0 until count).mapNotNull { idx ->
            computeNextUpcomingDose(config, idx, nowMillis, answeredDoseKeys, zoneId)
        }
    }

    /**
     * Computes what should happen after a device reboot, app update, or clock change at [nowMillis].
     *
     * Rules (MODIFICA 3):
     * - Expired doses (nowMillis >= scheduledAtMillis + 30m) are NEVER recovered or sent late.
     * - Unanswered, undelivered doses still strictly inside their 30-minute window
     *   (scheduledAtMillis <= nowMillis < scheduledAtMillis + 30m) may be delivered with remaining timeout.
     * - Future unanswered doses (scheduledAtMillis > nowMillis) are scheduled normally.
     */
    fun computeRebootPlan(
        config: MedicineScheduleConfig,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        deliveredOccurrenceKeys: Set<String>,
        zoneId: ZoneId
    ): RebootPlan {
        if (!config.isActiveForNotifications()) {
            return RebootPlan(emptyList(), emptyList(), emptyList())
        }

        val today = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        val yesterday = today.minusDays(1)
        val deliverNow = mutableListOf<ScheduledDose>()
        val expiredSkipped = mutableListOf<ScheduledDose>()

        listOf(yesterday, today).forEach { date ->
            val doses = getScheduledDosesForDate(date, config, zoneId)
            doses.forEach { dose ->
                if (dose.scheduledAtMillis <= nowMillis) {
                    if (isExpired(nowMillis, dose.scheduledAtMillis)) {
                        expiredSkipped.add(dose)
                    } else if (
                        !answeredDoseKeys.contains(dose.doseKey) &&
                        !deliveredOccurrenceKeys.contains(dose.occurrenceKey)
                    ) {
                        deliverNow.add(dose)
                    }
                }
            }
        }

        val scheduleFuture = computeAllUpcomingDoses(config, nowMillis, answeredDoseKeys, zoneId)
        return RebootPlan(
            deliverNow = deliverNow,
            scheduleFuture = scheduleFuture,
            expiredSkipped = expiredSkipped
        )
    }

    /**
     * Idempotent response recording:
     * - Only affects [incoming.doseKey]; never overwrites other doses of the same day.
     * - If the same dose already has the exact same status and is already synced, avoids creating a duplicate pending sync.
     */
    fun applyResponseIdempotent(
        existing: Map<String, DoseResponseRecord>,
        incoming: DoseResponseRecord
    ): Map<String, DoseResponseRecord> {
        val next = existing.toMutableMap()
        val key = incoming.doseKey
        val prev = existing[key]
        if (prev != null && prev.status == incoming.status) {
            // Preserve synced flag if already synced or if incoming is already synced
            val mergedSynced = prev.syncedToJs || incoming.syncedToJs
            next[key] = prev.copy(syncedToJs = mergedSynced)
            return next
        }
        next[key] = incoming
        return next
    }

    fun getPendingSyncRecords(existing: Map<String, DoseResponseRecord>): List<DoseResponseRecord> {
        return existing.values
            .filter { !it.syncedToJs && (it.status == MedicineDoseStatus.YES || it.status == MedicineDoseStatus.NO) }
            .sortedWith(compareBy<DoseResponseRecord> { it.dateKey }.thenBy { it.doseIndex })
    }

    fun computeDeterministicNotificationId(dateKey: String, doseIndex: Int): Int {
        val dayHash = parseDateOrNull(dateKey)?.dayOfYear ?: abs(dateKey.hashCode())
        return 3000 + (dayHash % 7) * 10 + doseIndex.coerceIn(0, 9)
    }

    // ---- Multi-Medicine v2 Engine ----

    const val MAX_ACTIVE_MEDICINES: Int = 6
    const val MAX_DOSES_PER_MEDICINE: Int = 6
    const val MAX_MEDICINE_NAME_LENGTH: Int = 40
    const val LEGACY_MED_ID: String = "med_legacy_1"

    const val REQ_TRIGGER_BASE_V2: Int = 10000 // 10000..10055
    const val REQ_EXPIRE_BASE_V2: Int = 11000  // 11000..11055
    const val NOTIF_ID_BASE_V2: Int = 20000    // 20000..20655
    const val REQ_OPEN_BASE_V2: Int = 30000    // 30000..30655
    const val REQ_YES_BASE_V2: Int = 40000     // 40000..40655
    const val REQ_NO_BASE_V2: Int = 50000      // 50000..50655

    val ALL_WEEKDAYS: List<Int> = listOf(0, 1, 2, 3, 4, 5, 6)
    val DEFAULT_DOSE_TIMES_V2: List<String> = listOf("08:00", "12:00", "16:00", "20:00", "22:00", "23:00")

    fun buildDoseKeyV2(dateKey: String, medId: String, doseIndex: Int): String =
        "$dateKey|$medId|$doseIndex"

    fun buildOccurrenceKeyV2(
        dateKey: String,
        medId: String,
        doseIndex: Int,
        scheduledAtMillis: Long
    ): String = "$dateKey|$medId|$doseIndex|$scheduledAtMillis"

    fun sanitizeMedicineName(raw: String?, fallback: String = "Medicinale"): String {
        val collapsed = raw.orEmpty()
            .replace(Regex("[\\r\\n\\t]+"), " ")
            .replace(Regex("\\s{2,}"), " ")
            .trim()
            .take(MAX_MEDICINE_NAME_LENGTH)
        return collapsed.ifBlank { fallback }
    }

    fun sanitizeMedicineId(raw: String?, fallback: String): String {
        val cleaned = raw.orEmpty().trim().replace(Regex("[^a-zA-Z0-9_-]"), "")
        return if (cleaned.isNotBlank()) cleaned.take(48) else fallback
    }

    fun computeSlotCode(medSlot: Int, doseIndex: Int): Int {
        require(medSlot in 0 until MAX_ACTIVE_MEDICINES) { "medSlot out of range: $medSlot" }
        require(doseIndex in 0 until MAX_DOSES_PER_MEDICINE) { "doseIndex out of range: $doseIndex" }
        return medSlot * 10 + doseIndex
    }

    /**
     * Progressive calendar day bucket modulo 7 using [LocalDate.toEpochDay] and [Math.floorMod].
     * Strictly guarantees distinct buckets for any two dates within 1..6 days of each other,
     * including across Dec 31 -> Jan 1 transitions on both non-leap and leap years.
     */
    fun computeDayBucket(date: LocalDate): Int =
        Math.floorMod(date.toEpochDay(), 7L).toInt()

    fun computeDayBucket(dateKey: String): Int {
        val parsed = parseDateOrNull(dateKey)
        return if (parsed != null) {
            computeDayBucket(parsed)
        } else {
            Math.floorMod(dateKey.hashCode().toLong(), 7L).toInt()
        }
    }

    fun computeNotificationOffsetV2(dateKey: String, medSlot: Int, doseIndex: Int): Int {
        return computeDayBucket(dateKey) * 100 + computeSlotCode(medSlot, doseIndex)
    }

    fun computeTriggerRequestCodeV2(medSlot: Int, doseIndex: Int): Int =
        REQ_TRIGGER_BASE_V2 + computeSlotCode(medSlot, doseIndex)

    fun computeExpiryRequestCodeV2(medSlot: Int, doseIndex: Int): Int =
        REQ_EXPIRE_BASE_V2 + computeSlotCode(medSlot, doseIndex)

    fun computeDeterministicNotificationIdV2(dateKey: String, medSlot: Int, doseIndex: Int): Int =
        NOTIF_ID_BASE_V2 + computeNotificationOffsetV2(dateKey, medSlot, doseIndex)

    fun computeOpenRequestCodeV2(dateKey: String, medSlot: Int, doseIndex: Int): Int =
        REQ_OPEN_BASE_V2 + computeNotificationOffsetV2(dateKey, medSlot, doseIndex)

    fun computeYesRequestCodeV2(dateKey: String, medSlot: Int, doseIndex: Int): Int =
        REQ_YES_BASE_V2 + computeNotificationOffsetV2(dateKey, medSlot, doseIndex)

    fun computeNoRequestCodeV2(dateKey: String, medSlot: Int, doseIndex: Int): Int =
        REQ_NO_BASE_V2 + computeNotificationOffsetV2(dateKey, medSlot, doseIndex)

    /**
     * Determines whether [med] is scheduled on [date].
     * Intentionally completely independent of rest days (`riposo: true`).
     */
    fun isMedicineDueOnDateV2(date: LocalDate, med: MedicineTherapyItem): Boolean {
        if (med.status != MedicineStatus.ACTIVE) return false
        return when (med.recurrence) {
            MedicineRecurrence.WEEKDAYS -> med.weekdays.contains(toJsWeekday(date.dayOfWeek))
            MedicineRecurrence.ALTERNATE -> {
                val anchor = parseDateOrNull(med.anchorDate) ?: date
                val diffDays = ChronoUnit.DAYS.between(anchor, date)
                abs(diffDays) % 2L == 0L
            }
        }
    }

    fun getScheduledDosesForMedicineOnDate(
        date: LocalDate,
        med: MedicineTherapyItem,
        zoneId: ZoneId
    ): List<ScheduledDoseV2> {
        if (med.slotIndex !in 0 until MAX_ACTIVE_MEDICINES) return emptyList()
        if (!isMedicineDueOnDateV2(date, med)) return emptyList()
        val times = med.doseTimes.take(MAX_DOSES_PER_MEDICINE)
        val dateKey = formatDate(date)
        return times.mapIndexed { idx, timeStr ->
            val lt = parseTimeOrDefault(timeStr)
            val zdt = ZonedDateTime.of(date, lt, zoneId)
            val scheduledMs = zdt.toInstant().toEpochMilli()
            ScheduledDoseV2(
                medId = med.id,
                medSlot = med.slotIndex,
                medName = med.name,
                dateKey = dateKey,
                doseIndex = idx,
                timeHHMM = timeStr,
                scheduledAtMillis = scheduledMs,
                expiresAtMillis = scheduledMs + VALIDITY_WINDOW_MILLIS,
                totalDosesForMed = times.size
            )
        }
    }

    fun getScheduledDoseV2(
        dateKey: String,
        medId: String,
        doseIndex: Int,
        config: MedicineTherapiesConfig,
        zoneId: ZoneId
    ): ScheduledDoseV2? {
        val date = parseDateOrNull(dateKey) ?: return null
        val med = config.medicines.firstOrNull { it.id == medId } ?: return null
        return getScheduledDosesForMedicineOnDate(date, med, zoneId)
            .firstOrNull { it.doseIndex == doseIndex }
    }

    fun evaluateTriggerV2(
        config: MedicineTherapiesConfig,
        dose: ScheduledDoseV2,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        deliveredOccurrenceKeys: Set<String>
    ): TriggerEvaluation {
        if (!config.enabled) return TriggerEvaluation.SKIP_DISABLED
        val med = config.medicines.firstOrNull { it.id == dose.medId } ?: return TriggerEvaluation.SKIP_DISABLED
        if (!med.isActiveForNotifications()) return TriggerEvaluation.SKIP_DISABLED
        if (med.slotIndex != dose.medSlot) return TriggerEvaluation.SKIP_NOT_DUE
        if (dose.doseIndex !in med.doseTimes.indices) return TriggerEvaluation.SKIP_NOT_DUE
        val date = parseDateOrNull(dose.dateKey) ?: return TriggerEvaluation.SKIP_NOT_DUE
        if (!isMedicineDueOnDateV2(date, med)) return TriggerEvaluation.SKIP_NOT_DUE
        if (answeredDoseKeys.contains(dose.doseKey)) return TriggerEvaluation.SKIP_ALREADY_ANSWERED
        if (deliveredOccurrenceKeys.contains(dose.occurrenceKey)) return TriggerEvaluation.SKIP_ALREADY_DELIVERED
        if (isExpired(nowMillis, dose.scheduledAtMillis)) return TriggerEvaluation.SKIP_EXPIRED
        if (nowMillis < dose.scheduledAtMillis - EARLY_TOLERANCE_MILLIS) return TriggerEvaluation.SKIP_TOO_EARLY
        return TriggerEvaluation.SHOULD_SHOW
    }

    fun computeNextUpcomingDoseV2(
        config: MedicineTherapiesConfig,
        medId: String,
        doseIndex: Int,
        afterMillis: Long,
        answeredDoseKeys: Set<String>,
        zoneId: ZoneId
    ): ScheduledDoseV2? {
        if (!config.enabled) return null
        val med = config.medicines.firstOrNull { it.id == medId } ?: return null
        if (!med.isActiveForNotifications()) return null
        if (doseIndex !in med.doseTimes.indices) return null

        val startDate = Instant.ofEpochMilli(afterMillis).atZone(zoneId).toLocalDate()
        for (offset in 0..MAX_LOOKAHEAD_DAYS) {
            val candidateDate = startDate.plusDays(offset.toLong())
            val doses = getScheduledDosesForMedicineOnDate(candidateDate, med, zoneId)
            val match = doses.firstOrNull { it.doseIndex == doseIndex } ?: continue
            if (match.scheduledAtMillis <= afterMillis) continue
            if (answeredDoseKeys.contains(match.doseKey)) continue
            return match
        }
        return null
    }

    fun computeAllUpcomingDosesV2(
        config: MedicineTherapiesConfig,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        zoneId: ZoneId
    ): List<ScheduledDoseV2> {
        if (!config.enabled) return emptyList()
        val out = mutableListOf<ScheduledDoseV2>()
        config.activeMedicinesForNotifications().forEach { med ->
            med.doseTimes.indices.forEach { doseIdx ->
                computeNextUpcomingDoseV2(config, med.id, doseIdx, nowMillis, answeredDoseKeys, zoneId)?.let {
                    out.add(it)
                }
            }
        }
        return out
    }

    /**
     * Finds all currently due, unanswered, undelivered doses across all active medicines
     * that pass [evaluateTriggerV2] == [TriggerEvaluation.SHOULD_SHOW] at [nowMillis].
     * Used for idempotent coalescing when multiple medicines share the same or nearby trigger time.
     */
    fun computeCoalescedDueDosesV2(
        config: MedicineTherapiesConfig,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        deliveredOccurrenceKeys: Set<String>,
        zoneId: ZoneId
    ): List<ScheduledDoseV2> {
        if (!config.enabled) return emptyList()
        val today = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        val dates = listOf(today.minusDays(1), today, today.plusDays(1))
        val due = mutableListOf<ScheduledDoseV2>()
        config.activeMedicinesForNotifications().forEach { med ->
            dates.forEach { date ->
                getScheduledDosesForMedicineOnDate(date, med, zoneId).forEach { candidate ->
                    if (evaluateTriggerV2(config, candidate, nowMillis, answeredDoseKeys, deliveredOccurrenceKeys) == TriggerEvaluation.SHOULD_SHOW) {
                        due.add(candidate)
                    }
                }
            }
        }
        return due.sortedWith(
            compareBy<ScheduledDoseV2> { it.scheduledAtMillis }
                .thenBy { it.medSlot }
                .thenBy { it.doseIndex }
        )
    }

    fun computeRebootPlanV2(
        config: MedicineTherapiesConfig,
        nowMillis: Long,
        answeredDoseKeys: Set<String>,
        deliveredOccurrenceKeys: Set<String>,
        zoneId: ZoneId
    ): RebootPlanV2 {
        if (!config.hasAnyActiveNotifications()) {
            return RebootPlanV2(emptyList(), emptyList(), emptyList())
        }

        val today = Instant.ofEpochMilli(nowMillis).atZone(zoneId).toLocalDate()
        val yesterday = today.minusDays(1)
        val deliverNow = mutableListOf<ScheduledDoseV2>()
        val expiredSkipped = mutableListOf<ScheduledDoseV2>()

        config.activeMedicinesForNotifications().forEach { med ->
            listOf(yesterday, today).forEach { date ->
                getScheduledDosesForMedicineOnDate(date, med, zoneId).forEach { dose ->
                    if (dose.scheduledAtMillis <= nowMillis) {
                        if (isExpired(nowMillis, dose.scheduledAtMillis)) {
                            expiredSkipped.add(dose)
                        } else if (
                            !answeredDoseKeys.contains(dose.doseKey) &&
                            !deliveredOccurrenceKeys.contains(dose.occurrenceKey)
                        ) {
                            deliverNow.add(dose)
                        }
                    }
                }
            }
        }

        val scheduleFuture = computeAllUpcomingDosesV2(config, nowMillis, answeredDoseKeys, zoneId)
        return RebootPlanV2(
            deliverNow = deliverNow.sortedWith(compareBy<ScheduledDoseV2> { it.scheduledAtMillis }.thenBy { it.medSlot }.thenBy { it.doseIndex }),
            scheduleFuture = scheduleFuture,
            expiredSkipped = expiredSkipped
        )
    }

    fun applyResponseIdempotentV2(
        existing: Map<String, DoseResponseRecordV2>,
        incoming: DoseResponseRecordV2
    ): Map<String, DoseResponseRecordV2> {
        val next = existing.toMutableMap()
        val key = incoming.doseKey
        val prev = existing[key]
        if (prev != null && prev.status == incoming.status) {
            val mergedSynced = prev.syncedToJs || incoming.syncedToJs
            next[key] = prev.copy(syncedToJs = mergedSynced)
            return next
        }
        next[key] = incoming
        return next
    }

    fun getPendingSyncRecordsV2(
        existing: Map<String, DoseResponseRecordV2>
    ): List<DoseResponseRecordV2> {
        return existing.values
            .filter { !it.syncedToJs && (it.status == MedicineDoseStatus.YES || it.status == MedicineDoseStatus.NO) }
            .sortedWith(
                compareBy<DoseResponseRecordV2> { it.dateKey }
                    .thenBy { it.medId }
                    .thenBy { it.doseIndex }
            )
    }

    /**
     * Converts a legacy v1 [MedicineScheduleConfig] into a v2 [MedicineTherapiesConfig]
     * with deterministic ID [LEGACY_MED_ID] and slot 0, without losing schedule semantics.
     */
    fun migrateLegacyConfigToV2(
        legacy: MedicineScheduleConfig,
        fallbackAnchorDate: String
    ): MedicineTherapiesConfig {
        val cleanLegacy = legacy.sanitized(fallbackAnchorDate)
        val audio = MedicineAudioConfig(
            soundEnabled = cleanLegacy.soundEnabled,
            vibrationEnabled = cleanLegacy.vibrationEnabled,
            ringtoneUri = cleanLegacy.ringtoneUri,
            ringtoneTitle = cleanLegacy.ringtoneTitle
        )
        val recurrence = if (cleanLegacy.mode == MedicineMode.ALTERNATE) {
            MedicineRecurrence.ALTERNATE
        } else {
            MedicineRecurrence.WEEKDAYS
        }
        val weekdays = if (cleanLegacy.mode == MedicineMode.WEEKDAYS) {
            cleanLegacy.weekdays
        } else {
            ALL_WEEKDAYS
        }
        val doseTimes = getDoseTimesForConfig(cleanLegacy)
        val legacyItem = MedicineTherapyItem(
            id = LEGACY_MED_ID,
            slotIndex = 0,
            name = "Medicinale",
            status = MedicineStatus.ACTIVE,
            remindersEnabled = cleanLegacy.remindersEnabled,
            recurrence = recurrence,
            weekdays = weekdays,
            anchorDate = cleanLegacy.anchorDate,
            doseTimes = doseTimes,
            createdAt = cleanLegacy.anchorDate
        )
        return MedicineTherapiesConfig(
            version = 2,
            enabled = cleanLegacy.enabled,
            audio = audio,
            medicines = listOf(legacyItem)
        ).sanitized(fallbackAnchorDate)
    }

    /**
     * Idempotently merges legacy v1 [DoseResponseRecord] entries into v2 format under [LEGACY_MED_ID].
     * Strictly preserves [DoseResponseRecord.syncedToJs] (unsynced confirmations remain unsynced!)
     * and never overwrites an existing v2 record with the same composite key.
     */
    fun migrateLegacyResponsesToV2(
        legacyResponses: Map<String, DoseResponseRecord>,
        existingV2: Map<String, DoseResponseRecordV2> = emptyMap()
    ): Map<String, DoseResponseRecordV2> {
        val merged = existingV2.toMutableMap()
        legacyResponses.values.forEach { oldRec ->
            if (oldRec.status != MedicineDoseStatus.YES && oldRec.status != MedicineDoseStatus.NO) return@forEach
            val keyV2 = buildDoseKeyV2(oldRec.dateKey, LEGACY_MED_ID, oldRec.doseIndex)
            val existing = merged[keyV2]
            if (existing != null) {
                // Do not duplicate or downgrade an already-present v2 record
                return@forEach
            }
            merged[keyV2] = DoseResponseRecordV2(
                id = "${oldRec.dateKey}|${LEGACY_MED_ID}|${oldRec.doseIndex}|${oldRec.status.wireValue}",
                dateKey = oldRec.dateKey,
                medId = LEGACY_MED_ID,
                doseIndex = oldRec.doseIndex,
                status = oldRec.status,
                source = oldRec.source,
                respondedAtMillis = oldRec.respondedAtMillis,
                scheduledAtMillis = oldRec.scheduledAtMillis,
                syncedToJs = oldRec.syncedToJs
            )
        }
        return merged
    }
}

enum class MedicineStatus(val wireValue: String) {
    ACTIVE("active"),
    PAUSED("paused"),
    DELETED("deleted");

    companion object {
        fun fromWire(value: String?): MedicineStatus {
            return entries.firstOrNull { it.wireValue == value?.lowercase() } ?: ACTIVE
        }
    }
}

enum class MedicineRecurrence(val wireValue: String) {
    WEEKDAYS("weekdays"),
    ALTERNATE("alternate");

    companion object {
        fun fromWire(value: String?): MedicineRecurrence {
            return entries.firstOrNull { it.wireValue == value?.lowercase() } ?: WEEKDAYS
        }
    }
}

data class MedicineAudioConfig(
    val soundEnabled: Boolean = true,
    val vibrationEnabled: Boolean = true,
    val ringtoneUri: String = "",
    val ringtoneTitle: String = ""
)

data class MedicineTherapyItem(
    val id: String,
    val slotIndex: Int = 0,
    val name: String = "Medicinale",
    val status: MedicineStatus = MedicineStatus.ACTIVE,
    val remindersEnabled: Boolean = true,
    val recurrence: MedicineRecurrence = MedicineRecurrence.WEEKDAYS,
    val weekdays: List<Int> = MedicineReminderEngine.ALL_WEEKDAYS,
    val anchorDate: String = "",
    val doseTimes: List<String> = listOf("08:30"),
    val createdAt: String = "",
    val prescribedConfirmed: Boolean = false
) {
    fun sanitized(fallbackAnchorDate: String, fallbackId: String = MedicineReminderEngine.LEGACY_MED_ID): MedicineTherapyItem {
        val cleanId = MedicineReminderEngine.sanitizeMedicineId(id, fallbackId)
        val cleanName = MedicineReminderEngine.sanitizeMedicineName(name)
        val cleanWeekdays = weekdays.filter { it in 0..6 }.distinct().sorted()
            .ifEmpty { MedicineReminderEngine.ALL_WEEKDAYS }
        val cleanAnchor = if (MedicineReminderEngine.parseDateOrNull(anchorDate) != null) {
            anchorDate
        } else {
            fallbackAnchorDate
        }
        val cleanCreated = if (MedicineReminderEngine.parseDateOrNull(createdAt) != null) {
            createdAt
        } else {
            fallbackAnchorDate
        }
        val rawValidTimes = doseTimes
            .mapNotNull { raw ->
                val trimmed = raw.trim()
                val valid = MedicineReminderEngine.sanitizeTimeHHMM(trimmed, "")
                valid.ifBlank { null }
            }
            .distinct()
            .sorted()
            .take(MedicineReminderEngine.MAX_DOSES_PER_MEDICINE)
        val cleanTimes = rawValidTimes.ifEmpty { listOf("08:30") }
        val cleanSlot = if (status == MedicineStatus.ACTIVE && slotIndex in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
            slotIndex
        } else {
            -1
        }
        return copy(
            id = cleanId,
            slotIndex = cleanSlot,
            name = cleanName,
            weekdays = cleanWeekdays,
            anchorDate = cleanAnchor,
            doseTimes = cleanTimes,
            createdAt = cleanCreated
        )
    }

    fun isActiveForNotifications(): Boolean =
        status == MedicineStatus.ACTIVE &&
            remindersEnabled &&
            slotIndex in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES
}

data class MedicineTherapiesConfig(
    val version: Int = 2,
    val enabled: Boolean = true,
    val audio: MedicineAudioConfig = MedicineAudioConfig(),
    val medicines: List<MedicineTherapyItem> = emptyList()
) {
    fun sanitized(fallbackAnchorDate: String): MedicineTherapiesConfig {
        val seenIds = mutableSetOf<String>()
        val normalized = mutableListOf<MedicineTherapyItem>()
        medicines.forEachIndexed { idx, raw ->
            val item = raw.sanitized(fallbackAnchorDate, "med_${idx + 1}")
            if (seenIds.add(item.id)) {
                normalized.add(item)
            }
        }

        // Enforce at most MAX_ACTIVE_MEDICINES active items and assign unique slots 0..5
        val usedSlots = mutableSetOf<Int>()
        val activeIndices = mutableListOf<Int>()
        val result = normalized.toMutableList()

        // First pass: preserve valid unique slots for up to MAX_ACTIVE_MEDICINES active items
        for (i in result.indices) {
            val item = result[i]
            if (item.status == MedicineStatus.ACTIVE) {
                if (activeIndices.size >= MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                    result[i] = item.copy(status = MedicineStatus.PAUSED, slotIndex = -1)
                } else {
                    activeIndices.add(i)
                    if (item.slotIndex in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES && usedSlots.add(item.slotIndex)) {
                        // keep existing slot
                    } else {
                        result[i] = item.copy(slotIndex = -1)
                    }
                }
            } else {
                result[i] = item.copy(slotIndex = -1)
            }
        }

        // Second pass: assign lowest free slot 0..5 to active items without a slot
        for (idx in activeIndices) {
            val item = result[idx]
            if (item.slotIndex !in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                val freeSlot = (0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES).first { !usedSlots.contains(it) }
                usedSlots.add(freeSlot)
                result[idx] = item.copy(slotIndex = freeSlot)
            }
        }

        return copy(
            version = 2,
            medicines = result
        )
    }

    fun activeMedicines(): List<MedicineTherapyItem> =
        medicines.filter { it.status == MedicineStatus.ACTIVE && it.slotIndex in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES }

    fun activeMedicinesForNotifications(): List<MedicineTherapyItem> =
        if (!enabled) emptyList() else medicines.filter { it.isActiveForNotifications() }

    fun hasAnyActiveNotifications(): Boolean =
        enabled && medicines.any { it.isActiveForNotifications() }

    fun toLegacyAudioShadow(): MedicineScheduleConfig = MedicineScheduleConfig(
        enabled = enabled,
        remindersEnabled = hasAnyActiveNotifications(),
        soundEnabled = audio.soundEnabled,
        vibrationEnabled = audio.vibrationEnabled,
        ringtoneUri = audio.ringtoneUri,
        ringtoneTitle = audio.ringtoneTitle
    )
}

data class ScheduledDoseV2(
    val medId: String,
    val medSlot: Int,
    val medName: String,
    val dateKey: String,
    val doseIndex: Int,
    val timeHHMM: String,
    val scheduledAtMillis: Long,
    val expiresAtMillis: Long,
    val totalDosesForMed: Int
) {
    val doseKey: String get() = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
    val occurrenceKey: String get() = MedicineReminderEngine.buildOccurrenceKeyV2(dateKey, medId, doseIndex, scheduledAtMillis)
    val slotCode: Int get() = MedicineReminderEngine.computeSlotCode(medSlot, doseIndex)
}

data class DoseResponseRecordV2(
    val id: String,
    val dateKey: String,
    val medId: String,
    val doseIndex: Int,
    val status: MedicineDoseStatus,
    val source: String,
    val respondedAtMillis: Long,
    val scheduledAtMillis: Long,
    val syncedToJs: Boolean
) {
    val doseKey: String get() = MedicineReminderEngine.buildDoseKeyV2(dateKey, medId, doseIndex)
}

data class RebootPlanV2(
    val deliverNow: List<ScheduledDoseV2>,
    val scheduleFuture: List<ScheduledDoseV2>,
    val expiredSkipped: List<ScheduledDoseV2>
)

