// ============================================================================
// 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — User Balance, Profile, History, Support & Update Channel
// ============================================================================

import { DIVIDER, buildHeader } from '../animations.js';
import {
  BOT_BRAND,
  DEVICE_VERIFICATION_STATUS,
  escapeHtml,
  formatINR,
  formatIST,
  formatUserName,
  formatUsernameTag,
  generateId,
  getCategoryMeta,
  inrToPaise,
} from '../config.js';
import {
  clearUserState,
  executeClaimPromoGiftTransaction,
  getPromoGiftCampaignStatus,
  getSettings,
  getUser,
  getUserState,
  getUserVoucherHistory,
  getUserWithdrawals,
  setUserState,
} from '../database.js';
import {
  balanceInlineKeyboard,
  cancelInputKeyboard,
  mainMenuKeyboard,
  profileInlineKeyboard,
  supportInlineKeyboard,
  updateChannelInlineKeyboard,
} from '../keyboards.js';
import { getBalanceSummary, getUserLedgerEntries } from '../services/balance.js';
import {
  executeUserBalanceTransfer,
  getUserTransfers,
} from '../services/transfer-service.js';
import { answerCallbackQuery, editOrSend, sendMessage } from '../telegram.js';
import { ensureUserAccess, sendMainMenu } from './start.js';

/**
 * 💰 My Balance
 */
export async function handleBalanceView(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const summary = getBalanceSummary(access.user);
  const text =
    `${buildHeader('💰', 'MY BALANCE')}\n` +
    `🏦 <b>Available Balance:</b> <b>${formatINR(summary.availablePaise)}</b>\n` +
    `${DIVIDER}\n` +
    `📈 <b>Total Earned:</b> ${formatINR(summary.totalEarnedPaise)}\n` +
    `👥 <b>Referral Earnings:</b> ${formatINR(summary.referralEarningsPaise)}\n` +
    `🎁 <b>Daily Bonus Earnings:</b> ${formatINR(summary.dailyBonusEarningsPaise)}\n` +
    `${DIVIDER}\n` +
    `✅ <b>Total Withdrawn:</b> ${formatINR(summary.totalWithdrawnPaise)}\n` +
    `⏳ <b>Pending Withdrawal:</b> ${formatINR(summary.pendingWithdrawalPaise)}\n` +
    `${DIVIDER}\n` +
    `💡 <i>Currency: INR (₹) • Invite friends, claim daily bonus, or transfer balance (₹3–₹20)!</i>`;

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: balanceInlineKeyboard(),
  });
}

/**
 * 👤 My Profile
 */
export async function handleProfileView(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const u = access.user;
  const statusBadge = u.status === 'active' ? '🟢 Active' : `🔴 ${escapeHtml(u.status)}`;

  const text =
    `${buildHeader('👤', 'MY PROFILE')}\n` +
    `🪪 <b>Name:</b> ${escapeHtml(formatUserName(u))}\n` +
    `🔗 <b>Username:</b> ${escapeHtml(formatUsernameTag(u.username))}\n` +
    `🆔 <b>Telegram ID:</b> <code>${escapeHtml(u.id)}</code>\n` +
    `📅 <b>Joined On:</b> ${formatIST(u.joinedAt, env)}\n` +
    `🛡️ <b>Account Status:</b> ${statusBadge}\n` +
    `${DIVIDER}\n` +
    `💰 <b>Available Balance:</b> <b>${formatINR(u.balancePaise)}</b>\n` +
    `👥 <b>Total Referrals:</b> <b>${u.totalReferrals || 0}</b>\n` +
    `🎁 <b>Daily Bonuses Claimed:</b> <b>${u.dailyBonusCount || 0}</b>\n` +
    `🎟️ <b>Approved Withdrawals:</b> <b>${u.withdrawalCount || 0}</b>\n` +
    `${DIVIDER}`;

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: profileInlineKeyboard(),
  });
}

/**
 * 🎟️ User's Own Voucher & Withdrawal History (Strictly isolated to caller's userId!)
 */
