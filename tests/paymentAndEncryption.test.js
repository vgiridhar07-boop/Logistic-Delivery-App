import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import {
  encryptEnvelope,
  decryptEnvelope,
  generateBlindIndex,
  redactSensitiveData,
  PaymentService,
  PaymentEncryptionError,
  SignatureVerificationError,
} from '../server/services/paymentService.js';
import { appDb } from '../server/db/database.js';

const TEST_KEK = '0123456789abcdef0123456789abcdef'; // 32 bytes
const TEST_PEPPER = 'test_pepper_key_minimum_32_characters_long';
const TEST_STRIPE_SECRET = 'whsec_test_stripe_secret_key_32_chars';
const TEST_RAZORPAY_SECRET = 'rzp_sec_test_razorpay_secret_key';

test('Payment Security: Envelope Encryption (AES-256-GCM) with Ephemeral DEK and Master KEK', () => {
  const sensitivePayload = {
    customerName: 'Aarav Sharma',
    billingAddress: 'MG Road, Bangalore, Karnataka',
    gstin: '29AAAAA0000A1Z5',
    panLast4: '1234',
    invoiceAmountInr: 4500,
  };

  // 1. Envelope Encrypt
  const envelope = encryptEnvelope(sensitivePayload, TEST_KEK);

  assert.ok(envelope.ciphertext, 'Ciphertext must be present');
  assert.ok(envelope.iv, 'IV must be present');
  assert.ok(envelope.authTag, 'Auth Tag must be present');
  assert.ok(envelope.encryptedDek, 'Encrypted DEK must be present');
  assert.ok(envelope.dekIv, 'DEK IV must be present');
  assert.ok(envelope.dekAuthTag, 'DEK Auth Tag must be present');

  // Verify ciphertext is not plaintext
  assert.doesNotMatch(envelope.ciphertext, /Aarav Sharma/);
  assert.doesNotMatch(envelope.ciphertext, /29AAAAA0000A1Z5/);

  // 2. Envelope Decrypt with correct Master KEK
  const decrypted = decryptEnvelope(envelope, TEST_KEK);
  assert.deepStrictEqual(decrypted, sensitivePayload);

  // 3. Decrypt with Wrong KEK should throw PaymentEncryptionError
  const wrongKek = 'fedcba9876543210fedcba9876543210';
  assert.throws(
    () => decryptEnvelope(envelope, wrongKek),
    PaymentEncryptionError,
    'Decryption with wrong KEK must fail authentication tag check'
  );

  // 4. Tampered Ciphertext must fail authentication tag check
  const tamperedEnvelope = { ...envelope, ciphertext: 'aa' + envelope.ciphertext.slice(2) };
  assert.throws(
    () => decryptEnvelope(tamperedEnvelope, TEST_KEK),
    PaymentEncryptionError,
    'Tampered ciphertext must fail AEAD verification'
  );
});

test('Payment Security: Blind Indexing (HMAC-SHA256) and Structured Logging Redaction', () => {
  // Test Blind Indexing (Payer Token)
  const userId1 = 'user_98765';
  const userId2 = 'user_12345';

  const token1a = generateBlindIndex(userId1, TEST_PEPPER);
  const token1b = generateBlindIndex(userId1, TEST_PEPPER);
  const token2 = generateBlindIndex(userId2, TEST_PEPPER);

  // Deterministic for same user
  assert.strictEqual(token1a, token1b);
  // Different for different users
  assert.notStrictEqual(token1a, token2);
  // Payer token format
  assert.match(token1a, /^payer_[a-f0-9]{32}$/);
  // Does not expose raw user_id
  assert.ok(!token1a.includes(userId1));

  // Test Structured Logging Redaction
  const sensitiveLog = {
    user_id: 'user_12345',
    card_number: '4111111111111234',
    cvv: '999',
    token: 'jwt_secret_token_value',
    nested: {
      password: 'MySecretPassword123!',
      amount: 1200,
    },
  };

  const redacted = redactSensitiveData(sensitiveLog);
  assert.strictEqual(redacted.card_number, '****-****-****-1234');
  assert.strictEqual(redacted.cvv, '***');
  assert.strictEqual(redacted.token, '[REDACTED_SECRET]');
  assert.strictEqual(redacted.nested.password, '[REDACTED_SECRET]');
  assert.strictEqual(redacted.nested.amount, 1200);
});

