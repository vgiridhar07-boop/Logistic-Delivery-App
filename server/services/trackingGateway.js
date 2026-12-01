import { WebSocketServer, WebSocket } from 'ws';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { redis, haversineDistanceMeters } from './redisClient.js';
import { appDb } from '../db/database.js';
import { dispatchEngine } from './routingAndDispatchService.js';
import { DEFAULT_ARRIVAL_GEOFENCE_METERS, isWithinGeofenceMeters } from '../../src/utils/upiValidation.js';
import { completeOrderAtomic } from '../utils/orderLifecycle.js';

// ============================================================================
// 1. CLIENT-SIDE / SERVER-SIDE GEOSPATIAL INTERPOLATION HELPERS
// ============================================================================

/**
 * Linear Interpolation (LERP) for coordinates
 */
export function lerpCoordinate(start, end, t) {
  const clampedT = Math.max(0, Math.min(1, t));
  return {
    lat: start.lat + (end.lat - start.lat) * clampedT,
    lng: start.lng + (end.lng - start.lng) * clampedT,
  };
}

/**
 * Shortest Angular Interpolation for vehicle compass bearing (degrees)
 */
export function interpolateBearing(startDeg, endDeg, t) {
  const clampedT = Math.max(0, Math.min(1, t));
  let diff = (endDeg - startDeg) % 360;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return (startDeg + diff * clampedT + 360) % 360;
}

/**
 * Calculates perpendicular distance from point P to line segment AB (meters)
 */
export function distanceToSegmentMeters(p, a, b) {
  const dLat = b.lat - a.lat;
  const dLng = b.lng - a.lng;
  const lenSq = dLat * dLat + dLng * dLng;

  if (lenSq === 0) return haversineDistanceMeters(p.lat, p.lng, a.lat, a.lng);

  let t = ((p.lat - a.lat) * dLat + (p.lng - a.lng) * dLng) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const proj = {
    lat: a.lat + t * dLat,
    lng: a.lng + t * dLng,
  };

  return haversineDistanceMeters(p.lat, p.lng, proj.lat, proj.lng);
}

/**
 * Checks if current GPS fix deviates from active route polyline (> deviationThresholdMeters)
 */
export function checkRouteDeviation(currentCoord, polylineCoords, thresholdMeters = 50) {
  if (!polylineCoords || polylineCoords.length < 2) return false;

  let minDistance = Infinity;
  for (let i = 0; i < polylineCoords.length - 1; i++) {
    const a = { lat: polylineCoords[i][0], lng: polylineCoords[i][1] };
    const b = { lat: polylineCoords[i + 1][0], lng: polylineCoords[i + 1][1] };
    const dist = distanceToSegmentMeters(currentCoord, a, b);
    if (dist < minDistance) {
      minDistance = dist;
    }
  }

  return {
    isDeviated: minDistance > thresholdMeters,
    distanceFromRouteMeters: Math.round(minDistance),
  };
}

// ============================================================================
// 2. REAL-TIME TRACKING GATEWAY (WEBSOCKET SERVER)
// ============================================================================

export class TrackingGateway {
  constructor(server, options = {}) {
    this.server = server;
    this.batchFlushIntervalMs = options.batchFlushIntervalMs || 5000;
    this.breadcrumbBuffer = []; // In-memory accumulator for batch writes
    this.tripRooms = new Map(); // tripId -> Set<WebSocket>
    this.activeTripsCache = new Map(); // tripId -> Trip State Object

    if (server) {
      this.wss = new WebSocketServer({ server, path: '/ws/tracking' });
      this.initWebSocket();
    }

    // Periodic Breadcrumb Flusher
    this.flusherTimer = setInterval(() => {
      this.flushBreadcrumbsToDatabase();
    }, this.batchFlushIntervalMs);
    if (this.flusherTimer.unref) this.flusherTimer.unref();
  }

