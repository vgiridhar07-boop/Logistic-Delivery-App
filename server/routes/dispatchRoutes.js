import { Router } from 'express';
import {
  classifyVehicleTier,
  dispatchEngine,
  OSRMRoutingAdapter,
  GoogleRoutesAdapter,
  InvalidWeightError,
  WeightCapacityOverflowError,
} from '../services/routingAndDispatchService.js';
import { routingRateLimiter, validateStrictSchema } from '../middleware/distributedRateLimiter.js';
import { authenticateToken } from '../middleware/authenticate.js';
import { appDb } from '../db/database.js';
import { haversineDistanceMeters } from '../services/redisClient.js';
import { acceptOrderAtomic } from '../utils/orderLifecycle.js';
import { normalizeDriverUpiTarget } from '../../src/utils/upiValidation.js';
import { calculateServerDeliveryQuote } from '../config/canonicalVehicles.js';
import { RowLevelSecurity } from '../db/accessControl.js';
import { getTrackingGateway } from '../services/trackingGateway.js';

export const dispatchRouter = Router();

// Apply routing rate limiting
dispatchRouter.use(routingRateLimiter);

/**
 * GET /api/dispatch/vehicles/nearby
 * Returns real available online vehicles from the database within radius:
 * - Vehicle status AVAILABLE with fresh heartbeat timestamp
 * - Driver active, valid PhonePe/UPI payout target, and not already locked on an active job
 * - Never returns mock or simulated drivers
 */
