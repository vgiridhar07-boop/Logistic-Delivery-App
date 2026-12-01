import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';

import { upiKmsService } from '../server/services/upiKmsService.js';
import { upiService } from '../server/services/upiService.js';
import { upiRouter } from '../server/routes/upiRoutes.js';
import { marketplacePaymentRouter } from '../server/routes/marketplacePaymentRoutes.js';
import { appDb } from '../server/db/database.js';
import { env } from '../server/config/env.js';

function signTestJwt(user) {
  const sessionId = `sess_upi_${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, is_revoked)
     VALUES (?, ?, 'desktop', 'Windows', 'UpiSecTest', '127.0.0.1', 0)`,
    [sessionId, user.id]
  );
  return jwt.sign(
    {
      userId: user.id,
      id: user.id,
      sessionId,
      email: user.email,
      role: user.role,
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

describe('UPI KMS Zero-Knowledge Architecture & Direct-Driver UPI Deprecation Security Tests', () => {
  let httpServer;
  let baseUrl;
  let testUserId;
  let customerToken;
  let testDriverId;
  let testOrderId;
  let pendingOrderId;
  const driverPhonePe = '9876500001';
  const driverUpiId = `${driverPhonePe}@ybl`;
  const driverName = 'Assigned Test Driver';

  before(async () => {
    const suffix = Date.now();
    testUserId = `usr_upi_test_${suffix}`;
    testDriverId = `drv_upi_test_${suffix}`;
    testOrderId = `ord_upi_test_${suffix}`;
    pendingOrderId = `ord_upi_pending_${suffix}`;

    appDb.execute(
      `INSERT INTO users (id, name, email, phone, password_hash, role)
       VALUES (?, 'UPI Test Customer', ?, '+919999988888', 'hash', 'customer')`,
      [testUserId, `upi_${suffix}@example.com`]
    );
    customerToken = signTestJwt({
      id: testUserId,
      email: `upi_${suffix}@example.com`,
      role: 'customer',
    });

    appDb.execute(
      `INSERT INTO users (id, name, email, phone, password_hash, role, upi_id, phonepe_number)
       VALUES (?, ?, ?, ?, 'hash', 'driver', ?, ?)`,
      [testDriverId, driverName, `drv_upi_${suffix}@example.com`, '+919876500001', driverUpiId, driverPhonePe]
    );

    appDb.execute(
      `INSERT INTO orders (
        id, user_id, driver_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
        total_price, gross_amount_paise, vehicle_type, status, job_status, payment_status,
        assigned_driver_name, assigned_driver_phonepe, assigned_driver_upi_id, completed_at
      )
       VALUES (?, ?, ?, 'Bangalore Center', 12.9716, 77.5946, 'Whitefield', 12.9698, 77.7500,
               350.00, 35000, 'tier_1_bike', 'delivered', 'COMPLETED', 'PAYMENT_PENDING',
               ?, ?, ?, CURRENT_TIMESTAMP)`,
      [testOrderId, testUserId, testDriverId, driverName, driverPhonePe, driverUpiId]
    );

    appDb.execute(
      `INSERT INTO orders (
        id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
        total_price, gross_amount_paise, vehicle_type, status, job_status, payment_status
      )
       VALUES (?, ?, 'MG Road', 12.9716, 77.5946, 'Indiranagar', 12.9784, 77.6408,
               220.00, 22000, 'tier_1_bike', 'pending', 'DISPATCHED_PENDING_ACCEPTANCE', 'UNPAID')`,
      [pendingOrderId, testUserId]
    );

    const app = express();
    app.use(express.json({
      verify: (req, _res, buf) => {
        req.rawBodyBuffer = buf;
      },
    }));
    app.use('/api/v1/payments/upi', upiRouter);
    app.use('/api/payments/marketplace', marketplacePaymentRouter);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  });

  after(async () => {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    try {
      appDb.execute('DELETE FROM driver_payout_ledger WHERE driver_id = ?', [testDriverId]);
      appDb.execute('DELETE FROM marketplace_payment_events WHERE payment_id IN (SELECT id FROM marketplace_payments WHERE internal_order_id IN (?, ?))', [testOrderId, pendingOrderId]);
      appDb.execute('DELETE FROM marketplace_payments WHERE internal_order_id IN (?, ?)', [testOrderId, pendingOrderId]);
      appDb.execute('DELETE FROM orders WHERE id IN (?, ?)', [testOrderId, pendingOrderId]);
      appDb.execute('DELETE FROM users WHERE id IN (?, ?)', [testUserId, testDriverId]);
    } catch {
      // Ignore cleanup errors on shutdown
    }
  });

  test('Test 1: Zero-Knowledge Client Payload Encryption & Peppered Blind Indexing', async () => {
    const rawVpa = 'customer99@okhdfcbank';
    const keyInfo = upiKmsService.getPublicKey();

    assert.ok(keyInfo.publicKeyPem, 'Public key PEM should be provided');
    assert.strictEqual(keyInfo.algorithm, 'RSA-OAEP-256');

    const ephemeralAesKey = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);

    const sensitiveData = JSON.stringify({
      vpa: rawVpa,
      payerName: 'Customer Name',
      timestamp: Date.now(),
    });

    const cipher = crypto.createCipheriv('aes-256-gcm', ephemeralAesKey, iv);
    let ciphertext = cipher.update(sensitiveData, 'utf8', 'hex');
    ciphertext += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');

    const wrappedKeyBuffer = crypto.publicEncrypt(
      {
        key: keyInfo.publicKeyPem,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      ephemeralAesKey
    );

    const clientPayload = {
      wrappedKey: wrappedKeyBuffer.toString('hex'),
      iv: iv.toString('hex'),
      ciphertext,
      authTag,
    };

    const blindIndex = upiKmsService.computeBlindIndex(rawVpa);
    assert.match(blindIndex, /^vpa_blind_[0-9a-f]{32}$/, 'Blind index must follow pseudonymous format');
    assert.ok(!blindIndex.includes('@'), 'Blind index must never contain raw VPA or @');

    const decrypted = upiKmsService.decryptEnclavePayload(clientPayload);
    assert.strictEqual(decrypted.vpa, rawVpa);
    assert.strictEqual(decrypted.payerName, 'Customer Name');
  });

  test('Test 2: Legacy Direct-to-Driver UPI Service & Client PAID Bypass Strictly Disabled', async () => {
    await assert.rejects(
      async () => {
        await upiService.initiateTransaction({
          orderId: testOrderId,
          userId: testUserId,
          amountCents: 35000,
          idempotencyKey: `legacy_${Date.now()}`,
          timestamp: Date.now(),
        });
      },
      { code: 'DIRECT_DRIVER_UPI_DEPRECATED' }
    );

    await assert.rejects(
      async () => {
        await upiService.confirmPaymentCompleted({
          orderId: testOrderId,
          userId: testUserId,
        });
      },
      { code: 'CLIENT_CONFIRM_PAID_DISABLED' }
    );
  });

  test('Test 3: Legacy Direct-Driver UPI HTTP Routes Return 410 Gone & 403 Forbidden', async () => {
    const initRes = await fetch(`${baseUrl}/api/v1/payments/upi/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ order_id: testOrderId }),
    });
    assert.strictEqual(initRes.status, 410);
    const initJson = await initRes.json();
    assert.strictEqual(initJson.code, 'DIRECT_DRIVER_UPI_DEPRECATED');

    const collectRes = await fetch(`${baseUrl}/api/v1/payments/upi/collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ transaction_id: 'upi_txn_fake' }),
    });
    assert.strictEqual(collectRes.status, 410);

    const simRes = await fetch(`${baseUrl}/api/v1/payments/upi/simulate-capture`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ transaction_id: 'upi_txn_fake' }),
    });
    assert.strictEqual(simRes.status, 410);

    const confirmRes = await fetch(`${baseUrl}/api/v1/payments/upi/confirm-paid`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ order_id: testOrderId }),
    });
    assert.strictEqual(confirmRes.status, 403);
    const confirmJson = await confirmRes.json();
    assert.strictEqual(confirmJson.code, 'CLIENT_CONFIRM_PAID_DISABLED');
  });

  test('Test 4: Marketplace Gateway Enforces Post-Completion Lock & Server-Authoritative Pricing', async () => {
    // Pre-completion order MUST be blocked (409)
    const earlyRes = await fetch(`${baseUrl}/api/payments/marketplace/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ order_id: pendingOrderId }),
    });
    assert.strictEqual(earlyRes.status, 409);

    // Tampered client amount MUST be rejected (400)
    const tamperedRes = await fetch(`${baseUrl}/api/payments/marketplace/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({ order_id: testOrderId, amount: 1 }),
    });
    assert.strictEqual(tamperedRes.status, 400);
    const tamperedJson = await tamperedRes.json();
    assert.strictEqual(tamperedJson.code, 'AMOUNT_TAMPERING_REJECTED');

    // Completed order initiates cleanly using server fare without exposing driver VPA
    const okRes = await fetch(`${baseUrl}/api/payments/marketplace/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customerToken}`,
        'Idempotency-Key': `mp_sec_${Date.now()}`,
      },
      body: JSON.stringify({ order_id: testOrderId }),
    });
    assert.strictEqual(okRes.status, 201);
    const okJson = await okRes.json();
    assert.strictEqual(okJson.data.grossAmountPaise, 35000);
    assert.strictEqual(okJson.data.commissionPaise + okJson.data.driverSharePaise, 35000);
    assert.strictEqual(okJson.data.paymentStatus, 'INITIATED');
    assert.ok(!JSON.stringify(okJson).includes(driverUpiId), 'Customer response must not expose driver personal VPA');
  });
});
