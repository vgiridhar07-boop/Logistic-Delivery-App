# Production Hardening & Security Architecture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and harden a production-grade dual-platform (Mobile & Desktop) Goods Transportation & Logistics application featuring device-aware authentication, secret isolation, database Row-Level Security, multi-tier anti-bot rate limiting, secure password recovery, AES-256 encrypted automated backups, per-user quota enforcement, privacy-first telemetry, and comprehensive automated test suites.

**Architecture:** A cohesive cross-platform architecture where React 19 + Tailwind CSS frontend dynamically adapts to mobile (<768px with safe-area insets, bottom navigation, and 48px tap targets) and desktop (multi-column, collapsible sidebar, keyboard shortcuts). The backend is an Express 5 + SQLite database architecture with layered security middleware: device classification, token-bucket & sliding-window rate limiters, honeypot verification, RLS access control, atomic quota meters, and AES-256 disaster recovery.

**Tech Stack:** React 19, Tailwind CSS v4, Lucide React, Leaflet, Node.js v22 (`node:sqlite`, `node:crypto`, `node:test`, `node:assert`), Express v5, `bcryptjs` (cost factor 12), `jsonwebtoken`, `dotenv`.

---

## Global Constraints

- Never hardcode private API keys, database credentials, or secret salts in frontend source files or bundle outputs.
- Never use client-exposed environment variable prefixes (`VITE_`, `NEXT_PUBLIC_`) for sensitive private secrets.
- Enforce minimum 48x48px touch targets and safe-area inset padding on mobile viewports (< 768px).
- Enforce strict parameterization on all SQL queries; zero raw string interpolation or concatenated queries.
- Password hashing must use bcrypt with a minimum work cost factor of 12.
- Password reset tokens must be 32 cryptographically random bytes with only SHA-256 stored in DB, expiring in 15 minutes.
- Rate limiting must strictly enforce max 5 auth attempts per 15 minutes per IP/account with exponential lockout, and 60 req/min token bucket on general APIs.
- Automated backups must be AES-256 encrypted with SHA-256 checksums and automated 7-daily, 4-weekly, 6-monthly retention.
- All code must be complete and production-ready with zero placeholder stubs or `TODO` shortcuts.

---

## Directory Structure Plan

