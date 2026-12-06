import { WebSocket } from 'ws';
import { LiveServerMessage, Modality } from '@google/genai';
import { store } from './store.ts';
import {
  agentToolDeclarations,
  buildAgentSystemInstruction,
  executeAgentToolCall,
  liveAi,
} from './geminiService.ts';
import { detectYemenCarrier, isValidDialablePhone } from './telephony.ts';
import type {
  AgentPersona,
  AndroidCallPhase,
  CallDirection,
  CallLog,
} from '../src/types.ts';

export type AnswerSource = 'incall_service' | 'manual_web' | 'telephony_fallback';

export function isConfirmedAnswer(meta: {
  answerConfirmed?: boolean;
  answerSource?: string;
}): boolean {
  return (
    meta.answerConfirmed === true &&
    (meta.answerSource === 'incall_service' || meta.answerSource === 'manual_web')
  );
}

interface PendingCallContext {
  callId: string;
  persona: AgentPersona;
  direction: CallDirection;
  counterpartyName: string;
  phone: string;
  dialablePhone: string;
  objective: string;
  contactId?: string;
  experimentalSpeakerBridge: boolean;
  startedAtMs: number;
  answeredAtMs?: number;
}

export class AndroidBridgeManager {
  private deviceWs: WebSocket | null = null;
  private uiClients = new Set<WebSocket>();
  private activeCall: PendingCallContext | null = null;
  private liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
  private inputBuffer = '';
  private outputBuffer = '';

  getActiveCallSnapshot(): Readonly<PendingCallContext> | null {
    return this.activeCall ? { ...this.activeCall } : null;
  }

  hasActiveLiveSession(): boolean {
    return this.liveSession !== null;
  }

  registerUiClient(ws: WebSocket): void {
    this.uiClients.add(ws);
    ws.on('close', () => {
      this.uiClients.delete(ws);
    });
    // Push immediate current bridge snapshot
    this.sendToUi(ws, {
      type: 'bridge:state',
      state: store.getState(),
      activeCall: this.activeCall,
    });
  }

