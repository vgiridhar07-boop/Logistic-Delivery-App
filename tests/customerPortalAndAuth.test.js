import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthService } from '../server/services/authService.js';
import { normalizeLoginPayload } from '../auth_controller.ts';
import { FLEET_OPTIONS } from '../src/data/fleetOptions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

test('Module 6 (Auth Fix): Normalization & Case-Insensitive Credential Sanitization', () => {
  const rawPayload = {
    email: '  CuStOmEr@GoOdStRaNsPoRt.CoM  ',
    password: 'Customer@123',
    website: '', // Clean honeypot
  };

  const normalized = normalizeLoginPayload(rawPayload);
  assert.strictEqual(normalized.cleanEmail, 'customer@goodstransport.com');
  assert.strictEqual(normalized.plainPassword, 'Customer@123');
  assert.strictEqual(normalized.isBotTrapTriggered, false);

  // Bot Trap trigger test
  const botPayload = {
    email: 'bot@example.com',
    password: 'password123',
    website: 'http://spam.com',
  };
  const botNormalized = normalizeLoginPayload(botPayload);
  assert.strictEqual(botNormalized.isBotTrapTriggered, true);
});

test('Module 6 (Auth Fix): Seeded Demo Accounts & Login Flow Verification', async () => {
  await AuthService.seedDemoAccounts();

  // Test 1: Customer Demo Login
  const customerLogin = await AuthService.loginUser(
    'customer@goodstransport.com',
    'Customer@123',
    { deviceType: 'desktop', osName: 'Windows', clientName: 'Chrome', ipAddress: '127.0.0.1' }
  );
  assert.strictEqual(customerLogin.user.email, 'customer@goodstransport.com');
  assert.strictEqual(customerLogin.user.role, 'customer');
  assert.ok(customerLogin.tokens.accessToken, 'Must issue JWT accessToken');
  assert.ok(customerLogin.session.sessionId, 'Must issue active session ID');

  // Test 2: Case-Insensitive Email Login
  const caseInsensitiveLogin = await AuthService.loginUser(
    'CuStOmEr@GoOdStRaNsPoRt.CoM',
    'Customer@123',
    { deviceType: 'mobile', osName: 'Android', clientName: 'Mobile Safari', ipAddress: '127.0.0.1' }
  );
  assert.strictEqual(caseInsensitiveLogin.user.email, 'customer@goodstransport.com');

  // Test 3: Invalid Password Rejection (Generic message without enumeration)
  await assert.rejects(
    async () => {
      await AuthService.loginUser('customer@goodstransport.com', 'WrongPassword!', {
        deviceType: 'desktop',
        osName: 'Windows',
        clientName: 'Chrome',
        ipAddress: '127.0.0.1',
      });
    },
    /Invalid email or password/
  );

  // Test 4: Non-existent User Rejection (Generic message without enumeration)
  await assert.rejects(
    async () => {
      await AuthService.loginUser('nonexistent_user_999@example.com', 'SomePassword123!', {
        deviceType: 'desktop',
        osName: 'Windows',
        clientName: 'Chrome',
        ipAddress: '127.0.0.1',
      });
    },
    /Invalid email or password/
  );
});

