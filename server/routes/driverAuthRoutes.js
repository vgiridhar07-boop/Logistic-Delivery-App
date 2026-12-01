import express from 'express';
import { DriverOtpService } from '../services/driverOtpService.js';
import { setAuthSessionCookies } from '../middleware/cookies.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import { botProtectionMiddleware } from '../middleware/botProtection.js';

export const driverAuthRouter = express.Router();

/**
 * POST /api/driver/auth/login/upi
 * Flow B: Look up driver by normalized VPA. Never authenticates by VPA alone;
 * sends OTP to registered phone or prompts mobile number collection if unregistered.
 */
driverAuthRouter.post('/login/upi', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const rawUpi = req.body?.upiId ?? req.body?.upi_id ?? '';
    const ipAddress = req.deviceInfo?.ipAddress || req.ip || '127.0.0.1';
    const result = await DriverOtpService.initiateUpiLogin(rawUpi, { ipAddress });
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'UPI_LOGIN_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});

/**
 * POST /api/driver/auth/otp/send
 * Flow A / Flow B-Case-2: Normalizes Indian phone number (+91XXXXXXXXXX), checks rate limits,
 * and dispatches CSPRNG 6-digit OTP via configured real SMS provider.
 */
driverAuthRouter.post('/otp/send', authRateLimiter, botProtectionMiddleware, async (req, res) => {
  try {
    const phoneNumber = req.body?.phoneNumber ?? req.body?.phone ?? req.body?.phone_number ?? '';
    const pendingUpiId = req.body?.pendingUpiId ?? req.body?.pending_upi_id ?? req.body?.upiId ?? '';
    const flowType = pendingUpiId ? 'UPI_LINK_PHONE' : 'PHONE_LOGIN';
    const ipAddress = req.deviceInfo?.ipAddress || req.ip || '127.0.0.1';

    const result = await DriverOtpService.sendOtpChallenge({
      phoneNumber,
      flowType,
      pendingUpiId,
      ipAddress,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'OTP_SEND_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});

/**
 * POST /api/driver/auth/otp/verify
 * Verifies 6-digit OTP against salted HMAC hash, marks phone_verified_at, and sets HttpOnly session cookies.
 */
driverAuthRouter.post('/otp/verify', authRateLimiter, async (req, res) => {
  try {
    const challengeId = req.body?.challengeId ?? req.body?.challenge_id ?? '';
    const otp = req.body?.otp ?? req.body?.code ?? '';

    const result = await DriverOtpService.verifyOtpAndIssueSession({
      challengeId,
      otp,
      req,
    });

    setAuthSessionCookies(req, res, result.tokens);

    res.json({
      success: true,
      user: result.user,
      session: result.session,
      expiresIn: result.tokens.expiresIn,
      requiresUpiVerification: result.requiresUpiVerification,
      pendingUpiId: result.pendingUpiId,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'OTP_VERIFY_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});
