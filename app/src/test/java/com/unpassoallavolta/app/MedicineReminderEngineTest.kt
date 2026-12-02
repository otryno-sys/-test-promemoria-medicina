package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

class MedicineReminderEngineTest {

    private val zone: ZoneId = ZoneId.of("Europe/Rome")

    private fun millisAt(date: String, hour: Int, minute: Int, second: Int = 0): Long {
        return ZonedDateTime.of(
            LocalDate.parse(date),
            LocalTime.of(hour, minute, second),
            zone
        ).toInstant().toEpochMilli()
    }

    @Test
    fun dailySchedule_triggersAtExactTimeAndRollsOverToNextDay() {
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.DAILY,
            reminderTime = "08:30"
        )
        val beforeMillis = millisAt("2026-11-30", 8, 0)
        val next = MedicineReminderEngine.computeNextUpcomingDose(config, 0, beforeMillis, emptySet(), zone)
        assertNotNull(next)
        assertEquals("2026-11-30", next!!.dateKey)
        assertEquals("08:30", next.timeHHMM)
        assertEquals(millisAt("2026-11-30", 8, 30), next.scheduledAtMillis)
        assertEquals(millisAt("2026-11-30", 9, 0), next.expiresAtMillis)

        // Exact trigger evaluation
        val evalExact = MedicineReminderEngine.evaluateTrigger(
            config = config,
            dose = next,
            nowMillis = millisAt("2026-11-30", 8, 30),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = emptySet()
        )
        assertEquals(TriggerEvaluation.SHOULD_SHOW, evalExact)

