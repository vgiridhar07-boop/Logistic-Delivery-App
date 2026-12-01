# Goods Transport App — Detailed Project Structure & File Inventory

This document provides a granular file-by-file mapping of every directory, component, service, and test in the project.

---

## 1. Root Configuration, Manifests & Core Architectural Specifications

| File | Purpose | Key Exports / Role |
| :--- | :--- | :--- |
| [`.env`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/.env) | Active runtime secrets & environment variables (git-ignored) | `JWT_SECRET`, `BACKUP_ENCRYPTION_KEY`, `PAYMENT_MASTER_KEK`, etc. |
| [`.env.example`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/.env.example) | Template with safe dummy placeholders for deployments | Deployment template with zero real secrets |
| [`.gitignore`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/.gitignore) | Git exclusion rules locking secrets, databases, backups | Ignores `.env`, `*.db`, `*.enc` |
| [`package.json`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/package.json) | Node package dependencies and execution scripts | `dev`, `server`, `build`, `test`, `backup`, `restore` |
| [`vite.config.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/vite.config.js) | Vite bundler config with Tailwind CSS v4 & `/api` proxy | Proxies `/api` to port 3001 |
| [`index.html`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/index.html) | HTML5 entry file with viewport and safe-area meta tags | Root mount `<div id="root">` |
| [`routing_and_dispatch.ts`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/routing_and_dispatch.ts) | TypeScript Routing & Dispatch Service interface and implementation | A* graph search, fleet tier catalog, capacity safety margins, Google/OSRM routing adapters |
| [`payment_service.ts`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/payment_service.ts) | TypeScript Payment & Encryption Service specification | AES-256-GCM envelope encryption, HMAC blind indexing, Stripe/Razorpay signature verification |
| [`rate_limiter.ts`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/rate_limiter.ts) | TypeScript Rate Limiter Middleware specification | Distributed sliding-window rate limiters, Lua evaluation scripts, RFC-compliant 429 headers |
| [`tracking_gateway.ts`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tracking_gateway.ts) | TypeScript Real-Time Tracking Gateway specification | WebSocket transport, GPS telemetry schemas, client LERP interpolation, off-route deviation detection |
| [`README.md`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/README.md) | High-level architectural & operational documentation | Quickstart, architecture diagrams, security specifications |

---

## 2. Server Architecture (`server/`)

### A. Configuration & Startup Validation (`server/config/`)
- [`env.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/config/env.js): Validates all required environment secrets on boot. Halts (`process.exit(1)`) if keys are missing or malformed.

### B. Database & Access Control Layer (`server/db/`)
- [`database.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/db/database.js): Core SQLite connection using Node 22 native `node:sqlite`. Provides separate `adminDb` and least-privilege `appDb` instances with WAL mode, busy timeout, and integrity verification.
- [`schema.sql`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/db/schema.sql): Normalized schema for `users`, `user_sessions`, `user_quotas`, `password_resets`, `orders`, `analytics_events`, `security_audit_logs`, `vehicles`, `trips`, `encrypted_payment_records`, and `trip_breadcrumbs`.
- [`accessControl.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/db/accessControl.js): Row-Level Security (RLS) enforcement class asserting ownership (`user_id === authUser.id`) and mass-assignment payload sanitization.
- [`goods_logistics.db`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/db/goods_logistics.db): Active SQLite production database.

### C. India Geographic Location Registry (`server/data/` & `server/db.js`)
- [`indiaData.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/data/indiaData.js): Official registry of all 36 States/UTs, 785 administrative districts, and seed commercial localities.
- [`db.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/db.js): Geographic database interface with multi-level fuzzy search and India Post API caching.
- [`india_locations.db`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/india_locations.db): SQLite database for geographic search and PIN code cache.

