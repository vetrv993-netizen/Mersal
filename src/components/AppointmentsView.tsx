import React, { useState } from 'react';
import {
  CalendarPlus,
  Check,
  PhoneCall,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AppState, Appointment, AppointmentStatus } from '../types';
import type { CallDraft } from './CallStudioView';

interface AppointmentsViewProps {
  state: AppState;
  onStateUpdated: (next: AppState) => void;
  onStartCallWithDraft: (draft: CallDraft) => void;
  adminFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const STATUS_LABELS: Record<AppointmentStatus, string> = {
  confirmed: 'مؤكد',
  pending: 'بانتظار التأكيد',
  completed: 'مكتمل',
  cancelled: 'ملغى',
};

const STATUS_TEXT_CLASS: Record<AppointmentStatus, string> = {
  confirmed: 'text-emerald-700',
  pending: 'text-amber-700',
  completed: 'text-slate-600',
  cancelled: 'text-red-700',
};

export const AppointmentsView: React.FC<AppointmentsViewProps> = ({
  state,
  onStateUpdated,
  onStartCallWithDraft,
  adminFetch,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | AppointmentStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [newTitle, setNewTitle] = useState('');
  const [newCounterparty, setNewCounterparty] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newCategory, setNewCategory] = useState<Appointment['category']>('موعد عمل');
  const [newDate, setNewDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [newTime, setNewTime] = useState('10:00');
  const [newDuration, setNewDuration] = useState(30);
  const [newLocation, setNewLocation] = useState('اتصال هاتفي');
  const [newNotes, setNewNotes] = useState('');

  const filteredAppointments = state.appointments
    .filter((a) => (statusFilter === 'all' ? true : a.status === statusFilter))
    .filter((a) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.trim().toLowerCase();
      return (
        a.title.toLowerCase().includes(q) ||
        a.counterpartyName.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q)
      );
    })
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

