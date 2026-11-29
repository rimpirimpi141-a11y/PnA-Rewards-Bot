// ============================================================================
// 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — User Withdrawal Handler (Manual Approval Flow)
// ============================================================================

import { DIVIDER, buildHeader } from '../animations.js';
import {
  VOUCHER_CATEGORY_LIST,
  escapeHtml,
  formatCountdown,
  formatINR,
  formatIST,
  formatWithdrawalCooldownLabel,
  getCategoryMeta,
} from '../config.js';
import {
  getAllCategoryStockSummary,
  getSettings,
  getUserWithdrawalReferralEligibility,
} from '../database.js';
import { withdrawCategoriesKeyboard, withdrawConfirmKeyboard } from '../keyboards.js';
import {
  claimGooglePlayRedeemCode,
  createWithdrawalRequest,
  validateWithdrawalEligibility,
} from '../services/withdrawal-service.js';
import { answerCallbackQuery, editOrSend } from '../telegram.js';
import { ensureUserAccess } from './start.js';

/**
 * 💸 Withdraw main screen showing live stock for every voucher category and verified referral status.
 */
export async function handleWithdrawMenu(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const [settings, stockSummary, refEligibility] = await Promise.all([
    getSettings(env),
    getAllCategoryStockSummary(env),
    getUserWithdrawalReferralEligibility(env, access.user.id),
  ]);

  const minReqPaise = Math.max(settings.minWithdrawalPaise, settings.defaultVoucherValuePaise);
  const cooldownMinutes =
    settings.withdrawalCooldownMinutes !== undefined && settings.withdrawalCooldownMinutes !== null
      ? Math.max(0, Number(settings.withdrawalCooldownMinutes))
      : 1440;
  const cooldownMs = cooldownMinutes * 60 * 1000;
  const cooldownLabel = formatWithdrawalCooldownLabel(cooldownMinutes);

  let cooldownInfoLine = '';
  if (cooldownMs > 0 && access.user.lastApprovedWithdrawalAt) {
    const lastApproved = Number(access.user.lastApprovedWithdrawalAt);
    const elapsed = Date.now() - lastApproved;
    if (elapsed < cooldownMs) {
      const rem = cooldownMs - elapsed;
      const nextEligibleIST = formatIST(lastApproved + cooldownMs, env);
      cooldownInfoLine =
        `⏳ <b>Cooldown Status:</b> Active (${formatCountdown(rem)} left)\n` +
        `🕒 <b>Next Eligible Withdrawal:</b> <b>${nextEligibleIST}</b>\n`;
    } else {
      cooldownInfoLine = `✅ <b>Cooldown Status:</b> Ready to Withdraw\n`;
    }
  }

  const ordinalLabel =
    refEligibility.nextWithdrawalNumber === 1
      ? '1st Withdrawal'
      : refEligibility.nextWithdrawalNumber === 2
      ? '2nd Withdrawal'
      : `Withdrawal #${refEligibility.nextWithdrawalNumber}`;
  const referralRequirementLine =
    refEligibility.requiredVerifiedReferrals > 0
      ? refEligibility.eligible
        ? `👥 <b>Verified Referrals (${ordinalLabel}):</b> <b>${refEligibility.verifiedReferrals} / ${refEligibility.requiredVerifiedReferrals}</b> ✅ (0 additional needed)\n`
        : `👥 <b>Verified Referrals (${ordinalLabel}):</b> <b>${refEligibility.verifiedReferrals} / ${refEligibility.requiredVerifiedReferrals}</b> (<b>${refEligibility.additionalReferralsRequired}</b> more needed)\n`
      : `👥 <b>Verified Referrals:</b> <b>${refEligibility.verifiedReferrals}</b> ✅\n`;

  const stockLines = VOUCHER_CATEGORY_LIST.map((cat) => {
    const info = stockSummary.categories[cat.key];
    const badge = info.inStock ? '🟢 IN STOCK' : '🔴 OUT OF STOCK';
    const valTag = cat.key === 'google_play' ? ' (₹10)' : '';
    return `${cat.emoji} <b>${cat.name}${valTag}:</b> ${badge} (<b>${info.availableCount}</b>)`;
  }).join('\n');

  const ruleText =
    cooldownMs > 0
      ? `1st withdrawal: 5 verified referrals • 2nd withdrawal: 6 total verified referrals • Max 1 per ${cooldownLabel.toLowerCase()}`
      : `1st withdrawal: 5 verified referrals • 2nd withdrawal: 6 total verified referrals • No withdrawal cooldown`;

  const text =
    `${buildHeader('💸', 'WITHDRAW REWARDS')}\n` +
    `💰 <b>Available Balance:</b> <b>${formatINR(access.user.balancePaise)}</b>\n` +
    `⏳ <b>Pending Withdrawal:</b> <b>${formatINR(access.user.pendingWithdrawalPaise)}</b>\n` +
    `📌 <b>Minimum Withdrawal:</b> <b>${formatINR(minReqPaise)}</b>\n` +
    `🎟️ <b>Voucher Value:</b> <b>${formatINR(settings.defaultVoucherValuePaise)}</b> (Google Play: <b>₹10.00</b>)\n` +
    referralRequirementLine +
    `🕒 <b>Withdrawal Cooldown:</b> <b>${cooldownLabel}</b>\n` +
    cooldownInfoLine +
    `${DIVIDER}\n` +
    `📦 <b>Live Voucher Stock:</b>\n` +
    `${stockLines}\n` +
    `${DIVIDER}\n` +
    `⚠️ <i>Rules: ${ruleText}</i>\n\n` +
    `👇 Select an available voucher category below:`;

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: withdrawCategoriesKeyboard(stockSummary),
  });
}

