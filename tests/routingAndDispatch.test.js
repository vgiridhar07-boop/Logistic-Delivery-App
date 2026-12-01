import test from 'node:test';
import assert from 'node:assert';
import {
  classifyVehicleTier,
  InvalidWeightError,
  WeightCapacityOverflowError,
  RoadNetworkGraph,
  DispatchEngine,
  FLEET_TIERS,
} from '../server/services/routingAndDispatchService.js';
import { redis } from '../server/services/redisClient.js';
import { appDb } from '../server/db/database.js';

test('Routing & Dispatch: Weight Classification Boundary Tests', () => {
  // Boundary 1: 0 kg (Must reject with InvalidWeightError)
  assert.throws(
    () => classifyVehicleTier(0),
    InvalidWeightError,
    'Weight of 0 kg must throw InvalidWeightError'
  );
  assert.throws(
    () => classifyVehicleTier(-5),
    InvalidWeightError,
    'Negative weight must throw InvalidWeightError'
  );

  // Boundary 2: 20 kg (Tier 1 Bike boundary)
  // Effective capacity for Tier 1: 20 * 0.90 = 18 kg.
  // 18 kg fits in Tier 1; 20 kg is the raw boundary which fits in Tier 2 (up to 450 kg effective)
  const tier1Check = classifyVehicleTier(15);
  assert.strictEqual(tier1Check.primaryTier.id, 'tier_1_bike');
  assert.strictEqual(tier1Check.fallbackTier.id, 'tier_2_mini_van');

  const boundary20 = classifyVehicleTier(20);
  assert.strictEqual(boundary20.primaryTier.id, 'tier_2_mini_van');

  // Boundary 3: 500 kg (Tier 2 Mini Van raw max)
  // Effective capacity for Tier 2: 500 * 0.90 = 450 kg.
  // 450 kg fits in Tier 2; 500 kg selects Tier 3 (LCV, effective up to 1350 kg)
  const fitsTier2 = classifyVehicleTier(400);
  assert.strictEqual(fitsTier2.primaryTier.id, 'tier_2_mini_van');
  assert.strictEqual(fitsTier2.fallbackTier.id, 'tier_3_lcv');

  const boundary500 = classifyVehicleTier(500);
  assert.strictEqual(boundary500.primaryTier.id, 'tier_3_lcv');

  // Boundary 4: 25,000 kg (Overflow Error exceeding max fleet capacity of 20,000 kg)
  assert.throws(
    () => classifyVehicleTier(25000),
    WeightCapacityOverflowError,
    'Weight of 25,000 kg must throw WeightCapacityOverflowError'
  );
  assert.throws(
    () => classifyVehicleTier(20001),
    WeightCapacityOverflowError,
    'Weight > 20,000 kg must throw WeightCapacityOverflowError'
  );
});

test('Routing & Dispatch: Graph-Based A* Pathfinding with Weight Restrictions', () => {
  const graph = new RoadNetworkGraph();

  // Define 4 nodes: A, B, C, D
  graph.addNode('A', 12.9716, 77.5946); // Bangalore Center
  graph.addNode('B', 12.9750, 77.6000);
  graph.addNode('C', 12.9800, 77.6050);
  graph.addNode('D', 12.9850, 77.6100);

  // Edge 1: Direct highway bridge A -> D (Faster, but Max 1,000 kg weight restriction)
  graph.addEdge({
    from: 'A',
    to: 'D',
    distanceMeters: 2000,
    speedLimitKmh: 60, // 120 seconds traversal
    weightLimitKg: 1000, // Light bridge restriction
  });

  // Edge 2: Heavy freight detour path A -> B -> C -> D (No weight restriction)
  graph.addEdge({
    from: 'A',
    to: 'B',
    distanceMeters: 800,
    speedLimitKmh: 50,
    weightLimitKg: 50000,
  });
  graph.addEdge({
    from: 'B',
    to: 'C',
    distanceMeters: 800,
    speedLimitKmh: 50,
    weightLimitKg: 50000,
  });
  graph.addEdge({
    from: 'C',
    to: 'D',
    distanceMeters: 800,
    speedLimitKmh: 50,
    weightLimitKg: 50000,
  });

  // Test 1: Light courier (10 kg) takes the direct bridge path A -> D
  const lightRoute = graph.findPath('A', 'D', 10);
  assert.strictEqual(lightRoute.success, true);
  assert.deepStrictEqual(lightRoute.path, ['A', 'D']);
  assert.strictEqual(lightRoute.distanceMeters, 2000);

  // Test 2: Heavy truck (15,000 kg) exceeds 1,000 kg restriction and takes detour A -> B -> C -> D
  const heavyRoute = graph.findPath('A', 'D', 15000);
  assert.strictEqual(heavyRoute.success, true);
  assert.deepStrictEqual(heavyRoute.path, ['A', 'B', 'C', 'D']);
  assert.strictEqual(heavyRoute.distanceMeters, 2400);
});

