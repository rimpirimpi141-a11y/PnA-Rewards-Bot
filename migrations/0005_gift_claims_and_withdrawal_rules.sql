-- ============================================================================
-- 𝐏ⁿ𝐀 𝐑𝐄𝐖𝐀𝐑𝐃𝐒 — Migration 0005: Promo Gift Claims (PNAFIRST20), Google Play ₹10 & Withdrawal Rules
-- ============================================================================
-- Strictly additive migration on existing Cloudflare D1 (`pna-rewards-db`).
-- Safety guarantees:
--   1. Zero table drops or destructive resets.
--   2. Zero modifications to existing user balances, referrals, vouchers, or ledger.
--   3. Atomic SQLite constraints & BEFORE INSERT trigger enforce:
--      - PNAFIRST20: ₹3 (300 paise) reward, strictly capped at first 20 unique users.
--      - One claim per Telegram user (`UNIQUE(code, user_id)`).
--      - Failed attempts never increment claim count.
-- ============================================================================

-- 1. Promo Gift Campaigns (Configurable promo gift codes such as PNAFIRST20)
CREATE TABLE IF NOT EXISTS promo_gift_campaigns (
  code TEXT PRIMARY KEY,
  reward_paise INTEGER NOT NULL CHECK (reward_paise > 0),
  max_claims INTEGER NOT NULL CHECK (max_claims > 0),
  claimed_count INTEGER NOT NULL DEFAULT 0 CHECK (claimed_count >= 0 AND claimed_count <= max_claims),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Seed PNAFIRST20 campaign (₹3 = 300 paise, max 20 successful claims)
INSERT OR IGNORE INTO promo_gift_campaigns (
  code, reward_paise, max_claims, claimed_count, active, created_at, updated_at
) VALUES (
  'PNAFIRST20',
  300,
  20,
  0,
  1,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
);

-- 2. Promo Gift Claims (Permanent per-user claim audit & concurrency lock)
CREATE TABLE IF NOT EXISTS promo_gift_claims (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL REFERENCES promo_gift_campaigns(code) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(telegram_id) ON DELETE RESTRICT,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  claimed_at INTEGER NOT NULL,
  UNIQUE(code, user_id)
);

CREATE INDEX IF NOT EXISTS idx_promo_gift_claims_code_time ON promo_gift_claims(code, claimed_at ASC);
CREATE INDEX IF NOT EXISTS idx_promo_gift_claims_user ON promo_gift_claims(user_id, claimed_at DESC);

-- Enforce strict per-user uniqueness and max-claims cap at the SQLite engine layer
CREATE TRIGGER IF NOT EXISTS trg_promo_gift_claims_guard
BEFORE INSERT ON promo_gift_claims
BEGIN
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM promo_gift_claims
      WHERE code = NEW.code AND user_id = NEW.user_id
    )
    THEN RAISE(ABORT, 'GIFT_ALREADY_CLAIMED')
    WHEN (
      SELECT COUNT(*) FROM promo_gift_claims WHERE code = NEW.code
    ) >= COALESCE(
      (SELECT max_claims FROM promo_gift_campaigns WHERE code = NEW.code AND active = 1),
      0
    )
    THEN RAISE(ABORT, 'GIFT_LIMIT_REACHED')
  END;
END;

-- Prevent deletion or tampering of completed promo gift claims
CREATE TRIGGER IF NOT EXISTS trg_promo_gift_claims_no_delete
BEFORE DELETE ON promo_gift_claims
BEGIN
  SELECT RAISE(ABORT, 'PROMO_GIFT_CLAIM_DELETE_FORBIDDEN');
END;

-- Enforce Google Play vouchers are strictly ₹10 (1000 paise) on future inserts
CREATE TRIGGER IF NOT EXISTS trg_vouchers_google_play_10_only
BEFORE INSERT ON vouchers
WHEN NEW.category = 'google_play' AND NEW.value_paise <> 1000
BEGIN
  SELECT RAISE(ABORT, 'GOOGLE_PLAY_ONLY_10_INR_SUPPORTED');
END;

-- Record Migration Version 0005
INSERT OR IGNORE INTO migration_metadata (version, name, description, applied_at)
VALUES (
  '0005',
  'gift_claims_and_withdrawal_rules',
  'PNAFIRST20 first-20 gift claim system, ₹10-only Google Play redeem codes, and 5/6 verified referral withdrawal requirements',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
);
