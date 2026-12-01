-- Production Database Schema with Normalized Tables and Indices

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

-- 1. Users Table
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL COLLATE NOCASE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('customer', 'driver', 'admin')) DEFAULT 'customer',
  country TEXT DEFAULT 'India',
  state TEXT DEFAULT '',
  district TEXT DEFAULT '',
  google_id TEXT UNIQUE,
  auth_provider TEXT DEFAULT 'local',
  email_verified INTEGER DEFAULT 0,
  avatar_url TEXT,
  phone_number TEXT,
  phone_verified_at DATETIME,
  upi_id TEXT DEFAULT '',
  phonepe_number TEXT DEFAULT '',
  upi_registered_name TEXT,
  vpa_verification_status TEXT NOT NULL CHECK(vpa_verification_status IN ('UNVERIFIED', 'VERIFIED', 'FAILED')) DEFAULT 'UNVERIFIED',
  vpa_verified_at DATETIME,
  upi_verification_status TEXT NOT NULL CHECK(upi_verification_status IN ('UNVERIFIED', 'PENDING_VERIFICATION', 'VERIFIED', 'FAILED')) DEFAULT 'UNVERIFIED',
  upi_verification_method TEXT CHECK(upi_verification_method IN ('VPA_LOOKUP', 'PENNY_DROP', 'REVERSE_PENNY_DROP')),
  upi_verification_ref_id TEXT,
  upi_verified_at DATETIME,
  upi_failure_reason TEXT,
  vendor_id TEXT,
  kyc_status TEXT NOT NULL CHECK(kyc_status IN ('NOT_SUBMITTED', 'PENDING', 'VERIFIED', 'REJECTED')) DEFAULT 'NOT_SUBMITTED',
  split_eligible INTEGER NOT NULL DEFAULT 0,
  payout_bank_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_number_unique ON users(phone_number) WHERE phone_number IS NOT NULL AND TRIM(phone_number) != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_upi_id_unique ON users(upi_id) WHERE upi_id IS NOT NULL AND TRIM(upi_id) != '';
CREATE INDEX IF NOT EXISTS idx_users_upi_status ON users(upi_verification_status);

-- 2. User Sessions Table (Device-Aware Authentication Registry)
CREATE TABLE IF NOT EXISTS user_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_type TEXT NOT NULL CHECK(device_type IN ('mobile', 'tablet', 'desktop')),
  os_name TEXT NOT NULL,
  client_name TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  location_summary TEXT DEFAULT 'Unknown',
  login_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_active_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_revoked INTEGER NOT NULL DEFAULT 0,
  refresh_token_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_active ON user_sessions(user_id, is_revoked);
CREATE INDEX IF NOT EXISTS idx_sessions_device ON user_sessions(device_type);

-- 3. User Quotas Table
CREATE TABLE IF NOT EXISTS user_quotas (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK(tier IN ('free', 'standard', 'enterprise')) DEFAULT 'free',
  billing_period_start DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  billing_period_end DATETIME NOT NULL,
  api_requests_count INTEGER NOT NULL DEFAULT 0,
  storage_bytes_used INTEGER NOT NULL DEFAULT 0,
  max_requests_limit INTEGER NOT NULL DEFAULT 1000,
  max_storage_bytes INTEGER NOT NULL DEFAULT 104857600, -- 100 MB default
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_quotas_user ON user_quotas(user_id);

-- 4. Password Resets Table (32-byte cryptographic token hash)
CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at DATETIME NOT NULL,
  is_used INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_resets_token_hash ON password_resets(token_hash);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id);

