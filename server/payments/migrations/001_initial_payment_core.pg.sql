-- Frozen Contract A: Canonical PostgreSQL DDL for Production Payment Core
-- Ready for PostgreSQL 15/16/17 deployment with pgcrypto / gen_random_uuid()

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Merchants & Scoped API Keys
CREATE TABLE IF NOT EXISTS merchants (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name               TEXT NOT NULL,
  operating_mode     TEXT NOT NULL CHECK (operating_mode IN ('gateway_only', 'aggregator_submerchant')),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending_kyb', 'active', 'suspended')),
  webhook_url        TEXT,
  webhook_secret_enc TEXT,
  default_currency   CHAR(3) NOT NULL DEFAULT 'INR',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  key_prefix         TEXT NOT NULL,
  key_hash           TEXT NOT NULL UNIQUE,
  scopes             TEXT[] NOT NULL,
  environment        TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Opaque Vault Tokens (Zero PAN/CVV Stored)
CREATE TABLE IF NOT EXISTS payment_method_tokens (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  vault_token        TEXT NOT NULL UNIQUE,
  vault_provider     TEXT NOT NULL,
  method_type        TEXT NOT NULL CHECK (method_type IN ('card', 'upi', 'netbanking', 'wallet')),
  card_brand         TEXT,
  card_last4         CHAR(4),
  card_bin           CHAR(6),
  exp_month          SMALLINT CHECK (exp_month BETWEEN 1 AND 12),
  exp_year           SMALLINT,
  fingerprint        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Atomic Idempotency Lock Table
CREATE TABLE IF NOT EXISTS idempotency_keys (
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  idempotency_key    TEXT NOT NULL,
  request_path       TEXT NOT NULL,
  request_hash       CHAR(64) NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
  response_status    SMALLINT,
  response_body      JSONB,
  locked_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at         TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  PRIMARY KEY (merchant_id, idempotency_key)
);

-- 4. Payment Intents, Charge Attempts, Refunds & Immutable State Events
CREATE TABLE IF NOT EXISTS payment_intents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  customer_ref       TEXT,
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  captured_minor     BIGINT NOT NULL DEFAULT 0 CHECK (captured_minor >= 0 AND captured_minor <= amount_minor),
  refunded_minor     BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= captured_minor),
  currency           CHAR(3) NOT NULL,
  capture_method     TEXT NOT NULL DEFAULT 'automatic' CHECK (capture_method IN ('automatic', 'manual')),
  status             TEXT NOT NULL CHECK (status IN (
                       'created', 'requires_payment_method', 'requires_action',
                       'processing', 'pending_reconciliation', 'authorized',
                       'captured', 'settled', 'partially_refunded',
                       'refunded', 'failed', 'canceled'
                     )),
  payment_token_id   UUID REFERENCES payment_method_tokens(id),
  metadata           JSONB NOT NULL DEFAULT '{}'::jsonb,
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS charge_attempts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id  UUID NOT NULL REFERENCES payment_intents(id),
  attempt_number     INTEGER NOT NULL,
  acquirer_name      TEXT NOT NULL,
  acquirer_tx_id     TEXT,
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  currency           CHAR(3) NOT NULL,
  status             TEXT NOT NULL CHECK (status IN (
                       'initiated', 'requires_3ds_challenge', 'pending_reconciliation',
                       'authorized', 'captured', 'soft_declined', 'hard_declined', 'timeout'
                     )),
  decline_code       TEXT,
  raw_acquirer_code  TEXT,
  three_ds_status    TEXT,
  three_ds_acs_url   TEXT,
  risk_score         SMALLINT CHECK (risk_score BETWEEN 0 AND 100),
  latency_ms         INTEGER,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payment_intent_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS refunds (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id  UUID NOT NULL REFERENCES payment_intents(id),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  currency           CHAR(3) NOT NULL,
  reason             TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  acquirer_refund_id TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_state_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id  UUID NOT NULL REFERENCES payment_intents(id),
  from_status        TEXT,
  to_status          TEXT NOT NULL,
  actor              TEXT NOT NULL,
  reason             TEXT,
  trace_id           TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Append-Only Zero-Sum Double-Entry Ledger
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID REFERENCES merchants(id),
  account_code       TEXT NOT NULL UNIQUE,
  account_type       TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  currency           CHAR(3) NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_type     TEXT NOT NULL CHECK (reference_type IN (
                       'authorization', 'capture', 'fee', 'refund',
                       'reserve_hold', 'reserve_release', 'payout', 'chargeback', 'reversal'
                     )),
  reference_id       UUID NOT NULL,
  description        TEXT NOT NULL,
  posted_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_transaction_id UUID NOT NULL REFERENCES ledger_transactions(id),
  ledger_account_id     UUID NOT NULL REFERENCES ledger_accounts(id),
  direction             TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_minor          BIGINT NOT NULL CHECK (amount_minor > 0),
  currency              CHAR(3) NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Ledger rows are immutable; post a reversing journal entry instead.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_no_mutate_ledger_entries ON ledger_entries;
CREATE TRIGGER trg_no_mutate_ledger_entries
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

DROP TRIGGER IF EXISTS trg_no_mutate_ledger_transactions ON ledger_transactions;
CREATE TRIGGER trg_no_mutate_ledger_transactions
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE OR REPLACE FUNCTION verify_ledger_zero_sum() RETURNS TRIGGER AS $$
DECLARE
  net_balance BIGINT;
  currency_count INTEGER;
BEGIN
  SELECT
    COUNT(DISTINCT currency),
    COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE -amount_minor END), 0)
  INTO currency_count, net_balance
  FROM ledger_entries
  WHERE ledger_transaction_id = NEW.ledger_transaction_id;

  IF currency_count > 1 THEN
    RAISE EXCEPTION 'Ledger transaction % mixes currencies', NEW.ledger_transaction_id;
  END IF;
  IF net_balance <> 0 THEN
    RAISE EXCEPTION 'Ledger transaction % is unbalanced (net = %)', NEW.ledger_transaction_id, net_balance;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_verify_ledger_zero_sum ON ledger_entries;
