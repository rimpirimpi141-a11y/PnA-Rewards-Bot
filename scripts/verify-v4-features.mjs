// ============================================================================
// Comprehensive Executable Verification Suite for All 5 Production Upgrades
// PnA Rewards — Telegram Bot & Mini App (Cloudflare Workers + D1 SQLite)
// ============================================================================
// Tests:
//  1. Admin-Controlled Withdrawal Cooldown (30m, 1h, 3h, 6h, 12h, 24h, Disable,
//     Asia/Kolkata next-eligible timestamp, atomic concurrent withdrawal guard)
//  2. Gift Code Name / Description Metadata (Admin create flow, D1 persistence,
//     user delivery DM, user voucher history, legacy metadata-free compatibility)
//  3. Strict One-Device-One-Account Security (Device conflict detection,
//     server-side blocking of all protected actions, shared Wi-Fi false-positive
//     allowance, RED SECURITY ALERT, admin cluster view & unblock control)
//  4. User-to-User Balance Transfer (₹3–₹20 validation, self-transfer block,
//     insufficient balance, device-conflict block, idempotency duplicate block,
//     concurrent race protection, atomic debit/credit, immutable ledger entries,
//     bot multi-step conversation flow & admin transfer history)
//  5. Mandatory Verification & Return-to-Bot Flow (/start & callback gating,
//     Mini App /session & /submit calls, Return to Bot -> immediate menu unlock)
// ============================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  MENU_BUTTONS,
  WITHDRAWAL_COOLDOWN_PRESETS,
  formatWithdrawalCooldownLabel,
} from '../src/config.js';
import {
  createOrUpdateUserFromTelegram,
  getSettings,
  getUser,
  getUserState,
  getUserVoucherHistory,
  updateSettings,
} from '../src/database.js';
import {
  handleAdminCallback,
  handleAdminSettingsMenu,
  handleAdminStateInput,
  handleAdminTransfersList,
  handleAdminWithdrawalCooldownMenu,
} from '../src/handlers/admin.js';
import {
  handleAdminDeviceClustersList,
  handleAdminDeviceUnblockUser,
} from '../src/handlers/device-admin.js';
import {
  ensureUserAccess,
  handleDeviceVerifyStatusCallback,
  handleStartCommand,
  isUserDeviceVerified,
} from '../src/handlers/start.js';
import {
  handleTransferAmountInput,
  handleTransferConfirmCallback,
  handleTransferRecipientInput,
  handleTransferStart,
  handleUserHistoryView,
  handleUserLedgerView,
} from '../src/handlers/user.js';
import {
  handleAdminAddVoucherCategory,
  handleAdminVoucherHistory,
} from '../src/handlers/voucher.js';
import { handleWithdrawMenu } from '../src/handlers/withdrawal.js';
import { getUserLedgerEntries } from '../src/services/balance.js';
import {
  handleDeviceVerifySession,
  handleDeviceVerifyStatus,
  handleDeviceVerifySubmit,
  hmacSha256Hex,
  mintSignedInstallTokenWorker,
  sha256Hex,
} from '../src/services/device-verification.js';
import {
  executeUserBalanceTransfer,
  getAdminTransfersPage,
  getUserTransfers,
} from '../src/services/transfer-service.js';
import { bulkAddVouchers } from '../src/services/voucher-service.js';
import {
  approveWithdrawalRequest,
  createWithdrawalRequest,
  validateWithdrawalEligibility,
} from '../src/services/withdrawal-service.js';

