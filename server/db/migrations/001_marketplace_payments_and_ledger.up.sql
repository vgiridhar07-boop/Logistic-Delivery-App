-- Migration 001 (UP): Marketplace Payments, Integer-Paise Commission Ledger & Easy Split Readiness
-- Purely additive and idempotent for existing data preservation.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Marketplace Payments table (1:1 or 1:N payment attempts per internal order, Demo & Live isolated)
CREATE TABLE IF NOT EXISTS marketplace_payments (
  id TEXT PRIMARY KEY,
  internal_order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  driver_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  gateway_provider TEXT NOT NULL CHECK(gateway_provider IN ('demo', 'cashfree')),
  gateway_order_id TEXT UNIQUE NOT NULL,
  payment_session_id TEXT,
  gateway_payment_id TEXT,
  gross_amount_paise INTEGER NOT NULL CHECK(gross_amount_paise > 0),
  commission_bps INTEGER NOT NULL CHECK(commission_bps >= 0 AND commission_bps <= 10000),
  commission_paise INTEGER NOT NULL CHECK(commission_paise >= 0),
  driver_share_paise INTEGER NOT NULL CHECK(driver_share_paise >= 0 AND commission_paise + driver_share_paise = gross_amount_paise),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK(length(currency) = 3),
  vendor_id TEXT,
  easy_split_payload_json TEXT,
  payment_status TEXT NOT NULL CHECK(payment_status IN ('UNPAID', 'INITIATED', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED')) DEFAULT 'INITIATED',
  settlement_status TEXT NOT NULL CHECK(settlement_status IN ('PENDING', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSED')) DEFAULT 'PENDING',
  refund_status TEXT NOT NULL CHECK(refund_status IN ('NONE', 'REFUND_PENDING', 'REFUNDED', 'FAILED')) DEFAULT 'NONE',
  refund_id TEXT,
  refund_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK(refund_amount_paise >= 0),
  failure_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 1 CHECK(is_demo IN (0, 1)),
  environment TEXT NOT NULL CHECK(environment IN ('DEMO', 'LIVE')) DEFAULT 'DEMO',
  idempotency_key TEXT UNIQUE NOT NULL,
  initiated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at DATETIME,
  settled_at DATETIME,
  refunded_at DATETIME,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_mp_order ON marketplace_payments(internal_order_id);
CREATE INDEX IF NOT EXISTS idx_mp_customer ON marketplace_payments(customer_id);
CREATE INDEX IF NOT EXISTS idx_mp_driver ON marketplace_payments(driver_id);
CREATE INDEX IF NOT EXISTS idx_mp_status ON marketplace_payments(payment_status, settlement_status);
CREATE INDEX IF NOT EXISTS idx_mp_env ON marketplace_payments(is_demo, environment);
CREATE INDEX IF NOT EXISTS idx_mp_gateway_order ON marketplace_payments(gateway_order_id);

-- Immutable Audit Trail & Webhook Replay Deduplication
CREATE TABLE IF NOT EXISTS marketplace_payment_events (
  id TEXT PRIMARY KEY,
  payment_id TEXT REFERENCES marketplace_payments(id) ON DELETE CASCADE,
  internal_order_id TEXT REFERENCES orders(id) ON DELETE CASCADE,
  event_key TEXT UNIQUE NOT NULL,
  event_type TEXT NOT NULL,
  from_payment_status TEXT,
  to_payment_status TEXT,
  from_settlement_status TEXT,
  to_settlement_status TEXT,
  actor TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 1 CHECK(is_demo IN (0, 1)),
  payload_json TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_mp_events_payment ON marketplace_payment_events(payment_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mp_events_order ON marketplace_payment_events(internal_order_id);

-- Driver Payout & Commission Ledger (Integer Paise, Append-Only History)
CREATE TABLE IF NOT EXISTS driver_payout_ledger (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  internal_order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  marketplace_payment_id TEXT NOT NULL REFERENCES marketplace_payments(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL CHECK(entry_type IN ('EARNING_CREDIT', 'SETTLEMENT_PROCESSING', 'SETTLEMENT_COMPLETED', 'SETTLEMENT_FAILED', 'REVERSAL_DEBIT')),
  gross_amount_paise INTEGER NOT NULL CHECK(gross_amount_paise >= 0),
  commission_paise INTEGER NOT NULL CHECK(commission_paise >= 0),
  driver_share_paise INTEGER NOT NULL CHECK(driver_share_paise >= 0),
  settlement_status TEXT NOT NULL CHECK(settlement_status IN ('PENDING', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSED')),
  settlement_ref TEXT,
  vendor_id TEXT,
  failure_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 1 CHECK(is_demo IN (0, 1)),
  environment TEXT NOT NULL CHECK(environment IN ('DEMO', 'LIVE')) DEFAULT 'DEMO',
  idempotency_key TEXT UNIQUE NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_dpl_driver ON driver_payout_ledger(driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dpl_order ON driver_payout_ledger(internal_order_id);
CREATE INDEX IF NOT EXISTS idx_dpl_payment ON driver_payout_ledger(marketplace_payment_id);
CREATE INDEX IF NOT EXISTS idx_dpl_env ON driver_payout_ledger(is_demo, environment);
