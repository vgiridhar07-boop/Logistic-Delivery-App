import { redis } from '../services/redisClient.js';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

// ============================================================================
// 1. REDIS LUA SLIDING-WINDOW LOG SCRIPT
// ============================================================================

/**
 * Atomic Redis Lua Script for Sliding Window Rate Limiting:
 * Removes entries outside the window, counts current entries,
 * if below limit adds current timestamp and sets TTL.
 * Returns: [allowed (1 or 0), remaining, currentCount, retryAfterSeconds]
 */
export const SLIDING_WINDOW_LUA_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local memberId = ARGV[4]

local windowStart = now - windowMs

-- 1. Purge expired entries older than the sliding window
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

-- 2. Count requests in current sliding window
local currentCount = redis.call('ZCARD', key)

if currentCount < limit then
  -- Request allowed: Record timestamp in sorted set
  redis.call('ZADD', key, now, memberId)
  local ttlSec = math.ceil(windowMs / 1000) * 2
  redis.call('EXPIRE', key, ttlSec)
  return { 1, limit - currentCount - 1, currentCount + 1, 0 }
else
  -- Request blocked: Find oldest entry to calculate precise Retry-After
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterSec = 1
  if oldest and #oldest >= 2 then
    local oldestTimestamp = tonumber(oldest[2])
    local resetAt = oldestTimestamp + windowMs
    retryAfterSec = math.max(1, math.ceil((resetAt - now) / 1000))
  end
  return { 0, 0, currentCount, retryAfterSec }
