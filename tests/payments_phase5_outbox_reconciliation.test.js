import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import express from 'express';
import { PaymentDatabase, PLATFORM_MERCHANT_ID, DEFAULT_PLATFORM_WEBHOOK_SECRET } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL } from '../server/payments_dist/db/migrate.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import {
  OutboxService,
  WebhookDispatcher,
  InboundWebhookProcessor,
  computeWebhookSignatureHeader,
  verifyWebhookSignatureHeader,
} from '../server/payments_dist/outbox/outboxService.js';
import { ReconciliationService } from '../server/payments_dist/reconciliation/reconciliationService.js';
import { SandboxAcquirerAdapter } from '../server/payments_dist/acquirers/sandboxFaultAdapter.js';
import { SmartAcquirerRouter } from '../server/payments_dist/acquirers/router.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';

function createPhase5Harness() {
  const tmpFile = path.join(os.tmpdir(), `pay_p5_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);

  const primary = new SandboxAcquirerAdapter('sandbox_primary', 'acq_webhook_secret_test_32chars');
  const secondary = new SandboxAcquirerAdapter('sandbox_secondary', 'acq_webhook_secret_test_32chars');
  const router = new SmartAcquirerRouter(primary, secondary);
  const outbox = new OutboxService(db);
  const orchestrator = new PaymentOrchestrator({ db, outbox, acquirerRouter: router });

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBodyBuffer = buf;
      },
    })
  );
  app.use('/api/v1', createPaymentV1Router({ db, orchestrator }));
  const server = app.listen(0);
  const { port } = server.address();

  return {
    db,
    primary,
    router,
    outbox,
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

test('Phase 5 (Outbox Atomicity): DB rollback leaves ZERO orphaned rows in outbox_events', () => {
  const h = createPhase5Harness();
  try {
    const fakeId = crypto.randomUUID();
    assert.throws(() => {
      h.db.withTransaction((tx) => {
        tx.execute(
          `INSERT INTO payment_intents (id, merchant_id, amount_minor, currency, status)
           VALUES (?, ?, 10000, 'INR', 'captured')`,
          [fakeId, PLATFORM_MERCHANT_ID]
        );
        h.outbox.enqueue(tx, {
          merchantId: PLATFORM_MERCHANT_ID,
          eventType: 'payment_intent.captured',
          aggregateId: fakeId,
          payload: { paymentIntentId: fakeId },
        });
        throw new Error('SIMULATED_MID_COMMIT_CRASH');
      });
    }, /SIMULATED_MID_COMMIT_CRASH/);

    const intents = h.db.query('SELECT * FROM payment_intents WHERE id = ?', [fakeId]);
    const events = h.db.query('SELECT * FROM outbox_events WHERE aggregate_id = ?', [fakeId]);
    assert.strictEqual(intents.length, 0);
    assert.strictEqual(events.length, 0, 'Rolled back transaction must leave ZERO orphaned outbox_events');
  } finally {
    h.cleanup();
  }
});

test('Phase 5 (Outbox Dispatcher & Signatures): HMAC-SHA256 signing, 300s replay rejection, backoff -> dead_letter -> replay', async () => {
  const h = createPhase5Harness();
  try {
    const body = JSON.stringify({ event: 'payment_intent.captured', amountMinor: '10000' });
    const nowSec = Math.floor(Date.now() / 1000);
    const validSig = computeWebhookSignatureHeader(body, DEFAULT_PLATFORM_WEBHOOK_SECRET, nowSec);

    assert.strictEqual(
      verifyWebhookSignatureHeader(body, validSig, DEFAULT_PLATFORM_WEBHOOK_SECRET, 300, nowSec).valid,
      true
    );
    // Tampered body fails HMAC verification
    assert.strictEqual(
      verifyWebhookSignatureHeader(`${body} `, validSig, DEFAULT_PLATFORM_WEBHOOK_SECRET, 300, nowSec).valid,
      false
    );
    // Replay older than 300s rejected
    assert.strictEqual(
      verifyWebhookSignatureHeader(body, validSig, DEFAULT_PLATFORM_WEBHOOK_SECRET, 300, nowSec + 301).valid,
      false
    );

    // Enqueue one outbox event and simulate 2 failures -> dead_letter -> replay -> delivered
    const evId = h.db.withTransaction((tx) =>
      h.outbox.enqueue(tx, {
        merchantId: PLATFORM_MERCHANT_ID,
        eventType: 'payment_intent.captured',
        aggregateId: crypto.randomUUID(),
        payload: { amountMinor: '2500' },
      })
    );

    let failCount = 0;
    const flakyDispatcher = new WebhookDispatcher({
      db: h.db,
      maxAttempts: 2,
      baseBackoffMs: 1,
      deliverFn: async (_url, init) => {
        failCount += 1;
        // Verify outgoing Signature header is authentic on every attempt!
        const check = verifyWebhookSignatureHeader(init.body, init.headers.Signature, DEFAULT_PLATFORM_WEBHOOK_SECRET, 300);
        assert.strictEqual(check.valid, true);
        if (failCount <= 2) return { ok: false, status: 502 };
        return { ok: true, status: 200 };
      },
    });

    await flakyDispatcher.dispatchBatch(10);
    let row = h.db.queryOne('SELECT status, attempt_count FROM outbox_events WHERE id = ?', [evId]);
    assert.strictEqual(row.status, 'pending');
    assert.strictEqual(Number(row.attempt_count), 1);

    await new Promise((r) => setTimeout(r, 10));
    await flakyDispatcher.dispatchBatch(10);
    row = h.db.queryOne('SELECT status, attempt_count FROM outbox_events WHERE id = ?', [evId]);
    assert.strictEqual(row.status, 'dead_letter');
    assert.strictEqual(Number(row.attempt_count), 2);

    // Operator replays dead-letter event -> now delivers cleanly!
    h.outbox.replayEvent(PLATFORM_MERCHANT_ID, evId);
    const batch3 = await flakyDispatcher.dispatchBatch(10);
    assert.strictEqual(batch3.delivered, 1);
    row = h.db.queryOne('SELECT status FROM outbox_events WHERE id = ?', [evId]);
    assert.strictEqual(row.status, 'delivered');
  } finally {
    h.cleanup();
  }
});

test('Phase 5 (Inbound Webhook): Verifies timingSafeEqual signature, 300s replay guard, and idempotent deduplication', async () => {
  const h = createPhase5Harness();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // Create manual-capture intent and authorize it
    const intent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'p5-wh-create' },
          body: JSON.stringify({ amountMinor: '12000', currency: 'INR', captureMethod: 'manual' }),
        })
      ).json()
    ).data;

    await fetch(`${h.baseUrl}/payment-intents/${intent.id}/confirm`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'p5-wh-confirm' },
      body: JSON.stringify({ paymentToken: vaultToken }),
    });

    const webhookBody = JSON.stringify({
      eventId: 'evt_acq_capture_001',
      eventType: 'charge.captured',
      paymentIntentId: intent.id,
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const sigValid = computeWebhookSignatureHeader(webhookBody, 'acq_webhook_secret_test_32chars', nowSec);

    // 1. Tampered signature -> 401
    const badRes = await fetch(`${h.baseUrl}/webhooks/sandbox_primary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-acquirer-signature': `t=${nowSec},v1=${'f'.repeat(64)}` },
      body: webhookBody,
    });
    assert.strictEqual(badRes.status, 401);

    // 2. Expired timestamp (> 300s) -> 401
    const staleSig = computeWebhookSignatureHeader(webhookBody, 'acq_webhook_secret_test_32chars', nowSec - 400);
    const staleRes = await fetch(`${h.baseUrl}/webhooks/sandbox_primary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-acquirer-signature': staleSig },
      body: webhookBody,
    });
    assert.strictEqual(staleRes.status, 401);

    // 3. Valid webhook captures & posts ledger + outbox atomically
    const okRes = await fetch(`${h.baseUrl}/webhooks/sandbox_primary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-acquirer-signature': sigValid },
      body: webhookBody,
    });
    assert.strictEqual(okRes.status, 200);
    const okJson = await okRes.json();
    assert.strictEqual(okJson.data.updated, true);
    assert.strictEqual(okJson.data.status, 'captured');

    // 4. Duplicate replay with same eventId -> deduplicated cleanly without error or double posting
    const dupRes = await fetch(`${h.baseUrl}/webhooks/sandbox_primary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-acquirer-signature': sigValid },
      body: webhookBody,
    });
    assert.strictEqual(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.strictEqual(dupJson.data.deduplicated, true);
    assert.strictEqual(dupJson.data.updated, false);
  } finally {
    h.cleanup();
  }
});

test('Phase 5 (3-Way Reconciliation): Synthetic CSV accurately flags missing capture, amount mismatch, and fee drift', async () => {
  const h = createPhase5Harness();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    const createAndCapture = async (amountMinor, key) => {
      const pi = (
        await (
          await fetch(`${h.baseUrl}/payment-intents`, {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': `${key}-c` },
            body: JSON.stringify({ amountMinor: String(amountMinor), currency: 'INR', captureMethod: 'automatic' }),
          })
        ).json()
      ).data;
      const conf = (
        await (
          await fetch(`${h.baseUrl}/payment-intents/${pi.id}/confirm`, {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': `${key}-x` },
            body: JSON.stringify({ paymentToken: vaultToken }),
          })
        ).json()
      ).data;
      return conf;
    };

    const matchIntent = await createAndCapture(10000, 'rec-1'); // fee = 200
    const amtIntent = await createAndCapture(10000, 'rec-2'); // fee = 200
    const feeIntent = await createAndCapture(10000, 'rec-3'); // fee = 200

    // CSV contains:
    // 1. Clean match (10000, fee 200)
    // 2. Amount mismatch (reported 9500 instead of 10000)
    // 3. Fee drift (reported fee 350 instead of ledger fee 200)
    // 4. Orphan acquirer row missing in internal ledger (acq_orphan_999)
    const csv = [
      'acquirer_tx_id,payment_intent_id,gross_minor,fee_minor,currency,status',
      `${matchIntent.acquirerTxId},${matchIntent.id},10000,200,INR,captured`,
      `${amtIntent.acquirerTxId},${amtIntent.id},9500,200,INR,captured`,
      `${feeIntent.acquirerTxId},${feeIntent.id},10000,350,INR,captured`,
      `acq_orphan_999,,5000,100,INR,captured`,
    ].join('\n');

    const reconRes = await fetch(`${h.baseUrl}/reconciliation/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        runDate: '2026-11-27',
        acquirerName: 'sandbox_primary',
        settlementRecords: csv,
      }),
    });
    assert.strictEqual(reconRes.status, 201);
    const report = (await reconRes.json()).data;

    assert.strictEqual(report.matchedCount, 1);
    assert.strictEqual(report.discrepancyCount, 3);
    assert.strictEqual(report.status, 'discrepancies_found');

    const types = report.discrepancies.map((d) => d.discrepancyType).sort();
    assert.deepStrictEqual(types, ['amount_mismatch', 'fee_drift', 'missing_in_ledger']);

    const feeDrift = report.discrepancies.find((d) => d.discrepancyType === 'fee_drift');
    assert.strictEqual(feeDrift.expectedMinor, '200');
    assert.strictEqual(feeDrift.actualMinor, '350');
  } finally {
    h.cleanup();
  }
});
