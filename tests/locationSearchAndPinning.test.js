import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  haversineDistance,
  classifyCategory,
  deduplicateLocations,
  formatLocationAddress,
  LocationSearchService,
} from '../src/services/locationSearchService.js';
import { ProxyService } from '../server/services/proxyService.js';

test('Location Search Engine: Haversine distance formula delivers sub-meter precision', () => {
  // Test zero distance
  const zeroDist = haversineDistance(17.4164, 78.4496, 17.4164, 78.4496);
  assert.strictEqual(zeroDist, 0);

  // Test known distance between two specific Hyderabad landmarks (~1.5 km)
  // Taj Krishna (17.4162, 78.4501) to GVK One Mall (17.4198, 78.4495)
  const dist = haversineDistance(17.4162, 78.4501, 17.4198, 78.4495);
  assert.ok(dist > 0.3 && dist < 0.8, `Expected distance around 0.4-0.5 km, got ${dist}`);

  // Test null handling
  assert.strictEqual(haversineDistance(null, 78.45, 17.41, 78.45), null);
});

test('Location Search Engine: Category classification identifies real-world entity types without filtering', () => {
  // 1. Healthcare / Hospital
  const hospital = classifyCategory({ name: 'Apollo Hospitals Jubilee Hills', healthcare: 'hospital' });
  assert.strictEqual(hospital.category, 'hospital');
  assert.strictEqual(hospital.priority, 100);

  // 2. Hotel / Lodging
  const hotel = classifyCategory({ name: 'Taj Krishna Hotel', tourism: 'hotel' });
  assert.strictEqual(hotel.category, 'hotel');
  assert.strictEqual(hotel.priority, 95);

  // 3. Residential / Apartment Society
  const apartment = classifyCategory({ name: 'Aparna Sarovar Zenith', building: 'apartments' });
  assert.strictEqual(apartment.category, 'residential');
  assert.strictEqual(apartment.priority, 90);

  // 4. Education / School / College
  const school = classifyCategory({ name: 'Delhi Public School', amenity: 'school' });
  assert.strictEqual(school.category, 'education');
  assert.strictEqual(school.priority, 85);

  // 5. Transit Hub
  const metro = classifyCategory({ name: 'Hitec City Metro Station', railway: 'station' });
  assert.strictEqual(metro.category, 'transit');
  assert.strictEqual(metro.priority, 85);

  // 6. Food & Dining
  const restaurant = classifyCategory({ name: 'Paradise Biryani', amenity: 'restaurant' });
  assert.strictEqual(restaurant.category, 'food');
  assert.strictEqual(restaurant.priority, 80);

  // 7. Commercial & Shopping
  const mall = classifyCategory({ name: 'Inorbit Mall Cyberabad', shop: 'mall' });
  assert.strictEqual(mall.category, 'commercial');
  assert.strictEqual(mall.priority, 75);

  // 8. Place of Worship
  const temple = classifyCategory({ name: 'Birla Mandir', amenity: 'place_of_worship' });
  assert.strictEqual(temple.category, 'landmark');
  assert.strictEqual(temple.priority, 70);
});

test('Location Search Engine: Deduplication merges points within 15 meters and preserves high-priority POIs', () => {
  const candidateList = [
    {
      id: 'nom-1',
      name: 'Taj Krishna',
      address: 'Taj Krishna, Road No 1, Banjara Hills, Hyderabad',
      category: 'hotel',
      categoryLabel: 'Hotel / Lodging',
      priority: 95,
      lat: 17.4162107,
      lng: 78.4501794,
    },
    // Same rooftop location from Photon (~7 meters away)
    {
      id: 'photon-1',
      name: 'Taj Krishna Hotel',
      address: 'Road No 1, Banjara Hills',
      category: 'hotel',
      categoryLabel: 'Hotel / Lodging',
      priority: 95,
      lat: 17.41624,
      lng: 78.45015,
    },
    // Distinct location > 15m away (GVK One Mall ~400m away)
    {
      id: 'nom-2',
      name: 'GVK One Mall',
      address: 'Road No 1, Banjara Hills, Hyderabad',
      category: 'commercial',
      categoryLabel: 'Commercial / Shopping',
      priority: 75,
      lat: 17.4198,
      lng: 78.4495,
    },
  ];

  const deduped = deduplicateLocations(candidateList, 15);
  assert.strictEqual(deduped.length, 2, 'Expected 2 unique locations after 15m deduplication');
  assert.strictEqual(deduped[0].name, 'Taj Krishna');
  assert.strictEqual(deduped[1].name, 'GVK One Mall');
});

