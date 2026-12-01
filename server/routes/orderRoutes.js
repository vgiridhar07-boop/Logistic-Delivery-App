import express from 'express';
import crypto from 'node:crypto';
import { authenticateUser } from '../middleware/authenticate.js';
import { quotaEnforcementMiddleware } from '../middleware/quotaMiddleware.js';
import { apiRateLimiter } from '../middleware/rateLimiter.js';
import { RowLevelSecurity } from '../db/accessControl.js';
import { appDb } from '../db/database.js';
import { getPaymentDb } from '../payments_dist/db/client.js';
import { runPaymentMigrations } from '../payments_dist/db/migrate.js';
import {
  CANONICAL_VEHICLE_TIERS,
  normalizeVehicleType,
  calculateServerDeliveryQuote,
} from '../config/canonicalVehicles.js';
import {
  acceptOrderAtomic,
  completeOrderAtomic,
  buildDriverDetailsForOrder,
  enrichOrderRow,
} from '../utils/orderLifecycle.js';
import { haversineDistanceMeters } from '../services/redisClient.js';
import { getTrackingGateway } from '../services/trackingGateway.js';
import { JOB_STATUSES, deriveJobStatus } from '../../src/utils/upiValidation.js';
import { calculateCommissionSplit } from '../services/payments/commissionAndLedgerService.js';
import { getActivePaymentMode } from '../services/payments/paymentProvider.js';

export const orderRouter = express.Router();

orderRouter.use(authenticateUser);
orderRouter.use(apiRateLimiter);

/**
 * Create a new transportation order (quota deducted, payload sanitized, vehicle tier & pricing server-validated).
 */
