import { appDb } from '../db/database.js';
import {
  JOB_STATUSES,
  deriveJobStatus,
  normalizeDriverUpiTarget,
} from '../../src/utils/upiValidation.js';
import { normalizeVehicleType } from '../config/canonicalVehicles.js';

export class OrderLifecycleError extends Error {
  constructor(message, statusCode = 400, code = 'ORDER_LIFECYCLE_ERROR') {
    super(message);
    this.name = 'OrderLifecycleError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function enrichOrderRow(order) {
  if (!order) return null;
  const jobStatus = deriveJobStatus(order);
  const paymentStatus = order.payment_status || (jobStatus === JOB_STATUSES.PAID ? 'PAID' : 'LOCKED');
  const trip = appDb.queryOne('SELECT id, vehicle_id FROM trips WHERE order_id = ? LIMIT 1', [order.id]);

  return {
    ...order,
    jobStatus,
    paymentStatus,
    marketplacePaymentStatus: order.marketplace_payment_status || (jobStatus === JOB_STATUSES.PAID ? 'PAID' : 'UNPAID'),
    settlementStatus: order.settlement_status || 'PENDING',
    grossAmountPaise: Number(order.gross_amount_paise) || Math.round(Number(order.total_price || 0) * 100),
    commissionPaise: Number(order.commission_paise || 0),
    driverSharePaise: Number(order.driver_share_paise || 0),
    isDemo: Boolean(order.is_demo),
    tripId: trip?.id || order.id,
    vehicle_id: trip?.vehicle_id || order.vehicle_id || null,
    assignedDriverId: order.driver_id || null,
    assignedDriverName: order.assigned_driver_name || null,
    assignedDriverUpiId: null,
    assignedDriverPhonePe: null,
  };
}

export function buildDriverDetailsForOrder(order, vehicleOverride = null) {
  if (!order?.driver_id) return null;

  const driverUser = appDb.queryOne(
    'SELECT id, name, phone FROM users WHERE id = ?',
    [order.driver_id]
  );
  const vehicle =
    vehicleOverride || appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [order.driver_id]);

  return {
    id: order.driver_id,
    vehicleId: vehicle?.id || '',
    name: order.assigned_driver_name || driverUser?.name || 'Assigned Driver',
    phone: driverUser?.phone || '',
    registrationNo: vehicle?.registration_no || '',
    vehicleModel: vehicle?.model_name || '',
    vehicleType: vehicle?.vehicle_tier || order.vehicle_type,
    currentLat: vehicle?.current_lat ?? null,
    currentLng: vehicle?.current_lng ?? null,
  };
}

/**
 * Atomic First-Accept-Wins handler shared by /api/orders/:id/accept and /api/dispatch/broadcast/accept.
 * Validates vehicle readiness and atomically assigns the order without exposing personal driver UPI handles.
 */
export function acceptOrderAtomic({ orderId, driverUser }) {
  if (!orderId) {
    throw new OrderLifecycleError('Missing order_id', 400, 'MISSING_ORDER_ID');
  }
  if (!driverUser || (driverUser.role !== 'driver' && driverUser.role !== 'admin')) {
    throw new OrderLifecycleError('Only authorized drivers can accept orders', 403, 'FORBIDDEN');
  }

  const driverRecord = appDb.queryOne(
    'SELECT id, name, phone FROM users WHERE id = ? AND is_active = 1',
    [driverUser.id]
  );
  if (!driverRecord) {
    throw new OrderLifecycleError('Driver account not found or inactive', 404, 'DRIVER_NOT_FOUND');
  }

  const vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [driverUser.id]);

  try {
    appDb.transaction(() => {
      const targetOrder = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
      if (!targetOrder) {
        throw new OrderLifecycleError('Order not found', 404, 'ORDER_NOT_FOUND');
      }

      if (driverUser.role !== 'admin') {
        if (!vehicle) {
          throw new OrderLifecycleError(
            'Register your vehicle and go Online before accepting rides.',
            400,
            'DRIVER_VEHICLE_REQUIRED'
          );
        }
        const driverTier = normalizeVehicleType(vehicle.vehicle_tier);
        const orderTier = normalizeVehicleType(targetOrder.vehicle_type);
        if (driverTier !== orderTier) {
          throw new OrderLifecycleError(
            `Vehicle tier mismatch: your registered vehicle (${driverTier}) does not match order requirement (${orderTier}).`,
            409,
            'VEHICLE_TIER_MISMATCH'
          );
        }
      }

      const activeJob = appDb.queryOne(
        `SELECT id FROM orders
         WHERE driver_id = ?
           AND id != ?
           AND status IN ('assigned', 'picked_up', 'in_transit')
           AND COALESCE(job_status, '') NOT IN ('COMPLETED', 'PAYMENT_PENDING', 'PAID', 'CANCELLED')
         LIMIT 1`,
        [driverRecord.id, orderId]
      );
      if (activeJob) {
        throw new OrderLifecycleError(
          `Complete active order ${activeJob.id} before accepting another consignment`,
          409,
          'DRIVER_ALREADY_HAS_ACTIVE_ORDER'
        );
      }

      const mutation = appDb.execute(
        `UPDATE orders
         SET status = 'assigned',
             job_status = 'DRIVER_ACCEPTED',
             driver_id = ?,
             assigned_driver_name = ?,
             assigned_driver_phonepe = '',
             assigned_driver_upi_id = '',
             payment_status = 'LOCKED',
             marketplace_payment_status = 'UNPAID',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'pending' AND driver_id IS NULL`,
        [
          driverRecord.id,
          driverRecord.name,
          orderId,
        ]
      );

      if (mutation.changes === 0) {
        throw new OrderLifecycleError(
          'Order already accepted by another driver or no longer available',
          409,
          'ORDER_CONFLICT'
        );
      }

      if (vehicle) {
        appDb.execute("UPDATE vehicles SET status = 'BUSY', updated_at = CURRENT_TIMESTAMP WHERE driver_id = ?", [
          driverRecord.id,
        ]);

        const fallbackPolyline =
          Number.isFinite(Number(targetOrder.pickup_lat)) &&
          Number.isFinite(Number(targetOrder.pickup_lng)) &&
          Number.isFinite(Number(targetOrder.drop_lat)) &&
          Number.isFinite(Number(targetOrder.drop_lng)) &&
          (Number(targetOrder.pickup_lat) !== 0 || Number(targetOrder.drop_lat) !== 0)
            ? JSON.stringify([
                [Number(targetOrder.pickup_lat), Number(targetOrder.pickup_lng)],
                [Number(targetOrder.drop_lat), Number(targetOrder.drop_lng)],
              ])
            : '[]';

        appDb.execute(
          `INSERT OR IGNORE INTO trips (
            id, order_id, vehicle_id, driver_id, status, route_polyline, current_lat, current_lng
          ) VALUES (?, ?, ?, ?, 'DISPATCHED', ?, ?, ?)`,
          [
            orderId,
            orderId,
            vehicle.id,
            driverRecord.id,
            fallbackPolyline,
            vehicle.current_lat ?? null,
            vehicle.current_lng ?? null,
          ]
        );
      }
    });
  } catch (err) {
    if (err instanceof OrderLifecycleError) throw err;
    if (String(err?.message || '').includes('idx_orders_one_active_per_driver')) {
      throw new OrderLifecycleError(
        'Complete your current active order before accepting another consignment',
        409,
        'DRIVER_ALREADY_HAS_ACTIVE_ORDER'
      );
    }
    throw err;
  }

  const order = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
  const customer = appDb.queryOne('SELECT name, phone FROM users WHERE id = ?', [order.user_id]);
  const driverDetails = buildDriverDetailsForOrder(order, vehicle);

  return {
    ...enrichOrderRow(order),
    customerName: customer?.name || 'Customer',
    customerPhone: customer?.phone || '',
    assignedDriverId: driverRecord.id,
    driverDetails,
  };
}

