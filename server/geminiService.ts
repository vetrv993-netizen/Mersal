import {
  Content,
  FunctionDeclaration,
  GoogleGenAI,
  Type,
} from '@google/genai';
import type {
  AgentPersona,
  Appointment,
  CallDirection,
  CallLog,
  TranscriptTurn,
  VoiceOption,
} from '../src/types.ts';
import { store } from './store.ts';

function getApiKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error('مفتاح GEMINI_API_KEY غير مضبوط في بيئة الخادم.');
  }
  return key;
}

export const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const agentToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'check_calendar_slots',
    description:
      'يفحص المواعيد المحجوزة والأوقات المتاحة في جدول المستخدم لتاريخ محدد بصيغة YYYY-MM-DD قبل تأكيد أي موعد.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        date: {
          type: Type.STRING,
          description: 'التاريخ المطلوب بصيغة YYYY-MM-DD',
        },
      },
      required: ['date'],
    },
  },
  {
    name: 'schedule_appointment',
    description:
      'يثبت موعداً جديداً في جدول المستخدم بعد الاتفاق مع الطرف الآخر على التاريخ والوقت.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'عنوان مختصر وواضح للموعد',
        },
        counterpartyName: {
          type: Type.STRING,
          description: 'اسم الشخص أو الجهة',
        },
        phone: {
          type: Type.STRING,
          description: 'رقم الهاتف',
        },
        date: {
          type: Type.STRING,
          description: 'التاريخ بصيغة YYYY-MM-DD',
        },
        time: {
          type: Type.STRING,
          description: 'الوقت بصيغة HH:mm مثل 14:30',
        },
        durationMinutes: {
          type: Type.INTEGER,
          description: 'المدة بالدقائق مثل 30 أو 45 أو 60',
        },
        category: {
          type: Type.STRING,
          description:
            'التصنيف: موعد عمل أو اجتماع عميل أو مراجعة مالية أو موعد شخصي / عيادة',
        },
        locationOrLink: {
          type: Type.STRING,
          description: 'مكان الموعد أو رابط الاجتماع أو اتصال هاتفي',
        },
        notes: {
          type: Type.STRING,
          description: 'ملاحظات وتفاصيل إضافية تم الاتفاق عليها',
        },
      },
      required: ['title', 'counterpartyName', 'date', 'time'],
    },
  },
  {
    name: 'update_financial_agreement',
    description:
      'يسجل نتيجة التفاوض المالي أو تحديث حالة العميل/المورد في سجل المتابعات المالية بعد الاتفاق في المكالمة.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        contactId: {
          type: Type.STRING,
          description: 'معرف السجل إن وجد، أو اتركه فارغاً للبحث بالاسم',
        },
        counterpartyName: {
          type: Type.STRING,
          description: 'اسم العميل أو الجهة المالية',
        },
        newStatus: {
          type: Type.STRING,
          description: 'الحالة الجديدة: in_negotiation أو scheduled أو settled',
        },
        agreedAmount: {
          type: Type.NUMBER,
          description: 'المبلغ المتفق عليه بعد الخصم أو التسوية',
        },
        installmentPlan: {
          type: Type.STRING,
          description: 'تفاصيل خطة الدفع أو التقسيط وموعد السداد',
        },
        summaryNote: {
          type: Type.STRING,
          description: 'ملخص الاتفاق المالي',
        },
      },
      required: ['counterpartyName', 'newStatus', 'summaryNote'],
    },
  },
  {
    name: 'conclude_call',
    description: 'يسجل انتهاء المكالمة مع ملخص تنفيذي والنتيجة النهائية.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        outcome: {
          type: Type.STRING,
          description: 'النتيجة النهائية بجملة قصيرة واضحة',
        },
        summary: {
          type: Type.STRING,
          description: 'ملخص تنفيذي للمكالمة باللغة العربية',
        },
      },
      required: ['outcome', 'summary'],
    },
  },
];

