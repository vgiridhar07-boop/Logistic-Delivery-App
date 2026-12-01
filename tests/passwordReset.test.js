import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { AuthService } from '../server/services/authService.js';
import { appDb } from '../server/db/database.js';

test('Password Reset: Request returns generic message for non-existent email', async () => {
  const result = await AuthService.requestPasswordReset('non_existent_user_99999@example.com');
  assert.strictEqual(result.success, true);
  assert.match(result.message, /If an account exists/i);
});

test('Password Reset: Generates 32-byte token, stores only SHA-256 in DB, and revokes sessions on reset', async () => {
  const email = `reset-test-${Date.now()}@example.com`;
  const initialPassword = 'InitialPassword123!';
  const newPassword = 'NewSecretPassword456!';

  // 1. Register user
  const user = await AuthService.registerUser({
    name: 'Reset Tester',
    email,
    phone: '+919999888877',
    password: initialPassword,
  });

  // 2. Create 2 active sessions (one desktop, one mobile)
  const session1 = await AuthService.loginUser(email, initialPassword, {
    deviceType: 'desktop',
    osName: 'Windows',
    clientName: 'Chrome',
    ipAddress: '198.51.100.10',
  });
  const session2 = await AuthService.loginUser(email, initialPassword, {
    deviceType: 'mobile',
    osName: 'Android',
    clientName: 'Chrome Mobile',
    ipAddress: '198.51.100.20',
  });

  const activeBefore = appDb.query('SELECT * FROM user_sessions WHERE user_id = ? AND is_revoked = 0', [user.id]);
  assert.strictEqual(activeBefore.length, 2, 'Should have 2 active sessions before reset');

  // 3. Request Password Reset (verify zero token leakage in API return value)
  let rawToken = null;
  const requestResult = await AuthService.requestPasswordReset(email, {
    testTokenSink: (tok) => {
      rawToken = tok;
    },
  });
  assert.strictEqual(requestResult.success, true);
  assert.strictEqual(requestResult.testToken, undefined, 'Reset token must NEVER be returned in API payload');
  assert.ok(rawToken, 'Out-of-band reset dispatcher must generate token');
  assert.strictEqual(Buffer.from(rawToken, 'hex').length, 32, 'Token must be exactly 32 bytes (64 hex characters)');

  // Verify only SHA-256 hash is in DB, never raw token
  const expectedHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const dbRecord = appDb.queryOne('SELECT * FROM password_resets WHERE token_hash = ?', [expectedHash]);
  assert.ok(dbRecord, 'Record must exist in DB under SHA-256 hash');
  assert.strictEqual(dbRecord.is_used, 0);

  // 4. Submit New Password with Token
  const resetResult = await AuthService.resetPasswordWithToken(rawToken, newPassword);
  assert.strictEqual(resetResult.success, true);

  // 5. Verify token is marked used
  const dbRecordAfter = appDb.queryOne('SELECT is_used FROM password_resets WHERE id = ?', [dbRecord.id]);
  assert.strictEqual(dbRecordAfter.is_used, 1, 'Token must be marked single-use is_used = 1');

  // 6. Verify ALL sessions for that user were revoked in user_sessions
  const activeAfter = appDb.query('SELECT * FROM user_sessions WHERE user_id = ? AND is_revoked = 0', [user.id]);
  assert.strictEqual(activeAfter.length, 0, 'All active mobile and desktop sessions must be revoked');

  // 7. Verify old password no longer works and new password works
  await assert.rejects(
    async () => AuthService.loginUser(email, initialPassword, { deviceType: 'desktop', osName: 'Windows', clientName: 'Chrome', ipAddress: '127.0.0.1' }),
    /Invalid email or password/
  );

  const newLogin = await AuthService.loginUser(email, newPassword, { deviceType: 'desktop', osName: 'Windows', clientName: 'Chrome', ipAddress: '127.0.0.1' });
  assert.ok(newLogin.tokens.accessToken, 'Login with new password should succeed');

  // 8. Re-submitting the same token must fail
  await assert.rejects(
    async () => AuthService.resetPasswordWithToken(rawToken, 'AnotherPassword789!'),
    /already been used/
  );
});

test('Password Reset: Rejects expired tokens (> 15 minutes)', async () => {
  const email = `expired-token-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Expire Tester',
    email,
    phone: '+919876500000',
    password: 'Password123!',
  });

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiredTime = new Date(Date.now() - 1000).toISOString(); // 1 second in the past

  appDb.execute(
    'INSERT INTO password_resets (id, user_id, token_hash, expires_at, is_used) VALUES (?, ?, ?, ?, 0)',
    [`rst-exp-${Date.now()}`, user.id, tokenHash, expiredTime]
  );

  await assert.rejects(
    async () => AuthService.resetPasswordWithToken(rawToken, 'NewPassword123!'),
    /expired/
  );
});
