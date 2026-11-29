// ============================================================================
// 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — Manual-Approval Withdrawal Service (Atomic D1 Transactions)
// ============================================================================

import {
  ACTIVITY_ACTIONS,
  DEVICE_VERIFICATION_STATUS,
  GOOGLE_PLAY_FIXED_VALUE_PAISE,
  formatCountdown,
  formatINR,
  formatIST,
  formatUserName,
  formatWithdrawalCooldownLabel,
  generateId,
  getCategoryMeta,
} from '../config.js';
import {
  countAvailableVouchersByCategory,
  executeApproveWithdrawalTransaction,
  executeClaimGooglePlayCodeTransaction,
  executeCreateWithdrawalTransaction,
  executeRejectWithdrawalTransaction,
  getSettings,
  getUser,
  getUserActivePendingWithdrawal,
  getUserWithdrawalReferralEligibility,
  getWithdrawal,
  saveUser,
} from '../database.js';
import { logAdminActivity } from './activity-log.js';
import {
  notifyAdminsNewWithdrawal,
  notifyUserWithdrawalApproved,
  notifyUserWithdrawalRejected,
} from './notifications.js';
import {
  logBotErrorEvent,
  logWithdrawalApprovedEvent,
  logWithdrawalRejectedEvent,
  logWithdrawalRequestedEvent,
} from './secretary.js';
import {
  checkAndTriggerLowStockAlert,
  releaseReservedVoucher,
  reserveAvailableVoucher,
} from './voucher-service.js';

/**
 * Validate whether a user can submit a new withdrawal request or claim a redeem code for a category.
 * Enforces:
 *   1. Account status & device conflict security check
 *   2. Verified referral requirements based on actual successful withdrawal history:
 *      - 1st withdrawal (0 approved withdrawals): >= 5 verified referrals
 *      - 2nd withdrawal (1 approved withdrawal): >= 6 total verified referrals (5 + 1 additional, NOT 11)
 *      - 3rd+ withdrawal: preserves existing configured rules without inventing new thresholds
 *   3. Single pending withdrawal lock
 *   4. Admin-configured withdrawal cooldown
 *   5. Sufficient available balance (strictly ₹10 = 1000 paise for Google Play)
 *   6. Live voucher stock availability before any balance deduction
 */
