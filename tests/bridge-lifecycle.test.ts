import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentStore, store } from '../server/store.ts';
import { AndroidBridgeManager, isConfirmedAnswer } from '../server/androidBridge.ts';

describe('Admin authentication & pairing store', () => {
  let tmpDir = '';

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mersal-store-test-'));
  });

  after(() => {
    delete process.env.MERSAL_ADMIN_PASSWORD;
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('requires first-run setup when MERSAL_ADMIN_PASSWORD is unset, hashes with scrypt, and verifies sessions', () => {
    delete process.env.MERSAL_ADMIN_PASSWORD;
    const isolated = new AgentStore(tmpDir);

    assert.equal(isolated.isAdminEnvConfigured(), false);
    assert.equal(isolated.requiresAdminSetup(), true);
    assert.throws(() => isolated.verifyAdminLogin('anything'), /إعداد كلمة مرور/);
    assert.throws(() => isolated.setupAdminPassword('short'), /8 أحرف/);

    const setupSession = isolated.setupAdminPassword('MersalSecret#2026');
    assert.ok(setupSession.adminToken.length >= 32);
    assert.equal(isolated.requiresAdminSetup(), false);
    assert.equal(isolated.verifyAdminToken(setupSession.adminToken), true);

    assert.throws(() => isolated.setupAdminPassword('AnotherSecret#2026'), /مسبقاً/);
    assert.throws(() => isolated.verifyAdminLogin('WrongPassword'), /غير صحيحة/);

    const loginSession = isolated.verifyAdminLogin('MersalSecret#2026');
    assert.equal(isolated.verifyAdminToken(loginSession.adminToken), true);
    isolated.revokeAdminToken(loginSession.adminToken);
    assert.equal(isolated.verifyAdminToken(loginSession.adminToken), false);
  });

  it('overrides stored password when MERSAL_ADMIN_PASSWORD env var is configured', () => {
    process.env.MERSAL_ADMIN_PASSWORD = 'EnvOverridePassword#99';
    const isolated = new AgentStore(tmpDir);

    assert.equal(isolated.isAdminEnvConfigured(), true);
    assert.equal(isolated.requiresAdminSetup(), false);
    assert.throws(() => isolated.verifyAdminLogin('MersalSecret#2026'), /غير صحيحة/);

    const envSession = isolated.verifyAdminLogin('EnvOverridePassword#99');
    assert.equal(isolated.verifyAdminToken(envSession.adminToken), true);
  });

  it('locks pairing code after 5 invalid attempts and validates single-use device token issuance', () => {
    const isolated = new AgentStore(tmpDir);
    const { pairingCode } = isolated.createPairingCode();
    assert.match(pairingCode, /^\d{6}$/);

    const wrongCode = pairingCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      assert.throws(
        () =>
          isolated.completePairing({
            pairingCode: wrongCode,
            deviceName: 'Test Phone',
          }),
        /غير صحيح/
      );
    }
    assert.throws(
      () =>
        isolated.completePairing({
          pairingCode: wrongCode,
          deviceName: 'Test Phone',
        }),
      /تم إبطال رمز الاقتران/
    );

    const fresh = isolated.createPairingCode();
    const paired = isolated.completePairing({
      pairingCode: fresh.pairingCode,
      deviceName: 'Pixel 6 Android 12',
      simNumber: '+967770464353',
    });

    assert.ok(paired.deviceToken.length >= 32);
    assert.equal(isolated.verifyDeviceToken(paired.deviceToken).valid, true);
    assert.equal(isolated.verifyDeviceToken('invalid-token').valid, false);

    // Single-use pairing code cannot be reused
    assert.throws(
      () =>
        isolated.completePairing({
          pairingCode: fresh.pairingCode,
          deviceName: 'Second Phone',
        }),
      /لا يوجد رمز اقتران نشط/
    );

    isolated.unpairAndroidDevice();
    assert.equal(isolated.verifyDeviceToken(paired.deviceToken).valid, false);
  });
});

