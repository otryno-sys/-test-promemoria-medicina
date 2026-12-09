package com.unpassoallavolta.app

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import org.json.JSONArray
import org.json.JSONObject

data class DailyReminderTime(
    val hour: Int,
    val minute: Int
) : Comparable<DailyReminderTime> {
    fun toHHMM(): String = "%02d:%02d".format(hour.coerceIn(0, 23), minute.coerceIn(0, 59))

    override fun compareTo(other: DailyReminderTime): Int {
        val h = hour.compareTo(other.hour)
        return if (h != 0) h else minute.compareTo(other.minute)
    }

    companion object {
        fun parseHHMM(raw: String?): DailyReminderTime? {
            if (raw.isNullOrBlank()) return null
            val parts = raw.trim().split(":")
            if (parts.size != 2) return null
            val h = parts[0].toIntOrNull() ?: return null
            val m = parts[1].toIntOrNull() ?: return null
            if (h !in 0..23 || m !in 0..59) return null
            return DailyReminderTime(h, m)
        }
    }
}

data class DailyReminderItem(
    val id: String,
    val title: String,
    val hour: Int = 9,
    val minute: Int = 0,
    val frequency: String = "daily", // "daily" | "weekdays" | "once"
    val weekdays: List<Int> = listOf(1, 2, 3, 4, 5, 6, 7), // ISO 1=Mon .. 7=Sun
    val enabled: Boolean = true,
    val snoozeMinutes: Int = 15,
    val times: List<DailyReminderTime> = listOf(DailyReminderTime(hour.coerceIn(0, 23), minute.coerceIn(0, 59)))
) {
    fun effectiveTimes(): List<DailyReminderTime> {
        val cleaned = times
            .map { DailyReminderTime(it.hour.coerceIn(0, 23), it.minute.coerceIn(0, 59)) }
            .distinct()
            .sorted()
            .take(DailyReminderEngine.MAX_TIMES_PER_ITEM)
        return if (cleaned.isNotEmpty()) cleaned else listOf(DailyReminderTime(hour.coerceIn(0, 23), minute.coerceIn(0, 59)))
    }
}

data class DailyReminderConfig(
    val version: Int = 2,
    val enabled: Boolean = true,
    val items: List<DailyReminderItem> = emptyList()
)

/**
 * Pure JVM-testable scheduler for generic daily personal reminders («I miei promemoria»).
 * Supports up to 10 independent daily times per reminder.
 * Zero medical, dosage, adherence, or clinical fields.
 */
object DailyReminderEngine {

    const val MAX_ITEMS = 20
    const val MAX_TIMES_PER_ITEM = 10
    const val REQ_CODE_BASE = 70000
    const val REQ_CODE_RANGE = 10000 // 70000..79999
    const val NOTIF_ID_BASE = 71000
    const val DEFAULT_SNOOZE_MINUTES = 15

