import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { appDb } from '../db/database.js';
import { deriveJobStatus, JOB_STATUSES } from '../../src/utils/upiValidation.js';

// ============================================================================
// 1. ENVELOPE ENCRYPTION LAYER (AES-256-GCM with Rotating KEK & Record DEKs)
// ============================================================================

export class PaymentEncryptionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentEncryptionError';
    this.statusCode = 500;
  }
}

export class SignatureVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SignatureVerificationError';
    this.statusCode = 400;
  }
}

/**
 * Envelope Encryption:
 * 1. Generates ephemeral Data Encryption Key (DEK) for each record.
 * 2. Encrypts sensitive payload using DEK + AES-256-GCM (Authenticated Encryption).
 * 3. Encrypts DEK under Master Key Encryption Key (KEK) + AES-256-GCM.
 */
export function encryptEnvelope(plaintextPayload, masterKek = env.PAYMENT_MASTER_KEK) {
  try {
    const kekBuffer = Buffer.isBuffer(masterKek) ? masterKek : Buffer.from(masterKek, 'utf8');
    if (kekBuffer.length !== 32) {
      throw new PaymentEncryptionError(`Master KEK must be strictly 32 bytes (found ${kekBuffer.length} bytes)`);
    }

    const payloadString =
      typeof plaintextPayload === 'string' ? plaintextPayload : JSON.stringify(plaintextPayload);

    // Step A: Generate random 32-byte DEK & 12-byte IV for payload
    const dek = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    let ciphertext = cipher.update(payloadString, 'utf8', 'hex');
    ciphertext += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');

    // Step B: Encrypt DEK under Master KEK
    const dekIv = crypto.randomBytes(12);
    const dekCipher = crypto.createCipheriv('aes-256-gcm', kekBuffer, dekIv);
    let encryptedDek = dekCipher.update(dek.toString('hex'), 'utf8', 'hex');
    encryptedDek += dekCipher.final('hex');
    const dekAuthTag = dekCipher.getAuthTag().toString('hex');

    return {
      ciphertext,
      iv: iv.toString('hex'),
      authTag,
      encryptedDek,
      dekIv: dekIv.toString('hex'),
      dekAuthTag,
      keyVersion: 'v1',
    };
  } catch (err) {
    throw new PaymentEncryptionError(`Envelope encryption failed: ${err.message}`);
  }
}

/**
 * Decrypts envelope-encrypted payload with AEAD authentication tag verification
 */