  const handleCreateAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setIsSaving(true);
    try {
      const res = await adminFetch('/api/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          counterpartyName: newCounterparty.trim() || 'جهة خارجية',
          phone: newPhone.trim(),
          category: newCategory,
          date: newDate,
          time: newTime,
          durationMinutes: newDuration,
          locationOrLink: newLocation.trim() || 'اتصال هاتفي',
          notes: newNotes.trim(),
          status: 'confirmed',
          bookedByAgent: false,
        }),
      });
      const data = await res.json();
      if (res.ok && data.state) {
        onStateUpdated(data.state);
        setShowAddForm(false);
        setNewTitle('');
        setNewCounterparty('');
        setNewPhone('');
        setNewNotes('');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateStatus = async (id: string, status: AppointmentStatus) => {
    const res = await adminFetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = await res.json();
    if (res.ok && data.state) onStateUpdated(data.state);
  };

  const handleDelete = async (id: string) => {
    const res = await adminFetch(`/api/appointments/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok && data.state) onStateUpdated(data.state);
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'confirmed', 'pending', 'completed', 'cancelled'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'all' ? 'كل المواعيد' : STATUS_LABELS[tab]}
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
              placeholder="بحث في المواعيد..."
              className="w-56 rounded-lg border border-slate-200 bg-slate-50 pr-9 pl-3 py-1.5 text-xs text-slate-900 focus:border-[#0F766E] focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D665F] px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            <span>{showAddForm ? 'إغلاق النموذج' : 'إضافة موعد جديد'}</span>
          </button>
        </div>
      </div>

      {/* Add Appointment Form */}
      {showAddForm && (
        <form
          onSubmit={handleCreateAppointment}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-slate-900">تسجيل موعد جديد في الجدول</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">عنوان الموعد</label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="مثال: اجتماع مراجعة الميزانية"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">الطرف الآخر</label>
              <input
                type="text"
                value={newCounterparty}
                onChange={(e) => setNewCounterparty(e.target.value)}
                placeholder="الاسم أو الجهة"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">رقم الهاتف</label>
              <input
                type="text"
                dir="ltr"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="+966 50 000 0000"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">التصنيف</label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as Appointment['category'])}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              >
                <option value="موعد عمل">موعد عمل</option>
                <option value="اجتماع عميل">اجتماع عميل</option>
                <option value="مراجعة مالية">مراجعة مالية</option>
                <option value="موعد شخصي / عيادة">موعد شخصي / عيادة</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">التاريخ</label>
              <input
                type="date"
                required
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">الوقت</label>
              <input
                type="time"
                required
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">المدة (دقيقة)</label>
              <input
                type="number"
                min={10}
                max={240}
                value={newDuration}
                onChange={(e) => setNewDuration(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono tabular-nums text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">المكان أو الرابط</label>
              <input
                type="text"
                value={newLocation}
                onChange={(e) => setNewLocation(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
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
              {isSaving ? 'جاري الحفظ...' : 'حفظ الموعد'}
            </button>
          </div>
        </form>
      )}

      {/* Appointments Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredAppointments.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">لا توجد مواعيد مطابقة للبحث</p>
            <p className="text-xs text-slate-500">
              يمكنك إضافة موعد يدوياً أو توجيه الوكيل لإجراء مكالمة وتثبيت الموعد تلقائياً.
            </p>
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-4 py-2 text-xs font-semibold text-white"
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              <span>إضافة أول موعد</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">الموعد والجهة</th>
                  <th className="py-3 px-4">التصنيف والمكان</th>
                  <th className="py-3 px-4">التاريخ والوقت</th>
                  <th className="py-3 px-4">المصدر</th>
                  <th className="py-3 px-4">الحالة</th>
                  <th className="py-3 px-4 text-left">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredAppointments.map((apt) => (
                  <tr key={apt.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{apt.title}</div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
                        <span>{apt.counterpartyName}</span>
                        {apt.phone && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums" dir="ltr">
                              {apt.phone}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      <div className="font-medium text-slate-800">{apt.category}</div>
                      <div className="text-slate-500 mt-0.5">{apt.locationOrLink}</div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-800">
                      <div>{apt.date}</div>
                      <div className="text-slate-500 mt-0.5">
                        {apt.time} · {apt.durationMinutes} د
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {apt.bookedByAgent ? 'حجز عبر الوكيل' : 'إدخال يدوي'}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      <span className={STATUS_TEXT_CLASS[apt.status]}>
                        {STATUS_LABELS[apt.status]}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          title="تكليف الوكيل بالاتصال لتأكيد أو تعديل الموعد"
                          onClick={() =>
                            onStartCallWithDraft({
                              persona: apt.category === 'مراجعة مالية' ? 'finance' : 'scheduler',
                              direction: 'outbound',
                              counterpartyName: apt.counterpartyName,
                              phone: apt.phone,
                              objective: `الاتصال بخصوص موعد "${apt.title}" المحدد بتاريخ ${apt.date} الساعة ${apt.time} لتأكيده أو إعادة جدولته إذا لزم الأمر.`,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap shrink-0"
                        >
                          <PhoneCall className="w-3.5 h-3.5 text-[#0F766E]" />
                          <span>اتصال تأكيد</span>
                        </button>

                        {apt.status !== 'confirmed' && (
                          <button
                            type="button"
                            title="تأكيد الموعد"
                            onClick={() => handleUpdateStatus(apt.id, 'confirmed')}
                            className="p-1.5 rounded-md text-emerald-700 hover:bg-emerald-50"
                          >
                            <Check className="w-4 h-4" />
                          </button>
                        )}
                        {apt.status !== 'cancelled' && (
                          <button
                            type="button"
                            title="إلغاء الموعد"
                            onClick={() => handleUpdateStatus(apt.id, 'cancelled')}
                            className="p-1.5 rounded-md text-amber-700 hover:bg-amber-50"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          title="حذف الموعد"
                          onClick={() => handleDelete(apt.id)}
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
