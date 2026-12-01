import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { AuthService, mapGoogleError } from '../services/authService.js';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import { botProtectionMiddleware } from '../middleware/botProtection.js';
import { authenticateUser } from '../middleware/authenticate.js';
import {
  CSRF_COOKIE_NAME,
  OAUTH_TX_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  clearAuthCookies,
  csrfProtectionMiddleware,
  getCookieOptions,
  parseCookies,
  setAuthSessionCookies,
} from '../middleware/cookies.js';

export const authRouter = express.Router();

function buildFrontendRedirect(params = {}, pathSuffix = '/') {
  const baseUrl = new URL(env.FRONTEND_URL || 'http://localhost:5173');
  if (pathSuffix && pathSuffix.startsWith('/') && !pathSuffix.startsWith('//')) {
    baseUrl.pathname = pathSuffix;
  }
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      baseUrl.searchParams.set(k, String(v));
    }
  }
  return baseUrl.toString();
}

/**
 * Shared Google OAuth 2.0 Callback Handler.
 * Mounted on BOTH `GET /api/auth/google/callback` AND root `GET /` (to support `http://localhost:3001` redirect URI).
 */
export async function handleGoogleOAuthCallback(req, res) {
  const cookies = parseCookies(req);
  const signedTx = cookies[OAUTH_TX_COOKIE_NAME];

  // Clear temporary OAuth transaction cookie immediately (one-time use)
  res.clearCookie(
    OAUTH_TX_COOKIE_NAME,
    getCookieOptions(req, { httpOnly: true, maxAgeMs: 0 })
  );

  // 1. Handle explicit Google OAuth error redirects (e.g. access_denied, redirect_uri_mismatch)
  if (req.query.error) {
    const errorCode = String(req.query.error).toLowerCase();
    const errorDesc = req.query.error_description ? String(req.query.error_description) : undefined;
    console.warn(`[GoogleOAuth Callback Error] code=${errorCode} desc=${errorDesc || ''}`);
    return res.redirect(
      buildFrontendRedirect({
        auth_error: errorCode,
        auth_message: mapGoogleError(errorCode, errorDesc),
      })
    );
  }

  try {
    // 2. Validate CSRF state & PKCE cookie
    const tx = AuthService.verifyOAuthTxCookie(signedTx, req.query.state);

    // 3. Exchange authorization code + PKCE verifier server-side using GOOGLE_CLIENT_SECRET
    const code = req.query.code ? String(req.query.code) : '';
    const verifiedProfile = await AuthService.exchangeGoogleAuthorizationCode({
      code,
      codeVerifier: tx.codeVerifier,
      expectedNonce: tx.nonce,
    });

    // 4. Upsert or link verified user & issue persistent device session
    const loginResult = await AuthService.handleGoogleLogin({
      googleId: verifiedProfile.sub,
      email: verifiedProfile.email,
      name: verifiedProfile.name,
      picture: verifiedProfile.picture,
      role: tx.role || 'customer',
      deviceInfo: req.deviceInfo,
    });

    // 5. Store session securely ONLY in HttpOnly cookies (never URL params or localStorage!)
    setAuthSessionCookies(req, res, loginResult.tokens);

    return res.redirect(buildFrontendRedirect({}, tx.returnTo || '/'));
  } catch (err) {
    const errCode = err.code || 'oauth_callback_failed';
    console.error(`[GoogleOAuth Callback Failure] code=${errCode} message=${err.message}`);
    return res.redirect(
      buildFrontendRedirect({
        auth_error: errCode,
        auth_message: mapGoogleError(errCode, err.message),
      })
    );
  }
}

/**
 * Issue / ensure double-submit CSRF cookie for SPA clients before unauthenticated/cookie requests
 */
authRouter.get('/csrf', (req, res) => {
  const cookies = parseCookies(req);
  let csrf = cookies[CSRF_COOKIE_NAME];
  if (!csrf) {
    csrf = crypto.randomBytes(32).toString('hex');
    const maxAgeMs = (env.SESSION_LIFETIME_DAYS || 7) * 24 * 60 * 60 * 1000;
    res.cookie(CSRF_COOKIE_NAME, csrf, getCookieOptions(req, { httpOnly: false, maxAgeMs }));
  }
  res.json({ success: true });
});

