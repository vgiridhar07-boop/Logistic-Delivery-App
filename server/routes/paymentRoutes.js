import { Router } from 'express';
import { paymentService } from '../services/paymentService.js';
import { paymentRateLimiter, validateStrictSchema } from '../middleware/distributedRateLimiter.js';
import { authenticateToken } from '../middleware/authenticate.js';
import { appDb } from '../db/database.js';
import { getActivePaymentMode } from '../services/payments/paymentProvider.js';

export const paymentRouter = Router();

/**
 * POST /api/payments/intent
 * Generates an idempotent payment intent with Envelope Encryption and Blind Indexing
 * Rate-limited to 5 req/min
 */
paymentRouter.post(
  '/intent',
  authenticateToken,
  paymentRateLimiter,
  validateStrictSchema(
    ['order_id', 'amount_cents', 'currency', 'payment_rail', 'payment_processor', 'billing_details', 'idempotency_key'],
    ['order_id', 'amount_cents']
  ),
  async (req, res) => {
    try {
      const {
        order_id,
        amount_cents,
        currency = 'INR',
        payment_rail = 'card_3ds2',
        payment_processor = 'stripe',
        billing_details = {},
        idempotency_key = null,
      } = req.body;

      const customerId = req.user.id || req.user.userId;
      const order = appDb.queryOne(
        'SELECT id, user_id, total_price, gross_amount_paise, driver_id, status, job_status FROM orders WHERE id = ?',
        [order_id]
      );
      if (!order) {
        return res.status(404).json({ success: false, error: 'Order not found' });
      }
      if (req.user.role !== 'admin' && order.user_id !== customerId) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: you do not have permission to initiate payment for this order',
        });
      }

      const authoritativePaise =
        Number.isInteger(order.gross_amount_paise) && order.gross_amount_paise > 0
          ? order.gross_amount_paise
          : Math.round(Number(order.total_price || 0) * 100);
      const clientAmountPaise = Number(amount_cents);
      if (!Number.isInteger(clientAmountPaise) || clientAmountPaise <= 0) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_AMOUNT',
          error: 'amount_cents must be a positive integer in paise',
        });
      }
      if (clientAmountPaise !== authoritativePaise) {
        return res.status(400).json({
          success: false,
          code: 'AMOUNT_TAMPERING_REJECTED',
          error: `Client amount (${clientAmountPaise} paise) does not match authoritative order fare (${authoritativePaise} paise)`,
        });
      }

      const intent = await paymentService.createPaymentIntent({
        orderId: order_id,
        customerId,
        amountCents: authoritativePaise,
        currency,
        paymentRail: payment_rail,
        paymentProcessor: payment_processor,
        billingDetails: billing_details,
        idempotencyKey: idempotency_key,
      });

      res.status(intent.reusedExisting ? 200 : 201).json({
        success: true,
        data: intent,
      });
    } catch (err) {
      res.status(err.statusCode || 400).json({ success: false, error: err.message });
    }
  }
);

/**
 * GET /api/payments/wallet
 * Retrieves current user's server-backed wallet balance and recent ledger entries
 */
paymentRouter.get('/wallet', authenticateToken, (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const summary = paymentService.getWalletSummary(userId);
    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/payments/wallet/topup
 * Credits authenticated user's wallet ledger atomically (admin or non-production testing)
 */
paymentRouter.post('/wallet/topup', authenticateToken, paymentRateLimiter, (req, res) => {
  try {
    const isDemoAllowed = getActivePaymentMode() === 'DEMO' && process.env.NODE_ENV !== 'production';
    if (req.user.role !== 'admin' && !isDemoAllowed) {
      return res.status(403).json({
        success: false,
        code: 'WALLET_TOPUP_DEMO_OR_ADMIN_ONLY',
        error: 'Direct wallet self-topup is restricted to DEMO mode or administrators; use verified gateway settlement in LIVE/production mode.',
      });
    }
    const targetUserId =
      req.user.role === 'admin' && req.body?.user_id ? String(req.body.user_id) : req.user.id || req.user.userId;
    const rawPaise =
      req.body?.amount_paise !== undefined
        ? Number(req.body.amount_paise)
        : Math.round(Number(req.body?.amount_rupees || 0) * 100);
    const result = paymentService.creditWallet({
      userId: targetUserId,
      amountPaise: rawPaise,
      description: req.body?.description || 'Wallet top-up',
      idempotencyKey: req.headers['idempotency-key'] || req.body?.idempotency_key || null,
    });
    res.status(result.reusedExisting ? 200 : 201).json({ success: true, data: result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/payments/wallet/pay
 * Atomically debits user's wallet balance and settles a completed order (POST-COMPLETION ONLY)
 */
paymentRouter.post('/wallet/pay', authenticateToken, paymentRateLimiter, (req, res) => {
  try {
    const customerId = req.user.id || req.user.userId;
    const orderId = req.body?.order_id;
    const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotency_key || null;
    const result = paymentService.payOrderWithWallet({
      orderId,
      customerId,
      isAdmin: req.user.role === 'admin',
      idempotencyKey,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/payments/webhook
 * Handles asynchronous payment processor webhook reconciliation with cryptographic signature checks
 */
paymentRouter.post('/webhook', async (req, res) => {
  try {
    const signatureHeader = req.headers['stripe-signature'] || req.headers['x-razorpay-signature'];
    const processor = req.headers['stripe-signature'] ? 'stripe' : 'razorpay';

    if (!signatureHeader) {
      return res.status(400).json({ success: false, error: 'Missing webhook signature header' });
    }

    const rawBody = Buffer.isBuffer(req.rawBodyBuffer)
      ? req.rawBodyBuffer.toString('utf8')
      : typeof req.rawBody === 'string'
        ? req.rawBody
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body ?? {});

    const result = await paymentService.processWebhookEvent({
      rawBody,
      signatureHeader,
      processor,
    });

    res.json({ success: true, reconciliation: result });
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/payments/record/:id
 * Retrieves payment status and audit metadata (only owner or admin)
 */
paymentRouter.get('/record/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const record = paymentService.getDecryptedPaymentRecord(id);

    if (!record) {
      return res.status(404).json({ success: false, error: 'Payment record not found' });
    }

    const order = appDb.queryOne('SELECT user_id FROM orders WHERE id = ?', [record.order_id]);
    const isAdmin = req.user.role === 'admin';
    const isOrderOwner = Boolean(order && order.user_id === req.user.id);
    if (!isAdmin && !isOrderOwner) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: you do not have permission to access this payment record',
      });
    }

    // Role check: Only admin can see decrypted metadata, otherwise return sanitized record
    if (!isAdmin) {
      delete record.decryptedMetadata;
      delete record.encrypted_dek;
      delete record.dek_iv;
      delete record.dek_auth_tag;
    }

    res.json({ success: true, data: record });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

