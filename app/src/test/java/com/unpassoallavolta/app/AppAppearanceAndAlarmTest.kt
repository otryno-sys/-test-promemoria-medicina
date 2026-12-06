package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppAppearanceAndAlarmTest {

    @Test
    fun appearanceMode_resolvesAutomaticLightAndDarkCorrectly() {
        // Automatic follows Android system theme
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.AUTO, systemNightModeActive = false))
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.AUTO, systemNightModeActive = true))

        // Manual Light ignores system night mode
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.LIGHT, systemNightModeActive = false))
        assertFalse(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.LIGHT, systemNightModeActive = true))

        // Manual Dark ignores system light mode
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.DARK, systemNightModeActive = false))
        assertTrue(AppAppearanceHelper.resolveIsDarkTheme(AppearanceMode.DARK, systemNightModeActive = true))
    }

    @Test
    fun appearanceMode_parsesWireValuesSafelyWithAutoFallback() {
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire("auto"))
        assertEquals(AppearanceMode.LIGHT, AppearanceMode.fromWire("light"))
        assertEquals(AppearanceMode.DARK, AppearanceMode.fromWire("dark"))
        assertEquals(AppearanceMode.DARK, AppearanceMode.fromWire(" DARK "))
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire(null))
        assertEquals(AppearanceMode.AUTO, AppearanceMode.fromWire("unknown"))
    }

    @Test
    fun morningPhraseRotation_cyclesThroughPhrasesAndHandlesEmptyPool() {
        val phrases = listOf("Frase 1", "Frase 2", "Frase 3")
        val (p0, i0) = AlarmScheduler.selectNextMorningPhrase(phrases, -1)
        assertEquals("Frase 1", p0)
        assertEquals(0, i0)

        val (p1, i1) = AlarmScheduler.selectNextMorningPhrase(phrases, i0)
        assertEquals("Frase 2", p1)
        assertEquals(1, i1)

        val (p2, i2) = AlarmScheduler.selectNextMorningPhrase(phrases, i1)
        assertEquals("Frase 3", p2)
        assertEquals(2, i2)

        // Wrap around
        val (p3, i3) = AlarmScheduler.selectNextMorningPhrase(phrases, i2)
        assertEquals("Frase 1", p3)
        assertEquals(0, i3)

        // Empty pool falls back safely to non-blank phrase
        val (fallback, fbIdx) = AlarmScheduler.selectNextMorningPhrase(emptyList(), 2)
        assertTrue(fallback.isNotBlank())
        assertEquals(0, fbIdx)
    }

    @Test
    fun morningAlarmPolicy_handlesAndroid14FullScreenIntentAndLegacyFallback() {
        // Pre-Android 14 (API 26..33): Full-Screen Intent is granted by manifest permission
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 26, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 29, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 33, systemCanUseFullScreenIntent = false))

        // Android 14+ (API 34+): follows system canUseFullScreenIntent() result
        assertFalse(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 34, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 34, systemCanUseFullScreenIntent = true))
        assertFalse(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 35, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.isFullScreenIntentGranted(sdkInt = 35, systemCanUseFullScreenIntent = true))
    }

    @Test
    fun morningAlarmPolicy_showsPermissionBannerOnlyWhenAlarmEnabledAndDeniedOnApi34Plus() {
        // Hidden before Android 14
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(33, alarmEnabled = true, systemCanUseFullScreenIntent = false))
        // Hidden when alarm is disabled
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = false, systemCanUseFullScreenIntent = false))
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = false, systemCanUseFullScreenIntent = false))
        // Hidden when already granted
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = true, systemCanUseFullScreenIntent = true))
        assertFalse(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = true, systemCanUseFullScreenIntent = true))
        // Shown only on Android 14+ when alarm is active and permission is missing
        assertTrue(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(34, alarmEnabled = true, systemCanUseFullScreenIntent = false))
        assertTrue(MorningAlarmPolicy.shouldShowFullScreenPermissionBanner(35, alarmEnabled = true, systemCanUseFullScreenIntent = false))
    }

    @Test
    fun morningAlarmPolicy_holdsTemporaryWakeLockOnlyWhenFullScreenIntentGrantedAndWithinBounds() {
        assertTrue(MorningAlarmPolicy.shouldHoldTransitionWakeLock(fullScreenGranted = true))
        assertFalse(MorningAlarmPolicy.shouldHoldTransitionWakeLock(fullScreenGranted = false))
        assertTrue(
            "Transition WakeLock timeout must be short and bounded",
            AlarmWakeLock.MAX_TIMEOUT_MILLIS in 1_000L..15_000L
        )
        assertEquals("un_passo_morning_alarm_v2", NotificationHelper.CHANNEL_ALARM)
    }

    @Test
    fun moodReminderTimes_freshInstallUsesDefaultsAndCustomUpdateReplacesAllThreeSlots() {
        val freshDefaults = MoodReminderTimes()
        assertEquals("10:30", freshDefaults.mattino)
        assertEquals("16:00", freshDefaults.pomeriggio)
        assertEquals("21:30", freshDefaults.sera)

        val updated = AlarmScheduler.resolveMoodTimes(
            freshDefaults,
            """{"mattino":"07:45","pomeriggio":"13:15","sera":"22:40"}"""
        )
        assertEquals("07:45", updated.mattino)
        assertEquals("13:15", updated.pomeriggio)
        assertEquals("22:40", updated.sera)

        assertEquals(7 to 45, AlarmScheduler.parseHourMinute(updated.mattino, 10, 30))
        assertEquals(13 to 15, AlarmScheduler.parseHourMinute(updated.pomeriggio, 16, 0))
        assertEquals(22 to 40, AlarmScheduler.parseHourMinute(updated.sera, 21, 30))
    }

    @Test
    fun moodReminderTimes_invalidOrIncompleteJsonNeverOverwritesExistingCustomTimes() {
        val savedCustom = MoodReminderTimes(mattino = "08:05", pomeriggio = "14:20", sera = "20:55")

        // Null / blank / malformed JSON / JSON array -> preserves all 3 custom times
        assertEquals(savedCustom, AlarmScheduler.resolveMoodTimes(savedCustom, null))
        assertEquals(savedCustom, AlarmScheduler.resolveMoodTimes(savedCustom, ""))
        assertEquals(savedCustom, AlarmScheduler.resolveMoodTimes(savedCustom, "{broken json"))
        assertEquals(savedCustom, AlarmScheduler.resolveMoodTimes(savedCustom, """["09:00"]"""))
        assertEquals(savedCustom, AlarmScheduler.resolveMoodTimes(savedCustom, "{}"))

        // Out-of-range or non-string time values -> preserves all 3 custom times
        assertEquals(
            savedCustom,
            AlarmScheduler.resolveMoodTimes(
                savedCustom,
                """{"mattino":"25:00","pomeriggio":"14:60","sera":"not-a-time"}"""
            )
        )
        assertEquals(
            savedCustom,
            AlarmScheduler.resolveMoodTimes(
                savedCustom,
                """{"mattino":null,"pomeriggio":1234,"sera":""}"""
            )
        )

        // Incomplete JSON with 1 valid slot -> atomic rejection, NO slot updated
        assertEquals(
            savedCustom,
            AlarmScheduler.resolveMoodTimes(
                savedCustom,
                """{"pomeriggio":"15:45"}"""
            )
        )

        // Two valid slots + one invalid slot -> atomic rejection, NO slot updated
        assertEquals(
            savedCustom,
            AlarmScheduler.resolveMoodTimes(
                savedCustom,
                """{"mattino":"07:30","pomeriggio":"15:45","sera":"99:99"}"""
            )
        )

        // Two valid slots + one non-string slot -> atomic rejection, NO slot updated
        assertEquals(
            savedCustom,
            AlarmScheduler.resolveMoodTimes(
                savedCustom,
                """{"mattino":"07:30","pomeriggio":"15:45","sera":2200}"""
            )
        )
    }

    @Test
    fun morningAlarmNotificationReadiness_blocksWhenRuntimeAppOrChannelDisabled() {
        // Android 13+: POST_NOTIFICATIONS denied -> blocked
        val deniedRuntime = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 34,
            postNotificationsGranted = false,
            appNotificationsEnabled = true,
            alarmChannelImportance = 4
        )
        assertFalse(deniedRuntime.canDeliver)
        assertEquals(MorningAlarmBlockReason.POST_NOTIFICATIONS_DENIED, deniedRuntime.blockReason)
        assertTrue(MorningAlarmPolicy.shouldShowNotificationDisabledBanner(alarmEnabled = true, readiness = deniedRuntime))
        assertFalse(MorningAlarmPolicy.shouldShowNotificationDisabledBanner(alarmEnabled = false, readiness = deniedRuntime))

        // App-level notifications disabled -> blocked on API 34 and API 31
        val appDisabled34 = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 34,
            postNotificationsGranted = true,
            appNotificationsEnabled = false,
            alarmChannelImportance = 4
        )
        assertFalse(appDisabled34.canDeliver)
        assertEquals(MorningAlarmBlockReason.APP_NOTIFICATIONS_DISABLED, appDisabled34.blockReason)

        val appDisabled31 = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 31,
            postNotificationsGranted = false, // ignored below API 33
            appNotificationsEnabled = false,
            alarmChannelImportance = 4
        )
        assertFalse(appDisabled31.canDeliver)
        assertEquals(MorningAlarmBlockReason.APP_NOTIFICATIONS_DISABLED, appDisabled31.blockReason)

        // CHANNEL_ALARM disabled (IMPORTANCE_NONE = 0) -> blocked
        val channelDisabled = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 34,
            postNotificationsGranted = true,
            appNotificationsEnabled = true,
            alarmChannelImportance = 0
        )
        assertFalse(channelDisabled.canDeliver)
        assertEquals(MorningAlarmBlockReason.ALARM_CHANNEL_DISABLED, channelDisabled.blockReason)

        // Channel group blocked -> blocked
        val groupBlocked = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 34,
            postNotificationsGranted = true,
            appNotificationsEnabled = true,
            alarmChannelImportance = 4,
            alarmChannelGroupBlocked = true
        )
        assertFalse(groupBlocked.canDeliver)
        assertEquals(MorningAlarmBlockReason.ALARM_CHANNEL_GROUP_BLOCKED, groupBlocked.blockReason)

        // Everything enabled -> ready to deliver
        val ready = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 35,
            postNotificationsGranted = true,
            appNotificationsEnabled = true,
            alarmChannelImportance = 4,
            alarmChannelGroupBlocked = false
        )
        assertTrue(ready.canDeliver)
        assertEquals(MorningAlarmBlockReason.NONE, ready.blockReason)
        assertFalse(MorningAlarmPolicy.shouldShowNotificationDisabledBanner(alarmEnabled = true, readiness = ready))
    }

    @Test
    fun morningAlarmTrigger_neverStartsAudioWhenNotificationsDisabledOrPostFails() {
        val disabled = MorningAlarmPolicy.evaluateNotificationReadiness(
            sdkInt = 34,
            postNotificationsGranted = false,
            appNotificationsEnabled = false,
            alarmChannelImportance = 0
        )
        val events = mutableListOf<String>()
        val blockedResult = MorningAlarmPolicy.executeMorningAlarmTrigger(
            readiness = disabled,
            fullScreenGranted = true,
            onMarkReauth = { events.add("reauth") },
            onPostNotification = { events.add("post"); true },
            onStartAudio = { events.add("start_audio") },
            onStopAudio = { events.add("stop_audio") },
            onRecordBlocked = { r -> events.add("blocked:${r.wireValue}") },
            onClearBlocked = { events.add("clear_blocked") },
            onReleaseWakeLock = { events.add("release_wl") },
            onRescheduleTomorrow = { events.add("reschedule") }
        )
        assertEquals(MorningAlarmTriggerOutcome.BLOCKED_NOTIFICATIONS, blockedResult.outcome)
        assertFalse(blockedResult.audioStarted)
        assertFalse(blockedResult.notificationPosted)
        assertTrue(blockedResult.wakeLockReleased)
        assertTrue(blockedResult.rescheduledForTomorrow)
        assertEquals(listOf("blocked:post_notifications_denied", "release_wl", "reschedule"), events)

        // Notification post returns false -> audio NEVER started, rollback & diagnostic recorded
        val ready = MorningAlarmPolicy.evaluateNotificationReadiness(34, true, true, 4)
        val postFailEvents = mutableListOf<String>()
        val postFailResult = MorningAlarmPolicy.executeMorningAlarmTrigger(
            readiness = ready,
            fullScreenGranted = true,
            onMarkReauth = { postFailEvents.add("reauth") },
            onPostNotification = { postFailEvents.add("post"); false },
            onStartAudio = { postFailEvents.add("start_audio") },
            onStopAudio = { postFailEvents.add("stop_audio") },
            onRecordBlocked = { r -> postFailEvents.add("blocked:${r.wireValue}") },
            onClearBlocked = { postFailEvents.add("clear_blocked") },
            onReleaseWakeLock = { postFailEvents.add("release_wl") },
            onRescheduleTomorrow = { postFailEvents.add("reschedule") }
        )
        assertEquals(MorningAlarmTriggerOutcome.NOTIFICATION_POST_FAILED, postFailResult.outcome)
        assertFalse(postFailResult.audioStarted)
        assertTrue(postFailResult.wakeLockReleased)
        assertEquals(
            listOf("post", "stop_audio", "blocked:notification_post_failed", "release_wl", "reschedule"),
            postFailEvents
        )

        // Happy path -> notification posted strictly BEFORE audio starts
        val okEvents = mutableListOf<String>()
        val okResult = MorningAlarmPolicy.executeMorningAlarmTrigger(
            readiness = ready,
            fullScreenGranted = false,
            onMarkReauth = { okEvents.add("reauth") },
            onPostNotification = { okEvents.add("post"); true },
            onStartAudio = { okEvents.add("start_audio") },
            onStopAudio = { okEvents.add("stop_audio") },
            onRecordBlocked = { okEvents.add("blocked") },
            onClearBlocked = { okEvents.add("clear_blocked") },
            onReleaseWakeLock = { okEvents.add("release_wl") },
            onRescheduleTomorrow = { okEvents.add("reschedule") }
        )
        assertEquals(MorningAlarmTriggerOutcome.TRIGGERED, okResult.outcome)
        assertTrue(okResult.notificationPosted)
        assertTrue(okResult.audioStarted)
        assertTrue(okResult.wakeLockReleased) // FSI denied -> released immediately
        assertTrue(okResult.rescheduledForTomorrow)
        assertTrue(okEvents.indexOf("post") < okEvents.indexOf("start_audio"))

        // Audio start throws -> immediate rollback and wakelock release
        val audioErrEvents = mutableListOf<String>()
        val audioErrResult = MorningAlarmPolicy.executeMorningAlarmTrigger(
            readiness = ready,
            fullScreenGranted = true,
            onMarkReauth = { audioErrEvents.add("reauth") },
            onPostNotification = { audioErrEvents.add("post"); true },
            onStartAudio = { audioErrEvents.add("start_audio"); throw IllegalStateException("audio fail") },
            onStopAudio = { audioErrEvents.add("stop_audio") },
            onRecordBlocked = { audioErrEvents.add("blocked") },
            onClearBlocked = { audioErrEvents.add("clear_blocked") },
            onReleaseWakeLock = { audioErrEvents.add("release_wl") },
            onRescheduleTomorrow = { audioErrEvents.add("reschedule") }
        )
        assertEquals(MorningAlarmTriggerOutcome.AUDIO_START_FAILED, audioErrResult.outcome)
        assertFalse(audioErrResult.audioStarted)
        assertTrue(audioErrResult.wakeLockReleased)
        assertTrue(audioErrEvents.contains("stop_audio"))
    }

    @Test
    fun morningAlarmStopAndCancel_handlesSwipeButtonAppDisableAndMissingActivitySafely() {
        // 1) Notification swipe (deleteIntent) / Stop button stop sequence
        val stopEvents = mutableListOf<String>()
        MorningAlarmPolicy.executeMorningAlarmStop(
            onStopAudio = { stopEvents.add("stop_audio") },
            onReleaseWakeLock = { stopEvents.add("release_wl") },
            onCancelNotification = { stopEvents.add("cancel_notif") },
            onFinishActivity = { stopEvents.add("finish_activity") }
        )
        assertEquals(listOf("stop_audio", "release_wl", "cancel_notif", "finish_activity"), stopEvents)

        // 2) Disabling alarm from app cancels schedule, stops audio, clears notification, AND closes Activity
        val cancelEvents = mutableListOf<String>()
        MorningAlarmPolicy.executeMorningAlarmCancel(
            onCancelScheduledAlarm = { cancelEvents.add("cancel_alarm") },
            onStopAudio = { cancelEvents.add("stop_audio") },
            onReleaseWakeLock = { cancelEvents.add("release_wl") },
            onCancelNotification = { cancelEvents.add("cancel_notif") },
            onFinishActivity = { cancelEvents.add("finish_activity") }
        )
        assertEquals(
            listOf("cancel_alarm", "stop_audio", "release_wl", "cancel_notif", "finish_activity"),
            cancelEvents
        )

        // 3) Activity not open -> MorningAlarmActivity.finishIfRunning() is a safe no-op
        MorningAlarmActivity.finishIfRunning()

        // 4) Even if one step throws, remaining stop steps still execute
        val resilientEvents = mutableListOf<String>()
        MorningAlarmPolicy.executeMorningAlarmStop(
            onStopAudio = { resilientEvents.add("stop_audio"); throw RuntimeException("boom") },
            onReleaseWakeLock = { resilientEvents.add("release_wl") },
            onCancelNotification = { resilientEvents.add("cancel_notif") },
            onFinishActivity = { resilientEvents.add("finish_activity") }
        )
        assertEquals(listOf("stop_audio", "release_wl", "cancel_notif", "finish_activity"), resilientEvents)
    }

    @Test
    fun notificationPermissionFlow_handlesAndroid13PermanentDenialAndChannelSettings() {
        // First request on Android 13+ -> system prompt
        assertEquals(
            NotificationPermissionAction.REQUEST_SYSTEM_PROMPT,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 34,
                postNotificationsGranted = false,
                appNotificationsEnabled = false,
                alarmChannelEnabled = true,
                hasRequestedBefore = false,
                shouldShowRationale = false
            )
        )

        // Denied once, Android still shows rationale -> system prompt
        assertEquals(
            NotificationPermissionAction.REQUEST_SYSTEM_PROMPT,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 34,
                postNotificationsGranted = false,
                appNotificationsEnabled = false,
                alarmChannelEnabled = true,
                hasRequestedBefore = true,
                shouldShowRationale = true
            )
        )

        // Permanently denied on Android 13+ (requested before & rationale == false) -> app notification settings
        assertEquals(
            NotificationPermissionAction.OPEN_APP_NOTIFICATION_SETTINGS,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 34,
                postNotificationsGranted = false,
                appNotificationsEnabled = false,
                alarmChannelEnabled = true,
                hasRequestedBefore = true,
                shouldShowRationale = false
            )
        )

        // Pre-Android 13 with app notifications switched off in settings -> app notification settings
        assertEquals(
            NotificationPermissionAction.OPEN_APP_NOTIFICATION_SETTINGS,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 31,
                postNotificationsGranted = true,
                appNotificationsEnabled = false,
                alarmChannelEnabled = true,
                hasRequestedBefore = false,
                shouldShowRationale = false
            )
        )

        // App notifications enabled, but CHANNEL_ALARM disabled -> channel notification settings
        assertEquals(
            NotificationPermissionAction.OPEN_ALARM_CHANNEL_SETTINGS,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 34,
                postNotificationsGranted = true,
                appNotificationsEnabled = true,
                alarmChannelEnabled = false,
                hasRequestedBefore = true,
                shouldShowRationale = false
            )
        )

        // After returning from Settings with everything enabled -> already granted
        assertEquals(
            NotificationPermissionAction.ALREADY_GRANTED,
            MorningAlarmPolicy.resolveNotificationPermissionAction(
                sdkInt = 34,
                postNotificationsGranted = true,
                appNotificationsEnabled = true,
                alarmChannelEnabled = true,
                hasRequestedBefore = true,
                shouldShowRationale = false
            )
        )
    }

    @Test
    fun pendingIntentRequestCodesAndNotificationIds_haveZeroCollisionsAcrossAllSubsystems() {
        // Morning alarm dedicated IDs and request codes
        val morningAllCodes = listOf(
            NotificationHelper.REQ_MORNING_OPEN,        // 1001 (Activity)
            NotificationHelper.REQ_MORNING_STOP_ACTION, // 1002 (Broadcast action)
            NotificationHelper.REQ_MORNING_DELETE,      // 1003 (Broadcast deleteIntent)
            AlarmScheduler.REQ_MORNING_ALARM,           // 1100 (Broadcast trigger)
            AlarmScheduler.REQ_MORNING_SHOW             // 1101 (Activity showIntent)
        )
        assertEquals(
            "All morning alarm PendingIntent request codes must be strictly unique",
            morningAllCodes.size,
            morningAllCodes.toSet().size
        )

        // All Notification IDs across Morning Alarm, Mood, Medicine v1, and Medicine v2
        val notifIds = mutableSetOf<Int>()
        assertTrue(notifIds.add(NotificationHelper.NOTIF_ID_ALARM))
        for (moodNotifId in listOf(2001, 2002, 2003)) {
            assertTrue("Mood notifId $moodNotifId collided", notifIds.add(moodNotifId))
        }
        for (v1NotifId in 3000..3069) {
            assertTrue("Medicine v1 notifId $v1NotifId collided", notifIds.add(v1NotifId))
        }
        for (v2NotifId in 20000..20699) {
            assertTrue("Medicine v2 notifId $v2NotifId collided", notifIds.add(v2NotifId))
        }

        // All Broadcast PendingIntent request codes across all subsystems
        val broadcastReqCodes = mutableSetOf<Int>()
        val morningBroadcasts = listOf(
            NotificationHelper.REQ_MORNING_STOP_ACTION,
            NotificationHelper.REQ_MORNING_DELETE,
            AlarmScheduler.REQ_MORNING_ALARM
        )
        val moodBroadcasts = listOf(
            AlarmScheduler.REQ_MOOD_MORNING,
            AlarmScheduler.REQ_MOOD_AFTERNOON,
            AlarmScheduler.REQ_MOOD_EVENING
        )
        for (code in morningBroadcasts + moodBroadcasts) {
            assertTrue("Broadcast reqCode $code collided", broadcastReqCodes.add(code))
        }
        for (code in 3000..3069) assertTrue(broadcastReqCodes.add(code)) // Med v1 trigger
        for (code in 3100..3169) assertTrue(broadcastReqCodes.add(code)) // Med v1 expire
        for (code in 4100..4169) assertTrue(broadcastReqCodes.add(code)) // Med v1 YES
        for (code in 4200..4269) assertTrue(broadcastReqCodes.add(code)) // Med v1 NO
        for (code in 10000..10035) assertTrue(broadcastReqCodes.add(code)) // Med v2 trigger
        for (code in 11000..11035) assertTrue(broadcastReqCodes.add(code)) // Med v2 expire
        for (code in 40000..40699) assertTrue(broadcastReqCodes.add(code)) // Med v2 YES
        for (code in 50000..50699) assertTrue(broadcastReqCodes.add(code)) // Med v2 NO

        // All Activity PendingIntent request codes across all subsystems
        val activityReqCodes = mutableSetOf<Int>()
        for (code in listOf(
            NotificationHelper.REQ_MORNING_OPEN,
            AlarmScheduler.REQ_MORNING_SHOW,
            2001, 2002, 2003
        )) {
            assertTrue("Activity reqCode $code collided", activityReqCodes.add(code))
        }
        for (code in 4000..4069) assertTrue(activityReqCodes.add(code)) // Med v1 open
        for (code in 30000..30699) assertTrue(activityReqCodes.add(code)) // Med v2 open

        // Verify deleteIntent code 1003 is strictly distinct from stop action 1002 and open 1001
        assertEquals(1001, NotificationHelper.REQ_MORNING_OPEN)
        assertEquals(1002, NotificationHelper.REQ_MORNING_STOP_ACTION)
        assertEquals(1003, NotificationHelper.REQ_MORNING_DELETE)
    }

    @Test
    fun computeNextTriggerMillis_handlesLateNightMidnightRolloverWithout48hSkip() {
        val tz = java.util.TimeZone.getTimeZone("UTC")
        fun calMillis(year: Int, monthZero: Int, day: Int, h: Int, m: Int, s: Int = 0): Long {
            return java.util.Calendar.getInstance(tz).apply {
                set(year, monthZero, day, h, m, s)
                set(java.util.Calendar.MILLISECOND, 0)
            }.timeInMillis
        }

        // 1) Late-night 23:55 alarm fires delayed past midnight at 00:02 on Dec 2 with forceNextDay=true
        //    -> MUST schedule Dec 2 23:55 (NOT Dec 3 23:55!)
        val nowAfterMidnight = calMillis(2026, java.util.Calendar.DECEMBER, 2, 0, 2, 0)
        val expectedSameEvening = calMillis(2026, java.util.Calendar.DECEMBER, 2, 23, 55, 0)
        assertEquals(
            expectedSameEvening,
            AlarmScheduler.computeNextTriggerMillis(23, 55, forceNextDay = true, nowMillis = nowAfterMidnight, timeZone = tz)
        )

        // 2) Morning 08:00 alarm fires 5 seconds early at 07:59:55 on Dec 2 with forceNextDay=true
        //    -> MUST schedule Dec 3 08:00 (not 5s later!)
        val nowEarlyMorning = calMillis(2026, java.util.Calendar.DECEMBER, 2, 7, 59, 55)
        val expectedTomorrowMorning = calMillis(2026, java.util.Calendar.DECEMBER, 3, 8, 0, 0)
        assertEquals(
            expectedTomorrowMorning,
            AlarmScheduler.computeNextTriggerMillis(8, 0, forceNextDay = true, nowMillis = nowEarlyMorning, timeZone = tz)
        )

        // 3) Normal fresh scheduling at 07:59:55 with forceNextDay=false -> today 08:00
        val expectedTodayMorning = calMillis(2026, java.util.Calendar.DECEMBER, 2, 8, 0, 0)
        assertEquals(
            expectedTodayMorning,
            AlarmScheduler.computeNextTriggerMillis(8, 0, forceNextDay = false, nowMillis = nowEarlyMorning, timeZone = tz)
        )

        // 4) Normal firing at 08:00:05 with forceNextDay=true -> tomorrow 08:00
        val nowOnTime = calMillis(2026, java.util.Calendar.DECEMBER, 2, 8, 0, 5)
        assertEquals(
            expectedTomorrowMorning,
            AlarmScheduler.computeNextTriggerMillis(8, 0, forceNextDay = true, nowMillis = nowOnTime, timeZone = tz)
        )
    }

    @Test
    fun appLockPolicy_noPinConfiguredNeverLocksOrShields() {
        val cfg = AppLockConfig(pinConfigured = false, timeoutSeconds = 0L, lockOnScreenOff = true)
        val decision = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = false,
            lockPending = true,
            alarmLockRequired = true,
            backgroundSinceElapsedMs = 1_000L,
            nowElapsedMs = 999_000L,
            screenTurnedOffDuringBackground = true,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertFalse(decision.shouldLock)
        assertEquals(AppLockReason.NONE, decision.reason)
        assertFalse(AppLockPolicy.shouldShieldOnBackground(cfg, screenOffOrLocked = true, transientFlowActive = false))
        assertFalse(AppLockPolicy.shouldLockImmediatelyOnScreenOff(cfg))
    }

    @Test
    fun appLockPolicy_screenOffLocksImmediatelyWhenEnabledEvenDuringTransientFlow() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 300L, lockOnScreenOff = true)
        assertTrue(AppLockPolicy.shouldLockImmediatelyOnScreenOff(cfg))
        // Even if elapsed is only 2s AND a transient picker was active, screen-off invalidates grace and locks!
        val decision = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 10_000L,
            nowElapsedMs = 12_000L,
            screenTurnedOffDuringBackground = true,
            transientFlowActive = true,
            transientFlowStartedAtElapsedMs = 9_500L,
            transientFlowHasCallback = true
        )
        assertTrue(decision.shouldLock)
        assertEquals(AppLockReason.SCREEN_OFF, decision.reason)
    }

    @Test
    fun appLockPolicy_screenOffRespectsTimeoutWhenLockOnScreenOffDisabled() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 60L, lockOnScreenOff = false)
        assertFalse(AppLockPolicy.shouldLockImmediatelyOnScreenOff(cfg))

        // 15s elapsed < 60s -> stays unlocked
        val shortOff = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 10_000L,
            nowElapsedMs = 25_000L,
            screenTurnedOffDuringBackground = true,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertFalse(shortOff.shouldLock)
        assertEquals(AppLockReason.NONE, shortOff.reason)

        // 60s elapsed >= 60s -> locks
        val longOff = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 10_000L,
            nowElapsedMs = 70_000L,
            screenTurnedOffDuringBackground = true,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(longOff.shouldLock)
        assertEquals(AppLockReason.INACTIVITY_TIMEOUT, longOff.reason)
    }

    @Test
    fun appLockPolicy_immediateTimeoutLocksOnBackgroundReturnButNotDuringActiveTransientFlow() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 0L, lockOnScreenOff = true)
        assertTrue(AppLockPolicy.shouldLockImmediatelyOnScreenOff(cfg))

        // Normal background switch (e.g. Home button -> 1s -> return) MUST lock immediately
        val normalBg = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 50_000L,
            nowElapsedMs = 51_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(normalBg.shouldLock)
        assertEquals(AppLockReason.IMMEDIATE_RETURN, normalBg.reason)

        // Returning from ringtone picker / file chooser / permission dialog with screen ON within grace -> NO spurious lock
        val transientPicker = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 50_000L,
            nowElapsedMs = 75_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = true,
            transientFlowStartedAtElapsedMs = 49_500L,
            transientFlowHasCallback = true
        )
        assertFalse(transientPicker.shouldLock)
        assertEquals(AppLockReason.NONE, transientPicker.reason)
    }

    @Test
    fun appLockPolicy_timedInactivityLocksAtExactBoundaryAndTransientGraceExpires() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 60L, lockOnScreenOff = true)

        // 59_999ms < 60_000ms -> stays unlocked
        val justUnder = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 100_000L,
            nowElapsedMs = 159_999L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertFalse(justUnder.shouldLock)

        // 60_000ms >= 60_000ms -> locks
        val exactAt = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 100_000L,
            nowElapsedMs = 160_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(exactAt.shouldLock)
        assertEquals(AppLockReason.INACTIVITY_TIMEOUT, exactAt.reason)

        // Fire-and-forget transient flow (Share/Settings) exceeding 90s grace -> falls through and locks!
        val expiredTransient = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = 100_000L,
            nowElapsedMs = 200_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = true,
            transientFlowStartedAtElapsedMs = 99_000L,
            transientFlowHasCallback = false
        )
        assertTrue(expiredTransient.shouldLock)
        assertEquals(AppLockReason.INACTIVITY_TIMEOUT, expiredTransient.reason)
    }

    @Test
    fun appLockPolicy_alarmAndStickyLockPendingAndColdStartAlwaysForceLock() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 900L, lockOnScreenOff = false)

        val alarm = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = false,
            alarmLockRequired = true,
            backgroundSinceElapsedMs = null,
            nowElapsedMs = 10_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = true,
            transientFlowStartedAtElapsedMs = 9_000L,
            transientFlowHasCallback = true
        )
        assertTrue(alarm.shouldLock)
        assertEquals(AppLockReason.ALARM_TRIGGERED, alarm.reason)

        val stickyPending = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = true,
            lockPending = true,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = null,
            nowElapsedMs = 10_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(stickyPending.shouldLock)
        assertEquals(AppLockReason.LOCK_PENDING, stickyPending.reason)

        val coldStart = AppLockPolicy.evaluateResumeLock(
            config = cfg,
            sessionUnlocked = false,
            lockPending = false,
            alarmLockRequired = false,
            backgroundSinceElapsedMs = null,
            nowElapsedMs = 10_000L,
            screenTurnedOffDuringBackground = false,
            transientFlowActive = false,
            transientFlowStartedAtElapsedMs = null,
            transientFlowHasCallback = false
        )
        assertTrue(coldStart.shouldLock)
        assertEquals(AppLockReason.COLD_START, coldStart.reason)
    }

    @Test
    fun appLockPolicy_shieldingAndTimeoutSanitization() {
        val cfg = AppLockConfig(pinConfigured = true, timeoutSeconds = 60L, lockOnScreenOff = true)
        assertTrue(AppLockPolicy.shouldShieldOnBackground(cfg, screenOffOrLocked = false, transientFlowActive = false))
        assertFalse(AppLockPolicy.shouldShieldOnBackground(cfg, screenOffOrLocked = false, transientFlowActive = true))
        assertTrue(AppLockPolicy.shouldShieldOnBackground(cfg, screenOffOrLocked = true, transientFlowActive = true))

        assertEquals(0L, AppLockPolicy.sanitizeTimeoutSeconds(0L))
        assertEquals(30L, AppLockPolicy.sanitizeTimeoutSeconds(30L))
        assertEquals(60L, AppLockPolicy.sanitizeTimeoutSeconds(60L))
        assertEquals(300L, AppLockPolicy.sanitizeTimeoutSeconds(300L))
        assertEquals(900L, AppLockPolicy.sanitizeTimeoutSeconds(900L))
        assertEquals(AppLockPolicy.DEFAULT_TIMEOUT_SECONDS, AppLockPolicy.sanitizeTimeoutSeconds(-5L))
        assertEquals(AppLockPolicy.DEFAULT_TIMEOUT_SECONDS, AppLockPolicy.sanitizeTimeoutSeconds(99999L))
    }

    @Test
    fun scheduledAlarmTrigger_blocksStaleBurstAfterManualClockAdvanceBy10Days() {
        val tz = java.util.TimeZone.getTimeZone("Europe/Rome")
        fun calMillis(year: Int, monthZero: Int, day: Int, h: Int, m: Int, s: Int = 0): Long {
            return java.util.Calendar.getInstance(tz).apply {
                set(year, monthZero, day, h, m, s)
                set(java.util.Calendar.MILLISECOND, 0)
            }.timeInMillis
        }

        // Morning alarm and 3 mood slots scheduled for Dec 6
        val morningSched = calMillis(2026, java.util.Calendar.DECEMBER, 6, 8, 0)
        val moodMorningSched = calMillis(2026, java.util.Calendar.DECEMBER, 6, 10, 30)
        val moodAfternoonSched = calMillis(2026, java.util.Calendar.DECEMBER, 6, 16, 0)
        val moodEveningSched = calMillis(2026, java.util.Calendar.DECEMBER, 6, 21, 30)

        // User advances device clock manually by +10 days to Dec 16 12:00
        val nowAfterAdvance = calMillis(2026, java.util.Calendar.DECEMBER, 16, 12, 0)

        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, morningSched, nowAfterAdvance, null, 8, 0, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, moodMorningSched, nowAfterAdvance, null, 10, 30, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, moodAfternoonSched, nowAfterAdvance, null, 16, 0, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, moodEveningSched, nowAfterAdvance, null, 21, 30, tz)
        )

        // Next future rescheduling (forceNextDay=false) keeps future slots regular:
        // 08:00 & 10:30 -> Dec 17; 16:00 & 21:30 -> Dec 16
        assertEquals(
            calMillis(2026, java.util.Calendar.DECEMBER, 17, 8, 0),
            AlarmScheduler.computeNextTriggerMillis(8, 0, forceNextDay = false, nowMillis = nowAfterAdvance, timeZone = tz)
        )
        assertEquals(
            calMillis(2026, java.util.Calendar.DECEMBER, 16, 16, 0),
            AlarmScheduler.computeNextTriggerMillis(16, 0, forceNextDay = false, nowMillis = nowAfterAdvance, timeZone = tz)
        )
    }

    @Test
    fun scheduledAlarmTrigger_handlesClockBackwardDuplicateDisabledAndRegularWindow() {
        val tz = java.util.TimeZone.getTimeZone("UTC")
        fun calMillis(day: Int, h: Int, m: Int, s: Int = 0): Long {
            return java.util.Calendar.getInstance(tz).apply {
                set(2026, java.util.Calendar.DECEMBER, day, h, m, s)
                set(java.util.Calendar.MILLISECOND, 0)
            }.timeInMillis
        }

        val scheduled = calMillis(10, 8, 0, 0)

        // Regular firing: 30s early, exact, and +29m59s -> DELIVER
        assertEquals(
            ScheduledTriggerDecision.DELIVER,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(10, 7, 59, 30), null, 8, 0, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.DELIVER,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, scheduled, null, 8, 0, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.DELIVER,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(10, 8, 29, 59), null, 8, 0, tz)
        )

        // Exact expiry boundary (+30m) -> SKIP_EXPIRED
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(10, 8, 30, 0), null, 8, 0, tz)
        )

        // Clock moved backward (e.g. 2 minutes before or 5 days before) -> SKIP_TOO_EARLY
        assertEquals(
            ScheduledTriggerDecision.SKIP_TOO_EARLY,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(10, 7, 58, 0), null, 8, 0, tz)
        )
        assertEquals(
            ScheduledTriggerDecision.SKIP_TOO_EARLY,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(5, 8, 0, 0), null, 8, 0, tz)
        )

        // Already delivered same occurrence -> SKIP_ALREADY_DELIVERED
        assertEquals(
            ScheduledTriggerDecision.SKIP_ALREADY_DELIVERED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduled, calMillis(10, 8, 1, 0), scheduled, 8, 0, tz)
        )

        // Disabled -> SKIP_DISABLED
        assertEquals(
            ScheduledTriggerDecision.SKIP_DISABLED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(false, scheduled, scheduled, null, 8, 0, tz)
        )
    }

    @Test
    fun scheduledAlarmTrigger_legacyFallbackAndTimezoneChange() {
        val rome = java.util.TimeZone.getTimeZone("Europe/Rome")
        val ny = java.util.TimeZone.getTimeZone("America/New_York")
        fun calMillis(tz: java.util.TimeZone, day: Int, h: Int, m: Int): Long {
            return java.util.Calendar.getInstance(tz).apply {
                set(2026, java.util.Calendar.DECEMBER, day, h, m, 0)
                set(java.util.Calendar.MILLISECOND, 0)
            }.timeInMillis
        }

        // Legacy PendingIntent without scheduledAtMillis:
        // At 12:00 local time, an 08:00 slot is outside [07:59, 08:30) -> SKIP_EXPIRED
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, null, calMillis(rome, 16, 12, 0), null, 8, 0, rome)
        )
        // At 08:15 local time, an 08:00 slot is inside [07:59, 08:30) -> DELIVER
        assertEquals(
            ScheduledTriggerDecision.DELIVER,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, null, calMillis(rome, 16, 8, 15), null, 8, 0, rome)
        )
        // Midnight rollover for 23:55 slot firing at 00:10 -> DELIVER
        assertEquals(
            ScheduledTriggerDecision.DELIVER,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, null, calMillis(rome, 17, 0, 10), null, 23, 55, rome)
        )

        // Timezone change: alarm scheduled for 08:00 Rome is 02:00 NY; at 10:00 NY (16:00 Rome) it is stale -> SKIP_EXPIRED
        val scheduledRome = calMillis(rome, 10, 8, 0)
        val nowNy = calMillis(ny, 10, 10, 0)
        assertEquals(
            ScheduledTriggerDecision.SKIP_EXPIRED,
            AlarmScheduler.evaluateScheduledAlarmTrigger(true, scheduledRome, nowNy, null, 8, 0, ny)
        )
    }

    @Test
    fun rescheduleTriggerSource_onlyBootCompletedAllowsInWindowMedicineDelivery() {
        assertTrue(AlarmScheduler.shouldDeliverInWindowMedicinesOnReschedule(RescheduleTriggerSource.BOOT_COMPLETED))
        assertFalse(AlarmScheduler.shouldDeliverInWindowMedicinesOnReschedule(RescheduleTriggerSource.TIME_CHANGED))
        assertFalse(AlarmScheduler.shouldDeliverInWindowMedicinesOnReschedule(RescheduleTriggerSource.TIMEZONE_CHANGED))
        assertFalse(AlarmScheduler.shouldDeliverInWindowMedicinesOnReschedule(RescheduleTriggerSource.PACKAGE_REPLACED))
        assertFalse(AlarmScheduler.shouldDeliverInWindowMedicinesOnReschedule(RescheduleTriggerSource.EXACT_ALARM_PERMISSION_CHANGED))
    }
}