test('Payment Security: Idempotent Payment Intent & Cryptographic Webhook Reconciliation', async () => {
  const service = new PaymentService({
    masterKek: TEST_KEK,
    blindIndexPepper: TEST_PEPPER,
    stripeWebhookSecret: TEST_STRIPE_SECRET,
    razorpayWebhookSecret: TEST_RAZORPAY_SECRET,
  });

  const testOrderId = `order_pay_test_${Date.now()}`;
  const testCustomerId = `cust_${Date.now()}`;

  // Insert mock user into users table first to satisfy foreign key constraints
  appDb.execute(
    `INSERT OR REPLACE INTO users (id, name, email, phone, password_hash, role)
     VALUES (?, 'Payment Test Customer', ?, '9876543210', 'hash_test', 'customer')`,
    [testCustomerId, `pay_test_${Date.now()}@example.com`]
  );

  // Insert mock order into orders table to satisfy foreign keys
  appDb.execute(
    `INSERT OR REPLACE INTO orders (
      id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
      weight_kg, vehicle_type, total_price, distance_km, status
    ) VALUES (?, ?, 'Whitefield, Bangalore', 12.9698, 77.7500, 'Electronic City, Bangalore', 12.8399, 77.6770, 100, 'tier_2_mini_van', 850, 25.0, 'pending')`,
    [testOrderId, testCustomerId]
  );

  const idempotencyKey = `idem_key_${Date.now()}`;

  // 1. Create Payment Intent (1st Attempt)
  const intent1 = await service.createPaymentIntent({
    orderId: testOrderId,
    customerId: testCustomerId,
    amountCents: 85000,
    currency: 'INR',
    paymentRail: 'upi',
    paymentProcessor: 'stripe',
    idempotencyKey,
  });

  assert.strictEqual(intent1.status, 'PENDING');
  assert.strictEqual(intent1.reusedExisting, false);
  assert.ok(intent1.processorIntentId.startsWith('pi_'));

  // 2. Retry with same Idempotency Key (2nd Attempt) - Must return existing record without double-charging
  const intent2 = await service.createPaymentIntent({
    orderId: testOrderId,
    customerId: testCustomerId,
    amountCents: 85000,
    currency: 'INR',
    paymentRail: 'upi',
    paymentProcessor: 'stripe',
    idempotencyKey,
  });

  assert.strictEqual(intent2.reusedExisting, true);
  assert.strictEqual(intent2.processorIntentId, intent1.processorIntentId);

  // 3. Cryptographic Stripe Webhook Signature Verification
  const webhookBody = JSON.stringify({
    id: `evt_${Date.now()}`,
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: intent1.processorIntentId,
        amount: 85000,
        currency: 'inr',
      },
    },
  });

  const timestamp = Math.floor(Date.now() / 1000);
  const signaturePayload = `${timestamp}.${webhookBody}`;
  const validStripeSig = crypto
    .createHmac('sha256', TEST_STRIPE_SECRET)
    .update(signaturePayload)
    .digest('hex');

  const stripeSigHeader = `t=${timestamp},v1=${validStripeSig}`;

  // Reconcile valid webhook event
  const reconciliation = await service.processWebhookEvent({
    rawBody: webhookBody,
    signatureHeader: stripeSigHeader,
    processor: 'stripe',
  });

  assert.strictEqual(reconciliation.success, true);
  assert.strictEqual(reconciliation.newStatus, 'CAPTURED');

  // Verify DB state updated
  const updatedOrder = appDb.queryOne('SELECT status FROM orders WHERE id = ?', [testOrderId]);
  assert.strictEqual(updatedOrder.status, 'in_transit');

  // 4. Test Replay Attack Prevention (Expired Timestamp > 300 seconds)
  const expiredTimestamp = timestamp - 400; // 400s in past
  const expiredPayload = `${expiredTimestamp}.${webhookBody}`;
  const expiredSig = crypto
    .createHmac('sha256', TEST_STRIPE_SECRET)
    .update(expiredPayload)
    .digest('hex');
  const expiredHeader = `t=${expiredTimestamp},v1=${expiredSig}`;

  await assert.rejects(
    async () => {
      await service.processWebhookEvent({
        rawBody: webhookBody,
        signatureHeader: expiredHeader,
        processor: 'stripe',
      });
    },
    SignatureVerificationError,
    'Expired webhook timestamp must be rejected as replay attack'
  );

  // 5. Test Forged Signature Rejection
  const forgedHeader = `t=${timestamp},v1=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef`;
  await assert.rejects(
    async () => {
      await service.processWebhookEvent({
        rawBody: webhookBody,
        signatureHeader: forgedHeader,
        processor: 'stripe',
      });
    },
    SignatureVerificationError,
    'Forged webhook signature must be rejected'
  );
});
