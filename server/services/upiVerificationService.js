import crypto from 'node:crypto';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';
import { getCashfreeConfig, generateCashfreeSignature } from '../config/cashfree.js';
import { AuthService } from './authService.js';
import {
  validateStrictUpiId,
  compareVpaRegisteredName,
} from '../../src/utils/upiValidation.js';

export class UpiVerificationError extends Error {
  constructor(message, statusCode = 400, code = 'UPI_VERIFICATION_ERROR', meta = {}) {
    super(message);
    this.name = 'UpiVerificationError';
    this.statusCode = statusCode;
    this.code = code;
    this.meta = meta;
  }
}

/**
 * Cashfree Verification Suite (Secure ID V2) Adapter: VPA Validation + Reverse Penny-Drop / UPI Penny-Drop
 */
export class CashfreeUpiVerificationAdapter {
  constructor(fetchImpl = fetch, configResolver = getCashfreeConfig) {
    this.name = 'cashfree';
    this.fetchImpl = fetchImpl;
    this.configResolver = configResolver;
  }

  getConfigOrThrow() {
    const resolved = this.configResolver();
    if (!resolved.ok) {
      throw new UpiVerificationError(
        `UPI Verification provider (cashfree) is not configured. Missing env vars: ${resolved.missing.join(', ')}.`,
        503,
        'SERVICE_NOT_CONFIGURED',
        { provider: 'cashfree', missingEnvVars: resolved.missing }
      );
    }
    return resolved.config;
  }

  getBaseUrl() {
    const resolved = this.configResolver();
    if (resolved.ok) return resolved.config.baseUrl;
    return String(process.env.CASHFREE_ENV || env.CASHFREE_ENV).trim().toLowerCase() === 'production'
      ? 'https://api.cashfree.com/verification'
      : 'https://sandbox.cashfree.com/verification';
  }

  assertConfigured() {
    return this.getConfigOrThrow();
  }

  _buildVerificationId(prefix, driverId) {
    const safeDriver = String(driverId || 'drv')
      .replace(/[^a-zA-Z0-9._-]/g, '')
      .slice(0, 14) || 'drv';
    const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
    return `${prefix}_${safeDriver}_${Date.now()}_${rand}`.slice(0, 50);
  }

