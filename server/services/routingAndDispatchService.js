import { redis, haversineDistanceMeters } from './redisClient.js';
import { appDb } from '../db/database.js';

// ============================================================================
// 1. FLEET TIER SPECIFICATIONS & CLASSIFICATION
// ============================================================================

export const FLEET_TIERS = {
  tier_1_bike: {
    id: 'tier_1_bike',
    tierNumber: 1,
    name: 'Two-Wheeler / Bike Courier',
    minWeightKg: 0,
    maxWeightKg: 20,
    safetyMargin: 0.90, // Effective capacity: 18 kg
    effectiveCapacityKg: 18,
    operatingCostPerKm: 12.0,
    averageSpeedKmh: 35.0,
    volumetricCapacityCbm: 0.1,
  },
  tier_2_mini_van: {
    id: 'tier_2_mini_van',
    tierNumber: 2,
    name: 'Three-Wheeler / Mini Cargo Van',
    minWeightKg: 20,
    maxWeightKg: 500,
    safetyMargin: 0.90, // Effective capacity: 450 kg
    effectiveCapacityKg: 450,
    operatingCostPerKm: 22.0,
    averageSpeedKmh: 40.0,
    volumetricCapacityCbm: 2.5,
  },
  tier_3_lcv: {
    id: 'tier_3_lcv',
    tierNumber: 3,
    name: 'Light Commercial Vehicle (LCV / Pickup)',
    minWeightKg: 500,
    maxWeightKg: 1500,
    safetyMargin: 0.90, // Effective capacity: 1350 kg
    effectiveCapacityKg: 1350,
    operatingCostPerKm: 38.0,
    averageSpeedKmh: 45.0,
    volumetricCapacityCbm: 7.0,
  },
  tier_4_medium_box: {
    id: 'tier_4_medium_box',
    tierNumber: 4,
    name: 'Medium Duty Box Truck',
    minWeightKg: 1500,
    maxWeightKg: 5000,
    safetyMargin: 0.90, // Effective capacity: 4500 kg
    effectiveCapacityKg: 4500,
    operatingCostPerKm: 65.0,
    averageSpeedKmh: 40.0,
    volumetricCapacityCbm: 18.0,
  },
  tier_5_heavy_freight: {
    id: 'tier_5_heavy_freight',
    tierNumber: 5,
    name: 'Heavy Commercial Freight Truck',
    minWeightKg: 5000,
    maxWeightKg: 20000,
    safetyMargin: 0.90, // Effective capacity: 18000 kg
    effectiveCapacityKg: 18000,
    operatingCostPerKm: 110.0,
    averageSpeedKmh: 35.0,
    volumetricCapacityCbm: 45.0,
  },
};

export const MAX_FLEET_CAPACITY_KG = 20000;

// Custom Error Classes
export class InvalidWeightError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidWeightError';
    this.statusCode = 400;
  }
}

export class WeightCapacityOverflowError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WeightCapacityOverflowError';
    this.statusCode = 422;
  }
}

export class NoAvailableVehiclesError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NoAvailableVehiclesError';
    this.statusCode = 404;
  }
}

/**
 * Classifies the smallest eligible vehicle tier based on weight and safety buffer
 */
export function classifyVehicleTier(cargoWeightKg) {
  if (typeof cargoWeightKg !== 'number' || isNaN(cargoWeightKg) || cargoWeightKg <= 0) {
    throw new InvalidWeightError(
      `Invalid cargo weight: cargo weight must be strictly greater than 0 kg (received: ${cargoWeightKg})`
    );
  }

  if (cargoWeightKg > MAX_FLEET_CAPACITY_KG) {
    throw new WeightCapacityOverflowError(
      `Cargo weight of ${cargoWeightKg} kg exceeds maximum fleet capacity of ${MAX_FLEET_CAPACITY_KG} kg`
    );
  }

  const tiers = Object.values(FLEET_TIERS).sort((a, b) => a.tierNumber - b.tierNumber);

  // Step 1: Select smallest tier where cargo fits within effective capacity
  let primaryTier = null;
  let fallbackTier = null;

  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i];
    // Check if within raw boundary and effective capacity
    if (cargoWeightKg <= tier.effectiveCapacityKg) {
      primaryTier = tier;
      fallbackTier = tiers[i + 1] || null;
      break;
    }
  }

  // Edge case: Weight is between 18,000kg and 20,000kg (Tier 5 safety buffer boundary)
  if (!primaryTier && cargoWeightKg <= MAX_FLEET_CAPACITY_KG) {
    primaryTier = FLEET_TIERS.tier_5_heavy_freight;
    fallbackTier = null;
  }

  if (!primaryTier) {
    throw new WeightCapacityOverflowError(
      `Cargo weight of ${cargoWeightKg} kg exceeds maximum fleet capacity of ${MAX_FLEET_CAPACITY_KG} kg`
    );
  }

  return { primaryTier, fallbackTier };
}