export async function handleUserHistoryView(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const [vouchers, withdrawals] = await Promise.all([
    getUserVoucherHistory(env, access.user.id, 8),
    getUserWithdrawals(env, access.user.id, 8),
  ]);

  let text = `${buildHeader('🎟️', 'MY VOUCHERS & WITHDRAWALS')}\n`;

  if (vouchers.length > 0) {
    text += `🔑 <b>Delivered Vouchers (Latest ${vouchers.length}):</b>\n`;
    for (const v of vouchers) {
      const cat = getCategoryMeta(v.category);
      const label = cat ? `${cat.emoji} ${cat.shortName}` : escapeHtml(v.category);
      const titleTag = v.title ? ` — 🏷️ <b>${escapeHtml(v.title)}</b>` : '';
      const descLine = v.description ? `\n  📝 <i>${escapeHtml(v.description)}</i>` : '';
      text +=
        `• ${label} (${formatINR(v.valuePaise)})${titleTag}${descLine}\n` +
        `  Code: <code>${escapeHtml(v.code)}</code>\n` +
        `  Date: <i>${formatIST(v.deliveredAt, env)}</i>\n`;
    }
    text += `${DIVIDER}\n`;
  } else {
    text += `🔑 <b>Delivered Vouchers:</b>\n<i>No vouchers delivered yet.</i>\n${DIVIDER}\n`;
  }

  if (withdrawals.length > 0) {
    text += `💸 <b>Recent Withdrawal Requests:</b>\n`;
    for (const w of withdrawals) {
      const cat = getCategoryMeta(w.category);
      const label = cat ? cat.shortName : w.category;
      const badge =
        w.status === 'approved'
          ? '✅ Approved'
          : w.status === 'rejected'
          ? '❌ Rejected'
          : '⏳ Pending';
      text += `• <code>${escapeHtml(w.id)}</code> — ${escapeHtml(label)} (${formatINR(w.amountPaise)}) — ${badge}\n`;
    }
  } else {
    text += `💸 <b>Recent Withdrawal Requests:</b>\n<i>No withdrawal requests submitted yet.</i>`;
  }

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: {
      inline_keyboard: [[{ text: '👤 Back to Profile', callback_data: 'usr:profile' }]],
    },
  });
}

const LEDGER_LABELS = {
  referral_bonus: '👥 Referral Reward',
  daily_bonus: '🎁 Daily Bonus',
  task_reward: '📌 Task Reward',
  withdrawal_reserve: '⏳ Withdrawal Reserved',
  withdrawal_approved: '✅ Withdrawal Approved',
  withdrawal_refund: '♻️ Withdrawal Refund',
  admin_balance_add: '➕ Admin Balance Credit',
  admin_balance_deduct: '➖ Admin Balance Deduction',
  admin_adjustment: '⚙️ Admin Adjustment',
};

/**
 * 📜 User's Immutable Wallet Transaction History (`usr:ledger`)
 * Displays all balance movements including user-to-user transfers and admin credits/deductions.
 */
export async function handleUserLedgerView(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const entries = await getUserLedgerEntries(env, access.user.id, 15);
  let text =
    `${buildHeader('📜', 'TRANSACTION HISTORY')}\n` +
    `🏦 <b>Current Balance:</b> <b>${formatINR(access.user.balancePaise)}</b>\n` +
    `${DIVIDER}\n`;

  if (!entries.length) {
    text += `<i>No wallet transactions recorded yet.</i>`;
  } else {
    for (const e of entries) {
      let label = LEDGER_LABELS[e.entryType] || e.entryType;
      if (e.referenceType === 'transfer') {
        label = e.direction === 'debit' ? '💸 Balance Transfer Sent' : '💰 Balance Transfer Received';
      } else if (e.referenceType === 'promo_gift') {
        label = '🎁 Promo Gift Claimed';
      }
      const sign =
        e.direction === 'credit' ? '+' : e.direction === 'debit' ? '-' : '• ';
      const descLine = e.description ? `\n  📝 <i>${escapeHtml(e.description)}</i>` : '';
      text +=
        `• <b>${label}</b> — <b>${sign}${formatINR(e.amountPaise)}</b>\n` +
        `  🏦 Balance: ${formatINR(e.balanceBeforePaise)} → <b>${formatINR(e.balanceAfterPaise)}</b>${descLine}\n` +
        `  🆔 <code>${escapeHtml(e.referenceId)}</code> • <i>${formatIST(e.createdAt, env)}</i>\n\n`;
    }
  }

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔁 Transfer Balance', callback_data: 'usr:transfer' },
          { text: '💰 Back to Balance', callback_data: 'usr:balance' },
        ],
        [{ text: '👤 My Profile', callback_data: 'usr:profile' }],
      ],
    },
  });
}