/**
 * Handle category selection (`wd:cat:<categoryKey>`) and show confirmation screen.
 */
export async function handleWithdrawCategorySelect(env, callbackQuery, categoryKey) {
  const tgUser = callbackQuery.from;
  const chatId = callbackQuery.message?.chat?.id || tgUser.id;
  const msgId = callbackQuery.message?.message_id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await answerCallbackQuery(env, callbackQuery.id, 'Verification required.', true);
    return;
  }

  const check = await validateWithdrawalEligibility(env, access.user, categoryKey);
  if (!check.ok) {
    await answerCallbackQuery(env, callbackQuery.id, 'Cannot withdraw right now.', false);
    await editOrSend(env, chatId, msgId, `${buildHeader('⚠️', 'WITHDRAWAL UNAVAILABLE')}\n${check.error}`, {
      reply_markup: {
        inline_keyboard: [[{ text: '⬅️ Back to Withdraw', callback_data: 'usr:withdraw' }]],
      },
    });
    return;
  }

  await answerCallbackQuery(env, callbackQuery.id);
  const cat = getCategoryMeta(categoryKey);
  const stockSummary = await getAllCategoryStockSummary(env);
  const catStock = stockSummary.categories[categoryKey];
  const remainingAfter = Math.max(0, access.user.balancePaise - check.amountPaise);

  const text =
    `${buildHeader('✅', 'CONFIRM WITHDRAWAL REQUEST')}\n` +
    `🎟️ <b>Category:</b> ${cat.emoji} <b>${escapeHtml(cat.name)}</b>\n` +
    `📦 <b>Stock Status:</b> 🟢 IN STOCK (<b>${catStock.availableCount}</b> available)\n` +
    `💸 <b>Withdrawal Amount:</b> <b>${formatINR(check.amountPaise)}</b>\n` +
    `💰 <b>Balance After Reservation:</b> <b>${formatINR(remainingAfter)}</b>\n` +
    `${DIVIDER}\n` +
    `⏳ Your balance will be safely reserved until admin approval.\n` +
    `🎁 If rejected, 100% of the reserved amount is refunded automatically.\n\n` +
    `👇 Tap <b>Confirm Withdrawal Request</b> to submit:`;

  const confirmMarkup =
    categoryKey === 'google_play'
      ? {
          inline_keyboard: [
            [{ text: '🎮 Claim ₹10 Google Play Code Now', callback_data: 'wd:gplay_claim' }],
            [{ text: '✅ Confirm Withdrawal Request', callback_data: 'wd:confirm:google_play' }],
            [{ text: '⬅️ Change Category', callback_data: 'usr:withdraw' }],
          ],
        }
      : withdrawConfirmKeyboard(categoryKey);

  await editOrSend(env, chatId, msgId, text, {
    reply_markup: confirmMarkup,
  });
}