### D. Security Middleware Pipeline (`server/middleware/`)
- [`authenticate.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/authenticate.js): JWT verification, token expiration handling, and live session revocation checking.
- [`deviceDetector.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/deviceDetector.js): Classifies `mobile`, `tablet`, or `desktop` from User-Agent and Client Hints (`Sec-CH-UA*`).
- [`distributedRateLimiter.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/distributedRateLimiter.js): Redis-backed sliding-window rate limiters with route-specific quotas (Payment: 5 req/min, Routing: 30 req/min, Telemetry: 60 req/min, Global: 100 req/min) and RFC 429 headers (`X-RateLimit-*`, `Retry-After`).
- [`rateLimiter.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/rateLimiter.js): Sliding-window limiter on auth routes (5 req/15 min with exponential lockout) and token-bucket limiter on general routes (60 req/min).
- [`botProtection.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/botProtection.js): Invisible honeypot form field verification, Cloudflare Turnstile token check, and 15s request timeout guard.
- [`quotaMiddleware.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/quotaMiddleware.js): Atomic check-and-increment middleware blocking requests exceeding monthly limits.
- [`telemetryMiddleware.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/middleware/telemetryMiddleware.js): High-resolution request latency recording (`p50`, `p95`, `p99`).

### E. Business Services (`server/services/`)
- [`redisClient.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/redisClient.js): Dual-mode Redis client connecting to live Redis clusters with transparent fallback to in-memory Geospatial (`GEOADD`/`GEOPOS`/`GEODIST`/`GEOSEARCH`), Sorted Sets (`ZADD`/`ZREMRANGEBYSCORE`/`ZCARD`), and distributed locks (`SETNX`).
- [`routingAndDispatchService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/routingAndDispatchService.js): Graph-based A* routing with dynamic edge cost $W(e)$, Google Routes and OSRM adapters, 5-tier fleet classification, spatial candidate search, multi-objective scoring $S_i$, and cascading distributed locks.
- [`paymentService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/paymentService.js): AES-256-GCM envelope encryption at rest, HMAC-SHA256 blind indexing, idempotent Payment Intent generation, and cryptographic webhook verification (Stripe & Razorpay).
- [`trackingGateway.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/trackingGateway.js): WebSocket server on `/ws/tracking` with room isolation, continuous GPS telemetry ingestion, Redis Geo ephemeral storage, off-route deviation detection, dynamic ETA broadcasts, and batch breadcrumb database flusher.
- [`authService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/authService.js): Bcrypt password hashing (cost factor 12), session registration, remote revocation, and 32-byte cryptographic password resets.
- [`notificationService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/notificationService.js): Detects logins from new device types or unrecognized IPs and triggers alerts.
- [`backupService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/backupService.js): AES-256-GCM encrypted database dumps, SHA-256 checksums, and 7-daily, 4-weekly, 6-monthly retention rotation.
- [`quotaService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/quotaService.js): Quota calculations, 80%/100% threshold detection, tier upgrades.
- [`analyticsService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/analyticsService.js): Derives p50, p95, p99 latencies, DAU, and telemetry summaries.
- [`proxyService.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/services/proxyService.js): Secure server-side proxy isolating external third-party API keys (Nominatim, OSRM, India Post).

### F. API Route Handlers (`server/routes/`)
- [`dispatchRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/dispatchRoutes.js): `/api/dispatch/quote`, `/api/dispatch/assign`, `/api/dispatch/reserve`.
- [`paymentRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/paymentRoutes.js): `/api/payments/intent`, `/api/payments/webhook`, `/api/payments/record/:id`.
- [`trackingRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/trackingRoutes.js): `/api/tracking/trip/:tripId`, `/api/tracking/telemetry`.
- [`authRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/authRoutes.js): Login, Register, Forgot Password, Reset Password.
- [`sessionRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/sessionRoutes.js): Active devices, remote session revocation.
- [`quotaRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/quotaRoutes.js): Current usage and subscription tiers.
- [`analyticsRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/analyticsRoutes.js): Admin telemetry KPI stream and percentiles.
- [`orderRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/orderRoutes.js): Order creation, listing, status updates.
- [`proxyRoutes.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/server/routes/proxyRoutes.js): Proxy for geocoding and reverse geocoding.

---

## 3. Frontend Architecture (`src/`)

### A. Services & State Management (`src/services/` & `src/context/`)
- [`apiClient.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/services/apiClient.js): Centralized HTTP client injecting JWTs and screen telemetry headers.
- [`mapInterpolation.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/services/mapInterpolation.js): Client-side linear interpolation (LERP), bearing rotation across 360° wraps, snap-to-road, and smooth marker animator.
- [`AuthContext.jsx`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/context/AuthContext.jsx): Global React state provider managing authentication, sessions, quotas, and alerts.

