import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AgentProfile,
  AndroidBridgeSettings,
  AndroidCallPhase,
  AppState,
  Appointment,
  CallLog,
  ContactFinanceItem,
  TranscriptTurn,
} from '../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'agent-state.json');
const BRIDGE_AUTH_FILE = path.join(DATA_DIR, 'bridge-auth.json');

interface BridgeAuthRecord {
  deviceId: string;
  tokenHash: string;
  pairedAt: string;
}

interface ActivePairingCode {
  codeHash: string;
  expiresAt: number;
  failedAttempts: number;
}

interface AdminCredentialRecord {
  saltHex: string;
  hashHex: string;
  updatedAt: string;
}

interface BridgeAuthFileData {
  device: BridgeAuthRecord | null;
  pendingPairing: ActivePairingCode | null;
  adminCredential?: AdminCredentialRecord | null;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexMatch(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getTodayOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

function createDefaultAndroidBridge(): AndroidBridgeSettings {
  return {
    paired: false,
    deviceId: '',
    deviceName: '',
    deviceModel: '',
    androidVersion: '',
    simNumber: '',
    simCarrier: 'يمن موبايل (Yemen Mobile)',
    isOnline: false,
    lastSeenAt: null,
    isDefaultDialer: false,
    hasCallPermissions: false,
    hasAudioPermissions: false,
    experimentalSpeakerBridge: true,
    activeCallId: null,
    activeCallPhase: 'idle',
    activeCallPhone: null,
  };
}

function createInitialState(): AppState {
  const today = getTodayOffset(0);
  const tomorrow = getTodayOffset(1);
  const dayAfter = getTodayOffset(2);

  const agentProfile: AgentProfile = {
    ownerName: 'أحمد المنصور',
    businessName: 'مكتب المنصور للاستشارات والأعمال',
    agentName: 'مرسال',
    voiceName: 'Zephyr',
    dialectStyle: 'العربية الفصحى المهنية (واضحة ودافئة)',
    workStart: '09:00',
    workEnd: '18:00',
    workDays: ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس'],
    currency: 'ر.س',
    maxDiscountPercent: 10,
    maxInstallments: 3,
    maxPaymentApproval: 5000,
    customInstructions:
      'ابدأ دائماً بالتعريف أنك المساعد الذكي الشخصي لأحمد المنصور. كن مهذباً ومباشراً، وأكّد أي موعد أو اتفاق مالي بتكرار التاريخ والوقت والمبلغ بوضوح قبل إنهاء المكالمة.',
  };

  const appointments: Appointment[] = [
    {
      id: 'apt-101',
      title: 'مراجعة عرض توريد مع شركة النخبة',
      counterpartyName: 'سارة العتيبي',
      phone: '+967 770 412 890',
      category: 'اجتماع عميل',
      date: today,
      time: '11:00',
      durationMinutes: 45,
      locationOrLink: 'مقر المكتب · قاعة الاجتماعات الرئيسية',
      status: 'confirmed',
      notes: 'مناقشة بنود العقد السنوي وجدول التسليم.',
      bookedByAgent: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'apt-102',
      title: 'متابعة تسوية فاتورة الربع الرابع',
      counterpartyName: 'خالد السديري',
      phone: '+967 711 901 332',
      category: 'مراجعة مالية',
      date: tomorrow,
      time: '13:30',
      durationMinutes: 30,
      locationOrLink: 'اتصال هاتفي مباشر',
      status: 'pending',
      notes: 'تأكيد جدولة الدفعة الثانية بقيمة 12,500 ر.س.',
      bookedByAgent: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'apt-103',
      title: 'فحص دوري — عيادة الدكتور طارق',
      counterpartyName: 'استقبال عيادة الصفوة',
      phone: '+967 772 234 560',
      category: 'موعد شخصي / عيادة',
      date: dayAfter,
      time: '16:00',
      durationMinutes: 30,
      locationOrLink: 'شارع حدة · الدور الثالث',
      status: 'confirmed',
      notes: 'تم الحجز والتأكيد المسبق عبر الوكيل.',
      bookedByAgent: true,
      createdAt: new Date().toISOString(),
    },
  ];

  const contactsAndFinance: ContactFinanceItem[] = [
    {
      id: 'cnt-201',
      name: 'خالد السديري',
      organization: 'مجموعة المدار التجارية',
      phone: '+967 771 901 332',
      role: 'finance',
      balanceAmount: 18500,
      balanceDirection: 'receivable',
      dueDate: tomorrow,
      callObjective:
        'تحصيل فاتورة رقم #INV-409 المستحقة، مع صلاحية تقديم تقسيط على دفعتين أو خصم سداد فوري حتى 5%.',
      status: 'in_negotiation',
      notes: 'طلب العميل مهلة حتى نهاية الأسبوع؛ يفضل التواصل ظهراً.',
    },
    {
      id: 'cnt-202',
      name: 'نورة القحطاني',
      organization: 'شركة آفاق للتطوير العقاري',
      phone: '+967 774 778 120',
      role: 'client',
      balanceAmount: 42000,
      balanceDirection: 'receivable',
      dueDate: dayAfter,
      callObjective:
        'الاتصال بالعميلة لمتابعة عرض الاستشارة وتحديد موعد اجتماع عرض تقديمي خلال هذا الأسبوع.',
      status: 'pending_call',
      notes: 'عميلة مهتمة بباقة الاستشارات السنوية.',
    },
    {
      id: 'cnt-203',
      name: 'فهد الدوسري',
      organization: 'مؤسسة التقنية السحابية',
      phone: '+967 776 330 914',
      role: 'vendor',
      balanceAmount: 3800,
      balanceDirection: 'payable',
      dueDate: getTodayOffset(4),
      callObjective:
        'التفاوض على تجديد اشتراك البنية التحتية وطلب خصم 10% مقابل السداد السنوي المقدم.',
      status: 'pending_call',
      notes: 'ضمن سقف الاعتماد المالي المباشر (5,000 ر.س).',
    },
    {
      id: 'cnt-204',
      name: 'استقبال عيادة الصفوة',
      organization: 'مركز الصفوة الطبي',
      phone: '+967 772 234 560',
      role: 'service',
      balanceAmount: 0,
      balanceDirection: 'neutral',
      dueDate: dayAfter,
      callObjective:
        'تقديم موعد الفحص الدوري ساعة واحدة أو تأكيد جاهزية التقارير قبل الزيارة.',
      status: 'scheduled',
      notes: 'يفضلون الاتصال بين 10 صباحاً و 4 عصراً.',
    },
  ];

  const callLogs: CallLog[] = [
    {
      id: 'call-301',
      direction: 'outbound',
      mode: 'autonomous_sim',
      persona: 'clients',
      carrier: 'yemen_mobile',
      counterpartyName: 'سارة العتيبي · شركة النخبة',
      phone: '+967 770 412 890',
      objective: 'تأكيد موعد مراجعة عرض التوريد وتثبيت الوقت في الجدول.',
      status: 'completed',
      startedAt: new Date(Date.now() - 3600 * 1000 * 3).toISOString(),
      durationSeconds: 118,
      summary: 'تم التواصل مع الأستاذة سارة وتثبيت موعد مراجعة عرض التوريد اليوم الساعة 11:00 صباحاً.',
      outcome: 'تم حجز وتأكيد الموعد',
      actionsTaken: ['تثبيت موعد: مراجعة عرض توريد مع شركة النخبة (11:00)'],
      transcript: [
        {
          id: 't-1',
          speaker: 'agent',
          text: 'السلام عليكم أستاذة سارة، معك مرسال المساعد الذكي الخاص بالأستاذ أحمد المنصور. أتصل لتأكيد موعد مراجعة عرض التوريد اليوم الساعة 11:00 صباحاً.',
          timestamp: '00:04',
        },
        {
          id: 't-2',
          speaker: 'counterparty',
          text: 'وعليكم السلام، نعم الساعة 11 صباحاً مناسبة جداً لي، سأكون في قاعة الاجتماعات الرئيسية.',
          timestamp: '00:18',
        },
        {
          id: 't-3',
          speaker: 'agent',
          text: 'ممتاز، تم تثبيت الموعد في جدول الأستاذ أحمد وإرسال التأكيد. شكراً جزيلاً لكِ ويومك سعيد.',
          timestamp: '00:29',
        },
      ],
    },
  ];

  return {
    agentProfile,
    androidBridge: createDefaultAndroidBridge(),
    appointments,
    contactsAndFinance,
    callLogs,
  };
}

export class AgentStore {
  private readonly dataDir: string;
  private readonly stateFile: string;
  private readonly bridgeAuthFile: string;
  private state: AppState;
  private bridgeAuth: BridgeAuthRecord | null = null;
  private activePairingCode: ActivePairingCode | null = null;
  private adminCredential: AdminCredentialRecord | null = null;
  private adminSessions = new Map<string, { expiresAt: number }>();
  private failedAdminLogins = { count: 0, lockedUntil: 0 };

  constructor(dataDir: string = DATA_DIR) {
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, 'agent-state.json');
    this.bridgeAuthFile = path.join(dataDir, 'bridge-auth.json');
    const authData = this.loadBridgeAuth();
    this.bridgeAuth = authData.device;
    this.activePairingCode = authData.pendingPairing;
    this.adminCredential = authData.adminCredential ?? null;
    this.state = this.load();
  }

  private loadBridgeAuth(): BridgeAuthFileData {
    try {
      if (fs.existsSync(this.bridgeAuthFile)) {
        const raw = fs.readFileSync(this.bridgeAuthFile, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<BridgeAuthFileData & BridgeAuthRecord>;
        // Backward compatibility if old single-object format exists
        if (parsed.deviceId && parsed.tokenHash) {
          return {
            device: {
              deviceId: String(parsed.deviceId),
              tokenHash: String(parsed.tokenHash),
              pairedAt: String(parsed.pairedAt || new Date().toISOString()),
            },
            pendingPairing: null,
            adminCredential: null,
          };
        }
        return {
          device:
            parsed.device?.deviceId && parsed.device?.tokenHash
              ? {
                  deviceId: String(parsed.device.deviceId),
                  tokenHash: String(parsed.device.tokenHash),
                  pairedAt: String(parsed.device.pairedAt || new Date().toISOString()),
                }
              : null,
          pendingPairing:
            parsed.pendingPairing?.codeHash &&
            typeof parsed.pendingPairing.expiresAt === 'number' &&
            parsed.pendingPairing.expiresAt > Date.now()
              ? parsed.pendingPairing
              : null,
          adminCredential:
            parsed.adminCredential?.saltHex && parsed.adminCredential?.hashHex
              ? {
                  saltHex: String(parsed.adminCredential.saltHex),
                  hashHex: String(parsed.adminCredential.hashHex),
                  updatedAt: String(parsed.adminCredential.updatedAt || new Date().toISOString()),
                }
              : null,
        };
      }
    } catch (err) {
      console.error('Failed to load bridge auth record:', err);
    }
    return { device: null, pendingPairing: null, adminCredential: null };
  }

  private persistBridgeAuth(): void {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (!this.bridgeAuth && !this.activePairingCode && !this.adminCredential) {
        if (fs.existsSync(this.bridgeAuthFile)) {
          fs.unlinkSync(this.bridgeAuthFile);
        }
      } else {
        const payload: BridgeAuthFileData = {
          device: this.bridgeAuth,
          pendingPairing: this.activePairingCode,
          adminCredential: this.adminCredential,
        };
        fs.writeFileSync(this.bridgeAuthFile, JSON.stringify(payload, null, 2), 'utf-8');
      }
    } catch (err) {
      console.error('Failed to persist bridge auth:', err);
    }
  }

  private sanitizeAndroidBridge(raw?: Partial<AndroidBridgeSettings>): AndroidBridgeSettings {
    const defaults = createDefaultAndroidBridge();
    const merged: AndroidBridgeSettings = {
      ...defaults,
      ...(raw ?? {}),
      paired: Boolean(this.bridgeAuth && (raw?.paired ?? true)),
      deviceId: this.bridgeAuth?.deviceId || raw?.deviceId || '',
      // Online and active-call states are ephemeral runtime states initialized false on boot
      isOnline: Boolean(raw?.isOnline),
      activeCallId: raw?.activeCallId ?? null,
      activeCallPhase: raw?.activeCallPhase ?? 'idle',
      activeCallPhone: raw?.activeCallPhone ?? null,
    };
    if (!this.bridgeAuth) {
      merged.paired = false;
      merged.isOnline = false;
      merged.deviceId = '';
    }
    return merged;
  }

  private load(): AppState {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (fs.existsSync(this.stateFile)) {
        const raw = fs.readFileSync(this.stateFile, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<AppState>;
        if (parsed && parsed.agentProfile && Array.isArray(parsed.appointments)) {
          const bridge = this.sanitizeAndroidBridge(parsed.androidBridge);
          bridge.isOnline = false;
          bridge.activeCallId = null;
          bridge.activeCallPhase = 'idle';
          bridge.activeCallPhone = null;

          return {
            agentProfile: parsed.agentProfile,
            androidBridge: bridge,
            appointments: parsed.appointments,
            contactsAndFinance: Array.isArray(parsed.contactsAndFinance)
              ? parsed.contactsAndFinance
              : [],
            callLogs: Array.isArray(parsed.callLogs) ? parsed.callLogs : [],
          };
        }
      }
    } catch (err) {
      console.error('Failed to load persisted state, initializing fresh store:', err);
    }
    const fresh = createInitialState();
    this.persist(fresh);
    return fresh;
  }

  private persist(nextState: AppState): void {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const sanitized: AppState = {
        ...nextState,
        androidBridge: this.sanitizeAndroidBridge(nextState.androidBridge),
      };
      fs.writeFileSync(this.stateFile, JSON.stringify(sanitized, null, 2), 'utf-8');
    } catch (err) {
      console.error('Failed to persist store:', err);
    }
  }

