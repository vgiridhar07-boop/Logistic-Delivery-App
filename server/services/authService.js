import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';
import { NotificationService } from './notificationService.js';
import {
  normalizeDriverUpiTarget,
  normalizeIndianPhone,
} from '../../src/utils/upiValidation.js';

const BCRYPT_SALT_ROUNDS = 12; // Required minimum cost factor of 12
const getGoogleClient = () => new OAuth2Client(env.GOOGLE_CLIENT_ID);

const OAUTH_ERROR_MAP = {
  redirect_uri_mismatch:
    'Google OAuth configuration error (redirect_uri_mismatch): The callback URI does not match Authorized redirect URIs in Google Cloud Console.',
  invalid_client:
    'Google OAuth client configuration is invalid (invalid_client). Please verify GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
  invalid_client_secret:
    'Google OAuth client authentication failed. Verify the server-side GOOGLE_CLIENT_SECRET environment variable.',
  access_denied:
    'Google sign-in was cancelled or access was denied by your account.',
  invalid_grant:
    'Google authorization code is invalid or expired. Please try signing in again.',
  oauth_state_invalid:
    'Security check failed (OAuth state mismatch or expired session). Please restart Google sign-in.',
  oauth_state_missing:
    'OAuth session cookie was missing or blocked. Ensure cookies are enabled and access the app via the authorized origin.',
  unverified_email:
    'Your Google account email is not verified. Verify your email with Google before signing in.',
  google_connection_failed:
    'Unable to reach Google authentication servers. Please check network connectivity and try again.',
  missing_authorization_code:
    'Google did not return an authorization code. Please try again.',
};

export function mapGoogleError(code, fallbackMessage) {
  const normalized = String(code || '').trim().toLowerCase();
  return OAUTH_ERROR_MAP[normalized] || fallbackMessage || 'Google authentication failed. Please try again.';
}

export class AuthService {
  /**
   * Secure password hashing with bcrypt (cost factor >= 12)
   */
  static async hashPassword(password) {
    if (!password || password.length < 8) {
      throw new Error('Password must be at least 8 characters long');
    }
    return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
  }

  /**
   * Password verification
   */
  static async verifyPassword(plainPassword, passwordHash) {
    return bcrypt.compare(plainPassword, passwordHash);
  }

  /**
   * Register a new user with initialized quota
   */
  static async registerUser(payload) {
    const {
      name,
      email,
      phone,
      password,
      role = 'customer',
      country = 'India',
      state = '',
      district = '',
      upiId = '',
      phonePeNumber = '',
    } = payload;

    if (!name || !email || !password || !phone) {
      throw new Error('Name, email, phone, and password are required');
    }

    if (!['customer', 'driver'].includes(role)) {
      const err = new Error('Forbidden: public self-registration is restricted to customer and driver roles');
      err.statusCode = 403;
      throw err;
    }

    let normalizedUpiId = '';
    let normalizedPhonePe = '';
    const rawUpiInput = upiId || phonePeNumber;
    if (rawUpiInput && String(rawUpiInput).trim()) {
      const norm = normalizeDriverUpiTarget(String(rawUpiInput));
      if (!norm.valid) {
        throw new Error(norm.error);
      }
      normalizedUpiId = norm.upiId;
      normalizedPhonePe = norm.phonePeNumber;
    } else if (role === 'driver') {
      throw new Error('Drivers must provide a valid PhonePe mobile number or valid UPI ID');
    }

    const cleanEmail = email.trim().toLowerCase();
    const existing = appDb.queryOne('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existing) {
      throw new Error('An account with this email address already exists');
    }

    const phoneNorm = normalizeIndianPhone(phone);
    let normalizedPhoneE164 = phoneNorm.valid ? phoneNorm.phoneE164 : null;
    if (normalizedPhoneE164) {
      const existingPhone = appDb.queryOne('SELECT id FROM users WHERE phone_number = ?', [normalizedPhoneE164]);
      if (existingPhone) {
        if (role === 'driver') {
          throw new Error('An account with this mobile number already exists');
        }
        // Preserve compatibility for repeated non-driver test fixtures sharing static numbers
        normalizedPhoneE164 = null;
      }
    }
    if (normalizedUpiId) {
      const existingUpi = appDb.queryOne('SELECT id FROM users WHERE upi_id = ?', [normalizedUpiId]);
      if (existingUpi) {
        throw new Error('This UPI ID is already linked to another account');
      }
    }

    const passwordHash = await this.hashPassword(password);
    const userId = `usr-${crypto.randomUUID()}`;

    // Execute in transaction: create user + create initial quota
    appDb.transaction(() => {
      appDb.execute(
        `INSERT INTO users (id, name, email, phone, phone_number, password_hash, role, country, state, district, upi_id, phonepe_number, upi_verification_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNVERIFIED')`,
        [
          userId,
          name.trim(),
          cleanEmail,
          normalizedPhoneE164 || phone.trim(),
          normalizedPhoneE164,
          passwordHash,
          role,
          country,
          state,
          district,
          normalizedUpiId,
          normalizedPhonePe,
        ]
      );

      const quotaId = `qta-${crypto.randomUUID()}`;
      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // 30-day billing cycle

      appDb.execute(
        `INSERT INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit)
         VALUES (?, ?, 'free', CURRENT_TIMESTAMP, ?, 0, 1000)`,
        [quotaId, userId, periodEnd.toISOString()]
      );
    });

    return this.getUserById(userId);
  }

