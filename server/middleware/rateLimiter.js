import crypto from 'node:crypto';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';

// ============================================================================
// 1. EXACT CALIBRATED TIMING & WINDOW CONSTANTS (PHASE 3 SPECIFICATION)
// ============================================================================

// Tier 1: Per-IP General API / Page Load (120 req / 1 min, 15s soft cooldown)
export const TIER1_GENERAL_LIMIT = 120;
export const TIER1_GENERAL_WINDOW_MS = 60 * 1000; // 60,000 ms = 1 minute
export const TIER1_GENERAL_COOLDOWN_SECONDS = 15;

// Tier 2: Per-IP Login Velocity (NAT-Safe: 30 attempts / 15 min, 60s cooldown)
export const TIER2_LOGIN_IP_LIMIT = 30;
export const TIER2_LOGIN_IP_WINDOW_MS = 15 * 60 * 1000; // 900,000 ms = 15 minutes
export const TIER2_LOGIN_IP_COOLDOWN_SECONDS = 60;

// Tier 3: Per-IP + Account Brute-Force (5 failed attempts allowed / 15 min, Progressive backoff on 6th attempt)
export const TIER3_BRUTE_FORCE_FAIL_LIMIT = 5;
export const TIER3_BRUTE_FORCE_WINDOW_MS = 15 * 60 * 1000; // 900,000 ms = 15 minutes

// Tier 4: Token Refresh / Session Check (60 req / 5 min, 10s cooldown)
export const TIER4_SESSION_LIMIT = 60;
export const TIER4_SESSION_WINDOW_MS = 5 * 60 * 1000; // 300,000 ms = 5 minutes
export const TIER4_SESSION_COOLDOWN_SECONDS = 10;

// ============================================================================
// 2. IP & IDENTIFIER NORMALIZATION UTILITIES
// ============================================================================

/**
 * Normalizes IP addresses:
 * - Strips IPv4 ports (192.0.2.1:54321 -> 192.0.2.1)
 * - Normalizes IPv4-mapped IPv6 (::ffff:192.0.2.1 -> 192.0.2.1)
 * - Groups IPv6 addresses into /64 subnets
 */
export function normalizeIp(ip) {
  if (!ip || typeof ip !== 'string') return '127.0.0.1';

  let clean = ip.trim();

  // Strip IPv4-mapped IPv6 prefix
  if (clean.startsWith('::ffff:')) {
    clean = clean.substring(7);
  }

  // Strip port from IPv4 if present
  if (clean.includes('.') && clean.includes(':')) {
    clean = clean.split(':')[0];
  }

  // Group IPv6 by /64 prefix to prevent rotation through 2^64 addresses
  if (clean.includes(':')) {
    const hextets = clean.split(':').filter(Boolean);
    const prefix64 = hextets.slice(0, 4).join(':');
    return `${prefix64}::/64`;
  }

  return clean;
}

/**
 * Extracts the real client IP from trusted reverse proxy headers or socket
 */
export function extractClientIp(req) {
  // 1. Cloudflare / CDN headers
  const cfIp = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
  let rawIp = Array.isArray(cfIp) ? cfIp[0] : cfIp;

  // 2. X-Forwarded-For (leftmost IP represents original client when proxy is trusted)
  if (!rawIp && req.headers['x-forwarded-for']) {
    const forwarded = Array.isArray(req.headers['x-forwarded-for'])
      ? req.headers['x-forwarded-for'][0]
      : req.headers['x-forwarded-for'];
    const parts = forwarded.split(',').map((p) => p.trim());
    rawIp = parts[0];
  }

  // 3. Fallback to Express req.ip or socket remote address
  if (!rawIp) {
    rawIp = req.deviceInfo?.ipAddress || req.ip || req.socket?.remoteAddress || '127.0.0.1';
  }

  return normalizeIp(rawIp);
}

/**
 * SHA-256 blind hashing for account identifiers (email/username)
 * Prevents storing plaintext PII in rate-limiting keys, memory, or logs
 */