describe('Android call answer detection & audio session lifecycle', () => {
  const dataDir = path.resolve(process.cwd(), 'data');
  const statePath = path.join(dataDir, 'agent-state.json');
  const bridgeAuthPath = path.join(dataDir, 'bridge-auth.json');
  let originalStateRaw: string | null = null;
  let originalAuthRaw: string | null = null;

  before(() => {
    originalStateRaw = fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf-8') : null;
    originalAuthRaw = fs.existsSync(bridgeAuthPath) ? fs.readFileSync(bridgeAuthPath, 'utf-8') : null;
  });

  after(() => {
    if (originalStateRaw !== null) {
      fs.writeFileSync(statePath, originalStateRaw, 'utf-8');
    }
    if (originalAuthRaw !== null) {
      fs.writeFileSync(bridgeAuthPath, originalAuthRaw, 'utf-8');
    } else if (fs.existsSync(bridgeAuthPath)) {
      fs.unlinkSync(bridgeAuthPath);
    }
  });

  it('rejects unconfirmed or telephony_fallback OFFHOOK active states', () => {
    assert.equal(isConfirmedAnswer({}), false);
    assert.equal(isConfirmedAnswer({ answerConfirmed: false, answerSource: 'incall_service' }), false);
    assert.equal(
      isConfirmedAnswer({ answerConfirmed: true, answerSource: 'telephony_fallback' }),
      false
    );
    assert.equal(isConfirmedAnswer({ answerConfirmed: true, answerSource: 'incall_service' }), true);
    assert.equal(isConfirmedAnswer({ answerConfirmed: true, answerSource: 'manual_web' }), true);
  });

  it('blocks audio session startup on dialing, ringing, and unconfirmed active; allows confirmed active; cleans up on disconnect', async () => {
    const { pairingCode } = store.createPairingCode();
    store.completePairing({
      pairingCode,
      deviceName: 'Samsung Android 12',
      simNumber: '+967770464353',
    });

    const sentToDevice: string[] = [];
    const sentToUi: Array<{ type?: string; phase?: string; message?: string }> = [];

    const mockDeviceWs = {
      readyState: 1, // WebSocket.OPEN
      send: (payload: string) => {
        sentToDevice.push(payload);
      },
      on: () => {},
      close: () => {},
    } as unknown as import('ws').WebSocket;

    const mockUiWs = {
      readyState: 1,
      send: (payload: string) => {
        sentToUi.push(JSON.parse(payload));
      },
      on: () => {},
    } as unknown as import('ws').WebSocket;

    const manager = new AndroidBridgeManager();
    manager.registerUiClient(mockUiWs);
    manager.attachDeviceSocket(mockDeviceWs);

    const { callLog } = await manager.dispatchOutboundDial({
      toPhone: '+967770412890',
      counterpartyName: 'عميل تجريبي',
      persona: 'clients',
      objective: 'تأكيد موعد',
      experimentalSpeakerBridge: false,
    });

    assert.equal(sentToDevice.length, 1);
    assert.equal(manager.hasActiveLiveSession(), false);
    assert.equal(manager.getActiveCallSnapshot()?.answeredAtMs, undefined);

    await manager.handleDeviceCallState(callLog.id, 'dialing', {
      answerConfirmed: false,
      answerSource: 'telephony_fallback',
    });
    assert.equal(manager.hasActiveLiveSession(), false);
    assert.equal(manager.getActiveCallSnapshot()?.answeredAtMs, undefined);

    await manager.handleDeviceCallState(callLog.id, 'ringing', {
      answerConfirmed: false,
      answerSource: 'incall_service',
    });
    assert.equal(manager.hasActiveLiveSession(), false);
    assert.equal(manager.getActiveCallSnapshot()?.answeredAtMs, undefined);

    // Simulate unconfirmed OFFHOOK masquerading as active
    await manager.handleDeviceCallState(callLog.id, 'active', {
      answerConfirmed: false,
      answerSource: 'telephony_fallback',
    });
    assert.equal(manager.getActiveCallSnapshot()?.answeredAtMs, undefined);
    assert.equal(manager.hasActiveLiveSession(), false);
    assert.ok(sentToUi.some((e) => e.type === 'bridge:error'));

    // Now confirm real STATE_ACTIVE from InCallService
    await manager.handleDeviceCallState(callLog.id, 'active', {
      answerConfirmed: true,
      answerSource: 'incall_service',
    });
    assert.ok(typeof manager.getActiveCallSnapshot()?.answeredAtMs === 'number');
    assert.equal(store.getState().androidBridge.activeCallPhase, 'active');

    // Disconnect cleanly tears down call & resets activeCall
    await manager.handleDeviceCallState(callLog.id, 'disconnected', {
      durationSeconds: 18,
    });
    assert.equal(manager.getActiveCallSnapshot(), null);
    assert.equal(manager.hasActiveLiveSession(), false);
    assert.equal(store.getState().androidBridge.activeCallId, null);
    assert.equal(store.getCallLog(callLog.id)?.status, 'completed');
    assert.equal(store.getCallLog(callLog.id)?.durationSeconds, 18);

    manager.disconnectDevice();
  });
});
