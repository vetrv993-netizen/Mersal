import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import { LiveServerMessage, Modality } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { store } from './server/store.ts';
import {
  agentToolDeclarations,
  buildAgentSystemInstruction,
  executeAgentToolCall,
  generateAgentCallTurn,
  generateSpeechWav,
  listAvailableVoices,
  liveAi,
  runAutonomousOutboundCall,
} from './server/geminiService.ts';
import { androidBridgeManager } from './server/androidBridge.ts';
import type { AgentPersona, CallDirection, CallLog } from './src/types.ts';

const PORT = 3000;

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY') || raw.includes('API_KEY_INVALID') || raw.includes('400')) {
    return {
      status: 400,
      message: 'تعذر التحقق من مفتاح Gemini API. يرجى التأكد من إعداده في لوحة Settings > Secrets.',
    };
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'صلاحية الوصول إلى نموذج Gemini غير متاحة لهذا المفتاح (Settings > Secrets).',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'تم الوصول للحد المؤقت لطلبات الذكاء الاصطناعي. يرجى المحاولة بعد لحظات.',
    };
  }
  return {
    status: 500,
    message: raw || 'حدث خطأ غير متوقع في الخادم.',
  };
}

function getBaseAppUrl(req: express.Request): string {
  const origin = req.get('origin');
  if (origin && (origin.startsWith('https://') || origin.startsWith('http://'))) {
    return origin.replace(/\/$/, '');
  }
  const host = req.get('x-forwarded-host') || req.get('host');
  if (host) {
    const proto = req.get('x-forwarded-proto') || req.protocol;
    return `${proto}://${host}`.replace(/\/$/, '');
  }
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/$/, '');
  }
  return 'http://localhost:3000';
}

function extractBearerToken(headerValue?: string): string {
  if (!headerValue || typeof headerValue !== 'string') return '';
  return headerValue.startsWith('Bearer ') ? headerValue.slice(7).trim() : '';
}

function requireAdminAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const token = extractBearerToken(req.headers.authorization);
  if (!store.verifyAdminToken(token)) {
    res.status(401).json({ error: 'مطلوب تسجيل دخول المسؤول للوصول إلى هذه الخدمة.' });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: false }));

  // 0. Admin Authentication API
  app.get('/api/auth/status', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    res.json({
      envConfigured: store.isAdminEnvConfigured(),
      requiresSetup: store.requiresAdminSetup(),
      authenticated: store.verifyAdminToken(token),
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const session = store.setupAdminPassword(password);
      res.status(201).json({
        adminToken: session.adminToken,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر إعداد كلمة مرور المسؤول.',
      });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const session = store.verifyAdminLogin(password);
      res.json({
        adminToken: session.adminToken,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر تسجيل الدخول.';
      const status = message.includes('تعليق') ? 429 : message.includes('إعداد') ? 409 : 401;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (token) {
      store.revokeAdminToken(token);
    }
    res.json({ ok: true });
  });

  // 1. Workspace State & CRUD API (Admin Protected)
  app.get('/api/state', requireAdminAuth, (_req, res) => {
    res.json(store.getState());
  });

  app.put('/api/profile', requireAdminAuth, (req, res) => {
    try {
      const updated = store.updateProfile(req.body ?? {});
      res.json({ agentProfile: updated });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/appointments', requireAdminAuth, (req, res) => {
    try {
      const body = req.body ?? {};
      if (!body.title || !body.date || !body.time) {
        res.status(400).json({ error: 'يرجى إدخال عنوان الموعد والتاريخ والوقت.' });
        return;
      }
      const created = store.addAppointment({
        title: String(body.title),
        counterpartyName: String(body.counterpartyName || 'جهة خارجية'),
        phone: String(body.phone || ''),
        category: body.category || 'موعد عمل',
        date: String(body.date),
        time: String(body.time),
        durationMinutes: Number(body.durationMinutes) || 30,
        locationOrLink: String(body.locationOrLink || 'اتصال هاتفي'),
        status: body.status || 'confirmed',
        notes: String(body.notes || ''),
        bookedByAgent: Boolean(body.bookedByAgent),
      });
      res.status(201).json({ appointment: created, state: store.getState() });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.patch('/api/appointments/:id', requireAdminAuth, (req, res) => {
    const updated = store.updateAppointment(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'الموعد غير موجود.' });
      return;
    }
    res.json({ appointment: updated, state: store.getState() });
  });

  app.delete('/api/appointments/:id', requireAdminAuth, (req, res) => {
    const removed = store.deleteAppointment(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'الموعد غير موجود.' });
      return;
    }
    res.json({ ok: true, state: store.getState() });
  });

  app.post('/api/contacts', requireAdminAuth, (req, res) => {
    const body = req.body ?? {};
    if (!body.name) {
      res.status(400).json({ error: 'يرجى إدخال اسم العميل أو الجهة.' });
      return;
    }
    const created = store.addContact({
      name: String(body.name),
      organization: String(body.organization || body.name),
      phone: String(body.phone || ''),
      role: body.role || 'client',
      balanceAmount: Number(body.balanceAmount) || 0,
      balanceDirection: body.balanceDirection || 'neutral',
      dueDate: String(body.dueDate || new Date().toISOString().split('T')[0]),
      callObjective: String(body.callObjective || 'متابعة وتنسيق موعد'),
      status: body.status || 'pending_call',
      notes: String(body.notes || ''),
    });
    res.status(201).json({ contact: created, state: store.getState() });
  });

  app.patch('/api/contacts/:id', requireAdminAuth, (req, res) => {
    const updated = store.updateContact(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'السجل غير موجود.' });
      return;
    }
    res.json({ contact: updated, state: store.getState() });
  });

  app.delete('/api/contacts/:id', requireAdminAuth, (req, res) => {
    const removed = store.deleteContact(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'السجل غير موجود.' });
      return;
    }
    res.json({ ok: true, state: store.getState() });
  });

  // 2. Gemini Voices & Speech API (Admin Protected)
  app.get('/api/voices', requireAdminAuth, async (_req, res) => {
    const voices = await listAvailableVoices();
    res.json({ voices });
  });

  app.post('/api/tts', requireAdminAuth, async (req, res) => {
    try {
      const { text, voiceName } = req.body ?? {};
      if (!text || typeof text !== 'string') {
        res.status(400).json({ error: 'النص مطلوب لتوليد الصوت.' });
        return;
      }
      const audioBase64 = await generateSpeechWav(text, voiceName);
      if (!audioBase64) {
        res.status(500).json({ error: 'لم يتم إرجاع بيانات صوتية من النموذج.' });
        return;
      }
      res.json({ audioBase64, mimeType: 'audio/wav' });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 3. AI Call Turn & Autonomous Call Runner (Admin Protected)
  app.post('/api/calls/turn', requireAdminAuth, async (req, res) => {
    try {
      const {
        persona = 'scheduler',
        direction = 'outbound',
        counterpartyName = 'المتصل',
        phone = '',
        objective = '',
        contactId,
        history = [],
        counterpartyMessage,
        generateAudio = true,
      } = req.body ?? {};

      const result = await generateAgentCallTurn({
        persona,
        direction,
        counterpartyName,
        phone,
        objective,
        contactId,
        history,
        counterpartyMessage,
        generateAudio,
      });

      res.json({
        ...result,
        state: store.getState(),
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/calls/save-log', requireAdminAuth, (req, res) => {
    try {
      const body = req.body as Omit<CallLog, 'id'>;
      const saved = store.addCallLog({
        direction: body.direction || 'outbound',
        mode: body.mode || 'interactive_tts',
        persona: body.persona || 'scheduler',
        counterpartyName: body.counterpartyName || 'غير محدد',
        phone: body.phone || '',
        objective: body.objective || '',
        contactId: body.contactId,
        status: body.status || 'completed',
        startedAt: body.startedAt || new Date().toISOString(),
        durationSeconds: Number(body.durationSeconds) || 30,
        transcript: Array.isArray(body.transcript) ? body.transcript : [],
        summary: body.summary || 'مكالمة مسجلة عبر الوكيل الذكي.',
        outcome: body.outcome || 'مكتملة',
        actionsTaken: Array.isArray(body.actionsTaken) ? body.actionsTaken : [],
      });
      res.status(201).json({ callLog: saved, state: store.getState() });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/calls/autonomous-run', requireAdminAuth, async (req, res) => {
    try {
      const {
        persona = 'scheduler',
        counterpartyName,
        phone = '',
        objective,
        contactId,
        counterpartySimulationHint,
        generateAudio = true,
      } = req.body ?? {};

      if (!counterpartyName || !objective) {
        res.status(400).json({ error: 'يرجى تحديد اسم الجهة وهدف المكالمة.' });
        return;
      }

      const callLog = await runAutonomousOutboundCall({
        persona,
        counterpartyName,
        phone,
        objective,
        contactId,
        counterpartySimulationHint,
        generateAudio,
      });

      res.status(201).json({
        callLog,
        state: store.getState(),
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 4. Android 12 Companion Bridge (Yemen Mobile SIM) API
  app.post('/api/android-bridge/pair-code', requireAdminAuth, (req, res) => {
    const { pairingCode, expiresAt } = store.createPairingCode();
    const serverBaseUrl = getBaseAppUrl(req);
    const wsBridgeUrl = `${serverBaseUrl.replace(/^http/, 'ws')}/ws/android-bridge`;
    const mobileBridgeUrl = `${serverBaseUrl}/?mode=phone&pair=${pairingCode}`;
    res.json({
      pairingCode,
      expiresAt,
      serverBaseUrl,
      wsBridgeUrl,
      mobileBridgeUrl,
    });
  });

  // Intentionally open to pairing device carrying the short-lived 6-digit pairing code
  app.post('/api/android-bridge/pair', (req, res) => {
    try {
      const body = req.body ?? {};
      let pairingCode = typeof body.pairingCode === 'string' ? body.pairingCode.trim() : '';

      // Also support pasting full mobile pairing URL (?mode=phone&pair=123456)
      if (!/^\d{6}$/.test(pairingCode) && pairingCode.includes('pair=')) {
        const match = pairingCode.match(/pair=(\d{6})/);
        if (match) pairingCode = match[1];
      }
      pairingCode = pairingCode.replace(/[^\d]/g, '');

      const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';

      if (!/^\d{6}$/.test(pairingCode)) {
        res.status(400).json({ error: 'يجب إدخال رمز اقتران صحيح مكوّن من 6 أرقام.' });
        return;
      }

      const result = store.completePairing({
        pairingCode,
        deviceName: deviceName || 'هاتف Android',
        deviceModel: typeof body.deviceModel === 'string' ? body.deviceModel : '',
        androidVersion: typeof body.androidVersion === 'string' ? body.androidVersion : '12',
        simNumber: typeof body.simNumber === 'string' ? body.simNumber : '',
        simCarrier: typeof body.simCarrier === 'string' ? body.simCarrier : 'يمن موبايل',
      });

      androidBridgeManager.broadcastUi({
        type: 'bridge:state',
        state: store.getState(),
      });

      const serverBaseUrl = getBaseAppUrl(req);
      res.status(201).json({
        deviceId: result.deviceId,
        deviceToken: result.deviceToken,
        wsUrl: `${serverBaseUrl.replace(/^http/, 'ws')}/ws/android-bridge`,
        androidBridge: result.androidBridge,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر إتمام عملية الاقتران.',
      });
    }
  });

  app.post('/api/android-bridge/unpair', requireAdminAuth, (_req, res) => {
    androidBridgeManager.disconnectDevice();
    const androidBridge = store.unpairAndroidDevice();
    androidBridgeManager.broadcastUi({
      type: 'bridge:state',
      state: store.getState(),
    });
    res.json({ androidBridge, state: store.getState() });
  });

  app.put('/api/android-bridge/config', requireAdminAuth, (req, res) => {
    const body = req.body ?? {};
    const androidBridge = store.updateAndroidBridgeConfig({
      simNumber: typeof body.simNumber === 'string' ? body.simNumber : undefined,
      simCarrier: typeof body.simCarrier === 'string' ? body.simCarrier : undefined,
      experimentalSpeakerBridge:
        typeof body.experimentalSpeakerBridge === 'boolean'
          ? body.experimentalSpeakerBridge
          : undefined,
    });
    androidBridgeManager.broadcastUi({
      type: 'bridge:state',
      state: store.getState(),
    });
    res.json({ androidBridge, state: store.getState() });
  });

  app.post('/api/android-bridge/dial', requireAdminAuth, async (req, res) => {
    try {
      const {
        toPhone,
        counterpartyName = '',
        persona = 'clients',
        objective = 'التواصل مع العميل وتلبية طلبه أو تحديد موعد.',
        contactId,
        experimentalSpeakerBridge,
      } = req.body ?? {};

      if (!toPhone || typeof toPhone !== 'string') {
        res.status(400).json({ error: 'يرجى إدخال رقم الهاتف المستهدف.' });
        return;
      }

      const result = await androidBridgeManager.dispatchOutboundDial({
        toPhone,
        counterpartyName: String(counterpartyName),
        persona:
          persona === 'scheduler' || persona === 'finance' || persona === 'clients'
            ? persona
            : 'clients',
        objective: String(objective),
        contactId: typeof contactId === 'string' ? contactId : undefined,
        experimentalSpeakerBridge:
          typeof experimentalSpeakerBridge === 'boolean'
            ? experimentalSpeakerBridge
            : undefined,
      });

      res.status(201).json({
        ...result,
        state: store.getState(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر إرسال أمر الاتصال إلى هاتف Android.',
      });
    }
  });

  app.post('/api/android-bridge/hangup', requireAdminAuth, (req, res) => {
    const callId = typeof req.body?.callId === 'string' ? req.body.callId : undefined;
    const sent = androidBridgeManager.sendHangupCommand(callId);
    if (!sent) {
      res.status(409).json({ error: 'هاتف Android غير متصل حالياً لإرسال أمر الإنهاء.' });
      return;
    }
    res.json({ ok: true });
  });

  // 5. HTTP Server + WebSocket Upgrades
  const server = http.createServer(app);
  const browserLiveWss = new WebSocketServer({ noServer: true });
  const androidBridgeWss = new WebSocketServer({ noServer: true });
  const bridgeUiWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = request.url || '';

    if (reqUrl.startsWith('/ws/live') || reqUrl.startsWith('/ws/bridge-ui')) {
      const bearer = extractBearerToken(request.headers.authorization);
      if (bearer && !store.verifyAdminToken(bearer)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const targetWss = reqUrl.startsWith('/ws/live') ? browserLiveWss : bridgeUiWss;
      targetWss.handleUpgrade(request, socket, head, (ws) => {
        (ws as WebSocket & { adminPreAuthenticated?: boolean }).adminPreAuthenticated = Boolean(bearer);
        targetWss.emit('connection', ws, request);
      });
      return;
    }

    if (reqUrl.startsWith('/ws/android-bridge')) {
      const authHeader = request.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : typeof request.headers['x-device-token'] === 'string'
          ? request.headers['x-device-token'].trim()
          : '';

      if (bearerToken) {
        const verification = store.verifyDeviceToken(bearerToken);
        if (!verification.valid) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        androidBridgeWss.handleUpgrade(request, socket, head, (ws) => {
          (ws as WebSocket & { preAuthenticated?: boolean }).preAuthenticated = true;
          androidBridgeWss.emit('connection', ws, request);
        });
        return;
      }

      // Allow browser phone-bridge WebSocket to authenticate via first-message { type: 'auth', deviceToken }
      androidBridgeWss.handleUpgrade(request, socket, head, (ws) => {
        (ws as WebSocket & { preAuthenticated?: boolean }).preAuthenticated = false;
        androidBridgeWss.emit('connection', ws, request);
      });
      return;
    }

    socket.destroy();
  });

  androidBridgeWss.on('connection', (rawWs: WebSocket) => {
    const ws = rawWs as WebSocket & { preAuthenticated?: boolean };
    if (ws.preAuthenticated) {
      androidBridgeManager.attachDeviceSocket(ws);
      return;
    }

    const authTimeout = setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Auth timeout');
      }
    }, 6000);

    const onAuthMessage = (raw: WebSocket.RawData) => {
      try {
        const pkt = JSON.parse(raw.toString()) as { type?: string; deviceToken?: string };
        if (pkt.type !== 'auth' || typeof pkt.deviceToken !== 'string') {
          clearTimeout(authTimeout);
          ws.close(4001, 'Auth required');
          return;
        }
        const check = store.verifyDeviceToken(pkt.deviceToken);
        if (!check.valid) {
          clearTimeout(authTimeout);
          ws.close(4001, 'Invalid token');
          return;
        }
        clearTimeout(authTimeout);
        ws.off('message', onAuthMessage);
        androidBridgeManager.attachDeviceSocket(ws);
        ws.send(JSON.stringify({ type: 'auth:ok', deviceId: check.deviceId }));
      } catch {
        clearTimeout(authTimeout);
        ws.close(4001, 'Invalid auth payload');
      }
    };

    ws.on('message', onAuthMessage);
    ws.on('close', () => clearTimeout(authTimeout));
  });

  bridgeUiWss.on('connection', (rawWs: WebSocket) => {
    const ws = rawWs as WebSocket & { adminPreAuthenticated?: boolean };
    if (ws.adminPreAuthenticated) {
      ws.send(JSON.stringify({ type: 'auth:ok' }));
      androidBridgeManager.registerUiClient(ws);
      return;
    }

    const authTimeout = setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Admin auth timeout');
      }
    }, 6000);

    const onAuthMessage = (raw: WebSocket.RawData) => {
      try {
        const pkt = JSON.parse(raw.toString()) as { type?: string; adminToken?: string };
        if (pkt.type !== 'auth' || typeof pkt.adminToken !== 'string') {
          clearTimeout(authTimeout);
          ws.close(4001, 'Admin auth required');
          return;
        }
        if (!store.verifyAdminToken(pkt.adminToken)) {
          clearTimeout(authTimeout);
          ws.close(4001, 'Invalid admin token');
          return;
        }
        clearTimeout(authTimeout);
        ws.off('message', onAuthMessage);
        ws.send(JSON.stringify({ type: 'auth:ok' }));
        androidBridgeManager.registerUiClient(ws);
      } catch {
        clearTimeout(authTimeout);
        ws.close(4001, 'Invalid auth payload');
      }
    };

    ws.on('message', onAuthMessage);
    ws.on('close', () => clearTimeout(authTimeout));
  });

  // Browser Microphone Live Voice Session (Admin Protected)
  browserLiveWss.on('connection', (rawWs: WebSocket) => {
    const clientWs = rawWs as WebSocket & { adminPreAuthenticated?: boolean };
    let isAdminAuthenticated = Boolean(clientWs.adminPreAuthenticated);
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let callContext: {
      persona: AgentPersona;
      direction: CallDirection;
      counterpartyName: string;
      phone: string;
      objective: string;
      contactId?: string;
    } = {
      persona: 'scheduler',
      direction: 'outbound',
      counterpartyName: 'جهة الاتصال',
      phone: '',
      objective: '',
    };

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const authTimeout = isAdminAuthenticated
      ? null
      : setTimeout(() => {
          if (!isAdminAuthenticated && clientWs.readyState === WebSocket.OPEN) {
            clientWs.close(4001, 'Admin auth timeout');
          }
        }, 6000);

    clientWs.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as {
          type: string;
          adminToken?: string;
          data?: string;
          text?: string;
          persona?: AgentPersona;
          direction?: CallDirection;
          counterpartyName?: string;
          phone?: string;
          objective?: string;
          contactId?: string;
        };

        if (!isAdminAuthenticated) {
          if (msg.type !== 'auth' || typeof msg.adminToken !== 'string') {
            if (authTimeout) clearTimeout(authTimeout);
            clientWs.close(4001, 'Admin auth required');
            return;
          }
          if (!store.verifyAdminToken(msg.adminToken)) {
            if (authTimeout) clearTimeout(authTimeout);
            clientWs.close(4001, 'Invalid admin token');
            return;
          }
          if (authTimeout) clearTimeout(authTimeout);
          isAdminAuthenticated = true;
          safeSend({ type: 'auth:ok' });
          return;
        }

        if (msg.type === 'start') {
          const key = process.env.GEMINI_API_KEY;
          if (!key || key === 'MY_GEMINI_API_KEY') {
            safeSend({
              type: 'error',
              message: 'مفتاح GEMINI_API_KEY غير مضبوط في الإعدادات (Settings > Secrets).',
            });
            return;
          }

          callContext = {
            persona: msg.persona || 'scheduler',
            direction: msg.direction || 'outbound',
            counterpartyName: msg.counterpartyName || 'المتصل',
            phone: msg.phone || '',
            objective: msg.objective || 'إجراء مكالمة وحجز موعد مناسب.',
            contactId: msg.contactId,
          };

          const profile = store.getState().agentProfile;
          const systemInstruction = buildAgentSystemInstruction(callContext);

          liveSession = await liveAi.live.connect({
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
                  if (part.inlineData?.data) {
                    safeSend({ type: 'audio', data: part.inlineData.data });
                  }
                }

                if (sc?.interrupted) {
                  safeSend({ type: 'interrupted' });
                }

                if (sc?.inputTranscription?.text) {
                  safeSend({
                    type: 'input_transcript',
                    text: sc.inputTranscription.text,
                  });
                }

                if (sc?.outputTranscription?.text) {
                  safeSend({
                    type: 'output_transcript',
                    text: sc.outputTranscription.text,
                  });
                }

                if (sc?.turnComplete) {
                  safeSend({ type: 'turn_complete' });
                }

                const calls = message.toolCall?.functionCalls;
                if (calls && calls.length > 0 && liveSession) {
                  const functionResponses = calls.map((call) => {
                    const exec = executeAgentToolCall(
                      call.name ?? '',
                      call.args as Record<string, unknown> | undefined,
                      {
                        phone: callContext.phone,
                        counterpartyName: callContext.counterpartyName,
                        contactId: callContext.contactId,
                      }
                    );
                    if (exec.actionSummary) {
                      safeSend({
                        type: 'tool_executed',
                        actionSummary: exec.actionSummary,
                        state: store.getState(),
                      });
                    }
                    return {
                      id: call.id,
                      name: call.name ?? '',
                      response: exec.toolResponse,
                    };
                  });

                  liveSession.sendToolResponse({ functionResponses });
                }
              },
              onerror: (err) => {
                console.error('Gemini Live error:', err);
                safeSend({
                  type: 'error',
                  message: 'انقطع الاتصال الصوتي الحي مع Gemini Live.',
                });
              },
              onclose: () => {
                safeSend({ type: 'closed' });
              },
            },
          });

          safeSend({ type: 'ready' });

          if (callContext.direction === 'outbound') {
            liveSession.sendRealtimeInput({
              text: 'الطرف الآخر رفع السماعة للتو وقال: ألو السلام عليكم. ابدأ المكالمة الآن بصوتك وعرف بنفسك واذكر سبب الاتصال باختصار.',
            });
          } else {
            liveSession.sendRealtimeInput({
              text: 'وصلت مكالمة واردة الآن. رحب بالمتصل بالنيابة عن المالك واسأله كيف يمكنك مساعدته.',
            });
          }
        } else if (msg.type === 'audio' && msg.data && liveSession) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'text' && msg.text && liveSession) {
          liveSession.sendRealtimeInput({ text: msg.text });
        } else if (msg.type === 'stop') {
          if (liveSession) {
            liveSession.close();
            liveSession = null;
          }
          safeSend({ type: 'closed' });
        }
      } catch (err) {
        const formatted = formatGeminiError(err);
        safeSend({ type: 'error', message: formatted.message });
      }
    });

    clientWs.on('close', () => {
      if (authTimeout) clearTimeout(authTimeout);
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    });
  });

  // Vite middleware in dev, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Mersal AI Voice Agent server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
