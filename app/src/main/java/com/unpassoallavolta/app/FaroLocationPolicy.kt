package com.unpassoallavolta.app

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * Tema Il Faro — geolocalizzazione facoltativa (policy pura, JVM unit-testable).
 *
 * Invarianti di privacy e sicurezza:
 * - Solo rilevamenti SINGOLI (one-shot) avviati con l'app in primo piano e sbloccata (SEC-A10).
 * - Nessun tracciamento continuo, nessun ACCESS_BACKGROUND_LOCATION, nessun WorkManager/servizio.
 * - Modalità `gps_auto_24h`: un nuovo rilevamento è consentito solo se sono trascorse almeno 24 ore
 *   dall'ultimo rilevamento valido e l'app è stata aperta o è tornata in primo piano.
 * - Le richieste automatiche non mostrano MAI il prompt di sistema: il prompt dei permessi è
 *   consentito soltanto su azione esplicita dell'utente (`manual`).
 * - Le coordinate vengono validate e arrotondate prima di raggiungere la WebView
 *   (3 decimali ≈ 110 m con posizione precisa, 2 decimali ≈ 1,1 km con posizione approssimativa).
 */
enum class FaroLocationMode(val wireValue: String) {
    NONE("none"),
    CITY("city"),
    GPS_ONCE("gps_once"),
    GPS_AUTO_24H("gps_auto_24h");

    val usesGps: Boolean get() = this == GPS_ONCE || this == GPS_AUTO_24H

    companion object {
        fun fromWire(raw: String?): FaroLocationMode {
            return when (raw?.trim()?.lowercase()) {
                "city" -> CITY
                "gps_once", "gps" -> GPS_ONCE
                "gps_auto_24h" -> GPS_AUTO_24H
                else -> NONE
            }
        }
    }
}

enum class FaroLocationRequestReason(val wireValue: String) {
    MANUAL("manual"),
    AUTO_24H("auto_24h");

    companion object {
        fun fromWire(raw: String?): FaroLocationRequestReason? {
            return when (raw?.trim()?.lowercase()) {
                "manual" -> MANUAL
                "auto_24h" -> AUTO_24H
                else -> null
            }
        }
    }
}

enum class FaroLocationPermissionState(val wireValue: String) {
    FINE("fine"),
    COARSE("coarse"),
    NOT_REQUESTED("not_requested"),
    DENIED("denied"),
    PERMANENTLY_DENIED("permanently_denied");

    val isGranted: Boolean get() = this == FINE || this == COARSE
}

enum class FaroLocationError(val wireValue: String) {
    PERMISSION_DENIED("permission_denied"),
    PERMISSION_PERMANENTLY_DENIED("permission_permanently_denied"),
    GPS_DISABLED("gps_disabled"),
    PROVIDER_UNAVAILABLE("provider_unavailable"),
    TIMEOUT("timeout"),
    APP_LOCKED("app_locked"),
    NOT_FOREGROUND("not_foreground"),
    TOO_SOON("too_soon"),
    INVALID_REQUEST("invalid_request"),
    BUSY("busy"),
    CANCELLED("cancelled"),
    ERROR("error")
}

enum class FaroLocationAction {
    /** Permesso già concesso: avviare subito il singolo rilevamento. */
    START_FIX,
    /** Mostrare il prompt di sistema (COARSE + FINE, Android 12+ propone Approssimativa/Precisa). */
    REQUEST_PERMISSION,
    /** Rifiutare con errore senza prompt. */
    REJECT
}

data class FaroLocationDecision(
    val action: FaroLocationAction,
    val error: FaroLocationError? = null
)

data class FaroSanitizedFix(
    val lat: Double,
    val lon: Double,
    val accuracyM: Double?,
    val precision: String,
    val provider: String,
    val fixTimeMs: Long
)

object FaroLocationPolicy {
    const val INTERVAL_24H_MS: Long = 86_400_000L
    const val FIX_TIMEOUT_MS: Long = 15_000L
    /** Ultima posizione nota accettata come ripiego al timeout solo se recente (≤ 10 minuti). */
    const val LAST_KNOWN_MAX_AGE_MS: Long = 600_000L
    /** Tolleranza per orologi spostati in avanti: un timestamp oltre 5 minuti nel futuro è considerato scaduto. */
    const val FUTURE_SKEW_TOLERANCE_MS: Long = 300_000L

    const val PROVIDER_GPS = "gps"
    const val PROVIDER_NETWORK = "network"
    const val PROVIDER_FUSED = "fused"
    private const val SDK_S = 31

    /**
     * Le autorizzazioni richieste sono SOLO queste due (mai ACCESS_BACKGROUND_LOCATION).
     */
    val REQUESTED_PERMISSIONS: List<String> = listOf(
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION"
    )

    fun isValidCoordinate(lat: Double, lon: Double): Boolean {
        if (!lat.isFinite() || !lon.isFinite()) return false
        if (lat < -90.0 || lat > 90.0) return false
        if (lon < -180.0 || lon > 180.0) return false
        // (0,0) esatto è quasi sempre un fix fittizio di provider guasti
        if (lat == 0.0 && lon == 0.0) return false
        return true
    }

    fun roundCoordinate(value: Double, precise: Boolean): Double {
        val factor = if (precise) 1_000.0 else 100.0
        return (value * factor).roundToLong() / factor
    }

