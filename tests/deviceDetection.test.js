import test from 'node:test';
import assert from 'node:assert';
import { DeviceDetector } from '../server/middleware/deviceDetector.js';
import { AuthService } from '../server/services/authService.js';
import { appDb } from '../server/db/database.js';

test('Device Detection: Classifies Mobile from User-Agent & Client Hints', () => {
  const reqMobile = {
    headers: {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-platform': '"iOS"',
    },
  };
  const detected = DeviceDetector.detect(reqMobile);
  assert.strictEqual(detected.deviceType, 'mobile');
  assert.strictEqual(detected.osName, 'iOS');
  assert.strictEqual(detected.clientName, 'Apple Safari');
});

test('Device Detection: Classifies Tablet from iPad User-Agent', () => {
  const reqTablet = {
    headers: {
      'user-agent': 'Mozilla/5.0 (iPad; CPU OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1',
    },
  };
  const detected = DeviceDetector.detect(reqTablet);
  assert.strictEqual(detected.deviceType, 'tablet');
  assert.strictEqual(detected.osName, 'iOS');
});

test('Device Detection: Classifies Desktop from Windows Chrome', () => {
  const reqDesktop = {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'sec-ch-ua': '"Chromium";v="122", "Google Chrome";v="122"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
    },
  };
  const detected = DeviceDetector.detect(reqDesktop);
  assert.strictEqual(detected.deviceType, 'desktop');
  assert.strictEqual(detected.osName, 'Windows');
  assert.strictEqual(detected.clientName, 'Google Chrome');
});

test('Device Detection & Session Management: Records session and enforces remote revocation', async () => {
  const email = `device-test-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Device Tester',
    email,
    phone: '+919876543210',
    password: 'SecurePassword123!',
  });

  const desktopMeta = {
    deviceType: 'desktop',
    osName: 'Windows',
    clientName: 'Google Chrome',
    ipAddress: '198.51.100.1',
    locationSummary: 'Mumbai, India',
  };

  // 1. Login from Desktop
  const login1 = await AuthService.loginUser(email, 'SecurePassword123!', desktopMeta);
  assert.ok(login1.tokens.accessToken, 'Access token generated');
  assert.strictEqual(login1.session.deviceType, 'desktop');

  // Verify in DB
  const session1 = appDb.queryOne('SELECT * FROM user_sessions WHERE session_id = ?', [login1.session.sessionId]);
  assert.strictEqual(session1.device_type, 'desktop');
  assert.strictEqual(session1.is_revoked, 0);

  // 2. Login from Mobile (New device type -> security alert triggered)
  const mobileMeta = {
    deviceType: 'mobile',
    osName: 'iOS',
    clientName: 'Apple Safari',
    ipAddress: '203.0.113.42',
    locationSummary: 'Bengaluru, India',
  };
  const login2 = await AuthService.loginUser(email, 'SecurePassword123!', mobileMeta);
  assert.strictEqual(login2.session.deviceType, 'mobile');
  assert.ok(login2.session.securityAlert, 'Security alert should be triggered for new device type');

  // 3. Query active sessions
  const sessions = AuthService.getUserSessions(user.id);
  assert.strictEqual(sessions.length, 2, 'Should have 2 recorded sessions');

  // 4. Remote Revocation: Revoke Desktop session
  const revoked = AuthService.revokeSession(login1.session.sessionId, user.id);
  assert.strictEqual(revoked, true, 'Revocation should succeed');

  const session1After = appDb.queryOne('SELECT is_revoked FROM user_sessions WHERE session_id = ?', [login1.session.sessionId]);
  assert.strictEqual(session1After.is_revoked, 1, 'Session must now be marked revoked');

  // 5. Revoke all others
  AuthService.revokeAllOtherSessions(login2.session.sessionId, user.id);
  const remainingActive = appDb.query('SELECT * FROM user_sessions WHERE user_id = ? AND is_revoked = 0', [user.id]);
  assert.strictEqual(remainingActive.length, 1);
  assert.strictEqual(remainingActive[0].session_id, login2.session.sessionId);
});
