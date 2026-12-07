package com.unpassoallavolta.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlarmManager
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebViewAssetLoader
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity(), PurchasesUpdatedListener {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var privacyCurtain: View
    private var activePrintWebView: WebView? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCaptureUri: Uri? = null
    private var pendingCaptureFile: File? = null
    private var pageLoaded = false
    private var pendingOpenMedicineTab = false
    private var lastKnownExactAlarmsGranted: Boolean? = null

    private var appLockConfig: AppLockConfig = AppLockConfig()
    @Volatile
    private var screenshotProtectionEnabled: Boolean = AppLockPolicy.DEFAULT_SCREENSHOT_PROTECTION
    private var isSessionUnlocked: Boolean = false
    private var lockPending: Boolean = false
    private var lockOverlayReadyInJs: Boolean = false
    private var pendingAutoBiometricOnFocus: Boolean = false
    private var backgroundSinceElapsedMs: Long? = null
    private var screenTurnedOffDuringBackground: Boolean = false
    private var transientFlowActive: Boolean = false
    private var transientFlowStartedAtElapsedMs: Long? = null
    private var transientFlowHasCallback: Boolean = false
    private var screenStateReceiverRegistered: Boolean = false

    // Tema Il Faro — geolocalizzazione facoltativa (solo rilevamenti singoli in primo piano)
    private var faroLocationHelper: FaroLocationHelper? = null
    private var pendingFaroLocationReason: FaroLocationRequestReason? = null

    private val screenStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_OFF) {
                runOnUiThread {
                    handleScreenTurnedOff()
                }
            }
        }
    }

    private val confirmationsCallback: () -> Unit = {
        triggerMedicineSyncInJs()
    }

    private var billingClient: BillingClient? = null
    private var isBillingConnected = false
    private val productDetailsMap = ConcurrentHashMap<String, ProductDetails>()

    private val tipProductIds = listOf("tip_small", "tip_medium", "tip_large")

    private fun currentLang(): String = AlarmScheduler.getSavedLanguage(this)

    private fun isDeviceScreenOffOrLocked(): Boolean {
        return try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            val notInteractive = pm != null && !pm.isInteractive
            val keyguardLocked = km != null && km.isKeyguardLocked
            notInteractive || keyguardLocked
        } catch (_: Exception) {
            false
        }
    }

    private fun markTransientInternalFlow(hasCallback: Boolean) {
        transientFlowActive = true
        transientFlowStartedAtElapsedMs = SystemClock.elapsedRealtime()
        transientFlowHasCallback = hasCallback
    }

    private fun clearTransientInternalFlow() {
        transientFlowActive = false
        transientFlowStartedAtElapsedMs = null
        transientFlowHasCallback = false
    }

    private fun showPrivacyCurtain() {
        if (::privacyCurtain.isInitialized) {
            privacyCurtain.visibility = View.VISIBLE
            privacyCurtain.bringToFront()
        }
    }

    private fun hidePrivacyCurtain() {
        if (::privacyCurtain.isInitialized) {
            privacyCurtain.visibility = View.GONE
        }
    }

    private fun handleScreenTurnedOff() {
        screenTurnedOffDuringBackground = true
        clearTransientInternalFlow()
        cancelFaroLocationFixInternal()
        if (backgroundSinceElapsedMs == null) {
            backgroundSinceElapsedMs = SystemClock.elapsedRealtime()
        }
        if (AppLockPolicy.shouldLockImmediatelyOnScreenOff(appLockConfig)) {
            lockPending = true
            isSessionUnlocked = false
            lockOverlayReadyInJs = false
        }
        if (AppLockPolicy.shouldShieldOnBackground(appLockConfig, screenOffOrLocked = true, transientFlowActive = false)) {
            showPrivacyCurtain()
            if (pageLoaded && lockPending) {
                triggerAppLockInJs(autoBiometric = false, reason = AppLockReason.SCREEN_OFF.wireValue)
            }
        }
    }

    private fun cleanupTempCacheDirs() {
        try {
            listOf("exports", "private_videos").forEach { dirName ->
                val dir = File(cacheDir, dirName)
                if (dir.exists() && dir.isDirectory) {
                    dir.listFiles()?.forEach { f ->
                        try {
                            f.delete()
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        clearTransientInternalFlow()
        if (NotificationHelper.checkMorningAlarmNotificationReadiness(this).canDeliver) {
            AlarmScheduler.clearMorningAlarmBlocked(this)
        }
        pushMedicinePermissionStatusToJs()
        pushAlarmPermissionStatusToJs()
        MedicineReminderManager.rescheduleAllFuture(this)
    }

    private val faroLocationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ ->
        clearTransientInternalFlow()
        val reason = pendingFaroLocationReason
        pendingFaroLocationReason = null
        if (reason == null) return@registerForActivityResult
        if (isFaroLocationBlockedByLock()) {
            dispatchFaroLocationError(FaroLocationError.APP_LOCKED, reason)
            return@registerForActivityResult
        }
        if (hasFaroFineLocation() || hasFaroCoarseLocation()) {
            startFaroLocationFix(reason)
        } else {
            dispatchFaroLocationError(
                FaroLocationPolicy.errorAfterPermissionDenied(shouldShowFaroLocationRationale()),
                reason
            )
        }
    }

    private val ringtonePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        clearTransientInternalFlow()
        if (result.resultCode != Activity.RESULT_OK) return@registerForActivityResult
        val data = result.data ?: return@registerForActivityResult
        val pickedUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            data.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            data.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
        }
        val uriStr = pickedUri?.toString().orEmpty()
        val titleStr = resolveRingtoneTitle(uriStr)
        MedicineReminderStore.updateRingtone(this, uriStr, titleStr)
        MedicineReminderManager.refreshChannelAndReschedule(this)
        pushMedicineRingtoneToJs(uriStr, titleStr)
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        clearTransientInternalFlow()
        val callback = filePathCallback
        filePathCallback = null
        val capturedFile = pendingCaptureFile
        pendingCaptureFile = null
        if (callback == null) {
            try {
                capturedFile?.delete()
            } catch (_: Exception) {
            }
            pendingCaptureUri = null
            return@registerForActivityResult
        }

        if (result.resultCode == Activity.RESULT_OK) {
            val dataUri = result.data?.data
            val clipData = result.data?.clipData
            val uris = when {
                dataUri != null -> arrayOf(dataUri)
                clipData != null && clipData.itemCount > 0 -> Array(clipData.itemCount) { i ->
                    clipData.getItemAt(i).uri
                }
                pendingCaptureUri != null -> arrayOf(pendingCaptureUri!!)
                else -> null
            }
            callback.onReceiveValue(uris)
        } else {
            try {
                capturedFile?.delete()
            } catch (_: Exception) {
            }
            callback.onReceiveValue(null)
        }
        pendingCaptureUri = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        cleanupTempCacheDirs()
        NotificationHelper.ensureChannels(this)
        MedicineReminderManager.onConfirmationsUpdated = confirmationsCallback
        appLockConfig = AppLockPolicy.loadConfig(this)
        screenshotProtectionEnabled = AppLockPolicy.isScreenshotProtectionEnabled(this)
        isSessionUnlocked = !appLockConfig.pinConfigured
        lockPending = appLockConfig.pinConfigured
        lockOverlayReadyInJs = false

        applyScreenshotProtectionFlag(screenshotProtectionEnabled)

        try {
            val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(screenStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(screenStateReceiver, filter)
            }
            screenStateReceiverRegistered = true
        } catch (_: Exception) {
            screenStateReceiverRegistered = false
        }

        if (intent?.getBooleanExtra(AlarmReceiver.EXTRA_OPEN_MEDICINE_TAB, false) == true) {
            pendingOpenMedicineTab = true
        }

        val initialDark = AppAppearanceHelper.resolveCurrentIsDark(this)
        val initialBgColor = Color.parseColor(if (initialDark) "#171F1C" else "#E6F0EC")

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(initialBgColor)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        webView = WebView(this).apply {
            setBackgroundColor(initialBgColor)
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        privacyCurtain = View(this).apply {
            setBackgroundColor(initialBgColor)
            isClickable = true
            isFocusable = true
            visibility = if (appLockConfig.pinConfigured) View.VISIBLE else View.GONE
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }
        rootContainer.addView(webView)
        rootContainer.addView(privacyCurtain)
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(rootContainer)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            // La posizione del Tema Faro passa SOLO dal bridge nativo controllato.
            setGeolocationEnabled(false)
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                val scheme = uri.scheme?.lowercase() ?: return true
                if (scheme == "tel" || scheme == "sms" || scheme == "smsto" || scheme == "mailto") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                    }
                    return true
                }
                val isAppAsset = scheme == "https" &&
                    uri.host.equals("appassets.androidplatform.net", ignoreCase = true) &&
                    (uri.path?.startsWith("/assets/") == true)
                return !isAppAsset
            }

            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                pageLoaded = true
                AlarmScheduler.consumeAlarmLockRequired(this@MainActivity)
                if (pendingOpenMedicineTab && isSessionUnlocked && !lockPending) {
                    pendingOpenMedicineTab = false
                    triggerOpenMedicineTab()
                }
                if (!appLockConfig.pinConfigured) {
                    hidePrivacyCurtain()
                } else if (lockPending && !lockOverlayReadyInJs) {
                    // Defensive re-trigger if initPinProtection did not already signal overlay ready
                    view.postDelayed({
                        if (lockPending && !lockOverlayReadyInJs && !isFinishing && !isDestroyed) {
                            triggerAppLockInJs(autoBiometric = !isDeviceScreenOffOrLocked(), reason = AppLockReason.COLD_START.wireValue)
                        }
                    }, 400L)
                }
                pushTipPricesToJs()
                triggerMedicineSyncInJs()
                pushMedicinePermissionStatusToJs()
                pushAlarmPermissionStatusToJs()
                pushSystemNightModeToJs()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                pendingCaptureUri = null
                pendingCaptureFile = null

                val acceptTypes = fileChooserParams?.acceptTypes ?: emptyArray()
                val wantsVideo = acceptTypes.any { it.contains("video", ignoreCase = true) }
                val isCapture = fileChooserParams?.isCaptureEnabled == true

                return try {
                    if (wantsVideo && isCapture) {
                        val videoDir = File(cacheDir, "private_videos").apply { mkdirs() }
                        val videoFile = File(videoDir, "capsule_${System.currentTimeMillis()}.mp4")
                        val uri = FileProvider.getUriForFile(
                            this@MainActivity,
                            "${applicationContext.packageName}.fileprovider",
                            videoFile
                        )
                        pendingCaptureUri = uri
                        pendingCaptureFile = videoFile
                        val captureIntent = Intent(MediaStore.ACTION_VIDEO_CAPTURE).apply {
                            putExtra(MediaStore.EXTRA_OUTPUT, uri)
                            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        markTransientInternalFlow(hasCallback = true)
                        fileChooserLauncher.launch(captureIntent)
                    } else {
                        val mimeType = when {
                            wantsVideo -> "video/*"
                            acceptTypes.any { it.contains("image", ignoreCase = true) } -> "image/*"
                            else -> "*/*"
                        }
                        val pickIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = mimeType
                        }
                        val chooserTitle = NativeStrings.selectFile(currentLang())
                        markTransientInternalFlow(hasCallback = true)
                        fileChooserLauncher.launch(Intent.createChooser(pickIntent, chooserTitle))
                    }
                    true
                } catch (_: Exception) {
                    clearTransientInternalFlow()
                    this@MainActivity.filePathCallback = null
                    pendingCaptureUri = null
                    pendingCaptureFile = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (lockPending && !lockOverlayReadyInJs) {
                    return
                }
                webView.evaluateJavascript(
                    "(window.handleAndroidBackButton ? window.handleAndroidBackButton() : 'exit')"
                ) { result ->
                    val cleaned = result?.replace("\"", "")?.trim()
                    if (cleaned != "handled") {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            }
        })

        AppAppearanceHelper.applySystemBars(this, initialBgColor, initialDark)
        setupBillingClient()
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        pushSystemNightModeToJs()
    }

    override fun onPause() {
        super.onPause()
        if (isDeviceScreenOffOrLocked()) {
            handleScreenTurnedOff()
        }
    }

    override fun onStop() {
        super.onStop()
        // Nessun rilevamento di posizione prosegue fuori dal primo piano
        cancelFaroLocationFixInternal()
        val screenOffOrLocked = isDeviceScreenOffOrLocked()
        if (screenOffOrLocked) {
            screenTurnedOffDuringBackground = true
            clearTransientInternalFlow()
        }
        if (backgroundSinceElapsedMs == null) {
            backgroundSinceElapsedMs = SystemClock.elapsedRealtime()
        }
        if (screenOffOrLocked && AppLockPolicy.shouldLockImmediatelyOnScreenOff(appLockConfig)) {
            lockPending = true
            isSessionUnlocked = false
            lockOverlayReadyInJs = false
        }
        if (AppLockPolicy.shouldShieldOnBackground(appLockConfig, screenOffOrLocked, transientFlowActive)) {
            showPrivacyCurtain()
            if (pageLoaded && appLockConfig.pinConfigured && (lockPending || (appLockConfig.timeoutSeconds <= 0L && !transientFlowActive))) {
                lockPending = true
                isSessionUnlocked = false
                lockOverlayReadyInJs = false
                val reason = if (screenOffOrLocked) AppLockReason.SCREEN_OFF.wireValue else AppLockReason.IMMEDIATE_RETURN.wireValue
                triggerAppLockInJs(autoBiometric = false, reason = reason)
            }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) {
            if (isDeviceScreenOffOrLocked()) {
                handleScreenTurnedOff()
            }
            return
        }
        screenshotProtectionEnabled = AppLockPolicy.isScreenshotProtectionEnabled(this)
        applyScreenshotProtectionFlag(screenshotProtectionEnabled)
        if (pendingAutoBiometricOnFocus && lockPending && pageLoaded && !isDeviceScreenOffOrLocked()) {
            pendingAutoBiometricOnFocus = false
            triggerAppLockInJs(autoBiometric = true, reason = "focus_after_keyguard")
        }
    }

    override fun onResume() {
        super.onResume()
        screenshotProtectionEnabled = AppLockPolicy.isScreenshotProtectionEnabled(this)
        applyScreenshotProtectionFlag(screenshotProtectionEnabled)
        val exactNow = isExactAlarmPermissionGranted()
        if (lastKnownExactAlarmsGranted == false && exactNow) {
            MedDebugLog.d(this, "ON_RESUME_EXACT_PERM_GAINED rescheduling all")
            AlarmScheduler.rescheduleAllFromPrefs(this, isBoot = false)
        }
        lastKnownExactAlarmsGranted = exactNow

        if (NotificationHelper.checkMorningAlarmNotificationReadiness(this).canDeliver) {
            AlarmScheduler.clearMorningAlarmBlocked(this)
        }

        if (isBillingConnected) {
            queryExistingPurchasesAndConsume()
        } else {
            setupBillingClient()
        }

        val alarmReq = AlarmScheduler.consumeAlarmLockRequired(this)
        val decision = AppLockPolicy.evaluateResumeLock(
            config = appLockConfig,
            sessionUnlocked = isSessionUnlocked,
            lockPending = lockPending,
            alarmLockRequired = alarmReq,
            backgroundSinceElapsedMs = backgroundSinceElapsedMs,
            nowElapsedMs = SystemClock.elapsedRealtime(),
            screenTurnedOffDuringBackground = screenTurnedOffDuringBackground,
            transientFlowActive = transientFlowActive,
            transientFlowStartedAtElapsedMs = transientFlowStartedAtElapsedMs,
            transientFlowHasCallback = transientFlowHasCallback
        )

        backgroundSinceElapsedMs = null
        screenTurnedOffDuringBackground = false
        if (!transientFlowHasCallback || decision.shouldLock) {
            clearTransientInternalFlow()
        } else {
            // Defensively clear callback transient flag after resume frame settles
            webView.post {
                if (!isFinishing && !isDestroyed) {
                    clearTransientInternalFlow()
                }
            }
        }

        if (decision.shouldLock) {
            lockPending = true
            isSessionUnlocked = false
            if (!lockOverlayReadyInJs) {
                showPrivacyCurtain()
            }
            if (pageLoaded) {
                val keyguardStillLocked = isDeviceScreenOffOrLocked()
                if (keyguardStillLocked) {
                    pendingAutoBiometricOnFocus = true
                    triggerAppLockInJs(autoBiometric = false, reason = decision.reason.wireValue)
                } else {
                    pendingAutoBiometricOnFocus = false
                    triggerAppLockInJs(autoBiometric = true, reason = decision.reason.wireValue)
                }
            }
        } else {
            hidePrivacyCurtain()
            if (pageLoaded && pendingOpenMedicineTab && isSessionUnlocked) {
                pendingOpenMedicineTab = false
                triggerOpenMedicineTab()
            }
        }

        if (pageLoaded) {
            triggerMedicineSyncInJs()
            pushMedicinePermissionStatusToJs()
            pushAlarmPermissionStatusToJs()
            pushSystemNightModeToJs()
            if (!decision.shouldLock && !isFaroLocationBlockedByLock()) {
                // Tema Faro: eventuale verifica 24h SOLO in primo piano e ad app sbloccata
                pushAppForegroundToJs()
            }
        }
    }

    private fun isExactAlarmPermissionGranted(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.canScheduleExactAlarms()
        } else {
            true
        }
    }

    override fun onDestroy() {
        cancelFaroLocationFixInternal(notifyJs = false)
        pendingFaroLocationReason = null
        super.onDestroy()
        if (screenStateReceiverRegistered) {
            try {
                unregisterReceiver(screenStateReceiver)
            } catch (_: Exception) {
            }
            screenStateReceiverRegistered = false
        }
        if (MedicineReminderManager.onConfirmationsUpdated === confirmationsCallback) {
            MedicineReminderManager.onConfirmationsUpdated = null
        }
        try {
            billingClient?.endConnection()
        } catch (_: Exception) {
        }
        billingClient = null
        isBillingConnected = false
        try {
            activePrintWebView?.destroy()
        } catch (_: Exception) {
        }
        activePrintWebView = null
    }

    private fun setupBillingClient() {
        if (billingClient != null && isBillingConnected) {
            queryTipProducts()
            return
        }
        try {
            billingClient?.endConnection()
        } catch (_: Exception) {
        }
        val pendingParams = PendingPurchasesParams.newBuilder()
            .enableOneTimeProducts()
            .build()
        val client = BillingClient.newBuilder(this)
            .setListener(this)
            .enablePendingPurchases(pendingParams)
            .build()
        billingClient = client

        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(billingResult: BillingResult) {
                if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                    isBillingConnected = true
                    queryTipProducts()
                    queryExistingPurchasesAndConsume()
                } else {
                    isBillingConnected = false
                }
            }

            override fun onBillingServiceDisconnected() {
                isBillingConnected = false
            }
        })
    }

    private fun queryTipProducts() {
        val client = billingClient ?: return
        if (!isBillingConnected) return

        val productList = tipProductIds.map { id ->
            QueryProductDetailsParams.Product.newBuilder()
                .setProductId(id)
                .setProductType(BillingClient.ProductType.INAPP)
                .build()
        }

        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(productList)
            .build()

        client.queryProductDetailsAsync(params) { billingResult, queryProductDetailsResult ->
            if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                productDetailsMap.clear()
                queryProductDetailsResult.productDetailsList.forEach { details ->
                    productDetailsMap[details.productId] = details
                }
                pushTipPricesToJs()
            }
        }
    }

    private fun pushTipPricesToJs() {
        val pricesObj = JSONObject()
        tipProductIds.forEach { id ->
            val formatted = productDetailsMap[id]?.oneTimePurchaseOfferDetails?.formattedPrice
            if (!formatted.isNullOrBlank()) {
                pricesObj.put(id, formatted)
            }
        }
        val arg = JSONObject.quote(pricesObj.toString())
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeTipPricesLoaded && window.onNativeTipPricesLoaded($arg);",
                    null
                )
            }
        }
    }

    private fun queryExistingPurchasesAndConsume() {
        val client = billingClient ?: return
        if (!isBillingConnected) return

        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()

        client.queryPurchasesAsync(params) { billingResult, purchases ->
            if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                purchases.forEach { purchase ->
                    handleTipPurchase(purchase, notifyJs = false)
                }
            }
        }
    }

    override fun onPurchasesUpdated(billingResult: BillingResult, purchases: MutableList<Purchase>?) {
        val lang = currentLang()
        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                if (!purchases.isNullOrEmpty()) {
                    purchases.forEach { purchase ->
                        handleTipPurchase(purchase, notifyJs = true)
                    }
                } else {
                    notifyTipResultToJs(
                        false,
                        NativeStrings.billingNoPurchase(lang)
                    )
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                notifyTipResultToJs(
                    false,
                    NativeStrings.billingCanceled(lang)
                )
            }
            else -> {
                notifyTipResultToJs(
                    false,
                    NativeStrings.billingUnableNow(lang)
                )
            }
        }
    }

    private fun handleTipPurchase(purchase: Purchase, notifyJs: Boolean) {
        val client = billingClient ?: return
        val lang = currentLang()
        val thankYou = NativeStrings.billingThankYou(lang)
        val errorMsg = NativeStrings.billingFinalizeError(lang)

        if (purchase.purchaseState == Purchase.PurchaseState.PURCHASED) {
            val consumeParams = ConsumeParams.newBuilder()
                .setPurchaseToken(purchase.purchaseToken)
                .build()
            client.consumeAsync(consumeParams) { consumeResult, _ ->
                if (consumeResult.responseCode == BillingClient.BillingResponseCode.OK) {
                    if (notifyJs) {
                        notifyTipResultToJs(true, thankYou)
                    }
                } else if (!purchase.isAcknowledged) {
                    val ackParams = AcknowledgePurchaseParams.newBuilder()
                        .setPurchaseToken(purchase.purchaseToken)
                        .build()
                    client.acknowledgePurchase(ackParams) { ackResult ->
                        if (notifyJs) {
                            if (ackResult.responseCode == BillingClient.BillingResponseCode.OK) {
                                notifyTipResultToJs(true, thankYou)
                            } else {
                                notifyTipResultToJs(false, errorMsg)
                            }
                        }
                    }
                } else if (notifyJs) {
                    notifyTipResultToJs(false, errorMsg)
                }
            }
        } else if (purchase.purchaseState == Purchase.PurchaseState.PENDING && notifyJs) {
            notifyTipResultToJs(
                false,
                NativeStrings.billingPending(lang)
            )
        }
    }

    private fun notifyTipResultToJs(success: Boolean, message: String) {
        val sFlag = if (success) "true" else "false"
        val qMsg = JSONObject.quote(message)
        runOnUiThread {
            webView.evaluateJavascript(
                "window.onNativeTipPurchaseResult && window.onNativeTipPurchaseResult($sFlag, $qMsg);",
                null
            )
        }
    }

    private fun launchTipPurchaseInternal(productId: String) {
        val lang = currentLang()
        if (!tipProductIds.contains(productId)) {
            notifyTipResultToJs(false, NativeStrings.billingInvalidProduct(lang))
            return
        }
        val client = billingClient
        val details = productDetailsMap[productId]
        if (client == null || !isBillingConnected) {
            setupBillingClient()
            notifyTipResultToJs(
                false,
                NativeStrings.billingUnavailable(lang)
            )
            return
        }
        if (details == null) {
            queryTipProducts()
            notifyTipResultToJs(
                false,
                NativeStrings.billingItemNotReady(lang)
            )
            return
        }

        val productDetailsParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(details)
            .build()

        val billingFlowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productDetailsParams))
            .build()

        markTransientInternalFlow(hasCallback = false)
        val result = client.launchBillingFlow(this, billingFlowParams)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            clearTransientInternalFlow()
            notifyTipResultToJs(
                false,
                NativeStrings.billingLaunchError(lang)
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        screenshotProtectionEnabled = AppLockPolicy.isScreenshotProtectionEnabled(this)
        applyScreenshotProtectionFlag(screenshotProtectionEnabled)
        if (intent.getBooleanExtra(AlarmReceiver.EXTRA_OPEN_MEDICINE_TAB, false)) {
            // Defer tab switch until onResume verifies auto-lock (or until notifyAppUnlocked after auth)
            pendingOpenMedicineTab = true
        }
        if (pageLoaded) {
            triggerMedicineSyncInJs()
        }
    }

    private fun applyScreenshotProtectionFlag(enabled: Boolean = screenshotProtectionEnabled) {
        try {
            if (AppLockPolicy.shouldApplyScreenshotProtection(enabled)) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        } catch (_: Exception) {
        }
    }

    private fun triggerOpenMedicineTab() {
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript("window.onNativeOpenMedicineTab && window.onNativeOpenMedicineTab();", null)
            }
        }
    }

    private fun triggerMedicineSyncInJs() {
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.syncNativeMedicineConfirmations && window.syncNativeMedicineConfirmations();",
                    null
                )
            }
        }
    }

    private fun pushMedicinePermissionStatusToJs() {
        val statusJson = MedicineReminderManager.getPermissionStatus(this).toString()
        val arg = JSONObject.quote(statusJson)
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeMedicinePermissionChanged && window.onNativeMedicinePermissionChanged($arg);",
                    null
                )
            }
        }
    }

    private fun pushMedicineRingtoneToJs(uriStr: String, titleStr: String) {
        val qUri = JSONObject.quote(uriStr)
        val qTitle = JSONObject.quote(titleStr)
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeMedicineRingtonePicked && window.onNativeMedicineRingtonePicked($qUri, $qTitle);",
                    null
                )
            }
        }
    }

    private fun resolveRingtoneTitle(uriStr: String): String {
        val lang = currentLang()
        if (uriStr.isBlank()) {
            return try {
                val defUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                val title = if (defUri != null) RingtoneManager.getRingtone(this, defUri)?.getTitle(this) else null
                if (!title.isNullOrBlank()) {
                    NativeStrings.ringtoneDefaultNamed(lang, title)
                } else {
                    NativeStrings.ringtoneSystemDefault(lang)
                }
            } catch (_: Exception) {
                NativeStrings.ringtoneSystemDefault(lang)
            }
        }
        return try {
            val uri = Uri.parse(uriStr)
            RingtoneManager.getRingtone(this, uri)?.getTitle(this)?.takeIf { it.isNotBlank() }
                ?: NativeStrings.ringtoneCustom(lang)
        } catch (_: Exception) {
            NativeStrings.ringtoneCustom(lang)
        }
    }

    private fun launchMedicineRingtonePicker(currentUriStr: String) {
        try {
            val lang = currentLang()
            val existingUri = if (currentUriStr.isNotBlank()) {
                Uri.parse(currentUriStr)
            } else {
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            }
            val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
                putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_NOTIFICATION)
                putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
                putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false)
                putExtra(
                    RingtoneManager.EXTRA_RINGTONE_TITLE,
                    NativeStrings.ringtonePickerTitle(lang)
                )
                putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, existingUri)
            }
            markTransientInternalFlow(hasCallback = true)
            ringtonePickerLauncher.launch(intent)
        } catch (_: Exception) {
            clearTransientInternalFlow()
        }
    }

    private fun resolveCurrentNotificationPermissionAction(
        readiness: MorningAlarmNotificationReadiness = NotificationHelper.checkMorningAlarmNotificationReadiness(this),
        includeAlarmChannel: Boolean = true
    ): NotificationPermissionAction {
        val hasRequestedBefore = AlarmScheduler.hasRequestedNotificationPermission(this)
        val shouldShowRationale = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ActivityCompat.shouldShowRequestPermissionRationale(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            )
        } else {
            false
        }
        return MorningAlarmPolicy.resolveNotificationPermissionAction(
            sdkInt = Build.VERSION.SDK_INT,
            postNotificationsGranted = readiness.postNotificationsGranted,
            appNotificationsEnabled = readiness.appNotificationsEnabled,
            alarmChannelEnabled = if (includeAlarmChannel) readiness.alarmChannelEnabled else true,
            hasRequestedBefore = hasRequestedBefore,
            shouldShowRationale = shouldShowRationale
        )
    }

    private fun openAppNotificationSettings(channelId: String? = null) {
        if (!channelId.isNullOrBlank() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val chIntent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
                }
                markTransientInternalFlow(hasCallback = false)
                startActivity(chIntent)
                return
            } catch (_: Exception) {
                clearTransientInternalFlow()
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val appNotifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                }
                markTransientInternalFlow(hasCallback = false)
                startActivity(appNotifIntent)
                return
            } catch (_: Exception) {
                clearTransientInternalFlow()
            }
        }
        try {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            markTransientInternalFlow(hasCallback = false)
            startActivity(fallback)
        } catch (_: Exception) {
            clearTransientInternalFlow()
        }
    }

    private fun requestNotificationPermissionInternal(
        allowSettingsRedirect: Boolean = false,
        includeAlarmChannel: Boolean = true
    ): NotificationPermissionAction {
        val readiness = NotificationHelper.checkMorningAlarmNotificationReadiness(this)
        val action = resolveCurrentNotificationPermissionAction(readiness, includeAlarmChannel)
        when (action) {
            NotificationPermissionAction.REQUEST_SYSTEM_PROMPT -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    AlarmScheduler.markNotificationPermissionRequested(this)
                    markTransientInternalFlow(hasCallback = true)
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            }
            NotificationPermissionAction.OPEN_APP_NOTIFICATION_SETTINGS -> {
                if (allowSettingsRedirect) {
                    openAppNotificationSettings(null)
                }
            }
            NotificationPermissionAction.OPEN_ALARM_CHANNEL_SETTINGS -> {
                if (allowSettingsRedirect) {
                    openAppNotificationSettings(NotificationHelper.CHANNEL_ALARM)
                }
            }
            NotificationPermissionAction.ALREADY_GRANTED -> {
                if (readiness.canDeliver) {
                    AlarmScheduler.clearMorningAlarmBlocked(this)
                }
            }
        }
        pushAlarmPermissionStatusToJs()
        pushMedicinePermissionStatusToJs()
        return action
    }

    private fun ensureExactAlarmPermissionHint() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
            if (!am.canScheduleExactAlarms()) {
                try {
                    val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                        data = Uri.parse("package:$packageName")
                    }
                    markTransientInternalFlow(hasCallback = false)
                    startActivity(intent)
                } catch (_: Exception) {
                    clearTransientInternalFlow()
                }
            }
        }
    }

    // =========================================================================
    // Tema Il Faro — geolocalizzazione facoltativa (rilevamenti singoli in primo piano)
    // Le coordinate NON vengono mai salvate lato nativo: sono consegnate alla WebView, che le
    // conserva solo in locale (faro_gps_snapshot_v1) e le esclude sempre dal backup.
    // =========================================================================
    private val faroNativePrefs by lazy {
        applicationContext.getSharedPreferences("un_passo_native_prefs", Context.MODE_PRIVATE)
    }

    private fun hasFaroFineLocation(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun hasFaroCoarseLocation(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun shouldShowFaroLocationRationale(): Boolean {
        return try {
            ActivityCompat.shouldShowRequestPermissionRationale(this, Manifest.permission.ACCESS_COARSE_LOCATION) ||
                ActivityCompat.shouldShowRequestPermissionRationale(this, Manifest.permission.ACCESS_FINE_LOCATION)
        } catch (_: Exception) {
            false
        }
    }

    private fun hasRequestedFaroLocationBefore(): Boolean =
        faroNativePrefs.getBoolean("faro_location_perm_requested_v1", false)

    private fun markFaroLocationRequested() {
        faroNativePrefs.edit().putBoolean("faro_location_perm_requested_v1", true).apply()
    }

    private fun resolveFaroLocationPermissionState(): FaroLocationPermissionState {
        return FaroLocationPolicy.resolvePermissionState(
            fineGranted = hasFaroFineLocation(),
            coarseGranted = hasFaroCoarseLocation(),
            hasRequestedBefore = hasRequestedFaroLocationBefore(),
            shouldShowRationale = shouldShowFaroLocationRationale()
        )
    }

    /** SEC-A10: nessuna richiesta, prompt o consegna di coordinate mentre l'app è bloccata. */
    private fun isFaroLocationBlockedByLock(): Boolean {
        return appLockConfig.pinConfigured && (lockPending || !isSessionUnlocked)
    }

    private fun isActivityInForeground(): Boolean {
        return lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) && !isFinishing && !isDestroyed
    }

    private fun obtainFaroLocationHelper(): FaroLocationHelper {
        val existing = faroLocationHelper
        if (existing != null) return existing
        val created = FaroLocationHelper(this)
        faroLocationHelper = created
        return created
    }

    private fun buildFaroLocationStateJson(): JSONObject {
        val state = resolveFaroLocationPermissionState()
        return JSONObject().apply {
            put("permission", state.wireValue)
            put("locationEnabled", faroLocationHelper?.isLocationEnabled() ?: FaroLocationHelper(this@MainActivity).isLocationEnabled())
            put("inFlight", faroLocationHelper?.isInFlight == true || pendingFaroLocationReason != null)
            put("sdkInt", Build.VERSION.SDK_INT)
        }
    }

    private fun handleFaroLocationRequest(reasonRaw: String, lastFixMs: Long, allowPrompt: Boolean) {
        val reason = FaroLocationRequestReason.fromWire(reasonRaw)
        val decision = FaroLocationPolicy.decideRequest(
            reason = reason,
            appLocked = isFaroLocationBlockedByLock(),
            inForeground = isActivityInForeground(),
            requestInFlight = (faroLocationHelper?.isInFlight == true) || pendingFaroLocationReason != null,
            permissionState = resolveFaroLocationPermissionState(),
            allowPrompt = allowPrompt,
            lastFixMs = lastFixMs,
            nowMs = System.currentTimeMillis()
        )
        val safeReason = reason ?: FaroLocationRequestReason.MANUAL
        when (decision.action) {
            FaroLocationAction.START_FIX -> startFaroLocationFix(safeReason)
            FaroLocationAction.REQUEST_PERMISSION -> {
                try {
                    pendingFaroLocationReason = safeReason
                    markFaroLocationRequested()
                    markTransientInternalFlow(hasCallback = true)
                    faroLocationPermissionLauncher.launch(FaroLocationPolicy.REQUESTED_PERMISSIONS.toTypedArray())
                } catch (_: Exception) {
                    pendingFaroLocationReason = null
                    clearTransientInternalFlow()
                    dispatchFaroLocationError(FaroLocationError.ERROR, safeReason)
                }
            }
            FaroLocationAction.REJECT -> dispatchFaroLocationError(decision.error ?: FaroLocationError.ERROR, safeReason)
        }
    }

    private fun startFaroLocationFix(reason: FaroLocationRequestReason) {
        if (isFaroLocationBlockedByLock()) {
            dispatchFaroLocationError(FaroLocationError.APP_LOCKED, reason)
            return
        }
        if (!isActivityInForeground()) {
            dispatchFaroLocationError(FaroLocationError.NOT_FOREGROUND, reason)
            return
        }
        obtainFaroLocationHelper().start(hasFaroFineLocation(), hasFaroCoarseLocation()) { outcome ->
            when (outcome) {
                is FaroLocationOutcome.Success -> {
                    // Ricontrollo finale: se nel frattempo l'app si è bloccata, le coordinate vengono scartate
                    if (isFaroLocationBlockedByLock()) {
                        dispatchFaroLocationError(FaroLocationError.APP_LOCKED, reason)
                    } else {
                        dispatchFaroLocationSuccess(outcome.fix, reason)
                    }
                }
                is FaroLocationOutcome.Failure -> dispatchFaroLocationError(outcome.error, reason)
            }
        }
    }

    private fun cancelFaroLocationFixInternal(notifyJs: Boolean = true) {
        val helper = faroLocationHelper ?: return
        if (!helper.isInFlight) return
        helper.cancel(notify = notifyJs)
    }

    private fun dispatchFaroLocationSuccess(fix: FaroSanitizedFix, reason: FaroLocationRequestReason) {
        val payload = JSONObject().apply {
            put("ok", true)
            put("reason", reason.wireValue)
            put("lat", fix.lat)
            put("lon", fix.lon)
            if (fix.accuracyM != null) put("accuracyM", fix.accuracyM)
            put("precision", fix.precision)
            put("provider", fix.provider)
            put("fixTimeMs", fix.fixTimeMs)
            put("receivedAtMs", System.currentTimeMillis())
            put("permission", resolveFaroLocationPermissionState().wireValue)
        }
        deliverFaroLocationPayload(payload)
    }

    private fun dispatchFaroLocationError(error: FaroLocationError, reason: FaroLocationRequestReason) {
        val payload = JSONObject().apply {
            put("ok", false)
            put("reason", reason.wireValue)
            put("error", error.wireValue)
            put("permission", resolveFaroLocationPermissionState().wireValue)
            put("locationEnabled", faroLocationHelper?.isLocationEnabled() ?: false)
        }
        deliverFaroLocationPayload(payload)
    }

    private fun deliverFaroLocationPayload(payload: JSONObject) {
        val arg = JSONObject.quote(payload.toString())
        runOnUiThread {
            if (pageLoaded && !isFinishing && !isDestroyed) {
                webView.evaluateJavascript(
                    "window.onNativeFaroLocationResult && window.onNativeFaroLocationResult($arg);",
                    null
                )
            }
        }
    }

    private fun pushAppForegroundToJs() {
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeAppForeground && window.onNativeAppForeground();",
                    null
                )
            }
        }
    }

    private fun openFaroLocationSourceSettings() {
        try {
            markTransientInternalFlow(hasCallback = false)
            startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
        } catch (_: Exception) {
            clearTransientInternalFlow()
        }
    }

    private fun openFaroAppDetailsSettings() {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            markTransientInternalFlow(hasCallback = false)
            startActivity(intent)
        } catch (_: Exception) {
            clearTransientInternalFlow()
        }
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getFaroLocationState(): String = buildFaroLocationStateJson().toString()

        /** reason: "manual" (prompt consentito) oppure "auto_24h" (mai prompt). */
        @JavascriptInterface
        fun requestFaroLocation(reason: String, lastFixMs: Double) {
            val last = if (lastFixMs.isFinite()) lastFixMs.toLong() else 0L
            runOnUiThread {
                handleFaroLocationRequest(reason, last, allowPrompt = true)
            }
        }

        @JavascriptInterface
        fun cancelFaroLocation() {
            runOnUiThread {
                pendingFaroLocationReason = null
                cancelFaroLocationFixInternal(notifyJs = false)
            }
        }

        @JavascriptInterface
        fun openFaroLocationSettings() {
            runOnUiThread { openFaroLocationSourceSettings() }
        }

        @JavascriptInterface
        fun openFaroAppSettings() {
            runOnUiThread { openFaroAppDetailsSettings() }
        }

        @JavascriptInterface
        fun syncAutoLockConfig(pinConfigured: Boolean, timeoutSeconds: Int, lockOnScreenOff: Boolean) {
            val cleanTimeout = AppLockPolicy.sanitizeTimeoutSeconds(timeoutSeconds.toLong())
            AppLockPolicy.saveConfig(this@MainActivity, pinConfigured, cleanTimeout, lockOnScreenOff)
            runOnUiThread {
                appLockConfig = AppLockConfig(
                    pinConfigured = pinConfigured,
                    timeoutSeconds = cleanTimeout,
                    lockOnScreenOff = lockOnScreenOff
                )
                try {
                    if (!pinConfigured) {
                        lockPending = false
                        isSessionUnlocked = true
                        lockOverlayReadyInJs = false
                        pendingAutoBiometricOnFocus = false
                        hidePrivacyCurtain()
                    }
                    applyScreenshotProtectionFlag(screenshotProtectionEnabled)
                } catch (_: Exception) {
                }
            }
        }

        @JavascriptInterface
        fun notifyLockOverlayReady() {
            runOnUiThread {
                lockPending = true
                isSessionUnlocked = false
                lockOverlayReadyInJs = true
                hidePrivacyCurtain()
            }
        }

        @JavascriptInterface
        fun notifyAppLocked() {
            runOnUiThread {
                lockPending = true
                isSessionUnlocked = false
                lockOverlayReadyInJs = true
                hidePrivacyCurtain()
            }
        }

        @JavascriptInterface
        fun notifyAppUnlocked() {
            runOnUiThread {
                lockPending = false
                isSessionUnlocked = true
                lockOverlayReadyInJs = false
                pendingAutoBiometricOnFocus = false
                backgroundSinceElapsedMs = null
                screenTurnedOffDuringBackground = false
                hidePrivacyCurtain()
                if (pendingOpenMedicineTab && pageLoaded) {
                    pendingOpenMedicineTab = false
                    triggerOpenMedicineTab()
                }
            }
        }

        @JavascriptInterface
        fun setPrivacyScreenSecure(enabled: Boolean) {
            AppLockPolicy.savePinConfigured(this@MainActivity, enabled)
            runOnUiThread {
                appLockConfig = appLockConfig.copy(pinConfigured = enabled)
                applyScreenshotProtectionFlag(screenshotProtectionEnabled)
            }
        }

        @JavascriptInterface
        fun isScreenshotProtectionEnabled(): Boolean {
            return AppLockPolicy.isScreenshotProtectionEnabled(this@MainActivity)
        }

        @JavascriptInterface
        fun setScreenshotProtectionEnabled(enabled: Boolean) {
            AppLockPolicy.saveScreenshotProtectionEnabled(this@MainActivity, enabled)
            runOnUiThread {
                screenshotProtectionEnabled = enabled
                applyScreenshotProtectionFlag(enabled)
            }
        }

        @JavascriptInterface
        fun launchTipPurchase(productId: String) {
            runOnUiThread {
                launchTipPurchaseInternal(productId)
            }
        }

        @JavascriptInterface
        fun isBiometricAvailable(): Boolean {
            val bm = BiometricManager.from(this@MainActivity)
            val status = bm.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    BiometricManager.Authenticators.BIOMETRIC_WEAK
            )
            return status == BiometricManager.BIOMETRIC_SUCCESS
        }

        @JavascriptInterface
        fun authenticateBiometric(purpose: String) {
            runOnUiThread {
                val lang = currentLang()
                val executor = ContextCompat.getMainExecutor(this@MainActivity)
                val callback = object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        super.onAuthenticationSucceeded(result)
                        clearTransientInternalFlow()
                        val p = JSONObject.quote(purpose)
                        webView.evaluateJavascript(
                            "window.onNativeBiometricResult && window.onNativeBiometricResult(true, $p, '');",
                            null
                        )
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        super.onAuthenticationError(errorCode, errString)
                        clearTransientInternalFlow()
                        val p = JSONObject.quote(purpose)
                        val m = JSONObject.quote(errString.toString())
                        webView.evaluateJavascript(
                            "window.onNativeBiometricResult && window.onNativeBiometricResult(false, $p, $m);",
                            null
                        )
                    }

                    override fun onAuthenticationFailed() {
                        super.onAuthenticationFailed()
                    }
                }

                val prompt = BiometricPrompt(this@MainActivity, executor, callback)
                val isEnroll = purpose == "enroll"
                val title = NativeStrings.biometricTitle(lang, isEnroll)
                val subtitle = NativeStrings.biometricSubtitle(lang, isEnroll)

                val promptInfo = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText(NativeStrings.biometricUsePin(lang))
                    .setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_STRONG or
                            BiometricManager.Authenticators.BIOMETRIC_WEAK
                    )
                    .build()

                markTransientInternalFlow(hasCallback = true)
                prompt.authenticate(promptInfo)
            }
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            runOnUiThread {
                requestNotificationPermissionInternal(allowSettingsRedirect = false)
            }
        }

        @JavascriptInterface
        fun requestMorningAlarmNotificationPermission() {
            runOnUiThread {
                requestNotificationPermissionInternal(
                    allowSettingsRedirect = true,
                    includeAlarmChannel = true
                )
            }
        }

        @JavascriptInterface
        fun openNotificationSettings() {
            runOnUiThread {
                openAppNotificationSettings(null)
            }
        }

        @JavascriptInterface
        fun scheduleAlarm(hour: Int, minute: Int, userName: String) {
            runOnUiThread {
                val action = requestNotificationPermissionInternal(allowSettingsRedirect = false)
                if (action == NotificationPermissionAction.ALREADY_GRANTED) {
                    ensureExactAlarmPermissionHint()
                }
                AlarmScheduler.saveAndScheduleMorningAlarm(this@MainActivity, hour, minute, userName)
                pushAlarmPermissionStatusToJs()
            }
        }

        @JavascriptInterface
        fun syncAlarmSchedule(hour: Int, minute: Int, userName: String) {
            runOnUiThread {
                AlarmScheduler.saveAndScheduleMorningAlarm(this@MainActivity, hour, minute, userName)
                pushAlarmPermissionStatusToJs()
            }
        }

        @JavascriptInterface
        fun cancelAlarm() {
            runOnUiThread {
                AlarmScheduler.cancelMorningAlarm(this@MainActivity)
                pushAlarmPermissionStatusToJs()
            }
        }

        @JavascriptInterface
        fun stopAlarmSound() {
            runOnUiThread {
                MorningAlarmPolicy.executeMorningAlarmStop(
                    onStopAudio = { AlarmSoundPlayer.stop() },
                    onReleaseWakeLock = { AlarmWakeLock.release() },
                    onCancelNotification = { NotificationHelper.cancelMorningAlarmNotification(this@MainActivity) },
                    onFinishActivity = { MorningAlarmActivity.finishIfRunning() }
                )
            }
        }

        @JavascriptInterface
        fun setMoodNotifications(enabled: Boolean) {
            runOnUiThread {
                if (enabled) {
                    requestNotificationPermissionInternal()
                }
                AlarmScheduler.saveAndScheduleMoodReminders(this@MainActivity, enabled)
            }
        }

        @JavascriptInterface
        fun setMoodNotificationsWithTimes(enabled: Boolean, timesJson: String) {
            runOnUiThread {
                if (enabled) {
                    requestNotificationPermissionInternal()
                }
                AlarmScheduler.saveAndScheduleMoodReminders(this@MainActivity, enabled, timesJson)
            }
        }

        @JavascriptInterface
        fun shareText(text: String) {
            runOnUiThread {
                try {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, text)
                    }
                    val title = NativeStrings.shareTitle(currentLang())
                    markTransientInternalFlow(hasCallback = false)
                    startActivity(Intent.createChooser(shareIntent, title))
                } catch (_: Exception) {
                    clearTransientInternalFlow()
                }
            }
        }

        @JavascriptInterface
        fun exportFile(filename: String, content: String, mimeType: String): Boolean {
            return try {
                val baseName = File(filename).name.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                    .trimStart('.')
                    .ifBlank { "export.txt" }
                val uniqueName = "${System.currentTimeMillis()}_$baseName"
                val exportDir = File(cacheDir, "exports").apply { mkdirs() }
                val outFile = File(exportDir, uniqueName)
                if (!outFile.canonicalPath.startsWith(exportDir.canonicalPath + File.separator)) {
                    return false
                }
                outFile.writeText(content, Charsets.UTF_8)

                val uri = FileProvider.getUriForFile(
                    this@MainActivity,
                    "${applicationContext.packageName}.fileprovider",
                    outFile
                )
                val chooserPrefix = NativeStrings.saveOrShare(currentLang())
                runOnUiThread {
                    try {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType.substringBefore(";").ifBlank { "*/*" }
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        markTransientInternalFlow(hasCallback = false)
                        startActivity(Intent.createChooser(intent, "$chooserPrefix $baseName"))
                    } catch (_: Exception) {
                        clearTransientInternalFlow()
                    }
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun printHtml(html: String, jobName: String): Boolean {
            val safeTitle = jobName.replace(Regex("[\\r\\n]+"), " ").trim().ifBlank { "Un Passo Alla Volta" }
            return try {
                runOnUiThread {
                    try {
                        val printWebView = WebView(this@MainActivity)
                        activePrintWebView = printWebView
                        printWebView.settings.apply {
                            javaScriptEnabled = false
                            allowFileAccess = false
                            allowContentAccess = false
                        }
                        printWebView.webViewClient = object : WebViewClient() {
                            override fun onPageFinished(view: WebView, url: String) {
                                try {
                                    val pm = getSystemService(Context.PRINT_SERVICE) as? PrintManager
                                    if (pm != null) {
                                        markTransientInternalFlow(hasCallback = false)
                                        val adapter = view.createPrintDocumentAdapter(safeTitle)
                                        pm.print(safeTitle, adapter, PrintAttributes.Builder().build())
                                    }
                                } catch (_: Exception) {
                                    clearTransientInternalFlow()
                                }
                            }
                        }
                        printWebView.loadDataWithBaseURL(
                            "https://appassets.androidplatform.net/assets/",
                            html,
                            "text/html",
                            "UTF-8",
                            null
                        )
                    } catch (_: Exception) {
                    }
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun syncMedicineSchedule(configJson: String, todayStatesJson: String) {
            MedDebugLog.d(
                this@MainActivity,
                "BRIDGE_RX syncMedicineSchedule configLen=${configJson.length} statesLen=${todayStatesJson.length}"
            )
            runOnUiThread {
                try {
                    MedDebugLog.d(this@MainActivity, "BRIDGE_UI_EXEC syncConfigAndReschedule start")
                    MedicineReminderManager.syncConfigAndReschedule(
                        this@MainActivity,
                        configJson,
                        todayStatesJson
                    )
                    pushMedicinePermissionStatusToJs()
                    MedDebugLog.d(this@MainActivity, "BRIDGE_UI_EXEC syncConfigAndReschedule done")
                } catch (t: Throwable) {
                    MedDebugLog.e(this@MainActivity, "BRIDGE_UI_ERROR syncMedicineSchedule", t)
                }
            }
        }

        @JavascriptInterface
        fun syncMedicineTherapiesV2(therapiesJson: String, todayStatesJson: String) {
            MedDebugLog.d(
                this@MainActivity,
                "BRIDGE_RX syncMedicineTherapiesV2 therapiesLen=${therapiesJson.length} statesLen=${todayStatesJson.length}"
            )
            runOnUiThread {
                try {
                    MedDebugLog.d(this@MainActivity, "BRIDGE_UI_EXEC syncTherapiesAndRescheduleV2 start")
                    MedicineReminderManager.syncTherapiesAndRescheduleV2(
                        this@MainActivity,
                        therapiesJson,
                        todayStatesJson
                    )
                    pushMedicinePermissionStatusToJs()
                    MedDebugLog.d(this@MainActivity, "BRIDGE_UI_EXEC syncTherapiesAndRescheduleV2 done")
                } catch (t: Throwable) {
                    MedDebugLog.e(this@MainActivity, "BRIDGE_UI_ERROR syncMedicineTherapiesV2", t)
                }
            }
        }

        @JavascriptInterface
        fun isDebugBuild(): Boolean {
            return MedDebugLog.isDebugBuild(this@MainActivity)
        }

        @JavascriptInterface
        fun logMedicineDebugEvent(message: String) {
            if (!MedDebugLog.isDebugBuild(this@MainActivity)) return
            val safe = message.replace(Regex("[\\r\\n]+"), " ").take(240)
            MedDebugLog.d(this@MainActivity, safe)
        }

        @JavascriptInterface
        fun getMedicineDebugLog(): String {
            if (!MedDebugLog.isDebugBuild(this@MainActivity)) return ""
            return MedDebugLog.readBufferedLog(this@MainActivity)
        }

        @JavascriptInterface
        fun copyMedicineDebugLog(): Boolean {
            if (!MedDebugLog.isDebugBuild(this@MainActivity)) return false
            val text = MedDebugLog.readBufferedLog(this@MainActivity)
            return try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("UPAV_MED_DEBUG", text))
                true
            } catch (ex: Exception) {
                MedDebugLog.e(this@MainActivity, "DEBUG_COPY_ERROR", ex)
                false
            }
        }

        @JavascriptInterface
        fun clearMedicineDebugLog() {
            if (!MedDebugLog.isDebugBuild(this@MainActivity)) return
            MedDebugLog.clearBufferedLog(this@MainActivity)
        }

        @JavascriptInterface
        fun recordManualMedicineResponse(dateKey: String, doseIndex: Int, status: String) {
            runOnUiThread {
                MedicineReminderManager.handleManualResponseFromApp(
                    this@MainActivity,
                    dateKey,
                    doseIndex,
                    status
                )
            }
        }

        @JavascriptInterface
        fun recordManualMedicineResponseV2(dateKey: String, medId: String, doseIndex: Int, status: String) {
            runOnUiThread {
                MedicineReminderManager.handleManualResponseFromAppV2(
                    this@MainActivity,
                    dateKey,
                    medId,
                    doseIndex,
                    status
                )
            }
        }

        @JavascriptInterface
        fun getPendingMedicineConfirmations(): String {
            val pending = MedicineReminderStore.getPendingSyncRecordsV2(this@MainActivity)
            return MedicineReminderStore.pendingRecordsToJsonArrayV2(pending).toString()
        }

        @JavascriptInterface
        fun acknowledgeMedicineConfirmations(idsJson: String) {
            try {
                val arr = JSONArray(idsJson)
                val ids = mutableListOf<String>()
                for (i in 0 until arr.length()) {
                    val id = arr.optString(i, "")
                    if (id.isNotBlank()) ids.add(id)
                }
                MedicineReminderStore.markSyncedV2(this@MainActivity, ids)
            } catch (_: Exception) {
            }
        }

        @JavascriptInterface
        fun getMedicinePermissionStatus(): String {
            return MedicineReminderManager.getPermissionStatus(this@MainActivity).toString()
        }

        @JavascriptInterface
        fun requestMedicinePermissions() {
            runOnUiThread {
                val action = requestNotificationPermissionInternal(
                    allowSettingsRedirect = true,
                    includeAlarmChannel = false
                )
                if (action == NotificationPermissionAction.ALREADY_GRANTED) {
                    if (!NotificationHelper.isMedicineChannelEnabled(this@MainActivity)) {
                        openAppNotificationSettings(NotificationHelper.getActiveMedicineChannelId(this@MainActivity))
                    } else {
                        ensureExactAlarmPermissionHint()
                    }
                }
                pushMedicinePermissionStatusToJs()
            }
        }

        @JavascriptInterface
        fun pickMedicineRingtone(currentUri: String) {
            runOnUiThread {
                launchMedicineRingtonePicker(currentUri)
            }
        }

        @JavascriptInterface
        fun getMedicineRingtoneTitle(uriStr: String): String {
            return resolveRingtoneTitle(uriStr)
        }

        @JavascriptInterface
        fun getSystemNightMode(): Boolean {
            return AppAppearanceHelper.isSystemNightMode(this@MainActivity)
        }

        @JavascriptInterface
        fun setAppearanceMode(mode: String) {
            AppAppearanceHelper.saveAppearanceMode(this@MainActivity, AppearanceMode.fromWire(mode))
        }

        @JavascriptInterface
        fun setSystemBarAppearance(bgHex: String, isDark: Boolean) {
            runOnUiThread {
                try {
                    val parsed = Color.parseColor(bgHex)
                    rootContainer.setBackgroundColor(parsed)
                    webView.setBackgroundColor(parsed)
                    if (::privacyCurtain.isInitialized) {
                        privacyCurtain.setBackgroundColor(parsed)
                    }
                    AppAppearanceHelper.applySystemBars(this@MainActivity, parsed, isDark)
                } catch (_: Exception) {
                }
            }
        }

        @JavascriptInterface
        fun getDeviceLanguage(): String {
            return java.util.Locale.getDefault().language ?: "it"
        }

        @JavascriptInterface
        fun setLanguagePreference(pref: String) {
            AlarmScheduler.saveLanguagePreference(this@MainActivity, pref)
            NotificationHelper.ensureChannels(this@MainActivity)
        }

        @JavascriptInterface
        fun syncMorningAlarmMeta(lang: String, phrasesJson: String) {
            AlarmScheduler.saveMorningPhrasesMeta(this@MainActivity, lang, phrasesJson)
            NotificationHelper.ensureChannels(this@MainActivity)
        }

        @JavascriptInterface
        fun canUseFullScreenIntent(): Boolean {
            return NotificationHelper.canUseFullScreenIntent(this@MainActivity)
        }

        @JavascriptInterface
        fun getMorningAlarmPermissionStatus(): String {
            return buildMorningAlarmPermissionStatusJson().toString()
        }

        @JavascriptInterface
        fun requestFullScreenIntentPermission() {
            runOnUiThread {
                openFullScreenIntentSettings()
            }
        }
    }

    private fun buildMorningAlarmPermissionStatusJson(): JSONObject {
        val readiness = NotificationHelper.checkMorningAlarmNotificationReadiness(this)
        val permAction = resolveCurrentNotificationPermissionAction(readiness, includeAlarmChannel = true)
        return JSONObject().apply {
            // Strictly distinct permission states: notifications vs exact alarms vs full-screen intent
            put("notificationsGranted", readiness.postNotificationsGranted && readiness.appNotificationsEnabled)
            put("postNotificationsGranted", readiness.postNotificationsGranted)
            put("appNotificationsEnabled", readiness.appNotificationsEnabled)
            put("alarmChannelEnabled", readiness.alarmChannelEnabled)
            put("alarmNotificationUsable", readiness.canDeliver)
            put("alarmBlockReason", readiness.blockReason.wireValue)
            put("notificationPermissionAction", permAction.wireValue)
            put("lastAlarmBlockedReason", AlarmScheduler.getLastMorningAlarmBlockedReason(this@MainActivity))
            put("exactAlarmsGranted", isExactAlarmPermissionGranted())
            put("fullScreenGranted", NotificationHelper.canUseFullScreenIntent(this@MainActivity))
            put("sdkInt", Build.VERSION.SDK_INT)
        }
    }

    private fun openFullScreenIntentSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            try {
                val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                    data = Uri.parse("package:$packageName")
                }
                markTransientInternalFlow(hasCallback = false)
                startActivity(intent)
                return
            } catch (_: Exception) {
                clearTransientInternalFlow()
            }
        }
        try {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            markTransientInternalFlow(hasCallback = false)
            startActivity(fallback)
        } catch (_: Exception) {
            clearTransientInternalFlow()
        }
    }

    private fun pushAlarmPermissionStatusToJs() {
        val statusJson = buildMorningAlarmPermissionStatusJson().toString()
        val arg = JSONObject.quote(statusJson)
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeAlarmPermissionChanged && window.onNativeAlarmPermissionChanged($arg);",
                    null
                )
            }
        }
    }

    private fun pushSystemNightModeToJs() {
        val isNight = AppAppearanceHelper.isSystemNightMode(this)
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.onNativeNightModeChanged && window.onNativeNightModeChanged($isNight);",
                    null
                )
            }
        }
    }

    private fun triggerAppLockInJs(autoBiometric: Boolean = true, reason: String = "native") {
        val qReason = JSONObject.quote(reason)
        val bioFlag = if (autoBiometric) "true" else "false"
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.lockAppNow && window.lockAppNow({ autoBiometric: $bioFlag, reason: $qReason });",
                    null
                )
            }
        }
    }
}