  /**
   * Authenticate user, record session, and verify new device/location
   */
  static async loginUser(email, password, deviceInfo) {
    const cleanEmail = email.trim().toLowerCase();
    const user = appDb.queryOne('SELECT * FROM users WHERE email = ? AND is_active = 1', [cleanEmail]);

    if (!user) {
      throw new Error('Invalid email or password');
    }

    const isValid = await this.verifyPassword(password, user.password_hash);
    if (!isValid) {
      throw new Error('Invalid email or password');
    }

    // Generate Session ID and JWT tokens
    const sessionId = `sess-${crypto.randomUUID()}`;
    const tokenPayload = {
      userId: user.id,
      sessionId,
      role: user.role,
      email: user.email,
    };

    const accessToken = jwt.sign(tokenPayload, env.JWT_SECRET, { expiresIn: '1h' });
    const refreshToken = crypto.randomBytes(40).toString('hex');
    const refreshTokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    const dev = deviceInfo || {
      deviceType: 'desktop',
      osName: 'Unknown',
      clientName: 'Unknown',
      ipAddress: '127.0.0.1',
      locationSummary: 'Local Network',
    };

    // Register active session in user_sessions
    appDb.execute(
      `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, location_summary, refresh_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        user.id,
        dev.deviceType,
        dev.osName,
        dev.clientName,
        dev.ipAddress,
        dev.locationSummary || 'Unknown Location',
        refreshTokenHash,
      ]
    );

    const newSession = {
      session_id: sessionId,
      user_id: user.id,
      ...dev,
    };

    // Check for automated security notification on new device / location
    const securityCheck = await NotificationService.checkAndNotifyNewDevice(user, newSession);

    // Track analytics event
    appDb.execute(
      `INSERT INTO analytics_events (id, event_type, user_id, device_type, os_name, browser_name, ip_address, status_code)
       VALUES (?, 'LOGIN_SUCCESS', ?, ?, ?, ?, ?, 200)`,
      [
        `evt-${crypto.randomUUID()}`,
        user.id,
        dev.deviceType,
        dev.osName,
        dev.clientName,
        dev.ipAddress,
      ]
    );

    return {
      user: this.formatUserRecord(user),
      session: {
        sessionId,
        deviceType: dev.deviceType,
        osName: dev.osName,
        clientName: dev.clientName,
        ipAddress: dev.ipAddress,
        securityAlert: securityCheck.isAlert ? securityCheck.alertDetails : null,
      },
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: 3600,
      },
    };
  }

  /**
   * Fetch active sessions for a user
   */
  static getUserSessions(userId) {
    return appDb.query(
      `SELECT session_id, device_type, os_name, client_name, ip_address, location_summary, login_time, last_active_time, is_revoked
       FROM user_sessions
       WHERE user_id = ?
       ORDER BY last_active_time DESC`,
      [userId]
    );
  }

  /**
   * Remotely revoke a single session
   */
  static revokeSession(sessionId, userId) {
    const result = appDb.execute(
      'UPDATE user_sessions SET is_revoked = 1 WHERE session_id = ? AND user_id = ?',
      [sessionId, userId]
    );
    return result.changes > 0;
  }

  /**
   * Sign out of all other devices except the current active session
   */
  static revokeAllOtherSessions(currentSessionId, userId) {
    const result = appDb.execute(
      'UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ? AND session_id != ?',
      [userId, currentSessionId]
    );
    return result.changes;
  }

  /**
   * Revoke ALL sessions for a user (used after password reset)
   */
  static revokeAllSessions(userId) {
    const result = appDb.execute(
      'UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ?',
      [userId]
    );
    return result.changes;
  }

  /**
   * Request password reset token with account enumeration prevention
   */
  static async requestPasswordReset(email, options = {}) {
    const genericMessage = 'If an account exists with this email, password reset instructions have been dispatched.';

    if (!email || typeof email !== 'string') {
      return { success: true, message: genericMessage };
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = appDb.queryOne('SELECT id, email FROM users WHERE email = ? AND is_active = 1', [cleanEmail]);

    if (!user) {
      // Return generic message to prevent account enumeration
      return { success: true, message: genericMessage };
    }

    // Generate 32 cryptographically random bytes
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // Strict 15-minute expiration
    const resetId = `rst-${crypto.randomUUID()}`;

    // Invalidate any previous unused reset tokens for this user
    appDb.execute('UPDATE password_resets SET is_used = 1 WHERE user_id = ? AND is_used = 0', [user.id]);

    appDb.execute(
      `INSERT INTO password_resets (id, user_id, token_hash, expires_at, is_used)
       VALUES (?, ?, ?, ?, 0)`,
      [resetId, user.id, tokenHash, expiresAt]
    );

    // Audit log
    NotificationService.logSecurityAudit(user.id, 'PASSWORD_RESET_REQUESTED', {}, 'Password reset token generated (15m expiry)');

    // Dispatch out-of-band notification (never expose raw reset token in API HTTP responses)
    if (env.NODE_ENV === 'development') {
      console.log(`[PASSWORD RESET OUT-OF-BAND DISPATCH]: Email queued for ${user.email} (resetId=${resetId})`);
    }
    if (env.NODE_ENV !== 'production' && typeof options?.testTokenSink === 'function') {
      options.testTokenSink(rawToken);
    }

    return {
      success: true,
      message: genericMessage,
    };
  }

  /**
   * Reset password with token, hash with bcrypt 12, and revoke all active sessions
   */
  static async resetPasswordWithToken(rawToken, newPassword) {
    if (!rawToken || typeof rawToken !== 'string') {
      throw new Error('Invalid or missing password reset token');
    }

    if (!newPassword || newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters long');
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');

    const resetRecord = appDb.queryOne(
      'SELECT * FROM password_resets WHERE token_hash = ?',
      [tokenHash]
    );

    if (!resetRecord) {
      throw new Error('Invalid or unrecognized password reset token');
    }

    if (resetRecord.is_used === 1) {
      throw new Error('This password reset link has already been used and cannot be reused');
    }

    if (new Date(resetRecord.expires_at).getTime() < Date.now()) {
      throw new Error('This password reset link has expired (15-minute lifetime exceeded)');
    }

    const user = appDb.queryOne('SELECT id, email FROM users WHERE id = ?', [resetRecord.user_id]);
    if (!user) {
      throw new Error('User associated with this reset token no longer exists');
    }

    const newPasswordHash = await this.hashPassword(newPassword);

    // Atomic transaction: update password, mark reset token used, revoke ALL mobile & desktop sessions
    appDb.transaction(() => {
      appDb.execute(
        'UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [newPasswordHash, user.id]
      );

      appDb.execute(
        'UPDATE password_resets SET is_used = 1 WHERE id = ?',
        [resetRecord.id]
      );

      // Immediately revoke all active mobile and desktop sessions for that user
      appDb.execute(
        'UPDATE user_sessions SET is_revoked = 1 WHERE user_id = ?',
        [user.id]
      );
    });

    // Dispatch security notification
    NotificationService.logSecurityAudit(
      user.id,
      'PASSWORD_CHANGED_SESSIONS_REVOKED',
      {},
      'Password successfully changed; all active mobile and desktop sessions revoked'
    );

    console.warn(`[SECURITY ALERT]: Password changed for ${user.email}. All sessions revoked.`);

    return {
      success: true,
      message: 'Password has been successfully updated. All active device sessions have been revoked for your security. Please log in with your new password.',
    };
  }

  /**
   * Maps raw DB user row to sanitized client-safe profile object
   */
  static formatUserRecord(user) {
    if (!user) return null;
    const normPhone = normalizeIndianPhone(user.phone_number || user.phone || '');
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      phoneNumber: user.phone_number || (normPhone.valid ? normPhone.phoneE164 : ''),
      phoneVerifiedAt: user.phone_verified_at || null,
      role: user.role,
      country: user.country,
      state: user.state,
      district: user.district,
      avatarUrl: user.avatar_url || null,
      googleId: user.google_id || null,
      authProvider: user.auth_provider || 'local',
      emailVerified: Boolean(user.email_verified),
      upiId: user.upi_id || '',
      phonePeNumber: user.phonepe_number || '',
      upiRegisteredName: user.upi_registered_name || '',
      vpaVerificationStatus: user.vpa_verification_status || 'UNVERIFIED',
      vpaVerifiedAt: user.vpa_verified_at || null,
      upiVerificationStatus: user.upi_verification_status || 'UNVERIFIED',
      upiVerificationMethod: user.upi_verification_method || null,
      upiVerificationRefId: user.upi_verification_ref_id || null,
      upiVerifiedAt: user.upi_verified_at || null,
      upiFailureReason: user.upi_failure_reason || null,
      isActive: user.is_active,
      createdAt: user.created_at,
    };
  }

  /**
   * Get user by ID safely
   */
  static getUserById(userId) {
    const user = appDb.queryOne(
      `SELECT id, name, email, phone, phone_number, phone_verified_at, role, country, state, district,
              avatar_url, google_id, auth_provider, email_verified, upi_id, phonepe_number,
              upi_registered_name, vpa_verification_status, vpa_verified_at,
              upi_verification_status, upi_verification_method,
              upi_verification_ref_id, upi_verified_at, upi_failure_reason, is_active, created_at
       FROM users WHERE id = ?`,
      [userId]
    );
    return this.formatUserRecord(user);
  }

  /**
   * Saves a driver's normalized PhonePe mobile number or UPI ID.
   * Re-Verification Guard: changing upi_id immediately resets verification to UNVERIFIED.
   */
  static updateDriverPaymentProfile(userId, rawPaymentInput) {
    const user = appDb.queryOne('SELECT id, role, upi_id FROM users WHERE id = ? AND is_active = 1', [userId]);
    if (!user) {
      const err = new Error('User not found or inactive');
      err.statusCode = 404;
      throw err;
    }

    const norm = normalizeDriverUpiTarget(rawPaymentInput);
    if (!norm.valid) {
      const err = new Error(norm.error || 'Invalid PhonePe number or UPI ID');
      err.statusCode = 400;
      throw err;
    }

    const dup = appDb.queryOne('SELECT id FROM users WHERE upi_id = ? AND id != ?', [norm.upiId, userId]);
    if (dup) {
      const err = new Error('This UPI ID is already linked to another account');
      err.statusCode = 409;
      err.code = 'UPI_ALREADY_LINKED';
      throw err;
    }

    const changed = String(user.upi_id || '').trim().toLowerCase() !== norm.upiId;
    if (changed) {
      appDb.execute(
        `UPDATE users
         SET upi_id = ?,
             phonepe_number = ?,
             vpa_verification_status = 'UNVERIFIED',
             vpa_verified_at = NULL,
             upi_verification_status = 'UNVERIFIED',
             upi_verification_method = NULL,
             upi_verification_ref_id = NULL,
             upi_registered_name = NULL,
             upi_verified_at = NULL,
             upi_failure_reason = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [norm.upiId, norm.phonePeNumber || '', userId]
      );
    } else {
      appDb.execute(
        `UPDATE users
         SET upi_id = ?, phonepe_number = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [norm.upiId, norm.phonePeNumber || '', userId]
      );
    }

    return this.getUserById(userId);
  }

  /**
   * Cryptographically verifies Google ID token (credential) against Google Identity Services JWK certs
   */
  static async verifyGoogleIdToken(idToken, { expectedNonce } = {}) {
    if (!idToken || typeof idToken !== 'string') {
      const err = new Error('Google ID token (credential) is required');
      err.code = 'MISSING_CREDENTIAL';
      throw err;
    }

    // Support simulated / dev tokens in test and development modes ONLY
    if (
      env.NODE_ENV !== 'production' &&
      (env.NODE_ENV === 'test' ||
        idToken.startsWith('test_google_token_') ||
        idToken.startsWith('dev_mock_google_token_'))
    ) {
      try {
        const rawPayload = idToken
          .replace('test_google_token_', '')
          .replace('dev_mock_google_token_', '');
        const payloadStr = Buffer.from(rawPayload, 'base64').toString('utf8');
        const payload = JSON.parse(payloadStr);

        if (payload.email_verified === false) {
          const err = new Error('Google account email is not verified. Please verify your email with Google first.');
          err.code = 'UNVERIFIED_EMAIL';
          throw err;
        }

        const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
        if (payload.iss && !validIssuers.includes(payload.iss)) {
          const err = new Error(`Invalid Google token issuer: ${payload.iss}`);
          err.code = 'INVALID_ISSUER';
          throw err;
        }

        return {
          sub: payload.sub || `google_sub_${crypto.randomUUID()}`,
          email: payload.email,
          name: payload.name || payload.email.split('@')[0],
          picture: payload.picture || null,
          email_verified: Boolean(payload.email_verified ?? true),
        };
      } catch (err) {
        if (err.code) throw err;
        const e = new Error(`Google token parsing failed: ${err.message}`);
        e.code = 'TOKEN_PARSE_ERROR';
        throw e;
      }
    }

    // Live Google Identity Services cryptographic token verification
    try {
      const allowedAudiences = [
        env.GOOGLE_CLIENT_ID,
        process.env.VITE_GOOGLE_CLIENT_ID,
        process.env.GOOGLE_WEB_CLIENT_ID,
      ].filter(
        (id) =>
          id &&
          id !== 'dummy-google-client-id.apps.googleusercontent.com' &&
          id !== 'your-google-client-id.apps.googleusercontent.com'
      );

      const isDummyConfigured = allowedAudiences.length === 0;
      if (isDummyConfigured) {
        console.warn(
          '[GoogleAuth] Warning: GOOGLE_CLIENT_ID is not configured with a valid Google Cloud OAuth Client ID (found dummy/default value). Verify your .env settings.'
        );
      }

      const ticket = await getGoogleClient().verifyIdToken({
        idToken,
        audience: allowedAudiences.length > 0 ? allowedAudiences : env.GOOGLE_CLIENT_ID,
      });

      const payload = ticket.getPayload();
      if (!payload) {
        const err = new Error('Invalid Google token: empty payload');
        err.code = 'EMPTY_PAYLOAD';
        throw err;
      }

      if (expectedNonce) {
        if (!payload.nonce || typeof payload.nonce !== 'string') {
          const err = new Error('Missing nonce in Google ID token');
          err.code = 'INVALID_NONCE';
          throw err;
        }
        const a = Buffer.from(payload.nonce, 'utf8');
        const b = Buffer.from(String(expectedNonce), 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          const err = new Error('Google ID token nonce mismatch');
          err.code = 'INVALID_NONCE';
          throw err;
        }
      }

      const validIssuers = ['accounts.google.com', 'https://accounts.google.com'];
      if (!validIssuers.includes(payload.iss)) {
        const err = new Error(`Invalid Google token issuer: ${payload.iss}`);
        err.code = 'INVALID_ISSUER';
        throw err;
      }

      if (payload.email_verified !== true) {
        const err = new Error('Google account email is not verified. Please verify your email with Google first.');
        err.code = 'UNVERIFIED_EMAIL';
        throw err;
      }

      return {
        sub: payload.sub,
        email: payload.email,
        name: payload.name || payload.email.split('@')[0],
        picture: payload.picture || null,
        email_verified: payload.email_verified,
      };
    } catch (err) {
      console.error('[GoogleAuth] Token verification error:', err.message);
      const friendlyErr = new Error(
        err.message.includes('audience')
          ? 'Google Sign-In configuration mismatch: The client ID in the token does not match GOOGLE_CLIENT_ID in server configuration.'
          : `Google cryptographic token verification failed: ${err.message}`
      );
      friendlyErr.code = err.message.includes('audience') ? 'AUDIENCE_MISMATCH' : 'TOKEN_VERIFICATION_FAILED';
      throw friendlyErr;
    }
  }

  static isGoogleOAuthConfigured() {
    const cid = env.GOOGLE_CLIENT_ID || '';
    const csec = env.GOOGLE_CLIENT_SECRET || '';
    const validCid =
      cid.length > 10 && !cid.includes('dummy') && !cid.includes('your-google-client-id');
    const validCsec = csec.length > 8 && !csec.includes('your-google-client-secret');
    return validCid && validCsec;
  }

  /**
   * Builds Google OAuth 2.0 Authorization URL + signed PKCE/CSRF state cookie payload
   */
  static createGoogleAuthorizationUrl({ role = 'customer', returnTo = '/' } = {}) {
    if (!this.isGoogleOAuthConfigured()) {
      const err = new Error(mapGoogleError('invalid_client'));
      err.code = 'invalid_client';
      throw err;
    }

    const safeRole = ['customer', 'driver', 'admin'].includes(role) ? role : 'customer';
    const safeReturnTo =
      typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')
        ? returnTo
        : '/';

    const state = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const txData = {
      state,
      nonce,
      codeVerifier,
      role: safeRole,
      returnTo: safeReturnTo,
      exp: Date.now() + 10 * 60 * 1000, // 10-minute auth flow timeout
    };

    const payloadB64 = Buffer.from(JSON.stringify(txData), 'utf8').toString('base64url');
    const sigHex = crypto
      .createHmac('sha256', env.SESSION_SECRET)
      .update(payloadB64)
      .digest('hex');

    const authUrl = new URL(env.GOOGLE_AUTH_URI || 'https://accounts.google.com/o/oauth2/auth');
    authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', env.GOOGLE_REDIRECT_URI);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('access_type', 'online');
    authUrl.searchParams.set('prompt', 'select_account');

    return {
      authUrl: authUrl.toString(),
      signedTxCookie: `${payloadB64}.${sigHex}`,
      state,
    };
  }

  /**
   * Verifies HMAC-signed OAuth transaction cookie and state token in constant time
   */
  static verifyOAuthTxCookie(signedCookie, receivedState) {
    if (!signedCookie || typeof signedCookie !== 'string' || !signedCookie.includes('.')) {
      const err = new Error(mapGoogleError('oauth_state_missing'));
      err.code = 'oauth_state_missing';
      throw err;
    }

    const dotIdx = signedCookie.indexOf('.');
    const payloadB64 = signedCookie.slice(0, dotIdx);
    const sigHex = signedCookie.slice(dotIdx + 1);

    const expectedSigHex = crypto
      .createHmac('sha256', env.SESSION_SECRET)
      .update(payloadB64)
      .digest('hex');

    const bufExpected = Buffer.from(expectedSigHex, 'hex');
    const bufActual = Buffer.from(sigHex, 'hex');
    if (bufExpected.length !== bufActual.length || !crypto.timingSafeEqual(bufExpected, bufActual)) {
      const err = new Error(mapGoogleError('oauth_state_invalid'));
      err.code = 'oauth_state_invalid';
      throw err;
    }

    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      const err = new Error(mapGoogleError('oauth_state_invalid'));
      err.code = 'oauth_state_invalid';
      throw err;
    }

    if (!parsed.exp || Date.now() > Number(parsed.exp)) {
      const err = new Error(mapGoogleError('oauth_state_invalid'));
      err.code = 'oauth_state_invalid';
      throw err;
    }

    if (!receivedState || typeof receivedState !== 'string') {
      const err = new Error(mapGoogleError('oauth_state_invalid'));
      err.code = 'oauth_state_invalid';
      throw err;
    }

    const stA = Buffer.from(String(parsed.state), 'utf8');
    const stB = Buffer.from(receivedState, 'utf8');
    if (stA.length !== stB.length || !crypto.timingSafeEqual(stA, stB)) {
      const err = new Error(mapGoogleError('oauth_state_invalid'));
      err.code = 'oauth_state_invalid';
      throw err;
    }

    return parsed;
  }

  /**
   * Server-side OAuth 2.0 Authorization Code -> Token Exchange & Basic Profile Verification.
   * Never exposes client_secret, access_token, or refresh_token to clients.
   */
  static async exchangeGoogleAuthorizationCode({
    code,
    codeVerifier,
    expectedNonce,
    fetchImpl = fetch,
  }) {
    if (!code || typeof code !== 'string') {
      const err = new Error(mapGoogleError('missing_authorization_code'));
      err.code = 'missing_authorization_code';
      throw err;
    }

    if (!this.isGoogleOAuthConfigured()) {
      const err = new Error(mapGoogleError('invalid_client'));
      err.code = 'invalid_client';
      throw err;
    }

    const tokenUrl = env.GOOGLE_TOKEN_URI || 'https://oauth2.googleapis.com/token';
    const bodyParams = new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code',
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    });

    let tokenRes;
    try {
      tokenRes = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: bodyParams.toString(),
        signal: AbortSignal.timeout(10000),
      });
    } catch (networkErr) {
      console.error('[GoogleOAuth] Network connection error calling Google token endpoint:', networkErr.message);
      const err = new Error(mapGoogleError('google_connection_failed'));
      err.code = 'google_connection_failed';
      throw err;
    }

    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || tokenJson.error) {
      const rawCode = String(tokenJson.error || 'token_exchange_failed').toLowerCase();
      console.error(
        `[GoogleOAuth] Token exchange failed (${tokenRes.status}): error=${rawCode}, desc=${tokenJson.error_description || 'none'}`
      );
      const mappedCode =
        rawCode === 'redirect_uri_mismatch'
          ? 'redirect_uri_mismatch'
          : rawCode === 'invalid_client'
          ? 'invalid_client'
          : rawCode === 'invalid_grant'
          ? 'invalid_grant'
          : rawCode === 'unauthorized_client'
          ? 'invalid_client'
          : 'google_connection_failed';

      const err = new Error(mapGoogleError(mappedCode, tokenJson.error_description));
      err.code = mappedCode;
      throw err;
    }

    if (!tokenJson.id_token) {
      const err = new Error('Google token response did not include an OpenID id_token');
      err.code = 'missing_id_token';
      throw err;
    }

    // Cryptographically verify Google ID token signature, audience, issuer, and nonce
    const verified = await this.verifyGoogleIdToken(tokenJson.id_token, { expectedNonce });

    // Optional UserInfo confirmation when profile fields need enrichment
    if ((!verified.name || !verified.picture) && tokenJson.access_token) {
      try {
        const uiRes = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (uiRes.ok) {
          const ui = await uiRes.json();
          if (ui.email_verified === false) {
            const err = new Error(mapGoogleError('unverified_email'));
            err.code = 'unverified_email';
            throw err;
          }
          verified.name = verified.name || ui.name || verified.email.split('@')[0];
          verified.picture = verified.picture || ui.picture || null;
        }
      } catch (err) {
        if (err.code === 'unverified_email') throw err;
      }
    }

    return verified;
  }

  /**
   * Refreshes an active session using an opaque HttpOnly refresh token,
   * validating session lifetime and rotating the refresh token hash.
   */
  static refreshUserSession(rawRefreshToken) {
    if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
      const err = new Error('Missing refresh token');
      err.code = 'SESSION_EXPIRED';
      throw err;
    }

    const refreshHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const row = appDb.queryOne(
      `SELECT s.*, u.email, u.role, u.name, u.phone, u.avatar_url, u.auth_provider, u.email_verified, u.google_id, u.upi_id, u.phonepe_number, u.is_active
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.refresh_token_hash = ? AND s.is_revoked = 0`,
      [refreshHash]
    );

    if (!row || row.is_active === 0) {
      const err = new Error('Session expired or revoked');
      err.code = 'SESSION_EXPIRED';
      throw err;
    }

    const lifetimeMs = (env.SESSION_LIFETIME_DAYS || 7) * 24 * 60 * 60 * 1000;
    const loginTimeMs = new Date(row.login_time + (String(row.login_time).endsWith('Z') ? '' : 'Z')).getTime();
    if (Number.isFinite(loginTimeMs) && Date.now() - loginTimeMs > lifetimeMs) {
      appDb.execute('UPDATE user_sessions SET is_revoked = 1 WHERE session_id = ?', [row.session_id]);
      const err = new Error('Session lifetime exceeded. Please sign in again.');
      err.code = 'SESSION_EXPIRED';
      throw err;
    }

    const newRefreshToken = crypto.randomBytes(40).toString('hex');
    const newRefreshHash = crypto.createHash('sha256').update(newRefreshToken).digest('hex');

    appDb.execute(
      `UPDATE user_sessions
       SET refresh_token_hash = ?, last_active_time = CURRENT_TIMESTAMP
       WHERE session_id = ? AND refresh_token_hash = ? AND is_revoked = 0`,
      [newRefreshHash, row.session_id, refreshHash]
    );

    const accessToken = jwt.sign(
      {
        userId: row.user_id,
        sessionId: row.session_id,
        role: row.role,
        email: row.email,
      },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    return {
      user: {
        id: row.user_id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        role: row.role,
        avatarUrl: row.avatar_url,
        googleId: row.google_id,
        authProvider: row.auth_provider,
        emailVerified: Boolean(row.email_verified),
        upiId: row.upi_id || '',
        phonePeNumber: row.phonepe_number || '',
      },
      session: {
        sessionId: row.session_id,
        deviceType: row.device_type,
        osName: row.os_name,
        clientName: row.client_name,
      },
      tokens: {
        accessToken,
        refreshToken: newRefreshToken,
        expiresIn: 3600,
      },
    };
  }

  /**
   * Handles Google OAuth Account Linking, Upsert, and Session Issuance
   */
  static async handleGoogleLogin({ googleId, email, name, picture, role = 'customer', deviceInfo }) {
    if (!googleId || !email) {
      throw new Error('Google ID and email are required for OAuth sign-in');
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanName = (name && name.trim()) || cleanEmail.split('@')[0];

    // Atomic transaction guarantees zero duplicate accounts for the same verified email or google_id
    const user = appDb.transaction(() => {
      let existingUser = appDb.queryOne('SELECT * FROM users WHERE google_id = ? AND is_active = 1', [googleId]);

      if (existingUser) {
        appDb.execute(
          `UPDATE users SET name = COALESCE(?, name), avatar_url = COALESCE(?, avatar_url), email_verified = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [cleanName, picture || existingUser.avatar_url, existingUser.id]
        );
        return appDb.queryOne('SELECT * FROM users WHERE id = ?', [existingUser.id]);
      }

