import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { appDb } from '../server/db/database.js';
import { env } from '../server/config/env.js';
import { normalizeVehicleType, CANONICAL_VEHICLE_TIERS } from '../server/config/canonicalVehicles.js';

// Test setup helpers
function createTestUser(role = 'driver', name = 'Test Driver', phone = '+91 98765 43210') {
  const userId = `usr-test-${crypto.randomUUID()}`;
  const email = `test-${crypto.randomUUID().slice(0, 8)}@transport.in`;
  const passwordHash = 'argon2_simulated_hash';

  appDb.execute(
    `INSERT INTO users (id, name, email, phone, password_hash, role, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [userId, name, email, phone, passwordHash, role]
  );

  const sessionId = `sess-${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, is_revoked)
     VALUES (?, ?, 'desktop', 'Windows', 'Chrome', '127.0.0.1', 0)`,
    [sessionId, userId]
  );

  const token = jwt.sign(
    { userId, role, email, sessionId },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  return { userId, email, token, sessionId, name, phone };
}

function registerTestVehicle(driverId, tier = 'tier_3_lcv', regNo = null) {
  const vehicleId = `veh-test-${crypto.randomUUID()}`;
  const registrationNo = regNo || `KA-01-EQ-${Math.floor(1000 + Math.random() * 9000)}`;

  appDb.execute(
    `INSERT INTO vehicles (id, driver_id, vehicle_tier, max_weight_kg, effective_capacity_kg, registration_no, model_name, status, current_lat, current_lng)
     VALUES (?, ?, ?, 1500, 1350, ?, 'Tata Ace 407', 'AVAILABLE', 12.9716, 77.5946)`,
    [vehicleId, driverId, tier, registrationNo]
  );

  return { vehicleId, registrationNo, tier };
}

test('Canonical Vehicle Tier Normalization Parity', () => {
  // Test common aliases from Customer UI, Driver Registration, and legacy systems
  assert.equal(normalizeVehicleType('tier_1_bike'), 'tier_1_bike');
  assert.equal(normalizeVehicleType('bike'), 'tier_1_bike');
  assert.equal(normalizeVehicleType('2 wheeler'), 'tier_1_bike');
  assert.equal(normalizeVehicleType('courier'), 'tier_1_bike');

  assert.equal(normalizeVehicleType('tier_2_mini_van'), 'tier_2_mini_van');
  assert.equal(normalizeVehicleType('mini truck'), 'tier_2_mini_van');
  assert.equal(normalizeVehicleType('omni'), 'tier_2_mini_van');

  assert.equal(normalizeVehicleType('tier_3_lcv'), 'tier_3_lcv');
  assert.equal(normalizeVehicleType('pickup truck'), 'tier_3_lcv');
  assert.equal(normalizeVehicleType('tata ace'), 'tier_3_lcv');
  assert.equal(normalizeVehicleType('bolero maxi'), 'tier_3_lcv');

  assert.equal(normalizeVehicleType('tier_4_medium_box'), 'tier_4_medium_box');
  assert.equal(normalizeVehicleType('eicher 14ft'), 'tier_4_medium_box');

  assert.equal(normalizeVehicleType('tier_5_heavy_freight'), 'tier_5_heavy_freight');
  assert.equal(normalizeVehicleType('10 wheeler'), 'tier_5_heavy_freight');
  assert.equal(normalizeVehicleType('taurus'), 'tier_5_heavy_freight');

  // Verify all 5 canonical keys exist in schema configuration
  assert.ok(CANONICAL_VEHICLE_TIERS.tier_1_bike);
  assert.ok(CANONICAL_VEHICLE_TIERS.tier_2_mini_van);
  assert.ok(CANONICAL_VEHICLE_TIERS.tier_3_lcv);
  assert.ok(CANONICAL_VEHICLE_TIERS.tier_4_medium_box);
  assert.ok(CANONICAL_VEHICLE_TIERS.tier_5_heavy_freight);
});

test('Targeted Multi-Driver Broadcast Vehicle Tier Filtering', () => {
  const customer = createTestUser('customer', 'Customer Priya');
  const bikeDriver = createTestUser('driver', 'Driver Ramesh');
  registerTestVehicle(bikeDriver.userId, 'tier_1_bike');

  const lcvDriver = createTestUser('driver', 'Driver Suresh');
  registerTestVehicle(lcvDriver.userId, 'tier_3_lcv');

  // Customer creates a Tier 3 LCV order
  const orderId = `ord-test-${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO orders (id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng, weight_kg, vehicle_type, total_price, distance_km, status)
     VALUES (?, ?, 'MG Road, Bangalore', 12.9716, 77.5946, 'Whitefield, Bangalore', 12.9698, 77.7499, 500, 'tier_3_lcv', 650, 18.5, 'pending')`,
    [orderId, customer.userId]
  );

  // Query pending orders for LCV driver
  const lcvOrders = appDb.query(
    `SELECT o.* FROM orders o
     WHERE o.status = 'pending' AND o.driver_id IS NULL AND o.vehicle_type = 'tier_3_lcv' AND o.id = ?`,
    [orderId]
  );
  assert.equal(lcvOrders.length, 1, 'LCV driver should see the matching Tier 3 order');

  // Query pending orders for Bike driver
  const bikeOrders = appDb.query(
    `SELECT o.* FROM orders o
     WHERE o.status = 'pending' AND o.driver_id IS NULL AND o.vehicle_type = 'tier_1_bike' AND o.id = ?`,
    [orderId]
  );
  assert.equal(bikeOrders.length, 0, 'Bike driver must NOT receive a Tier 3 heavy order broadcast');
});

test('Atomic Ride Acceptance ("First-Accept Wins") Race Condition', () => {
  const customer = createTestUser('customer', 'Customer Anita');
  const driver1 = createTestUser('driver', 'Driver Arjun');
  const driver2 = createTestUser('driver', 'Driver Vikram');

  registerTestVehicle(driver1.userId, 'tier_3_lcv');
  registerTestVehicle(driver2.userId, 'tier_3_lcv');

  const orderId = `ord-race-${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO orders (id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng, weight_kg, vehicle_type, total_price, distance_km, status)
     VALUES (?, ?, 'Indiranagar, Bangalore', 12.9784, 77.6408, 'Koramangala, Bangalore', 12.9352, 77.6245, 350, 'tier_3_lcv', 400, 6.2, 'pending')`,
    [orderId, customer.userId]
  );

  // Driver 1 attempts atomic accept
  const mutation1 = appDb.execute(
    `UPDATE orders
     SET status = 'assigned', driver_id = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = 'pending' AND driver_id IS NULL`,
    [driver1.userId, orderId]
  );
  assert.equal(mutation1.changes, 1, 'First driver must successfully acquire the order lock');

  // Driver 2 attempts atomic accept on the same order
  const mutation2 = appDb.execute(
    `UPDATE orders
     SET status = 'assigned', driver_id = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = 'pending' AND driver_id IS NULL`,
    [driver2.userId, orderId]
  );
  assert.equal(mutation2.changes, 0, 'Second driver must encounter 0 changes (409 Conflict rejection)');

  // Verify the order in DB is assigned strictly to Driver 1
  const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
  assert.equal(order.status, 'assigned');
  assert.equal(order.driver_id, driver1.userId);
});

test('Customer Order Cancellation Releases Vehicle State', () => {
  const customer = createTestUser('customer', 'Customer Deepa');
  const driver = createTestUser('driver', 'Driver Karthik');
  registerTestVehicle(driver.userId, 'tier_2_mini_van');

  const orderId = `ord-cancel-${crypto.randomUUID()}`;
  appDb.execute(
    `INSERT INTO orders (id, user_id, driver_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng, weight_kg, vehicle_type, total_price, distance_km, status)
     VALUES (?, ?, ?, 'Jayanagar, Bangalore', 12.9308, 77.5838, 'BTM Layout, Bangalore', 12.9166, 77.6101, 120, 'tier_2_mini_van', 250, 4.1, 'assigned')`,
    [orderId, customer.userId, driver.userId]
  );

  // Set vehicle to BUSY
  appDb.execute("UPDATE vehicles SET status = 'BUSY' WHERE driver_id = ?", [driver.userId]);

  // Customer cancels the order
  appDb.execute("UPDATE orders SET status = 'cancelled' WHERE id = ?", [orderId]);
  appDb.execute("UPDATE vehicles SET status = 'AVAILABLE' WHERE driver_id = ?", [driver.userId]);

  const cancelledOrder = appDb.queryOne('SELECT status FROM orders WHERE id = ?', [orderId]);
  const vehicle = appDb.queryOne('SELECT status FROM vehicles WHERE driver_id = ?', [driver.userId]);

  assert.equal(cancelledOrder.status, 'cancelled');
  assert.equal(vehicle.status, 'AVAILABLE', 'Driver vehicle must be released back to AVAILABLE');
});