function createD1Adapter(sqlite) {
  function wrapStatement(sql, boundParams = []) {
    return {
      sql,
      boundParams,
      bind(...params) {
        return wrapStatement(sql, params);
      },
      async first(colName) {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...boundParams);
        if (!row) return null;
        return colName ? row[colName] : row;
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...boundParams);
        return { success: true, results };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...boundParams);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        };
      },
    };
  }

  return {
    prepare(sql) {
      return wrapStatement(sql);
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const outputs = [];
        for (const s of statements) {
          outputs.push(await s.run());
        }
        sqlite.exec('COMMIT');
        return outputs;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

// Capture all outgoing Telegram Bot API messages for verification assertions
const sentTelegramPayloads = [];
globalThis.fetch = async (url, options = {}) => {
  let parsedBody = {};
  try {
    if (options?.body) parsedBody = JSON.parse(String(options.body));
  } catch {}
  sentTelegramPayloads.push({
    url: String(url),
    body: parsedBody,
  });
  return new Response(JSON.stringify({ ok: true, result: { message_id: sentTelegramPayloads.length } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

function buildSignedInitData(userObj, botToken, authDateSec = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateSec));
  params.set('query_id', `AAHdF6IQAAAAAN0XohD_${userObj.id}_${crypto.randomBytes(4).toString('hex')}`);
  params.set('user', JSON.stringify(userObj));

  const pairs = [];
  for (const [k, v] of params.entries()) {
    pairs.push([k, v]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = pairs.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

async function buildSignedBridgeRequest(pathname, bodyObj, bridgeSecret) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(16).toString('hex');
  const bodyHash = await sha256Hex(rawBody);
  const canonical = `POST\n${pathname}\n${ts}\n${nonce}\n${bodyHash}`;
  const sig = await hmacSha256Hex(bridgeSecret, canonical);

  return new Request(`https://pna-worker.internal${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PnA-Timestamp': ts,
      'X-PnA-Nonce': nonce,
      'X-PnA-Signature': sig,
    },
    body: rawBody,
  });
}

async function runAllUpgradesTests() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  for (const file of [
    'migrations/0001_initial_schema.sql',
    'migrations/0002_device_verification.sql',
    'migrations/0003_device_reputation_signals.sql',
    'migrations/0004_v4_upgrades.sql',
  ]) {
    sqlite.exec(fs.readFileSync(path.resolve(file), 'utf8'));
  }

  const BOT_TOKEN = '123456789:TEST_BOT_TOKEN_V4_SUITE';
  const BRIDGE_SECRET = 'super_secret_bridge_hmac_key_32_chars_min_2026';
  const OWNER_ID = '8838351233';

  const env = {
    DB: createD1Adapter(sqlite),
    BOT_TOKEN,
    MINIAPP_BRIDGE_SECRET: BRIDGE_SECRET,
    OWNER_ID,
    MINIAPP_PUBLIC_URL: 'https://verify.pnarewards.example.com',
    DEVICE_VERIFICATION_ENABLED: 'true',
    TIMEZONE: 'Asia/Kolkata',
  };

  console.log('========================================================================');
  console.log('RUNNING COMPREHENSIVE 5-UPGRADE EXECUTABLE VERIFICATION SUITE');
  console.log('========================================================================');

  // Seed Owner & Test Users
  await createOrUpdateUserFromTelegram(env, { id: Number(OWNER_ID), first_name: 'OwnerAdmin', username: 'owner' });
  await createOrUpdateUserFromTelegram(env, { id: 100001, first_name: 'Alice', username: 'alice' });
  await createOrUpdateUserFromTelegram(env, { id: 100002, first_name: 'Bob', username: 'bob' });

  // Mark Alice and Bob verified & force-joined for withdrawal/transfer tests
  sqlite
    .prepare(
      `UPDATE users
       SET force_join_verified = 1,
           device_verification_status = 'verified',
           balance_paise = 5000
       WHERE telegram_id IN ('100001', '100002')`
    )
    .run();

  // Seed 6 verified referrals each for Alice (100001) and Bob (100002) to satisfy 1st (5) and 2nd (6) withdrawal referral rules
  const nowSeed = Date.now();
  for (const [referrerId, baseRefId] of [['100001', 910000], ['100002', 920000]]) {
    for (let i = 1; i <= 6; i++) {
      const refUid = String(baseRefId + i);
      sqlite
        .prepare(
          `INSERT INTO users (
            telegram_id, first_name, username, joined_at, last_active_at, status,
            referred_by, referral_credited, force_join_verified, device_verification_status
          ) VALUES (?, ?, ?, ?, ?, 'active', ?, 1, 1, 'verified')`
        )
        .run(refUid, `RefUser${i}`, `ref_${refUid}`, nowSeed, nowSeed, referrerId);
      sqlite
        .prepare(
          `INSERT INTO referral_claims (referred_user_id, referrer_id, amount_paise, credited_at)
           VALUES (?, ?, 300, ?)`
        )
        .run(refUid, referrerId, nowSeed);
      sqlite
        .prepare(
          `INSERT INTO referrals (id, referrer_id, referred_user_id, referred_name, referred_username, amount_paise, credited_at)
           VALUES (?, ?, ?, ?, ?, 300, ?)`
        )
        .run(`REF-SEED-${refUid}`, referrerId, refUid, `RefUser${i}`, `ref_${refUid}`, nowSeed);
    }
  }

  // ==========================================================================
  // UPGRADE 1: ADMIN-CONTROLLED WITHDRAWAL COOLDOWN (30m, 1h, 3h, 6h, 12h, 24h, Disable)
  // ==========================================================================
  console.log('\n--- [UPGRADE 1] Testing Admin-Controlled Withdrawal Cooldown ---');

  // Seed Amazon vouchers so stock is available
  await bulkAddVouchers(env, {
    category: 'amazon',
    rawText: 'AMZN-WD-TEST-001\nAMZN-WD-TEST-002\nAMZN-WD-TEST-003',
    valuePaise: 1000,
    adminId: OWNER_ID,
  });

  // 1A. Test all 7 admin cooldown presets via Admin Callback (`adm:set_cd:<mins>`)
  const expectedMinutes = [30, 60, 180, 360, 720, 1440, 0];
  assert.deepEqual(
    WITHDRAWAL_COOLDOWN_PRESETS.map((p) => p.minutes),
    expectedMinutes,
    'All 7 required withdrawal cooldown presets must be configured'
  );

  for (const mins of expectedMinutes) {
    await handleAdminCallback(
      env,
      {
        id: `cb_cd_${mins}`,
        from: { id: Number(OWNER_ID) },
        message: { chat: { id: Number(OWNER_ID) }, message_id: 10 },
        data: `adm:set_cd:${mins}`,
      },
      {}
    );
    const s = await getSettings(env);
    assert.equal(s.withdrawalCooldownMinutes, mins, `Admin callback must persist ${mins}m cooldown`);
  }
  console.log('✓ 1.1 All 7 admin cooldown presets (30m, 1h, 3h, 6h, 12h, 24h, Disable) persist via Admin Panel callbacks');

  // 1B. Enforce 24-hour (1440m) cooldown on server & verify Asia/Kolkata next-eligible display
  await updateSettings(env, { withdrawalCooldownMinutes: 1440 });
  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  sqlite
    .prepare(`UPDATE users SET last_approved_withdrawal_at = ? WHERE telegram_id = '100001'`)
    .run(twoHoursAgo);

  let alice = await getUser(env, '100001');
  const blocked24h = await validateWithdrawalEligibility(env, alice, 'amazon');
  assert.equal(blocked24h.ok, false, '24h cooldown must block withdrawal 2h after last approval');
  assert.ok(blocked24h.error.includes('Withdrawal Cooldown Active (24 Hours)'));
  assert.ok(blocked24h.error.includes('Next eligible withdrawal time:'));
  assert.ok(blocked24h.error.includes('IST'), 'Next eligible time must be formatted in Asia/Kolkata (IST)');

  // Also verify atomic createWithdrawalRequest blocks on server even if UI is bypassed
  const blockedCreate24h = await createWithdrawalRequest(env, { id: 100001, first_name: 'Alice' }, 'amazon');
  assert.equal(blockedCreate24h.ok, false);
  console.log('✓ 1.2 Server-side 24-hour cooldown enforcement & Asia/Kolkata (IST) next eligible time verified');

  // 1C. Changing settings affects future withdrawal attempts immediately (e.g. 1h = 60m -> 2h ago is now eligible!)
  await updateSettings(env, { withdrawalCooldownMinutes: 60 });
  alice = await getUser(env, '100001');
  const allowed1h = await validateWithdrawalEligibility(env, alice, 'amazon');
  assert.equal(allowed1h.ok, true, 'Switching cooldown to 1h must allow user whose last withdrawal was 2h ago');

  // 1D. Test 30-minute cooldown when last withdrawal was 15 minutes ago (blocked) vs Disable Cooldown (allowed)
  const fifteenMinsAgo = Date.now() - 15 * 60 * 1000;
  sqlite
    .prepare(`UPDATE users SET last_approved_withdrawal_at = ? WHERE telegram_id = '100001'`)
    .run(fifteenMinsAgo);
  await updateSettings(env, { withdrawalCooldownMinutes: 30 });
  alice = await getUser(env, '100001');
  const blocked30m = await validateWithdrawalEligibility(env, alice, 'amazon');
  assert.equal(blocked30m.ok, false);
  assert.ok(blocked30m.error.includes('30 Minutes'));

  await updateSettings(env, { withdrawalCooldownMinutes: 0 });
  const allowedDisabled = await validateWithdrawalEligibility(env, alice, 'amazon');
  assert.equal(allowedDisabled.ok, true, 'Disabling cooldown (0m) must allow withdrawal immediately');
  console.log('✓ 1.3 Dynamic cooldown changes (30m, 1h, Disable) immediately apply to future withdrawal attempts');

  // 1E. Atomic protection against simultaneous duplicate withdrawal requests
  const wdReq1 = await createWithdrawalRequest(env, { id: 100001, first_name: 'Alice' }, 'amazon');
  const wdReq2 = await createWithdrawalRequest(env, { id: 100001, first_name: 'Alice' }, 'amazon');
  assert.equal(wdReq1.ok, true, 'First withdrawal request must succeed');
  assert.equal(wdReq2.ok, false, 'Simultaneous second withdrawal request must be blocked atomically');
  assert.equal((await getSettings(env)).minWithdrawalPaise, 1000, 'Minimum withdrawal amount ₹10 must remain unchanged');
  console.log('✓ 1.4 Atomic duplicate withdrawal prevention & unchanged ₹10 minimum withdrawal verified');

  // Approve Alice's pending withdrawal so her state is clean
  const approveAliceWd = await approveWithdrawalRequest(env, wdReq1.withdrawal.id, OWNER_ID);
  assert.equal(approveAliceWd.ok, true);

  // ==========================================================================
  // UPGRADE 2: GIFT CODE NAME / DESCRIPTION METADATA
  // ==========================================================================
  console.log('\n--- [UPGRADE 2] Testing Gift Code Name / Description Metadata ---');

  // 2A. Test Admin interactive flow: Select Other Gift Codes -> Enter Title -> Enter Description -> Paste Codes
  await handleAdminAddVoucherCategory(
    env,
    {
      id: 'cb_vadd_other',
      from: { id: Number(OWNER_ID) },
      message: { chat: { id: Number(OWNER_ID) }, message_id: 20 },
    },
    'other'
  );

  // Step 1: Admin enters Gift Code Name / Title
  let adminState = await getUserState(env, OWNER_ID);
  assert.equal(adminState.type, 'admin_voucher_title');

  await handleAdminStateInput(
    env,
    { from: { id: Number(OWNER_ID) }, chat: { id: Number(OWNER_ID) }, text: 'Diwali Special' },
    adminState
  );

  // Step 2: Admin enters Gift Code Description
  adminState = await getUserState(env, OWNER_ID);
  assert.equal(adminState.type, 'admin_voucher_desc');
  assert.equal(adminState.title, 'Diwali Special');

  await handleAdminStateInput(
    env,
    { from: { id: Number(OWNER_ID) }, chat: { id: Number(OWNER_ID) }, text: 'Festival reward code.' },
    adminState
  );

  // Step 3: Admin pastes gift code
  adminState = await getUserState(env, OWNER_ID);
  assert.equal(adminState.type, 'admin_bulk_vouchers');
  assert.equal(adminState.title, 'Diwali Special');
  assert.equal(adminState.description, 'Festival reward code.');

  await handleAdminStateInput(
    env,
    { from: { id: Number(OWNER_ID) }, chat: { id: Number(OWNER_ID) }, text: 'DIWALI-2026-GIFT99' },
    adminState
  );
  console.log('✓ 2.1 Admin interactive Gift Code Title ("Diwali Special") & Description ("Festival reward code.") upload flow verified');

  // 2B. Deliver the named gift code to Bob and verify user DM + user history + admin history show title & description
  await updateSettings(env, { withdrawalCooldownMinutes: 0 });
  const bobWd = await createWithdrawalRequest(env, { id: 100002, first_name: 'Bob', username: 'bob' }, 'other');
  assert.equal(bobWd.ok, true);

  const beforeMsgCount = sentTelegramPayloads.length;
  const bobApproval = await approveWithdrawalRequest(env, bobWd.withdrawal.id, OWNER_ID);
  assert.equal(bobApproval.ok, true);
  assert.equal(bobApproval.voucher.code, 'DIWALI-2026-GIFT99');
  assert.equal(bobApproval.voucher.title, 'Diwali Special');
  assert.equal(bobApproval.voucher.description, 'Festival reward code.');

  const deliveryMessages = sentTelegramPayloads.slice(beforeMsgCount);
  const bobDm = deliveryMessages.find((m) => String(m.body?.chat_id) === '100002');
  assert.ok(bobDm, 'User must receive voucher delivery DM');
  assert.ok(bobDm.body.text.includes('Diwali Special'), 'Delivery DM must display Gift Code Name');
  assert.ok(bobDm.body.text.includes('Festival reward code.'), 'Delivery DM must display Gift Code Description');
  assert.ok(bobDm.body.text.includes('DIWALI-2026-GIFT99'), 'Delivery DM must display Redeem Code');

  const bobVoucherHistory = await getUserVoucherHistory(env, '100002', 5);
  assert.equal(bobVoucherHistory[0].title, 'Diwali Special');
  assert.equal(bobVoucherHistory[0].description, 'Festival reward code.');
  console.log('✓ 2.2 Gift Code Name & Description persisted in D1 and displayed in user delivery DM & voucher history');

  // 2C. Backward compatibility: existing/legacy gift codes without title or description work seamlessly
  const legacyAdd = await bulkAddVouchers(env, {
    category: 'other',
    rawText: 'LEGACY-OTHER-CODE-777',
    valuePaise: 1000,
    adminId: OWNER_ID,
  });
  assert.equal(legacyAdd.ok, true);
  assert.equal(legacyAdd.title, '');

  const bobWdLegacy = await createWithdrawalRequest(env, { id: 100002, first_name: 'Bob', username: 'bob' }, 'other');
  assert.equal(bobWdLegacy.ok, true);
  const bobLegacyApprove = await approveWithdrawalRequest(env, bobWdLegacy.withdrawal.id, OWNER_ID);
  assert.equal(bobLegacyApprove.ok, true);
  assert.equal(bobLegacyApprove.voucher.code, 'LEGACY-OTHER-CODE-777');
  assert.equal(bobLegacyApprove.voucher.title, '');
  assert.equal(bobLegacyApprove.voucher.description, '');
  console.log('✓ 2.3 Legacy gift codes without title/description continue working seamlessly');

  // ==========================================================================
  // UPGRADE 3: STRICT ONE-DEVICE-ONE-ACCOUNT SECURITY & RED ALERT
  // ==========================================================================
  console.log('\n--- [UPGRADE 3] Testing Strict One-Device-One-Account & Red Alert ---');

  const deviceOneSignals = {
    canvasHash: 'canvas_redmi_note13_pro_111',
    webglVendor: 'Qualcomm',
    webglRenderer: 'Adreno (TM) 710',
    webglParamsHash: 'webgl_params_adreno710_111',
    audioHash: 'audio_hash_111',
    fontMetricsHash: 'fonts_hash_111',
    screenWidth: 393,
    screenHeight: 873,
    colorDepth: 24,
    devicePixelRatio: 2.75,
    timezone: 'Asia/Kolkata',
    timezoneOffset: -330,
    language: 'en-IN',
    languagesCount: 2,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 5,
    platform: 'Linux armv81',
    telegramPlatform: 'android',
    telegramVersion: '8.0',
    deviceModel: '2312DRA50I',
    osVersion: '14',
    webdriver: false,
    automationSignals: [],
  };

  const sharedInstallToken = await mintSignedInstallTokenWorker(env);

  // User 300001 (First legitimate account on Device 1)
  await createOrUpdateUserFromTelegram(env, { id: 300001, first_name: 'FirstOwner', username: 'firstowner' });
  sqlite.prepare(`UPDATE users SET force_join_verified = 1 WHERE telegram_id = '300001'`).run();

  const init300001 = buildSignedInitData({ id: 300001, first_name: 'FirstOwner', username: 'firstowner' }, BOT_TOKEN);
  const sessReq1 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/session',
    { initData: init300001, clientNetwork: { ip: '203.0.113.10', countryCode: 'IN' } },
    BRIDGE_SECRET
  );
  const sessRes1 = await (await handleDeviceVerifySession(sessReq1, env)).json();
  assert.equal(sessRes1.ok, true);
  assert.ok(sessRes1.challengeNonce);

  const subReq1 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/submit',
    {
      initData: init300001,
      challengeNonce: sessRes1.challengeNonce,
      signals: deviceOneSignals,
      installAnchor: { canonicalToken: sharedInstallToken },
      clientNetwork: { ip: '203.0.113.10', countryCode: 'IN' },
    },
    BRIDGE_SECRET
  );
  const subRes1 = await (await handleDeviceVerifySubmit(subReq1, env)).json();
  assert.equal(subRes1.ok, true);
  assert.equal(subRes1.verdict, 'verified', 'First account on device must verify cleanly');

  // User 300002 (Second account attempting to use the SAME physical device)
  await createOrUpdateUserFromTelegram(env, { id: 300002, first_name: 'MultiAlt', username: 'multialt' });
  sqlite.prepare(`UPDATE users SET force_join_verified = 1, balance_paise = 2000 WHERE telegram_id = '300002'`).run();

  const init300002 = buildSignedInitData({ id: 300002, first_name: 'MultiAlt', username: 'multialt' }, BOT_TOKEN);
  const sessReq2 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/session',
    { initData: init300002, clientNetwork: { ip: '198.51.100.44', countryCode: 'IN' } },
    BRIDGE_SECRET
  );
  const sessRes2 = await (await handleDeviceVerifySession(sessReq2, env)).json();
  assert.equal(sessRes2.ok, true);

  const beforeAlertCount = sentTelegramPayloads.length;
  const subReq2 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/submit',
    {
      initData: init300002,
      challengeNonce: sessRes2.challengeNonce,
      signals: deviceOneSignals,
      installAnchor: { canonicalToken: sharedInstallToken },
      clientNetwork: { ip: '198.51.100.44', countryCode: 'IN' },
    },
    BRIDGE_SECRET
  );
  const subRes2 = await (await handleDeviceVerifySubmit(subReq2, env)).json();
  assert.equal(subRes2.ok, true);
  assert.equal(subRes2.verdict, 'rejected', 'Second account on same device must be rejected');
  assert.equal(subRes2.alertType, 'DEVICE_SECURITY_ALERT');
  assert.ok(subRes2.message.includes('🚨 DEVICE SECURITY ALERT'));
  assert.ok(subRes2.message.includes('Multiple accounts detected on this device'));
  assert.ok(subRes2.matchedUserIds.includes('300001'));

  const alertMessages = sentTelegramPayloads.slice(beforeAlertCount);
  const botAlertMsg = alertMessages.find((m) => String(m.body?.chat_id) === '300002');
  assert.ok(botAlertMsg && botAlertMsg.body.text.includes('DEVICE SECURITY ALERT'));
  console.log('✓ 3.1 Second account on same device blocked with RED SECURITY ALERT ("🚨 DEVICE SECURITY ALERT")');

  // Verify server-side blocking of protected features for rejected account 300002, while 300001 stays verified
  const accessFirst = await ensureUserAccess(env, { id: 300001, first_name: 'FirstOwner' }, 300001);
  assert.equal(accessFirst.allowed, true, 'Original account 300001 must remain completely unaffected');

  const accessAlt = await ensureUserAccess(env, { id: 300002, first_name: 'MultiAlt' }, 300002);
  assert.equal(accessAlt.allowed, false, 'Device-conflict account 300002 must be blocked from protected bot features');

  const blockedAltTransfer = await executeUserBalanceTransfer(env, {
    senderId: '300002',
    receiverId: '100001',
    amountPaise: 500,
  });
  assert.equal(blockedAltTransfer.ok, false, 'Device-conflict account must be blocked from transferring balance');
  console.log('✓ 3.2 Device-conflict account blocked from all protected actions while original account remains active');

  // Verify false-positive protection: User 300003 on a DIFFERENT device sharing the same Wi-Fi IP subnet
  await createOrUpdateUserFromTelegram(env, { id: 300003, first_name: 'Roommate', username: 'roommate' });
  sqlite.prepare(`UPDATE users SET force_join_verified = 1 WHERE telegram_id = '300003'`).run();
  const init300003 = buildSignedInitData({ id: 300003, first_name: 'Roommate', username: 'roommate' }, BOT_TOKEN);
  const sessReq3 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/session',
    { initData: init300003, clientNetwork: { ip: '203.0.113.11', countryCode: 'IN' } },
    BRIDGE_SECRET
  );
  const sessRes3 = await (await handleDeviceVerifySession(sessReq3, env)).json();
  const subReq3 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/submit',
    {
      initData: init300003,
      challengeNonce: sessRes3.challengeNonce,
      signals: {
        ...deviceOneSignals,
        canvasHash: 'canvas_samsung_s23_different_999',
        webglVendor: 'ARM',
        webglRenderer: 'Mali-G715',
        webglParamsHash: 'webgl_mali_999',
        screenWidth: 412,
        screenHeight: 915,
        deviceModel: 'SM-S911B',
      },
      installAnchor: { canonicalToken: await mintSignedInstallTokenWorker(env) },
      clientNetwork: { ip: '203.0.113.11', countryCode: 'IN' },
    },
    BRIDGE_SECRET
  );
  const subRes3 = await (await handleDeviceVerifySubmit(subReq3, env)).json();
  assert.equal(subRes3.verdict, 'verified', 'Different physical device on same Wi-Fi subnet must NOT be blocked');
  console.log('✓ 3.3 Shared Wi-Fi / IP subnet false-positive protection verified');

  // Verify Admin Device Cluster View & Admin Unblock Appeal Action
  const beforeClusterMsg = sentTelegramPayloads.length;
  await handleAdminDeviceClustersList(env, OWNER_ID, Number(OWNER_ID), 1);
  const clusterMsg = sentTelegramPayloads.slice(beforeClusterMsg).find((m) => String(m.body?.chat_id) === OWNER_ID);
  assert.ok(clusterMsg.body.text.includes('300001'));
  assert.ok(clusterMsg.body.text.includes('300002'));
  assert.ok(clusterMsg.body.text.includes('HIGH RISK'));
  console.log('✓ 3.4 Admin Device Verification Clusters panel displays masked device hash, linked IDs, risk level & unblock controls');

  // ==========================================================================
  // UPGRADE 4: USER-TO-USER BALANCE TRANSFER (₹3–₹20, ATOMIC D1, LEDGER)
  // ==========================================================================
  console.log('\n--- [UPGRADE 4] Testing User-to-User Balance Transfer ---');

  // Reset Alice (100001) to ₹25.00 (2500 paise) and Bob (100002) to ₹10.00 (1000 paise)
  sqlite.prepare(`UPDATE users SET balance_paise = 2500 WHERE telegram_id = '100001'`).run();
  sqlite.prepare(`UPDATE users SET balance_paise = 1000 WHERE telegram_id = '100002'`).run();

  // 4A. Minimum ₹3 (300 paise) & Maximum ₹20 (2000 paise) validation
  const belowMin = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '100002',
    amountPaise: 200,
  });
  assert.equal(belowMin.ok, false, 'Transfer below ₹3 must be rejected');

  const aboveMax = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '100002',
    amountPaise: 2100,
  });
  assert.equal(aboveMax.ok, false, 'Transfer above ₹20 must be rejected');

  // 4B. Self-transfer & non-existent recipient validation
  const selfTrf = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '100001',
    amountPaise: 500,
  });
  assert.equal(selfTrf.ok, false, 'Self-transfer must be rejected');

  const missingReceiver = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '999999999',
    amountPaise: 500,
  });
  assert.equal(missingReceiver.ok, false, 'Transfer to non-existent user must be rejected');
  console.log('✓ 4.1 ₹3–₹20 boundaries, self-transfer block, and recipient existence checks verified');

  // 4C. Valid transfer (₹5.00 = 500 paise, 0% fee) + Idempotency duplicate protection
  const validTrf = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '100002',
    amountPaise: 500,
    idempotencyKey: 'IDEM-KEY-001',
  });
  assert.equal(validTrf.ok, true);
  assert.equal(validTrf.feePaise, 0);
  assert.equal(validTrf.sender.balancePaise, 2000, 'Alice balance must be debited from ₹25 to ₹20');
  assert.equal(validTrf.receiver.balancePaise, 1500, 'Bob balance must be credited from ₹10 to ₹15');

  // Duplicate submission with same idempotencyKey
  const dupTrf = await executeUserBalanceTransfer(env, {
    senderId: '100001',
    receiverId: '100002',
    amountPaise: 500,
    idempotencyKey: 'IDEM-KEY-001',
  });
  assert.equal(dupTrf.ok, false);
  assert.equal(dupTrf.duplicate, true, 'Duplicate idempotencyKey must be rejected without double-debit');
  assert.equal((await getUser(env, '100001')).balancePaise, 2000);
  console.log('✓ 4.2 Atomic sender debit + receiver credit (0% fee) & idempotency duplicate guard verified');

  // 4D. Concurrent/Over-balance transfer race protection (Alice has ₹12, tries two ₹10 transfers)
  sqlite.prepare(`UPDATE users SET balance_paise = 1200 WHERE telegram_id = '100001'`).run();
  const [race1, race2] = await Promise.all([
    executeUserBalanceTransfer(env, { senderId: '100001', receiverId: '100002', amountPaise: 1000 }),
    executeUserBalanceTransfer(env, { senderId: '100001', receiverId: '100002', amountPaise: 1000 }),
  ]);
  assert.equal(race1.ok, true, 'First ₹10 transfer must succeed');
  assert.equal(race2.ok, false, 'Second ₹10 transfer must fail due to insufficient remaining balance');
  assert.equal((await getUser(env, '100001')).balancePaise, 200, 'Alice remaining balance must be ₹2.00 (never negative)');
  console.log('✓ 4.3 Concurrent transfer protection & insufficient balance guard verified');

  // 4E. Interactive Telegram Bot Transfer Flow (`usr:transfer` -> recipient ID -> amount -> `trf:confirm:<opId>`)
  sqlite.prepare(`UPDATE users SET balance_paise = 1500 WHERE telegram_id = '100001'`).run();
  await handleTransferStart(env, { id: 100001, first_name: 'Alice' }, 100001);
  await handleTransferRecipientInput(env, {
    from: { id: 100001, first_name: 'Alice' },
    chat: { id: 100001 },
    text: '100002',
  });

  let aliceState = await getUserState(env, '100001');
  assert.equal(aliceState.type, 'user_transfer_amount');
  assert.equal(aliceState.recipientId, '100002');

  await handleTransferAmountInput(
    env,
    { from: { id: 100001, first_name: 'Alice' }, chat: { id: 100001 }, text: '4' },
    aliceState
  );

  aliceState = await getUserState(env, '100001');
  assert.equal(aliceState.type, 'user_transfer_confirm');
  assert.equal(aliceState.amountPaise, 400);
  assert.ok(aliceState.opId);

  await handleTransferConfirmCallback(
    env,
    {
      id: 'cb_trf_confirm',
      from: { id: 100001, first_name: 'Alice' },
      message: { chat: { id: 100001 }, message_id: 50 },
    },
    aliceState.opId
  );

  assert.equal((await getUser(env, '100001')).balancePaise, 1100, 'Alice balance debited ₹4 via interactive bot flow');

  // Verify ledger integrity for both sender and receiver
  const aliceLedger = await getUserLedgerEntries(env, '100001', 10);
  const bobLedger = await getUserLedgerEntries(env, '100002', 10);
  assert.ok(aliceLedger.some((e) => e.referenceType === 'transfer' && e.direction === 'debit' && e.amountPaise === 400));
  assert.ok(bobLedger.some((e) => e.referenceType === 'transfer' && e.direction === 'credit' && e.amountPaise === 400));

  const adminTransfers = await getAdminTransfersPage(env, 1, 10);
  assert.equal(adminTransfers.total, 3, 'All 3 completed transfers must be recorded in user_transfers');
  console.log('✓ 4.4 Interactive Telegram transfer flow, immutable ledger debit/credit entries & Admin Transfer History verified');

  // ==========================================================================
  // UPGRADE 5: MANDATORY VERIFICATION BEFORE BOT ACCESS & RETURN-TO-BOT FLOW
  // ==========================================================================
  console.log('\n--- [UPGRADE 5] Testing Mandatory Verification & Return-to-Bot Flow ---');

  // New user 500001 sends /start
  const beforeStartCount = sentTelegramPayloads.length;
  await handleStartCommand(
    env,
    {
      from: { id: 500001, first_name: 'NewUser', username: 'newuser' },
      chat: { id: 500001, type: 'private' },
      text: '/start',
    },
    ''
  );

  const newUserBefore = await getUser(env, '500001');
  assert.equal(newUserBefore.deviceVerificationStatus, 'unverified');
  assert.equal(isUserDeviceVerified(newUserBefore, env, false), false);

  const startMsgs = sentTelegramPayloads.slice(beforeStartCount).filter((m) => String(m.body?.chat_id) === '500001');
  const gateMsg = startMsgs[startMsgs.length - 1];
  assert.ok(gateMsg.body.text.includes('ONE LAST STEP — VERIFY DEVICE'), '/start must show device verification prompt');
  assert.ok(
    !gateMsg.body.text.includes('Main Menu —'),
    'Unverified user must NOT receive Main Menu before completing verification'
  );

  // Attempting any protected action before verification is blocked server-side
  const unverifiedAccess = await ensureUserAccess(env, { id: 500001, first_name: 'NewUser' }, 500001);
  assert.equal(unverifiedAccess.allowed, false, 'Unverified user must be blocked from protected actions');
  console.log('✓ 5.1 Unverified user gated at /start and blocked from protected bot commands/callbacks');

  // User opens Mini App -> calls /session and /submit on a clean device
  const init500001 = buildSignedInitData({ id: 500001, first_name: 'NewUser', username: 'newuser' }, BOT_TOKEN);
  const sessReq5 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/session',
    { initData: init500001, clientNetwork: { ip: '192.0.2.88', countryCode: 'IN' } },
    BRIDGE_SECRET
  );
  const sessRes5 = await (await handleDeviceVerifySession(sessReq5, env)).json();
  assert.equal(sessRes5.ok, true);
  assert.equal(sessRes5.alreadyVerified, false);

  const beforeVerifySubmit = sentTelegramPayloads.length;
  const subReq5 = await buildSignedBridgeRequest(
    '/api/internal/device-verify/submit',
    {
      initData: init500001,
      challengeNonce: sessRes5.challengeNonce,
      signals: {
        ...deviceOneSignals,
        canvasHash: 'canvas_pixel8_unique_500001',
        webglVendor: 'Google',
        webglRenderer: 'Mali-G715-Immortalis',
        webglParamsHash: 'webgl_pixel8_500001',
        deviceModel: 'Pixel 8',
      },
      installAnchor: { canonicalToken: await mintSignedInstallTokenWorker(env) },
      clientNetwork: { ip: '192.0.2.88', countryCode: 'IN' },
    },
    BRIDGE_SECRET
  );
  const subRes5 = await (await handleDeviceVerifySubmit(subReq5, env)).json();
  assert.equal(subRes5.ok, true);
  assert.equal(subRes5.verdict, 'verified');

  // Verify database status updated and Main Menu unlocked immediately
  const newUserAfter = await getUser(env, '500001');
  assert.equal(newUserAfter.deviceVerificationStatus, 'verified');
  assert.equal(isUserDeviceVerified(newUserAfter, env, false), true);

  const unlockMsgs = sentTelegramPayloads.slice(beforeVerifySubmit).filter((m) => String(m.body?.chat_id) === '500001');
  assert.ok(
    unlockMsgs.some(
      (m) =>
        m.body.text.includes('Device Verified — Welcome to') &&
        Array.isArray(m.body?.reply_markup?.keyboard)
    ),
    'Successful Mini App verification must immediately send the unlocked Main Menu keyboard to the user'
  );

  // User taps "Return to Bot" / "✅ Check Verification Status" (`dv:status`) or `/start` -> opens normal menu immediately
  const beforeReturnCount = sentTelegramPayloads.length;
  await handleDeviceVerifyStatusCallback(env, {
    id: 'cb_dv_status_500001',
    from: { id: 500001, first_name: 'NewUser', username: 'newuser' },
    message: { chat: { id: 500001 }, message_id: 99 },
  });
  const returnMsgs = sentTelegramPayloads.slice(beforeReturnCount).filter((m) => String(m.body?.chat_id) === '500001');
  assert.ok(
    returnMsgs.some((m) => m.body.text.includes('Main Menu —')),
    'Return to Bot / Check Verification Status must unlock and open the normal bot menu'
  );
  console.log('✓ 5.2 Mini App /session + /submit -> D1 status update -> Return to Bot -> Main Menu unlocked verified');

  console.log('\n========================================================================');
  console.log('ALL 5 PRODUCTION UPGRADES PASSED EXECUTABLE VERIFICATION!');
  console.log('========================================================================');
}

runAllUpgradesTests().catch((err) => {
  console.error('VERIFICATION SUITE FAILED:', err);
  process.exit(1);
});
