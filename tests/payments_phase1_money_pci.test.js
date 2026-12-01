import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import express from 'express';
import {
  createMoney,
  addMoney,
  subtractMoney,
  splitGrossAmount,
  allocateByWeights,
} from '../server/payments_dist/domain/money.js';
import { PaymentDatabase, PLATFORM_MERCHANT_ID } from '../server/payments_dist/db/client.js';
import { runPaymentMigrations } from '../server/payments_dist/db/migrate.js';
import { RedactedLogger, isLuhnValid, redactLuhnStrings } from '../server/payments_dist/cde/logger.js';
import { pciGuardMiddleware } from '../server/payments_dist/cde/pciGuard.js';
import { HostedFieldsVaultProvider } from '../server/payments_dist/cde/vault.js';

function makeTempDb() {
  const tmpFile = path.join(os.tmpdir(), `pay_p1_${Date.now()}_${Math.random().toString(16).slice(2)}.db`);
  const db = new PaymentDatabase(tmpFile);
  runPaymentMigrations(db);
  return {
    db,
    cleanup: () => {
      db.close();
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(tmpFile + suffix)) fs.unlinkSync(tmpFile + suffix);
      }
    },
  };
}

test('Phase 1 (Money): Rejects floats, NaN, Infinity, non-positive values, and currency mismatches', () => {
  assert.throws(() => createMoney(100.5, 'INR'), { code: 'FLOAT_OR_UNSAFE_MONEY_REJECTED' });
  assert.throws(() => createMoney('100.50', 'INR'), { code: 'FLOAT_OR_MALFORMED_MONEY_REJECTED' });
  assert.throws(() => createMoney(NaN, 'INR'), { code: 'FLOAT_OR_UNSAFE_MONEY_REJECTED' });
  assert.throws(() => createMoney(Infinity, 'INR'), { code: 'FLOAT_OR_UNSAFE_MONEY_REJECTED' });
  assert.throws(() => createMoney(0n, 'INR'), { code: 'NON_POSITIVE_MONEY' });
  assert.throws(() => createMoney(-500n, 'INR'), { code: 'NON_POSITIVE_MONEY' });
  assert.throws(() => createMoney(1000n, 'inr'), { code: 'INVALID_CURRENCY' });
  assert.throws(() => createMoney(1000n, 'XYZ'), { code: 'UNSUPPORTED_CURRENCY' });

  const inr = createMoney(10050n, 'INR');
  const usd = createMoney(10050n, 'USD');
  assert.strictEqual(typeof inr.amountMinor, 'bigint');
  assert.strictEqual(inr.amountMinor, 10050n);

  assert.throws(() => addMoney(inr, usd), /Currency mismatch/);
  assert.throws(() => subtractMoney(inr, usd), /Currency mismatch/);
});

test('Phase 1 (Money): 1,000 randomized basis-point and multi-way split invariants conserve exact minor units', () => {
  for (let i = 0; i < 1000; i += 1) {
    const grossMinor = BigInt(1 + ((i * 7919 + 101) % 5000000));
    const bps = BigInt((i * 37) % 1500); // 0.00% to 14.99%
    const gross = createMoney(grossMinor, 'INR');
    const split = splitGrossAmount(gross, bps);

    assert.strictEqual(
      split.platformFee.amountMinor + split.merchantNet.amountMinor,
      gross.amountMinor,
      `Invariant violated at i=${i}, gross=${grossMinor}, bps=${bps}`
    );

    const w1 = BigInt(1 + (i % 7));
    const w2 = BigInt(1 + ((i * 3) % 11));
    const w3 = BigInt(1 + ((i * 5) % 13));
    const parts = allocateByWeights(gross, [w1, w2, w3]);
    const partSum = parts.reduce((acc, p) => acc + p.amountMinor, 0n);
    assert.strictEqual(partSum, gross.amountMinor, `Multi-way allocation sum mismatch at i=${i}`);
  }
});

test('Phase 1 (Database): Enforces INTEGER-only minor unit storage and readBigInts precision', () => {
  const { db, cleanup } = makeTempDb();
  try {
    // Attempt inserting float into amount_minor directly must violate CHECK(typeof(amount_minor) = 'integer')
    assert.throws(() => {
      db.execute(
        `INSERT INTO payment_intents (id, merchant_id, amount_minor, currency, status)
         VALUES ('pi-float-fail', ?, 123.45, 'INR', 'created')`,
        [PLATFORM_MERCHANT_ID]
      );
    }, /CHECK constraint failed/);

    // Verify 64-bit integer precision > Number.MAX_SAFE_INTEGER survives DB roundtrip as bigint
    const hugeMinor = 9007199254740995n;
    db.execute(
      `INSERT INTO payment_intents (id, merchant_id, amount_minor, currency, status)
       VALUES ('pi-bigint-ok', ?, ?, 'INR', 'created')`,
      [PLATFORM_MERCHANT_ID, hugeMinor]
    );
    const row = db.queryOne('SELECT amount_minor FROM payment_intents WHERE id = ?', ['pi-bigint-ok']);
    assert.strictEqual(typeof row.amount_minor, 'bigint');
    assert.strictEqual(row.amount_minor, hugeMinor);
  } finally {
    cleanup();
  }
});

