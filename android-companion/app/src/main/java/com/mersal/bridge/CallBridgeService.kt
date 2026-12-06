package com.mersal.bridge

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class CallBridgeService : Service() {

    companion object {
        private const val CHANNEL_ID = "mersal_bridge_channel"
        private const val NOTIFICATION_ID = 4101

        @Volatile
        var isServiceRunning: Boolean = false
            private set

        @Volatile
        var isWsConnected: Boolean = false
            private set

        @Volatile
        private var activeInstance: CallBridgeService? = null

        var onStatusChanged: ((connected: Boolean, detail: String) -> Unit)? = null

        fun startBridge(context: Context) {
            val intent = Intent(context, CallBridgeService::class.java)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stopBridge(context: Context) {
            context.stopService(Intent(context, CallBridgeService::class.java))
        }

        fun reportCallPhase(
            callId: String?,
            phase: String,
            reason: String? = null,
            answerConfirmed: Boolean? = null,
            answerSource: String? = null
        ) {
            activeInstance?.sendCallState(callId, phase, reason, null, answerConfirmed, answerSource)
        }

        fun onInCallDisconnected(callId: String?, answeredAtMs: Long) {
            val svc = activeInstance ?: return
            svc.stopAudioBridgeInternal()
            val durationSec = if (answeredAtMs > 0L) {
                ((System.currentTimeMillis() - answeredAtMs) / 1000L).toInt().coerceAtLeast(1)
            } else {
                0
            }
            svc.sendCallState(callId, "disconnected", null, durationSec, false, "incall_service")
            svc.clearActiveFallbackCall()
        }

        fun startAudioBridgeForActiveCall() {
            activeInstance?.startAudioBridgeInternal()
        }

        fun stopAudioBridge() {
            activeInstance?.stopAudioBridgeInternal()
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var tokenStore: TokenStore
    private lateinit var okHttp: OkHttpClient
    private var webSocket: WebSocket? = null
    private var heartbeatJob: Job? = null
    private var reconnectJob: Job? = null
    private var activeBridgeCallId: String? = null
    private var useSpeakerForActiveCall: Boolean = true
    private var fallbackCallSeenOffhook: Boolean = false
    private var fallbackCallStartedAtMs: Long = 0L
    private var audioBridge: ExperimentalAudioBridge? = null
    private var telephonyCallback: Any? = null
    @Suppress("DEPRECATION")
    private var legacyPhoneStateListener: PhoneStateListener? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        isServiceRunning = true
        tokenStore = TokenStore(this)
        okHttp = OkHttpClient.Builder()
            .pingInterval(20, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()

        createNotificationChannel()
        val fgsTypes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            var mask = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
            if (hasPermission(Manifest.permission.RECORD_AUDIO)) {
                mask = mask or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            mask
        } else {
            0
        }
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            buildNotification("جاري تهيئة جسر الاتصال..."),
            fgsTypes
        )
        registerTelephonyStateListener()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (telephonyCallback == null && legacyPhoneStateListener == null) {
            registerTelephonyStateListener()
        }
        connectWebSocket()
        return START_STICKY
    }

    override fun onDestroy() {
        isServiceRunning = false
        isWsConnected = false
        activeInstance = null
        unregisterTelephonyStateListener()
        stopAudioBridgeInternal()
        heartbeatJob?.cancel()
        reconnectJob?.cancel()
        webSocket?.close(1000, "Service stopped")
        scope.cancel()
        onStatusChanged?.invoke(false, "تم إيقاف خدمة الجسر")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun connectWebSocket() {
        val wsUrl = tokenStore.getWsUrl()
        val token = tokenStore.getDeviceToken()
        if (wsUrl.isBlank() || token.isNullOrBlank()) {
            isWsConnected = false
            onStatusChanged?.invoke(false, "الجهاز غير مقترن بعد")
            stopSelf()
            return
        }

        webSocket?.cancel()
        val request = Request.Builder()
            .url(wsUrl)
            .header("Authorization", "Bearer $token")
            .build()

        webSocket = okHttp.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                isWsConnected = true
                updateNotification("متصل بموقع مرسال · جاهز لاستقبال أوامر الاتصال")
                onStatusChanged?.invoke(true, "متصل بنجاح مع الخادم")
                sendHelloOrHeartbeat("device:hello")
                startHeartbeatLoop()
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleServerMessage(text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                isWsConnected = false
                heartbeatJob?.cancel()
                onStatusChanged?.invoke(false, "تم إغلاق الاتصال: $reason")
                if (code == 1000 && reason.contains("unpaired", ignoreCase = true)) {
                    tokenStore.clearPairing()
                    stopSelf()
                } else {
                    scheduleReconnect()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                isWsConnected = false
                heartbeatJob?.cancel()
                val msg = if (response?.code == 401) {
                    "فشلت المصادقة (401) — أعد الاقتران برمز جديد"
                } else {
                    "انقطع الاتصال بالخادم، جاري إعادة المحاولة..."
                }
                updateNotification(msg)
                onStatusChanged?.invoke(false, msg)
                if (response?.code != 401) {
                    scheduleReconnect()
                }
            }
        })
    }

    private fun scheduleReconnect() {
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            delay(4000)
            if (isServiceRunning && !isWsConnected) {
                connectWebSocket()
            }
        }
    }

    private fun startHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = scope.launch {
            while (isActive && isWsConnected) {
                delay(15000)
                sendHelloOrHeartbeat("device:heartbeat")
            }
        }
    }

    private fun hasPermission(perm: String): Boolean =
        ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED

    private fun isDefaultDialerApp(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val rm = getSystemService(RoleManager::class.java)
            rm?.isRoleHeld(RoleManager.ROLE_DIALER) == true
        } else {
            val tm = getSystemService(TelecomManager::class.java)
            tm?.defaultDialerPackage == packageName
        }
    }

    private fun sendHelloOrHeartbeat(type: String) {
        val ws = webSocket ?: return
        val json = JSONObject().apply {
            put("type", type)
            put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
            put("deviceModel", Build.MODEL)
            put("androidVersion", Build.VERSION.RELEASE ?: "12")
            put("simNumber", tokenStore.getSimNumber())
            put("simCarrier", "يمن موبايل (Yemen Mobile)")
            put("isDefaultDialer", isDefaultDialerApp())
            put("reliableAnswerDetection", isDefaultDialerApp())
            put(
                "hasCallPermissions",
                hasPermission(Manifest.permission.CALL_PHONE) &&
                    hasPermission(Manifest.permission.READ_PHONE_STATE)
            )
            put("hasAudioPermissions", hasPermission(Manifest.permission.RECORD_AUDIO))
        }
        ws.send(json.toString())
    }

    private fun handleServerMessage(raw: String) {
        try {
            val json = JSONObject(raw)
            when (json.optString("type")) {
                "command:dial" -> {
                    val callId = json.optString("callId")
                    val toPhone = json.optString("toPhone")
                    val useSpeaker = json.optBoolean("experimentalSpeakerBridge", true)
                    placeOutboundSimCall(callId, toPhone, useSpeaker)
                }
                "command:hangup" -> {
                    stopAudioBridgeInternal()
                    BridgeInCallService.hangupCurrentCall()
                    hangupFallbackCall()
                }
                "audio:out" -> {
                    val pcm24k = json.optString("pcm24kBase64")
                    if (pcm24k.isNotEmpty()) {
                        audioBridge?.playPcm24kBase64(pcm24k)
                    }
                }
                "audio:interrupted" -> {
                    audioBridge?.interruptPlayback()
                }
            }
        } catch (_: Exception) {
            // ignore malformed JSON
        }
    }

    @SuppressLint("MissingPermission")
    private fun placeOutboundSimCall(callId: String, toPhone: String, useSpeaker: Boolean) {
        if (!hasPermission(Manifest.permission.CALL_PHONE)) {
            sendCallState(callId, "failed", "صلاحية CALL_PHONE غير ممنوحة للتطبيق على الهاتف.", 0)
            return
        }
        if (toPhone.isBlank()) {
            sendCallState(callId, "failed", "رقم الهاتف المستهدف فارغ.", 0)
            return
        }

        val telecomManager = getSystemService(TelecomManager::class.java)
        if (telecomManager == null) {
            sendCallState(callId, "failed", "خدمة TelecomManager غير متوفرة.", 0)
            return
        }

        val reliableAnswerDetection = isDefaultDialerApp()
        val effectiveSpeakerAutoStart = useSpeaker && reliableAnswerDetection

        activeBridgeCallId = callId
        useSpeakerForActiveCall = effectiveSpeakerAutoStart
        fallbackCallSeenOffhook = false
        fallbackCallStartedAtMs = 0L
        BridgeInCallService.pendingBridgeCallId = callId
        BridgeInCallService.pendingExperimentalAudio = effectiveSpeakerAutoStart

        try {
            val uri = Uri.fromParts("tel", toPhone, null)
            val extras = Bundle()

            val yemenMobileHandle = findYemenMobileAccountHandle(telecomManager)
            if (yemenMobileHandle != null) {
                extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, yemenMobileHandle)
            }
            if (effectiveSpeakerAutoStart) {
                extras.putBoolean(TelecomManager.EXTRA_START_CALL_WITH_SPEAKERPHONE, true)
            }

            telecomManager.placeCall(uri, extras)
            val limitationNote = if (useSpeaker && !reliableAnswerDetection) {
                "تنبيه: كشف لحظة الرد بدقة (STATE_ACTIVE) غير متاح بدون تفعيل المتصل الافتراضي المؤقت (InCallService)، لذلك تم إيقاف تشغيل صوت الوكيل تلقائياً لمنع التحدث أثناء الرنين."
            } else {
                null
            }
            sendCallState(
                callId = callId,
                phase = "dialing",
                reason = limitationNote,
                durationSeconds = null,
                answerConfirmed = false,
                answerSource = if (reliableAnswerDetection) "incall_service" else "telephony_fallback"
            )
        } catch (err: Exception) {
            stopAudioBridgeInternal()
            clearActiveFallbackCall()
            BridgeInCallService.pendingBridgeCallId = null
            sendCallState(
                callId = callId,
                phase = "failed",
                reason = "تعذر بدء المكالمة من الهاتف: ${err.message ?: "خطأ غير معروف"}",
                durationSeconds = 0,
                answerConfirmed = false,
                answerSource = if (reliableAnswerDetection) "incall_service" else "telephony_fallback"
            )
        }
    }

    @SuppressLint("MissingPermission")
    private fun hangupFallbackCall() {
        stopAudioBridgeInternal()
        if (isDefaultDialerApp()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            hasPermission(Manifest.permission.ANSWER_PHONE_CALLS)
        ) {
            try {
                val tm = getSystemService(TelecomManager::class.java)
                @Suppress("DEPRECATION")
                tm?.endCall()
            } catch (_: Exception) {
                // ignore if platform denies programmatic hangup without Default Dialer role
            }
        }
        setSpeakerphoneEnabled(false)
    }

    @SuppressLint("MissingPermission")
    private fun registerTelephonyStateListener() {
        if (!hasPermission(Manifest.permission.READ_PHONE_STATE)) return
        val tm = getSystemService(TelephonyManager::class.java) ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                registerApi31TelephonyCallback(tm)
            } else {
                @Suppress("DEPRECATION")
                val listener = object : PhoneStateListener() {
                    @Deprecated("Deprecated in Java")
                    override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                        handleSystemCallStateChange(state)
                    }
                }
                legacyPhoneStateListener = listener
                @Suppress("DEPRECATION")
                tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
            }
        } catch (_: Exception) {
            // READ_PHONE_STATE may be granted later
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun registerApi31TelephonyCallback(tm: TelephonyManager) {
        val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
            override fun onCallStateChanged(state: Int) {
                handleSystemCallStateChange(state)
            }
        }
        telephonyCallback = cb
        tm.registerTelephonyCallback(ContextCompat.getMainExecutor(this), cb)
    }

    private fun unregisterTelephonyStateListener() {
        val tm = getSystemService(TelephonyManager::class.java) ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                unregisterApi31TelephonyCallback(tm)
            } else {
                @Suppress("DEPRECATION")
                legacyPhoneStateListener?.let { tm.listen(it, PhoneStateListener.LISTEN_NONE) }
                legacyPhoneStateListener = null
            }
        } catch (_: Exception) {
            // ignore
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun unregisterApi31TelephonyCallback(tm: TelephonyManager) {
        (telephonyCallback as? TelephonyCallback)?.let { tm.unregisterTelephonyCallback(it) }
        telephonyCallback = null
    }

    private fun handleSystemCallStateChange(state: Int) {
        // When Default Dialer is enabled, BridgeInCallService.STATE_ACTIVE drives exact answer detection.
        if (isDefaultDialerApp() || BridgeInCallService.currentCall != null) return
        val callId = activeBridgeCallId ?: return

        when (state) {
            TelephonyManager.CALL_STATE_OFFHOOK -> {
                // CRITICAL: CALL_STATE_OFFHOOK on Android fires immediately during dialing/ringback
                // before the remote party answers. NEVER emit "active" or start Gemini audio here.
                if (!fallbackCallSeenOffhook) {
                    fallbackCallSeenOffhook = true
                    fallbackCallStartedAtMs = System.currentTimeMillis()
                }
            }
            TelephonyManager.CALL_STATE_RINGING -> {
                sendCallState(callId, "ringing", null, null, false, "telephony_fallback")
            }
            TelephonyManager.CALL_STATE_IDLE -> {
                if (fallbackCallSeenOffhook) {
                    stopAudioBridgeInternal()
                    setSpeakerphoneEnabled(false)
                    val durationSec = if (fallbackCallStartedAtMs > 0L) {
                        ((System.currentTimeMillis() - fallbackCallStartedAtMs) / 1000L)
                            .toInt()
                            .coerceAtLeast(0)
                    } else {
                        0
                    }
                    sendCallState(
                        callId = callId,
                        phase = "disconnected",
                        reason = null,
                        durationSeconds = durationSec,
                        answerConfirmed = false,
                        answerSource = "telephony_fallback"
                    )
                    clearActiveFallbackCall()
                }
            }
        }
    }

    private fun setSpeakerphoneEnabled(enabled: Boolean) {
        try {
            val am = getSystemService(AudioManager::class.java) ?: return
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = enabled
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun clearActiveFallbackCall() {
        activeBridgeCallId = null
        fallbackCallSeenOffhook = false
        fallbackCallStartedAtMs = 0L
    }

    @SuppressLint("MissingPermission")
    private fun findYemenMobileAccountHandle(tm: TelecomManager): PhoneAccountHandle? {
        if (!hasPermission(Manifest.permission.READ_PHONE_STATE)) return null
        return try {
            val accounts = tm.callCapablePhoneAccounts
            accounts.firstOrNull { handle ->
                val account = tm.getPhoneAccount(handle)
                val label = account?.label?.toString()?.lowercase() ?: ""
                label.contains("yemen") || label.contains("يمن") || label.contains("mobile")
            } ?: tm.getDefaultOutgoingPhoneAccount(PhoneAccount.SCHEME_TEL)
                ?: accounts.firstOrNull()
        } catch (_: Exception) {
            null
        }
    }

    private fun startAudioBridgeInternal() {
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) return
        if (!isDefaultDialerApp()) return
        if (audioBridge != null) return
        val callId = activeBridgeCallId ?: return
        audioBridge = ExperimentalAudioBridge { base64Pcm16k ->
            val ws = webSocket ?: return@ExperimentalAudioBridge
            val pkt = JSONObject().apply {
                put("type", "audio:in")
                put("callId", callId)
                put("pcm16kBase64", base64Pcm16k)
            }
            ws.send(pkt.toString())
        }.apply { start() }
    }

    private fun stopAudioBridgeInternal() {
        audioBridge?.stop()
        audioBridge = null
        setSpeakerphoneEnabled(false)
    }

    private fun sendCallState(
        callId: String?,
        phase: String,
        reason: String?,
        durationSeconds: Int?,
        answerConfirmed: Boolean? = null,
        answerSource: String? = null
    ) {
        val targetId = callId ?: activeBridgeCallId ?: return
        val ws = webSocket ?: return
        val pkt = JSONObject().apply {
            put("type", "call:state")
            put("callId", targetId)
            put("phase", phase)
            if (!reason.isNullOrBlank()) put("reason", reason)
            if (durationSeconds != null) put("durationSeconds", durationSeconds)
            if (answerConfirmed != null) put("answerConfirmed", answerConfirmed)
            if (!answerSource.isNullOrBlank()) put("answerSource", answerSource)
        }
        ws.send(pkt.toString())
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "جسر اتصال مرسال",
                NotificationManager.IMPORTANCE_LOW
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("جسر مرسال (شريحة يمن موبايل)")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentIntent(pending)
            .setOngoing(true)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIFICATION_ID, buildNotification(text))
    }
}