// ============================================================================
// 2. GRAPH-BASED ROUTING ENGINE (GOOGLE MAPS REFERENCE ARCHITECTURE)
// ============================================================================

/**
 * Priority Queue (Min-Heap) for A* Pathfinding
 */
class MinPriorityQueue {
  constructor() {
    this.elements = [];
  }

  push(item, priority) {
    this.elements.push({ item, priority });
    this.elements.sort((a, b) => a.priority - b.priority);
  }

  pop() {
    return this.elements.shift()?.item;
  }

  isEmpty() {
    return this.elements.length === 0;
  }
}

/**
 * Directed Road Network Graph with Dynamic Edge Cost Evaluation
 */
export class RoadNetworkGraph {
  constructor() {
    this.adjacencyList = new Map(); // nodeId -> Array of Edges
    this.nodes = new Map(); // nodeId -> { id, lat, lng }
  }

  addNode(id, lat, lng) {
    this.nodes.set(id, { id, lat: parseFloat(lat), lng: parseFloat(lng) });
    if (!this.adjacencyList.has(id)) {
      this.adjacencyList.set(id, []);
    }
  }

  addEdge({
    from,
    to,
    distanceMeters,
    speedLimitKmh = 50,
    liveSpeedKmh = null,
    trafficMultiplier = 1.0,
    turnPenaltySeconds = 0,
    weightLimitKg = Infinity,
    heightLimitM = Infinity,
  }) {
    if (!this.adjacencyList.has(from)) this.adjacencyList.set(from, []);

    const effectiveSpeed = liveSpeedKmh || speedLimitKmh;

    this.adjacencyList.get(from).push({
      to,
      distanceMeters,
      speedLimitKmh,
      liveSpeedKmh: effectiveSpeed,
      trafficMultiplier,
      turnPenaltySeconds,
      weightLimitKg,
      heightLimitM,
    });
  }

  /**
   * Dynamic Edge Cost Evaluation:
   * W(e) = (Distance / LiveSpeed) * TrafficMultiplier + TurnPenalty + RestrictionPenalty(v_class)
   */
  computeEdgeCost(edge, vehicleClassWeightKg = 0) {
    // Restriction Penalty: Infinite if vehicle exceeds road weight limit
    if (vehicleClassWeightKg > edge.weightLimitKg) {
      return Infinity;
    }

    const speedMps = Math.max(1, (edge.liveSpeedKmh * 1000) / 3600);
    const traversalTimeSec = (edge.distanceMeters / speedMps) * edge.trafficMultiplier;
    return traversalTimeSec + edge.turnPenaltySeconds;
  }