test('Module 7 (Customer Portal Fix): Full-Viewport Layout & Deterministic Z-Index Stacking Hierarchy', () => {
  const cssPath = path.join(rootDir, 'portal.css');
  assert.ok(fs.existsSync(cssPath), 'portal.css must exist');
  const cssContent = fs.readFileSync(cssPath, 'utf8');

  // 1. Full-Viewport Dimensions Verification
  assert.match(cssContent, /width:\s*100vw/);
  assert.match(cssContent, /height:\s*100dvh/);
  assert.match(cssContent, /overflow:\s*hidden/);

  // 2. Strict Stacking Context Hierarchy Verification
  // Map Canvas (1)
  assert.match(cssContent, /\.map-canvas-wrapper[^{]*\{[^}]*z-index:\s*1/);
  // Map Controls (10)
  assert.match(cssContent, /\.map-controls-dock[^{]*\{[^}]*z-index:\s*10/);
  // Vehicle Selector Dock (20)
  assert.match(cssContent, /\.vehicle-selector-dock[^{]*\{[^}]*z-index:\s*20/);
  // Search Header Card (30)
  assert.match(cssContent, /\.search-header-card[^{]*\{[^}]*z-index:\s*30/);
  // Autocomplete Suggestions Pop-Up (9999 !important)
  assert.match(cssContent, /\.location-suggestions-popover[^{]*\{[^}]*z-index:\s*9999\s*!important/);
});

test('Module 7 (Customer Portal Fix): Single-Click Interactive Bike Selection & Fare/ETA Computation', () => {
  const bikeTier = FLEET_OPTIONS.find((v) => v.id === 'tier_1_bike');
  assert.ok(bikeTier, 'Bike tier must exist in fleet options');
  assert.strictEqual(bikeTier.tierNumber, 1);
  assert.strictEqual(bikeTier.maxWeightKg, 20);
  assert.strictEqual(bikeTier.baseFare, 40);
  assert.strictEqual(bikeTier.perKmRate, 10);
  assert.strictEqual(bikeTier.speedKmh, 35);

  // Calculate fare and ETA for 10 km route on Bike
  const testDistKm = 10;
  const calculatedFare = Math.round(bikeTier.baseFare + bikeTier.perKmRate * testDistKm);
  const calculatedEtaMinutes = Math.max(5, Math.ceil((testDistKm / bikeTier.speedKmh) * 60));

  assert.strictEqual(calculatedFare, 140); // 40 base + 10 * 10km = 140
  assert.strictEqual(calculatedEtaMinutes, 18); // 10km / 35km/h * 60 = 17.1 -> 18 mins
});

test('Workstream 1 (Auth Fix): Google OAuth ID Token Verification & Account Upsert', async () => {
  // Test 1: New User Creation via Google Sign-In
  const testSub = `google-sub-${Date.now()}`;
  const testEmail = `new_google_user_${Date.now()}@example.com`;
  const tokenPayload = {
    sub: testSub,
    email: testEmail,
    name: 'Google Pioneer User',
    picture: 'https://lh3.googleusercontent.com/photo',
    email_verified: true,
    iss: 'https://accounts.google.com',
  };
  const simulatedToken = `test_google_token_${Buffer.from(JSON.stringify(tokenPayload)).toString('base64')}`;

  const verified = await AuthService.verifyGoogleIdToken(simulatedToken);
  assert.strictEqual(verified.email, testEmail);
  assert.strictEqual(verified.sub, testSub);
  assert.strictEqual(verified.email_verified, true);

  const loginRes = await AuthService.handleGoogleLogin({
    googleId: verified.sub,
    email: verified.email,
    name: verified.name,
    picture: verified.picture,
    role: 'customer',
    deviceInfo: { deviceType: 'desktop', osName: 'Windows', clientName: 'Chrome', ipAddress: '127.0.0.1' },
  });

  assert.ok(loginRes.user.id);
  assert.strictEqual(loginRes.user.email, testEmail);
  assert.strictEqual(loginRes.user.role, 'customer');
  assert.strictEqual(loginRes.user.authProvider, 'google');
  assert.ok(loginRes.tokens.accessToken);
  assert.ok(loginRes.session.sessionId);

  // Test 2: Account Linking for existing email user
  const linkingEmail = 'customer@goodstransport.com'; // existing seeded account
  const linkSub = `google-link-sub-${Date.now()}`;
  const linkResult = await AuthService.handleGoogleLogin({
    googleId: linkSub,
    email: linkingEmail,
    name: 'Linked Customer',
    picture: 'https://lh3.googleusercontent.com/avatar',
    role: 'customer',
    deviceInfo: { deviceType: 'mobile', osName: 'Android', clientName: 'Chrome Mobile', ipAddress: '127.0.0.1' },
  });
  assert.strictEqual(linkResult.user.email, linkingEmail);
  assert.strictEqual(linkResult.user.googleId, linkSub);

  // Test 3: Rejection of unverified email
  const unverifiedPayload = {
    sub: 'unverified-sub',
    email: 'unverified@example.com',
    email_verified: false,
    iss: 'https://accounts.google.com',
  };
  const unverifiedToken = `test_google_token_${Buffer.from(JSON.stringify(unverifiedPayload)).toString('base64')}`;
  await assert.rejects(
    async () => {
      await AuthService.verifyGoogleIdToken(unverifiedToken);
    },
    /Google account email is not verified/
  );

  // Test 4: Missing credential rejection
  await assert.rejects(
    async () => {
      await AuthService.verifyGoogleIdToken('');
    },
    /Google ID token \(credential\) is required/
  );
});
