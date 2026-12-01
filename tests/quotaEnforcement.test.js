import test from 'node:test';
import assert from 'node:assert';
import { QuotaService } from '../server/services/quotaService.js';
import { AuthService } from '../server/services/authService.js';
import { appDb } from '../server/db/database.js';

test('Quota Enforcement: Tracks consumption and flags 80% and 100% thresholds', async () => {
  const email = `quota-tester-${Date.now()}@example.com`;
  const user = await AuthService.registerUser({
    name: 'Quota Tester',
    email,
    phone: '+919999111122',
    password: 'Password123!',
  });

  // 1. Initial quota should be 0 consumed, free tier (limit 1000)
  const initial = QuotaService.getQuota(user.id);
  assert.strictEqual(initial.tier, 'free');
  assert.strictEqual(initial.requestsConsumed, 0);
  assert.strictEqual(initial.requestsLimit, 1000);
  assert.strictEqual(initial.isNearLimit, false);
  assert.strictEqual(initial.isExceeded, false);

  // 2. Set consumption to 800 (80%) -> should flag isNearLimit
  appDb.execute('UPDATE user_quotas SET api_requests_count = 800 WHERE user_id = ?', [user.id]);
  const nearLimit = QuotaService.getQuota(user.id);
  assert.strictEqual(nearLimit.percentUsed, 80);
  assert.strictEqual(nearLimit.isNearLimit, true, '80% threshold must flag isNearLimit');
  assert.strictEqual(nearLimit.isExceeded, false);

  // 3. Set consumption to 1000 (100%) -> should flag isExceeded
  appDb.execute('UPDATE user_quotas SET api_requests_count = 1000 WHERE user_id = ?', [user.id]);
  const exceeded = QuotaService.getQuota(user.id);
  assert.strictEqual(exceeded.percentUsed, 100);
  assert.strictEqual(exceeded.isExceeded, true, '100% threshold must flag isExceeded');

  // 4. Atomic checkAndIncrement should now block the request
  const blocked = QuotaService.checkAndIncrementQuota(user.id, 1);
  assert.strictEqual(blocked.allowed, false, 'Requests exceeding quota must be blocked');
  assert.match(blocked.error, /exceeded/i);

  // 5. Upgrade tier to standard (10,000 limit) -> request should now be unblocked
  const upgraded = QuotaService.upgradeTier(user.id, 'standard');
  assert.strictEqual(upgraded.tier, 'standard');
  assert.strictEqual(upgraded.requestsLimit, 10000);
  assert.strictEqual(upgraded.isExceeded, false);

  const allowedAfterUpgrade = QuotaService.checkAndIncrementQuota(user.id, 1);
  assert.strictEqual(allowedAfterUpgrade.allowed, true, 'Upgrade must unblock subsequent requests');
});