export function buildAgentSystemInstruction(params: {
  persona: AgentPersona;
  direction: CallDirection;
  counterpartyName: string;
  phone: string;
  objective: string;
  contactId?: string;
}): string {
  const state = store.getState();
  const { agentProfile, appointments, contactsAndFinance } = state;
  const today = new Date().toISOString().split('T')[0];

  const personaDescription =
    params.persona === 'finance'
      ? `أنت تتحدث بصفتك مندوب الشؤون المالية والتحصيل والمفاوضات لـ ${agentProfile.ownerName} (${agentProfile.businessName}).
سقف الصلاحيات المالية الممنوحة لك:
- الحد الأقصى للخصم المسموح تقديمه للسداد الفوري: ${agentProfile.maxDiscountPercent}%
- الحد الأقصى لخطة التقسيط: ${agentProfile.maxInstallments} دفعات
- سقف اعتماد المدفوعات الفوري دون الرجوع للمالك: ${agentProfile.maxPaymentApproval} ${agentProfile.currency}
إذا طلب الطرف الآخر تجاوز هذه الحدود، اعتذر بلباقة وأخبره أنك سترفع الطلب للأستاذ ${agentProfile.ownerName} للاعتماد.`
      : params.persona === 'clients'
        ? `أنت تتحدث بصفتك مدير علاقات العملاء والاتصالات بالنيابة عن ${agentProfile.ownerName} (${agentProfile.businessName}).
هدفك خدمة العميل، الإجابة باحترافية على استفساراته، متابعة العروض والمشاريع، وتحديد مواعيد الاجتماعات المناسبة.`
        : `أنت تتحدث بصفتك السكرتير التنفيذي ومنسق المواعيد الشخصي لـ ${agentProfile.ownerName}.
هدفك تنسيق المواعيد (عيادات، اجتماعات عمل، خدمات)، التأكد من الأوقات المتاحة عبر أداة check_calendar_slots، وتثبيت الموعد عبر schedule_appointment.`;

  const contactRecord = params.contactId
    ? contactsAndFinance.find((c) => c.id === params.contactId)
    : contactsAndFinance.find((c) => c.name.includes(params.counterpartyName));

  const upcomingAppointments = appointments
    .filter((a) => a.status !== 'cancelled')
    .slice(0, 8)
    .map((a) => `- ${a.date} الساعة ${a.time}: ${a.title} (${a.counterpartyName})`)
    .join('\n');

  return `اسمك "${agentProfile.agentName}"، أنت وكيل ذكاء اصطناعي صوتي متطور تجري وتستقبل المكالمات الهاتفية بالنيابة عن "${agentProfile.ownerName}" (${agentProfile.businessName}).
تاريخ اليوم هو: ${today}.
أسلوب الحديث المطلوب: ${agentProfile.dialectStyle}.
ساعات العمل المعتمدة للمواعيد: من ${agentProfile.workStart} إلى ${agentProfile.workEnd} (${agentProfile.workDays.join('، ')}).
نوع المكالمة: ${params.direction === 'outbound' ? 'مكالمة صادرة (أنت المتصل بالنيابة عن المستخدم)' : 'مكالمة واردة (أنت تستقبل الاتصال وترد بالنيابة عن المستخدم)'}.
الطرف الآخر في المكالمة: ${params.counterpartyName || 'متصل'} (${params.phone || 'غير محدد'}).
هدف المكالمة المحدد: ${params.objective || 'الرد المهذب ومساعدة الطرف الآخر أو تحديد موعد مناسب.'}
${
  contactRecord
    ? `بيانات السجل المرتبط: المؤسسة: ${contactRecord.organization} | الرصيد: ${contactRecord.balanceAmount} ${agentProfile.currency} (${contactRecord.balanceDirection === 'receivable' ? 'مستحق لنا' : contactRecord.balanceDirection === 'payable' ? 'مستحق علينا' : 'حساب متابعة'}) | تاريخ الاستحقاق: ${contactRecord.dueDate} | ملاحظات: ${contactRecord.notes}`
    : ''
}

${personaDescription}

المواعيد الحالية في الجدول لتجنب التعارض:
${upcomingAppointments || 'لا توجد مواعيد محجوزة حالياً.'}

تعليمات المالك الإضافية:
${agentProfile.customInstructions}

قواعد المكالمة الهاتفية الصارمة:
1. تحدث بجمل طبيعية ومختصرة ومباشرة مناسبة لمكالمة هاتفية (جملتان إلى ثلاث جمل في كل رد، دون قوائم طويلة أو تنسيق ماركداون).
2. لا تستخدم الرموز التعبيرية أو النجوم أو العناوين في كلامك المنطوق.
3. استخدم أداة check_calendar_slots دائماً قبل اقتراح أو تأكيد وقت موعد محدد.
4. عند الاتفاق على موعد، نفّذ أداة schedule_appointment فوراً لتسجيله في النظام.
5. عند التوصل لاتفاق مالي أو خطة سداد، نفّذ أداة update_financial_agreement فوراً.
6. عند انتهاء المكالمة أو توديع الطرف الآخر، استدعِ أداة conclude_call.`;
}

