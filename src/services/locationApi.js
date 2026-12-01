/**
 * Location API Client for India Geographic Registry
 * Provides unified queries for States, Districts, Places, PIN codes,
 * GPS Detection, and Reverse Geocoding with automatic client-side fallback.
 */

import { STATES_AND_UTS, DISTRICTS_BY_STATE, SEED_PLACES } from '../data/indiaGeographicData.js';

const API_BASE = '/api/locations';

export async function fetchStates() {
  try {
    const res = await fetch(`${API_BASE}/states`);
    if (res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        return json.data;
      }
    }
  } catch (err) {
    console.warn('Backend states API unavailable, falling back to local dataset:', err.message);
  }
  return STATES_AND_UTS;
}

export async function fetchDistricts(stateName) {
  if (!stateName) return [];
  try {
    const res = await fetch(`${API_BASE}/districts?state=${encodeURIComponent(stateName)}`);
    if (res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        return json.data.map(d => d.name || d);
      }
    }
  } catch (err) {
    console.warn('Backend districts API unavailable, falling back to local dataset:', err.message);
  }
  return DISTRICTS_BY_STATE[stateName] || [];
}

export async function searchLocations(query, stateName = null, districtName = null) {
  if (!query || query.trim().length === 0) return [];

  const cleanQuery = query.trim();

  try {
    let url = `${API_BASE}/search?q=${encodeURIComponent(cleanQuery)}`;
    if (stateName) url += `&state=${encodeURIComponent(stateName)}`;
    if (districtName) url += `&district=${encodeURIComponent(districtName)}`;

    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        return json.data.map(item => ({
          ...item,
          address: item.full_address || [
            item.name,
            item.district_name && item.district_name !== item.name ? item.district_name : null,
            item.state_name,
            item.pincode ? `PIN: ${item.pincode}` : null,
            'India'
          ].filter(Boolean).join(', ')
        }));
      }
    }
  } catch (err) {
    console.warn('Backend search API failed, falling back to client-side search:', err.message);
  }

  // Fallback: Client-side match across SEED_PLACES, DISTRICTS_BY_STATE, and STATES_AND_UTS
  const qLower = cleanQuery.toLowerCase();
  const fallbackResults = [];

  // Match seed places
  for (const p of SEED_PLACES) {
    if (
      p.name.toLowerCase().includes(qLower) ||
      (p.pincode && p.pincode.startsWith(cleanQuery)) ||
      p.district.toLowerCase().includes(qLower)
    ) {
      fallbackResults.push({
        name: p.name,
        district_name: p.district,
        state_name: p.state,
        pincode: p.pincode,
        type: p.type,
        lat: p.lat,
        lng: p.lng,
        address: `${p.name}, ${p.district}, ${p.state} - ${p.pincode || ''}, India`
      });
    }
  }

  // Match districts
  for (const [st, dists] of Object.entries(DISTRICTS_BY_STATE)) {
    for (const d of dists) {
      if (d.toLowerCase().includes(qLower)) {
        const stateMeta = STATES_AND_UTS.find(s => s.name === st);
        fallbackResults.push({
          name: `${d} (District)`,
          district_name: d,
          state_name: st,
          type: 'district',
          lat: stateMeta?.lat || 20.5937,
          lng: stateMeta?.lng || 78.9629,
          address: `${d}, ${st}, India`
        });
      }
    }
  }

  return fallbackResults.slice(0, 15);
}

export async function lookupPincode(pincode) {
  if (!pincode || !/^\d{6}$/.test(pincode.trim())) {
    throw new Error('Please enter a valid 6-digit Indian PIN code.');
  }

  const cleanPin = pincode.trim();
  try {
    const res = await fetch(`${API_BASE}/pincode/${cleanPin}`);
    if (res.ok) {
      const json = await res.json();
      if (json.success) return json;
    }
  } catch (err) {
    console.warn('Backend PIN code lookup failed, attempting direct India Post API:', err.message);
  }

  // Direct public fallback
  const res = await fetch(`https://api.postalpincode.in/pincode/${cleanPin}`);
  const data = await res.json();
  if (Array.isArray(data) && data[0]?.Status === 'Success') {
    const offices = data[0].PostOffice || [];
    return {
      success: true,
      pincode: cleanPin,
      state: offices[0]?.State || '',
      district: offices[0]?.District || '',
      offices: offices.map(o => ({
        office_name: o.Name,
        district: o.District,
        state: o.State,
        taluk: o.Taluk,
        delivery_status: o.DeliveryStatus
      }))
    };
  }

  throw new Error(`No locations found for PIN code ${cleanPin}.`);
}

export async function reverseGeocode(lat, lng) {
  const latitude = parseFloat(lat);
  const longitude = parseFloat(lng);

  if (isNaN(latitude) || isNaN(longitude)) {
    throw new Error('Invalid coordinates provided.');
  }

  try {
    const res = await fetch(`${API_BASE}/reverse?lat=${latitude}&lng=${longitude}`);
    if (res.ok) {
      const json = await res.json();
      if (json.success) {
        return {
          address: json.address.display_name,
          details: json.address,
          lat: latitude,
          lng: longitude
        };
      }
    }
  } catch (err) {
    console.warn('Backend reverse geocode failed, falling back to direct Nominatim:', err.message);
  }

  // Direct Nominatim fallback
  const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1&countrycodes=in`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'GoodsTransportLogisticsApp/1.0' }
  });
  if (!res.ok) throw new Error('Could not resolve address for given coordinates.');
  const data = await res.json();

  return {
    address: data.display_name || `Location at ${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
    details: data.address || {},
    lat: latitude,
    lng: longitude
  };
}

export async function detectCurrentLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocation is not supported by your browser.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        try {
          const geo = await reverseGeocode(lat, lng);
          resolve(geo);
        } catch {
          resolve({
            address: `Current Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
            lat,
            lng
          });
        }
      },
      (error) => {
        let msg = 'Unable to retrieve your location.';
        if (error.code === error.PERMISSION_DENIED) {
          msg = 'Location permission was denied. Please allow location access or select manually.';
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          msg = 'Location information is currently unavailable.';
        } else if (error.code === error.TIMEOUT) {
          msg = 'Location request timed out. Please try again.';
        }
        reject(new Error(msg));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  });
}