```text
goods-transport-app/
├── .env.example                     # Environment template with safe placeholders
├── .gitignore                       # Explicitly ignores .env, .db, .enc, backups
├── server/
│   ├── config/
│   │   ├── env.js                   # Validates and exports validated environment secrets
│   │   └── securityConfig.js        # Security policies, rate limits, quota tiers
│   ├── db/
│   │   ├── database.js              # SQLite connection, migration runner, RLS helpers
│   │   ├── schema.sql               # Normalized tables: users, sessions, quotas, events, orders
│   │   └── accessControl.js         # Row-Level Security and ownership verification
│   ├── middleware/
│   │   ├── authenticate.js          # JWT & session verification, token refresh
│   │   ├── deviceDetector.js        # UA + Client Hints + IP device classifier
│   │   ├── rateLimiter.js           # Sliding window auth + token bucket general limiter
│   │   ├── botProtection.js         # Honeypot validation + Turnstile/reCAPTCHA verifier
│   │   ├── quotaMiddleware.js       # Atomic quota verification and increment
│   │   ├── validator.js             # Strict schema validation & payload sanitization
│   │   └── telemetryMiddleware.js   # Request latency, error rate, and route metrics
│   ├── services/
│   │   ├── authService.js           # Password hash, login, session registry, reset workflow
│   │   ├── notificationService.js   # Security alert dispatcher (new device, password change)
│   │   ├── backupService.js         # AES-256 encrypted dumps, retention rotation, restore
│   │   ├── quotaService.js          # Quota balance, tier adjustments, reset schedules
│   │   ├── analyticsService.js      # Percentile latencies (p50, p95, p99), DAU, telemetry
│   │   └── proxyService.js          # Authenticated server-side proxy for 3rd-party APIs
│   ├── routes/
│   │   ├── authRoutes.js            # Login, register, logout, password reset, session list
│   │   ├── sessionRoutes.js         # Active devices management & remote revocation
│   │   ├── quotaRoutes.js           # Usage metrics & quota status
│   │   ├── analyticsRoutes.js       # Admin protected telemetry & KPI dashboards
│   │   ├── proxyRoutes.js           # Geocoding, reverse-geo, postal lookup proxy
│   │   └── orderRoutes.js           # Hardened RLS-protected logistics order workflows
│   ├── index.js                     # Hardened Express server entry point
│   └── scripts/
│       ├── runBackup.js             # Standalone CLI backup runner
│       └── restoreBackup.js         # Standalone CLI restore runner
├── src/
│   ├── services/
│   │   ├── apiClient.js             # Unified Axios/Fetch client with auto-session headers
│   │   ├── authClient.js            # Frontend auth & session management
│   │   └── analyticsClient.js       # Client performance and error telemetry
│   ├── context/
│   │   ├── AppContext.jsx           # Unified application state + user + logistics
│   │   └── AuthContext.jsx          # Dedicated auth, session, and quota provider
│   ├── hooks/
│   │   ├── useDeviceType.js         # Responsive breakpoint & client hint hook
│   │   └── useKeyboardShortcuts.js  # Desktop power shortcuts (Ctrl+K, Esc, tabs)
│   ├── components/
│   │   ├── layout/
│   │   │   ├── AppLayout.jsx        # Dual-platform frame (Mobile Bottom Nav vs Desktop Sidebar)
│   │   │   ├── MobileBottomNav.jsx  # Touch-friendly bottom tabs with safe-area insets
│   │   │   ├── DesktopSidebar.jsx   # Collapsible sidebar with hover states & badges
│   │   │   └── TopBar.jsx           # Global search, role toggle, notification bell
│   │   ├── security/
│   │   │   ├── HoneypotField.jsx    # Invisible anti-bot decoy fields
│   │   │   ├── ActiveDevicesList.jsx # Device manager with remote revocation
│   │   │   ├── QuotaUsageMeter.jsx  # Visual usage bar with 80% / 100% threshold warnings
│   │   │   └── PasswordResetModal.jsx # Secure 2-step token recovery modal
│   │   └── analytics/
│   │       └── AdminAnalyticsDashboard.jsx # Protected metrics dashboard
│   ├── pages/
│   │   ├── AuthPage.jsx             # Unified Login/Register with Honeypot & Bot check
│   │   ├── SettingsPage.jsx         # Devices, security notifications, quota info
│   │   └── AdminDashboardPage.jsx   # Admin telemetry, latency graphs, security logs
└── tests/
    ├── deviceDetection.test.js
    ├── secretIsolation.test.js
    ├── databaseSecurity.test.js
    ├── rateLimiting.test.js
    ├── passwordReset.test.js
    ├── backupRecovery.test.js
    ├── quotaEnforcement.test.js
    └── analytics.test.js
```

---

## Execution Phases & Tasks

### Phase 1: Environment, Configuration, and Secret Isolation
- [ ] Task 1.1: Create `.env.example`, `.env`, and update `.gitignore` to lock all secrets.
- [ ] Task 1.2: Implement `server/config/env.js` with startup validation that halts on missing or invalid secrets.
- [ ] Task 1.3: Build `server/services/proxyService.js` and `server/routes/proxyRoutes.js` to route all external geocoding and postal requests through the server.
- [ ] Task 1.4: Write `tests/secretIsolation.test.js` to assert zero secrets in client bundles and valid proxy isolation.

### Phase 2: Normalized Database Schema & Row-Level Security
- [ ] Task 2.1: Author `server/db/schema.sql` defining `users`, `user_sessions`, `user_quotas`, `analytics_events`, `password_resets`, and `orders`.
- [ ] Task 2.2: Implement `server/db/database.js` with WAL mode, parameterized prepared statements, and migration bootstrap.
- [ ] Task 2.3: Implement `server/db/accessControl.js` providing Row-Level Security (RLS) enforcement rules.
- [ ] Task 2.4: Write `tests/databaseSecurity.test.js` verifying strict parameterization, ownership enforcement, and cross-user read/write denial.