// ============================================================================
// 🔁 USER-TO-USER BALANCE TRANSFER WORKFLOW (₹3 – ₹20, 0% Fee)
// ============================================================================

export async function handleTransferStart(env, tgUser, chatId, messageId = null) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const user = access.user;
  const recentTransfers = await getUserTransfers(env, user.id, 3);
  let recentSection = '';
  if (recentTransfers.length > 0) {
    recentSection = `\n${DIVIDER}\n📜 <b>Recent Transfers:</b>\n`;
    for (const t of recentTransfers) {
      const isOut = t.senderId === String(user.id);
      const dirBadge = isOut ? `➡️ Sent to <code>${escapeHtml(t.receiverId)}</code>` : `⬅️ From <code>${escapeHtml(t.senderId)}</code>`;
      const sign = isOut ? '-' : '+';
      recentSection += `• ${dirBadge}: <b>${sign}${formatINR(t.amountPaise)}</b> (<code>${escapeHtml(t.id)}</code>)\n`;
    }
  }

  if (user.balancePaise < 300) {
    const lowText =
      `${buildHeader('🔁', 'TRANSFER BALANCE')}\n` +
      `🏦 <b>Your Available Balance:</b> <b>${formatINR(user.balancePaise)}</b>\n` +
      `💸 <b>Transfer Limits:</b> <b>₹3.00 – ₹20.00</b> per transaction\n` +
      `🆓 <b>Transfer Fee:</b> <b>0% (₹0.00)</b>\n` +
      `${DIVIDER}\n` +
      `⚠️ You need at least <b>₹3.00</b> available balance to initiate a transfer.\n` +
      `Earn more by inviting friends or claiming your daily bonus!` +
      `${recentSection}`;

    await editOrSend(env, chatId, messageId, lowText, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '👥 Refer & Earn', callback_data: 'usr:refer' },
            { text: '🎁 Daily Bonus', callback_data: 'usr:bonus' },
          ],
          [{ text: '💰 Back to Balance', callback_data: 'usr:balance' }],
        ],
      },
    });
    return;
  }

  await setUserState(env, user.id, {
    type: 'user_transfer_recipient',
  });

  const text =
    `${buildHeader('🔁', 'TRANSFER BALANCE — STEP 1/3')}\n` +
    `🏦 <b>Your Available Balance:</b> <b>${formatINR(user.balancePaise)}</b>\n` +
    `💸 <b>Allowed Amount:</b> <b>₹3.00 to ₹20.00</b> per transfer\n` +
    `🆓 <b>Transfer Fee:</b> <b>0% (₹0.00)</b>\n` +
    `${recentSection}\n` +
    `${DIVIDER}\n` +
    `👇 Send the <b>Recipient's numeric Telegram User ID</b> (e.g. <code>8838351233</code>):\n` +
    `<i>(Your friend can find their Telegram ID in 👤 My Profile)</i>`;

  await sendMessage(env, chatId, text, {
    reply_markup: cancelInputKeyboard(false),
  });
}

