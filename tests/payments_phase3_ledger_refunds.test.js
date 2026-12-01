import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import express from 'express';
import { PaymentDatabase, PLATFORM_MERCHANT_ID } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations, SANDBOX_API_KEY_FULL } from '../server/payments_dist/db/migrate.js';
import { LedgerService, SYSTEM_ACCOUNTS } from '../server/payments_dist/ledger/ledgerService.js';
import { PaymentOrchestrator } from '../server/payments_dist/orchestrator/paymentOrchestrator.js';
import { createPaymentV1Router } from '../server/payments_dist/api/v1Router.js';

function createLedgerHarness() {
  const tmpFile = path.join(os.tmpdir(), `pay_p3_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);
  const ledger = new LedgerService(db, 200n);
  const orchestrator = new PaymentOrchestrator({ db, ledger });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createPaymentV1Router({ db, orchestrator }));
  const server = app.listen(0);
  const { port } = server.address();

  return {
    db,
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

test('Phase 3 (Ledger Immutability & Zero-Sum Triggers): DB rejects UPDATE/DELETE and unbalanced journals', () => {
  const h = createLedgerHarness();
  try {
    const txId = h.db.withTransaction((tx) =>
      h.ledger.postCaptureJournal(tx, {
        merchantId: PLATFORM_MERCHANT_ID,
        paymentIntentId: crypto.randomUUID(),
        captureMinor: 10000n,
        currency: 'INR',
        platformFeeBps: 200n,
      })
    );

    const entry = h.db.queryOne('SELECT id FROM ledger_entries WHERE ledger_transaction_id = ? LIMIT 1', [txId]);
    assert.ok(entry);

    // 1. Raw UPDATE / DELETE on ledger_entries must throw trigger ABORT
    assert.throws(
      () => h.db.execute('UPDATE ledger_entries SET amount_minor = 99999 WHERE id = ?', [entry.id]),
      /Ledger rows are immutable/
    );
    assert.throws(
      () => h.db.execute('DELETE FROM ledger_entries WHERE id = ?', [entry.id]),
      /Ledger rows are immutable/
    );

    // 2. Raw UPDATE / DELETE on ledger_transactions must throw trigger ABORT
    assert.throws(
      () => h.db.execute("UPDATE ledger_transactions SET description = 'tampered' WHERE id = ?", [txId]),
      /Ledger rows are immutable/
    );
    assert.throws(
      () => h.db.execute('DELETE FROM ledger_transactions WHERE id = ?', [txId]),
      /Ledger rows are immutable/
    );

    // 3. Unbalanced raw SQL insert + seal must throw trigger ABORT at DB level
    assert.throws(() => {
      h.db.withTransaction((tx) => {
        const badTxId = crypto.randomUUID();
        const accId = h.ledger.ensureAccount(tx, {
          accountCode: SYSTEM_ACCOUNTS.customerClearing('INR'),
          accountType: 'asset',
          currency: 'INR',
        });
        tx.execute(
          `INSERT INTO ledger_transactions (id, reference_type, reference_id, description)
           VALUES (?, 'capture', ?, 'unbalanced test')`,
          [badTxId, crypto.randomUUID()]
        );
        tx.execute(
          `INSERT INTO ledger_entries (id, ledger_transaction_id, ledger_account_id, direction, amount_minor, currency)
           VALUES (?, ?, ?, 'DEBIT', 500, 'INR'), (?, ?, ?, 'CREDIT', 400, 'INR')`,
          [crypto.randomUUID(), badTxId, accId, crypto.randomUUID(), badTxId, accId]
        );
        tx.execute('INSERT INTO ledger_seals (ledger_transaction_id) VALUES (?)', [badTxId]);
      });
    }, /unbalanced/i);
  } finally {
    h.cleanup();
  }
});

test('Phase 3 (Conservation Property): Authorize -> Partial Capture -> Fee Split -> Multiple Partial Refunds preserve exact zero-sum balances', async () => {
  const h = createLedgerHarness();
  try {
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-API-Key': SANDBOX_API_KEY_FULL,
    };

    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '321' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // 1. Create manual-capture PaymentIntent for 10,000 minor units (INR 100.00)
    const intent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-create' },
          body: JSON.stringify({ amountMinor: '10000', currency: 'INR', captureMethod: 'manual' }),
        })
      ).json()
    ).data;

    // 2. Confirm -> authorized (zero ledger postings yet on auth)
    const confirmed = (
      await (
        await fetch(`${h.baseUrl}/payment-intents/${intent.id}/confirm`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-confirm' },
          body: JSON.stringify({ paymentToken: vaultToken }),
        })
      ).json()
    ).data;
    assert.strictEqual(confirmed.status, 'authorized');
    assert.strictEqual(h.db.query('SELECT * FROM ledger_transactions').length, 0);

    // 3. Partial capture: 7,000 minor units (200 bps fee = 140, merchantNet = 6,860)
    const captured = (
      await (
        await fetch(`${h.baseUrl}/payment-intents/${intent.id}/capture`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-capture' },
          body: JSON.stringify({ amountMinor: '7000' }),
        })
      ).json()
    ).data;
    assert.strictEqual(captured.status, 'captured');
    assert.strictEqual(captured.capturedMinor, '7000');

    const clearingAfterCap = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.customerClearing('INR'));
    const merchAfterCap = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.merchantPayable(PLATFORM_MERCHANT_ID, 'INR'));
    const feeAfterCap = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.platformFeeRevenue('INR'));

    assert.strictEqual(clearingAfterCap.normalBalanceMinor, 7000n);
    assert.strictEqual(merchAfterCap.normalBalanceMinor, 6860n);
    assert.strictEqual(feeAfterCap.normalBalanceMinor, 140n);

    // 4. Partial refund #1: 3,000 minor units -> status partially_refunded
    const ref1 = (
      await (
        await fetch(`${h.baseUrl}/refunds`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-ref-1' },
          body: JSON.stringify({ paymentIntentId: intent.id, amountMinor: '3000', reason: 'partial' }),
        })
      ).json()
    ).data;
    assert.strictEqual(ref1.paymentIntent.status, 'partially_refunded');
    assert.strictEqual(ref1.paymentIntent.refundedMinor, '3000');

    // 5. Partial refund #2: remaining 4,000 minor units -> status refunded
    const ref2 = (
      await (
        await fetch(`${h.baseUrl}/refunds`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-ref-2' },
          body: JSON.stringify({ paymentIntentId: intent.id, amountMinor: '4000', reason: 'remainder' }),
        })
      ).json()
    ).data;
    assert.strictEqual(ref2.paymentIntent.status, 'refunded');
    assert.strictEqual(ref2.paymentIntent.refundedMinor, '7000');

    // Exact balance conservation after full refund of captured amount
    const clearingEnd = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.customerClearing('INR'));
    const merchEnd = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.merchantPayable(PLATFORM_MERCHANT_ID, 'INR'));
    const feeEnd = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.platformFeeRevenue('INR'));

    assert.strictEqual(clearingEnd.normalBalanceMinor, 0n);
    assert.strictEqual(merchEnd.normalBalanceMinor, 0n);
    assert.strictEqual(feeEnd.normalBalanceMinor, 0n);

    // Every single ledger transaction strictly sums to 0 (debits === credits)
    const txBalances = h.db.query(
      `SELECT lt.id,
              SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount_minor ELSE -le.amount_minor END) AS net
       FROM ledger_transactions lt
       JOIN ledger_entries le ON le.ledger_transaction_id = lt.id
       GROUP BY lt.id`
    );
    assert.strictEqual(txBalances.length, 3); // 1 capture + 2 refunds
    for (const row of txBalances) {
      assert.strictEqual(row.net, 0n, `Transaction ${row.id} broke zero-sum invariant`);
    }
  } finally {
    h.cleanup();
  }
});

test('Phase 3 (Concurrency Over-Refund Lock): 10 simultaneous partial refunds cannot exceed captured_minor', async () => {
  const h = createLedgerHarness();
  try {
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-API-Key': SANDBOX_API_KEY_FULL,
    };

    const tokRes = await fetch(`${h.baseUrl}/vault/tokenize`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ cardNumber: '4111111111111111', expMonth: 12, expYear: 2030, cvv: '123' }),
    });
    const vaultToken = (await tokRes.json()).data.vaultToken;

    // Create + auto-capture 5,000 minor units (₹50.00)
    const intent = (
      await (
        await fetch(`${h.baseUrl}/payment-intents`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': 'p3-conc-create' },
          body: JSON.stringify({ amountMinor: '5000', currency: 'INR', captureMethod: 'automatic' }),
        })
      ).json()
    ).data;

    await fetch(`${h.baseUrl}/payment-intents/${intent.id}/confirm`, {
      method: 'POST',
      headers: { ...authHeaders, 'Idempotency-Key': 'p3-conc-confirm' },
      body: JSON.stringify({ paymentToken: vaultToken }),
    });

    // Fire 10 simultaneous partial refunds of 1,500 minor units each (total attempted = 15,000 > 5,000)
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${h.baseUrl}/refunds`, {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': `p3-conc-ref-${idx}` },
          body: JSON.stringify({
            paymentIntentId: intent.id,
            amountMinor: '1500',
            reason: `Concurrent refund #${idx}`,
          }),
        })
      )
    );

    const statusCodes = responses.map((r) => r.status);
    const createdCount = statusCodes.filter((s) => s === 201).length;
    const conflictCount = statusCodes.filter((s) => s === 409).length;

    // Max 3 * 1500 = 4500 <= 5000 can succeed; remaining 7 must fail cleanly with 409
    assert.strictEqual(createdCount, 3, `Expected 3 successful partial refunds (4500 <= 5000), got ${createdCount}`);
    assert.strictEqual(conflictCount, 7, `Expected 7 over-refund 409 rejections, got ${conflictCount}`);

    const updated = h.orchestrator.getIntent(PLATFORM_MERCHANT_ID, intent.id);
    assert.strictEqual(updated.refundedMinor, '4500');
    assert.strictEqual(updated.status, 'partially_refunded');

    // Remaining customer clearing net should be exactly 5000 - 4500 = 500n
    const clearingBal = h.ledger.getAccountBalance(SYSTEM_ACCOUNTS.customerClearing('INR'));
    assert.strictEqual(clearingBal.normalBalanceMinor, 500n);
  } finally {
    h.cleanup();
  }
});