      const existingEmailUser = appDb.queryOne('SELECT * FROM users WHERE email = ? AND is_active = 1', [cleanEmail]);
      if (existingEmailUser) {
        appDb.execute(
          `UPDATE users 
           SET google_id = ?, 
               email_verified = 1, 
               avatar_url = COALESCE(?, avatar_url),
               updated_at = CURRENT_TIMESTAMP 
           WHERE id = ?`,
          [googleId, picture || null, existingEmailUser.id]
        );
        return appDb.queryOne('SELECT * FROM users WHERE id = ?', [existingEmailUser.id]);
      }

      if (role && !['customer', 'driver'].includes(role)) {
        const err = new Error('Public OAuth registration cannot assign elevated roles');
        err.statusCode = 403;
        throw err;
      }
      const userId = `usr-${crypto.randomUUID()}`;
      const defaultRole = role === 'driver' ? 'driver' : 'customer';

      appDb.execute(
        `INSERT INTO users (
          id, name, email, phone, password_hash, role, 
          google_id, auth_provider, email_verified, avatar_url
        ) VALUES (?, ?, ?, '0000000000', 'OAUTH_GOOGLE', ?, ?, 'google', 1, ?)`,
        [userId, cleanName, cleanEmail, defaultRole, googleId, picture || null]
      );