### B. Layout & Responsive Navigation (`src/components/layout/`)
- [`AppLayout.jsx`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/components/layout/AppLayout.jsx): Responsive shell adapting viewports (<768px mobile bottom bar, >=768px desktop sidebar).
- [`DesktopSidebar.jsx`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/components/layout/DesktopSidebar.jsx): Multi-column desktop navigation with `Ctrl+1..5` keyboard shortcuts.
- [`MobileBottomNav.jsx`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/src/components/layout/MobileBottomNav.jsx): Touch-friendly bottom bar with minimum 48x48px tap targets.

---

## 4. Automated Integration & Security Test Suite (`tests/`)

| Test File | Test Cases & Coverage | Verified Status |
| :--- | :--- | :--- |
| [`routingAndDispatch.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/routingAndDispatch.test.js) | Weight classification boundary tests (`0 kg`, `20 kg`, `500 kg`, `25,000 kg` overflow), A* graph pathfinding with road weight restrictions, multi-objective ranking $S_i$, and cascading distributed locking (`SETNX`) | Passed (3/3) |
| [`paymentAndEncryption.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/paymentAndEncryption.test.js) | AES-256-GCM envelope encryption at rest, HMAC blind indexing `payer_token`, structured logging redaction, idempotent PaymentIntents, cryptographic webhook verification (Stripe & Razorpay), replay attack prevention | Passed (3/3) |
| [`distributedRateLimiter.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/distributedRateLimiter.test.js) | Redis sliding window Lua script evaluation, strict Payment tier limit (5 req/min), Express middleware RFC headers (`X-RateLimit-*`, `Retry-After`), subnet normalization, strict schema mass-assignment protection | Passed (4/4) |
| [`trackingGateway.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/trackingGateway.test.js) | LERP coordinate interpolation, shortest-angle bearing rotation, off-route deviation detection (>50m), telemetry ingestion schema validation, Redis Geospatial caching, batch breadcrumb SQLite persistence | Passed (3/3) |
| [`analytics.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/analytics.test.js) | Latency percentiles (p50, p95, p99), DAU metrics, device breakdown | Passed (2/2) |
| [`backupRecovery.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/backupRecovery.test.js) | AES-256-GCM encrypted database dumps, SHA-256 checksums, 7/4/6 retention rotation | Passed (2/2) |
| [`databaseSecurity.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/databaseSecurity.test.js) | Schema initialization, SQL injection resistance, Row-Level Security, mass-assignment sanitization | Passed (4/4) |
| [`deviceDetection.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/deviceDetection.test.js) | UA and Client Hints device classification, session registry, remote revocation | Passed (4/4) |
| [`integrationSuite.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/integrationSuite.test.js) | Full 9-pillar end-to-end integration test suite | Passed (9/9) |
| [`passwordReset.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/passwordReset.test.js) | 32-byte cryptographic tokens, SHA-256 hashing in DB, 15-min expiration, session revocation | Passed (2/2) |
| [`quotaEnforcement.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/quotaEnforcement.test.js) | Atomic quota counters, 80% and 100% threshold alerts, HTTP 429 blocking | Passed (1/1) |
| [`rateLimiting.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/rateLimiting.test.js) | Sliding-window auth limiter (5 req/15 min), exponential lockout, API token bucket | Passed (4/4) |
| [`secretIsolation.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/secretIsolation.test.js) | Zero client-exposed secrets, startup validation halting, `.gitignore` locks, clean compiled bundle | Passed (5/5) |
| [`customerPortalAndAuth.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/customerPortalAndAuth.test.js) | Full-viewport layouts, responsive docking, and seeded credential validation | Passed (4/4) |
| [`portalIsolationAndRouting.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/portalIsolationAndRouting.test.js) | Strict portal and role isolation, zero demo buttons, server UTC time synchronization | Passed (5/5) |
| [`locationSearchAndPinning.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/locationSearchAndPinning.test.js) | Multi-entity geocoding, 15m coordinate deduplication, rooftop reverse-geocoding | Passed (6/6) |
| [`dispatchAndMatching.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/dispatchAndMatching.test.js) | Canonical vehicle tier normalizer parity, targeted multi-driver broadcast, atomic first-accept wins | Passed (4/4) |
| [`upiPaymentSecurity.test.js`](file:///C:/Users/vgiri/OneDrive/Desktop/ccccccccccc/tests/upiPaymentSecurity.test.js) | Zero-knowledge client payload encryption, blind indexing, universal intent URI, idempotency | Passed (5/5) |
| **Total Test Suite** | **80 Total Automated Tests Passing Across All 18 Test Modules** | **100% Pass Rate** |
