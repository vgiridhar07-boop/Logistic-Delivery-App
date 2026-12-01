import { Router } from 'express';
import { authenticateToken, requireRole } from '../middleware/authenticate.js';
import { appDb } from '../db/database.js';
import { getPlatformCommissionBps } from '../services/payments/commissionAndLedgerService.js';
import { getActivePaymentMode } from '../services/payments/paymentProvider.js';

export const driverEarningsRouter = Router();

driverEarningsRouter.use(authenticateToken);
driverEarningsRouter.use(requireRole(['driver', 'admin']));

function resolveTargetDriverId(req) {
  const requestedId = req.query?.driverId ? String(req.query.driverId).trim() : '';
  const authUserId = req.user.id || req.user.userId;

  if (requestedId && requestedId !== authUserId) {
    if (req.user.role !== 'admin') {
      const err = new Error('Forbidden: drivers cannot view another driver earnings ledger');
      err.statusCode = 403;
      err.code = 'FORBIDDEN_DRIVER_EARNINGS_IDOR';
      throw err;
    }
    return requestedId;
  }

  return authUserId;
}

function toRupeesNumber(paise) {
  return Number((Number(paise || 0) / 100).toFixed(2));
}

/**
 * GET /api/driver/earnings/summary
 * Returns server-aggregated earnings, commissions, and settlement status strictly for the authenticated driver.
 */
driverEarningsRouter.get('/summary', (req, res) => {
  try {
    const driverId = resolveTargetDriverId(req);
    const envFilter = req.query?.environment ? String(req.query.environment).toUpperCase() : null;

    const driverRow = appDb.queryOne(
      `SELECT id, name, upi_id, upi_verification_status, vendor_id, kyc_status, split_eligible, payout_bank_status
       FROM users WHERE id = ?`,
      [driverId]
    );

    const completedRow = appDb.queryOne(
      `SELECT COUNT(*) AS completed_count
       FROM orders
       WHERE driver_id = ? AND status = 'delivered'`,
      [driverId]
    );

    const aggSql = `
      SELECT
        COUNT(CASE WHEN payment_status = 'PAID' THEN 1 END) AS paid_orders_count,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN gross_amount_paise ELSE 0 END), 0) AS total_gross_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN commission_paise ELSE 0 END), 0) AS total_commission_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN driver_share_paise ELSE 0 END), 0) AS net_driver_earnings_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND settlement_status IN ('PENDING', 'PROCESSING') THEN driver_share_paise ELSE 0 END), 0) AS pending_settlement_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND settlement_status = 'SETTLED' THEN driver_share_paise ELSE 0 END), 0) AS settled_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND settlement_status = 'FAILED' THEN driver_share_paise ELSE 0 END), 0) AS failed_settlement_paise,
        COALESCE(SUM(CASE WHEN payment_status = 'REFUNDED' OR settlement_status = 'REVERSED' THEN driver_share_paise ELSE 0 END), 0) AS reversed_paise
      FROM marketplace_payments
      WHERE driver_id = ?
      ${envFilter === 'DEMO' || envFilter === 'LIVE' ? 'AND environment = ?' : ''}
    `;
    const params = envFilter === 'DEMO' || envFilter === 'LIVE' ? [driverId, envFilter] : [driverId];
    const agg = appDb.queryOne(aggSql, params);

    const demoAgg = appDb.queryOne(
      `SELECT
        COUNT(CASE WHEN payment_status = 'PAID' THEN 1 END) AS paid_orders_count,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN driver_share_paise ELSE 0 END), 0) AS net_paise
       FROM marketplace_payments
       WHERE driver_id = ? AND is_demo = 1`,
      [driverId]
    );
    const liveAgg = appDb.queryOne(
      `SELECT
        COUNT(CASE WHEN payment_status = 'PAID' THEN 1 END) AS paid_orders_count,
        COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN driver_share_paise ELSE 0 END), 0) AS net_paise
       FROM marketplace_payments
       WHERE driver_id = ? AND is_demo = 0`,
      [driverId]
    );

    const commissionBps = getPlatformCommissionBps();

    return res.json({
      success: true,
      data: {
        driverId,
        paymentMode: getActivePaymentMode(),
        commissionBps,
        commissionPercentage: Number((commissionBps / 100).toFixed(2)),
        totalCompletedOrders: Number(completedRow?.completed_count || 0),
        paidOrdersCount: Number(agg?.paid_orders_count || 0),
        totalGrossPaise: Number(agg?.total_gross_paise || 0),
        totalGrossRupees: toRupeesNumber(agg?.total_gross_paise),
        totalCommissionPaise: Number(agg?.total_commission_paise || 0),
        totalCommissionRupees: toRupeesNumber(agg?.total_commission_paise),
        netDriverEarningsPaise: Number(agg?.net_driver_earnings_paise || 0),
        netDriverEarningsRupees: toRupeesNumber(agg?.net_driver_earnings_paise),
        pendingSettlementPaise: Number(agg?.pending_settlement_paise || 0),
        pendingSettlementRupees: toRupeesNumber(agg?.pending_settlement_paise),
        settledPaise: Number(agg?.settled_paise || 0),
        settledRupees: toRupeesNumber(agg?.settled_paise),
        failedSettlementPaise: Number(agg?.failed_settlement_paise || 0),
        failedSettlementRupees: toRupeesNumber(agg?.failed_settlement_paise),
        reversedPaise: Number(agg?.reversed_paise || 0),
        reversedRupees: toRupeesNumber(agg?.reversed_paise),
        demoBreakdown: {
          paidOrdersCount: Number(demoAgg?.paid_orders_count || 0),
          netEarningsPaise: Number(demoAgg?.net_paise || 0),
          netEarningsRupees: toRupeesNumber(demoAgg?.net_paise),
        },
        liveBreakdown: {
          paidOrdersCount: Number(liveAgg?.paid_orders_count || 0),
          netEarningsPaise: Number(liveAgg?.net_paise || 0),
          netEarningsRupees: toRupeesNumber(liveAgg?.net_paise),
        },
        vendorOnboarding: {
          vendorId: driverRow?.vendor_id || null,
          kycStatus: driverRow?.kyc_status || 'NOT_SUBMITTED',
          splitEligible: Boolean(driverRow?.split_eligible),
          payoutBankStatus: driverRow?.payout_bank_status || 'UNVERIFIED',
          upiVerificationStatus: driverRow?.upi_verification_status || 'UNVERIFIED',
        },
      },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      code: err.code || 'DRIVER_EARNINGS_SUMMARY_ERROR',
      error: err.message,
    });
  }
});