export function hashAccountIdentifier(account, pepper = env.JWT_SECRET || 'goods_transport_pepper_2026') {
  const normalized = String(account || 'anonymous_user').trim().toLowerCase();
  return crypto.createHash('sha256').update(`${pepper}:${normalized}`).digest('hex');
}

/**
 * Calculates progressive cooldown durations based on consecutive failure count (Phase 3.2)
 * Attempts 1 to 5: 0s (no lockout)
 * Attempt 6 (5 failures reached): 30s
 * Attempt 7 (6 failures reached): 60s
 * Attempt 8 (7 failures reached): 120s (2m)
 * Attempt 9 (8 failures reached): 300s (5m)
 * Attempt 10+ (9+ failures reached): 900s (15m)
 */
export function calculateProgressiveCooldown(failureCount, baseWindowMs = TIER3_BRUTE_FORCE_WINDOW_MS) {
  if (failureCount < 5) return 0;
  if (failureCount === 5 || failureCount === 6) return 30;
  if (failureCount === 7) return 60;
  if (failureCount === 8) return 120;
  if (failureCount === 9) return 300;
  return Math.min(Math.ceil(baseWindowMs / 1000), 900);
}

// ============================================================================
// 3. RATE LIMITER CORE ENGINE
// ============================================================================

export class RateLimiter {
  constructor(options = {}) {
    // Memory stores: key -> array of timestamps
    this.authAttempts = new Map();
    this.failedAttempts = new Map();
    // Lockouts: key -> { lockedUntil: timestamp, failureCount: number }
    this.lockouts = new Map();
    // Token buckets: key -> { tokens: number, lastRefill: timestamp }
    this.tokenBuckets = new Map();

    this.failOpenSimulated = options.failOpenSimulated || false;

    // Bounded memory cleaner running every 60s to prevent memory leaks
    this.cleanupInterval = setInterval(() => this.purgeExpiredEntries(), 60000);
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  /**
   * Purge expired entries older than the sliding window
   */
  purgeExpiredEntries(windowMs = TIER3_BRUTE_FORCE_WINDOW_MS) {
    const now = Date.now();

    for (const [key, timestamps] of this.authAttempts.entries()) {
      const valid = timestamps.filter((t) => now - t < windowMs);
      if (valid.length === 0) this.authAttempts.delete(key);
      else this.authAttempts.set(key, valid);
    }

    for (const [key, timestamps] of this.failedAttempts.entries()) {
      const valid = timestamps.filter((t) => now - t < windowMs);
      if (valid.length === 0) this.failedAttempts.delete(key);
      else this.failedAttempts.set(key, valid);
    }

    for (const [key, lockout] of this.lockouts.entries()) {
      if (now >= lockout.lockedUntil) {
        this.lockouts.delete(key);
      }
    }
  }

  /**
   * Fail-open execution wrapper with strict 250ms timeout (Phase 3.3)
   */
  async executeWithFailOpen(actionFn, fallbackValue) {
    if (this.failOpenSimulated) {
      console.warn('[RateLimiter Fail-Open] Simulated store outage triggered. Failing open to allow login.');
      return fallbackValue;
    }

    try {
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Rate limiter store timed out after 250ms')), 250)
      );
      return await Promise.race([Promise.resolve(actionFn()), timeoutPromise]);
    } catch (err) {
      console.warn(`[RateLimiter Fail-Open] Store error (${err.message}). Permitting login request to proceed.`);
      return fallbackValue;
    }
  }

