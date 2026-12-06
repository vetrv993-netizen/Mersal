import React, { useRef, useState } from 'react';
import { CheckCircle2, Loader2, Play, Search, Volume2 } from 'lucide-react';
import type { AgentPersona, AppState } from '../types';

interface CallLogsViewProps {
  state: AppState;
  selectedCallId: string | null;
  onSelectCall: (id: string) => void;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const PERSONA_LABELS: Record<AgentPersona, string> = {
  scheduler: 'تنسيق المواعيد',
  clients: 'علاقات العملاء',
  finance: 'الشؤون المالية',
};

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export const CallLogsView: React.FC<CallLogsViewProps> = ({
  state,
  selectedCallId,
  onSelectCall,
  adminFetch,
}) => {
  const [personaFilter, setPersonaFilter] = useState<'all' | AgentPersona>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingTtsId, setLoadingTtsId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const filteredLogs = state.callLogs
    .filter((c) => (personaFilter === 'all' ? true : c.persona === personaFilter))
    .filter((c) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        c.counterpartyName.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q) ||
        c.objective.toLowerCase().includes(q)
      );
    });

  const activeCall =
    filteredLogs.find((c) => c.id === selectedCallId) || filteredLogs[0] || null;

  const playTurnAudio = async (turnId: string, text: string, cachedBase64?: string) => {
    setTtsError(null);
    if (audioRef.current) {
      audioRef.current.pause();
    }

    const startPlayback = (b64: string) => {
      const audio = new Audio(`data:audio/wav;base64,${b64}`);
      audioRef.current = audio;
      setPlayingId(turnId);
      audio.onended = () => setPlayingId(null);
      audio.onerror = () => setPlayingId(null);
      void audio.play();
    };

    if (cachedBase64) {
      startPlayback(cachedBase64);
      return;
    }

    setLoadingTtsId(turnId);
    try {
      const res = await adminFetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceName: state.agentProfile.voiceName,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || 'تعذر توليد الصوت.');
      }
      startPlayback(data.audioBase64);
    } catch (err) {
      setTtsError(err instanceof Error ? err.message : 'تعذر تشغيل الصوت.');
    } finally {
      setLoadingTtsId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'scheduler', 'clients', 'finance'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setPersonaFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                personaFilter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'all' ? 'كل المكالمات' : PERSONA_LABELS[tab]}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث في السجل والتفريغ..."
            className="w-64 rounded-lg border border-slate-200 bg-slate-50 pr-9 pl-3 py-1.5 text-xs text-slate-900 focus:border-[#0F766E] focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {ttsError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {ttsError}
        </div>
      )}

      {filteredLogs.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl py-16 px-6 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">لا توجد مكالمات مسجلة مطابقة</p>
          <p className="text-xs text-slate-500">
            ابدأ مكالمة صوتية حية أو مكالمة آلية من مركز المكالمات ليظهر التفريغ النصي والملخص هنا.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Call List (5 cols) */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {filteredLogs.map((call) => {
              const isSelected = activeCall?.id === call.id;
              return (
                <button
                  key={call.id}
                  type="button"
                  onClick={() => onSelectCall(call.id)}
                  className={`w-full text-right p-4 transition-colors ${
                    isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-slate-900 truncate">
                      {call.counterpartyName}
                    </span>
                    <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                      {formatDuration(call.durationSeconds)}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">
                    <span>{call.direction === 'outbound' ? 'صادرة' : 'واردة'}</span>
                    {call.mode === 'android_sim' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>هاتف Android</span>
                      </>
                    )}
                    {call.carrier && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{call.carrier === 'yemen_mobile' ? 'يمن موبايل' : 'سبأفون'}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{PERSONA_LABELS[call.persona]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{call.outcome}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-2 line-clamp-2 leading-relaxed">
                    {call.summary}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Selected Call Detail & Transcript (7 cols) */}
          {activeCall && (
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div className="border-b border-slate-100 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-slate-900">
                    {activeCall.counterpartyName}
                  </h3>
                  <span className="text-xs font-semibold text-[#0F766E]">
                    {activeCall.outcome}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                  <span className="font-mono tabular-nums" dir="ltr">
                    {activeCall.phone || 'بدون رقم'}
                  </span>
                  {activeCall.carrier && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {activeCall.carrier === 'yemen_mobile' ? 'يمن موبايل' : 'سبأفون'}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{PERSONA_LABELS[activeCall.persona]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    المدة {formatDuration(activeCall.durationSeconds)}
                  </span>
                </div>
                <p className="text-sm text-slate-700 mt-3 leading-relaxed">
                  {activeCall.summary}
                </p>

                {activeCall.actionsTaken.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-slate-100 space-y-1.5">
                    <div className="text-xs font-semibold text-slate-700">
                      الإجراءات المنفذة تلقائياً:
                    </div>
                    {activeCall.actionsTaken.map((act, i) => (
                      <div
                        key={i}
                        className="flex items-center gap-1.5 text-xs text-emerald-700"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{act}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Transcript */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-700">التفريغ النصي والصوتي</h4>
                  <span className="text-xs text-slate-400">
                    {activeCall.transcript.length} مقاطع
                  </span>
                </div>

                <div className="space-y-3 max-h-[420px] overflow-y-auto pl-1">
                  {activeCall.transcript.map((turn) => {
                    if (turn.speaker === 'system') {
                      return (
                        <div
                          key={turn.id}
                          className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800"
                        >
                          {turn.text}
                        </div>
                      );
                    }
                    const isAgent = turn.speaker === 'agent';
                    return (
                      <div
                        key={turn.id}
                        className={`rounded-xl p-3.5 border ${
                          isAgent
                            ? 'bg-slate-50 border-slate-200'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="text-xs font-semibold text-slate-800">
                            {isAgent
                              ? `الوكيل ${state.agentProfile.agentName}`
                              : activeCall.counterpartyName}
                          </span>
                          <div className="flex items-center gap-2">
                            {isAgent && (
                              <button
                                type="button"
                                disabled={loadingTtsId === turn.id}
                                onClick={() =>
                                  playTurnAudio(turn.id, turn.text, turn.audioBase64)
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F766E] hover:underline"
                              >
                                {loadingTtsId === turn.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : playingId === turn.id ? (
                                  <Volume2 className="w-3 h-3" />
                                ) : (
                                  <Play className="w-3 h-3" />
                                )}
                                <span>
                                  {playingId === turn.id ? 'جاري التشغيل' : 'استماع'}
                                </span>
                              </button>
                            )}
                            <span className="font-mono tabular-nums text-[11px] text-slate-400">
                              {turn.timestamp}
                            </span>
                          </div>
                        </div>
                        <p className="text-sm text-slate-700 leading-relaxed">{turn.text}</p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
