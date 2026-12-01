import test from 'node:test';
import assert from 'node:assert';
import { adminDb, appDb } from '../server/db/database.js';
import { RowLevelSecurity } from '../server/db/accessControl.js';

test('Database Security: Schema initializes normalized tables and pragmas', () => {
  const tables = appDb.query("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
  assert.ok(tables.includes('users'), 'users table must exist');
  assert.ok(tables.includes('user_sessions'), 'user_sessions table must exist');
  assert.ok(tables.includes('user_quotas'), 'user_quotas table must exist');
  assert.ok(tables.includes('password_resets'), 'password_resets table must exist');
  assert.ok(tables.includes('orders'), 'orders table must exist');
  assert.ok(tables.includes('analytics_events'), 'analytics_events table must exist');
  assert.ok(tables.includes('security_audit_logs'), 'security_audit_logs table must exist');

  assert.strictEqual(appDb.checkIntegrity(), true, 'Database integrity check must pass');
});

test('Database Security: Strict SQL parameterization resists injection', () => {
  const testUserId = `test-user-${Date.now()}`;
  appDb.execute(
    'INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
    [testUserId, 'Injection Tester', `${testUserId}@example.com`, '+919999999999', 'hashed_pass', 'customer']
  );

  // Attempt SQL injection query
  const maliciousInput = "' OR '1'='1";
  const result = appDb.query(
    'SELECT * FROM users WHERE email = ?',
    [maliciousInput]
  );
  assert.strictEqual(result.length, 0, 'Parameterized query must not match injected payload');
});

test('Database Security: Row-Level Security blocks cross-user access', () => {
  const userA = { id: `user-a-${Date.now()}`, role: 'customer' };
  const userB = { id: `user-b-${Date.now()}`, role: 'customer' };
  const admin = { id: `admin-${Date.now()}`, role: 'admin' };

  // Create users
  appDb.execute('INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)', [
    userA.id, 'User A', `${userA.id}@example.com`, '1111111111', 'hash', 'customer',
  ]);
  appDb.execute('INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)', [
    userB.id, 'User B', `${userB.id}@example.com`, '2222222222', 'hash', 'customer',
  ]);

  // Create an order owned by User A
  const orderId = `order-a-${Date.now()}`;
  appDb.execute(`
    INSERT INTO orders (id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng, vehicle_type, total_price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [orderId, userA.id, 'Pickup A', 12.97, 77.59, 'Drop A', 12.93, 77.62, 'mini_truck', 500]);

  // 1. User A should have ownership access
  assert.doesNotThrow(() => {
    RowLevelSecurity.assertOwnership('orders', orderId, userA);
  }, 'Owner should have access');

  // 2. User B should be forbidden
  assert.throws(() => {
    RowLevelSecurity.assertOwnership('orders', orderId, userB);
  }, /Access Forbidden/, 'Cross-user access must be rejected');

  // 3. Unauthenticated request should be denied
  assert.throws(() => {
    RowLevelSecurity.assertOwnership('orders', orderId, null);
  }, /Access Denied/, 'Unauthenticated request must be denied');

  // 4. Admin has access
  assert.doesNotThrow(() => {
    RowLevelSecurity.assertOwnership('orders', orderId, admin);
  }, 'Admin should be granted access');
});

test('Database Security: Mass-assignment protection strips privilege escalation', () => {
  const maliciousPayload = {
    name: 'New Name',
    phone: '+918888888888',
    role: 'admin',                // Attempted privilege escalation
    id: 'hacked-id',              // Attempted ID override
    is_active: 0,
    __proto__: { isAdmin: true }, // Attempted prototype pollution
  };

  const allowedFields = ['name', 'phone'];
  const sanitized = RowLevelSecurity.sanitizePayload(maliciousPayload, allowedFields);

  assert.strictEqual(sanitized.name, 'New Name');
  assert.strictEqual(sanitized.phone, '+918888888888');
  assert.strictEqual(sanitized.role, undefined, 'role field must be stripped');
  assert.strictEqual(sanitized.id, undefined, 'id field must be stripped');
  assert.strictEqual(sanitized.__proto__.isAdmin, undefined, 'prototype pollution must be blocked');
});
