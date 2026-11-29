#!/usr/bin/env node
/**
 * ============================================================================
 * PnA Rewards - Executable Verification Suite for:
 *  1. Gift Claim – PNAFIRST20 (₹3 / 300 paise, First 20 Unique Users Only)
 *  2. Google Play Redeem Codes – ₹10 (1000 paise) Only
 *  3. Verified Referral Requirements for Withdrawals (1st = 5, 2nd = 6 total, 3rd+ = preserved)
 * ============================================================================
 * Covers all 13 mandatory test cases against real SQLite migrations (0001-0005)
 * and real bot handlers/services/transactions.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  createOrUpdateUserFromTelegram,
  getUser,
  setUserState,
  executeClaimPromoGiftTransaction,
  getPromoGiftCampaignStatus,
  countUserVerifiedReferrals,
  countUserSuccessfulWithdrawals,
  getUserWithdrawalReferralEligibility,
  getAllCategoryStockSummary,
  executeDailyBonusClaimTransaction,
  updateSettings,
} from '../src/database.js';
import {
  createWithdrawalRequest,
  approveWithdrawalRequest,
  rejectWithdrawalRequest,
  claimGooglePlayRedeemCode,
} from '../src/services/withdrawal-service.js';
import { bulkAddVouchers } from '../src/services/voucher-service.js';
import { executeUserBalanceTransfer } from '../src/services/transfer-service.js';
import { handleClaimGiftStart, handleClaimGiftCodeInput } from '../src/handlers/user.js';
import { handleWithdrawMenu, handleGooglePlayInstantClaim } from '../src/handlers/withdrawal.js';

// ----------------------------------------------------------------------------
// 1. Real SQLite-Backed D1 Adapter
// ----------------------------------------------------------------------------
class SqliteD1Statement {
  constructor(db, sql, boundValues = []) {
    this.db = db;
    this.sql = sql;
    this.boundValues = boundValues;
  }

  bind(...values) {
    return new SqliteD1Statement(this.db, this.sql, values);
  }

  _normalizeParams() {
    return this.boundValues.map((v) => (v === undefined ? null : v));
  }

  async first(colName) {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this._normalizeParams()) || null;
    if (!row) return null;
    if (colName) return row[colName] ?? null;
    return row;
  }

  async all() {
    const stmt = this.db.prepare(this.sql);
    const results = stmt.all(...this._normalizeParams());
    return { results, success: true, meta: { changes: 0 } };
  }

  async run() {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...this._normalizeParams());
    return {
      success: true,
      meta: {
        changes: Number(info.changes || 0),
        last_row_id: Number(info.lastInsertRowid || 0),
      },
    };
  }
}

class SqliteD1Database {
  constructor(sqliteDb) {
    this.sqlite = sqliteDb;
  }

  prepare(sql) {
    return new SqliteD1Statement(this.sqlite, sql);
  }

  async batch(statements) {
    const results = [];
    this.sqlite.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      for (const stmt of statements) {
        const trimmed = stmt.sql.trim().toUpperCase();
        const params = stmt._normalizeParams();
        const prepared = this.sqlite.prepare(stmt.sql);
        if (trimmed.startsWith('SELECT')) {
          const rows = prepared.all(...params);
          results.push({ results: rows, success: true, meta: { changes: 0 } });
        } else {
          const info = prepared.run(...params);
          results.push({
            success: true,
            meta: {
              changes: Number(info.changes || 0),
              last_row_id: Number(info.lastInsertRowid || 0),
            },
          });
        }
      }
      this.sqlite.exec('COMMIT');
      return results;
    } catch (err) {
      try {
        this.sqlite.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }
}

function createFreshTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const migrationsDir = path.resolve(process.cwd(), 'migrations');
  const migrationFiles = [
    '0001_initial_schema.sql',
    '0002_device_verification.sql',
    '0003_device_reputation_signals.sql',
    '0004_v4_upgrades.sql',
    '0005_gift_claims_and_withdrawal_rules.sql',
  ];

  for (const file of migrationFiles) {
    const fullPath = path.join(migrationsDir, file);
    const sqlText = fs.readFileSync(fullPath, 'utf8');
    sqlite.exec(sqlText);
  }

  return { sqlite, d1: new SqliteD1Database(sqlite) };
}

// ----------------------------------------------------------------------------
// 2. Test Helpers & Telegram Stub
// ----------------------------------------------------------------------------
const telegramOutbox = [];
let messageSeq = 8000;

globalThis.fetch = async (url, options = {}) => {
  const urlStr = String(url);
  if (urlStr.includes('api.telegram.org')) {
    const method = urlStr.split('/').pop();
    const body = options.body ? JSON.parse(options.body) : {};
    telegramOutbox.push({ method, body });
    return new Response(
      JSON.stringify({
        ok: true,
        result: {
          message_id: ++messageSeq,
          status: 'member',
          user: { id: body.user_id || 12345 },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  return new Response(JSON.stringify({ ok: false }), { status: 404 });
};

let passedTests = 0;
let failedTests = 0;

function assert(condition, label) {
  if (!condition) {
    failedTests++;
    console.error(`  ❌ FAIL: ${label}`);
    throw new Error(`Assertion failed: ${label}`);
  }
  passedTests++;
  console.log(`  ✅ PASS: ${label}`);
}

async function seedVerifiedUser(env, sqlite, telegramId, balancePaise = 0) {
  const uid = String(telegramId);
  await createOrUpdateUserFromTelegram(env, {
    id: Number(uid),
    first_name: `User_${uid}`,
    username: `user_${uid}`,
  });
  sqlite
    .prepare(
      `UPDATE users
       SET force_join_verified = 1,
           device_verification_status = 'verified',
           balance_paise = ?
       WHERE telegram_id = ?`
    )
    .run(balancePaise, uid);
}

function seedVerifiedReferralForUser(sqlite, referrerId, referredUserId, overrides = {}) {
  const now = Date.now();
  const status = overrides.userStatus || 'active';
  const deviceStatus = overrides.deviceStatus || 'verified';
  const referralCredited = overrides.referralCredited !== undefined ? overrides.referralCredited : 1;
  const referredBy = overrides.referredBy !== undefined ? overrides.referredBy : String(referrerId);
  const pendingReferrerId = overrides.pendingReferrerId || null;

  sqlite
    .prepare(
      `INSERT INTO users (
        telegram_id, first_name, username, joined_at, last_active_at, status,
        referred_by, pending_referrer_id, referral_credited, force_join_verified, device_verification_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
      String(referredUserId),
      `Ref_${referredUserId}`,
      `ref_${referredUserId}`,
      now,
      now,
      status,
      referredBy,
      pendingReferrerId,
      referralCredited,
      deviceStatus
    );

  if (overrides.insertClaim !== false) {
    sqlite
      .prepare(
        `INSERT INTO referral_claims (referred_user_id, referrer_id, amount_paise, credited_at)
         VALUES (?, ?, 300, ?)`
      )
      .run(String(referredUserId), String(referrerId), now);
  }

  if (overrides.insertReferralRow !== false) {
    sqlite
      .prepare(
        `INSERT INTO referrals (id, referrer_id, referred_user_id, referred_name, referred_username, amount_paise, credited_at)
         VALUES (?, ?, ?, ?, ?, 300, ?)`
      )
      .run(
        `REF-${referrerId}-${referredUserId}`,
        String(referrerId),
        String(referredUserId),
        `Ref_${referredUserId}`,
        `ref_${referredUserId}`,
        now
      );
  }

  if (overrides.reviewStatus) {
    const verifId = `DV-${referrerId}-${referredUserId}`;
    sqlite
      .prepare(
        `INSERT INTO device_verifications (
          id, user_id, telegram_auth_date, init_data_hash, strict_fp_hash, fuzzy_fp_hash,
          verdict, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending_review', ?, ?)`
      )
      .run(
        verifId,
        String(referredUserId),
        Math.floor(now / 1000),
        `INIT-HASH-${referredUserId}`,
        `STRICT-${referredUserId}`,
        `FUZZY-${referredUserId}`,
        now,
        now
      );
    sqlite
      .prepare(
        `INSERT INTO referral_reviews (
          id, referred_user_id, referrer_id, verification_id, status, review_note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `REV-${referrerId}-${referredUserId}`,
        String(referredUserId),
        String(referrerId),
        verifId,
        overrides.reviewStatus,
        overrides.reviewReason || 'audit test',
        now,
        now
      );
  }
}

// ----------------------------------------------------------------------------
// 3. Main Test Execution
// ----------------------------------------------------------------------------
async function runAllTests() {
  console.log('========================================================================');
  console.log('PnA Rewards - 13 Mandatory Feature & Security Tests');
  console.log('========================================================================');

  const OWNER_ID = '999000';

  // ==========================================================================
  // TEST 1, 2, 3: PNAFIRST20 Gift Claim (First 20 unique users, 21st fails, repeat fails)
  // ==========================================================================
  console.log('\n--- [TESTS 1, 2, 3] Gift Claim: PNAFIRST20 (First 20 unique claims, 21st & repeat blocked) ---');
  {
    const { sqlite, d1 } = createFreshTestDb();
    const env = { DB: d1, OWNER_ID, BOT_TOKEN: 'TEST_TOKEN', WEBHOOK_SECRET: 'TEST_SECRET' };

    // Seed 25 verified users with ₹0 balance
    for (let i = 1; i <= 25; i++) {
      await seedVerifiedUser(env, sqlite, 200000 + i, 0);
    }

    const tgUser1 = { id: 200001, first_name: 'User_200001', username: 'user_200001' };

    // Verify invalid gift code attempt does NOT count toward the 20-claim limit
    telegramOutbox.length = 0;
    await handleClaimGiftStart(env, tgUser1, '200001');
    assert(
      telegramOutbox.some((m) => (m.body.text || '').includes('20 / 20')),
      'Claim Gift prompt displays remaining claims (20 / 20)'
    );

    telegramOutbox.length = 0;
    await handleClaimGiftCodeInput(env, {
      from: tgUser1,
      chat: { id: '200001' },
      text: 'WRONG_CODE_123',
    });
    const afterWrongStatus = await getPromoGiftCampaignStatus(env, 'PNAFIRST20');
    assert(
      afterWrongStatus.claimedCount === 0 && afterWrongStatus.remainingClaims === 20,
      'Failed/invalid code attempt does not count toward the 20-user limit'
    );

    // User 1 claims PNAFIRST20 via handler, then tries again
    await setUserState(env, '200001', { type: 'user_claim_gift_code' });
    telegramOutbox.length = 0;
    await handleClaimGiftCodeInput(env, {
      from: tgUser1,
      chat: { id: '200001' },
      text: 'pnafirst20', // lowercase normalizes to PNAFIRST20
    });
    const user1AfterFirst = await getUser(env, '200001');
    assert(user1AfterFirst.balancePaise === 300, 'User 1 credited ₹3 (300 paise) on valid PNAFIRST20 claim');
    assert(
      telegramOutbox.some((m) => (m.body.text || '').includes('19 / 20')),
      'User 1 receipt displays remaining gift claims (19 / 20)'
    );

    // TEST 3: Repeated claim by User 1 must fail
    const repeatRes = await executeClaimPromoGiftTransaction(env, {
      userId: '200001',
      code: 'PNAFIRST20',
    });
    const user1AfterRepeat = await getUser(env, '200001');
    assert(
      repeatRes.ok === false &&
        repeatRes.alreadyClaimed === true &&
        user1AfterRepeat.balancePaise === 300,
      '[TEST 3] Repeated claim by the same user fails without double credit'
    );

    // Users 2..20 claim PNAFIRST20 (total 20 unique users)
    for (let i = 2; i <= 20; i++) {
      const uid = String(200000 + i);
      const res = await executeClaimPromoGiftTransaction(env, {
        userId: uid,
        code: 'PNAFIRST20',
      });
      const u = await getUser(env, uid);
      assert(
        res.ok === true &&
          res.rewardPaise === 300 &&
          res.remainingClaims === 20 - i &&
          u.balancePaise === 300,
        `User ${i}/20 successfully claimed PNAFIRST20 (+300 paise, remaining: ${20 - i}/20)`
      );
    }

    const statusAt20 = await getPromoGiftCampaignStatus(env, 'PNAFIRST20');
    assert(
      statusAt20.claimedCount === 20 && statusAt20.remainingClaims === 0,
      '[TEST 1] All first 20 unique PNAFIRST20 claims succeeded and campaign shows 0 / 20 remaining'
    );

    // TEST 2: 21st unique user attempts to claim PNAFIRST20 via handler & transaction
    const tgUser21 = { id: 200021, first_name: 'User_200021', username: 'user_200021' };
    await setUserState(env, '200021', { type: 'user_claim_gift_code' });
    telegramOutbox.length = 0;
    await handleClaimGiftCodeInput(env, {
      from: tgUser21,
      chat: { id: '200021' },
      text: 'PNAFIRST20',
    });
    const user21 = await getUser(env, '200021');
    const limitMsg = telegramOutbox.find((m) => (m.body.text || '').includes('Gift limit reached.'));
    assert(
      Boolean(limitMsg) && user21.balancePaise === 0,
      '[TEST 2] The 21st unique user claim fails with "Gift limit reached." and 0 paise credited'
    );
  }

  // ==========================================================================
  // TEST 4: Concurrent Gift Claims Never Exceed 20
  // ==========================================================================
  console.log('\n--- [TEST 4] Concurrent PNAFIRST20 Gift Claims (35 users simultaneously) ---');
  {
    const { sqlite, d1 } = createFreshTestDb();
    const env = { DB: d1, OWNER_ID, BOT_TOKEN: 'TEST_TOKEN', WEBHOOK_SECRET: 'TEST_SECRET' };

    for (let i = 1; i <= 35; i++) {
      await seedVerifiedUser(env, sqlite, 300000 + i, 0);
    }

    // Fire 40 concurrent claim attempts (35 unique users + 5 duplicate replay attempts from user 1..5)
    const concurrentPromises = [];
    for (let i = 1; i <= 35; i++) {
      concurrentPromises.push(
        executeClaimPromoGiftTransaction(env, {
          userId: String(300000 + i),
          code: 'PNAFIRST20',
        })
      );
    }
    for (let i = 1; i <= 5; i++) {
      concurrentPromises.push(
        executeClaimPromoGiftTransaction(env, {
          userId: String(300000 + i),
          code: 'PNAFIRST20',
        })
      );
    }

    const results = await Promise.all(concurrentPromises);
    const succeeded = results.filter((r) => r.ok === true);
    const limitReached = results.filter((r) => !r.ok && r.limitReached === true);

    const dbClaimCount = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM promo_gift_claims WHERE code = 'PNAFIRST20'`)
      .get().cnt;
    const dbLedgerCount = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM ledger WHERE reference_type = 'promo_gift'`)
      .get().cnt;
    const totalBalanceCredited = sqlite
      .prepare(`SELECT COALESCE(SUM(balance_paise), 0) AS total FROM users`)
      .get().total;

    assert(
      succeeded.length === 20 &&
        dbClaimCount === 20 &&
        dbLedgerCount === 20 &&
        totalBalanceCredited === 20 * 300 &&
        limitReached.length >= 15,
      `[TEST 4] Concurrent gift claims strictly capped at 20 winners (winners=${succeeded.length}, dbClaims=${dbClaimCount}, ledger=${dbLedgerCount}, totalCredited=${totalBalanceCredited} paise)`
    );
  }

  // ==========================================================================
  // TESTS 5, 6, 7, 8: Google Play ₹10 Redeem Codes
  // ==========================================================================
  console.log('\n--- [TESTS 5, 6, 7, 8] Google Play Redeem Codes (₹10 Only, Dedup, Balance, Stock) ---');
  {
    const { sqlite, d1 } = createFreshTestDb();
    const env = { DB: d1, OWNER_ID, BOT_TOKEN: 'TEST_TOKEN', WEBHOOK_SECRET: 'TEST_SECRET' };

    await seedVerifiedUser(env, sqlite, Number(OWNER_ID), 0);
    await seedVerifiedUser(env, sqlite, 400001, 2500); // ₹25 balance
    await seedVerifiedUser(env, sqlite, 400002, 800);  // ₹8 balance (insufficient)

    // Seed 5 verified referrals for 400001 and 400002 so referral gate is satisfied for Google Play tests
    for (let i = 1; i <= 5; i++) {
      seedVerifiedReferralForUser(sqlite, '400001', 410000 + i);
      seedVerifiedReferralForUser(sqlite, '400002', 420000 + i);
    }

    // Disable withdrawal cooldown so multiple stock/claim checks can run cleanly
    await updateSettings(env, { withdrawalCooldownMinutes: 0 });

    // TEST 8A: Empty stock BEFORE adding any Google Play codes does NOT deduct balance
    const emptyClaimRes = await claimGooglePlayRedeemCode(env, '400001');
    const userAfterEmptyClaim = await getUser(env, '400001');
    assert(
      emptyClaimRes.ok === false &&
        emptyClaimRes.outOfStock === true &&
        String(emptyClaimRes.error || '').toLowerCase().includes('out of stock') &&
        userAfterEmptyClaim.balancePaise === 2500,
      '[TEST 8A] Empty Google Play stock returns clear out-of-stock message without deducting balance (instant claim)'
    );

    const emptyWdRes = await createWithdrawalRequest(env, '400001', 'google_play');
    const userAfterEmptyWd = await getUser(env, '400001');
    assert(
      emptyWdRes.ok === false &&
        emptyWdRes.outOfStock === true &&
        userAfterEmptyWd.balancePaise === 2500,
      '[TEST 8B] Empty Google Play stock returns out-of-stock without deducting balance (withdrawal request flow)'
    );

    // TEST 6A: Non-₹10 Google Play code upload is rejected
    const non10Res = await bulkAddVouchers(env, {
      category: 'google_play',
      rawText: 'GPLAY-WRONG-VAL-01',
      valuePaise: 2000, // ₹20 - must be rejected!
      adminId: OWNER_ID,
    });
    assert(
      non10Res.ok === false && String(non10Res.error || '').includes('Only ₹10'),
      '[TEST 6A] Non-₹10 Google Play denomination (₹20 / 2000 paise) is strictly rejected'
    );

    // TEST 6B: Bulk add ₹10 Google Play codes with in-batch duplicates & cross-batch duplicates
    const bulkRes1 = await bulkAddVouchers(env, {
      category: 'google_play',
      rawText: 'GPLAY10-AAA1-BBB1\nGPLAY10-AAA2-BBB2\nGPLAY10-AAA1-BBB1', // 1 in-batch duplicate
      valuePaise: 1000,
      adminId: OWNER_ID,
    });
    assert(
      bulkRes1.ok === true &&
        bulkRes1.addedCount === 2 &&
        bulkRes1.duplicateCount === 1,
      '[TEST 6B] Bulk add inserts unique ₹10 Google Play codes and rejects in-batch duplicate'
    );

    const bulkRes2 = await bulkAddVouchers(env, {
      category: 'google_play',
      rawText: 'GPLAY10-AAA1-BBB1\nGPLAY10-AAA2-BBB2', // both already exist in D1
      valuePaise: 1000,
      adminId: OWNER_ID,
    });
    assert(
      bulkRes2.addedCount === 0 &&
        bulkRes2.duplicateCount === 2 &&
        bulkRes2.currentStock === 2,
      '[TEST 6C] Cross-batch duplicate Google Play codes are rejected and never double-stored'
    );

    // TEST 7: Insufficient balance (< ₹10 / 1000 paise) cannot claim a Google Play code
    const lowBalRes = await claimGooglePlayRedeemCode(env, '400002');
    const lowBalUser = await getUser(env, '400002');
    const statsAfterLowBal = await getAllCategoryStockSummary(env);
    assert(
      lowBalRes.ok === false &&
        lowBalRes.insufficientBalance === true &&
        lowBalUser.balancePaise === 800 &&
        statsAfterLowBal.categories.google_play.availableCount === 2,
      '[TEST 7] User with ₹8 (800 paise) cannot claim ₹10 Google Play code; balance and stock remain untouched'
    );

    // TEST 5: Valid Google Play ₹10 code assignment works atomically and records history
    telegramOutbox.length = 0;
    await handleGooglePlayInstantClaim(env, {
      id: 'cb_gplay_1',
      from: { id: 400001, first_name: 'User_400001', username: 'user_400001' },
      message: { chat: { id: '400001' }, message_id: 901 },
    });
    const userAfterClaim1 = await getUser(env, '400001');
    const statsAfterClaim1 = await getAllCategoryStockSummary(env);
    const assignedVoucher1 = sqlite
      .prepare(`SELECT * FROM vouchers WHERE category = 'google_play' AND assigned_user_id = '400001'`)
      .get();
    const historyRow1 = sqlite
      .prepare(`SELECT * FROM voucher_history WHERE voucher_id = ? AND user_id = '400001'`)
      .get(assignedVoucher1.id);

    assert(
      userAfterClaim1.balancePaise === 1500 &&
        userAfterClaim1.totalWithdrawnPaise === 1000 &&
        assignedVoucher1.status === 'delivered' &&
        assignedVoucher1.value_paise === 1000 &&
        Boolean(historyRow1) &&
        statsAfterClaim1.categories.google_play.availableCount === 1 &&
        statsAfterClaim1.categories.google_play.totalAddedCount === 2 &&
        telegramOutbox.some((m) => (m.body.text || '').includes(assignedVoucher1.code)),
      `[TEST 5] Google Play ₹10 code assigned atomically (${assignedVoucher1.code}), ₹10 deducted (2500 -> 1500 paise), voucher_history and inventory stats updated`
    );

    // Claim the 2nd Google Play code after adding the 6th verified referral for 2nd withdrawal eligibility
    seedVerifiedReferralForUser(sqlite, '400001', 410006);
    const claim2Res = await claimGooglePlayRedeemCode(env, '400001');
    assert(
      claim2Res.ok === true &&
        claim2Res.code !== assignedVoucher1.code,
      'Each ₹10 Google Play code is assigned to only one claim and never reused'
    );

    // Stock is now 0 again -> verify next claim fails with outOfStock and preserves balance
    sqlite.prepare(`UPDATE users SET balance_paise = 1500 WHERE telegram_id = '400001'`).run();
    const claim3WhenEmpty = await claimGooglePlayRedeemCode(env, '400001');
    const userAfterExhausted = await getUser(env, '400001');
    assert(
      claim3WhenEmpty.ok === false &&
        claim3WhenEmpty.outOfStock === true &&
        userAfterExhausted.balancePaise === 1500,
      '[TEST 8C] Post-depletion Google Play claim returns outOfStock and preserves 1500 paise balance'
    );
  }

  // ==========================================================================
  // TESTS 9, 10, 11, 12: Verified Referral Requirements for Withdrawals
  // ==========================================================================
  console.log('\n--- [TESTS 9, 10, 11, 12] Verified Referral Requirements for Withdrawals (1st=5, 2nd=6, exclusions, rejected withdrawals) ---');
  {
    const { sqlite, d1 } = createFreshTestDb();
    const env = { DB: d1, OWNER_ID, BOT_TOKEN: 'TEST_TOKEN', WEBHOOK_SECRET: 'TEST_SECRET' };

    await seedVerifiedUser(env, sqlite, Number(OWNER_ID), 0);
    await seedVerifiedUser(env, sqlite, 500001, 10000); // ₹100 balance

    // Disable cooldown so we can test 1st, 2nd, 3rd withdrawals back-to-back
    await updateSettings(env, { withdrawalCooldownMinutes: 0 });

    // Seed plenty of Amazon vouchers
    await bulkAddVouchers(env, {
      category: 'amazon',
      rawText: 'AMZN-REF-01\nAMZN-REF-02\nAMZN-REF-03\nAMZN-REF-04\nAMZN-REF-05',
      valuePaise: 1000,
      adminId: OWNER_ID,
    });

    // ------------------------------------------------------------------------
    // TEST 11: Pending, unverified, device-rejected, banned, review-flagged,
    // and self-referrals MUST be excluded from verified referral count
    // ------------------------------------------------------------------------
    // 11a. Pending referral (only pending_referrer_id set, referral_credited = 0)
    seedVerifiedReferralForUser(sqlite, '500001', 590001, {
      referredBy: null,
      pendingReferrerId: '500001',
      referralCredited: 0,
      deviceStatus: 'unverified',
      insertClaim: false,
      insertReferralRow: false,
    });
    // 11b. Unverified device referral even if referred_by/referral_claims exist
    seedVerifiedReferralForUser(sqlite, '500001', 590002, {
      deviceStatus: 'unverified',
    });
    // 11c. Device-rejected referral
    seedVerifiedReferralForUser(sqlite, '500001', 590003, {
      deviceStatus: 'rejected',
    });
    // 11d. Banned referred user
    seedVerifiedReferralForUser(sqlite, '500001', 590004, {
      userStatus: 'banned',
    });
    // 11e. Referral flagged in referral_reviews as 'pending'
    seedVerifiedReferralForUser(sqlite, '500001', 590005, {
      reviewStatus: 'pending',
    });
    // 11f. Referral flagged in referral_reviews as 'rejected' (fraudulent/duplicate)
    seedVerifiedReferralForUser(sqlite, '500001', 590006, {
      reviewStatus: 'rejected',
    });

    const verifiedCountAfterInvalid = await countUserVerifiedReferrals(env, '500001');
    assert(
      verifiedCountAfterInvalid === 0,
      '[TEST 11] Pending, unverified, device-rejected, banned, and review-pending/rejected referrals are all excluded (count = 0)'
    );

    // ------------------------------------------------------------------------
    // TEST 9: First withdrawal requires 5 verified referrals
    // ------------------------------------------------------------------------
    // Seed 4 genuine verified referrals first
    for (let i = 1; i <= 4; i++) {
      seedVerifiedReferralForUser(sqlite, '500001', 510000 + i);
    }

    const countAt4 = await countUserVerifiedReferrals(env, '500001');
    assert(countAt4 === 4, 'User has 4 genuine verified referrals');

    const wdAttemptWith4 = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(
      wdAttemptWith4.ok === false &&
        wdAttemptWith4.insufficientReferrals === true &&
        wdAttemptWith4.verifiedReferrals === 4 &&
        wdAttemptWith4.requiredVerifiedReferrals === 5 &&
        wdAttemptWith4.additionalReferralsRequired === 1,
      '[TEST 9A] First withdrawal blocked with 4 verified referrals (shows 4/5 and 1 more needed)'
    );

    // Verify Withdraw Menu UI shows current count (4 / 5) and exact additional required (1 more needed)
    telegramOutbox.length = 0;
    await handleWithdrawMenu(
      env,
      { id: 500001, first_name: 'User_500001', username: 'user_500001' },
      '500001'
    );
    const menuTextAt4 = telegramOutbox.map((m) => m.body.text || '').join('\n');
    assert(
      menuTextAt4.includes('4 / 5') && menuTextAt4.includes('1</b> more needed'),
      'Withdraw menu shows current verified referral count (4 / 5) and exact additional referrals needed (1)'
    );

    // Add 5th genuine verified referral
    seedVerifiedReferralForUser(sqlite, '500001', 510005);

    // ------------------------------------------------------------------------
    // TEST 12: Rejected or pending withdrawals do NOT increase withdrawal number
    // ------------------------------------------------------------------------
    const firstReqToReject = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(firstReqToReject.ok === true, 'Withdrawal request created when user reaches 5 verified referrals');

    // While pending, successful (approved) withdrawal count is still 0
    const approvedWhilePending = await countUserSuccessfulWithdrawals(env, '500001');
    assert(approvedWhilePending === 0, 'Pending withdrawal does not count as a successful withdrawal');

    // Admin rejects this withdrawal request -> balance refunded, approved count must still be 0!
    const rejectRes = await rejectWithdrawalRequest(
      env,
      firstReqToReject.withdrawal.id,
      OWNER_ID,
      'Testing rejection does not increment withdrawal count'
    );
    assert(rejectRes.ok === true, 'Admin rejected the withdrawal and refunded balance');

    const eligAfterReject = await getUserWithdrawalReferralEligibility(env, '500001');
    assert(
      eligAfterReject.successfulWithdrawals === 0 &&
        eligAfterReject.nextWithdrawalNumber === 1 &&
        eligAfterReject.requiredVerifiedReferrals === 5 &&
        eligAfterReject.eligible === true,
      '[TEST 12] Rejected withdrawal does NOT increase withdrawal count (user is still on 1st withdrawal requiring 5 referrals, not 6)'
    );

    // Now submit and approve the 1st actual successful withdrawal with 5 verified referrals
    const firstValidWd = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(firstValidWd.ok === true, '[TEST 9B] First withdrawal request succeeds with 5 verified referrals');

    const firstApproveRes = await approveWithdrawalRequest(
      env,
      firstValidWd.withdrawal.id,
      OWNER_ID
    );
    assert(firstApproveRes.ok === true, '[TEST 9C] First withdrawal approved and voucher assigned');

    // ------------------------------------------------------------------------
    // TEST 10: Second withdrawal requires 6 total verified referrals (5 + 1), NOT 11
    // ------------------------------------------------------------------------
    const eligBefore6thRef = await getUserWithdrawalReferralEligibility(env, '500001');
    assert(
      eligBefore6thRef.successfulWithdrawals === 1 &&
        eligBefore6thRef.nextWithdrawalNumber === 2 &&
        eligBefore6thRef.verifiedReferrals === 5 &&
        eligBefore6thRef.requiredVerifiedReferrals === 6 &&
        eligBefore6thRef.additionalReferralsRequired === 1 &&
        eligBefore6thRef.eligible === false,
      '[TEST 10A] After 1st approved withdrawal, 2nd withdrawal requires 6 total verified referrals (1 additional needed, NOT 11)'
    );

    const secondWdAttemptWith5 = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(
      secondWdAttemptWith5.ok === false &&
        secondWdAttemptWith5.insufficientReferrals === true &&
        secondWdAttemptWith5.requiredVerifiedReferrals === 6 &&
        secondWdAttemptWith5.additionalReferralsRequired === 1,
      '[TEST 10B] Second withdrawal blocked at 5 verified referrals with exact requirement of 6 total (1 additional)'
    );

    // Add just 1 additional verified referral (total = 6 verified referrals)
    seedVerifiedReferralForUser(sqlite, '500001', 510006);
    const totalRefsNow = await countUserVerifiedReferrals(env, '500001');
    assert(totalRefsNow === 6, 'User now has 6 total verified referrals (5 existing + 1 new)');

    const secondValidWd = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(
      secondValidWd.ok === true,
      '[TEST 10C] Second withdrawal succeeds with 6 total verified referrals (does NOT require 11)'
    );

    const secondApproveRes = await approveWithdrawalRequest(
      env,
      secondValidWd.withdrawal.id,
      OWNER_ID
    );
    assert(secondApproveRes.ok === true, 'Second withdrawal approved');

    // Verify 3rd withdrawal (after the second one) preserves existing rules and does not invent new referral requirements
    const eligFor3rd = await getUserWithdrawalReferralEligibility(env, '500001');
    const thirdValidWd = await createWithdrawalRequest(env, '500001', 'amazon');
    assert(
      eligFor3rd.nextWithdrawalNumber === 3 &&
        eligFor3rd.eligible === true &&
        thirdValidWd.ok === true,
      '[TEST 10D] Third withdrawal (after second) preserves existing configured rules without inventing new referral thresholds'
    );
  }

  // ==========================================================================
  // TEST 13: Existing Features & User Balances Remain Unchanged
  // ==========================================================================
  console.log('\n--- [TEST 13] Existing Features & Balances Preservation Check ---');
  {
    const { sqlite, d1 } = createFreshTestDb();
    const env = { DB: d1, OWNER_ID, BOT_TOKEN: 'TEST_TOKEN', WEBHOOK_SECRET: 'TEST_SECRET' };

    await seedVerifiedUser(env, sqlite, 600001, 5000); // ₹50
    await seedVerifiedUser(env, sqlite, 600002, 2000); // ₹20

    // 1. Daily bonus transaction still works
    const bonusRes = await executeDailyBonusClaimTransaction(env, {
      userId: '600001',
      istDate: '2026-11-29',
      amountPaise: 150,
      claimedAt: Date.now(),
    });
    const u1AfterBonus = await getUser(env, '600001');
    assert(
      bonusRes.ok === true && u1AfterBonus.balancePaise === 5150,
      'Existing Daily Bonus feature works and credits balance properly'
    );

    // 2. User-to-user balance transfer (₹3-₹20) still works atomically
    const before1 = u1AfterBonus.balancePaise;
    const transferRes = await executeUserBalanceTransfer(env, {
      senderId: '600001',
      receiverId: '600002',
      amountPaise: 500, // ₹5
      idempotencyKey: 'TRF-PRESERVE-TEST-01',
    });
    const u1AfterTransfer = await getUser(env, '600001');
    const u2AfterTransfer = await getUser(env, '600002');
    assert(
      transferRes.ok === true &&
        u1AfterTransfer.balancePaise === before1 - 500 &&
        u2AfterTransfer.balancePaise === 2500,
      '[TEST 13] Existing user-to-user balance transfer, daily bonus, and user balances remain completely intact'
    );
  }

  console.log('\n========================================================================');
  console.log(`ALL 13 MANDATORY FEATURE SUITES PASSED (${passedTests} assertions passed, ${failedTests} failed)`);
  console.log('========================================================================');
}

runAllTests().catch((err) => {
  console.error('\n❌ TEST SUITE FAILED:', err);
  process.exit(1);
});
