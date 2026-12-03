package com.unpassoallavolta.app

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat

sealed class FaroLocationOutcome {
    data class Success(val fix: FaroSanitizedFix) : FaroLocationOutcome()
    data class Failure(val error: FaroLocationError) : FaroLocationOutcome()
}

/**
 * Tema Il Faro — controller di UN SINGOLO rilevamento di posizione (API 26–35).
 *
 * - Usa esclusivamente `android.location.LocationManager` del sistema: nessun SDK di terze parti,
 *   nessuna dipendenza da Google Play Services, nessuna trasmissione di rete da parte dell'app.
 * - API 30+: `getCurrentLocation()` (one-shot nativo). API 26–29: `requestSingleUpdate()`.
 * - Un solo rilevamento alla volta, timeout rigido ([FaroLocationPolicy.FIX_TIMEOUT_MS]),
 *   annullamento immediato su `cancel()` (onStop, blocco PIN, schermo spento, revoca consenso).
 * - Nessun aggiornamento continuo di posizione, nessun servizio, nessun lavoro in background.
 */
class FaroLocationHelper(context: Context) {

    private val appContext = context.applicationContext
    private val locationManager: LocationManager? =
        appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private inner class ActiveRequest(
        val providers: List<String>,
        val precise: Boolean,
        val onResult: (FaroLocationOutcome) -> Unit
    ) {
        var finished = false
        var providerIndex = 0
        var cancellationSignal: CancellationSignal? = null
        var legacyListener: LocationListener? = null
        val timeoutRunnable = Runnable { onTimeout(this) }
    }

    private var active: ActiveRequest? = null

    val isInFlight: Boolean
        get() = active != null

    fun isLocationEnabled(): Boolean {
        val lm = locationManager ?: return false
        return try {
            LocationManagerCompat.isLocationEnabled(lm)
        } catch (_: Exception) {
            false
        }
    }

