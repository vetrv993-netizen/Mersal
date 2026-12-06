import React, { useState } from 'react';
import { PhoneCall, Plus, Search, Trash2 } from 'lucide-react';
import type {
  AppState,
  BalanceDirection,
  ContactFinanceItem,
  ContactRole,
  ContactStatus,
} from '../types';
import type { CallDraft } from './CallStudioView';

interface ClientsFinanceViewProps {
  state: AppState;
  onStateUpdated: (next: AppState) => void;
  onStartCallWithDraft: (draft: CallDraft) => void;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const ROLE_LABELS: Record<ContactRole, string> = {
  client: 'عميل / مبيعات',
  finance: 'شؤون مالية / تحصيل',
  vendor: 'مورد / تفاوض مالي',
  service: 'جهة خدمات',
};

const STATUS_LABELS: Record<ContactStatus, string> = {
  pending_call: 'بانتظار الاتصال',
  in_negotiation: 'قيد التفاوض',
  scheduled: 'تم تحديد موعد',
  settled: 'تمت التسوية',
};

const STATUS_CLASS: Record<ContactStatus, string> = {
  pending_call: 'text-amber-700',
  in_negotiation: 'text-[#0F766E]',
  scheduled: 'text-slate-800',
  settled: 'text-emerald-700',
};

export const ClientsFinanceView: React.FC<ClientsFinanceViewProps> = ({
  state,
  onStateUpdated,
  onStartCallWithDraft,
  adminFetch,
}) => {
  const [roleFilter, setRoleFilter] = useState<'all' | ContactRole>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<ContactRole>('finance');
  const [balanceAmount, setBalanceAmount] = useState('0');
  const [balanceDirection, setBalanceDirection] = useState<BalanceDirection>('receivable');
  const [dueDate, setDueDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [callObjective, setCallObjective] = useState('');
  const [notes, setNotes] = useState('');

  const filtered = state.contactsAndFinance
    .filter((c) => (roleFilter === 'all' ? true : c.role === roleFilter))
    .filter((c) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.organization.toLowerCase().includes(q) ||
        c.callObjective.toLowerCase().includes(q)
      );
    });

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setIsSaving(true);
    try {
      const res = await adminFetch('/api/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          organization: organization.trim() || name.trim(),
          phone: phone.trim(),
          role,
          balanceAmount: Number(balanceAmount) || 0,
          balanceDirection,
          dueDate,
          callObjective: callObjective.trim() || 'متابعة وتنسيق موعد',
          status: 'pending_call',
          notes: notes.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.state) {
        onStateUpdated(data.state);
        setShowAddForm(false);
        setName('');
        setOrganization('');
        setPhone('');
        setBalanceAmount('0');
        setCallObjective('');
        setNotes('');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateStatus = async (id: string, status: ContactStatus) => {
    const res = await adminFetch(`/api/contacts/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = await res.json();
    if (res.ok && data.state) onStateUpdated(data.state);
  };

  const handleDelete = async (id: string) => {
    const res = await adminFetch(`/api/contacts/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok && data.state) onStateUpdated(data.state);
  };

  const dispatchCall = (item: ContactFinanceItem) => {
    onStartCallWithDraft({
      persona: item.role === 'finance' || item.role === 'vendor' ? 'finance' : item.role === 'service' ? 'scheduler' : 'clients',
      direction: 'outbound',
      counterpartyName: `${item.name} · ${item.organization}`,
      phone: item.phone,
      objective: item.callObjective,
      contactId: item.id,
    });
  };

  const currency = state.agentProfile.currency;

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'client', 'finance', 'vendor', 'service'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setRoleFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                roleFilter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'all' ? 'الكل' : ROLE_LABELS[tab]}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث في العملاء والمالية..."
              className="w-56 rounded-lg border border-slate-200 bg-slate-50 pr-9 pl-3 py-1.5 text-xs text-slate-900 focus:border-[#0F766E] focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showAddForm ? 'إغلاق النموذج' : 'إضافة عميل أو حساب مالي'}</span>
          </button>
        </div>
      </div>

      {/* Add Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddContact}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-slate-900">إضافة جهة للتواصل أو التفاوض المالي</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">الاسم</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="اسم الشخص المسؤول"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">الشركة / الجهة</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="اسم المؤسسة أو البنك"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">رقم الهاتف</label>
              <input
                type="text"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+966 55 000 0000"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">نوع الملف</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as ContactRole)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              >
                <option value="finance">شؤون مالية / تحصيل</option>
                <option value="client">عميل / مبيعات</option>
                <option value="vendor">مورد / تفاوض مالي</option>
                <option value="service">جهة خدمات</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                المبلغ ({currency})
              </label>
              <input
                type="number"
                min={0}
                value={balanceAmount}
                onChange={(e) => setBalanceAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">اتجاه المبلغ</label>
              <select
                value={balanceDirection}
                onChange={(e) => setBalanceDirection(e.target.value as BalanceDirection)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              >
                <option value="receivable">مستحق لنا (تحصيل)</option>
                <option value="payable">مستحق علينا (سداد / تفاوض)</option>
                <option value="neutral">بدون رصيد مالي</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">تاريخ الاستحقاق</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">ملاحظات</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظة إضافية للوكيل"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              مهمة الوكيل عند الاتصال بهذه الجهة
            </label>
            <input
              type="text"
              required
              value={callObjective}
              onChange={(e) => setCallObjective(e.target.value)}
              placeholder="مثال: متابعة الفاتورة المستحقة والتفاوض على سدادها هذا الأسبوع..."
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-4 py-2 text-xs font-semibold text-white"
            >
              {isSaving ? 'جاري الحفظ...' : 'حفظ السجل'}
            </button>
          </div>
        </form>
      )}

      {/* Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">لا توجد سجلات مطابقة</p>
            <p className="text-xs text-slate-500">
              أضف عملاءك أو الفواتير المالية ليتولى الوكيل الاتصال والتفاوض بالنيابة عنك.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">العميل / الجهة</th>
                  <th className="py-3 px-4">التصنيف</th>
                  <th className="py-3 px-4">الرصيد المالي</th>
                  <th className="py-3 px-4">هدف الاتصال</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4 text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{item.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                        <span>{item.organization}</span>
                        {item.phone && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums" dir="ltr">
                              {item.phone}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">{ROLE_LABELS[item.role]}</td>
                    <td className="py-3 px-4">
                      {item.balanceAmount > 0 ? (
                        <div>
                          <div className="font-mono tabular-nums font-semibold text-slate-900 text-xs">
                            {item.balanceAmount.toLocaleString('en-US')} {currency}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {item.balanceDirection === 'receivable'
                              ? 'مستحق لنا'
                              : item.balanceDirection === 'payable'
                                ? 'مستحق علينا'
                                : 'متابعة'}{' '}
                            · {item.dueDate}
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">بدون مبلغ مالي</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                      <p className="line-clamp-2 leading-relaxed">{item.callObjective}</p>
                      {item.notes && (
                        <p className="text-[11px] text-slate-400 mt-0.5 truncate">{item.notes}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      <select
                        aria-label="تحديث الحالة"
                        value={item.status}
                        onChange={(e) =>
                          handleUpdateStatus(item.id, e.target.value as ContactStatus)
                        }
                        className={`bg-transparent border border-slate-200 rounded-md px-2 py-1 text-xs font-semibold focus:outline-none ${STATUS_CLASS[item.status]}`}
                      >
                        <option value="pending_call">{STATUS_LABELS.pending_call}</option>
                        <option value="in_negotiation">{STATUS_LABELS.in_negotiation}</option>
                        <option value="scheduled">{STATUS_LABELS.scheduled}</option>
                        <option value="settled">{STATUS_LABELS.settled}</option>
                      </select>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => dispatchCall(item)}
                          className="inline-flex items-center gap-1.5 rounded-md bg-[#0F766E] hover:bg-[#0D665F] px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0"
                        >
                          <PhoneCall className="w-3.5 h-3.5" />
                          <span>توجيه الوكيل للاتصال</span>
                        </button>
                        <button
                          type="button"
                          title="حذف"
                          onClick={() => handleDelete(item.id)}
                          className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
