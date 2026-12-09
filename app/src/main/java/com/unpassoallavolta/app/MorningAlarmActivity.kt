package com.unpassoallavolta.app

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Isolated native Morning Alarm screen.
 *
 * Security model:
 * - Runs in its own isolated task (taskAffinity="", excludeFromRecents=true) and NEVER loads
 *   MainActivity, WebView, or any protected diary/settings/personal data.
 * - Usable over the lock screen without app PIN, password, or biometric authentication so the
 *   user can read the phrase of the day and turn off the alarm.
 * - Never uses FLAG_DISMISS_KEYGUARD or KeyguardManager.requestDismissKeyguard(), so the
 *   device stays locked behind its lock screen after this Activity closes.
 * - Turning off the alarm stops audio/notification and closes this screen cleanly without
 *   opening MainActivity or creating an authenticated session.
 * - Exiting without turning off the alarm leaves MainActivity completely protected by PIN/biometrics.
 */
class MorningAlarmActivity : AppCompatActivity() {

    companion object {
        @Volatile
        private var activeRef: WeakReference<MorningAlarmActivity>? = null

        fun finishIfRunning() {
            try {
                val activity = activeRef?.get() ?: return
                activity.runOnUiThread {
                    try {
                        if (!activity.isFinishing && !activity.isDestroyed) {
                            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                            activity.finishAndRemoveTask()
                        }
                    } catch (_: Throwable) {
                    }
                }
            } catch (_: Throwable) {
            }
        }
    }

    private var userName: String = ""
    private var phrase: String = ""
    private var lang: String = "it"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        activeRef = WeakReference(this)
        applyScreenshotProtectionFlag()
        enableLockScreenPresentation()
        AlarmWakeLock.release()

