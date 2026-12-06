import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  QrCode,
  Save,
  Smartphone,
  Unlink,
  Volume2,
} from 'lucide-react';
import type {
  AgentProfile,
  AndroidBridgeSettings,
  AppState,
  VoiceOption,
} from '../types';

interface AgentSettingsViewProps {
  state: AppState;
  onStateUpdated: (next: AppState) => void;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onOpenPhoneMode: (pairCode?: string) => void;
}

export const AgentSettingsView: React.FC<AgentSettingsViewProps> = ({
  state,
  onStateUpdated,
  adminFetch,
  onOpenPhoneMode,
}) => {
  const [form, setForm] = useState<AgentProfile>(state.agentProfile);
  const [bridge, setBridge] = useState<AndroidBridgeSettings>(state.androidBridge);

  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [isTestingVoice, setIsTestingVoice] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const [isGeneratingCode, setIsGeneratingCode] = useState(false);
  const [pairingInfo, setPairingInfo] = useState<{
    pairingCode: string;
    expiresAt: string;
    serverBaseUrl: string;
    mobileBridgeUrl: string;
    qrDataUrl: string;
  } | null>(null);
  const [isUnpairing, setIsUnpairing] = useState(false);
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);

  useEffect(() => {
    setForm(state.agentProfile);
    setBridge(state.androidBridge);
  }, [state.agentProfile, state.androidBridge]);

  useEffect(() => {
    void adminFetch('/api/voices')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.voices)) setVoices(d.voices);
      })
      .catch(() => {
        // fallback handled below
      });
  }, [adminFetch]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const [profileRes, bridgeRes] = await Promise.all([
        adminFetch('/api/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(form),
        }),
        adminFetch('/api/android-bridge/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            simNumber: bridge.simNumber,
            simCarrier: bridge.simCarrier,
            experimentalSpeakerBridge: bridge.experimentalSpeakerBridge,
          }),
        }),
      ]);

      const profileData = await profileRes.json();
      const bridgeData = await bridgeRes.json();

      if (!profileRes.ok) {
        throw new Error(profileData.error || 'تعذر حفظ بيانات الهوية.');
      }
      if (!bridgeRes.ok) {
        throw new Error(bridgeData.error || 'تعذر حفظ إعدادات جسر Android.');
      }

      if (bridgeData.state) {
        onStateUpdated(bridgeData.state);
      } else {
        onStateUpdated({
          ...state,
          agentProfile: profileData.agentProfile || form,
          androidBridge: bridgeData.androidBridge || bridge,
        });
      }

      setSaveMessage('تم حفظ الإعدادات بنجاح.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'حدث خطأ أثناء الحفظ.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleGeneratePairingCode = async () => {
    setIsGeneratingCode(true);
    setSaveError(null);
    try {
      const res = await adminFetch('/api/android-bridge/pair-code', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر توليد رمز الاقتران.');
      }
      const origin = window.location.origin;
      const mobileBridgeUrl = `${origin}/?mode=phone&pair=${data.pairingCode}`;
      const qrDataUrl = await QRCode.toDataURL(mobileBridgeUrl, {
        width: 180,
        margin: 1,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });

      setPairingInfo({
        pairingCode: data.pairingCode,
        expiresAt: data.expiresAt,
        serverBaseUrl: origin,
        mobileBridgeUrl,
        qrDataUrl,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'تعذر توليد رمز الاقتران.');
    } finally {
      setIsGeneratingCode(false);
    }
  };

  const handleUnpairDevice = async () => {
    setIsUnpairing(true);
    setSaveError(null);
    try {
      const res = await adminFetch('/api/android-bridge/unpair', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر إلغاء ربط الهاتف.');
      }
      if (data.state) onStateUpdated(data.state);
      setPairingInfo(null);
      setSaveMessage('تم فك اقتران الهاتف.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'تعذر إلغاء الربط.');
    } finally {
      setIsUnpairing(false);
    }
  };

  const handleTestVoice = async () => {
    setIsTestingVoice(true);
    setVoiceError(null);
    try {
      const sampleText = `مرحباً، أنا ${form.agentName} المساعد الذكي الخاص بـ ${form.ownerName}.`;
      const res = await adminFetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sampleText,
          voiceName: form.voiceName,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.audioBase64) {
        throw new Error(data.error || 'تعذر تشغيل تجربة الصوت.');
      }
      const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
      void audio.play();
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'تعذر تجربة الصوت.');
    } finally {
      setIsTestingVoice(false);
    }
  };

  const copyText = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6 max-w-5xl">
      {saveMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {saveError}
        </div>
      )}
      {voiceError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {voiceError}
        </div>
      )}

      {/* Simplified Android 12 Phone Bridge */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-[#0F766E]" />
              <span>ربط هاتف Android 12 وشريحة يمن موبايل</span>
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              اقرن هاتفك في خطوة واحدة عبر مسح رمز QR أو فتح الرابط على هاتفك، بدون بوابات GSM خارجية.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isGeneratingCode}
              onClick={() => void handleGeneratePairingCode()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              {isGeneratingCode ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <QrCode className="w-3.5 h-3.5" />
              )}
              <span>توليد رابط ورمز الاقتران</span>
            </button>

            {state.androidBridge.paired && (
              <button
                type="button"
                disabled={isUnpairing}
                onClick={() => void handleUnpairDevice()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 px-3 py-2 text-xs font-medium text-red-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Unlink className="w-3.5 h-3.5" />
                <span>فك الاقتران</span>
              </button>
            )}
          </div>
        </div>

        {/* Clean Single-Row Status */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-900">
            {state.androidBridge.isOnline && (
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
            )}
            <span>
              {state.androidBridge.isOnline
                ? `متصل الآن: ${state.androidBridge.deviceName || 'هاتف Android'}`
                : state.androidBridge.paired
                  ? `مقترن (${state.androidBridge.deviceName || 'هاتف Android'}) · بانتظار الاتصال`
                  : 'لم يتم ربط الهاتف بعد'}
            </span>
          </div>

          <div className="text-xs text-slate-500">
            شريحة يمن موبايل · صوت تجريبي بمكبر الصوت:{' '}
            <strong className="text-slate-700">
              {bridge.experimentalSpeakerBridge ? 'مفعّل' : 'متوقف'}
            </strong>
          </div>
        </div>

        {/* Instant QR + Auto-Pair Link Box */}
        {pairingInfo && (
          <div className="rounded-xl border border-[#0F766E]/30 bg-[#0F766E]/5 p-4 flex flex-col sm:flex-row items-center gap-5">
            <div className="bg-white p-2 rounded-xl border border-slate-200 shrink-0">
              <img
                src={pairingInfo.qrDataUrl}
                alt="رمز QR لربط هاتف Android"
                className="w-36 h-36"
              />
            </div>

            <div className="flex-1 w-full space-y-3">
              <div>
                <div className="text-xs font-bold text-[#0F766E]">
                  امسح الرمز بكاميرا هاتف Android 12 للربط التلقائي فوراً
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  أو انسخ الرابط التالي وافتحه في متصفح Chrome على الهاتف (صالح لمدة 15 دقيقة).
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-600">الرمز اليدوي:</span>
                <span
                  dir="ltr"
                  className="rounded-lg border border-[#0F766E]/30 bg-white px-3 py-1 text-sm font-bold font-mono tabular-nums tracking-[0.2em] text-slate-900"
                >
                  {pairingInfo.pairingCode}
                </span>
                <button
                  type="button"
                  onClick={() => void copyText(pairingInfo.pairingCode, 'code')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700"
                >
                  {copiedField === 'code' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedField === 'code' ? 'نُسخ' : 'نسخ الرمز'}</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <code
                  dir="ltr"
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-800 truncate"
                >
                  {pairingInfo.mobileBridgeUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText(pairingInfo.mobileBridgeUrl, 'link')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 shrink-0"
                >
                  {copiedField === 'link' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedField === 'link' ? 'نُسخ الرابط' : 'نسخ الرابط'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenPhoneMode(pairingInfo.pairingCode)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F766E] hover:underline"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>فتح وضع الهاتف على هذا المتصفح مباشرة</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SIM Number & Speakerphone Bridge */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              رقم شريحة يمن موبايل على الهاتف
            </label>
            <input
              type="text"
              dir="ltr"
              value={bridge.simNumber}
              onChange={(e) => setBridge({ ...bridge, simNumber: e.target.value })}
              placeholder="+967 770 000 000"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>

          <div className="flex flex-col justify-end">
            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={bridge.experimentalSpeakerBridge}
                onChange={(e) =>
                  setBridge({ ...bridge, experimentalSpeakerBridge: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
              />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  تفعيل الجسر الصوتي التجريبي (مكبر الصوت)
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  ينقل صوت الوكيل عبر السماعة والميكروفون (يتطلب الاختبار الفعلي على الهاتف).
                </div>
              </div>
            </label>
          </div>
        </div>

        {/* Concise Android 12 note */}
        <p className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-100 pt-3">
          ملاحظة Android 12: يمنع النظام قراءة أو حقن صوت المكالمة الخلوية رقمياً بدون Root، لذا يعمل الجسر الصوتي تجريبياً عبر مكبر الصوت والميكروفون فقط عند اختباره فعلياً على الجهاز. إذا كنت تستخدم تطبيق Kotlin المرافق من خارج المتصفح، استخدم رابط النشر العام (`Shared App URL`) أو الشبكة المحلية لأن رابط التطوير يتطلب تسجيل دخول المتصفح.
        </p>
      </section>

      {/* Identity & Voice */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-slate-900">الهوية والصوت التفاعلي للوكيل</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              اسمك (صاحب الحساب)
            </label>
            <input
              type="text"
              value={form.ownerName}
              onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              اسم المؤسسة أو النشاط
            </label>
            <input
              type="text"
              value={form.businessName}
              onChange={(e) => setForm({ ...form, businessName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              اسم الوكيل عند التعريف بنفسه
            </label>
            <input
              type="text"
              value={form.agentName}
              onChange={(e) => setForm({ ...form, agentName: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              نبرة الصوت (Gemini Live & TTS)
            </label>
            <div className="flex items-center gap-2">
              <select
                value={form.voiceName}
                onChange={(e) => setForm({ ...form, voiceName: e.target.value })}
                className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              >
                {voices.length > 0 ? (
                  voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.displayName} {v.gender ? `(${v.gender})` : ''}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="Zephyr">Zephyr</option>
                    <option value="Kore">Kore</option>
                    <option value="Puck">Puck</option>
                    <option value="Charon">Charon</option>
                    <option value="Fenrir">Fenrir</option>
                  </>
                )}
              </select>
              <button
                type="button"
                disabled={isTestingVoice}
                onClick={handleTestVoice}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 px-3 py-2 text-xs font-medium text-slate-800 whitespace-nowrap shrink-0"
              >
                {isTestingVoice ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#0F766E]" />
                )}
                <span>تجربة الصوت</span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              الأسلوب واللغة في المكالمات
            </label>
            <select
              value={form.dialectStyle}
              onChange={(e) => setForm({ ...form, dialectStyle: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            >
              <option value="العربية الفصحى المهنية (واضحة ودافئة)">
                العربية الفصحى المهنية (واضحة ودافئة)
              </option>
              <option value="لهجة يمنية مهنية وواضحة">لهجة يمنية مهنية وواضحة</option>
              <option value="لهجة خليجية مهنية ولطيفة">لهجة خليجية مهنية ولطيفة</option>
              <option value="لهجة مصرية ودودة وعملية">لهجة مصرية ودودة وعملية</option>
              <option value="ثنائي اللغة (العربية والإنجليزية حسب المتصل)">
                ثنائي اللغة (العربية والإنجليزية حسب المتصل)
              </option>
            </select>
          </div>
        </div>
      </section>

      {/* Scheduling & Financial Limits */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-slate-900">
          ضوابط المواعيد وسقف الصلاحيات المالية للوكيل
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              بداية ساعات العمل
            </label>
            <input
              type="time"
              value={form.workStart}
              onChange={(e) => setForm({ ...form, workStart: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              نهاية ساعات العمل
            </label>
            <input
              type="time"
              value={form.workEnd}
              onChange={(e) => setForm({ ...form, workEnd: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              الحد الأقصى للخصم المسموح (%)
            </label>
            <input
              type="number"
              min={0}
              max={50}
              value={form.maxDiscountPercent}
              onChange={(e) =>
                setForm({ ...form, maxDiscountPercent: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              أقصى عدد دفعات للتقسيط
            </label>
            <input
              type="number"
              min={1}
              max={12}
              value={form.maxInstallments}
              onChange={(e) =>
                setForm({ ...form, maxInstallments: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              سقف الاعتماد المالي المباشر بدون موافقة إضافية
            </label>
            <input
              type="number"
              min={0}
              value={form.maxPaymentApproval}
              onChange={(e) =>
                setForm({ ...form, maxPaymentApproval: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">العملة</label>
            <input
              type="text"
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">
            تعليمات إضافية يلتزم بها الوكيل في كل مكالمة
          </label>
          <textarea
            rows={3}
            value={form.customInstructions}
            onChange={(e) => setForm({ ...form, customInstructions: e.target.value })}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 leading-relaxed focus:border-[#0F766E] focus:outline-none"
          />
        </div>
      </section>

      <div className="flex items-center justify-end">
        <button
          type="submit"
          disabled={isSaving}
          className="inline-flex items-center gap-2 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-5 py-2.5 text-sm font-semibold text-white transition-colors"
        >
          <Save className="w-4 h-4" />
          <span>{isSaving ? 'جاري الحفظ...' : 'حفظ جميع الإعدادات'}</span>
        </button>
      </div>
    </form>
  );
};