test('Phase 1 (PCI Guard & Luhn Logger): Zero raw PAN/CVV leaks across middleware, Error stacks, logs, and Vault DB', async () => {
  // Synthetic Luhn-valid Visa and Mastercard test numbers (4111..., 5500...)
  const panPlain = '4111111111111111';
  const panDashed = '5500-0000-0000-0004';
  assert.strictEqual(isLuhnValid(panPlain), true);
  assert.strictEqual(isLuhnValid(panDashed), true);

  // 1. Test Luhn-redacting structured logger + Error serialization
  const capturedLines = [];
  const logger = new RedactedLogger((_level, line) => capturedLines.push(line));

  const errWithPan = new Error(`Upstream crash for card ${panPlain} and dashed ${panDashed} cvv=742`);
  logger.error('unhandled_exception_test', {
    err: errWithPan,
    cardNumber: panPlain,
    cvv: '999',
    nested: { pan: panDashed, note: `embedded ${panPlain}` },
  });

  const combinedLog = capturedLines.join('\n');
  assert.doesNotMatch(combinedLog, /4111111111111111/);
  assert.doesNotMatch(combinedLog, /5500-?0000-?0000-?0004/);
  assert.doesNotMatch(combinedLog, /"cvv":"999"/);
  assert.doesNotMatch(combinedLog, /cvv=742/);
  assert.match(combinedLog, /REDACTED/);

  // 2. Test pciGuardMiddleware blocks raw PAN/CVV on core APIs with 400
  const app = express();
  app.use(express.json());
  app.use('/api/v1/core', pciGuardMiddleware, (req, res) => {
    res.json({ ok: true, token: req.body.paymentToken });
  });

  const server = app.listen(0);
  const { port } = server.address();
  try {
    const resRawKey = await fetch(`http://127.0.0.1:${port}/api/v1/core`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardNumber: panPlain, cvv: '123' }),
    });
    assert.strictEqual(resRawKey.status, 400);
    const jsonKey = await resRawKey.json();
    assert.strictEqual(jsonKey.code, 'PCI_SCOPE_VIOLATION');

    const resDisguised = await fetch(`http://127.0.0.1:${port}/api/v1/core`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerNote: `My card is ${panDashed}` }),
    });
    assert.strictEqual(resDisguised.status, 400);

    const resTokenized = await fetch(`http://127.0.0.1:${port}/api/v1/core`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentToken: 'tok_opaque_safe_token_123' }),
    });
    assert.strictEqual(resTokenized.status, 200);

    // UUID whose trailing segments happen to satisfy Luhn must NOT false-positive (BUG-023)
    const resUuid = await fetch(`http://127.0.0.1:${port}/api/v1/core`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: 'a1b2c3d4-4111-1111-1111-111111111111', paymentToken: 'tok_ok' }),
    });
    assert.strictEqual(resUuid.status, 200);
  } finally {
    server.close();
  }

  // 3. Test HostedFieldsVaultProvider stores opaque token only, never PAN or CVV
  const { db, cleanup } = makeTempDb();
  try {
    const vault = new HostedFieldsVaultProvider(db);
    const tokenRes = vault.tokenizeCard({
      merchantId: PLATFORM_MERCHANT_ID,
      cardNumber: panPlain,
      expMonth: 12,
      expYear: 2030,
      cvv: '845',
    });

    assert.ok(tokenRes.vaultToken.startsWith('tok_'));
    assert.strictEqual(tokenRes.cardLast4, '1111');
    assert.strictEqual(tokenRes.cardBin, '411111');
    assert.strictEqual(tokenRes.cardBrand, 'visa');

    const dbRows = db.query('SELECT * FROM payment_method_tokens WHERE id = ?', [tokenRes.id]);
    const serializedDb = JSON.stringify(dbRows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    assert.doesNotMatch(serializedDb, /4111111111111111/);
    assert.doesNotMatch(serializedDb, /845/);
    assert.ok(redactLuhnStrings(`check ${panPlain}`).includes('[REDACTED_PAN_****1111]'));
  } finally {
    cleanup();
  }
});
