export type AgentPersona = 'scheduler' | 'clients' | 'finance';

export type CallDirection = 'outbound' | 'inbound';

export type CallMode = 'live_voice' | 'interactive_tts' | 'autonomous_sim' | 'android_sim';

export type CarrierId = 'yemen_mobile' | 'sabafon';

export type AndroidCallPhase =
  | 'idle'
  | 'command_sent'
  | 'dialing'
  | 'ringing'
  | 'active'
  | 'disconnected'
  | 'failed';

export type AppointmentStatus = 'confirmed' | 'pending' | 'completed' | 'cancelled';

export type ContactRole = 'client' | 'finance' | 'vendor' | 'service';

export type BalanceDirection = 'receivable' | 'payable' | 'neutral';

export type ContactStatus = 'pending_call' | 'in_negotiation' | 'scheduled' | 'settled';

export interface AndroidBridgeSettings {
  paired: boolean;
  deviceId: string;
  deviceName: string;
  deviceModel: string;
  androidVersion: string;
  simNumber: string;
  simCarrier: string;
  isOnline: boolean;
  lastSeenAt: string | null;
  isDefaultDialer: boolean;
  hasCallPermissions: boolean;
  hasAudioPermissions: boolean;
  experimentalSpeakerBridge: boolean;
  activeCallId: string | null;
  activeCallPhase: AndroidCallPhase;
  activeCallPhone: string | null;
}

export interface AgentProfile {
  ownerName: string;
  businessName: string;
  agentName: string;
  voiceName: string;
  dialectStyle: string;
  workStart: string;
  workEnd: string;
  workDays: string[];
  currency: string;
  maxDiscountPercent: number;
  maxInstallments: number;
  maxPaymentApproval: number;
  customInstructions: string;
}

export interface Appointment {
  id: string;
  title: string;
  counterpartyName: string;
  phone: string;
  category: 'موعد عمل' | 'اجتماع عميل' | 'مراجعة مالية' | 'موعد شخصي / عيادة';
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  durationMinutes: number;
  locationOrLink: string;
  status: AppointmentStatus;
  notes: string;
  bookedByAgent: boolean;
  createdAt: string;
}

export interface ContactFinanceItem {
  id: string;
  name: string;
  organization: string;
  phone: string;
  role: ContactRole;
  balanceAmount: number;
  balanceDirection: BalanceDirection;
  dueDate: string;
  callObjective: string;
  status: ContactStatus;
  lastContactedAt?: string;
  notes: string;
}

export interface TranscriptTurn {
  id: string;
  speaker: 'agent' | 'counterparty' | 'system';
  text: string;
  timestamp: string;
  audioBase64?: string;
}

export interface CallLog {
  id: string;
  direction: CallDirection;
  mode: CallMode;
  persona: AgentPersona;
  carrier?: CarrierId;
  carrierCallId?: string;
  counterpartyName: string;
  phone: string;
  objective: string;
  contactId?: string;
  status: 'active' | 'completed' | 'scheduled' | 'missed';
  startedAt: string;
  durationSeconds: number;
  transcript: TranscriptTurn[];
  summary: string;
  outcome: string;
  actionsTaken: string[];
}

export interface AppState {
  agentProfile: AgentProfile;
  androidBridge: AndroidBridgeSettings;
  appointments: Appointment[];
  contactsAndFinance: ContactFinanceItem[];
  callLogs: CallLog[];
}

export interface VoiceOption {
  id: string;
  displayName: string;
  gender?: string;
  description?: string;
}
