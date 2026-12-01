import test from 'node:test';
import assert from 'node:assert';
import {
  lerpCoordinate,
  interpolateBearing,
  distanceToSegmentMeters,
  checkRouteDeviation,
  TrackingGateway,
} from '../server/services/trackingGateway.js';
import { redis } from '../server/services/redisClient.js';
import { appDb } from '../server/db/database.js';

test('Real-Time Tracking: Coordinate LERP and Shortest-Angle Bearing Interpolation', () => {
  // 1. Coordinate LERP
  const p1 = { lat: 12.9000, lng: 77.5000 };
  const p2 = { lat: 12.9100, lng: 77.5200 };

  const mid = lerpCoordinate(p1, p2, 0.5);
  assert.strictEqual(mid.lat.toFixed(4), '12.9050');
  assert.strictEqual(mid.lng.toFixed(4), '77.5100');

  const start = lerpCoordinate(p1, p2, 0.0);
  assert.strictEqual(start.lat.toFixed(4), '12.9000');

  const end = lerpCoordinate(p1, p2, 1.0);
  assert.strictEqual(end.lat.toFixed(4), '12.9100');

  // 2. Shortest-Angle Bearing Interpolation (Handling 360-degree wrap-around)
  // Example: Interpolating between 350° and 10° (shortest path is +20° clockwise through 0°)
  // Midpoint should be 0° (or 360°)
  const midBearing = interpolateBearing(350, 10, 0.5);
  assert.strictEqual(Math.round(midBearing) % 360, 0);

  // Example: 90° to 180° at 50% = 135°
  const normalBearing = interpolateBearing(90, 180, 0.5);
  assert.strictEqual(normalBearing, 135);
});

test('Real-Time Tracking: Off-Route Deviation Detection & Segment Distance', () => {
  // Polyline representing road segment from (12.9700, 77.5900) to (12.9800, 77.5900) - vertical line
  const polyline = [
    [12.9700, 77.5900],
    [12.9800, 77.5900],
  ];

  // Point on road
  const onRoad = { lat: 12.9750, lng: 77.5900 };
  const checkOnRoad = checkRouteDeviation(onRoad, polyline, 50);
  assert.strictEqual(checkOnRoad.isDeviated, false);
  assert.ok(checkOnRoad.distanceFromRouteMeters <= 5);

  // Point severely deviated from road (approx 500m away in longitude)
  const offRoad = { lat: 12.9750, lng: 77.5950 };
  const checkOffRoad = checkRouteDeviation(offRoad, polyline, 50);
  assert.strictEqual(checkOffRoad.isDeviated, true);
  assert.ok(checkOffRoad.distanceFromRouteMeters > 100);
});

test('Real-Time Tracking: Telemetry Ingestion, Redis Geospatial & Batch Breadcrumb Persistence', async () => {
  await redis.flushall();

  const gateway = new TrackingGateway(null, { batchFlushIntervalMs: 60000 });

  const testTripId = `trip_track_test_${Date.now()}`;
  const testVehicleId = `veh_track_test_${Date.now()}`;

  // Insert mock records in DB to satisfy foreign keys
  const testUserId = `user_track_${Date.now()}`;
  appDb.execute(
    `INSERT OR REPLACE INTO users (id, name, email, phone, password_hash, role)
     VALUES (?, 'Driver Track', ?, '9876543210', 'hash_test', 'driver')`,
    [testUserId, `driver_track_${Date.now()}@example.com`]
  );

  appDb.execute(
    `INSERT OR REPLACE INTO vehicles (
      id, driver_id, vehicle_tier, max_weight_kg, effective_capacity_kg, registration_no, model_name, status,
      current_lat, current_lng, operating_cost_per_km
    ) VALUES (?, ?, 'tier_1_bike', 20, 18, ?, 'Hero Electric', 'AVAILABLE', 12.9716, 77.5946, 12.0)`,
    [testVehicleId, testUserId, `KA-50-TR-${Date.now().toString().slice(-4)}`]
  );

  const testOrderId = `ord_track_${Date.now()}`;
  appDb.execute(
    `INSERT OR REPLACE INTO orders (
      id, user_id, pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
      weight_kg, vehicle_type, total_price, distance_km, status
    ) VALUES (?, ?, 'Koramangala', 12.9352, 77.6245, 'Indiranagar', 12.9784, 77.6408, 10, 'tier_1_bike', 150, 6.0, 'assigned')`,
    [testOrderId, testUserId]
  );

  appDb.execute(
    `INSERT OR REPLACE INTO trips (
      id, order_id, vehicle_id, driver_id, status, route_polyline
    ) VALUES (?, ?, ?, ?, 'IN_TRANSIT', ?)`,
    [testTripId, testOrderId, testVehicleId, testUserId, JSON.stringify([[12.9352, 77.6245], [12.9784, 77.6408]])]
  );

  // Ingest GPS Telemetry ticks
  const tick1 = await gateway.ingestTelemetry({
    vehicle_id: testVehicleId,
    trip_id: testTripId,
    latitude: 12.9352,
    longitude: 77.6245,
    heading: 45,
    speed_kmh: 30,
    accuracy_m: 5,
    timestamp: Date.now(),
  });

  assert.strictEqual(tick1.success, true);

  // Verify stored in Redis Geospatial store
  const livePos = await redis.geopos('geo:vehicles:live', testVehicleId);
  assert.ok(livePos && livePos[0], 'Vehicle must exist in Redis Geo index');
  assert.ok(Math.abs(parseFloat(livePos[0][0]) - 77.6245) < 1e-3);
  assert.ok(Math.abs(parseFloat(livePos[0][1]) - 12.9352) < 1e-3);

  // Verify ephemeral last known position
  const lastPos = await gateway.getLastKnownPosition(testTripId);
  assert.strictEqual(lastPos.vehicle_id, testVehicleId);
  assert.strictEqual(lastPos.speed_kmh, 30);

  // Ingest second tick
  await gateway.ingestTelemetry({
    vehicle_id: testVehicleId,
    trip_id: testTripId,
    latitude: 12.9400,
    longitude: 77.6280,
    heading: 50,
    speed_kmh: 35,
    accuracy_m: 4,
    timestamp: Date.now(),
  });

  // Verify batch buffer accumulated 2 breadcrumbs
  assert.strictEqual(gateway.breadcrumbBuffer.length, 2);

  // Trigger batch write to database
  const flushedCount = gateway.flushBreadcrumbsToDatabase();
  assert.strictEqual(flushedCount, 2);
  assert.strictEqual(gateway.breadcrumbBuffer.length, 0);

  // Verify breadcrumbs persisted in SQLite
  const savedBreadcrumbs = appDb.query(
    'SELECT * FROM trip_breadcrumbs WHERE trip_id = ? ORDER BY recorded_at ASC',
    [testTripId]
  );
  assert.strictEqual(savedBreadcrumbs.length, 2);
  assert.strictEqual(savedBreadcrumbs[0].speed_kmh, 30);
  assert.strictEqual(savedBreadcrumbs[1].speed_kmh, 35);

  gateway.close();
});