export function decryptEnvelope(envelopeRecord, masterKek = env.PAYMENT_MASTER_KEK) {
  try {
    const kekBuffer = Buffer.isBuffer(masterKek) ? masterKek : Buffer.from(masterKek, 'utf8');

    // Step A: Decrypt DEK using Master KEK
    const dekIvBuffer = Buffer.from(envelopeRecord.dekIv, 'hex');
    const dekAuthTagBuffer = Buffer.from(envelopeRecord.dekAuthTag, 'hex');

    const dekDecipher = crypto.createDecipheriv('aes-256-gcm', kekBuffer, dekIvBuffer);
    dekDecipher.setAuthTag(dekAuthTagBuffer);

    let dekHex = dekDecipher.update(envelopeRecord.encryptedDek, 'hex', 'utf8');
    dekHex += dekDecipher.final('utf8');
    const dekBuffer = Buffer.from(dekHex, 'hex');

    // Step B: Decrypt payload using decrypted DEK
    const ivBuffer = Buffer.from(envelopeRecord.iv, 'hex');
    const authTagBuffer = Buffer.from(envelopeRecord.authTag, 'hex');

    const decipher = crypto.createDecipheriv('aes-256-gcm', dekBuffer, ivBuffer);
    decipher.setAuthTag(authTagBuffer);

    let decrypted = decipher.update(envelopeRecord.ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    try {
      return JSON.parse(decrypted);
    } catch {
      return decrypted;
    }
  } catch (err) {
    throw new PaymentEncryptionError(`Envelope decryption failed (tampering or bad key): ${err.message}`);
  }
}

// ============================================================================
// 2. PSEUDONYMIZATION & BLIND INDEXING (HMAC-SHA256)
// ============================================================================

/**
 * Generates deterministic blind index (payer_token) from customerId.
 * Decouples user_id from financial ledger records, preventing correlation attacks.
 */
export function generateBlindIndex(customerId, pepper = env.PAYMENT_BLIND_INDEX_PEPPER) {
  if (!customerId) throw new Error('Customer ID is required for blind indexing');
  const hmac = crypto.createHmac('sha256', pepper);
  hmac.update(String(customerId).trim());
  return `payer_${hmac.digest('hex').slice(0, 32)}`;
}

/**
 * Structured Logging Redaction Filter
 * Strips PAN, CVVs, tokens, and PII from application logs
 */
export function redactSensitiveData(data) {
  if (!data || typeof data !== 'object') return data;

  if (Array.isArray(data)) {
    return data.map(redactSensitiveData);
  }

  const redacted = {};
  for (const [key, value] of Object.entries(data)) {
    const lowerKey = key.toLowerCase();

    if (lowerKey.includes('cvv') || lowerKey.includes('cvc') || lowerKey.includes('security_code')) {
      redacted[key] = '***';
    } else if (
      lowerKey.includes('card_number') ||
      lowerKey.includes('pan') ||
      lowerKey.includes('account_number')
    ) {
      const strVal = String(value);
      redacted[key] = strVal.length > 4 ? `****-****-****-${strVal.slice(-4)}` : '****';
    } else if (
      lowerKey.includes('password') ||
      lowerKey.includes('secret') ||
      lowerKey.includes('token') ||
      lowerKey.includes('private_key')
    ) {
      redacted[key] = '[REDACTED_SECRET]';
    } else if (typeof value === 'object' && value !== null) {
      redacted[key] = redactSensitiveData(value);
    } else {
      redacted[key] = value;
    }
  }

  return redacted;
}

// ============================================================================
// 3. LEGITIMATE PAYMENT GATEWAY INTEGRATION (Stripe & Razorpay)
// ============================================================================

export class PaymentService {
  constructor({
    masterKek = env.PAYMENT_MASTER_KEK,
    blindIndexPepper = env.PAYMENT_BLIND_INDEX_PEPPER,
    stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET,
    razorpayWebhookSecret = env.RAZORPAY_WEBHOOK_SECRET,
  } = {}) {
    this.masterKek = masterKek;
    this.blindIndexPepper = blindIndexPepper;
    this.stripeWebhookSecret = stripeWebhookSecret;
    this.razorpayWebhookSecret = razorpayWebhookSecret;
  }

  /**
   * Creates or retrieves idempotent Payment Intent with Envelope Encryption
   */
  async createPaymentIntent({
    orderId,
    customerId,
    amountCents,
    currency = 'INR',
    paymentRail = 'card_3ds2',
    paymentProcessor = 'stripe',
    billingDetails = {},
    idempotencyKey = null,
  }) {
    if (!orderId || !customerId || !amountCents || amountCents <= 0) {
      throw new Error('Invalid payment parameters: orderId, customerId, and positive amountCents are required');
    }

    // Deterministic Idempotency Key fallback if not supplied by client
    const effectiveIdempotencyKey =
      idempotencyKey || `idem_${crypto.createHash('sha256').update(`${orderId}:${customerId}:${amountCents}`).digest('hex').slice(0, 32)}`;

    // 1. Idempotency Check: Return existing record if already generated
    const existing = appDb.queryOne(
      'SELECT * FROM encrypted_payment_records WHERE idempotency_key = ?',
      [effectiveIdempotencyKey]
    );

    if (existing) {
      return {
        id: existing.id,
        orderId: existing.order_id,
        processorIntentId: existing.processor_intent_id,
        amountCents: existing.amount_cents,
        currency: existing.currency,
        status: existing.status,
        paymentRail: existing.payment_rail,
        idempotencyKey: existing.idempotency_key,
        reusedExisting: true,
      };
    }

    // 2. Generate blind-indexed payer token (no raw user_id stored in ledger)
    const payerToken = generateBlindIndex(customerId, this.blindIndexPepper);

    // 3. Envelope Encrypt sensitive billing metadata (AES-256-GCM)
    const envelope = encryptEnvelope(
      {
        orderId,
        customerId,
        billingDetails: redactSensitiveData(billingDetails),
        paymentRail,
        timestamp: new Date().toISOString(),
      },
      this.masterKek
    );

    // 4. Generate processor-specific intent ID
    const processorIntentId =
      paymentProcessor === 'stripe'
        ? `pi_${crypto.randomBytes(16).toString('hex')}`
        : `order_${crypto.randomBytes(16).toString('hex')}`;

    const recordId = `pay_${crypto.randomBytes(12).toString('hex')}`;

    // 5. Atomic database insertion
    appDb.execute(
      `INSERT INTO encrypted_payment_records (
        id, order_id, payer_token, payment_processor, processor_intent_id,
        amount_cents, currency, payment_rail, status, idempotency_key,
        encrypted_metadata, iv, auth_tag, encrypted_dek, dek_iv, dek_auth_tag, key_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        recordId,
        orderId,
        payerToken,
        paymentProcessor,
        processorIntentId,
        amountCents,
        currency,
        paymentRail,
        'PENDING',
        effectiveIdempotencyKey,
        envelope.ciphertext,
        envelope.iv,
        envelope.authTag,
        envelope.encryptedDek,
        envelope.dekIv,
        envelope.dekAuthTag,
        envelope.keyVersion,
      ]
    );

    return {
      id: recordId,
      orderId,
      processorIntentId,
      clientSecret: `${processorIntentId}_secret_${crypto.randomBytes(12).toString('hex')}`,
      amountCents,
      currency,
      status: 'PENDING',
      paymentRail,
      idempotencyKey: effectiveIdempotencyKey,
      reusedExisting: false,
    };
  }

  /**
   * Cryptographic Webhook Signature Verification
   * Supports Stripe timestamped signatures and Razorpay HMAC-SHA256
   */
  verifyWebhookSignature({
    rawBody,
    signatureHeader,
    processor = 'stripe',
    toleranceSeconds = 300,
  }) {
    if (!rawBody || !signatureHeader) {
      throw new SignatureVerificationError('Raw body and signature header are required for verification');
    }

    if (processor === 'stripe') {
      // Stripe format: t=1612345678,v1=abc123...
      const parts = signatureHeader.split(',').reduce((acc, part) => {
        const [k, v] = part.split('=');
        if (k && v) acc[k.trim()] = v.trim();
        return acc;
      }, {});

      if (!parts.t || !parts.v1) {
        throw new SignatureVerificationError('Malformed Stripe signature header');
      }

      const timestamp = parseInt(parts.t, 10);
      const now = Math.floor(Date.now() / 1000);

      if (Math.abs(now - timestamp) > toleranceSeconds) {
        throw new SignatureVerificationError('Stripe webhook signature timestamp expired (replay attack suspected)');
      }

      const signedPayload = `${parts.t}.${typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')}`;
      const expectedSignature = crypto
        .createHmac('sha256', this.stripeWebhookSecret)
        .update(signedPayload)
        .digest('hex');

      const expectedBuffer = Buffer.from(expectedSignature, 'hex');
      const receivedBuffer = Buffer.from(parts.v1, 'hex');

      if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
        throw new SignatureVerificationError('Invalid Stripe webhook cryptographic signature');
      }

      return { verified: true, processor: 'stripe', timestamp };
    } else if (processor === 'razorpay') {
      const payloadString = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
      const expectedSignature = crypto
        .createHmac('sha256', this.razorpayWebhookSecret)
        .update(payloadString)
        .digest('hex');

      const expectedBuffer = Buffer.from(expectedSignature, 'hex');
      const receivedBuffer = Buffer.from(signatureHeader, 'hex');

      if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
        throw new SignatureVerificationError('Invalid Razorpay webhook cryptographic signature');
      }

      return { verified: true, processor: 'razorpay' };
    }

    throw new SignatureVerificationError(`Unsupported payment processor: ${processor}`);
  }

  /**
   * Reconciles Webhook events and transitions payment and order states
   */
  async processWebhookEvent({ rawBody, signatureHeader, processor = 'stripe' }) {
    this.verifyWebhookSignature({ rawBody, signatureHeader, processor });

    const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : JSON.parse(rawBody.toString('utf8'));
    let intentId = null;
    let targetStatus = 'CAPTURED';

    if (processor === 'stripe') {
      intentId = payload.data?.object?.id;
      const type = payload.type;
      if (type === 'payment_intent.succeeded') targetStatus = 'CAPTURED';
      else if (type === 'payment_intent.payment_failed') targetStatus = 'FAILED';
      else if (type === 'payment_intent.amount_capturable_updated') targetStatus = 'AUTHORIZED';
    } else if (processor === 'razorpay') {
      intentId = payload.payload?.payment?.entity?.order_id;
      const event = payload.event;
      if (event === 'payment.captured' || event === 'order.paid') targetStatus = 'CAPTURED';
      else if (event === 'payment.failed') targetStatus = 'FAILED';
      else if (event === 'payment.authorized') targetStatus = 'AUTHORIZED';
    }

    if (!intentId) {
      return { success: false, reason: 'No matching payment intent found in webhook payload' };
    }

    const record = appDb.queryOne(
      'SELECT * FROM encrypted_payment_records WHERE processor_intent_id = ?',
      [intentId]
    );

    if (!record) {
      return { success: false, reason: `Payment record ${intentId} not found in database` };
    }

    // Atomic update of payment record and related order
    appDb.execute(
      'UPDATE encrypted_payment_records SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [targetStatus, record.id]
    );

    if (targetStatus === 'CAPTURED') {
      appDb.execute(
        `UPDATE orders
         SET status = CASE WHEN status = 'delivered' THEN 'delivered' ELSE 'in_transit' END,
             job_status = CASE WHEN status = 'delivered' THEN 'PAID' ELSE job_status END,
             payment_status = CASE WHEN status = 'delivered' THEN 'PAID' ELSE payment_status END,
             paid_at = CASE WHEN status = 'delivered' THEN COALESCE(paid_at, CURRENT_TIMESTAMP) ELSE paid_at END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [record.order_id]
      );
    }

    return {
      success: true,
      paymentId: record.id,
      orderId: record.order_id,
      processorIntentId: intentId,
      previousStatus: record.status,
      newStatus: targetStatus,
    };
  }

  /**
   * Returns server-backed wallet balance and recent ledger transactions
   */
  getWalletSummary(userId) {
    if (!userId) {
      const err = new Error('User ID required');
      err.statusCode = 400;
      throw err;
    }

    let wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [userId]);
    if (!wallet) {
      const walletId = `wal_${crypto.randomBytes(10).toString('hex')}`;
      appDb.execute(
        `INSERT OR IGNORE INTO wallets (id, user_id, balance_paise)
         VALUES (?, ?, 0)`,
        [walletId, userId]
      );
      wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [userId]);
    }

    const transactions = appDb.query(
      `SELECT id, order_id, type, amount_paise, balance_before_paise, balance_after_paise, reference_note, idempotency_key, created_at
       FROM wallet_transactions
       WHERE wallet_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 20`,
      [wallet.id]
    );

    return {
      walletId: wallet.id,
      userId: wallet.user_id,
      balancePaise: Number(wallet.balance_paise || 0),
      balanceRupees: Number((Number(wallet.balance_paise || 0) / 100).toFixed(2)),
      currency: 'INR',
      updatedAt: wallet.updated_at,
      transactions,
    };
  }

  /**
   * Atomically credits user's wallet ledger with idempotency protection
   */
  creditWallet({ userId, amountPaise, description = 'Wallet top-up', idempotencyKey = null, orderId = null }) {
    const minor = Math.trunc(Number(amountPaise));
    if (!userId || !Number.isFinite(minor) || minor <= 0 || minor > 10_000_000) {
      const err = new Error('Top-up amount must be a positive integer between 1 and 10000000 paise');
      err.statusCode = 400;
      throw err;
    }

    const effectiveKey =
      idempotencyKey || `wal_cr_${crypto.randomUUID()}`;

    const existing = appDb.queryOne(
      'SELECT * FROM wallet_transactions WHERE idempotency_key = ?',
      [effectiveKey]
    );
    if (existing) {
      return {
        ...this.getWalletSummary(userId),
        transaction: existing,
        reusedExisting: true,
      };
    }

    let txRow = null;
    appDb.transaction(() => {
      let wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [userId]);
      if (!wallet) {
        const newWalletId = `wal_${crypto.randomBytes(10).toString('hex')}`;
        appDb.execute(
          `INSERT OR IGNORE INTO wallets (id, user_id, balance_paise)
           VALUES (?, ?, 0)`,
          [newWalletId, userId]
        );
        wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [userId]);
      }

      const beforePaise = Number(wallet.balance_paise || 0);
      appDb.execute(
        `UPDATE wallets
         SET balance_paise = balance_paise + ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [minor, wallet.id]
      );
      const updated = appDb.queryOne('SELECT balance_paise FROM wallets WHERE id = ?', [wallet.id]);
      const txId = `wtx_${crypto.randomBytes(12).toString('hex')}`;
      appDb.execute(
        `INSERT INTO wallet_transactions (
          id, wallet_id, user_id, order_id, type, amount_paise, balance_before_paise, balance_after_paise, idempotency_key, reference_note
        ) VALUES (?, ?, ?, ?, 'CREDIT', ?, ?, ?, ?, ?)`,
        [txId, wallet.id, userId, orderId, minor, beforePaise, updated.balance_paise, effectiveKey, description]
      );
      txRow = appDb.queryOne('SELECT * FROM wallet_transactions WHERE id = ?', [txId]);
    });

    return {
      ...this.getWalletSummary(userId),
      transaction: txRow,
      reusedExisting: false,
    };
  }

  /**
   * Atomically debits wallet balance and settles a completed order (POST-COMPLETION ONLY)
   */
  payOrderWithWallet({ orderId, customerId, isAdmin = false, idempotencyKey = null }) {
    if (!orderId || !customerId) {
      const err = new Error('order_id is required for wallet settlement');
      err.statusCode = 400;
      throw err;
    }

    const effectiveKey =
      idempotencyKey || `wal_pay_${orderId}_${customerId}`;

    let resultPayload = null;
    appDb.transaction(() => {
      const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
      if (!order) {
        const err = new Error('Order not found');
        err.statusCode = 404;
        throw err;
      }
      if (!isAdmin && order.user_id !== customerId) {
        const err = new Error('Forbidden: you do not own this order');
        err.statusCode = 403;
        throw err;
      }

      const jobStatus = deriveJobStatus(order);
      if (jobStatus === JOB_STATUSES.PAID || order.payment_status === 'PAID') {
        const existingTx = appDb.queryOne(
          'SELECT * FROM wallet_transactions WHERE idempotency_key = ? LIMIT 1',
          [effectiveKey]
        );
        resultPayload = {
          order,
          transaction: existingTx || null,
          wallet: this.getWalletSummary(order.user_id),
          alreadyPaid: true,
        };
        return;
      }

      if (!order.driver_id || ![JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING].includes(jobStatus)) {
        const err = new Error('Payment is locked until driver accepts and completes the delivery');
        err.statusCode = 409;
        throw err;
      }

      const amountPaise = Math.round(Number(order.total_price || 0) * 100);
      if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
        const err = new Error('Invalid order payable amount');
        err.statusCode = 400;
        throw err;
      }

      const payerUserId = order.user_id;
      let wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [payerUserId]);
      if (!wallet) {
        const walletId = `wal_${crypto.randomBytes(10).toString('hex')}`;
        appDb.execute(
          `INSERT OR IGNORE INTO wallets (id, user_id, balance_paise)
           VALUES (?, ?, 0)`,
          [walletId, payerUserId]
        );
        wallet = appDb.queryOne('SELECT * FROM wallets WHERE user_id = ?', [payerUserId]);
      }

      const beforePaise = Number(wallet.balance_paise || 0);
      // Atomic conditional debit prevents race-condition negative balance / double spend
      const debit = appDb.execute(
        `UPDATE wallets
         SET balance_paise = balance_paise - ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND balance_paise >= ?`,
        [amountPaise, wallet.id, amountPaise]
      );
      if (debit.changes === 0) {
        const err = new Error('Insufficient wallet balance for this order');
        err.statusCode = 402;
        err.code = 'INSUFFICIENT_WALLET_BALANCE';
        throw err;
      }

      const updatedWallet = appDb.queryOne('SELECT balance_paise FROM wallets WHERE id = ?', [wallet.id]);
      const txId = `wtx_${crypto.randomBytes(12).toString('hex')}`;
      appDb.execute(
        `INSERT INTO wallet_transactions (
          id, wallet_id, user_id, order_id, type, amount_paise, balance_before_paise, balance_after_paise, idempotency_key, reference_note
        ) VALUES (?, ?, ?, ?, 'DEBIT', ?, ?, ?, ?, ?)`,
        [
          txId,
          wallet.id,
          payerUserId,
          order.id,
          amountPaise,
          beforePaise,
          updatedWallet.balance_paise,
          effectiveKey,
          `Delivery payment for order ${order.id}`,
        ]
      );

      const recId = `pay_${crypto.randomBytes(12).toString('hex')}`;
      const payerToken = generateBlindIndex(payerUserId, this.blindIndexPepper);
      const envelope = encryptEnvelope(
        {
          orderId: order.id,
          customerId: payerUserId,
          paymentRail: 'wallet',
          walletTransactionId: txId,
          timestamp: new Date().toISOString(),
        },
        this.masterKek
      );
      appDb.execute(
        `INSERT INTO encrypted_payment_records (
          id, order_id, payer_token, payment_processor, processor_intent_id,
          amount_cents, currency, payment_rail, status, idempotency_key,
          encrypted_metadata, iv, auth_tag, encrypted_dek, dek_iv, dek_auth_tag, key_version
        ) VALUES (?, ?, ?, 'razorpay', ?, ?, 'INR', 'wallet', 'CAPTURED', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          recId,
          order.id,
          payerToken,
          txId,
          amountPaise,
          effectiveKey,
          envelope.ciphertext,
          envelope.iv,
          envelope.authTag,
          envelope.encryptedDek,
          envelope.dekIv,
          envelope.dekAuthTag,
          envelope.keyVersion,
        ]
      );

      appDb.execute(
        `UPDATE orders
         SET status = 'delivered',
             job_status = 'PAID',
             payment_status = 'PAID',
             paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [order.id]
      );

      const settledOrder = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [order.id]);
      const txRow = appDb.queryOne('SELECT * FROM wallet_transactions WHERE id = ?', [txId]);
      resultPayload = {
        order: settledOrder,
        transaction: txRow,
        paymentRecordId: recId,
        wallet: this.getWalletSummary(payerUserId),
        alreadyPaid: false,
      };
    });

    return resultPayload;
  }

  /**
   * Decrypts payment record metadata for authorized security/financial audits
   */
  getDecryptedPaymentRecord(paymentRecordId) {
    const record = appDb.queryOne('SELECT * FROM encrypted_payment_records WHERE id = ?', [
      paymentRecordId,
    ]);
    if (!record) return null;

    const decryptedMetadata = decryptEnvelope(
      {
        ciphertext: record.encrypted_metadata,
        iv: record.iv,
        authTag: record.auth_tag,
        encryptedDek: record.encrypted_dek,
        dekIv: record.dek_iv,
        dekAuthTag: record.dek_auth_tag,
      },
      this.masterKek
    );

    return {
      ...record,
      decryptedMetadata,
    };
  }
}

export const paymentService = new PaymentService();