    private fun enabledProviders(): Set<String> {
        val lm = locationManager ?: return emptySet()
        val candidates = mutableListOf(FaroLocationPolicy.PROVIDER_GPS, FaroLocationPolicy.PROVIDER_NETWORK)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            candidates.add(FaroLocationPolicy.PROVIDER_FUSED)
        }
        return candidates.filter { p ->
            try {
                lm.isProviderEnabled(p)
            } catch (_: Exception) {
                false
            }
        }.toSet()
    }

    /**
     * Avvia un singolo rilevamento. Il chiamante DEVE aver già verificato permessi, sblocco e
     * primo piano tramite [FaroLocationPolicy.decideRequest]. Il risultato viene consegnato una sola
     * volta sul main thread.
     */
    fun start(fineGranted: Boolean, coarseGranted: Boolean, onResult: (FaroLocationOutcome) -> Unit) {
        if (active != null) {
            onResult(FaroLocationOutcome.Failure(FaroLocationError.BUSY))
            return
        }
        if (!fineGranted && !coarseGranted) {
            onResult(FaroLocationOutcome.Failure(FaroLocationError.PERMISSION_DENIED))
            return
        }
        if (locationManager == null) {
            onResult(FaroLocationOutcome.Failure(FaroLocationError.PROVIDER_UNAVAILABLE))
            return
        }
        if (!isLocationEnabled()) {
            onResult(FaroLocationOutcome.Failure(FaroLocationError.GPS_DISABLED))
            return
        }
        val providers = FaroLocationPolicy.selectProviders(
            sdkInt = Build.VERSION.SDK_INT,
            fineGranted = fineGranted,
            coarseGranted = coarseGranted,
            enabledProviders = enabledProviders()
        )
        if (providers.isEmpty()) {
            onResult(FaroLocationOutcome.Failure(FaroLocationError.PROVIDER_UNAVAILABLE))
            return
        }
        val req = ActiveRequest(providers, fineGranted, onResult)
        active = req
        mainHandler.postDelayed(req.timeoutRunnable, FaroLocationPolicy.FIX_TIMEOUT_MS)
        attemptProvider(req)
    }

    /**
     * Annulla l'eventuale rilevamento in corso. Con `notify = true` il chiamante riceve CANCELLED.
     */
    fun cancel(notify: Boolean) {
        val req = active ?: return
        finish(req, if (notify) FaroLocationOutcome.Failure(FaroLocationError.CANCELLED) else null)
    }

    @SuppressLint("MissingPermission")
    private fun attemptProvider(req: ActiveRequest) {
        if (req.finished) return
        val lm = locationManager
        if (lm == null || req.providerIndex >= req.providers.size) {
            fallbackOrFail(req, FaroLocationError.TIMEOUT)
            return
        }
        val provider = req.providers[req.providerIndex]
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val signal = CancellationSignal()
                req.cancellationSignal = signal
                lm.getCurrentLocation(provider, signal, ContextCompat.getMainExecutor(appContext)) { loc: Location? ->
                    onProviderResult(req, loc)
                }
            } else {
                val listener = object : LocationListener {
                    override fun onLocationChanged(location: Location) {
                        onProviderResult(req, location)
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {
                    }

                    override fun onProviderEnabled(provider: String) {}

                    override fun onProviderDisabled(provider: String) {
                        onProviderResult(req, null)
                    }
                }
                req.legacyListener = listener
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(provider, listener, Looper.getMainLooper())
            }
        } catch (_: SecurityException) {
            finish(req, FaroLocationOutcome.Failure(FaroLocationError.PERMISSION_DENIED))
        } catch (_: IllegalArgumentException) {
            req.providerIndex++
            attemptProvider(req)
        } catch (_: Exception) {
            req.providerIndex++
            attemptProvider(req)
        }
    }

    private fun onProviderResult(req: ActiveRequest, loc: Location?) {
        if (req.finished || active !== req) return
        clearProviderRegistration(req)
        if (loc != null) {
            val fix = FaroLocationPolicy.sanitizeFix(
                lat = loc.latitude,
                lon = loc.longitude,
                accuracyM = if (loc.hasAccuracy()) loc.accuracy else null,
                precise = req.precise,
                provider = loc.provider,
                fixTimeMs = if (loc.time > 0L) loc.time else System.currentTimeMillis()
            )
            if (fix != null) {
                finish(req, FaroLocationOutcome.Success(fix))
                return
            }
        }
        req.providerIndex++
        if (req.providerIndex < req.providers.size) {
            attemptProvider(req)
        } else {
            fallbackOrFail(req, FaroLocationError.TIMEOUT)
        }
    }

    private fun onTimeout(req: ActiveRequest) {
        if (req.finished || active !== req) return
        clearProviderRegistration(req)
        fallbackOrFail(req, FaroLocationError.TIMEOUT)
    }

    @SuppressLint("MissingPermission")
    private fun fallbackOrFail(req: ActiveRequest, error: FaroLocationError) {
        if (req.finished) return
        val lm = locationManager
        var best: Location? = null
        if (lm != null) {
            for (p in req.providers) {
                try {
                    val l = lm.getLastKnownLocation(p) ?: continue
                    if (best == null || l.time > best.time) best = l
                } catch (_: Exception) {
                }
            }
        }
        val now = System.currentTimeMillis()
        val candidate = best
        if (candidate != null && FaroLocationPolicy.isLastKnownUsable(candidate.time, now)) {
            val fix = FaroLocationPolicy.sanitizeFix(
                lat = candidate.latitude,
                lon = candidate.longitude,
                accuracyM = if (candidate.hasAccuracy()) candidate.accuracy else null,
                precise = req.precise,
                provider = candidate.provider,
                fixTimeMs = candidate.time
            )
            if (fix != null) {
                finish(req, FaroLocationOutcome.Success(fix))
                return
            }
        }
        finish(req, FaroLocationOutcome.Failure(error))
    }

    private fun clearProviderRegistration(req: ActiveRequest) {
        try {
            req.cancellationSignal?.cancel()
        } catch (_: Exception) {
        }
        req.cancellationSignal = null
        val listener = req.legacyListener
        if (listener != null) {
            try {
                locationManager?.removeUpdates(listener)
            } catch (_: Exception) {
            }
        }
        req.legacyListener = null
    }

    private fun finish(req: ActiveRequest, outcome: FaroLocationOutcome?) {
        if (req.finished) return
        req.finished = true
        mainHandler.removeCallbacks(req.timeoutRunnable)
        clearProviderRegistration(req)
        if (active === req) active = null
        if (outcome != null) {
            try {
                req.onResult(outcome)
            } catch (_: Exception) {
            }
        }
    }
}