/**
 * Atomic, idempotent ride completion transition (triggered either by driver manual completion
 * OR destination geofence arrival detection). Safe against duplicate taps and GPS retries.
 */
export function completeOrderAtomic(
  orderId,
  { trigger = 'driver_manual', driverId = null, arrivalDistanceMeters = null } = {}
) {
  if (!orderId) {
    throw new OrderLifecycleError('Missing orderId', 400, 'MISSING_ORDER_ID');
  }

  const existing = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!existing) {
    throw new OrderLifecycleError('Order not found', 404, 'ORDER_NOT_FOUND');
  }

  if (driverId && existing.driver_id !== driverId) {
    throw new OrderLifecycleError('Only the assigned driver can complete this order', 403, 'FORBIDDEN');
  }

  if (!existing.driver_id) {
    throw new OrderLifecycleError('Cannot complete an unassigned order', 409, 'NOT_ASSIGNED');
  }

  const currentJobStatus = deriveJobStatus(existing);
  if (
    currentJobStatus === JOB_STATUSES.COMPLETED ||
    currentJobStatus === JOB_STATUSES.PAYMENT_PENDING ||
    currentJobStatus === JOB_STATUSES.PAID
  ) {
    return {
      alreadyCompleted: true,
      trigger,
      order: enrichOrderRow(existing),
      driverDetails: buildDriverDetailsForOrder(existing),
    };
  }

  if (currentJobStatus === JOB_STATUSES.CANCELLED || existing.status === 'cancelled') {
    throw new OrderLifecycleError('Cannot complete a cancelled order', 409, 'ORDER_CANCELLED');
  }

  appDb.transaction(() => {
    const mutation = appDb.execute(
      `UPDATE orders
       SET status = 'delivered',
           job_status = 'COMPLETED',
           payment_status = 'PAYMENT_PENDING',
           completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
           arrival_distance_meters = COALESCE(?, arrival_distance_meters),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?
         AND driver_id IS NOT NULL
         AND status IN ('assigned', 'picked_up', 'in_transit')
         AND COALESCE(job_status, '') NOT IN ('COMPLETED', 'PAYMENT_PENDING', 'PAID', 'CANCELLED')`,
      [arrivalDistanceMeters, orderId]
    );

    if (mutation.changes > 0) {
      appDb.execute(
        "UPDATE vehicles SET status = 'AVAILABLE', updated_at = CURRENT_TIMESTAMP WHERE driver_id = ?",
        [existing.driver_id]
      );
      appDb.execute(
        "UPDATE trips SET status = 'COMPLETED', end_time = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status != 'COMPLETED'",
        [orderId]
      );
    }
  });

  const updated = appDb.queryOne('SELECT * FROM orders WHERE id = ?', [orderId]);
  return {
    alreadyCompleted: false,
    trigger,
    order: enrichOrderRow(updated),
    driverDetails: buildDriverDetailsForOrder(updated),
  };
}
