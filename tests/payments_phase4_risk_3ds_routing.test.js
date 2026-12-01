import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import { PaymentDatabase, PLATFORM_MERCHANT_ID } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL } from '../server/payments_dist/db/migrate.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import { TimeoutReconciliationWorker } from '../server/payments_dist/orchestrator/timeoutWorker.js';
import { PreAuthRiskEngine } from '../server/payments_dist/risk/riskEngine.js';
import { AcquirerCircuitBreaker } from '../server/payments_dist/acquirers/circuitBreaker.js';
import { SmartAcquirerRouter } from '../server/payments_dist/acquirers/router.js';
import { SandboxAcquirerAdapter } from '../server/payments_dist/acquirers/sandboxFaultAdapter.js';
import { LedgerService, SYSTEM_ACCOUNTS } from '../server/payments_dist/ledger/ledgerService.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';

function createPhase4Harness(opts = {}) {
  const tmpFile = path.join(os.tmpdir(), `pay_p4_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);

  const primary = new SandboxAcquirerAdapter('sandbox_primary');
  const secondary = new SandboxAcquirerAdapter('sandbox_secondary');
  const breaker = new AcquirerCircuitBreaker({
    failureThreshold: opts.failureThreshold ?? 2,
    resetTimeoutMs: opts.resetTimeoutMs ?? 50,
  });
  const router = new SmartAcquirerRouter(primary, secondary, breaker);
  const riskEngine = new PreAuthRiskEngine({
    maxFingerprint10m: opts.maxFp10m ?? 10,
    maxIp10m: opts.maxIp10m ?? 20,
    highAmountMinorByCurrency: { INR: 5_000_000n },
  });
  const ledger = new LedgerService(db, 200n);
  const orchestrator = new PaymentOrchestrator({
    db,
    ledger,
    riskEngine,
    acquirerRouter: router,
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPaymentV1Router({ db, orchestrator }));
  const server = app.listen(0);
  const { port } = server.address();

  return {
    db,
    primary,
    secondary,
    breaker,
    router,
    ledger,
    orchestrator,
    baseUrl: `http://127.0.0.1:${port}/api/v1`,
    cleanup: () => {
      server.close();
      db.close();
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(tmpFile + suffix)) fs.unlinkSync(tmpFile + suffix);
      }
    },
  };
}

test('Phase 4 (Failover & Circuit Breaker): SOFT_DECLINE fails over cleanly to secondary with 2 charge_attempts', async () => {
  const h = createPhase4Harness({ failureThreshold: 2, resetTimeoutMs: 40 });
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '111' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // ...91 triggers SOFT_DECLINE on sandbox_primary, succeeds on sandbox_secondary
    const createRes = await fetch(`${h.baseUrl}/payment-intents`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'p4-soft-create' },
      body: JSON.stringify({ amountMinor: '10091', currency: 'INR', captureMethod: 'automatic' }),
    });
    const intent = (await createRes.json()).data;

    const confirmRes = await fetch(`${h.baseUrl}/payment-intents/${intent.id}/confirm`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'p4-soft-confirm' },
      body: JSON.stringify({ paymentToken: vaultToken }),
    });
    assert.strictEqual(confirmRes.status, 200);
    const confirmData = (await confirmRes.json()).data;
    assert.strictEqual(confirmData.status, 'captured');
    assert.strictEqual(confirmData.acquirer, 'sandbox_secondary');
    assert.strictEqual(confirmData.attemptNumber, 2);

    const detail = h.orchestrator.getIntent(PLATFORM_MERCHANT_ID, intent.id);
    assert.strictEqual(detail.chargeAttempts.length, 2);
    assert.strictEqual(detail.chargeAttempts[0].acquirer_name, 'sandbox_primary');
    assert.strictEqual(detail.chargeAttempts[0].status, 'soft_declined');
    assert.strictEqual(detail.chargeAttempts[1].acquirer_name, 'sandbox_secondary');
    assert.strictEqual(detail.chargeAttempts[1].status, 'captured');

    // Circuit Breaker opens on repeated failure and transitions HALF_OPEN after cooldown
    assert.strictEqual(h.breaker.getState('sandbox_primary'), 'CLOSED');
    h.breaker.recordFailure('sandbox_primary');
    assert.strictEqual(h.breaker.getState('sandbox_primary'), 'OPEN');
    assert.strictEqual(h.breaker.canExecute('sandbox_primary'), false);

    // Wait 50ms -> HALF_OPEN
    await new Promise((r) => setTimeout(r, 55));
    assert.strictEqual(h.breaker.getState('sandbox_primary'), 'HALF_OPEN');
    h.breaker.recordSuccess('sandbox_primary');
    assert.strictEqual(h.breaker.getState('sandbox_primary'), 'CLOSED');
  } finally {
    h.cleanup();
  }
});