  async _postJson(path, payload, { timeoutMs = 15_000 } = {}) {
    const config = this.getConfigOrThrow();
    const headers = {
      'Content-Type': 'application/json',
      'x-api-version': config.apiVersion,
      'x-client-id': config.clientId,
      'x-client-secret': config.clientSecret,
    };
    if (config.publicKey) {
      headers['x-cf-signature'] = generateCashfreeSignature(config.clientId, config.publicKey);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await this.fetchImpl(`${config.baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        throw new UpiVerificationError(
          'Cashfree UPI verification request timed out. Please retry.',
          504,
          'PROVIDER_TIMEOUT',
          { provider: 'cashfree', retryable: true }
        );
      }
      throw new UpiVerificationError(
        'Cashfree UPI verification service is temporarily unavailable. Please retry.',
        503,
        'PROVIDER_UNAVAILABLE',
        { provider: 'cashfree', retryable: true }
      );
    } finally {
      clearTimeout(timer);
    }

    const data = await res.json().catch(() => ({}));

    if (res.status === 401 || res.status === 403) {
      console.error(
        `[Cashfree UPI Verification] Provider rejected auth/IP/2FA check (HTTP ${res.status}, code=${data.code || 'unknown'})`
      );
      throw new UpiVerificationError(
        'Cashfree verification credentials or IP whitelist authorization failed. Please contact support.',
        503,
        'PROVIDER_AUTH_FAILED',
        { provider: 'cashfree', retryable: false }
      );
    }

    if (res.status === 429) {
      throw new UpiVerificationError(
        data.message || 'Verification provider rate limit reached. Please wait before retrying.',
        429,
        'PROVIDER_RATE_LIMITED',
        { provider: 'cashfree', retryable: true }
      );
    }

    if (res.status >= 500) {
      throw new UpiVerificationError(
        data.message || 'Cashfree verification service returned a temporary server error. Please retry.',
        503,
        'PROVIDER_UNAVAILABLE',
        { provider: 'cashfree', retryable: true }
      );
    }

    return { ok: res.ok, status: res.status, data };
  }

  async validateVpa(upiId, { driverId = '', driverName = '' } = {}) {
    const verificationId = this._buildVerificationId('sl_vpa', driverId);
    const payload = {
      verification_id: verificationId,
      vpa: upiId,
      ...(driverName ? { name: driverName } : {}),
      ...(driverId ? { merchant_user_id: String(driverId) } : {}),
      user_consent: {
        obtained: true,
        type: 'EXPLICIT',
        timestamp: new Date().toISOString(),
        purpose: 'Driver payout UPI VPA verification',
      },
    };

    const { ok, data } = await this._postJson('/upi', payload);
    const rawStatus = String(data.status || '').toUpperCase();
    const acctExists = String(data.account_exists || '').toUpperCase();

    if (['PENDING', 'RECEIVED', 'IN_PROCESS'].includes(rawStatus)) {
      return {
        valid: false,
        pending: true,
        upiId,
        registeredName: data.name_at_bank || data.registered_name || '',
        referenceId: data.reference_id || data.verification_id || verificationId,
        failureReason: data.message || 'VPA lookup is still in progress at the bank. Please retry.',
      };
    }

    const explicitValid =
      ok &&
      !['INVALID', 'FAILED', 'REJECTED', 'ERROR'].includes(rawStatus) &&
      (rawStatus === 'VALID' ||
        rawStatus === 'SUCCESS' ||
        rawStatus === 'VERIFIED' ||
        acctExists === 'YES' ||
        data.valid === true);

    return {
      valid: explicitValid,
      pending: false,
      upiId,
      registeredName: explicitValid ? data.name_at_bank || data.registered_name || '' : '',
      referenceId: data.reference_id || data.verification_id || verificationId,
      failureReason: explicitValid
        ? null
        : data.message || 'UPI ID could not be validated on NPCI rails',
    };
  }

  async initiateVerification({ upiId, driverName, driverId, mode = 'REVERSE_PENNY_DROP' }) {
    const verificationId = this._buildVerificationId('sl_rpd', driverId);
    const path = mode === 'PENNY_DROP' ? '/upi/penny-drop' : '/reverse-penny-drop';
    const payload = {
      verification_id: verificationId,
      vpa: upiId,
      name: driverName,
      merchant_user_id: String(driverId),
      user_consent: {
        obtained: true,
        type: 'EXPLICIT',
        timestamp: new Date().toISOString(),
        purpose: 'Driver payout UPI bank ownership verification',
      },
      remarks: `SwiftLoad Driver Verification (${String(driverId || '').slice(0, 8)})`,
    };

    const { ok, data } = await this._postJson(path, payload);
    if (!ok) {
      return {
        status: 'FAILED',
        method: mode,
        referenceId: data.reference_id || data.verification_id || verificationId,
        registeredName: data.name_at_bank || data.registered_name || '',
        paymentUri: null,
        qrCodeData: null,
        failureReason: data.message || 'UPI bank verification could not be completed',
      };
    }

    const rawStatus = String(data.status || 'PENDING').toUpperCase();
    const status =
      rawStatus === 'SUCCESS' || rawStatus === 'VERIFIED' || rawStatus === 'VALID'
        ? 'VERIFIED'
        : rawStatus === 'FAILED' || rawStatus === 'REJECTED' || rawStatus === 'INVALID'
          ? 'FAILED'
          : 'PENDING_VERIFICATION';

    return {
      status,
      method: mode,
      referenceId: data.reference_id || data.verification_id || verificationId,
      registeredName: data.name_at_bank || data.registered_name || '',
      paymentUri: data.upi_link || data.payment_link || null,
      qrCodeData: data.qr_code || null,
      failureReason: status === 'FAILED' ? data.message || 'UPI verification failed' : null,
    };
  }
}

/**
 * Razorpay / RazorpayX VPA Validation & Penny-Drop Adapter
 */
export class RazorpayXUpiVerificationAdapter {
  constructor(fetchImpl = fetch) {
    this.name = 'razorpayx';
    this.fetchImpl = fetchImpl;
  }

  assertConfigured() {
    const missing = [];
    if (!env.RAZORPAY_KEY_ID) missing.push('RAZORPAY_KEY_ID');
    if (!env.RAZORPAY_KEY_SECRET) missing.push('RAZORPAY_KEY_SECRET');
    if (missing.length > 0) {
      throw new UpiVerificationError(
        `UPI Verification provider (razorpayx) is not configured. Missing env vars: ${missing.join(', ')}.`,
        503,
        'SERVICE_NOT_CONFIGURED',
        { provider: 'razorpayx', missingEnvVars: missing }
      );
    }
  }

  getAuthHeader() {
    return `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`;
  }

  async validateVpa(upiId) {
    this.assertConfigured();
    const res = await this.fetchImpl('https://api.razorpay.com/v1/payments/validate/account', {
      method: 'POST',
      headers: {
        Authorization: this.getAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entity: 'vpa', value: upiId }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new UpiVerificationError(
        data?.error?.description || `Razorpay VPA validation error (${res.status})`,
        res.status >= 400 && res.status < 500 ? 422 : 502,
        'PROVIDER_VPA_ERROR'
      );
    }
    const valid = Boolean(data.success);
    return {
      valid,
      upiId,
      registeredName: data.customer_name || '',
      referenceId: data.vpa || upiId,
      failureReason: valid ? null : 'VPA could not be verified on NPCI rails',
    };
  }

  async initiateVerification({ upiId, driverName, driverId, mode = 'PENNY_DROP' }) {
    this.assertConfigured();
    if (!env.RAZORPAYX_ACCOUNT_NUMBER) {
      throw new UpiVerificationError(
        'UPI Verification provider (razorpayx) missing RAZORPAYX_ACCOUNT_NUMBER for penny-drop validation.',
        503,
        'SERVICE_NOT_CONFIGURED',
        { provider: 'razorpayx', missingEnvVars: ['RAZORPAYX_ACCOUNT_NUMBER'] }
      );
    }

    const res = await this.fetchImpl('https://api.razorpay.com/v1/fund_accounts/validations', {
      method: 'POST',
      headers: {
        Authorization: this.getAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        account_number: env.RAZORPAYX_ACCOUNT_NUMBER,
        fund_account: {
          account_type: 'vpa',
          vpa: { address: upiId },
        },
        amount: 100,
        currency: 'INR',
        notes: { driverId, driverName, mode },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new UpiVerificationError(
        data?.error?.description || `RazorpayX FAV failed (${res.status})`,
        res.status >= 400 && res.status < 500 ? 422 : 502,
        'VERIFICATION_INIT_FAILED'
      );
    }

    const rawStatus = String(data.status || 'created').toLowerCase();
    const acctStatus = String(data.results?.account_status || '').toLowerCase();
    const status =
      rawStatus === 'completed' && acctStatus === 'active'
        ? 'VERIFIED'
        : rawStatus === 'failed' || acctStatus === 'invalid'
          ? 'FAILED'
          : 'PENDING_VERIFICATION';

    return {
      status,
      method: mode,
      referenceId: data.id || `rzpx_${crypto.randomUUID().slice(0, 14)}`,
      registeredName: data.results?.registered_name || '',
      paymentUri: null,
      qrCodeData: null,
      failureReason: status === 'FAILED' ? 'UPI account validation failed' : null,
    };
  }
}

export function createUpiVerificationAdapter(providerName = env.UPI_VERIFICATION_PROVIDER) {
  return String(providerName || '').toLowerCase() === 'razorpayx'
    ? new RazorpayXUpiVerificationAdapter()
    : new CashfreeUpiVerificationAdapter();
}

export function verifyUpiVerificationWebhookSignature({ rawBody, headers, secret = env.UPI_WEBHOOK_SECRET }) {
  if (!rawBody || !secret) return false;
  const sigHeader =
    headers?.['x-upi-signature'] ||
    headers?.['x-webhook-signature'] ||
    headers?.['x-razorpay-signature'] ||
    '';
  if (!sigHeader || typeof sigHeader !== 'string') return false;

  const tsHeader = headers?.['x-webhook-timestamp'] ? String(headers['x-webhook-timestamp']) : '';
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);

  // Support both timestamped Cashfree signature (`ts + rawBody` base64/hex) and direct HMAC-SHA256 hex
  const expectedHex = crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
  const expectedTsBase64 = tsHeader
    ? crypto.createHmac('sha256', secret).update(`${tsHeader}${bodyStr}`).digest('base64')
    : '';

  const checkEqual = (aStr, bStr) => {
    if (!aStr || !bStr) return false;
    const a = Buffer.from(aStr.trim(), 'utf8');
    const b = Buffer.from(bStr.trim(), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  return checkEqual(sigHeader, expectedHex) || (expectedTsBase64 ? checkEqual(sigHeader, expectedTsBase64) : false);
}

export class UpiVerificationService {
  constructor(adapter = createUpiVerificationAdapter()) {
    this.adapter = adapter;
    this.inFlightLocks = new Map();
  }

  withInFlightLock(lockKey, taskFn) {
    if (this.inFlightLocks.has(lockKey)) {
      return this.inFlightLocks.get(lockKey);
    }
    const promise = Promise.resolve()
      .then(taskFn)
      .finally(() => {
        this.inFlightLocks.delete(lockKey);
      });
    this.inFlightLocks.set(lockKey, promise);
    return promise;
  }

  /**
   * Stage 1: Validate VPA syntax, check uniqueness, verify active on NPCI via provider API, return registered name + match score.
   * Enforces in-flight locking, short-window verified dedup, and immediate change invalidation.
   */
  async validateVpa({ driverId, rawUpiId, force = false }) {
    const vpaCheck = validateStrictUpiId(rawUpiId);
    if (!vpaCheck.valid) {
      throw new UpiVerificationError(vpaCheck.error, 400, 'INVALID_VPA');
    }

    const lockKey = `validate:${driverId}:${vpaCheck.upiId}`;
    return this.withInFlightLock(lockKey, async () => {
      const driver = appDb.queryOne(
        `SELECT id, name, role, upi_id, upi_registered_name, vpa_verification_status, vpa_verified_at, upi_verification_status
         FROM users WHERE id = ? AND is_active = 1`,
        [driverId]
      );
      if (!driver || !['driver', 'admin'].includes(driver.role)) {
        throw new UpiVerificationError('Driver account not found', 404, 'DRIVER_NOT_FOUND');
      }

      const conflict = appDb.queryOne('SELECT id FROM users WHERE LOWER(TRIM(upi_id)) = ? AND id != ?', [
        vpaCheck.upiId,
        driverId,
      ]);
      if (conflict) {
        throw new UpiVerificationError('This UPI ID is already registered to another driver', 409, 'UPI_ALREADY_LINKED');
      }

      const savedVpa = String(driver.upi_id || '').trim().toLowerCase();
      const changed = savedVpa !== vpaCheck.upiId;

      if (!force && !changed && driver.vpa_verification_status === 'VERIFIED') {
        const nameMatchStatus = compareVpaRegisteredName(driver.name, driver.upi_registered_name || '');
        return {
          valid: true,
          deduplicated: true,
          upiId: vpaCheck.upiId,
          registeredName: driver.upi_registered_name || '',
          nameMatchStatus,
          vpaVerificationStatus: 'VERIFIED',
          vpaVerifiedAt: driver.vpa_verified_at || null,
          user: AuthService.getUserById(driverId),
        };
      }

      const localPart = vpaCheck.upiId.split('@')[0];
      const phonePeNum = /^[6-9]\d{9}$/.test(localPart) ? localPart : '';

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
          [vpaCheck.upiId, phonePeNum, driverId]
        );
      }

      const lookup = await this.adapter.validateVpa(vpaCheck.upiId, {
        driverId: driver.id,
        driverName: driver.name,
      });

      if (lookup.pending) {
        throw new UpiVerificationError(
          lookup.failureReason || 'VPA lookup is still pending. Please retry.',
          503,
          'VPA_PENDING',
          { retryable: true, pending: true }
        );
      }

      if (!lookup.valid) {
        appDb.execute(
          `UPDATE users
           SET vpa_verification_status = 'FAILED',
               vpa_verified_at = NULL,
               upi_verification_status = 'UNVERIFIED',
               upi_verified_at = NULL,
               upi_failure_reason = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [lookup.failureReason || 'Invalid or inactive UPI ID', driverId]
        );
        throw new UpiVerificationError(
          lookup.failureReason || 'Invalid or inactive UPI ID',
          422,
          'VPA_NOT_FOUND',
          { vpaVerificationStatus: 'FAILED' }
        );
      }

      const nameMatchStatus = compareVpaRegisteredName(driver.name, lookup.registeredName);
      appDb.execute(
        `UPDATE users
         SET upi_id = ?,
             phonepe_number = ?,
             upi_registered_name = ?,
             vpa_verification_status = 'VERIFIED',
             vpa_verified_at = CURRENT_TIMESTAMP,
             upi_failure_reason = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [vpaCheck.upiId, phonePeNum, lookup.registeredName || '', driverId]
      );

      const updatedUser = AuthService.getUserById(driverId);
      return {
        valid: true,
        deduplicated: false,
        upiId: vpaCheck.upiId,
        registeredName: lookup.registeredName || '',
        nameMatchStatus,
        referenceId: lookup.referenceId || null,
        vpaVerificationStatus: 'VERIFIED',
        vpaVerifiedAt: updatedUser?.vpaVerifiedAt || null,
        user: updatedUser,
      };
    });
  }

  /**
   * Stage 2: Initiate Penny-Drop or Reverse Penny-Drop verification and persist PENDING_VERIFICATION / VERIFIED.
   * Strictly gated on Stage 1 vpa_verification_status === 'VERIFIED' for the matching UPI ID.
   */
  async initiateVerification({ driverId, rawUpiId, mode = env.UPI_VERIFICATION_MODE }) {
    const vpaCheck = validateStrictUpiId(rawUpiId);
    if (!vpaCheck.valid) {
      throw new UpiVerificationError(vpaCheck.error, 400, 'INVALID_VPA');
    }

    const lockKey = `verify:${driverId}:${vpaCheck.upiId}`;
    return this.withInFlightLock(lockKey, async () => {
      const driver = appDb.queryOne(
        `SELECT id, name, role, upi_id, vpa_verification_status, upi_verification_status,
                upi_verification_method, upi_verification_ref_id
         FROM users WHERE id = ? AND is_active = 1`,
        [driverId]
      );
      if (!driver || !['driver', 'admin'].includes(driver.role)) {
        throw new UpiVerificationError('Driver account not found', 404, 'DRIVER_NOT_FOUND');
      }

      const conflict = appDb.queryOne('SELECT id FROM users WHERE LOWER(TRIM(upi_id)) = ? AND id != ?', [
        vpaCheck.upiId,
        driverId,
      ]);
      if (conflict) {
        throw new UpiVerificationError('This UPI ID is already registered to another driver', 409, 'UPI_ALREADY_LINKED');
      }

      const savedVpa = String(driver.upi_id || '').trim().toLowerCase();
      if (driver.vpa_verification_status !== 'VERIFIED' || savedVpa !== vpaCheck.upiId) {
        throw new UpiVerificationError(
          'Check VPA (Stage 1) must be verified for this UPI ID before initiating bank ownership verification.',
          409,
          'VPA_NOT_VERIFIED'
        );
      }

      if (driver.upi_verification_status === 'VERIFIED') {
        const updatedUser = AuthService.getUserById(driverId);
        return {
          deduplicated: true,
          user: updatedUser,
          verificationStatus: 'VERIFIED',
          method: driver.upi_verification_method || mode,
          referenceId: driver.upi_verification_ref_id || null,
          registeredName: updatedUser.upiRegisteredName,
          paymentUri: null,
          qrCodeData: null,
          failureReason: null,
        };
      }

      const safeMode = mode === 'PENNY_DROP' ? 'PENNY_DROP' : 'REVERSE_PENNY_DROP';
      const localPart = vpaCheck.upiId.split('@')[0];
      const phonePeNum = /^[6-9]\d{9}$/.test(localPart) ? localPart : '';

      const result = await this.adapter.initiateVerification({
        upiId: vpaCheck.upiId,
        driverName: driver.name,
        driverId: driver.id,
        mode: safeMode,
      });

      const targetStatus =
        result.status === 'VERIFIED'
          ? 'VERIFIED'
          : result.status === 'FAILED'
            ? 'FAILED'
            : 'PENDING_VERIFICATION';

      appDb.execute(
        `UPDATE users
         SET upi_id = ?,
             phonepe_number = ?,
             upi_registered_name = COALESCE(NULLIF(?, ''), upi_registered_name),
             upi_verification_status = ?,
             upi_verification_method = ?,
             upi_verification_ref_id = ?,
             upi_verified_at = CASE WHEN ? = 'VERIFIED' THEN CURRENT_TIMESTAMP ELSE NULL END,
             upi_failure_reason = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          vpaCheck.upiId,
          phonePeNum,
          result.registeredName || '',
          targetStatus,
          result.method || safeMode,
          result.referenceId || null,
          targetStatus,
          targetStatus === 'FAILED' ? result.failureReason || 'Verification failed' : null,
          driverId,
        ]
      );

