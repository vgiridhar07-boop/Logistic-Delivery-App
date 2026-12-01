import crypto from 'node:crypto';
import { env } from '../config/env.js';

export const SESSION_COOKIE_NAME = 'gt_session';
export const REFRESH_COOKIE_NAME = 'gt_refresh';
export const CSRF_COOKIE_NAME = 'gt_csrf';
export const OAUTH_TX_COOKIE_NAME = 'gt_oauth_tx';

const ACCESS_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour

export function parseCookies(req) {
  const header = req?.headers?.cookie;
  const cookies = {};
  if (!header || typeof header !== 'string') return cookies;

  const pairs = header.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    const rawVal = pair.slice(eqIndex + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function isHttpsRequest(req) {
  if (env.COOKIE_SECURE || env.NODE_ENV === 'production') return true;
  if (req?.secure) return true;
  const forwardedProto = req?.headers?.['x-forwarded-proto'];
  if (typeof forwardedProto === 'string' && forwardedProto.split(',')[0].trim() === 'https') {
    return true;
  }
  return false;
}

export function getCookieOptions(req, { httpOnly = true, maxAgeMs = ACCESS_MAX_AGE_MS } = {}) {
  const secure = isHttpsRequest(req);
  const configuredSameSite = String(env.COOKIE_SAMESITE || 'lax').toLowerCase();
  // SameSite=None requires Secure=true in modern browsers; enforce lax on local HTTP
  const sameSite = configuredSameSite === 'none' && secure ? 'none' : configuredSameSite === 'strict' ? 'strict' : 'lax';

  return {
    httpOnly,
    secure,
    sameSite,
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function setAuthSessionCookies(req, res, { accessToken, refreshToken }) {
  const refreshMaxAgeMs = (env.SESSION_LIFETIME_DAYS || 7) * 24 * 60 * 60 * 1000;
  const csrfToken = crypto.randomBytes(32).toString('hex');

  if (accessToken) {
    res.cookie(SESSION_COOKIE_NAME, accessToken, getCookieOptions(req, { httpOnly: true, maxAgeMs: ACCESS_MAX_AGE_MS }));
  }

  if (refreshToken) {
    res.cookie(REFRESH_COOKIE_NAME, refreshToken, getCookieOptions(req, { httpOnly: true, maxAgeMs: refreshMaxAgeMs }));
  }

  res.cookie(CSRF_COOKIE_NAME, csrfToken, getCookieOptions(req, { httpOnly: false, maxAgeMs: refreshMaxAgeMs }));
  return csrfToken;
}

export function clearAuthCookies(req, res) {
  const baseOpts = getCookieOptions(req, { httpOnly: true, maxAgeMs: 0 });
  res.clearCookie(SESSION_COOKIE_NAME, { ...baseOpts, maxAge: undefined });
  res.clearCookie(REFRESH_COOKIE_NAME, { ...baseOpts, maxAge: undefined });
  res.clearCookie(CSRF_COOKIE_NAME, { ...baseOpts, httpOnly: false, maxAge: undefined });
  res.clearCookie(OAUTH_TX_COOKIE_NAME, { ...baseOpts, maxAge: undefined });
}

export function csrfProtectionMiddleware(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  // Only enforce double-submit CSRF when authenticating via browser cookies
  if (req.authSource !== 'cookie') {
    return next();
  }

  const origin = req.headers.origin;
  if (origin && env.CORS_ALLOWED_ORIGINS.length > 0) {
    const allowed = env.CORS_ALLOWED_ORIGINS.includes(origin) || origin === env.FRONTEND_URL;
    if (!allowed) {
      return res.status(403).json({
        success: false,
        code: 'CSRF_ORIGIN_MISMATCH',
        error: 'Request origin is not permitted for cookie-authenticated mutations',
      });
    }
  }

  const cookies = parseCookies(req);
  const csrfCookie = cookies[CSRF_COOKIE_NAME];
  const csrfHeader = req.headers['x-csrf-token'];

  if (!csrfCookie || !csrfHeader || typeof csrfHeader !== 'string') {
    return res.status(403).json({
      success: false,
      code: 'CSRF_TOKEN_MISSING',
      error: 'Missing CSRF validation token for cookie session',
    });
  }

  const bufA = Buffer.from(csrfCookie, 'utf8');
  const bufB = Buffer.from(csrfHeader.trim(), 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return res.status(403).json({
      success: false,
      code: 'CSRF_TOKEN_INVALID',
      error: 'Invalid CSRF validation token',
    });
  }

  return next();
}