/**
 * User Registration
 */
authRouter.post('/register', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const {
      name,
      email,
      phone,
      password,
      role,
      isAdmin,
      is_admin,
      permissions,
      country,
      state,
      district,
      upiId,
      upi_id,
      phonePeNumber,
      phonepe_number,
      upiOrPhonePe,
    } = req.body;
    const targetRole = role ? String(role).trim().toLowerCase() : 'customer';
    if (!['customer', 'driver'].includes(targetRole) || isAdmin === true || is_admin === true || permissions !== undefined) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: public self-registration is restricted to customer and driver accounts',
      });
    }
    const forbiddenRegisterFields = [
      'upi_verified',
      'upiVerified',
      'upi_verification_status',
      'upiVerificationStatus',
      'vendor_id',
      'vendorId',
      'kyc_status',
      'kycStatus',
      'split_eligible',
      'splitEligible',
      'payout_bank_status',
      'payoutBankStatus',
      'upi_payout_enabled',
      'upiPayoutEnabled',
    ];
    for (const field of forbiddenRegisterFields) {
      if (Object.hasOwn(req.body || {}, field)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_VERIFICATION_FIELD',
          error: `Verification/payout field '${field}' cannot be supplied during registration`,
        });
      }
    }

    await AuthService.registerUser({
      name,
      email,
      phone,
      password,
      role: targetRole,
      country,
      state,
      district,
      upiId: upiId ?? upi_id ?? upiOrPhonePe,
      phonePeNumber: phonePeNumber ?? phonepe_number,
    });

    const loginResult = await AuthService.loginUser(email, password, req.deviceInfo);
    setAuthSessionCookies(req, res, loginResult.tokens);

    res.status(201).json({
      success: true,
      message: 'Account registered successfully',
      user: loginResult.user,
      session: loginResult.session,
      expiresIn: loginResult.tokens.expiresIn,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

/**
 * Public Registered Presets (Non-mutating)
 */
authRouter.get('/presets', (req, res) => {
  const presets = [
    {
      role: 'customer',
      email: 'customer@goodstransport.com',
      name: 'Demo Logistics Customer',
      presetType: 'registered_demo',
    },
    {
      role: 'driver',
      email: 'driver@goodstransport.com',
      name: 'Demo Delivery Partner',
      presetType: 'registered_demo',
    },
    {
      role: 'admin',
      email: 'admin@goodstransport.com',
      name: 'System Administrator',
      presetType: 'registered_demo',
    },
  ];
  res.json({ success: true, data: presets });
});

/**
 * User Login (sets HttpOnly session & refresh cookies)
 */
authRouter.post('/login', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, error: 'Email and password are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const plainPassword = String(password);

    const result = await AuthService.loginUser(cleanEmail, plainPassword, req.deviceInfo);
    setAuthSessionCookies(req, res, result.tokens);

    res.json({
      success: true,
      user: result.user,
      session: result.session,
      expiresIn: result.tokens.expiresIn,
    });
  } catch (err) {
    res.status(401).json({ success: false, error: err.message });
  }
});

/**
 * Non-secret Google OAuth 2.0 public metadata for frontend discovery
 */
authRouter.get('/google/config', (req, res) => {
  const configured = AuthService.isGoogleOAuthConfigured();
  let backendOAuthStartUrl = '/api/auth/google/start';
  try {
    const redirectOrigin = new URL(env.GOOGLE_REDIRECT_URI).origin;
    backendOAuthStartUrl = `${redirectOrigin}/api/auth/google/start`;
  } catch {
    backendOAuthStartUrl = '/api/auth/google/start';
  }

  res.json({
    success: true,
    configured,
    clientId: configured ? env.GOOGLE_CLIENT_ID : '',
    redirectUri: env.GOOGLE_REDIRECT_URI,
    frontendUrl: env.FRONTEND_URL,
    oauthStartUrl: backendOAuthStartUrl,
    environment: env.NODE_ENV || 'development',
  });
});

/**
 * Initiate Official Google OAuth 2.0 Authorization Code Redirect Flow
 */