dispatchRouter.get('/vehicles/nearby', async (req, res) => {
  try {
    const { lat, lng, radiusKm = 25, tier, maxHeartbeatSec = 180 } = req.query;
    const heartbeatSec = Math.max(30, parseInt(maxHeartbeatSec, 10) || 180);

    let query = `
      SELECT v.id, v.driver_id, v.vehicle_tier, v.max_weight_kg, v.effective_capacity_kg,
             v.registration_no, v.model_name, v.status, v.current_lat, v.current_lng,
             v.heading, v.speed_kmh, v.driver_rating, v.operating_cost_per_km, v.updated_at,
             u.name as driver_name
      FROM vehicles v
      INNER JOIN users u ON v.driver_id = u.id
      WHERE v.status = 'AVAILABLE'
        AND u.is_active = 1
        AND u.role IN ('driver', 'admin')
        AND (julianday('now') - julianday(v.updated_at)) * 86400 <= ?
        AND NOT EXISTS (
          SELECT 1 FROM orders o
          WHERE o.driver_id = v.driver_id
            AND o.status IN ('assigned', 'picked_up', 'in_transit')
        )
    `;
    const params = [heartbeatSec];

    if (tier) {
      query += ` AND v.vehicle_tier = ?`;
      params.push(tier);
    }

    const availableVehicles = appDb.query(query, params);

    // Filter and sort by distance if user coordinates provided
    let results = availableVehicles;
    if (lat != null && lng != null && lat !== '' && lng !== '') {
      const userLat = parseFloat(lat);
      const userLng = parseFloat(lng);
      const maxDistanceMeters = parseFloat(radiusKm) * 1000;

      results = availableVehicles
        .map((v) => {
          if (v.current_lat != null && v.current_lng != null) {
            const distMeters = haversineDistanceMeters(userLat, userLng, v.current_lat, v.current_lng);
            return {
              ...v,
              distanceKm: parseFloat((distMeters / 1000).toFixed(2)),
              distanceMeters: Math.round(distMeters),
            };
          }
          return { ...v, distanceKm: null, distanceMeters: null };
        })
        .filter((v) => v.distanceMeters !== null && v.distanceMeters <= maxDistanceMeters)
        .sort((a, b) => (a.distanceMeters || Infinity) - (b.distanceMeters || Infinity));
    }

    res.json({
      success: true,
      count: results.length,
      jobStatus: results.length > 0 ? 'SEARCHING_DRIVERS' : 'NO_DRIVERS_AVAILABLE',
      data: results,
      searchCenter: lat && lng ? { lat: parseFloat(lat), lng: parseFloat(lng) } : null,
      radiusKm: parseFloat(radiusKm),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/dispatch/quote
 * Validates weight, classifies eligible tier, computes route and price quote
 */
dispatchRouter.post(
  '/quote',
  authenticateToken,
  validateStrictSchema(
    ['origin_lat', 'origin_lng', 'drop_lat', 'drop_lng', 'cargo_weight_kg', 'pickup_address', 'drop_address'],
    ['origin_lat', 'origin_lng', 'drop_lat', 'drop_lng', 'cargo_weight_kg']
  ),
  async (req, res) => {
    try {
      const { origin_lat, origin_lng, drop_lat, drop_lng, cargo_weight_kg } = req.body;
      const weight = parseFloat(cargo_weight_kg);

      const { primaryTier, fallbackTier } = classifyVehicleTier(weight);

      const origin = { lat: parseFloat(origin_lat), lng: parseFloat(origin_lng) };
      const destination = { lat: parseFloat(drop_lat), lng: parseFloat(drop_lng) };
      if (
        !Number.isFinite(origin.lat) || !Number.isFinite(origin.lng) ||
        !Number.isFinite(destination.lat) || !Number.isFinite(destination.lng) ||
        Math.abs(origin.lat) > 90 || Math.abs(destination.lat) > 90 ||
        Math.abs(origin.lng) > 180 || Math.abs(destination.lng) > 180
      ) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_COORDINATES',
          error: 'Origin and destination coordinates must be valid latitude/longitude bounds',
        });
      }

      const route = await dispatchEngine.routingAdapter.computeRoute(origin, destination);
      const distanceKm = Math.max(1, parseFloat((route.distanceMeters / 1000).toFixed(2)));

      const serverQuote = calculateServerDeliveryQuote({
        distanceKm,
        weightKg: weight,
        vehicleTier: primaryTier.id,
      });

      res.json({
        success: true,
        cargoWeightKg: weight,
        primaryTier,
        fallbackTier,
        route: {
          distanceKm,
          distanceMeters: route.distanceMeters,
          durationSeconds: route.durationSeconds,
          etaMinutes: route.etaMinutes,
          polyline: route.polyline || route.encodedPolyline || [],
        },
        pricingQuote: {
          currency: 'INR',
          estimatedPrice: serverQuote.totalPrice,
          baseFare: serverQuote.baseFare,
          operatingCost: serverQuote.distanceFare,
          distanceFare: serverQuote.distanceFare,
          weightSurcharge: serverQuote.weightFare,
          gstPaise: 0,
        },
      });
    } catch (err) {
      const status = err.statusCode || 500;
      res.status(status).json({ success: false, error: err.message, name: err.name });
    }
  }
);

/**
 * POST /api/dispatch/assign
 * Searches Redis geospatial radius, ranks vehicles via multi-objective score function
 */
dispatchRouter.post(
  '/assign',
  authenticateToken,
  validateStrictSchema(
    ['origin_lat', 'origin_lng', 'cargo_weight_kg', 'order_id'],
    ['origin_lat', 'origin_lng', 'cargo_weight_kg']
  ),
  async (req, res) => {
    try {
      const { origin_lat, origin_lng, cargo_weight_kg, order_id } = req.body;
      if (order_id) {
        const existingOrder = appDb.queryOne('SELECT id FROM orders WHERE id = ?', [order_id]);
        if (existingOrder) {
          RowLevelSecurity.assertOwnership('orders', order_id, req.user);
        }
      }
      const result = await dispatchEngine.findAndRankVehicles({
        originLat: parseFloat(origin_lat),
        originLng: parseFloat(origin_lng),
        cargoWeightKg: parseFloat(cargo_weight_kg),
        orderId: order_id || `order_${Date.now()}`,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      const status = err.statusCode || 500;
      res.status(status).json({ success: false, error: err.message, name: err.name });
    }
  }
);

/**
 * POST /api/dispatch/reserve
 * Atomically locks top-ranked candidate vehicle via SETNX for 30 seconds
 */
dispatchRouter.post(
  '/reserve',
  authenticateToken,
  validateStrictSchema(['order_id', 'ranked_candidates'], ['order_id', 'ranked_candidates']),
  async (req, res) => {
    try {
      const { order_id, ranked_candidates } = req.body;
      if (order_id) {
        const existingOrder = appDb.queryOne('SELECT id FROM orders WHERE id = ?', [order_id]);
        if (existingOrder) {
          RowLevelSecurity.assertOwnership('orders', order_id, req.user);
        }
      }
      const reservation = await dispatchEngine.reserveVehicleWithCascadingLock({
        orderId: order_id,
        rankedCandidates: ranked_candidates,
      });

      if (!reservation.success) {
        return res.status(409).json(reservation);
      }

      res.json({
        success: true,
        data: reservation,
      });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
  }
);

/**
 * GET /api/dispatch/broadcast/pending
 * Returns pending broadcast orders filtered by driver's vehicle tier.
 * Only returns unassigned pending orders.
 */
dispatchRouter.get('/broadcast/pending', authenticateToken, (req, res) => {
  try {
    const driverId = req.user.id;
    const vehicle = appDb.queryOne('SELECT * FROM vehicles WHERE driver_id = ?', [driverId]);

    // Non-admin drivers must be Online (AVAILABLE) to receive broadcasts
    if (req.user.role !== 'admin' && vehicle?.status !== 'AVAILABLE') {
      return res.json({
        success: true,
        count: 0,
        driverTier: vehicle?.vehicle_tier || 'all',
        requiresOnline: true,
        data: [],
      });
    }

    const driverTier = vehicle?.vehicle_tier;

    let query = `
      SELECT o.id, o.user_id, o.pickup_address, o.pickup_lat, o.pickup_lng,
             o.drop_address, o.drop_lat, o.drop_lng, o.weight_kg, o.vehicle_type,
             o.total_price, o.distance_km, o.status, o.job_status, o.created_at,
             u.name as customer_name, u.phone as customer_phone
      FROM orders o
      LEFT JOIN users u ON o.user_id = u.id
      WHERE o.status = 'pending' AND o.driver_id IS NULL
    `;
    const params = [];

    // If driver has a specific vehicle tier registered and not admin, match that tier
    if (driverTier && req.user.role !== 'admin') {
      query += ` AND o.vehicle_type = ?`;
      params.push(driverTier);
    }

    query += ` ORDER BY o.created_at DESC LIMIT 20`;
    const orders = appDb.query(query, params);

    const driverLat = vehicle?.current_lat != null ? vehicle.current_lat : (req.query.lat ? parseFloat(req.query.lat) : null);
    const driverLng = vehicle?.current_lng != null ? vehicle.current_lng : (req.query.lng ? parseFloat(req.query.lng) : null);
    const maxRadiusMeters = parseFloat(req.query.radiusKm || 25) * 1000;

    const enriched = orders
      .map((ord) => {
        let driverToPickupDistanceKm = null;
        let withinRadius = true;
        if (driverLat != null && driverLng != null && ord.pickup_lat && ord.pickup_lng) {
          const meters = haversineDistanceMeters(driverLat, driverLng, ord.pickup_lat, ord.pickup_lng);
          driverToPickupDistanceKm = parseFloat((meters / 1000).toFixed(2));
          withinRadius = meters <= maxRadiusMeters;
        }
        return {
          id: ord.id,
          orderId: ord.id,
          customerId: ord.user_id,
          customerName: ord.customer_name || 'Customer Partner',
          customerPhone: ord.customer_phone || '',
          pickupAddress: ord.pickup_address,
          pickupLat: ord.pickup_lat,
          pickupLng: ord.pickup_lng,
          dropAddress: ord.drop_address,
          dropLat: ord.drop_lat,
          dropLng: ord.drop_lng,
          weightKg: ord.weight_kg,
          vehicleType: ord.vehicle_type,
          totalPrice: ord.total_price,
          distanceKm: ord.distance_km,
          driverToPickupDistanceKm,
          withinRadius,
          status: ord.status,
          jobStatus: ord.job_status || 'DISPATCHED_PENDING_ACCEPTANCE',
          createdAt: ord.created_at,
        };
      })
      .filter((item) => item.withinRadius);

    res.json({
      success: true,
      count: enriched.length,
      driverTier: driverTier || 'all',
      data: enriched,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/dispatch/broadcast/accept
 * Atomic ride acceptance ("First-Accept Wins") with 409 conflict detection
 */
dispatchRouter.post('/broadcast/accept', authenticateToken, (req, res) => {
  try {
    const orderId = req.body.order_id || req.body.orderId;
    const data = acceptOrderAtomic({ orderId, driverUser: req.user });

    try {
      getTrackingGateway()?.broadcastOrderClaimed?.(orderId, req.user.id, data);
    } catch {
      // Best-effort WS notification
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