-- 5. Orders Table (Logistics Core)
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  driver_id TEXT REFERENCES users(id),
  pickup_address TEXT NOT NULL,
  pickup_lat REAL NOT NULL,
  pickup_lng REAL NOT NULL,
  drop_address TEXT NOT NULL,
  drop_lat REAL NOT NULL,
  drop_lng REAL NOT NULL,
  weight_kg REAL NOT NULL DEFAULT 0,
  vehicle_type TEXT NOT NULL,
  total_price REAL NOT NULL DEFAULT 0,
  gross_amount_paise INTEGER NOT NULL DEFAULT 0,
  commission_paise INTEGER NOT NULL DEFAULT 0,
  driver_share_paise INTEGER NOT NULL DEFAULT 0,
  distance_km REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('pending', 'assigned', 'picked_up', 'in_transit', 'delivered', 'cancelled')) DEFAULT 'pending',
  job_status TEXT DEFAULT 'DISPATCHED_PENDING_ACCEPTANCE',
  assigned_driver_name TEXT,
  assigned_driver_phonepe TEXT,
  assigned_driver_upi_id TEXT,
  payment_status TEXT DEFAULT 'LOCKED',
  marketplace_payment_status TEXT NOT NULL CHECK(marketplace_payment_status IN ('UNPAID', 'INITIATED', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED')) DEFAULT 'UNPAID',
  settlement_status TEXT NOT NULL CHECK(settlement_status IN ('PENDING', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSED')) DEFAULT 'PENDING',
  is_demo INTEGER NOT NULL DEFAULT 0,
  completed_at DATETIME,
  paid_at DATETIME,
  arrival_distance_meters REAL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_driver ON orders(driver_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active_per_driver
ON orders(driver_id)
WHERE driver_id IS NOT NULL AND status IN ('assigned', 'picked_up', 'in_transit');

-- 6. Privacy-Compliant Analytics & Telemetry Events Table
CREATE TABLE IF NOT EXISTS analytics_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  device_type TEXT,
  os_name TEXT,
  browser_name TEXT,
  ip_address TEXT,
  status_code INTEGER,
  latency_ms REAL,
  metadata_json TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_analytics_event_type ON analytics_events(event_type);
CREATE INDEX IF NOT EXISTS idx_analytics_created ON analytics_events(created_at);
CREATE INDEX IF NOT EXISTS idx_analytics_device ON analytics_events(device_type);

-- 7. Security Audit Logs Table
CREATE TABLE IF NOT EXISTS security_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  device_type TEXT,
  details TEXT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_user ON security_audit_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON security_audit_logs(action);

-- 8. Vehicles Table (Fleet & Weight Classification)
CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  driver_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  vehicle_tier TEXT NOT NULL CHECK(vehicle_tier IN ('tier_1_bike', 'tier_2_mini_van', 'tier_3_lcv', 'tier_4_medium_box', 'tier_5_heavy_freight')),
  max_weight_kg REAL NOT NULL,
  effective_capacity_kg REAL NOT NULL,
  current_payload_kg REAL NOT NULL DEFAULT 0,
  registration_no TEXT UNIQUE NOT NULL,
  model_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('AVAILABLE', 'BUSY', 'OFFLINE', 'MAINTENANCE')) DEFAULT 'AVAILABLE',
  current_lat REAL,
  current_lng REAL,
  heading REAL DEFAULT 0,
  speed_kmh REAL DEFAULT 0,
  driver_rating REAL DEFAULT 5.0,
  operating_cost_per_km REAL NOT NULL DEFAULT 15.0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_vehicles_tier ON vehicles(vehicle_tier);
CREATE INDEX IF NOT EXISTS idx_vehicles_status ON vehicles(status);
CREATE INDEX IF NOT EXISTS idx_vehicles_driver ON vehicles(driver_id);

-- 9. Trips Table (Dispatched Trip Lifecycle)
CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  driver_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK(status IN ('DISPATCHED', 'EN_ROUTE_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'COMPLETED', 'CANCELLED')) DEFAULT 'DISPATCHED',
  start_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  end_time DATETIME,
  route_polyline TEXT,
  distance_meters REAL DEFAULT 0,
  duration_seconds REAL DEFAULT 0,
  current_lat REAL,
  current_lng REAL,
  current_speed_kmh REAL DEFAULT 0,
  current_heading REAL DEFAULT 0,
  eta_timestamp DATETIME,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_trips_order ON trips(order_id);
CREATE INDEX IF NOT EXISTS idx_trips_vehicle ON trips(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_trips_driver ON trips(driver_id);
CREATE INDEX IF NOT EXISTS idx_trips_status ON trips(status);

-- 10. Encrypted Payment Records Table (Envelope Encrypted AES-256-GCM + Blind Indexing)
CREATE TABLE IF NOT EXISTS encrypted_payment_records (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  payer_token TEXT NOT NULL, -- Blind-indexed HMAC-SHA256(pepper, user_id)
  payment_processor TEXT NOT NULL CHECK(payment_processor IN ('stripe', 'razorpay', 'mock_gateway')),
  processor_intent_id TEXT UNIQUE,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  payment_rail TEXT NOT NULL CHECK(payment_rail IN ('card_3ds2', 'upi', 'netbanking', 'wallet')) DEFAULT 'card_3ds2',
  status TEXT NOT NULL CHECK(status IN ('PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED')) DEFAULT 'PENDING',
  idempotency_key TEXT UNIQUE NOT NULL,
  encrypted_metadata TEXT NOT NULL, -- AES-256-GCM ciphertext
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  encrypted_dek TEXT NOT NULL, -- Data Encryption Key encrypted under Master KEK
  dek_iv TEXT NOT NULL,
  dek_auth_tag TEXT NOT NULL,
  key_version TEXT NOT NULL DEFAULT 'v1',
  is_demo INTEGER NOT NULL DEFAULT 1,
  environment TEXT NOT NULL DEFAULT 'DEMO',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_payments_order ON encrypted_payment_records(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_payer_token ON encrypted_payment_records(payer_token);
CREATE INDEX IF NOT EXISTS idx_payments_intent ON encrypted_payment_records(processor_intent_id);
CREATE INDEX IF NOT EXISTS idx_payments_idempotency ON encrypted_payment_records(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_payments_status ON encrypted_payment_records(status);

-- 11. Trip Breadcrumbs Table (High-Frequency GPS Historical Points)
CREATE TABLE IF NOT EXISTS trip_breadcrumbs (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  heading REAL NOT NULL DEFAULT 0,
  speed_kmh REAL NOT NULL DEFAULT 0,
  accuracy_m REAL NOT NULL DEFAULT 10,
  recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_breadcrumbs_trip ON trip_breadcrumbs(trip_id);
CREATE INDEX IF NOT EXISTS idx_breadcrumbs_vehicle ON trip_breadcrumbs(vehicle_id);
CREATE INDEX IF NOT EXISTS idx_breadcrumbs_recorded ON trip_breadcrumbs(recorded_at);

-- 12. UPI Transactions Table (Zero-Knowledge Blinded Encryption & Universal NPCI Compliance)
CREATE TABLE IF NOT EXISTS upi_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_ref TEXT UNIQUE NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL CHECK(status IN ('CREATED', 'INITIATED', 'AWAITING_USER_APPROVAL', 'PROCESSING_AT_BANK', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'EXPIRED')) DEFAULT 'CREATED',
  payer_vpa_blind_index TEXT,
  encrypted_vpa_payload TEXT,
  payee_vpa TEXT,
  payee_name TEXT,
  upi_intent_uri TEXT NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  request_nonce TEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  npci_rrn TEXT,
  npci_response_code TEXT,
  failure_reason TEXT,
  settled_at DATETIME,
  is_demo INTEGER NOT NULL DEFAULT 1,
  environment TEXT NOT NULL DEFAULT 'DEMO',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_upi_order ON upi_transactions(order_id);
CREATE INDEX IF NOT EXISTS idx_upi_user ON upi_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_upi_tr ON upi_transactions(transaction_ref);
CREATE INDEX IF NOT EXISTS idx_upi_blind_index ON upi_transactions(payer_vpa_blind_index);
CREATE INDEX IF NOT EXISTS idx_upi_status ON upi_transactions(status);
CREATE INDEX IF NOT EXISTS idx_upi_idempotency ON upi_transactions(idempotency_key);

-- 13. Server-Verified Wallets & Immutable Wallet Ledger (BUG-004)
CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  balance_paise INTEGER NOT NULL DEFAULT 0 CHECK(balance_paise >= 0),
  is_demo INTEGER NOT NULL DEFAULT 1,
  environment TEXT NOT NULL DEFAULT 'DEMO',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK(type IN ('CREDIT', 'DEBIT', 'REFUND')),
  amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
  balance_before_paise INTEGER NOT NULL CHECK(balance_before_paise >= 0),
  balance_after_paise INTEGER NOT NULL CHECK(balance_after_paise >= 0),
  idempotency_key TEXT UNIQUE NOT NULL,
  reference_note TEXT,
  is_demo INTEGER NOT NULL DEFAULT 1,
  environment TEXT NOT NULL DEFAULT 'DEMO',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wallet_user ON wallets(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON wallet_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_order ON wallet_transactions(order_id);

-- 14. Paid Quota Upgrade Redemptions (BUG-009)
CREATE TABLE IF NOT EXISTS quota_upgrades (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK(tier IN ('free', 'standard', 'enterprise')),
  payment_intent_id TEXT UNIQUE NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_quota_upgrades_user ON quota_upgrades(user_id);

-- 15. Driver Phone / UPI OTP Verification Challenges
CREATE TABLE IF NOT EXISTS otp_challenges (
  id TEXT PRIMARY KEY,
  phone_number TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'driver',
  flow_type TEXT NOT NULL CHECK(flow_type IN ('PHONE_LOGIN', 'UPI_LOGIN', 'UPI_LINK_PHONE')) DEFAULT 'PHONE_LOGIN',
  pending_upi_id TEXT DEFAULT '',
  otp_hash TEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  resend_available_at DATETIME NOT NULL,
  ip_address TEXT NOT NULL,
  consumed_at DATETIME,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_challenges(phone_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_otp_ip ON otp_challenges(ip_address, created_at DESC);

-- 16. Schema Migration History
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 17. Marketplace Payments (SwiftLoad Checkout, Integer Paise, Demo/Live Isolation)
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

-- 18. Immutable Marketplace Payment Audit Trail & Webhook Replay Deduplication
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

-- 19. Driver Payout & Commission Ledger (Integer Paise)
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


