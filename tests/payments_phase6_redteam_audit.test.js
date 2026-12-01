import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { PaymentDatabase, PLATFORM_MERCHANT_ID } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL, hashApiKey } from '../server/payments_dist/db/migrate.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';

function createRedTeamHarness() {
  const tmpFile = path.join(os.tmpdir(), `pay_p6_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);

  const orchestrator = new PaymentOrchestrator({ db });
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPaymentV1Router({ db, orchestrator }));
  const server = app.listen(0);
  const { port } = server.address();

  return {
    db,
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

test('Phase 6 (Red-Team Audit): Multi-Tenant Merchant & Customer IDOR strictly blocked across all endpoints', async () => {
  const h = createRedTeamHarness();
  try {
    const merchantBId = crypto.randomUUID();
    const merchantBKey = 'gk_test_merchant_b_1234567890abcdef1234567890abcdef';
    h.db.withTransaction((tx) => {
      tx.execute(
        `INSERT INTO merchants (id, name, operating_mode, status, default_currency)
         VALUES (?, 'Tenant B Logistics', 'gateway_only', 'active', 'INR')`,
        [merchantBId]
      );
      tx.execute(
        `INSERT INTO api_keys (id, merchant_id, key_prefix, key_hash, scopes, environment)
         VALUES (?, ?, 'gk_test_merchant_b', ?, ?, 'sandbox')`,
        [
          crypto.randomUUID(),
          merchantBId,
          hashApiKey(merchantBKey),
          JSON.stringify(['payments:read', 'payments:write', 'refunds:write', 'ledger:read']),
        ]
      );
    });

    const headersA = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const headersB = { 'Content-Type': 'application/json', 'X-API-Key': merchantBKey };

    const tokA = (
      await (
        await fetch(`${h.baseUrl}/vault/tokenize`, {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
        })
      ).json()
    ).data.vaultToken;

    const intentA = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headersA, 'Idempotency-Key': 'rt-idor-create' },
          body: JSON.stringify({ amountMinor: '5000', currency: 'INR', customerRef: 'usr-victim-1' }),
        })
      ).json()
    ).data;

    await fetch(`${h.baseUrl}/payment-intents/${intentA.id}/confirm`, {
      method: 'POST',
      headers: { ...headersA, 'Idempotency-Key': 'rt-idor-confirm' },
      body: JSON.stringify({ paymentToken: tokA }),
    });

    // Tenant B attempts to read or refund Tenant A's intent -> 404 NOT FOUND (strict tenant scoping)
    const readB = await fetch(`${h.baseUrl}/payment-intents/${intentA.id}`, { headers: headersB });
    assert.strictEqual(readB.status, 404);

    const refundB = await fetch(`${h.baseUrl}/refunds`, {
      method: 'POST',
      headers: { ...headersB, 'Idempotency-Key': 'rt-idor-refund-b' },
      body: JSON.stringify({ paymentIntentId: intentA.id, amountMinor: '1000' }),
    });
    assert.strictEqual(refundB.status, 404);

    // Customer JWT B attempts to read Customer A's PaymentIntent -> 403 Forbidden
    const jwtSecret = process.env.JWT_SECRET;
    if (jwtSecret) {
      const attackerJwt = jwt.sign({ userId: 'usr-attacker-9', role: 'customer' }, jwtSecret, { expiresIn: '5m' });
      const custHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${attackerJwt}` };

      const custReadA = await fetch(`${h.baseUrl}/payment-intents/${intentA.id}`, { headers: custHeaders });
      assert.strictEqual(custReadA.status, 403);

      // Customer role must also be blocked from merchant refunds & ledger endpoints -> 403
      const custRefund = await fetch(`${h.baseUrl}/refunds`, {
        method: 'POST',
        headers: { ...custHeaders, 'Idempotency-Key': 'rt-cust-refund' },
        body: JSON.stringify({ paymentIntentId: intentA.id, amountMinor: '500' }),
      });
      assert.strictEqual(custRefund.status, 403);

      const custLedger = await fetch(`${h.baseUrl}/ledger/accounts`, { headers: custHeaders });
      assert.strictEqual(custLedger.status, 403);
    }
  } finally {
    h.cleanup();
  }
});

test('Phase 6 (Red-Team Audit): 3DS2 callback enforces single-use consumption against concurrent races', async () => {
  const h = createRedTeamHarness();
  try {
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': SANDBOX_API_KEY_FULL };
    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    const pi = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'rt-3ds-c' },
          body: JSON.stringify({ amountMinor: '6000000', currency: 'INR' }), // >= 5M triggers CHALLENGE_3DS
        })
      ).json()
    ).data;

    const conf = (
      await (
        await fetch(`${h.baseUrl}/payment-intents/${pi.id}/confirm`, {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': 'rt-3ds-conf' },
          body: JSON.stringify({ paymentToken: vaultToken }),
        })
      ).json()
    ).data;

    assert.strictEqual(conf.status, 'requires_action');

    // Fire 5 parallel identical 3DS callbacks -> ONLY 1 can win; 4 fail cleanly with 409!
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${h.baseUrl}/3ds/callback`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            intentId: pi.id,
            attemptId: conf.threeDsChallenge.attemptId,
            sig: conf.threeDsChallenge.signature,
            cresStatus: 'Y',
          }),
        })
      )
    );

    const statuses = responses.map((r) => r.status);
    assert.strictEqual(statuses.filter((s) => s === 200).length, 1);
    assert.strictEqual(statuses.filter((s) => s === 409).length, 4);
  } finally {
    h.cleanup();
  }
});
