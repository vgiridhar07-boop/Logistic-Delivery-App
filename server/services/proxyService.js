import { env } from '../config/env.js';

function haversineDistMeters(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const R = 6371000; // Earth radius in meters
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function classifyCategory(tags = {}) {
  const {
    osm_key,
    osm_value,
    type,
    amenity,
    building,
    shop,
    tourism,
    healthcare,
    railway,
    highway,
    office,
    name = '',
  } = tags;

  const nLower = String(name).toLowerCase();
  const valLower = String(osm_value || type || amenity || '').toLowerCase();
  const keyLower = String(osm_key || '').toLowerCase();

  if (
    healthcare ||
    amenity === 'hospital' ||
    amenity === 'clinic' ||
    amenity === 'doctors' ||
    amenity === 'pharmacy' ||
    valLower.includes('hospital') ||
    nLower.includes('hospital') ||
    nLower.includes('clinic')
  ) {
    return { category: 'hospital', label: 'Hospital / Healthcare', priority: 100 };
  }

  if (
    tourism === 'hotel' ||
    tourism === 'motel' ||
    tourism === 'guest_house' ||
    tourism === 'resort' ||
    building === 'hotel' ||
    valLower === 'hotel' ||
    nLower.includes('hotel') ||
    nLower.includes('resort') ||
    nLower.includes('lodge')
  ) {
    return { category: 'hotel', label: 'Hotel / Lodging', priority: 95 };
  }

  if (
    building === 'apartments' ||
    building === 'residential' ||
    building === 'house' ||
    keyLower === 'building' ||
    valLower === 'apartments' ||
    valLower === 'residential' ||
    nLower.includes('apartment') ||
    nLower.includes('enclave') ||
    nLower.includes('residency') ||
    nLower.includes('towers') ||
    nLower.includes('society') ||
    nLower.includes('villas') ||
    nLower.includes('hostel')
  ) {
    return { category: 'residential', label: 'Apartment / Building', priority: 90 };
  }

  if (
    amenity === 'school' ||
    amenity === 'college' ||
    amenity === 'university' ||
    valLower === 'school' ||
    valLower === 'college' ||
    valLower === 'university' ||
    nLower.includes('college') ||
    nLower.includes('school') ||
    nLower.includes('university')
  ) {
    return { category: 'education', label: 'Education / College', priority: 85 };
  }

  if (
    amenity === 'restaurant' ||
    amenity === 'cafe' ||
    amenity === 'fast_food' ||
    valLower === 'restaurant' ||
    valLower === 'cafe' ||
    nLower.includes('restaurant') ||
    nLower.includes('cafe') ||
    nLower.includes('bakery')
  ) {
    return { category: 'food', label: 'Food & Dining', priority: 80 };
  }

  if (
    railway ||
    amenity === 'bus_station' ||
    highway === 'bus_stop' ||
    valLower === 'station' ||
    valLower === 'bus_stop' ||
    valLower === 'airport' ||
    nLower.includes('metro') ||
    nLower.includes('railway station') ||
    nLower.includes('bus stop')
  ) {
    return { category: 'transit', label: 'Transit & Station', priority: 85 };
  }

  if (
    shop ||
    amenity === 'bank' ||
    amenity === 'atm' ||
    amenity === 'fuel' ||
    building === 'commercial' ||
    office ||
    nLower.includes('mall') ||
    nLower.includes('supermarket') ||
    nLower.includes('bank')
  ) {
    return { category: 'commercial', label: 'Commercial / Shopping', priority: 75 };
  }

  if (
    amenity === 'place_of_worship' ||
    tourism === 'attraction' ||
    nLower.includes('temple') ||
    nLower.includes('church') ||
    nLower.includes('mosque')
  ) {
    return { category: 'landmark', label: 'Landmark / Worship', priority: 70 };
  }

  if (highway || valLower === 'road' || valLower === 'street') {
    return { category: 'street', label: 'Street / Road', priority: 50 };
  }

  return { category: 'locality', label: 'Locality / Area', priority: 30 };
}

// Decode Google Encoded Polyline into [latitude, longitude] pairs
function decodeGooglePolyline(encoded) {
  if (!encoded || typeof encoded !== 'string') return [];
  const points = [];
  let index = 0, len = encoded.length;
  let lat = 0, lng = 0;

  while (index < len) {
    let b, shift = 0, result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = (result & 1) ? ~(result >> 1) : (result >> 1);
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) ? ~(result >> 1) : (result >> 1);
    lng += dlng;

    points.push([parseFloat((lat / 1e5).toFixed(6)), parseFloat((lng / 1e5).toFixed(6))]);
  }
  return points;
}

