// ============================================================================
// 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — Global Configuration, Constants & Formatting Utilities
// ============================================================================

export const BOT_BRAND = '𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒';
export const DEFAULT_OWNER_ID = '8838351233';
export const DEFAULT_SUPPORT_USERNAME = '@Pritam_power';
export const DEFAULT_UPDATE_CHANNEL_URL = 'https://t.me/pnarewards';
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';
export const DEFAULT_WEBHOOK_PATH = '/webhook';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const ACTIVE_WINDOW_MS = 7 * DAY_MS;

export const VOUCHER_CATEGORIES = {
  amazon: {
    key: 'amazon',
    name: 'Amazon Gift Vouchers',
    shortName: 'Amazon',
    emoji: '🛒',
  },
  google_play: {
    key: 'google_play',
    name: 'Google Play Redeem Codes',
    shortName: 'Google Play',
    emoji: '🎮',
  },
  other: {
    key: 'other',
    name: 'Other Redeem Codes',
    shortName: 'Other Codes',
    emoji: '🎟️',
  },
};

export const VOUCHER_CATEGORY_LIST = Object.values(VOUCHER_CATEGORIES);

export const MAX_MANUAL_BALANCE_ADJUSTMENT_PAISE = 10000000; // ₹1,00,000.00 safety cap per adjustment

export const DEFAULT_ADMIN_PERMISSIONS = {
  manageVouchers: true,
  approveWithdrawals: true,
  manageForceChannels: true,
  manageSettings: true,
  manageBalances: true,
  viewUsers: true,
  viewStats: true,
  broadcast: true,
  manageLowStock: true,
  manageMaintenance: true,
  viewLogs: true,
  manageDeviceVerify: true,
  manageSecretary: false, // Owner-only configuration
  manageAdmins: false, // Strictly Owner-only
};

export const OWNER_PERMISSIONS = {
  manageVouchers: true,
  approveWithdrawals: true,
  manageForceChannels: true,
  manageSettings: true,
  manageBalances: true,
  viewUsers: true,
  viewStats: true,
  broadcast: true,
  manageLowStock: true,
  manageMaintenance: true,
  viewLogs: true,
  manageDeviceVerify: true,
  manageSecretary: true,
  manageAdmins: true,
};

export const DEFAULT_SETTINGS = {
  referralRewardPaise: 300, // ₹3.00
  dailyBonusPaise: 25, // ₹0.25 (below ₹1 by default)
  minWithdrawalPaise: 1000, // ₹10.00 (configurable by admin)
  defaultVoucherValuePaise: 1000, // ₹10.00
  initialStockTargetCount: 50,
  maintenanceMode: false,
  maintenanceMessage:
    '🔧 <b>Scheduled Maintenance</b>\n\n𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 is currently undergoing maintenance to improve your experience.\n\n✅ Your balance, referrals, and vouchers remain 100% safe.\n⏳ Please check back shortly!',
  supportUsername: DEFAULT_SUPPORT_USERNAME,
  updateChannelUrl: DEFAULT_UPDATE_CHANNEL_URL,
  currentVerificationGeneration: 2,
  withdrawalCooldownMinutes: 1440, // 24 hours default
  balanceTransfersEnabled: true,
  transferFeePercent: 0,
  referralAlertsEnabled: true,
  referralAlertThreshold: 10,
  referralAlertEarningsPaise: 3000,
  referralAlertWindowHours: 24,
  lowStockThresholds: {
    amazon: 5,
    google_play: 5,
    other: 5,
  },
  lowStockAlertSent: {
    amazon: false,
    google_play: false,
    other: false,
  },
  updatedAt: null,
};

export const WITHDRAWAL_COOLDOWN_PRESETS = [
  { minutes: 30, label: '30 Minutes' },
  { minutes: 60, label: '1 Hour' },
  { minutes: 180, label: '3 Hours' },
  { minutes: 360, label: '6 Hours' },
  { minutes: 720, label: '12 Hours' },
  { minutes: 1440, label: '24 Hours' },
  { minutes: 0, label: 'Disable Cooldown' },
];

export function formatWithdrawalCooldownLabel(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return 'Disabled (No Cooldown)';
  const found = WITHDRAWAL_COOLDOWN_PRESETS.find((p) => p.minutes === m);
  if (found) return found.label;
  if (m % 60 === 0) {
    const hrs = m / 60;
    return `${hrs} Hour${hrs === 1 ? '' : 's'}`;
  }
  return `${m} Minute${m === 1 ? '' : 's'}`;
}

export const GOOGLE_PLAY_FIXED_VALUE_PAISE = 1000; // ₹10.00 only
export const FIRST_WITHDRAWAL_MIN_VERIFIED_REFERRALS = 5;
export const SECOND_WITHDRAWAL_MIN_VERIFIED_REFERRALS = 6; // 5 existing + 1 additional (NOT 11)