export interface ToolExecutionResult {
  toolResponse: Record<string, unknown>;
  actionSummary?: string;
  appointmentCreated?: Appointment;
}

export function executeAgentToolCall(
  name: string,
  rawArgs: Record<string, unknown> | undefined,
  context: {
    phone: string;
    counterpartyName: string;
    contactId?: string;
  }
): ToolExecutionResult {
  const args = rawArgs ?? {};

  if (name === 'check_calendar_slots') {
    const date =
      typeof args.date === 'string' && args.date.trim()
        ? args.date.trim()
        : new Date().toISOString().split('T')[0];
    const slots = store.getAvailableSlots(date);
    return {
      toolResponse: slots,
      actionSummary: `فحص المواعيد المتاحة ليوم ${date}`,
    };
  }

  if (name === 'schedule_appointment') {
    const validCategories = [
      'موعد عمل',
      'اجتماع عميل',
      'مراجعة مالية',
      'موعد شخصي / عيادة',
    ] as const;
    const rawCat = String(args.category ?? 'موعد عمل');
    const category = validCategories.includes(rawCat as (typeof validCategories)[number])
      ? (rawCat as Appointment['category'])
      : 'موعد عمل';

    const apt = store.addAppointment({
      title: String(args.title ?? `موعد مع ${context.counterpartyName}`),
      counterpartyName: String(args.counterpartyName ?? context.counterpartyName),
      phone: String(args.phone ?? context.phone),
      category,
      date: String(args.date ?? new Date().toISOString().split('T')[0]),
      time: String(args.time ?? '10:00'),
      durationMinutes: Number(args.durationMinutes) || 30,
      locationOrLink: String(args.locationOrLink ?? 'اتصال هاتفي / عبر الوكيل'),
      status: 'confirmed',
      notes: String(args.notes ?? 'تم تحديد الموعد وتأكيده عبر الوكيل الذكي.'),
      bookedByAgent: true,
    });

    if (context.contactId) {
      store.updateContact(context.contactId, {
        status: 'scheduled',
        lastContactedAt: new Date().toISOString(),
      });
    }

    return {
      toolResponse: { success: true, appointment: apt },
      actionSummary: `تثبيت موعد: ${apt.title} (${apt.date} · ${apt.time})`,
      appointmentCreated: apt,
    };
  }

  if (name === 'update_financial_agreement') {
    const targetName = String(args.counterpartyName ?? context.counterpartyName);
    const state = store.getState();
    const argContactId = typeof args.contactId === 'string' ? args.contactId.trim() : '';
    const ctxContactId = typeof context.contactId === 'string' ? context.contactId.trim() : '';
    const matched =
      (argContactId
        ? state.contactsAndFinance.find((c) => c.id === argContactId)
        : undefined) ||
      (ctxContactId
        ? state.contactsAndFinance.find((c) => c.id === ctxContactId)
        : undefined) ||
      state.contactsAndFinance.find(
        (c) =>
          c.name.includes(targetName) ||
          targetName.includes(c.name) ||
          c.organization.includes(targetName)
      );

    const statusMap = ['pending_call', 'in_negotiation', 'scheduled', 'settled'] as const;
    const rawStatus = String(args.newStatus ?? 'in_negotiation');
    const newStatus = statusMap.includes(rawStatus as (typeof statusMap)[number])
      ? (rawStatus as (typeof statusMap)[number])
      : 'in_negotiation';

    const noteLine = [
      String(args.summaryNote ?? ''),
      args.installmentPlan ? `خطة السداد: ${String(args.installmentPlan)}` : '',
      typeof args.agreedAmount === 'number'
        ? `المبلغ المتفق عليه: ${args.agreedAmount} ${state.agentProfile.currency}`
        : '',
    ]
      .filter(Boolean)
      .join(' · ');

    if (matched) {
      store.updateContact(matched.id, {
        status: newStatus,
        balanceAmount:
          typeof args.agreedAmount === 'number' && args.agreedAmount >= 0
            ? args.agreedAmount
            : matched.balanceAmount,
        lastContactedAt: new Date().toISOString(),
        notes: noteLine || matched.notes,
      });
    } else {
      store.addContact({
        name: targetName,
        organization: targetName,
        phone: context.phone || 'غير محدد',
        role: 'finance',
        balanceAmount: typeof args.agreedAmount === 'number' ? args.agreedAmount : 0,
        balanceDirection: 'receivable',
        dueDate: new Date().toISOString().split('T')[0],
        callObjective: String(args.summaryNote ?? 'متابعة اتفاق مالي'),
        status: newStatus,
        lastContactedAt: new Date().toISOString(),
        notes: noteLine,
      });
    }

    return {
      toolResponse: { success: true, status: newStatus, note: noteLine },
      actionSummary: `تحديث الاتفاق المالي مع ${targetName}: ${noteLine}`,
    };
  }

  if (name === 'conclude_call') {
    return {
      toolResponse: {
        success: true,
        outcome: String(args.outcome ?? 'اكتملت المكالمة'),
        summary: String(args.summary ?? ''),
      },
      actionSummary: `إنهاء المكالمة: ${String(args.outcome ?? 'مكتملة')}`,
    };
  }

  return {
    toolResponse: { error: `Unknown tool ${name}` },
  };
}

