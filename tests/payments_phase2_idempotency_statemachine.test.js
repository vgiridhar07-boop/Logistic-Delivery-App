import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import express from 'express';
import { PaymentDatabase, PLATFORM_MERCHANT_ID } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL, hashApiKey } from '../server/payments_dist/db/migrate.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import { PaymentStateMachine } from '../server/payments_dist/orchestrator/stateMachine.js';
import { TimeoutReconciliationWorker } from '../server/payments_dist/orchestrator/timeoutWorker.js';
import { SandboxAcquirerAdapter } from '../server/payments_dist/acquirers/sandboxFaultAdapter.js';
import { SlidingWindowMerchantLimiter } from '../server/payments_dist/idempotency/rateLimiter.js';

function createHarness(limiterMax = 500) {
  const tmpFile = path.join(os.tmpdir(), `pay_p2_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);

  const adapter = new SandboxAcquirerAdapter('sandbox_primary');
  const orchestrator = new PaymentOrchestrator({ db, defaultAdapter: adapter });
  const rateLimiter = new SlidingWindowMerchantLimiter({
    maxRequests: limiterMax,
    windowMs: 60_000,
    keyPrefix: `rl_p2_${Math.random()}`,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPaymentV1Router({ db, orchestrator, rateLimiter }));

  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  return {
    db,
    adapter,
    orchestrator,
    baseUrl,
    cleanup: () => {
      server.close();
      db.close();
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(tmpFile + suffix)) fs.unlinkSync(tmpFile + suffix);
      }
    },
  };
}

test('Phase 2 (Auth & Rate Limit): Scoped API keys via timingSafeEqual and 429 + Retry-After headers', async () => {
  const h = createHarness(3); // allow max 3 authenticated requests per minute per merchant
  try {
    // 1. Missing credentials -> 401
    const unauth = await fetch(`${h.baseUrl}/payment-intents`, { method: 'GET' });
    assert.strictEqual(unauth.status, 401);

    // 2. Read-only key cannot access POST /payment-intents -> 403 INSUFFICIENT_SCOPES (req #1 of 3)
    const roSecret = 'gk_test_readonly_secret_abcdef0123456789';
    h.db.execute(
      `INSERT INTO api_keys (id, merchant_id, key_prefix, key_hash, scopes, environment)
       VALUES (?, ?, 'gk_test_readonly_secret', ?, ?, 'sandbox')`,
      [crypto.randomUUID(), PLATFORM_MERCHANT_ID, hashApiKey(roSecret), JSON.stringify(['payments:read'])]
    );

    const forbidden = await fetch(`${h.baseUrl}/payment-intents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': roSecret,
        'Idempotency-Key': 'idem-scope-1',
      },
      body: JSON.stringify({ amountMinor: '5000', currency: 'INR' }),
    });
    assert.strictEqual(forbidden.status, 403);
    const forbiddenJson = await forbidden.json();
    assert.strictEqual(forbiddenJson.code, 'INSUFFICIENT_SCOPES');

    // 3. Sliding-window rate limit -> req #2 & #3 allowed, req #4 hits 429 + Retry-After
    const headers = { 'X-API-Key': SANDBOX_API_KEY_FULL };
    const r2 = await fetch(`${h.baseUrl}/payment-intents`, { headers });
    const r3 = await fetch(`${h.baseUrl}/payment-intents`, { headers });
    const r4 = await fetch(`${h.baseUrl}/payment-intents`, { headers });
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r3.status, 200);
    assert.strictEqual(r4.status, 429);
    assert.ok(Number(r4.headers.get('Retry-After')) >= 1);
  } finally {
    h.cleanup();
  }
});

