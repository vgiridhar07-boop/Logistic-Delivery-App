import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
process.env.SKIP_SERVER_LISTEN = 'true';
const { appDb } = await import('../server/db/database.js');
const { default: app } = await import('../server/index.js');
import {
  normalizeIndianPhone,
  maskPhoneNumber,
  validateStrictUpiId,
  compareVpaRegisteredName,
} from '../src/utils/upiValidation.js';
import { DriverOtpService } from '../server/services/driverOtpService.js';
import {
  UpiVerificationService,
  CashfreeUpiVerificationAdapter,
  upiVerificationService,
} from '../server/services/upiVerificationService.js';
import { getCashfreeConfig, logCashfreeStartupStatus } from '../server/config/cashfree.js';
import { resetDriverUpiRateLimiter } from '../server/routes/driverUpiRoutes.js';
import { AuthService } from '../server/services/authService.js';
import { env } from '../server/config/env.js';

async function apiReq(baseUrl, path, { method = 'GET', token = null, body = null, rawBody = null, headers = {} } = {}) {
  const hdrs = { ...headers };
  if (token) hdrs.Authorization = `Bearer ${token}`;
  if ((body || rawBody) && !hdrs['Content-Type']) hdrs['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: hdrs,
    body: rawBody ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
}

test('Phase 4 Validation: Phone Normalization & Strict VPA Regex Edge Cases', () => {
  // Valid phones -> E.164 +91XXXXXXXXXX
  assert.equal(normalizeIndianPhone('9876543210').phoneE164, '+919876543210');
  assert.equal(normalizeIndianPhone('09876543210').phoneE164, '+919876543210');
  assert.equal(normalizeIndianPhone('+91 98765-43210').phoneE164, '+919876543210');
  assert.equal(maskPhoneNumber('+919876543210'), '+91 ••••••3210');

  // Invalid phones
  assert.equal(normalizeIndianPhone('5876543210').valid, false);
  assert.equal(normalizeIndianPhone('12345').valid, false);
  assert.equal(normalizeIndianPhone('98765abc10').valid, false);

  // Valid UPI VPAs -> trimmed lowercase
  assert.equal(validateStrictUpiId('  Ramesh.K@OKHDFCBANK ').upiId, 'ramesh.k@okhdfcbank');
  assert.equal(validateStrictUpiId('9876543210@ybl').upiId, '9876543210@ybl');
  assert.equal(validateStrictUpiId('driver_1-a@oksbi').upiId, 'driver_1-a@oksbi');

  // Invalid VPAs
  assert.equal(validateStrictUpiId('ramesh k@okicici').valid, false);
  assert.equal(validateStrictUpiId('ramesh..k@okicici').valid, false);
  assert.equal(validateStrictUpiId('.ramesh@okicici').valid, false);
  assert.equal(validateStrictUpiId('ramesh.@okicici').valid, false);
  assert.equal(validateStrictUpiId('-ramesh@okicici').valid, false);
  assert.equal(validateStrictUpiId('ramesh-@okicici').valid, false);
  assert.equal(validateStrictUpiId('ramesh@').valid, false);
  assert.equal(validateStrictUpiId('ramesh@123').valid, false);
  assert.equal(validateStrictUpiId('a@ybl').valid, false); // < 2 chars localPart

  // Name matching helpers
  assert.equal(compareVpaRegisteredName('Ramesh Kumar', 'Ramesh K Kumar'), 'EXACT');
  assert.equal(compareVpaRegisteredName('Ramesh Kumar', 'Ramesh Sharma'), 'PARTIAL');
  assert.equal(compareVpaRegisteredName('Ramesh Kumar', 'Priya Nair'), 'MISMATCH');
});

test('Phase 4 & 5 Integration: Driver Phone/UPI OTP Auth, 503 Unconfigured Guard, Verification State Machine & Webhook', async (t) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    appDb.execute("DELETE FROM otp_challenges WHERE phone_number LIKE '+919911%' OR ip_address = '10.99.0.1'");
    appDb.execute("DELETE FROM users WHERE email LIKE 'drv-otp-%' OR phone_number LIKE '+919911%'");
  });

  // 1. Strict Anti-Mock: Unconfigured live OTP / UPI endpoints return 503 SERVICE_NOT_CONFIGURED (never fake success)
  const unconfOtp = await apiReq(baseUrl, '/api/driver/auth/otp/send', {
    method: 'POST',
    body: { phoneNumber: '9911223344' },
  });
  assert.equal(unconfOtp.status, 503);
  assert.equal(unconfOtp.data.code, 'SERVICE_NOT_CONFIGURED');

  // 2. Real Phone + OTP Flow (using CSPRNG out-of-band SMS capture)
  const testPhone = `+919911${String(Math.floor(100000 + Math.random() * 899999))}`;
  let capturedOtp = '';
  const captureSms = async ({ otp }) => {
    capturedOtp = otp;
    return { sent: true };
  };

  const sent = await DriverOtpService.sendOtpChallenge(
    { phoneNumber: testPhone, ipAddress: '10.99.0.1' },
    { smsSender: captureSms }
  );
  assert.match(capturedOtp, /^\d{6}$/);
  assert.equal(sent.maskedPhone, `+91 ••••••${testPhone.slice(-4)}`);

  // Stored OTP must be salted hash (never plaintext)
  const row = appDb.queryOne('SELECT * FROM otp_challenges WHERE id = ?', [sent.challengeId]);
  assert.notEqual(row.otp_hash, capturedOtp);
  assert.ok(row.otp_hash.includes(':'));

  // Resend cooldown enforced (<30s -> 429)
  await assert.rejects(
    () => DriverOtpService.sendOtpChallenge({ phoneNumber: testPhone, ipAddress: '10.99.0.1' }, { smsSender: captureSms }),
    (err) => err.statusCode === 429 && err.code === 'OTP_RESEND_COOLDOWN'
  );

  // Wrong OTP rejected and increments attempt counter
  await assert.rejects(
    () => DriverOtpService.verifyOtpAndIssueSession({ challengeId: sent.challengeId, otp: '000000' }),
    (err) => err.statusCode === 401 && err.code === 'INVALID_OTP'
  );

  // Verify correct OTP -> issues driver session & marks phone_verified_at
  const sessionRes = await DriverOtpService.verifyOtpAndIssueSession({
    challengeId: sent.challengeId,
    otp: capturedOtp,
  });
  assert.equal(sessionRes.user.role, 'driver');
  assert.ok(sessionRes.user.phoneVerifiedAt);
  assert.equal(sessionRes.user.upiVerificationStatus, 'UNVERIFIED');
  assert.equal(sessionRes.requiresUpiVerification, true);

  // Reusing consumed OTP rejected
  await assert.rejects(
    () => DriverOtpService.verifyOtpAndIssueSession({ challengeId: sent.challengeId, otp: capturedOtp }),
    (err) => err.code === 'OTP_ALREADY_USED'
  );

  // Expired OTP rejected 410 & max 5 attempts rejected 429
  const expPhone = `+919911${String(Math.floor(100000 + Math.random() * 899999))}`;
  let expOtp = '';
  const expChallenge = await DriverOtpService.sendOtpChallenge(
    { phoneNumber: expPhone, ipAddress: '10.99.0.1' },
    { smsSender: async ({ otp }) => { expOtp = otp; } }
  );
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => DriverOtpService.verifyOtpAndIssueSession({ challengeId: expChallenge.challengeId, otp: '111111' })
    );
  }
  await assert.rejects(
    () => DriverOtpService.verifyOtpAndIssueSession({ challengeId: expChallenge.challengeId, otp: expOtp }),
    (err) => err.statusCode === 429 && err.code === 'OTP_MAX_ATTEMPTS'
  );

  const expPhone2 = `+919911${String(Math.floor(100000 + Math.random() * 899999))}`;
  let expOtp2 = '';
  const expChallenge2 = await DriverOtpService.sendOtpChallenge(
    { phoneNumber: expPhone2, ipAddress: '10.99.0.1' },
    { smsSender: async ({ otp }) => { expOtp2 = otp; } }
  );
  appDb.execute("UPDATE otp_challenges SET expires_at = datetime('now', '-2 minutes') WHERE id = ?", [expChallenge2.challengeId]);
  await assert.rejects(
    () => DriverOtpService.verifyOtpAndIssueSession({ challengeId: expChallenge2.challengeId, otp: expOtp2 }),
    (err) => err.statusCode === 410 && err.code === 'OTP_EXPIRED'
  );

  // 3. Flow B — Unregistered UPI ID -> PHONE_REQUIRED -> OTP links pending UPI ID cleanly
  const driverVpa = `ramesh.drv.${suffix.replace(/[^a-z0-9]/gi, '').slice(-8)}@okhdfcbank`.toLowerCase();
  const lookupUnreg = await DriverOtpService.initiateUpiLogin(driverVpa, { smsSender: captureSms });
  assert.equal(lookupUnreg.lookupStatus, 'PHONE_REQUIRED');
  assert.equal(lookupUnreg.normalizedUpiId, driverVpa);

  const phoneForUpi = `+919911${String(Math.floor(100000 + Math.random() * 899999))}`;
  let linkOtp = '';
  const linkCh = await DriverOtpService.sendOtpChallenge(
    { phoneNumber: phoneForUpi, flowType: 'UPI_LINK_PHONE', pendingUpiId: driverVpa, ipAddress: '10.99.0.1' },
    { smsSender: async ({ otp }) => { linkOtp = otp; } }
  );
  const linkSess = await DriverOtpService.verifyOtpAndIssueSession({ challengeId: linkCh.challengeId, otp: linkOtp });
  assert.equal(linkSess.pendingUpiId, driverVpa);
  assert.equal(linkSess.user.upiId, driverVpa);
  assert.equal(linkSess.user.upiVerificationStatus, 'UNVERIFIED');

  // Existing driver UPI lookup sends OTP to masked phone without leaking raw phone number
  let existingUpiOtp = '';
  const lookupExist = await DriverOtpService.initiateUpiLogin(driverVpa, {
    ipAddress: '10.99.0.1',
    smsSender: async ({ otp }) => { existingUpiOtp = otp; },
  });
  assert.equal(lookupExist.lookupStatus, 'OTP_SENT');
  assert.equal(lookupExist.maskedPhone, `+91 ••••••${phoneForUpi.slice(-4)}`);
  assert.equal(lookupExist.phone_number, undefined);
  assert.match(existingUpiOtp, /^\d{6}$/);

  const drvToken = linkSess.tokens.accessToken;
  const drvId = linkSess.user.id;

  // 4. Client cannot directly write upi_verified / upi_verification_status (HTTP 403 FORBIDDEN_VERIFICATION_FIELD)
  const spoof1 = await apiReq(baseUrl, '/api/auth/driver-payment-profile', {
    method: 'PUT',
    token: drvToken,
    body: { upiId: driverVpa, upi_verification_status: 'VERIFIED', upi_verified: true },
  });
  assert.equal(spoof1.status, 403);
  assert.equal(spoof1.data.code, 'FORBIDDEN_VERIFICATION_FIELD');

  const spoof2 = await apiReq(baseUrl, '/api/driver/upi/verify', {
    method: 'POST',
    token: drvToken,
    body: { upiId: driverVpa, upi_verified: true },
  });
  assert.equal(spoof2.status, 403);

  // Unconfigured live /api/driver/upi/validate & /verify return 503 SERVICE_NOT_CONFIGURED
  const unconfValidate = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: driverVpa },
  });
  assert.equal(unconfValidate.status, 503);
  assert.equal(unconfValidate.data.code, 'SERVICE_NOT_CONFIGURED');

  // 5. Real UpiVerificationService Stage 1 + Stage 2 + Signed Webhook + Re-Verification Guard
  const fakeProviderRef = `ref_rpd_${suffix}`;
  const mockProvider = {
    async validateVpa(upiId) {
      return { valid: true, upiId, registeredName: 'Driver Partner Bank Name', referenceId: fakeProviderRef };
    },
    async initiateVerification({ upiId, mode }) {
      return {
        status: 'PENDING_VERIFICATION',
        method: mode,
        referenceId: fakeProviderRef,
        registeredName: 'Driver Partner Bank Name',
        paymentUri: `upi://pay?pa=verify@icici&am=1.00&tr=${fakeProviderRef}`,
      };
    },
  };
  const verifier = new UpiVerificationService(mockProvider);

  const stage1 = await verifier.validateVpa({ driverId: drvId, rawUpiId: driverVpa });
  assert.equal(stage1.valid, true);
  assert.equal(stage1.registeredName, 'Driver Partner Bank Name');

  const stage2 = await verifier.initiateVerification({
    driverId: drvId,
    rawUpiId: driverVpa,
    mode: 'REVERSE_PENNY_DROP',
  });
  assert.equal(stage2.verificationStatus, 'PENDING_VERIFICATION');
  assert.equal(stage2.referenceId, fakeProviderRef);

  // Tampered webhook signature rejected 401
  const webhookPayload = JSON.stringify({
    referenceId: fakeProviderRef,
    status: 'VERIFIED',
    registeredName: 'Ramesh Kumar Bank',
  });
  const badHook = await apiReq(baseUrl, '/api/webhooks/upi-verification', {
    method: 'POST',
    headers: { 'x-upi-signature': '0'.repeat(64) },
    rawBody: webhookPayload,
  });
  assert.equal(badHook.status, 401);

  // Valid signed webhook transitions PENDING_VERIFICATION -> VERIFIED
  const goodSig = crypto.createHmac('sha256', env.UPI_WEBHOOK_SECRET).update(webhookPayload).digest('hex');
  const goodHook = await apiReq(baseUrl, '/api/webhooks/upi-verification', {
    method: 'POST',
    headers: { 'x-upi-signature': goodSig },
    rawBody: webhookPayload,
  });
  assert.equal(goodHook.status, 200);
  assert.equal(goodHook.data.upiVerificationStatus, 'VERIFIED');
  assert.ok(goodHook.data.user.upiVerifiedAt);
  assert.equal(goodHook.data.user.upiRegisteredName, 'Ramesh Kumar Bank');

  // Re-verification guard: changing upi_id resets both Stage 1 (vpa) and Stage 2 (bank) verification to UNVERIFIED
  const newUpi = `ramesh.new.${suffix.slice(-5)}@okicici`.toLowerCase();
  const changeRes = await apiReq(baseUrl, '/api/auth/driver-payment-profile', {
    method: 'PUT',
    token: drvToken,
    body: { upiId: newUpi },
  });
  assert.equal(changeRes.status, 200);
  assert.equal(changeRes.data.user.upiId, newUpi);
  assert.equal(changeRes.data.user.vpaVerificationStatus, 'UNVERIFIED');
  assert.equal(changeRes.data.user.vpaVerifiedAt, null);
  assert.equal(changeRes.data.user.upiVerificationStatus, 'UNVERIFIED');
  assert.equal(changeRes.data.user.upiVerifiedAt, null);

  // Direct API bypass guard: Stage 2 Bank Verification fails closed (409 VPA_NOT_VERIFIED) after VPA change
  const bypassRes = await apiReq(baseUrl, '/api/driver/upi/verify', {
    method: 'POST',
    token: drvToken,
    body: { upiId: newUpi, mode: 'REVERSE_PENNY_DROP' },
  });
  assert.equal(bypassRes.status, 409);
  assert.equal(bypassRes.data.code, 'VPA_NOT_VERIFIED');
});