test('Routing & Dispatch: Multi-Objective Vehicle Ranking & Atomic Distributed Locking', async () => {
  await redis.flushall();

  const testVehicleId1 = `v_test_${Date.now()}_1`;
  const testVehicleId2 = `v_test_${Date.now()}_2`;

  // Insert mock available vehicles into DB
  appDb.execute(
    `INSERT OR REPLACE INTO vehicles (
      id, vehicle_tier, max_weight_kg, effective_capacity_kg, registration_no, model_name, status,
      current_lat, current_lng, driver_rating, operating_cost_per_km
    ) VALUES 
    (?, 'tier_2_mini_van', 500, 450, 'KA-01-AB-1234', 'Tata Ace Gold', 'AVAILABLE', 12.9716, 77.5946, 4.9, 22.0),
    (?, 'tier_2_mini_van', 500, 450, 'KA-01-CD-5678', 'Mahindra Jeeto', 'AVAILABLE', 12.9800, 77.6000, 4.2, 25.0)`,
    [testVehicleId1, testVehicleId2]
  );

  // Add coordinates to Redis Geospatial index
  await redis.geoadd('geo:vehicles:available', 77.5946, 12.9716, testVehicleId1);
  await redis.geoadd('geo:vehicles:available', 77.6000, 12.9800, testVehicleId2);

  const engine = new DispatchEngine();

  // Search and rank vehicles for 100 kg cargo
  const rankingResult = await engine.findAndRankVehicles({
    originLat: 12.9716,
    originLng: 77.5946,
    cargoWeightKg: 100,
    searchRadiiKm: [5],
  });

  assert.ok(rankingResult.rankedCandidates.length >= 2);
  const topCandidate = rankingResult.rankedCandidates[0];

  // Top candidate should be vehicle 1 due to 0km distance, lower operating cost, and higher rating
  assert.strictEqual(topCandidate.vehicleId, testVehicleId1);
  assert.ok(topCandidate.compositeScore < rankingResult.rankedCandidates[1].compositeScore);

  // Test Atomic Reservation Locking (SETNX)
  const reservation = await engine.reserveVehicleWithCascadingLock({
    orderId: 'order_test_999',
    rankedCandidates: rankingResult.rankedCandidates,
  });

  assert.strictEqual(reservation.success, true);
  assert.strictEqual(reservation.reservedVehicle.vehicleId, testVehicleId1);

  // Attempting second reservation while locked must cascade to vehicle 2
  const secondReservation = await engine.reserveVehicleWithCascadingLock({
    orderId: 'order_test_888',
    rankedCandidates: rankingResult.rankedCandidates,
  });

  assert.strictEqual(secondReservation.success, true);
  assert.strictEqual(secondReservation.reservedVehicle.vehicleId, testVehicleId2);

  // Clean up
  await engine.releaseReservationLock(reservation.lockKey);
  await engine.releaseReservationLock(secondReservation.lockKey);
});
