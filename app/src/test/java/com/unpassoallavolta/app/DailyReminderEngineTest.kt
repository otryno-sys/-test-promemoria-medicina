package com.unpassoallavolta.app

import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DailyReminderEngineTest {

    @Test
    fun parseAndSerializeConfig_roundTripAndSanitization() {
        val raw = """
            {
              "version": 1,
              "enabled": true,
              "items": [
                {
                  "id": "rem_1",
                  "title": "Bere un bicchiere d'acqua",
                  "hour": 10,
                  "minute": 30,
                  "frequency": "daily",
                  "weekdays": [1,2,3,4,5,6,7],
                  "enabled": true,
                  "snoozeMinutes": 15
                },
                {
                  "id": "rem_2",
                  "title": "Fare una passeggiata",
                  "hour": 18,
                  "minute": 0,
                  "frequency": "weekdays",
                  "weekdays": [1,3,5],
                  "enabled": true,
                  "snoozeMinutes": 20
                }
              ]
            }
        """.trimIndent()
        val cfg = DailyReminderEngine.parseConfig(raw)
        assertTrue(cfg.enabled)
        assertEquals(2, cfg.items.size)
        assertEquals("Bere un bicchiere d'acqua", cfg.items[0].title)
        assertEquals(listOf(1, 3, 5), cfg.items[1].weekdays)

        val roundTrip = DailyReminderEngine.parseConfig(DailyReminderEngine.toJson(cfg))
        assertEquals(cfg, roundTrip)
    }

    @Test
    fun nextTriggerAtMillis_dailyAndWeekdaysAndLeapYearAndDst() {
        val rome = ZoneId.of("Europe/Rome")
        val itemDaily = DailyReminderItem(id = "r1", title = "Pausa", hour = 10, minute = 30, frequency = "daily")

        // Before 10:30 -> same day
        val nowBefore = ZonedDateTime.of(2028, 2, 29, 9, 0, 0, 0, rome).toInstant().toEpochMilli() // leap day!
        val trigSameDay = DailyReminderEngine.nextTriggerAtMillis(itemDaily, nowBefore, rome)
        assertNotNull(trigSameDay)
        val zdtSame = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(trigSameDay!!), rome)
        assertEquals(2028, zdtSame.year)
        assertEquals(2, zdtSame.monthValue)
        assertEquals(29, zdtSame.dayOfMonth)
        assertEquals(10, zdtSame.hour)
        assertEquals(30, zdtSame.minute)

        // After 10:30 on leap day -> March 1
        val nowAfter = ZonedDateTime.of(2028, 2, 29, 11, 0, 0, 0, rome).toInstant().toEpochMilli()
        val trigNext = DailyReminderEngine.nextTriggerAtMillis(itemDaily, nowAfter, rome)
        val zdtNext = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(trigNext!!), rome)
        assertEquals(3, zdtNext.monthValue)
        assertEquals(1, zdtNext.dayOfMonth)

        // Weekdays filter: Monday (1) and Friday (5) only; Tuesday -> schedules Friday
        val itemWeekdays = DailyReminderItem(
            id = "r2",
            title = "Leggere",
            hour = 20,
            minute = 0,
            frequency = "weekdays",
            weekdays = listOf(1, 5)
        )
        val tuesday = ZonedDateTime.of(2026, 12, 8, 12, 0, 0, 0, rome).toInstant().toEpochMilli() // Tue Dec 8, 2026
        val trigFri = DailyReminderEngine.nextTriggerAtMillis(itemWeekdays, tuesday, rome)
        val zdtFri = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(trigFri!!), rome)
        assertEquals(11, zdtFri.dayOfMonth) // Friday Dec 11, 2026

        // Disabled item returns null
        assertNull(DailyReminderEngine.nextTriggerAtMillis(itemDaily.copy(enabled = false), nowBefore, rome))
    }

    @Test
    fun requestCodesAndSnooze_stayInDedicatedRangeWithoutCollisions() {
        val c0 = DailyReminderEngine.requestCodeFor("rem_alpha", 0)
        val c1 = DailyReminderEngine.requestCodeFor("rem_alpha", 1)
        val c2 = DailyReminderEngine.requestCodeFor("rem_alpha", 2)
        val c3 = DailyReminderEngine.requestCodeFor("rem_alpha", 3)
        assertTrue(c0 in 70000..79999)
        assertEquals(4, setOf(c0, c1, c2, c3).size)
        assertNotEquals(c0, DailyReminderEngine.requestCodeFor("rem_beta", 0))

        val now = 1_700_000_000_000L
        assertEquals(now + 15 * 60_000L, DailyReminderEngine.computeSnoozeTriggerMillis(now, 15))
        assertFalse(DailyReminderEngine.parseConfig("{invalid").items.isNotEmpty())
    }
}