test('Cashfree Secure ID V2 Matrix: Config, Sandbox Contract, Anti-Bypass, Locks, Errors & Rate Limit', async (t) => {
  const prevId = process.env.CASHFREE_CLIENT_ID;
  const prevSecret = process.env.CASHFREE_CLIENT_SECRET;
  const prevEnv = process.env.CASHFREE_ENV;
  const prevApiVer = process.env.CASHFREE_API_VERSION;

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const prevAdapter = upiVerificationService.adapter;

  t.after(async () => {
    upiVerificationService.adapter = prevAdapter;
    resetDriverUpiRateLimiter();
    if (prevId === undefined) delete process.env.CASHFREE_CLIENT_ID;
    else process.env.CASHFREE_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.CASHFREE_CLIENT_SECRET;
    else process.env.CASHFREE_CLIENT_SECRET = prevSecret;
    if (prevEnv === undefined) delete process.env.CASHFREE_ENV;
    else process.env.CASHFREE_ENV = prevEnv;
    if (prevApiVer === undefined) delete process.env.CASHFREE_API_VERSION;
    else process.env.CASHFREE_API_VERSION = prevApiVer;

    await new Promise((resolve) => server.close(resolve));
    appDb.execute("DELETE FROM otp_challenges WHERE phone_number LIKE '+919922%'");
    appDb.execute("DELETE FROM users WHERE email LIKE 'drv-cashfree-%' OR phone_number LIKE '+919922%'");
  });

  // Scenario 1: Unconfigured & placeholder credentials fail closed without leaking secrets
  delete process.env.CASHFREE_CLIENT_ID;
  delete process.env.CASHFREE_CLIENT_SECRET;
  const missingCfg = getCashfreeConfig();
  assert.equal(missingCfg.ok, false);
  assert.deepEqual(missingCfg.missing, ['CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET']);

  process.env.CASHFREE_CLIENT_ID = 'your_client_id';
  process.env.CASHFREE_CLIENT_SECRET = 'your_secret';
  assert.equal(getCashfreeConfig().ok, false);

  const logs = [];
  logCashfreeStartupStatus({
    log: (m) => logs.push(m),
    warn: (m) => logs.push(m),
  });
  assert.ok(logs.some((l) => l.includes('UNCONFIGURED') && l.includes('CASHFREE_CLIENT_ID')));

  // Scenario 2: Valid trimmed sandbox config resolves sandbox.cashfree.com cleanly
  process.env.CASHFREE_CLIENT_ID = '  cf_test_sandbox_id_1234  ';
  process.env.CASHFREE_CLIENT_SECRET = '  cf_test_sandbox_secret_9876  ';
  process.env.CASHFREE_ENV = 'sandbox';
  process.env.CASHFREE_API_VERSION = '2024-12-01';
  const validCfg = getCashfreeConfig();
  assert.equal(validCfg.ok, true);
  assert.equal(validCfg.config.env, 'sandbox');
  assert.equal(validCfg.config.baseUrl, 'https://sandbox.cashfree.com/verification');
  assert.equal(validCfg.config.apiVersion, '2024-12-01');
  assert.equal(validCfg.config.clientId, 'cf_test_sandbox_id_1234');

  // Create driver & customer accounts via AuthService / DriverOtpService
  const drvPhone = `+919922${String(Math.floor(100000 + Math.random() * 899999))}`;
  let otp = '';
  const ch = await DriverOtpService.sendOtpChallenge(
    { phoneNumber: drvPhone, ipAddress: '10.99.0.2' },
    { smsSender: async ({ otp: code }) => { otp = code; } }
  );
  const drvSession = await DriverOtpService.verifyOtpAndIssueSession({ challengeId: ch.challengeId, otp });
  const drvToken = drvSession.tokens.accessToken;
  const drvId = drvSession.user.id;

  const custEmail = `drv-cashfree-cust-${suffix}@example.com`;
  const custReg = await AuthService.registerUser({
    name: 'Customer Viewer',
    email: custEmail,
    phone: '9922001122',
    password: 'StrongPassword!123',
    role: 'customer',
  });
  const custSession = await AuthService.loginUser(custEmail, 'StrongPassword!123');
  const custToken = custSession.tokens.accessToken;
  assert.ok(custReg.id);

  // Scenario 9: Unauthenticated -> 401; Customer -> 403
  const unauthRes = await apiReq(baseUrl, '/api/driver/upi/status');
  assert.equal(unauthRes.status, 401);
  const custRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: custToken,
    body: { upiId: 'success@upi' },
  });
  assert.equal(custRes.status, 403);

  // Mock Cashfree HTTP transport layer only (adapter executes real header/payload/status parsing)
  let fetchCalls = 0;
  let capturedHeaders = null;
  let capturedBody = null;
  let mockMode = 'VALID';

  const mockFetch = async (url, init) => {
    fetchCalls += 1;
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);

    if (mockMode === 'TIMEOUT') {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    }
    if (mockMode === 'UNAVAILABLE_5XX') {
      return new Response(JSON.stringify({ message: 'Upstream maintenance' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (mockMode === 'AUTH_401') {
      return new Response(JSON.stringify({ code: 'authentication_failed', message: 'Invalid IP or secret' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (mockMode === 'INVALID_VPA') {
      return new Response(JSON.stringify({ status: 'INVALID', account_exists: 'NO', message: 'VPA does not exist' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/upi')) {
      return new Response(
        JSON.stringify({
          status: 'VALID',
          account_exists: 'YES',
          name_at_bank: 'Ramesh Sandbox Bank',
          reference_id: `cf_ref_${suffix}`,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    // Stage 2 /reverse-penny-drop
    return new Response(
      JSON.stringify({
        status: 'PENDING',
        reference_id: `cf_rpd_${suffix}`,
        upi_link: `upi://pay?pa=cashfree@icici&am=1.00&tr=${suffix}`,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  upiVerificationService.adapter = new CashfreeUpiVerificationAdapter(mockFetch);

  // Scenario 3: Invalid UPI syntax returns 400 with zero Cashfree API calls
  for (const badVpa of ['not-a-vpa', 'a@', 'foo bar@upi']) {
    const badRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
      method: 'POST',
      token: drvToken,
      body: { upiId: badVpa },
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.data.code, 'INVALID_VPA');
  }
  assert.equal(fetchCalls, 0);

  // Direct API bypass before Stage 1 succeeds -> 409 VPA_NOT_VERIFIED
  const earlyVerify = await apiReq(baseUrl, '/api/driver/upi/verify', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'success@upi' },
  });
  assert.equal(earlyVerify.status, 409);
  assert.equal(earlyVerify.data.code, 'VPA_NOT_VERIFIED');
  assert.equal(fetchCalls, 0);

  // Scenario 5: Invalid VPA (even on HTTP 200 from Cashfree!) is marked FAILED and Stage 2 remains locked
  mockMode = 'INVALID_VPA';
  resetDriverUpiRateLimiter();
  const invRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'failure@upi' },
  });
  assert.equal(invRes.status, 422);
  assert.equal(invRes.data.code, 'VPA_NOT_FOUND');

  // Cashfree 401 maps to safe 503 PROVIDER_AUTH_FAILED with no secret leakage
  mockMode = 'AUTH_401';
  const authErrRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'failure@upi' },
  });
  assert.equal(authErrRes.status, 503);
  assert.equal(authErrRes.data.code, 'PROVIDER_AUTH_FAILED');
  assert.equal(JSON.stringify(authErrRes.data).includes('cf_test_sandbox'), false);

  // Scenario 6 & 7: 5xx -> 503 retryable: true; Timeout -> 504 retryable: true & lock released
  mockMode = 'UNAVAILABLE_5XX';
  const res5xx = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'failure@upi' },
  });
  assert.equal(res5xx.status, 503);
  assert.equal(res5xx.data.retryable, true);

  mockMode = 'TIMEOUT';
  const timeoutRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'failure@upi' },
  });
  assert.equal(timeoutRes.status, 504);
  assert.equal(timeoutRes.data.code, 'PROVIDER_TIMEOUT');
  assert.equal(timeoutRes.data.retryable, true);

  // Scenario 4 & 10: Concurrent duplicate Check VPA coalesced via in-flight lock + headers verified
  mockMode = 'VALID';
  resetDriverUpiRateLimiter();
  const callsBefore = fetchCalls;
  const [dupA, dupB] = await Promise.all([
    apiReq(baseUrl, '/api/driver/upi/validate', {
      method: 'POST',
      token: drvToken,
      body: { upiId: 'success@upi' },
    }),
    apiReq(baseUrl, '/api/driver/upi/validate', {
      method: 'POST',
      token: drvToken,
      body: { upiId: 'success@upi' },
    }),
  ]);
  assert.equal(dupA.status, 200);
  assert.equal(dupB.status, 200);
  assert.equal(fetchCalls - callsBefore, 1, 'Concurrent duplicate requests must coalesce to 1 Cashfree call');
  assert.equal(capturedHeaders['x-api-version'], '2024-12-01');
  assert.equal(capturedHeaders['x-client-id'], 'cf_test_sandbox_id_1234');
  assert.equal(capturedBody.merchant_user_id, String(drvId));
  assert.equal(capturedBody.user_consent.obtained, true);
  assert.equal(dupA.data.vpaVerificationStatus, 'VERIFIED');
  assert.equal(dupA.data.registeredName, 'Ramesh Sandbox Bank');

  // Short-window verified dedup returns DB state with 0 extra Cashfree calls
  const dedupRes = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'success@upi' },
  });
  assert.equal(dedupRes.status, 200);
  assert.equal(dedupRes.data.deduplicated, true);
  assert.equal(fetchCalls - callsBefore, 1);

  // Stage 2 unlocks cleanly after Stage 1 verified
  const stage2Res = await apiReq(baseUrl, '/api/driver/upi/verify', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'success@upi', mode: 'REVERSE_PENNY_DROP' },
  });
  assert.equal(stage2Res.status, 200);
  assert.equal(stage2Res.data.data.verificationStatus, 'PENDING_VERIFICATION');

  // Scenario 8: Submitting a new VPA immediately invalidates Stage 1 & Stage 2 verification
  mockMode = 'INVALID_VPA';
  const editRes = await apiReq(baseUrl, '/api/auth/driver-payment-profile', {
    method: 'PUT',
    token: drvToken,
    body: { upiId: 'newdriver@oksbi' },
  });
  assert.equal(editRes.status, 200);
  assert.equal(editRes.data.user.vpaVerificationStatus, 'UNVERIFIED');
  assert.equal(editRes.data.user.upiVerificationStatus, 'UNVERIFIED');

  // Scenario 10 continued: Rate limiter enforces 5 calls / 15m -> 429 RATE_LIMIT_EXCEEDED
  // (We made 2 concurrent validate + 1 dedup + 1 verify = 4 hits so far; 5th succeeds, 6th hits 429)
  const hit5 = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'newdriver@oksbi' },
  });
  assert.equal(hit5.status, 422);
  const hit6 = await apiReq(baseUrl, '/api/driver/upi/validate', {
    method: 'POST',
    token: drvToken,
    body: { upiId: 'newdriver@oksbi' },
  });
  assert.equal(hit6.status, 429);
  assert.equal(hit6.data.code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(hit6.data.retryable, true);
});
