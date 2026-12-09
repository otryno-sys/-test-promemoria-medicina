package com.unpassoallavolta.app

import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DailyReminderEngineTest {

    @Test
    fun parseConfig_handlesValidMultiTimeJsonAndCapsAt10TimesAndDeduplicates() {
        val json = """
            {
              "enabled": true,
              "items": [
                {
                  "id": "rem_water",
                  "title": "Bere acqua",
                  "times": ["16:00", "08:00", "10:00", "08:00", "12:00", "14:00", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00"],
                  "frequency": "daily",
                  "enabled": true,
                  "snoozeMinutes": 15
                }
              ]
            }
        """.trimIndent()
        val cfg = DailyReminderEngine.parseConfig(json)
        assertTrue(cfg.enabled)
        assertEquals(1, cfg.items.size)
        val item = cfg.items[0]
        assertEquals("rem_water", item.id)
        assertEquals("Bere acqua", item.title)
        assertEquals(DailyReminderEngine.MAX_TIMES_PER_ITEM, item.times.size)
        // Sorted & deduplicated
        assertEquals("08:00", item.times.first().toHHMM())
        assertEquals(8, item.hour)
        assertEquals(0, item.minute)
        assertEquals(item.times.size, item.times.map { it.toHHMM() }.toSet().size)
    }

    @Test
    fun parseConfig_migratesLegacySingleTimeReminderFrom232Test2() {
        val legacyJson = """
            {
              "enabled": true,
              "items": [
                {"id": "rem_1", "title": "Fare una pausa", "hour": 11, "minute": 30, "frequency": "custom_days", "daysOfWeek": [1,2,3,4,5], "enabled": true}
              ]
            }
        """.trimIndent()
        val cfg = DailyReminderEngine.parseConfig(legacyJson)
        assertEquals(1, cfg.items.size)
        val item = cfg.items[0]
        assertEquals(1, item.times.size)
        assertEquals("11:30", item.times[0].toHHMM())
        assertEquals("weekdays", item.frequency)
        assertEquals(listOf(1, 2, 3, 4, 5), item.weekdays)

        // Round-trip through toJson -> parseConfig preserves all fields
        val roundTripped = DailyReminderEngine.parseConfig(DailyReminderEngine.toJson(cfg))
        assertEquals(cfg.items[0].times, roundTripped.items[0].times)
        assertEquals(cfg.items[0].frequency, roundTripped.items[0].frequency)
    }

    @Test
    fun perOccurrenceIdsAndRequestCodes_areUniqueAcross10TimesOfSameReminder() {
        val times = listOf("08:00", "09:00", "10:00", "11:00", "12:00", "14:00", "16:00", "18:00", "20:00", "22:00")
        val notifIds = times.map { DailyReminderEngine.notificationIdForOccurrence("rem_water", it) }.toSet()
        assertEquals("All 10 occurrences must have distinct notification IDs", 10, notifIds.size)

        val allReqCodes = mutableSetOf<Int>()
        times.forEach { t ->
            for (slot in 0..4) {
                val rc = DailyReminderEngine.requestCodeForOccurrence("rem_water", t, slot)
                assertTrue(rc in DailyReminderEngine.REQ_CODE_BASE until (DailyReminderEngine.REQ_CODE_BASE + DailyReminderEngine.REQ_CODE_RANGE))
                allReqCodes.add(rc)
            }
        }
        assertEquals("All 50 (10 times x 5 slots) request codes must be distinct", 50, allReqCodes.size)
    }

    @Test
    fun nextTriggerAtMillis_computesIndependentTimesForSameReminder() {
        val zone = ZoneId.of("Europe/Rome")
        val t1 = DailyReminderTime(8, 0)
        val t2 = DailyReminderTime(10, 0)
        val t3 = DailyReminderTime(12, 0)
        val item = DailyReminderItem(
            id = "rem_water",
            title = "Bere acqua",
            times = listOf(t1, t2, t3),
            frequency = "daily",
            enabled = true
        )
        // Current time is 09:00 on 2026-12-09
        val nowMs = ZonedDateTime.of(2026, 12, 9, 9, 0, 0, 0, zone).toInstant().toEpochMilli()

        val next1 = DailyReminderEngine.nextTriggerAtMillis(item, t1, nowMs, zone)!!
        val next2 = DailyReminderEngine.nextTriggerAtMillis(item, t2, nowMs, zone)!!
        val next3 = DailyReminderEngine.nextTriggerAtMillis(item, t3, nowMs, zone)!!

        // 08:00 already passed -> scheduled for tomorrow 2026-12-10 08:00
        assertEquals(10, java.time.Instant.ofEpochMilli(next1).atZone(zone).dayOfMonth)
        assertEquals(8, java.time.Instant.ofEpochMilli(next1).atZone(zone).hour)
        // 10:00 and 12:00 are still upcoming today 2026-12-09
        assertEquals(9, java.time.Instant.ofEpochMilli(next2).atZone(zone).dayOfMonth)
        assertEquals(10, java.time.Instant.ofEpochMilli(next2).atZone(zone).hour)
        assertEquals(9, java.time.Instant.ofEpochMilli(next3).atZone(zone).dayOfMonth)
        assertEquals(12, java.time.Instant.ofEpochMilli(next3).atZone(zone).hour)
        assertNotEquals(next2, next3)
    }

    @Test
    fun nextTriggerAtMillis_disabledItemReturnsNull_andSnoozeAddsExactMinutes() {
        val zone = ZoneId.of("Europe/Rome")
        val item = DailyReminderItem(id = "rem_off", title = "Pausa", times = listOf(DailyReminderTime(10, 0)), enabled = false)
        val nowMs = ZonedDateTime.of(2026, 12, 9, 9, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertNull(DailyReminderEngine.nextTriggerAtMillis(item, item.times[0], nowMs, zone))

        val snoozeMs = DailyReminderEngine.computeSnoozeTriggerMillis(nowMs, 15)
        assertNotNull(snoozeMs)
        assertEquals(15 * 60_000L, snoozeMs - nowMs)
    }
}