export async function handleTransferRecipientInput(env, message) {
  const tgUser = message.from;
  const senderId = String(tgUser.id);
  const chatId = message.chat.id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await clearUserState(env, senderId);
    return;
  }

  const rawId = String(message.text || '').trim();
  if (!/^\d{5,20}$/.test(rawId)) {
    await sendMessage(
      env,
      chatId,
      '⚠️ Please enter a valid numeric <b>Telegram User ID</b> (digits only, e.g. <code>8838351233</code>), or tap ❌ Cancel.'
    );
    return;
  }

  if (rawId === senderId) {
    await sendMessage(env, chatId, '🚫 You cannot transfer balance to your own account. Please enter another user\'s Telegram ID.');
    return;
  }

  const recipient = await getUser(env, rawId);
  if (!recipient) {
    await sendMessage(
      env,
      chatId,
      `❌ No registered <b>${BOT_BRAND}</b> user found with Telegram ID <code>${escapeHtml(rawId)}</code>.\nAsk your friend to start the bot first, then try again.`
    );
    return;
  }

  if (recipient.status === 'banned' || recipient.deviceVerificationStatus === DEVICE_VERIFICATION_STATUS.REJECTED) {
    await sendMessage(
      env,
      chatId,
      `🚫 Transfers cannot be sent to account <code>${escapeHtml(rawId)}</code> because it is restricted.`
    );
    return;
  }

  const recipientName = formatUserName(recipient);
  await setUserState(env, senderId, {
    type: 'user_transfer_amount',
    recipientId: recipient.id,
    recipientName,
    recipientUsername: recipient.username || '',
  });

  const maxAllowedPaise = Math.min(2000, access.user.balancePaise);

  await sendMessage(
    env,
    chatId,
    `${buildHeader('💸', 'TRANSFER BALANCE — STEP 2/3')}\n` +
      `👤 <b>Recipient:</b> <b>${escapeHtml(recipientName)}</b> (${escapeHtml(formatUsernameTag(recipient.username))})\n` +
      `🆔 <b>Recipient ID:</b> <code>${escapeHtml(recipient.id)}</code>\n` +
      `🏦 <b>Your Available Balance:</b> <b>${formatINR(access.user.balancePaise)}</b>\n` +
      `📏 <b>Allowed Range:</b> <b>₹3.00 – ${formatINR(maxAllowedPaise)}</b> (Max ₹20.00)\n` +
      `${DIVIDER}\n` +
      `👇 Type the <b>amount in INR</b> to transfer (e.g. <code>3</code>, <code>5</code>, <code>10</code>, <code>20</code>) or tap a quick amount below:`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '₹3', callback_data: 'trf:amt:300' },
            { text: '₹5', callback_data: 'trf:amt:500' },
            { text: '₹10', callback_data: 'trf:amt:1000' },
          ],
          [
            { text: '₹15', callback_data: 'trf:amt:1500' },
            { text: '₹20', callback_data: 'trf:amt:2000' },
            { text: '❌ Cancel', callback_data: 'trf:cancel' },
          ],
        ],
      },
    }
  );
}

async function promptTransferConfirmation(env, chatId, sender, state, amountPaise, messageId = null) {
  if (!Number.isInteger(amountPaise) || amountPaise < 300 || amountPaise > 2000) {
    await sendMessage(
      env,
      chatId,
      '⚠️ Transfer amount must be between <b>₹3.00</b> and <b>₹20.00</b>. Please enter a valid amount:'
    );
    return;
  }

  if (sender.balancePaise < amountPaise) {
    await sendMessage(
      env,
      chatId,
      `⚠️ Insufficient balance! You have <b>${formatINR(sender.balancePaise)}</b> available, so you cannot transfer <b>${formatINR(amountPaise)}</b>.`
    );
    return;
  }

  const opId = generateId('TOP');
  await setUserState(env, sender.id, {
    ...state,
    type: 'user_transfer_confirm',
    amountPaise,
    opId,
  });

  const balanceAfter = sender.balancePaise - amountPaise;
  const text =
    `${buildHeader('🛡️', 'CONFIRM BALANCE TRANSFER — STEP 3/3')}\n` +
    `👤 <b>Recipient:</b> <b>${escapeHtml(state.recipientName)}</b> (${escapeHtml(formatUsernameTag(state.recipientUsername))})\n` +
    `🆔 <b>Recipient ID:</b> <code>${escapeHtml(state.recipientId)}</code>\n` +
    `${DIVIDER}\n` +
    `💸 <b>Transfer Amount:</b> <b>${formatINR(amountPaise)}</b>\n` +
    `🆓 <b>Transfer Fee (0%):</b> <b>₹0.00</b>\n` +
    `🏦 <b>Your Balance Before:</b> ${formatINR(sender.balancePaise)}\n` +
    `🏦 <b>Your Balance After:</b> <b>${formatINR(balanceAfter)}</b>\n` +
    `${DIVIDER}\n` +
    `⚠️ <i>Transfers are instant and irreversible. Please confirm the recipient ID above.</i>`;

  await editOrSend(env, chatId, messageId, text, {
    reply_markup: {
      inline_keyboard: [
        [
          { text: `✅ Confirm & Send ${formatINR(amountPaise)}`, callback_data: `trf:confirm:${opId}` },
        ],
        [{ text: '❌ Cancel Transfer', callback_data: 'trf:cancel' }],
      ],
    },
  });
}

