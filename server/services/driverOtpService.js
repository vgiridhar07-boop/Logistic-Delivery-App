import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';
import { AuthService } from './authService.js';
import {
  normalizeIndianPhone,
  maskPhoneNumber,
  validateStrictUpiId,
} from '../../src/utils/upiValidation.js';

export class DriverOtpError extends Error {
  constructor(message, statusCode = 400, code = 'OTP_ERROR', meta = {}) {
    super(message);
    this.name = 'DriverOtpError';
    this.statusCode = statusCode;
    this.code = code;
    this.meta = meta;
  }
}

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_SENDS_PER_PHONE_15M = 5;
const MAX_SENDS_PER_IP_15M = 12;

function getOtpHmacPepper() {
  return env.SESSION_SECRET || env.JWT_SECRET;
}

function hashOtpCode(otp, saltHex = crypto.randomBytes(16).toString('hex')) {
  const hmac = crypto
    .createHmac('sha256', getOtpHmacPepper())
    .update(`${saltHex}:${otp}`)
    .digest('hex');
  return `${saltHex}:${hmac}`;
}

function verifyOtpHash(otp, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [saltHex, expectedHex] = storedHash.split(':');
  const actualHex = crypto
    .createHmac('sha256', getOtpHmacPepper())
    .update(`${saltHex}:${otp}`)
    .digest('hex');
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(actualHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Real SMS Gateway Adapter (Twilio or MSG91).
 * Never fakes or logs hardcoded bypass OTPs; returns structured 503 SERVICE_NOT_CONFIGURED if unconfigured.
 */
export async function dispatchSmsOtpViaProvider({ phoneE164, otp, fetchImpl = fetch }) {
  const provider = env.SMS_OTP_PROVIDER || 'twilio';

  if (provider === 'msg91') {
    const missing = [];
    if (!env.MSG91_AUTH_KEY) missing.push('MSG91_AUTH_KEY');
    if (!env.MSG91_TEMPLATE_ID) missing.push('MSG91_TEMPLATE_ID');
    if (missing.length > 0) {
      throw new DriverOtpError(
        `SMS OTP provider (msg91) is not configured on the server. Missing: ${missing.join(', ')}.`,
        503,
        'SERVICE_NOT_CONFIGURED',
        { provider: 'msg91', missingEnvVars: missing }
      );
    }

    const res = await fetchImpl('https://control.msg91.com/api/v5/otp', {
      method: 'POST',
      headers: {
        authkey: env.MSG91_AUTH_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        template_id: env.MSG91_TEMPLATE_ID,
        mobile: phoneE164.replace('+', ''),
        otp,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new DriverOtpError(
        `MSG91 OTP dispatch failed (${res.status}): ${txt.slice(0, 120)}`,
        502,
        'SMS_PROVIDER_ERROR'
      );
    }
    return { provider: 'msg91', sent: true };
  }

  // Default: Twilio Messages API
  const missing = [];
  if (!env.TWILIO_ACCOUNT_SID) missing.push('TWILIO_ACCOUNT_SID');
  if (!env.TWILIO_AUTH_TOKEN) missing.push('TWILIO_AUTH_TOKEN');
  if (!env.TWILIO_FROM_NUMBER) missing.push('TWILIO_FROM_NUMBER');
  if (missing.length > 0) {
    throw new DriverOtpError(
      `SMS OTP provider (twilio) is not configured on the server. Missing: ${missing.join(', ')}.`,
      503,
      'SERVICE_NOT_CONFIGURED',
      { provider: 'twilio', missingEnvVars: missing }
    );
  }

  const authHeader = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const form = new URLSearchParams({
    To: phoneE164,
    From: env.TWILIO_FROM_NUMBER,
    Body: `Your SwiftLoad Driver verification code is ${otp}. Valid for 5 minutes. Do not share this code.`,
  });

  const res = await fetchImpl(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new DriverOtpError(
      `Twilio SMS dispatch failed (${res.status}): ${txt.slice(0, 120)}`,
      502,
      'SMS_PROVIDER_ERROR'
    );
  }
  return { provider: 'twilio', sent: true };
}

function findDriverByPhone(phoneE164) {
  const phoneNorm = normalizeIndianPhone(phoneE164);
  if (!phoneNorm.valid) return null;
  const rows = appDb.query(
    `SELECT * FROM users WHERE role = 'driver' AND is_active = 1 AND (phone_number = ? OR phone = ? OR phone = ?) LIMIT 5`,
    [phoneNorm.phoneE164, phoneNorm.phoneE164, phoneNorm.phone10]
  );
  if (rows.length > 0) return rows[0];
  const anyRole = appDb.queryOne(
    `SELECT * FROM users WHERE is_active = 1 AND (phone_number = ? OR phone = ?) LIMIT 1`,
    [phoneNorm.phoneE164, phoneNorm.phoneE164]
  );
  if (anyRole) return anyRole;
  // Fallback scan by normalized phone across existing driver rows missing phone_number
  const drivers = appDb.query("SELECT * FROM users WHERE role = 'driver' AND is_active = 1");
  return drivers.find((d) => {
    const p = normalizeIndianPhone(d.phone_number || d.phone || '');
    return p.valid && p.phoneE164 === phoneNorm.phoneE164;
  }) || null;
}

export class DriverOtpService {
  /**
   * Flow B: Looks up a driver account by normalized UPI VPA.
   * Never authenticates by VPA alone; sends OTP to registered phone or prompts phone entry if unregistered.
   */
  static async initiateUpiLogin(rawUpiId, { ipAddress = '127.0.0.1', smsSender = dispatchSmsOtpViaProvider } = {}) {
    const vpaCheck = validateStrictUpiId(rawUpiId);
    if (!vpaCheck.valid) {
      throw new DriverOtpError(vpaCheck.error, 400, 'INVALID_VPA');
    }

    const driver = appDb.queryOne(
      `SELECT * FROM users WHERE LOWER(TRIM(upi_id)) = ? AND is_active = 1 LIMIT 1`,
      [vpaCheck.upiId]
    );

    if (!driver) {
      return {
        success: true,
        lookupStatus: 'PHONE_REQUIRED',
        normalizedUpiId: vpaCheck.upiId,
        message: 'Enter your 10-digit mobile number to verify your identity via OTP and link this UPI ID.',
      };
    }

    if (driver.role !== 'driver') {
      throw new DriverOtpError('This account is not registered as a Driver Partner', 403, 'FORBIDDEN_ROLE');
    }

    const phoneNorm = normalizeIndianPhone(driver.phone_number || driver.phone || '');
    if (!phoneNorm.valid) {
      return {
        success: true,
        lookupStatus: 'PHONE_REQUIRED',
        normalizedUpiId: vpaCheck.upiId,
        message: 'Please enter a valid 10-digit mobile number to receive your OTP.',
      };
    }

    const otpChallenge = await this.sendOtpChallenge(
      {
        phoneNumber: phoneNorm.phoneE164,
        flowType: 'UPI_LOGIN',
        pendingUpiId: vpaCheck.upiId,
        userId: driver.id,
        ipAddress,
      },
      { smsSender }
    );

    return {
      success: true,
      lookupStatus: 'OTP_SENT',
      normalizedUpiId: vpaCheck.upiId,
      maskedPhone: otpChallenge.maskedPhone,
      challengeId: otpChallenge.challengeId,
      expiresInSec: otpChallenge.expiresInSec,
      resendAfterSec: otpChallenge.resendAfterSec,
    };
  }

  /**
   * Generates a CSPRNG 6-digit OTP, stores salted HMAC hash, enforces cooldown & rate limits, and dispatches SMS.
   */
  static async sendOtpChallenge(
    {
      phoneNumber,
      flowType = 'PHONE_LOGIN',
      pendingUpiId = '',
      userId = null,
      ipAddress = '127.0.0.1',
    },
    { smsSender = dispatchSmsOtpViaProvider } = {}
  ) {
    const phoneNorm = normalizeIndianPhone(phoneNumber);
    if (!phoneNorm.valid) {
      throw new DriverOtpError(phoneNorm.error, 400, 'INVALID_PHONE');
    }

    let cleanPendingUpi = '';
    if (pendingUpiId && String(pendingUpiId).trim()) {
      const vpaCheck = validateStrictUpiId(String(pendingUpiId));
      if (!vpaCheck.valid) {
        throw new DriverOtpError(vpaCheck.error, 400, 'INVALID_VPA');
      }
      cleanPendingUpi = vpaCheck.upiId;
    }

    const nowMs = Date.now();
    const fifteenMinAgoIso = new Date(nowMs - 15 * 60 * 1000).toISOString();

    // Enforce resend cooldown on latest unconsumed challenge for this phone
    const latest = appDb.queryOne(
      `SELECT id, resend_available_at FROM otp_challenges
       WHERE phone_number = ? AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [phoneNorm.phoneE164]
    );
    if (latest?.resend_available_at) {
      const availMs = new Date(latest.resend_available_at).getTime();
      if (availMs > nowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((availMs - nowMs) / 1000));
        throw new DriverOtpError(
          `Please wait ${retryAfterSec} seconds before requesting another OTP.`,
          429,
          'OTP_RESEND_COOLDOWN',
          { retryAfterSec }
        );
      }
    }

    // Per-phone 15-minute throttle
    const phoneCount = appDb.queryOne(
      `SELECT COUNT(*) AS cnt FROM otp_challenges WHERE phone_number = ? AND created_at >= ?`,
      [phoneNorm.phoneE164, fifteenMinAgoIso]
    );
    if (Number(phoneCount?.cnt || 0) >= MAX_SENDS_PER_PHONE_15M) {
      throw new DriverOtpError(
        'Too many OTP requests for this phone number. Please try again after 15 minutes.',
        429,
        'OTP_RATE_LIMITED',
        { retryAfterSec: 900 }
      );
    }

    // Per-IP 15-minute throttle
    const ipCount = appDb.queryOne(
      `SELECT COUNT(*) AS cnt FROM otp_challenges WHERE ip_address = ? AND created_at >= ?`,
      [ipAddress, fifteenMinAgoIso]
    );
    if (Number(ipCount?.cnt || 0) >= MAX_SENDS_PER_IP_15M) {
      throw new DriverOtpError(
        'Too many OTP requests from this network. Please slow down.',
        429,
        'OTP_IP_RATE_LIMITED',
        { retryAfterSec: 300 }
      );
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = hashOtpCode(otp);
    const challengeId = `otp_${crypto.randomUUID()}`;
    const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
    const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

    const matchedUser = userId ? appDb.queryOne('SELECT id, role FROM users WHERE id = ?', [userId]) : findDriverByPhone(phoneNorm.phoneE164);
    if (matchedUser && matchedUser.role !== 'driver') {
      throw new DriverOtpError(
        'This mobile number is registered under a non-driver account. Use Email Sign-In.',
        403,
        'FORBIDDEN_ROLE'
      );
    }

    // Dispatch via real SMS provider BEFORE persisting challenge (avoids locking cooldown on 503 SERVICE_NOT_CONFIGURED)
    await smsSender({ phoneE164: phoneNorm.phoneE164, otp });

    appDb.execute(
      `INSERT INTO otp_challenges (
        id, phone_number, user_id, role, flow_type, pending_upi_id, otp_hash, expires_at, attempts, max_attempts, resend_available_at, ip_address
      ) VALUES (?, ?, ?, 'driver', ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        challengeId,
        phoneNorm.phoneE164,
        matchedUser?.id || null,
        cleanPendingUpi && flowType === 'PHONE_LOGIN' ? 'UPI_LINK_PHONE' : flowType,
        cleanPendingUpi,
        otpHash,
        expiresAt,
        MAX_OTP_ATTEMPTS,
        resendAvailableAt,
        ipAddress,
      ]
    );

    return {
      challengeId,
      maskedPhone: maskPhoneNumber(phoneNorm.phoneE164),
      expiresInSec: Math.round(OTP_TTL_MS / 1000),
      resendAfterSec: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
      pendingUpiId: cleanPendingUpi || '',
    };
  }

  /**
   * Verifies 6-digit OTP against salted HMAC hash, enforces attempt limit & TTL, and issues Driver JWT + DB session.
   */
  static async verifyOtpAndIssueSession({ challengeId, otp, req = null, deviceInfo = null }) {
    if (!challengeId || typeof challengeId !== 'string') {
      throw new DriverOtpError('OTP challengeId is required', 400, 'MISSING_CHALLENGE_ID');
    }
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new DriverOtpError('Enter the 6-digit numeric verification code', 400, 'INVALID_OTP_FORMAT');
    }

    const challenge = appDb.queryOne('SELECT * FROM otp_challenges WHERE id = ?', [challengeId]);
    if (!challenge) {
      throw new DriverOtpError('Invalid or unknown verification challenge', 404, 'CHALLENGE_NOT_FOUND');
    }
    if (challenge.consumed_at) {
      throw new DriverOtpError('This OTP code has already been used. Request a new code.', 400, 'OTP_ALREADY_USED');
    }
    if (new Date(challenge.expires_at).getTime() < Date.now()) {
      throw new DriverOtpError('This OTP code has expired. Request a new code.', 410, 'OTP_EXPIRED');
    }
    if (Number(challenge.attempts) >= Number(challenge.max_attempts || MAX_OTP_ATTEMPTS)) {
      throw new DriverOtpError(
        'Maximum OTP attempts exceeded for this challenge. Request a new code.',
        429,
        'OTP_MAX_ATTEMPTS'
      );
    }

    const isMatch = verifyOtpHash(cleanOtp, challenge.otp_hash);
    if (!isMatch) {
      appDb.execute('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ?', [challenge.id]);
      const nextAttempts = Number(challenge.attempts) + 1;
      const remaining = Math.max(0, Number(challenge.max_attempts || MAX_OTP_ATTEMPTS) - nextAttempts);
      throw new DriverOtpError(
        remaining > 0
          ? `Incorrect OTP code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
          : 'Maximum OTP attempts exceeded. Please request a new code.',
        remaining > 0 ? 401 : 429,
        remaining > 0 ? 'INVALID_OTP' : 'OTP_MAX_ATTEMPTS',
        { attemptsRemaining: remaining }
      );
    }

    const phoneNorm = normalizeIndianPhone(challenge.phone_number);
    const pendingUpi = String(challenge.pending_upi_id || '').trim().toLowerCase();

    let driverUser = null;
    await appDb.transaction(async () => {
      // Atomic single-consume guard
      const consumed = appDb.execute(
        'UPDATE otp_challenges SET consumed_at = CURRENT_TIMESTAMP WHERE id = ? AND consumed_at IS NULL',
        [challenge.id]
      );
      if (consumed.changes === 0) {
        throw new DriverOtpError('This OTP code was already consumed.', 409, 'OTP_ALREADY_USED');
      }

      if (challenge.user_id) {
        driverUser = appDb.queryOne('SELECT * FROM users WHERE id = ? AND is_active = 1', [challenge.user_id]);
      }
      if (!driverUser) {
        driverUser = findDriverByPhone(phoneNorm.phoneE164);
      }

      if (!driverUser) {
        // Create new verified-phone Driver Partner account
        const newId = `usr-${crypto.randomUUID()}`;
        const syntheticEmail = `driver.${phoneNorm.phone10}@phone.goodstransport.local`;
        const randomPasswordHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 12);

        let attachUpi = '';
        let attachPhonePe = '';
        if (pendingUpi) {
          const dupUpi = appDb.queryOne('SELECT id FROM users WHERE LOWER(TRIM(upi_id)) = ?', [pendingUpi]);
          if (!dupUpi) {
            attachUpi = pendingUpi;
            const localPart = pendingUpi.split('@')[0];
            if (/^[6-9]\d{9}$/.test(localPart)) attachPhonePe = localPart;
          }
        }

        appDb.execute(
          `INSERT INTO users (
            id, name, email, phone, phone_number, phone_verified_at, password_hash, role,
            auth_provider, upi_id, phonepe_number, upi_verification_status
          ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 'driver', 'phone_otp', ?, ?, 'UNVERIFIED')`,
          [
            newId,
            `Driver Partner ${phoneNorm.phone10.slice(-4)}`,
            syntheticEmail,
            phoneNorm.phoneE164,
            phoneNorm.phoneE164,
            randomPasswordHash,
            attachUpi,
            attachPhonePe,
          ]
        );

        const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        appDb.execute(
          `INSERT OR IGNORE INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit)
           VALUES (?, ?, 'free', CURRENT_TIMESTAMP, ?, 0, 1000)`,
          [`qta-${crypto.randomUUID()}`, newId, periodEnd]
        );
        driverUser = appDb.queryOne('SELECT * FROM users WHERE id = ?', [newId]);
      } else {
        if (driverUser.role !== 'driver') {
          throw new DriverOtpError('Only Driver Partner accounts can use Driver OTP sign-in', 403, 'FORBIDDEN_ROLE');
        }
        // Mark phone_verified_at; also pre-carry pending UPI if driver has no verified UPI yet and UPI is unused
        const shouldCarryUpi =
          pendingUpi &&
          !driverUser.upi_id &&
          !appDb.queryOne('SELECT id FROM users WHERE LOWER(TRIM(upi_id)) = ? AND id != ?', [pendingUpi, driverUser.id]);

        appDb.execute(
          `UPDATE users
           SET phone_number = COALESCE(NULLIF(phone_number, ''), ?),
               phone_verified_at = CURRENT_TIMESTAMP,
               upi_id = CASE WHEN ? != '' THEN ? ELSE upi_id END,
               vpa_verification_status = CASE WHEN ? != '' THEN 'UNVERIFIED' ELSE vpa_verification_status END,
               vpa_verified_at = CASE WHEN ? != '' THEN NULL ELSE vpa_verified_at END,
               upi_verification_status = CASE WHEN ? != '' THEN 'UNVERIFIED' ELSE upi_verification_status END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            phoneNorm.phoneE164,
            shouldCarryUpi ? pendingUpi : '',
            pendingUpi,
            shouldCarryUpi ? pendingUpi : '',
            shouldCarryUpi ? pendingUpi : '',
            shouldCarryUpi ? pendingUpi : '',
            driverUser.id,
          ]
        );
        driverUser = appDb.queryOne('SELECT * FROM users WHERE id = ?', [driverUser.id]);
      }
    });

    const dev = deviceInfo || req?.deviceInfo || {
      deviceType: 'mobile',
      osName: 'Unknown',
      clientName: 'Driver OTP',
      ipAddress: '127.0.0.1',
      locationSummary: 'OTP Verified Session',
    };

    const sessionId = `sess-${crypto.randomUUID()}`;
    const accessToken = jwt.sign(
      { userId: driverUser.id, sessionId, role: driverUser.role, email: driverUser.email },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const refreshToken = crypto.randomBytes(40).toString('hex');
    const refreshTokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    appDb.execute(
      `INSERT INTO user_sessions (session_id, user_id, device_type, os_name, client_name, ip_address, location_summary, refresh_token_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        driverUser.id,
        dev.deviceType || 'mobile',
        dev.osName || 'Unknown',
        dev.clientName || 'Driver OTP',
        dev.ipAddress || '127.0.0.1',
        dev.locationSummary || 'OTP Verified',
        refreshTokenHash,
      ]
    );

    const formattedUser = AuthService.formatUserRecord(driverUser);
    return {
      user: formattedUser,
      session: {
        sessionId,
        deviceType: dev.deviceType || 'mobile',
        osName: dev.osName || 'Unknown',
        clientName: dev.clientName || 'Driver OTP',
        ipAddress: dev.ipAddress || '127.0.0.1',
      },
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: 3600,
      },
      requiresUpiVerification: formattedUser.upiVerificationStatus !== 'VERIFIED',
      pendingUpiId: pendingUpi || formattedUser.upiId || '',
    };
  }
}
