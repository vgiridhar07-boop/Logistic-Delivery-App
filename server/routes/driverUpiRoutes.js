import express from 'express';
import { authenticateUser, requireRole } from '../middleware/authenticate.js';
import { AuthService } from '../services/authService.js';
import { upiVerificationService } from '../services/upiVerificationService.js';

export const driverUpiRouter = express.Router();
export const upiVerificationWebhookRouter = express.Router();

const FORBIDDEN_CLIENT_FIELDS = [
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

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const MAX_UPI_ATTEMPTS_15M = 5;
const MAX_UPI_ATTEMPTS_24H = 10;
const driverUpiAttempts = new Map();

export function resetDriverUpiRateLimiter() {
  driverUpiAttempts.clear();
}

function enforceDriverUpiRateLimit(req, res, next) {
  const driverId = String(req.user?.id || '');
  if (!driverId) return next();

  const now = Date.now();
  const recent = (driverUpiAttempts.get(driverId) || []).filter(
    (ts) => now - ts < TWENTY_FOUR_HOURS_MS
  );
  const last15m = recent.filter((ts) => now - ts < FIFTEEN_MINUTES_MS);

  if (last15m.length >= MAX_UPI_ATTEMPTS_15M) {
    const oldest15m = last15m[0];
    const retryAfterSec = Math.max(1, Math.ceil((FIFTEEN_MINUTES_MS - (now - oldest15m)) / 1000));
    driverUpiAttempts.set(driverId, recent);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      success: false,
      code: 'RATE_LIMIT_EXCEEDED',
      retryable: true,
      retryAfterSeconds: retryAfterSec,
      error: `Too many UPI verification attempts. Please wait ${retryAfterSec}s before retrying (max ${MAX_UPI_ATTEMPTS_15M} per 15 min).`,
    });
  }

  if (recent.length >= MAX_UPI_ATTEMPTS_24H) {
    const oldest24h = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((TWENTY_FOUR_HOURS_MS - (now - oldest24h)) / 1000));
    driverUpiAttempts.set(driverId, recent);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      success: false,
      code: 'DAILY_RATE_LIMIT_EXCEEDED',
      retryable: true,
      retryAfterSeconds: retryAfterSec,
      error: `Daily UPI verification cap (${MAX_UPI_ATTEMPTS_24H} per 24h) reached. Try again later.`,
    });
  }

  recent.push(now);
  driverUpiAttempts.set(driverId, recent);
  return next();
}

function rejectClientForgedVerificationFields(req, res, next) {
  for (const field of FORBIDDEN_CLIENT_FIELDS) {
    if (Object.hasOwn(req.body || {}, field)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_VERIFICATION_FIELD',
        error: `Client cannot supply verification field '${field}'. Verification state is controlled strictly by server/provider webhooks.`,
      });
    }
  }
  return next();
}

driverUpiRouter.use(authenticateUser);
driverUpiRouter.use(requireRole(['driver', 'admin']));

/**
 * GET /api/driver/upi/status
 * Returns authenticated driver's server-verified UPI profile state
 */
driverUpiRouter.get('/status', (req, res) => {
  try {
    const user = AuthService.getUserById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, error: 'Driver not found' });
    }
    res.json({
      success: true,
      data: {
        upiId: user.upiId,
        phonePeNumber: user.phonePeNumber,
        phoneNumber: user.phoneNumber,
        phoneVerifiedAt: user.phoneVerifiedAt,
        upiRegisteredName: user.upiRegisteredName,
        vpaVerificationStatus: user.vpaVerificationStatus || 'UNVERIFIED',
        vpaVerifiedAt: user.vpaVerifiedAt || null,
        upiVerificationStatus: user.upiVerificationStatus,
        upiVerificationMethod: user.upiVerificationMethod,
        upiVerificationRefId: user.upiVerificationRefId,
        upiVerifiedAt: user.upiVerifiedAt,
        upiFailureReason: user.upiFailureReason,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/driver/upi/validate
 * Stage 1: Calls real VPA verification provider to check NPCI existence and retrieve registered account holder name.
 */
driverUpiRouter.post('/validate', rejectClientForgedVerificationFields, enforceDriverUpiRateLimit, async (req, res) => {
  try {
    const rawUpiId = req.body?.upiId ?? req.body?.upi_id ?? '';
    const data = await upiVerificationService.validateVpa({
      driverId: req.user.id,
      rawUpiId,
    });
    res.json({
      success: true,
      ...data,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'VPA_VALIDATE_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});

/**
 * POST /api/driver/upi/verify
 * Stage 2: Initiates ₹1 Penny-Drop or Reverse Penny-Drop verification via configured provider adapter.
 */
driverUpiRouter.post('/verify', rejectClientForgedVerificationFields, enforceDriverUpiRateLimit, async (req, res) => {
  try {
    const rawUpiId = req.body?.upiId ?? req.body?.upi_id ?? '';
    const mode = req.body?.mode;
    const result = await upiVerificationService.initiateVerification({
      driverId: req.user.id,
      rawUpiId,
      mode,
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'UPI_VERIFY_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});

/**
 * POST /api/webhooks/upi-verification
 * Signed webhook endpoint confirming/failing ₹1 Penny-Drop or Reverse Penny-Drop verification.
 */
upiVerificationWebhookRouter.post('/upi-verification', (req, res) => {
  try {
    const rawBody = req.rawBodyBuffer || JSON.stringify(req.body || {});
    const result = upiVerificationService.handleWebhook({
      rawBody,
      headers: req.headers,
    });
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'WEBHOOK_ERROR',
      error: err.message,
    });
  }
});
