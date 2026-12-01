import React, { useState, useEffect, useCallback } from 'react';
import { useApp } from '../context/AppContext';
import LocationSearch from '../components/LocationSearch';
import MapPreview from '../components/MapPreview';
import {
  fetchStates,
  fetchDistricts,
  reverseGeocode,
  detectCurrentLocation,
} from '../services/locationApi.js';
import { formatLocationAddress } from '../services/locationSearchService.js';
import { Crosshair, MapPin, Navigation, Filter, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';

export default function LocationPicker() {
  const { state, dispatch } = useApp();
  const [pickup, setPickup] = useState(() => (state.pickup?.address ? state.pickup : null));
  const [drop, setDrop] = useState(() => (state.drop?.address ? state.drop : null));
  const [step, setStep] = useState(() => (state.pickup?.address && !state.drop?.address ? 2 : 1));
  const [districtCenter, setDistrictCenter] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detectingGps, setDetectingGps] = useState(false);
  const [error, setError] = useState('');
  const [geoNotice, setGeoNotice] = useState('');

  // Hierarchical filter states
  const [showFilters, setShowFilters] = useState(false);
  const [allStates, setAllStates] = useState([]);
  const [selectedState, setSelectedState] = useState(state.user?.state || '');
  const [districtsList, setDistrictsList] = useState([]);
  const [selectedDistrict, setSelectedDistrict] = useState(state.user?.district || '');

  // Load all 36 States & UTs on mount
  useEffect(() => {
    fetchStates().then((data) => {
      setAllStates(data || []);
    });
  }, []);

  // Update districts when state changes
  useEffect(() => {
    if (selectedState) {
      fetchDistricts(selectedState).then((districts) => {
        setDistrictsList(districts || []);
      });
    } else {
      setDistrictsList([]);
    }
  }, [selectedState]);

  // Geocode user's district center or fallback on mount
  useEffect(() => {
    let cancelled = false;
    const parts = [
      state.user?.district,
      state.user?.state,
      'India',
    ].filter(Boolean);

    if (parts.length <= 1) {
      setDistrictCenter({ lat: 20.5937, lon: 78.9629 });
      setLoading(false);
      return;
    }

    const query = parts.join(', ');
    fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
        query
      )}&format=json&limit=1&countrycodes=in`,
      { headers: { 'Accept-Language': 'en' } }
    )
      .then((res) => {
        if (!res.ok) throw new Error('Geocoding request failed');
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        if (data && data.length > 0) {
          setDistrictCenter({
            lat: parseFloat(data[0].lat),
            lon: parseFloat(data[0].lon),
          });
        } else {
          setDistrictCenter({ lat: 20.5937, lon: 78.9629 });
        }
      })
      .catch(() => {
        if (!cancelled) setDistrictCenter({ lat: 20.5937, lon: 78.9629 });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [state.user?.district, state.user?.state]);

  const handlePickupSelect = useCallback((location) => {
    setPickup(location);
    setError('');
    setGeoNotice('');
  }, []);

  const handleDropSelect = useCallback((location) => {
    setDrop(location);
    setError('');
    setGeoNotice('');
  }, []);

  // GPS Current Location Detection
  const handleDetectGps = async () => {
    setDetectingGps(true);
    setError('');
    setGeoNotice('Detecting your GPS location...');
    try {
      const geo = await detectCurrentLocation();
      const locationObj = {
        address: geo.address,
        lat: geo.lat,
        lng: geo.lng,
        lon: geo.lng,
        pincode: geo.details?.postcode || null,
        district: geo.details?.state_district || geo.details?.district || null,
        state: geo.details?.state || null,
      };

      if (step === 1) {
        setPickup(locationObj);
        setGeoNotice(`GPS Detected: ${geo.address.slice(0, 60)}...`);
      } else {
        setDrop(locationObj);
        setGeoNotice(`GPS Destination: ${geo.address.slice(0, 60)}...`);
      }
    } catch (err) {
      setError(err.message || 'Unable to detect GPS position.');
      setGeoNotice('');
    } finally {
      setDetectingGps(false);
    }
  };

  // Handle map click or pin drag adjustment
  const handleMapPinAdjust = async ({ lat, lng }) => {
    setError('');
    setGeoNotice('Resolving address for pin coordinates...');
    try {
      const res = await reverseGeocode(lat, lng);
      const updatedLoc = {
        address: res.address,
        lat,
        lng,
        lon: lng,
        district: res.details?.state_district || res.details?.district,
        state: res.details?.state,
        pincode: res.details?.postcode,
      };

      if (step === 1) {
        setPickup(updatedLoc);
        setGeoNotice(`Pickup adjusted: ${res.address.slice(0, 60)}...`);
      } else {
        setDrop(updatedLoc);
        setGeoNotice(`Drop adjusted: ${res.address.slice(0, 60)}...`);
      }
    } catch (err) {
      const fallbackLoc = {
        address: `Custom Location (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
        lat,
        lng,
        lon: lng,
      };
      if (step === 1) setPickup(fallbackLoc);
      else setDrop(fallbackLoc);
      setGeoNotice(`Pin placed at ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
    }
  };

  const handleNext = () => {
    if (!pickup?.address) {
      setError('Please select a pickup location');
      return;
    }
    setError('');
    setGeoNotice('');
    setStep(2);
  };

  const handleConfirm = () => {
    if (!drop?.address) {
      setError('Please select a drop location');
      return;
    }
    const pLng = pickup.lng ?? pickup.lon;
    const dLng = drop.lng ?? drop.lon;
    if (pickup.lat === drop.lat && pLng === dLng) {
      setError('Pickup and drop locations cannot be the same');
      return;
    }
    dispatch({ type: 'SET_PICKUP', payload: pickup });
    dispatch({ type: 'SET_DROP', payload: drop });
    dispatch({ type: 'SET_PAGE', payload: 'routePreview' });
  };

  const handleBack = () => {
    if (step === 2) {
      setStep(1);
      setError('');
      setGeoNotice('');
    } else {
      dispatch({ type: 'SET_PAGE', payload: 'customerLogin' });
    }
  };

  // Map center logic
  const currentPin = step === 1 ? pickup : drop;
  const mapCenter = currentPin?.lat
    ? [currentPin.lat, currentPin.lng ?? currentPin.lon]
    : districtCenter
      ? [districtCenter.lat, districtCenter.lon ?? districtCenter.lng]
      : [20.5937, 78.9629];

  return (
    <div className="min-h-dvh bg-gradient-to-br from-slate-50 to-blue-50 flex flex-col">
      {/* Header */}
      <div className="bg-white shadow-sm border-b border-slate-200">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={handleBack}
              className="p-2 -ml-2 rounded-xl hover:bg-slate-100 active:bg-slate-200 transition-colors cursor-pointer"
              aria-label="Go back"
            >
              <svg className="w-5 h-5 text-slate-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <h1 className="text-lg font-semibold text-slate-800">
              {step === 1 ? 'Select Pickup Location' : 'Select Drop Location'}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => setShowFilters(!showFilters)}
            className={`text-xs px-2.5 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              showFilters || selectedState
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>{selectedState ? selectedState : 'Filter Region'}</span>
          </button>
        </div>
      </div>

      {/* Step Indicator */}
      <div className="max-w-2xl mx-auto w-full px-4 pt-3 pb-1">
        <div className="flex items-center gap-2">
          {/* Step 1 pill */}
          <button
            type="button"
            onClick={() => setStep(1)}
            className="flex items-center gap-2 flex-1 text-left cursor-pointer"
          >
            <div
              className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${
                step >= 1
                  ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/25'
                  : 'bg-slate-200 text-slate-500'
              }`}
            >
              1
            </div>
            <div className="min-w-0 flex-1">
              <span className="text-xs font-semibold text-slate-700 block">Pickup</span>
              <span className="text-[11px] text-slate-400 truncate block">
                {formatLocationAddress(pickup?.address).split(',')[0] || 'Choose address'}
              </span>
            </div>
          </button>

          <div className="w-6 h-0.5 bg-slate-200 flex-shrink-0" />

          {/* Step 2 pill */}
          <button
            type="button"
            disabled={!pickup}
            onClick={() => pickup && setStep(2)}
            className={`flex items-center gap-2 flex-1 text-left ${pickup ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}
          >
            <div
              className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${
                step === 2
                  ? 'bg-red-500 text-white shadow-md shadow-red-500/25'
                  : 'bg-slate-200 text-slate-500'
              }`}
            >
              2
            </div>
            <div className="min-w-0 flex-1">
              <span className="text-xs font-semibold text-slate-700 block">Drop</span>
              <span className="text-[11px] text-slate-400 truncate block">
                {formatLocationAddress(drop?.address).split(',')[0] || 'Choose address'}
              </span>
            </div>
          </button>
        </div>
      </div>

      {/* Optional State / District Hierarchical Filter Bar */}
      {showFilters && (
        <div className="max-w-2xl mx-auto w-full px-4 py-2">
          <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-sm text-xs">
            <div className="flex items-center justify-between mb-2">
              <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-blue-500" /> Filter by State & District:
              </span>
              {(selectedState || selectedDistrict) && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedState('');
                    setSelectedDistrict('');
                  }}
                  className="text-[11px] text-red-600 hover:underline cursor-pointer"
                >
                  Clear Filter
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">State / UT (36 Total)</label>
                <select
                  value={selectedState}
                  onChange={(e) => {
                    setSelectedState(e.target.value);
                    setSelectedDistrict('');
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-1.5 text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="">All States & UTs (All India)</option>
                  {allStates.map((st) => (
                    <option key={st.id || st.name} value={st.name}>
                      {st.name} {st.type === 'ut' ? '(UT)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  District {districtsList.length > 0 ? `(${districtsList.length})` : ''}
                </label>
                <select
                  value={selectedDistrict}
                  onChange={(e) => setSelectedDistrict(e.target.value)}
                  disabled={!selectedState || districtsList.length === 0}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-1.5 text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-50"
                >
                  <option value="">All Districts in {selectedState || 'State'}</option>
                  {districtsList.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search Input Box with GPS Detection Button */}
      <div className="max-w-2xl mx-auto w-full px-4 py-2">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                step === 1 ? 'bg-emerald-500 ring-2 ring-emerald-200' : 'bg-red-500 ring-2 ring-red-200'
              } flex-shrink-0`}
            />
            <span className="text-sm font-semibold text-slate-700">
              {step === 1 ? 'Pickup Location' : 'Drop Location'}
            </span>
          </div>

          {/* GPS Location Button */}
          <button
            type="button"
            onClick={handleDetectGps}
            disabled={detectingGps}
            className="flex items-center gap-1 text-xs font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
          >
            {detectingGps ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
            ) : (
              <Crosshair className="w-3.5 h-3.5 text-blue-600" />
            )}
            <span>{detectingGps ? 'Detecting...' : 'Use Current GPS'}</span>
          </button>
        </div>

        {step === 1 ? (
          <div>
            <LocationSearch
              onSelect={handlePickupSelect}
              selectedState={selectedState}
              selectedDistrict={selectedDistrict}
              placeholder="Search pickup city, town, locality, or 6-digit PIN code..."
              value={pickup}
            />
            {pickup && (
              <div className="mt-2 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 flex-shrink-0" />
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-emerald-900 block truncate">
                      {formatLocationAddress(pickup.name, formatLocationAddress(pickup.address).split(',')[0]) || 'Pickup'}
                    </span>
                    <span className="text-[11px] text-emerald-700 block truncate">
                      {formatLocationAddress(pickup.address, pickup.display_name || pickup.name)}
                    </span>
                    {pickup.lat && (
                      <span className="text-[10px] font-mono text-emerald-600 block mt-0.5">
                        Coordinates: {pickup.lat.toFixed(5)}, {(pickup.lng ?? pickup.lon).toFixed(5)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div>
            {/* Show chosen pickup as summary pill */}
            <div className="mb-2 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-1.5 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                <span className="text-xs text-emerald-800 truncate">
                  Pickup: <strong>{formatLocationAddress(pickup?.address).split(',')[0] || 'Set'}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="text-xs text-emerald-700 hover:text-emerald-900 font-semibold underline flex-shrink-0 ml-2 cursor-pointer"
              >
                Change
              </button>
            </div>

            {/* Drop location search */}
            <LocationSearch
              onSelect={handleDropSelect}
              selectedState={selectedState}
              selectedDistrict={selectedDistrict}
              placeholder="Search drop destination, locality, or 6-digit PIN code..."
              value={drop}
            />
            {drop && (
              <div className="mt-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <MapPin className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-red-900 block truncate">
                      {formatLocationAddress(drop.name, formatLocationAddress(drop.address).split(',')[0]) || 'Drop'}
                    </span>
                    <span className="text-[11px] text-red-700 block truncate">
                      {formatLocationAddress(drop.address, drop.display_name || drop.name)}
                    </span>
                    {drop.lat && (
                      <span className="text-[10px] font-mono text-red-600 block mt-0.5">
                        Coordinates: {drop.lat.toFixed(5)}, {(drop.lng ?? drop.lon).toFixed(5)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Notifications or Errors */}
      {geoNotice && (
        <div className="max-w-2xl mx-auto w-full px-4 pt-1">
          <div className="bg-blue-50 border border-blue-200 rounded-xl px-3 py-1.5 flex items-center gap-2 text-xs text-blue-700 font-medium">
            <Navigation className="w-3.5 h-3.5 text-blue-500 flex-shrink-0 animate-pulse" />
            <span className="truncate">{geoNotice}</span>
          </div>
        </div>
      )}

      {error && (
        <div className="max-w-2xl mx-auto w-full px-4 pt-1">
          <div className="bg-red-50 border border-red-200 rounded-xl px-3 py-1.5 flex items-center gap-2 text-xs text-red-700 font-medium">
            <AlertCircle className="w-3.5 h-3.5 text-red-500 flex-shrink-0" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {/* Map Section */}
      <div className="flex-1 max-w-2xl mx-auto w-full px-4 py-2 flex flex-col">
        <div className="rounded-2xl overflow-hidden shadow-md border border-slate-200 flex-1 min-h-[300px] relative">
          {loading ? (
            <div className="h-full flex items-center justify-center bg-slate-100">
              <div className="flex flex-col items-center gap-3">
                <div className="w-8 h-8 border-3 border-emerald-200 border-t-emerald-500 rounded-full animate-spin" />
                <span className="text-xs text-slate-500 font-medium">Loading Interactive Map...</span>
              </div>
            </div>
          ) : (
            <MapPreview
              center={mapCenter}
              pickup={pickup}
              drop={drop}
              showRoute={Boolean(pickup && drop)}
              zoom={currentPin ? 13 : 9}
              height="100%"
              interactiveSelection={true}
              activeMode={step === 1 ? 'pickup' : 'drop'}
              onPinChange={handleMapPinAdjust}
              onMapClick={handleMapPinAdjust}
            />
          )}
        </div>
      </div>

      {/* Bottom Action Bar */}
      <div className="bg-white border-t border-slate-200 shadow-[0_-4px_20px_rgba(0,0,0,0.05)]">
        <div className="max-w-2xl mx-auto px-4 py-3">
          {step === 1 ? (
            <button
              onClick={handleNext}
              disabled={!pickup}
              className={`w-full py-3.5 rounded-xl font-bold text-sm transition-all ${
                pickup
                  ? 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-lg shadow-emerald-500/25 active:scale-[0.99] cursor-pointer'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              Continue to Drop Location ➔
            </button>
          ) : (
            <button
              onClick={handleConfirm}
              disabled={!drop}
              className={`w-full py-3.5 rounded-xl font-bold text-sm transition-all ${
                drop
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-lg shadow-blue-500/25 active:scale-[0.99] cursor-pointer'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              Confirm Locations & View Route ➔
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