/**
 * GET /api/driver/earnings/history
 * Paginated ledger-backed transaction & settlement history for the authenticated driver.
 */
driverEarningsRouter.get('/history', (req, res) => {
  try {
    const driverId = resolveTargetDriverId(req);
    const page = Math.max(1, parseInt(req.query?.page || '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query?.limit || '10', 10) || 10));
    const offset = (page - 1) * limit;

    const totalRow = appDb.queryOne(
      'SELECT COUNT(*) AS total FROM marketplace_payments WHERE driver_id = ?',
      [driverId]
    );
    const total = Number(totalRow?.total || 0);

    const rows = appDb.query(
      `SELECT
        mp.id,
        mp.internal_order_id,
        mp.gateway_provider,
        mp.gateway_order_id,
        mp.gateway_payment_id,
        mp.gross_amount_paise,
        mp.commission_bps,
        mp.commission_paise,
        mp.driver_share_paise,
        mp.currency,
        mp.vendor_id,
        mp.payment_status,
        mp.settlement_status,
        mp.refund_status,
        mp.failure_reason,
        mp.is_demo,
        mp.environment,
        mp.paid_at,
        mp.settled_at,
        mp.refunded_at,
        mp.created_at,
        o.pickup_address,
        o.drop_address,
        o.distance_km,
        o.weight_kg,
        o.vehicle_type,
        o.completed_at
       FROM marketplace_payments mp
       LEFT JOIN orders o ON o.id = mp.internal_order_id
       WHERE mp.driver_id = ?
       ORDER BY mp.created_at DESC
       LIMIT ? OFFSET ?`,
      [driverId, limit, offset]
    );

    const items = rows.map((r) => ({
      id: r.id,
      orderId: r.internal_order_id,
      gatewayProvider: r.gateway_provider,
      gatewayOrderId: r.gateway_order_id,
      gatewayPaymentId: r.gateway_payment_id,
      grossAmountPaise: Number(r.gross_amount_paise),
      grossAmountRupees: toRupeesNumber(r.gross_amount_paise),
      commissionBps: Number(r.commission_bps),
      commissionPaise: Number(r.commission_paise),
      commissionRupees: toRupeesNumber(r.commission_paise),
      driverSharePaise: Number(r.driver_share_paise),
      driverShareRupees: toRupeesNumber(r.driver_share_paise),
      currency: r.currency,
      vendorId: r.vendor_id || null,
      paymentStatus: r.payment_status,
      settlementStatus: r.settlement_status,
      refundStatus: r.refund_status,
      failureReason: r.failure_reason || null,
      isDemo: Boolean(r.is_demo),
      environment: r.environment,
      pickupAddress: r.pickup_address || '',
      dropAddress: r.drop_address || '',
      distanceKm: Number(r.distance_km || 0),
      weightKg: Number(r.weight_kg || 0),
      vehicleType: r.vehicle_type || '',
      paidAt: r.paid_at,
      settledAt: r.settled_at,
      refundedAt: r.refunded_at,
      createdAt: r.created_at,
    }));

    return res.json({
      success: true,
      data: items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      code: err.code || 'DRIVER_EARNINGS_HISTORY_ERROR',
      error: err.message,
    });
  }
});
