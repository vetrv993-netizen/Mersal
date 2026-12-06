import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  FileAudio,
  Lock,
  LogOut,
  Menu,
  PhoneCall,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import type { AndroidCallPhase, AppState, TranscriptTurn } from './types';
import { CallStudioView, type CallDraft } from './components/CallStudioView';
import { AppointmentsView } from './components/AppointmentsView';
import { ClientsFinanceView } from './components/ClientsFinanceView';
import { CallLogsView } from './components/CallLogsView';
import { AgentSettingsView } from './components/AgentSettingsView';
import { PhoneCompanionView } from './components/PhoneCompanionView';

type TabId = 'studio' | 'appointments' | 'clients_finance' | 'logs' | 'settings';
type AuthPhase = 'checking' | 'setup_required' | 'login_required' | 'authenticated';

export interface BridgeUiEvent {
  type:
    | 'bridge:state'
    | 'bridge:call_state'
    | 'bridge:caption'
    | 'bridge:transcript_commit'
    | 'bridge:tool_executed'
    | 'bridge:error';
  callId?: string;
  phase?: AndroidCallPhase;
  speaker?: 'agent' | 'counterparty';
  text?: string;
  turn?: TranscriptTurn;
  actionSummary?: string;
  message?: string;
  state?: AppState;
  receivedAt: number;
}

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'studio', label: 'مركز المكالمات', icon: PhoneCall },
  { id: 'appointments', label: 'المواعيد والجدول', icon: CalendarDays },
  { id: 'clients_finance', label: 'العملاء والمالية', icon: Users },
  { id: 'logs', label: 'سجل الاتصالات', icon: FileAudio },
  { id: 'settings', label: 'إعدادات الوكيل', icon: SlidersHorizontal },
];