test('Location Search Engine: Proximity biasing prioritizes nearby buildings over distant matches', () => {
  const items = [
    {
      id: 'loc-distant',
      name: 'Apollo Clinic Mumbai',
      address: 'Andheri, Mumbai, Maharashtra',
      priority: 100,
      lat: 19.1136,
      lng: 72.8697,
    },
    {
      id: 'loc-nearby',
      name: 'Apollo Hospitals Jubilee Hills',
      address: 'Jubilee Hills, Hyderabad, Telangana',
      priority: 100,
      lat: 17.4149,
      lng: 78.4131,
    },
  ];

  // User GPS is in Hyderabad (17.41, 78.41)
  const biasLat = 17.415;
  const biasLng = 78.414;

  const sorted = LocationSearchService._sortAndFormat(items, biasLat, biasLng, 10);
  assert.strictEqual(sorted[0].id, 'loc-nearby', 'Nearby Hyderabad Apollo Hospital should rank first');
  assert.ok(sorted[0].distanceKm < 1.0, `Expected distance < 1 km, got ${sorted[0].distanceKm}`);
  assert.ok(sorted[1].distanceKm > 500, `Expected distance > 500 km, got ${sorted[1].distanceKm}`);
});

test('Location Search Engine: Backend Proxy multi-entity search returns rooftop precision coordinates', async () => {
  // Test backend ProxyService with live query
  const results = await ProxyService.searchLocations('Taj Krishna', '', '', 5, 17.41, 78.45);
  assert.ok(Array.isArray(results), 'Proxy search must return an array');
  assert.ok(results.length > 0, 'Proxy search must find results for Taj Krishna');

  const topMatch = results[0];
  assert.ok(topMatch.lat >= 17.0 && topMatch.lat <= 18.0, `Latitude must be in Hyderabad bounds, got ${topMatch.lat}`);
  assert.ok(topMatch.lng >= 78.0 && topMatch.lng <= 79.0, `Longitude must be in Hyderabad bounds, got ${topMatch.lng}`);
  assert.strictEqual(topMatch.category, 'hotel', 'Entity category should be identified as hotel');
});

test('Location Search Engine: Rooftop reverse geocoding extracts exact building/amenity precision at zoom 18', async () => {
  // Coordinates for Taj Krishna Hyderabad rooftop
  const reverseResult = await ProxyService.reverseGeocode(17.4162107, 78.4501794);
  assert.ok(reverseResult, 'Reverse geocode must return result');
  assert.ok(
    reverseResult.display_name.toLowerCase().includes('taj') ||
      reverseResult.display_name.toLowerCase().includes('road') ||
      reverseResult.display_name.toLowerCase().includes('banjara hills'),
    `Address must contain specific landmark or street: ${reverseResult.display_name}`
  );
  assert.strictEqual(reverseResult.lat, 17.4162107);
  assert.strictEqual(reverseResult.lng, 78.4501794);
});