/**
 * Handle instant Google Play ₹10 code claim (`wd:gplay_claim`).
 */
export async function handleGooglePlayInstantClaim(env, callbackQuery) {
  const tgUser = callbackQuery.from;
  const chatId = callbackQuery.message?.chat?.id || tgUser.id;
  const msgId = callbackQuery.message?.message_id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await answerCallbackQuery(env, callbackQuery.id, 'Verification required.', true);
    return;
  }

  await answerCallbackQuery(env, callbackQuery.id, '⏳ Claiming ₹10 Google Play Redeem Code...');

  const res = await claimGooglePlayRedeemCode(env, access.user.id);
  if (!res.ok) {
    await editOrSend(env, chatId, msgId, `${buildHeader('❌', 'REDEEM FAILED')}\n${res.error}`, {
      reply_markup: {
        inline_keyboard: [[{ text: '⬅️ Back to Withdraw', callback_data: 'usr:withdraw' }]],
      },
    });
    return;
  }

  const text =
    `${buildHeader('🎮', 'GOOGLE PLAY ₹10 REDEEM CODE CLAIMED')}\n` +
    `🔑 <b>Redeem Code:</b> <code>${escapeHtml(res.code)}</code>\n` +
    `💸 <b>Amount Deducted:</b> <b>${formatINR(res.amountPaise)}</b>\n` +
    `💰 <b>Remaining Balance:</b> <b>${formatINR(res.updatedUser.balancePaise)}</b>\n` +
    `🆔 <b>Transaction ID:</b> <code>${escapeHtml(res.withdrawal.id)}</code>\n` +
    `🕒 <b>Claimed At:</b> ${formatIST(res.withdrawal.processedAt, env)}`;

  await editOrSend(env, chatId, msgId, text, {
    reply_markup: {
      inline_keyboard: [[{ text: '🎟️ My Vouchers & Withdrawals', callback_data: 'usr:history' }]],
    },
  });
}

/**
 * Handle confirmed submission (`wd:confirm:<categoryKey>`).
 */
export async function handleWithdrawConfirm(env, callbackQuery, categoryKey) {
  const tgUser = callbackQuery.from;
  const chatId = callbackQuery.message?.chat?.id || tgUser.id;
  const msgId = callbackQuery.message?.message_id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await answerCallbackQuery(env, callbackQuery.id, 'Verification required.', true);
    return;
  }

  await answerCallbackQuery(env, callbackQuery.id, '⏳ Submitting withdrawal request...');

  const res = await createWithdrawalRequest(env, access.user.id, categoryKey);
  if (!res.ok) {
    await editOrSend(env, chatId, msgId, `${buildHeader('❌', 'WITHDRAWAL FAILED')}\n${res.error}`, {
      reply_markup: {
        inline_keyboard: [[{ text: '⬅️ Back to Withdraw', callback_data: 'usr:withdraw' }]],
      },
    });
    return;
  }

  const cat = getCategoryMeta(res.withdrawal.category);
  const text =
    `✅ <b>Withdrawal Request Submitted!</b>\n\n` +
    `Your request has been sent to our admin team.\n` +
    `⏳ Requests are usually processed within 1 hour.\n` +
    `🎁 Your voucher will be delivered after admin approval.\n\n` +
    `${DIVIDER}\n` +
    `🆔 <b>Request ID:</b> <code>${escapeHtml(res.withdrawal.id)}</code>\n` +
    `🎟️ <b>Category:</b> ${cat ? `${cat.emoji} ${escapeHtml(cat.name)}` : escapeHtml(categoryKey)}\n` +
    `💸 <b>Amount Reserved:</b> <b>${formatINR(res.withdrawal.amountPaise)}</b>\n` +
    `🕒 <b>Submitted At:</b> ${formatIST(res.withdrawal.createdAt, env)}`;

  await editOrSend(env, chatId, msgId, text, {
    reply_markup: {
      inline_keyboard: [[{ text: '📜 My Withdrawals', callback_data: 'usr:history' }]],
    },
  });
}
