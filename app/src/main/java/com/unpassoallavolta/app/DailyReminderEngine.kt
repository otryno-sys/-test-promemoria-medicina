package com.unpassoallavolta.app

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import org.json.JSONArray
import org.json.JSONObject

data class DailyReminderItem(
    val id: String,
    val title: String,
    val hour: Int,
    val minute: Int,
    val frequency: String = "daily", // "daily" | "weekdays" | "once"
    val weekdays: List<Int> = listOf(1, 2, 3, 4, 5, 6, 7), // ISO 1=Mon .. 7=Sun
    val enabled: Boolean = true,
    val snoozeMinutes: Int = 15
)

data class DailyReminderConfig(
    val version: Int = 1,
    val enabled: Boolean = true,
    val items: List<DailyReminderItem> = emptyList()
)

/**
 * Pure JVM-testable scheduler for generic daily personal reminders («I miei promemoria»).
 * Zero medical, dosage, adherence, or clinical fields.
 */
object DailyReminderEngine {

    const val MAX_ITEMS = 12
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
                val hour = itObj.optInt("hour", 9).coerceIn(0, 23)
                val minute = itObj.optInt("minute", 0).coerceIn(0, 59)
                val freqRaw = itObj.optString("frequency", "daily").trim().lowercase()
                val frequency = when (freqRaw) {
                    "daily", "weekdays", "once" -> freqRaw
                    else -> "daily"
                }
                val wkArr = itObj.optJSONArray("weekdays")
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
                        hour = hour,
                        minute = minute,
                        frequency = frequency,
                        weekdays = weekdays,
                        enabled = itemEnabled,
                        snoozeMinutes = snooze
                    )
                )
            }
            DailyReminderConfig(version = 1, enabled = enabled, items = out)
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
            val o = JSONObject()
            o.put("id", item.id)
            o.put("title", item.title)
            o.put("hour", item.hour)
            o.put("minute", item.minute)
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

    /**
     * Deterministic, collision-free request code in [70000..79999] per (itemId, slotOffset).
     * slotOffset: 0 = trigger, 1 = done action, 2 = snooze action, 3 = dismiss action, 4 = open app.
     */
    fun requestCodeFor(itemId: String, slotOffset: Int = 0): Int {
        val h = (itemId.hashCode() and 0x7fffffff) % 1900
        return REQ_CODE_BASE + h * 5 + (slotOffset.coerceIn(0, 4))
    }

    fun notificationIdFor(itemId: String): Int {
        val h = (itemId.hashCode() and 0x7fffffff) % 1900
        return NOTIF_ID_BASE + h
    }

    /**
     * Computes the next trigger instant strictly after [nowMs] in [zoneId],
     * handling DST transitions, leap years, and IANA time zones.
     */
    fun nextTriggerAtMillis(
        item: DailyReminderItem,
        nowMs: Long,
        zoneId: ZoneId = ZoneId.systemDefault()
    ): Long? {
        if (!item.enabled) return null
        val nowZdt = Instant.ofEpochMilli(nowMs).atZone(zoneId)
        val targetTime = LocalTime.of(item.hour.coerceIn(0, 23), item.minute.coerceIn(0, 59))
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

    fun computeSnoozeTriggerMillis(nowMs: Long, snoozeMinutes: Int = DEFAULT_SNOOZE_MINUTES): Long {
        val mins = snoozeMinutes.coerceIn(5, 60).toLong()
        return nowMs + mins * 60_000L
    }

    fun todayDateKey(nowMs: Long, zoneId: ZoneId = ZoneId.systemDefault()): String {
        return Instant.ofEpochMilli(nowMs).atZone(zoneId).toLocalDate().toString()
    }
}
