import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CalendarCheck,
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Play,
  Send,
  Smartphone,
  Sparkles,
  Volume2,
  Wallet,
} from 'lucide-react';
import type {
  AgentPersona,
  AndroidCallPhase,
  AppState,
  CallDirection,
  CallLog,
  TranscriptTurn,
} from '../types';
import type { BridgeUiEvent } from '../App';
import {
  LivePcmAudioPlayer,
  downsampleFloat32To16k,
  float32ToBase64Pcm16,
} from '../utils/audio';

export interface CallDraft {
  persona: AgentPersona;
  direction: CallDirection;
  counterpartyName: string;
  phone: string;
  objective: string;
  contactId?: string;
}

interface CallStudioViewProps {
  state: AppState;
  draft: CallDraft;
  onDraftChange: (next: CallDraft) => void;
  onStateUpdated: (next: AppState) => void;
  onOpenCallLog: (callId: string) => void;
  onOpenSettings: () => void;
  lastBridgeEvent: BridgeUiEvent | null;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  adminToken: string | null;
}

interface ScenarioPreset {
  label: string;
  persona: AgentPersona;
  direction: CallDirection;
  counterpartyName: string;
  phone: string;
  objective: string;
}

const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    label: 'حجز موعد عيادة',
    persona: 'scheduler',
    direction: 'outbound',
    counterpartyName: 'استقبال عيادة الصفوة',
    phone: '+967 772 234 560',
    objective: 'التنسيق لحجز موعد فحص واستشارة غداً بعد الظهر وتأكيد الوقت المناسب في الجدول.',
  },
  {
    label: 'متابعة عميل وتحديد اجتماع',
    persona: 'clients',
    direction: 'outbound',
    counterpartyName: 'نورة القحطاني · شركة آفاق',
    phone: '+967 774 778 120',
    objective: 'الاتصال بالعميلة لمتابعة عرض الاستشارة وتحديد موعد اجتماع عرض تقديمي هذا الأسبوع.',
  },
  {
    label: 'تفاوض مالي وتحصيل فاتورة',
    persona: 'finance',
    direction: 'outbound',
    counterpartyName: 'خالد السديري · مجموعة المدار',
    phone: '+967 771 901 332',
    objective: 'التفاوض على سداد الفاتورة المستحقة (18,500 ر.س) مع إمكانية التقسيط على دفعتين أو خصم سداد فوري 5%.',
  },
  {
    label: 'الرد على متصل وارد',
    persona: 'clients',
    direction: 'inbound',
    counterpartyName: 'متصل خارجي',
    phone: '+967 770 000 111',
    objective: 'استقبال المكالمة الواردة بالنيابة عن المالك، الرد على الاستفسار، وحجز موعد إذا طلب المتصل ذلك.',
  },
];

