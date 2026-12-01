import crypto from 'node:crypto';
import { appDb } from '../../db/database.js';
import { JOB_STATUSES, deriveJobStatus } from '../../../src/utils/upiValidation.js';

export class MarketplacePaymentError extends Error {
  constructor(message, statusCode = 400, code = 'MARKETPLACE_PAYMENT_ERROR', meta = {}) {
    super(message);
    this.name = 'MarketplacePaymentError';
    this.statusCode = statusCode;
    this.code = code;
    this.meta = meta;
  }
}

export const PAYMENT_STATUSES = Object.freeze({
  UNPAID: 'UNPAID',
  INITIATED: 'INITIATED',
  PAID: 'PAID',
  FAILED: 'FAILED',
  REFUND_PENDING: 'REFUND_PENDING',
  REFUNDED: 'REFUNDED',
});

export const SETTLEMENT_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SETTLED: 'SETTLED',
  FAILED: 'FAILED',
  REVERSED: 'REVERSED',
});

export const PAYMENT_STATE_TRANSITIONS = Object.freeze({
  UNPAID: ['INITIATED'],
  INITIATED: ['PAID', 'FAILED'],
  FAILED: ['INITIATED'],
  PAID: ['REFUND_PENDING'],
  REFUND_PENDING: ['REFUNDED', 'PAID'],
  REFUNDED: [],
});

export const SETTLEMENT_STATE_TRANSITIONS = Object.freeze({
  PENDING: ['PROCESSING', 'FAILED', 'REVERSED'],
  PROCESSING: ['SETTLED', 'FAILED', 'REVERSED'],
  FAILED: ['PROCESSING', 'REVERSED'],
  SETTLED: ['REVERSED'],
  REVERSED: [],
});

export function getPlatformCommissionBps() {
  const raw = process.env.PLATFORM_COMMISSION_BPS;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return 1000; // Default 10.00% (1000 bps)
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10000) {
    throw new MarketplacePaymentError(
      `Invalid PLATFORM_COMMISSION_BPS '${raw}'. Expected integer between 0 and 10000.`,
      500,
      'INVALID_COMMISSION_CONFIG'
    );
  }
  return parsed;
}