authRouter.get('/google/start', (req, res) => {
  try {
    const role = req.query.role ? String(req.query.role).trim().toLowerCase() : 'customer';
    if (!['customer', 'driver'].includes(role)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_ROLE',
        error: 'Public OAuth signup cannot assign admin privileges',
      });
    }
    const returnTo = req.query.returnTo ? String(req.query.returnTo) : '/';
    const { authUrl, signedTxCookie } = AuthService.createGoogleAuthorizationUrl({ role, returnTo });

    res.cookie(
      OAUTH_TX_COOKIE_NAME,
      signedTxCookie,
      getCookieOptions(req, { httpOnly: true, maxAgeMs: 10 * 60 * 1000 })
    );
    return res.redirect(authUrl);
  } catch (err) {
    const code = err.code || 'invalid_client';
    return res.redirect(
      buildFrontendRedirect({
        auth_error: code,
        auth_message: mapGoogleError(code, err.message),
      })
    );
  }
});

/**
 * Dedicated OAuth 2.0 Callback Route (production alias for handleGoogleOAuthCallback)
 */
authRouter.get('/google/callback', handleGoogleOAuthCallback);

/**
 * Google GIS ID-Token Sign-In Endpoint (sets HttpOnly cookies + preserves GIS/test flow)
 */
authRouter.post('/google', authRateLimiter, async (req, res) => {
  try {
    const { credential, idToken, role = 'customer' } = req.body;
    const normalizedRole = role ? String(role).trim().toLowerCase() : 'customer';
    if (!['customer', 'driver'].includes(normalizedRole)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_ROLE',
        error: 'Public Google sign-in cannot assign admin privileges',
      });
    }
    const token = credential || idToken;

    if (!token) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_CREDENTIAL',
        error: 'Google credential or ID token is required',
      });
    }

    const verifiedPayload = await AuthService.verifyGoogleIdToken(token);
    const loginResult = await AuthService.handleGoogleLogin({
      googleId: verifiedPayload.sub,
      email: verifiedPayload.email,
      name: verifiedPayload.name,
      picture: verifiedPayload.picture,
      role,
      deviceInfo: req.deviceInfo,
    });

    setAuthSessionCookies(req, res, loginResult.tokens);

    res.json({
      success: true,
      message: 'Google authentication successful',
      user: loginResult.user,
      session: loginResult.session,
      expiresIn: loginResult.tokens.expiresIn,
    });
  } catch (err) {
    console.error('[GoogleAuthRoute] Authentication failure:', err.message);
    const statusCode = err.statusCode || (err.code === 'MISSING_CREDENTIAL' ? 400 : 401);
    res.status(statusCode).json({
      success: false,
      code: err.code || 'GOOGLE_AUTH_FAILED',
      error: err.message || 'Google authentication failed',
    });
  }
});

/**
 * Refresh expired short-lived session cookie using persistent HttpOnly gt_refresh cookie
 */
authRouter.post('/refresh', (req, res, next) => {
  const cookies = parseCookies(req);
  if (cookies[REFRESH_COOKIE_NAME] || cookies[SESSION_COOKIE_NAME]) {
    req.authSource = 'cookie';
    return csrfProtectionMiddleware(req, res, () => next());
  }
  return next();
}, (req, res) => {
  try {
    const cookies = parseCookies(req);
    const rawRefreshToken = cookies[REFRESH_COOKIE_NAME];
    const refreshed = AuthService.refreshUserSession(rawRefreshToken);

    setAuthSessionCookies(req, res, refreshed.tokens);
    res.json({
      success: true,
      user: refreshed.user,
      session: refreshed.session,
      expiresIn: refreshed.tokens.expiresIn,
    });
  } catch (err) {
    clearAuthCookies(req, res);
    res.status(401).json({
      success: false,
      code: err.code || 'SESSION_EXPIRED',
      error: err.message || 'Session expired. Please sign in again.',
    });
  }
});

/**
 * Password Reset - Step 1: Request Reset Link
 */
