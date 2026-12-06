package com.mersal.bridge

import android.content.Intent
import android.os.Build
import android.telecom.Call
import android.telecom.CallAudioState
import android.telecom.InCallService

class BridgeInCallService : InCallService() {

    companion object {
        @Volatile
        var currentCall: Call? = null
            private set

        @Volatile
        var pendingBridgeCallId: String? = null

        @Volatile
        var pendingExperimentalAudio: Boolean = true

        @Volatile
        var instance: BridgeInCallService? = null
            private set

        fun hangupCurrentCall() {
            currentCall?.disconnect()
        }

        fun enableSpeakerphone(enabled: Boolean) {
            val svc = instance ?: return
            svc.setAudioRoute(
                if (enabled) CallAudioState.ROUTE_SPEAKER else CallAudioState.ROUTE_EARPIECE
            )
        }
    }

    private var activeCallStartMs: Long = 0L

    private val callCallback = object : Call.Callback() {
        override fun onStateChanged(call: Call, state: Int) {
            super.onStateChanged(call, state)
            reportCallState(call, state)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    override fun onCallAdded(call: Call) {
        super.onCallAdded(call)
        currentCall = call
        call.registerCallback(callCallback)

        val number = call.details?.handle?.schemeSpecificPart ?: ""
        val launchIntent = Intent(this, CallControlActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra("phone", number)
            putExtra("callId", pendingBridgeCallId ?: "")
        }
        startActivity(launchIntent)

        val state = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            call.details.state
        } else {
            @Suppress("DEPRECATION")
            call.state
        }
        reportCallState(call, state)
    }

    override fun onCallRemoved(call: Call) {
        super.onCallRemoved(call)
        call.unregisterCallback(callCallback)
        if (currentCall == call) {
            currentCall = null
        }
        CallBridgeService.onInCallDisconnected(pendingBridgeCallId, activeCallStartMs)
        activeCallStartMs = 0L
        pendingBridgeCallId = null
        CallControlActivity.notifyCallEnded()
    }

    private fun reportCallState(call: Call, state: Int) {
        val bridgeCallId = pendingBridgeCallId
        val number = call.details?.handle?.schemeSpecificPart ?: ""
        when (state) {
            Call.STATE_DIALING, Call.STATE_CONNECTING -> {
                CallBridgeService.stopAudioBridge()
                CallControlActivity.updateStatus("جاري الطلب عبر شريحة يمن موبايل...", number)
                CallBridgeService.reportCallPhase(
                    callId = bridgeCallId,
                    phase = "dialing",
                    answerConfirmed = false,
                    answerSource = "incall_service"
                )
            }
            Call.STATE_RINGING -> {
                CallBridgeService.stopAudioBridge()
                CallControlActivity.updateStatus("يرن الآن لدى الطرف الآخر...", number)
                CallBridgeService.reportCallPhase(
                    callId = bridgeCallId,
                    phase = "ringing",
                    answerConfirmed = false,
                    answerSource = "incall_service"
                )
            }
            Call.STATE_ACTIVE -> {
                if (activeCallStartMs == 0L) {
                    activeCallStartMs = System.currentTimeMillis()
                }
                if (pendingExperimentalAudio) {
                    setAudioRoute(CallAudioState.ROUTE_SPEAKER)
                    CallBridgeService.startAudioBridgeForActiveCall()
                }
                CallControlActivity.updateStatus(
                    if (pendingExperimentalAudio) "تم الرد — مكبر الصوت التجريبي نشط" else "متصل الآن",
                    number
                )
                CallBridgeService.reportCallPhase(
                    callId = bridgeCallId,
                    phase = "active",
                    answerConfirmed = true,
                    answerSource = "incall_service"
                )
            }
            Call.STATE_DISCONNECTING, Call.STATE_DISCONNECTED -> {
                CallBridgeService.stopAudioBridge()
            }
        }
    }
}