CREATE CONSTRAINT TRIGGER trg_verify_ledger_zero_sum
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION verify_ledger_zero_sum();

-- 6. Transactional Outbox & Three-Way Reconciliation
CREATE TABLE IF NOT EXISTS outbox_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  event_type         TEXT NOT NULL,
  aggregate_id       UUID NOT NULL,
  payload            JSONB NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter')),
  attempt_count      INTEGER NOT NULL DEFAULT 0,
  next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_outbox_dispatch ON outbox_events (status, next_attempt_at) WHERE status IN ('pending', 'processing');

CREATE TABLE IF NOT EXISTS inbound_webhook_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  acquirer_name      TEXT NOT NULL,
  external_event_id  TEXT NOT NULL,
  payload_hash       CHAR(64) NOT NULL,
  processed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (acquirer_name, external_event_id)
);

CREATE TABLE IF NOT EXISTS risk_velocity_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        UUID NOT NULL REFERENCES merchants(id),
  fingerprint        TEXT,
  ip_address         TEXT,
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date           DATE NOT NULL,
  acquirer_name      TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('running', 'matched', 'discrepancies_found', 'failed')),
  matched_count      INTEGER NOT NULL DEFAULT 0,
  discrepancy_count  INTEGER NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reconciliation_discrepancies (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reconciliation_run_id UUID NOT NULL REFERENCES reconciliation_runs(id),
  payment_intent_id     UUID REFERENCES payment_intents(id),
  acquirer_tx_id        TEXT,
  discrepancy_type      TEXT NOT NULL CHECK (discrepancy_type IN (
                          'missing_in_ledger', 'missing_in_acquirer',
                          'amount_mismatch', 'fee_drift', 'status_mismatch'
                        )),
  expected_minor        BIGINT,
  actual_minor          BIGINT,
  currency              CHAR(3),
  resolved_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