export async function generateSpeechWav(
  text: string,
  voiceName?: string
): Promise<string | undefined> {
  getApiKey();
  const cleanText = text.trim();
  if (!cleanText) return undefined;

  const chosenVoice = voiceName || store.getState().agentProfile.voiceName || 'Zephyr';

  const response = await ttsAi.models.generateContent({
    model: 'gemini-3.8-flash-lite-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: cleanText,
            speechMetadata: {
              style: 'Warm, confident, polite Arabic phone assistant voice',
            },
          } as unknown as { text: string },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: chosenVoice },
        },
      },
    },
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  return base64Audio;
}

export async function generateAgentCallTurn(params: {
  persona: AgentPersona;
  direction: CallDirection;
  counterpartyName: string;
  phone: string;
  objective: string;
  contactId?: string;
  history: Array<{ speaker: 'agent' | 'counterparty'; text: string }>;
  counterpartyMessage?: string;
  generateAudio?: boolean;
}): Promise<{
  replyText: string;
  audioBase64?: string;
  actionsTaken: string[];
  concluded?: { outcome: string; summary: string };
}> {
  getApiKey();
  const systemInstruction = buildAgentSystemInstruction(params);

  const contents: Content[] = [];
  for (const item of params.history) {
    contents.push({
      role: item.speaker === 'agent' ? 'model' : 'user',
      parts: [{ text: item.text }],
    });
  }

  if (params.counterpartyMessage && params.counterpartyMessage.trim()) {
    contents.push({
      role: 'user',
      parts: [{ text: params.counterpartyMessage.trim() }],
    });
  } else if (contents.length === 0) {
    contents.push({
      role: 'user',
      parts: [
        {
          text:
            params.direction === 'outbound'
              ? 'الطرف الآخر رفع السماعة للتو وقال: ألو، السلام عليكم، تفضل؟ ابدأ المكالمة الآن.'
              : 'المتصل على الخط الآن. رحب به بالنيابة عن المالك واسأله كيف يمكنك مساعدته.',
        },
      ],
    });
  }

  const actionsTaken: string[] = [];
  let concluded: { outcome: string; summary: string } | undefined;

  let currentResponse = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents,
    config: {
      systemInstruction,
      tools: [{ functionDeclarations: agentToolDeclarations }],
    },
  });

  // Up to 4 tool-execution rounds per turn
  for (let round = 0; round < 4; round++) {
    const calls = currentResponse.functionCalls;
    if (!calls || calls.length === 0) break;

    const prevContent = currentResponse.candidates?.[0]?.content;
    if (prevContent) {
      contents.push(prevContent);
    }

    const responseParts = calls.map((call) => {
      const exec = executeAgentToolCall(
        call.name ?? '',
        call.args as Record<string, unknown> | undefined,
        {
          phone: params.phone,
          counterpartyName: params.counterpartyName,
          contactId: params.contactId,
        }
      );
      if (exec.actionSummary) {
        actionsTaken.push(exec.actionSummary);
      }
      if (call.name === 'conclude_call') {
        concluded = {
          outcome: String(exec.toolResponse.outcome ?? 'اكتملت المكالمة'),
          summary: String(exec.toolResponse.summary ?? ''),
        };
      }
      return {
        functionResponse: {
          id: call.id,
          name: call.name ?? '',
          response: exec.toolResponse,
        },
      };
    });

    contents.push({
      role: 'user',
      parts: responseParts,
    });

    currentResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: agentToolDeclarations }],
      },
    });
  }

  const replyText =
    currentResponse.text?.trim() ||
    'أهلاً بك، تم تسجيل طلبك بنجاح وسنتابع معك في أقرب وقت.';

  let audioBase64: string | undefined;
  if (params.generateAudio) {
    try {
      audioBase64 = await generateSpeechWav(replyText);
    } catch (ttsErr) {
      console.error('TTS generation error (returning text cleanly):', ttsErr);
    }
  }

  return {
    replyText,
    audioBase64,
    actionsTaken,
    concluded,
  };
}

