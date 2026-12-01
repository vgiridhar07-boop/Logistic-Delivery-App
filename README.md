# SwiftLoad — Goods Transportation & Marketplace Logistics Platform

> **Portfolio & Demo Disclaimer:** By default (`PAYMENT_MODE=DEMO`), SwiftLoad runs an isolated in-app Marketplace Demo Gateway adapter that moves zero real money and requires zero third-party payment credentials, while executing the complete server-authoritative checkout flow, HMAC webhook signature & replay deduplication pipeline, integer-paise commission split, and driver payout ledger. Live gateway processing (`PAYMENT_MODE=LIVE`) targets **Cashfree PG v2023-08-01+** and requires a registered business entity, live Cashfree credentials, and Cashfree Easy Split enablement for automated vendor split payouts.

SwiftLoad is a dual-role logistics marketplace web application (Customer Booking Portal, Driver Partner Hub & Earnings Ledger, Admin Payments & Telemetry Dashboard) built on **React 19 + Vite + Tailwind CSS** and **Express + SQLite (`node:sqlite`) + WebSockets**.

---

## Key Architecture & Marketplace Capabilities

### 1. Server-Verified Marketplace Payments & Commission Ledger
- **No Direct-to-Driver P2P UPI Bypass:** Legacy client-side payment confirmations (`/api/v1/payments/upi/confirm-paid`) are blocked (`403 CLIENT_CONFIRM_PAID_DISABLED`) and legacy direct-to-driver UPI initiation (`/api/v1/payments/upi/initiate`, `/collect`, `/simulate-capture`) returns `410 GONE`. Customer responses never leak drivers' personal UPI VPAs.
- **Provider Abstraction (`PAYMENT_MODE=DEMO | LIVE`):**
  - `DemoPaymentAdapter` (`PAYMENT_MODE=DEMO`): Server-signed simulated checkout sessions (`SIMULATE_SUCCESS`, `SIMULATE_FAILURE`, `SIMULATE_WEBHOOK_REPLAY`) exercising real webhook verification, replay protection, and ledger state transitions.
  - `CashfreePaymentAdapter` (`PAYMENT_MODE=LIVE`): Integrates Cashfree PG `2023-08-01` (`/pg/orders`, `/pg/orders/{order_id}`, `/pg/orders/{order_id}/payments`, `/pg/orders/{order_id}/refunds`) with Base64 HMAC-SHA256 `x-webhook-signature` verification + 300-second `x-webhook-timestamp` replay protection. Fails fast with `503 PAYMENT_GATEWAY_NOT_CONFIGURED` if required backend keys are missing.
- **Integer-Paise Commission Accounting:** Every checkout computes exact integer paise splits via `calculateCommissionSplit(grossPaise, PLATFORM_COMMISSION_BPS)` guaranteeing `commissionPaise + driverSharePaise === grossPaise` with zero floating-point drift.
- **Demo / Live Environment Isolation:** Records are tagged with `is_demo` (`1 | 0`) and `environment` (`DEMO | LIVE`); cross-mode verification throws `409 ENVIRONMENT_ISOLATION_VIOLATION`.

### 2. Driver Earnings Dashboard & Payout Onboarding
- **Driver Earnings & Settlements (`/driver/earnings`):** Displays server-aggregated gross fares, platform commission deductions, net driver share, pending/settled totals, Demo vs Live breakdowns, and paginated transaction history (`GET /api/driver/earnings/summary`, `GET /api/driver/earnings/history`), strictly enforcing IDOR ownership checks.
- **Non-Blocking Driver Dispatch:** Drivers can toggle Online (`AVAILABLE`), view nearby broadcasts, accept cargo rides, and complete deliveries without mandatory upfront UPI lockouts while completing optional UPI/vendor verification independently.

### 3. Real-Time Logistics, Geospatial Routing & Security Controls
- **Real-Time Tracking (`/ws/tracking`):** Room-scoped WebSocket updates, ephemeral geospatial state, breadcrumb batch persistence, and geofence arrival auto-completion (`150m` radius) alongside manual driver completion.
- **5-Tier Fleet & Server-Authoritative Pricing:** Bike (`<= 20 kg`), Mini Cargo Van (`<= 500 kg`), LCV/Pickup (`<= 1,500 kg`), Medium Truck (`<= 5,000 kg`), Heavy Freight (`<= 20,000 kg`). Client-tampered amounts on `/api/payments/marketplace/initiate` or `/api/payments/intent` are rejected (`400 AMOUNT_TAMPERING_REJECTED`).
- **Role & Field Hardening:** HttpOnly JWT + refresh sessions in `user_sessions`, sliding-window Redis/memory rate limiting (`paymentRateLimiter`, `marketplaceRateLimiter`), and `403 FORBIDDEN_VERIFICATION_FIELD` guards blocking client forgery of `vendor_id`, `kyc_status`, `split_eligible`, `payout_bank_status`, or `upi_verified`.

---

## Architecture Diagram

