import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Smartphone,
  Volume2,
} from 'lucide-react';
import {
  LivePcmAudioPlayer,
  downsampleFloat32To16k,
  float32ToBase64Pcm16,
} from '../utils/audio';

interface PhoneCompanionViewProps {
  initialPairCode?: string;
  simNumber?: string;
  onExitPhoneMode: () => void;
}

interface IncomingDialOrder {
  callId: string;
  toPhone: string;
  displayPhone: string;
  counterpartyName: string;
  experimentalSpeakerBridge: boolean;
}

export const PhoneCompanionView: React.FC<PhoneCompanionViewProps> = ({
  initialPairCode = '',
  simNumber = '',
  onExitPhoneMode,
}) => {
  const [pairCodeInput, setPairCodeInput] = useState(initialPairCode);
  const [phoneSimInput, setPhoneSimInput] = useState(simNumber);
  const [isPairing, setIsPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [pairedDeviceId, setPairedDeviceId] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [incomingCall, setIncomingCall] = useState<IncomingDialOrder | null>(null);
  const [callActive, setCallActive] = useState(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isAgentSpeaking, setIsAgentSpeaking] = useState(false);

  // Security: Keep deviceToken exclusively in React memory (never localStorage/sessionStorage)
  const deviceTokenRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const playerRef = useRef<LivePcmAudioPlayer | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isMicMutedRef = useRef(false);
  const isAgentSpeakingRef = useRef(false);
  const echoTailUntilRef = useRef(0);
  const activeCallIdRef = useRef<string | null>(null);
  const answeredAtRef = useRef<number>(0);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  const cleanupAudio = () => {
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micCtxRef.current && micCtxRef.current.state !== 'closed') {
      void micCtxRef.current.close();
      micCtxRef.current = null;
    }
    if (playerRef.current) {
      playerRef.current.close();
      playerRef.current = null;
    }
    setIsAgentSpeaking(false);
    isAgentSpeakingRef.current = false;
  };

  useEffect(() => {
    return () => {
      cleanupAudio();
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const connectBridgeSocket = (token: string) => {
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/android-bridge`);
    wsRef.current = ws;

    ws.onopen = () => {
      // Authenticate via first-message JSON (token stays in memory, never in URL query)
      ws.send(JSON.stringify({ type: 'auth', deviceToken: token }));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          callId?: string;
          toPhone?: string;
          displayPhone?: string;
          counterpartyName?: string;
          experimentalSpeakerBridge?: boolean;
          pcm24kBase64?: string;
        };

        if (msg.type === 'auth:ok') {
          setWsConnected(true);
          ws.send(
            JSON.stringify({
              type: 'device:hello',
              deviceName: 'متصفح هاتف Android',
              deviceModel: navigator.userAgent.includes('Android') ? 'Android Browser' : 'Web Bridge',
              androidVersion: '12',
              simNumber: phoneSimInput.trim(),
              simCarrier: 'يمن موبايل (Yemen Mobile)',
              isDefaultDialer: false,
              hasCallPermissions: true,
              hasAudioPermissions: true,
            })
          );
          return;
        }

        if (msg.type === 'command:dial' && msg.callId && msg.toPhone) {
          const order: IncomingDialOrder = {
            callId: msg.callId,
            toPhone: msg.toPhone,
            displayPhone: msg.displayPhone || msg.toPhone,
            counterpartyName: msg.counterpartyName || msg.toPhone,
            experimentalSpeakerBridge: msg.experimentalSpeakerBridge !== false,
          };
          activeCallIdRef.current = order.callId;
          setIncomingCall(order);
          setCallActive(false);
          if (typeof navigator.vibrate === 'function') {
            navigator.vibrate([200, 100, 200]);
          }
          ws.send(
            JSON.stringify({
              type: 'call:state',
              callId: order.callId,
              phase: 'dialing',
            })
          );
          return;
        }

        if (msg.type === 'command:hangup') {
          endPhoneCall();
          return;
        }

        if (msg.type === 'audio:out' && msg.pcm24kBase64 && playerRef.current) {
          playerRef.current.enqueuePcmBase64(msg.pcm24kBase64);
          return;
        }

        if (msg.type === 'audio:interrupted' && playerRef.current) {
          playerRef.current.interrupt();
        }
      } catch {
        // ignore malformed packets
      }
    };

    ws.onclose = () => {
      setWsConnected(false);
    };
  };

  const executePairing = async (codeToPair: string) => {
    const clean = codeToPair.replace(/[^\d]/g, '');
    if (clean.length !== 6) {
      setPairError('يرجى إدخال رمز الاقتران المكون من 6 أرقام.');
      return;
    }

    setIsPairing(true);
    setPairError(null);

    try {
      const res = await fetch('/api/android-bridge/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: clean,
          deviceName: navigator.userAgent.includes('Android')
            ? 'متصفح هاتف Android'
            : 'جسر المتصفح المباشر',
          deviceModel: 'Web Companion',
          androidVersion: '12',
          simNumber: phoneSimInput.trim(),
          simCarrier: 'يمن موبايل (Yemen Mobile)',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر إتمام الاقتران.');
      }

      deviceTokenRef.current = data.deviceToken;
      setPairedDeviceId(data.deviceId);
      connectBridgeSocket(data.deviceToken);
    } catch (err) {
      setPairError(err instanceof Error ? err.message : 'فشل الاقتران مع الخادم.');
    } finally {
      setIsPairing(false);
    }
  };

  useEffect(() => {
    if (initialPairCode && /^\d{6}$/.test(initialPairCode.trim())) {
      void executePairing(initialPairCode.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activateSpeakerAgentBridge = async () => {
    if (!incomingCall || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    try {
      const player = new LivePcmAudioPlayer((playing) => {
        isAgentSpeakingRef.current = playing;
        setIsAgentSpeaking(playing);
        if (!playing) {
          echoTailUntilRef.current = Date.now() + 280;
        }
      });
      await player.unlock();
      playerRef.current = player;

      if (incomingCall.experimentalSpeakerBridge) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        micStreamRef.current = stream;

        const micCtx = new AudioContext();
        if (micCtx.state === 'suspended') {
          void micCtx.resume();
        }
        micCtxRef.current = micCtx;
        const source = micCtx.createMediaStreamSource(stream);
        const processor = micCtx.createScriptProcessor(2048, 1, 1);
        const zeroGain = micCtx.createGain();
        zeroGain.gain.value = 0;
        processorRef.current = processor;

        source.connect(processor);
        processor.connect(zeroGain);
        zeroGain.connect(micCtx.destination);

        processor.onaudioprocess = (e) => {
          if (
            isMicMutedRef.current ||
            !wsRef.current ||
            wsRef.current.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          if (isAgentSpeakingRef.current || Date.now() < echoTailUntilRef.current) {
            return;
          }
          const rawChannel = e.inputBuffer.getChannelData(0);
          const pcm16k = downsampleFloat32To16k(rawChannel, micCtx.sampleRate);
          const base64 = float32ToBase64Pcm16(pcm16k);
          wsRef.current.send(
            JSON.stringify({
              type: 'audio:in',
              callId: incomingCall.callId,
              pcm16kBase64: base64,
            })
          );
        };
      }

      answeredAtRef.current = Date.now();
      setCallActive(true);
      wsRef.current.send(
        JSON.stringify({
          type: 'call:state',
          callId: incomingCall.callId,
          phase: 'active',
          answerConfirmed: true,
          answerSource: 'manual_web',
        })
      );
    } catch {
      setPairError('يرجى السماح بالوصول إلى الميكروفون لتمرير صوت المكالمة للوكيل.');
    }
  };

  const endPhoneCall = () => {
    const callId = activeCallIdRef.current;
    const durationSeconds = answeredAtRef.current
      ? Math.max(1, Math.round((Date.now() - answeredAtRef.current) / 1000))
      : 0;
    cleanupAudio();
    if (callId && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'call:state',
          callId,
          phase: 'disconnected',
          durationSeconds,
        })
      );
    }
    activeCallIdRef.current = null;
    answeredAtRef.current = 0;
    setCallActive(false);
    setIncomingCall(null);
  };

  return (
    <div className="min-h-screen bg-[#0F172A] text-slate-100 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md bg-white text-slate-900 rounded-2xl border border-slate-200 p-6 space-y-5">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-[#0F766E]" />
            <div>
              <h1 className="text-base font-bold text-slate-900">جسر هاتف مرسال</h1>
              <p className="text-xs text-slate-500">ربط مباشر بدون تثبيت تطبيق إضافي</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onExitPhoneMode}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <span>لوحة التحكم</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {pairError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {pairError}
          </div>
        )}

        {!pairedDeviceId || !wsConnected ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void executePairing(pairCodeInput);
            }}
            className="space-y-4"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                رمز الاقتران (6 أرقام من إعدادات مرسال)
              </label>
              <input
                type="text"
                dir="ltr"
                inputMode="numeric"
                maxLength={6}
                value={pairCodeInput}
                onChange={(e) => setPairCodeInput(e.target.value)}
                placeholder="123456"
                className="w-full rounded-xl border border-slate-300 px-4 py-3 text-center text-2xl font-bold font-mono tabular-nums tracking-[0.3em] text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                رقم شريحة يمن موبايل (اختياري)
              </label>
              <input
                type="text"
                dir="ltr"
                value={phoneSimInput}
                onChange={(e) => setPhoneSimInput(e.target.value)}
                placeholder="+967 770 000 000"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={isPairing}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#0D665F] disabled:opacity-50 py-3 px-4 text-sm font-semibold text-white transition-colors"
            >
              {isPairing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>{isPairing ? 'جاري الربط...' : 'اقتران وتفعيل الجسر الآن'}</span>
            </button>
          </form>
        ) : incomingCall ? (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-900 text-white p-4 space-y-1.5 text-center">
              <div className="text-xs text-emerald-400 font-medium">
                {callActive ? 'المكالمة نشطة — الوكيل متصل بالصوت' : 'طلب اتصال جديد من مرسال'}
              </div>
              <div className="text-lg font-bold">{incomingCall.counterpartyName}</div>
              <div className="text-sm font-mono tabular-nums text-slate-300" dir="ltr">
                {incomingCall.displayPhone}
              </div>
            </div>

            {!callActive ? (
              <div className="space-y-2.5">
                <a
                  href={`tel:${incomingCall.toPhone}`}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#0D665F] py-3 px-4 text-sm font-semibold text-white transition-colors"
                >
                  <PhoneCall className="w-4 h-4" />
                  <span>1. فتح الاتصال عبر شريحة يمن موبايل</span>
                </a>
                <button
                  type="button"
                  onClick={() => void activateSpeakerAgentBridge()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl border border-[#0F766E] bg-[#0F766E]/10 hover:bg-[#0F766E]/15 py-3 px-4 text-sm font-semibold text-[#0F766E] transition-colors"
                >
                  <Volume2 className="w-4 h-4" />
                  <span>2. تأكيد رد الطرف الآخر — تشغيل صوت الوكيل</span>
                </button>
                <p className="text-[11px] text-slate-500 text-center">
                  لا تضغط الخطوة (2) أثناء الرنين؛ انتظر حتى يرد المتصل ثم شغّل صوت الوكيل.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 text-center">
                  {isAgentSpeaking
                    ? 'الوكيل يتحدث الآن عبر مكبر الصوت...'
                    : 'الوكيل يستمع للطرف الآخر عبر ميكروفون الهاتف...'}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setIsMicMuted((m) => !m)}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 text-xs font-semibold ${
                      isMicMuted
                        ? 'border-amber-300 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    {isMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    <span>{isMicMuted ? 'إلغاء الكتم' : 'كتم الميكروفون'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={endPhoneCall}
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 py-2.5 text-xs font-semibold text-white"
                  >
                    <PhoneOff className="w-4 h-4" />
                    <span>إنهاء المكالمة</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="text-center py-6 space-y-3">
            <div className="inline-flex items-center gap-2 text-sm font-bold text-emerald-700">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" aria-hidden="true" />
              <span>الهاتف مقترن ومتصل الآن</span>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              أبقِ هذه الصفحة مفتوحة على هاتفك، ثم اضغط «اتصال حقيقي عبر هاتف Android» من حاسوبك أو من مركز المكالمات وسيظهر الطلب هنا فوراً.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
