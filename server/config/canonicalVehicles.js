/**
 * Server-side Canonical Vehicle Tiers & Strict Parity Normalizer
 */

export const CANONICAL_VEHICLE_TIERS = {
  tier_1_bike: {
    id: 'tier_1_bike',
    tierNumber: 1,
    name: 'Bike Courier',
    shortName: 'Bike',
    maxWeightKg: 20,
    effectiveCapacityKg: 18,
    baseFare: 40,
    perKmRate: 10,
    speedKmh: 35,
  },
  tier_2_mini_van: {
    id: 'tier_2_mini_van',
    tierNumber: 2,
    name: 'Mini Cargo Van',
    shortName: 'Mini Van',
    maxWeightKg: 500,
    effectiveCapacityKg: 450,
    baseFare: 120,
    perKmRate: 18,
    speedKmh: 40,
  },
  tier_3_lcv: {
    id: 'tier_3_lcv',
    tierNumber: 3,
    name: 'Pickup / LCV',
    shortName: 'Pickup LCV',
    maxWeightKg: 1500,
    effectiveCapacityKg: 1350,
    baseFare: 250,
    perKmRate: 28,
    speedKmh: 45,
  },
  tier_4_medium_box: {
    id: 'tier_4_medium_box',
    tierNumber: 4,
    name: 'Medium Box Truck',
    shortName: 'Box Truck',
    maxWeightKg: 5000,
    effectiveCapacityKg: 4500,
    baseFare: 600,
    perKmRate: 50,
    speedKmh: 40,
  },
  tier_5_heavy_freight: {
    id: 'tier_5_heavy_freight',
    tierNumber: 5,
    name: 'Heavy Freight',
    shortName: 'Heavy Freight',
    maxWeightKg: 20000,
    effectiveCapacityKg: 18000,
    baseFare: 1500,
    perKmRate: 90,
    speedKmh: 35,
  },
};

export function normalizeVehicleType(input) {
  if (!input || typeof input !== 'string') return 'tier_1_bike';
  const clean = input.trim().toLowerCase().replace(/[\s\-_]+/g, '_');

  if (
    clean.includes('bike') ||
    clean.includes('two') ||
    clean.includes('2_wheel') ||
    clean.includes('2w') ||
    clean.includes('motorcycle') ||
    clean.includes('scooter') ||
    clean.includes('courier') ||
    clean === '1'
  ) {
    return 'tier_1_bike';
  }

  if (
    clean.includes('mini') ||
    clean.includes('auto') ||
    clean.includes('van') ||
    clean.includes('three') ||
    clean.includes('3_wheel') ||
    clean.includes('3w') ||
    clean.includes('omni') ||
    clean.includes('eeco') ||
    clean === '2'
  ) {
    return 'tier_2_mini_van';
  }

  if (
    clean.includes('pickup') ||
    clean.includes('lcv') ||
    clean.includes('ace') ||
    clean.includes('bolero') ||
    clean.includes('dost') ||
    clean.includes('maxi') ||
    clean.includes('8ft') ||
    clean === '3'
  ) {
    return 'tier_3_lcv';
  }

  if (
    clean.includes('light') ||
    clean.includes('box') ||
    clean.includes('medium') ||
    clean.includes('eicher') ||
    clean.includes('14ft') ||
    clean.includes('17ft') ||
    clean === '4'
  ) {
    return 'tier_4_medium_box';
  }

  if (
    clean.includes('heavy') ||
    clean.includes('freight') ||
    clean.includes('container') ||
    clean.includes('10_wheel') ||
    clean.includes('12_wheel') ||
    clean.includes('14_wheel') ||
    clean.includes('16_wheel') ||
    clean.includes('multi_axle') ||
    clean.includes('wheeler') ||
    clean.includes('taurus') ||
    clean.includes('trailer') ||
    clean.includes('cargo') ||
    clean === '5'
  ) {
    return 'tier_5_heavy_freight';
  }

  return 'tier_1_bike';
}

export const WEIGHT_TIER_CONFIG = {
  tier_1_bike: { baseAllowanceKg: 5, perKgRate: 4 },
  tier_2_mini_van: { baseAllowanceKg: 50, perKgRate: 3 },
  tier_3_lcv: { baseAllowanceKg: 200, perKgRate: 2 },
  tier_4_medium_box: { baseAllowanceKg: 1000, perKgRate: 1.5 },
  tier_5_heavy_freight: { baseAllowanceKg: 3000, perKgRate: 1 },
};

/**
 * Authoritative server-side delivery fare calculation matching frontend calculateDeliveryQuote.
 */
export function calculateServerDeliveryQuote({ distanceKm, weightKg, vehicleTier }) {
  const tierKey = normalizeVehicleType(vehicleTier);
  const tier = CANONICAL_VEHICLE_TIERS[tierKey] || CANONICAL_VEHICLE_TIERS.tier_1_bike;
  const weightCfg = WEIGHT_TIER_CONFIG[tierKey] || { baseAllowanceKg: 0, perKgRate: 2 };

  const dist = Number(distanceKm);
  const wt = Number(weightKg);
  if (!Number.isFinite(dist) || dist <= 0 || !Number.isFinite(wt) || wt <= 0) {
    return null;
  }

  const baseFare = Math.round(tier.baseFare);
  const distanceFare = Math.round(dist * tier.perKmRate);
  const excessKg = Math.max(0, wt - weightCfg.baseAllowanceKg);
  const weightFare = Math.round(excessKg * weightCfg.perKgRate);
  const totalPrice = baseFare + distanceFare + weightFare;

  return {
    tierId: tierKey,
    tier,
    baseFare,
    distanceFare,
    weightFare,
    totalPrice,
    currency: 'INR',
  };
}