  /**
   * A* Pathfinding Algorithm with Admissible Haversine Heuristic
   */
  findPath(startNodeId, goalNodeId, vehicleWeightKg = 0, maxNetworkSpeedKmh = 100) {
    const startNode = this.nodes.get(startNodeId);
    const goalNode = this.nodes.get(goalNodeId);

    if (!startNode || !goalNode) {
      throw new Error(`Invalid pathfinding nodes: start '${startNodeId}' or goal '${goalNodeId}' not found in graph`);
    }

    const openSet = new MinPriorityQueue();
    const cameFrom = new Map();

    const gScore = new Map(); // Cost from start along best known path
    const fScore = new Map(); // Estimated total cost: gScore + heuristic

    for (const nodeId of this.nodes.keys()) {
      gScore.set(nodeId, Infinity);
      fScore.set(nodeId, Infinity);
    }

    gScore.set(startNodeId, 0);

    // Heuristic: Straight-line travel time at maximum legal road speed (admissible)
    const maxSpeedMps = (maxNetworkSpeedKmh * 1000) / 3600;
    const heuristic = (currNode) => {
      const dist = haversineDistanceMeters(currNode.lat, currNode.lng, goalNode.lat, goalNode.lng);
      return dist / maxSpeedMps;
    };

    fScore.set(startNodeId, heuristic(startNode));
    openSet.push(startNodeId, fScore.get(startNodeId));

    while (!openSet.isEmpty()) {
      const currentId = openSet.pop();

      if (currentId === goalNodeId) {
        // Reconstruct path
        const path = [currentId];
        let curr = currentId;
        while (cameFrom.has(curr)) {
          curr = cameFrom.get(curr);
          path.unshift(curr);
        }

        const totalDurationSec = gScore.get(goalNodeId);
        let totalDistanceMeters = 0;
        const coordinates = path.map((id) => {
          const n = this.nodes.get(id);
          return [n.lat, n.lng];
        });

        for (let i = 0; i < path.length - 1; i++) {
          const u = path[i];
          const v = path[i + 1];
          const edge = this.adjacencyList.get(u)?.find((e) => e.to === v);
          if (edge) totalDistanceMeters += edge.distanceMeters;
        }

        return {
          success: true,
          path,
          coordinates,
          distanceMeters: Math.round(totalDistanceMeters),
          durationSeconds: Math.round(totalDurationSec),
          etaMinutes: Math.ceil(totalDurationSec / 60),
        };
      }

      const edges = this.adjacencyList.get(currentId) || [];
      for (const edge of edges) {
        const edgeCost = this.computeEdgeCost(edge, vehicleWeightKg);
        if (edgeCost === Infinity) continue; // Prohibited road segment

        const tentativeGScore = gScore.get(currentId) + edgeCost;
        if (tentativeGScore < gScore.get(edge.to)) {
          cameFrom.set(edge.to, currentId);
          gScore.set(edge.to, tentativeGScore);

          const neighborNode = this.nodes.get(edge.to);
          const f = tentativeGScore + heuristic(neighborNode);
          fScore.set(edge.to, f);
          openSet.push(edge.to, f);
        }
      }
    }

    return {
      success: false,
      error: 'No accessible path found satisfying road weight restrictions',
    };
  }
}

// ============================================================================
// 3. ROUTING ADAPTER PATTERN (Google Routes & OSRM)
// ============================================================================

export class BaseRoutingAdapter {
  async computeRoute(origin, destination, options = {}) {
    throw new Error('computeRoute() must be implemented by adapter subclass');
  }
}

/**
 * OpenStreetMap (OSRM) HTTP Routing Adapter
 */
export class OSRMRoutingAdapter extends BaseRoutingAdapter {
  constructor(baseUrl = process.env.OSRM_ROUTING_API_BASE || 'https://router.project-osrm.org') {
    super();
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async computeRoute(origin, destination, options = {}) {
    const url = `${this.baseUrl}/route/v1/driving/${origin.lng},${origin.lat};${destination.lng},${destination.lat}?overview=full&geometries=geojson&steps=true`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error(`OSRM HTTP ${response.status}`);
      const data = await response.json();

      if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
        throw new Error(data.message || 'OSRM failed to find route');
      }

      const route = data.routes[0];
      return {
        adapter: 'osrm',
        distanceMeters: Math.round(route.distance),
        durationSeconds: Math.round(route.duration),
        polyline: route.geometry?.coordinates || [],
        etaMinutes: Math.ceil(route.duration / 60),
      };
    } catch (err) {
      // Graceful fallback to Haversine straight-line road approximation
      const straightDist = haversineDistanceMeters(origin.lat, origin.lng, destination.lat, destination.lng);
      const roadDistMeters = Math.round(straightDist * 1.3); // 1.3 urban circuity factor
      const durationSec = Math.round((roadDistMeters / 1000 / 35) * 3600); // 35 km/h avg speed

      return {
        adapter: 'haversine_circuity_fallback',
        distanceMeters: roadDistMeters,
        durationSeconds: durationSec,
        polyline: [
          [origin.lat, origin.lng],
          [destination.lat, destination.lng],
        ],
        etaMinutes: Math.ceil(durationSec / 60),
        warning: `External OSRM unavailable (${err.message}); estimated via circuity factor`,
      };
    }
  }
}

