import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../middleware/authenticate.js';
import { marketplaceRateLimiter } from '../middleware/distributedRateLimiter.js';
import { appDb } from '../db/database.js';
import {
  commissionAndLedgerService,
  formatMarketplacePaymentRecord,
  getPlatformCommissionBps,
  MarketplacePaymentError,
} from '../services/payments/commissionAndLedgerService.js';
import { getActivePaymentMode, getPaymentProvider } from '../services/payments/paymentProvider.js';
import { DemoPaymentAdapter } from '../services/payments/demoPaymentAdapter.js';
import { CashfreePaymentAdapter, getLiveCashfreePgConfig } from '../services/payments/cashfreePaymentAdapter.js';

export const marketplacePaymentRouter = Router();

const initiateSchema = z.object({
  order_id: z.string().min(1),
  idempotency_key: z.string().min(1).optional(),
}).strict();

const demoActionSchema = z.object({
  gateway_order_id: z.string().min(1),
  action: z.enum(['SIMULATE_SUCCESS', 'SIMULATE_FAILURE', 'SIMULATE_WEBHOOK_REPLAY']),
  event_id: z.string().min(1).optional(),
}).strict();

const verifySchema = z.object({
  gateway_order_id: z.string().min(1),
}).strict();

const refundSchema = z.object({
  order_id: z.string().min(1),
  reason: z.string().max(240).optional(),
}).strict();

const settlementSchema = z.object({
  settlement_status: z.enum(['PENDING', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSED']),
  settlement_ref: z.string().max(120).optional(),
  failure_reason: z.string().max(240).optional(),
}).strict();

/**
 * GET /api/payments/marketplace/config
 * Safe public/authenticated capability discovery (never leaks secrets)
 */
marketplacePaymentRouter.get('/config', (req, res) => {
  const mode = getActivePaymentMode();
  const commissionBps = getPlatformCommissionBps();
  const liveCfg = getLiveCashfreePgConfig();
  res.json({
    success: true,
    data: {
      paymentMode: mode,
      isDemo: mode === 'DEMO',
      commissionBps,
      commissionPercentage: Number((commissionBps / 100).toFixed(2)),
      easySplitEnabled: String(process.env.CASHFREE_EASY_SPLIT_ENABLED || 'false') === 'true',
      cashfreePgConfigured: liveCfg.ok,
      cashfreeEnv: liveCfg.ok ? liveCfg.config.env : process.env.CASHFREE_PG_ENV || 'sandbox',
    },
  });
});

/**
 * POST /api/payments/marketplace/initiate
 * Server-authoritative checkout session creation via active PaymentProvider (DEMO or Cashfree LIVE).
 * Ignores any client-supplied amount and strictly enforces post-completion order state.
 */
marketplacePaymentRouter.post('/initiate', authenticateToken, marketplaceRateLimiter, async (req, res) => {
  try {
    const rawBody = req.body || {};
    const forbiddenAmountKeys = ['amount', 'amount_paise', 'amount_cents', 'total_price', 'commission_paise', 'driver_share_paise'];
    for (const badKey of forbiddenAmountKeys) {
      if (Object.hasOwn(rawBody, badKey)) {
        return res.status(400).json({
          success: false,
          code: 'AMOUNT_TAMPERING_REJECTED',
          error: `Client-supplied field '${badKey}' is not allowed; checkout amount is strictly server-authoritative.`,
        });
      }
    }

    const parsed = initiateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PAYLOAD',
        error: 'Valid order_id is required to initiate SwiftLoad checkout',
      });
    }

    const provider = getPaymentProvider();
    if (provider.mode === 'LIVE') {
      provider.assertConfigured();
    }

    const idempotencyKey =
      req.headers['idempotency-key'] ||
      req.body?.idempotency_key ||
      `mp_${provider.mode.toLowerCase()}_${parsed.data.order_id}_${req.user.id}`;

    const payment = await commissionAndLedgerService.initiateOrderPayment({
      orderId: parsed.data.order_id,
      customerId: req.user.id || req.user.userId,
      isAdmin: req.user.role === 'admin',
      idempotencyKey: String(idempotencyKey),
      provider,
    });

    res.status(payment.reusedExisting ? 200 : 201).json({
      success: true,
      data: payment,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'MARKETPLACE_INITIATE_ERROR',
      error: err.message,
      ...(err.meta || {}),
    });
  }
});