    fun parseConfig(rawJson: String?): DailyReminderConfig {
        if (rawJson.isNullOrBlank()) return DailyReminderConfig()
        return try {
            val obj = JSONObject(rawJson)
            val enabled = obj.optBoolean("enabled", true)
            val arr = obj.optJSONArray("items") ?: JSONArray()
            val out = mutableListOf<DailyReminderItem>()
            val seenIds = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                if (out.size >= MAX_ITEMS) break
                val itObj = arr.optJSONObject(i) ?: continue
                val id = sanitizeId(itObj.optString("id", ""))
                if (id.isEmpty() || !seenIds.add(id)) continue
                val title = itObj.optString("title", "").trim().take(80)
                if (title.isEmpty()) continue

                // Parse multi-time array (v2.32-test.3+) with automatic migration from legacy single hour/minute/time
                val parsedTimes = linkedSetOf<DailyReminderTime>()
                val timesArr = itObj.optJSONArray("times")
                if (timesArr != null) {
                    for (tIdx in 0 until timesArr.length()) {
                        if (parsedTimes.size >= MAX_TIMES_PER_ITEM) break
                        val rawEntry = timesArr.opt(tIdx)
                        val parsed = when (rawEntry) {
                            is String -> DailyReminderTime.parseHHMM(rawEntry)
                            is JSONObject -> {
                                val h = rawEntry.optInt("hour", -1)
                                val m = rawEntry.optInt("minute", -1)
                                if (h in 0..23 && m in 0..59) DailyReminderTime(h, m) else null
                            }
                            else -> null
                        }
                        if (parsed != null) parsedTimes.add(parsed)
                    }
                }
                if (parsedTimes.isEmpty()) {
                    val legacyTimeStr = itObj.optString("time", "")
                    val fromStr = DailyReminderTime.parseHHMM(legacyTimeStr)
                    if (fromStr != null) {
                        parsedTimes.add(fromStr)
                    } else {
                        val hour = itObj.optInt("hour", 9).coerceIn(0, 23)
                        val minute = itObj.optInt("minute", 0).coerceIn(0, 59)
                        parsedTimes.add(DailyReminderTime(hour, minute))
                    }
                }
                val sortedTimes = parsedTimes.sorted().take(MAX_TIMES_PER_ITEM)
                val first = sortedTimes.first()

                val freqRaw = itObj.optString("frequency", "daily").trim().lowercase()
                val frequency = when (freqRaw) {
                    "daily", "weekdays", "once" -> freqRaw
                    "custom_days" -> "weekdays"
                    else -> "daily"
                }
                val wkArr = itObj.optJSONArray("weekdays") ?: itObj.optJSONArray("daysOfWeek")
                val weekdays = if (wkArr != null) {
                    val set = linkedSetOf<Int>()
                    for (j in 0 until wkArr.length()) {
                        val d = wkArr.optInt(j, -1)
                        if (d in 1..7) set.add(d)
                    }
                    if (set.isEmpty()) listOf(1, 2, 3, 4, 5, 6, 7) else set.sorted()
                } else {
                    listOf(1, 2, 3, 4, 5, 6, 7)
                }
                val itemEnabled = itObj.optBoolean("enabled", true)
                val snooze = itObj.optInt("snoozeMinutes", DEFAULT_SNOOZE_MINUTES).coerceIn(5, 60)
                out.add(
                    DailyReminderItem(
                        id = id,
                        title = title,
                        hour = first.hour,
                        minute = first.minute,
                        frequency = frequency,
                        weekdays = weekdays,
                        enabled = itemEnabled,
                        snoozeMinutes = snooze,
                        times = sortedTimes
                    )
                )
            }
            DailyReminderConfig(version = 2, enabled = enabled, items = out)
        } catch (_: Throwable) {
            DailyReminderConfig()
        }
    }

    fun toJson(config: DailyReminderConfig): String {
        val root = JSONObject()
        root.put("version", config.version)
        root.put("enabled", config.enabled)
        val arr = JSONArray()
        config.items.take(MAX_ITEMS).forEach { item ->
            val effTimes = item.effectiveTimes()
            val first = effTimes.first()
            val o = JSONObject()
            o.put("id", item.id)
            o.put("title", item.title)
            o.put("hour", first.hour)
            o.put("minute", first.minute)
            val tArr = JSONArray()
            effTimes.forEach { tArr.put(it.toHHMM()) }
            o.put("times", tArr)
            o.put("frequency", item.frequency)
            val wk = JSONArray()
            item.weekdays.forEach { wk.put(it) }
            o.put("weekdays", wk)
            o.put("enabled", item.enabled)
            o.put("snoozeMinutes", item.snoozeMinutes)
            arr.put(o)
        }
        root.put("items", arr)
        return root.toString()
    }

    fun sanitizeId(raw: String): String {
        val cleaned = raw.trim().replace(Regex("[^A-Za-z0-9_-]"), "").take(40)
        return cleaned
    }

    fun occurrenceKey(itemId: String, timeHHMM: String): String {
        return "${sanitizeId(itemId)}@${timeHHMM.trim()}"
    }

    /**
     * Deterministic, collision-free request code in [70000..79999] per (itemId, slotOffset).
     * Legacy overload retained for backward compatibility with single-time alarms.
     */
    fun requestCodeFor(itemId: String, slotOffset: Int = 0): Int {
        val h = (itemId.hashCode() and 0x7fffffff) % 1900
        return REQ_CODE_BASE + h * 5 + (slotOffset.coerceIn(0, 4))
    }

    /**
     * Deterministic request code in [70000..79999] per independent occurrence (itemId + HH:MM, slotOffset).
     * slotOffset: 0 = trigger, 1 = done action, 2 = snooze action, 3 = dismiss action, 4 = open app.
     */
    fun requestCodeForOccurrence(itemId: String, timeHHMM: String, slotOffset: Int = 0): Int {
        val key = occurrenceKey(itemId, timeHHMM)
        val h = (key.hashCode() and 0x7fffffff) % 1900
        return REQ_CODE_BASE + h * 5 + (slotOffset.coerceIn(0, 4))
    }

    fun notificationIdFor(itemId: String): Int {
        val h = (itemId.hashCode() and 0x7fffffff) % 1900
        return NOTIF_ID_BASE + h
    }

    fun notificationIdForOccurrence(itemId: String, timeHHMM: String): Int {
        val key = occurrenceKey(itemId, timeHHMM)
        val h = (key.hashCode() and 0x7fffffff) % 1900
        return NOTIF_ID_BASE + h
    }

    /**
     * Computes the next trigger instant strictly after [nowMs] in [zoneId] for a specific occurrence [time],
     * handling DST transitions, leap years, and IANA time zones.
     */
    fun nextTriggerAtMillis(
        item: DailyReminderItem,
        time: DailyReminderTime,
        nowMs: Long,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Long? {
        if (!item.enabled) return null
        val nowZdt = Instant.ofEpochMilli(nowMs).atZone(zoneId)
        val targetTime = LocalTime.of(time.hour.coerceIn(0, 23), time.minute.coerceIn(0, 59))
        val allowedDays: Set<DayOfWeek> = when (item.frequency) {
            "weekdays" -> item.weekdays.mapNotNull { runCatching { DayOfWeek.of(it) }.getOrNull() }.toSet()
                .ifEmpty { DayOfWeek.values().toSet() }
            else -> DayOfWeek.values().toSet()
        }

        val startDate: LocalDate = nowZdt.toLocalDate()
        for (offset in 0L..14L) {
            val candidateDate = startDate.plusDays(offset)
            if (candidateDate.dayOfWeek !in allowedDays) continue
            val candidateZdt = ZonedDateTime.of(candidateDate, targetTime, zoneId)
            val candidateMs = candidateZdt.toInstant().toEpochMilli()
            if (candidateMs > nowMs) {
                return candidateMs
            }
        }
        return null
    }

    /**
     * Legacy overload computing the next trigger for the item's first configured time.
     */
    fun nextTriggerAtMillis(
        item: DailyReminderItem,
        nowMs: Long,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Long? {
        val first = item.effectiveTimes().firstOrNull() ?: return null
        return nextTriggerAtMillis(item, first, nowMs, zoneId)
    }

    fun computeSnoozeTriggerMillis(nowMs: Long, snoozeMinutes: Int = DEFAULT_SNOOZE_MINUTES): Long {
        val mins = snoozeMinutes.coerceIn(5, 60).toLong()
        return nowMs + mins * 60_000L
    }

    fun todayDateKey(nowMs: Long, zoneId: ZoneId = ZoneId.systemDefault()): String {
        return Instant.ofEpochMilli(nowMs).atZone(zoneId).toLocalDate().toString()
    }
}