    fun sanitizeFix(
        lat: Double,
        lon: Double,
        accuracyM: Float?,
        precise: Boolean,
        provider: String?,
        fixTimeMs: Long
    ): FaroSanitizedFix? {
        if (!isValidCoordinate(lat, lon)) return null
        val acc = accuracyM?.toDouble()?.takeIf { it.isFinite() && it >= 0.0 }?.let { (it * 10.0).roundToLong() / 10.0 }
        val cleanProvider = when (provider) {
            PROVIDER_GPS, PROVIDER_NETWORK, PROVIDER_FUSED -> provider
            else -> "other"
        }
        return FaroSanitizedFix(
            lat = roundCoordinate(lat, precise),
            lon = roundCoordinate(lon, precise),
            accuracyM = acc,
            precision = if (precise) "fine" else "coarse",
            provider = cleanProvider,
            fixTimeMs = fixTimeMs
        )
    }

    fun resolvePermissionState(
        fineGranted: Boolean,
        coarseGranted: Boolean,
        hasRequestedBefore: Boolean,
        shouldShowRationale: Boolean
    ): FaroLocationPermissionState {
        if (fineGranted) return FaroLocationPermissionState.FINE
        if (coarseGranted) return FaroLocationPermissionState.COARSE
        if (!hasRequestedBefore) return FaroLocationPermissionState.NOT_REQUESTED
        return if (shouldShowRationale) {
            FaroLocationPermissionState.DENIED
        } else {
            FaroLocationPermissionState.PERMANENTLY_DENIED
        }
    }

    /**
     * Vero se, nella modalità automatica, è trascorso l'intervallo minimo di 24 ore.
     * `lastFixMs <= 0` significa nessun rilevamento precedente (primo rilevamento dopo il consenso).
     */
    fun isAutoRefreshDue(lastFixMs: Long, nowMs: Long): Boolean {
        if (lastFixMs <= 0L) return true
        if (lastFixMs > nowMs + FUTURE_SKEW_TOLERANCE_MS) return true
        return nowMs - lastFixMs >= INTERVAL_24H_MS
    }

    /**
     * Decisione unica per ogni richiesta proveniente dalla WebView (difesa in profondità: il JS
     * applica già le stesse regole, il nativo le ricontrolla).
     */
    fun decideRequest(
        reason: FaroLocationRequestReason?,
        appLocked: Boolean,
        inForeground: Boolean,
        requestInFlight: Boolean,
        permissionState: FaroLocationPermissionState,
        allowPrompt: Boolean,
        lastFixMs: Long,
        nowMs: Long
    ): FaroLocationDecision {
        if (reason == null) return FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.INVALID_REQUEST)
        if (appLocked) return FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.APP_LOCKED)
        if (!inForeground) return FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.NOT_FOREGROUND)
        if (requestInFlight) return FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.BUSY)
        if (reason == FaroLocationRequestReason.AUTO_24H && !isAutoRefreshDue(lastFixMs, nowMs)) {
            return FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.TOO_SOON)
        }
        if (permissionState.isGranted) return FaroLocationDecision(FaroLocationAction.START_FIX)

        // Il prompt di sistema è ammesso solo su richiesta esplicita dell'utente
        val promptAllowed = reason == FaroLocationRequestReason.MANUAL && allowPrompt
        return when (permissionState) {
            FaroLocationPermissionState.PERMANENTLY_DENIED ->
                FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.PERMISSION_PERMANENTLY_DENIED)
            else -> if (promptAllowed) {
                FaroLocationDecision(FaroLocationAction.REQUEST_PERMISSION)
            } else {
                FaroLocationDecision(FaroLocationAction.REJECT, FaroLocationError.PERMISSION_DENIED)
            }
        }
    }

    /**
     * Errore da riportare dopo la risposta al prompt di sistema quando nessun permesso è concesso.
     */
    fun errorAfterPermissionDenied(shouldShowRationale: Boolean): FaroLocationError {
        return if (shouldShowRationale) {
            FaroLocationError.PERMISSION_DENIED
        } else {
            FaroLocationError.PERMISSION_PERMANENTLY_DENIED
        }
    }

    /**
     * Ordine dei provider per un singolo rilevamento.
     * - Con permesso preciso: GPS, poi rete, poi fused (API 31+).
     * - Con solo permesso approssimativo: rete, poi fused (API 31+). Mai GPS (richiede FINE).
     */
    fun selectProviders(
        sdkInt: Int,
        fineGranted: Boolean,
        coarseGranted: Boolean,
        enabledProviders: Set<String>
    ): List<String> {
        if (!fineGranted && !coarseGranted) return emptyList()
        val ordered = mutableListOf<String>()
        if (fineGranted) ordered.add(PROVIDER_GPS)
        ordered.add(PROVIDER_NETWORK)
        if (sdkInt >= SDK_S) ordered.add(PROVIDER_FUSED)
        return ordered.filter { enabledProviders.contains(it) }
    }

    /**
     * Ripiego al timeout: usa l'ultima posizione nota solo se recente.
     */
    fun isLastKnownUsable(fixTimeMs: Long, nowMs: Long): Boolean {
        if (fixTimeMs <= 0L) return false
        return abs(nowMs - fixTimeMs) <= LAST_KNOWN_MAX_AGE_MS
    }
}