export async function runAutonomousOutboundCall(params: {
  persona: AgentPersona;
  counterpartyName: string;
  phone: string;
  objective: string;
  contactId?: string;
  counterpartySimulationHint?: string;
  generateAudio?: boolean;
}): Promise<CallLog> {
  getApiKey();
  const transcript: TranscriptTurn[] = [];
  const history: Array<{ speaker: 'agent' | 'counterparty'; text: string }> = [];
  const allActions: string[] = [];
  let concludedInfo: { outcome: string; summary: string } | undefined;

  const startMs = Date.now();

  const formatOffset = (sec: number) => {
    const m = Math.floor(sec / 60)
      .toString()
      .padStart(2, '0');
    const s = (sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  let elapsedSec = 4;

  // Turn 1: Agent opens the call
  const openTurn = await generateAgentCallTurn({
    persona: params.persona,
    direction: 'outbound',
    counterpartyName: params.counterpartyName,
    phone: params.phone,
    objective: params.objective,
    contactId: params.contactId,
    history: [],
    generateAudio: params.generateAudio,
  });

  history.push({ speaker: 'agent', text: openTurn.replyText });
  transcript.push({
    id: `turn-${Date.now()}-0`,
    speaker: 'agent',
    text: openTurn.replyText,
    timestamp: formatOffset(elapsedSec),
    audioBase64: openTurn.audioBase64,
  });
  allActions.push(...openTurn.actionsTaken);

  // Up to 3 back-and-forth turns
  const counterpartySystem = `أنت تلعب دور الطرف الآخر في مكالمة هاتفية باللغة العربية: "${params.counterpartyName}".
سياقك وشخصيتك في هذه المكالمة: ${
    params.counterpartySimulationHint ||
    (params.persona === 'finance'
      ? 'أنت مسؤول مالي أو عميل متعاون لكنك تطلب تفاصيل واضحة وقد تطلب تقسيطاً على دفعتين أو خصماً بسيطاً قبل الموافقة النهائية.'
      : params.persona === 'clients'
        ? 'أنت عميل مهتم تطرح سؤالاً واقعياً حول الخدمة أو التوقيت ثم تتفق على موعد مناسب.'
        : 'أنت موظف استقبال أو منسق مواعيد محترف تقترح وقتاً متاحاً وتؤكد الحجز.')
  }
قواعد: أجب بجملة أو جملتين طبيعيتين باللغة العربية كأنك في مكالمة هاتفية حقيقية. لا تطِل الكلام.`;

  for (let step = 1; step <= 3; step++) {
    if (concludedInfo) break;

    const cpContents: Content[] = history.map((h) => ({
      role: h.speaker === 'agent' ? 'user' : 'model',
      parts: [{ text: h.text }],
    }));

    const cpResponse = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: cpContents,
      config: { systemInstruction: counterpartySystem },
    });

    const cpText =
      cpResponse.text?.trim() || 'نعم، هذا يناسبني تماماً. شكراً لتواصلكم.';
    elapsedSec += 12;
    history.push({ speaker: 'counterparty', text: cpText });
    transcript.push({
      id: `turn-${Date.now()}-${step}c`,
      speaker: 'counterparty',
      text: cpText,
      timestamp: formatOffset(elapsedSec),
    });

    const agentTurn = await generateAgentCallTurn({
      persona: params.persona,
      direction: 'outbound',
      counterpartyName: params.counterpartyName,
      phone: params.phone,
      objective: params.objective,
      contactId: params.contactId,
      history: history.slice(0, -1),
      counterpartyMessage: cpText,
      generateAudio: params.generateAudio && step <= 2,
    });

    elapsedSec += 10;
    history.push({ speaker: 'agent', text: agentTurn.replyText });
    transcript.push({
      id: `turn-${Date.now()}-${step}a`,
      speaker: 'agent',
      text: agentTurn.replyText,
      timestamp: formatOffset(elapsedSec),
      audioBase64: agentTurn.audioBase64,
    });
    allActions.push(...agentTurn.actionsTaken);
    if (agentTurn.concluded) {
      concludedInfo = agentTurn.concluded;
      break;
    }
  }

  // Generate final concise summary if conclude_call wasn't triggered explicitly
  let finalOutcome = concludedInfo?.outcome || 'تم إتمام المكالمة بنجاح';
  let finalSummary = concludedInfo?.summary || '';
  if (!finalSummary) {
    const sumRes = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `لخص نتيجة هذه المكالمة في جملتين واضحتين باللغة العربية:\n${history
        .map((h) => `${h.speaker === 'agent' ? 'الوكيل' : 'الطرف الآخر'}: ${h.text}`)
        .join('\n')}`,
    });
    finalSummary = sumRes.text?.trim() || 'تم إجراء المكالمة وتبادل التفاصيل بنجاح.';
  }

  const durationSeconds = Math.max(
    elapsedSec + 6,
    Math.round((Date.now() - startMs) / 1000) + 35
  );

  const callLog = store.addCallLog({
    direction: 'outbound',
    mode: 'autonomous_sim',
    persona: params.persona,
    counterpartyName: params.counterpartyName,
    phone: params.phone,
    objective: params.objective,
    contactId: params.contactId,
    status: 'completed',
    startedAt: new Date().toISOString(),
    durationSeconds,
    transcript,
    summary: finalSummary,
    outcome: finalOutcome,
    actionsTaken: Array.from(new Set(allActions)),
  });

  return callLog;
}