  // Admin Session & Credential Management
  isAdminEnvConfigured(): boolean {
    const raw = (process.env.MERSAL_ADMIN_PASSWORD || '').trim();
    return Boolean(raw && raw !== 'MY_ADMIN_PASSWORD');
  }

  requiresAdminSetup(): boolean {
    return !this.isAdminEnvConfigured() && !this.adminCredential;
  }

  private issueAdminSession(): { adminToken: string; expiresAt: string } {
    const adminToken = crypto.randomBytes(32).toString('hex');
    const expiresAtMs = Date.now() + 12 * 3600 * 1000;
    this.adminSessions.set(sha256Hex(adminToken), { expiresAt: expiresAtMs });
    return {
      adminToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  setupAdminPassword(password: string): { adminToken: string; expiresAt: string } {
    if (this.isAdminEnvConfigured()) {
      throw new Error('كلمة مرور المسؤول مضبوطة مسبقاً عبر متغيرات البيئة في الخادم.');
    }
    if (this.adminCredential) {
      throw new Error('تم إعداد كلمة مرور المسؤول مسبقاً. يرجى تسجيل الدخول.');
    }
    const clean = typeof password === 'string' ? password.trim() : '';
    if (clean.length < 8) {
      throw new Error('يجب أن تتكون كلمة مرور المسؤول من 8 أحرف على الأقل.');
    }

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(clean, saltHex, 64).toString('hex');
    this.adminCredential = {
      saltHex,
      hashHex,
      updatedAt: new Date().toISOString(),
    };
    this.persistBridgeAuth();
    return this.issueAdminSession();
  }

  verifyAdminLogin(password: string): { adminToken: string; expiresAt: string } {
    if (Date.now() < this.failedAdminLogins.lockedUntil) {
      throw new Error('تم تعليق محاولات الدخول مؤقتاً بسبب محاولات غير صحيحة متكررة. حاول بعد دقيقة.');
    }
    if (this.requiresAdminSetup()) {
      throw new Error('يجب إعداد كلمة مرور المسؤول أولاً قبل تسجيل الدخول.');
    }

    const candidate = typeof password === 'string' ? password : '';
    let valid = false;

    if (this.isAdminEnvConfigured()) {
      const expected = (process.env.MERSAL_ADMIN_PASSWORD || '').trim();
      valid = timingSafeHexMatch(sha256Hex(candidate), sha256Hex(expected));
    } else if (this.adminCredential) {
      const derivedHex = crypto
        .scryptSync(candidate, this.adminCredential.saltHex, 64)
        .toString('hex');
      valid = timingSafeHexMatch(derivedHex, this.adminCredential.hashHex);
    }

    if (!valid) {
      this.failedAdminLogins.count += 1;
      if (this.failedAdminLogins.count >= 5) {
        this.failedAdminLogins.lockedUntil = Date.now() + 60_000;
        this.failedAdminLogins.count = 0;
      }
      throw new Error('كلمة مرور المسؤول غير صحيحة.');
    }

    this.failedAdminLogins = { count: 0, lockedUntil: 0 };
    return this.issueAdminSession();
  }

  verifyAdminToken(candidateToken: string): boolean {
    if (!candidateToken || typeof candidateToken !== 'string') return false;
    const tokenHash = sha256Hex(candidateToken.trim());
    const entry = this.adminSessions.get(tokenHash);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.adminSessions.delete(tokenHash);
      return false;
    }
    return true;
  }

  revokeAdminToken(candidateToken: string): void {
    if (!candidateToken || typeof candidateToken !== 'string') return;
    this.adminSessions.delete(sha256Hex(candidateToken.trim()));
  }

  getState(): AppState {
    return {
      ...this.state,
      androidBridge: this.sanitizeAndroidBridge(this.state.androidBridge),
    };
  }

  updateProfile(patch: Partial<AgentProfile>): AgentProfile {
    this.state.agentProfile = { ...this.state.agentProfile, ...patch };
    this.persist(this.state);
    return this.state.agentProfile;
  }

  // Android Companion Pairing & Bridge Config
  createPairingCode(): { pairingCode: string; expiresAt: string } {
    const codeNum = crypto.randomInt(100000, 1000000);
    const pairingCode = String(codeNum);
    const expiresAtMs = Date.now() + 15 * 60 * 1000;
    this.activePairingCode = {
      codeHash: sha256Hex(pairingCode),
      expiresAt: expiresAtMs,
      failedAttempts: 0,
    };
    this.persistBridgeAuth();
    return {
      pairingCode,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  completePairing(params: {
    pairingCode: string;
    deviceName: string;
    deviceModel?: string;
    androidVersion?: string;
    simNumber?: string;
    simCarrier?: string;
  }): { deviceId: string; deviceToken: string; androidBridge: AndroidBridgeSettings } {
    if (!this.activePairingCode) {
      throw new Error('لا يوجد رمز اقتران نشط حالياً. يرجى توليد رمز جديد من إعدادات موقع الويب.');
    }
    if (Date.now() > this.activePairingCode.expiresAt) {
      this.activePairingCode = null;
      this.persistBridgeAuth();
      throw new Error('انتهت صلاحية رمز الاقتران. يرجى توليد رمز جديد من الموقع.');
    }

    const cleanCode = params.pairingCode.replace(/[^\d]/g, '').trim();
    const candidateHash = sha256Hex(cleanCode);
    const expectedBuf = Buffer.from(this.activePairingCode.codeHash, 'utf8');
    const candidateBuf = Buffer.from(candidateHash, 'utf8');
    const matches =
      expectedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(expectedBuf, candidateBuf);

    if (!matches) {
      this.activePairingCode.failedAttempts += 1;
      if (this.activePairingCode.failedAttempts >= 5) {
        this.activePairingCode = null;
        this.persistBridgeAuth();
        throw new Error('تم إبطال رمز الاقتران بعد عدة محاولات غير صحيحة. أنشئ رمزاً جديداً.');
      }
      this.persistBridgeAuth();
      throw new Error('رمز الاقتران غير صحيح. تأكد من كتابة الأرقام الستة كما ظهرت في الإعدادات.');
    }

    // Consume pairing code immediately
    this.activePairingCode = null;

    const deviceId = `and-${crypto.randomBytes(6).toString('hex')}`;
    const deviceToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(deviceToken);

    this.bridgeAuth = {
      deviceId,
      tokenHash,
      pairedAt: new Date().toISOString(),
    };
    this.persistBridgeAuth();

    this.state.androidBridge = {
      ...this.state.androidBridge,
      paired: true,
      deviceId,
      deviceName: params.deviceName.trim() || 'هاتف Android',
      deviceModel: (params.deviceModel || '').trim(),
      androidVersion: (params.androidVersion || '12').trim(),
      simNumber: (params.simNumber || this.state.androidBridge.simNumber || '').trim(),
      simCarrier: (params.simCarrier || 'يمن موبايل (Yemen Mobile)').trim(),
      isOnline: false,
      lastSeenAt: new Date().toISOString(),
      activeCallId: null,
      activeCallPhase: 'idle',
      activeCallPhone: null,
    };
    this.persist(this.state);

    return {
      deviceId,
      deviceToken,
      androidBridge: this.getState().androidBridge,
    };
  }

  verifyDeviceToken(candidateToken: string): { valid: boolean; deviceId: string } {
    if (!candidateToken || !this.bridgeAuth) {
      return { valid: false, deviceId: '' };
    }
    const candidateHash = sha256Hex(candidateToken.trim());
    const a = Buffer.from(candidateHash, 'utf8');
    const b = Buffer.from(this.bridgeAuth.tokenHash, 'utf8');
    if (a.length !== b.length) {
      return { valid: false, deviceId: '' };
    }
    const valid = crypto.timingSafeEqual(a, b);
    return {
      valid,
      deviceId: valid ? this.bridgeAuth.deviceId : '',
    };
  }

  unpairAndroidDevice(): AndroidBridgeSettings {
    this.bridgeAuth = null;
    this.activePairingCode = null;
    this.persistBridgeAuth();
    const preservedSim = this.state.androidBridge.simNumber;
    const preservedExp = this.state.androidBridge.experimentalSpeakerBridge;
    this.state.androidBridge = {
      ...createDefaultAndroidBridge(),
      simNumber: preservedSim,
      experimentalSpeakerBridge: preservedExp,
    };
    this.persist(this.state);
    return this.getState().androidBridge;
  }

  updateAndroidBridgeConfig(patch: {
    simNumber?: string;
    simCarrier?: string;
    experimentalSpeakerBridge?: boolean;
  }): AndroidBridgeSettings {
    this.state.androidBridge = {
      ...this.state.androidBridge,
      ...(typeof patch.simNumber === 'string' ? { simNumber: patch.simNumber.trim() } : {}),
      ...(typeof patch.simCarrier === 'string' ? { simCarrier: patch.simCarrier.trim() } : {}),
      ...(typeof patch.experimentalSpeakerBridge === 'boolean'
        ? { experimentalSpeakerBridge: patch.experimentalSpeakerBridge }
        : {}),
    };
    this.persist(this.state);
    return this.getState().androidBridge;
  }

  updateAndroidRuntimeStatus(patch: {
    isOnline?: boolean;
    lastSeenAt?: string;
    isDefaultDialer?: boolean;
    hasCallPermissions?: boolean;
    hasAudioPermissions?: boolean;
    deviceName?: string;
    deviceModel?: string;
    androidVersion?: string;
    simCarrier?: string;
    simNumber?: string;
    activeCallId?: string | null;
    activeCallPhase?: AndroidCallPhase;
    activeCallPhone?: string | null;
  }): AndroidBridgeSettings {
    this.state.androidBridge = {
      ...this.state.androidBridge,
      ...patch,
    };
    return this.getState().androidBridge;
  }

  getAvailableSlots(date: string): { date: string; busySlots: string[]; openSlots: string[] } {
    const candidateSlots = [
      '09:00',
      '10:00',
      '11:00',
      '12:00',
      '13:30',
      '14:30',
      '15:30',
      '16:30',
      '17:30',
    ];
    const bookedForDate = this.state.appointments
      .filter((a) => a.date === date && a.status !== 'cancelled')
      .map((a) => a.time);

    const openSlots = candidateSlots.filter((slot) => !bookedForDate.includes(slot));
    return { date, busySlots: bookedForDate, openSlots };
  }

  addAppointment(input: Omit<Appointment, 'id' | 'createdAt'>): Appointment {
    const item: Appointment = {
      ...input,
      id: `apt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: new Date().toISOString(),
    };
    this.state.appointments = [item, ...this.state.appointments];
    this.persist(this.state);
    return item;
  }

  updateAppointment(id: string, patch: Partial<Appointment>): Appointment | null {
    const idx = this.state.appointments.findIndex((a) => a.id === id);
    if (idx === -1) return null;
    this.state.appointments[idx] = { ...this.state.appointments[idx], ...patch };
    this.persist(this.state);
    return this.state.appointments[idx];
  }

  deleteAppointment(id: string): boolean {
    const before = this.state.appointments.length;
    this.state.appointments = this.state.appointments.filter((a) => a.id !== id);
    this.persist(this.state);
    return this.state.appointments.length < before;
  }

  addContact(input: Omit<ContactFinanceItem, 'id'>): ContactFinanceItem {
    const item: ContactFinanceItem = {
      ...input,
      id: `cnt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    };
    this.state.contactsAndFinance = [item, ...this.state.contactsAndFinance];
    this.persist(this.state);
    return item;
  }

  updateContact(id: string, patch: Partial<ContactFinanceItem>): ContactFinanceItem | null {
    const idx = this.state.contactsAndFinance.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.state.contactsAndFinance[idx] = { ...this.state.contactsAndFinance[idx], ...patch };
    this.persist(this.state);
    return this.state.contactsAndFinance[idx];
  }

  deleteContact(id: string): boolean {
    const before = this.state.contactsAndFinance.length;
    this.state.contactsAndFinance = this.state.contactsAndFinance.filter((c) => c.id !== id);
    this.persist(this.state);
    return this.state.contactsAndFinance.length < before;
  }

  addCallLog(log: Omit<CallLog, 'id'>): CallLog {
    const item: CallLog = {
      ...log,
      id: `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    };
    this.state.callLogs = [item, ...this.state.callLogs];
    this.persist(this.state);
    return item;
  }

  updateCallLog(id: string, patch: Partial<CallLog>): CallLog | null {
    const idx = this.state.callLogs.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.state.callLogs[idx] = { ...this.state.callLogs[idx], ...patch };
    this.persist(this.state);
    return this.state.callLogs[idx];
  }

  getCallLog(id: string): CallLog | undefined {
    return this.state.callLogs.find((c) => c.id === id);
  }

  appendTranscriptTurn(callId: string, turn: TranscriptTurn): CallLog | null {
    const idx = this.state.callLogs.findIndex((c) => c.id === callId);
    if (idx === -1) return null;
    this.state.callLogs[idx].transcript.push(turn);
    this.persist(this.state);
    return this.state.callLogs[idx];
  }
}

export const store = new AgentStore();
