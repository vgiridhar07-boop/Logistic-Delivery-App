/**
 * Standard Fleet Tier Definitions for Goods Transport Logistics
 * Aligned with Module 5 & Module 7 specifications
 */
export const FLEET_OPTIONS = [
  {
    id: 'tier_1_bike',
    tierNumber: 1,
    name: 'Bike Courier',
    subtitle: 'Documents & Small Parcels',
    maxWeightKg: 20,
    effectiveCapacityKg: 18,
    baseFare: 40,
    perKmRate: 10,
    speedKmh: 35,
  },
  {
    id: 'tier_2_mini_van',
    tierNumber: 2,
    name: 'Mini Cargo Van',
    subtitle: 'Cartons & Home Appliances',
    maxWeightKg: 500,
    effectiveCapacityKg: 450,
    baseFare: 120,
    perKmRate: 18,
    speedKmh: 40,
  },
  {
    id: 'tier_3_lcv',
    tierNumber: 3,
    name: 'Pickup / LCV',
    subtitle: 'Furniture & Commercial Goods',
    maxWeightKg: 1500,
    effectiveCapacityKg: 1350,
    baseFare: 250,
    perKmRate: 28,
    speedKmh: 45,
  },
  {
    id: 'tier_4_medium_box',
    tierNumber: 4,
    name: 'Medium Box Truck',
    subtitle: 'Industrial Freight',
    maxWeightKg: 5000,
    effectiveCapacityKg: 4500,
    baseFare: 600,
    perKmRate: 50,
    speedKmh: 40,
  },
  {
    id: 'tier_5_heavy_freight',
    tierNumber: 5,
    name: 'Heavy Freight Trailer',
    subtitle: 'Heavy Machinery & Containers',
    maxWeightKg: 20000,
    effectiveCapacityKg: 18000,
    baseFare: 1500,
    perKmRate: 90,
    speedKmh: 35,
  },
];