export async function handleTransferAmountInput(env, message, state) {
  const tgUser = message.from;
  const senderId = String(tgUser.id);
  const chatId = message.chat.id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await clearUserState(env, senderId);
    return;
  }

  const paise = inrToPaise(message.text || '');
  if (paise === null) {
    await sendMessage(env, chatId, '⚠️ Please enter a valid INR number between <b>3</b> and <b>20</b> (e.g. <code>5</code> or <code>10</code>).');
    return;
  }

  await promptTransferConfirmation(env, chatId, access.user, state, paise, null);
}

export async function handleTransferAmountPresetCallback(env, callbackQuery, amountPaise) {
  const tgUser = callbackQuery.from;
  const senderId = String(tgUser.id);
  const chatId = callbackQuery.message?.chat?.id || senderId;
  const msgId = callbackQuery.message?.message_id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await clearUserState(env, senderId);
    return;
  }

  const state = await getUserState(env, senderId);
  if (!state || (state.type !== 'user_transfer_amount' && state.type !== 'user_transfer_confirm')) {
    await answerCallbackQuery(env, callbackQuery.id, 'Transfer session expired. Please start again.', true);
    return;
  }

  await answerCallbackQuery(env, callbackQuery.id);
  await promptTransferConfirmation(env, chatId, access.user, state, Number(amountPaise), msgId);
}

export async function handleTransferConfirmCallback(env, callbackQuery, opId) {
  const tgUser = callbackQuery.from;
  const senderId = String(tgUser.id);
  const chatId = callbackQuery.message?.chat?.id || senderId;
  const msgId = callbackQuery.message?.message_id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await clearUserState(env, senderId);
    return;
  }

  const state = await getUserState(env, senderId);
  if (!state || state.type !== 'user_transfer_confirm' || state.opId !== opId) {
    await answerCallbackQuery(env, callbackQuery.id, 'This transfer confirmation has expired or was already submitted.', true);
    return;
  }

  // Clear state BEFORE executing to prevent rapid double-click race conditions
  await clearUserState(env, senderId);
  await answerCallbackQuery(env, callbackQuery.id, '⏳ Processing instant balance transfer...');

  const res = await executeUserBalanceTransfer(env, {
    senderId,
    receiverId: state.recipientId,
    amountPaise: state.amountPaise,
    idempotencyKey: opId,
  });

  if (!res.ok) {
    await editOrSend(
      env,
      chatId,
      msgId,
      `❌ <b>Transfer Failed</b>\n${DIVIDER}\n${escapeHtml(res.error)}`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: '💰 Back to My Balance', callback_data: 'usr:balance' }]],
        },
      }
    );
    return;
  }

  await editOrSend(
    env,
    chatId,
    msgId,
    `${buildHeader('✅', 'BALANCE TRANSFER COMPLETED')}\n` +
      `🆔 <b>Transfer ID:</b> <code>${escapeHtml(res.transferId)}</code>\n` +
      `👤 <b>Recipient:</b> <b>${escapeHtml(state.recipientName)}</b> [<code>${escapeHtml(state.recipientId)}</code>]\n` +
      `💸 <b>Amount Sent:</b> <b>${formatINR(res.amountPaise)}</b>\n` +
      `🆓 <b>Fee Charged:</b> <b>₹0.00 (0%)</b>\n` +
      `🏦 <b>Your New Balance:</b> <b>${formatINR(res.sender.balancePaise)}</b>`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📜 Transaction History', callback_data: 'usr:ledger' },
            { text: '💰 My Balance', callback_data: 'usr:balance' },
          ],
        ],
      },
    }
  );

  await sendMainMenu(
    env,
    chatId,
    res.sender,
    access.isAdminUser,
    `🏠 <b>Main Menu — ${BOT_BRAND}</b>\n${DIVIDER}\n✅ Your transfer of <b>${formatINR(res.amountPaise)}</b> was delivered!`
  );
}