export const PROMO_GIFT_CODES = {
  PNAFIRST20: {
    code: 'PNAFIRST20',
    rewardPaise: 300, // ₹3.00
    maxClaims: 20, // First 20 unique users only
    title: 'First 20 Users Gift (₹3)',
  },
};

export const BUTTON_STYLES = {
  SUCCESS: 'success', // GREEN
  PRIMARY: 'primary', // BLUE
  DANGER: 'danger', // RED
};

export const MENU_BUTTONS = {
  BALANCE: '💰 My Balance',
  REFER: '👥 Refer & Earn',
  WITHDRAW: '💸 Withdraw',
  DAILY_BONUS: '🎁 Daily Bonus',
  CLAIM_GIFT: '🎁 Claim Gift',
  TRANSFER: '🔁 Transfer Balance',
  PROFILE: '👤 My Profile',
  UPDATE_CHANNEL: '📢 Update Channel',
  SUPPORT: '🎧 Support',
  ADMIN_PANEL: '👑 Admin Panel',
  MAIN_MENU: '🏠 Main Menu',
  CANCEL: '❌ Cancel',
};

export const ADMIN_BUTTONS = {
  ADD_VOUCHER: '➕ Add Voucher',
  PENDING_REQUESTS: '📋 Pending Requests',
  MANAGE_BALANCE: '💰 Manage User Balance',
  DEVICE_VERIFY: '🛡️ Device Verification',
  SECRETARY_MODE: '📡 Secretary Mode',
  FORCE_CHANNELS: '📢 Force Channels',
  SETTINGS: '⚙️ Settings',
  USERS_LIST: '👥 Users List',
  ADD_ADMIN: '👑 Add Admin',
  STATISTICS: '📊 Statistics',
  BROADCAST: '📣 Broadcast',
  VOUCHER_STOCK: '📦 Voucher Stock',
  VOUCHER_HISTORY: '📝 Voucher History',
  LOW_STOCK: '🚨 Low Stock',
  MAINTENANCE: '🔧 Maintenance',
  ACTIVITY_LOGS: '📜 Activity Logs',
};

export const ACTIVITY_ACTIONS = {
  VOUCHER_ADDED: 'VOUCHER_ADDED',
  VOUCHER_DISABLED: 'VOUCHER_DISABLED',
  WITHDRAWAL_APPROVED: 'WITHDRAWAL_APPROVED',
  WITHDRAWAL_REJECTED: 'WITHDRAWAL_REJECTED',
  WITHDRAWAL_COOLDOWN_CHANGED: 'WITHDRAWAL_COOLDOWN_CHANGED',
  BALANCE_ADDED: 'BALANCE_ADDED',
  BALANCE_DEDUCTED: 'BALANCE_DEDUCTED',
  BALANCE_TRANSFERRED: 'BALANCE_TRANSFERRED',
  PROMO_GIFT_CLAIMED: 'PROMO_GIFT_CLAIMED',
  SECRETARY_CONFIG_CHANGED: 'SECRETARY_CONFIG_CHANGED',
  FORCE_CHANNEL_ADDED: 'FORCE_CHANNEL_ADDED',
  FORCE_CHANNEL_REMOVED: 'FORCE_CHANNEL_REMOVED',
  ADMIN_ADDED: 'ADMIN_ADDED',
  ADMIN_REMOVED: 'ADMIN_REMOVED',
  MIN_WITHDRAWAL_CHANGED: 'MIN_WITHDRAWAL_CHANGED',
  REFERRAL_REWARD_CHANGED: 'REFERRAL_REWARD_CHANGED',
  DAILY_BONUS_CHANGED: 'DAILY_BONUS_CHANGED',
  VOUCHER_VALUE_CHANGED: 'VOUCHER_VALUE_CHANGED',
  LOW_STOCK_THRESHOLD_CHANGED: 'LOW_STOCK_THRESHOLD_CHANGED',
  MAINTENANCE_ENABLED: 'MAINTENANCE_ENABLED',
  MAINTENANCE_DISABLED: 'MAINTENANCE_DISABLED',
  BROADCAST_SENT: 'BROADCAST_SENT',
  USER_STATUS_CHANGED: 'USER_STATUS_CHANGED',
  TASK_CREATED: 'TASK_CREATED',
  TASK_REVIEWED: 'TASK_REVIEWED',
  REFERRAL_REVIEW_APPROVED: 'REFERRAL_REVIEW_APPROVED',
  REFERRAL_REVIEW_REJECTED: 'REFERRAL_REVIEW_REJECTED',
};

export const DEVICE_VERIFICATION_STATUS = {
  UNVERIFIED: 'unverified',
  VERIFIED: 'verified',
  PENDING_REVIEW: 'pending_review',
  REJECTED: 'rejected',
  GRANDFATHERED: 'grandfathered',
};