      const updatedUser = AuthService.getUserById(driverId);
      return {
        user: updatedUser,
        verificationStatus: targetStatus,
        method: result.method || safeMode,
        referenceId: result.referenceId || null,
        registeredName: updatedUser.upiRegisteredName,
        paymentUri: result.paymentUri || null,
        qrCodeData: result.qrCodeData || null,
        failureReason: updatedUser.upiFailureReason,
      };
    });
  }

  /**
   * Signed Webhook Handler: Constant-time HMAC verification and idempotent VERIFIED / FAILED transition.
   */
  handleWebhook({ rawBody, headers, secret = env.UPI_WEBHOOK_SECRET }) {
    if (!verifyUpiVerificationWebhookSignature({ rawBody, headers, secret })) {
      throw new UpiVerificationError('Invalid webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
    } catch {
      throw new UpiVerificationError('Invalid webhook JSON payload', 400, 'INVALID_JSON');
    }

    const referenceId =
      payload.referenceId ||
      payload.reference_id ||
      payload.verification_id ||
      payload.data?.reference_id ||
      payload.payload?.fund_account_validation?.id;

    if (!referenceId || typeof referenceId !== 'string') {
      throw new UpiVerificationError('Missing verification referenceId in webhook', 400, 'MISSING_REFERENCE_ID');
    }

    const driver = appDb.queryOne('SELECT * FROM users WHERE upi_verification_ref_id = ?', [referenceId]);
    if (!driver) {
      throw new UpiVerificationError(`No verification request matches referenceId ${referenceId}`, 404, 'REFERENCE_NOT_FOUND');
    }

    const rawEventStatus = String(
      payload.status ||
        payload.event ||
        payload.data?.status ||
        payload.payload?.fund_account_validation?.status ||
        ''
    ).toUpperCase();

    const isSuccess =
      rawEventStatus.includes('VERIFIED') ||
      rawEventStatus.includes('SUCCESS') ||
      rawEventStatus.includes('COMPLETED');

    if (isSuccess) {
      const regName =
        payload.registeredName ||
        payload.registered_name ||
        payload.name_at_bank ||
        payload.data?.name_at_bank ||
        driver.upi_registered_name ||
        '';
      appDb.execute(
        `UPDATE users
         SET upi_verification_status = 'VERIFIED',
             upi_registered_name = COALESCE(NULLIF(?, ''), upi_registered_name),
             upi_verified_at = COALESCE(upi_verified_at, CURRENT_TIMESTAMP),
             upi_failure_reason = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [regName, driver.id]
      );
    } else {
      const sanitizedReason = String(
        payload.failureReason ||
          payload.failure_reason ||
          payload.reason ||
          'UPI bank verification did not succeed. Please retry.'
      ).slice(0, 200);
      appDb.execute(
        `UPDATE users
         SET upi_verification_status = 'FAILED',
             upi_failure_reason = ?,
             upi_verified_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [sanitizedReason, driver.id]
      );
    }

    return {
      success: true,
      driverId: driver.id,
      referenceId,
      upiVerificationStatus: isSuccess ? 'VERIFIED' : 'FAILED',
      user: AuthService.getUserById(driver.id),
    };
  }
}

export const upiVerificationService = new UpiVerificationService();
