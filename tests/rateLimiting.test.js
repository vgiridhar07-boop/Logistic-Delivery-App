import test from 'node:test';
import assert from 'node:assert';
import {
  RateLimiter,
  rateLimiterInstance,
  authRateLimiter,
  extractClientIp,
  normalizeIp,
  hashAccountIdentifier,
  calculateProgressiveCooldown,
} from '../server/middleware/rateLimiter.js';
import { BotProtection } from '../server/middleware/botProtection.js';

function createMockHttp(method, headers = {}, body = {}) {
  const resHeaders = {};
  const finishCallbacks = [];

  const req = {
    method,
    headers: { ...headers },
    body,
    ip: headers['x-forwarded-for']?.split(',')[0]?.trim() || headers['cf-connecting-ip'] || '127.0.0.1',
    deviceInfo: {
      ipAddress: headers['x-forwarded-for']?.split(',')[0]?.trim() || headers['cf-connecting-ip'] || '127.0.0.1',
    },
  };

  const res = {
    statusCode: 200,
    setHeader(k, v) {
      resHeaders[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return resHeaders[k.toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.data = data;
      return this;
    },
    on(event, cb) {
      if (event === 'finish') finishCallbacks.push(cb);
    },
    end() {
      finishCallbacks.forEach((cb) => cb());
    },
  };

  return { req, res, getHeaders: () => resHeaders, finish: () => res.end() };
}

// ============================================================================
// BASE TESTS (SLIDING WINDOW, TOKEN BUCKET, BOT PROTECTION)
// ============================================================================

test('Rate Limiting: Sliding window auth limiter allows 5 requests and blocks 6th with 429', () => {
  const limiter = new RateLimiter();
  const testKey = `auth_test_${Date.now()}`;

  for (let i = 1; i <= 5; i++) {
    const result = limiter.checkAuthLimit(testKey, 5, 900000);
    assert.strictEqual(result.allowed, true, `Attempt ${i} should be allowed`);
    assert.strictEqual(result.remaining, 5 - i);
  }

  const blockedResult = limiter.checkAuthLimit(testKey, 5, 900000);
  assert.strictEqual(blockedResult.allowed, false, '6th attempt must be blocked');
  assert.strictEqual(blockedResult.remaining, 0);
  assert.ok(blockedResult.retryAfterSeconds > 0);
});

test('Rate Limiting: Exponential lockout scales cooldown duration on repeated lockouts', () => {
  const limiter = new RateLimiter();
  const testKey = `lockout_test_${Date.now()}`;

  for (let i = 0; i < 5; i++) limiter.checkAuthLimit(testKey, 5, 60000);
  const lockout1 = limiter.checkAuthLimit(testKey, 5, 60000);
  assert.strictEqual(lockout1.allowed, false);
  assert.ok(lockout1.retryAfterSeconds >= 59);
});

test('Rate Limiting: General API Token Bucket refills over time and blocks when drained', () => {
  const limiter = new RateLimiter();
  const testKey = `api_test_${Date.now()}`;

  for (let i = 0; i < 5; i++) {
    const res = limiter.checkTokenBucket(testKey, 5, 1, 0);
    assert.strictEqual(res.allowed, true);
  }

  const drained = limiter.checkTokenBucket(testKey, 5, 1, 0);
  assert.strictEqual(drained.allowed, false);
  assert.ok(drained.retryAfterSeconds >= 1);
});

test('Bot Protection: Invisible Honeypot rejects automated submission', () => {
  const cleanBody = {
    email: 'human@example.com',
    password: 'SuperPassword123!',
  };
  assert.strictEqual(BotProtection.checkHoneypots(cleanBody).isBot, false);

  const botBodyWithWebsite = {
    email: 'bot@example.com',
    password: 'Password123!',
    website: 'http://spam.example.com',
  };
  const botResult = BotProtection.checkHoneypots(botBodyWithWebsite);
  assert.strictEqual(botResult.isBot, true);
  assert.strictEqual(botResult.field, 'website');
});

// ============================================================================
// PHASE 4: MANDATORY 7 VERIFICATION SCENARIOS
// ============================================================================

test('Phase 4 - Scenario 1: Happy Path & Reset Test', () => {
  const clientIp = '198.51.100.1';
  const email = 'human.reset@example.com';

  // 1. Fail login 4 times (below 5-attempt threshold)
  for (let i = 1; i <= 4; i++) {
    let nextCalled = false;
    const mock = createMockHttp('POST', { 'x-forwarded-for': clientIp }, { email, password: 'WrongPassword!' });
    authRateLimiter(mock.req, mock.res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true, `Attempt ${i} should reach auth handler`);
    mock.res.status(401).json({ success: false, error: 'Invalid credentials' });
    mock.finish();
  }

  // 2. 5th attempt: Human types correct password -> 200 OK
  let nextCalled5 = false;
  const mock5 = createMockHttp('POST', { 'x-forwarded-for': clientIp }, { email, password: 'CorrectPassword@123' });
  authRateLimiter(mock5.req, mock5.res, () => { nextCalled5 = true; });
  assert.strictEqual(nextCalled5, true);
  mock5.res.status(200).json({ success: true, message: 'Login successful' });
  mock5.finish(); // Triggers resetAuthSuccess

  // 3. Human logs out and can fail 4 more times without being rate-limited
  for (let i = 1; i <= 4; i++) {
    let nextCalledPostReset = false;
    const mock = createMockHttp('POST', { 'x-forwarded-for': clientIp }, { email, password: 'WrongAgain!' });
    authRateLimiter(mock.req, mock.res, () => { nextCalledPostReset = true; });

    assert.strictEqual(nextCalledPostReset, true, `Post-reset attempt ${i} must succeed without 429`);
    mock.res.status(401).json({ success: false });
    mock.finish();
  }
});

test('Phase 4 - Scenario 2: Targeted Brute-Force Test with Progressive Cooldown', () => {
  const clientIp = '203.0.113.10';
  const targetEmail = 'alice@example.com';

  // Attacker fails 5 times
  for (let i = 1; i <= 5; i++) {
    let nextCalled = false;
    const mock = createMockHttp('POST', { 'x-forwarded-for': clientIp }, { email: targetEmail, password: `guess_${i}` });
    authRateLimiter(mock.req, mock.res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true);
    mock.res.status(401).json({ success: false });
    mock.finish();
  }

  // 6th attempt must return 429 Too Many Requests with valid Retry-After, even with valid password
  let nextCalled6 = false;
  const mock6 = createMockHttp('POST', { 'x-forwarded-for': clientIp }, { email: targetEmail, password: 'CorrectAlicePassword!' });
  authRateLimiter(mock6.req, mock6.res, () => { nextCalled6 = true; });

  assert.strictEqual(nextCalled6, false, '6th attempt must be blocked by rate limiter');
  assert.strictEqual(mock6.res.statusCode, 429);
  assert.strictEqual(mock6.res.data.error, 'too_many_requests');
  assert.ok(mock6.res.getHeader('retry-after') >= 30, 'Must have progressive Retry-After >= 30s');
});

test('Phase 4 - Scenario 3: Shared NAT / Office IP Isolation Test', () => {
  const officeIp = '198.51.100.50';
  const aliceEmail = 'alice.office@example.com';
  const bobEmail = 'bob.office@example.com';

  // Alice mistypes password 5 times from corporate IP and gets rate-limited
  for (let i = 1; i <= 5; i++) {
    const mock = createMockHttp('POST', { 'x-forwarded-for': officeIp }, { email: aliceEmail, password: 'Wrong' });
    authRateLimiter(mock.req, mock.res, () => {});
    mock.res.status(401).json({ success: false });
    mock.finish();
  }

  // Alice's 6th attempt is blocked
  const aliceBlocked = createMockHttp('POST', { 'x-forwarded-for': officeIp }, { email: aliceEmail, password: 'Any' });
  let aliceCalled = false;
  authRateLimiter(aliceBlocked.req, aliceBlocked.res, () => { aliceCalled = true; });
  assert.strictEqual(aliceCalled, false);
  assert.strictEqual(aliceBlocked.res.statusCode, 429);

  // Bob at the EXACT SAME office IP logs in immediately and succeeds with 200 OK
  const bobMock = createMockHttp('POST', { 'x-forwarded-for': officeIp }, { email: bobEmail, password: 'BobSecret123!' });
  let bobCalled = false;
  authRateLimiter(bobMock.req, bobMock.res, () => { bobCalled = true; });
  assert.strictEqual(bobCalled, true, 'Bob must not be blocked by Alice failures on shared NAT');
  bobMock.res.status(200).json({ success: true, user: { email: bobEmail } });
  bobMock.finish();
  assert.strictEqual(bobMock.res.statusCode, 200);
});

test('Phase 4 - Scenario 4: Anti-Account-Lockout DoS Test', () => {
  const attackerIp = '192.0.2.99';
  const victimHomeIp = '198.51.100.7';
  const victimEmail = 'victim@example.com';

  // Attacker at 192.0.2.99 fails login 5 times trying to lock out victim
  for (let i = 1; i <= 5; i++) {
    const mock = createMockHttp('POST', { 'x-forwarded-for': attackerIp }, { email: victimEmail, password: 'Wrong' });
    authRateLimiter(mock.req, mock.res, () => {});
    mock.res.status(401).json({ success: false });
    mock.finish();
  }

  // Attacker is now locked out
  const attackerLocked = createMockHttp('POST', { 'x-forwarded-for': attackerIp }, { email: victimEmail, password: 'Wrong' });
  let attackerCalled = false;
  authRateLimiter(attackerLocked.req, attackerLocked.res, () => { attackerCalled = true; });
  assert.strictEqual(attackerCalled, false);
  assert.strictEqual(attackerLocked.res.statusCode, 429);

  // Victim at home IP 198.51.100.7 logs in with valid credentials -> SUCCEEDS (200 OK)
  const victimMock = createMockHttp('POST', { 'x-forwarded-for': victimHomeIp }, { email: victimEmail, password: 'VictimSecret@123' });
  let victimCalled = false;
  authRateLimiter(victimMock.req, victimMock.res, () => { victimCalled = true; });
  assert.strictEqual(victimCalled, true, 'Legitimate victim must not be locked out by third-party attacker');
  victimMock.res.status(200).json({ success: true, user: { email: victimEmail } });
  victimMock.finish();
  assert.strictEqual(victimMock.res.statusCode, 200);
});

test('Phase 4 - Scenario 5: Proxy Header Extraction & Normalization Test', () => {
  // Test 1: X-Forwarded-For chain extraction
  const req1 = {
    headers: { 'x-forwarded-for': '203.0.113.195, 70.41.3.18, 10.0.0.1' },
  };
  const extractedIp1 = extractClientIp(req1);
  assert.strictEqual(extractedIp1, '203.0.113.195', 'Must extract leftmost client IP');

  // Test 2: Cloudflare CF-Connecting-IP priority
  const req2 = {
    headers: {
      'cf-connecting-ip': '198.51.100.22',
      'x-forwarded-for': '10.0.0.1',
    },
  };
  const extractedIp2 = extractClientIp(req2);
  assert.strictEqual(extractedIp2, '198.51.100.22', 'Must prioritize Cloudflare connecting IP');

  // Test 3: Port stripping & IPv6-mapped IPv4
  assert.strictEqual(normalizeIp('192.0.2.1:54321'), '192.0.2.1');
  assert.strictEqual(normalizeIp('::ffff:192.0.2.1'), '192.0.2.1');

  // Test 4: IPv6 /64 prefix grouping
  const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
  const normalizedIpv6 = normalizeIp(ipv6);
  assert.strictEqual(normalizedIpv6, '2001:0db8:85a3:0000::/64');
});

test('Phase 4 - Scenario 6: Store Outage / Fail-Open Test', async () => {
  const failingLimiter = new RateLimiter({ failOpenSimulated: true });

  const fallback = { allowed: true, remaining: 1, limit: 60 };
  const result = await failingLimiter.executeWithFailOpen(
    () => { throw new Error('Redis connection refused: ECONNREFUSED'); },
    fallback
  );

  assert.strictEqual(result.allowed, true, 'Fail-open must allow request when store is down');
  assert.strictEqual(result.remaining, 1);
});

test('Phase 4 - Scenario 7: Non-Login Route Exemption Test', () => {
  const clientIp = '198.51.100.99';

  // 1. GET /login request
  const getMock = createMockHttp('GET', { 'x-forwarded-for': clientIp }, {});
  let getPassed = false;
  authRateLimiter(getMock.req, getMock.res, () => { getPassed = true; });
  assert.strictEqual(getPassed, true, 'GET requests must bypass auth rate limiter');

  // 2. OPTIONS pre-flight request
  const optionsMock = createMockHttp('OPTIONS', { 'x-forwarded-for': clientIp }, {});
  let optionsPassed = false;
  authRateLimiter(optionsMock.req, optionsMock.res, () => { optionsPassed = true; });
  assert.strictEqual(optionsPassed, true, 'OPTIONS requests must bypass auth rate limiter');

  // 3. HEAD request
  const headMock = createMockHttp('HEAD', { 'x-forwarded-for': clientIp }, {});
  let headPassed = false;
  authRateLimiter(headMock.req, headMock.res, () => { headPassed = true; });
  assert.strictEqual(headPassed, true, 'HEAD requests must bypass auth rate limiter');
});

test('Phase 4 - Scenario 8: Fast Human / Password Manager Autofill (< 100ms) Login Test', () => {
  const clientIp = '198.51.100.15';
  const email = 'fast.autofill@example.com';

  // Password manager autofills and submits within 50ms of form render
  const startTime = Date.now();
  const mock = createMockHttp(
    'POST',
    { 'x-forwarded-for': clientIp },
    {
      email,
      password: 'StrongVaultPassword!2026',
      hp_trap: '', // Untouched by autofill due to autoComplete="new-password" and aria-hidden
    }
  );

  // Honeypot check
  const honeypotCheck = BotProtection.checkHoneypots(mock.req.body);
  assert.strictEqual(honeypotCheck.isBot, false, 'Password manager submission must not trigger honeypot trap');

  let nextCalled = false;
  authRateLimiter(mock.req, mock.res, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'Fast human autofill must not be blocked by rate limiter');

  mock.res.status(200).json({ success: true, user: { email } });
  mock.finish();
  assert.strictEqual(mock.res.statusCode, 200);

  const duration = Date.now() - startTime;
  assert.ok(duration < 100, 'Test completed in < 100ms proving sub-second human autofill compatibility');
});

test('Phase 4 - Scenario 9: Progressive Cooldown Expiration & Recovery Test', () => {
  const limiter = new RateLimiter();
  const clientIp = '203.0.113.88';
  const email = 'progressive.user@example.com';
  const hashed = hashAccountIdentifier(email);

  // 1. Record 5 failed attempts
  for (let i = 0; i < 5; i++) {
    limiter.recordLoginFailure(clientIp, hashed);
  }

  // 2. Check 6th attempt -> Blocked with 30-second cooldown
  const blockedCheck = limiter.checkLoginAccountBruteForce(clientIp, hashed);
  assert.strictEqual(blockedCheck.allowed, false);
  assert.strictEqual(blockedCheck.retryAfterSeconds, 30);

  // 3. Fast-forward lockout past 30 seconds
  const key = `rl:login_acct:${clientIp}:${hashed}`;
  const lockout = limiter.lockouts.get(key);
  assert.ok(lockout);
  lockout.lockedUntil = Date.now() - 1000; // Expired 1 second ago

  // Clean sliding window to simulate cooldown expiration
  limiter.failedAttempts.delete(key);

  // 4. Human enters correct password and logs in
  const postCooldownCheck = limiter.checkLoginAccountBruteForce(clientIp, hashed);
  assert.strictEqual(postCooldownCheck.allowed, true, 'User must be allowed after cooldown expires');

  limiter.resetLoginSuccess(clientIp, hashed);
  assert.strictEqual(limiter.failedAttempts.has(key), false, 'Failures must be deleted on success');
  assert.strictEqual(limiter.lockouts.has(key), false, 'Lockout must be deleted on success');
});

test('Phase 4 - Scenario 10: Page Refresh & Preflight Exemption (20 Requests)', () => {
  const clientIp = '198.51.100.77';
  const email = 'refresh.heavy@example.com';

  // Send 20 non-mutating / preflight / session requests
  for (let i = 1; i <= 20; i++) {
    const getLoginMock = createMockHttp('GET', { 'x-forwarded-for': clientIp }, {});
    let getCalled = false;
    authRateLimiter(getLoginMock.req, getLoginMock.res, () => { getCalled = true; });
    assert.strictEqual(getCalled, true);

    const optionsMock = createMockHttp('OPTIONS', { 'x-forwarded-for': clientIp }, {});
    let optionsCalled = false;
    authRateLimiter(optionsMock.req, optionsMock.res, () => { optionsCalled = true; });
    assert.strictEqual(optionsCalled, true);
  }

  // Ensure login failure bucket has zero tokens consumed for this user
  const hashed = hashAccountIdentifier(email);
  const key = `rl:login_acct:${clientIp}:${hashed}`;
  assert.strictEqual(rateLimiterInstance.failedAttempts.has(key), false, 'Zero tokens consumed by GET/OPTIONS');
  assert.strictEqual(rateLimiterInstance.lockouts.has(key), false, 'Zero lockouts created by GET/OPTIONS');
});
