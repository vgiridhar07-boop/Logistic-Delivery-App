-- Adapted SQLite DDL for Local Runtime (Mirroring Frozen Contract A with strict INTEGER minor-unit enforcement & DB triggers)

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

-- 1. Merchants & Scoped API Keys
CREATE TABLE IF NOT EXISTS merchants (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  operating_mode     TEXT NOT NULL CHECK (operating_mode IN ('gateway_only', 'aggregator_submerchant')),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending_kyb', 'active', 'suspended')),
  webhook_url        TEXT,
  webhook_secret_enc TEXT,
  default_currency   TEXT NOT NULL DEFAULT 'INR' CHECK (length(default_currency) = 3),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS api_keys (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  key_prefix         TEXT NOT NULL,
  key_hash           TEXT NOT NULL UNIQUE,
  scopes             TEXT NOT NULL, -- JSON string array
  environment        TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  revoked_at         TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix);

-- 2. Opaque Vault Tokens (Zero PAN/CVV Stored)
CREATE TABLE IF NOT EXISTS payment_method_tokens (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  vault_token        TEXT NOT NULL UNIQUE,
  vault_provider     TEXT NOT NULL,
  method_type        TEXT NOT NULL CHECK (method_type IN ('card', 'upi', 'netbanking', 'wallet')),
  card_brand         TEXT,
  card_last4         TEXT CHECK (card_last4 IS NULL OR length(card_last4) = 4),
  card_bin           TEXT CHECK (card_bin IS NULL OR length(card_bin) = 6),
  exp_month          INTEGER CHECK (exp_month IS NULL OR (typeof(exp_month) = 'integer' AND exp_month BETWEEN 1 AND 12)),
  exp_year           INTEGER CHECK (exp_year IS NULL OR typeof(exp_year) = 'integer'),
  fingerprint        TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tokens_merchant ON payment_method_tokens(merchant_id, vault_token);

-- 3. Atomic Idempotency Lock Table
CREATE TABLE IF NOT EXISTS idempotency_keys (
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  idempotency_key    TEXT NOT NULL,
  request_path       TEXT NOT NULL,
  request_hash       TEXT NOT NULL CHECK (length(request_hash) = 64),
  status             TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
  response_status    INTEGER,
  response_body      TEXT, -- JSON string
  locked_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at         TEXT NOT NULL,
  PRIMARY KEY (merchant_id, idempotency_key)
);

-- 4. Payment Intents, Charge Attempts, Refunds & Immutable State Events
CREATE TABLE IF NOT EXISTS payment_intents (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  customer_ref       TEXT,
  amount_minor       INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  captured_minor     INTEGER NOT NULL DEFAULT 0 CHECK (typeof(captured_minor) = 'integer' AND captured_minor >= 0 AND captured_minor <= amount_minor),
  refunded_minor     INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_minor) = 'integer' AND refunded_minor >= 0 AND refunded_minor <= captured_minor),
  currency           TEXT NOT NULL CHECK (length(currency) = 3),
  capture_method     TEXT NOT NULL DEFAULT 'automatic' CHECK (capture_method IN ('automatic', 'manual')),
  status             TEXT NOT NULL CHECK (status IN (
                       'created', 'requires_payment_method', 'requires_action',
                       'processing', 'pending_reconciliation', 'authorized',
                       'captured', 'settled', 'partially_refunded',
                       'refunded', 'failed', 'canceled'
                     )),
  payment_token_id   TEXT REFERENCES payment_method_tokens(id),
  metadata           TEXT NOT NULL DEFAULT '{}',
  version            INTEGER NOT NULL DEFAULT 1 CHECK (typeof(version) = 'integer'),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_intents_merchant_status ON payment_intents(merchant_id, status);

CREATE TABLE IF NOT EXISTS charge_attempts (
  id                 TEXT PRIMARY KEY,
  payment_intent_id  TEXT NOT NULL REFERENCES payment_intents(id),
  attempt_number     INTEGER NOT NULL CHECK (typeof(attempt_number) = 'integer' AND attempt_number >= 1),
  acquirer_name      TEXT NOT NULL,
  acquirer_tx_id     TEXT,
  amount_minor       INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  currency           TEXT NOT NULL CHECK (length(currency) = 3),
  status             TEXT NOT NULL CHECK (status IN (
                       'initiated', 'requires_3ds_challenge', 'pending_reconciliation',
                       'authorized', 'captured', 'soft_declined', 'hard_declined', 'timeout'
                     )),
  decline_code       TEXT,
  raw_acquirer_code  TEXT,
  three_ds_status    TEXT,
  three_ds_acs_url   TEXT,
  risk_score         INTEGER CHECK (risk_score IS NULL OR (typeof(risk_score) = 'integer' AND risk_score BETWEEN 0 AND 100)),
  latency_ms         INTEGER,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (payment_intent_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_attempts_intent ON charge_attempts(payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_attempts_acquirer_tx ON charge_attempts(acquirer_tx_id);

CREATE TABLE IF NOT EXISTS refunds (
  id                 TEXT PRIMARY KEY,
  payment_intent_id  TEXT NOT NULL REFERENCES payment_intents(id),
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  amount_minor       INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  currency           TEXT NOT NULL CHECK (length(currency) = 3),
  reason             TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  acquirer_refund_id TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_refunds_intent ON refunds(payment_intent_id, merchant_id);

CREATE TABLE IF NOT EXISTS payment_state_events (
  id                 TEXT PRIMARY KEY,
  payment_intent_id  TEXT NOT NULL REFERENCES payment_intents(id),
  from_status        TEXT,
  to_status          TEXT NOT NULL,
  actor              TEXT NOT NULL,
  reason             TEXT,
  trace_id           TEXT NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_state_events_intent ON payment_state_events(payment_intent_id);

-- 5. Append-Only Zero-Sum Double-Entry Ledger
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT REFERENCES merchants(id),
  account_code       TEXT NOT NULL UNIQUE,
  account_type       TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  currency           TEXT NOT NULL CHECK (length(currency) = 3),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id                 TEXT PRIMARY KEY,
  reference_type     TEXT NOT NULL CHECK (reference_type IN (
                       'authorization', 'capture', 'fee', 'refund',
                       'reserve_hold', 'reserve_release', 'payout', 'chargeback', 'reversal'
                     )),
  reference_id       TEXT NOT NULL,
  description        TEXT NOT NULL,
  posted_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id                    TEXT PRIMARY KEY,
  ledger_transaction_id TEXT NOT NULL REFERENCES ledger_transactions(id),
  ledger_account_id     TEXT NOT NULL REFERENCES ledger_accounts(id),
  direction             TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_minor          INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  currency              TEXT NOT NULL CHECK (length(currency) = 3),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ledger_seals (
  ledger_transaction_id TEXT PRIMARY KEY REFERENCES ledger_transactions(id),
  sealed_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Immutability Triggers on Ledger Tables
CREATE TRIGGER IF NOT EXISTS trg_no_update_ledger_entries
  BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'Ledger rows are immutable; post a reversing journal entry instead.');
END;

CREATE TRIGGER IF NOT EXISTS trg_no_delete_ledger_entries
  BEFORE DELETE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'Ledger rows are immutable; post a reversing journal entry instead.');
END;

CREATE TRIGGER IF NOT EXISTS trg_no_update_ledger_transactions
  BEFORE UPDATE ON ledger_transactions
BEGIN
  SELECT RAISE(ABORT, 'Ledger rows are immutable; post a reversing journal entry instead.');
END;

CREATE TRIGGER IF NOT EXISTS trg_no_delete_ledger_transactions
  BEFORE DELETE ON ledger_transactions
BEGIN
  SELECT RAISE(ABORT, 'Ledger rows are immutable; post a reversing journal entry instead.');
END;

CREATE TRIGGER IF NOT EXISTS trg_no_insert_after_ledger_seal
  BEFORE INSERT ON ledger_entries
WHEN EXISTS (SELECT 1 FROM ledger_seals WHERE ledger_transaction_id = NEW.ledger_transaction_id)
BEGIN
  SELECT RAISE(ABORT, 'Cannot append ledger entries to a sealed transaction.');
END;

CREATE TRIGGER IF NOT EXISTS trg_verify_ledger_zero_sum_on_seal
  BEFORE INSERT ON ledger_seals
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM ledger_entries WHERE ledger_transaction_id = NEW.ledger_transaction_id) < 2
      THEN RAISE(ABORT, 'Ledger transaction must have at least 2 legs')
    WHEN (SELECT COUNT(DISTINCT currency) FROM ledger_entries WHERE ledger_transaction_id = NEW.ledger_transaction_id) > 1
      THEN RAISE(ABORT, 'Ledger transaction mixes currencies')
    WHEN (SELECT COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE -amount_minor END), 0)
          FROM ledger_entries WHERE ledger_transaction_id = NEW.ledger_transaction_id) <> 0
      THEN RAISE(ABORT, 'Ledger transaction is unbalanced (SUM(DEBIT) != SUM(CREDIT))')
  END;
END;

CREATE TRIGGER IF NOT EXISTS trg_no_mutate_ledger_seals_u
  BEFORE UPDATE ON ledger_seals
BEGIN
  SELECT RAISE(ABORT, 'Ledger seals are immutable.');
END;

CREATE TRIGGER IF NOT EXISTS trg_no_mutate_ledger_seals_d
  BEFORE DELETE ON ledger_seals
BEGIN
  SELECT RAISE(ABORT, 'Ledger seals are immutable.');
END;

-- 6. Transactional Outbox, Inbound Deduplication, Risk Velocity & Three-Way Reconciliation
CREATE TABLE IF NOT EXISTS outbox_events (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  event_type         TEXT NOT NULL,
  aggregate_id       TEXT NOT NULL,
  payload            TEXT NOT NULL, -- JSON string
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'delivered', 'dead_letter')),
  attempt_count      INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempt_count) = 'integer'),
  next_attempt_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_error         TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  delivered_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_dispatch ON outbox_events(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS inbound_webhook_events (
  id                 TEXT PRIMARY KEY,
  acquirer_name      TEXT NOT NULL,
  external_event_id  TEXT NOT NULL,
  payload_hash       TEXT NOT NULL,
  processed_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (acquirer_name, external_event_id)
);

CREATE TABLE IF NOT EXISTS risk_velocity_events (
  id                 TEXT PRIMARY KEY,
  merchant_id        TEXT NOT NULL REFERENCES merchants(id),
  fingerprint        TEXT,
  ip_address         TEXT,
  amount_minor       INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_risk_fp_time ON risk_velocity_events(merchant_id, fingerprint, created_at);
CREATE INDEX IF NOT EXISTS idx_risk_ip_time ON risk_velocity_events(merchant_id, ip_address, created_at);

CREATE TABLE IF NOT EXISTS reconciliation_runs (
  id                 TEXT PRIMARY KEY,
  run_date           TEXT NOT NULL,
  acquirer_name      TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('running', 'matched', 'discrepancies_found', 'failed')),
  matched_count      INTEGER NOT NULL DEFAULT 0,
  discrepancy_count  INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS reconciliation_discrepancies (
  id                    TEXT PRIMARY KEY,
  reconciliation_run_id TEXT NOT NULL REFERENCES reconciliation_runs(id),
  payment_intent_id     TEXT REFERENCES payment_intents(id),
  acquirer_tx_id        TEXT,
  discrepancy_type      TEXT NOT NULL CHECK (discrepancy_type IN (
                          'missing_in_ledger', 'missing_in_acquirer',
                          'amount_mismatch', 'fee_drift', 'status_mismatch'
                        )),
  expected_minor        INTEGER CHECK (expected_minor IS NULL OR typeof(expected_minor) = 'integer'),
  actual_minor          INTEGER CHECK (actual_minor IS NULL OR typeof(actual_minor) = 'integer'),
  currency              TEXT,
  resolved_at           TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