export async function validateWithdrawalEligibility(env, user, categoryKey = null) {
  if (!user) {
    return { ok: false, error: 'User profile not found. Please send /start first.' };
  }
  if (user.status === 'banned') {
    return { ok: false, error: '🚫 Your account has been restricted. Contact support.' };
  }
  if (user.deviceVerificationStatus === DEVICE_VERIFICATION_STATUS.REJECTED) {
    return {
      ok: false,
      error:
        '🚨 <b>DEVICE SECURITY ALERT</b> — Multiple accounts detected on this device. Protected actions are blocked.',
    };
  }

  const settings = await getSettings(env);
  const isGooglePlay = categoryKey === 'google_play';
  const minWithdrawalPaise =
    user.customMinWithdrawalPaise !== null &&
    user.customMinWithdrawalPaise !== undefined &&
    Number(user.customMinWithdrawalPaise) > 0
      ? Math.max(100, Number(user.customMinWithdrawalPaise))
      : Math.max(100, Number(settings.minWithdrawalPaise || 1000));
  const voucherValuePaise = isGooglePlay
    ? GOOGLE_PLAY_FIXED_VALUE_PAISE
    : Math.max(100, Number(settings.defaultVoucherValuePaise || 1000));
  const requiredPaise = isGooglePlay
    ? Math.max(GOOGLE_PLAY_FIXED_VALUE_PAISE, minWithdrawalPaise)
    : Math.max(minWithdrawalPaise, voucherValuePaise);

  // Check active pending withdrawal in D1 (single source of truth)
  const existingPending = await getUserActivePendingWithdrawal(env, user.id);
  if (existingPending) {
    return {
      ok: false,
      error:
        `⏳ You already have a pending withdrawal request (<code>${existingPending.id}</code>).\n\n` +
        `Please wait for admin review before submitting another request.`,
    };
  } else if (user.activePendingWithdrawalId) {
    // Self-heal stale pointer if present
    user.activePendingWithdrawalId = null;
    await saveUser(env, user);
  }

  // Enforce admin-configured withdrawal cooldown (30m, 1h, 3h, 6h, 12h, 24h, or 0 = disabled)
  const cooldownMinutes =
    settings.withdrawalCooldownMinutes !== undefined && settings.withdrawalCooldownMinutes !== null
      ? Math.max(0, Number(settings.withdrawalCooldownMinutes))
      : 1440;
  const cooldownMs = cooldownMinutes * 60 * 1000;

  if (cooldownMs > 0 && user.lastApprovedWithdrawalAt) {
    const lastApproved = Number(user.lastApprovedWithdrawalAt);
    const now = Date.now();
    const elapsed = now - lastApproved;
    if (elapsed < cooldownMs) {
      const remaining = cooldownMs - elapsed;
      const nextEligibleAt = lastApproved + cooldownMs;
      const nextEligibleIST = formatIST(nextEligibleAt, env);
      const cooldownLabel = formatWithdrawalCooldownLabel(cooldownMinutes);
      return {
        ok: false,
        cooldownActive: true,
        cooldownMinutes,
        nextEligibleAt,
        nextEligibleIST,
        remainingMs: remaining,
        error:
          `⏳ <b>Withdrawal Cooldown Active (${cooldownLabel})</b>\n\n` +
          `You can receive a maximum of <b>1 approved withdrawal per ${cooldownLabel.toLowerCase()}</b>.\n` +
          `⏳ Remaining wait: <b>${formatCountdown(remaining)}</b>\n` +
          `🕒 Next eligible withdrawal time: <b>${nextEligibleIST}</b>`,
      };
    }
  }

  // Enforce Verified Referral Requirements based on actual successful withdrawal history
  const refEligibility = await getUserWithdrawalReferralEligibility(env, user.id, settings);
  if (!refEligibility.eligible) {
    const ordinalLabel =
      refEligibility.nextWithdrawalNumber === 1
        ? '1st Withdrawal'
        : refEligibility.nextWithdrawalNumber === 2
        ? '2nd Withdrawal'
        : `Withdrawal #${refEligibility.nextWithdrawalNumber}`;
    return {
      ok: false,
      insufficientReferrals: true,
      withdrawalNumber: refEligibility.nextWithdrawalNumber,
      successfulWithdrawals: refEligibility.successfulWithdrawals,
      verifiedReferrals: refEligibility.verifiedReferrals,
      requiredVerifiedReferrals: refEligibility.requiredVerifiedReferrals,
      additionalReferralsRequired: refEligibility.additionalReferralsRequired,
      error:
        `👥 <b>Verified Referrals Required (${ordinalLabel})</b>\n\n` +
        `• <b>Your Verified Referrals:</b> <b>${refEligibility.verifiedReferrals}</b>\n` +
        `• <b>Total Required for ${ordinalLabel}:</b> <b>${refEligibility.requiredVerifiedReferrals}</b>\n` +
        `• <b>Additional Verified Referrals Needed:</b> <b>${refEligibility.additionalReferralsRequired}</b>\n\n` +
        `<i>Only genuinely verified referrals count toward withdrawal eligibility. Invite friends via 👥 Refer & Earn!</i>`,
    };
  }

  // If a specific category is selected, verify stock availability BEFORE deducting or checking balance
  if (categoryKey) {
    const cat = getCategoryMeta(categoryKey);
    if (!cat) {
      return { ok: false, error: 'Invalid voucher category selected.' };
    }
    const availableCount = await countAvailableVouchersByCategory(env, categoryKey);
    if (availableCount <= 0) {
      return {
        ok: false,
        outOfStock: true,
        error: `🔴 <b>${cat.name}</b> is currently <b>OUT OF STOCK</b>.\n\nYour balance was not deducted. Please choose another available category or check back soon.`,
      };
    }
  }

  // Check sufficient available balance
  if (Number(user.balancePaise || 0) < requiredPaise) {
    return {
      ok: false,
      insufficientBalance: true,
      error:
        `⚠️ <b>Insufficient Available Balance</b>\n\n` +
        `💰 Your Available Balance: <b>${formatINR(user.balancePaise)}</b>\n` +
        `📌 Minimum Required: <b>${formatINR(requiredPaise)}</b>\n\n` +
        `Invite friends or claim your daily bonus to reach the minimum!`,
    };
  }

  return {
    ok: true,
    amountPaise: voucherValuePaise,
    minWithdrawalPaise,
    voucherValuePaise,
    cooldownMinutes,
    withdrawalNumber: refEligibility.nextWithdrawalNumber,
    successfulWithdrawals: refEligibility.successfulWithdrawals,
    verifiedReferrals: refEligibility.verifiedReferrals,
    requiredVerifiedReferrals: refEligibility.requiredVerifiedReferrals,
    additionalReferralsRequired: refEligibility.additionalReferralsRequired,
  };
}