test('Phase 2 (Concurrency & Idempotency): 20 simultaneous identical confirm requests create EXACTLY 1 charge_attempt', async () => {
  const h = createHarness(500);
  try {
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-API-Key': SANDBOX_API_KEY_FULL,
    };

    // 1. Tokenize card via CDE vault
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const tokJson = await tokRes.json();
    assert.strictEqual(tokRes.status, 201);
    const vaultToken = tokJson.data.vaultToken;

    // 2. Create PaymentIntent
    const createRes = await fetch(`${h.baseUrl}/payment-intents`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'idem-create-20' },
      body: JSON.stringify({ amountMinor: 25000, currency: 'INR', captureMethod: 'automatic' }),
    });
    assert.strictEqual(createRes.status, 201);
    const createJson = await createRes.json();
    const intentId = createJson.data.id;

    // 3. Fire 20 simultaneous confirm requests with identical Idempotency-Key
    const confirmKey = 'idem-confirm-storm-001';
    const confirmBody = JSON.stringify({ paymentToken: vaultToken });
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        fetch(`${h.baseUrl}/payment-intents/${intentId}/confirm`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': confirmKey },
          body: confirmBody,
        })
      )
    );

    const statuses = responses.map((r) => r.status);
    const okCount = statuses.filter((s) => s === 200).length;
    const conflictCount = statuses.filter((s) => s === 409).length;

    assert.strictEqual(okCount, 1, `Expected exactly 1 winning confirm response, got ${JSON.stringify(statuses)}`);
    assert.strictEqual(conflictCount, 19, `Expected 19 concurrent 409 conflicts, got ${JSON.stringify(statuses)}`);

    // Verify DB has EXACTLY 1 charge_attempts row
    const attempts = h.db.query('SELECT * FROM charge_attempts WHERE payment_intent_id = ?', [intentId]);
    assert.strictEqual(attempts.length, 1, 'Must never create duplicate charge attempts under concurrency');

    // 4. Subsequent retry after completion replays exact 200 JSON + Idempotent-Replayed: true
    const replayRes = await fetch(`${h.baseUrl}/payment-intents/${intentId}/confirm`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': confirmKey },
      body: confirmBody,
    });
    assert.strictEqual(replayRes.status, 200);
    assert.strictEqual(replayRes.headers.get('Idempotent-Replayed'), 'true');
    const replayJson = await replayRes.json();
    assert.strictEqual(replayJson.data.status, 'captured');

    // Still 1 charge attempt
    const attemptsAfterReplay = h.db.query('SELECT * FROM charge_attempts WHERE payment_intent_id = ?', [intentId]);
    assert.strictEqual(attemptsAfterReplay.length, 1);

    // 5. Payload mismatch with same Idempotency-Key -> 409 Conflict
    const mismatchRes = await fetch(`${h.baseUrl}/payment-intents`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'idem-create-20' },
      body: JSON.stringify({ amountMinor: 99999, currency: 'INR', captureMethod: 'automatic' }),
    });
    assert.strictEqual(mismatchRes.status, 409);
    const mismatchJson = await mismatchRes.json();
    assert.strictEqual(mismatchJson.code, 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');
  } finally {
    h.cleanup();
  }
});

test('Phase 2 (State Machine & Timeout Worker): Rejects illegal/terminal transitions with 409 and resolves 504 timeout cleanly', async () => {
  const h = createHarness(500);
  try {
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-API-Key': SANDBOX_API_KEY_FULL,
    };

    // Seed intents directly via state machine checks for terminal states
    const insertIntent = (id, status, capturedMinor = 0n) => {
      h.db.execute(
        `INSERT INTO payment_intents (id, merchant_id, amount_minor, captured_minor, refunded_minor, currency, capture_method, status)
         VALUES (?, ?, 10000, ?, 0, 'INR', 'automatic', ?)`,
        [id, PLATFORM_MERCHANT_ID, capturedMinor, status]
      );
    };

    const idRefunded = crypto.randomUUID();
    const idFailed = crypto.randomUUID();
    const idCanceled = crypto.randomUUID();
    insertIntent(idRefunded, 'refunded', 10000n);
    insertIntent(idFailed, 'failed', 0n);
    insertIntent(idCanceled, 'canceled', 0n);

    // Assert terminal transitions throw ConflictError (409)
    for (const [id, target] of [
      [idRefunded, 'captured'],
      [idFailed, 'authorized'],
      [idCanceled, 'processing'],
    ]) {
      assert.throws(
        () =>
          h.db.withTransaction((tx) =>
            PaymentStateMachine.transition(tx, {
              intentId: id,
              merchantId: PLATFORM_MERCHANT_ID,
              nextStatus: target,
              actor: 'test',
              reason: 'illegal transition probe',
              traceId: 'trace-illegal',
            })
          ),
        { statusCode: 409, code: 'ILLEGAL_STATE_TRANSITION' }
      );
    }

    // Timeout 504 test: must enter pending_reconciliation without retry, then resolve via TimeoutReconciliationWorker
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    const timeoutIntent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'idem-to-create' },
          body: JSON.stringify({ amountMinor: 10094, currency: 'INR', captureMethod: 'automatic' }), // ...94 triggers 504 timeout
        })
      ).json()
    ).data;

    const confirmRes = await fetch(`${h.baseUrl}/payment-intents/${timeoutIntent.id}/confirm`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'idem-to-confirm' },
      body: JSON.stringify({ paymentToken: vaultToken }),
    });
    assert.strictEqual(confirmRes.status, 202);
    const confirmJson = await confirmRes.json();
    assert.strictEqual(confirmJson.data.status, 'pending_reconciliation');

    const attempts = h.db.query('SELECT * FROM charge_attempts WHERE payment_intent_id = ?', [timeoutIntent.id]);
    assert.strictEqual(attempts.length, 1, 'Timeout must NOT retry blindly');
    assert.strictEqual(attempts[0].status, 'pending_reconciliation');

    // Run TimeoutReconciliationWorker
    const worker = new TimeoutReconciliationWorker(h.db, [h.adapter]);
    const pollResult = await worker.pollOnce();
    assert.strictEqual(pollResult.scanned, 1);
    assert.strictEqual(pollResult.resolved[0].status, 'captured');

    const finalIntent = h.orchestrator.getIntent(PLATFORM_MERCHANT_ID, timeoutIntent.id);
    assert.strictEqual(finalIntent.status, 'captured');
    assert.strictEqual(finalIntent.capturedMinor, '10094');
    assert.ok(finalIntent.stateTimeline.some((e) => e.to_status === 'pending_reconciliation'));
    assert.ok(finalIntent.stateTimeline.some((e) => e.to_status === 'captured'));
  } finally {
    h.cleanup();
  }
});
