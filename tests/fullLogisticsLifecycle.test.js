import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';

import { env } from '../server/config/env.js';
import { authRouter } from '../server/routes/authRoutes.js';
import { dispatchRouter } from '../server/routes/dispatchRoutes.js';
import { orderRouter } from '../server/routes/orderRoutes.js';
import { trackingRouter } from '../server/routes/trackingRoutes.js';
import { upiRouter } from '../server/routes/upiRoutes.js';
import { marketplacePaymentRouter } from '../server/routes/marketplacePaymentRoutes.js';
import { AuthService } from '../server/services/authService.js';
import { getTrackingGateway } from '../server/services/trackingGateway.js';
import { appDb } from '../server/db/database.js';
import {
  normalizeDriverUpiTarget,
  validatePhonePeOrUpiInput,
  JOB_STATUSES,
  DEFAULT_ARRIVAL_GEOFENCE_METERS,
} from '../src/utils/upiValidation.js';
import { formatLocationAddress } from '../src/services/locationSearchService.js';

const rootDir = process.cwd();
const readSrc = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

async function apiJson(baseUrl, pathname, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = {
    'Content-Type': 'application/json',
    ...headers,
  };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

describe('End-to-End Logistics Dispatch, Geofence/Manual Completion & Driver Direct UPI Settlement', () => {
  let httpServer;
  let baseUrl;
  let customerUser;
  let customerToken;
  let driverUser;
  let driverToken;
  const suffix = Date.now();
  const createdUserIds = [];
  const createdOrderIds = [];
  const driverPhonePe = '9849012345';
  const expectedDriverUpi = `${driverPhonePe}@ybl`;
  const hyderabadPickup = { lat: 17.385, lng: 78.4867 };
  const hyderabadDrop = { lat: 17.4401, lng: 78.3489 };

  before(async () => {
    const app = express();
    app.use(express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }));
    app.use('/api/auth', authRouter);
    app.use('/api/dispatch', dispatchRouter);
    app.use('/api/orders', orderRouter);
    app.use('/api/tracking', trackingRouter);
    app.use('/api/v1/payments/upi', upiRouter);
    app.use('/api/payments/marketplace', marketplacePaymentRouter);

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Register & log in test Customer
    const custEmail = `cust-e2e-${suffix}@example.com`;
    customerUser = await AuthService.registerUser({
      name: 'E2E Test Customer',
      email: custEmail,
      phone: '+919900112233',
      password: 'CustomerPass123!',
      role: 'customer',
    });
    createdUserIds.push(customerUser.id);
    const custLogin = await AuthService.loginUser(custEmail, 'CustomerPass123!', {
      deviceType: 'mobile',
      osName: 'Android',
      clientName: 'Chrome Mobile',
      ipAddress: '127.0.0.1',
      locationSummary: 'Hyderabad, India',
    });
    customerToken = custLogin.tokens.accessToken;

    // Seed a driver lacking PhonePe/UPI initially (simulating Google OAuth / pre-migration driver)
    const drvId = `drv-e2e-${suffix}`;
    const drvEmail = `drv-e2e-${suffix}@example.com`;
    const pwHash = '$2b$10$dummyhashfortestingonlynotusedforlogin123456789012';
    appDb.execute(
      `INSERT INTO users (id, name, email, phone, password_hash, role, is_active, upi_id, phonepe_number)
       VALUES (?, 'Ravi Logistics Partner', ?, '+919849012345', ?, 'driver', 1, '', '')`,
      [drvId, drvEmail, pwHash]
    );
    createdUserIds.push(drvId);
    driverUser = { id: drvId, name: 'Ravi Logistics Partner', email: drvEmail, role: 'driver' };

    const sessionId = `sess-e2e-${suffix}`;
    const accessToken = jwt.sign(
      { userId: drvId, sessionId, role: 'driver', email: drvEmail },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const refreshToken = crypto.randomBytes(40).toString('hex');
    appDb.execute(
      `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, location_summary, refresh_token_hash, is_revoked)
       VALUES (?, ?, 'mobile', 'Android', 'Chrome Mobile', '127.0.0.1', 'Hyderabad, India', ?, 0)`,
      [sessionId, drvId, crypto.createHash('sha256').update(refreshToken).digest('hex')]
    );
    driverToken = accessToken;
  });

  after(async () => {
    try {
      getTrackingGateway().close();
    } catch {
      // Ignore if not initialized
    }
    try {
      for (const orderId of createdOrderIds) {
        const trips = appDb.query('SELECT id FROM trips WHERE order_id = ?', [orderId]);
        for (const t of trips) {
          appDb.execute('DELETE FROM trip_breadcrumbs WHERE trip_id = ?', [t.id]);
        }
        appDb.execute('DELETE FROM upi_transactions WHERE order_id = ?', [orderId]);
        appDb.execute('DELETE FROM trips WHERE order_id = ?', [orderId]);
        appDb.execute('DELETE FROM orders WHERE id = ?', [orderId]);
      }
      for (const userId of createdUserIds) {
        appDb.execute('DELETE FROM vehicles WHERE driver_id = ?', [userId]);
        appDb.execute('DELETE FROM user_sessions WHERE user_id = ?', [userId]);
        appDb.execute('DELETE FROM users WHERE id = ?', [userId]);
      }
    } catch {
      // Ignore cleanup errors on shutdown
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  test('Scenario 1: Zero fake driver offers when 0 online drivers exist + safe object formatting', async () => {
    const res = await apiJson(
      baseUrl,
      `/api/dispatch/vehicles/nearby?lat=${hyderabadPickup.lat}&lng=${hyderabadPickup.lng}&radiusKm=25`
    );
    assert.equal(res.status, 200);
    assert.equal(res.data.success, true);
    assert.equal(res.data.count, 0);
    assert.equal(res.data.jobStatus, JOB_STATUSES.NO_DRIVERS_AVAILABLE);
    assert.deepEqual(res.data.data, []);

    // Verify raw address object { city, state, postcode } normalizes safely without throwing React child error
    const formatted = formatLocationAddress({
      city: 'Hyderabad',
      state: 'Telangana',
      postcode: '500001',
    });
    assert.equal(formatted, 'Hyderabad, Telangana, 500001');
  });

  test('Scenario 2: Driver PhonePe/UPI validation blocks missing payout setup & enables real nearby online discovery', async () => {
    // 1. Validate PhonePe / UPI normalization utility
    assert.equal(normalizeDriverUpiTarget('9849012345').upiId, '9849012345@ybl');
    assert.equal(normalizeDriverUpiTarget('+91 98490 12345').upiId, '9849012345@ybl');
    assert.equal(normalizeDriverUpiTarget('driver.ravi@okicici').upiId, 'driver.ravi@okicici');
    assert.equal(normalizeDriverUpiTarget('invalid').valid, false);
    assert.equal(normalizeDriverUpiTarget('12345').valid, false);
    assert.equal(validatePhonePeOrUpiInput('9849012345'), '');
    assert.ok(validatePhonePeOrUpiInput('invalid').length > 0);

    // 2. Registering a new driver without PhonePe / UPI must reject
    await assert.rejects(
      async () => {
        await AuthService.registerUser({
          name: 'Driver Without UPI',
          email: `no-upi-drv-${suffix}@example.com`,
          phone: '+919111222333',
          password: 'Password123!',
          role: 'driver',
        });
      },
      /PhonePe mobile number or valid UPI ID/
    );

    // 3. Existing driver without PhonePe/UPI CAN still toggle Online (UPI optional until Easy Split / payout onboarding)
    const onlineNoUpiRes = await apiJson(baseUrl, '/api/tracking/driver-status', {
      method: 'POST',
      token: driverToken,
      body: {
        isOnline: true,
        latitude: hyderabadPickup.lat + 0.002,
        longitude: hyderabadPickup.lng + 0.002,
        vehicleTier: 'tier_1_bike',
      },
    });
    assert.equal(onlineNoUpiRes.status, 200);
    assert.equal(onlineNoUpiRes.data.status, 'AVAILABLE');

    // 4. Save valid PhonePe mobile number via driver-payment-profile
    const profileRes = await apiJson(baseUrl, '/api/auth/driver-payment-profile', {
      method: 'PUT',
      token: driverToken,
      body: { phonePeNumber: driverPhonePe },
    });
    assert.equal(profileRes.status, 200);
    assert.equal(profileRes.data.user.upiId, expectedDriverUpi);

    // 5. Going Online succeeds and creates real AVAILABLE vehicle (no KA-01-DL mock plate)
    const onlineRes = await apiJson(baseUrl, '/api/tracking/driver-status', {
      method: 'POST',
      token: driverToken,
      body: {
        isOnline: true,
        latitude: hyderabadPickup.lat + 0.002,
        longitude: hyderabadPickup.lng + 0.002,
        vehicleTier: 'tier_1_bike',
      },
    });
    assert.equal(onlineRes.status, 200);
    assert.equal(onlineRes.data.status, 'AVAILABLE');
    assert.equal(onlineRes.data.upiId, expectedDriverUpi);
    assert.doesNotMatch(onlineRes.data.vehicle.registration_no, /^KA-01-DL-/);

    // 6. Customer discovers real nearby driver (count >= 1, never mock)
    const nearbyRes = await apiJson(
      baseUrl,
      `/api/dispatch/vehicles/nearby?lat=${hyderabadPickup.lat}&lng=${hyderabadPickup.lng}&radiusKm=10`
    );
    assert.equal(nearbyRes.status, 200);
    assert.equal(nearbyRes.data.jobStatus, JOB_STATUSES.SEARCHING_DRIVERS);
    const matched = nearbyRes.data.data.find((v) => v.driver_id === driverUser.id);
    assert.ok(matched, 'Online driver with configured PhonePe should appear in nearby search');
  });

  test('Scenario 3: Pre-completion payment is locked + dual ride completion (geofence & manual button)', async () => {
    // 1. Place order
    const createRes = await apiJson(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        pickup_address: 'Charminar Circle, Hyderabad',
        pickup_lat: hyderabadPickup.lat,
        pickup_lng: hyderabadPickup.lng,
        drop_address: 'Gachibowli IT Park, Hyderabad',
        drop_lat: hyderabadDrop.lat,
        drop_lng: hyderabadDrop.lng,
        weight_kg: 12,
        vehicle_type: 'tier_1_bike',
        total_price: 275,
        distance_km: 16.5,
      },
    });
    assert.equal(createRes.status, 201);
    const orderId = createRes.data.data.id;
    const expectedOrderAmountCents = Math.round(Number(createRes.data.data.total_price) * 100);
    createdOrderIds.push(orderId);
    assert.equal(createRes.data.data.jobStatus, JOB_STATUSES.DISPATCHED_PENDING_ACCEPTANCE);

    // 2. Payment initiation BEFORE ride start/completion MUST fail (409 locked)
    const earlyPayRes = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerToken,
      headers: {
        'Idempotency-Key': `early_${orderId}_${Date.now()}`,
      },
      body: { order_id: orderId },
    });
    assert.equal(earlyPayRes.status, 409);

    // 3. Driver accepts order atomically (without leaking driver's personal UPI VPA to customer)
    const acceptRes = await apiJson(baseUrl, `/api/orders/${orderId}/accept`, {
      method: 'POST',
      token: driverToken,
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.data.data.jobStatus, JOB_STATUSES.DRIVER_ACCEPTED);
    assert.equal(acceptRes.data.data.driverDetails.upiId, undefined);

    // 4. Move order to IN_TRANSIT
    const transitRes = await apiJson(baseUrl, `/api/orders/${orderId}/status`, {
      method: 'PATCH',
      token: driverToken,
      body: { status: 'in_transit' },
    });
    assert.equal(transitRes.status, 200);
    assert.equal(transitRes.data.data.jobStatus, JOB_STATUSES.IN_TRANSIT);

    // Payment initiation during active IN_TRANSIT MUST still fail (409)
    const transitPayRes = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerToken,
      headers: {
        'Idempotency-Key': `transit_${orderId}_${Date.now()}`,
      },
      body: { order_id: orderId },
    });
    assert.equal(transitPayRes.status, 409);

    // 5. Geofence arrival detection within 150m of destination automatically marks COMPLETED
    const tripRow = appDb.queryOne('SELECT id FROM trips WHERE order_id = ?', [orderId]);
    const vehicleRow = appDb.queryOne('SELECT id FROM vehicles WHERE driver_id = ?', [driverUser.id]);
    assert.ok(tripRow, 'Trip record should exist for geofence telemetry detection');
    assert.ok(vehicleRow, 'Driver vehicle record should exist');

    const telemetryRes = await apiJson(baseUrl, '/api/tracking/telemetry', {
      method: 'POST',
      token: driverToken,
      body: {
        vehicle_id: vehicleRow.id,
        trip_id: tripRow.id,
        latitude: hyderabadDrop.lat + 0.0002, // ~22m from drop (< 150m geofence)
        longitude: hyderabadDrop.lng,
        heading: 90,
        speed_kmh: 5,
        accuracy_m: 10,
        timestamp: Date.now(),
      },
    });
    assert.equal(telemetryRes.status, 200);
    assert.equal(telemetryRes.data.telemetryStatus.geofenceCompleted, true);
    assert.equal(telemetryRes.data.telemetryStatus.order.jobStatus, JOB_STATUSES.COMPLETED);
    assert.ok(
      telemetryRes.data.telemetryStatus.order.arrival_distance_meters <= DEFAULT_ARRIVAL_GEOFENCE_METERS
    );

    // 6. Manual Complete endpoint is idempotent after geofence completion
    const manualIdempRes = await apiJson(baseUrl, `/api/orders/${orderId}/complete`, {
      method: 'POST',
      token: driverToken,
      body: { trigger: 'driver_manual' },
    });
    assert.equal(manualIdempRes.status, 200);
    assert.equal(manualIdempRes.data.alreadyCompleted, true);

    // 7. Post-completion marketplace checkout computes commission & net driver payout
    const payInitRes = await apiJson(baseUrl, '/api/payments/marketplace/initiate', {
      method: 'POST',
      token: customerToken,
      headers: {
        'Idempotency-Key': `final_${orderId}_${Date.now()}`,
      },
      body: { order_id: orderId },
    });
    assert.equal(payInitRes.status, 201);
    const mpPay = payInitRes.data.data;
    assert.equal(mpPay.grossAmountPaise, expectedOrderAmountCents);
    assert.equal(mpPay.commissionPaise + mpPay.driverSharePaise, mpPay.grossAmountPaise);

    // 8. Server-verified demo settlement transitions PAYMENT_PENDING -> PAID cleanly
    const settleRes = await apiJson(baseUrl, '/api/payments/marketplace/demo-action', {
      method: 'POST',
      token: customerToken,
      body: { gateway_order_id: mpPay.gatewayOrderId, action: 'SIMULATE_SUCCESS' },
    });
    assert.equal(settleRes.status, 200);
    assert.equal(settleRes.data.data.paymentStatus, 'PAID');

    const finalOrderRes = await apiJson(baseUrl, `/api/orders/${orderId}`, {
      token: customerToken,
    });
    assert.equal(finalOrderRes.status, 200);
    assert.equal(finalOrderRes.data.data.jobStatus, JOB_STATUSES.PAID);
    assert.equal(finalOrderRes.data.data.paymentStatus, 'PAID');
    assert.equal(finalOrderRes.data.data.status, 'delivered');

    // 9. Also test manual-button completion on a second ride (no geofence telemetry ping)
    const createRes2 = await apiJson(baseUrl, '/api/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        pickup_address: 'Banjara Hills, Hyderabad',
        pickup_lat: hyderabadPickup.lat,
        pickup_lng: hyderabadPickup.lng,
        drop_address: 'Secunderabad Station, Hyderabad',
        drop_lat: 17.4344,
        drop_lng: 78.5013,
        weight_kg: 18,
        vehicle_type: 'tier_1_bike',
        total_price: 195,
        distance_km: 10.2,
      },
    });
    assert.equal(createRes2.status, 201);
    const orderId2 = createRes2.data.data.id;
    createdOrderIds.push(orderId2);

    const acceptRes2 = await apiJson(baseUrl, `/api/orders/${orderId2}/accept`, {
      method: 'POST',
      token: driverToken,
    });
    assert.equal(acceptRes2.status, 200);

    const manualCompleteRes = await apiJson(baseUrl, `/api/orders/${orderId2}/complete`, {
      method: 'POST',
      token: driverToken,
      body: { trigger: 'driver_manual' },
    });
    assert.equal(manualCompleteRes.status, 200);
    assert.equal(manualCompleteRes.data.alreadyCompleted, false);
    assert.equal(manualCompleteRes.data.data.jobStatus, JOB_STATUSES.COMPLETED);
  });

  test('Static Frontend Contract Check: mock drivers deleted & UI payment gated strictly to post-completion', () => {
    assert.equal(fs.existsSync(path.join(rootDir, 'src/data/drivers.js')), false, 'Mock drivers file must not exist');

    const portalSrc = readSrc('src/pages/CustomerPortal.jsx');
    const selectorSrc = readSrc('src/components/VehicleSelector.jsx');
    const paymentSrc = readSrc('src/pages/Payment.jsx');
    const liveTrackingSrc = readSrc('src/pages/LiveTracking.jsx');
    const driverDetailSrc = readSrc('src/pages/DriverOrderDetail.jsx');

    assert.doesNotMatch(portalSrc, /UpiCheckoutModal/);
    assert.match(selectorSrc, /0 available drivers/);
    assert.match(selectorSrc, /NO_DRIVERS_AVAILABLE|No online drivers available/);
    assert.match(paymentSrc, /Payment Available Only After Ride Completion/);
    assert.match(liveTrackingSrc, /JOB_STATUSES\.COMPLETED/);
    assert.match(liveTrackingSrc, /MarketplaceCheckoutModal/);
    assert.doesNotMatch(liveTrackingSrc, /UpiCheckoutModal/);
    assert.match(driverDetailSrc, /Complete Ride \(Mark Delivered\)/);
  });
});