/**
 * POST /api/payments/marketplace/demo-action
 * Strictly available only when PAYMENT_MODE=DEMO.
 * Triggers signed demo webhook execution through the exact server verification & ledger pipeline.
 */
marketplacePaymentRouter.post('/demo-action', authenticateToken, marketplaceRateLimiter, (req, res) => {
  try {
    const mode = getActivePaymentMode();
    if (mode !== 'DEMO') {
      return res.status(403).json({
        success: false,
        code: 'DEMO_MODE_DISABLED',
        error: 'Simulated demo checkout actions are strictly disabled when PAYMENT_MODE=LIVE',
      });
    }

    const parsed = demoActionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_DEMO_ACTION',
        error: 'gateway_order_id and valid action are required',
      });
    }

    const payment = appDb.queryOne(
      'SELECT * FROM marketplace_payments WHERE gateway_order_id = ?',
      [parsed.data.gateway_order_id]
    );
    if (!payment) {
      return res.status(404).json({ success: false, code: 'PAYMENT_NOT_FOUND', error: 'Payment session not found' });
    }
    if (req.user.role !== 'admin' && payment.customer_id !== req.user.id) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'Cannot control another user payment' });
    }
    if (!payment.is_demo) {
      return res.status(409).json({
        success: false,
        code: 'LIVE_PAYMENT_IMMUTABLE_TO_DEMO',
        error: 'Demo actions cannot mutate non-demo payment records',
      });
    }

    const demoAdapter = new DemoPaymentAdapter();

    if (parsed.data.action === 'SIMULATE_FAILURE') {
      const signed = demoAdapter.buildSignedDemoWebhook({
        gatewayOrderId: payment.gateway_order_id,
        orderAmountRupees: Number((Number(payment.gross_amount_paise) / 100).toFixed(2)),
        status: 'FAILED',
        eventId: parsed.data.event_id || `demo_fail_${payment.gateway_order_id}_${Date.now()}`,
      });
      const verified = demoAdapter.verifyWebhook({
        rawBody: signed.rawBody,
        headers: {
          'x-webhook-signature': signed.signature,
          'x-webhook-timestamp': signed.timestamp,
        },
      });
      const result = commissionAndLedgerService.recordPaymentFailure({
        gatewayOrderId: verified.gatewayOrderId,
        failureReason: verified.failureReason,
        eventKey: verified.eventKey,
        actor: `demo_checkout:${req.user.id}`,
        expectedIsDemo: true,
        rawPayload: verified.rawPayload,
      });
      return res.json({ success: true, data: result.payment, idempotentReplay: result.idempotentReplay });
    }

    // SIMULATE_SUCCESS or SIMULATE_WEBHOOK_REPLAY (uses deterministic replay event_id on replay)
    const replayEventId =
      parsed.data.event_id ||
      (parsed.data.action === 'SIMULATE_WEBHOOK_REPLAY'
        ? `demo_replay_evt_${payment.gateway_order_id}`
        : `demo_success_evt_${payment.gateway_order_id}`);

    const signed = demoAdapter.buildSignedDemoWebhook({
      gatewayOrderId: payment.gateway_order_id,
      orderAmountRupees: Number((Number(payment.gross_amount_paise) / 100).toFixed(2)),
      status: 'SUCCESS',
      eventId: replayEventId,
    });
    const verified = demoAdapter.verifyWebhook({
      rawBody: signed.rawBody,
      headers: {
        'x-webhook-signature': signed.signature,
        'x-webhook-timestamp': signed.timestamp,
      },
    });
    const result = commissionAndLedgerService.recordPaymentSuccess({
      gatewayOrderId: verified.gatewayOrderId,
      gatewayPaymentId: verified.gatewayPaymentId,
      verifiedAmountPaise: verified.verifiedAmountPaise,
      eventKey: verified.eventKey,
      actor: `demo_webhook:${req.user.id}`,
      expectedIsDemo: true,
      rawPayload: verified.rawPayload,
    });

    return res.json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: result.payment,
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'DEMO_ACTION_ERROR',
      error: err.message,
    });
  }
});