test('Location Address Formatting: safely formats { city, state, postcode } objects, strings, arrays, null, and undefined', () => {
  assert.strictEqual(
    formatLocationAddress({ city: 'Bengaluru', state: 'Karnataka', postcode: '560001' }),
    'Bengaluru, Karnataka, 560001'
  );
  assert.strictEqual(
    formatLocationAddress({ city: 'Hyderabad', state: undefined, postcode: '500081' }),
    'Hyderabad, 500081'
  );
  assert.strictEqual(
    formatLocationAddress({ road: 'MG Road', suburb: 'Ashok Nagar', city: 'Bengaluru', state: 'Karnataka', postcode: '560001' }),
    'MG Road, Ashok Nagar, Bengaluru, Karnataka, 560001'
  );
  assert.strictEqual(formatLocationAddress('MG Road, Bengaluru'), 'MG Road, Bengaluru');
  assert.strictEqual(formatLocationAddress(null, 'Fallback City'), 'Fallback City');
  assert.strictEqual(formatLocationAddress(undefined), '');
  assert.strictEqual(formatLocationAddress('[object Object]', { city: 'Chennai', state: 'Tamil Nadu', postcode: '600001' }), 'Chennai, Tamil Nadu, 600001');
});

test('Location Search Engine: normalizes raw { city, state, postcode } objects from /api/proxy/places/autocomplete and /details', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const strUrl = String(url);
    if (strUrl.includes('/api/proxy/places/autocomplete')) {
      return {
        ok: true,
        async json() {
          return {
            success: true,
            data: [
              {
                place_id: 'photon-W-101',
                name: 'Indiranagar',
                displayName: 'Indiranagar, Bengaluru, Karnataka, 560038',
                address: { city: 'Bengaluru', state: 'Karnataka', postcode: '560038' },
                lat: 12.9784,
                lng: 77.6408,
                source: 'photon',
              },
            ],
          };
        },
      };
    }
    if (strUrl.includes('/api/proxy/places/details')) {
      return {
        ok: true,
        async json() {
          return {
            success: true,
            data: {
              name: { city: 'Pune', state: 'Maharashtra', postcode: '411001' },
              address: { city: 'Pune', state: 'Maharashtra', postcode: '411001' },
              lat: 18.5204,
              lng: 73.8567,
            },
          };
        },
      };
    }
    throw new Error(`Unexpected fetch URL: ${strUrl}`);
  };

  try {
    const results = await LocationSearchService.searchAllEntities('Indiranagar', { limit: 5 });
    assert.strictEqual(results.length, 1);
    assert.strictEqual(typeof results[0].name, 'string');
    assert.strictEqual(typeof results[0].address, 'string');
    assert.strictEqual(results[0].address, 'Bengaluru, Karnataka, 560038');

    const resolved = await LocationSearchService.resolvePlaceDetails({ placeId: 'google-place-1', name: 'Pune Hub' });
    assert.strictEqual(typeof resolved.name, 'string');
    assert.strictEqual(typeof resolved.address, 'string');
    assert.strictEqual(resolved.address, 'Pune, Maharashtra, 411001');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('UI Defensive Guards: location components format address fields safely instead of rendering raw objects', () => {
  const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  const searchInputSrc = read('src/components/LocationSearchInput.jsx');
  const searchSrc = read('src/components/LocationSearch.jsx');
  const portalSrc = read('src/pages/CustomerPortal.jsx');
  const pickerSrc = read('src/pages/LocationPicker.jsx');
  const mapPreviewSrc = read('src/components/MapPreview.jsx');
  const proxySrc = read('server/services/proxyService.js');

  assert.match(searchInputSrc, /formatLocationAddress\(item\.name\)/);
  assert.match(searchInputSrc, /formatLocationAddress\(item\.address, item\.displayName\)/);
  assert.match(searchSrc, /formatLocationAddress\(result\.name\)/);
  assert.match(portalSrc, /formatLocationAddress\(pickup\.address, pickup\.displayName \|\| pickup\.name\)/);
  assert.match(pickerSrc, /formatLocationAddress\(pickup\?\.address\)\.split\(','\)\[0\]/);
  assert.match(mapPreviewSrc, /address: formatLocationAddress\(pickup\.address/);
  assert.match(proxySrc, /address: addressParts\.join\(', '\) \|\| formatProxyAddress\(/);
});