export const DEVICE_RISK_THRESHOLDS = {
  PENDING_REVIEW: 50,
  REJECTED: 85,
  INIT_DATA_MAX_AGE_SECONDS: 300,
  CHALLENGE_TTL_MS: 5 * 60 * 1000,
  BRIDGE_MAX_SKEW_MS: 60 * 1000,
  TOKEN_TTL_SECONDS: 15 * 60,
};

export function getOwnerId(env) {
  const configured = env?.OWNER_ID ? String(env.OWNER_ID).trim() : '';
  return configured || DEFAULT_OWNER_ID;
}

export function getTimezone(env) {
  return env?.TIMEZONE ? String(env.TIMEZONE).trim() : DEFAULT_TIMEZONE;
}

export function getWebhookPath(env) {
  const raw = env?.WEBHOOK_PATH ? String(env.WEBHOOK_PATH).trim() : DEFAULT_WEBHOOK_PATH;
  return raw.startsWith('/') ? raw : `/${raw}`;
}

export function getConfiguredLogChannelId(env) {
  return env?.PNA_LOG_CHANNEL_ID ? String(env.PNA_LOG_CHANNEL_ID).trim() : '';
}

export function getMiniAppUrl(env) {
  const raw = env?.MINIAPP_URL ? String(env.MINIAPP_URL).trim() : '';
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getMiniAppAllowedOrigins(env) {
  const raw = env?.MINIAPP_ALLOWED_ORIGINS ? String(env.MINIAPP_ALLOWED_ORIGINS) : '';
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const primary = getMiniAppUrl(env);
  if (primary) {
    try {
      const origin = new URL(primary).origin;
      if (!list.includes(origin)) list.push(origin);
    } catch {
      // ignore invalid URL
    }
  }
  return list;
}

export function isDeviceVerificationEnabled(env) {
  const raw = env?.DEVICE_VERIFICATION_ENABLED;
  if (raw === undefined || raw === null || raw === '') return true;
  const norm = String(raw).trim().toLowerCase();
  return norm !== 'false' && norm !== '0' && norm !== 'off';
}

/**
 * Parse a strict INR rupees input string (up to 2 decimal places, strictly positive)
 * into exact integer paise. Rejects scientific notation, negative, zero, or invalid text.
 */
export function parseStrictPositiveINR(rawInput) {
  const cleaned = String(rawInput ?? '').trim().replace(/^₹\s*/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [rupeesStr, paiseStr = ''] = cleaned.split('.');
  if (rupeesStr.length > 9) return null;
  const rupees = Number(rupeesStr);
  const paise = Number(paiseStr.padEnd(2, '0'));
  const total = rupees * 100 + paise;
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  return total;
}

/**
 * Convert INR decimal amount (e.g. 0.25, 3, 10) safely into integer paise.
 */
export function inrToPaise(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

/**
 * Format integer paise into a clean INR string (e.g., ₹3.00 or ₹0.25).
 */
export function formatINR(paise) {
  const safe = Number.isFinite(Number(paise)) ? Math.round(Number(paise)) : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${sign}₹${rupees}.${String(rem).padStart(2, '0')}`;
}

/**
 * Escape HTML special characters for Telegram HTML parse_mode.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Format timestamp (ms or ISO) in Asia/Kolkata timezone.
 */
export function formatIST(timestamp, env) {
  if (!timestamp) return 'N/A';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'N/A';
  const tz = getTimezone(env);
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: tz,
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }).format(date) + ' IST'
    );
  } catch {
    return date.toISOString();
  }
}

/**
 * Format IST calendar date string (YYYY-MM-DD) for daily logs.
 */
export function getISTDateKey(timestamp = Date.now(), env) {
  const tz = getTimezone(env);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(timestamp));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day}`;
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10);
  }
}

/**
 * Format milliseconds remaining as "12h 34m 56s".
 */
export function formatCountdown(ms) {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Format a user's display name safely.
 */
export function formatUserName(user) {
  if (!user) return 'Unknown User';
  const full = [user.firstName || user.first_name || '', user.lastName || user.last_name || '']
    .join(' ')
    .trim();
  return full || 'Telegram User';
}

export function formatUsernameTag(username) {
  if (!username) return 'No username';
  const clean = String(username).replace(/^@/, '').trim();
  return clean ? `@${clean}` : 'No username';
}

export function isValidTelegramUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      (parsed.hostname === 't.me' ||
        parsed.hostname === 'telegram.me' ||
        parsed.hostname === 'telegram.dog')
    );
  } catch {
    return false;
  }
}

export function generateId(prefix) {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
  return `${prefix}-${rand}`;
}

export function normalizeVoucherCode(code) {
  return String(code || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

export function getCategoryMeta(categoryKey) {
  return VOUCHER_CATEGORIES[categoryKey] || null;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
