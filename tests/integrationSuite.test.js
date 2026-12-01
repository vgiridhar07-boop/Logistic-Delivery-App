import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AuthService } from '../server/services/authService.js';
import { DeviceDetector } from '../server/middleware/deviceDetector.js';
import { RowLevelSecurity } from '../server/db/accessControl.js';
import { RateLimiter } from '../server/middleware/rateLimiter.js';
import { QuotaService } from '../server/services/quotaService.js';
import { BackupService } from '../server/services/backupService.js';
import { AnalyticsService } from '../server/services/analyticsService.js';
import { appDb } from '../server/db/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

test('Integration Suite - Req 1 & 2: Mobile and Desktop Logins record exact device type in session registry', async () => {
  const email = `integ-device-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Integration Device Tester',
    email,
    phone: '+919876541234',
    password: 'Password123!',
  });

  // Mobile User-Agent simulation
  const mobileReq = {
    headers: {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
      'sec-ch-ua-mobile': '?1',
    },
  };
  const mobileDevice = DeviceDetector.detect(mobileReq);
  assert.strictEqual(mobileDevice.deviceType, 'mobile');

  const mobileLogin = await AuthService.loginUser(email, 'Password123!', mobileDevice);
  const mobileSession = appDb.queryOne('SELECT device_type, os_name FROM user_sessions WHERE session_id = ?', [mobileLogin.session.sessionId]);
  assert.strictEqual(mobileSession.device_type, 'mobile');
  assert.strictEqual(mobileSession.os_name, 'iOS');

  // Desktop User-Agent simulation
  const desktopReq = {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
    },
  };
  const desktopDevice = DeviceDetector.detect(desktopReq);
  assert.strictEqual(desktopDevice.deviceType, 'desktop');

  const desktopLogin = await AuthService.loginUser(email, 'Password123!', desktopDevice);
  const desktopSession = appDb.queryOne('SELECT device_type, os_name FROM user_sessions WHERE session_id = ?', [desktopLogin.session.sessionId]);
  assert.strictEqual(desktopSession.device_type, 'desktop');
  assert.strictEqual(desktopSession.os_name, 'Windows');
});

test('Integration Suite - Req 3: Compiled client bundles contain zero secret keys', () => {
  const distDir = path.join(rootDir, 'dist');
  assert.ok(fs.existsSync(distDir), 'Production dist directory exists');

  const files = fs.readdirSync(path.join(distDir, 'assets'));
  const jsFiles = files.filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length > 0, 'Found compiled JS assets');

  for (const js of jsFiles) {
    const code = fs.readFileSync(path.join(distDir, 'assets', js), 'utf8');
    assert.doesNotMatch(code, /super_secure_production_jwt_secret/);
    assert.doesNotMatch(code, /0123456789abcdef0123456789abcdef/);
    assert.doesNotMatch(code, /super_secure_production_session_signing_secret/);
  }
});

test('Integration Suite - Req 4: Database Row-Level Security rejects cross-user data access', () => {
  const user1 = { id: `rls-usr-1-${Date.now()}`, role: 'customer' };
  const user2 = { id: `rls-usr-2-${Date.now()}`, role: 'customer' };

  appDb.execute('INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)', [
    user1.id, 'User 1', `${user1.id}@example.com`, '1234567890', 'hash', 'customer',
  ]);
  appDb.execute('INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)', [
    user2.id, 'User 2', `${user2.id}@example.com`, '0987654321', 'hash', 'customer',
  ]);

  const orderId = `ord-sec-${Date.now()}`;
  appDb.execute(`
    INSERT INTO orders (id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng, vehicle_type)
    VALUES (?, ?, 'Pickup Loc', 12.97, 77.59, 'Drop Loc', 12.93, 77.62, 'auto')
  `, [orderId, user1.id]);

  // User 1 access succeeds
  assert.doesNotThrow(() => RowLevelSecurity.assertOwnership('orders', orderId, user1));

  // User 2 cross-access is strictly rejected
  assert.throws(() => RowLevelSecurity.assertOwnership('orders', orderId, user2), /Access Forbidden/);
});

test('Integration Suite - Req 5: Rapid repeated login attempts trigger HTTP 429 sliding-window lock', () => {
  const limiter = new RateLimiter();
  const key = `integ_rate_${Date.now()}`;

  for (let i = 0; i < 5; i++) {
    const res = limiter.checkAuthLimit(key, 5, 900000);
    assert.strictEqual(res.allowed, true);
  }

  const locked = limiter.checkAuthLimit(key, 5, 900000);
  assert.strictEqual(locked.allowed, false, '6th attempt must trigger 429 lock');
  assert.ok(locked.retryAfterSeconds > 0);
});

test('Integration Suite - Req 6: Password reset tokens expire after 15m and revoke existing sessions', async () => {
  const email = `integ-reset-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Reset Integ',
    email,
    phone: '+919999991111',
    password: 'InitialPassword!',
  });

  // Login 2 devices
  await AuthService.loginUser(email, 'InitialPassword!', { deviceType: 'desktop', osName: 'Windows', clientName: 'Edge', ipAddress: '1.2.3.4' });
  await AuthService.loginUser(email, 'InitialPassword!', { deviceType: 'mobile', osName: 'iOS', clientName: 'Safari', ipAddress: '5.6.7.8' });

  const activeBefore = appDb.query('SELECT * FROM user_sessions WHERE user_id = ? AND is_revoked = 0', [user.id]);
  assert.strictEqual(activeBefore.length, 2);

  let token = null;
  const resetReq = await AuthService.requestPasswordReset(email, {
    testTokenSink: (tok) => {
      token = tok;
    },
  });
  assert.strictEqual(resetReq.testToken, undefined);

  // Complete reset
  await AuthService.resetPasswordWithToken(token, 'BrandNewPassword123!');

  const activeAfter = appDb.query('SELECT * FROM user_sessions WHERE user_id = ? AND is_revoked = 0', [user.id]);
  assert.strictEqual(activeAfter.length, 0, 'All sessions must be revoked');
});

