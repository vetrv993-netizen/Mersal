package com.mersal.bridge

import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import java.lang.ref.WeakReference

class CallControlActivity : AppCompatActivity() {

    companion object {
        private var currentRef: WeakReference<CallControlActivity>? = null

        fun updateStatus(status: String, phone: String) {
            val act = currentRef?.get() ?: return
            act.runOnUiThread {
                act.statusView.text = status
                if (phone.isNotBlank()) act.phoneView.text = phone
            }
        }

        fun notifyCallEnded() {
            val act = currentRef?.get() ?: return
            act.runOnUiThread {
                act.finish()
            }
        }
    }

    private lateinit var phoneView: TextView
    private lateinit var statusView: TextView
    private var speakerEnabled = true

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        currentRef = WeakReference(this)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(48, 64, 48, 64)
            setBackgroundColor(0xFF0F172A.toInt())
        }

        val titleView = TextView(this).apply {
            text = "مكالمة عبر جسر مرسال (يمن موبايل)"
            textSize = 16f
            setTextColor(0xFF94A3B8.toInt())
            gravity = Gravity.CENTER
        }

        phoneView = TextView(this).apply {
            text = intent.getStringExtra("phone") ?: "جاري الاتصال..."
            textSize = 26f
            setTextColor(0xFFFFFFFF.toInt())
            gravity = Gravity.CENTER
            setPadding(0, 24, 0, 12)
        }

        statusView = TextView(this).apply {
            text = "جاري تهيئة المكالمة..."
            textSize = 15f
            setTextColor(0xFF34D399.toInt())
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, 48)
        }

        val speakerBtn = Button(this).apply {
            text = "تبديل مكبر الصوت"
            setOnClickListener {
                speakerEnabled = !speakerEnabled
                BridgeInCallService.enableSpeakerphone(speakerEnabled)
                text = if (speakerEnabled) "مكبر الصوت: مفعّل" else "مكبر الصوت: مغلق"
            }
        }

        val hangupBtn = Button(this).apply {
            text = "إنهاء المكالمة"
            setBackgroundColor(0xFFDC2626.toInt())
            setTextColor(0xFFFFFFFF.toInt())
            setOnClickListener {
                BridgeInCallService.hangupCurrentCall()
                finish()
            }
        }

        val spacer = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(1, 24)
        }

        root.addView(titleView)
        root.addView(phoneView)
        root.addView(statusView)
        root.addView(speakerBtn)
        root.addView(spacer)
        root.addView(hangupBtn)

        setContentView(root)
    }

    override fun onDestroy() {
        currentRef = null
        super.onDestroy()
    }
}