orderRouter.post('/', quotaEnforcementMiddleware, (req, res) => {
  try {
    const allowedFields = [
      'pickup_address',
      'pickup_lat',
      'pickup_lng',
      'drop_address',
      'drop_lat',
      'drop_lng',
      'weight_kg',
      'vehicle_type',
      'total_price',
      'distance_km',
    ];

    const sanitized = RowLevelSecurity.sanitizePayload(req.body, allowedFields);

    if (!sanitized.pickup_address || !sanitized.drop_address || !sanitized.vehicle_type) {
      return res.status(400).json({
        success: false,
        error: 'Missing required order details: pickup_address, drop_address, vehicle_type',
      });
    }

    const normalizedTier = normalizeVehicleType(sanitized.vehicle_type);
    const tierSpec = CANONICAL_VEHICLE_TIERS[normalizedTier];

    const weightKg = Number(sanitized.weight_kg);
    if (sanitized.weight_kg === undefined || sanitized.weight_kg === null || sanitized.weight_kg === '' || !Number.isFinite(weightKg) || weightKg <= 0) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_WEIGHT',
        error: 'Cargo weight_kg must be a positive number',
      });
    }

    if (weightKg > tierSpec.maxWeightKg) {
      return res.status(422).json({
        success: false,
        code: 'OVERWEIGHT_FOR_VEHICLE_TIER',
        error: `Cargo weight ${weightKg} kg exceeds ${tierSpec.name} max capacity (${tierSpec.maxWeightKg} kg)`,
      });
    }

    if (
      sanitized.total_price !== undefined &&
      sanitized.total_price !== null &&
      sanitized.total_price !== '' &&
      (!Number.isFinite(Number(sanitized.total_price)) || Number(sanitized.total_price) <= 0)
    ) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PRICE',
        error: 'Order total_price must be a positive amount',
      });
    }

    const pLat = Number(sanitized.pickup_lat);
    const pLng = Number(sanitized.pickup_lng);
    const dLat = Number(sanitized.drop_lat);
    const dLng = Number(sanitized.drop_lng);
    if (
      (sanitized.pickup_lat !== undefined && (!Number.isFinite(pLat) || Math.abs(pLat) > 90)) ||
      (sanitized.pickup_lng !== undefined && (!Number.isFinite(pLng) || Math.abs(pLng) > 180)) ||
      (sanitized.drop_lat !== undefined && (!Number.isFinite(dLat) || Math.abs(dLat) > 90)) ||
      (sanitized.drop_lng !== undefined && (!Number.isFinite(dLng) || Math.abs(dLng) > 180))
    ) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_COORDINATES',
        error: 'Pickup and drop coordinates must be within valid latitude/longitude bounds',
      });
    }
    const hasValidCoords =
      Number.isFinite(pLat) &&
      Number.isFinite(pLng) &&
      Number.isFinite(dLat) &&
      Number.isFinite(dLng) &&
      (pLat !== 0 || pLng !== 0 || dLat !== 0 || dLng !== 0);

    if (hasValidCoords && haversineDistanceMeters(pLat, pLng, dLat, dLng) < 10) {
      return res.status(400).json({
        success: false,
        code: 'IDENTICAL_PICKUP_DROP',
        error: 'Pickup and drop locations cannot be identical',
      });
    }

    let distanceKm = sanitized.distance_km !== undefined ? Number(sanitized.distance_km) : NaN;
    if (sanitized.distance_km !== undefined && sanitized.distance_km !== null && sanitized.distance_km !== '') {
      if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_DISTANCE',
          error: 'Order distance_km must be a positive number',
        });
      }
    } else if (hasValidCoords) {
      const meters = haversineDistanceMeters(pLat, pLng, dLat, dLng);
      distanceKm = Math.max(0.5, Number(((meters / 1000) * 1.25).toFixed(2)));
    } else {
      return res.status(400).json({
        success: false,
        code: 'MISSING_DISTANCE',
        error: 'Valid positive distance_km or pickup/drop coordinates are required',
      });
    }

    const quote = calculateServerDeliveryQuote({
      distanceKm,
      weightKg,
      vehicleTier: normalizedTier,
    });
    if (!quote || quote.totalPrice <= 0) {
      return res.status(400).json({
        success: false,
        code: 'PRICING_FAILED',
        error: 'Unable to compute authoritative order price',
      });
    }

    const orderId = `ord-${crypto.randomUUID()}`;
    const userId = req.user.id;
    const grossPaise = Math.round(Number(quote.totalPrice) * 100);
    const split = calculateCommissionSplit(grossPaise);
    const isDemoOrder = getActivePaymentMode() === 'DEMO' ? 1 : 0;

    appDb.execute(
      `INSERT INTO orders (
        id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
        weight_kg, vehicle_type, total_price, gross_amount_paise, commission_paise, driver_share_paise,
        distance_km, status, job_status, payment_status, marketplace_payment_status, settlement_status, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'DISPATCHED_PENDING_ACCEPTANCE', 'LOCKED', 'UNPAID', 'PENDING', ?)`,
      [
        orderId,
        userId,
        sanitized.pickup_address,
        Number.isFinite(pLat) ? pLat : 0,
        Number.isFinite(pLng) ? pLng : 0,
        sanitized.drop_address,
        Number.isFinite(dLat) ? dLat : 0,
        Number.isFinite(dLng) ? dLng : 0,
        weightKg,
        normalizedTier,
        quote.totalPrice,
        split.grossPaise,
        split.commissionPaise,
        split.driverSharePaise,
        distanceKm,
        isDemoOrder,
      ]
    );

    const createdOrder = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
    const enrichedPayload = {
      ...enrichOrderRow(createdOrder),
      customerName: req.user.name || 'Customer Partner',
      customerPhone: req.user.phone || '',
      broadcastStatus: 'DISPATCHED_PENDING_ACCEPTANCE',
    };

    try {
      const gateway = getTrackingGateway();
      gateway?.broadcastOrderDispatch?.(enrichedPayload);
    } catch {
      // Broadcast best-effort in isolated unit test runs
    }

    res.status(201).json({
      success: true,
      message: 'Logistics request dispatched to nearby online drivers',
      data: enrichedPayload,
      quotaRemaining: req.quota?.requestsRemaining,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * List orders with Row-Level Security
 */
orderRouter.get('/', (req, res) => {
  try {
    let orders;
    if (req.user.role === 'admin') {
      orders = appDb.query('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50');
    } else if (req.user.role === 'driver') {
      const vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [req.user.id]);
      const isOnline = vehicle?.status === 'AVAILABLE';

      const ownOrders = appDb.query('SELECT * FROM orders WHERE driver_id = ? ORDER BY created_at DESC', [
        req.user.id,
      ]);

      const hasActiveOwnJob = ownOrders.some(
        (ord) =>
          ['assigned', 'picked_up', 'in_transit'].includes(ord.status) &&
          !['COMPLETED', 'PAYMENT_PENDING', 'PAID', 'CANCELLED'].includes(ord.job_status || '')
      );
      const driverTier = vehicle?.vehicle_tier ? normalizeVehicleType(vehicle.vehicle_tier) : null;

      let pendingNearby = [];
      if (isOnline && !hasActiveOwnJob && driverTier) {
        const allPending = appDb.query(
          "SELECT * FROM orders WHERE driver_id IS NULL AND status = 'pending' ORDER BY created_at DESC LIMIT 25"
        );
        pendingNearby = allPending.filter((ord) => {
          if (normalizeVehicleType(ord.vehicle_type) !== driverTier) {
            return false;
          }
          if (vehicle?.current_lat != null && vehicle?.current_lng != null && ord.pickup_lat && ord.pickup_lng) {
            return haversineDistanceMeters(vehicle.current_lat, vehicle.current_lng, ord.pickup_lat, ord.pickup_lng) <= 25000;
          }
          return true;
        });
      }

      orders = [...ownOrders, ...pendingNearby];
    } else {
      orders = RowLevelSecurity.getUserRecords('orders', req.user);
    }

    const enrichedOrders = orders.map(enrichOrderRow);
    res.json({
      success: true,
      count: enrichedOrders.length,
      data: enrichedOrders,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Get single order with RLS ownership validation and enriched driver/customer details
 */
orderRouter.get('/:id', (req, res) => {
  try {
    const { id } = req.params;
    RowLevelSecurity.assertOwnership('orders', id, req.user);

    const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    const driverDetails = buildDriverDetailsForOrder(order);
    const customerUser = appDb.queryOne('SELECT name, phone FROM users WHERE id = ?', [order.user_id]);

    res.json({
      success: true,
      data: {
        ...enrichOrderRow(order),
        customerName: customerUser?.name || 'Customer',
        customerPhone: customerUser?.phone || '',
        driverDetails,
      },
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

/**
 * Atomic Order Acceptance ("First-Accept Wins")
 */
orderRouter.post('/:id/accept', (req, res) => {
  try {
    const data = acceptOrderAtomic({ orderId: req.params.id, driverUser: req.user });
    try {
      getTrackingGateway()?.broadcastOrderClaimed?.(req.params.id, req.user.id, data);
    } catch {
      // Best-effort WS broadcast
    }
    res.json({
      success: true,
      confirmed: true,
      message: 'Ride confirmed successfully',
      data,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
});

/**
 * Atomic & Idempotent Ride Completion ("Complete Ride" / "Mark Delivered" or Geofence Arrival)
 */
orderRouter.post('/:id/complete', (req, res) => {
  try {
    const { id } = req.params;
    RowLevelSecurity.assertOwnership('orders', id, req.user);

    if (!['driver', 'admin'].includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Only the assigned driver or admin can mark a ride as completed',
      });
    }

    const result = completeOrderAtomic(id, {
      trigger: req.body?.trigger || 'driver_manual',
      driverId: req.user.role === 'driver' ? req.user.id : null,
      arrivalDistanceMeters: req.body?.arrivalDistanceMeters ?? null,
    });

    res.json({
      success: true,
      alreadyCompleted: result.alreadyCompleted,
      data: {
        ...result.order,
        driverDetails: result.driverDetails,
      },
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
});

/**
 * Verify captured v1 PaymentIntent from payments_core.db and mark completed order PAID atomically.
 */
orderRouter.post('/:id/settle-card', (req, res) => {
  try {
    const { id } = req.params;
    const { paymentIntentId } = req.body || {};

    if (!paymentIntentId || typeof paymentIntentId !== 'string') {
      return res.status(400).json({
        success: false,
        code: 'MISSING_PAYMENT_INTENT',
        error: 'paymentIntentId is required to settle card payment',
      });
    }

    const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    const isAdmin = req.user.role === 'admin';
    if (!isAdmin && order.user_id !== req.user.id) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: only the booking customer can settle payment for this order',
      });
    }

    const currentJobStatus = deriveJobStatus(order);
    if (currentJobStatus === JOB_STATUSES.PAID || order.payment_status === 'PAID') {
      return res.json({
        success: true,
        alreadyPaid: true,
        data: enrichOrderRow(order),
      });
    }

    if (![JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING].includes(currentJobStatus)) {
      return res.status(409).json({
        success: false,
        code: 'PAYMENT_LOCKED_UNTIL_COMPLETION',
        error: `Cannot settle payment before ride completion (current status: ${currentJobStatus})`,
      });
    }

    const payDb = getPaymentDb();
    runPaymentMigrations(payDb);

    const intent = payDb.queryOne(
      'SELECT id, merchant_id, customer_ref, amount_minor, captured_minor, currency, status, metadata FROM payment_intents WHERE id = ?',
      [paymentIntentId]
    );

    if (!intent) {
      return res.status(404).json({
        success: false,
        code: 'PAYMENT_INTENT_NOT_FOUND',
        error: 'Verified payment intent not found in payment ledger',
      });
    }

    if (!['captured', 'settled'].includes(intent.status)) {
      return res.status(409).json({
        success: false,
        code: 'PAYMENT_NOT_CAPTURED',
        error: `Card payment intent is in state "${intent.status}", expected captured`,
      });
    }

    if (intent.currency !== 'INR') {
      return res.status(400).json({
        success: false,
        code: 'CURRENCY_MISMATCH',
        error: 'Card payment intent currency must be INR',
      });
    }

    let meta = {};
    try {
      meta = JSON.parse(intent.metadata || '{}');
    } catch {
      meta = {};
    }

    const boundOrderId = meta?.order_id || meta?.orderId;
    if (boundOrderId !== order.id) {
      return res.status(403).json({
        success: false,
        code: 'PAYMENT_INTENT_ORDER_MISMATCH',
        error: 'Payment intent is not bound to this order',
      });
    }

    const expectedMinor = Math.round(Number(order.total_price) * 100);
    if (Number(intent.captured_minor) < expectedMinor) {
      return res.status(400).json({
        success: false,
        code: 'PAYMENT_AMOUNT_MISMATCH',
        error: `Captured amount (${intent.captured_minor} paise) is less than order total (${expectedMinor} paise)`,
      });
    }

    const split = calculateCommissionSplit(expectedMinor);
    const isDemoCard = getActivePaymentMode() === 'DEMO' ? 1 : 0;

    appDb.transaction(() => {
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
        [split.grossPaise, split.commissionPaise, split.driverSharePaise, isDemoCard, order.id]
      );

      const mpayId = `mpay_card_${crypto.randomUUID()}`;
      appDb.execute(
        `INSERT OR IGNORE INTO marketplace_payments (
          id, internal_order_id, customer_id, driver_id, gateway_provider,
          gateway_order_id, gateway_payment_id, gross_amount_paise, commission_bps,
          commission_paise, driver_share_paise, currency, payment_status, settlement_status,
          refund_status, is_demo, environment, idempotency_key, paid_at
        ) VALUES (?, ?, ?, ?, 'demo', ?, ?, ?, ?, ?, ?, 'INR', 'PAID', 'PENDING', 'NONE', ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
          mpayId,
          order.id,
          order.user_id,
          order.driver_id || null,
          `card_${intent.id}`,
          intent.id,
          split.grossPaise,
          split.commissionBps,
          split.commissionPaise,
          split.driverSharePaise,
          isDemoCard,
          isDemoCard ? 'DEMO' : 'LIVE',
          `card_settle_${intent.id}`,
        ]
      );

      if (order.driver_id) {
        const storedMpay = appDb.queryOne('SELECT id FROM marketplace_payments WHERE idempotency_key = ?', [
          `card_settle_${intent.id}`,
        ]);
        if (storedMpay) {
          appDb.execute(
            `INSERT OR IGNORE INTO driver_payout_ledger (
              id, driver_id, internal_order_id, marketplace_payment_id, entry_type,
              gross_amount_paise, commission_paise, driver_share_paise, settlement_status,
              is_demo, environment, idempotency_key
            ) VALUES (?, ?, ?, ?, 'EARNING_CREDIT', ?, ?, ?, 'PENDING', ?, ?, ?)`,
            [
              `dpl_${crypto.randomUUID()}`,
              order.driver_id,
              order.id,
              storedMpay.id,
              split.grossPaise,
              split.commissionPaise,
              split.driverSharePaise,
              isDemoCard,
              isDemoCard ? 'DEMO' : 'LIVE',
              `earn_card_${intent.id}`,
            ]
          );
        }
      }
    });

    const updatedOrder = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [order.id]);
    return res.json({
      success: true,
      message: 'Card payment verified and order settled cleanly',
      paymentIntentId: intent.id,
      data: {
        ...enrichOrderRow(updatedOrder),
        driverDetails: buildDriverDetailsForOrder(updatedOrder),
      },
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

/**
 * Trigger server-side re-dispatch broadcast for a still-pending unassigned order.
 */
orderRouter.post('/:id/redispatch', (req, res) => {
  try {
    const { id } = req.params;
    RowLevelSecurity.assertOwnership('orders', id, req.user);

    const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    if (order.status !== 'pending' || order.driver_id) {
      return res.status(409).json({
        success: false,
        code: 'ORDER_NOT_PENDING_DISPATCH',
        error: 'Only unassigned pending orders can be re-dispatched',
      });
    }

    appDb.execute('UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
    const refreshed = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    const enriched = {
      ...enrichOrderRow(refreshed),
      customerName: req.user.name || 'Customer Partner',
      customerPhone: req.user.phone || '',
      broadcastStatus: 'DISPATCHED_PENDING_ACCEPTANCE',
    };

    try {
      const gateway = getTrackingGateway();
      gateway?.broadcastOrderDispatch?.(enriched);
    } catch {
      // Broadcast best-effort if WS not bound in isolated unit test
    }

    res.json({
      success: true,
      message: 'Re-dispatch broadcast triggered cleanly',
      data: enriched,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

/**
 * Cancel an order (only permitted before pickup/transit/delivery)
 */
orderRouter.post('/:id/cancel', (req, res) => {
  try {
    const { id } = req.params;
    RowLevelSecurity.assertOwnership('orders', id, req.user);

    const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }
    const currentJobStatus = deriveJobStatus(order);
    if (
      ['picked_up', 'in_transit', 'delivered', 'cancelled'].includes(order.status) ||
      [JOB_STATUSES.IN_TRANSIT, JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING, JOB_STATUSES.PAID, JOB_STATUSES.CANCELLED].includes(currentJobStatus)
    ) {
      return res.status(409).json({
        success: false,
        code: 'CANNOT_CANCEL_ORDER_STATE',
        error: `Cannot cancel order in state "${order.status}"`,
      });
    }

    appDb.transaction(() => {
      appDb.execute(
        "UPDATE orders SET status = 'cancelled', job_status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [id]
      );
      appDb.execute(
        "UPDATE trips SET status = 'CANCELLED', end_time = COALESCE(end_time, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED')",
        [id]
      );
      if (order.driver_id) {
        appDb.execute("UPDATE vehicles SET status = 'AVAILABLE', updated_at = CURRENT_TIMESTAMP WHERE driver_id = ?", [
          order.driver_id,
        ]);
      }
    });

    const updated = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    try {
      getTrackingGateway()?.broadcastOrderCancelled?.(id);
    } catch {
      // Best-effort WS broadcast
    }
    res.json({ success: true, message: 'Order cancelled successfully', data: enrichOrderRow(updated) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});

/**
 * Update order status with strict role authorization and forward-only FSM checks
 */
orderRouter.patch('/:id/status', (req, res) => {
  try {
    const { id } = req.params;
    const { status, driverId, arrivalDistanceMeters } = req.body;

    RowLevelSecurity.assertOwnership('orders', id, req.user);

    const existing = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    const role = req.user.role;
    if (role !== 'driver' && role !== 'admin') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_STATUS_MUTATION',
        error: 'Only assigned drivers or administrators may transition shipment status',
      });
    }

    if (role === 'driver' && existing.driver_id !== req.user.id) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_NOT_ASSIGNED_DRIVER',
        error: 'You are not the assigned driver for this order',
      });
    }

    if (status === 'delivered' || status === 'COMPLETED') {
      const result = completeOrderAtomic(id, {
        trigger: req.body?.trigger || 'driver_manual',
        driverId: role === 'driver' ? req.user.id : null,
        arrivalDistanceMeters: arrivalDistanceMeters ?? null,
      });
      return res.json({
        success: true,
        alreadyCompleted: result.alreadyCompleted,
        data: {
          ...result.order,
          driverDetails: result.driverDetails,
        },
      });
    }

    const validStatuses = ['pending', 'assigned', 'picked_up', 'in_transit', 'cancelled'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ success: false, error: `Invalid status: ${status}` });
    }

    const currentJobStatus = deriveJobStatus(existing);
    if (
      ['delivered', 'cancelled'].includes(existing.status) ||
      [JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING, JOB_STATUSES.PAID, JOB_STATUSES.CANCELLED].includes(currentJobStatus)
    ) {
      return res.status(409).json({
        success: false,
        code: 'TERMINAL_ORDER_STATE',
        error: `Cannot transition order out of terminal/post-completion state "${existing.status}"`,
      });
    }

    const allowedTransitions = {
      pending: role === 'admin' ? ['pending', 'assigned', 'cancelled'] : [],
      assigned: ['assigned', 'picked_up', 'in_transit', ...(role === 'admin' ? ['cancelled'] : [])],
      picked_up: ['picked_up', 'in_transit'],
      in_transit: ['in_transit'],
    };

    const allowedNext = allowedTransitions[existing.status] || [];
    if (!allowedNext.includes(status)) {
      return res.status(409).json({
        success: false,
        code: 'INVALID_STATE_TRANSITION',
        error: `Invalid transition from "${existing.status}" to "${status}" for role "${role}"`,
      });
    }

    const nextJobStatus =
      status === 'pending'
        ? 'DISPATCHED_PENDING_ACCEPTANCE'
        : status === 'assigned'
          ? 'DRIVER_ACCEPTED'
          : status === 'cancelled'
            ? 'CANCELLED'
            : 'IN_TRANSIT';

    appDb.transaction(() => {
      if (driverId && role === 'admin') {
        appDb.execute(
          'UPDATE orders SET status = ?, job_status = ?, driver_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [status, nextJobStatus, driverId, id]
        );
      } else {
        appDb.execute(
          'UPDATE orders SET status = ?, job_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [status, nextJobStatus, id]
        );
      }

      if (status === 'picked_up' || status === 'in_transit') {
        appDb.execute("UPDATE trips SET status = 'IN_TRANSIT', updated_at = CURRENT_TIMESTAMP WHERE order_id = ?", [id]);
      } else if (status === 'cancelled') {
        appDb.execute(
          "UPDATE trips SET status = 'CANCELLED', end_time = COALESCE(end_time, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE order_id = ?",
          [id]
        );
        if (existing.driver_id) {
          appDb.execute("UPDATE vehicles SET status = 'AVAILABLE', updated_at = CURRENT_TIMESTAMP WHERE driver_id = ?", [
            existing.driver_id,
          ]);
        }
      }
    });

    const updated = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [id]);
    res.json({ success: true, data: enrichOrderRow(updated) });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  }
});