/**
 * Google Maps Routes API Adapter (computeRoutes with TRAFFIC_AWARE_OPTIMAL)
 */
export class GoogleRoutesAdapter extends BaseRoutingAdapter {
  constructor(apiKey = process.env.GOOGLE_MAPS_API_KEY) {
    super();
    this.apiKey = apiKey;
  }

  async computeRoute(origin, destination, options = {}) {
    if (!this.apiKey) {
      // Fallback to OSRM adapter when Google API key is not configured
      const osrm = new OSRMRoutingAdapter();
      return osrm.computeRoute(origin, destination, options);
    }

    const endpoint = 'https://routes.googleapis.com/directions/v2:computeRoutes';
    const payload = {
      origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
      destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
      computeAlternativeRoutes: false,
      routeModifiers: {
        avoidTolls: false,
        avoidHighways: false,
      },
      languageCode: 'en-US',
      units: 'METRIC',
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': this.apiKey,
          'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(7000),
      });

      if (!response.ok) throw new Error(`Google Routes API returned HTTP ${response.status}`);
      const data = await response.json();

      if (!data.routes || data.routes.length === 0) {
        throw new Error('Google Routes API returned no routes');
      }

      const route = data.routes[0];
      const durationSeconds = parseInt(route.duration?.replace('s', '') || '0', 10);

      return {
        adapter: 'google_routes',
        distanceMeters: route.distanceMeters,
        durationSeconds,
        encodedPolyline: route.polyline?.encodedPolyline || null,
        etaMinutes: Math.ceil(durationSeconds / 60),
      };
    } catch (err) {
      const fallback = new OSRMRoutingAdapter();
      return fallback.computeRoute(origin, destination, options);
    }
  }
}

// ============================================================================
// 4. WEIGHT-BASED DISPATCH SELECTION & ATOMIC RESERVATION ENGINE
// ============================================================================

export class DispatchEngine {
  constructor({
    routingAdapter = new OSRMRoutingAdapter(),
    scoringWeights = { alpha: 0.40, beta: 0.25, gamma: 0.20, delta: 0.15 },
    lockTtlMs = 30000,
  } = {}) {
    this.routingAdapter = routingAdapter;
    this.scoringWeights = scoringWeights;
    this.lockTtlMs = lockTtlMs;
  }

