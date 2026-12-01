import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';

import { env } from '../server/config/env.js';
import { appDb } from '../server/db/database.js';
import { getPaymentDb } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL } from '../server/payments_dist/db/migrate.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import { authRouter } from '../server/routes/authRoutes.js';
import { quotaRouter } from '../server/routes/quotaRoutes.js';
import { orderRouter } from '../server/routes/orderRoutes.js';
import { trackingRouter } from '../server/routes/trackingRoutes.js';
import { dispatchRouter } from '../server/routes/dispatchRoutes.js';
import { paymentRouter } from '../server/routes/paymentRoutes.js';
import { upiRouter } from '../server/routes/upiRoutes.js';
import { marketplacePaymentRouter } from '../server/routes/marketplacePaymentRoutes.js';
import { DemoPaymentAdapter } from '../server/services/payments/demoPaymentAdapter.js';
import { proxyRouter } from '../server/routes/proxyRoutes.js';
import { AuthService } from '../server/services/authService.js';
import { upiService } from '../server/services/upiService.js';
import { getTrackingGateway } from '../server/services/trackingGateway.js';

const rootDir = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

async function apiReq(baseUrl, pathname, { method = 'GET', token = null, body = null, rawBody = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (rawBody !== null || body !== null) {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
  }
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: rawBody !== null ? rawBody : body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: response.status, data, headers: response.headers };
}

function makeSignedToken(user) {
  const sessionId = `sess-qa-${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, is_revoked)
     VALUES (?, ?, 'desktop', 'Windows', 'RegressionSuite', '127.0.0.1', 0)`,
    [sessionId, user.id]
  );
  return jwt.sign({ userId: user.id, sessionId, role: user.role, email: user.email }, env.JWT_SECRET, {
    expiresIn: '1h',
  });
}