const PHASE_LABELS: Record<AndroidCallPhase, string> = {
  idle: 'جاهز',
  command_sent: 'تم إرسال الأمر للهاتف',
  dialing: 'جاري الطلب عبر شريحة يمن موبايل',
  ringing: 'الهاتف يرن لدى الطرف الآخر',
  active: 'المكالمة نشطة الآن',
  disconnected: 'انتهت المكالمة',
  failed: 'تعذر إتمام المكالمة',
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export const CallStudioView: React.FC<CallStudioViewProps> = ({
  state,
  draft,
  onDraftChange,
  onStateUpdated,
  onOpenCallLog,
  onOpenSettings,
  lastBridgeEvent,
  adminFetch,
  adminToken,
}) => {
  const [activeMode, setActiveMode] = useState<
    'idle' | 'live_voice' | 'interactive_tts' | 'autonomous_running' | 'android_bridge_call'
  >('idle');
  const [androidCallId, setAndroidCallId] = useState<string | null>(null);
  const [androidPhase, setAndroidPhase] = useState<AndroidCallPhase>('idle');
  const [useSpeakerBridge, setUseSpeakerBridge] = useState<boolean>(
    state.androidBridge.experimentalSpeakerBridge
  );

  const [liveStatus, setLiveStatus] = useState<'connecting' | 'connected' | 'disconnected'>('disconnected');
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [echoGuard, setEchoGuard] = useState(true);
  const [isAgentSpeaking, setIsAgentSpeaking] = useState(false);
  const [liveAgentCaption, setLiveAgentCaption] = useState('');
  const [liveUserCaption, setLiveUserCaption] = useState('');
  const [callSeconds, setCallSeconds] = useState(0);
  const [transcript, setTranscript] = useState<TranscriptTurn[]>([]);
  const [actionsExecuted, setActionsExecuted] = useState<string[]>([]);
  const [counterpartyInput, setCounterpartyInput] = useState('');
  const [isAiReplying, setIsAiReplying] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [needsPhoneSetup, setNeedsPhoneSetup] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [savedCallId, setSavedCallId] = useState<string | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const playerRef = useRef<LivePcmAudioPlayer | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isMicMutedRef = useRef(false);
  const echoGuardRef = useRef(true);
  const isAgentSpeakingRef = useRef(false);
  const echoTailUntilRef = useRef(0);
  const openingGraceUntilRef = useRef(0);
  const callTimerRef = useRef<number | null>(null);
  const callSecondsRef = useRef(0);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const liveAudioElementRef = useRef<HTMLAudioElement | null>(null);

  const agentBufferRef = useRef('');
  const userBufferRef = useRef('');

  useEffect(() => {
    setUseSpeakerBridge(state.androidBridge.experimentalSpeakerBridge);
  }, [state.androidBridge.experimentalSpeakerBridge]);

  // Sync real-time Android companion call events from /ws/bridge-ui
  useEffect(() => {
    if (!lastBridgeEvent) return;
    if (!androidCallId || lastBridgeEvent.callId !== androidCallId) return;

    if (lastBridgeEvent.type === 'bridge:call_state' && lastBridgeEvent.phase) {
      setAndroidPhase(lastBridgeEvent.phase);
      const latestLog = lastBridgeEvent.state?.callLogs.find((c) => c.id === androidCallId);
      if (latestLog) {
        setTranscript(latestLog.transcript);
        setActionsExecuted(latestLog.actionsTaken);
      }
      if (lastBridgeEvent.phase === 'active') {
        startCallTimer();
      } else if (
        lastBridgeEvent.phase === 'disconnected' ||
        lastBridgeEvent.phase === 'failed'
      ) {
        stopCallTimer();
        setLiveAgentCaption('');
        setLiveUserCaption('');
        setSavedCallId(androidCallId);
        setActiveMode('idle');
      }
    } else if (lastBridgeEvent.type === 'bridge:caption' && lastBridgeEvent.text) {
      if (lastBridgeEvent.speaker === 'agent') {
        setLiveAgentCaption(lastBridgeEvent.text);
      } else if (lastBridgeEvent.speaker === 'counterparty') {
        setLiveUserCaption(lastBridgeEvent.text);
      }
    } else if (lastBridgeEvent.type === 'bridge:transcript_commit' && lastBridgeEvent.turn) {
      const turn = lastBridgeEvent.turn;
      if (turn.speaker === 'agent') setLiveAgentCaption('');
      if (turn.speaker === 'counterparty') setLiveUserCaption('');
      setTranscript((prev) =>
        prev.some((t) => t.id === turn.id) ? prev : [...prev, turn]
      );
    } else if (lastBridgeEvent.type === 'bridge:tool_executed') {
      if (lastBridgeEvent.actionSummary) {
        setActionsExecuted((prev) =>
          Array.from(new Set([...prev, lastBridgeEvent.actionSummary!]))
        );
      }
      if (lastBridgeEvent.turn) {
        const sysTurn = lastBridgeEvent.turn;
        setTranscript((prev) =>
          prev.some((t) => t.id === sysTurn.id) ? prev : [...prev, sysTurn]
        );
      }
    } else if (lastBridgeEvent.type === 'bridge:error' && lastBridgeEvent.message) {
      setErrorBanner(lastBridgeEvent.message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastBridgeEvent]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  useEffect(() => {
    echoGuardRef.current = echoGuard;
  }, [echoGuard]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript]);

  useEffect(() => {
    return () => {
      cleanupLiveResources();
      if (callTimerRef.current) window.clearInterval(callTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startCallTimer = () => {
    if (callTimerRef.current) window.clearInterval(callTimerRef.current);
    setCallSeconds(0);
    callSecondsRef.current = 0;
    callTimerRef.current = window.setInterval(() => {
      callSecondsRef.current += 1;
      setCallSeconds(callSecondsRef.current);
    }, 1000);
  };

  const stopCallTimer = () => {
    if (callTimerRef.current) {
      window.clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
  };

  const cleanupLiveResources = () => {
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
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setAudioLevel(0);
    setIsAgentSpeaking(false);
    isAgentSpeakingRef.current = false;
    setLiveAgentCaption('');
    setLiveUserCaption('');
    setLiveStatus('disconnected');
  };

  const playWavBase64 = (base64: string, turnId: string) => {
    try {
      if (liveAudioElementRef.current) {
        liveAudioElementRef.current.pause();
      }
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      liveAudioElementRef.current = audio;
      setPlayingAudioId(turnId);
      audio.onended = () => setPlayingAudioId(null);
      audio.onerror = () => setPlayingAudioId(null);
      void audio.play();
    } catch {
      setPlayingAudioId(null);
    }
  };

  const flushLiveBuffers = () => {
    const newTurns: TranscriptTurn[] = [];
    if (userBufferRef.current.trim()) {
      newTurns.push({
        id: `live-u-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        speaker: 'counterparty',
        text: userBufferRef.current.trim(),
        timestamp: formatDuration(callSecondsRef.current),
      });
      userBufferRef.current = '';
      setLiveUserCaption('');
    }
    if (agentBufferRef.current.trim()) {
      newTurns.push({
        id: `live-a-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        speaker: 'agent',
        text: agentBufferRef.current.trim(),
        timestamp: formatDuration(callSecondsRef.current),
      });
      agentBufferRef.current = '';
      setLiveAgentCaption('');
    }
    if (newTurns.length > 0) {
      setTranscript((prev) => [...prev, ...newTurns]);
    }
  };

  const startLiveVoiceCall = async () => {
    setErrorBanner(null);
    setNeedsPhoneSetup(false);
    setSavedCallId(null);
    setTranscript([]);
    setActionsExecuted([]);
    agentBufferRef.current = '';
    userBufferRef.current = '';

    setActiveMode('live_voice');
    setLiveStatus('connecting');
    setLiveAgentCaption('');
    setLiveUserCaption('');

    try {
      const player = new LivePcmAudioPlayer((playing) => {
        isAgentSpeakingRef.current = playing;
        setIsAgentSpeaking(playing);
        if (!playing) {
          echoTailUntilRef.current = Date.now() + 280;
          setAudioLevel(0);
        }
      });
      await player.unlock();
      playerRef.current = player;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      micStreamRef.current = stream;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!adminToken) {
          ws.close();
          return;
        }
        ws.send(JSON.stringify({ type: 'auth', adminToken }));
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data) as {
          type: string;
          data?: string;
          text?: string;
          message?: string;
          actionSummary?: string;
          state?: AppState;
        };

        if (msg.type === 'auth:ok') {
          ws.send(
            JSON.stringify({
              type: 'start',
              persona: draft.persona,
              direction: draft.direction,
              counterpartyName: draft.counterpartyName || 'متصل',
              phone: draft.phone || '',
              objective: draft.objective || 'تنسيق موعد أو متابعة طلب.',
              contactId: draft.contactId,
            })
          );
          return;
        }

        if (msg.type === 'ready') {
          setLiveStatus('connected');
          startCallTimer();
          openingGraceUntilRef.current = Date.now() + 1800;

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
            if (isMicMutedRef.current || ws.readyState !== WebSocket.OPEN) return;

            if (
              echoGuardRef.current &&
              (isAgentSpeakingRef.current ||
                Date.now() < echoTailUntilRef.current ||
                Date.now() < openingGraceUntilRef.current)
            ) {
              return;
            }

            const rawChannel = e.inputBuffer.getChannelData(0);
            const pcm16k = downsampleFloat32To16k(rawChannel, micCtx.sampleRate);

            let sum = 0;
            for (let i = 0; i < pcm16k.length; i++) {
              sum += pcm16k[i] * pcm16k[i];
            }
            const rms = Math.min(1, Math.sqrt(sum / pcm16k.length) * 5);
            if (rms > 0.04) setAudioLevel(rms);

            const base64 = float32ToBase64Pcm16(pcm16k);
            ws.send(JSON.stringify({ type: 'audio', data: base64 }));
          };
        } else if (msg.type === 'audio' && msg.data) {
          openingGraceUntilRef.current = 0;
          const rms = player.enqueuePcmBase64(msg.data);
          setAudioLevel(Math.max(0.2, rms));
        } else if (msg.type === 'interrupted') {
          player.interrupt();
          flushLiveBuffers();
        } else if (msg.type === 'input_transcript' && msg.text) {
          if (agentBufferRef.current.trim()) {
            flushLiveBuffers();
          }
          userBufferRef.current += msg.text;
          setLiveUserCaption(userBufferRef.current);
        } else if (msg.type === 'output_transcript' && msg.text) {
          if (userBufferRef.current.trim()) {
            flushLiveBuffers();
          }
          agentBufferRef.current += msg.text;
          setLiveAgentCaption(agentBufferRef.current);
        } else if (msg.type === 'turn_complete') {
          openingGraceUntilRef.current = 0;
          flushLiveBuffers();
          if (!player.isPlaying()) {
            setAudioLevel(0);
          }
        } else if (msg.type === 'tool_executed') {
          if (msg.actionSummary) {
            setActionsExecuted((prev) => [...prev, msg.actionSummary!]);
            setTranscript((prev) => [
              ...prev,
              {
                id: `sys-${Date.now()}`,
                speaker: 'system',
                text: msg.actionSummary!,
                timestamp: formatDuration(callSecondsRef.current),
              },
            ]);
          }
          if (msg.state) {
            onStateUpdated(msg.state);
          }
        } else if (msg.type === 'error') {
          setErrorBanner(msg.message || 'تعذر بدء المكالمة الصوتية الحية.');
          cleanupLiveResources();
          stopCallTimer();
          setActiveMode('idle');
        } else if (msg.type === 'closed') {
          flushLiveBuffers();
          cleanupLiveResources();
          stopCallTimer();
        }
      };

      ws.onerror = () => {
        setErrorBanner('تعذر الاتصال بخادم الصوت الحي. تأكد من صلاحيات الميكروفون واتصال الخادم.');
        cleanupLiveResources();
        stopCallTimer();
        setActiveMode('idle');
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'يرجى السماح بالوصول إلى الميكروفون لإجراء مكالمة صوتية حية، أو استخدام وضع المحادثة التفاعلية بالأسفل.'
          : 'تعذر تفعيل الميكروفون على هذا الجهاز.';
      setErrorBanner(msg);
      cleanupLiveResources();
      setActiveMode('idle');
    }
  };

  const dialViaAndroidPhone = async () => {
    setErrorBanner(null);
    setNeedsPhoneSetup(false);
    setSavedCallId(null);

    if (!draft.phone.trim()) {
      setErrorBanner('يرجى إدخال رقم الهاتف المستهدف أولاً.');
      return;
    }

    setTranscript([]);
    setActionsExecuted([]);
    setActiveMode('android_bridge_call');
    setAndroidPhase('command_sent');

    try {
      const res = await adminFetch('/api/android-bridge/dial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toPhone: draft.phone.trim(),
          counterpartyName: draft.counterpartyName.trim() || draft.phone.trim(),
          persona: draft.persona,
          objective: draft.objective.trim() || 'التواصل مع العميل وتحديد موعد.',
          contactId: draft.contactId,
          experimentalSpeakerBridge: useSpeakerBridge,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (
          typeof data.error === 'string' &&
          (data.error.includes('اقتران') || data.error.includes('غير متصل'))
        ) {
          setNeedsPhoneSetup(true);
        }
        throw new Error(data.error || 'تعذر إرسال أمر الاتصال إلى هاتف Android.');
      }

      if (data.callLog) {
        setAndroidCallId(data.callLog.id);
        setTranscript(data.callLog.transcript || []);
      }
      if (data.state) {
        onStateUpdated(data.state);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'تعذر الاتصال بهاتف Android.');
      setActiveMode('idle');
      setAndroidPhase('idle');
    }
  };

  const hangupAndroidCall = async () => {
    try {
      await adminFetch('/api/android-bridge/hangup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callId: androidCallId }),
      });
    } catch {
      // ignore network hangup error
    }
  };

  const startInteractiveCall = async () => {
    setErrorBanner(null);
    setNeedsPhoneSetup(false);
    setSavedCallId(null);
    setTranscript([]);
    setActionsExecuted([]);
    setActiveMode('interactive_tts');
    startCallTimer();
    setIsAiReplying(true);

    try {
      const res = await adminFetch('/api/calls/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: draft.persona,
          direction: draft.direction,
          counterpartyName: draft.counterpartyName || 'الطرف الآخر',
          phone: draft.phone || '',
          objective: draft.objective || 'تنسيق موعد ومتابعة الطلب.',
          contactId: draft.contactId,
          history: [],
          generateAudio: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'فشل بدء المكالمة التفاعلية');
      }

      const turnId = `turn-${Date.now()}`;
      const newTurns: TranscriptTurn[] = [];
      if (Array.isArray(data.actionsTaken) && data.actionsTaken.length > 0) {
        setActionsExecuted((prev) => [...prev, ...data.actionsTaken]);
        for (const act of data.actionsTaken) {
          newTurns.push({
            id: `sys-${Date.now()}-${Math.random()}`,
            speaker: 'system',
            text: act,
            timestamp: formatDuration(callSecondsRef.current),
          });
        }
      }
      newTurns.push({
        id: turnId,
        speaker: 'agent',
        text: data.replyText,
        timestamp: formatDuration(callSecondsRef.current),
        audioBase64: data.audioBase64,
      });

      setTranscript(newTurns);
      if (data.state) onStateUpdated(data.state);
      if (data.audioBase64) playWavBase64(data.audioBase64, turnId);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'تعذر بدء المكالمة.');
      stopCallTimer();
      setActiveMode('idle');
    } finally {
      setIsAiReplying(false);
    }
  };

  const sendInteractiveCounterpartyReply = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const message = counterpartyInput.trim();
    if (!message || isAiReplying) return;

    setCounterpartyInput('');
    setErrorBanner(null);

    if (activeMode === 'live_voice' && wsRef.current?.readyState === WebSocket.OPEN) {
      setTranscript((prev) => [
        ...prev,
        {
          id: `txt-u-${Date.now()}`,
          speaker: 'counterparty',
          text: message,
          timestamp: formatDuration(callSecondsRef.current),
        },
      ]);
      wsRef.current.send(JSON.stringify({ type: 'text', text: message }));
      return;
    }

    const userTurn: TranscriptTurn = {
      id: `u-${Date.now()}`,
      speaker: 'counterparty',
      text: message,
      timestamp: formatDuration(callSecondsRef.current),
    };

    const historyForApi = transcript
      .filter((t) => t.speaker === 'agent' || t.speaker === 'counterparty')
      .map((t) => ({
        speaker: t.speaker as 'agent' | 'counterparty',
        text: t.text,
      }));

    setTranscript((prev) => [...prev, userTurn]);
    setIsAiReplying(true);

    try {
      const res = await adminFetch('/api/calls/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: draft.persona,
          direction: draft.direction,
          counterpartyName: draft.counterpartyName || 'الطرف الآخر',
          phone: draft.phone || '',
          objective: draft.objective || 'تنسيق موعد ومتابعة الطلب.',
          contactId: draft.contactId,
          history: historyForApi,
          counterpartyMessage: message,
          generateAudio: true,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر الحصول على رد الوكيل.');
      }

      const added: TranscriptTurn[] = [];
      if (Array.isArray(data.actionsTaken) && data.actionsTaken.length > 0) {
        setActionsExecuted((prev) => Array.from(new Set([...prev, ...data.actionsTaken])));
        for (const act of data.actionsTaken) {
          added.push({
            id: `sys-${Date.now()}-${Math.random()}`,
            speaker: 'system',
            text: act,
            timestamp: formatDuration(callSecondsRef.current),
          });
        }
      }

      const agentTurnId = `a-${Date.now()}`;
      added.push({
        id: agentTurnId,
        speaker: 'agent',
        text: data.replyText,
        timestamp: formatDuration(callSecondsRef.current),
        audioBase64: data.audioBase64,
      });

      setTranscript((prev) => [...prev, ...added]);
      if (data.state) onStateUpdated(data.state);
      if (data.audioBase64) playWavBase64(data.audioBase64, agentTurnId);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'حدث خطأ أثناء الاتصال بالخادم.');
    } finally {
      setIsAiReplying(false);
    }
  };

  const runAutonomousCall = async () => {
    if (!draft.counterpartyName.trim() || !draft.objective.trim()) {
      setErrorBanner('يرجى إدخال اسم الجهة وهدف المكالمة قبل إطلاق الاتصال الآلي.');
      return;
    }

    setErrorBanner(null);
    setNeedsPhoneSetup(false);
    setSavedCallId(null);
    setTranscript([]);
    setActionsExecuted([]);
    setActiveMode('autonomous_running');
    startCallTimer();

    try {
      const res = await adminFetch('/api/calls/autonomous-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          persona: draft.persona,
          counterpartyName: draft.counterpartyName,
          phone: draft.phone,
          objective: draft.objective,
          contactId: draft.contactId,
          generateAudio: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'فشل تنفيذ المكالمة الآلية.');
      }

      const log = data.callLog as CallLog;
      setTranscript(log.transcript);
      setActionsExecuted(log.actionsTaken);
      setSavedCallId(log.id);
      setCallSeconds(log.durationSeconds);
      if (data.state) onStateUpdated(data.state);

      const firstAudio = log.transcript.find((t) => t.speaker === 'agent' && t.audioBase64);
      if (firstAudio?.audioBase64) {
        playWavBase64(firstAudio.audioBase64, firstAudio.id);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'تعذر تنفيذ المكالمة الآلية.');
    } finally {
      stopCallTimer();
      setActiveMode('idle');
    }
  };

  const endAndSaveActiveCall = async () => {
    const extraTurns: TranscriptTurn[] = [];
    if (userBufferRef.current.trim()) {
      extraTurns.push({
        id: `live-u-${Date.now()}-end`,
        speaker: 'counterparty',
        text: userBufferRef.current.trim(),
        timestamp: formatDuration(callSecondsRef.current),
      });
    }
    if (agentBufferRef.current.trim()) {
      extraTurns.push({
        id: `live-a-${Date.now()}-end`,
        speaker: 'agent',
        text: agentBufferRef.current.trim(),
        timestamp: formatDuration(callSecondsRef.current),
      });
    }
    const finalTranscript = [...transcript, ...extraTurns];
    if (extraTurns.length > 0) {
      setTranscript(finalTranscript);
    }

    const duration = callSecondsRef.current;
    const modeToSave = activeMode === 'live_voice' ? 'live_voice' : 'interactive_tts';
    cleanupLiveResources();
    stopCallTimer();
    setActiveMode('idle');

    if (finalTranscript.length === 0) return;

    try {
      const res = await adminFetch('/api/calls/save-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction: draft.direction,
          mode: modeToSave,
          persona: draft.persona,
          counterpartyName: draft.counterpartyName || 'مكالمة مباشرة',
          phone: draft.phone,
          objective: draft.objective,
          contactId: draft.contactId,
          status: 'completed',
          durationSeconds: Math.max(5, duration),
          transcript: finalTranscript.map((t) => ({
            ...t,
            audioBase64: undefined,
          })),
          summary:
            actionsExecuted.length > 0
              ? `تمت المكالمة وتنفيذ: ${actionsExecuted.join('، ')}`
              : `مكالمة مع ${draft.counterpartyName || 'الطرف الآخر'} لمدة ${formatDuration(duration)}.`,
          outcome: actionsExecuted.length > 0 ? actionsExecuted[0] : 'مكالمة مكتملة',
          actionsTaken: actionsExecuted,
        }),
      });
      const data = await res.json();
      if (res.ok && data.callLog) {
        setSavedCallId(data.callLog.id);
        if (data.state) onStateUpdated(data.state);
      }
    } catch {
      // non-fatal
    }
  };

  const applyPreset = (preset: ScenarioPreset) => {
    onDraftChange({
      persona: preset.persona,
      direction: preset.direction,
      counterpartyName: preset.counterpartyName,
      phone: preset.phone,
      objective: preset.objective,
      contactId: undefined,
    });
  };

  const handleSelectContact = (contactId: string) => {
    const contact = state.contactsAndFinance.find((c) => c.id === contactId);
    if (!contact) return;
    onDraftChange({
      persona:
        contact.role === 'finance' || contact.role === 'vendor'
          ? 'finance'
          : contact.role === 'service'
            ? 'scheduler'
            : 'clients',
      direction: 'outbound',
      counterpartyName: `${contact.name} · ${contact.organization}`,
      phone: contact.phone,
      objective: contact.callObjective,
      contactId: contact.id,
    });
  };

  const isCallOngoing = activeMode === 'live_voice' || activeMode === 'interactive_tts';
  const isAndroidCallActive = activeMode === 'android_bridge_call';
  const isBusy = isCallOngoing || isAndroidCallActive || activeMode === 'autonomous_running';

  return (
    <div className="space-y-6">
      {/* Error Alert */}
      {errorBanner && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{errorBanner}</span>
          <div className="flex items-center gap-3 shrink-0">
            {needsPhoneSetup && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-lg bg-red-700 hover:bg-red-800 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0"
              >
                ربط هاتف Android 12
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setErrorBanner(null);
                setNeedsPhoneSetup(false);
              }}
              className="text-xs font-medium text-red-700 underline whitespace-nowrap shrink-0"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* Main 2-column balanced workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Dispatcher Column (5 cols) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-5">
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900">تجهيز مهمة الاتصال</h2>
              <select
                aria-label="اختيار سريع من السجل"
                value={draft.contactId || ''}
                onChange={(e) => handleSelectContact(e.target.value)}
                disabled={isBusy}
                className="max-w-[180px] truncate rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-[#0F766E] focus:outline-none"
              >
                <option value="">اختيار سريع من السجل...</option>
                {state.contactsAndFinance.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.organization})
                  </option>
                ))}
              </select>
            </div>

            {/* Direction Segmented Control */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onDraftChange({ ...draft, direction: 'outbound' })}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  draft.direction === 'outbound'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>مكالمة صادرة</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onDraftChange({ ...draft, direction: 'inbound' })}
                className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  draft.direction === 'inbound'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <PhoneIncoming className="w-3.5 h-3.5" />
                <span>استقبال مكالمة</span>
              </button>
            </div>

            {/* Persona Segmented Control */}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                دور الوكيل في هذه المكالمة
              </label>
              <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onDraftChange({ ...draft, persona: 'scheduler' })}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    draft.persona === 'scheduler'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <CalendarCheck className="w-3.5 h-3.5" />
                  <span>المواعيد</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onDraftChange({ ...draft, persona: 'clients' })}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    draft.persona === 'clients'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Bot className="w-3.5 h-3.5" />
                  <span>العملاء</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => onDraftChange({ ...draft, persona: 'finance' })}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    draft.persona === 'finance'
                      ? 'bg-white text-[#0F766E] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Wallet className="w-3.5 h-3.5" />
                  <span>الشؤون المالية</span>
                </button>
              </div>
            </div>

            {/* Form Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  اسم الجهة أو الشخص
                </label>
                <input
                  type="text"
                  disabled={isBusy}
                  value={draft.counterpartyName}
                  onChange={(e) =>
                    onDraftChange({ ...draft, counterpartyName: e.target.value })
                  }
                  placeholder="مثال: عيادة الصفوة / شركة المدار"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  رقم الهاتف (يمن موبايل / محلي)
                </label>
                <input
                  type="text"
                  dir="ltr"
                  disabled={isBusy}
                  value={draft.phone}
                  onChange={(e) => onDraftChange({ ...draft, phone: e.target.value })}
                  placeholder="+967 770 000 000"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                هدف المكالمة والتفاصيل التي ينفذها الوكيل
              </label>
              <textarea
                rows={3}
                disabled={isBusy}
                value={draft.objective}
                onChange={(e) => onDraftChange({ ...draft, objective: e.target.value })}
                placeholder="اشرح للوكيل ما يجب قوله أو حجزه أو التفاوض عليه..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 leading-relaxed focus:border-[#0F766E] focus:outline-none"
              />
            </div>

            {/* Android 12 Companion Bridge Status Row */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-slate-700 min-w-0">
                  <Smartphone className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
                  <span className="truncate">
                    هاتف شريحة يمن موبايل:{' '}
                    <strong className="text-slate-900">
                      {state.androidBridge.isOnline
                        ? `${state.androidBridge.deviceName || 'Android'} (متصل)`
                        : state.androidBridge.paired
                          ? 'مقترن (غير متصل حالياً)'
                          : 'غير مقترن'}
                    </strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="text-[11px] font-medium text-[#0F766E] hover:underline whitespace-nowrap shrink-0"
                >
                  الإعدادات والاقتران
                </button>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={isBusy}
                  checked={useSpeakerBridge}
                  onChange={(e) => setUseSpeakerBridge(e.target.checked)}
                  className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                />
                <span>
                  تشغيل الجسر الصوتي التجريبي (مكبر الصوت والميكروفون على Android 12)
                </span>
              </label>

              {state.androidBridge.isOnline &&
                !state.androidBridge.isDefaultDialer &&
                !state.androidBridge.deviceModel.includes('Browser') &&
                !state.androidBridge.deviceName.includes('متصفح') && (
                  <p className="text-[11px] text-amber-700 leading-relaxed pt-1">
                    تنبيه: «المتصل الافتراضي المؤقت (InCallService)» غير مفعّل في تطبيق الهاتف، لذلك سيتوقف الصوت التلقائي للوكيل لمنع التحدث أثناء الرنين.
                  </p>
                )}
            </div>

            {/* Quick Scenario Presets */}
            <div>
              <span className="block text-xs text-slate-500 mb-1.5">نماذج جاهزة للتجربة الفورية:</span>
              <div className="flex flex-wrap gap-1.5">
                {SCENARIO_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={isBusy}
                    onClick={() => applyPreset(preset)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Launch Buttons */}
          <div className="pt-4 border-t border-slate-100 space-y-2.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void dialViaAndroidPhone()}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              {isAndroidCallActive ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Smartphone className="w-4 h-4" />
              )}
              <span>اتصال حقيقي عبر هاتف Android (شريحة يمن موبايل)</span>
            </button>

            <button
              type="button"
              disabled={isBusy}
              onClick={startLiveVoiceCall}
              className="w-full flex items-center justify-center gap-2 rounded-lg border border-[#0F766E]/40 bg-[#0F766E]/5 hover:bg-[#0F766E]/10 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-[#0F766E] transition-colors whitespace-nowrap shrink-0"
            >
              <Mic className="w-3.5 h-3.5" />
              <span>اختبار صوتي مباشر عبر ميكروفون المتصفح</span>
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={startInteractiveCall}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-2 text-xs font-medium text-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Volume2 className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>محادثة تفاعلية بصوت الوكيل</span>
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={runAutonomousCall}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 px-3 py-2 text-xs font-medium text-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                {activeMode === 'autonomous_running' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0F766E]" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" />
                )}
                <span>محاكاة مكالمة آلية</span>
              </button>
            </div>
          </div>
        </section>

        {/* Active Call Console Column (7 cols) */}
        <section className="lg:col-span-7 bg-[#0F172A] text-slate-100 rounded-xl border border-slate-800 flex flex-col justify-between min-h-[540px] overflow-hidden">
          {/* Console Top Header */}
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                {((activeMode === 'live_voice' && liveStatus === 'connected') ||
                  (isAndroidCallActive && androidPhase === 'active')) && (
                  <span className="inline-flex h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                )}
                <h3 className="text-sm font-semibold text-white truncate">
                  {draft.counterpartyName || 'بانتظار تحديد الجهة'}
                </h3>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5">
                <span className="font-mono tabular-nums" dir="ltr">
                  {draft.phone || 'بدون رقم'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {isAndroidCallActive
                    ? PHASE_LABELS[androidPhase]
                    : draft.persona === 'finance'
                      ? 'شؤون مالية وتحصيل'
                      : draft.persona === 'clients'
                        ? 'علاقات العملاء'
                        : 'تنسيق المواعيد'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{draft.direction === 'outbound' ? 'صادرة' : 'واردة'}</span>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:flex items-end gap-0.5 h-5" aria-hidden="true">
                {[0.3, 0.6, 0.9, 0.5, 0.85, 1, 0.7, 0.95, 0.6, 0.4].map((scale, i) => {
                  const active =
                    isCallOngoing ||
                    playingAudioId !== null ||
                    (isAndroidCallActive && androidPhase === 'active');
                  const level = isAndroidCallActive ? 0.55 : audioLevel;
                  const h = active ? Math.max(20, Math.min(100, level * 100 * scale + 18)) : 20;
                  return (
                    <span
                      key={i}
                      style={{ height: `${h}%` }}
                      className={`w-1 rounded-full transition-all duration-100 ${
                        active ? 'bg-emerald-400' : 'bg-slate-700'
                      }`}
                    />
                  );
                })}
              </div>
              <span className="font-mono tabular-nums text-sm font-medium text-slate-200 bg-slate-800/80 px-2.5 py-1 rounded-md border border-slate-700">
                {formatDuration(callSeconds)}
              </span>
            </div>
          </div>

          {/* Android Experimental Audio Notice while call is ongoing */}
          {isAndroidCallActive && useSpeakerBridge && (
            <div className="px-5 py-2 bg-amber-950/50 border-b border-amber-800/40 text-[11px] text-amber-200">
              الوضع الصوتي التجريبي مفعّل: يتم تحويل مكالمة شريحة يمن موبايل إلى مكبر الصوت لالتقاط الردود وبث صوت الوكيل (يتطلب الاختبار الفعلي على الهاتف).
            </div>
          )}

          {/* Transcript / Live Conversation Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-3.5 max-h-[380px]">
            {transcript.length === 0 && activeMode === 'idle' && (
              <div className="h-full flex flex-col items-center justify-center text-center py-10 px-6">
                <div className="w-12 h-12 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center mb-4">
                  <Phone className="w-5 h-5 text-emerald-400" />
                </div>
                <h4 className="text-base font-semibold text-white mb-2">
                  الوكيل {state.agentProfile.agentName} جاهز لإجراء المكالمة
                </h4>
                <p className="text-xs text-slate-400 max-w-md leading-relaxed">
                  أرسل أمر الاتصال إلى هاتف Android 12 المقترن لإجراء المكالمة من شريحة يمن موبايل ورصيدك الحقيقي، أو اختبر صوت الوكيل مباشرة عبر ميكروفون المتصفح.
                </p>
              </div>
            )}

            {activeMode === 'autonomous_running' && (
              <div className="flex flex-col items-center justify-center py-14 text-center gap-3">
                <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
                <p className="text-sm font-medium text-white">
                  جاري تنفيذ المحاكاة الآلية مع {draft.counterpartyName}...
                </p>
              </div>
            )}

            {activeMode === 'live_voice' && liveStatus === 'connecting' && transcript.length === 0 && (
              <div className="flex items-center justify-center py-12 gap-2.5 text-sm text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                <span>جاري فتح قناة الصوت الحية مع الوكيل...</span>
              </div>
            )}

            {transcript.map((turn) => {
              if (turn.speaker === 'system') {
                return (
                  <div
                    key={turn.id}
                    className="flex items-center justify-center gap-2 rounded-lg bg-emerald-950/60 border border-emerald-800/60 px-3 py-2 text-xs text-emerald-300"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{turn.text}</span>
                    <span className="font-mono tabular-nums text-emerald-400/80">
                      {turn.timestamp}
                    </span>
                  </div>
                );
              }

              const isAgent = turn.speaker === 'agent';
              return (
                <div
                  key={turn.id}
                  className={`flex flex-col ${isAgent ? 'items-start' : 'items-end'}`}
                >
                  <div className="flex items-center gap-2 text-[11px] text-slate-400 mb-1">
                    <span>
                      {isAgent
                        ? `الوكيل ${state.agentProfile.agentName}`
                        : draft.counterpartyName || 'الطرف الآخر'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{turn.timestamp}</span>
                  </div>
                  <div
                    className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      isAgent
                        ? 'bg-slate-800 border border-slate-700 text-slate-100'
                        : 'bg-[#0F766E] text-white'
                    }`}
                  >
                    <p>{turn.text}</p>
                    {isAgent && turn.audioBase64 && (
                      <button
                        type="button"
                        onClick={() => playWavBase64(turn.audioBase64!, turn.id)}
                        className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300 hover:text-emerald-200"
                      >
                        <Play className="w-3 h-3" />
                        <span>
                          {playingAudioId === turn.id ? 'جاري التشغيل...' : 'تشغيل الصوت'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {liveUserCaption && (
              <div className="flex flex-col items-end">
                <div className="text-[11px] text-slate-400 mb-1">
                  {draft.counterpartyName || 'الطرف الآخر'} (الآن)
                </div>
                <div className="max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed bg-[#0F766E]/80 text-white">
                  {liveUserCaption}
                </div>
              </div>
            )}

            {liveAgentCaption && (
              <div className="flex flex-col items-start">
                <div className="text-[11px] text-emerald-400 mb-1">
                  الوكيل {state.agentProfile.agentName} (يتحدث الآن)
                </div>
                <div className="max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed bg-slate-800 border border-emerald-700/50 text-slate-100">
                  {liveAgentCaption}
                </div>
              </div>
            )}

            {isAiReplying && (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                <span>الوكيل يتحدث ويفحص الجدول...</span>
              </div>
            )}

            <div ref={transcriptEndRef} />
          </div>

          {/* Console Footer Controls */}
          <div className="px-5 py-3.5 bg-slate-900/90 border-t border-slate-800 space-y-3">
            {actionsExecuted.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-300">
                <span className="font-medium text-emerald-400">إجراءات منفذة:</span>
                <span>{actionsExecuted.join(' · ')}</span>
              </div>
            )}

            {isAndroidCallActive ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-300">
                  الحالة من الهاتف: <strong className="text-white">{PHASE_LABELS[androidPhase]}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => void hangupAndroidCall()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="w-3.5 h-3.5" />
                  <span>إنهاء المكالمة على الهاتف</span>
                </button>
              </div>
            ) : isCallOngoing ? (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <form
                  onSubmit={sendInteractiveCounterpartyReply}
                  className="flex-1 flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={counterpartyInput}
                    onChange={(e) => setCounterpartyInput(e.target.value)}
                    placeholder={
                      activeMode === 'live_voice'
                        ? 'تحدث بالميكروفون أو اكتب رسالة للوكيل...'
                        : 'اكتب رد الطرف الآخر هنا (مثال: يناسبني غداً الساعة 2 عصراً)...'
                    }
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={isAiReplying || !counterpartyInput.trim()}
                    className="inline-flex items-center justify-center rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-40 px-3 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activeMode === 'live_voice' && (
                    <>
                      {isAgentSpeaking && (
                        <button
                          type="button"
                          onClick={() => {
                            playerRef.current?.interrupt();
                            echoTailUntilRef.current = 0;
                            openingGraceUntilRef.current = 0;
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-950/70 px-3 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-900/70 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Mic className="w-3.5 h-3.5" />
                          <span>مقاطعة والتحدث الآن</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setEchoGuard((v) => !v)}
                        title="عند التفعيل يمنع صدى السماعات من قطع صوت الوكيل؛ أوقفه إذا كنت تستخدم سماعات رأس"
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          echoGuard
                            ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                            : 'border-emerald-700 bg-emerald-950/50 text-emerald-300'
                        }`}
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>{echoGuard ? 'حماية الصدى: مفعّلة' : 'وضع السماعات: حر'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsMicMuted((m) => !m)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          isMicMuted
                            ? 'border-amber-600 bg-amber-950/60 text-amber-200'
                            : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                        }`}
                      >
                        {isMicMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                        <span>{isMicMuted ? 'إلغاء الكتم' : 'كتم الميكروفون'}</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={endAndSaveActiveCall}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
                  >
                    <PhoneOff className="w-3.5 h-3.5" />
                    <span>إنهاء وحفظ</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4 text-xs text-slate-400">
                <span>
                  الصوت النشط: {state.agentProfile.voiceName} · الأسلوب:{' '}
                  {state.agentProfile.dialectStyle}
                </span>
                {savedCallId && (
                  <button
                    type="button"
                    onClick={() => onOpenCallLog(savedCallId)}
                    className="text-emerald-400 hover:text-emerald-300 font-medium underline whitespace-nowrap shrink-0"
                  >
                    عرض المكالمة في السجل
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