export default function App() {
  const initialSearchParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const [phoneBridgeMode, setPhoneBridgeMode] = useState<boolean>(
    initialSearchParams?.get('mode') === 'phone'
  );
  const [phonePairCode, setPhonePairCode] = useState<string>(
    initialSearchParams?.get('pair') || ''
  );

  // Admin session token stays strictly in React memory (never localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const adminTokenRef = useRef<string | null>(null);
  const [authPhase, setAuthPhase] = useState<AuthPhase>('checking');
  const [authPassword, setAuthPassword] = useState('');
  const [authConfirmPassword, setAuthConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>('studio');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [state, setState] = useState<AppState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [lastBridgeEvent, setLastBridgeEvent] = useState<BridgeUiEvent | null>(null);

  const [callDraft, setCallDraft] = useState<CallDraft>({
    persona: 'scheduler',
    direction: 'outbound',
    counterpartyName: 'استقبال عيادة الصفوة',
    phone: '+967 772 234 560',
    objective: 'التنسيق لحجز موعد فحص واستشارة غداً بعد الظهر وتأكيد الوقت المناسب في الجدول.',
  });

  useEffect(() => {
    adminTokenRef.current = adminToken;
  }, [adminToken]);

  const handleSessionExpired = useCallback(() => {
    adminTokenRef.current = null;
    setAdminToken(null);
    setState(null);
    setAuthPhase('login_required');
  }, []);

  const adminFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers);
      const token = adminTokenRef.current;
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401) {
        handleSessionExpired();
      }
      return res;
    },
    [handleSessionExpired]
  );

  const checkAuthStatus = useCallback(async () => {
    if (phoneBridgeMode) return;
    setAuthPhase('checking');
    setAuthError(null);
    try {
      const headers: Record<string, string> = {};
      if (adminTokenRef.current) {
        headers.Authorization = `Bearer ${adminTokenRef.current}`;
      }
      const res = await fetch('/api/auth/status', { headers });
      const data = (await res.json()) as {
        requiresSetup?: boolean;
        authenticated?: boolean;
      };
      if (data.authenticated && adminTokenRef.current) {
        setAuthPhase('authenticated');
      } else if (data.requiresSetup) {
        setAuthPhase('setup_required');
      } else {
        setAuthPhase('login_required');
      }
    } catch {
      setAuthError('تعذر التحقق من حالة الخادم.');
      setAuthPhase('login_required');
    }
  }, [phoneBridgeMode]);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  const fetchState = useCallback(async () => {
    if (!adminTokenRef.current) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await adminFetch('/api/state');
      if (res.status === 401) return;
      if (!res.ok) throw new Error('تعذر تحميل بيانات الوكيل من الخادم.');
      const data = (await res.json()) as AppState;
      setState(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'خطأ في الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    if (authPhase === 'authenticated' && adminToken && !phoneBridgeMode) {
      void fetchState();
    }
  }, [authPhase, adminToken, phoneBridgeMode, fetchState]);

  // Live subscription to Android 12 companion bridge events (authenticated via first-message JSON)
  useEffect(() => {
    if (authPhase !== 'authenticated' || !adminToken || phoneBridgeMode) {
      return;
    }

    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (closed || !adminTokenRef.current) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/bridge-ui`);

      ws.onopen = () => {
        if (ws && adminTokenRef.current) {
          ws.send(JSON.stringify({ type: 'auth', adminToken: adminTokenRef.current }));
        }
      };

      ws.onmessage = (event) => {
        try {
          const pkt = JSON.parse(event.data) as
            | { type: 'auth:ok'; state?: undefined }
            | Omit<BridgeUiEvent, 'receivedAt'>;
          if (pkt.type === 'auth:ok') {
            return;
          }
          if (pkt.state) {
            setState(pkt.state);
          }
          setLastBridgeEvent({ ...pkt, receivedAt: Date.now() });
        } catch {
          // ignore malformed bridge packet
        }
      };

      ws.onclose = (ev) => {
        if (ev.code === 4001) {
          handleSessionExpired();
          return;
        }
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [authPhase, adminToken, phoneBridgeMode, handleSessionExpired]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    if (authPhase === 'setup_required') {
      if (authPassword.trim().length < 8) {
        setAuthError('يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
        return;
      }
      if (authPassword !== authConfirmPassword) {
        setAuthError('كلمتا المرور غير متطابقتين.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = authPhase === 'setup_required' ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: authPassword }),
      });
      const data = (await res.json()) as { adminToken?: string; error?: string };
      if (!res.ok || !data.adminToken) {
        throw new Error(data.error || 'تعذر التحقق من كلمة المرور.');
      }

      adminTokenRef.current = data.adminToken;
      setAdminToken(data.adminToken);
      setAuthPassword('');
      setAuthConfirmPassword('');
      setAuthPhase('authenticated');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'حدث خطأ أثناء تسجيل الدخول.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    const token = adminTokenRef.current;
    if (token) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // ignore network errors during sign out
      }
    }
    adminTokenRef.current = null;
    setAdminToken(null);
    setState(null);
    setAuthPhase('login_required');
  };

  const handleStartCallWithDraft = (draft: CallDraft) => {
    setCallDraft(draft);
    setActiveTab('studio');
    setMobileNavOpen(false);
  };

  const handleNewCallClick = () => {
    setCallDraft({
      persona: 'scheduler',
      direction: 'outbound',
      counterpartyName: '',
      phone: '',
      objective: '',
    });
    setActiveTab('studio');
    setMobileNavOpen(false);
  };

  const handleOpenCallLog = (callId: string) => {
    setSelectedCallId(callId);
    setActiveTab('logs');
  };

  const currentNavLabel =
    NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'مركز المكالمات';

  const confirmedCount =
    state?.appointments.filter((a) => a.status === 'confirmed').length ?? 0;
  const activeReceivables =
    state?.contactsAndFinance
      .filter((c) => c.balanceDirection === 'receivable' && c.status !== 'settled')
      .reduce((acc, c) => acc + c.balanceAmount, 0) ?? 0;
  const completedCallsCount =
    state?.callLogs.filter((c) => c.status === 'completed').length ?? 0;
  const approvalCeiling = state?.agentProfile.maxPaymentApproval ?? 0;
  const currency = state?.agentProfile.currency ?? 'ر.س';

  if (phoneBridgeMode) {
    return (
      <PhoneCompanionView
        initialPairCode={phonePairCode}
        simNumber={state?.androidBridge.simNumber}
        onExitPhoneMode={() => {
          setPhoneBridgeMode(false);
          setPhonePairCode('');
          if (window.location.search.includes('mode=phone')) {
            window.history.replaceState({}, '', '/');
          }
        }}
      />
    );
  }

  if (authPhase !== 'authenticated') {
    const isSetup = authPhase === 'setup_required';
    return (
      <div className="min-h-screen bg-[#0F172A] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white text-slate-900 rounded-2xl border border-slate-200 p-6 space-y-5 shadow-lg">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="w-10 h-10 rounded-xl bg-[#0F766E]/10 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5 text-[#0F766E]" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">مرسال — بوابة الإدارة الآمنة</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                {authPhase === 'checking'
                  ? 'جاري التحقق من حالة الحماية...'
                  : isSetup
                    ? 'إعداد كلمة مرور المسؤول لحماية المكالمات والبيانات المالية'
                    : 'سجّل الدخول للوصول إلى مركز المكالمات وسجلات العملاء'}
              </p>
            </div>
          </div>

          {authError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
            >
              {authError}
            </div>
          )}

          {authPhase === 'checking' ? (
            <div className="py-8 text-center text-xs text-slate-500">جاري تحميل الجلسة...</div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isSetup ? 'كلمة مرور المسؤول الجديدة (8 أحرف على الأقل)' : 'كلمة مرور المسؤول'}
                </label>
                <input
                  type="password"
                  required
                  minLength={isSetup ? 8 : 1}
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              {isSetup && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    تأكيد كلمة المرور
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={authConfirmPassword}
                    onChange={(e) => setAuthConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full rounded-xl bg-[#0F766E] hover:bg-[#0D665F] disabled:opacity-50 py-2.5 px-4 text-sm font-semibold text-white transition-colors"
              >
                {authSubmitting
                  ? 'جاري التحقق...'
                  : isSetup
                    ? 'حفظ كلمة المرور والدخول'
                    : 'تسجيل الدخول'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Mobile Sidebar Overlay */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Persistent Right Sidebar (RTL) */}
      <aside
        className={`fixed inset-y-0 right-0 z-50 w-[260px] bg-white border-l border-slate-200 flex flex-col justify-between transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div>
          {/* Single-element Brand Zone */}
          <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200">
            <button
              type="button"
              onClick={() => {
                setActiveTab('studio');
                setMobileNavOpen(false);
              }}
              className="font-display text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              مرسال
            </button>
            <button
              type="button"
              aria-label="إغلاق القائمة"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Navigation Links */}
          <nav className="p-3 space-y-1" aria-label="التنقل الرئيسي">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-[#0F766E]/10 text-[#0F766E] font-semibold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Owner & Android Bridge Context Footer */}
        {state && (
          <div className="p-4 border-t border-slate-200 space-y-2.5">
            <div>
              <div className="text-xs font-semibold text-slate-900 truncate">
                {state.agentProfile.ownerName}
              </div>
              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                {state.agentProfile.businessName}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveTab('settings');
                setMobileNavOpen(false);
              }}
              className="w-full text-right pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-600 hover:text-slate-900"
            >
              <span className="truncate">
                {state.androidBridge.isOnline
                  ? `الهاتف متصل: ${state.androidBridge.deviceName || 'Android'}`
                  : state.androidBridge.paired
                    ? 'هاتف Android غير متصل الآن'
                    : 'هاتف Android غير مقترن'}
              </span>
              {state.androidBridge.isOnline && (
                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full pt-2 border-t border-slate-100 flex items-center gap-1.5 text-[11px] font-medium text-slate-500 hover:text-red-600"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb — Spacer — 1 Primary Action */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-8 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="فتح القائمة"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400">الرئيسية</span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <h1 className="font-bold text-slate-900 truncate">{currentNavLabel}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleNewCallClick}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              <span>مهمة اتصال جديدة</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto space-y-6">
          {/* 4-Column KPI Strip */}
          {state && (
            <section
              aria-label="ملخص الأداء"
              className="bg-white border border-slate-200 rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-slate-200"
            >
              <div className="p-4">
                <div className="text-xs text-slate-500">المواعيد المؤكدة</div>
                <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                  {confirmedCount}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">مستحقات قيد المتابعة</div>
                <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                  {activeReceivables.toLocaleString('en-US')}{' '}
                  <span className="text-xs font-sans font-medium text-slate-500">{currency}</span>
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">المكالمات المنجزة</div>
                <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                  {completedCallsCount}
                </div>
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">سقف الاعتماد المباشر</div>
                <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                  {approvalCeiling.toLocaleString('en-US')}{' '}
                  <span className="text-xs font-sans font-medium text-slate-500">{currency}</span>
                </div>
              </div>
            </section>
          )}

          {/* Loading Skeleton */}
          {loading && !state && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 h-[520px] rounded-xl bg-white border border-slate-200 animate-pulse" />
              <div className="lg:col-span-7 h-[520px] rounded-xl bg-slate-200 animate-pulse" />
            </div>
          )}

          {/* Error State */}
          {loadError && !state && (
            <div className="bg-white border border-red-200 rounded-xl p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-red-700">{loadError}</p>
              <button
                type="button"
                onClick={() => void fetchState()}
                className="rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white"
              >
                إعادة المحاولة
              </button>
            </div>
          )}

          {/* Active View */}
          {state && activeTab === 'studio' && (
            <CallStudioView
              state={state}
              draft={callDraft}
              onDraftChange={setCallDraft}
              onStateUpdated={setState}
              onOpenCallLog={handleOpenCallLog}
              onOpenSettings={() => setActiveTab('settings')}
              lastBridgeEvent={lastBridgeEvent}
              adminFetch={adminFetch}
              adminToken={adminToken}
            />
          )}

          {state && activeTab === 'appointments' && (
            <AppointmentsView
              state={state}
              onStateUpdated={setState}
              onStartCallWithDraft={handleStartCallWithDraft}
              adminFetch={adminFetch}
            />
          )}

          {state && activeTab === 'clients_finance' && (
            <ClientsFinanceView
              state={state}
              onStateUpdated={setState}
              onStartCallWithDraft={handleStartCallWithDraft}
              adminFetch={adminFetch}
            />
          )}

          {state && activeTab === 'logs' && (
            <CallLogsView
              state={state}
              selectedCallId={selectedCallId}
              onSelectCall={setSelectedCallId}
              adminFetch={adminFetch}
            />
          )}

          {state && activeTab === 'settings' && (
            <AgentSettingsView
              state={state}
              onStateUpdated={setState}
              adminFetch={adminFetch}
              onOpenPhoneMode={(pairCode) => {
                setPhonePairCode(pairCode || '');
                setPhoneBridgeMode(true);
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
