import crypto from 'node:crypto';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';
import { upiKmsService } from './upiKmsService.js';
import {
  JOB_STATUSES,
  deriveJobStatus,
  normalizeDriverUpiTarget,
} from '../../src/utils/upiValidation.js';

export class UpiPaymentError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'UpiPaymentError';
    this.statusCode = statusCode;
  }
}

class UpiService {
  constructor() {
    this.merchantVpa = env.UPI_MERCHANT_VPA;
    this.merchantName = env.UPI_MERCHANT_NAME;
    this.merchantCode = env.UPI_MERCHANT_CODE;
    this.webhookSecret = env.UPI_WEBHOOK_SECRET;

    // In-memory registry for Server-Sent Events (SSE) connections
    this.sseClients = new Map();
  }

  /**
   * DEPRECATED: Direct-to-driver UPI intent creation has been replaced by SwiftLoad Marketplace Checkout.
   */
  async initiateTransaction() {
    const err = new UpiPaymentError(
      'Direct-to-driver UPI intents are deprecated. Use commissionAndLedgerService.initiateOrderPayment instead.',
      410
    );
    err.code = 'DIRECT_DRIVER_UPI_DEPRECATED';
    throw err;
  }

  /**
   * Dispatches a VPA Collect Request with Zero-Knowledge Encrypted Payload
   */
  async initiateVpaCollect({ transactionId, userId, encryptedPayload, blindIndex }) {
    if (!transactionId || !encryptedPayload) {
      throw new UpiPaymentError('transactionId and encryptedPayload are required');
    }

    // Validate that the request does not leak unencrypted plaintext VPAs
    if (typeof encryptedPayload === 'string' && encryptedPayload.includes('@')) {
      throw new UpiPaymentError('Security Violation: Raw plaintext VPA received. Client must use Zero-Knowledge encryption', 400);
    }

    const { wrappedKey, iv, ciphertext, authTag } = encryptedPayload;
    if (!wrappedKey || !iv || !ciphertext || !authTag) {
      throw new UpiPaymentError('Malformed zero-knowledge payload: wrappedKey, iv, ciphertext, and authTag are required', 400);
    }

    const txn = appDb.queryOne('SELECT * FROM upi_transactions WHERE id = ?', [transactionId]);
    if (!txn) {
      throw new UpiPaymentError('Transaction not found', 404);
    }

    if (txn.user_id !== userId) {
      throw new UpiPaymentError('Unauthorized access to transaction', 403);
    }

    if (['CAPTURED', 'FAILED', 'EXPIRED'].includes(txn.status)) {
      throw new UpiPaymentError(`Cannot initiate collect on transaction in ${txn.status} state`, 400);
    }

    // Check expiration
    if (new Date() > new Date(txn.expires_at)) {
      appDb.execute("UPDATE upi_transactions SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [transactionId]);
      throw new UpiPaymentError('Transaction has expired (5 minute window exceeded)', 410);
    }

    // Update transaction to AWAITING_USER_APPROVAL
    appDb.execute(
      `UPDATE upi_transactions 
       SET status = 'AWAITING_USER_APPROVAL',
           encrypted_vpa_payload = ?,
           payer_vpa_blind_index = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [JSON.stringify(encryptedPayload), blindIndex || null, transactionId]
    );

    const updated = appDb.queryOne('SELECT * FROM upi_transactions WHERE id = ?', [transactionId]);

    // Push real-time SSE update
    this.broadcastUpdate(transactionId, {
      status: 'AWAITING_USER_APPROVAL',
      message: 'Collect request pushed to user UPI app. Awaiting authorization.',
      transactionRef: txn.transaction_ref,
      expiresAt: txn.expires_at,
    });

    return this.formatTransactionResponse(updated);
  }

  /**
   * Retrieves current transaction state with automatic expiration check
   */
  getTransactionStatus(transactionId) {
    const txn = appDb.queryOne('SELECT * FROM upi_transactions WHERE id = ?', [transactionId]);
    if (!txn) {
      throw new UpiPaymentError('Transaction not found', 404);
    }

    // Check 5-minute expiration
    if (['INITIATED', 'AWAITING_USER_APPROVAL', 'PROCESSING_AT_BANK'].includes(txn.status)) {
      if (new Date() > new Date(txn.expires_at)) {
        appDb.execute("UPDATE upi_transactions SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [transactionId]);
        txn.status = 'EXPIRED';
        this.broadcastUpdate(transactionId, { status: 'EXPIRED', message: 'Transaction window expired' });
      }
    }

    return this.formatTransactionResponse(txn);
  }

  /**
   * Cryptographically verifies and reconciles an upstream UPI gateway webhook
   */
  async processWebhook({ rawBody, signature, idempotencyKey = null }) {
    if (!rawBody || !signature) {
      throw new UpiPaymentError('Missing webhook body or signature', 400);
    }

    // 1. Constant-time HMAC-SHA256 signature verification
    const expectedSignature = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');

    const expectedBuffer = Buffer.from(expectedSignature, 'utf8');
    const receivedBuffer = Buffer.from(signature, 'utf8');

    if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
      throw new UpiPaymentError('Invalid cryptographic webhook signature', 401);
    }

    const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const {
      transaction_ref,
      amount_cents,
      status,
      npci_rrn = `RRN${Date.now()}`,
      response_code = '00',
      timestamp = Date.now(),
    } = payload;

    // 2. Replay Window Verification
    const driftMs = Math.abs(Date.now() - Number(timestamp));
    if (driftMs > 300000) {
      throw new UpiPaymentError('Webhook rejected: Timestamp drift exceeds 300 seconds', 400);
    }

    // 3. Locate Transaction
    const txn = appDb.queryOne('SELECT * FROM upi_transactions WHERE transaction_ref = ?', [transaction_ref]);
    if (!txn) {
      throw new UpiPaymentError(`No transaction found for reference ${transaction_ref}`, 404);
    }

    // 4. Exact Settlement Amount Check
    if (Number(amount_cents) !== Number(txn.amount_cents)) {
      throw new UpiPaymentError(
        `Critical Security Alert: Settled amount mismatch (${amount_cents} vs expected ${txn.amount_cents})`,
        400
      );
    }

    // 5. Atomic Order & Payment State Transition
    const newStatus = status === 'SUCCESS' ? 'CAPTURED' : 'FAILED';
    const failureReason = newStatus === 'FAILED' ? payload.failure_reason || 'Bank decline' : null;

    appDb.transaction(() => {
      appDb.execute(
        `UPDATE upi_transactions 
         SET status = ?,
             npci_rrn = ?,
             npci_response_code = ?,
             failure_reason = ?,
             settled_at = CASE WHEN ? = 'CAPTURED' THEN CURRENT_TIMESTAMP ELSE NULL END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [newStatus, npci_rrn, response_code, failureReason, newStatus, txn.id]
      );

      // If captured, advance completed order to PAID
      if (newStatus === 'CAPTURED') {
        appDb.execute(
          `UPDATE orders
           SET status = 'delivered',
               job_status = 'PAID',
               payment_status = 'PAID',
               paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [txn.order_id]
        );
      }
    });

    const updated = appDb.queryOne('SELECT * FROM upi_transactions WHERE id = ?', [txn.id]);

    // 6. Broadcast Real-Time SSE Notification
    this.broadcastUpdate(txn.id, {
      status: newStatus,
      npciRrn: npci_rrn,
      npciResponseCode: response_code,
      transactionRef: txn.transaction_ref,
      orderId: txn.order_id,
      amountCents: txn.amount_cents,
      settledAt: updated.settled_at,
    });

    return {
      success: true,
      transactionId: txn.id,
      status: newStatus,
      npciRrn: npci_rrn,
    };
  }

  /**
   * DISABLED: Client-side confirmation of PAID state is strictly blocked.
   */
  confirmPaymentCompleted() {
    const err = new UpiPaymentError(
      'Forbidden: client-side payment confirmation is disabled. Use verified SwiftLoad marketplace webhooks/status checks.',
      403
    );
    err.code = 'CLIENT_CONFIRM_PAID_DISABLED';
    throw err;
  }

  /**
   * DEPRECATED: Legacy UPI simulate-capture is disabled in favor of DemoPaymentAdapter.
   */
  async simulateCapture() {
    const err = new UpiPaymentError(
      'Legacy UPI simulateCapture is deprecated. Use DemoPaymentAdapter via /api/payments/marketplace/demo-action.',
      410
    );
    err.code = 'LEGACY_UPI_SIMULATION_DEPRECATED';
    throw err;
  }

  /**
   * Registers a client for Server-Sent Events (SSE) live updates
   */
  registerSseClient(transactionId, res) {
    if (!this.sseClients.has(transactionId)) {
      this.sseClients.set(transactionId, new Set());
    }
    const clients = this.sseClients.get(transactionId);
    clients.add(res);

    // Initial keepalive handshake
    res.write(`data: ${JSON.stringify({ event: 'CONNECTED', transactionId, timestamp: Date.now() })}\n\n`);

    res.on('close', () => {
      clients.delete(res);
      if (clients.size === 0) {
        this.sseClients.delete(transactionId);
      }
    });
  }

  /**
   * Broadcasts a real-time event to all connected SSE clients for a transaction
   */
  broadcastUpdate(transactionId, data) {
    const clients = this.sseClients.get(transactionId);
    if (!clients || clients.size === 0) return;

    const message = `data: ${JSON.stringify({ ...data, timestamp: Date.now() })}\n\n`;
    for (const res of clients) {
      try {
        res.write(message);
      } catch {
        clients.delete(res);
      }
    }
  }

  /**
   * Formats sanitized transaction response with app deep links
   */
  formatTransactionResponse(record) {
    const intentUri = record.upi_intent_uri;
    const urlObj = new URL(intentUri);
    const search = urlObj.search;

    return {
      transactionId: record.id,
      orderId: record.order_id,
      transactionRef: record.transaction_ref,
      payeeVpa: record.payee_vpa || urlObj.searchParams.get('pa') || '',
      payeeName: record.payee_name || urlObj.searchParams.get('pn') || '',
      amountCents: record.amount_cents,
      amountRupees: (record.amount_cents / 100).toFixed(2),
      currency: record.currency,
      status: record.status,
      expiresAt: record.expires_at,
      upiIntentUri: intentUri,
      npciRrn: record.npci_rrn,
      npciResponseCode: record.npci_response_code,
      deepLinks: {
        universal: intentUri,
        gpay: `tez://upi/pay${search}`,
        phonepe: `phonepe://pay${search}`,
        paytm: `paytmmp://pay${search}`,
        bhim: `bhim://pay${search}`,
        cred: `credpay://upi/pay${search}`,
        amazonpay: `amazonpay://upi/pay${search}`,
        whatsapp: `whatsapp://pay${search}`,
      },
    };
  }
}

export const upiService = new UpiService();