authRouter.post('/password-reset/request', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const { email } = req.body;
    const result = await AuthService.requestPasswordReset(email);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Password Reset - Step 2: Submit New Password with Token
 */
authRouter.post('/password-reset/confirm', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    const result = await AuthService.resetPasswordWithToken(token, newPassword);
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

/**
 * Logout (revokes DB session + clears HttpOnly cookies cleanly even if access JWT expired)
 */
authRouter.post('/logout', (req, res) => {
  const cookies = parseCookies(req);
  const hasCookieAuth = Boolean(cookies[SESSION_COOKIE_NAME] || cookies[REFRESH_COOKIE_NAME]);

  const performRevokeAndClear = () => {
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : null;
    const accessToken = bearer || cookies[SESSION_COOKIE_NAME];

    if (accessToken) {
      try {
        const verified = jwt.verify(accessToken, env.JWT_SECRET);
        if (verified?.sessionId && verified?.userId) {
          AuthService.revokeSession(verified.sessionId, verified.userId);
        }
      } catch {
        // Even if access JWT expired, inspect claims safely to revoke session_id if present
        const decoded = jwt.decode(accessToken);
        if (decoded?.sessionId && decoded?.userId) {
          AuthService.revokeSession(decoded.sessionId, decoded.userId);
        }
      }
    }

    if (cookies[REFRESH_COOKIE_NAME]) {
      const refreshHash = crypto.createHash('sha256').update(cookies[REFRESH_COOKIE_NAME]).digest('hex');
      appDb.execute('UPDATE user_sessions SET is_revoked = 1 WHERE refresh_token_hash = ?', [refreshHash]);
    }

    clearAuthCookies(req, res);
    return res.json({ success: true, message: 'Logged out successfully' });
  };

  if (hasCookieAuth && !req.headers.authorization?.startsWith('Bearer ')) {
    req.authSource = 'cookie';
    return csrfProtectionMiddleware(req, res, performRevokeAndClear);
  }

  return performRevokeAndClear();
});

/**
 * Get authenticated user profile, ensure CSRF cookie, and inspect active session
 */
authRouter.get('/me', authenticateUser, (req, res) => {
  try {
    const user = AuthService.getUserById(req.user.id);
    const cookies = parseCookies(req);
    if (!cookies[CSRF_COOKIE_NAME]) {
      const csrfToken = crypto.randomBytes(32).toString('hex');
      const maxAgeMs = (env.SESSION_LIFETIME_DAYS || 7) * 24 * 60 * 60 * 1000;
      res.cookie(CSRF_COOKIE_NAME, csrfToken, getCookieOptions(req, { httpOnly: false, maxAgeMs }));
    }

    res.json({
      success: true,
      user,
      sessionId: req.sessionId,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Update authenticated driver's verified PhonePe number / UPI ID payout profile
 */
const handleDriverPaymentProfileUpdate = (req, res) => {
  try {
    if (!['driver', 'admin'].includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Only registered drivers can configure driver UPI payment profiles',
      });
    }

    // Strict Server-Side Source of Truth: clients cannot write verification state directly
    const forbiddenVerificationKeys = [
      'upi_verified',
      'upiVerified',
      'vpa_verification_status',
      'vpaVerificationStatus',
      'vpa_verified_at',
      'vpaVerifiedAt',
      'upi_verification_status',
      'upiVerificationStatus',
      'upi_verified_at',
      'upiVerifiedAt',
      'upi_registered_name',
      'upiRegisteredName',
      'upi_verification_ref_id',
      'upiVerificationRefId',
      'phone_verified_at',
      'phoneVerifiedAt',
      'vendor_id',
      'vendorId',
      'kyc_status',
      'kycStatus',
      'split_eligible',
      'splitEligible',
      'payout_bank_status',
      'payoutBankStatus',
      'upi_payout_enabled',
      'upiPayoutEnabled',
    ];
    for (const key of forbiddenVerificationKeys) {
      if (Object.hasOwn(req.body || {}, key)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN_VERIFICATION_FIELD',
          error: `Client cannot directly modify verification field '${key}'. Verification is server-controlled.`,
        });
      }
    }

    const rawInput =
      req.body.paymentInput ??
      req.body.upiId ??
      req.body.upi_id ??
      req.body.phonePeNumber ??
      req.body.phonepe_number ??
      '';

    const updatedUser = AuthService.updateDriverPaymentProfile(req.user.id, rawInput);
    res.json({
      success: true,
      message: 'Driver PhonePe / UPI payout profile updated successfully',
      user: updatedUser,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
};

authRouter.put('/driver-payment-profile', authenticateUser, handleDriverPaymentProfileUpdate);
authRouter.post('/driver-payment-profile', authenticateUser, handleDriverPaymentProfileUpdate);