        // After firing at 08:30, next upcoming is tomorrow at 08:30
        val afterMillis = millisAt("2026-11-30", 8, 30)
        val tomorrow = MedicineReminderEngine.computeNextUpcomingDose(config, 0, afterMillis, emptySet(), zone)
        assertNotNull(tomorrow)
        assertEquals("2026-12-01", tomorrow!!.dateKey)
        assertEquals(millisAt("2026-12-01", 8, 30), tomorrow.scheduledAtMillis)
    }

    @Test
    fun weekdaysSchedule_skipsUnselectedWeekendDays() {
        // 2026-11-27 = Friday (5), 2026-11-28 = Saturday (6), 2026-11-29 = Sunday (0), 2026-11-30 = Monday (1)
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.WEEKDAYS,
            weekdays = listOf(1, 2, 3, 4, 5), // Mon-Fri
            reminderTime = "09:00"
        )
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-27"), config))
        assertFalse(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-28"), config))
        assertFalse(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-29"), config))
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-30"), config))

        // Friday after 09:00 -> jumps straight to Monday 09:00
        val fridayAfter = millisAt("2026-11-27", 9, 1)
        val next = MedicineReminderEngine.computeNextUpcomingDose(config, 0, fridayAfter, emptySet(), zone)
        assertNotNull(next)
        assertEquals("2026-11-30", next!!.dateKey)
        assertEquals("09:00", next.timeHHMM)
    }

    @Test
    fun alternateDaysSchedule_respectsAnchorDate() {
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.ALTERNATE,
            anchorDate = "2026-11-30",
            reminderTime = "10:00"
        )
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-28"), config))
        assertFalse(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-29"), config))
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-11-30"), config))
        assertFalse(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-12-01"), config))
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(LocalDate.parse("2026-12-02"), config))

        val afterAnchorDose = millisAt("2026-11-30", 10, 5)
        val next = MedicineReminderEngine.computeNextUpcomingDose(config, 0, afterAnchorDose, emptySet(), zone)
        assertNotNull(next)
        assertEquals("2026-12-02", next!!.dateKey)
    }

    @Test
    fun multidoseSchedule_supportsTwoThreeAndFourIndependentDoses() {
        val doseTimes = listOf("08:00", "13:30", "19:00", "22:30")
        for (count in listOf(2, 3, 4)) {
            val config = MedicineScheduleConfig(
                enabled = true,
                remindersEnabled = true,
                mode = MedicineMode.MULTIDOSE,
                dosesPerDay = count,
                doseTimes = doseTimes
            )
            val doses = MedicineReminderEngine.getScheduledDosesForDate(LocalDate.parse("2026-11-30"), config, zone)
            assertEquals(count, doses.size)
            for (i in 0 until count) {
                assertEquals(i, doses[i].doseIndex)
                assertEquals(doseTimes[i], doses[i].timeHHMM)
                assertEquals(count, doses[i].totalDosesForDay)
            }
        }
    }

    @Test
    fun modifica1_remindersRemainActiveIndependentOfRestDays() {
        // MedicineReminderEngine intentionally has no rest-day flag:
        // even when a day in the diary has riposo=true, medicines are still due and scheduled.
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.DAILY,
            reminderTime = "08:00"
        )
        val restDayDate = LocalDate.parse("2026-11-30")
        assertTrue(MedicineReminderEngine.isMedicineDueOnDate(restDayDate, config))

        val upcoming = MedicineReminderEngine.computeAllUpcomingDoses(
            config = config,
            nowMillis = millisAt("2026-11-30", 7, 30),
            answeredDoseKeys = emptySet(),
            zoneId = zone
        )
        assertEquals(1, upcoming.size)
        assertEquals("2026-11-30", upcoming[0].dateKey)
        assertEquals(
            TriggerEvaluation.SHOULD_SHOW,
            MedicineReminderEngine.evaluateTrigger(
                config = config,
                dose = upcoming[0],
                nowMillis = millisAt("2026-11-30", 8, 0),
                answeredDoseKeys = emptySet(),
                deliveredOccurrenceKeys = emptySet()
            )
        )
    }

    @Test
    fun modifica2_threeStatesYesNoNoneAndMultidoseIndependence() {
        val dose0Yes = DoseResponseRecord(
            id = "2026-11-30#0#yes",
            dateKey = "2026-11-30",
            doseIndex = 0,
            status = MedicineDoseStatus.YES,
            source = "notification",
            respondedAtMillis = millisAt("2026-11-30", 8, 5),
            scheduledAtMillis = millisAt("2026-11-30", 8, 0),
            syncedToJs = false
        )
        val dose1No = DoseResponseRecord(
            id = "2026-11-30#1#no",
            dateKey = "2026-11-30",
            doseIndex = 1,
            status = MedicineDoseStatus.NO,
            source = "notification",
            respondedAtMillis = millisAt("2026-11-30", 14, 10),
            scheduledAtMillis = millisAt("2026-11-30", 14, 0),
            syncedToJs = false
        )

        var map = emptyMap<String, DoseResponseRecord>()
        map = MedicineReminderEngine.applyResponseIdempotent(map, dose0Yes)
        map = MedicineReminderEngine.applyResponseIdempotent(map, dose1No)

        // Dose 0 = YES, Dose 1 = NO, Dose 2 = absent (Nessuna risposta)
        assertEquals(MedicineDoseStatus.YES, map["2026-11-30#0"]?.status)
        assertEquals(MedicineDoseStatus.NO, map["2026-11-30#1"]?.status)
        assertEquals(null, map["2026-11-30#2"])

        // Confirming dose 1 as NO did not overwrite dose 0 (still YES)
        val pending = MedicineReminderEngine.getPendingSyncRecords(map)
        assertEquals(2, pending.size)
        assertEquals(0, pending[0].doseIndex)
        assertEquals(MedicineDoseStatus.YES, pending[0].status)
        assertEquals(1, pending[1].doseIndex)
        assertEquals(MedicineDoseStatus.NO, pending[1].status)

        // In 3-dose therapy at 15:00, dose 2 (20:00) is still scheduled today, while doses 0 & 1 roll to tomorrow
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.MULTIDOSE,
            dosesPerDay = 3,
            doseTimes = listOf("08:00", "14:00", "20:00", "22:00")
        )
        val upcoming = MedicineReminderEngine.computeAllUpcomingDoses(
            config = config,
            nowMillis = millisAt("2026-11-30", 15, 0),
            answeredDoseKeys = map.keys,
            zoneId = zone
        )
        assertEquals(3, upcoming.size)
        assertEquals("2026-12-01", upcoming[0].dateKey)
        assertEquals("2026-12-01", upcoming[1].dateKey)
        assertEquals("2026-11-30", upcoming[2].dateKey) // Dose 2 still unanswered today!
    }

    @Test
    fun modifica3_thirtyMinuteWindowPreCancelPostCloseAndExpiry() {
        val scheduled = millisAt("2026-11-30", 8, 0)

        // Pre-window: [07:30, 08:00)
        assertFalse(MedicineReminderEngine.isWithinPreWindow(millisAt("2026-11-30", 7, 29, 59), scheduled))
        assertTrue(MedicineReminderEngine.isWithinPreWindow(millisAt("2026-11-30", 7, 30, 0), scheduled))
        assertTrue(MedicineReminderEngine.isWithinPreWindow(millisAt("2026-11-30", 7, 59, 59), scheduled))
        assertFalse(MedicineReminderEngine.isWithinPreWindow(millisAt("2026-11-30", 8, 0, 0), scheduled))

        // Post-window: [08:00, 08:30)
        assertFalse(MedicineReminderEngine.isWithinPostWindow(millisAt("2026-11-30", 7, 59, 59), scheduled))
        assertTrue(MedicineReminderEngine.isWithinPostWindow(millisAt("2026-11-30", 8, 0, 0), scheduled))
        assertTrue(MedicineReminderEngine.isWithinPostWindow(millisAt("2026-11-30", 8, 29, 59), scheduled))
        assertFalse(MedicineReminderEngine.isWithinPostWindow(millisAt("2026-11-30", 8, 30, 0), scheduled))

        // Expiration: >= 08:30:00
        assertFalse(MedicineReminderEngine.isExpired(millisAt("2026-11-30", 8, 29, 59), scheduled))
        assertTrue(MedicineReminderEngine.isExpired(millisAt("2026-11-30", 8, 30, 0), scheduled))
        assertTrue(MedicineReminderEngine.isExpired(millisAt("2026-11-30", 9, 15, 0), scheduled))
        assertEquals(0L, MedicineReminderEngine.remainingValidityMillis(millisAt("2026-11-30", 8, 30, 0), scheduled))

        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.DAILY,
            reminderTime = "08:00"
        )
        val dose = MedicineReminderEngine.getScheduledDose("2026-11-30", 0, config, zone)!!

        // Manual log at 07:40 (20 min BEFORE) -> answeredKeys contains doseKey -> suppressed and next shifts to tomorrow
        val answered = setOf(dose.doseKey)
        assertEquals(
            TriggerEvaluation.SKIP_ALREADY_ANSWERED,
            MedicineReminderEngine.evaluateTrigger(config, dose, millisAt("2026-11-30", 8, 0), answered, emptySet())
        )
        val nextAfterPreLog = MedicineReminderEngine.computeNextUpcomingDose(
            config = config,
            doseIndex = 0,
            afterMillis = millisAt("2026-11-30", 7, 40),
            answeredDoseKeys = answered,
            zoneId = zone
        )
        assertNotNull(nextAfterPreLog)
        assertEquals("2026-12-01", nextAfterPreLog!!.dateKey)

        // Late delivery at 08:30:00 (exact 30 min) -> SKIP_EXPIRED (never show late!)
        assertEquals(
            TriggerEvaluation.SKIP_EXPIRED,
            MedicineReminderEngine.evaluateTrigger(config, dose, millisAt("2026-11-30", 8, 30, 0), emptySet(), emptySet())
        )

        // Early spurious wakeup at 07:50 -> SKIP_TOO_EARLY
        assertEquals(
            TriggerEvaluation.SKIP_TOO_EARLY,
            MedicineReminderEngine.evaluateTrigger(config, dose, millisAt("2026-11-30", 7, 50, 0), emptySet(), emptySet())
        )
    }

    @Test
    fun modifica3_rebootNeverRecoversExpiredNotificationsAndAvoidsDuplicates() {
        val config = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.MULTIDOSE,
            dosesPerDay = 3,
            doseTimes = listOf("08:00", "14:00", "20:00", "22:00")
        )

        // Reboot at 14:35:
        // - Dose 0 (08:00) expired at 08:30 -> MUST NOT be recovered
        // - Dose 1 (14:00) expired at 14:30 -> MUST NOT be recovered
        // - Dose 2 (20:00) is future -> MUST be scheduled today at 20:00
        val planExpired = MedicineReminderEngine.computeRebootPlan(
            config = config,
            nowMillis = millisAt("2026-11-30", 14, 35),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = emptySet(),
            zoneId = zone
        )
        assertTrue(planExpired.deliverNow.isEmpty())
        assertTrue(planExpired.expiredSkipped.any { it.dateKey == "2026-11-30" && it.doseIndex == 0 })
        assertTrue(planExpired.expiredSkipped.any { it.dateKey == "2026-11-30" && it.doseIndex == 1 })
        assertEquals("2026-12-01", planExpired.scheduleFuture[0].dateKey)
        assertEquals("2026-12-01", planExpired.scheduleFuture[1].dateKey)
        assertEquals("2026-11-30", planExpired.scheduleFuture[2].dateKey)

        // Reboot at 14:10 when Dose 1 (14:00) was NOT delivered and NOT answered:
        // - Dose 0 (08:00) expired -> NOT delivered
        // - Dose 1 (14:00) still in 30-min window (20 min left) -> delivered once
        val planInWindow = MedicineReminderEngine.computeRebootPlan(
            config = config,
            nowMillis = millisAt("2026-11-30", 14, 10),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = emptySet(),
            zoneId = zone
        )
        assertEquals(1, planInWindow.deliverNow.size)
        assertEquals(1, planInWindow.deliverNow[0].doseIndex)
        assertEquals(20L * 60L * 1000L, MedicineReminderEngine.remainingValidityMillis(millisAt("2026-11-30", 14, 10), planInWindow.deliverNow[0].scheduledAtMillis))

        // Same reboot at 14:10 if Dose 1 was ALREADY delivered -> NO duplicate delivery!
        val deliveredKey = planInWindow.deliverNow[0].occurrenceKey
        val planNoDup = MedicineReminderEngine.computeRebootPlan(
            config = config,
            nowMillis = millisAt("2026-11-30", 14, 10),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = setOf(deliveredKey),
            zoneId = zone
        )
        assertTrue(planNoDup.deliverNow.isEmpty())
    }

    @Test
    fun deduplicationAndIdempotentSync_preventDuplicateNotificationsAndDoubleSync() {
        val config = MedicineScheduleConfig(enabled = true, remindersEnabled = true, mode = MedicineMode.DAILY, reminderTime = "08:00")
        val dose = MedicineReminderEngine.getScheduledDose("2026-11-30", 0, config, zone)!!

        // Duplicate trigger for same occurrence is blocked
        assertEquals(
            TriggerEvaluation.SKIP_ALREADY_DELIVERED,
            MedicineReminderEngine.evaluateTrigger(
                config = config,
                dose = dose,
                nowMillis = millisAt("2026-11-30", 8, 1),
                answeredDoseKeys = emptySet(),
                deliveredOccurrenceKeys = setOf(dose.occurrenceKey)
            )
        )

        // Idempotent response sync: once synced, receiving identical confirmation does not re-queue
        val recSynced = DoseResponseRecord(
            id = "2026-11-30#0#yes",
            dateKey = "2026-11-30",
            doseIndex = 0,
            status = MedicineDoseStatus.YES,
            source = "notification",
            respondedAtMillis = millisAt("2026-11-30", 8, 2),
            scheduledAtMillis = dose.scheduledAtMillis,
            syncedToJs = true
        )
        val duplicateTap = recSynced.copy(syncedToJs = false, respondedAtMillis = millisAt("2026-11-30", 8, 3))
        val merged = MedicineReminderEngine.applyResponseIdempotent(
            mapOf(recSynced.doseKey to recSynced),
            duplicateTap
        )
        assertEquals(1, merged.size)
        assertTrue(merged[recSynced.doseKey]!!.syncedToJs)
        assertTrue(MedicineReminderEngine.getPendingSyncRecords(merged).isEmpty())
    }

    @Test
    fun storeJsonSerializationAndDynamicNotificationChannelId() {
        val defaults = MedicineScheduleConfig().sanitized("2026-11-30")
        assertTrue(defaults.soundEnabled)
        assertTrue(defaults.vibrationEnabled)

        val custom = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.MULTIDOSE,
            weekdays = listOf(1, 3, 5),
            dosesPerDay = 3,
            anchorDate = "2026-11-30",
            reminderTime = "08:15",
            doseTimes = listOf("08:00", "13:00", "20:00", "22:00"),
            soundEnabled = true,
            vibrationEnabled = false,
            ringtoneUri = "content://media/internal/audio/media/42",
            ringtoneTitle = "Breeze"
        )
        val jsonStr = MedicineReminderStore.configToJson(custom).toString()
        val parsed = MedicineReminderStore.configFromJsonString(jsonStr, "2026-11-30")
        assertEquals(custom, parsed)

        // Channel IDs must change whenever sound, vibration, or ringtoneUri changes
        val chDefault = NotificationHelper.computeMedicineChannelId(defaults)
        val chNoSound = NotificationHelper.computeMedicineChannelId(defaults.copy(soundEnabled = false))
        val chNoVib = NotificationHelper.computeMedicineChannelId(defaults.copy(vibrationEnabled = false))
        val chCustomTone = NotificationHelper.computeMedicineChannelId(defaults.copy(ringtoneUri = "content://media/internal/audio/media/42"))

        assertNotEquals(chDefault, chNoSound)
        assertNotEquals(chDefault, chNoVib)
        assertNotEquals(chDefault, chCustomTone)
        assertNotEquals(chNoSound, chNoVib)

        // Responses JSON round-trip
        val rec = DoseResponseRecord(
            id = "2026-11-30#2#no",
            dateKey = "2026-11-30",
            doseIndex = 2,
            status = MedicineDoseStatus.NO,
            source = "notification",
            respondedAtMillis = 123456789L,
            scheduledAtMillis = 123450000L,
            syncedToJs = false
        )
        val respJson = MedicineReminderStore.responsesToJson(mapOf(rec.doseKey to rec)).toString()
        val parsedResp = MedicineReminderStore.responsesFromJsonString(respJson)
        assertEquals(1, parsedResp.size)
        assertEquals(rec, parsedResp[rec.doseKey])
    }

    @Test
    fun diagnosticLogger_enforces80LineLimitDebugOnlyGateAndPrivacySanitization() {
        assertEquals("UPAV_MED_DEBUG", MedDebugLog.TAG)
        assertEquals(80, MedDebugLog.MAX_LINES)

        // Release builds do not have FLAG_DEBUGGABLE (0x2); Debug builds do
        assertFalse(MedDebugLog.isDebuggableFlags(0))
        assertTrue(MedDebugLog.isDebuggableFlags(android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE))

        // Ring buffer strictly bounded to 80 lines (keeps newest)
        var lines = emptyList<String>()
        for (i in 1..120) {
            lines = MedDebugLog.appendBounded(lines, "line-$i")
        }
        assertEquals(80, lines.size)
        assertEquals("line-41", lines.first())
        assertEquals("line-120", lines.last())

        // Sanitized config never includes custom ringtone URI or title
        val custom = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.DAILY,
            reminderTime = "14:25",
            ringtoneUri = "content://secret-user-ringtone/my_medicine_name",
            ringtoneTitle = "Personal Private Name"
        )
        val summary = MedDebugLog.sanitizeConfigSummary(custom)
        assertTrue(summary.contains("reminderTime=14:25"))
        assertTrue(summary.contains("hasCustomRingtone=true"))
        assertFalse(summary.contains("secret-user-ringtone"))
        assertFalse(summary.contains("Personal Private Name"))

        // Throwable formatting must NEVER leak raw exception message or JSON fragments
        val leakyEx = org.json.JSONException("Unterminated object at character 10 of {\"medicine\":\"SecretPill\",\"note\":\"Private\"}")
        val formattedEx = MedDebugLog.formatSafeThrowable(leakyEx)
        assertTrue(formattedEx.contains("JSONException"))
        assertFalse(formattedEx.contains("SecretPill"))
        assertFalse(formattedEx.contains("Private"))
        assertFalse(formattedEx.contains("Unterminated"))

        // States summary masks yes/no as answered and none as unanswered
        val statesSummary = MedDebugLog.sanitizeStatesSummary(
            "2026-12-01" to mapOf(
                0 to MedicineDoseStatus.YES,
                1 to MedicineDoseStatus.NO,
                2 to MedicineDoseStatus.NONE
            )
        )
        assertEquals("dateKey=2026-12-01 states={0=answered,1=answered,2=unanswered}", statesSummary)
        assertFalse(statesSummary.contains("yes"))
        assertFalse(statesSummary.contains("no"))
    }

    @Test
    fun v2_idUniquenessAcrossAllSlotsSevenConsecutiveDaysAndYearTransitions() {
        val allIds = mutableSetOf<Int>()

        // Trigger & expiry requestCodes for all 6x6 = 36 slots
        for (m in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
            for (k in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
                val trig = MedicineReminderEngine.computeTriggerRequestCodeV2(m, k)
                val exp = MedicineReminderEngine.computeExpiryRequestCodeV2(m, k)
                assertTrue(trig in 10000..10055)
                assertTrue(exp in 11000..11055)
                assertTrue("Duplicate trigger reqCode $trig", allIds.add(trig))
                assertTrue("Duplicate expiry reqCode $exp", allIds.add(exp))
            }
        }

        // Across 7 consecutive days crossing non-leap year boundary (2026-12-29 .. 2027-01-04)
        val nonLeapWeek = (0L..6L).map { LocalDate.parse("2026-12-29").plusDays(it) }
        val nonLeapBuckets = nonLeapWeek.map { MedicineReminderEngine.computeDayBucket(it) }.toSet()
        assertEquals(7, nonLeapBuckets.size)
        assertNotEquals(
            MedicineReminderEngine.computeDayBucket(LocalDate.parse("2026-12-31")),
            MedicineReminderEngine.computeDayBucket(LocalDate.parse("2027-01-01"))
        )

        // Across 7 consecutive days crossing leap year boundary (2024-12-29 .. 2025-01-04)
        val leapWeek = (0L..6L).map { LocalDate.parse("2024-12-29").plusDays(it) }
        val leapBuckets = leapWeek.map { MedicineReminderEngine.computeDayBucket(it) }.toSet()
        assertEquals(7, leapBuckets.size)
        assertNotEquals(
            MedicineReminderEngine.computeDayBucket(LocalDate.parse("2024-12-31")),
            MedicineReminderEngine.computeDayBucket(LocalDate.parse("2025-01-01"))
        )

        // Verify zero collisions among notifId, open, yes, no across all 7 days x 6 meds x 6 doses
        for (date in nonLeapWeek) {
            val dk = MedicineReminderEngine.formatDate(date)
            for (m in 0 until MedicineReminderEngine.MAX_ACTIVE_MEDICINES) {
                for (k in 0 until MedicineReminderEngine.MAX_DOSES_PER_MEDICINE) {
                    val notifId = MedicineReminderEngine.computeDeterministicNotificationIdV2(dk, m, k)
                    val openReq = MedicineReminderEngine.computeOpenRequestCodeV2(dk, m, k)
                    val yesReq = MedicineReminderEngine.computeYesRequestCodeV2(dk, m, k)
                    val noReq = MedicineReminderEngine.computeNoRequestCodeV2(dk, m, k)
                    assertTrue(notifId in 20000..20655)
                    assertTrue(openReq in 30000..30655)
                    assertTrue(yesReq in 40000..40655)
                    assertTrue(noReq in 50000..50655)
                    assertTrue("Collision notifId=$notifId", allIds.add(notifId))
                    assertTrue("Collision openReq=$openReq", allIds.add(openReq))
                    assertTrue("Collision yesReq=$yesReq", allIds.add(yesReq))
                    assertTrue("Collision noReq=$noReq", allIds.add(noReq))
                }
            }
        }
        // 36*2 alarms + 7*36*4 notification/action IDs = 72 + 1008 = 1080 unique IDs, all >= 10000
        assertEquals(1080, allIds.size)
        assertTrue(allIds.all { it >= 10000 })
    }

    @Test
    fun v2_sixActiveMedicinesMaxLimitIndependentWeekdaysAndSixDoses() {
        val meds = (0..6).map { i ->
            MedicineTherapyItem(
                id = "med_${i + 1}",
                slotIndex = i,
                name = "Farmaco ${i + 1}",
                status = MedicineStatus.ACTIVE,
                remindersEnabled = true,
                weekdays = if (i % 2 == 0) listOf(1, 3, 5) else listOf(0, 2, 4, 6),
                doseTimes = MedicineReminderEngine.DEFAULT_DOSE_TIMES_V2.take((i % 6) + 1)
            )
        }
        val sanitized = MedicineTherapiesConfig(
            enabled = true,
            medicines = meds
        ).sanitized("2026-11-30")

        // Strictly max 6 active medicines; 7th coerced to PAUSED with slotIndex = -1
        assertEquals(6, sanitized.activeMedicines().size)
        assertEquals(listOf(0, 1, 2, 3, 4, 5), sanitized.activeMedicines().map { it.slotIndex }.sorted())
        val seventh = sanitized.medicines.first { it.id == "med_7" }
        assertEquals(MedicineStatus.PAUSED, seventh.status)
        assertEquals(-1, seventh.slotIndex)
        assertEquals(listOf(1, 3, 5), seventh.weekdays) // weekdays preserved on pause!

        // 2026-11-30 is Monday (JS weekday = 1): even-indexed active meds (med_1, med_3, med_5) are due; odd-indexed (med_2, med_4, med_6) are NOT due
        val monday = LocalDate.parse("2026-11-30")
        assertTrue(MedicineReminderEngine.isMedicineDueOnDateV2(monday, sanitized.medicines[0]))
        assertFalse(MedicineReminderEngine.isMedicineDueOnDateV2(monday, sanitized.medicines[1]))
        assertEquals(1, MedicineReminderEngine.getScheduledDosesForMedicineOnDate(monday, sanitized.medicines[0], zone).size)
        assertEquals(0, MedicineReminderEngine.getScheduledDosesForMedicineOnDate(monday, sanitized.medicines[1], zone).size)

        // med_6 has 6 doses on Tuesday (2026-12-01, JS weekday = 2)
        val tuesday = LocalDate.parse("2026-12-01")
        val med6Doses = MedicineReminderEngine.getScheduledDosesForMedicineOnDate(tuesday, sanitized.medicines[5], zone)
        assertEquals(6, med6Doses.size)
        assertEquals(listOf("08:00", "12:00", "16:00", "20:00", "22:00", "23:00"), med6Doses.map { it.timeHHMM })
    }

    @Test
    fun v2_coalescingSimultaneousDosesAndRebootWindowEnforcement() {
        val cfg = MedicineTherapiesConfig(
            enabled = true,
            medicines = listOf(
                MedicineTherapyItem(
                    id = "med_a",
                    slotIndex = 0,
                    name = "Alfa",
                    weekdays = MedicineReminderEngine.ALL_WEEKDAYS,
                    doseTimes = listOf("08:00", "20:00")
                ),
                MedicineTherapyItem(
                    id = "med_b",
                    slotIndex = 1,
                    name = "Beta",
                    weekdays = MedicineReminderEngine.ALL_WEEKDAYS,
                    doseTimes = listOf("08:00", "14:00")
                ),
                MedicineTherapyItem(
                    id = "med_paused",
                    slotIndex = -1,
                    name = "Pausa",
                    status = MedicineStatus.PAUSED,
                    weekdays = MedicineReminderEngine.ALL_WEEKDAYS,
                    doseTimes = listOf("08:00")
                )
            )
        ).sanitized("2026-11-30")

        // At 08:02 both med_a#0 and med_b#0 are due and coalesced; paused medicine is excluded
        val coalesced = MedicineReminderEngine.computeCoalescedDueDosesV2(
            config = cfg,
            nowMillis = millisAt("2026-11-30", 8, 2),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = emptySet(),
            zoneId = zone
        )
        assertEquals(2, coalesced.size)
        assertEquals(listOf("med_a", "med_b"), coalesced.map { it.medId })

        // Once med_a#0 is delivered and med_b#0 is answered, coalescing returns empty
        val coalescedAfter = MedicineReminderEngine.computeCoalescedDueDosesV2(
            config = cfg,
            nowMillis = millisAt("2026-11-30", 8, 5),
            answeredDoseKeys = setOf(coalesced[1].doseKey),
            deliveredOccurrenceKeys = setOf(coalesced[0].occurrenceKey),
            zoneId = zone
        )
        assertTrue(coalescedAfter.isEmpty())

        // Reboot at 14:15: 08:00 doses expired (never recovered), med_b 14:00 is in window -> delivered once, future doses scheduled
        val reboot = MedicineReminderEngine.computeRebootPlanV2(
            config = cfg,
            nowMillis = millisAt("2026-11-30", 14, 15),
            answeredDoseKeys = emptySet(),
            deliveredOccurrenceKeys = emptySet(),
            zoneId = zone
        )
        assertEquals(1, reboot.deliverNow.size)
        assertEquals("med_b", reboot.deliverNow[0].medId)
        assertEquals(1, reboot.deliverNow[0].doseIndex)
        assertTrue(reboot.expiredSkipped.any { it.medId == "med_a" && it.doseIndex == 0 })
        assertTrue(reboot.expiredSkipped.any { it.medId == "med_b" && it.doseIndex == 0 })
        assertEquals(4, reboot.scheduleFuture.size) // 2 doses for med_a + 2 doses for med_b
    }

    @Test
    fun v2_legacyMigrationPreservesPendingUnsyncedConfirmationsWithoutLossOrDuplication() {
        val legacyCfg = MedicineScheduleConfig(
            enabled = true,
            remindersEnabled = true,
            mode = MedicineMode.MULTIDOSE,
            dosesPerDay = 3,
            doseTimes = listOf("08:00", "14:00", "20:00", "22:00"),
            soundEnabled = true,
            vibrationEnabled = false,
            ringtoneUri = "content://tone/1",
            ringtoneTitle = "Soft"
        )
        val migratedCfg = MedicineReminderEngine.migrateLegacyConfigToV2(legacyCfg, "2026-11-30")
        assertEquals(1, migratedCfg.medicines.size)
        val med = migratedCfg.medicines[0]
        assertEquals(MedicineReminderEngine.LEGACY_MED_ID, med.id)
        assertEquals(0, med.slotIndex)
        assertEquals(listOf("08:00", "14:00", "20:00"), med.doseTimes)
        assertEquals(MedicineReminderEngine.ALL_WEEKDAYS, med.weekdays)
        assertFalse(migratedCfg.audio.vibrationEnabled)

        val unsyncedYes = DoseResponseRecord(
            id = "2026-11-30#0#yes",
            dateKey = "2026-11-30",
            doseIndex = 0,
            status = MedicineDoseStatus.YES,
            source = "notification",
            respondedAtMillis = millisAt("2026-11-30", 8, 5),
            scheduledAtMillis = millisAt("2026-11-30", 8, 0),
            syncedToJs = false
        )
        val syncedNo = DoseResponseRecord(
            id = "2026-11-30#1#no",
            dateKey = "2026-11-30",
            doseIndex = 1,
            status = MedicineDoseStatus.NO,
            source = "manual",
            respondedAtMillis = millisAt("2026-11-30", 14, 5),
            scheduledAtMillis = millisAt("2026-11-30", 14, 0),
            syncedToJs = true
        )
        val legacyMap = mapOf(unsyncedYes.doseKey to unsyncedYes, syncedNo.doseKey to syncedNo)
        val v2First = MedicineReminderEngine.migrateLegacyResponsesToV2(legacyMap)
        assertEquals(2, v2First.size)

        val key0 = MedicineReminderEngine.buildDoseKeyV2("2026-11-30", MedicineReminderEngine.LEGACY_MED_ID, 0)
        val key1 = MedicineReminderEngine.buildDoseKeyV2("2026-11-30", MedicineReminderEngine.LEGACY_MED_ID, 1)
        assertEquals(MedicineDoseStatus.YES, v2First[key0]?.status)
        assertFalse("Unsynced v1 confirmation MUST stay syncedToJs=false", v2First[key0]!!.syncedToJs)
        assertEquals(MedicineDoseStatus.NO, v2First[key1]?.status)
        assertTrue(v2First[key1]!!.syncedToJs)

        // Pending sync returns strictly the unsynced record
        val pending = MedicineReminderEngine.getPendingSyncRecordsV2(v2First)
        assertEquals(1, pending.size)
        assertEquals(MedicineReminderEngine.LEGACY_MED_ID, pending[0].medId)
        assertEquals(0, pending[0].doseIndex)
        assertEquals(MedicineDoseStatus.YES, pending[0].status)

        // Re-running migration is strictly idempotent and does not duplicate or overwrite newer v2 state
        val v2Updated = v2First.toMutableMap().apply {
            this[key0] = this[key0]!!.copy(syncedToJs = true)
        }
        val v2Second = MedicineReminderEngine.migrateLegacyResponsesToV2(legacyMap, v2Updated)
        assertEquals(2, v2Second.size)
        assertTrue("Re-migration must not reset already-synced v2 record", v2Second[key0]!!.syncedToJs)
    }

    @Test
    fun v2_storeJsonRoundTripAndMergeManualStatesProtectsUnsyncedConfirmations() {
        val cfg = MedicineTherapiesConfig(
            version = 2,
            enabled = true,
            audio = MedicineAudioConfig(
                soundEnabled = true,
                vibrationEnabled = false,
                ringtoneUri = "content://media/tone/7",
                ringtoneTitle = "Calm"
            ),
            medicines = listOf(
                MedicineTherapyItem(
                    id = "med_1",
                    slotIndex = 0,
                    name = "Vitamina D",
                    status = MedicineStatus.ACTIVE,
                    remindersEnabled = true,
                    weekdays = listOf(1, 3, 5),
                    anchorDate = "2026-11-30",
                    doseTimes = listOf("08:00", "20:00"),
                    createdAt = "2026-11-01"
                ),
                MedicineTherapyItem(
                    id = "med_2",
                    slotIndex = -1,
                    name = "Integratore",
                    status = MedicineStatus.PAUSED,
                    remindersEnabled = true,
                    weekdays = listOf(0, 6),
                    anchorDate = "2026-11-30",
                    doseTimes = listOf("09:30"),
                    createdAt = "2026-11-10"
                )
            )
        ).sanitized("2026-11-30")

        val json = MedicineReminderStore.therapiesToJsonV2(cfg).toString()
        val parsedCfg = MedicineReminderStore.therapiesFromJsonStringV2(json, "2026-11-30")
        assertEquals(cfg, parsedCfg)
        assertEquals(listOf(0, 6), parsedCfg.medicines[1].weekdays) // weekdays preserved while paused

        // Unsynced notification confirmation MUST NOT be overwritten by JS pushing "none" or stale state
        val unsyncedKey = MedicineReminderEngine.buildDoseKeyV2("2026-11-30", "med_1", 0)
        val syncedKey = MedicineReminderEngine.buildDoseKeyV2("2026-11-30", "med_1", 1)
        val existing = mapOf(
            unsyncedKey to DoseResponseRecordV2(
                id = "2026-11-30|med_1|0|yes",
                dateKey = "2026-11-30",
                medId = "med_1",
                doseIndex = 0,
                status = MedicineDoseStatus.YES,
                source = "notification",
                respondedAtMillis = millisAt("2026-11-30", 8, 2),
                scheduledAtMillis = millisAt("2026-11-30", 8, 0),
                syncedToJs = false
            ),
            syncedKey to DoseResponseRecordV2(
                id = "2026-11-30|med_1|1|yes",
                dateKey = "2026-11-30",
                medId = "med_1",
                doseIndex = 1,
                status = MedicineDoseStatus.YES,
                source = "manual",
                respondedAtMillis = millisAt("2026-11-30", 20, 1),
                scheduledAtMillis = millisAt("2026-11-30", 20, 0),
                syncedToJs = true
            )
        )

        val statesJson = """{"dateKey":"2026-11-30","statesByMed":{"med_1":{"0":"none","1":"no"}}}"""
        val parsedStates = MedicineReminderStore.parseManualStatesJsonV2(statesJson)
        assertNotNull(parsedStates)
        val merged = MedicineReminderStore.mergeManualStatesPureV2(
            existingMap = existing,
            dateKey = parsedStates!!.first,
            statesByMedId = parsedStates.second,
            nowMillis = millisAt("2026-11-30", 20, 10)
        )

        // Dose 0 (unsynced notification YES) MUST stay YES & syncedToJs=false
        assertEquals(MedicineDoseStatus.YES, merged[unsyncedKey]?.status)
        assertFalse(merged[unsyncedKey]!!.syncedToJs)
        assertEquals("notification", merged[unsyncedKey]?.source)
        // Dose 1 (previously synced manual YES) updates cleanly to manual NO
        assertEquals(MedicineDoseStatus.NO, merged[syncedKey]?.status)
        assertTrue(merged[syncedKey]!!.syncedToJs)

        // Round-trip v2 responses JSON
        val respJson = MedicineReminderStore.responsesToJsonV2(merged).toString()
        val parsedResp = MedicineReminderStore.responsesFromJsonStringV2(respJson)
        assertEquals(merged, parsedResp)
    }

    @Test
    fun v2_debugLogSanitizersNeverLeakMedicineNamesOrAdherenceOutcomes() {
        val secretCfg = MedicineTherapiesConfig(
            enabled = true,
            audio = MedicineAudioConfig(
                soundEnabled = true,
                vibrationEnabled = true,
                ringtoneUri = "content://private-ringtone/secret",
                ringtoneTitle = "My Private Tone"
            ),
            medicines = listOf(
                MedicineTherapyItem(
                    id = "med_1",
                    slotIndex = 0,
                    name = "Cardioaspirina Segreta 100mg",
                    weekdays = listOf(1, 2, 3, 4, 5),
                    doseTimes = listOf("08:00", "20:00")
                )
            )
        ).sanitized("2026-11-30")

        val summary = MedDebugLog.sanitizeTherapiesSummaryV2(secretCfg)
        assertTrue(summary.contains("med_1"))
        assertTrue(summary.contains("08:00"))
        assertTrue(summary.contains("hasCustomRingtone=true"))
        assertFalse("Medicine name MUST NEVER appear in MedDebugLog", summary.contains("Cardioaspirina"))
        assertFalse(summary.contains("Segreta"))
        assertFalse(summary.contains("private-ringtone"))
        assertFalse(summary.contains("My Private Tone"))

        val statesSummary = MedDebugLog.sanitizeStatesSummaryV2(
            "2026-12-01" to mapOf(
                "med_1" to mapOf(
                    0 to MedicineDoseStatus.YES,
                    1 to MedicineDoseStatus.NO,
                    2 to MedicineDoseStatus.NONE
                )
            )
        )
        assertTrue(statesSummary.contains("0=answered,1=answered,2=unanswered"))
        assertFalse(statesSummary.contains("yes"))
        assertFalse(statesSummary.contains("no"))
        assertFalse(statesSummary.contains("Cardioaspirina"))
    }

    @Test
    fun v2_prescribedConfirmedJsonRoundTripAndSafeDefaultFalse() {
        val cfg = MedicineTherapiesConfig(
            enabled = true,
            medicines = listOf(
                MedicineTherapyItem(
                    id = "med_presc",
                    slotIndex = 0,
                    name = "Terapia Prescritta",
                    prescribedConfirmed = true
                ),
                MedicineTherapyItem(
                    id = "med_unverified",
                    slotIndex = 1,
                    name = "Terapia Non Verificata",
                    prescribedConfirmed = false
                )
            )
        ).sanitized("2026-12-01")

        val json = MedicineReminderStore.therapiesToJsonV2(cfg).toString()
        val parsed = MedicineReminderStore.therapiesFromJsonStringV2(json, "2026-12-01")
        assertTrue(parsed.medicines.first { it.id == "med_presc" }.prescribedConfirmed)
        assertFalse(parsed.medicines.first { it.id == "med_unverified" }.prescribedConfirmed)

        // Missing field in legacy JSON must safely default to false
        val legacyWithoutFlag = """{"version":2,"enabled":true,"medicines":[{"id":"med_x","slotIndex":0,"name":"X","status":"active","doseTimes":["08:00"],"weekdays":[1,2,3]}]}"""
        val parsedLegacy = MedicineReminderStore.therapiesFromJsonStringV2(legacyWithoutFlag, "2026-12-01")
        assertFalse(parsedLegacy.medicines.first().prescribedConfirmed)
    }

    @Test
    fun v2_retainResponsesV2Pure_preservesUnsyncedConfirmationsOlderThan30Days() {
        val today = LocalDate.of(2026, 12, 2)
        val oldUnsyncedKey = MedicineReminderEngine.buildDoseKeyV2("2026-09-15", "med_1", 0)
        val oldSyncedKey = MedicineReminderEngine.buildDoseKeyV2("2026-09-15", "med_1", 1)
        val recentSyncedKey = MedicineReminderEngine.buildDoseKeyV2("2026-11-28", "med_1", 0)

        val records = mapOf(
            oldUnsyncedKey to DoseResponseRecordV2(
                id = "2026-09-15|med_1|0|yes",
                dateKey = "2026-09-15",
                medId = "med_1",
                doseIndex = 0,
                status = MedicineDoseStatus.YES,
                source = "notification",
                respondedAtMillis = millisAt("2026-09-15", 8, 5),
                scheduledAtMillis = millisAt("2026-09-15", 8, 0),
                syncedToJs = false
            ),
            oldSyncedKey to DoseResponseRecordV2(
                id = "2026-09-15|med_1|1|yes",
                dateKey = "2026-09-15",
                medId = "med_1",
                doseIndex = 1,
                status = MedicineDoseStatus.YES,
                source = "manual",
                respondedAtMillis = millisAt("2026-09-15", 20, 5),
                scheduledAtMillis = millisAt("2026-09-15", 20, 0),
                syncedToJs = true
            ),
            recentSyncedKey to DoseResponseRecordV2(
                id = "2026-11-28|med_1|0|yes",
                dateKey = "2026-11-28",
                medId = "med_1",
                doseIndex = 0,
                status = MedicineDoseStatus.YES,
                source = "manual",
                respondedAtMillis = millisAt("2026-11-28", 8, 5),
                scheduledAtMillis = millisAt("2026-11-28", 8, 0),
                syncedToJs = true
            )
        )

        val retained = MedicineReminderStore.retainResponsesV2Pure(records, today)
        assertTrue("Unsynced confirmation older than 30 days MUST be retained", retained.containsKey(oldUnsyncedKey))
        assertFalse("Old already-synced confirmation should be pruned", retained.containsKey(oldSyncedKey))
        assertTrue("Recent synced confirmation MUST be retained", retained.containsKey(recentSyncedKey))
    }

    @Test
    fun v2_parseTherapiesFromJsonStringV2OrNull_rejectsCorruptJsonAndHonorsAudioFalseFlags() {
        // Malformed JSON must return null so syncTherapiesAndRescheduleV2 aborts without wiping therapies
        assertNull(MedicineReminderStore.parseTherapiesFromJsonStringV2OrNull("{broken json", "2026-12-02"))
        assertNull(MedicineReminderStore.parseTherapiesFromJsonStringV2OrNull("", "2026-12-02"))

        // Valid JSON with explicit false audio flags inside nested "audio" object
        val validJson = """
            {
              "version": 2,
              "enabled": true,
              "audio": {
                "soundEnabled": false,
                "vibrationEnabled": false,
                "ringtoneUri": "",
                "ringtoneTitle": ""
              },
              "medicines": [
                {
                  "id": "med_alt",
                  "slotIndex": 0,
                  "name": "Vitamina D",
                  "status": "active",
                  "remindersEnabled": true,
                  "recurrence": "alternate",
                  "anchorDate": "2026-12-01",
                  "weekdays": [0,1,2,3,4,5,6],
                  "doseTimes": ["09:00"],
                  "prescribedConfirmed": true
                }
              ]
            }
        """.trimIndent()
        val parsed = MedicineReminderStore.parseTherapiesFromJsonStringV2OrNull(validJson, "2026-12-02")
        assertNotNull(parsed)
        assertFalse(parsed!!.audio.soundEnabled)
        assertFalse(parsed.audio.vibrationEnabled)
        assertEquals(MedicineRecurrence.ALTERNATE, parsed.medicines[0].recurrence)
        assertEquals("2026-12-01", parsed.medicines[0].anchorDate)
    }
}