  /**
   * Tier 1: Per-IP General API / Page Load (120 req / 1 min)
   */
  checkGeneralApi(ip, maxRequests = TIER1_GENERAL_LIMIT, windowMs = TIER1_GENERAL_WINDOW_MS) {
    const key = `rl:general:ip:${ip}`;
    const now = Date.now();
    let timestamps = this.authAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] || now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds: Math.min(retryAfterSeconds, TIER1_GENERAL_COOLDOWN_SECONDS),
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil((oldest + windowMs) / 1000),
        reason: 'Too many API requests from this IP address. Please slow down.',
      };
    }

    timestamps.push(now);
    this.authAttempts.set(key, timestamps);

    return {
      allowed: true,
      remaining: maxRequests - timestamps.length,
      limit: maxRequests,
      resetTimestamp: Math.ceil((now + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Tier 2: Per-IP Login Velocity (NAT-Safe: 30 attempts / 15 min)
   */
  checkLoginIpVelocity(ip, maxRequests = TIER2_LOGIN_IP_LIMIT, windowMs = TIER2_LOGIN_IP_WINDOW_MS) {
    const key = `rl:login_ip:${ip}`;
    const now = Date.now();

    // Check if IP is in velocity cooldown
    const lockout = this.lockouts.get(key);
    if (lockout && now < lockout.lockedUntil) {
      const retryAfterSeconds = Math.max(1, Math.ceil((lockout.lockedUntil - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil(lockout.lockedUntil / 1000),
        reason: `Too many login attempts from this network. Please wait ${retryAfterSeconds} seconds.`,
      };
    }

    let timestamps = this.authAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);

    if (timestamps.length >= maxRequests) {
      const lockedUntil = now + TIER2_LOGIN_IP_COOLDOWN_SECONDS * 1000;
      this.lockouts.set(key, { lockedUntil, failureCount: timestamps.length });
      return {
        allowed: false,
        retryAfterSeconds: TIER2_LOGIN_IP_COOLDOWN_SECONDS,
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil(lockedUntil / 1000),
        reason: `Too many login attempts from this network. Please wait ${TIER2_LOGIN_IP_COOLDOWN_SECONDS} seconds.`,
      };
    }

    timestamps.push(now);
    this.authAttempts.set(key, timestamps);

    return {
      allowed: true,
      remaining: maxRequests - timestamps.length,
      limit: maxRequests,
      resetTimestamp: Math.ceil((now + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Tier 3: Per-IP + Account Brute-Force (6 failed attempts / 15 min with progressive backoff)
   */
  checkLoginAccountBruteForce(ip, hashedAccount, maxFailures = TIER3_BRUTE_FORCE_FAIL_LIMIT, windowMs = TIER3_BRUTE_FORCE_WINDOW_MS) {
    const key = `rl:login_acct:${ip}:${hashedAccount}`;
    const now = Date.now();

    // 1. Check active progressive lockout
    const lockout = this.lockouts.get(key);
    if (lockout && now < lockout.lockedUntil) {
      const retryAfterSeconds = Math.max(1, Math.ceil((lockout.lockedUntil - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        remaining: 0,
        limit: maxFailures,
        resetTimestamp: Math.ceil(lockout.lockedUntil / 1000),
        reason: `Too many failed login attempts. Please wait ${retryAfterSeconds} seconds before trying again.`,
      };
    }

    // 2. Clean sliding window
    let timestamps = this.failedAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);
    this.failedAttempts.set(key, timestamps);

    // 3. Check if threshold reached
    if (timestamps.length >= maxFailures) {
      const prevFailures = lockout?.failureCount || timestamps.length;
      const cooldownSec = calculateProgressiveCooldown(prevFailures, windowMs);
      const lockedUntil = now + cooldownSec * 1000;

      this.lockouts.set(key, { lockedUntil, failureCount: prevFailures });

      return {
        allowed: false,
        retryAfterSeconds: cooldownSec,
        remaining: 0,
        limit: maxFailures,
        resetTimestamp: Math.ceil(lockedUntil / 1000),
        reason: `Too many failed login attempts. Please wait ${cooldownSec} seconds before trying again.`,
      };
    }

    const remaining = maxFailures - timestamps.length;
    return {
      allowed: true,
      remaining,
      limit: maxFailures,
      resetTimestamp: Math.ceil((now + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Tier 4: Token Refresh / Session Check (60 req / 5 min)
   */
  checkSessionRateLimit(ipOrUser, maxRequests = TIER4_SESSION_LIMIT, windowMs = TIER4_SESSION_WINDOW_MS) {
    const key = `rl:session:${ipOrUser}`;
    const now = Date.now();
    let timestamps = this.authAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] || now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      return {
        allowed: false,
        retryAfterSeconds: Math.min(retryAfterSeconds, TIER4_SESSION_COOLDOWN_SECONDS),
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil((oldest + windowMs) / 1000),
        reason: 'Too many session verification requests. Please wait a moment.',
      };
    }

    timestamps.push(now);
    this.authAttempts.set(key, timestamps);

    return {
      allowed: true,
      remaining: maxRequests - timestamps.length,
      limit: maxRequests,
      resetTimestamp: Math.ceil((now + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  /**
   * Records a failed login attempt (401/403 status code) against Tier 3 key
   */
  recordLoginFailure(ip, hashedAccount, windowMs = TIER3_BRUTE_FORCE_WINDOW_MS) {
    const key = `rl:login_acct:${ip}:${hashedAccount}`;
    const now = Date.now();

    let timestamps = this.failedAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);
    timestamps.push(now);
    this.failedAttempts.set(key, timestamps);

    // If failures hit or exceed threshold, set progressive cooldown
    if (timestamps.length >= TIER3_BRUTE_FORCE_FAIL_LIMIT) {
      const prevFailures = this.lockouts.get(key)?.failureCount || timestamps.length;
      const cooldownSec = calculateProgressiveCooldown(prevFailures, windowMs);
      this.lockouts.set(key, {
        lockedUntil: now + cooldownSec * 1000,
        failureCount: prevFailures,
      });
    }
  }

  /**
   * Resets Tier 3 failure counter immediately upon successful login (2xx status code)
   */
  resetLoginSuccess(ip, hashedAccount) {
    const key = `rl:login_acct:${ip}:${hashedAccount}`;
    this.failedAttempts.delete(key);
    this.lockouts.delete(key);
  }

  // ==========================================================================
  // BACKWARDS-COMPATIBILITY METHODS FOR EXISTING INTEGRATION TESTS
  // ==========================================================================

  checkAuthLimit(key, maxRequests = 5, windowMs = 15 * 60 * 1000) {
    const now = Date.now();
    const lockout = this.lockouts.get(key);
    if (lockout && now < lockout.lockedUntil) {
      const retryAfterSeconds = Math.ceil((lockout.lockedUntil - now) / 1000);
      return {
        allowed: false,
        retryAfterSeconds,
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil(lockout.lockedUntil / 1000),
        reason: 'Account or IP temporarily locked due to repeated authentication failures',
      };
    }

    let timestamps = this.authAttempts.get(key) || [];
    timestamps = timestamps.filter((t) => now - t < windowMs);

    if (timestamps.length >= maxRequests) {
      const prevFailures = lockout?.failureCount || 0;
      const nextFailures = prevFailures + 1;
      const lockoutMultiplier = Math.pow(2, Math.min(nextFailures - 1, 3));
      const lockoutDurationMs = windowMs * lockoutMultiplier;
      const lockedUntil = now + lockoutDurationMs;

      this.lockouts.set(key, { lockedUntil, failureCount: nextFailures });
      const retryAfterSeconds = Math.ceil(lockoutDurationMs / 1000);

      return {
        allowed: false,
        retryAfterSeconds,
        remaining: 0,
        limit: maxRequests,
        resetTimestamp: Math.ceil(lockedUntil / 1000),
        reason: `Too many authentication attempts. Please wait ${retryAfterSeconds} seconds before trying again.`,
      };
    }

    timestamps.push(now);
    this.authAttempts.set(key, timestamps);

    return {
      allowed: true,
      remaining: maxRequests - timestamps.length,
      limit: maxRequests,
      resetTimestamp: Math.ceil((timestamps[0] + windowMs) / 1000),
      retryAfterSeconds: 0,
    };
  }

  checkTokenBucket(key, capacity = 60, refillPerSecond = 1, burst = 10) {
    const now = Date.now();
    const maxCapacity = capacity + burst;

    let bucket = this.tokenBuckets.get(key);
    if (!bucket) {
      bucket = { tokens: maxCapacity, lastRefill: now };
      this.tokenBuckets.set(key, bucket);
    } else {
      const elapsedSeconds = (now - bucket.lastRefill) / 1000;
      bucket.tokens = Math.min(maxCapacity, bucket.tokens + elapsedSeconds * refillPerSecond);
      bucket.lastRefill = now;
    }

    if (bucket.tokens < 1) {
      const retryAfterSeconds = Math.ceil((1 - bucket.tokens) / refillPerSecond);
      return {
        allowed: false,
        remaining: 0,
        limit: capacity,
        retryAfterSeconds,
        resetTimestamp: Math.ceil((now + retryAfterSeconds * 1000) / 1000),
      };
    }

    bucket.tokens -= 1;
    return {
      allowed: true,
      remaining: Math.floor(bucket.tokens),
      limit: capacity,
      retryAfterSeconds: 0,
      resetTimestamp: Math.ceil((now + 60000) / 1000),
    };
  }

  checkTargetedFailedLimit(compositeKey, maxFailures = 5, windowMs = 15 * 60 * 1000) {
    const [ip, hash] = compositeKey.replace('rl:login_acct:', '').split(':');
    return this.checkLoginAccountBruteForce(ip, hash, maxFailures, windowMs);
  }

  recordAuthFailure(compositeKey, windowMs = 15 * 60 * 1000) {
    const [ip, hash] = compositeKey.replace('rl:login_acct:', '').split(':');
    return this.recordLoginFailure(ip, hash, windowMs);
  }

  resetAuthSuccess(compositeKey) {
    const [ip, hash] = compositeKey.replace('rl:login_acct:', '').split(':');
    return this.resetLoginSuccess(ip, hash);
  }
}

export const rateLimiterInstance = new RateLimiter();

// ============================================================================
// 4. EXPRESS MIDDLEWARES (TIER 1, TIER 2+3, TIER 4)
// ============================================================================

/**
 * Express middleware for login authentication:
 * Evaluates Tier 2 (Per-IP Velocity) and Tier 3 (Targeted Brute-Force).
 * Strictly excludes GET, HEAD, OPTIONS.
 * Resets on HTTP 2xx.
 */
export function authRateLimiter(req, res, next) {
  // 1. Exclude OPTIONS pre-flight and non-mutating requests
  if (req.method === 'OPTIONS' || req.method === 'GET' || req.method === 'HEAD') {
    return next();
  }

  // 2. Extract and normalize client IP reliably
  const clientIp = extractClientIp(req);

  // 3. Extract and blind target account identifier
  const rawIdentifier = req.body?.email || req.body?.phone || req.body?.username || 'anonymous_user';
  const hashedAccount = hashAccountIdentifier(rawIdentifier);

  // 4. Evaluate Tier 2: Per-IP Login Velocity (30 attempts / 15 min)
  const tier2Check = rateLimiterInstance.checkLoginIpVelocity(clientIp);
  if (!tier2Check.allowed) {
    return respondRateLimited(res, clientIp, 'login_ip', tier2Check);
  }

  // 5. Evaluate Tier 3: Per-IP + Account Brute-Force (6 failed attempts / 15 min)
  const tier3Check = rateLimiterInstance.checkLoginAccountBruteForce(clientIp, hashedAccount);
  if (!tier3Check.allowed) {
    return respondRateLimited(res, clientIp, 'login_acct', tier3Check);
  }

  // Set standardized RFC 9110 RateLimit headers
  res.setHeader('RateLimit-Limit', TIER3_BRUTE_FORCE_FAIL_LIMIT);
  res.setHeader('RateLimit-Remaining', tier3Check.remaining);
  res.setHeader('RateLimit-Reset', tier3Check.resetTimestamp);
  res.setHeader('X-RateLimit-Limit', TIER3_BRUTE_FORCE_FAIL_LIMIT);
  res.setHeader('X-RateLimit-Remaining', tier3Check.remaining);
  res.setHeader('X-RateLimit-Reset', tier3Check.resetTimestamp);

  // 6. Response Hook: Only penalize failed logins (401/403) and RESET immediately on success (2xx)
  res.on('finish', () => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      rateLimiterInstance.resetLoginSuccess(clientIp, hashedAccount);
    } else if (res.statusCode === 401 || res.statusCode === 403) {
      rateLimiterInstance.recordLoginFailure(clientIp, hashedAccount);
    }
  });

  next();
}

/**
 * Express middleware for Tier 4: Session Check & Token Refresh (/me, /refresh)
 * (60 req / 5 min, 10s cooldown)
 */
export function sessionRateLimiter(req, res, next) {
  if (req.method === 'OPTIONS') return next();

  const ip = extractClientIp(req);
  const identifier = req.user?.id ? `user_${req.user.id}` : `ip_${ip}`;

  const check = rateLimiterInstance.checkSessionRateLimit(identifier);
  if (!check.allowed) {
    return respondRateLimited(res, ip, 'session', check);
  }

  res.setHeader('RateLimit-Limit', TIER4_SESSION_LIMIT);
  res.setHeader('RateLimit-Remaining', check.remaining);
  res.setHeader('RateLimit-Reset', check.resetTimestamp);
  next();
}

/**
 * Express middleware for Tier 1: General API requests (120 req / 1 min)
 */
export function generalApiRateLimiter(req, res, next) {
  if (req.method === 'OPTIONS' || req.path === '/api/health' || req.path.startsWith('/assets/')) {
    return next();
  }

  const ip = extractClientIp(req);
  const check = rateLimiterInstance.checkGeneralApi(ip);

  if (!check.allowed) {
    return respondRateLimited(res, ip, 'general_api', check);
  }

  res.setHeader('RateLimit-Limit', TIER1_GENERAL_LIMIT);
  res.setHeader('RateLimit-Remaining', check.remaining);
  res.setHeader('RateLimit-Reset', check.resetTimestamp);
  next();
}

/**
 * Standardized 429 response adhering strictly to RFC 9110 and Phase 3 specifications
 */
function respondRateLimited(res, clientIp, tierTriggered, checkResult) {
  const retryAfter = checkResult.retryAfterSeconds;

  res.setHeader('Retry-After', retryAfter);
  res.setHeader('RateLimit-Limit', checkResult.limit);
  res.setHeader('RateLimit-Remaining', 0);
  res.setHeader('RateLimit-Reset', retryAfter);
  res.setHeader('X-RateLimit-Limit', checkResult.limit);
  res.setHeader('X-RateLimit-Remaining', 0);
  res.setHeader('X-RateLimit-Reset', checkResult.resetTimestamp);

  console.warn(
    `[RateLimiter Warning] Rate limit triggered | IP: ${clientIp} | Tier: ${tierTriggered} | Retry-After: ${retryAfter}s`
  );

  try {
    appDb.execute(
      `INSERT INTO analytics_events (id, event_type, ip_address, status_code, metadata_json)
       VALUES (?, 'RATE_LIMIT_AUTH_TRIGGERED', ?, 429, ?)`,
      [
        `evt-${Date.now()}-${Math.random().toString(36).substring(7)}`,
        clientIp,
        JSON.stringify({ tier: tierTriggered, retryAfterSeconds: retryAfter }),
      ]
    );
  } catch {
    // Ignore analytics write errors
  }

  return res.status(429).json({
    error: 'too_many_requests',
    message: checkResult.reason || 'Too many requests. Please wait before trying again.',
    retryAfterSeconds: retryAfter,
  });
}

/**
 * Express middleware for general API token-bucket rate limiting (Order routes backward compat)
 */
export function apiRateLimiter(req, res, next) {
  const key = req.user?.id ? `user_${req.user.id}` : `ip_${extractClientIp(req)}`;
  const result = rateLimiterInstance.checkTokenBucket(key, 60, 1, 10);

  res.setHeader('RateLimit-Limit', result.limit);
  res.setHeader('RateLimit-Remaining', result.remaining);
  res.setHeader('RateLimit-Reset', result.resetTimestamp);
  res.setHeader('X-RateLimit-Limit', result.limit);
  res.setHeader('X-RateLimit-Remaining', result.remaining);
  res.setHeader('X-RateLimit-Reset', result.resetTimestamp);

  if (!result.allowed) {
    res.setHeader('Retry-After', result.retryAfterSeconds);
    return res.status(429).json({
      error: 'too_many_requests',
      message: 'You have exceeded the request rate allowance. Please slow down your requests.',
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }

  next();
}