/**
 * Atomically claim and assign a ₹10 (1000 paise) Google Play redeem code to an eligible user.
 * - Requires at least ₹10 (1000 paise) available balance
 * - Requires verified referral eligibility (5 for 1st withdrawal, 6 for 2nd withdrawal)
 * - Deducts exactly ₹10 (1000 paise) atomically when a code is assigned
 * - Assigns each code to only one user and never exposes unclaimed codes
 * - If stock is empty, returns a clear out-of-stock message without deducting balance
 */
export async function claimGooglePlayRedeemCode(env, userId) {
  const uid = String(
    typeof userId === 'object' && userId !== null ? userId.id || userId.userId : userId
  );
  const user = await getUser(env, uid);
  const check = await validateWithdrawalEligibility(env, user, 'google_play');
  if (!check.ok) {
    return check;
  }

  const cooldownMs = Math.max(0, Number(check.cooldownMinutes || 0)) * 60 * 1000;
  const now = Date.now();
  const txRes = await executeClaimGooglePlayCodeTransaction(env, {
    user,
    cooldownMs,
    now,
  });

  if (!txRes.ok) {
    return txRes;
  }

  await logWithdrawalApprovedEvent(env, {
    withdrawal: txRes.withdrawal,
    voucher: txRes.voucher,
    adminId: 'SYSTEM_INSTANT',
  });

  await notifyUserWithdrawalApproved(env, txRes.withdrawal, txRes.voucher);
  await checkAndTriggerLowStockAlert(env, 'google_play', txRes.remainingStock);

  return {
    ok: true,
    withdrawal: txRes.withdrawal,
    voucher: {
      id: txRes.voucher.id,
      code: txRes.voucher.code,
      category: txRes.voucher.category,
      valuePaise: txRes.voucher.valuePaise,
      title: txRes.voucher.title || '',
      description: txRes.voucher.description || '',
      deliveredAt: txRes.voucher.deliveredAt,
    },
    code: txRes.voucher.code,
    voucherCode: txRes.voucher.code,
    amountPaise: GOOGLE_PLAY_FIXED_VALUE_PAISE,
    updatedUser: txRes.user,
    remainingStock: txRes.remainingStock,
  };
}

/**
 * Create a new manual-approval pending withdrawal request and atomically reserve user balance.
 * Protected by D1 CHECK(balance_paise >= 0), partial UNIQUE index on pending withdrawals,
 * server-side cooldown enforcement, verified referral check, stock check, and immutable ledger entry.
 */
export async function createWithdrawalRequest(env, userId, categoryKey) {
  const resolvedCategory =
    categoryKey ||
    (typeof userId === 'object' && userId !== null ? userId.category || userId.categoryKey : null);
  const uid = String(
    typeof userId === 'object' && userId !== null ? userId.id || userId.userId : userId
  );
  const user = await getUser(env, uid);
  const check = await validateWithdrawalEligibility(env, user, resolvedCategory);
  if (!check.ok) {
    return check;
  }

  const requestId = generateId('WD');
  const amountPaise =
    resolvedCategory === 'google_play' ? GOOGLE_PLAY_FIXED_VALUE_PAISE : check.amountPaise;
  const balanceSnapshotPaise = Number(user.balancePaise || 0);
  const now = Date.now();
  const cooldownMs = Math.max(0, Number(check.cooldownMinutes || 0)) * 60 * 1000;

  const withdrawal = {
    id: requestId,
    userId: uid,
    username: user.username || '',
    userName: formatUserName(user),
    amountPaise,
    category: resolvedCategory,
    status: 'pending', // pending | approved | rejected
    createdAt: now,
    processedAt: null,
    processedBy: null,
    rejectionReason: '',
    voucherId: null,
    voucherCode: null,
    userBalanceSnapshotPaise: balanceSnapshotPaise,
    cooldownMs,
  };

  const txResult = await executeCreateWithdrawalTransaction(env, withdrawal);
  if (!txResult.ok) {
    await logBotErrorEvent(env, {
      category: 'FINANCIAL_OP_FAILED',
      summary: `Withdrawal request creation failed: ${txResult.error}`,
      context: `user=${uid} category=${resolvedCategory} amountPaise=${amountPaise}`,
      dedupId: `wd_create_fail:${requestId}`,
    });
    return { ok: false, outOfStock: txResult.outOfStock || false, error: txResult.error };
  }

  // Notify Owner & Admins immediately and log to PnA X Logs
  await notifyAdminsNewWithdrawal(env, withdrawal);
  await logWithdrawalRequestedEvent(env, { withdrawal });

  return {
    ok: true,
    withdrawalId: withdrawal.id,
    withdrawal,
    updatedUser: txResult.user,
  };
}