  private sendToUi(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  broadcastUi(payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const client of this.uiClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  isDeviceConnected(): boolean {
    return this.deviceWs !== null && this.deviceWs.readyState === WebSocket.OPEN;
  }

  disconnectDevice(): void {
    this.closeLiveSession();
    if (this.deviceWs) {
      try {
        this.deviceWs.close(1000, 'Device unpaired');
      } catch {
        // ignore
      }
      this.deviceWs = null;
    }
    this.activeCall = null;
    store.updateAndroidRuntimeStatus({
      isOnline: false,
      activeCallId: null,
      activeCallPhase: 'idle',
      activeCallPhone: null,
    });
    this.broadcastUi({ type: 'bridge:state', state: store.getState() });
  }

  attachDeviceSocket(ws: WebSocket): void {
    if (this.deviceWs && this.deviceWs !== ws) {
      try {
        this.deviceWs.close(1000, 'Replaced by newer companion session');
      } catch {
        // ignore
      }
    }
    this.deviceWs = ws;
    store.updateAndroidRuntimeStatus({
      isOnline: true,
      lastSeenAt: new Date().toISOString(),
    });
    this.broadcastUi({ type: 'bridge:state', state: store.getState() });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          deviceName?: string;
          deviceModel?: string;
          androidVersion?: string;
          simNumber?: string;
          simCarrier?: string;
          isDefaultDialer?: boolean;
          reliableAnswerDetection?: boolean;
          hasCallPermissions?: boolean;
          hasAudioPermissions?: boolean;
          callId?: string;
          phase?: AndroidCallPhase;
          reason?: string;
          durationSeconds?: number;
          answerConfirmed?: boolean;
          answerSource?: string;
          pcm16kBase64?: string;
        };

        if (msg.type === 'device:hello' || msg.type === 'device:heartbeat') {
          const dialerActive =
            typeof msg.reliableAnswerDetection === 'boolean'
              ? msg.reliableAnswerDetection
              : msg.isDefaultDialer;
          store.updateAndroidRuntimeStatus({
            isOnline: true,
            lastSeenAt: new Date().toISOString(),
            ...(typeof dialerActive === 'boolean' ? { isDefaultDialer: dialerActive } : {}),
            ...(typeof msg.hasCallPermissions === 'boolean'
              ? { hasCallPermissions: msg.hasCallPermissions }
              : {}),
            ...(typeof msg.hasAudioPermissions === 'boolean'
              ? { hasAudioPermissions: msg.hasAudioPermissions }
              : {}),
            ...(msg.deviceName ? { deviceName: msg.deviceName } : {}),
            ...(msg.deviceModel ? { deviceModel: msg.deviceModel } : {}),
            ...(msg.androidVersion ? { androidVersion: msg.androidVersion } : {}),
            ...(msg.simCarrier ? { simCarrier: msg.simCarrier } : {}),
            ...(msg.simNumber ? { simNumber: msg.simNumber } : {}),
          });
          this.broadcastUi({ type: 'bridge:state', state: store.getState() });
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'server:ack', timestamp: new Date().toISOString() }));
          }
          return;
        }

        if (msg.type === 'call:state') {
          await this.handleDeviceCallState(msg.callId, msg.phase || 'idle', {
            reason: msg.reason,
            durationSeconds: msg.durationSeconds,
            answerConfirmed: msg.answerConfirmed,
            answerSource: msg.answerSource,
          });
          return;
        }

        if (msg.type === 'audio:in' && msg.pcm16kBase64 && this.liveSession) {
          this.liveSession.sendRealtimeInput({
            audio: { data: msg.pcm16kBase64, mimeType: 'audio/pcm;rate=16000' },
          });
        }
      } catch (err) {
        console.error('Android bridge message error:', err);
      }
    });

    ws.on('close', () => {
      if (this.deviceWs === ws) {
        this.deviceWs = null;
        this.closeLiveSession();
        if (this.activeCall) {
          const orphanedCallId = this.activeCall.callId;
          const hadAnswered = Boolean(this.activeCall.answeredAtMs);
          const calcDuration = hadAnswered
            ? Math.max(1, Math.round((Date.now() - (this.activeCall.answeredAtMs || Date.now())) / 1000))
            : 0;
          store.updateCallLog(orphanedCallId, {
            status: hadAnswered ? 'completed' : 'missed',
            durationSeconds: calcDuration,
            outcome: 'انقطع اتصال الهاتف بالخادم أثناء المكالمة',
          });
          this.activeCall = null;
        }
        store.updateAndroidRuntimeStatus({
          isOnline: false,
          lastSeenAt: new Date().toISOString(),
          activeCallId: null,
          activeCallPhase: 'idle',
          activeCallPhone: null,
        });
        this.broadcastUi({ type: 'bridge:state', state: store.getState() });
      }
    });
  }

  async dispatchOutboundDial(params: {
    toPhone: string;
    counterpartyName: string;
    persona: AgentPersona;
    objective: string;
    contactId?: string;
    experimentalSpeakerBridge?: boolean;
  }): Promise<{ callLog: CallLog; commandSent: boolean }> {
    const bridge = store.getState().androidBridge;
    if (!bridge.paired) {
      throw new Error('لم يتم اقتران هاتف Android بعد. يرجى إقران هاتفك أولاً من صفحة «إعدادات الوكيل».');
    }
    if (!this.isDeviceConnected() || !this.deviceWs) {
      throw new Error(
        'تطبيق Android المرافق غير متصل الآن بالخادم. افتح تطبيق «جسر مرسال» على هاتفك وتأكد من تفعيل الخدمة.'
      );
    }
    if (!isValidDialablePhone(params.toPhone)) {
      throw new Error('صيغة رقم الهاتف غير صحيحة.');
    }

    const detected = detectYemenCarrier(params.toPhone, 'yemen_mobile');
    const useSpeakerBridge =
      typeof params.experimentalSpeakerBridge === 'boolean'
        ? params.experimentalSpeakerBridge
        : bridge.experimentalSpeakerBridge;

    const callLog = store.addCallLog({
      direction: 'outbound',
      mode: 'android_sim',
      persona: params.persona,
      carrier: detected.carrier,
      counterpartyName: params.counterpartyName.trim() || detected.normalizedPhone,
      phone: detected.normalizedPhone,
      objective: params.objective.trim() || 'التواصل وتنسيق الموعد عبر الهاتف.',
      contactId: params.contactId,
      status: 'active',
      startedAt: new Date().toISOString(),
      durationSeconds: 0,
      transcript: [
        {
          id: `sys-cmd-${Date.now()}`,
          speaker: 'system',
          text: `تم إرسال أمر الاتصال إلى هاتف Android (${bridge.deviceName || 'جهازك'}) لطلب ${detected.dialable} عبر شريحة يمن موبايل.`,
          timestamp: '00:00',
        },
      ],
      summary: `تم إرسال أمر الاتصال بالرقم ${detected.normalizedPhone} إلى هاتف Android.`,
      outcome: 'بانتظار استجابة الهاتف',
      actionsTaken: [],
    });

    this.activeCall = {
      callId: callLog.id,
      persona: params.persona,
      direction: 'outbound',
      counterpartyName: callLog.counterpartyName,
      phone: callLog.phone,
      dialablePhone: detected.dialable,
      objective: callLog.objective,
      contactId: params.contactId,
      experimentalSpeakerBridge: useSpeakerBridge,
      startedAtMs: Date.now(),
    };

    store.updateAndroidRuntimeStatus({
      activeCallId: callLog.id,
      activeCallPhase: 'command_sent',
      activeCallPhone: detected.normalizedPhone,
    });

    this.deviceWs.send(
      JSON.stringify({
        type: 'command:dial',
        callId: callLog.id,
        toPhone: detected.dialable,
        displayPhone: detected.normalizedPhone,
        counterpartyName: callLog.counterpartyName,
        experimentalSpeakerBridge: useSpeakerBridge,
      })
    );

    this.broadcastUi({
      type: 'bridge:call_state',
      callId: callLog.id,
      phase: 'command_sent',
      callLog,
      state: store.getState(),
    });

    return { callLog, commandSent: true };
  }

  sendHangupCommand(callId?: string): boolean {
    if (!this.isDeviceConnected() || !this.deviceWs) {
      return false;
    }
    const targetId = callId || this.activeCall?.callId || '';
    this.deviceWs.send(
      JSON.stringify({
        type: 'command:hangup',
        callId: targetId,
      })
    );
    return true;
  }

  private elapsedTimestamp(): string {
    const start = this.activeCall?.startedAtMs || Date.now();
    const sec = Math.max(0, Math.round((Date.now() - start) / 1000));
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  private flushTranscriptBuffers(callId: string): void {
    const ts = this.elapsedTimestamp();
    if (this.inputBuffer.trim()) {
      const turn = {
        id: `and-u-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        speaker: 'counterparty' as const,
        text: this.inputBuffer.trim(),
        timestamp: ts,
      };
      store.appendTranscriptTurn(callId, turn);
      this.broadcastUi({ type: 'bridge:transcript_commit', callId, turn });
      this.inputBuffer = '';
    }
    if (this.outputBuffer.trim()) {
      const turn = {
        id: `and-a-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        speaker: 'agent' as const,
        text: this.outputBuffer.trim(),
        timestamp: ts,
      };
      store.appendTranscriptTurn(callId, turn);
      this.broadcastUi({ type: 'bridge:transcript_commit', callId, turn });
      this.outputBuffer = '';
    }
  }

  async handleDeviceCallState(
    callId: string | undefined,
    phase: AndroidCallPhase,
    meta: {
      reason?: string;
      durationSeconds?: number;
      answerConfirmed?: boolean;
      answerSource?: string;
    } = {}
  ): Promise<void> {
    const targetCallId = callId || this.activeCall?.callId || store.getState().androidBridge.activeCallId;
    if (!targetCallId) return;

    const ts = this.elapsedTimestamp();
    const statusLabels: Record<AndroidCallPhase, string> = {
      idle: 'جاهز',
      command_sent: 'تم استلام أمر الاتصال على الهاتف',
      dialing: meta.reason
        ? `جاري طلب الرقم عبر شريحة يمن موبايل... (${meta.reason})`
        : 'جاري طلب الرقم عبر شريحة يمن موبايل...',
      ringing: 'الهاتف يرن لدى الطرف الآخر (بانتظار الرد)...',
      active: 'تم تأكيد رد الطرف الآخر على المكالمة (متصل الآن)',
      disconnected: 'انتهت المكالمة الهاتفية',
      failed: meta.reason ? `تعذر إتمام المكالمة: ${meta.reason}` : 'تعذر إجراء المكالمة من الهاتف',
    };

    // Guard: NEVER allow dialing/ringing/unconfirmed telephony_fallback OFFHOOK to trigger 'active' audio
    if (phase === 'active') {
      if (!isConfirmedAnswer(meta)) {
        this.closeLiveSession();
        const rejectionMsg =
          'تم تجاهل إشارة اتصال غير مؤكدة (بدون STATE_ACTIVE من InCallService أو تأكيد يدوي) لمنع تحدث الوكيل أثناء الرنين.';
        store.appendTranscriptTurn(targetCallId, {
          id: `sys-rej-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          speaker: 'system',
          text: rejectionMsg,
          timestamp: ts,
        });
        this.broadcastUi({
          type: 'bridge:error',
          callId: targetCallId,
          message: rejectionMsg,
          state: store.getState(),
        });
        return;
      }

      store.updateAndroidRuntimeStatus({
        activeCallId: targetCallId,
        activeCallPhase: 'active',
      });

      store.appendTranscriptTurn(targetCallId, {
        id: `sys-ph-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        speaker: 'system',
        text: statusLabels.active,
        timestamp: ts,
      });

      if (this.activeCall && this.activeCall.callId === targetCallId) {
        const firstConfirmation = !this.activeCall.answeredAtMs;
        if (firstConfirmation) {
          this.activeCall.answeredAtMs = Date.now();
        }
        if (firstConfirmation && this.activeCall.experimentalSpeakerBridge && !this.liveSession) {
          await this.startExperimentalGeminiLiveForCall(this.activeCall);
        }
      }

      this.broadcastUi({
        type: 'bridge:call_state',
        callId: targetCallId,
        phase: 'active',
        callLog: store.getCallLog(targetCallId),
        state: store.getState(),
      });
      return;
    }

    // Never leave a live audio session running during dialing, ringing, command_sent, or idle
    if (phase === 'command_sent' || phase === 'dialing' || phase === 'ringing' || phase === 'idle') {
      this.closeLiveSession();
    }

    store.updateAndroidRuntimeStatus({
      activeCallId: phase === 'disconnected' || phase === 'failed' || phase === 'idle' ? null : targetCallId,
      activeCallPhase: phase,
      ...(phase === 'disconnected' || phase === 'failed' || phase === 'idle'
        ? { activeCallPhone: null }
        : {}),
    });

    store.appendTranscriptTurn(targetCallId, {
      id: `sys-ph-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      speaker: 'system',
      text: statusLabels[phase] || phase,
      timestamp: ts,
    });

    if (phase === 'disconnected' || phase === 'failed') {
      this.flushTranscriptBuffers(targetCallId);
      this.closeLiveSession();

      const calcDuration =
        typeof meta.durationSeconds === 'number'
          ? meta.durationSeconds
          : this.activeCall?.answeredAtMs
            ? Math.max(1, Math.round((Date.now() - this.activeCall.answeredAtMs) / 1000))
            : 0;

      const existing = store.getCallLog(targetCallId);
      store.updateCallLog(targetCallId, {
        status: phase === 'failed' ? 'missed' : 'completed',
        durationSeconds: calcDuration,
        outcome:
          phase === 'failed'
            ? statusLabels.failed
            : existing?.actionsTaken.length
              ? existing.actionsTaken[0]
              : 'مكتملة عبر شريحة الهاتف',
        summary:
          phase === 'failed'
            ? statusLabels.failed
            : existing?.actionsTaken.length
              ? `تمت المكالمة عبر هاتف Android وتنفيذ: ${existing.actionsTaken.join('، ')}`
              : `تم إجراء المكالمة عبر شريحة يمن موبايل (${calcDuration} ثانية).`,
      });
      this.activeCall = null;
    }

    this.broadcastUi({
      type: 'bridge:call_state',
      callId: targetCallId,
      phase,
      callLog: store.getCallLog(targetCallId),
      state: store.getState(),
    });
  }

  private async startExperimentalGeminiLiveForCall(call: PendingCallContext): Promise<void> {
    this.closeLiveSession();
    const key = process.env.GEMINI_API_KEY;
    if (!key || key === 'MY_GEMINI_API_KEY') {
      this.broadcastUi({
        type: 'bridge:error',
        callId: call.callId,
        message: 'مفتاح GEMINI_API_KEY غير مضبوط في الخادم.',
      });
      return;
    }

    try {
      const profile = store.getState().agentProfile;
      const systemInstruction = buildAgentSystemInstruction({
        persona: call.persona,
        direction: call.direction,
        counterpartyName: call.counterpartyName,
        phone: call.phone,
        objective: call.objective,
      });

      this.inputBuffer = '';
      this.outputBuffer = '';

      this.liveSession = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: profile.voiceName || 'Zephyr' },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          tools: [{ functionDeclarations: agentToolDeclarations }],
          systemInstruction,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const sc = message.serverContent;

            for (const part of sc?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data && this.deviceWs?.readyState === WebSocket.OPEN) {
                this.deviceWs.send(
                  JSON.stringify({
                    type: 'audio:out',
                    callId: call.callId,
                    pcm24kBase64: part.inlineData.data,
                  })
                );
              }
            }

            if (sc?.interrupted && this.deviceWs?.readyState === WebSocket.OPEN) {
              this.deviceWs.send(JSON.stringify({ type: 'audio:interrupted', callId: call.callId }));
              this.flushTranscriptBuffers(call.callId);
            }

            if (sc?.inputTranscription?.text) {
              if (this.outputBuffer.trim()) {
                this.flushTranscriptBuffers(call.callId);
              }
              this.inputBuffer += sc.inputTranscription.text;
              this.broadcastUi({
                type: 'bridge:caption',
                callId: call.callId,
                speaker: 'counterparty',
                text: this.inputBuffer,
              });
            }

            if (sc?.outputTranscription?.text) {
              if (this.inputBuffer.trim()) {
                this.flushTranscriptBuffers(call.callId);
              }
              this.outputBuffer += sc.outputTranscription.text;
              this.broadcastUi({
                type: 'bridge:caption',
                callId: call.callId,
                speaker: 'agent',
                text: this.outputBuffer,
              });
            }

            if (sc?.turnComplete) {
              this.flushTranscriptBuffers(call.callId);
            }

            const calls = message.toolCall?.functionCalls;
            if (calls && calls.length > 0 && this.liveSession) {
              const functionResponses = calls.map((fnCall) => {
                const exec = executeAgentToolCall(
                  fnCall.name ?? '',
                  fnCall.args as Record<string, unknown> | undefined,
                  {
                    phone: call.phone,
                    counterpartyName: call.counterpartyName,
                    contactId: call.contactId,
                  }
                );
                if (exec.actionSummary) {
                  const existing = store.getCallLog(call.callId);
                  if (existing) {
                    const updatedActions = Array.from(
                      new Set([...existing.actionsTaken, exec.actionSummary])
                    );
                    store.updateCallLog(call.callId, { actionsTaken: updatedActions });
                  }
                  const sysTurn = {
                    id: `and-sys-${Date.now()}`,
                    speaker: 'system' as const,
                    text: exec.actionSummary,
                    timestamp: this.elapsedTimestamp(),
                  };
                  store.appendTranscriptTurn(call.callId, sysTurn);
                  this.broadcastUi({
                    type: 'bridge:tool_executed',
                    callId: call.callId,
                    actionSummary: exec.actionSummary,
                    turn: sysTurn,
                    state: store.getState(),
                  });
                }
                return {
                  id: fnCall.id,
                  name: fnCall.name ?? '',
                  response: exec.toolResponse,
                };
              });

              this.liveSession.sendToolResponse({ functionResponses });
            }
          },
          onerror: (err) => {
            console.error('Android Bridge Gemini Live error:', err);
            this.broadcastUi({
              type: 'bridge:error',
              callId: call.callId,
              message: 'حدث خطأ في قناة Gemini Live أثناء المكالمة الهاتفية.',
            });
          },
        },
      });

      this.liveSession.sendRealtimeInput({
        text: 'الطرف الآخر رد على المكالمة الآن. رحب به وعرف بنفسك باختصار واذكر سبب الاتصال.',
      });
    } catch (err) {
      console.error('Failed to start Gemini Live for Android call:', err);
      this.broadcastUi({
        type: 'bridge:error',
        callId: call.callId,
        message: 'تعذر بدء جلسة الصوت التجريبية مع Gemini Live.',
      });
    }
  }

  private closeLiveSession(): void {
    if (this.liveSession) {
      try {
        this.liveSession.close();
      } catch {
        // ignore
      }
      this.liveSession = null;
    }
    this.inputBuffer = '';
    this.outputBuffer = '';
  }
}

export const androidBridgeManager = new AndroidBridgeManager();
