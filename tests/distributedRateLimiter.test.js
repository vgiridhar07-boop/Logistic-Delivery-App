import test from 'node:test';
import assert from 'node:assert';
import {
  evaluateSlidingWindow,
  RATE_LIMIT_TIERS,
  getClientSubnet,
  validateStrictSchema,
  createDistributedRateLimiter,
} from '../server/middleware/distributedRateLimiter.js';
import { redis } from '../server/services/redisClient.js';

test('Distributed Rate Limiter: Redis Sliding Window Rate Evaluation', async () => {
  await redis.flushall();

  const testKey = `rl:test:user_${Date.now()}`;
  const limit = 5;
  const windowMs = 60000;

  // Make 5 requests - all must be allowed
  for (let i = 1; i <= 5; i++) {
    const res = await evaluateSlidingWindow({ key: testKey, limit, windowMs });
    assert.strictEqual(res.allowed, true, `Request #${i} must be allowed`);
    assert.strictEqual(res.remaining, 5 - i, `Remaining should be ${5 - i}`);
  }

  // 6th request within window must be blocked
  const blockedRes = await evaluateSlidingWindow({ key: testKey, limit, windowMs });
  assert.strictEqual(blockedRes.allowed, false, '6th request must be blocked');
  assert.strictEqual(blockedRes.remaining, 0);
  assert.ok(blockedRes.retryAfterSeconds >= 1);
  assert.ok(blockedRes.resetTimestampSec > Math.floor(Date.now() / 1000));
});

test('Distributed Rate Limiter: Express Middleware & RFC Headers', async () => {
  await redis.flushall();

  const limiter = createDistributedRateLimiter({
    name: 'test_strict',
    limit: 2,
    windowMs: 60000,
    prefix: 'rl:test_strict',
  });

  const mockReq = {
    ip: '192.168.1.42',
    user: { id: `user_mw_test_${Date.now()}` },
    headers: {},
  };

  const headers = {};
  let statusCode = 200;
  let jsonResponse = null;

  const mockRes = {
    setHeader: (k, v) => {
      headers[k] = v;
    },
    status: (code) => {
      statusCode = code;
      return {
        json: (data) => {
          jsonResponse = data;
        },
      };
    },
  };

  let nextCalled = false;
  const mockNext = () => {
    nextCalled = true;
  };

  // Request 1: Allowed
  nextCalled = false;
  await limiter(mockReq, mockRes, mockNext);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(headers['X-RateLimit-Limit'], 2);
  assert.strictEqual(headers['X-RateLimit-Remaining'], 1);

  // Request 2: Allowed
  nextCalled = false;
  await limiter(mockReq, mockRes, mockNext);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(headers['X-RateLimit-Remaining'], 0);

  // Request 3: Blocked with HTTP 429 and Retry-After header
  nextCalled = false;
  await limiter(mockReq, mockRes, mockNext);
  assert.strictEqual(nextCalled, false, 'Next should not be called when rate limit is exceeded');
  assert.strictEqual(statusCode, 429);
  assert.ok(headers['Retry-After'] >= 1);
  assert.strictEqual(jsonResponse.success, false);
  assert.strictEqual(jsonResponse.tier, 'test_strict');
});

test('Distributed Rate Limiter: Subnet IP Normalization', () => {
  assert.strictEqual(getClientSubnet('192.168.1.100'), '192.168.1.0/24');
  assert.strictEqual(getClientSubnet('10.0.5.234'), '10.0.5.0/24');
  assert.strictEqual(getClientSubnet('::ffff:172.16.0.45'), '172.16.0.0/24');
});

test('Defense-in-Depth: Strict Schema Validation & Mass-Assignment Protection', () => {
  const validator = validateStrictSchema(
    ['order_id', 'amount_cents', 'currency'],
    ['order_id', 'amount_cents']
  );

  let statusCode = 200;
  let jsonResponse = null;
  const mockRes = {
    status: (code) => {
      statusCode = code;
      return {
        json: (data) => {
          jsonResponse = data;
        },
      };
    },
  };

  // Case 1: Missing required field
  let nextCalled = false;
  const reqMissing = { body: { order_id: 'ord_123' } };
  validator(reqMissing, mockRes, () => {
    nextCalled = true;
  });
  assert.strictEqual(nextCalled, false);
  assert.strictEqual(statusCode, 400);
  assert.match(jsonResponse.error, /Missing required payload parameter: 'amount_cents'/);

  // Case 2: Mass-assignment privilege escalation attempt (e.g. role: admin)
  nextCalled = false;
  const reqMassAssignment = {
    body: {
      order_id: 'ord_123',
      amount_cents: 500,
      role: 'admin', // Malicious field
      is_active: 1,
    },
  };
  validator(reqMassAssignment, mockRes, () => {
    nextCalled = true;
  });
  assert.strictEqual(nextCalled, false);
  assert.strictEqual(statusCode, 400);
  assert.match(jsonResponse.error, /Security Violation: Unexpected payload fields detected/);

  // Case 3: Clean valid payload
  nextCalled = false;
  const reqClean = {
    body: {
      order_id: 'ord_123',
      amount_cents: 500,
      currency: 'INR',
    },
  };
  validator(reqClean, mockRes, () => {
    nextCalled = true;
  });
  assert.strictEqual(nextCalled, true);
});

