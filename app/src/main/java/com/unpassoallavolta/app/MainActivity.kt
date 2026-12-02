package com.unpassoallavolta.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlarmManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.provider.Settings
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
    private var activePrintWebView: WebView? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCaptureUri: Uri? = null
    private var pendingCaptureFile: File? = null
    private var pageLoaded = false
    private var pendingOpenMedicineTab = false
    private var lastKnownExactAlarmsGranted: Boolean? = null
    private val confirmationsCallback: () -> Unit = {
        triggerMedicineSyncInJs()
    }

    private var billingClient: BillingClient? = null
    private var isBillingConnected = false
    private val productDetailsMap = ConcurrentHashMap<String, ProductDetails>()

    private val tipProductIds = listOf("tip_small", "tip_medium", "tip_large")

    private fun isEnglishLang(): Boolean = AlarmScheduler.getSavedLanguage(this) == "en"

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
        if (NotificationHelper.checkMorningAlarmNotificationReadiness(this).canDeliver) {
            AlarmScheduler.clearMorningAlarmBlocked(this)
        }
        pushMedicinePermissionStatusToJs()
        pushAlarmPermissionStatusToJs()
        MedicineReminderManager.rescheduleAllFuture(this)
    }

    private val ringtonePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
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
        rootContainer.addView(webView)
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
                if (pendingOpenMedicineTab) {
                    pendingOpenMedicineTab = false
                    triggerOpenMedicineTab()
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
                        val chooserTitle = if (isEnglishLang()) "Select file" else "Seleziona file"
                        fileChooserLauncher.launch(Intent.createChooser(pickIntent, chooserTitle))
                    }
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback = null
                    pendingCaptureUri = null
                    pendingCaptureFile = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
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

    override fun onResume() {
        super.onResume()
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
        if (pageLoaded) {
            if (AlarmScheduler.consumeAlarmLockRequired(this)) {
                triggerAppLockInJs()
            }
            triggerMedicineSyncInJs()
            pushMedicinePermissionStatusToJs()
            pushAlarmPermissionStatusToJs()
            pushSystemNightModeToJs()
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
        super.onDestroy()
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

        client.queryProductDetailsAsync(params) { billingResult, productDetailsList ->
            if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                productDetailsMap.clear()
                productDetailsList.forEach { details ->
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
        val en = isEnglishLang()
        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                if (!purchases.isNullOrEmpty()) {
                    purchases.forEach { purchase ->
                        handleTipPurchase(purchase, notifyJs = true)
                    }
                } else {
                    notifyTipResultToJs(
                        false,
                        if (en) "No purchase completed." else "Nessun acquisto completato."
                    )
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                notifyTipResultToJs(
                    false,
                    if (en) "Purchase canceled." else "Acquisto annullato."
                )
            }
            else -> {
                notifyTipResultToJs(
                    false,
                    if (en) "Unable to complete the contribution right now." else "Impossibile completare il contributo al momento."
                )
            }
        }
    }

    private fun handleTipPurchase(purchase: Purchase, notifyJs: Boolean) {
        val client = billingClient ?: return
        val en = isEnglishLang()
        val thankYou = if (en) "Thank you so much for your support! 💛" else "Grazie di cuore per il tuo supporto! 💛"
        val errorMsg = if (en) "Unable to finalize the contribution right now." else "Impossibile finalizzare il contributo al momento."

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
                if (en) "Payment pending: it will be completed once confirmed by Google Play."
                else "Pagamento in sospeso: verrà completato non appena confermato da Google Play."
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
        val en = isEnglishLang()
        if (!tipProductIds.contains(productId)) {
            notifyTipResultToJs(false, if (en) "Invalid support item." else "Prodotto di supporto non valido.")
            return
        }
        val client = billingClient
        val details = productDetailsMap[productId]
        if (client == null || !isBillingConnected) {
            setupBillingClient()
            notifyTipResultToJs(
                false,
                if (en) "Google Play is not ready or not available on this device."
                else "Google Play non ancora pronto o non disponibile su questo dispositivo."
            )
            return
        }
        if (details == null) {
            queryTipProducts()
            notifyTipResultToJs(
                false,
                if (en) "Item not yet available on Google Play."
                else "Prodotto non ancora disponibile su Google Play (verifica la configurazione in Play Console)."
            )
            return
        }

        val productDetailsParams = BillingFlowParams.ProductDetailsParams.newBuilder()
            .setProductDetails(details)
            .build()

        val billingFlowParams = BillingFlowParams.newBuilder()
            .setProductDetailsParamsList(listOf(productDetailsParams))
            .build()

        val result = client.launchBillingFlow(this, billingFlowParams)
        if (result.responseCode != BillingClient.BillingResponseCode.OK) {
            notifyTipResultToJs(
                false,
                if (en) "Unable to open the Google Play payment sheet."
                else "Impossibile avviare la finestra di pagamento Google Play."
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra(AlarmReceiver.EXTRA_OPEN_MEDICINE_TAB, false)) {
            if (pageLoaded) {
                triggerOpenMedicineTab()
            } else {
                pendingOpenMedicineTab = true
            }
        }
        if (pageLoaded) {
            triggerMedicineSyncInJs()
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
        val en = isEnglishLang()
        if (uriStr.isBlank()) {
            return try {
                val defUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                val title = if (defUri != null) RingtoneManager.getRingtone(this, defUri)?.getTitle(this) else null
                if (!title.isNullOrBlank()) {
                    if (en) "Default ($title)" else "Predefinita ($title)"
                } else {
                    if (en) "System default" else "Predefinita di sistema"
                }
            } catch (_: Exception) {
                if (en) "System default" else "Predefinita di sistema"
            }
        }
        return try {
            val uri = Uri.parse(uriStr)
            RingtoneManager.getRingtone(this, uri)?.getTitle(this)?.takeIf { it.isNotBlank() }
                ?: if (en) "Custom ringtone" else "Suoneria personalizzata"
        } catch (_: Exception) {
            if (en) "Custom ringtone" else "Suoneria personalizzata"
        }
    }

    private fun launchMedicineRingtonePicker(currentUriStr: String) {
        try {
            val en = isEnglishLang()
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
                    if (en) "Medicine reminder ringtone" else "Suoneria promemoria medicinali"
                )
                putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, existingUri)
            }
            ringtonePickerLauncher.launch(intent)
        } catch (_: Exception) {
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
                startActivity(chIntent)
                return
            } catch (_: Exception) {
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val appNotifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                }
                startActivity(appNotifIntent)
                return
            } catch (_: Exception) {
            }
        }
        try {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(fallback)
        } catch (_: Exception) {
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
                    startActivity(intent)
                } catch (_: Exception) {
                }
            }
        }
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun setPrivacyScreenSecure(enabled: Boolean) {
            runOnUiThread {
                try {
                    if (enabled) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    }
                } catch (_: Exception) {
                }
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
                val en = isEnglishLang()
                val executor = ContextCompat.getMainExecutor(this@MainActivity)
                val callback = object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        super.onAuthenticationSucceeded(result)
                        val p = JSONObject.quote(purpose)
                        webView.evaluateJavascript(
                            "window.onNativeBiometricResult && window.onNativeBiometricResult(true, $p, '');",
                            null
                        )
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        super.onAuthenticationError(errorCode, errString)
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
                val title = when {
                    purpose == "enroll" && en -> "Enable fingerprint or face"
                    purpose == "enroll" -> "Attiva impronta o volto"
                    en -> "Protected space"
                    else -> "Spazio protetto"
                }
                val subtitle = when {
                    purpose == "enroll" && en -> "Confirm with fingerprint or face to enable quick unlock"
                    purpose == "enroll" -> "Conferma con impronta digitale o volto per abilitare lo sblocco rapido"
                    en -> "Use fingerprint or face to unlock"
                    else -> "Usa impronta digitale o volto per entrare"
                }

                val promptInfo = BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText(if (en) "Use PIN" else "Usa il PIN")
                    .setAllowedAuthenticators(
                        BiometricManager.Authenticators.BIOMETRIC_STRONG or
                            BiometricManager.Authenticators.BIOMETRIC_WEAK
                    )
                    .build()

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
                    val title = if (isEnglishLang()) "Share" else "Condividi"
                    startActivity(Intent.createChooser(shareIntent, title))
                } catch (_: Exception) {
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
                val chooserPrefix = if (isEnglishLang()) "Save or share" else "Salva o condividi"
                runOnUiThread {
                    try {
                        val intent = Intent(Intent.ACTION_SEND).apply {
                            type = mimeType.substringBefore(";").ifBlank { "*/*" }
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(Intent.createChooser(intent, "$chooserPrefix $baseName"))
                    } catch (_: Exception) {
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
                                        val adapter = view.createPrintDocumentAdapter(safeTitle)
                                        pm.print(safeTitle, adapter, PrintAttributes.Builder().build())
                                    }
                                } catch (_: Exception) {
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
                    AppAppearanceHelper.applySystemBars(this@MainActivity, parsed, isDark)
                } catch (_: Exception) {
                }
            }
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
                startActivity(intent)
                return
            } catch (_: Exception) {
            }
        }
        try {
            val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(fallback)
        } catch (_: Exception) {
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

    private fun triggerAppLockInJs() {
        runOnUiThread {
            if (pageLoaded) {
                webView.evaluateJavascript(
                    "window.lockAppNow && window.lockAppNow();",
                    null
                )
            }
        }
    }
}