/**
 * POST /api/payments/marketplace/verify
 * Authoritative server-side status check (never trusts frontend callbacks alone).
 */
marketplacePaymentRouter.post('/verify', authenticateToken, marketplaceRateLimiter, async (req, res) => {
  try {
    const parsed = verifySchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ success: false, code: 'INVALID_PAYLOAD', error: 'gateway_order_id is required' });
    }

    const payment = appDb.queryOne(
      'SELECT * FROM marketplace_payments WHERE gateway_order_id = ?',
      [parsed.data.gateway_order_id]
    );
    if (!payment) {
      return res.status(404).json({ success: false, code: 'PAYMENT_NOT_FOUND', error: 'Payment not found' });
    }
    if (req.user.role !== 'admin' && payment.customer_id !== req.user.id && payment.driver_id !== req.user.id) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'Unauthorized payment access' });
    }

    const provider = getPaymentProvider(payment.environment);
    const statusCheck = await provider.fetchOrderStatusFromGateway({
      gatewayOrderId: payment.gateway_order_id,
      paymentRecord: payment,
    });

    if (!payment.is_demo && statusCheck.status === 'PAID' && payment.payment_status !== 'PAID') {
      const reconciled = commissionAndLedgerService.recordPaymentSuccess({
        gatewayOrderId: payment.gateway_order_id,
        gatewayPaymentId: statusCheck.gatewayPaymentId || `cf_poll_${payment.gateway_order_id}`,
        verifiedAmountPaise: statusCheck.verifiedAmountPaise,
        eventKey: `cf_poll_${payment.gateway_order_id}_${statusCheck.gatewayPaymentId || 'paid'}`,
        actor: `cashfree_poll:${req.user.id}`,
        expectedIsDemo: false,
        rawPayload: statusCheck,
      });
      return res.json({ success: true, data: reconciled.payment });
    }

    const fresh = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
    return res.json({ success: true, data: formatMarketplacePaymentRecord(fresh) });
  } catch (err) {
    res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'VERIFY_ERROR',
      error: err.message,
    });
  }
});

/**
 * POST /api/payments/marketplace/webhook/cashfree
 * Authenticated webhook receiver for Cashfree PG v2023-08-01 (and signed DEMO replay tests).
 */
marketplacePaymentRouter.post('/webhook/cashfree', async (req, res) => {
  try {
    const mode = getActivePaymentMode();
    const adapter = mode === 'LIVE' ? new CashfreePaymentAdapter() : new DemoPaymentAdapter();
    const rawBody = req.rawBodyBuffer || JSON.stringify(req.body || {});
    const verified = adapter.verifyWebhook({
      rawBody,
      headers: req.headers,
    });

    // In LIVE mode, also double-check authoritative Cashfree PG Order API before marking PAID
    if (mode === 'LIVE' && verified.status === 'SUCCESS') {
      const pgCheck = await adapter.fetchOrderStatusFromGateway({ gatewayOrderId: verified.gatewayOrderId });
      if (pgCheck.status !== 'PAID' || pgCheck.verifiedAmountPaise !== verified.verifiedAmountPaise) {
        throw new MarketplacePaymentError(
          'Cashfree server-side order verification did not confirm PAID status/amount',
          409,
          'CASHFREE_DOUBLE_CHECK_FAILED'
        );
      }
    }

    const result =
      verified.status === 'SUCCESS'
        ? commissionAndLedgerService.recordPaymentSuccess({
            gatewayOrderId: verified.gatewayOrderId,
            gatewayPaymentId: verified.gatewayPaymentId,
            verifiedAmountPaise: verified.verifiedAmountPaise,
            eventKey: verified.eventKey,
            actor: `${adapter.providerName}_webhook`,
            expectedIsDemo: adapter.isDemo,
            rawPayload: verified.rawPayload,
          })
        : commissionAndLedgerService.recordPaymentFailure({
            gatewayOrderId: verified.gatewayOrderId,
            failureReason: verified.failureReason,
            eventKey: verified.eventKey,
            actor: `${adapter.providerName}_webhook`,
            expectedIsDemo: adapter.isDemo,
            rawPayload: verified.rawPayload,
          });

    return res.json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: result.payment,
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'WEBHOOK_ERROR',
      error: err.message,
    });
  }
});

