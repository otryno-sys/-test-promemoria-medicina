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
}
