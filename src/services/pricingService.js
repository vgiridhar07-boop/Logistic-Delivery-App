/**
 * Pure Deterministic Logistics Pricing & Fare Engine
 *
 * Implements strict zero-ghost-price calculation:
 * - If distanceKm <= 0 or weightKg <= 0 or missing, returns null
 * - Computes transparent fare breakdown: baseFare + distanceFare + weightFare + surcharges
 * - Never returns pre-loaded dummy numbers or stale quotes
 */

import { CANONICAL_VEHICLE_TIERS, normalizeVehicleType } from '../data/canonicalVehicles.js';

export const WEIGHT_TIER_CONFIG = {
  tier_1_bike: {
    baseAllowanceKg: 5,
    perKgRate: 4,
    maxWeightKg: 20,
  },
  tier_2_mini_van: {
    baseAllowanceKg: 50,
    perKgRate: 3,
    maxWeightKg: 500,
  },
  tier_3_lcv: {
    baseAllowanceKg: 200,
    perKgRate: 2,
    maxWeightKg: 1500,
  },
  tier_4_medium_box: {
    baseAllowanceKg: 1000,
    perKgRate: 1.5,
    maxWeightKg: 5000,
  },
  tier_5_heavy_freight: {
    baseAllowanceKg: 3000,
    perKgRate: 1,
    maxWeightKg: 20000,
  },
};

/**
 * Pure calculation function for delivery quotes
 *
 * @param {Object} params
 * @param {number|null} params.distanceKm - Real road driving distance in kilometers
 * @param {number|null} params.weightKg - Shipment cargo weight in kilograms
 * @param {string|Object} params.vehicleOrTier - Vehicle tier ID or tier definition object
 * @returns {Object|null} Fare breakdown object or null if inputs are uncalculated/incomplete
 */
export function calculateDeliveryQuote({ distanceKm, weightKg, vehicleOrTier = 'tier_1_bike' }) {
  // 1. Strict Guard Clauses: Both real distance and positive weight are non-negotiable
  if (
    distanceKm == null ||
    weightKg == null ||
    typeof distanceKm !== 'number' ||
    typeof weightKg !== 'number' ||
    !isFinite(distanceKm) ||
    !isFinite(weightKg) ||
    distanceKm <= 0 ||
    weightKg <= 0
  ) {
    return null;
  }

  // 2. Resolve Vehicle Tier Definition
  const tierId = typeof vehicleOrTier === 'string'
    ? normalizeVehicleType(vehicleOrTier)
    : vehicleOrTier?.id || 'tier_1_bike';

  const tierDef = CANONICAL_VEHICLE_TIERS[tierId] || CANONICAL_VEHICLE_TIERS['tier_1_bike'];
  const weightCfg = WEIGHT_TIER_CONFIG[tierId] || WEIGHT_TIER_CONFIG['tier_1_bike'];

  // Check if cargo weight exceeds vehicle capacity
  const isOverweight = weightKg > tierDef.maxWeightKg;

  // 3. Compute Transparent Fare Components
  const baseFare = tierDef.baseFare;
  const distanceFare = Math.round(distanceKm * tierDef.perKmRate);

  // Weight fare: Free up to base allowance, then charged per kg
  const billableWeightKg = Math.max(0, weightKg - weightCfg.baseAllowanceKg);
  const weightFare = Math.round(billableWeightKg * weightCfg.perKgRate);

  // Platform handling & GST (e.g. 0 in base transport mode, or transparent surcharge)
  const surcharges = 0;

  const totalPrice = baseFare + distanceFare + weightFare + surcharges;

  return {
    baseFare,
    distanceFare,
    weightFare,
    surcharges,
    totalPrice,
    currency: 'INR',
    currencySymbol: '₹',
    distanceKm: parseFloat(distanceKm.toFixed(2)),
    weightKg: parseFloat(weightKg.toFixed(2)),
    perKmRate: tierDef.perKmRate,
    perKgRate: weightCfg.perKgRate,
    baseAllowanceKg: weightCfg.baseAllowanceKg,
    tierId: tierDef.id,
    tierName: tierDef.name,
    isOverweight,
    maxWeightKg: tierDef.maxWeightKg,
    breakdown: {
      base: `₹${baseFare}`,
      distance: `${distanceKm.toFixed(1)} km × ₹${tierDef.perKmRate}/km = ₹${distanceFare}`,
      weight: billableWeightKg > 0
        ? `${billableWeightKg.toFixed(1)} kg excess × ₹${weightCfg.perKgRate}/kg = ₹${weightFare}`
        : `Included in base (up to ${weightCfg.baseAllowanceKg} kg)`,
      total: `₹${totalPrice}`,
    },
  };
}