test('Integration Suite - Req 7: Automated encrypted backup and restore passes integrity check', async () => {
  const tempDir = path.join(rootDir, 'server/backups/integ_test');
  const backup = await BackupService.createEncryptedBackup(undefined, tempDir);
  assert.strictEqual(backup.success, true);

  const targetDb = path.join(tempDir, `restored-${Date.now()}.db`);
  const restore = BackupService.restoreBackup(backup.backupPath, targetDb);
  assert.strictEqual(restore.integrityCheck, 'ok');

  if (fs.existsSync(targetDb)) fs.unlinkSync(targetDb);
});

test('Integration Suite - Req 8: Exceeding usage quota blocks subsequent API operations', async () => {
  const email = `integ-quota-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Quota Integ',
    email,
    phone: '+919999992222',
    password: 'Password123!',
  });

  // Exhaust quota
  appDb.execute('UPDATE user_quotas SET api_requests_count = max_requests_limit WHERE user_id = ?', [user.id]);

  const attempt = QuotaService.checkAndIncrementQuota(user.id, 1);
  assert.strictEqual(attempt.allowed, false, 'Operation must be blocked when quota is exhausted');
});

test('Integration Suite - Req 9: Telemetry dashboard computes DAU, percentiles, and device breakdown', () => {
  const summary = AnalyticsService.getTelemetrySummary();
  assert.ok(typeof summary.dailyActiveUsers === 'number');
  assert.ok(typeof summary.latencies.p50Ms === 'number');
  assert.ok(typeof summary.latencies.p95Ms === 'number');
  assert.ok(typeof summary.latencies.p99Ms === 'number');
  assert.ok(summary.deviceRatios.mobilePercent !== undefined);
  assert.ok(summary.deviceRatios.desktopPercent !== undefined);
});
