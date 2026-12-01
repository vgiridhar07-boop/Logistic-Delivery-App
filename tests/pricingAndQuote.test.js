import test from 'node:test';
import assert from 'node:assert';
import { calculateDeliveryQuote, WEIGHT_TIER_CONFIG } from '../src/services/pricingService.js';
import { CANONICAL_VEHICLE_TIERS } from '../src/data/canonicalVehicles.js';
import { ProxyService } from '../server/services/proxyService.js';

test('Pricing Engine: Strict Guard Clauses prevent pre-loaded ghost prices', () => {
  // Distance zero or negative
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 0, weightKg: 10 }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: -5, weightKg: 10 }), null);

  // Weight zero, negative or missing
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: 0 }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: -2 }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: null }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: undefined }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: null, weightKg: 10 }), null);

  // Non-finite or invalid types
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: NaN, weightKg: 10 }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: Infinity }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: '10', weightKg: 5 }), null);
  assert.strictEqual(calculateDeliveryQuote({ distanceKm: 10, weightKg: '5' }), null);
  assert.strictEqual(calculateDeliveryQuote({}), null);
});

test('Pricing Engine: Tier 1 Bike Courier calculation matches exact transparent pricing formula', () => {
  const tier = CANONICAL_VEHICLE_TIERS['tier_1_bike'];
  const weightCfg = WEIGHT_TIER_CONFIG['tier_1_bike'];

  // Case A: Within base allowance (weight <= 5kg)
  const quoteA = calculateDeliveryQuote({
    distanceKm: 10,
    weightKg: 2,
    vehicleOrTier: 'tier_1_bike',
  });

  assert.ok(quoteA !== null);
  assert.strictEqual(quoteA.baseFare, tier.baseFare); // 40
  assert.strictEqual(quoteA.distanceFare, 100); // 10 km * 10/km
  assert.strictEqual(quoteA.weightFare, 0); // 0 excess
  assert.strictEqual(quoteA.totalPrice, 140); // 40 + 100 + 0
  assert.strictEqual(quoteA.isOverweight, false);
  assert.strictEqual(quoteA.currency, 'INR');

  // Case B: Excess weight above base allowance (15kg > 5kg)
  const quoteB = calculateDeliveryQuote({
    distanceKm: 10,
    weightKg: 15,
    vehicleOrTier: 'tier_1_bike',
  });

  assert.ok(quoteB !== null);
  assert.strictEqual(quoteB.baseFare, 40);
  assert.strictEqual(quoteB.distanceFare, 100);
  assert.strictEqual(quoteB.weightFare, (15 - weightCfg.baseAllowanceKg) * weightCfg.perKgRate); // (15 - 5) * 4 = 40
  assert.strictEqual(quoteB.totalPrice, 180); // 40 + 100 + 40
  assert.strictEqual(quoteB.isOverweight, false);
});

test('Pricing Engine: Multi-tier calculations verify rate consistency across vehicle classes', () => {
  // Tier 2: Mini Van (base: 120, perKm: 18, allowance: 50, perKg: 3)
  const quoteMiniVan = calculateDeliveryQuote({
    distanceKm: 20,
    weightKg: 100,
    vehicleOrTier: 'tier_2_mini_van',
  });
  assert.ok(quoteMiniVan !== null);
  assert.strictEqual(quoteMiniVan.baseFare, 120);
  assert.strictEqual(quoteMiniVan.distanceFare, 360); // 20 * 18
  assert.strictEqual(quoteMiniVan.weightFare, 150); // (100 - 50) * 3
  assert.strictEqual(quoteMiniVan.totalPrice, 630); // 120 + 360 + 150

  // Tier 3: LCV (base: 250, perKm: 28, allowance: 200, perKg: 2)
  const quoteLCV = calculateDeliveryQuote({
    distanceKm: 15,
    weightKg: 300,
    vehicleOrTier: 'tier_3_lcv',
  });
  assert.ok(quoteLCV !== null);
  assert.strictEqual(quoteLCV.baseFare, 250);
  assert.strictEqual(quoteLCV.distanceFare, 420); // 15 * 28
  assert.strictEqual(quoteLCV.weightFare, 200); // (300 - 200) * 2
  assert.strictEqual(quoteLCV.totalPrice, 870); // 250 + 420 + 200

  // Tier 4: Medium Box Truck (base: 600, perKm: 50, allowance: 1000, perKg: 1.5)
  const quoteBox = calculateDeliveryQuote({
    distanceKm: 50,
    weightKg: 1500,
    vehicleOrTier: 'tier_4_medium_box',
  });
  assert.ok(quoteBox !== null);
  assert.strictEqual(quoteBox.baseFare, 600);
  assert.strictEqual(quoteBox.distanceFare, 2500); // 50 * 50
  assert.strictEqual(quoteBox.weightFare, 750); // (1500 - 1000) * 1.5
  assert.strictEqual(quoteBox.totalPrice, 3850); // 600 + 2500 + 750

  // Tier 5: Heavy Freight (base: 1500, perKm: 90, allowance: 3000, perKg: 1)
  const quoteHeavy = calculateDeliveryQuote({
    distanceKm: 100,
    weightKg: 5000,
    vehicleOrTier: 'tier_5_heavy_freight',
  });
  assert.ok(quoteHeavy !== null);
  assert.strictEqual(quoteHeavy.baseFare, 1500);
  assert.strictEqual(quoteHeavy.distanceFare, 9000); // 100 * 90
  assert.strictEqual(quoteHeavy.weightFare, 2000); // (5000 - 3000) * 1
  assert.strictEqual(quoteHeavy.totalPrice, 12500); // 1500 + 9000 + 2000
});