test('Phase 4 (Hard Decline & Timeout): HARD_DECLINE stops at 1 attempt; 504 TIMEOUT resolves cleanly via worker', async () => {
  const h = createPhase4Harness();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '222' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // 1. HARD_DECLINE (...92) -> stops immediately with 1 attempt, zero failover
    const hardIntent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'p4-hard-create' },
          body: JSON.stringify({ amountMinor: '10092', currency: 'INR', captureMethod: 'automatic' }),
        })
      ).json()
    ).data;

    const hardConfirm = await (
      await fetch(`${h.baseUrl}/payment-intents/${hardIntent.id}/confirm`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'p4-hard-confirm' },
        body: JSON.stringify({ paymentToken: vaultToken }),
      })
    ).json();
    assert.strictEqual(hardConfirm.data.status, 'failed');

    const hardDetail = h.orchestrator.getIntent(PLATFORM_MERCHANT_ID, hardIntent.id);
    assert.strictEqual(hardDetail.chargeAttempts.length, 1);
    assert.strictEqual(hardDetail.chargeAttempts[0].status, 'hard_declined');

    // 2. 504 TIMEOUT (...94) -> enters pending_reconciliation (no retry/failover), resolves via worker + posts ledger
    const timeoutIntent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'p4-to-create' },
          body: JSON.stringify({ amountMinor: '20094', currency: 'INR', captureMethod: 'automatic' }),
        })
      ).json()
    ).data;

    const toRes = await fetch(`${h.baseUrl}/payment-intents/${timeoutIntent.id}/confirm`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'p4-to-confirm' },
      body: JSON.stringify({ paymentToken: vaultToken }),
    });
    assert.strictEqual(toRes.status, 202);
    assert.strictEqual((await toRes.json()).data.status, 'pending_reconciliation');

    const worker = new TimeoutReconciliationWorker(h.db, h.router.getAllAdapters(), {
      onCaptured: (tx, intent) => {
        h.ledger.postCaptureJournal(tx, {
          merchantId: intent.merchant_id,
          paymentIntentId: intent.id,
          captureMinor: intent.captured_minor,
          currency: intent.currency,
        });
      },
    });
    const polled = await worker.pollOnce();
    assert.strictEqual(polled.resolved[0].status, 'captured');

    const clearingBal = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.customerClearing('INR'));
    assert.strictEqual(clearingBal.normalBalanceMinor, 20094n);
  } finally {
    h.cleanup();
  }
});

test('Phase 4 (EMV 3DS2 & Risk Velocity): High-value 3DS2 challenge verifies signed callback and blocks velocity floods', async () => {
  const h = createPhase4Harness({ maxFp10m: 3 });
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '999' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // 1. High-amount (>= 5,000,000 minor) triggers 3DS2 CHALLENGE
    const highIntent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'p4-3ds-create' },
          body: JSON.stringify({ amountMinor: '6000000', currency: 'INR', captureMethod: 'automatic' }),
        })
      ).json()
    ).data;

    const confirm3ds = await (
      await fetch(`${h.baseUrl}/payment-intents/${highIntent.id}/confirm`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'p4-3ds-confirm' },
        body: JSON.stringify({ paymentToken: vaultToken }),
      })
    ).json();
    assert.strictEqual(confirm3ds.data.status, 'requires_action');
    assert.strictEqual(confirm3ds.data.riskDecision, 'CHALLENGE_3DS');
    assert.ok(confirm3ds.data.threeDsChallenge?.signature);

    // Tampered 3DS2 signature -> 403 Forbidden
    const badCb = await fetch(`${h.baseUrl}/3ds/callback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        intentId: highIntent.id,
        attemptId: confirm3ds.data.threeDsChallenge.attemptId,
        sig: '0'.repeat(64),
        cresStatus: 'Y',
      }),
    });
    assert.strictEqual(badCb.status, 403);

    // Valid signed 3DS2 callback -> resumes & captures atomically!
    const okCb = await fetch(`${h.baseUrl}/3ds/callback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        intentId: highIntent.id,
        attemptId: confirm3ds.data.threeDsChallenge.attemptId,
        sig: confirm3ds.data.threeDsChallenge.signature,
        cresStatus: 'Y',
      }),
    });
    assert.strictEqual(okCb.status, 200);
    const cbJson = await okCb.json();
    assert.strictEqual(cbJson.data.status, 'captured');

    // 2. Risk Velocity Flood Block (maxFp10m = 3; 1 already logged above, 2 more allowed, 4th blocked!)
    for (let i = 0; i < 2; i += 1) {
      const pi = (
        await (
          await fetch(`${h.baseUrl}/payment-intents`, {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': `p4-vel-c-${i}` },
            body: JSON.stringify({ amountMinor: '5000', currency: 'INR' }),
          })
        ).json()
      ).data;
      const conf = await (
        await fetch(`${h.baseUrl}/payment-intents/${pi.id}/confirm`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': `p4-vel-conf-${i}` },
          body: JSON.stringify({ paymentToken: vaultToken }),
        })
      ).json();
      assert.strictEqual(conf.data.status, 'captured');
    }

    // 4th attempt exceeds fingerprint velocity (count=3 >= 3) -> BLOCK!
    const blockedPi = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'p4-vel-c-blocked' },
          body: JSON.stringify({ amountMinor: '5000', currency: 'INR' }),
        })
      ).json()
    ).data;

    const t0 = Date.now();
    const blockedRes = await (
      await fetch(`${h.baseUrl}/payment-intents/${blockedPi.id}/confirm`, {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'p4-vel-conf-blocked' },
        body: JSON.stringify({ paymentToken: vaultToken }),
      })
    ).json();
    const elapsed = Date.now() - t0;

    assert.strictEqual(blockedRes.data.status, 'failed');
    assert.strictEqual(blockedRes.data.riskDecision, 'BLOCK');
    assert.ok(blockedRes.data.riskScore >= 85);
    assert.ok(elapsed < 100, `Risk block took ${elapsed}ms, expected < 100ms`);
  } finally {
    h.cleanup();
  }
});