export async function handleTransferCancelCallback(env, callbackQuery) {
  const tgUser = callbackQuery.from;
  const senderId = String(tgUser.id);
  const chatId = callbackQuery.message?.chat?.id || senderId;
  const msgId = callbackQuery.message?.message_id;

  await clearUserState(env, senderId);
  await answerCallbackQuery(env, callbackQuery.id, 'Transfer cancelled.');

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  await editOrSend(
    env,
    chatId,
    msgId,
    `❌ <b>Balance Transfer Cancelled</b>\n${DIVIDER}\nYour balance was not modified.`,
    {
      reply_markup: {
        inline_keyboard: [[{ text: '💰 Back to My Balance', callback_data: 'usr:balance' }]],
      },
    }
  );
}

/**
 * 🎧 Support
 */
export async function handleSupportView(env, tgUser, chatId) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const settings = await getSettings(env);
  const support = settings.supportUsername || '@Pritam_power';

  const text =
    `${buildHeader('🎧', 'CUSTOMER SUPPORT')}\n` +
    `Need help with referrals, daily bonus, or a voucher withdrawal?\n\n` +
    `👨‍💻 <b>Official Support:</b> ${escapeHtml(support)}\n` +
    `🆔 <b>Your Telegram ID:</b> <code>${escapeHtml(access.user.id)}</code>\n\n` +
    `💡 <i>Tip: Include your Telegram ID or Withdrawal Request ID when messaging support for faster help.</i>`;

  await sendMessage(env, chatId, text, {
    reply_markup: supportInlineKeyboard(support),
  });
}

/**
 * 📢 Update Channel
 */
export async function handleUpdateChannelView(env, tgUser, chatId) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const settings = await getSettings(env);
  const channelUrl = settings.updateChannelUrl || 'https://t.me/pnarewards';

  const text =
    `${buildHeader('📢', 'OFFICIAL UPDATE CHANNEL')}\n` +
    `Stay updated with <b>${BOT_BRAND}</b> stock restocks, bonus events, and payout proofs!\n\n` +
    `🔗 <b>Channel Link:</b> ${escapeHtml(channelUrl)}\n\n` +
    `👇 Tap the button below to open our official channel:`;

  await sendMessage(env, chatId, text, {
    reply_markup: updateChannelInlineKeyboard(channelUrl),
  });
}

// ============================================================================
// 🎁 CLAIM GIFT WORKFLOW (PNAFIRST20 — ₹3 Reward, First 20 Unique Users)
// ============================================================================

