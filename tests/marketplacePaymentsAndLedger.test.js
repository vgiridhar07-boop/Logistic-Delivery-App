import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';

import { env, validateEnvironment } from '../server/config/env.js';
import { appDb } from '../server/db/database.js';
import { authRouter } from '../server/routes/authRoutes.js';
import { paymentRouter } from '../server/routes/paymentRoutes.js';
import { marketplacePaymentRouter } from '../server/routes/marketplacePaymentRoutes.js';
import { driverEarningsRouter } from '../server/routes/driverEarningsRoutes.js';
import { upiRouter } from '../server/routes/upiRoutes.js';
import {
  calculateCommissionSplit,
  commissionAndLedgerService,
} from '../server/services/payments/commissionAndLedgerService.js';
import { DemoPaymentAdapter } from '../server/services/payments/demoPaymentAdapter.js';
import { CashfreePaymentAdapter, getLiveCashfreePgConfig } from '../server/services/payments/cashfreePaymentAdapter.js';
import { getPaymentProvider } from '../server/services/payments/paymentProvider.js';

function signJwt(user) {
  const sessionId = `sess_mp_${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, is_revoked)
     VALUES (?, ?, 'desktop', 'Windows', 'MarketplaceTest', '127.0.0.1', 0)`,
    [sessionId, user.id]
  );
  return jwt.sign(
    { userId: user.id, id: user.id, sessionId, email: user.email, role: user.role },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

async function apiJson(baseUrl, pathname, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (body !== null) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('Marketplace Payments, Commission Ledger, Cashfree PG Adapter & Security Hardening', () => {
  let httpServer;
  let baseUrl;
  let customerA;
  let customerAToken;
  let driverA;
  let driverAToken;
  let driverB;
  let driverBToken;
  let adminUser;
  let adminToken;
  const suffix = Date.now();
  const createdUsers = [];
  const createdOrders = [];

  before(async () => {
    process.env.PAYMENT_MODE = 'DEMO';
    process.env.PLATFORM_COMMISSION_BPS = '1000';

    const app = express();
    app.use(express.json({
      verify: (req, _res, buf) => {
        req.rawBodyBuffer = buf;
      },
    }));
    app.use((req, _res, next) => {
      req.deviceInfo = { deviceType: 'desktop', osName: 'Windows', clientName: 'TestRunner', ipAddress: '127.0.0.1' };
      next();
    });
    app.use('/api/auth', authRouter);
    app.use('/api/payments', paymentRouter);
    app.use('/api/payments/marketplace', marketplacePaymentRouter);
    app.use('/api/driver/earnings', driverEarningsRouter);
    app.use('/api/v1/payments/upi', upiRouter);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

    customerA = { id: `mp_cust_a_${suffix}`, email: `mp-cust-a-${suffix}@example.com`, role: 'customer' };
    driverA = { id: `mp_drv_a_${suffix}`, email: `mp-drv-a-${suffix}@example.com`, role: 'driver' };
    driverB = { id: `mp_drv_b_${suffix}`, email: `mp-drv-b-${suffix}@example.com`, role: 'driver' };
    adminUser = { id: `mp_admin_${suffix}`, email: `mp-admin-${suffix}@example.com`, role: 'admin' };

    for (const u of [customerA, driverA, driverB, adminUser]) {
      appDb.execute(
        `INSERT INTO users (id, name, email, phone, password_hash, role)
         VALUES (?, ?, ?, '+919800000099', 'hash', ?)`,
        [u.id, u.id, u.email, u.role]
      );
      createdUsers.push(u.id);
    }

    customerAToken = signJwt(customerA);
    driverAToken = signJwt(driverA);
    driverBToken = signJwt(driverB);
    adminToken = signJwt(adminUser);
  });

  after(async () => {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    try {
      for (const ordId of createdOrders) {
        appDb.execute('DELETE FROM driver_payout_ledger WHERE internal_order_id = ?', [ordId]);
        appDb.execute(
          'DELETE FROM marketplace_payment_events WHERE payment_id IN (SELECT id FROM marketplace_payments WHERE internal_order_id = ?)',
          [ordId]
        );
        appDb.execute('DELETE FROM marketplace_payments WHERE internal_order_id = ?', [ordId]);
        appDb.execute('DELETE FROM encrypted_payment_records WHERE order_id = ?', [ordId]);
        appDb.execute('DELETE FROM orders WHERE id = ?', [ordId]);
      }
      for (const uid of createdUsers) {
        appDb.execute('DELETE FROM wallet_transactions WHERE user_id = ?', [uid]);
        appDb.execute('DELETE FROM wallets WHERE user_id = ?', [uid]);
        appDb.execute('DELETE FROM users WHERE id = ?', [uid]);
      }
    } catch {
      // Ignore cleanup errors on exit
    }
  });

  function insertCompletedOrder({ id, totalPriceRupees, driverId = driverA.id }) {
    const grossPaise = Math.round(totalPriceRupees * 100);
    appDb.execute(
      `INSERT INTO orders (
        id, user_id, driver_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
        total_price, gross_amount_paise, vehicle_type, distance_km, weight_kg, status, job_status, payment_status, completed_at
      ) VALUES (?, ?, ?, 'Madhapur, Hyderabad', 17.4486, 78.3908, 'Gachibowli, Hyderabad', 17.4401, 78.3489,
        ?, ?, 'tier_1_bike', 6.4, 15, 'delivered', 'COMPLETED', 'PAYMENT_PENDING', CURRENT_TIMESTAMP)`,
      [id, customerA.id, driverId, totalPriceRupees, grossPaise]
    );
    createdOrders.push(id);
    return grossPaise;
  }

  test('1. Integer-paise commission rounding preserves exact sum invariants (0%, 10%, 15.75%)', () => {
    const zeroSplit = calculateCommissionSplit(12345, 0);
    assert.equal(zeroSplit.commissionPaise, 0);
    assert.equal(zeroSplit.driverSharePaise, 12345);
    assert.equal(zeroSplit.commissionPaise + zeroSplit.driverSharePaise, 12345);

    for (const gross of [1, 3, 99, 999, 1005, 8999, 123456]) {
      const split10 = calculateCommissionSplit(gross, 1000);
      assert.equal(split10.commissionPaise + split10.driverSharePaise, gross);
      const splitOdd = calculateCommissionSplit(gross, 1575);
      assert.equal(splitOdd.commissionPaise + splitOdd.driverSharePaise, gross);
    }

    assert.throws(() => calculateCommissionSplit(0, 1000));
    assert.throws(() => calculateCommissionSplit(1000, -1));
    assert.throws(() => calculateCommissionSplit(1000, 10001));
  });

  test('2. Demo Checkout Flow: Failure -> Retry -> Success -> Idempotent Webhook Replay + Driver Earnings Ledger', async () => {
    const ordId = `ord_mp_flow_${suffix}`;
    insertCompletedOrder({ id: ordId, totalPriceRupees: 155 });

    // Step A: Initiate checkout attempt 1
    const init1 = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerAToken,
      headers: { 'Idempotency-Key': `mp_fail_try_${suffix}` },
      body: { order_id: ordId },
    });
    assert.equal(init1.status, 201);
    assert.equal(init1.data.data.isDemo, true);
    assert.equal(init1.data.data.grossAmountPaise, 15500);
    assert.equal(init1.data.data.commissionPaise, 1550);
    assert.equal(init1.data.data.driverSharePaise, 13950);

    // Step B: Simulate Failure
    const failRes = await apiJson(baseUrl, '/api/payments/marketplace/demo-action', {
      method: 'POST',
      token: customerAToken,
      body: { gateway_order_id: init1.data.data.gatewayOrderId, action: 'SIMULATE_FAILURE' },
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.data.paymentStatus, 'FAILED');

    // Verify 0 ledger entries after failed attempt
    const ledgerAfterFail = appDb.query('SELECT * FROM driver_payout_ledger WHERE internal_order_id = ?', [ordId]);
    assert.equal(ledgerAfterFail.length, 0);

    // Step C: Retry initiates fresh gatewayOrderId
    const init2 = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerAToken,
      headers: { 'Idempotency-Key': `mp_retry_ok_${suffix}` },
      body: { order_id: ordId },
    });
    assert.equal(init2.status, 201);
    assert.notEqual(init2.data.data.gatewayOrderId, init1.data.data.gatewayOrderId);

    // Step D: Simulate Success + Webhook Replay deduplication
    const successRes = await apiJson(baseUrl, '/api/payments/marketplace/demo-action', {
      method: 'POST',
      token: customerAToken,
      body: {
        gateway_order_id: init2.data.data.gatewayOrderId,
        action: 'SIMULATE_WEBHOOK_REPLAY',
        event_id: `evt_dup_${suffix}`,
      },
    });
    assert.equal(successRes.status, 200);
    assert.equal(successRes.data.data.paymentStatus, 'PAID');
    assert.equal(successRes.data.idempotentReplay, false);

    const replayRes = await apiJson(baseUrl, '/api/payments/marketplace/demo-action', {
      method: 'POST',
      token: customerAToken,
      body: {
        gateway_order_id: init2.data.data.gatewayOrderId,
        action: 'SIMULATE_WEBHOOK_REPLAY',
        event_id: `evt_dup_${suffix}`,
      },
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.idempotentReplay, true);

    const ledgerRows = appDb.query('SELECT * FROM driver_payout_ledger WHERE internal_order_id = ?', [ordId]);
    assert.equal(ledgerRows.length, 1, 'Webhook replay must never create duplicate ledger credits');
    assert.equal(ledgerRows[0].entry_type, 'EARNING_CREDIT');
    assert.equal(ledgerRows[0].driver_share_paise, 13950);
    assert.equal(ledgerRows[0].is_demo, 1);

    // Step E: Verify Driver Earnings Summary & History + IDOR isolation
    const earnSumA = await apiJson(baseUrl, '/api/driver/earnings/summary', { token: driverAToken });
    assert.equal(earnSumA.status, 200);
    assert.ok(earnSumA.data.data.netDriverEarningsPaise >= 13950);
    assert.equal(earnSumA.data.data.commissionBps, 1000);

    const earnHistA = await apiJson(baseUrl, '/api/driver/earnings/history?page=1&limit=10', { token: driverAToken });
    assert.equal(earnHistA.status, 200);
    assert.ok(earnHistA.data.data.some((r) => r.orderId === ordId && r.driverSharePaise === 13950));

    // Driver B cannot query Driver A's earnings (IDOR 403)
    const idorDriverRes = await apiJson(baseUrl, `/api/driver/earnings/summary?driverId=${encodeURIComponent(driverA.id)}`, {
      token: driverBToken,
    });
    assert.equal(idorDriverRes.status, 403);
    assert.equal(idorDriverRes.data.code, 'FORBIDDEN_DRIVER_EARNINGS_IDOR');

    // Customer cannot access driver earnings routes (403)
    const custBlockedRes = await apiJson(baseUrl, '/api/driver/earnings/summary', { token: customerAToken });
    assert.equal(custBlockedRes.status, 403);
  });

  test('3. Refund Reversal & Admin Settlement State Transitions + Driver Settlement Mutation Blocked', async () => {
    const ordId = `ord_mp_ref_${suffix}`;
    insertCompletedOrder({ id: ordId, totalPriceRupees: 200 });

    const init = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerAToken,
      headers: { 'Idempotency-Key': `mp_ref_init_${suffix}` },
      body: { order_id: ordId },
    });
    const paymentId = init.data.data.id;
    const gwOrderId = init.data.data.gatewayOrderId;

    await apiJson(baseUrl, '/api/payments/marketplace/demo-action', {
      method: 'POST',
      token: customerAToken,
      body: { gateway_order_id: gwOrderId, action: 'SIMULATE_SUCCESS' },
    });

    // Driver cannot mutate their own settlement_status (403)
    const drvMutate = await apiJson(baseUrl, `/api/payments/marketplace/${paymentId}/settlement`, {
      method: 'POST',
      token: driverAToken,
      body: { settlement_status: 'SETTLED' },
    });
    assert.equal(drvMutate.status, 403);

    // Non-admin customer cannot trigger refund (403)
    const custRefund = await apiJson(baseUrl, '/api/payments/marketplace/refund', {
      method: 'POST',
      token: customerAToken,
      body: { order_id: ordId },
    });
    assert.equal(custRefund.status, 403);

    // Admin executes refund -> reverses driver ledger cleanly
    const adminRefund = await apiJson(baseUrl, '/api/payments/marketplace/refund', {
      method: 'POST',
      token: adminToken,
      body: { order_id: ordId, reason: 'Cargo damaged' },
    });
    assert.equal(adminRefund.status, 200);
    assert.equal(adminRefund.data.data.paymentStatus, 'REFUNDED');
    assert.equal(adminRefund.data.data.settlementStatus, 'REVERSED');

    const revLedger = appDb.query(
      "SELECT * FROM driver_payout_ledger WHERE internal_order_id = ? AND entry_type = 'REVERSAL_DEBIT'",
      [ordId]
    );
    assert.equal(revLedger.length, 1);
    assert.equal(revLedger[0].driver_share_paise, 18000);
  });

  test('4. Cashfree PG 2023-08-01 Adapter, Easy Split Gating, Webhook HMAC + Demo/Live Isolation', async () => {
    const savedAppId = process.env.CASHFREE_APP_ID;
    const savedSecret = process.env.CASHFREE_SECRET_KEY;
    const savedWh = process.env.CASHFREE_WEBHOOK_SECRET;
    const savedSplit = process.env.CASHFREE_EASY_SPLIT_ENABLED;
    const savedMode = process.env.PAYMENT_MODE;

    try {
      // A: Missing keys fail fast in LIVE mode with clear config error
      delete process.env.CASHFREE_APP_ID;
      delete process.env.CASHFREE_SECRET_KEY;
      delete process.env.CASHFREE_WEBHOOK_SECRET;
      const missingAdapter = new CashfreePaymentAdapter();
      assert.throws(() => missingAdapter.assertConfigured(), { code: 'PAYMENT_GATEWAY_NOT_CONFIGURED' });

      // B: Valid test-stub credentials test exact Cashfree PG v2023-08-01 request & HMAC verification (mocked HTTP only)
      process.env.CASHFREE_APP_ID = 'cf_test_app_123';
      process.env.CASHFREE_SECRET_KEY = 'cf_test_secret_abc_32_chars_minimum';
      process.env.CASHFREE_WEBHOOK_SECRET = 'cf_test_webhook_secret_32_chars_min';
      process.env.CASHFREE_EASY_SPLIT_ENABLED = 'false';

      let capturedRequestBody = null;
      let capturedHeaders = null;
      const mockFetch = async (_url, init) => {
        capturedRequestBody = JSON.parse(init.body);
        capturedHeaders = init.headers;
        return new Response(
          JSON.stringify({
            cf_order_id: 991122,
            order_id: capturedRequestBody.order_id,
            payment_session_id: 'session_cf_mock_123',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const cfAdapter = new CashfreePaymentAdapter(mockFetch);
      const cfOrder = await cfAdapter.createOrder({
        internalOrderId: 'ord_cf_unit_1',
        grossAmountPaise: 50000,
        customer: { id: 'cust_1', name: 'Customer', email: 'c@example.com', phone_number: '+919800001111' },
        easySplit: {
          eligible: true,
          payload: { order_splits: [{ vendor_id: 'drv_v1', percentage: 90 }] },
        },
      });
      assert.equal(cfOrder.paymentSessionId, 'session_cf_mock_123');
      assert.equal(capturedHeaders['x-api-version'], '2023-08-01');
      assert.equal(capturedRequestBody.order_splits, undefined, 'Easy Split must NOT attach when flag disabled');

      // When CASHFREE_EASY_SPLIT_ENABLED=true and vendor eligible, order_splits attaches
      process.env.CASHFREE_EASY_SPLIT_ENABLED = 'true';
      await cfAdapter.createOrder({
        internalOrderId: 'ord_cf_unit_2',
        grossAmountPaise: 50000,
        customer: { id: 'cust_1', name: 'Customer', email: 'c@example.com', phone_number: '+919800001111' },
        easySplit: {
          eligible: true,
          payload: { order_splits: [{ vendor_id: 'drv_v1', percentage: 90 }] },
        },
      });
      assert.deepEqual(capturedRequestBody.order_splits, [{ vendor_id: 'drv_v1', percentage: 90 }]);

      // C: Cashfree HMAC-SHA256 Base64 signature & replay window check
      const rawWebhook = JSON.stringify({
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: { order_id: 'cf_ord_123', order_amount: 500 },
          payment: { cf_payment_id: '551199', payment_amount: 500, payment_status: 'SUCCESS' },
        },
      });
      const tsNow = String(Date.now());
      const validSig = crypto
        .createHmac('sha256', process.env.CASHFREE_WEBHOOK_SECRET)
        .update(`${tsNow}${rawWebhook}`)
        .digest('base64');
      const verified = cfAdapter.verifyWebhook({
        rawBody: rawWebhook,
        headers: { 'x-webhook-signature': validSig, 'x-webhook-timestamp': tsNow },
      });
      assert.equal(verified.status, 'SUCCESS');
      assert.equal(verified.verifiedAmountPaise, 50000);

      assert.throws(
        () =>
          cfAdapter.verifyWebhook({
            rawBody: rawWebhook,
            headers: { 'x-webhook-signature': 'invalid_sig', 'x-webhook-timestamp': tsNow },
          }),
        { code: 'INVALID_WEBHOOK_SIGNATURE' }
      );

      const staleTs = String(Date.now() - 10 * 60 * 1000);
      const staleSig = crypto
        .createHmac('sha256', process.env.CASHFREE_WEBHOOK_SECRET)
        .update(`${staleTs}${rawWebhook}`)
        .digest('base64');
      assert.throws(
        () =>
          cfAdapter.verifyWebhook({
            rawBody: rawWebhook,
            headers: { 'x-webhook-signature': staleSig, 'x-webhook-timestamp': staleTs },
          }),
        { code: 'WEBHOOK_REPLAY_EXPIRED' }
      );

      // D: Cross-mode isolation: DEMO payment rejected when expectedIsDemo=false
      const liveOrdId = `ord_iso_${suffix}`;
      insertCompletedOrder({ id: liveOrdId, totalPriceRupees: 100 });
      process.env.PAYMENT_MODE = 'DEMO';
      const demoSession = await commissionAndLedgerService.initiateOrderPayment({
        orderId: liveOrdId,
        customerId: customerA.id,
        idempotencyKey: `iso_demo_${suffix}`,
        provider: getPaymentProvider('DEMO'),
      });
      assert.throws(
        () =>
          commissionAndLedgerService.recordPaymentSuccess({
            gatewayOrderId: demoSession.gatewayOrderId,
            gatewayPaymentId: 'cf_cross_1',
            verifiedAmountPaise: 10000,
            eventKey: `evt_cross_${suffix}`,
            expectedIsDemo: false,
          }),
        { code: 'ENVIRONMENT_ISOLATION_VIOLATION' }
      );
    } finally {
      if (savedAppId === undefined) delete process.env.CASHFREE_APP_ID;
      else process.env.CASHFREE_APP_ID = savedAppId;
      if (savedSecret === undefined) delete process.env.CASHFREE_SECRET_KEY;
      else process.env.CASHFREE_SECRET_KEY = savedSecret;
      if (savedWh === undefined) delete process.env.CASHFREE_WEBHOOK_SECRET;
      else process.env.CASHFREE_WEBHOOK_SECRET = savedWh;
      if (savedSplit === undefined) delete process.env.CASHFREE_EASY_SPLIT_ENABLED;
      else process.env.CASHFREE_EASY_SPLIT_ENABLED = savedSplit;
      process.env.PAYMENT_MODE = savedMode || 'DEMO';
    }
  });

  test('5. Security Hardening: Tampered Amount Rejection, Verification Field Forgery, Live Wallet Guard, Prod Fallback Secrets', async () => {
    const ordId = `ord_hard_${suffix}`;
    insertCompletedOrder({ id: ordId, totalPriceRupees: 300 });

    // A: Tampered /api/payments/intent amount rejected 400
    const badIntent = await apiJson(baseUrl, '/api/payments/intent', {
      method: 'POST',
      token: customerAToken,
      body: { order_id: ordId, amount_cents: 100 },
    });
    assert.equal(badIntent.status, 400);
    assert.equal(badIntent.data.code, 'AMOUNT_TAMPERING_REJECTED');

    // B: Forged vendor/KYC/payout fields blocked on registration and driver-payment-profile (403)
    const forgedReg = await apiJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Bad Driver',
        email: `bad-drv-${suffix}@example.com`,
        phone: '+919811112222',
        password: 'Password123!',
        role: 'driver',
        vendor_id: 'forged_vendor',
      },
    });
    assert.equal(forgedReg.status, 403);
    assert.equal(forgedReg.data.code, 'FORBIDDEN_VERIFICATION_FIELD');

    const forgedProfile = await apiJson(baseUrl, '/api/auth/driver-payment-profile', {
      method: 'PUT',
      token: driverAToken,
      body: { upiId: '9800001234@ybl', kyc_status: 'VERIFIED', split_eligible: true },
    });
    assert.equal(forgedProfile.status, 403);
    assert.equal(forgedProfile.data.code, 'FORBIDDEN_VERIFICATION_FIELD');

    // C: Non-admin wallet self-topup blocked in LIVE mode (403)
    const prevMode = process.env.PAYMENT_MODE;
    process.env.PAYMENT_MODE = 'LIVE';
    try {
      const liveTopup = await apiJson(baseUrl, '/api/payments/wallet/topup', {
        method: 'POST',
        token: customerAToken,
        body: { amount_rupees: 500 },
      });
      assert.equal(liveTopup.status, 403);
      assert.equal(liveTopup.data.code, 'WALLET_TOPUP_DEMO_OR_ADMIN_ONLY');
    } finally {
      process.env.PAYMENT_MODE = prevMode || 'DEMO';
    }

    // D: Production startup rejects fallback dev secrets
    const prevEnv = process.env.NODE_ENV;
    const prevBot = process.env.BOT_PROTECTION_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.BOT_PROTECTION_SECRET = 'dev_secret';
    try {
      assert.throws(() => validateEnvironment(false), /Production Security Violation/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevBot === undefined) delete process.env.BOT_PROTECTION_SECRET;
      else process.env.BOT_PROTECTION_SECRET = prevBot;
    }
  });

  test('6. Conditional Live Cashfree Sandbox PG API Test (skips cleanly if credentials not configured)', async (t) => {
    const liveCfg = getLiveCashfreePgConfig();
    if (!liveCfg.ok || liveCfg.config.env !== 'sandbox') {
      t.skip('SKIPPED — REQUIRES SANDBOX CREDENTIALS');
      return;
    }

    const cfAdapter = new CashfreePaymentAdapter();
    const order = await cfAdapter.createOrder({
      internalOrderId: `sbx_${Date.now()}`,
      grossAmountPaise: 10000,
      customer: {
        id: customerA.id,
        name: 'Sandbox Test Customer',
        email: customerA.email,
        phone_number: '9999999999',
      },
    });
    assert.ok(order.paymentSessionId);
  });
});