const FALLBACK_VOICES: VoiceOption[] = [
  { id: 'Zephyr', displayName: 'Zephyr — هادئ ومتزن', gender: 'female' },
  { id: 'Kore', displayName: 'Kore — دافئ وواضح', gender: 'female' },
  { id: 'Puck', displayName: 'Puck — نشيط وودود', gender: 'male' },
  { id: 'Charon', displayName: 'Charon — رصين ومهني', gender: 'male' },
  { id: 'Fenrir', displayName: 'Fenrir — واثق وحازم', gender: 'male' },
  { id: 'Aoede', displayName: 'Aoede — واضح ومشرق', gender: 'female' },
];

export async function listAvailableVoices(): Promise<VoiceOption[]> {
  try {
    getApiKey();
    const res = await liveAi.voices.list({
      type: ['prebuilt'],
      page_size: 30,
    });
    const voices = res.voices ?? [];
    if (voices.length === 0) return FALLBACK_VOICES;

    const preferredIds = new Set([
      'Zephyr',
      'Kore',
      'Puck',
      'Charon',
      'Fenrir',
      'Aoede',
      'Leda',
      'Orus',
    ]);

    const sorted = [...voices].sort((a, b) => {
      const aPref = preferredIds.has(a.id ?? '') ? 0 : 1;
      const bPref = preferredIds.has(b.id ?? '') ? 0 : 1;
      return aPref - bPref;
    });

    return sorted.slice(0, 12).map((v) => ({
      id: v.id || 'Zephyr',
      displayName: v.display_name || v.id || 'Zephyr',
      gender: v.gender,
      description: v.description,
    }));
  } catch {
    return FALLBACK_VOICES;
  }
}