export async function handleClaimGiftStart(env, tgUser, chatId) {
  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) return;

  const user = access.user;
  const status = await getPromoGiftCampaignStatus(env, 'PNAFIRST20', user.id);

  await setUserState(env, user.id, {
    type: 'user_claim_gift_code',
  });

  const statusLine = status.limitReached
    ? `🔴 <b>Campaign Status:</b> <b>Gift limit reached.</b> (0 / ${status.maxClaims} remaining)\n`
    : `🟢 <b>Remaining Gift Claims:</b> <b>${status.remainingClaims} / ${status.maxClaims}</b>\n`;

  const userClaimLine = status.userClaimed
    ? `✅ <b>Your Status:</b> Already claimed <code>PNAFIRST20</code> (+${formatINR(status.rewardPaise)})\n`
    : `🎁 <b>Your Status:</b> Not claimed yet\n`;

  const text =
    `${buildHeader('🎁', 'CLAIM GIFT CODE')}\n` +
    `🏦 <b>Your Available Balance:</b> <b>${formatINR(user.balancePaise)}</b>\n` +
    `💰 <b>Gift Reward:</b> <b>${formatINR(status.rewardPaise || 300)}</b>\n` +
    statusLine +
    userClaimLine +
    `${DIVIDER}\n` +
    `👇 Enter your gift code below (e.g. <code>PNAFIRST20</code>):\n` +
    `<i>Tap ❌ Cancel anytime to return to the Main Menu.</i>`;

  await sendMessage(env, chatId, text, {
    reply_markup: cancelInputKeyboard(false),
  });
}

export async function handleClaimGiftCodeInput(env, message) {
  const tgUser = message.from;
  const userId = String(tgUser.id);
  const chatId = message.chat.id;

  const access = await ensureUserAccess(env, tgUser, chatId);
  if (!access.allowed) {
    await clearUserState(env, userId);
    return;
  }

  const rawCode = String(message.text || '').trim();
  const res = await executeClaimPromoGiftTransaction(env, {
    userId,
    code: rawCode,
  });

  if (res.ok) {
    await clearUserState(env, userId);
    const text =
      `${buildHeader('🎉', 'GIFT CLAIMED SUCCESSFULLY')}\n` +
      `🎁 <b>Gift Code:</b> <code>${escapeHtml(res.code)}</code>\n` +
      `💰 <b>Reward Credited:</b> <b>+${formatINR(res.rewardPaise)}</b>\n` +
      `🏦 <b>Your New Balance:</b> <b>${formatINR(res.user.balancePaise)}</b>\n` +
      `🎟️ <b>Remaining Gift Claims:</b> <b>${res.remainingClaims} / ${res.maxClaims}</b>\n` +
      `🆔 <b>Claim ID:</b> <code>${escapeHtml(res.claimId)}</code>`;

    await sendMessage(env, chatId, text, {
      reply_markup: mainMenuKeyboard(access.isAdminUser),
    });
    return;
  }

  if (res.limitReached) {
    await clearUserState(env, userId);
    const text =
      `${buildHeader('🔴', 'GIFT LIMIT REACHED')}\n` +
      `❌ <b>Gift limit reached.</b>\n` +
      `${DIVIDER}\n` +
      `🎟️ <b>Remaining Gift Claims:</b> <b>0 / ${res.maxClaims || 20}</b>\n` +
      `All ${res.maxClaims || 20} available claims for <code>${escapeHtml(res.code || 'PNAFIRST20')}</code> have been used.`;

    await sendMessage(env, chatId, text, {
      reply_markup: mainMenuKeyboard(access.isAdminUser),
    });
    return;
  }

  if (res.alreadyClaimed) {
    await clearUserState(env, userId);
    const text =
      `${buildHeader('⚠️', 'GIFT ALREADY CLAIMED')}\n` +
      `${escapeHtml(res.error)}\n` +
      `${DIVIDER}\n` +
      `🎟️ <b>Remaining Gift Claims:</b> <b>${res.remainingClaims} / ${res.maxClaims}</b>`;

    await sendMessage(env, chatId, text, {
      reply_markup: mainMenuKeyboard(access.isAdminUser),
    });
    return;
  }

  // Invalid code attempt (does not increment claimed count; keeps state active so user can retry or cancel)
  await sendMessage(
    env,
    chatId,
    `${escapeHtml(res.error || '❌ Invalid gift code.')}\n\nPlease enter a valid gift code (e.g. <code>PNAFIRST20</code>) or tap <b>❌ Cancel</b>.`,
    {
      reply_markup: cancelInputKeyboard(false),
    }
  );
}