        applyIntentExtras(intent)
        renderAlarmUi()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // Exiting without stopping leaves the app protected and never opens Home
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                finishAndRemoveTask()
            }
        })
    }

    override fun onResume() {
        super.onResume()
        applyScreenshotProtectionFlag()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyScreenshotProtectionFlag()
        enableLockScreenPresentation()
        AlarmWakeLock.release()
        applyIntentExtras(intent)
        renderAlarmUi()
    }

    private fun applyScreenshotProtectionFlag() {
        try {
            if (AppLockPolicy.shouldApplyScreenshotProtection(AppLockPolicy.isScreenshotProtectionEnabled(this))) {
                window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        } catch (_: Throwable) {
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        renderAlarmUi()
    }

    override fun onDestroy() {
        super.onDestroy()
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        AlarmWakeLock.release()
        if (activeRef?.get() === this) {
            activeRef = null
        }
    }

    private fun applyIntentExtras(sourceIntent: Intent?) {
        userName = sourceIntent?.getStringExtra(AlarmReceiver.EXTRA_MORNING_USER_NAME)
            ?.takeIf { it.isNotBlank() }
            ?: AlarmScheduler.getSavedUserName(this)
        phrase = sourceIntent?.getStringExtra(AlarmReceiver.EXTRA_MORNING_PHRASE)
            ?.takeIf { it.isNotBlank() }
            ?: AlarmScheduler.getCurrentOrFallbackMorningPhrase(this)
        lang = AlarmScheduler.getSavedLanguage(this)
    }

    private fun enableLockScreenPresentation() {
        // Shows strictly above keyguard and turns display on WITHOUT dismissing device lock
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    private fun renderAlarmUi() {
        val isDark = AppAppearanceHelper.resolveCurrentIsDark(this)
        val en = lang == "en"

        val bgColor = Color.parseColor(if (isDark) "#171F1C" else "#E6F0EC")
        val cardBgColor = Color.parseColor(if (isDark) "#202B27" else "#F7F5EF")
        val cardStrokeColor = Color.parseColor(if (isDark) "#32423C" else "#D8CFC0")
        val badgeBgColor = Color.parseColor(if (isDark) "#2A3A34" else "#E6F0EC")
        val accentColor = Color.parseColor(if (isDark) "#7AA896" else "#5C8374")
        val titleColor = Color.parseColor(if (isDark) "#A7CEBE" else "#3F5E52")
        val primaryTextColor = Color.parseColor(if (isDark) "#ECEAE2" else "#26302C")
        val mutedTextColor = Color.parseColor(if (isDark) "#A4B3AD" else "#5B6762")
        val quoteBgColor = Color.parseColor(if (isDark) "#26342F" else "#EFEAE0")
        val btnTextColor = Color.parseColor(if (isDark) "#14201C" else "#FFFFFF")

        AppAppearanceHelper.applySystemBars(this, bgColor, isDark)

        val scrollView = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(bgColor)
        }

        val baseHoriz = dp(22)
        val baseVert = dp(36)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(baseHoriz, baseVert, baseHoriz, baseVert)
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            v.setPadding(
                baseHoriz + bars.left,
                baseVert + bars.top,
                baseHoriz + bars.right,
                baseVert + bars.bottom
            )
            insets
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(26), dp(30), dp(26), dp(28))
            elevation = dp(6).toFloat()
            background = GradientDrawable().apply {
                setColor(cardBgColor)
                cornerRadius = dp(26).toFloat()
                setStroke(dp(1), cardStrokeColor)
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        val locale = NativeStrings.localeForLang(lang)
        val now = Date()
        val timeText = SimpleDateFormat("HH:mm", locale).format(now)
        val dateText = SimpleDateFormat("EEEE d MMMM", locale).format(now)
            .replaceFirstChar { if (it.isLowerCase()) it.titlecase(locale) else it.toString() }

        val badgeView = TextView(this).apply {
            text = NativeStrings.morningAlarmBadge(lang)
            setTextColor(titleColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(null, Typeface.BOLD)
            letterSpacing = 0.08f
            setPadding(dp(14), dp(6), dp(14), dp(6))
            background = GradientDrawable().apply {
                setColor(badgeBgColor)
                cornerRadius = dp(999).toFloat()
            }
        }

        val timeView = TextView(this).apply {
            text = timeText
            setTextColor(primaryTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 48f)
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(16)
            }
        }

        val dateView = TextView(this).apply {
            text = dateText
            setTextColor(mutedTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(2)
            }
        }

        val greetingView = TextView(this).apply {
            text = NativeStrings.morningGreeting(lang, userName)
            setTextColor(titleColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 23f)
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(20)
            }
        }

        val quoteContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(18), dp(18), dp(18))
            background = GradientDrawable().apply {
                setColor(quoteBgColor)
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), cardStrokeColor)
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(18)
                bottomMargin = dp(26)
            }
        }

        val quoteLabel = TextView(this).apply {
            text = NativeStrings.thoughtForToday(lang)
            setTextColor(mutedTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
        }

        val quoteView = TextView(this).apply {
            text = "“$phrase”"
            setTextColor(primaryTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            setLineSpacing(dp(4).toFloat(), 1.15f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(8)
            }
        }
        quoteContainer.addView(quoteLabel)
        quoteContainer.addView(quoteView)

        val stopButton = Button(this).apply {
            text = NativeStrings.turnOffAlarm(lang)
            isAllCaps = false
            setTextColor(btnTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(20), dp(16), dp(20), dp(16))
            background = GradientDrawable().apply {
                setColor(accentColor)
                cornerRadius = dp(16).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener {
                stopAlarmAndFinish()
            }
        }

        val privacyHint = TextView(this).apply {
            text = NativeStrings.morningPrivacyHint(lang)
            setTextColor(mutedTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            setLineSpacing(dp(2).toFloat(), 1.15f)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(14)
            }
        }

        card.addView(badgeView)
        card.addView(timeView)
        card.addView(dateView)
        card.addView(greetingView)
        card.addView(quoteContainer)
        card.addView(stopButton)
        card.addView(privacyHint)

        root.addView(card)
        scrollView.addView(root)
        setContentView(scrollView)
    }

    private fun stopAlarmAndFinish() {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        MorningAlarmPolicy.executeMorningAlarmStop(
            onStopAudio = { AlarmSoundPlayer.stop() },
            onReleaseWakeLock = { AlarmWakeLock.release() },
            onCancelNotification = { NotificationHelper.cancelMorningAlarmNotification(this) },
            onFinishActivity = {
                // Never opens MainActivity or creates an authenticated session; device stays locked
                finishAndRemoveTask()
            }
        )
    }
}