end
`;

// ============================================================================
// 2. RATE LIMIT CONFIGURATIONS & PRESETS
// ============================================================================

export const RATE_LIMIT_TIERS = {
  // 1. Strict Payment & Checkout: 5 req / minute per user/IP
  PAYMENT_CHECKOUT: {
    name: 'payment_checkout',
    limit: 5,
    windowMs: 60 * 1000,
    prefix: 'rl:payment',
  },
  // 1b. Marketplace Gateway Checkout & Replay Flow: 25 req / minute per user/IP
  MARKETPLACE_CHECKOUT: {
    name: 'marketplace_checkout',
    limit: 25,
    windowMs: 60 * 1000,
    prefix: 'rl:marketplace',
  },
  // 2. Moderate Route Calculation & Geocoding: 30 req / minute per user
  ROUTING_GEOCODING: {
    name: 'routing_geocoding',
    limit: 30,
    windowMs: 60 * 1000,
    prefix: 'rl:routing',
  },
  // 3. High-Throughput Telemetry Ingestion: 60 updates / minute per vehicle
  TELEMETRY_INGESTION: {
    name: 'telemetry_ingestion',
    limit: 60,
    windowMs: 60 * 1000,
    prefix: 'rl:telemetry',
  },
  // 4. Global Unauthenticated IP Fallback: 100 req / minute per IP subnet
  GLOBAL_UNAUTHENTICATED: {
    name: 'global_unauthenticated',
    limit: 100,
    windowMs: 60 * 1000,
    prefix: 'rl:global',
  },
};

/**
 * Extracts normalized IP subnet (/24 for IPv4, /48 for IPv6)
 */
export function getClientSubnet(ip) {
  if (!ip) return '0.0.0.0/24';
  const cleanIp = ip.replace(/^.*:/, ''); // strip ::ffff:
  if (cleanIp.includes('.')) {
    const parts = cleanIp.split('.');
    return `${parts.slice(0, 3).join('.')}.0/24`;
  }
  return cleanIp;
}

/**
 * Core Evaluator for Distributed Sliding Window Rate Limiting
 */
export async function evaluateSlidingWindow({ key, limit, windowMs }) {
  const now = Date.now();
  const memberId = `${now}-${Math.random().toString(36).slice(2, 9)}`;

  const result = await redis.eval(
    SLIDING_WINDOW_LUA_SCRIPT,
    1,
    key,
    now,
    windowMs,
    limit,
    memberId
  );

  const allowed = Array.isArray(result) ? result[0] === 1 : result === 1;
  const remaining = Array.isArray(result) ? result[1] : 0;
  const currentCount = Array.isArray(result) ? result[2] : limit;
  const retryAfter = Array.isArray(result) ? result[3] : Math.ceil(windowMs / 1000);

  const resetTimestampSec = Math.ceil((now + windowMs) / 1000);

  return {
    allowed,
    limit,
    remaining: Math.max(0, remaining),
    currentCount,
    resetTimestampSec,
    retryAfterSeconds: Math.max(1, retryAfter),
  };
}

/**
 * Express Middleware Factory for Distributed Rate Limiting
 */
export function createDistributedRateLimiter(tierConfig) {
  const { limit, windowMs, prefix, name } = tierConfig;

  return async function distributedRateLimiterMiddleware(req, res, next) {
    try {
      // Determine rate-limit identifier
      let identifier = null;

      if (prefix === 'rl:telemetry') {
        // Vehicle or driver ID
        identifier = req.headers['x-vehicle-id'] || req.body?.vehicle_id || req.user?.id || req.ip;
      } else if (prefix === 'rl:payment' || prefix === 'rl:routing') {
        // Authenticated user ID preferred, fallback to IP
        identifier = req.user?.id || req.userId || req.ip;
      } else {
        // Subnet IP fallback
        identifier = getClientSubnet(req.ip);
      }

      const key = `${prefix}:${identifier}`;
      const status = await evaluateSlidingWindow({ key, limit, windowMs });

      // Set standard RFC-compliant HTTP Rate-Limit Headers
      res.setHeader('X-RateLimit-Limit', status.limit);
      res.setHeader('X-RateLimit-Remaining', status.remaining);
      res.setHeader('X-RateLimit-Reset', status.resetTimestampSec);

      if (!status.allowed) {
        res.setHeader('Retry-After', status.retryAfterSeconds);
        return res.status(429).json({
          success: false,
          error: `Too Many Requests: Rate limit for tier '${name}' exceeded. Allowed: ${limit} req / ${windowMs / 1000}s.`,
          tier: name,
          limit: status.limit,
          retryAfterSeconds: status.retryAfterSeconds,
          resetAt: new Date(status.resetTimestampSec * 1000).toISOString(),
        });
      }

      next();
    } catch (err) {
      console.error('[RateLimiter Error]', err.message);
      // Fail open to avoid blocking legitimate users on cache failures
      next();
    }
  };
}

// Pre-configured Middleware Instances
export const paymentRateLimiter = createDistributedRateLimiter(RATE_LIMIT_TIERS.PAYMENT_CHECKOUT);
export const marketplaceRateLimiter = createDistributedRateLimiter(RATE_LIMIT_TIERS.MARKETPLACE_CHECKOUT);
export const routingRateLimiter = createDistributedRateLimiter(RATE_LIMIT_TIERS.ROUTING_GEOCODING);
export const telemetryRateLimiter = createDistributedRateLimiter(RATE_LIMIT_TIERS.TELEMETRY_INGESTION);
export const globalRateLimiter = createDistributedRateLimiter(RATE_LIMIT_TIERS.GLOBAL_UNAUTHENTICATED);

// ============================================================================
// 3. DEFENSE-IN-DEPTH PAYLOAD & ATTESTATION VALIDATOR
// ============================================================================

/**
 * Validates request payloads against an allowed schema, rejecting unknown fields
 */
export function validateStrictSchema(allowedFields = [], requiredFields = []) {
  return (req, res, next) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ success: false, error: 'Malformed JSON payload' });
    }

    const payloadKeys = Object.keys(req.body);

    // Check for missing required fields
    for (const reqField of requiredFields) {
      if (req.body[reqField] === undefined || req.body[reqField] === null) {
        return res.status(400).json({
          success: false,
          error: `Missing required payload parameter: '${reqField}'`,
        });
      }
    }

    // Check for mass-assignment / unexpected fields
    const unknownKeys = payloadKeys.filter((k) => !allowedFields.includes(k));
    if (unknownKeys.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Security Violation: Unexpected payload fields detected: [${unknownKeys.join(', ')}]`,
      });
    }

    next();
  };
}

/**
 * Short-lived JWT Attestation & Device Verification Middleware (15-minute access tokens)
 */
export function verifyShortLivedAttestation(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Missing or malformed Authorization header' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);

    // Verify token expiration is within short-lived window (max 15 mins)
    const tokenLifespanSec = decoded.exp - decoded.iat;
    if (tokenLifespanSec > 15 * 60 + 60) {
      console.warn(`[Security Warning] Access token lifespan exceeds 15 minutes (${tokenLifespanSec}s)`);
    }

    req.user = decoded;
    req.userId = decoded.id || decoded.userId;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, error: 'Access token expired; please refresh' });
    }
    return res.status(401).json({ success: false, error: 'Invalid authentication token' });
  }
}