function formatProxyAddress(addr, fallback = '') {
  if (typeof addr === 'string') return addr.trim() || fallback;
  if (addr && typeof addr === 'object' && !Array.isArray(addr)) {
    const parts = [
      addr.house_number ?? addr.housenumber,
      addr.road ?? addr.street,
      addr.suburb ?? addr.locality ?? addr.neighbourhood,
      addr.city ?? addr.town ?? addr.village ?? addr.county ?? addr.district,
      addr.state,
      addr.postcode ?? addr.pincode,
      addr.country,
    ]
      .filter((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
      .map((v) => String(v).trim());
    if (parts.length > 0) return [...new Set(parts)].join(', ');
  }
  return fallback;
}

export class ProxyService {
  /**
   * Google Places API (New) Autocomplete with zero type restrictions & pinpoint accuracy
   */
  static async autocompletePlaces(query, { biasLat = null, biasLng = null, limit = 10, countryCode = 'in' } = {}) {
    if (!query || typeof query !== 'string' || query.trim().length === 0) {
      return [];
    }

    const cleanQuery = query.trim();

    // 1. Google Places API (New) Autocomplete
    if (env.GOOGLE_MAPS_API_KEY && env.GOOGLE_MAPS_API_KEY !== 'mock_dev_key') {
      try {
        const bodyPayload = {
          input: cleanQuery,
          includedRegionCodes: countryCode ? [countryCode] : ['in'],
        };

        if (biasLat != null && biasLng != null && !isNaN(parseFloat(biasLat)) && !isNaN(parseFloat(biasLng))) {
          bodyPayload.locationBias = {
            circle: {
              center: { latitude: parseFloat(biasLat), longitude: parseFloat(biasLng) },
              radius: 50000.0,
            },
          };
        }

        const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY,
          },
          body: JSON.stringify(bodyPayload),
        });

        if (res.ok) {
          const data = await res.json();
          if (data.suggestions && Array.isArray(data.suggestions) && data.suggestions.length > 0) {
            return data.suggestions.slice(0, limit).map((s) => {
              const p = s.placePrediction || {};
              const mainText = p.structuredFormat?.mainText?.text || p.text?.text || cleanQuery;
              const secondaryText = p.structuredFormat?.secondaryText?.text || '';
              const classification = classifyCategory({ name: mainText, type: p.types?.[0] });

              return {
                place_id: p.placeId || `google-${p.place}`,
                name: mainText,
                displayName: p.text?.text || mainText,
                address: secondaryText || p.text?.text || mainText,
                category: classification.category,
                categoryLabel: classification.label,
                types: p.types || [],
                source: 'google_places_new',
              };
            });
          }
        }
      } catch (err) {
        console.warn('[ProxyService] Google Places (New) autocomplete error, falling back:', err.message);
      }
    }

    // Fallback: Multi-entity search pipeline
    return this.searchLocations(cleanQuery, '', '', limit, biasLat, biasLng);
  }

  /**
   * Google Places API (New) Place Details with Rooftop Coordinates
   */
  static async getPlaceDetails(placeId) {
    if (!placeId) throw new Error('placeId is required');

    if (
      env.GOOGLE_MAPS_API_KEY &&
      env.GOOGLE_MAPS_API_KEY !== 'mock_dev_key' &&
      !placeId.startsWith('photon-') &&
      !placeId.startsWith('nominatim-')
    ) {
      try {
        const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?fields=id,displayName,formattedAddress,location,types&key=${env.GOOGLE_MAPS_API_KEY}`;
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          const mainName = data.displayName?.text || data.formattedAddress?.split(',')[0] || 'Selected Place';
          const classification = classifyCategory({ name: mainName, type: data.types?.[0] });

          return {
            place_id: data.id,
            name: mainName,
            displayName: data.formattedAddress || mainName,
            address: data.formattedAddress || mainName,
            lat: data.location?.latitude,
            lng: data.location?.longitude,
            category: classification.category,
            categoryLabel: classification.label,
            types: data.types || [],
            source: 'google_places_new',
          };
        }
      } catch (err) {
        console.warn('[ProxyService] Google Places Details error, falling back:', err.message);
      }
    }

    return null;
  }

  /**
   * Search for geographical locations via Hybrid Photon + Nominatim parallel pipeline
   * with zero type restrictions, 15m coordinate deduplication, and proximity biasing.
   */
  static async searchLocations(query, state = '', district = '', limit = 10, biasLat = null, biasLng = null) {
    if (!query || typeof query !== 'string') {
      return [];
    }

    const cleanQuery = query.trim();
    if (cleanQuery.length === 0) return [];

    const bLat = biasLat != null ? parseFloat(String(biasLat)) : null;
    const bLng = biasLng != null ? parseFloat(String(biasLng)) : null;
    const hasBias = !isNaN(bLat) && !isNaN(bLng) && bLat !== null && bLng !== null;

    // 1. Komoot Photon API Query
    const photonPromise = (async () => {
      try {
        const photonUrl = new URL('https://photon.komoot.io/api/');
        photonUrl.searchParams.set('q', cleanQuery);
        photonUrl.searchParams.set('limit', String(Math.min(limit * 2, 20)));
        if (hasBias) {
          photonUrl.searchParams.set('lat', String(bLat));
          photonUrl.searchParams.set('lon', String(bLng));
        }

        const res = await fetch(photonUrl.toString(), {
          headers: { 'Accept': 'application/json' },
        });

        if (!res.ok) return [];
        const data = await res.json();
        if (!data.features || !Array.isArray(data.features)) return [];

        return data.features.map((f) => {
          const props = f.properties || {};
          const [lon, lat] = f.geometry?.coordinates || [];
          const classification = classifyCategory(props);
          const addressParts = [
            props.housenumber,
            props.street,
            props.locality || props.district,
            props.city,
            props.state,
            props.postcode,
          ].filter(Boolean);

          const addressDetails = {
            house_number: props.housenumber,
            road: props.street,
            suburb: props.locality,
            city: props.city,
            state: props.state,
            postcode: props.postcode,
          };

          return {
            place_id: `photon-${props.osm_type || 'W'}-${props.osm_id || Math.random()}`,
            name: props.name || props.street || addressParts[0] || 'Location',
            display_name: [props.name, ...addressParts].filter(Boolean).join(', '),
            lat: parseFloat(String(lat)),
            lng: parseFloat(String(lon)),
            lon: parseFloat(String(lon)),
            type: props.osm_value || props.type || classification.category,
            category: classification.category,
            categoryLabel: classification.label,
            priority: classification.priority,
            address: addressParts.join(', ') || formatProxyAddress(addressDetails, props.country || ''),
            addressDetails,
            source: 'photon',
          };
        });
      } catch {
        return [];
      }
    })();

    // 2. OpenStreetMap Nominatim Query (with extratags & addressdetails)
    const nominatimPromise = (async () => {
      try {
        const nomUrl = new URL('https://nominatim.openstreetmap.org/search');
        nomUrl.searchParams.set('format', 'jsonv2');
        nomUrl.searchParams.set('q', cleanQuery);
        nomUrl.searchParams.set('addressdetails', '1');
        nomUrl.searchParams.set('extratags', '1');
        nomUrl.searchParams.set('namedetails', '1');
        nomUrl.searchParams.set('countrycodes', 'in');
        nomUrl.searchParams.set('limit', String(Math.min(limit * 2, 20)));

        if (hasBias) {
          nomUrl.searchParams.set('viewbox', `${bLng - 0.5},${bLat + 0.5},${bLng + 0.5},${bLat - 0.5}`);
          nomUrl.searchParams.set('bounded', '0');
        }

        const res = await fetch(nomUrl.toString(), {
          headers: {
            'User-Agent': env.NOMINATIM_USER_AGENT,
            'Accept-Language': 'en',
          },
        });

        if (!res.ok) return [];
        const data = await res.json();
        if (!Array.isArray(data)) return [];

        return data.map((item) => {
          const addr = item.address || {};
          const classification = classifyCategory({
            name: item.name,
            type: item.type,
            ...addr,
            ...item.extratags,
          });

          return {
            place_id: item.place_id ? String(item.place_id) : `nom-${Math.random()}`,
            name: item.name || (item.display_name ? item.display_name.split(',')[0] : 'Location'),
            display_name: item.display_name,
            lat: parseFloat(String(item.lat)),
            lng: parseFloat(String(item.lon)),
            lon: parseFloat(String(item.lon)),
            type: item.type || classification.category,
            category: classification.category,
            categoryLabel: classification.label,
            priority: classification.priority,
            address: formatProxyAddress(item.display_name || addr),
            addressDetails: addr,
            source: 'nominatim',
          };
        });
      } catch {
        return [];
      }
    })();

    const [photonItems, nomItems] = await Promise.all([photonPromise, nominatimPromise]);
    const merged = [...photonItems, ...nomItems];

    if (merged.length === 0) {
      // Fallback: older country query
      try {
        const fallbackUrl = new URL('https://nominatim.openstreetmap.org/search');
        fallbackUrl.searchParams.set('format', 'json');
        fallbackUrl.searchParams.set('countrycodes', 'in');
        fallbackUrl.searchParams.set('addressdetails', '1');
        fallbackUrl.searchParams.set('q', cleanQuery);
        fallbackUrl.searchParams.set('limit', String(limit));

        const res = await fetch(fallbackUrl.toString(), {
          headers: { 'User-Agent': env.NOMINATIM_USER_AGENT, 'Accept-Language': 'en' },
        });
        if (res.ok) {
          const fallbackData = await res.json();
          return fallbackData.map((item) => ({
            place_id: item.place_id,
            name: item.name || item.display_name.split(',')[0],
            display_name: item.display_name,
            lat: parseFloat(item.lat),
            lng: parseFloat(item.lon),
            lon: parseFloat(item.lon),
            type: item.type || 'locality',
            address: formatProxyAddress(item.display_name || item.address),
            addressDetails: item.address || {},
          }));
        }
      } catch {
        return [];
      }
      return [];
    }

    // Deduplicate within 15 meters
    const deduplicated = [];
    for (const item of merged) {
      if (isNaN(item.lat) || isNaN(item.lng)) continue;
      const isDup = deduplicated.some((existing) => {
        const d = haversineDistMeters(item.lat, item.lng, existing.lat, existing.lng);
        return d !== null && d < 15;
      });
      if (!isDup) {
        deduplicated.push(item);
      }
    }

    // Attach distance and calculate composite score
    const withScores = deduplicated.map((item) => {
      let distanceKm = null;
      if (hasBias) {
        const distM = haversineDistMeters(bLat, bLng, item.lat, item.lng);
        if (distM != null) distanceKm = Math.round((distM / 1000) * 10) / 10;
      }

      let score = item.priority || 50;
      if (distanceKm != null) {
        const bonus = Math.max(0, 50 - distanceKm * 2);
        score += bonus;
      }

      return {
        ...item,
        distanceKm,
        score,
      };
    });

    withScores.sort((a, b) => b.score - a.score);
    return withScores.slice(0, limit);
  }

  /**
   * Reverse-geocode coordinates to address with building-level rooftop precision (zoom 18)
   */
  static async reverseGeocode(lat, lng) {
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);

    if (isNaN(latitude) || isNaN(longitude)) {
      throw new Error('Valid latitude and longitude numbers are required');
    }

    // Geographic boundary check for India (~6°N to 38°N, ~68°E to 98°E)
    if (latitude < 6.0 || latitude > 38.0 || longitude < 68.0 || longitude > 98.0) {
      return {
        isOutsideIndia: true,
        display_name: `Point (${latitude.toFixed(4)}, ${longitude.toFixed(4)}) - Outside service bounds`,
        buildingName: 'Custom Location',
        lat: latitude,
        lng: longitude,
        address: {},
      };
    }

    const reverseUrl = new URL('https://nominatim.openstreetmap.org/reverse');
    reverseUrl.searchParams.set('format', 'jsonv2');
    reverseUrl.searchParams.set('lat', String(latitude));
    reverseUrl.searchParams.set('lon', String(longitude));
    reverseUrl.searchParams.set('zoom', '18');
    reverseUrl.searchParams.set('addressdetails', '1');
    reverseUrl.searchParams.set('extratags', '1');
    reverseUrl.searchParams.set('countrycodes', 'in');

    const response = await fetch(reverseUrl.toString(), {
      headers: {
        'User-Agent': env.NOMINATIM_USER_AGENT,
        'Accept-Language': 'en',
      },
    });

    if (!response.ok) {
      throw new Error(`Upstream reverse geocoder error: ${response.status}`);
    }

    const data = await response.json();
    const addr = data.address || {};
    const classification = classifyCategory({ ...addr, ...data.extratags });

    const buildingName =
      addr.building ||
      addr.amenity ||
      addr.tourism ||
      addr.hospital ||
      addr.hotel ||
      addr.commercial ||
      (data.display_name ? data.display_name.split(',')[0] : 'Pinpoint Location');

    return {
      display_name: data.display_name,
      buildingName,
      lat: latitude,
      lng: longitude,
      category: classification.category,
      categoryLabel: classification.label,
      state: addr.state || '',
      district: addr.state_district || addr.county || addr.city || '',
      city: addr.city || addr.town || addr.village || addr.suburb || '',
      locality: addr.suburb || addr.neighbourhood || addr.road || '',
      pincode: addr.postcode || '',
      address: addr,
    };
  }

  /**
   * Road Network Driving route calculation proxy (OSRM Contraction Hierarchies & Google Directions)
   */
  static async getDrivingRoute(startLng, startLat, endLng, endLat) {
    const sLng = parseFloat(startLng);
    const sLat = parseFloat(startLat);
    const eLng = parseFloat(endLng);
    const eLat = parseFloat(endLat);

    if (isNaN(sLng) || isNaN(sLat) || isNaN(eLng) || isNaN(eLat)) {
      throw new Error('Valid startLng, startLat, endLng, endLat numbers are required');
    }

    // 1. Primary Layer: Google Routes API (if GOOGLE_MAPS_API_KEY is configured)
    if (env.GOOGLE_MAPS_API_KEY && env.GOOGLE_MAPS_API_KEY !== 'mock_dev_key') {
      try {
        const googleUrl = 'https://routes.googleapis.com/directions/v2:computeRoutes';
        const gResponse = await fetch(googleUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY,
            'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs.steps',
          },
          body: JSON.stringify({
            origin: { location: { latLng: { latitude: sLat, longitude: sLng } } },
            destination: { location: { latLng: { latitude: eLat, longitude: eLng } } },
            travelMode: 'DRIVE',
            routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
          }),
        });

        if (gResponse.ok) {
          const gData = await gResponse.json();
          if (gData.routes && gData.routes.length > 0) {
            const gRoute = gData.routes[0];
            const distMeters = gRoute.distanceMeters || 0;
            const durationSec = parseInt(String(gRoute.duration || '0s').replace('s', ''), 10) || 0;
            const coords = decodeGooglePolyline(gRoute.polyline?.encodedPolyline);
            return {
              engine: 'google_routes',
              distanceKm: parseFloat((distMeters / 1000).toFixed(2)),
              distanceMeters: distMeters,
              durationSeconds: durationSec,
              durationMins: Math.max(1, Math.round(durationSec / 60)),
              encodedPolyline: gRoute.polyline?.encodedPolyline,
              coordinates: coords,
              steps: (gRoute.legs?.[0]?.steps || []).map((st) => ({
                instruction: st.navigationInstruction?.instructions || 'Proceed along route',
                distanceMeters: st.distanceMeters || 0,
              })),
            };
          }
        }
      } catch (err) {
        console.warn('[ProxyService] Google Routes API failed, falling back to OSRM:', err.message);
      }
    }

    // 2. Open-Source Road Graph Layer: OSRM Multi-Level Dijkstra & Contraction Hierarchies
    try {
      const url = `${env.OSRM_ROUTING_API_BASE}/route/v1/driving/${sLng},${sLat};${eLng},${eLat}?overview=full&geometries=geojson&steps=true&alternatives=true`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': env.NOMINATIM_USER_AGENT,
        },
      });

      if (response.ok) {
        const data = await response.json();
        if (data.routes && data.routes.length > 0) {
          const route = data.routes[0];
          const rawSteps = route.legs?.[0]?.steps || [];

          const cleanSteps = rawSteps.map((st) => {
            const type = st.maneuver?.type || 'turn';
            const modifier = st.maneuver?.modifier ? ` ${st.maneuver.modifier}` : '';
            const street = st.name ? ` on ${st.name}` : '';
            let instruction = `${type}${modifier}${street}`.trim();
            if (type === 'depart') instruction = `Depart from ${st.name || 'origin'}`;
            if (type === 'arrive') instruction = `Arrive at ${st.name || 'destination'}`;

            return {
              instruction: instruction.charAt(0).toUpperCase() + instruction.slice(1),
              streetName: st.name || 'Road',
              distanceMeters: Math.round(st.distance),
              durationSeconds: Math.round(st.duration),
            };
          });

          return {
            engine: 'osrm_contraction_hierarchies',
            distanceKm: parseFloat((route.distance / 1000).toFixed(2)),
            distanceMeters: Math.round(route.distance),
            durationSeconds: Math.round(route.duration),
            durationMins: Math.max(1, Math.round(route.duration / 60)),
            geometry: route.geometry,
            coordinates: route.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
            steps: cleanSteps,
          };
        }
      }
    } catch (osrmErr) {
      console.warn('[ProxyService] OSRM route fetch failed, using calibrated road-factor fallback:', osrmErr.message);
    }

    // 3. Fallback Safety: Calibrated Haversine straight-line distance * 1.3x road factor
    const straightMeters = haversineDistMeters(sLat, sLng, eLat, eLng) || 1000;
    const estRoadMeters = Math.max(100, Math.round(straightMeters * 1.3));
    const estDistKm = parseFloat((estRoadMeters / 1000).toFixed(2));
    const estDurationSec = Math.round((estDistKm / 35) * 3600); // approx 35 km/h urban speed

    return {
      engine: 'haversine_road_factor_fallback',
      warning: 'Road network routing temporarily unavailable; calculated using calibrated road factor (1.3x)',
      distanceKm: estDistKm,
      distanceMeters: estRoadMeters,
      durationSeconds: estDurationSec,
      durationMins: Math.max(1, Math.round(estDurationSec / 60)),
      coordinates: [[sLat, sLng], [eLat, eLng]],
      steps: [
        { instruction: 'Depart origin along primary road corridor', streetName: 'Main Road', distanceMeters: Math.round(estRoadMeters * 0.5), durationSeconds: Math.round(estDurationSec * 0.5) },
        { instruction: 'Arrive at destination pinpoint', streetName: 'Destination', distanceMeters: Math.round(estRoadMeters * 0.5), durationSeconds: Math.round(estDurationSec * 0.5) },
      ],
    };
  }

  /**
   * India Post PIN code lookup proxy
   */
  static async lookupPincode(pincode) {
    if (!pincode || !/^\d{6}$/.test(String(pincode).trim())) {
      throw new Error('Valid 6-digit Indian PIN code required');
    }

    const cleanPin = String(pincode).trim();
    const url = `${env.INDIA_POST_API_BASE}/pincode/${cleanPin}`;

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`India Post API returned status: ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data) || data[0]?.Status !== 'Success') {
      return {
        found: false,
        pincode: cleanPin,
        offices: [],
      };
    }

    const offices = data[0].PostOffice || [];
    return {
      found: true,
      pincode: cleanPin,
      state: offices[0]?.State || '',
      district: offices[0]?.District || '',
      offices: offices.map((o) => ({
        office_name: o.Name,
        district: o.District,
        state: o.State,
        taluk: o.Taluk || o.Block || '',
        division: o.Division || '',
        delivery_status: o.DeliveryStatus || 'Delivery',
      })),
    };
  }
}
