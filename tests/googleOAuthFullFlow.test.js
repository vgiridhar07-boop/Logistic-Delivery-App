import test from 'node:test';
import assert from 'node:assert';
import jwt from 'jsonwebtoken';

// Prevent server/index.js from binding fixed port 3001 during in-process ephemeral port tests
process.env.SKIP_SERVER_LISTEN = 'true';

const { default: app } = await import('../server/index.js');
const { AuthService } = await import('../server/services/authService.js');
const { appDb } = await import('../server/db/database.js');
const { env } = await import('../server/config/env.js');

function extractCookieJar(headers, jar = {}) {
  const setCookies = headers.getSetCookie ? headers.getSetCookie() : [];
  for (const raw of setCookies) {
    const [pair, ...attrs] = raw.split(';');
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    const maxAgeAttr = attrs.find((a) => a.trim().toLowerCase().startsWith('max-age='));
    const expiresPast = attrs.some((a) => a.trim().toLowerCase().includes('1970'));
    if (val === '' || expiresPast || (maxAgeAttr && Number(maxAgeAttr.split('=')[1]) === 0)) {
      delete jar[name];
    } else {
      jar[name] = { value: val, raw };
    }
  }
  return jar;
}

function cookieHeaderFromJar(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${encodeURIComponent(v.value)}`)
    .join('; ');
}

test('Google OAuth Config & Authorization Start: Exposes safe config, sets HttpOnly state/PKCE cookie, redirects to Google', async () => {
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Check /api/auth/google/config exposes public metadata and ZERO secrets
    const cfgRes = await fetch(`${baseUrl}/api/auth/google/config`);
    assert.strictEqual(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.strictEqual(cfgJson.configured, true);
    assert.ok(cfgJson.clientId.endsWith('.apps.googleusercontent.com'));
    assert.strictEqual(cfgJson.redirectUri, 'http://localhost:3001');
    const serializedCfg = JSON.stringify(cfgJson);
    assert.doesNotMatch(serializedCfg, /GOCSPX/);

    // 2. Hit /api/auth/google/start (no auto-follow redirect)
    const startRes = await fetch(`${baseUrl}/api/auth/google/start?role=customer`, {
      redirect: 'manual',
    });
    assert.strictEqual(startRes.status, 302);
    const location = startRes.headers.get('location');
    assert.ok(location && location.startsWith('https://accounts.google.com/o/oauth2/auth'));

    const parsedAuthUrl = new URL(location);
    assert.strictEqual(parsedAuthUrl.searchParams.get('client_id'), cfgJson.clientId);
    assert.strictEqual(parsedAuthUrl.searchParams.get('redirect_uri'), 'http://localhost:3001');
    assert.strictEqual(parsedAuthUrl.searchParams.get('response_type'), 'code');
    assert.strictEqual(parsedAuthUrl.searchParams.get('scope'), 'openid email profile');
    assert.strictEqual(parsedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(parsedAuthUrl.searchParams.get('state')?.length >= 32);

    const jar = extractCookieJar(startRes.headers);
    assert.ok(jar.gt_oauth_tx, 'Must set gt_oauth_tx signed state/PKCE cookie');
    assert.match(jar.gt_oauth_tx.raw, /HttpOnly/i);
  } finally {
    server.close();
  }
});

test('Google OAuth Callback Errors: Rejects CSRF state mismatch, access_denied, redirect_uri_mismatch, invalid_client, invalid_grant', async () => {
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. State mismatch without cookie -> redirects cleanly with oauth_state_missing
    const missingCookieRes = await fetch(`${baseUrl}/?code=abc&state=forged_state`, { redirect: 'manual' });
    assert.strictEqual(missingCookieRes.status, 302);
    const missLoc = new URL(missingCookieRes.headers.get('location'));
    assert.strictEqual(missLoc.searchParams.get('auth_error'), 'oauth_state_missing');

    // 2. Start valid flow, then send tampered state -> oauth_state_invalid
    const startRes = await fetch(`${baseUrl}/api/auth/google/start`, { redirect: 'manual' });
    const jar = extractCookieJar(startRes.headers);
    const badStateRes = await fetch(`${baseUrl}/?code=abc&state=tampered_state_value`, {
      redirect: 'manual',
      headers: { Cookie: cookieHeaderFromJar(jar) },
    });
    assert.strictEqual(badStateRes.status, 302);
    const badStateLoc = new URL(badStateRes.headers.get('location'));
    assert.strictEqual(badStateLoc.searchParams.get('auth_error'), 'oauth_state_invalid');

    // 3. Google access_denied callback -> auth_error=access_denied
    const deniedRes = await fetch(`${baseUrl}/?error=access_denied&state=any`, { redirect: 'manual' });
    assert.strictEqual(deniedRes.status, 302);
    assert.strictEqual(new URL(deniedRes.headers.get('location')).searchParams.get('auth_error'), 'access_denied');

    // 4. Token endpoint error diagnostics (redirect_uri_mismatch, invalid_client, invalid_grant, network error)
    for (const [upstreamErr, expectedCode] of [
      ['redirect_uri_mismatch', 'redirect_uri_mismatch'],
      ['invalid_client', 'invalid_client'],
      ['invalid_grant', 'invalid_grant'],
    ]) {
      await assert.rejects(
        () =>
          AuthService.exchangeGoogleAuthorizationCode({
            code: 'bad_code',
            codeVerifier: 'verifier',
            fetchImpl: async () => ({
              ok: false,
              status: 400,
              json: async () => ({ error: upstreamErr, error_description: 'Simulated Google rejection' }),
            }),
          }),
        { code: expectedCode }
      );
    }

    await assert.rejects(
      () =>
        AuthService.exchangeGoogleAuthorizationCode({
          code: 'conn_fail',
          codeVerifier: 'verifier',
          fetchImpl: async () => {
            throw new Error('ECONNRESET');
          },
        }),
      { code: 'google_connection_failed' }
    );
  } finally {
    server.close();
  }
});

test('Google OAuth Full Lifecycle: New registration, existing user dedupe, multi-account, HttpOnly cookie refresh, protected routes, CSRF & logout', async () => {
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const originalExchange = AuthService.exchangeGoogleAuthorizationCode;
  const uniqueSuffix = Date.now();
  const user1Email = `oauth_alice_${uniqueSuffix}@example.com`;
  const user1Sub = `sub_alice_${uniqueSuffix}`;
  const user2Email = `oauth_bob_${uniqueSuffix}@example.com`;
  const user2Sub = `sub_bob_${uniqueSuffix}`;

  try {
    // 1. Mock code exchange dynamically while exercising real HTTP OAuth start + root callback (`http://localhost:3001` handler)
    let currentMockProfile = {
      sub: user1Sub,
      email: user1Email,
      name: 'Alice Logistics',
      picture: 'https://lh3.googleusercontent.com/alice',
      email_verified: true,
    };

    AuthService.exchangeGoogleAuthorizationCode = async ({ code, codeVerifier, expectedNonce }) => {
      assert.strictEqual(code, 'valid_google_auth_code_123');
      assert.ok(codeVerifier && codeVerifier.length > 20, 'PKCE codeVerifier passed cleanly');
      assert.ok(expectedNonce && expectedNonce.length >= 24, 'Nonce passed cleanly');
      return currentMockProfile;
    };

    // Start OAuth as User 1 -> capture gt_oauth_tx cookie & state
    const start1 = await fetch(`${baseUrl}/api/auth/google/start?role=customer`, { redirect: 'manual' });
    const state1 = new URL(start1.headers.get('location')).searchParams.get('state');
    const jar1 = extractCookieJar(start1.headers);

    // Callback arrives at root `GET /?code=...&state=...` matching `redirect_uri: http://localhost:3001`!
    const cb1 = await fetch(
      `${baseUrl}/?code=valid_google_auth_code_123&state=${encodeURIComponent(state1)}`,
      {
        redirect: 'manual',
        headers: { Cookie: cookieHeaderFromJar(jar1) },
      }
    );
    assert.strictEqual(cb1.status, 302);
    assert.ok(cb1.headers.get('location').startsWith('http://localhost:5173'));

    extractCookieJar(cb1.headers, jar1);
    assert.ok(jar1.gt_session?.value, 'HttpOnly gt_session cookie issued');
    assert.match(jar1.gt_session.raw, /HttpOnly/i);
    assert.ok(jar1.gt_refresh?.value, 'HttpOnly gt_refresh cookie issued');
    assert.match(jar1.gt_refresh.raw, /HttpOnly/i);
    assert.ok(jar1.gt_csrf?.value, 'CSRF token cookie issued');
    assert.strictEqual(jar1.gt_oauth_tx, undefined, 'One-time OAuth tx cookie cleared');

    // Verify DB user created with verified Google metadata
    const dbUser1 = appDb.queryOne('SELECT * FROM users WHERE email = ?', [user1Email]);
    assert.ok(dbUser1);
    assert.strictEqual(dbUser1.google_id, user1Sub);
    assert.strictEqual(dbUser1.email_verified, 1);

    // 2. Simulate page refresh: GET /api/auth/me with HttpOnly cookie restores user
    const me1 = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieHeaderFromJar(jar1) },
    });
    assert.strictEqual(me1.status, 200);
    const me1Json = await me1.json();
    assert.strictEqual(me1Json.user.email, user1Email);

    // 3. Protected routes enforce authentication + CSRF protection on cookie mutations
    const unauthOrders = await fetch(`${baseUrl}/api/orders`);
    assert.strictEqual(unauthOrders.status, 401);

    const noCsrfOrder = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeaderFromJar(jar1) },
      body: JSON.stringify({
        pickup_address: 'Origin A',
        drop_address: 'Drop B',
        vehicle_type: 'tier_1_bike',
      }),
    });
    assert.strictEqual(noCsrfOrder.status, 403);

    const csrfOrder = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeaderFromJar(jar1),
        'X-CSRF-Token': jar1.gt_csrf.value,
      },
      body: JSON.stringify({
        pickup_address: 'Origin A',
        pickup_lat: 12.9716,
        pickup_lng: 77.5946,
        drop_address: 'Drop B',
        drop_lat: 12.9352,
        drop_lng: 77.6245,
        weight_kg: 5,
        vehicle_type: 'tier_1_bike',
        distance_km: 6,
      }),
    });
    assert.strictEqual(csrfOrder.status, 201);

    // 4. Existing Google Account Login -> authenticates cleanly with ZERO duplicate user rows
    const startAgain = await fetch(`${baseUrl}/api/auth/google/start`, { redirect: 'manual' });
    const stateAgain = new URL(startAgain.headers.get('location')).searchParams.get('state');
    const jarAgain = extractCookieJar(startAgain.headers);
    const cbAgain = await fetch(
      `${baseUrl}/?code=valid_google_auth_code_123&state=${encodeURIComponent(stateAgain)}`,
      { redirect: 'manual', headers: { Cookie: cookieHeaderFromJar(jarAgain) } }
    );
    assert.strictEqual(cbAgain.status, 302);
    const userCountAfterRepeat = appDb.query('SELECT id FROM users WHERE email = ?', [user1Email]).length;
    assert.strictEqual(userCountAfterRepeat, 1, 'Must prevent duplicate user rows for same verified email');

    // 5. Multiple user accounts: Second Google account creates separate DB user + isolated session
    currentMockProfile = {
      sub: user2Sub,
      email: user2Email,
      name: 'Bob Courier',
      picture: 'https://lh3.googleusercontent.com/bob',
      email_verified: true,
    };
    const start2 = await fetch(`${baseUrl}/api/auth/google/start?role=driver`, { redirect: 'manual' });
    const state2 = new URL(start2.headers.get('location')).searchParams.get('state');
    const jar2 = extractCookieJar(start2.headers);
    const cb2 = await fetch(
      `${baseUrl}/?code=valid_google_auth_code_123&state=${encodeURIComponent(state2)}`,
      { redirect: 'manual', headers: { Cookie: cookieHeaderFromJar(jar2) } }
    );
    assert.strictEqual(cb2.status, 302);
    extractCookieJar(cb2.headers, jar2);
    const me2 = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookieHeaderFromJar(jar2) } })).json();
    assert.strictEqual(me2.user.email, user2Email);
    assert.strictEqual(me2.user.role, 'driver');

    // 6. Session Expiration & Automatic Refresh Rotation using HttpOnly gt_refresh cookie
    const oldRefresh = jar1.gt_refresh.value;
    const expiredAccessJwt = jwt.sign(
      { userId: dbUser1.id, sessionId: me1Json.sessionId, role: 'customer', email: user1Email },
      env.JWT_SECRET,
      { expiresIn: -10 } // Already expired
    );
    jar1.gt_session.value = expiredAccessJwt;

    const expiredMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieHeaderFromJar(jar1) },
    });
    assert.strictEqual(expiredMe.status, 401);
    assert.strictEqual((await expiredMe.json()).code, 'TOKEN_EXPIRED');

    // Refresh rotates gt_refresh and issues fresh active gt_session
    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookieHeaderFromJar(jar1), 'X-CSRF-Token': jar1.gt_csrf.value },
    });
    assert.strictEqual(refreshRes.status, 200);
    extractCookieJar(refreshRes.headers, jar1);
    assert.notStrictEqual(jar1.gt_refresh.value, oldRefresh, 'Refresh token must rotate');

    const refreshedMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookieHeaderFromJar(jar1) },
    });
    assert.strictEqual(refreshedMe.status, 200);

    // 7. Secure Logout revokes session in DB, clears cookies, and blocks further access
    const savedSessionBeforeLogout = jar1.gt_session.value;
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeaderFromJar(jar1), 'X-CSRF-Token': jar1.gt_csrf.value },
    });
    assert.strictEqual(logoutRes.status, 200);
    extractCookieJar(logoutRes.headers, jar1);
    assert.strictEqual(jar1.gt_session, undefined, 'Logout must clear gt_session cookie');
    assert.strictEqual(jar1.gt_refresh, undefined, 'Logout must clear gt_refresh cookie');

    // Replay of old session cookie after logout must be rejected (401 SESSION_REVOKED)
    const replayAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `gt_session=${encodeURIComponent(savedSessionBeforeLogout)}` },
    });
    assert.strictEqual(replayAfterLogout.status, 401);

    // 8. CORS blocks unauthorized third-party origin
    const badCors = await fetch(`${baseUrl}/api/auth/google/config`, {
      headers: { Origin: 'https://evil-phishing.example.com' },
    });
    assert.strictEqual(badCors.status, 403);

    // 9. Zero secrets in dist/ bundle and zero localStorage token storage in auth client
    const fs = await import('node:fs');
    const path = await import('node:path');
    const apiClientSrc = fs.readFileSync(path.resolve('src/services/apiClient.js'), 'utf8');
    const authCtxSrc = fs.readFileSync(path.resolve('src/context/AuthContext.jsx'), 'utf8');
    const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(stripComments(apiClientSrc), /localStorage/);
    assert.doesNotMatch(stripComments(authCtxSrc), /localStorage/);
    const distAssets = fs.readdirSync(path.resolve('dist/assets')).filter((f) => f.endsWith('.js'));
    for (const file of distAssets) {
      const bundle = fs.readFileSync(path.resolve('dist/assets', file), 'utf8');
      assert.doesNotMatch(bundle, /GOCSPX/);
      if (env.GOOGLE_CLIENT_SECRET) {
        assert.strictEqual(bundle.includes(env.GOOGLE_CLIENT_SECRET), false, 'GOOGLE_CLIENT_SECRET must never enter frontend bundle');
      }
    }
  } finally {
    AuthService.exchangeGoogleAuthorizationCode = originalExchange;
    server.close();
  }
});
