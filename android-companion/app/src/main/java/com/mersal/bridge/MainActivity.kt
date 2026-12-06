package com.mersal.bridge

import android.Manifest
import android.app.role.RoleManager
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.telecom.TelecomManager
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val httpClient = OkHttpClient()
    private lateinit var tokenStore: TokenStore

    private lateinit var statusText: TextView
    private lateinit var roleStatusText: TextView
    private lateinit var pairLinkInput: EditText
    private lateinit var serverUrlInput: EditText
    private lateinit var pairingCodeInput: EditText
    private lateinit var simNumberInput: EditText
    private lateinit var serviceBtn: Button

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        refreshUiStatus()
    }

    private val roleLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        refreshUiStatus()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tokenStore = TokenStore(this)

        val scroll = ScrollView(this)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(40, 48, 40, 64)
        }

        val header = TextView(this).apply {
            text = "تطبيق جسر مرسال لنظام Android 12"
            textSize = 20f
            setTextColor(0xFF0F172A.toInt())
        }

        val subHeader = TextView(this).apply {
            text = "يربط هاتفك وشريحة يمن موبايل بموقع مرسال عبر اتصال آمن (WSS)، ويتطلب تفعيل المتصل الافتراضي المؤقت لكشف لحظة الرد بدقة."
            textSize = 13f
            setTextColor(0xFF475569.toInt())
            setPadding(0, 8, 0, 24)
        }

        statusText = TextView(this).apply {
            textSize = 14f
            setPadding(24, 20, 24, 20)
            setBackgroundColor(0xFFF1F5F9.toInt())
            setTextColor(0xFF0F172A.toInt())
        }

        roleStatusText = TextView(this).apply {
            textSize = 13f
            setPadding(0, 16, 0, 16)
            setTextColor(0xFF334155.toInt())
        }

        pairLinkInput = EditText(this).apply {
            hint = "الصق رابط الاقتران الفوري كاملاً (?mode=phone&pair=...)"
        }

        val pasteAndPairBtn = Button(this).apply {
            text = "لصق رابط الاقتران من الحافظة والربط فوراً"
            setOnClickListener { pasteFromClipboardAndPair() }
        }

        serverUrlInput = EditText(this).apply {
            hint = "أو أدخل رابط الخادم يدوياً (https://...)"
            setText(tokenStore.getServerUrl())
        }

        pairingCodeInput = EditText(this).apply {
            hint = "ورمز الاقتران (6 أرقام)"
        }

        simNumberInput = EditText(this).apply {
            hint = "رقم شريحة يمن موبايل (اختياري: +967770464353)"
            setText(tokenStore.getSimNumber())
        }

        val pairBtn = Button(this).apply {
            text = "اقتران مع موقع الويب"
            setOnClickListener { performPairing() }
        }

        val permBtn = Button(this).apply {
            text = "1. منح أذونات المكالمات والميكروفون (مطلوب)"
            setOnClickListener { requestAllPermissions() }
        }

        val dialerRoleBtn = Button(this).apply {
            text = "2. تفعيل المتصل الافتراضي المؤقت (مطلوب لكشف الرد وبدء الصوت)"
            setOnClickListener { requestTemporaryDefaultDialer() }
        }

        val restoreDialerBtn = Button(this).apply {
            text = "استعادة تطبيق الهاتف الافتراضي للنظام"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
            }
        }

        serviceBtn = Button(this).apply {
            text = "تشغيل خدمة الجسر الآن"
            setOnClickListener { toggleService() }
        }

        val unpairBtn = Button(this).apply {
            text = "فك الاقتران وحذف الرمز المحلي"
            setOnClickListener {
                CallBridgeService.stopBridge(this@MainActivity)
                tokenStore.clearPairing()
                refreshUiStatus()
            }
        }

        val android12Note = TextView(this).apply {
            text = "ملاحظة مهمة حول الاتصال وكشف الرد:\n" +
                "• لمنع الوكيل من التحدث أثناء الرنين قبل رد الطرف الآخر، يبدأ الصوت التلقائي فقط عند تأكيد STATE_ACTIVE عبر InCallService (المتصل الافتراضي المؤقت).\n" +
                "• بدون تفعيل المتصل الافتراضي المؤقت، يُعطّل الصوت التلقائي عند الطلب لأن Android يطلق OFFHOOK فور بدء الرنين.\n" +
                "• يمنع Android 12 بدون Root التقاط VOICE_CALL رقمياً، لذلك يعتمد الصوت التجريبي على مكبر الصوت والميكروفون ويجب اختباره فعلياً."
            textSize = 12f
            setTextColor(0xFF92400E.toInt())
            setBackgroundColor(0xFFFEF3C7.toInt())
            setPadding(24, 20, 24, 20)
        }

        root.addView(header)
        root.addView(subHeader)
        root.addView(statusText)
        root.addView(roleStatusText)
        root.addView(pairLinkInput)
        root.addView(pasteAndPairBtn)
        root.addView(serverUrlInput)
        root.addView(pairingCodeInput)
        root.addView(simNumberInput)
        root.addView(pairBtn)
        root.addView(permBtn)
        root.addView(dialerRoleBtn)
        root.addView(restoreDialerBtn)
        root.addView(serviceBtn)
        root.addView(unpairBtn)
        root.addView(android12Note)

        scroll.addView(root)
        setContentView(scroll)

        CallBridgeService.onStatusChanged = { _, _ ->
            runOnUiThread { refreshUiStatus() }
        }
        refreshUiStatus()
    }

    override fun onResume() {
        super.onResume()
        refreshUiStatus()
    }

    override fun onDestroy() {
        CallBridgeService.onStatusChanged = null
        scope.cancel()
        super.onDestroy()
    }

    private fun pasteFromClipboardAndPair() {
        val clipboard = getSystemService(ClipboardManager::class.java)
        val clipText = clipboard?.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString()?.trim() ?: ""
        if (clipText.isNotEmpty()) {
            pairLinkInput.setText(clipText)
            if (tryExtractFromLink(clipText)) {
                performPairing()
                return
            }
        }
        statusText.text = "الصق رابط الاقتران المنسوخ من إعدادات الموقع ثم اضغط اقتران."
    }

    private fun tryExtractFromLink(rawInput: String): Boolean {
        val trimmed = rawInput.trim()
        if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return false
        return try {
            val uri = Uri.parse(trimmed)
            val scheme = uri.scheme ?: return false
            val host = uri.host ?: return false
            val port = if (uri.port != -1) ":${uri.port}" else ""
            val origin = "$scheme://$host$port"
            val pairParam = uri.getQueryParameter("pair")?.replace(Regex("\\D"), "") ?: ""
            serverUrlInput.setText(origin)
            if (pairParam.length == 6) {
                pairingCodeInput.setText(pairParam)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun performPairing() {
        val linkText = pairLinkInput.text.toString().trim()
        if (linkText.isNotEmpty()) {
            tryExtractFromLink(linkText)
        }

        val baseUrl = serverUrlInput.text.toString().trim().trimEnd('/')
        val code = pairingCodeInput.text.toString().replace(Regex("\\D"), "")
        val simNumber = simNumberInput.text.toString().trim()

        val isDebuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (!baseUrl.startsWith("https://") && !(isDebuggable && baseUrl.startsWith("http://"))) {
            statusText.text = if (isDebuggable) {
                "يرجى لصق رابط الاقتران أو إدخال رابط خادم صحيح يبدأ بـ https:// أو http://"
            } else {
                "في نسخة الإنتاج يتطلب الاتصال استخدام https:// الآمن فقط."
            }
            return
        }
        if (code.length != 6) {
            statusText.text = "يرجى إدخال رمز اقتران صحيح مكوّن من 6 أرقام."
            return
        }

        statusText.text = "جاري تنفيذ الاقتران الآمن..."
        scope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val payload = JSONObject().apply {
                        put("pairingCode", code)
                        put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
                        put("deviceModel", Build.MODEL)
                        put("androidVersion", Build.VERSION.RELEASE ?: "12")
                        put("simNumber", simNumber)
                        put("simCarrier", "يمن موبايل (Yemen Mobile)")
                    }
                    val req = Request.Builder()
                        .url("$baseUrl/api/android-bridge/pair")
                        .post(payload.toString().toRequestBody("application/json".toMediaType()))
                        .build()

                    httpClient.newCall(req).execute().use { res ->
                        val bodyStr = res.body?.string() ?: "{}"
                        val trimmedBody = bodyStr.trimStart()
                        if (trimmedBody.startsWith("<") || res.code == 302) {
                            Pair(
                                false,
                                "أعاد الخادم صفحة تسجيل دخول (HTTP ${res.code}). استخدم رابط Shared App URL العام أو افتح رابط QR في متصفح Chrome على الهاتف."
                            )
                        } else {
                            val obj = JSONObject(bodyStr)
                            if (!res.isSuccessful) {
                                Pair(false, obj.optString("error", "فشل الاقتران (HTTP ${res.code})"))
                            } else {
                                tokenStore.savePairing(
                                    serverUrl = baseUrl,
                                    wsUrl = obj.getString("wsUrl"),
                                    deviceId = obj.getString("deviceId"),
                                    deviceToken = obj.getString("deviceToken"),
                                    simNumber = simNumber
                                )
                                Pair(true, "تم الاقتران بنجاح! يمكنك الآن تشغيل خدمة الجسر.")
                            }
                        }
                    }
                } catch (err: Exception) {
                    Pair(false, "تعذر الاتصال بالخادم: ${err.message ?: "خطأ شبكة"}")
                }
            }
            statusText.text = result.second
            if (result.first) {
                if (hasRequiredBridgePermissions()) {
                    CallBridgeService.startBridge(this@MainActivity)
                } else {
                    statusText.text = "تم الاقتران بنجاح! اضغط الخطوة (1) لمنح الأذونات ثم شغّل خدمة الجسر."
                }
            }
            refreshUiStatus(preserveStatusMessage = true)
        }
    }

    private fun hasRequiredBridgePermissions(): Boolean {
        val hasCall = ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) ==
            PackageManager.PERMISSION_GRANTED
        val hasPhoneState = ContextCompat.checkSelfPermission(this, Manifest.permission.READ_PHONE_STATE) ==
            PackageManager.PERMISSION_GRANTED
        val hasAudio = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        return hasCall && hasPhoneState && hasAudio
    }

    private fun requestAllPermissions() {
        val needed = mutableListOf(
            Manifest.permission.CALL_PHONE,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.ANSWER_PHONE_CALLS,
            Manifest.permission.RECORD_AUDIO
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            needed.add(Manifest.permission.READ_PHONE_NUMBERS)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        permLauncher.launch(needed.toTypedArray())
    }

    private fun requestTemporaryDefaultDialer() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val rm = getSystemService(RoleManager::class.java)
            if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_DIALER)) {
                if (!rm.isRoleHeld(RoleManager.ROLE_DIALER)) {
                    roleLauncher.launch(rm.createRequestRoleIntent(RoleManager.ROLE_DIALER))
                } else {
                    statusText.text = "تطبيق جسر مرسال مفعّل بالفعل كمتصل افتراضي مؤقت."
                }
            } else {
                statusText.text = "دور المتصل الافتراضي غير متاح على هذا الجهاز."
            }
        } else {
            val intent = Intent(TelecomManager.ACTION_CHANGE_DEFAULT_DIALER)
                .putExtra(TelecomManager.EXTRA_CHANGE_DEFAULT_DIALER_PACKAGE_NAME, packageName)
            roleLauncher.launch(intent)
        }
    }

    private fun toggleService() {
        if (CallBridgeService.isServiceRunning) {
            CallBridgeService.stopBridge(this)
            refreshUiStatus()
            return
        }
        if (!tokenStore.isPaired()) {
            statusText.text = "يرجى إتمام الاقتران مع موقع الويب أولاً قبل تشغيل الخدمة."
            return
        }
        if (!hasRequiredBridgePermissions()) {
            statusText.text = "يرجى منح أذونات الاتصال والميكروفون (الخطوة 1) أولاً."
            requestAllPermissions()
            return
        }
        CallBridgeService.startBridge(this)
        refreshUiStatus()
    }

    private fun refreshUiStatus(preserveStatusMessage: Boolean = false) {
        val paired = tokenStore.isPaired()
        val connected = CallBridgeService.isWsConnected
        val running = CallBridgeService.isServiceRunning

        val hasCall = ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) ==
            PackageManager.PERMISSION_GRANTED
        val hasAudio = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        val isDialer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_DIALER) == true
        } else {
            getSystemService(TelecomManager::class.java)?.defaultDialerPackage == packageName
        }

        if (!preserveStatusMessage) {
            statusText.text = when {
                !paired -> "الحالة: غير مقترن بعد بموقع الويب"
                connected -> "الحالة: متصل عبر WSS وجاهز لأوامر الاتصال (Device: ${tokenStore.getDeviceId()})"
                running -> "الحالة: الخدمة تعمل — جاري الاتصال بالخادم..."
                else -> "الحالة: مقترن — اضغط «تشغيل خدمة الجسر الآن»"
            }
        }

        roleStatusText.text =
            "صلاحية الاتصال: ${if (hasCall) "ممنوحة" else "مطلوبة"} · " +
            "الميكروفون: ${if (hasAudio) "ممنوحة" else "مطلوبة"} · " +
            "كشف الرد (InCallService): ${if (isDialer) "مفعّل (دقيق)" else "غير مفعّل — الصوت التلقائي متوقف لمنع التحدث أثناء الرنين"}"

        serviceBtn.text = if (running) "إيقاف خدمة الجسر" else "تشغيل خدمة الجسر الآن"
    }
}