### Phase 3: Device-Aware Authentication & Session Registry
- [ ] Task 3.1: Implement `server/middleware/deviceDetector.js` parsing User-Agent, `Sec-CH-UA*` Client Hints, and IP geolocation metadata.
- [ ] Task 3.2: Implement `server/services/authService.js` with bcrypt (cost 12), JWT creation, session registration in `user_sessions`, and session revocation.
- [ ] Task 3.3: Implement `server/services/notificationService.js` dispatching alerts for unrecognized device types and locations.
- [ ] Task 3.4: Implement `server/routes/authRoutes.js` and `server/routes/sessionRoutes.js`.
- [ ] Task 3.5: Write `tests/deviceDetection.test.js` verifying mobile vs tablet vs desktop classification and remote revocation.

### Phase 4: Anti-Bot Protection & Multi-Tier Rate Limiting
- [ ] Task 4.1: Implement `server/middleware/rateLimiter.js` with sliding-window auth limiter (5 req/15min) and token-bucket API limiter (60 req/min).
- [ ] Task 4.2: Implement `server/middleware/botProtection.js` with hidden honeypot validation and bot token checks.
- [ ] Task 4.3: Implement payload limits (1MB), timeout guards (15s), and strict input sanitization.
- [ ] Task 4.4: Write `tests/rateLimiting.test.js` asserting HTTP 429, `Retry-After`, lockout cooldowns, and honeypot rejection.

### Phase 5: Cryptographic Password Reset Workflow
- [ ] Task 5.1: Implement 32-byte cryptographic token generator and SHA-256 hashing in `server/services/authService.js`.
- [ ] Task 5.2: Implement reset endpoints in `server/routes/authRoutes.js` with account enumeration prevention and 15-minute expiration.
- [ ] Task 5.3: Ensure password reset revokes all active sessions in `user_sessions` and sends confirmation alert.
- [ ] Task 5.4: Write `tests/passwordReset.test.js` testing expiration, single-use enforcement, and session revocation.

### Phase 6: Automated Encrypted Backups & Disaster Recovery
- [ ] Task 6.1: Implement `server/services/backupService.js` with AES-256-GCM encryption and SHA-256 checksumming.
- [ ] Task 6.2: Implement retention policy scheduler (7 daily, 4 weekly, 6 monthly).
- [ ] Task 6.3: Implement `server/scripts/restoreBackup.js` with checksum verification and SQLite integrity verification.
- [ ] Task 6.4: Write `tests/backupRecovery.test.js` testing backup creation, tamper detection, and successful restoration.

### Phase 7: Per-User Usage Quotas & Enforcement Middleware
- [ ] Task 7.1: Implement `server/services/quotaService.js` and `server/middleware/quotaMiddleware.js` for atomic counter checks.
- [ ] Task 7.2: Add quota status API route returning consumed requests, limits, and reset timestamp.
- [ ] Task 7.3: Write `tests/quotaEnforcement.test.js` verifying request blocking on limit exhaustion and 80%/100% notification flags.

### Phase 8: Privacy-Compliant Analytics & Admin Telemetry Dashboard
- [ ] Task 8.1: Implement `server/services/analyticsService.js` and `server/middleware/telemetryMiddleware.js` computing p50/p95/p99 latency.
- [ ] Task 8.2: Implement protected admin analytics API (`/api/analytics/summary`).
- [ ] Task 8.3: Write `tests/analytics.test.js` verifying metric aggregations and latency percentiles.

### Phase 9: Cross-Platform Mobile & Desktop UI Implementation
- [ ] Task 9.1: Build `src/services/apiClient.js` and `src/context/AuthContext.jsx` with shared state and token storage.
- [ ] Task 9.2: Build `src/components/layout/AppLayout.jsx`, `MobileBottomNav.jsx`, and `DesktopSidebar.jsx` with keyboard shortcuts.
- [ ] Task 9.3: Build `src/components/security/ActiveDevicesList.jsx` and `PasswordResetModal.jsx`.
- [ ] Task 9.4: Build `src/components/security/QuotaUsageMeter.jsx` displaying real-time quota status and warnings.
- [ ] Task 9.5: Build `src/components/analytics/AdminAnalyticsDashboard.jsx`.
- [ ] Task 9.6: Update `src/App.jsx` to integrate responsive layout, active devices, quota meters, and admin dashboard into existing workflows.

### Phase 10: End-to-End Test Execution & Production Verification
- [ ] Task 10.1: Run all test suites: `node --test tests/*.test.js`.
- [ ] Task 10.2: Run production build `npm run build` and verify bundle cleanliness.
- [ ] Task 10.3: Start backend server and frontend client, validating end-to-end functionality.