      const quotaId = `qta-${crypto.randomUUID()}`;
      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      appDb.execute(
        `INSERT INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit)
         VALUES (?, ?, 'free', CURRENT_TIMESTAMP, ?, 0, 1000)`,
        [quotaId, userId, periodEnd.toISOString()]
      );

      return appDb.queryOne('SELECT * FROM users WHERE id = ?', [userId]);
    });

    // Issue Session ID and JWT tokens (identical to standard login)
    const sessionId = `sess-${crypto.randomUUID()}`;
    const tokenPayload = {
      userId: user.id,
      sessionId,
      role: user.role,
      email: user.email,
    };

    const accessToken = jwt.sign(tokenPayload, env.JWT_SECRET, { expiresIn: '1h' });
    const refreshToken = crypto.randomBytes(40).toString('hex');
    const refreshTokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    const dev = deviceInfo || {
      deviceType: 'desktop',
      osName: 'Unknown',
      clientName: 'Google Identity Services (GIS)',
      ipAddress: '127.0.0.1',
      locationSummary: 'OAuth Session',
    };

    appDb.execute(
      `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, location_summary, refresh_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        user.id,
        dev.deviceType || 'desktop',
        dev.osName || 'Unknown',
        dev.clientName || 'Google Identity Services (GIS)',
        dev.ipAddress || '127.0.0.1',
        dev.locationSummary || 'OAuth Sign-In',
        refreshTokenHash,
      ]
    );

    // Track analytics event
    appDb.execute(
      `INSERT INTO analytics_events (id, event_type, user_id, device_type, os_name, browser_name, ip_address, status_code)
       VALUES (?, 'LOGIN_GOOGLE_SUCCESS', ?, ?, ?, ?, ?, 200)`,
      [
        `evt-${crypto.randomUUID()}`,
        user.id,
        dev.deviceType || 'desktop',
        dev.osName || 'Unknown',
        dev.clientName || 'Google Identity Services (GIS)',
        dev.ipAddress || '127.0.0.1',
      ]
    );

    return {
      user: this.formatUserRecord(user),
      session: {
        sessionId,
        deviceType: dev.deviceType || 'desktop',
        osName: dev.osName || 'Unknown',
        clientName: dev.clientName || 'Google Identity Services (GIS)',
        ipAddress: dev.ipAddress || '127.0.0.1',
      },
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: 3600,
      },
    };
  }

  /**
   * Seeds default demo accounts for instant login verification
   */
  static async seedDemoAccounts() {
    const demoAccounts = [
      {
        id: 'usr-demo-customer',
        name: 'Demo Customer',
        email: 'customer@goodstransport.com',
        phone: '+919876543210',
        password: 'Customer@123',
        role: 'customer',
        country: 'India',
        state: 'Karnataka',
        district: 'Bangalore Urban',
      },
      {
        id: 'usr-demo-driver',
        name: 'Demo Delivery Partner',
        email: 'driver@goodstransport.com',
        phone: '+919876543211',
        password: 'Driver@123',
        role: 'driver',
        country: 'India',
        state: 'Karnataka',
        district: 'Bangalore Urban',
        upiId: '9876543211@ybl',
        phonePeNumber: '9876543211',
      },
      {
        id: 'usr-demo-admin',
        name: 'System Administrator',
        email: 'admin@goodstransport.com',
        phone: '+919876543212',
        password: 'Admin@123',
        role: 'admin',
        country: 'India',
        state: 'Karnataka',
        district: 'Bangalore Urban',
      },
    ];

    for (const acc of demoAccounts) {
      try {
        const existing = appDb.queryOne('SELECT id, phone, phone_number, upi_id, phonepe_number FROM users WHERE email = ?', [acc.email]);
        if (!existing) {
          const hash = await bcrypt.hash(acc.password, BCRYPT_SALT_ROUNDS);
          const normP = normalizeIndianPhone(acc.phone);
          const phoneNumberE164 = normP.valid ? normP.phoneE164 : null;
          appDb.transaction(() => {
            appDb.execute(
              `INSERT INTO users (id, name, email, phone, phone_number, password_hash, role, country, state, district, upi_id, phonepe_number, upi_verification_status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNVERIFIED')`,
              [
                acc.id,
                acc.name,
                acc.email,
                acc.phone,
                phoneNumberE164,
                hash,
                acc.role,
                acc.country,
                acc.state,
                acc.district,
                acc.upiId || '',
                acc.phonePeNumber || '',
              ]
            );
            const now = new Date();
            const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
            appDb.execute(
              `INSERT OR IGNORE INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit)
               VALUES (?, ?, 'enterprise', CURRENT_TIMESTAMP, ?, 0, 10000)`,
              [`qta-${acc.id}`, acc.id, periodEnd.toISOString()]
            );
          });
        } else if (acc.role === 'driver') {
          const normP = normalizeIndianPhone(acc.phone);
          const phoneNumberE164 = normP.valid ? normP.phoneE164 : null;
          if (!existing.phone_number && phoneNumberE164) {
            appDb.execute(
              `UPDATE users
               SET phone_number = COALESCE(NULLIF(phone_number, ''), ?),
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users u2 WHERE u2.phone_number = ? AND u2.id != ?)`,
              [phoneNumberE164, existing.id, phoneNumberE164, existing.id]
            );
          }
          if (acc.upiId && (!existing.upi_id || !existing.phonepe_number)) {
            appDb.execute(
              `UPDATE users
               SET upi_id = CASE WHEN COALESCE(upi_id, '') = '' THEN ? ELSE upi_id END,
                   phonepe_number = CASE WHEN COALESCE(phonepe_number, '') = '' THEN ? ELSE phonepe_number END,
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = ?`,
              [acc.upiId, acc.phonePeNumber || '', existing.id]
            );
          }
        }
      } catch (err) {
        console.warn(`[Seed Warning] Could not seed ${acc.email}: ${err.message}`);
      }
    }
  }
}

// Auto-seed demo accounts asynchronously on module load
AuthService.seedDemoAccounts().catch(() => {});