describe('Comprehensive Regression Suite for QA Bug Report (BUG-001 through BUG-022)', () => {
  let httpServer;
  let baseUrl;
  const createdUsers = [];
  const createdOrders = [];
  const suffix = Date.now();

  let customerA;
  let customerAToken;
  let customerB;
  let customerBToken;
  let driverUser;
  let driverToken;
  let adminUser;
  let adminToken;

  before(async () => {
    const payDb = getPaymentDb();
    runPaymentMigrations(payDb);
    const orchestrator = new PaymentOrchestrator({ db: payDb });

    const app = express();
    app.use(
      express.json({
        verify: (req, _res, buf) => {
          req.rawBodyBuffer = buf;
          req.rawBody = buf.toString('utf8');
        },
      })
    );
    app.use((req, _res, next) => {
      req.deviceInfo = {
        deviceType: 'desktop',
        osName: 'Windows',
        clientName: 'RegressionRunner',
        ipAddress: '127.0.0.1',
      };
      next();
    });

    app.use('/api/auth', authRouter);
    app.use('/api/quota', quotaRouter);
    app.use('/api/orders', orderRouter);
    app.use('/api/tracking', trackingRouter);
    app.use('/api/dispatch', dispatchRouter);
    app.use('/api/payments', paymentRouter);
    app.use('/api/payments/marketplace', marketplacePaymentRouter);
    app.use('/api/v1/payments/upi', upiRouter);
    app.use('/api/proxy', proxyRouter);
    app.use('/api/v1', createPaymentV1Router({ db: payDb, orchestrator }));

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;

    customerA = await AuthService.registerUser({
      name: 'QA Cust A',
      email: `qa-cust-a-${suffix}@example.com`,
      phone: '+919800000001',
      password: 'Password123!',
      role: 'customer',
    });
    createdUsers.push(customerA.id);
    customerAToken = makeSignedToken(customerA);

    customerB = await AuthService.registerUser({
      name: 'QA Cust B',
      email: `qa-cust-b-${suffix}@example.com`,
      phone: '+919800000002',
      password: 'Password123!',
      role: 'customer',
    });
    createdUsers.push(customerB.id);
    customerBToken = makeSignedToken(customerB);

    driverUser = await AuthService.registerUser({
      name: 'QA Driver',
      email: `qa-drv-${suffix}@example.com`,
      phone: '+919800000003',
      password: 'Password123!',
      role: 'driver',
      upiId: '9800000003@ybl',
    });
    createdUsers.push(driverUser.id);
    driverToken = makeSignedToken(driverUser);

    const adminId = `usr-qa-admin-${suffix}`;
    appDb.execute(
      `INSERT INTO users (id, name, email, phone, password_hash, role, is_active)
       VALUES (?, 'QA Admin', ?, '+919800000009', 'hash', 'admin', 1)`,
      [adminId, `qa-admin-${suffix}@example.com`]
    );
    appDb.execute(
      `INSERT INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit)
       VALUES (?, ?, 'enterprise', CURRENT_TIMESTAMP, ?, 0, 100000)`,
      [`qta-${adminId}`, adminId, new Date(Date.now() + 86400000).toISOString()]
    );
    adminUser = { id: adminId, email: `qa-admin-${suffix}@example.com`, role: 'admin' };
    createdUsers.push(adminId);
    adminToken = makeSignedToken(adminUser);
  });

  after(async () => {
    try {
      getTrackingGateway().close();
    } catch {
      // ignore
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  test('BUG-001 & BUG-002: Blocks admin self-registration/OAuth role escalation and keeps reset tokens out of HTTP JSON', async () => {
    const regAdmin = await apiReq(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Attacker Admin',
        email: `evil-admin-${suffix}@example.com`,
        phone: '+919811111111',
        password: 'Password123!',
        role: 'admin',
      },
    });
    assert.equal(regAdmin.status, 403);

    const oauthStartAdmin = await fetch(`${baseUrl}/api/auth/google/start?role=admin`, { redirect: 'manual' });
    assert.equal(oauthStartAdmin.status, 403);

    const oauthPostAdmin = await apiReq(baseUrl, '/api/auth/google', {
      method: 'POST',
      body: { idToken: 'fake_tok', role: 'admin' },
    });
    assert.equal(oauthPostAdmin.status, 403);

    const resetReq = await apiReq(baseUrl, '/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: customerA.email },
    });
    assert.equal(resetReq.status, 200);
    assert.equal(resetReq.data.testToken, undefined);

    const authPageSrc = readSrc('src/pages/AuthPage.jsx');
    assert.match(authPageSrc, /\{!isRegister && \(\s*<button[^>]*onClick=\{\(\) => setRole\('admin'\)\}/);
    const resetModalSrc = readSrc('src/components/security/PasswordResetModal.jsx');
    assert.doesNotMatch(resetModalSrc, /testToken/);
  });

  test('BUG-005, BUG-010, BUG-011, BUG-012, BUG-013, BUG-019: Driver tier, GPS online guard, order pricing, FSM, FK telemetry, and re-dispatch', async () => {
    // BUG-013: Cannot go Online without valid GPS coordinates
    const nullGpsOnline = await apiReq(baseUrl, '/api/tracking/driver-status', {
      method: 'POST',
      token: driverToken,
      body: { isOnline: true, latitude: null, longitude: null, vehicleTier: 'tier_2_mini_van' },
    });
    assert.equal(nullGpsOnline.status, 400);
    assert.equal(nullGpsOnline.data.code, 'GPS_COORDS_REQUIRED');

    // BUG-005: Driver sets vehicleTier=tier_2_mini_van with valid GPS -> nearby searches match Tier 2
    const goOnline = await apiReq(baseUrl, '/api/tracking/driver-status', {
      method: 'POST',
      token: driverToken,
      body: { isOnline: true, latitude: 17.3855, longitude: 78.487, vehicleTier: 'tier_2_mini_van' },
    });
    assert.equal(goOnline.status, 200);
    assert.equal(goOnline.data.vehicleTier, 'tier_2_mini_van');
    assert.equal(goOnline.data.vehicle.max_weight_kg, 500);

    const nearbyTier2 = await apiReq(
      baseUrl,
      '/api/dispatch/vehicles/nearby?lat=17.385&lng=78.4867&radiusKm=10&tier=tier_2_mini_van'
    );
    assert.equal(nearbyTier2.status, 200);
    assert.ok(nearbyTier2.data.data.some((v) => v.driver_id === driverUser.id));

    // BUG-010: Negative price & bike overweight rejections + server authoritative fare
    const badPrice = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Point A',
        pickup_lat: 17.385,
        pickup_lng: 78.4867,
        drop_address: 'Point B',
        drop_lat: 17.44,
        drop_lng: 78.348,
        weight_kg: 5,
        vehicle_type: 'tier_1_bike',
        total_price: -50,
        distance_km: 10,
      },
    });
    assert.equal(badPrice.status, 400);

    const overweight = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Point A',
        pickup_lat: 17.385,
        pickup_lng: 78.4867,
        drop_address: 'Point B',
        drop_lat: 17.44,
        drop_lng: 78.348,
        weight_kg: 5000,
        vehicle_type: 'tier_1_bike',
        total_price: 200,
        distance_km: 10,
      },
    });
    assert.equal(overweight.status, 422);

    const createOrder1 = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Abids, Hyderabad',
        pickup_lat: 17.385,
        pickup_lng: 78.4867,
        drop_address: 'Madhapur, Hyderabad',
        drop_lat: 17.448,
        drop_lng: 78.391,
        weight_kg: 100,
        vehicle_type: 'tier_2_mini_van',
        total_price: 1, // Attempt client underpricing -> must be ignored in favor of server fare
        distance_km: 10,
      },
    });
    assert.equal(createOrder1.status, 201);
    const order1 = createOrder1.data.data;
    createdOrders.push(order1.id);
    // Tier 2: 120 base + 10*18 + (100-50)*3 = 120 + 180 + 150 = 450
    assert.equal(order1.total_price, 450);

    // BUG-019: Server-side redispatch on unassigned pending order
    const redisp = await apiReq(baseUrl, `/api/orders/${order1.id}/redispatch`, {
      method: 'POST',
      token: customerAToken,
    });
    assert.equal(redisp.status, 200);

    // BUG-012: Customer cannot transition status to in_transit directly
    const custTransit = await apiReq(baseUrl, `/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      token: customerAToken,
      body: { status: 'in_transit' },
    });
    assert.equal(custTransit.status, 403);

    // Create second order to verify single-active-order lock + cancel trip sync
    const createOrder2 = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Koti, Hyderabad',
        pickup_lat: 17.385,
        pickup_lng: 78.4867,
        drop_address: 'Jubilee Hills, Hyderabad',
        drop_lat: 17.432,
        drop_lng: 78.407,
        weight_kg: 80,
        vehicle_type: 'tier_2_mini_van',
        distance_km: 8,
      },
    });
    assert.equal(createOrder2.status, 201);
    const order2 = createOrder2.data.data;
    createdOrders.push(order2.id);

    const acc1 = await apiReq(baseUrl, `/api/orders/${order1.id}/accept`, {
      method: 'POST',
      token: driverToken,
    });
    assert.equal(acc1.status, 200);
    assert.ok(acc1.data.data.tripId);
    assert.ok(acc1.data.data.driverDetails.vehicleId);

    // Accepting second concurrent active order must reject 409
    const acc2 = await apiReq(baseUrl, `/api/orders/${order2.id}/accept`, {
      method: 'POST',
      token: driverToken,
    });
    assert.equal(acc2.status, 409);
    assert.equal(acc2.data.code, 'DRIVER_ALREADY_HAS_ACTIVE_ORDER');

    // Driver starts transit on order1 -> cancelling in_transit fails 409
    const goTransit = await apiReq(baseUrl, `/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      token: driverToken,
      body: { status: 'in_transit' },
    });
    assert.equal(goTransit.status, 200);

    const cancelTransit = await apiReq(baseUrl, `/api/orders/${order1.id}/cancel`, {
      method: 'POST',
      token: customerAToken,
    });
    assert.equal(cancelTransit.status, 409);

    // BUG-011: Sending telemetry with order.id and drv-<driverId> safely resolves FKs & persists breadcrumbs
    const gw = getTrackingGateway();
    await gw.ingestTelemetry({
      vehicle_id: `drv-${driverUser.id}`,
      trip_id: order1.id,
      latitude: 17.4,
      longitude: 78.45,
      heading: 30,
      speed_kmh: 28,
      accuracy_m: 8,
      timestamp: Date.now(),
    });
    const flushed = gw.flushBreadcrumbsToDatabase();
    assert.ok(flushed >= 1);
    const crumbs = appDb.query('SELECT * FROM trip_breadcrumbs WHERE trip_id = ?', [order1.id]);
    assert.ok(crumbs.length >= 1);

    // Complete order1 -> revert delivered->pending blocked 409
    const comp1 = await apiReq(baseUrl, `/api/orders/${order1.id}/complete`, {
      method: 'POST',
      token: driverToken,
      body: { trigger: 'driver_manual' },
    });
    assert.equal(comp1.status, 200);

    const revert = await apiReq(baseUrl, `/api/orders/${order1.id}/status`, {
      method: 'PATCH',
      token: driverToken,
      body: { status: 'pending' },
    });
    assert.equal(revert.status, 409);

    // BUG-003: Card v1 PaymentIntent + atomic order settle-card settlement
    const tokRes = await apiReq(baseUrl, '/api/v1/vault/tokenize', {
      method: 'POST',
      headers: { 'X-API-Key': SANDBOX_API_KEY_FULL },
      body: { cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' },
    });
    assert.equal(tokRes.status, 201);

    const piRes = await apiReq(baseUrl, '/api/v1/payment-intents', {
      method: 'POST',
      headers: { 'X-API-Key': SANDBOX_API_KEY_FULL, 'Idempotency-Key': `qa-pi-${suffix}` },
      body: {
        amountMinor: String(order1.total_price * 100),
        currency: 'INR',
        captureMethod: 'automatic',
        metadata: { order_id: order1.id },
      },
    });
    assert.equal(piRes.status, 201);

    const confRes = await apiReq(baseUrl, `/api/v1/payment-intents/${piRes.data.data.id}/confirm`, {
      method: 'POST',
      headers: { 'X-API-Key': SANDBOX_API_KEY_FULL, 'Idempotency-Key': `qa-conf-${suffix}` },
      body: { paymentToken: tokRes.data.data.vaultToken, ipCountryCode: 'IN' },
    });
    assert.equal(confRes.status, 200);
    assert.equal(confRes.data.data.status, 'captured');

    // Trying to settle order2 using order1's paymentIntent MUST fail 403/409
    const mismatchedSettle = await apiReq(baseUrl, `/api/orders/${order2.id}/settle-card`, {
      method: 'POST',
      token: customerAToken,
      body: { paymentIntentId: piRes.data.data.id },
    });
    assert.equal(mismatchedSettle.status, 409); // order2 not completed yet -> 409

    const settleRes = await apiReq(baseUrl, `/api/orders/${order1.id}/settle-card`, {
      method: 'POST',
      token: customerAToken,
      body: { paymentIntentId: piRes.data.data.id },
    });
    assert.equal(settleRes.status, 200);
    assert.equal(settleRes.data.data.paymentStatus, 'PAID');
    assert.equal(settleRes.data.data.jobStatus, 'PAID');

    // Cancel pending order2 cleanly
    const cancelPending = await apiReq(baseUrl, `/api/orders/${order2.id}/cancel`, {
      method: 'POST',
      token: customerAToken,
    });
    assert.equal(cancelPending.status, 200);
  });

  test('BUG-006, BUG-007, BUG-008, BUG-009, BUG-014, BUG-015: IDOR, SSE auth, quota billing gate, rawBodyBuffer webhook, rate limit order', async () => {
    // Completed ride setup for UPI & Payment Record IDOR tests
    const ordRes = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Banjara Hills',
        pickup_lat: 17.415,
        pickup_lng: 78.434,
        drop_address: 'Begumpet',
        drop_lat: 17.444,
        drop_lng: 78.468,
        weight_kg: 10,
        vehicle_type: 'tier_1_bike',
        distance_km: 5,
      },
    });
    assert.equal(ordRes.status, 201);
    const ord = ordRes.data.data;

    await apiReq(baseUrl, `/api/orders/${ord.id}/accept`, { method: 'POST', token: driverToken }).then((mismatch) => {
      // Driver was switched to tier_2_mini_van in subtest 2 -> must reject tier_1_bike accept (409 VEHICLE_TIER_MISMATCH)
      assert.equal(mismatch.status, 409);
      assert.equal(mismatch.data.code, 'VEHICLE_TIER_MISMATCH');
    });
    const resetTier = await apiReq(baseUrl, '/api/tracking/driver-status', {
      method: 'POST',
      token: driverToken,
      body: { isOnline: true, latitude: 17.385, longitude: 78.4867, vehicleTier: 'tier_1_bike' },
    });
    assert.equal(resetTier.status, 200);
    const accOk = await apiReq(baseUrl, `/api/orders/${ord.id}/accept`, { method: 'POST', token: driverToken });
    assert.equal(accOk.status, 200);
    const compOk = await apiReq(baseUrl, `/api/orders/${ord.id}/complete`, {
      method: 'POST',
      token: driverToken,
      body: { trigger: 'driver_manual' },
    });
    assert.equal(compOk.status, 200);

    // BUG-011: Tracking trip & telemetry IDOR blocked for unrelated customers
    const otherTrack = await apiReq(baseUrl, `/api/tracking/trip/${ord.id}`, { token: customerBToken });
    assert.equal(otherTrack.status, 403);
    const ownerTrack = await apiReq(baseUrl, `/api/tracking/trip/${ord.id}`, { token: customerAToken });
    assert.equal(ownerTrack.status, 200);

    // BUG-006: Encrypted payment record IDOR blocked
    const payInt = await apiReq(baseUrl, '/api/payments/intent', {
      method: 'POST',
      token: customerAToken,
      body: {
        order_id: ord.id,
        amount_cents: ord.total_price * 100,
        currency: 'INR',
        payment_rail: 'upi',
        payment_processor: 'stripe',
        idempotency_key: `idem-payrec-${suffix}`,
      },
    });
    assert.equal(payInt.status, 201);
    const paymentId = payInt.data.data.id;

    const custBReadsRec = await apiReq(baseUrl, `/api/payments/record/${paymentId}`, {
      token: customerBToken,
    });
    assert.equal(custBReadsRec.status, 403);

    const custAReadsRec = await apiReq(baseUrl, `/api/payments/record/${paymentId}`, {
      token: customerAToken,
    });
    assert.equal(custAReadsRec.status, 200);

    // BUG-007 & BUG-008: Marketplace payment order IDOR + legacy direct-driver UPI disabled
    const mpInit = await apiReq(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerAToken,
      headers: {
        'Idempotency-Key': `qa-mp-${suffix}`,
      },
      body: { order_id: ord.id },
    });
    assert.equal(mpInit.status, 201);
    const gwOrderId = mpInit.data.data.gatewayOrderId;

    const otherOrderPay = await apiReq(baseUrl, `/api/payments/marketplace/order/${ord.id}`, {
      token: customerBToken,
    });
    assert.equal(otherOrderPay.status, 403);

    const legacyUpiInit = await apiReq(baseUrl, '/api/v1/payments/upi/initiate', {
      method: 'POST',
      token: customerAToken,
      body: { order_id: ord.id },
    });
    assert.equal(legacyUpiInit.status, 410);

    // BUG-014: Pretty-printed multi-line JSON Cashfree/Demo webhook verifies cleanly with rawBodyBuffer
    const demoAdapter = new DemoPaymentAdapter();
    const prettyWebhookObj = {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_id: `qa_evt_${suffix}`,
      data: {
        order: { order_id: gwOrderId, order_amount: ord.total_price, order_currency: 'INR' },
        payment: { cf_payment_id: `cf_qa_${suffix}`, payment_amount: ord.total_price, payment_status: 'SUCCESS' },
      },
    };
    const prettyWebhookBody = JSON.stringify(prettyWebhookObj, null, 2);
    const webhookTs = String(Date.now());
    const mpSig = crypto
      .createHmac('sha256', process.env.SESSION_SECRET || env.SESSION_SECRET)
      .update(`${webhookTs}${prettyWebhookBody}`)
      .digest('base64');
    const webhookRes = await apiReq(baseUrl, '/api/payments/marketplace/webhook/cashfree', {
      method: 'POST',
      headers: {
        'x-webhook-signature': mpSig,
        'x-webhook-timestamp': webhookTs,
        'Content-Type': 'application/json',
      },
      rawBody: prettyWebhookBody,
    });
    assert.equal(webhookRes.status, 200);
    assert.equal(webhookRes.data.success, true);
    assert.equal(webhookRes.data.data.paymentStatus, 'PAID');
    assert.ok(demoAdapter);

    // BUG-009: Non-admin quota self-upgrade blocked 402 without verified payment, allowed for admin
    const freeSelfUpgrade = await apiReq(baseUrl, '/api/quota/upgrade', {
      method: 'POST',
      token: customerAToken,
      body: { tier: 'enterprise' },
    });
    assert.equal(freeSelfUpgrade.status, 402);

    const adminQuotaUpgrade = await apiReq(baseUrl, '/api/quota/upgrade', {
      method: 'POST',
      token: adminToken,
      body: { tier: 'standard', userId: customerB.id },
    });
    assert.equal(adminQuotaUpgrade.status, 200);
    assert.equal(adminQuotaUpgrade.data.data.tier, 'standard');

    // BUG-015: Payment routes run authenticateToken BEFORE rateLimiter -> unauthenticated gets 401 never 429
    for (let i = 0; i < 6; i++) {
      const unauthPay = await apiReq(baseUrl, '/api/payments/marketplace/initiate', {
        method: 'POST',
        body: { order_id: ord.id },
      });
      assert.equal(unauthPay.status, 401);
    }
  });

  test('BUG-004, BUG-016, BUG-017, BUG-018, BUG-019, BUG-020, BUG-021, BUG-022: Wallet ledger, frontend contracts, DB demo UPI backfill & legacy cleanup', async () => {
    // BUG-004 & BUG-016: Atomic ledger-backed wallet + canonical breakdown instead of zero selectedVehicle
    const paymentSrc = readSrc('src/pages/Payment.jsx');
    assert.match(paymentSrc, /id:\s*'wallet'/);
    assert.match(paymentSrc, /CANONICAL_VEHICLE_TIERS/);
    assert.match(paymentSrc, /settle-card/);

    // BUG-004 Live backend wallet test: insufficient balance (402) -> topup -> pay -> PAID
    const walOrdRes = await apiReq(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerAToken,
      body: {
        pickup_address: 'Jubilee Hills',
        pickup_lat: 17.4326,
        pickup_lng: 78.4071,
        drop_address: 'Gachibowli',
        drop_lat: 17.4401,
        drop_lng: 78.3489,
        weight_kg: 12,
        vehicle_type: 'tier_1_bike',
        distance_km: 8,
      },
    });
    assert.equal(walOrdRes.status, 201);
    const walOrd = walOrdRes.data.data;
    assert.equal(
      (await apiReq(baseUrl, `/api/orders/${walOrd.id}/accept`, { method: 'POST', token: driverToken })).status,
      200
    );
    assert.equal(
      (await apiReq(baseUrl, `/api/orders/${walOrd.id}/complete`, { method: 'POST', token: driverToken })).status,
      200
    );

    const lowWal = await apiReq(baseUrl, '/api/payments/wallet/pay', {
      method: 'POST',
      token: customerAToken,
      body: { order_id: walOrd.id },
    });
    assert.equal(lowWal.status, 402);

    const topupRes = await apiReq(baseUrl, '/api/payments/wallet/topup', {
      method: 'POST',
      token: customerAToken,
      body: { amount_rupees: walOrd.total_price + 100 },
    });
    assert.equal(topupRes.status, 201);

    const walPayRes = await apiReq(baseUrl, '/api/payments/wallet/pay', {
      method: 'POST',
      token: customerAToken,
      body: { order_id: walOrd.id, idempotency_key: `idem-wal-${suffix}` },
    });
    assert.equal(walPayRes.status, 200);
    assert.equal(walPayRes.data.data.order.payment_status, 'PAID');
    assert.equal(walPayRes.data.data.wallet.balancePaise, 10000);

    // BUG-016: /api/dispatch/quote parity with server quote
    const dispatchQuoteRes = await apiReq(baseUrl, '/api/dispatch/quote', {
      method: 'POST',
      token: customerAToken,
      body: {
        origin_lat: 17.385,
        origin_lng: 78.4867,
        drop_lat: 17.44,
        drop_lng: 78.348,
        cargo_weight_kg: 12,
      },
    });
    assert.equal(dispatchQuoteRes.status, 200);
    assert.equal(dispatchQuoteRes.data.pricingQuote.gstPaise, 0);

    // BUG-017: URL sync & popstate recovery in App.jsx
    const appSrc = readSrc('src/App.jsx');
    assert.match(appSrc, /window\.history\.pushState/);
    assert.match(appSrc, /addEventListener\('popstate'/);

    // BUG-018: Mobile popover clamping, h-dvh & responsive portal.css
    const searchInputSrc = readSrc('src/components/LocationSearchInput.jsx');
    assert.match(searchInputSrc, /viewportW/);
    assert.doesNotMatch(searchInputSrc, /rect\.bottom \+ window\.scrollY/);
    const layoutSrc = readSrc('src/components/layout/AppLayout.jsx');
    assert.match(layoutSrc, /h-dvh/);
    assert.match(layoutSrc, /SET_GLOBAL_SEARCH/);

    // BUG-019: Vite /ws proxy
    const viteSrc = readSrc('vite.config.js');
    assert.match(viteSrc, /'\/ws'/);
    assert.match(viteSrc, /ws:\s*true/);

    // BUG-020: Demo driver UPI backfilled on seedDemoAccounts()
    await AuthService.seedDemoAccounts();
    const demoDriver = appDb.queryOne("SELECT upi_id, phonepe_number FROM users WHERE email = 'driver@goodstransport.com'");
    assert.equal(demoDriver.upi_id, '9876543211@ybl');
    assert.equal(demoDriver.phonepe_number, '9876543211');

    // BUG-022: Unauthenticated proxy locked, dead index.html script removed, OrdersList safe address formatting, dead files removed
    const unauthProxy = await fetch(`${baseUrl}/api/proxy/search?q=Hyderabad`);
    assert.equal(unauthProxy.status, 401);

    const indexHtml = readSrc('index.html');
    assert.doesNotMatch(indexHtml, /accounts\.google\.com\/gsi\/client/);
    const ordersListSrc = readSrc('src/components/OrdersList.jsx');
    assert.match(ordersListSrc, /formatLocationAddress\(order\.pickup_address/);

    for (const deadFile of [
      'Untitled-1795283779708.n8n',
      'CustomerPortal.tsx',
      'src/pages/RoleSelection.jsx',
      'src/pages/VehicleSelection.jsx',
      'src/data/vehicles.js',
    ]) {
      assert.equal(fs.existsSync(path.join(rootDir, deadFile)), false, `Dead file ${deadFile} must be removed`);
    }
  });
});