/**
 * Admin approval workflow (atomic D1 transactions):
 * 1. Verify pending withdrawal & admin-configured approved withdrawal cooldown rule
 * 2. Atomically reserve one unused voucher via SQL UPDATE ... RETURNING
 * 3. Execute ONE atomic D1 batch:
 *    - Mark withdrawal approved (trigger aborts if already processed)
 *    - Mark voucher delivered
 *    - Insert permanent voucher_history (UNIQUE voucher_id & withdrawal_request_id)
 *    - Finalize user balances & cooldown timestamp
 *    - Write financial ledger entry
 * 4. On any interruption before commit, release reserved voucher cleanly
 * 5. Log admin activity, DM voucher privately, and check Low Stock Alert
 */
export async function approveWithdrawalRequest(env, requestId, adminId) {
  let reservedVoucher = null;

  try {
    const withdrawal = await getWithdrawal(env, requestId);
    if (!withdrawal) {
      return { ok: false, error: 'Withdrawal request not found.' };
    }
    if (withdrawal.status !== 'pending') {
      return {
        ok: false,
        error: `Request ${requestId} has already been ${withdrawal.status.toUpperCase()}.`,
      };
    }

    const [user, settings] = await Promise.all([
      getUser(env, withdrawal.userId),
      getSettings(env),
    ]);
    if (!user) {
      return { ok: false, error: 'Associated user account no longer exists.' };
    }

    const cooldownMinutes =
      settings.withdrawalCooldownMinutes !== undefined && settings.withdrawalCooldownMinutes !== null
        ? Math.max(0, Number(settings.withdrawalCooldownMinutes))
        : 1440;
    const cooldownMs = cooldownMinutes * 60 * 1000;

    // Enforce admin-configured withdrawal cooldown at approval time too
    if (
      cooldownMs > 0 &&
      user.lastApprovedWithdrawalAt &&
      Date.now() - Number(user.lastApprovedWithdrawalAt) < cooldownMs
    ) {
      const lastApproved = Number(user.lastApprovedWithdrawalAt);
      const rem = cooldownMs - (Date.now() - lastApproved);
      const nextEligibleIST = formatIST(lastApproved + cooldownMs, env);
      const cooldownLabel = formatWithdrawalCooldownLabel(cooldownMinutes);
      return {
        ok: false,
        error: `Withdrawal Cooldown (${cooldownLabel}): User already received an approved withdrawal within the cooldown window (remaining: ${formatCountdown(rem)}, next eligible at ${nextEligibleIST}). Reject or wait before approving.`,
      };
    }

    // Atomically reserve one unused voucher
    const reserveRes = await reserveAvailableVoucher(
      env,
      withdrawal.category,
      withdrawal.userId,
      withdrawal.id
    );
    if (!reserveRes.ok) {
      return { ok: false, error: `❌ Cannot approve: ${reserveRes.error}` };
    }
    reservedVoucher = reserveRes.voucher;
    const remainingStock = reserveRes.remainingStock;
    const now = Date.now();

    const txRes = await executeApproveWithdrawalTransaction(env, {
      withdrawal,
      voucher: reservedVoucher,
      adminId,
      processedAt: now,
    });

    if (!txRes.ok) {
      // Withdrawal was concurrently processed -> release reserved voucher immediately
      await releaseReservedVoucher(env, reservedVoucher);
      reservedVoucher = null;
      return { ok: false, error: txRes.error };
    }

    // Committed successfully -> do not roll back voucher
    const deliveredVoucher = txRes.voucher;
    const approvedWithdrawal = txRes.withdrawal;
    reservedVoucher = null;

    // Record admin activity log & Secretary Mode log (voucher ID only, never raw redeem code)
    await logAdminActivity(
      env,
      adminId,
      ACTIVITY_ACTIONS.WITHDRAWAL_APPROVED,
      `Approved ${approvedWithdrawal.id} for user ${approvedWithdrawal.userId} (${formatINR(approvedWithdrawal.amountPaise)}, ${approvedWithdrawal.category}, voucher ${deliveredVoucher.id})`
    );
    await logWithdrawalApprovedEvent(env, {
      withdrawal: approvedWithdrawal,
      voucher: deliveredVoucher,
      adminId,
    });

    // Deliver voucher privately to user
    const dmRes = await notifyUserWithdrawalApproved(env, approvedWithdrawal, deliveredVoucher);

    // Check low stock threshold & alert admins if triggered
    await checkAndTriggerLowStockAlert(env, approvedWithdrawal.category, remainingStock);

    return {
      ok: true,
      withdrawal: approvedWithdrawal,
      voucher: deliveredVoucher,
      remainingStock,
      dmDelivered: dmRes.ok,
      dmError: dmRes.ok ? '' : dmRes.description,
    };
  } catch (err) {
    if (reservedVoucher) {
      await releaseReservedVoucher(env, reservedVoucher);
    }
    await logBotErrorEvent(env, {
      category: 'FINANCIAL_OP_FAILED',
      summary: `Withdrawal approval interrupted: ${err?.message || 'Unknown error'}`,
      context: `requestId=${requestId} adminId=${adminId}`,
      dedupId: `wd_app_fail:${requestId}:${Date.now()}`,
    });
    return {
      ok: false,
      error: `Approval interrupted safely: ${err?.message || 'Unknown error'}`,
    };
  }
}

