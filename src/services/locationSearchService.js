/**
 * Location Search & High-Precision Pinning Engine
 *
 * Implements a live multi-layered search pipeline supporting:
 * - Specific buildings, apartments, societies, towers, hostels, house numbers
 * - Hotels, resorts, lodges, hospitals, clinics, nursing homes
 * - Colleges, schools, universities, offices, banks, ATMs, shops, malls, restaurants
 * - Transit hubs (bus stops, metro stations, railway stations, airports)
 * - Streets, colonies, villages, mandals, districts, and pincodes
 *
 * Architecture:
 * 1. Google Places Autocomplete & Details / TextSearch (unrestricted types)
 * 2. Hybrid Photon + OpenStreetMap Nominatim live parallel fallback
 * 3. Proximity biasing using user GPS or map center
 * 4. Coordinate deduplication (< 15 meters) and POI ranking
 * 5. Rooftop-level reverse geocoding (zoom 18)
 */

/**
 * Normalizes any location/address input (string, structured { city, state, postcode } object,
 * array, or null/undefined) into a safe, human-readable string for state and React JSX.
 */
export function formatLocationAddress(value, fallback = '') {
  if (value == null) return fallback ? formatLocationAddress(fallback) : '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed && trimmed !== '[object Object]') return trimmed;
    return fallback ? formatLocationAddress(fallback) : '';
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    const joined = value.map((v) => formatLocationAddress(v)).filter(Boolean).join(', ');
    return joined || (fallback ? formatLocationAddress(fallback) : '');
  }
  if (typeof value === 'object') {
    const nested = value.formattedAddress ?? value.address ?? value.displayName ?? value.display_name;
    if (nested != null && nested !== value) {
      const nestedStr = formatLocationAddress(nested);
      if (nestedStr) return nestedStr;
    }

    const ordered = [
      value.house_number ?? value.housenumber,
      value.road ?? value.street,
      value.suburb ?? value.locality ?? value.neighbourhood ?? value.quarter,
      value.district_name ?? value.district ?? value.city ?? value.town ?? value.village ?? value.county,
      value.state_name ?? value.state,
      value.postcode ?? value.pincode,
      value.country,
    ]
      .filter((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
      .map((v) => String(v).trim());

    const unique = [...new Set(ordered)];
    if (unique.length > 0) return unique.join(', ');

    const anyText = Object.values(value)
      .filter((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
      .map((v) => String(v).trim());
    if (anyText.length > 0) return anyText.join(', ');

    return fallback ? formatLocationAddress(fallback) : '';
  }
  return fallback ? formatLocationAddress(fallback) : '';
}

/**
 * Calculates great-circle distance between two points in kilometers
 */
export function haversineDistance(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const R = 6371; // Earth's radius in km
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

/**
 * Categorizes an entity based on its tags, types, and properties
 */
export function classifyCategory(tags = {}) {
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
    leisure,
    name = '',
  } = tags;

  const nLower = String(name).toLowerCase();
  const valLower = String(osm_value || type || amenity || '').toLowerCase();
  const keyLower = String(osm_key || '').toLowerCase();

  // Healthcare
  if (
    healthcare ||
    amenity === 'hospital' ||
    amenity === 'clinic' ||
    amenity === 'doctors' ||
    amenity === 'pharmacy' ||
    valLower.includes('hospital') ||
    nLower.includes('hospital') ||
    nLower.includes('clinic') ||
    nLower.includes('healthcare')
  ) {
    return { category: 'hospital', label: 'Hospital / Healthcare', priority: 100 };
  }

  // Hospitality / Hotel
  if (
    tourism === 'hotel' ||
    tourism === 'motel' ||
    tourism === 'guest_house' ||
    tourism === 'resort' ||
    building === 'hotel' ||
    valLower === 'hotel' ||
    nLower.includes('hotel') ||
    nLower.includes('resort') ||
    nLower.includes('lodge') ||
    nLower.includes('inn')
  ) {
    return { category: 'hotel', label: 'Hotel / Lodging', priority: 95 };
  }

  // Residential & Specific Buildings
  if (
    building === 'apartments' ||
    building === 'residential' ||
    building === 'house' ||
    keyLower === 'building' ||
    valLower === 'apartments' ||
    valLower === 'residential' ||
    valLower === 'house' ||
    nLower.includes('apartment') ||
    nLower.includes('enclave') ||
    nLower.includes('residency') ||
    nLower.includes('towers') ||
    nLower.includes('society') ||
    nLower.includes('heights') ||
    nLower.includes('villas') ||
    nLower.includes('hostel') ||
    nLower.includes('pg ')
  ) {
    return { category: 'residential', label: 'Apartment / Building', priority: 90 };
  }

  // Education
  if (
    amenity === 'school' ||
    amenity === 'college' ||
    amenity === 'university' ||
    valLower === 'school' ||
    valLower === 'college' ||
    valLower === 'university' ||
    nLower.includes('college') ||
    nLower.includes('school') ||
    nLower.includes('university') ||
    nLower.includes('institute')
  ) {
    return { category: 'education', label: 'Education / College', priority: 85 };
  }

  // Food & Dining
  if (
    amenity === 'restaurant' ||
    amenity === 'cafe' ||
    amenity === 'fast_food' ||
    valLower === 'restaurant' ||
    valLower === 'cafe' ||
    nLower.includes('restaurant') ||
    nLower.includes('cafe') ||
    nLower.includes('bakery') ||
    nLower.includes('dhaba')
  ) {
    return { category: 'food', label: 'Food & Dining', priority: 80 };
  }

  // Transit & Transport
  if (
    railway ||
    amenity === 'bus_station' ||
    highway === 'bus_stop' ||
    valLower === 'station' ||
    valLower === 'bus_stop' ||
    valLower === 'aerodrome' ||
    valLower === 'airport' ||
    nLower.includes('metro station') ||
    nLower.includes('railway station') ||
    nLower.includes('bus stop') ||
    nLower.includes('airport')
  ) {
    return { category: 'transit', label: 'Transit & Station', priority: 85 };
  }

  // Commercial / Retail / Banking
  if (
    shop ||
    amenity === 'bank' ||
    amenity === 'atm' ||
    amenity === 'fuel' ||
    building === 'commercial' ||
    building === 'retail' ||
    office ||
    nLower.includes('mall') ||
    nLower.includes('mart') ||
    nLower.includes('supermarket') ||
    nLower.includes('bank') ||
    nLower.includes('petrol')
  ) {
    return { category: 'commercial', label: 'Commercial / Shopping', priority: 75 };
  }

  // Religious & Landmark
  if (
    amenity === 'place_of_worship' ||
    tourism === 'attraction' ||
    nLower.includes('temple') ||
    nLower.includes('church') ||
    nLower.includes('masjid') ||
    nLower.includes('mosque') ||
    nLower.includes('gurudwara')
  ) {
    return { category: 'landmark', label: 'Landmark / Worship', priority: 70 };
  }

  // Streets & Highways
  if (highway || valLower === 'road' || valLower === 'street') {
    return { category: 'street', label: 'Street / Road', priority: 50 };
  }

  // Administrative / Locality
  return { category: 'locality', label: 'Locality / Area', priority: 30 };
}

/**
 * Deduplicate results within a given threshold (default: 15 meters)
 */
export function deduplicateLocations(locations, thresholdMeters = 15) {
  const thresholdKm = thresholdMeters / 1000;
  const unique = [];

  for (const loc of locations) {
    if (loc.lat == null || loc.lng == null) continue;

    const duplicateIndex = unique.findIndex((existing) => {
      const dist = haversineDistance(loc.lat, loc.lng, existing.lat, existing.lng);
      return dist !== null && dist < thresholdKm;
    });

    if (duplicateIndex === -1) {
      unique.push(loc);
    } else {
      // Merge: prefer higher priority POI category and longer address
      const existing = unique[duplicateIndex];
      if ((loc.priority || 0) > (existing.priority || 0)) {
        const locAddr = formatLocationAddress(loc.address, loc.displayName);
        const existingAddr = formatLocationAddress(existing.address, existing.displayName);
        unique[duplicateIndex] = {
          ...loc,
          address: locAddr.length > existingAddr.length ? locAddr : existingAddr,
        };
      }
    }
  }

  return unique;
}

export class LocationSearchService {
  /**
   * Universal search method:
   * 1. Google Places API (New) via JS SDK or Backend Proxy (`/api/proxy/places/autocomplete`)
   * 2. Hybrid Photon + OpenStreetMap Nominatim live parallel fallback for rooftop precision
   */
  static async searchAllEntities(query, options = {}) {
    const {
      biasLat = null,
      biasLng = null,
      limit = 10,
      signal = null,
      countryCode = 'in',
    } = options;

    if (!query || typeof query !== 'string' || query.trim().length < 2) {
      return [];
    }

    const cleanQuery = query.trim();

    // 1. Google Places API (New) - Client-Side SDK Check
    if (typeof window !== 'undefined' && window.google?.maps?.places) {
      try {
        const googleResults = await this._queryGooglePlacesNew(cleanQuery, {
          biasLat,
          biasLng,
          limit,
          countryCode,
        });
        if (googleResults && googleResults.length > 0) {
          return this._sortAndFormat(googleResults, biasLat, biasLng, limit);
        }
      } catch (err) {
        console.warn('Google Places JS SDK search failed, checking backend proxy:', err.message);
      }
    }

    // 2. Google Places API (New) - Backend Proxy
    try {
      const params = new URLSearchParams({
        q: cleanQuery,
        limit: String(limit),
      });
      if (biasLat != null && biasLng != null) {
        params.set('biasLat', String(biasLat));
        params.set('biasLng', String(biasLng));
      }

      const res = await fetch(`/api/proxy/places/autocomplete?${params.toString()}`, {
        signal,
        credentials: 'include',
      }).catch(() => null);
      if (res && res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          const mapped = json.data.map((item) => {
            const addrDetails =
              typeof item.address === 'object' && item.address !== null
                ? item.address
                : item.addressDetails || {};
            const nameStr = formatLocationAddress(item.name) || 'Location';
            const displayStr = formatLocationAddress(item.displayName ?? item.display_name, nameStr);
            const addressStr = formatLocationAddress(item.address, displayStr || nameStr);
            const classification = classifyCategory({
              name: nameStr,
              type: item.types?.[0] || item.type,
              ...addrDetails,
            });
            return {
              id: item.place_id,
              placeId: item.place_id,
              name: nameStr,
              displayName: displayStr,
              address: addressStr,
              addressDetails: Object.keys(addrDetails).length > 0 ? addrDetails : undefined,
              category: item.category || classification.category,
              categoryLabel: item.categoryLabel || classification.label,
              priority: (item.priority || classification.priority) + 20, // High priority for verified places
              lat: item.lat != null ? parseFloat(String(item.lat)) : null,
              lng: item.lng != null ? parseFloat(String(item.lng)) : null,
              source: item.source || 'google_places_new',
            };
          });

          // If top results already have coordinates, format and return
          const withCoords = mapped.filter((m) => m.lat != null && m.lng != null);
          if (withCoords.length > 0) {
            return this._sortAndFormat(withCoords, biasLat, biasLng, limit);
          }
          return mapped;
        }
      }
    } catch (err) {
      console.warn('Google Places backend proxy failed, falling back to hybrid OSM/Photon:', err.message);
    }

    // 3. Hybrid Live Parallel Pipeline: Photon + OSM Nominatim
    try {
      const [photonResults, nominatimResults] = await Promise.allSettled([
        this._queryPhoton(cleanQuery, { biasLat, biasLng, limit, signal }),
        this._queryNominatim(cleanQuery, { biasLat, biasLng, limit, signal, countryCode }),
      ]);

      const combined = [
        ...(photonResults.status === 'fulfilled' ? photonResults.value : []),
        ...(nominatimResults.status === 'fulfilled' ? nominatimResults.value : []),
      ];

      if (combined.length > 0) {
        return this._sortAndFormat(combined, biasLat, biasLng, limit);
      }
    } catch (err) {
      console.warn('Direct hybrid queries failed, trying backend location proxy:', err.message);
    }

    // 4. Backend Multi-Entity Search Fallback: `/api/proxy/search`
    try {
      const params = new URLSearchParams({
        q: cleanQuery,
        limit: String(limit),
      });
      if (biasLat != null && biasLng != null) {
        params.set('biasLat', String(biasLat));
        params.set('biasLng', String(biasLng));
      }

      let res = await fetch(`/api/proxy/search?${params.toString()}`, {
        signal,
        credentials: 'include',
      }).catch(() => null);
      if (!res || !res.ok) {
        res = await fetch(`/api/locations/search?${params.toString()}`, { signal }).catch(() => null);
      }

      if (res && res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          const mapped = json.data.map((item) => {
            const lat = parseFloat(String(item.lat));
            const lng = parseFloat(String(item.lng ?? item.lon));
            const addrDetails =
              typeof item.address === 'object' && item.address !== null
                ? item.address
                : item.addressDetails || {};
            const nameStr = formatLocationAddress(item.name) || 'Location';
            const classification = classifyCategory({
              name: nameStr,
              type: item.type,
              osm_value: item.osm_value,
              ...addrDetails,
            });
            const fallbackAddr = [item.name, item.district_name, item.state_name].filter(Boolean).join(', ');
            const addressStr = formatLocationAddress(
              item.address,
              item.display_name || item.full_address || fallbackAddr || nameStr
            );
            const displayStr = formatLocationAddress(item.display_name || item.displayName, addressStr || nameStr);
            return {
              id: item.place_id || `proxy-${lat.toFixed(5)}-${lng.toFixed(5)}`,
              placeId: item.place_id || `proxy-${lat.toFixed(5)}-${lng.toFixed(5)}`,
              name: nameStr,
              displayName: displayStr,
              address: addressStr,
              addressDetails: Object.keys(addrDetails).length > 0 ? addrDetails : undefined,
              category: item.category || classification.category,
              categoryLabel: item.categoryLabel || classification.label,
              priority: item.priority || classification.priority,
              lat,
              lng,
              source: item.source || 'backend-proxy',
            };
          });
          return this._sortAndFormat(mapped, biasLat, biasLng, limit);
        }
      }
    } catch (err) {
      console.warn('Backend location proxy failed:', err.message);
    }

    return [];
  }

  /**
   * Resolves exact rooftop coordinates for a place item
   */
  static async resolvePlaceDetails(item) {
    if (!item) return null;
    const normalizedItem = {
      ...item,
      name: formatLocationAddress(item.name) || 'Location',
      displayName: formatLocationAddress(item.displayName ?? item.display_name, item.name),
      address: formatLocationAddress(item.address, item.displayName ?? item.display_name ?? item.name),
    };
    if (
      normalizedItem.lat != null &&
      normalizedItem.lng != null &&
      !isNaN(normalizedItem.lat) &&
      !isNaN(normalizedItem.lng)
    ) {
      return normalizedItem;
    }

    const placeId = normalizedItem.placeId || normalizedItem.place_id || normalizedItem.id;
    if (!placeId) return normalizedItem;

    try {
      const res = await fetch(`/api/proxy/places/details?placeId=${encodeURIComponent(placeId)}`, {
        credentials: 'include',
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          const d = json.data;
          const resolvedName = formatLocationAddress(d.name, normalizedItem.name) || 'Location';
          const resolvedAddress = formatLocationAddress(
            d.formattedAddress ?? d.address,
            d.displayName ?? normalizedItem.address
          );
          const resolvedDisplay = formatLocationAddress(d.displayName, resolvedAddress || resolvedName);
          return {
            ...normalizedItem,
            ...d,
            name: resolvedName,
            displayName: resolvedDisplay,
            formattedAddress: resolvedAddress,
            address: resolvedAddress,
            lat: parseFloat(String(d.lat)),
            lng: parseFloat(String(d.lng)),
          };
        }
      }
    } catch (err) {
      console.warn('Failed to resolve place details:', err.message);
    }

    return normalizedItem;
  }

  /**
   * Google Places API (New) Query via client-side Maps SDK
   */
  static async _queryGooglePlacesNew(query, { biasLat, biasLng, limit = 10, countryCode = 'in' }) {
    if (window.google?.maps?.places?.AutocompleteSuggestion) {
      const request = {
        input: query,
        includedRegionCodes: countryCode ? [countryCode] : ['in'],
      };
      if (biasLat != null && biasLng != null) {
        request.locationBias = {
          center: { lat: biasLat, lng: biasLng },
          radius: 50000,
        };
      }
      const { suggestions } = await window.google.maps.places.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
      if (suggestions && suggestions.length > 0) {
        const top = suggestions.slice(0, Math.min(limit, 5));
        const resolved = await Promise.all(
          top.map(async (s) => {
            const pred = s.placePrediction;
            const place = pred.toPlace();
            await place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location', 'id', 'types'] });
            const lat = place.location?.lat();
            const lng = place.location?.lng();
            const mainName = place.displayName || pred.structuredFormat?.mainText?.text || 'Place';
            const classification = classifyCategory({ name: mainName, type: place.types?.[0] });
            return {
              id: place.id,
              placeId: place.id,
              name: mainName,
              displayName: place.formattedAddress || pred.text?.text || mainName,
              address: place.formattedAddress || pred.structuredFormat?.secondaryText?.text || mainName,
              category: classification.category,
              categoryLabel: classification.label,
              priority: classification.priority + 25,
              lat,
              lng,
              source: 'google_places_new_sdk',
            };
          })
        );
        return resolved;
      }
    }
    return this._queryGooglePlaces(query, { biasLat, biasLng, limit, countryCode });
  }

  /**
   * Query Komoot Photon API (unrestricted building & POI database)
   */
  static async _queryPhoton(query, { biasLat, biasLng, limit = 10, signal = null }) {
    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(Math.min(limit * 2, 20)));

    if (biasLat != null && biasLng != null) {
      url.searchParams.set('lat', String(biasLat));
      url.searchParams.set('lon', String(biasLng));
    }

    const res = await fetch(url.toString(), { signal });
    if (!res.ok) throw new Error(`Photon upstream status: ${res.status}`);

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

      return {
        id: `photon-${props.osm_type || 'W'}-${props.osm_id || Math.random()}`,
        name: props.name || props.street || addressParts[0] || 'Location',
        displayName: [props.name, ...addressParts].filter(Boolean).join(', '),
        address: addressParts.join(', ') || props.city || props.country || '',
        category: classification.category,
        categoryLabel: classification.label,
        priority: classification.priority,
        lat: parseFloat(String(lat)),
        lng: parseFloat(String(lon)),
        source: 'photon',
        rawProps: props,
      };
    });
  }

  /**
   * Query OpenStreetMap Nominatim API with extratags & full addressdetails
   */
  static async _queryNominatim(query, { biasLat, biasLng, limit = 10, signal = null, countryCode = 'in' }) {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('q', query);
    url.searchParams.set('addressdetails', '1');
    url.searchParams.set('extratags', '1');
    url.searchParams.set('namedetails', '1');
    url.searchParams.set('limit', String(Math.min(limit * 2, 20)));
    if (countryCode) url.searchParams.set('countrycodes', countryCode);

    if (biasLat != null && biasLng != null) {
      // 0.5 deg bbox (~50km) for proximity biasing
      const minLng = biasLng - 0.5;
      const maxLat = biasLat + 0.5;
      const maxLng = biasLng + 0.5;
      const minLat = biasLat - 0.5;
      url.searchParams.set('viewbox', `${minLng},${maxLat},${maxLng},${minLat}`);
      url.searchParams.set('bounded', '0'); // Bias, do not strictly restrict
    }

    const res = await fetch(url.toString(), {
      signal,
      headers: {
        'Accept-Language': 'en',
      },
    });

    if (!res.ok) throw new Error(`Nominatim upstream status: ${res.status}`);

    const data = await res.json();
    if (!Array.isArray(data)) return [];

    return data.map((item) => {
      const addr = item.address || {};
      const classification = classifyCategory({
        name: item.name,
        type: item.type,
        amenity: addr.amenity,
        building: addr.building,
        tourism: addr.tourism,
        healthcare: addr.healthcare,
        shop: addr.shop,
        highway: addr.highway,
        railway: addr.railway,
        ...item.extratags,
      });

      const primaryName = item.name || (item.display_name ? item.display_name.split(',')[0] : 'Location');

      return {
        id: `nominatim-${item.place_id}`,
        name: primaryName,
        displayName: item.display_name,
        address: item.display_name,
        category: classification.category,
        categoryLabel: classification.label,
        priority: classification.priority,
        lat: parseFloat(String(item.lat)),
        lng: parseFloat(String(item.lon)),
        source: 'nominatim',
        rawProps: item,
      };
    });
  }

  /**
   * Query Google Places AutocompleteService + Details or TextSearch
   */
  static async _queryGooglePlaces(query, { biasLat, biasLng, limit = 10, countryCode = 'in' }) {
    return new Promise((resolve) => {
      const service = new window.google.maps.places.AutocompleteService();
      const request = {
        input: query,
        types: [], // Unrestricted to include all buildings, POIs, and establishments
      };

      if (countryCode) {
        request.componentRestrictions = { country: countryCode };
      }

      if (biasLat != null && biasLng != null) {
        request.locationBias = new window.google.maps.Circle({
          center: { lat: biasLat, lng: biasLng },
          radius: 50000,
        });
      }

      service.getPlacePredictions(request, (predictions, status) => {
        if (
          status !== window.google.maps.places.PlacesServiceStatus.OK ||
          !predictions ||
          predictions.length === 0
        ) {
          // If autocomplete yields zero predictions, trigger TextSearch fallback
          return this._queryGoogleTextSearch(query, { biasLat, biasLng, limit }).then(resolve);
        }

        const dummyElem = document.createElement('div');
        const placesService = new window.google.maps.places.PlacesService(dummyElem);

        // Resolve top predictions to exact rooftop coordinates
        const topSlice = predictions.slice(0, Math.min(limit, 5));
        const detailsPromises = topSlice.map(
          (pred) =>
            new Promise((resDetail) => {
              placesService.getDetails(
                {
                  placeId: pred.place_id,
                  fields: ['name', 'geometry', 'formatted_address', 'types'],
                },
                (place, dStatus) => {
                  if (dStatus === window.google.maps.places.PlacesServiceStatus.OK && place?.geometry?.location) {
                    const lat = place.geometry.location.lat();
                    const lng = place.geometry.location.lng();
                    const classification = classifyCategory({
                      name: place.name,
                      type: place.types?.[0],
                    });
                    resDetail({
                      id: `google-${pred.place_id}`,
                      name: place.name || pred.structured_formatting?.main_text || 'Place',
                      displayName: place.formatted_address || pred.description,
                      address: place.formatted_address || pred.description,
                      category: classification.category,
                      categoryLabel: classification.label,
                      priority: classification.priority,
                      lat,
                      lng,
                      source: 'google',
                    });
                  } else {
                    resDetail(null);
                  }
                }
              );
            })
        );

        Promise.all(detailsPromises).then((results) => {
          resolve(results.filter(Boolean));
        });
      });
    });
  }

  /**
   * Google Places TextSearch fallback for complex queries or Enter-presses
   */
  static async _queryGoogleTextSearch(query, { biasLat, biasLng, limit = 10 }) {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !window.google?.maps?.places) {
        return resolve([]);
      }

      const dummyElem = document.createElement('div');
      const placesService = new window.google.maps.places.PlacesService(dummyElem);
      const request = { query };

      if (biasLat != null && biasLng != null) {
        request.location = new window.google.maps.LatLng(biasLat, biasLng);
        request.radius = 50000;
      }

      placesService.textSearch(request, (results, status) => {
        if (
          status !== window.google.maps.places.PlacesServiceStatus.OK ||
          !results ||
          results.length === 0
        ) {
          return resolve([]);
        }

        const mapped = results.slice(0, limit).map((place) => {
          const lat = place.geometry.location.lat();
          const lng = place.geometry.location.lng();
          const classification = classifyCategory({
            name: place.name,
            type: place.types?.[0],
          });
          return {
            id: `google-text-${place.place_id}`,
            name: place.name || 'Place',
            displayName: place.formatted_address || place.name,
            address: place.formatted_address || '',
            category: classification.category,
            categoryLabel: classification.label,
            priority: classification.priority,
            lat,
            lng,
            source: 'google-text',
          };
        });

        resolve(mapped);
      });
    });
  }

  /**
   * Sort, deduplicate, calculate proximity distance, and trim results
   */
  static _sortAndFormat(locations, biasLat, biasLng, limit) {
    // 1. Deduplicate by coordinate proximity (< 15 meters)
    const deduplicated = deduplicateLocations(locations, 15);

    // 2. Attach distance and normalize display strings before returning to UI
    const withDistance = deduplicated.map((loc) => {
      let distanceKm = null;
      if (biasLat != null && biasLng != null) {
        distanceKm = haversineDistance(biasLat, biasLng, loc.lat, loc.lng);
      }
      const safeName = formatLocationAddress(loc.name) || 'Location';
      const safeDisplay = formatLocationAddress(loc.displayName ?? loc.display_name, safeName);
      const safeAddress = formatLocationAddress(loc.address, safeDisplay || safeName);
      return {
        ...loc,
        name: safeName,
        displayName: safeDisplay,
        address: safeAddress,
        distanceKm: distanceKm != null ? Math.round(distanceKm * 10) / 10 : null,
      };
    });

    // 3. Composite score: POI Priority + Proximity Boost
    withDistance.sort((a, b) => {
      let scoreA = a.priority || 50;
      let scoreB = b.priority || 50;

      if (a.distanceKm != null && b.distanceKm != null) {
        // Boost closer results: up to +50 points for items within 5 km
        const proximityBonusA = Math.max(0, 50 - a.distanceKm * 2);
        const proximityBonusB = Math.max(0, 50 - b.distanceKm * 2);
        scoreA += proximityBonusA;
        scoreB += proximityBonusB;
      }

      return scoreB - scoreA;
    });

    return withDistance.slice(0, limit);
  }

  /**
   * Exact Rooftop Reverse Geocoding (Zoom 18)
   */
  static async reverseGeocodeRooftop(lat, lng) {
    const latitude = parseFloat(String(lat));
    const longitude = parseFloat(String(lng));

    if (isNaN(latitude) || isNaN(longitude)) {
      throw new Error('Valid numeric latitude and longitude are required.');
    }

    // Try server reverse proxy first
    try {
      const res = await fetch(`/api/locations/reverse?lat=${latitude}&lng=${longitude}`);
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          const d = json.data;
          const classification = classifyCategory(d.address || {});
          const safeAddr = formatLocationAddress(
            d.display_name,
            d.address || `Location at ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
          );
          return {
            name: formatLocationAddress(d.buildingName, safeAddr.split(',')[0]) || 'Selected Point',
            address: safeAddr,
            lat: latitude,
            lng: longitude,
            category: classification.category,
            categoryLabel: classification.label,
            details: d.address || {},
          };
        }
      }
    } catch {
      // Fallback to direct Nominatim zoom 18
    }

    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1&extratags=1&countrycodes=in`;
    const res = await fetch(url, {
      headers: { 'Accept-Language': 'en' },
    });

    if (!res.ok) {
      throw new Error(`Reverse geocoding failed with status: ${res.status}`);
    }

    const data = await res.json();
    const addr = data.address || {};
    const classification = classifyCategory({
      ...addr,
      ...data.extratags,
    });

    const buildingName =
      addr.building ||
      addr.amenity ||
      addr.tourism ||
      addr.hospital ||
      addr.hotel ||
      addr.commercial ||
      (data.display_name ? data.display_name.split(',')[0] : 'Pinpoint Location');

    return {
      name: formatLocationAddress(buildingName) || 'Pinpoint Location',
      address: formatLocationAddress(
        data.display_name,
        addr || `Location at ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`
      ),
      lat: latitude,
      lng: longitude,
      category: classification.category,
      categoryLabel: classification.label,
      details: addr,
    };
  }
}