```mermaid
flowchart LR
  C["Customer Portal (React + MarketplaceCheckoutModal)"] -->|"POST /api/payments/marketplace/initiate"| API["Express API + Auth + Rate Limiter"]
  API -->|"Server-authoritative fare & commission_bps"| CS["Commission & Ledger Service"]
  CS -->|"PAYMENT_MODE=DEMO"| DEMO["DemoPaymentAdapter (Signed Webhook Simulator)"]
  CS -->|"PAYMENT_MODE=LIVE"| CF["Cashfree PG v2023-08-01 Adapter"]
  DEMO -->|"Signed Webhook / Verify"| CS
  CF -->|"HMAC-SHA256 Webhook / GET Order Verify"| CS
  CS -->|"Atomic SQLite Transaction"| DB[("SQLite: orders, marketplace_payments, marketplace_payment_events, driver_payout_ledger")]
  D["Driver Hub (/driver/earnings)"] -->|"GET /api/driver/earnings/*"| API
```

---

## Quickstart (Local Demo Mode)

### Prerequisites
- **Node.js `v22.x` or higher** (uses native `node:sqlite`, `node:crypto`, and `node:test`).

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
Copy `.env.example` to `.env` (already ignored by `.gitignore`) and configure local secrets (`JWT_SECRET`, `SESSION_SECRET`, `BACKUP_ENCRYPTION_KEY`):
```bash
cp .env.example .env
```
Ensure `PAYMENT_MODE=DEMO` and `PLATFORM_COMMISSION_BPS=1000` (10%) for local testing without external credentials.

### 3. Run Backend & Frontend
Terminal 1 — Backend API & WebSocket server (`http://localhost:3001`):
```bash
npm run server
```
Terminal 2 — Vite frontend dev server (`http://localhost:5173`):
```bash
npm run dev
```

On startup, `server/db/migrationRunner.js` applies versioned SQLite migrations idempotently (`001_marketplace_payments_and_ledger.up.sql`) without dropping or resetting existing tables or rows.

### 4. Local Demo Walkthrough
1. Sign in as a **Customer** and **Driver** (in separate browsers or incognito windows) or use seeded demo presets from the login page.
2. **Driver Hub:** Set GPS/hub location and toggle **Online**, then wait for pending broadcasts.
3. **Customer Portal:** Enter pickup/drop coordinates and cargo weight, select an available vehicle tier, and book delivery.
4. **Driver Ride Lifecycle:** Accept the ride, advance through Picked Up -> In Transit -> **Complete Ride (Mark Delivered)** (or trigger arrival geofence).
5. **Marketplace Checkout:** Customer opens **Pay via SwiftLoad Checkout** (`MarketplaceCheckoutModal`), clicks **Simulate Payment Success** (or tests **Simulate Failure** + retry + **Test Webhook Replay** deduplication).
6. **Driver Earnings:** Driver opens **Earnings & Payouts** (`/driver/earnings`) to verify exact gross fare, commission deduction, net share, and ledger settlement record.

---

## Automated Tests & Production Build

Run TypeScript compilation, Vite frontend build, and isolated automated test suite (runs against ephemeral temp SQLite databases via `scripts/run-tests.mjs`):
```bash
npm run typecheck
npm run build
npm test
```

*Note on Cashfree Sandbox tests:* The conditional integration test in `tests/marketplacePaymentsAndLedger.test.js` automatically marks itself `SKIPPED — REQUIRES SANDBOX CREDENTIALS` unless valid Cashfree Sandbox keys (`CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_PG_ENV=sandbox`) are supplied in `.env`.

---

## Activating Live Cashfree PG & Easy Split (Production Checklist)

1. Provision a verified merchant account on Cashfree Payments with a registered legal business entity and GST/bank KYC.
2. Update backend `.env` (never prefix secrets with `VITE_`):
   ```ini
   NODE_ENV=production
   PAYMENT_MODE=LIVE
   CASHFREE_PG_ENV=sandbox   # Switch to 'production' only after UAT sign-off
   CASHFREE_PG_API_VERSION=2023-08-01
   CASHFREE_APP_ID=<your_cashfree_app_id>
   CASHFREE_SECRET_KEY=<your_cashfree_secret_key>
   CASHFREE_WEBHOOK_SECRET=<your_cashfree_webhook_secret>
   CASHFREE_EASY_SPLIT_ENABLED=false
   ```
3. Configure strong non-default `JWT_SECRET`, `SESSION_SECRET`, `BACKUP_ENCRYPTION_KEY`, `BOT_PROTECTION_SECRET`, `PAYMENT_MASTER_KEK`, `PAYMENT_BLIND_INDEX_PEPPER`, and `OUTBOX_SIGNING_SECRET` (startup validation rejects default/dev secrets when `NODE_ENV=production`).
4. Register your webhook URL `https://<your-domain>/api/payments/marketplace/webhook/cashfree` in the Cashfree Dashboard (`2023-08-01` payload format).
5. To enable automated split settlements, enable **Cashfree Easy Split** on your merchant account, implement verified vendor onboarding calls to Cashfree's vendor API (`UNVERIFIED_EXTERNAL_DEPENDENCY` — verify exact `POST /pg/easy-split/vendors` payload schema against your enabled Easy Split account before flipping `CASHFREE_EASY_SPLIT_ENABLED=true`).

---

## UI Preview Placeholders (Portfolio)

- Customer Marketplace Checkout Modal (`src/components/payment/MarketplaceCheckoutModal.jsx`) — *Add screenshot at `docs/screenshots/marketplace-checkout.png`*
- Driver Earnings & Settlements Dashboard (`src/components/driver/DriverEarningsDashboard.jsx`) — *Add screenshot at `docs/screenshots/driver-earnings.png`*
- Customer Live Tracking & Driver Partner Hub — *Add screenshot at `docs/screenshots/live-tracking.png`*