export function isPaymentStateTransitionAllowed(fromStatus, toStatus) {
  const allowed = PAYMENT_STATE_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function isSettlementStateTransitionAllowed(fromStatus, toStatus) {
  const allowed = SETTLEMENT_STATE_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

/**
 * Exact integer-paise commission calculation with BigInt half-up rounding and zero drift.
 * Invariant: commissionPaise + driverSharePaise === grossPaise ALWAYS.
 */
export function calculateCommissionSplit(grossPaise, commissionBps = getPlatformCommissionBps()) {
  if (typeof grossPaise !== 'number' || !Number.isInteger(grossPaise) || grossPaise <= 0) {
    throw new MarketplacePaymentError(
      'grossPaise must be a strictly positive integer',
      400,
      'INVALID_GROSS_AMOUNT'
    );
  }
  if (typeof commissionBps !== 'number' || !Number.isInteger(commissionBps) || commissionBps < 0 || commissionBps > 10000) {
    throw new MarketplacePaymentError(
      'commissionBps must be an integer between 0 and 10000',
      400,
      'INVALID_COMMISSION_BPS'
    );
  }

  const grossBig = BigInt(grossPaise);
  const bpsBig = BigInt(commissionBps);
  // Standard half-up integer rounding in basis points (denominator 10000)
  const rawCommissionBig = (grossBig * bpsBig + 5000n) / 10000n;
  const clampedCommissionBig = rawCommissionBig > grossBig ? grossBig : rawCommissionBig;
  const driverShareBig = grossBig - clampedCommissionBig;

  const commissionPaise = Number(clampedCommissionBig);
  const driverSharePaise = Number(driverShareBig);

  return {
    grossPaise,
    commissionBps,
    commissionPaise,
    driverSharePaise,
    commissionPercentage: Number((commissionBps / 100).toFixed(2)),
  };
}

/**
 * Builds Cashfree Easy Split `order_splits` payload for verified split-eligible driver vendors.
 */
export function buildEasySplitPayload({ internalOrderId, driverRecord, driverSharePaise }) {
  if (!driverRecord || !driverRecord.vendor_id || !Number(driverRecord.split_eligible)) {
    return {
      eligible: false,
      vendorId: driverRecord?.vendor_id || null,
      reason: 'Driver vendor is not Easy Split approved/eligible yet',
      payload: null,
    };
  }

  if (driverSharePaise <= 0) {
    return {
      eligible: false,
      vendorId: driverRecord.vendor_id,
      reason: 'Driver share must be positive for Easy Split',
      payload: null,
    };
  }

  return {
    eligible: true,
    vendorId: driverRecord.vendor_id,
    reason: null,
    payload: {
      order_splits: [
        {
          vendor_id: driverRecord.vendor_id,
          amount: Number((driverSharePaise / 100).toFixed(2)),
          tags: {
            internal_order_id: String(internalOrderId),
            driver_id: String(driverRecord.id),
          },
        },
      ],
    },
  };
}

export function formatMarketplacePaymentRecord(row) {
  if (!row) return null;
  let easySplitPayload = null;
  if (row.easy_split_payload_json) {
    try {
      easySplitPayload = JSON.parse(row.easy_split_payload_json);
    } catch {
      easySplitPayload = null;
    }
  }
  return {
    id: row.id,
    internalOrderId: row.internal_order_id,
    customerId: row.customer_id,
    driverId: row.driver_id,
    gatewayProvider: row.gateway_provider,
    gatewayOrderId: row.gateway_order_id,
    paymentSessionId: row.payment_session_id,
    gatewayPaymentId: row.gateway_payment_id,
    grossAmountPaise: Number(row.gross_amount_paise),
    grossAmountRupees: Number((Number(row.gross_amount_paise) / 100).toFixed(2)),
    commissionBps: Number(row.commission_bps),
    commissionPaise: Number(row.commission_paise),
    commissionRupees: Number((Number(row.commission_paise) / 100).toFixed(2)),
    driverSharePaise: Number(row.driver_share_paise),
    driverShareRupees: Number((Number(row.driver_share_paise) / 100).toFixed(2)),
    currency: row.currency,
    vendorId: row.vendor_id || null,
    easySplitPayload,
    paymentStatus: row.payment_status,
    settlementStatus: row.settlement_status,
    refundStatus: row.refund_status,
    refundId: row.refund_id || null,
    refundAmountPaise: Number(row.refund_amount_paise || 0),
    failureReason: row.failure_reason || null,
    isDemo: Boolean(row.is_demo),
    environment: row.environment,
    idempotencyKey: row.idempotency_key,
    initiatedAt: row.initiated_at,
    paidAt: row.paid_at,
    settledAt: row.settled_at,
    refundedAt: row.refunded_at,
  };
}

export class CommissionAndLedgerService {
  /**
   * Initiates a marketplace payment record bound strictly to the DB order's authoritative amount.
   */
  async initiateOrderPayment({
    orderId,
    customerId,
    isAdmin = false,
    idempotencyKey,
    provider,
  }) {
    if (!orderId || typeof orderId !== 'string') {
      throw new MarketplacePaymentError('order_id is required', 400, 'MISSING_ORDER_ID');
    }
    if (!idempotencyKey || typeof idempotencyKey !== 'string') {
      throw new MarketplacePaymentError('Idempotency-Key header is required', 400, 'MISSING_IDEMPOTENCY_KEY');
    }

    const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!order) {
      throw new MarketplacePaymentError('Order not found', 404, 'ORDER_NOT_FOUND');
    }
    if (!isAdmin && order.user_id !== customerId) {
      throw new MarketplacePaymentError('Forbidden: order belongs to another user', 403, 'FORBIDDEN_ORDER_ACCESS');
    }

    const jobStatus = deriveJobStatus(order);
    if (
      order.marketplace_payment_status === PAYMENT_STATUSES.PAID ||
      order.payment_status === 'PAID' ||
      jobStatus === JOB_STATUSES.PAID
    ) {
      throw new MarketplacePaymentError('Order has already been paid', 409, 'ORDER_ALREADY_PAID');
    }
    if (![JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING].includes(jobStatus)) {
      throw new MarketplacePaymentError(
        `Payment is locked until the ride is completed (current status: ${jobStatus})`,
        409,
        'PAYMENT_LOCKED_UNTIL_COMPLETION'
      );
    }
    if (!order.driver_id) {
      throw new MarketplacePaymentError('Order has no assigned driver', 409, 'MISSING_ASSIGNED_DRIVER');
    }

    // Reuse existing idempotent initiation in the same mode/environment
    const existingByIdemp = appDb.queryOne(
      'SELECT * FROM marketplace_payments WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existingByIdemp) {
      if (existingByIdemp.internal_order_id !== orderId || existingByIdemp.customer_id !== order.user_id) {
        throw new MarketplacePaymentError(
          'Idempotency key already used for a different order or customer',
          409,
          'IDEMPOTENCY_KEY_CONFLICT'
        );
      }
      if (existingByIdemp.environment !== provider.mode) {
        throw new MarketplacePaymentError(
          `Idempotency key belongs to ${existingByIdemp.environment} mode, cannot reuse in ${provider.mode} mode`,
          409,
          'ENVIRONMENT_MISMATCH'
        );
      }
      return {
        ...formatMarketplacePaymentRecord(existingByIdemp),
        reusedExisting: true,
      };
    }

    // If an active INITIATED payment already exists for this order in this environment, reuse it
    const existingActive = appDb.queryOne(
      `SELECT * FROM marketplace_payments
       WHERE internal_order_id = ? AND environment = ? AND payment_status = 'INITIATED'
       ORDER BY created_at DESC LIMIT 1`,
      [orderId, provider.mode]
    );
    if (existingActive) {
      return {
        ...formatMarketplacePaymentRecord(existingActive),
        reusedExisting: true,
      };
    }

    const grossPaise =
      Number(order.gross_amount_paise) > 0
        ? Number(order.gross_amount_paise)
        : Math.round(Number(order.total_price || 0) * 100);
    if (!Number.isInteger(grossPaise) || grossPaise <= 0) {
      throw new MarketplacePaymentError('Order has invalid payable amount', 400, 'INVALID_ORDER_AMOUNT');
    }

    const split = calculateCommissionSplit(grossPaise);

    const customerRecord = appDb.queryOne('SELECT id, name, email, phone, phone_number FROM users WHERE id = ?', [
      order.user_id,
    ]);
    const driverRecord = appDb.queryOne(
      'SELECT id, name, vendor_id, kyc_status, split_eligible, payout_bank_status FROM users WHERE id = ?',
      [order.driver_id]
    );
    const easySplit = buildEasySplitPayload({
      internalOrderId: orderId,
      driverRecord,
      driverSharePaise: split.driverSharePaise,
    });

    const paymentId = `mpay_${crypto.randomUUID()}`;
    const gatewaySession = await provider.createOrder({
      paymentId,
      internalOrderId: orderId,
      grossAmountPaise: split.grossPaise,
      currency: 'INR',
      customer: customerRecord,
      driverVendor: driverRecord,
      easySplit,
      idempotencyKey,
    });

    const isDemoInt = provider.isDemo ? 1 : 0;
    const environment = provider.mode;

    appDb.transaction(() => {
      const freshOrder = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
      const prevStatus = freshOrder.marketplace_payment_status || 'UNPAID';
      if (!isPaymentStateTransitionAllowed(prevStatus, PAYMENT_STATUSES.INITIATED)) {
        throw new MarketplacePaymentError(
          `Cannot initiate payment from order state ${prevStatus}`,
          409,
          'INVALID_PAYMENT_STATE_TRANSITION'
        );
      }

      appDb.execute(
        `INSERT INTO marketplace_payments (
          id, internal_order_id, customer_id, driver_id, gateway_provider,
          gateway_order_id, payment_session_id, gross_amount_paise, commission_bps,
          commission_paise, driver_share_paise, currency, vendor_id, easy_split_payload_json,
          payment_status, settlement_status, refund_status, is_demo, environment, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, 'INITIATED', 'PENDING', 'NONE', ?, ?, ?)`,
        [
          paymentId,
          orderId,
          order.user_id,
          order.driver_id,
          provider.providerName,
          gatewaySession.gatewayOrderId,
          gatewaySession.paymentSessionId,
          split.grossPaise,
          split.commissionBps,
          split.commissionPaise,
          split.driverSharePaise,
          easySplit.vendorId || null,
          easySplit.payload ? JSON.stringify(easySplit.payload) : null,
          isDemoInt,
          environment,
          idempotencyKey,
        ]
      );

      appDb.execute(
        `UPDATE orders
         SET gross_amount_paise = ?,
             commission_paise = ?,
             driver_share_paise = ?,
             marketplace_payment_status = 'INITIATED',
             payment_status = CASE WHEN payment_status = 'PAID' THEN 'PAID' ELSE 'PAYMENT_PENDING' END,
             is_demo = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [split.grossPaise, split.commissionPaise, split.driverSharePaise, isDemoInt, orderId]
      );

      appDb.execute(
        `INSERT INTO marketplace_payment_events (
          id, payment_id, internal_order_id, event_key, event_type,
          from_payment_status, to_payment_status, from_settlement_status, to_settlement_status,
          actor, is_demo, payload_json
        ) VALUES (?, ?, ?, ?, 'PAYMENT_INITIATED', ?, 'INITIATED', ?, 'PENDING', ?, ?, ?)`,
        [
          `mpev_${crypto.randomUUID()}`,
          paymentId,
          orderId,
          `init_${paymentId}`,
          prevStatus,
          freshOrder.settlement_status || 'PENDING',
          `user:${customerId}`,
          isDemoInt,
          JSON.stringify({
            gatewayOrderId: gatewaySession.gatewayOrderId,
            commissionBps: split.commissionBps,
            easySplitEligible: easySplit.eligible,
          }),
        ]
      );
    });

    const created = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [paymentId]);
    return {
      ...formatMarketplacePaymentRecord(created),
      reusedExisting: false,
    };
  }

  /**
   * Authoritatively verifies & records a PAID payment and allocates net earnings to driver_payout_ledger.
   * Strictly idempotent across duplicate webhooks and verify polls.
   */
  recordPaymentSuccess({
    gatewayOrderId,
    gatewayPaymentId,
    verifiedAmountPaise,
    eventKey,
    actor = 'webhook',
    expectedIsDemo = undefined,
    rawPayload = null,
  }) {
    if (!gatewayOrderId || !eventKey) {
      throw new MarketplacePaymentError('gatewayOrderId and eventKey are required', 400, 'INVALID_VERIFICATION_ARGS');
    }

    let outcome = null;
    appDb.transaction(() => {
      const existingEvent = appDb.queryOne(
        'SELECT * FROM marketplace_payment_events WHERE event_key = ?',
        [eventKey]
      );
      if (existingEvent) {
        const payRow = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [existingEvent.payment_id]);
        outcome = { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payRow) };
        return;
      }

      const payment = appDb.queryOne('SELECT * FROM marketplace_payments WHERE gateway_order_id = ?', [
        gatewayOrderId,
      ]);
      if (!payment) {
        throw new MarketplacePaymentError(
          `Marketplace payment not found for gateway_order_id ${gatewayOrderId}`,
          404,
          'PAYMENT_NOT_FOUND'
        );
      }

      if (expectedIsDemo !== undefined && Boolean(payment.is_demo) !== Boolean(expectedIsDemo)) {
        throw new MarketplacePaymentError(
          `Environment isolation violation: payment is ${payment.environment} but verification ran in ${expectedIsDemo ? 'DEMO' : 'LIVE'}`,
          409,
          'ENVIRONMENT_ISOLATION_VIOLATION'
        );
      }

      if (payment.payment_status === PAYMENT_STATUSES.PAID) {
        appDb.execute(
          `INSERT INTO marketplace_payment_events (
            id, payment_id, internal_order_id, event_key, event_type,
            from_payment_status, to_payment_status, actor, is_demo, payload_json
          ) VALUES (?, ?, ?, ?, 'WEBHOOK_REPLAY_IGNORED', 'PAID', 'PAID', ?, ?, ?)`,
          [
            `mpev_${crypto.randomUUID()}`,
            payment.id,
            payment.internal_order_id,
            eventKey,
            actor,
            payment.is_demo,
            rawPayload ? JSON.stringify(rawPayload) : null,
          ]
        );
        outcome = { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payment) };
        return;
      }

      if (!isPaymentStateTransitionAllowed(payment.payment_status, PAYMENT_STATUSES.PAID)) {
        throw new MarketplacePaymentError(
          `Illegal payment transition from ${payment.payment_status} to PAID`,
          409,
          'ILLEGAL_PAYMENT_TRANSITION'
        );
      }

      if (Number(verifiedAmountPaise) !== Number(payment.gross_amount_paise)) {
        throw new MarketplacePaymentError(
          `Amount mismatch during payment verification: expected ${payment.gross_amount_paise} paise, got ${verifiedAmountPaise} paise`,
          400,
          'VERIFICATION_AMOUNT_MISMATCH'
        );
      }

      appDb.execute(
        `UPDATE marketplace_payments
         SET payment_status = 'PAID',
             gateway_payment_id = COALESCE(NULLIF(?, ''), gateway_payment_id),
             failure_reason = NULL,
             paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND payment_status = 'INITIATED'`,
        [gatewayPaymentId || `gpay_${crypto.randomBytes(6).toString('hex')}`, payment.id]
      );

      appDb.execute(
        `UPDATE orders
         SET status = 'delivered',
             job_status = 'PAID',
             payment_status = 'PAID',
             marketplace_payment_status = 'PAID',
             settlement_status = 'PENDING',
             gross_amount_paise = ?,
             commission_paise = ?,
             driver_share_paise = ?,
             is_demo = ?,
             paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          payment.gross_amount_paise,
          payment.commission_paise,
          payment.driver_share_paise,
          payment.is_demo,
          payment.internal_order_id,
        ]
      );

      appDb.execute(
        `INSERT INTO marketplace_payment_events (
          id, payment_id, internal_order_id, event_key, event_type,
          from_payment_status, to_payment_status, from_settlement_status, to_settlement_status,
          actor, is_demo, payload_json
        ) VALUES (?, ?, ?, ?, 'PAYMENT_PAID', ?, 'PAID', ?, 'PENDING', ?, ?, ?)`,
        [
          `mpev_${crypto.randomUUID()}`,
          payment.id,
          payment.internal_order_id,
          eventKey,
          payment.payment_status,
          payment.settlement_status,
          actor,
          payment.is_demo,
          rawPayload ? JSON.stringify(rawPayload) : null,
        ]
      );

      // Idempotent driver ledger allocation (unique idempotency_key prevents double-crediting)
      if (payment.driver_id) {
        appDb.execute(
          `INSERT OR IGNORE INTO driver_payout_ledger (
            id, driver_id, internal_order_id, marketplace_payment_id, entry_type,
            gross_amount_paise, commission_paise, driver_share_paise, settlement_status,
            vendor_id, is_demo, environment, idempotency_key
          ) VALUES (?, ?, ?, ?, 'EARNING_CREDIT', ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
          [
            `dpl_${crypto.randomUUID()}`,
            payment.driver_id,
            payment.internal_order_id,
            payment.id,
            payment.gross_amount_paise,
            payment.commission_paise,
            payment.driver_share_paise,
            payment.vendor_id || null,
            payment.is_demo,
            payment.environment,
            `earn_${payment.id}`,
          ]
        );
      }

      const updatedPayment = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
      outcome = { idempotentReplay: false, payment: formatMarketplacePaymentRecord(updatedPayment) };
    });

    return outcome;
  }

  /**
   * Records failed payment attempt without crediting driver earnings.
   */
  recordPaymentFailure({
    gatewayOrderId,
    failureReason = 'Payment declined or cancelled by customer/bank',
    eventKey,
    actor = 'webhook',
    expectedIsDemo = undefined,
    rawPayload = null,
  }) {
    let outcome = null;
    appDb.transaction(() => {
      const existingEvent = appDb.queryOne(
        'SELECT * FROM marketplace_payment_events WHERE event_key = ?',
        [eventKey]
      );
      if (existingEvent) {
        const payRow = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [existingEvent.payment_id]);
        outcome = { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payRow) };
        return;
      }

      const payment = appDb.queryOne('SELECT * FROM marketplace_payments WHERE gateway_order_id = ?', [
        gatewayOrderId,
      ]);
      if (!payment) {
        throw new MarketplacePaymentError('Marketplace payment not found', 404, 'PAYMENT_NOT_FOUND');
      }

      if (expectedIsDemo !== undefined && Boolean(payment.is_demo) !== Boolean(expectedIsDemo)) {
        throw new MarketplacePaymentError('Environment isolation violation', 409, 'ENVIRONMENT_ISOLATION_VIOLATION');
      }

      if (payment.payment_status === PAYMENT_STATUSES.PAID) {
        outcome = { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payment) };
        return;
      }

      if (payment.payment_status === PAYMENT_STATUSES.FAILED) {
        outcome = { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payment) };
        return;
      }

      if (!isPaymentStateTransitionAllowed(payment.payment_status, PAYMENT_STATUSES.FAILED)) {
        throw new MarketplacePaymentError(
          `Illegal payment transition from ${payment.payment_status} to FAILED`,
          409,
          'ILLEGAL_PAYMENT_TRANSITION'
        );
      }

      appDb.execute(
        `UPDATE marketplace_payments
         SET payment_status = 'FAILED',
             failure_reason = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [String(failureReason).slice(0, 300), payment.id]
      );

      appDb.execute(
        `UPDATE orders
         SET marketplace_payment_status = 'FAILED',
             payment_status = 'PAYMENT_PENDING',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND marketplace_payment_status != 'PAID'`,
        [payment.internal_order_id]
      );

      appDb.execute(
        `INSERT INTO marketplace_payment_events (
          id, payment_id, internal_order_id, event_key, event_type,
          from_payment_status, to_payment_status, actor, is_demo, payload_json
        ) VALUES (?, ?, ?, ?, 'PAYMENT_FAILED', ?, 'FAILED', ?, ?, ?)`,
        [
          `mpev_${crypto.randomUUID()}`,
          payment.id,
          payment.internal_order_id,
          eventKey,
          payment.payment_status,
          actor,
          payment.is_demo,
          rawPayload ? JSON.stringify(rawPayload) : JSON.stringify({ failureReason }),
        ]
      );

      const updated = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
      outcome = { idempotentReplay: false, payment: formatMarketplacePaymentRecord(updated) };
    });

    return outcome;
  }

  /**
   * Executes full refund & reverses driver payout ledger cleanly.
   */
  async processRefund({ orderId, reason = 'Admin authorized refund', actor, provider }) {
    const payment = appDb.queryOne(
      `SELECT * FROM marketplace_payments
       WHERE internal_order_id = ? AND payment_status IN ('PAID', 'REFUND_PENDING', 'REFUNDED')
       ORDER BY created_at DESC LIMIT 1`,
      [orderId]
    );
    if (!payment) {
      throw new MarketplacePaymentError('No paid marketplace payment found for this order', 404, 'PAYMENT_NOT_FOUND');
    }
    if (payment.payment_status === PAYMENT_STATUSES.REFUNDED) {
      return { idempotentReplay: true, payment: formatMarketplacePaymentRecord(payment) };
    }
    if (Boolean(payment.is_demo) !== Boolean(provider.isDemo)) {
      throw new MarketplacePaymentError(
        `Cannot process refund across mismatched environments (payment=${payment.environment}, active=${provider.mode})`,
        409,
        'ENVIRONMENT_ISOLATION_VIOLATION'
      );
    }

    const refundId = `ref_${crypto.randomUUID().slice(0, 18)}`;

    appDb.transaction(() => {
      if (payment.payment_status === PAYMENT_STATUSES.PAID) {
        appDb.execute(
          `UPDATE marketplace_payments
           SET payment_status = 'REFUND_PENDING',
               refund_status = 'REFUND_PENDING',
               refund_id = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [refundId, payment.id]
        );
        appDb.execute(
          `UPDATE orders SET marketplace_payment_status = 'REFUND_PENDING', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [orderId]
        );
      }
    });

    const gatewayRefund = await provider.createRefund({
      gatewayOrderId: payment.gateway_order_id,
      refundId,
      refundAmountPaise: Number(payment.gross_amount_paise),
      reason,
    });

    appDb.transaction(() => {
      const current = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
      if (current.payment_status === PAYMENT_STATUSES.REFUNDED) return;

      appDb.execute(
        `UPDATE marketplace_payments
         SET payment_status = 'REFUNDED',
             settlement_status = 'REVERSED',
             refund_status = 'REFUNDED',
             refund_id = ?,
             refund_amount_paise = ?,
             refunded_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [gatewayRefund.refundId || refundId, payment.gross_amount_paise, payment.id]
      );

      appDb.execute(
        `UPDATE orders
         SET marketplace_payment_status = 'REFUNDED',
             settlement_status = 'REVERSED',
             payment_status = 'REFUNDED',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [orderId]
      );

      if (payment.driver_id) {
        appDb.execute(
          `INSERT OR IGNORE INTO driver_payout_ledger (
            id, driver_id, internal_order_id, marketplace_payment_id, entry_type,
            gross_amount_paise, commission_paise, driver_share_paise, settlement_status,
            settlement_ref, vendor_id, is_demo, environment, idempotency_key
          ) VALUES (?, ?, ?, ?, 'REVERSAL_DEBIT', ?, ?, ?, 'REVERSED', ?, ?, ?, ?, ?)`,
          [
            `dpl_${crypto.randomUUID()}`,
            payment.driver_id,
            payment.internal_order_id,
            payment.id,
            payment.gross_amount_paise,
            payment.commission_paise,
            payment.driver_share_paise,
            gatewayRefund.refundId || refundId,
            payment.vendor_id || null,
            payment.is_demo,
            payment.environment,
            `rev_${payment.id}`,
          ]
        );
      }

      appDb.execute(
        `INSERT INTO marketplace_payment_events (
          id, payment_id, internal_order_id, event_key, event_type,
          from_payment_status, to_payment_status, from_settlement_status, to_settlement_status,
          actor, is_demo, payload_json
        ) VALUES (?, ?, ?, ?, 'PAYMENT_REFUNDED', ?, 'REFUNDED', ?, 'REVERSED', ?, ?, ?)`,
        [
          `mpev_${crypto.randomUUID()}`,
          payment.id,
          payment.internal_order_id,
          `refund_${payment.id}`,
          current.payment_status,
          current.settlement_status,
          actor,
          payment.is_demo,
          JSON.stringify({ refundId: gatewayRefund.refundId || refundId, reason }),
        ]
      );
    });

    const finalRow = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
    return { idempotentReplay: false, payment: formatMarketplacePaymentRecord(finalRow) };
  }

  /**
   * Transitions settlement status for a paid payment (Admin / Cashfree Easy Split settlement webhook).
   */
  updateSettlementStatus({ paymentId, nextSettlementStatus, settlementRef = null, failureReason = null, actor = 'system' }) {
    if (!Object.values(SETTLEMENT_STATUSES).includes(nextSettlementStatus)) {
      throw new MarketplacePaymentError(`Invalid settlement status: ${nextSettlementStatus}`, 400, 'INVALID_SETTLEMENT_STATUS');
    }

    let resultRow = null;
    appDb.transaction(() => {
      const payment = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [paymentId]);
      if (!payment) {
        throw new MarketplacePaymentError('Payment record not found', 404, 'PAYMENT_NOT_FOUND');
      }
      if (payment.payment_status !== PAYMENT_STATUSES.PAID && nextSettlementStatus !== SETTLEMENT_STATUSES.REVERSED) {
        throw new MarketplacePaymentError(
          `Cannot settle payment in state ${payment.payment_status}`,
          409,
          'PAYMENT_NOT_PAID'
        );
      }
      if (payment.settlement_status === nextSettlementStatus) {
        resultRow = payment;
        return;
      }
      if (!isSettlementStateTransitionAllowed(payment.settlement_status, nextSettlementStatus)) {
        throw new MarketplacePaymentError(
          `Illegal settlement transition: ${payment.settlement_status} -> ${nextSettlementStatus}`,
          409,
          'ILLEGAL_SETTLEMENT_TRANSITION'
        );
      }

      appDb.execute(
        `UPDATE marketplace_payments
         SET settlement_status = ?,
             settled_at = CASE WHEN ? = 'SETTLED' THEN COALESCE(settled_at, CURRENT_TIMESTAMP) ELSE settled_at END,
             failure_reason = COALESCE(?, failure_reason),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [nextSettlementStatus, nextSettlementStatus, failureReason, payment.id]
      );

      appDb.execute(
        `UPDATE orders SET settlement_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [nextSettlementStatus, payment.internal_order_id]
      );

      const ledgerEntryType =
        nextSettlementStatus === SETTLEMENT_STATUSES.PROCESSING
          ? 'SETTLEMENT_PROCESSING'
          : nextSettlementStatus === SETTLEMENT_STATUSES.SETTLED
            ? 'SETTLEMENT_COMPLETED'
            : nextSettlementStatus === SETTLEMENT_STATUSES.FAILED
              ? 'SETTLEMENT_FAILED'
              : 'REVERSAL_DEBIT';

      if (payment.driver_id) {
        appDb.execute(
          `INSERT OR IGNORE INTO driver_payout_ledger (
            id, driver_id, internal_order_id, marketplace_payment_id, entry_type,
            gross_amount_paise, commission_paise, driver_share_paise, settlement_status,
            settlement_ref, vendor_id, failure_reason, is_demo, environment, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `dpl_${crypto.randomUUID()}`,
            payment.driver_id,
            payment.internal_order_id,
            payment.id,
            ledgerEntryType,
            payment.gross_amount_paise,
            payment.commission_paise,
            payment.driver_share_paise,
            nextSettlementStatus,
            settlementRef,
            payment.vendor_id || null,
            failureReason,
            payment.is_demo,
            payment.environment,
            `settle_${payment.id}_${nextSettlementStatus}_${Date.now()}`,
          ]
        );
      }

      appDb.execute(
        `INSERT INTO marketplace_payment_events (
          id, payment_id, internal_order_id, event_key, event_type,
          from_settlement_status, to_settlement_status, actor, is_demo, payload_json
        ) VALUES (?, ?, ?, ?, 'SETTLEMENT_UPDATED', ?, ?, ?, ?, ?)`,
        [
          `mpev_${crypto.randomUUID()}`,
          payment.id,
          payment.internal_order_id,
          `settle_${payment.id}_${nextSettlementStatus}_${crypto.randomUUID().slice(0, 8)}`,
          payment.settlement_status,
          nextSettlementStatus,
          actor,
          payment.is_demo,
          JSON.stringify({ settlementRef, failureReason }),
        ]
      );

      resultRow = appDb.queryOne('SELECT * FROM marketplace_payments WHERE id = ?', [payment.id]);
    });

    return formatMarketplacePaymentRecord(resultRow);
  }
}

export const commissionAndLedgerService = new CommissionAndLedgerService();
