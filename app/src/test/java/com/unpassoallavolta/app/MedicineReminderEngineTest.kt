package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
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
}
