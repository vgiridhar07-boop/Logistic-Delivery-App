import { Router } from 'express';
import { getTrackingGateway } from '../services/trackingGateway.js';
import { telemetryRateLimiter, validateStrictSchema } from '../middleware/distributedRateLimiter.js';
import { authenticateToken } from '../middleware/authenticate.js';
import { appDb } from '../db/database.js';
import { deriveJobStatus, normalizeDriverUpiTarget } from '../../src/utils/upiValidation.js';
import { CANONICAL_VEHICLE_TIERS, normalizeVehicleType } from '../config/canonicalVehicles.js';

export const trackingRouter = Router();

/**
 * GET /api/tracking/trip/:tripId
 * Returns last-known live position, dynamic ETA, and historical breadcrumbs
 */
trackingRouter.get('/trip/:tripId', authenticateToken, async (req, res) => {
  try {
    const { tripId } = req.params;
    const trip = appDb.queryOne('SELECT * FROM trips WHERE id = ? OR order_id = ?', [tripId, tripId]);
    const targetOrderId = trip?.order_id || tripId;
    const order = appDb.queryOne(
      'SELECT id, user_id, driver_id, status, job_status, payment_status, arrival_distance_meters, assigned_driver_upi_id, assigned_driver_name FROM orders WHERE id = ?',
      [targetOrderId]
    );

    if (!trip && !order) {
      return res.status(404).json({ success: false, error: 'Trip or order not found' });
    }

    const reqUserId = req.user.id || req.user.userId;
    const isAdmin = req.user.role === 'admin';
    const isOrderParticipant = Boolean(
      order && (order.user_id === reqUserId || (order.driver_id && order.driver_id === reqUserId))
    );
    const isTripDriver = Boolean(trip && trip.driver_id === reqUserId);
    if (!isAdmin && !isOrderParticipant && !isTripDriver) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: you do not have access to this trip',
      });
    }

    const gateway = getTrackingGateway();
    const canonicalTripId = trip?.id || tripId;
    const lastPosition = await gateway.getLastKnownPosition(canonicalTripId);
    const breadcrumbs = appDb.query(
      'SELECT latitude, longitude, heading, speed_kmh, recorded_at FROM trip_breadcrumbs WHERE trip_id = ? ORDER BY recorded_at ASC',
      [canonicalTripId]
    );

    res.json({
      success: true,
      tripId: canonicalTripId,
      tripStatus: trip?.status || (order ? deriveJobStatus(order) : 'UNKNOWN'),
      orderStatus: order?.status || null,
      jobStatus: order ? deriveJobStatus(order) : null,
      paymentStatus: order?.payment_status || null,
      arrivalDistanceMeters: order?.arrival_distance_meters ?? null,
      routePolyline: trip?.route_polyline || null,
      lastPosition,
      breadcrumbCount: breadcrumbs.length,
      breadcrumbs,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/tracking/telemetry
 * Ingests live telemetry via HTTP fallback (rate-limited to 60 updates/min per vehicle)
 */
trackingRouter.post(
  '/telemetry',
  authenticateToken,
  telemetryRateLimiter,
  validateStrictSchema(
    ['vehicle_id', 'trip_id', 'latitude', 'longitude', 'heading', 'speed_kmh', 'accuracy_m', 'timestamp'],
    ['vehicle_id', 'trip_id', 'latitude', 'longitude']
  ),
  async (req, res) => {
    try {
      if (req.user.role !== 'driver' && req.user.role !== 'admin') {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: only authorized drivers can submit telemetry',
        });
      }

      if (req.user.role !== 'admin') {
        const reqUserId = req.user.id || req.user.userId;
        const { vehicle_id, trip_id } = req.body;
        const ownedVehicle = appDb.queryOne('SELECT id, driver_id FROM vehicles WHERE id = ? OR driver_id = ? LIMIT 1', [
          vehicle_id,
          reqUserId,
        ]);
        const tripOrOrder = appDb.queryOne(
          'SELECT t.driver_id AS trip_driver_id, o.driver_id AS order_driver_id FROM trips t LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = ? OR t.order_id = ? LIMIT 1',
          [trip_id, trip_id]
        );
        const orderOnly = tripOrOrder
          ? null
          : appDb.queryOne('SELECT driver_id FROM orders WHERE id = ? LIMIT 1', [trip_id]);
        const expectedDriverId = tripOrOrder?.order_driver_id || tripOrOrder?.trip_driver_id || orderOnly?.driver_id;

        if (ownedVehicle && ownedVehicle.driver_id !== reqUserId) {
          return res.status(403).json({ success: false, error: 'Forbidden: vehicle belongs to another driver' });
        }
        if (expectedDriverId && expectedDriverId !== reqUserId) {
          return res.status(403).json({ success: false, error: 'Forbidden: trip is assigned to another driver' });
        }
      }

      const gateway = getTrackingGateway();
      const result = await gateway.ingestTelemetry(req.body);
      res.json({ success: true, telemetryStatus: result });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  }
);

/**
 * GET /api/tracking/driver-status
 * Fetches driver's saved vehicle tier, live status, and UPI payout verification.
 */
trackingRouter.get('/driver-status', authenticateToken, (req, res) => {
  try {
    const driverId = req.user.id;
    const driverUser = appDb.queryOne('SELECT id, role, upi_id, phonepe_number FROM users WHERE id = ?', [driverId]);
    const upiCheck = normalizeDriverUpiTarget(driverUser?.upi_id || driverUser?.phonepe_number);
    const vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [driverId]);
    res.json({
      success: true,
      driverId,
      status: vehicle?.status || 'OFFLINE',
      vehicleTier: vehicle?.vehicle_tier || 'tier_1_bike',
      upiId: upiCheck.valid ? upiCheck.upiId : '',
      vehicle: vehicle || null,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/tracking/driver-status
 * Toggles driver online/offline status and updates live hardware coordinates & vehicle tier in database.
 * Blocks drivers from going Online without a valid PhonePe / UPI payment ID and valid GPS coordinates.
 */
trackingRouter.post('/driver-status', authenticateToken, async (req, res) => {
  try {
    const {
      isOnline,
      latitude,
      longitude,
      heading = 0,
      speedKmh = 0,
      upiId,
      phonePeNumber,
      paymentInput,
      vehicleTier,
      registrationNo,
      modelName,
    } = req.body;
    const driverId = req.user.id;
    const wantsOnline = Boolean(isOnline);

    // Optional inline update of driver PhonePe / UPI profile
    const inlinePaymentInput = paymentInput ?? upiId ?? phonePeNumber;
    if (inlinePaymentInput && String(inlinePaymentInput).trim()) {
      const inlineNorm = normalizeDriverUpiTarget(String(inlinePaymentInput));
      if (!inlineNorm.valid) {
        return res.status(400).json({
          success: false,
          code: 'DRIVER_UPI_INVALID',
          error: inlineNorm.error,
        });
      }
      appDb.execute(
        'UPDATE users SET upi_id = ?, phonepe_number = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [inlineNorm.upiId, inlineNorm.phonePeNumber || '', driverId]
      );
    }

    const driverUser = appDb.queryOne('SELECT id, role, upi_id, phonepe_number FROM users WHERE id = ?', [
      driverId,
    ]);
    const upiCheck = normalizeDriverUpiTarget(driverUser?.upi_id || driverUser?.phonepe_number);

    // Find driver's vehicle before validating coordinates
    let vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [driverId]);

    const parsedLat = latitude !== null && latitude !== undefined && latitude !== '' ? Number(latitude) : null;
    const parsedLng = longitude !== null && longitude !== undefined && longitude !== '' ? Number(longitude) : null;
    const hasIncomingCoords =
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng) &&
      Math.abs(parsedLat) <= 90 &&
      Math.abs(parsedLng) <= 180;

    const effectiveLat = hasIncomingCoords ? parsedLat : vehicle?.current_lat ?? null;
    const effectiveLng = hasIncomingCoords ? parsedLng : vehicle?.current_lng ?? null;

    if (wantsOnline && (!Number.isFinite(Number(effectiveLat)) || !Number.isFinite(Number(effectiveLng)) || effectiveLat === null || effectiveLng === null)) {
      if (vehicle) {
        appDb.execute("UPDATE vehicles SET status = 'OFFLINE', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [
          vehicle.id,
        ]);
      }
      return res.status(400).json({
        success: false,
        code: 'GPS_COORDS_REQUIRED',
        error: 'Valid GPS coordinates are required before going Online.',
      });
    }

    // Check active order before allowing vehicle tier change or overwriting BUSY status
    const activeOrder = appDb.queryOne(
      `SELECT id FROM orders
       WHERE driver_id = ?
         AND status IN ('assigned', 'picked_up', 'in_transit')
         AND COALESCE(job_status, '') NOT IN ('COMPLETED', 'PAYMENT_PENDING', 'PAID', 'CANCELLED')
       LIMIT 1`,
      [driverId]
    );

    const hasExplicitTier = vehicleTier !== undefined && vehicleTier !== null && String(vehicleTier).trim() !== '';
    const canonicalTier = hasExplicitTier
      ? normalizeVehicleType(String(vehicleTier))
      : vehicle?.vehicle_tier || 'tier_1_bike';

    if (activeOrder && vehicle && hasExplicitTier && canonicalTier !== normalizeVehicleType(vehicle.vehicle_tier)) {
      return res.status(409).json({
        success: false,
        code: 'ACTIVE_ORDER_TIER_LOCKED',
        error: 'Cannot switch vehicle tier while you have an active delivery order.',
      });
    }

    const status = activeOrder ? 'BUSY' : (wantsOnline ? 'AVAILABLE' : 'OFFLINE');
    const tierSpec = CANONICAL_VEHICLE_TIERS[canonicalTier] || CANONICAL_VEHICLE_TIERS.tier_1_bike;

    if (!vehicle) {
      const newVehId = `veh-${Date.now()}`;
      const reg =
        (registrationNo && String(registrationNo).trim().toUpperCase()) ||
        `DRV-${String(driverId).replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase()}-${Date.now().toString().slice(-3)}`;
      const model = (modelName && String(modelName).trim()) || tierSpec.name;

      appDb.execute(
        `INSERT INTO vehicles (id, driver_id, vehicle_tier, max_weight_kg, effective_capacity_kg, registration_no, model_name, status, current_lat, current_lng, heading, speed_kmh)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newVehId,
          driverId,
          canonicalTier,
          tierSpec.maxWeightKg,
          tierSpec.effectiveCapacityKg,
          reg,
          model,
          status,
          effectiveLat,
          effectiveLng,
          heading,
          speedKmh,
        ]
      );
      vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE id = ?', [newVehId]);
    } else {
      appDb.execute(
        `UPDATE vehicles
         SET status = ?,
             vehicle_tier = ?,
             max_weight_kg = ?,
             effective_capacity_kg = ?,
             current_lat = COALESCE(?, current_lat),
             current_lng = COALESCE(?, current_lng),
             heading = ?,
             speed_kmh = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          status,
          canonicalTier,
          tierSpec.maxWeightKg,
          tierSpec.effectiveCapacityKg,
          hasIncomingCoords ? parsedLat : null,
          hasIncomingCoords ? parsedLng : null,
          heading,
          speedKmh,
          vehicle.id,
        ]
      );
      vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE id = ?', [vehicle.id]);
    }

    res.json({
      success: true,
      driverId,
      status,
      vehicleTier: vehicle?.vehicle_tier || canonicalTier,
      upiId: upiCheck.valid ? upiCheck.upiId : '',
      vehicle,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

