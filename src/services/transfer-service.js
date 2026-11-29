// ============================================================================
// 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — User-to-User Balance Transfer Service
// ============================================================================
// Rules:
//   • Minimum transfer: ₹3 (300 paise).
//   • Maximum transfer: ₹20 (2000 paise) per transaction.
//   • Sender enters receiver's Telegram ID.
//   • Receiver must exist, be active, not banned, and device verified.
//   • Self-transfer strictly prevented.
//   • Atomic D1 database transaction (sender debit + receiver credit + ledger + audit).
//   • Idempotency & race-condition protection.
//   • Default transfer fee: 0%.
// ============================================================================

import { DIVIDER } from '../animations.js';
import {
  BOT_BRAND,
  DEVICE_VERIFICATION_STATUS,
  escapeHtml,
  formatINR,
  isDeviceVerificationEnabled,
} from '../config.js';
import { assertDB, getUser, isAdmin } from '../database.js';
import { sendMessage } from '../telegram.js';

async function ensureTransfersTable(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_transfers (
        id TEXT PRIMARY KEY,
        sender_id TEXT NOT NULL,
        receiver_id TEXT NOT NULL,
        amount_paise INTEGER NOT NULL CHECK (amount_paise >= 300 AND amount_paise <= 2000),
        fee_paise INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'completed',
        created_at INTEGER NOT NULL
      )`
    )
    .run();
}

function isAccountTransferEligible(user, env, adminFlag = false) {
  if (!user) return { ok: false, reason: 'Account not found.' };
  if (user.status === 'banned') {
    return { ok: false, reason: 'Account is restricted or banned.' };
  }
  const dvStatus = user.deviceVerificationStatus || DEVICE_VERIFICATION_STATUS.UNVERIFIED;
  if (dvStatus === DEVICE_VERIFICATION_STATUS.REJECTED) {
    return {
      ok: false,
      reason: '🚨 Device security conflict detected on account. Protected actions are blocked.',
    };
  }
  if (!adminFlag && isDeviceVerificationEnabled(env)) {
    if (
      dvStatus !== DEVICE_VERIFICATION_STATUS.VERIFIED &&
      dvStatus !== DEVICE_VERIFICATION_STATUS.GRANDFATHERED
    ) {
      return {
        ok: false,
        reason: 'Account must complete device verification before sending or receiving transfers.',
      };
    }
  }
  return { ok: true };
}

export async function executeUserBalanceTransfer(
  env,
  { senderId, receiverId, amountPaise, idempotencyKey = '' }
) {
  const db = assertDB(env);
  await ensureTransfersTable(db);

  const sId = String(senderId || '').trim();
  const rId = String(receiverId || '').trim();
  const amount = Number(amountPaise);

  if (!sId || !rId) {
    return { ok: false, error: 'Both sender and receiver Telegram IDs are required.' };
  }

  if (sId === rId) {
    return { ok: false, error: 'You cannot transfer balance to yourself.' };
  }

  if (!Number.isInteger(amount) || amount < 300 || amount > 2000) {
    return {
      ok: false,
      error: 'Transfer amount must be between ₹3 (300 paise) and ₹20 (2000 paise).',
    };
  }

  const cleanIdem = String(idempotencyKey || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 40);

  if (cleanIdem) {
    const existing = await db
      .prepare(`SELECT id FROM user_transfers WHERE id = ?`)
      .bind(`TRF-${cleanIdem}`)
      .first();
    if (existing) {
      return {
        ok: false,
        duplicate: true,
        error: 'Duplicate transfer request detected. This transfer has already been processed.',
      };
    }
  }

  const [sender, receiver, senderIsAdmin, receiverIsAdmin] = await Promise.all([
    getUser(env, sId),
    getUser(env, rId),
    isAdmin(sId, env),
    isAdmin(rId, env),
  ]);

  if (!sender) {
    return { ok: false, error: 'Sender account not found.' };
  }
  if (!receiver) {
    return { ok: false, error: 'Receiver user ID does not exist in PnA Rewards.' };
  }

  const senderCheck = isAccountTransferEligible(sender, env, senderIsAdmin);
  if (!senderCheck.ok) {
    return { ok: false, error: `Transfer blocked for sender: ${senderCheck.reason}` };
  }

  const receiverCheck = isAccountTransferEligible(receiver, env, receiverIsAdmin);
  if (!receiverCheck.ok) {
    return { ok: false, error: `Transfer blocked for receiver: ${receiverCheck.reason}` };
  }

  if (sender.balancePaise < amount) {
    return {
      ok: false,
      error: `Insufficient available balance. You have ${formatINR(sender.balancePaise)}, but tried to transfer ${formatINR(amount)}.`,
    };
  }

  const transferId = cleanIdem
    ? `TRF-${cleanIdem}`
    : `TRF-${crypto.randomUUID().replace(/-/g, '').toUpperCase().slice(0, 20)}`;
  const now = Date.now();
  const debitLedgerId = `LDG-TRD-${transferId}`;
  const creditLedgerId = `LDG-TRC-${transferId}`;

  const statements = [
    // 1. Atomically deduct sender balance ONLY if balance >= amount and account is active
    db
      .prepare(
        `UPDATE users
         SET balance_paise = balance_paise - ?
         WHERE telegram_id = ?
           AND balance_paise >= ?
           AND status != 'banned'
           AND COALESCE(device_verification_status, 'unverified') != 'rejected'`
      )
      .bind(amount, sId, amount),

    // 2. Credit receiver balance & total earned ONLY if sender update succeeded (checked via batch)
    db
      .prepare(
        `UPDATE users
         SET balance_paise = balance_paise + ?,
             total_earned_paise = total_earned_paise + ?
         WHERE telegram_id = ?
           AND (SELECT changes()) = 1`
      )
      .bind(amount, amount, rId),

    // 3. Insert transfer record (UNIQUE primary key prevents duplicate idempotencyKey)
    db
      .prepare(
        `INSERT INTO user_transfers (id, sender_id, receiver_id, amount_paise, fee_paise, status, created_at)
         SELECT ?, ?, ?, ?, 0, 'completed', ?
         WHERE (SELECT changes()) = 1`
      )
      .bind(transferId, sId, rId, amount, now),

    // 4. Ledger debit for sender
    db
      .prepare(
        `INSERT INTO ledger (
          id, user_id, entry_type, direction, amount_paise,
          balance_before_paise, balance_after_paise,
          reference_type, reference_id, description, created_at
        )
        SELECT ?, telegram_id, 'admin_adjustment', 'debit', ?,
               balance_paise + ?, balance_paise,
               'transfer', ?, ?, ?
        FROM users
        WHERE telegram_id = ?
          AND EXISTS (SELECT 1 FROM user_transfers WHERE id = ?)`
      )
      .bind(
        debitLedgerId,
        amount,
        amount,
        debitLedgerId,
        `Transferred ${formatINR(amount)} to user ${rId} (Fee: ₹0.00)`,
        now,
        sId,
        transferId
      ),

    // 5. Ledger credit for receiver
    db
      .prepare(
        `INSERT INTO ledger (
          id, user_id, entry_type, direction, amount_paise,
          balance_before_paise, balance_after_paise,
          reference_type, reference_id, description, created_at
        )
        SELECT ?, telegram_id, 'admin_adjustment', 'credit', ?,
               balance_paise - ?, balance_paise,
               'transfer', ?, ?, ?
        FROM users
        WHERE telegram_id = ?
          AND EXISTS (SELECT 1 FROM user_transfers WHERE id = ?)`
      )
      .bind(
        creditLedgerId,
        amount,
        amount,
        creditLedgerId,
        `Received ${formatINR(amount)} transfer from user ${sId}`,
        now,
        rId,
        transferId
      ),
  ];

  try {
    const results = await db.batch(statements);
    const senderChanged = Number(results[0]?.meta?.changes ?? 0);
    const transferInserted = Number(results[2]?.meta?.changes ?? 0);
    if (senderChanged === 0 || transferInserted === 0) {
      return {
        ok: false,
        error: 'Transfer failed due to insufficient balance or concurrent update.',
      };
    }

    const [updatedSender, updatedReceiver] = await Promise.all([
      getUser(env, sId),
      getUser(env, rId),
    ]);

    try {
      await sendMessage(
        env,
        sId,
        `💸 <b>Balance Transfer Successful!</b>\n` +
          `${DIVIDER}\n` +
          `• <b>Sent to:</b> ${escapeHtml(updatedReceiver.firstName || 'User')} [<code>${escapeHtml(rId)}</code>]\n` +
          `• <b>Amount Sent:</b> <b>${formatINR(amount)}</b>\n` +
          `• <b>Transfer Fee:</b> <b>₹0.00 (0%)</b>\n` +
          `• <b>New Balance:</b> <b>${formatINR(updatedSender.balancePaise)}</b>\n` +
          `• <b>Transfer ID:</b> <code>${escapeHtml(transferId)}</code>`
      );
    } catch {}

    try {
      await sendMessage(
        env,
        rId,
        `💰 <b>Balance Transfer Received!</b>\n` +
          `${DIVIDER}\n` +
          `• <b>From:</b> ${escapeHtml(updatedSender.firstName || 'User')} [<code>${escapeHtml(sId)}</code>]\n` +
          `• <b>Amount Received:</b> <b>+${formatINR(amount)}</b>\n` +
          `• <b>New Balance:</b> <b>${formatINR(updatedReceiver.balancePaise)}</b>\n` +
          `• <b>Transfer ID:</b> <code>${escapeHtml(transferId)}</code>`
      );
    } catch {}

    return {
      ok: true,
      transferId,
      amountPaise: amount,
      feePaise: 0,
      sender: updatedSender,
      receiver: updatedReceiver,
    };
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('UNIQUE constraint failed')) {
      return {
        ok: false,
        duplicate: true,
        error: 'Duplicate transfer request detected. This transfer has already been processed.',
      };
    }
    return { ok: false, error: `Transfer failed: ${msg}` };
  }
}

export async function getUserTransfers(env, userId, limit = 10) {
  const db = assertDB(env);
  await ensureTransfersTable(db);
  const uid = String(userId).trim();
  const { results } = await db
    .prepare(
      `SELECT id, sender_id, receiver_id, amount_paise, fee_paise, status, created_at
       FROM user_transfers
       WHERE sender_id = ? OR receiver_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .bind(uid, uid, limit)
    .all();

  return (results || []).map((r) => ({
    id: String(r.id),
    senderId: String(r.sender_id),
    receiverId: String(r.receiver_id),
    amountPaise: Number(r.amount_paise || 0),
    feePaise: Number(r.fee_paise || 0),
    status: String(r.status || 'completed'),
    createdAt: Number(r.created_at || 0),
  }));
}

export async function getAdminTransfersPage(env, page = 1, pageSize = 8) {
  const db = assertDB(env);
  await ensureTransfersTable(db);
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM user_transfers`)
    .first();
  const total = Number(countRow?.cnt || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const offset = (safePage - 1) * pageSize;

  const { results } = await db
    .prepare(
      `SELECT id, sender_id, receiver_id, amount_paise, fee_paise, status, created_at
       FROM user_transfers
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`
    )
    .bind(pageSize, offset)
    .all();

  return {
    total,
    page: safePage,
    pageSize,
    totalPages,
    items: (results || []).map((r) => ({
      id: String(r.id),
      senderId: String(r.sender_id),
      receiverId: String(r.receiver_id),
      amountPaise: Number(r.amount_paise || 0),
      feePaise: Number(r.fee_paise || 0),
      status: String(r.status || 'completed'),
      createdAt: Number(r.created_at || 0),
    })),
  };
}

