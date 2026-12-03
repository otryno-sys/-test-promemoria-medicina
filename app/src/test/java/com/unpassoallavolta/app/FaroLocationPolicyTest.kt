package com.unpassoallavolta.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FaroLocationPolicyTest {

    private val now = 1_800_000_000_000L
    private val h = 3_600_000L

    private fun decide(
        reason: FaroLocationRequestReason? = FaroLocationRequestReason.MANUAL,
        locked: Boolean = false,
        foreground: Boolean = true,
        inFlight: Boolean = false,
        perm: FaroLocationPermissionState = FaroLocationPermissionState.FINE,
        allowPrompt: Boolean = true,
        last: Long = 0L
    ) = FaroLocationPolicy.decideRequest(reason, locked, foreground, inFlight, perm, allowPrompt, last, now)

    @Test fun modes_parse_and_legacy_gps_maps_to_once() {
        assertEquals(FaroLocationMode.GPS_ONCE, FaroLocationMode.fromWire("gps_once"))
        assertEquals(FaroLocationMode.GPS_ONCE, FaroLocationMode.fromWire("gps"))
        assertEquals(FaroLocationMode.GPS_AUTO_24H, FaroLocationMode.fromWire("GPS_AUTO_24H"))
        assertEquals(FaroLocationMode.CITY, FaroLocationMode.fromWire("city"))
        assertEquals(FaroLocationMode.NONE, FaroLocationMode.fromWire("bogus"))
        assertEquals(FaroLocationMode.NONE, FaroLocationMode.fromWire(null))
        assertTrue(FaroLocationMode.GPS_ONCE.usesGps)
        assertTrue(FaroLocationMode.GPS_AUTO_24H.usesGps)
        assertFalse(FaroLocationMode.CITY.usesGps)
    }

    @Test fun only_foreground_permissions_are_requested() {
        assertEquals(
            listOf("android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION"),
            FaroLocationPolicy.REQUESTED_PERMISSIONS
        )
        assertFalse(FaroLocationPolicy.REQUESTED_PERMISSIONS.any { it.contains("BACKGROUND") })
    }

    @Test fun auto_refresh_boundary_24h() {
        assertTrue(FaroLocationPolicy.isAutoRefreshDue(0L, now))
        assertFalse(FaroLocationPolicy.isAutoRefreshDue(now - 24 * h + 1, now))
        assertTrue(FaroLocationPolicy.isAutoRefreshDue(now - 24 * h, now))
        assertTrue(FaroLocationPolicy.isAutoRefreshDue(now - 48 * h, now))
        assertFalse(FaroLocationPolicy.isAutoRefreshDue(now - 1 * h, now))
        // orologio spostato nel futuro oltre la tolleranza -> riconteggio
        assertTrue(FaroLocationPolicy.isAutoRefreshDue(now + 10 * h, now))
    }

    @Test fun auto_before_24h_is_rejected_without_prompt() {
        val d = decide(reason = FaroLocationRequestReason.AUTO_24H, last = now - 2 * h)
        assertEquals(FaroLocationAction.REJECT, d.action)
        assertEquals(FaroLocationError.TOO_SOON, d.error)
    }

    @Test fun auto_after_24h_with_permission_starts_fix() {
        val d = decide(reason = FaroLocationRequestReason.AUTO_24H, last = now - 25 * h)
        assertEquals(FaroLocationAction.START_FIX, d.action)
    }

    @Test fun auto_never_prompts_for_permission() {
        val d = decide(
            reason = FaroLocationRequestReason.AUTO_24H,
            perm = FaroLocationPermissionState.NOT_REQUESTED,
            last = 0L
        )
        assertEquals(FaroLocationAction.REJECT, d.action)
        assertEquals(FaroLocationError.PERMISSION_DENIED, d.error)
    }

    @Test fun manual_prompts_only_when_allowed_and_not_permanently_denied() {
        assertEquals(
            FaroLocationAction.REQUEST_PERMISSION,
            decide(perm = FaroLocationPermissionState.NOT_REQUESTED).action
        )
        assertEquals(
            FaroLocationAction.REQUEST_PERMISSION,
            decide(perm = FaroLocationPermissionState.DENIED).action
        )
        assertEquals(
            FaroLocationError.PERMISSION_DENIED,
            decide(perm = FaroLocationPermissionState.DENIED, allowPrompt = false).error
        )
        val perm = decide(perm = FaroLocationPermissionState.PERMANENTLY_DENIED)
        assertEquals(FaroLocationAction.REJECT, perm.action)
        assertEquals(FaroLocationError.PERMISSION_PERMANENTLY_DENIED, perm.error)
    }

    @Test fun locked_background_busy_and_invalid_are_rejected_before_anything_else() {
        assertEquals(FaroLocationError.APP_LOCKED, decide(locked = true).error)
        assertEquals(
            FaroLocationError.APP_LOCKED,
            decide(locked = true, perm = FaroLocationPermissionState.NOT_REQUESTED).error
        )
        assertEquals(FaroLocationError.NOT_FOREGROUND, decide(foreground = false).error)
        assertEquals(FaroLocationError.BUSY, decide(inFlight = true).error)
        assertEquals(FaroLocationError.INVALID_REQUEST, decide(reason = null).error)
        assertEquals(FaroLocationAction.REJECT, decide(locked = true).action)
    }

    @Test fun permission_state_resolution() {
        fun r(f: Boolean, c: Boolean, asked: Boolean, rat: Boolean) =
            FaroLocationPolicy.resolvePermissionState(f, c, asked, rat)
        assertEquals(FaroLocationPermissionState.FINE, r(true, true, true, false))
        assertEquals(FaroLocationPermissionState.FINE, r(true, false, true, false))
        assertEquals(FaroLocationPermissionState.COARSE, r(false, true, true, false))
        assertEquals(FaroLocationPermissionState.NOT_REQUESTED, r(false, false, false, false))
        assertEquals(FaroLocationPermissionState.DENIED, r(false, false, true, true))
        assertEquals(FaroLocationPermissionState.PERMANENTLY_DENIED, r(false, false, true, false))
        assertTrue(FaroLocationPermissionState.COARSE.isGranted)
        assertFalse(FaroLocationPermissionState.DENIED.isGranted)
        assertEquals(FaroLocationError.PERMISSION_DENIED, FaroLocationPolicy.errorAfterPermissionDenied(true))
        assertEquals(FaroLocationError.PERMISSION_PERMANENTLY_DENIED, FaroLocationPolicy.errorAfterPermissionDenied(false))
    }

    @Test fun coordinate_validation() {
        assertTrue(FaroLocationPolicy.isValidCoordinate(45.4642, 9.19))
        assertTrue(FaroLocationPolicy.isValidCoordinate(-90.0, 180.0))
        assertFalse(FaroLocationPolicy.isValidCoordinate(90.0001, 0.5))
        assertFalse(FaroLocationPolicy.isValidCoordinate(10.0, -180.1))
        assertFalse(FaroLocationPolicy.isValidCoordinate(Double.NaN, 10.0))
        assertFalse(FaroLocationPolicy.isValidCoordinate(10.0, Double.POSITIVE_INFINITY))
        assertFalse(FaroLocationPolicy.isValidCoordinate(0.0, 0.0))
    }

    @Test fun sanitize_rounds_by_precision_and_whitelists_provider() {
        val fine = FaroLocationPolicy.sanitizeFix(45.464211, 9.191383, 12.34f, true, "gps", now)
        assertNotNull(fine)
        assertEquals(45.464, fine!!.lat, 1e-9)
        assertEquals(9.191, fine.lon, 1e-9)
        assertEquals("fine", fine.precision)
        assertEquals("gps", fine.provider)
        val coarse = FaroLocationPolicy.sanitizeFix(45.464211, 9.191383, null, false, "weird", now)
        assertNotNull(coarse)
        assertEquals(45.46, coarse!!.lat, 1e-9)
        assertEquals(9.19, coarse.lon, 1e-9)
        assertEquals("coarse", coarse.precision)
        assertEquals("other", coarse.provider)
        assertNull(coarse.accuracyM)
        assertNull(FaroLocationPolicy.sanitizeFix(Double.NaN, 1.0, null, true, "gps", now))
        assertNull(FaroLocationPolicy.sanitizeFix(0.0, 0.0, null, true, "gps", now))
    }

    @Test fun provider_selection_never_uses_gps_with_coarse_only() {
        val all = setOf("gps", "network", "fused")
        assertEquals(listOf("gps", "network", "fused"), FaroLocationPolicy.selectProviders(34, true, true, all))
        assertEquals(listOf("network", "fused"), FaroLocationPolicy.selectProviders(34, false, true, all))
        assertEquals(listOf("gps", "network"), FaroLocationPolicy.selectProviders(30, true, true, all))
        assertEquals(listOf("network"), FaroLocationPolicy.selectProviders(26, false, true, all))
        assertEquals(listOf("gps"), FaroLocationPolicy.selectProviders(26, true, true, setOf("gps")))
        assertTrue(FaroLocationPolicy.selectProviders(34, false, false, all).isEmpty())
        assertTrue(FaroLocationPolicy.selectProviders(34, true, true, emptySet()).isEmpty())
    }

    @Test fun last_known_fallback_only_if_recent() {
        assertTrue(FaroLocationPolicy.isLastKnownUsable(now - 60_000L, now))
        assertFalse(FaroLocationPolicy.isLastKnownUsable(now - 11 * 60_000L, now))
        assertFalse(FaroLocationPolicy.isLastKnownUsable(0L, now))
    }

    @Test fun timeout_and_interval_constants() {
        assertEquals(86_400_000L, FaroLocationPolicy.INTERVAL_24H_MS)
        assertTrue(FaroLocationPolicy.FIX_TIMEOUT_MS in 5_000L..30_000L)
    }
}