  /**
   * Step-by-Step Selection & Multi-Objective Vehicle Ranking
   */
  async findAndRankVehicles({
    originLat,
    originLng,
    cargoWeightKg,
    orderId = `order_${Date.now()}`,
    searchRadiiKm = [3, 5, 10],
  }) {
    // Step 1: Capacity Filtering & Safety Margin
    const { primaryTier, fallbackTier } = classifyVehicleTier(cargoWeightKg);

    let candidates = [];
    let matchedRadiusKm = null;

    // Step 2: Spatial Candidate Query with expanding radius
    for (const radiusKm of searchRadiiKm) {
      const geoResults = await redis.geosearch('geo:vehicles:available', {
        latitude: originLat,
        longitude: originLng,
        radius: radiusKm,
        unit: 'km',
      });

      if (geoResults && geoResults.length > 0) {
        // Query candidate details from DB or memory
        const vehicleIds = geoResults.map((r) => r.member);
        const placeholders = vehicleIds.map(() => '?').join(',');

        let dbVehicles = [];
        try {
          dbVehicles = appDb.query(
            `SELECT * FROM vehicles WHERE id IN (${placeholders}) AND status = 'AVAILABLE'`,
            vehicleIds
          );
        } catch {
          // If vehicles table is empty or memory mock
          dbVehicles = [];
        }

        // Map spatial distance into candidate records
        const geoMap = new Map(geoResults.map((r) => [r.member, r]));

        const eligible = dbVehicles.filter((v) => {
          const isEligibleTier =
            v.vehicle_tier === primaryTier.id || (fallbackTier && v.vehicle_tier === fallbackTier.id);
          const hasCapacity = v.effective_capacity_kg >= cargoWeightKg;
          return isEligibleTier && hasCapacity;
        });

        if (eligible.length > 0) {
          candidates = eligible.map((v) => ({
            ...v,
            spatialDistanceKm: geoMap.get(v.id)?.distanceKm || 0,
            currentLat: geoMap.get(v.id)?.latitude || v.current_lat || originLat,
            currentLng: geoMap.get(v.id)?.longitude || v.current_lng || originLng,
          }));
          matchedRadiusKm = radiusKm;
          break; // Candidates found, stop radius expansion
        }
      }
    }

    if (candidates.length === 0) {
      throw new NoAvailableVehiclesError(
        `No available vehicles found for tier '${primaryTier.name}' within ${searchRadiiKm[searchRadiiKm.length - 1]} km radius`
      );
    }

    // Step 3: Multi-Objective Scoring & Ranking
    // S_i = alpha * ETA_norm + beta * Cost_norm + gamma * (1 - Cargo/Max) - delta * Rating_norm
    const scoredCandidates = [];

    for (const vehicle of candidates) {
      // Calculate pickup ETA from vehicle current position to origin
      let pickupEtaSec = 300; // 5 min baseline
      try {
        const route = await this.routingAdapter.computeRoute(
          { lat: vehicle.currentLat, lng: vehicle.currentLng },
          { lat: originLat, lng: originLng }
        );
        pickupEtaSec = route.durationSeconds || 300;
      } catch {
        const distMeters = haversineDistanceMeters(vehicle.currentLat, vehicle.currentLng, originLat, originLng);
        pickupEtaSec = (distMeters / 1000 / 35) * 3600;
      }

      // Normalization terms
      const etaNorm = Math.min(1.0, pickupEtaSec / 1800); // Normalized against 30 minutes
      const costNorm = Math.min(1.0, vehicle.operating_cost_per_km / 120.0);
      const capacityWasteTerm = 1.0 - cargoWeightKg / vehicle.max_weight_kg;
      const ratingNorm = Math.min(1.0, (vehicle.driver_rating || 5.0) / 5.0);

      const { alpha, beta, gamma, delta } = this.scoringWeights;

      const compositeScore =
        alpha * etaNorm +
        beta * costNorm +
        gamma * capacityWasteTerm -
        delta * ratingNorm;

      scoredCandidates.push({
        vehicleId: vehicle.id,
        driverId: vehicle.driver_id,
        modelName: vehicle.model_name,
        registrationNo: vehicle.registration_no,
        vehicleTier: vehicle.vehicle_tier,
        maxWeightKg: vehicle.max_weight_kg,
        operatingCostPerKm: vehicle.operating_cost_per_km,
        driverRating: vehicle.driver_rating,
        pickupEtaSeconds: Math.round(pickupEtaSec),
        pickupEtaMinutes: Math.ceil(pickupEtaSec / 60),
        spatialDistanceKm: parseFloat(vehicle.spatialDistanceKm.toFixed(2)),
        capacityUtilizationPct: Math.round((cargoWeightKg / vehicle.max_weight_kg) * 100),
        compositeScore: parseFloat(compositeScore.toFixed(4)),
      });
    }

    // Sort by composite score ascending (lower is better)
    scoredCandidates.sort((a, b) => a.compositeScore - b.compositeScore);

    return {
      orderId,
      cargoWeightKg,
      primaryTier,
      fallbackTier,
      matchedRadiusKm,
      rankedCandidates: scoredCandidates,
    };
  }

  /**
   * Step 4: Atomic Reservation & Dispatch Locking
   * Acquires distributed lock for 30s; cascades to next candidate if declined/locked.
   */
  async reserveVehicleWithCascadingLock({ orderId, rankedCandidates }) {
    for (const candidate of rankedCandidates) {
      const lockKey = `lock:vehicle:${candidate.vehicleId}`;
      const lockAcquired = await redis.set(lockKey, `order:${orderId}`, 'PX', this.lockTtlMs, 'NX');

      if (lockAcquired === 'OK') {
        return {
          success: true,
          reservedVehicle: candidate,
          lockKey,
          lockTtlMs: this.lockTtlMs,
          expiresAt: new Date(Date.now() + this.lockTtlMs).toISOString(),
        };
      }
      // If locked by another in-flight dispatch, cascade to next candidate
    }

    return {
      success: false,
      error: 'All eligible candidate vehicles are currently locked or in dispatch negotiation',
    };
  }

  async releaseReservationLock(lockKey) {
    return redis.del(lockKey);
  }
}

export const dispatchEngine = new DispatchEngine();