/**
 * POST /api/payments/marketplace/refund
 * Admin-only refund execution reversing driver payout ledger cleanly.
 */
marketplacePaymentRouter.post('/refund', authenticateToken, marketplaceRateLimiter, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_REFUND',
        error: 'Only platform administrators can initiate marketplace refunds',
      });
    }

    const parsed = refundSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ success: false, code: 'INVALID_PAYLOAD', error: 'order_id is required' });
    }

    const provider = getPaymentProvider();
    const result = await commissionAndLedgerService.processRefund({
      orderId: parsed.data.order_id,
      reason: parsed.data.reason || 'Admin initiated refund',
      actor: `admin:${req.user.id}`,
      provider,
    });

    return res.json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      data: result.payment,
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'REFUND_ERROR',
      error: err.message,
    });
  }
});

/**
 * GET /api/payments/marketplace/order/:orderId
 * Retrieves marketplace payment status & audit timeline for authorized order participants only (IDOR protected).
 */
marketplacePaymentRouter.get('/order/:orderId', authenticateToken, (req, res) => {
  try {
    const { orderId } = req.params;
    const order = appDb.queryOne('SELECT id, user_id, driver_id FROM orders WHERE id = ?', [orderId]);
    if (!order) {
      return res.status(404).json({ success: false, code: 'ORDER_NOT_FOUND', error: 'Order not found' });
    }
    const uid = req.user.id || req.user.userId;
    if (req.user.role !== 'admin' && order.user_id !== uid && order.driver_id !== uid) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'Access denied to order payment details' });
    }

    const payment = appDb.queryOne(
      'SELECT * FROM marketplace_payments WHERE internal_order_id = ? ORDER BY created_at DESC LIMIT 1',
      [orderId]
    );
    const events = payment
      ? appDb.query(
          'SELECT id, event_type, from_payment_status, to_payment_status, from_settlement_status, to_settlement_status, actor, is_demo, created_at FROM marketplace_payment_events WHERE payment_id = ? ORDER BY created_at ASC',
          [payment.id]
        )
      : [];

    return res.json({
      success: true,
      data: formatMarketplacePaymentRecord(payment),
      events,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/payments/marketplace/:paymentId/settlement
 * Admin-only settlement status transition (PENDING -> PROCESSING -> SETTLED | FAILED | REVERSED).
 */
marketplacePaymentRouter.post('/:paymentId/settlement', authenticateToken, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_SETTLEMENT_MUTATION',
        error: 'Drivers and customers cannot mutate settlement status',
      });
    }
    const parsed = settlementSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ success: false, code: 'INVALID_PAYLOAD', error: 'Valid settlement_status is required' });
    }
    const updated = commissionAndLedgerService.updateSettlementStatus({
      paymentId: req.params.paymentId,
      nextSettlementStatus: parsed.data.settlement_status,
      settlementRef: parsed.data.settlement_ref || null,
      failureReason: parsed.data.failure_reason || null,
      actor: `admin:${req.user.id}`,
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      success: false,
      code: err.code || 'SETTLEMENT_UPDATE_ERROR',
      error: err.message,
    });
  }
});