test('Pricing Engine: Overweight flag triggers when cargo exceeds physical vehicle payload capacity', () => {
  // Bike Courier capacity is 20 kg
  const normalBike = calculateDeliveryQuote({
    distanceKm: 5,
    weightKg: 18,
    vehicleOrTier: 'tier_1_bike',
  });
  assert.strictEqual(normalBike.isOverweight, false);

  const overweightBike = calculateDeliveryQuote({
    distanceKm: 5,
    weightKg: 25,
    vehicleOrTier: 'tier_1_bike',
  });
  assert.strictEqual(overweightBike.isOverweight, true);
  assert.strictEqual(overweightBike.maxWeightKg, 20);

  // Mini Van capacity is 500 kg
  const overweightVan = calculateDeliveryQuote({
    distanceKm: 15,
    weightKg: 550,
    vehicleOrTier: 'tier_2_mini_van',
  });
  assert.strictEqual(overweightVan.isOverweight, true);
  assert.strictEqual(overweightVan.maxWeightKg, 500);
});

test('Proxy Service: Places autocomplete returns non-empty result list or handles empty input cleanly', async () => {
  // Empty query handling
  const emptyRes = await ProxyService.autocompletePlaces('');
  assert.deepStrictEqual(emptyRes, []);

  const nullRes = await ProxyService.autocompletePlaces(null);
  assert.deepStrictEqual(nullRes, []);

  // Valid search query with fallback to multi-entity search
  const results = await ProxyService.autocompletePlaces('Hitec City Cyberabad', {
    biasLat: 17.4435,
    biasLng: 78.3772,
    limit: 5,
  });

  assert.ok(Array.isArray(results));
  if (results.length > 0) {
    const first = results[0];
    assert.ok(first.name, 'Result should have a name');
    assert.ok(typeof first.lat === 'number' || typeof first.lat === 'string');
    assert.ok(typeof first.lng === 'number' || typeof first.lng === 'string');
  }
});

test('Proxy Service: Place details rejects missing placeId and resolves safely', async () => {
  await assert.rejects(
    async () => {
      await ProxyService.getPlaceDetails('');
    },
    { message: 'placeId is required' }
  );

  // Non-existent or dummy place ID returns null without throwing unhandled exceptions
  const res = await ProxyService.getPlaceDetails('non-existent-place-id-999');
  assert.strictEqual(res, null);
});

test('Proxy Service: Driving route calculation returns positive road distance and polyline coordinates', async () => {
  // Coordinates in Hyderabad: Banjara Hills (17.4162, 78.4501) to GVK One (17.4198, 78.4495)
  const route = await ProxyService.getDrivingRoute(78.4501, 17.4162, 78.4495, 17.4198);

  assert.ok(route !== null);
  assert.ok(route.distanceKm > 0, `distanceKm should be > 0, got ${route.distanceKm}`);
  assert.ok(route.distanceMeters > 0, `distanceMeters should be > 0, got ${route.distanceMeters}`);
  assert.ok(route.durationSeconds > 0, `durationSeconds should be > 0, got ${route.durationSeconds}`);
  assert.ok(Array.isArray(route.coordinates), 'coordinates should be an array');
  assert.ok(route.coordinates.length >= 2, 'should contain at least start and end coordinates');
  assert.ok(Array.isArray(route.steps), 'steps should be an array');
});