/**
 * Admin rejection workflow (atomic D1 transaction):
 * 1. Verify pending status
 * 2. Execute ONE atomic D1 batch:
 *    - Mark request rejected with optional reason (trigger aborts if already processed)
 *    - Refund 100% of reserved balance cleanly back to user's available balance
 *    - Write immutable ledger refund entry
 * 3. Log admin action and notify user
 */
export async function rejectWithdrawalRequest(env, requestId, adminId, reason = '') {
  const withdrawal = await getWithdrawal(env, requestId);
  if (!withdrawal) {
    return { ok: false, error: 'Withdrawal request not found.' };
  }
  if (withdrawal.status !== 'pending') {
    return {
      ok: false,
      error: `Request ${requestId} has already been ${withdrawal.status.toUpperCase()}.`,
    };
  }

  const now = Date.now();
  const cleanReason = String(reason || '').trim().slice(0, 250);

  const txRes = await executeRejectWithdrawalTransaction(env, {
    withdrawal,
    adminId,
    reason: cleanReason,
    processedAt: now,
  });

  if (!txRes.ok) {
    return { ok: false, error: txRes.error };
  }

  const rejectedWithdrawal = txRes.withdrawal;
  const refundedUser = txRes.user;

  await logAdminActivity(
    env,
    adminId,
    ACTIVITY_ACTIONS.WITHDRAWAL_REJECTED,
    `Rejected ${rejectedWithdrawal.id} for user ${rejectedWithdrawal.userId} (${formatINR(rejectedWithdrawal.amountPaise)} refunded)${cleanReason ? ` — Reason: ${cleanReason}` : ''}`
  );
  await logWithdrawalRejectedEvent(env, {
    withdrawal: rejectedWithdrawal,
    adminId,
  });

  await notifyUserWithdrawalRejected(
    env,
    rejectedWithdrawal,
    refundedUser ? refundedUser.balancePaise : rejectedWithdrawal.amountPaise
  );

  return {
    ok: true,
    withdrawal: rejectedWithdrawal,
    refundedBalancePaise: refundedUser ? refundedUser.balancePaise : 0,
  };
}