  initWebSocket() {
    this.wss.on('connection', (ws, req) => {
      ws.isAlive = true;
      ws.subscribedRooms = new Set();

      // Pre-authenticate WebSocket connection from HttpOnly gt_session cookie when present
      if (req?.headers?.cookie) {
        const cookieMatch = req.headers.cookie
          .split(';')
          .map((c) => c.trim())
          .find((c) => c.startsWith('gt_session='));
        if (cookieMatch) {
          try {
            const cookieJwt = decodeURIComponent(cookieMatch.slice('gt_session='.length));
            ws.user = jwt.verify(cookieJwt, env.JWT_SECRET);
          } catch {
            // Ignore stale cookie on WS upgrade; explicit token message still works
          }
        }
      }

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', async (data) => {
        try {
          const message = JSON.parse(data.toString('utf8'));
          await this.handleClientMessage(ws, message);
        } catch (err) {
          ws.send(JSON.stringify({ type: 'ERROR', error: err.message }));
        }
      });

      ws.on('close', () => {
        this.unsubscribeAll(ws);
      });
    });

    // Heartbeat to prune dead sockets
    this.heartbeatTimer = setInterval(() => {
      this.wss.clients.forEach((ws) => {
        if (!ws.isAlive) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref();
  }

  /**
   * Authenticate and dispatch client socket messages
   */
  async handleClientMessage(ws, message) {
    const { type, token, tripId, payload } = message;

    // Verify JWT Token
    let user = null;
    if (token) {
      try {
        user = jwt.verify(token, env.JWT_SECRET);
        ws.user = user;
      } catch {
        return ws.send(JSON.stringify({ type: 'AUTH_FAILED', error: 'Invalid authentication token' }));
      }
    }

    switch (type) {
      case 'SUBSCRIBE_TRIP': {
        if (!ws.user) {
          return ws.send(JSON.stringify({ type: 'AUTH_REQUIRED', error: 'Authentication required to subscribe to trip' }));
        }
        if (!tripId) return ws.send(JSON.stringify({ type: 'ERROR', error: 'tripId required' }));

        const trip = appDb.queryOne('SELECT id, order_id, driver_id FROM trips WHERE id = ? OR order_id = ? LIMIT 1', [
          tripId,
          tripId,
        ]);
        const targetOrderId = trip?.order_id || tripId;
        const order = appDb.queryOne('SELECT id, user_id, driver_id FROM orders WHERE id = ? LIMIT 1', [targetOrderId]);
        if (!trip && !order) {
          return ws.send(JSON.stringify({ type: 'NOT_FOUND', error: 'Trip or order not found' }));
        }

        const wsUserId = ws.user.id || ws.user.userId;
        const allowed =
          ws.user.role === 'admin' ||
          (order && (order.user_id === wsUserId || (order.driver_id && order.driver_id === wsUserId))) ||
          (trip && trip.driver_id === wsUserId);
        if (!allowed) {
          return ws.send(JSON.stringify({ type: 'FORBIDDEN', error: 'Forbidden: no permission to subscribe to this trip' }));
        }

        this.subscribeToTrip(ws, tripId);
        // Send immediate last-known position
        const lastPosition = await this.getLastKnownPosition(tripId);
        ws.send(JSON.stringify({ type: 'SUBSCRIPTION_CONFIRMED', tripId, lastPosition }));
        break;
      }

      case 'UNSUBSCRIBE_TRIP': {
        if (tripId) this.unsubscribeFromTrip(ws, tripId);
        break;
      }

      case 'TELEMETRY_INGEST': {
        // Driver GPS telemetry broadcast
        if (!ws.user || (ws.user.role !== 'driver' && ws.user.role !== 'admin')) {
          return ws.send(JSON.stringify({ type: 'FORBIDDEN', error: 'Only authorized drivers can ingest telemetry' }));
        }
        if (ws.user.role !== 'admin' && payload) {
          const wsUserId = ws.user.id || ws.user.userId;
          const ownedVeh = appDb.queryOne('SELECT driver_id FROM vehicles WHERE id = ? OR driver_id = ? LIMIT 1', [
            payload.vehicle_id,
            wsUserId,
          ]);
          const targetOrder = appDb.queryOne(
            'SELECT driver_id FROM orders WHERE id = ? LIMIT 1',
            [payload.trip_id]
          );
          if ((ownedVeh && ownedVeh.driver_id !== wsUserId) || (targetOrder && targetOrder.driver_id !== wsUserId)) {
            return ws.send(JSON.stringify({ type: 'FORBIDDEN', error: 'Vehicle or trip belongs to another driver' }));
          }
        }
        await this.ingestTelemetry(payload);
        ws.send(JSON.stringify({ type: 'INGEST_ACK', timestamp: payload.timestamp || Date.now() }));
        break;
      }

      default:
        ws.send(JSON.stringify({ type: 'UNKNOWN_COMMAND', command: type }));
    }
  }

  subscribeToTrip(ws, tripId) {
    if (!this.tripRooms.has(tripId)) {
      this.tripRooms.set(tripId, new Set());
    }
    this.tripRooms.get(tripId).add(ws);
    ws.subscribedRooms.add(tripId);
  }

  unsubscribeFromTrip(ws, tripId) {
    if (this.tripRooms.has(tripId)) {
      this.tripRooms.get(tripId).delete(ws);
      if (this.tripRooms.get(tripId).size === 0) {
        this.tripRooms.delete(tripId);
      }
    }
    ws.subscribedRooms.delete(tripId);
  }

  unsubscribeAll(ws) {
    if (ws.subscribedRooms) {
      for (const tripId of ws.subscribedRooms) {
        this.unsubscribeFromTrip(ws, tripId);
      }
    }
  }

  /**
   * Broadcast payload to all subscribers in a trip room
   */
  broadcastToTrip(tripId, data) {
    const room = this.tripRooms.get(tripId);
    if (!room || room.size === 0) return;

    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    for (const client of room) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  /**
   * Broadcast pending/re-dispatched order notifications to connected driver WebSockets
   */
  broadcastOrderDispatch(order) {
    if (!this.wss || !order) return 0;
    const message = JSON.stringify({ type: 'ORDER_BROADCAST', order, timestamp: Date.now() });
    let delivered = 0;
    this.wss.clients.forEach((client) => {
      if (
        client.readyState === WebSocket.OPEN &&
        client.user &&
        (client.user.role === 'driver' || client.user.role === 'admin')
      ) {
        client.send(message);
        delivered += 1;
      }
    });
    return delivered;
  }

  /**
   * Broadcasts claim / cancellation updates to drivers & trip subscribers across devices
   */
  broadcastOrderClaimed(orderId, driverId, orderData = null) {
    if (!this.wss || !orderId) return 0;
    const message = JSON.stringify({
      type: 'ORDER_ACCEPTED',
      orderId,
      driverId,
      orderData,
      timestamp: Date.now(),
    });
    let delivered = 0;
    this.wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN && client.user) {
        client.send(message);
        delivered += 1;
      }
    });
    this.broadcastToTrip(orderId, message);
    return delivered;
  }

  broadcastOrderCancelled(orderId) {
    if (!this.wss || !orderId) return 0;
    const message = JSON.stringify({
      type: 'ORDER_CANCELLED',
      orderId,
      timestamp: Date.now(),
    });
    let delivered = 0;
    this.wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN && client.user) {
        client.send(message);
        delivered += 1;
      }
    });
    this.broadcastToTrip(orderId, message);
    return delivered;
  }

  /**
   * Ingests GPS Telemetry:
   * 1. Validates coordinate payload schema
   * 2. Updates Redis Geospatial live store
   * 3. Buffers historical breadcrumb for batch persistence
   * 4. Evaluates off-route deviation & dynamic ETA updates
   * 5. Emits real-time location tick to trip room
   */
  async ingestTelemetry(telemetry) {
    const {
      vehicle_id,
      trip_id,
      latitude,
      longitude,
      heading = 0,
      speed_kmh = 0,
      accuracy_m = 10,
      timestamp = Date.now(),
    } = telemetry;

    if (!vehicle_id || !trip_id || latitude === undefined || longitude === undefined) {
      throw new Error('Malformed telemetry payload: vehicle_id, trip_id, latitude, longitude required');
    }

    const lat = parseFloat(latitude);
    const lng = parseFloat(longitude);

    // Resolve canonical trip and vehicle foreign keys to prevent breadcrumb FK corruption
    let trip = this.activeTripsCache.get(trip_id);
    if (!trip) {
      try {
        trip = appDb.queryOne('SELECT * FROM trips WHERE id = ? OR order_id = ? LIMIT 1', [trip_id, trip_id]);
        if (trip) {
          try {
            trip.parsedPolyline = JSON.parse(trip.route_polyline || '[]');
          } catch {
            trip.parsedPolyline = [];
          }
          this.activeTripsCache.set(trip.id, trip);
          if (trip.order_id && trip.order_id !== trip.id) {
            this.activeTripsCache.set(trip.order_id, trip);
          }
        }
      } catch {
        trip = null;
      }
    }

    const canonicalTripId = trip?.id || trip_id;
    let canonicalVehicleId = trip?.vehicle_id || vehicle_id;

    if (String(canonicalVehicleId).startsWith('drv-')) {
      const extractedDriverId = String(canonicalVehicleId).replace(/^drv-/, '');
      const drvVeh = appDb.queryOne('SELECT id FROM vehicles WHERE driver_id = ? LIMIT 1', [extractedDriverId]);
      if (drvVeh?.id) canonicalVehicleId = drvVeh.id;
    }

    const vehicleExists = canonicalVehicleId
      ? Boolean(appDb.queryOne('SELECT id FROM vehicles WHERE id = ? LIMIT 1', [canonicalVehicleId]))
      : false;
    const tripExists = canonicalTripId
      ? Boolean(appDb.queryOne('SELECT id FROM trips WHERE id = ? LIMIT 1', [canonicalTripId]))
      : false;

    // 1. Update Ephemeral Geospatial Store in Redis
    const geoMemberId = vehicleExists ? canonicalVehicleId : vehicle_id;
    await redis.geoadd('geo:vehicles:live', lng, lat, geoMemberId);
    await redis.geoadd('geo:vehicles:available', lng, lat, geoMemberId);
    await redis.set(
      `trip:telemetry:${canonicalTripId}`,
      JSON.stringify({ vehicle_id: geoMemberId, trip_id: canonicalTripId, lat, lng, heading, speed_kmh, accuracy_m, timestamp }),
      'EX',
      3600
    );

    // 2. Queue for Batch Historical Breadcrumb Persistence only when both FK rows exist
    if (tripExists && vehicleExists) {
      this.breadcrumbBuffer.push({
        id: `bc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        trip_id: canonicalTripId,
        vehicle_id: canonicalVehicleId,
        latitude: lat,
        longitude: lng,
        heading: parseFloat(heading),
        speed_kmh: parseFloat(speed_kmh),
        accuracy_m: parseFloat(accuracy_m),
        recorded_at: new Date(timestamp).toISOString(),
      });
    }

    // 3. Dynamic ETA & Route Deviation Check
    let dynamicEta = null;
    let isOffRoute = false;

    if (trip && trip.parsedPolyline && trip.parsedPolyline.length > 0) {
      const deviation = checkRouteDeviation({ lat, lng }, trip.parsedPolyline, 75);
      isOffRoute = deviation.isDeviated;

      // Recalculate ETA if speed changed substantially or off route
      const effectiveSpeed = Math.max(15, speed_kmh);
      const lastPoint = trip.parsedPolyline[trip.parsedPolyline.length - 1];
      const remainingDistanceMeters = haversineDistanceMeters(lat, lng, lastPoint[0], lastPoint[1]);
      const etaSeconds = Math.round((remainingDistanceMeters / 1000 / effectiveSpeed) * 3600);

      dynamicEta = {
        etaSeconds,
        etaMinutes: Math.ceil(etaSeconds / 60),
        remainingDistanceMeters: Math.round(remainingDistanceMeters),
        isOffRoute,
        deviationDistanceMeters: deviation.distanceFromRouteMeters,
      };
    }

    // 4. Destination Geofence Arrival Detection (atomic & idempotent)
    let geofenceCompletion = null;
    try {
      const targetOrderId = trip?.order_id || trip_id;
      const order = targetOrderId ? appDb.queryOne('SELECT * FROM orders WHERE id = ?', [targetOrderId]) : null;
      if (
        order &&
        order.driver_id &&
        ['picked_up', 'in_transit'].includes(String(order.status || '').toLowerCase()) &&
        Number.isFinite(Number(order.drop_lat)) &&
        Number.isFinite(Number(order.drop_lng))
      ) {
        const arrival = isWithinGeofenceMeters(
          lat,
          lng,
          order.drop_lat,
          order.drop_lng,
          DEFAULT_ARRIVAL_GEOFENCE_METERS
        );
        if (arrival.withinGeofence) {
          geofenceCompletion = completeOrderAtomic(order.id, {
            trigger: 'geofence_arrival',
            arrivalDistanceMeters: arrival.distanceMeters,
          });
        }
      }
    } catch {
      // Do not fail live telemetry ingestion on completion check
    }

    // 5. Broadcast Real-Time Tick to Scoped Room
    this.broadcastToTrip(trip_id, {
      type: 'LOCATION_UPDATE',
      trip_id,
      vehicle_id,
      location: {
        latitude: lat,
        longitude: lng,
        heading: parseFloat(heading),
        speed_kmh: parseFloat(speed_kmh),
        accuracy_m: parseFloat(accuracy_m),
        timestamp,
      },
      dynamicEta,
    });

    if (geofenceCompletion && !geofenceCompletion.alreadyCompleted) {
      this.broadcastToTrip(trip_id, {
        type: 'JOB_COMPLETED',
        trip_id,
        orderId: geofenceCompletion.order.id,
        jobStatus: geofenceCompletion.order.jobStatus,
        paymentStatus: geofenceCompletion.order.paymentStatus,
        trigger: 'geofence_arrival',
        arrivalDistanceMeters: geofenceCompletion.order.arrival_distance_meters,
        driverDetails: geofenceCompletion.driverDetails,
      });
    }

    return {
      success: true,
      isOffRoute,
      dynamicEta,
      geofenceCompleted: Boolean(geofenceCompletion),
      order: geofenceCompletion?.order || null,
    };
  }

  /**
   * Retrieves last known position from Redis or persistent database
   */
  async getLastKnownPosition(tripId) {
    const cached = await redis.get(`trip:telemetry:${tripId}`);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch {
        return null;
      }
    }

    try {
      const row = appDb.queryOne(
        'SELECT * FROM trip_breadcrumbs WHERE trip_id = ? ORDER BY recorded_at DESC LIMIT 1',
        [tripId]
      );
      if (row) {
        return {
          vehicle_id: row.vehicle_id,
          trip_id: row.trip_id,
          lat: row.latitude,
          lng: row.longitude,
          heading: row.heading,
          speed_kmh: row.speed_kmh,
          recorded_at: row.recorded_at,
        };
      }
    } catch {
      // Empty table fallback
    }

    return null;
  }

  /**
   * Batch-writes queued breadcrumbs to SQLite database
   */
  flushBreadcrumbsToDatabase() {
    if (this.breadcrumbBuffer.length === 0) return 0;

    const toWrite = [...this.breadcrumbBuffer];
    this.breadcrumbBuffer = [];

    try {
      appDb.transaction((db) => {
        for (const item of toWrite) {
          db.execute(
            `INSERT INTO trip_breadcrumbs (
              id, trip_id, vehicle_id, latitude, longitude, heading, speed_kmh, accuracy_m, recorded_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              item.id,
              item.trip_id,
              item.vehicle_id,
              item.latitude,
              item.longitude,
              item.heading,
              item.speed_kmh,
              item.accuracy_m,
              item.recorded_at,
            ]
          );
        }
      });
      return toWrite.length;
    } catch (err) {
      console.error('[Breadcrumb Flush Error] Failed to write breadcrumbs:', err.message);
      // Re-queue to avoid data loss
      this.breadcrumbBuffer.unshift(...toWrite);
      return 0;
    }
  }

  close() {
    clearInterval(this.flusherTimer);
    clearInterval(this.heartbeatTimer);
    this.flushBreadcrumbsToDatabase();
    if (this.wss) this.wss.close();
  }
}

let trackingGatewayInstance = null;

export function initTrackingGateway(server) {
  if (!trackingGatewayInstance) {
    trackingGatewayInstance = new TrackingGateway(server);
  }
  return trackingGatewayInstance;
}

export function getTrackingGateway() {
  if (!trackingGatewayInstance) {
    trackingGatewayInstance = new TrackingGateway(null);
  }
  return trackingGatewayInstance;
}

