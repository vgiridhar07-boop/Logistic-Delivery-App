import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  CircleMarker,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ShieldCheck,
  Clock,
  Navigation,
  MapPin,
  AlertTriangle,
  RotateCw,
  Compass,
  ChevronDown,
  ChevronUp,
  Layers,
  Sparkles,
  Radio,
  Phone,
  CheckCircle2,
  Truck,
  X,
  ArrowUpDown,
  Scale,
} from 'lucide-react';
import LocationSearchInput from '../components/LocationSearchInput.jsx';
import VehicleSelector from '../components/VehicleSelector.jsx';
import { calculateDeliveryQuote } from '../services/pricingService.js';
import { useLiveGeolocation } from '../hooks/useLiveGeolocation.js';
import { useLiveClock } from '../hooks/useLiveClock.js';
import { RoutingService } from '../services/routingService.js';
import { LocationSearchService, formatLocationAddress } from '../services/locationSearchService.js';
import { ApiClient } from '../services/apiClient.js';
import { dispatchRealtime } from '../services/dispatchRealtimeService.js';
import { CANONICAL_VEHICLE_TIERS } from '../data/canonicalVehicles.js';
import { useApp } from '../context/AppContext.jsx';
import '../portal.css';

// Fix Leaflet asset URLs for Vite
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

function createCustomPin(color, label) {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="30" height="44">
      <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24C24 5.4 18.6 0 12 0z" fill="${color}" stroke="#fff" stroke-width="2"/>
      <circle cx="12" cy="12" r="5" fill="#fff"/>
      <text x="12" y="15" font-size="8" font-weight="bold" fill="${color}" text-anchor="middle">${label}</text>
    </svg>
  `;
  return L.divIcon({
    html: svg,
    className: 'custom-pin-icon',
    iconSize: [30, 44],
    iconAnchor: [15, 44],
    popupAnchor: [0, -44],
  });
}

function createVehiclePin(vehicleTier) {
  const isBike = vehicleTier === 'tier_1_bike';
  const color = isBike ? '#2563eb' : '#059669';
  const svg = `
    <div style="background-color: ${color}; width: 34px; height: 34px; border-radius: 50%; border: 2.5px solid #ffffff; box-shadow: 0 4px 10px rgba(0,0,0,0.3); display: flex; align-items: center; justify-content: center; color: white;">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/>
        <path d="M12 17.5V14l-3-3 4-3 2 3h2"/>
      </svg>
    </div>
  `;
  return L.divIcon({
    html: svg,
    className: 'vehicle-pin-icon',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -17],
  });
}

const pickupPin = createCustomPin('#10B981', 'P');
const dropPin = createCustomPin('#EF4444', 'D');

/**
 * Map controller ensuring reactive camera repositioning and route fitBounds
 */
function MapCameraAndRouteController({ pickup, drop, routeCoords, userCoords }) {
  const map = useMap();
  const hasCenteredInitial = useRef(false);

  useEffect(() => {
    const container = map.getContainer();
    if (!container) return;
    if (container.isConnected) map.invalidateSize();
    const observer = new ResizeObserver(() => {
      if (container.isConnected) map.invalidateSize();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  // Center on user's real GPS on first fix
  useEffect(() => {
    if (Number.isFinite(Number(userCoords?.lat)) && Number.isFinite(Number(userCoords?.lng)) && !hasCenteredInitial.current) {
      map.setView([Number(userCoords.lat), Number(userCoords.lng)], 16);
      hasCenteredInitial.current = true;
    }
  }, [map, userCoords]);

  // Fit bounds when route or points change
  useEffect(() => {
    const validRouteCoords = (routeCoords || []).filter(
      (pt) => Array.isArray(pt) && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))
    );
    if (validRouteCoords.length > 1) {
      const bounds = L.latLngBounds(validRouteCoords);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [60, 60], maxZoom: 16 });
      }
      return;
    }

    const points = [];
    if (Number.isFinite(Number(pickup?.lat)) && Number.isFinite(Number(pickup?.lng))) {
      points.push([Number(pickup.lat), Number(pickup.lng)]);
    }
    if (Number.isFinite(Number(drop?.lat)) && Number.isFinite(Number(drop?.lng))) {
      points.push([Number(drop.lat), Number(drop.lng)]);
    }

    if (points.length > 1) {
      const bounds = L.latLngBounds(points);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [80, 80], maxZoom: 16 });
      }
    } else if (points.length === 1) {
      // High-precision rooftop zoom level
      map.setView(points[0], 17);
    }
  }, [map, pickup, drop, routeCoords]);

  return null;
}

function MapEventsHandler({ onMapClick, onMapMove }) {
  useMapEvents({
    click(e) {
      if (onMapClick) onMapClick(e.latlng);
    },
    moveend(e) {
      if (onMapMove) {
        const c = e.target.getCenter();
        onMapMove({ lat: c.lat, lng: c.lng });
      }
    },
  });
  return null;
}

export default function CustomerPortal() {
  const { state, dispatch } = useApp();

  // Phase 4: Drift-free real-time clock
  const { formattedTime, formattedDate, timeZone, computeLiveEta } = useLiveClock();

  // Phase 3: High-accuracy hardware geolocation
  const {
    coords: userCoords,
    addressDetails: userAddress,
    status: geoStatus,
    errorMessage: geoError,
    isReady: isGeoReady,
    isAcquiring: isGeoAcquiring,
    isDenied: isGeoDenied,
    retry: retryGeo,
  } = useLiveGeolocation();

  const loadBookingDraft = () => {
    try {
      const raw = sessionStorage.getItem('vgiri_booking_draft_v1');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const initialDraft = loadBookingDraft();

  const [pickup, setPickup] = useState(initialDraft.pickup || null);
  const [manualPickupDismissed, setManualPickupDismissed] = useState(Boolean(initialDraft.pickup));
  const [drop, setDrop] = useState(initialDraft.drop || null);
  const [selectedTierId, setSelectedTierId] = useState(initialDraft.selectedTierId || 'tier_1_bike');
  const [cargoWeightKg, setCargoWeightKg] = useState(initialDraft.cargoWeightKg || null);
  const [weightInputStr, setWeightInputStr] = useState(initialDraft.weightInputStr || '');
  const [quote, setQuote] = useState(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        'vgiri_booking_draft_v1',
        JSON.stringify({ pickup, drop, selectedTierId, cargoWeightKg, weightInputStr })
      );
    } catch {
      // Non-fatal if storage unavailable
    }
  }, [pickup, drop, selectedTierId, cargoWeightKg, weightInputStr]);

  // Phase 5: Road-network routing state
  const [routeData, setRouteData] = useState(null);
  const [isRouting, setIsRouting] = useState(false);
  const [routingError, setRoutingError] = useState('');
  const [showManeuvers, setShowManeuvers] = useState(false);

  // Real nearby online vehicles state
  const [nearbyVehicles, setNearbyVehicles] = useState([]);
  const [isLoadingVehicles, setIsLoadingVehicles] = useState(false);
  const [nearbySearchDone, setNearbySearchDone] = useState(false);

  // Booking & Real-Time Broadcast state
  const [isBooking, setIsBooking] = useState(false);
  const [activeBroadcastOrder, setActiveBroadcastOrder] = useState(null);
  const [dispatchTimedOut, setDispatchTimedOut] = useState(false);
  const [confirmedRide, setConfirmedRide] = useState(null);
  const [isCancellingBroadcast, setIsCancellingBroadcast] = useState(false);
  const [mapCenterCoords, setMapCenterCoords] = useState(null);
  const [paymentMethod, setPaymentMethod] = useState('upi'); // Paid post-completion ONLY

  const handleSwapLocations = (e) => {
    e?.preventDefault();
    const prevPickup = pickup;
    const prevDrop = drop;
    setPickup(prevDrop);
    setDrop(prevPickup);
    dispatch({ type: 'SET_PICKUP', payload: prevDrop });
    dispatch({ type: 'SET_DROP', payload: prevPickup });
  };

  const handleUseCurrentLocation = async (e) => {
    e?.preventDefault();
    if (userCoords) {
      const loc = {
        name: formatLocationAddress(userAddress?.locality) || 'My Current Location',
        address:
          formatLocationAddress(userAddress?.displayName, userAddress) ||
          `${userCoords.lat.toFixed(5)}, ${userCoords.lng.toFixed(5)}`,
        lat: userCoords.lat,
        lng: userCoords.lng,
      };
      setPickup(loc);
      dispatch({ type: 'SET_PICKUP', payload: loc });
      return;
    }
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          try {
            const rooftop = await LocationSearchService.reverseGeocodeRooftop(lat, lng);
            const loc = {
              name: rooftop.name || 'Current Location',
              address: rooftop.address,
              lat,
              lng,
            };
            setPickup(loc);
            dispatch({ type: 'SET_PICKUP', payload: loc });
          } catch {
            const loc = {
              name: 'Current Location',
              address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
              lat,
              lng,
            };
            setPickup(loc);
            dispatch({ type: 'SET_PICKUP', payload: loc });
          }
        },
        (err) => {
          alert(`GPS Location Error: ${err.message}`);
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    }
  };

  // Exact Rooftop Pin Dragging Fine-Tuning
  const handlePinDragEnd = async (e, type) => {
    const latlng = e.target.getLatLng();
    try {
      const rooftopData = await LocationSearchService.reverseGeocodeRooftop(latlng.lat, latlng.lng);
      const updated = {
        name: rooftopData.name,
        address: rooftopData.address,
        lat: latlng.lat,
        lng: latlng.lng,
        category: rooftopData.category,
        categoryLabel: rooftopData.categoryLabel,
      };
      if (type === 'pickup') {
        setPickup(updated);
        dispatch({ type: 'SET_PICKUP', payload: updated });
      } else {
        setDrop(updated);
        dispatch({ type: 'SET_DROP', payload: updated });
      }
    } catch {
      const fallback = {
        name: 'Selected Pinpoint',
        address: `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`,
        lat: latlng.lat,
        lng: latlng.lng,
      };
      if (type === 'pickup') {
        setPickup(fallback);
      } else {
        setDrop(fallback);
      }
    }
  };

  // Click on Map directly pinpoints rooftop drop-off destination
  const handleMapClick = async (latlng) => {
    try {
      const rooftopData = await LocationSearchService.reverseGeocodeRooftop(latlng.lat, latlng.lng);
      const newDrop = {
        name: rooftopData.name,
        address: rooftopData.address,
        lat: latlng.lat,
        lng: latlng.lng,
        category: rooftopData.category,
        categoryLabel: rooftopData.categoryLabel,
      };
      setDrop(newDrop);
      dispatch({ type: 'SET_DROP', payload: newDrop });
    } catch {
      const fallback = {
        name: 'Selected Destination',
        address: `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`,
        lat: latlng.lat,
        lng: latlng.lng,
      };
      setDrop(fallback);
      dispatch({ type: 'SET_DROP', payload: fallback });
    }
  };

  // Auto-populate pickup with user's real hardware location when ready
  useEffect(() => {
    if (isGeoReady && userCoords && !pickup) {
      const initialPickup = {
        name: formatLocationAddress(userAddress?.locality) || 'My Current Location',
        address:
          formatLocationAddress(userAddress?.displayName, userAddress) ||
          `${userCoords.lat.toFixed(5)}, ${userCoords.lng.toFixed(5)}`,
        lat: userCoords.lat,
        lng: userCoords.lng,
      };
      setPickup(initialPickup);
      dispatch({ type: 'SET_PICKUP', payload: initialPickup });
    }
  }, [isGeoReady, userCoords, userAddress, pickup, dispatch]);

  // Fetch real online drivers nearby within radius (Phase 1 Mandate 2)
  const fetchNearbyDrivers = useCallback(async (lat, lng, tier) => {
    if (!lat || !lng) return;
    setIsLoadingVehicles(true);
    try {
      const tierParam = tier ? `&tier=${tier}` : '';
      const res = await ApiClient.get(`/api/dispatch/vehicles/nearby?lat=${lat}&lng=${lng}&radiusKm=25${tierParam}`);
      if (res.success && Array.isArray(res.data)) {
        setNearbyVehicles(res.data);
      } else {
        setNearbyVehicles([]);
      }
      setNearbySearchDone(true);
    } catch {
      setNearbyVehicles([]);
      setNearbySearchDone(true);
    } finally {
      setIsLoadingVehicles(false);
    }
  }, []);

  useEffect(() => {
    if (pickup?.lat && pickup?.lng) {
      fetchNearbyDrivers(pickup.lat, pickup.lng, selectedTierId);
    }
  }, [pickup?.lat, pickup?.lng, selectedTierId, fetchNearbyDrivers]);

  // Phase 5: Road-network shortest path computation
  useEffect(() => {
    if (!pickup?.lat || !pickup?.lng || !drop?.lat || !drop?.lng) {
      setRouteData(null);
      setRoutingError('');
      return;
    }

    let isMounted = true;
    setIsRouting(true);
    setRoutingError('');

    RoutingService.computeDrivingRoute(
      { lat: Number(pickup.lat), lng: Number(pickup.lng) },
      { lat: Number(drop.lat), lng: Number(drop.lng) }
    )
      .then((data) => {
        if (!isMounted) return;
        setRouteData(data);
        dispatch({ type: 'SET_DISTANCE', payload: data.distanceKm });
      })
      .catch((err) => {
        if (!isMounted) return;
        setRoutingError(err.message || 'Unable to compute turn-by-turn road route');
        setRouteData(null);
      })
      .finally(() => {
        if (isMounted) setIsRouting(false);
      });

    return () => {
      isMounted = false;
    };
  }, [pickup, drop, dispatch]);

  // Dynamic ETA from drift-free clock + route duration
  const liveEta = routeData?.durationSeconds ? computeLiveEta(routeData.durationSeconds) : null;

  // Phase 5b: Real-time deterministic pricing calculation & instant invalidation
  useEffect(() => {
    if (!routeData?.distanceKm || !cargoWeightKg || cargoWeightKg <= 0) {
      setQuote(null);
      return;
    }

    const calculatedQuote = calculateDeliveryQuote({
      distanceKm: routeData.distanceKm,
      weightKg: cargoWeightKg,
      vehicleOrTier: selectedTierId,
    });

    setQuote(calculatedQuote);
    if (calculatedQuote) {
      dispatch({ type: 'SET_PRICE', payload: calculatedQuote.totalPrice });
    }
  }, [routeData?.distanceKm, cargoWeightKg, selectedTierId, dispatch]);

  // Real-Time Ride Acceptance Listener, Timeout Guard & Fast Polling
  useEffect(() => {
    if (!activeBroadcastOrder?.id) {
      setDispatchTimedOut(false);
      return;
    }

    const currentOrderId = activeBroadcastOrder.id;
    setDispatchTimedOut(false);

    const timeoutTimer = setTimeout(() => {
      setDispatchTimedOut(true);
    }, 60000);

    const hydrateConfirmedRide = (orderRecord) => {
      if (!orderRecord?.driver_id || !orderRecord?.driverDetails) return;
      const d = orderRecord.driverDetails;
      setDispatchTimedOut(false);
      setConfirmedRide({
        ...orderRecord,
        driverDetails: d,
      });
      setActiveBroadcastOrder(null);

      dispatch({
        type: 'SET_DRIVER',
        payload: {
          id: orderRecord.driver_id,
          name: d.name,
          phone: d.phone,
          vehicleNumber: d.registrationNo || '',
          vehicleType: d.vehicleType || orderRecord.vehicle_type,
          rating: 5.0,
        },
      });
      dispatch({
        type: 'SET_ACTIVE_ORDER',
        payload: orderRecord,
      });
    };

    // 1. Cross-tab real-time channel subscription
    const unsubscribe = dispatchRealtime.subscribe(async (event) => {
      if (event?.type === 'ORDER_ACCEPTED' && event.orderId === currentOrderId) {
        if (event.orderData?.driverDetails && event.orderData?.driver_id) {
          hydrateConfirmedRide(event.orderData);
        } else {
          try {
            const fresh = await ApiClient.get(`/api/orders/${currentOrderId}`);
            if (fresh?.success && fresh.data?.driverDetails) {
              hydrateConfirmedRide(fresh.data);
            }
          } catch {
            // Poll will hydrate cleanly
          }
        }
      }
    });

    // 2. High-frequency polling (2.5 seconds)
    const pollInterval = setInterval(async () => {
      try {
        const res = await ApiClient.get(`/api/orders/${currentOrderId}`);
        if (
          res.success &&
          res.data &&
          res.data.status !== 'pending' &&
          res.data.driver_id &&
          res.data.driverDetails
        ) {
          hydrateConfirmedRide(res.data);
        }
      } catch {
        // Polling fallback
      }
    }, 2500);

    return () => {
      clearTimeout(timeoutTimer);
      unsubscribe();
      clearInterval(pollInterval);
    };
  }, [activeBroadcastOrder, selectedTierId, dispatch]);

  // Real database booking placement — dispatches ONLY to real online drivers, ZERO pre-ride payment!
  const handleConfirmBooking = async (overrideMethod) => {
    if (!pickup?.lat || !drop?.lat || !routeData || !cargoWeightKg || !quote) {
      alert('Please select pickup and drop locations and specify shipment weight before booking.');
      return;
    }
    if (nearbyVehicles.length === 0) {
      alert('No online drivers available in or near this area right now. Please refresh or try again shortly.');
      return;
    }
    setIsBooking(true);

    const chosenMethod =
      typeof overrideMethod === 'string' && overrideMethod.trim()
        ? overrideMethod
        : paymentMethod;

    try {
      const orderPayload = {
        pickup_address: formatLocationAddress(pickup.formattedAddress ?? pickup.address, pickup.name),
        pickup_lat: Number(pickup.lat),
        pickup_lng: Number(pickup.lng),
        drop_address: formatLocationAddress(drop.formattedAddress ?? drop.address, drop.name),
        drop_lat: Number(drop.lat),
        drop_lng: Number(drop.lng),
        weight_kg: cargoWeightKg,
        vehicle_type: selectedTierId,
        total_price: quote.totalPrice,
        distance_km: routeData.distanceKm,
      };

      const res = await ApiClient.post('/api/orders', orderPayload);
      if (res.success && res.data) {
        try {
          sessionStorage.removeItem('vgiri_booking_draft_v1');
        } catch {
          // Ignore storage restrictions
        }
        const dispatchedOrder = { ...res.data, preferredPaymentMethod: chosenMethod };
        setActiveBroadcastOrder(dispatchedOrder);
        dispatch({ type: 'SET_ORDER_STATUS', payload: 'DISPATCHED_PENDING_ACCEPTANCE' });
        dispatch({ type: 'SET_ACTIVE_ORDER', payload: dispatchedOrder });
        dispatchRealtime.broadcastNewOrder(dispatchedOrder);
      }
    } catch (err) {
      alert(`Booking Failed: ${err.message}`);
    } finally {
      setIsBooking(false);
    }
  };

  const handleCancelBroadcast = async () => {
    if (!activeBroadcastOrder?.id || isCancellingBroadcast) return;
    setIsCancellingBroadcast(true);
    try {
      await dispatchRealtime.cancelOrder(activeBroadcastOrder.id);
      setActiveBroadcastOrder(null);
    } catch (err) {
      alert(`Could not cancel request: ${err.message}`);
    } finally {
      setIsCancellingBroadcast(false);
    }
  };

  const hasValidUserCoords =
    Number.isFinite(Number(userCoords?.lat)) && Number.isFinite(Number(userCoords?.lng));
  const initialMapCenter = hasValidUserCoords
    ? [Number(userCoords.lat), Number(userCoords.lng)]
    : Number.isFinite(Number(pickup?.lat)) && Number.isFinite(Number(pickup?.lng))
      ? [Number(pickup.lat), Number(pickup.lng)]
      : [12.9716, 77.5946];
  const validRoutePolyline = Array.isArray(routeData?.coordinates)
    ? routeData.coordinates.filter(
        (pt) => Array.isArray(pt) && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))
      )
    : [];

  return (
    <div className="customer-portal-layout relative w-full h-full overflow-hidden select-none">
      {/* 1. High-Precision Hardware GPS Acquisition Overlay */}
      {isGeoAcquiring && !pickup && !manualPickupDismissed && (
        <div className="absolute inset-0 z-50 bg-[#0F172A]/85 flex flex-col items-center justify-center p-6 text-white text-center">
          <div className="w-16 h-16 rounded-[20px] bg-[#FF7A00] text-[#0F172A] flex items-center justify-center mb-5 border-2 border-white">
            <Navigation className="w-7 h-7 animate-pulse" />
          </div>
          <h2 className="text-xl font-bold tracking-tight text-white">Acquiring Live GPS Location</h2>
          <p className="text-xs text-slate-300 mt-1.5 max-w-sm leading-relaxed">
            Querying device coordinates to position your exact pickup pin.
          </p>
          <div className="mt-4 px-3 py-1 rounded-full bg-[#1E293B] text-[11px] font-semibold text-[#FFF4E5] border border-slate-700">
            High Accuracy GPS Active
          </div>
          <button
            type="button"
            onClick={() => setManualPickupDismissed(true)}
            className="mt-4 px-4 py-2.5 rounded-[14px] bg-white text-xs font-semibold text-[#0F172A] border border-[#E2E8F0] hover:bg-[#FFF4E5] cursor-pointer"
          >
            Enter Pickup Manually
          </button>
        </div>
      )}

      {/* 2. Geolocation Permission Denied / Error Modal */}
      {isGeoDenied && !pickup && !manualPickupDismissed && (
        <div className="absolute inset-0 z-50 bg-[#0F172A]/90 flex flex-col items-center justify-center p-6 text-white text-center">
          <div className="w-16 h-16 rounded-[20px] bg-[#FFF4E5] text-[#FF7A00] border border-[#0F172A] flex items-center justify-center mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-white">Location Access Required</h2>
          <p className="text-xs text-slate-300 mt-2 max-w-sm leading-relaxed">
            {geoError}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={retryGeo}
              className="px-5 py-2.5 rounded-[14px] bg-[#FF7A00] hover:brightness-95 text-xs font-semibold text-[#0F172A] transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <RotateCw className="w-4 h-4" />
              <span>Retry GPS Acquisition</span>
            </button>
            <button
              type="button"
              onClick={() => setManualPickupDismissed(true)}
              className="px-4 py-2.5 rounded-[14px] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] border border-[#E2E8F0] cursor-pointer"
            >
              Manual Search Instead
            </button>
          </div>
        </div>
      )}

      {/* 3. Live Synchronized Clock, Fleet Status & GPS Recenter Utility Row */}
      <div className="absolute top-2.5 left-3 right-3 sm:left-auto sm:right-4 z-20 flex items-center justify-between sm:justify-end gap-2 text-xs">
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-white border border-[#E2E8F0] shadow-[0_2px_8px_rgba(15,23,42,0.06)] text-[#0F172A] font-semibold tabular-nums">
          <Clock className="w-3.5 h-3.5 text-[#FF7A00]" />
          <span className="text-xs font-semibold">{formattedTime}</span>
          <span className="text-[11px] text-[#475569] hidden sm:inline">({timeZone})</span>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white border border-[#E2E8F0] shadow-[0_2px_8px_rgba(15,23,42,0.06)] text-xs font-semibold text-[#0F172A] tabular-nums">
          <span className={`w-2 h-2 rounded-full ${nearbyVehicles.length > 0 ? 'bg-[#10B981]' : 'bg-[#475569]'}`} />
          <span>
            {isLoadingVehicles
              ? 'Scanning fleet...'
              : nearbyVehicles.length > 0
              ? `${nearbyVehicles.length} driver${nearbyVehicles.length > 1 ? 's' : ''} online`
              : '0 active drivers nearby'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleUseCurrentLocation}
          disabled={isGeoAcquiring}
          aria-label="Recenter map to current GPS location"
          title="Recenter map to current GPS"
          className="inline-flex items-center justify-center w-9 h-9 bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] rounded-[12px] shadow-[0_2px_8px_rgba(15,23,42,0.06)] hover:border-[#0F172A] transition-colors cursor-pointer shrink-0"
        >
          <Navigation className="w-4 h-4" />
        </button>
      </div>

      {/* 4. Full-Screen Map Canvas (z-index: 1) */}
      <div className="map-canvas-wrapper absolute inset-0 w-full h-full">
        <MapContainer
          center={initialMapCenter}
          zoom={hasValidUserCoords ? 16 : 12}
          zoomControl={false}
          className="map-container w-full h-full"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          <MapCameraAndRouteController
            pickup={pickup}
            drop={drop}
            routeCoords={validRoutePolyline}
            userCoords={userCoords}
          />

          <MapEventsHandler onMapClick={handleMapClick} onMapMove={setMapCenterCoords} />

          {/* Customer Live Hardware GPS Marker */}
          {hasValidUserCoords && (
            <CircleMarker
              center={[Number(userCoords.lat), Number(userCoords.lng)]}
              radius={10}
              pathOptions={{
                color: '#ffffff',
                fillColor: '#FF7A00',
                fillOpacity: 1,
                weight: 3,
              }}
            >
              <Popup>
                <div className="p-1 text-center font-sans text-xs">
                  <span className="font-bold text-[#0F172A] block">Your Live Location</span>
                  <span className="text-[10px] text-[#475569] block tabular-nums">
                    Accuracy: ±{Math.round(userCoords.accuracy || 10)}m
                  </span>
                </div>
              </Popup>
            </CircleMarker>
          )}

          {/* Pickup Marker */}
          {Number.isFinite(Number(pickup?.lat)) && Number.isFinite(Number(pickup?.lng)) && (
            <Marker
              position={[Number(pickup.lat), Number(pickup.lng)]}
              icon={pickupPin}
              draggable={true}
              eventHandlers={{
                dragend: (e) => handlePinDragEnd(e, 'pickup'),
              }}
            >
              <Popup>
                <div className="p-1 text-xs">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-[#10B981] block">Pickup Location</span>
                    {pickup.categoryLabel && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#F8FAFC] text-[#0F172A] font-semibold border border-[#E2E8F0]">
                        {pickup.categoryLabel}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#475569] block mt-0.5">
                    {formatLocationAddress(pickup.address, pickup.displayName || pickup.name)}
                  </span>
                  <span className="text-[10px] font-mono text-[#475569] block mt-0.5 tabular-nums">
                    {Number(pickup.lat).toFixed(5)}, {Number(pickup.lng).toFixed(5)}
                  </span>
                  <span className="text-[10px] text-[#10B981] font-semibold block mt-1">
                    Drag pin to fine-tune entrance
                  </span>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Drop Marker */}
          {Number.isFinite(Number(drop?.lat)) && Number.isFinite(Number(drop?.lng)) && (
            <Marker
              position={[Number(drop.lat), Number(drop.lng)]}
              icon={dropPin}
              draggable={true}
              eventHandlers={{
                dragend: (e) => handlePinDragEnd(e, 'drop'),
              }}
            >
              <Popup>
                <div className="p-1 text-xs">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-[#EF4444] block">Drop-Off Destination</span>
                    {drop.categoryLabel && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#F8FAFC] text-[#0F172A] font-semibold border border-[#E2E8F0]">
                        {drop.categoryLabel}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[#475569] block mt-0.5">
                    {formatLocationAddress(drop.address, drop.displayName || drop.name)}
                  </span>
                  <span className="text-[10px] font-mono text-[#475569] block mt-0.5 tabular-nums">
                    {Number(drop.lat).toFixed(5)}, {Number(drop.lng).toFixed(5)}
                  </span>
                  <span className="text-[10px] text-[#EF4444] font-semibold block mt-1">
                    Drag pin or click map to adjust drop gate
                  </span>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Real Active Online Fleet Markers */}
          {nearbyVehicles.map((veh) => {
            if (!Number.isFinite(Number(veh.current_lat)) || !Number.isFinite(Number(veh.current_lng))) {
              return null;
            }
            return (
              <Marker
                key={veh.id}
                position={[Number(veh.current_lat), Number(veh.current_lng)]}
                icon={createVehiclePin(veh.vehicle_tier)}
              >
                <Popup>
                  <div className="p-1 text-center text-xs">
                    <span className="font-bold text-[#0F172A] block">{veh.model_name}</span>
                    <span className="text-[10px] text-[#475569] font-mono block">Reg: {veh.registration_no}</span>
                    <span className="text-[10px] text-[#475569] block tabular-nums">Rating: {veh.driver_rating}</span>
                    {veh.distanceKm !== null && (
                      <span className="mt-1 inline-block px-1.5 py-0.5 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-[10px] font-semibold text-[#0F172A] tabular-nums">
                        {veh.distanceKm} km away
                      </span>
                    )}
                  </div>
                </Popup>
              </Marker>
            );
          })}

          {/* Stitch SwiftLoad Obsidian + Blaze Orange Road Polyline */}
          {validRoutePolyline.length > 1 && (
            <>
              <Polyline
                positions={validRoutePolyline}
                pathOptions={{
                  color: '#0F172A',
                  weight: 7,
                  opacity: 0.95,
                  lineJoin: 'round',
                  lineCap: 'round',
                }}
              />
              <Polyline
                positions={validRoutePolyline}
                pathOptions={{
                  color: '#FF7A00',
                  weight: 3.5,
                  opacity: 1.0,
                  lineJoin: 'round',
                  lineCap: 'round',
                }}
              />
            </>
          )}
        </MapContainer>
      </div>

      {/* 5. Floating Pickup / Drop-off & Weight Card (z-index: 30) */}
      <div className="search-header-card absolute top-14 sm:top-14 left-3 right-3 sm:left-4 sm:max-w-md z-30 pointer-events-auto">
        <div className="bg-white border border-[#E2E8F0] rounded-[20px] shadow-[0_2px_8px_rgba(15,23,42,0.06)] p-3.5 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#0F172A] tracking-tight">Set pickup &amp; drop-off</h2>
            <button
              type="button"
              onClick={handleSwapLocations}
              aria-label="Swap pickup and drop-off locations"
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-full text-xs font-semibold text-[#0F172A] hover:border-[#0F172A] transition-colors cursor-pointer"
              title="Swap pickup and drop destinations"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>Swap</span>
            </button>
          </div>

          {/* Pickup Input Row */}
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-full bg-[#10B981] ring-4 ring-[#F8FAFC] flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <LocationSearchInput
                placeholder="Pickup building, hotel, or street..."
                value={pickup}
                biasCoords={mapCenterCoords || (drop?.lat ? { lat: drop.lat, lng: drop.lng } : userCoords)}
                onSelect={(item) => {
                  setPickup(item);
                  dispatch({ type: 'SET_PICKUP', payload: item });
                }}
                onLocateMe={handleUseCurrentLocation}
                isLocating={isGeoAcquiring}
              />
            </div>
          </div>

          {/* Drop Destination Input Row */}
          <div className="flex items-center gap-2.5">
            <span className="w-3 h-3 rounded-full bg-[#EF4444] ring-4 ring-[#F8FAFC] flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <LocationSearchInput
                placeholder="Drop-off building, gate, or PIN..."
                value={drop}
                biasCoords={mapCenterCoords || (pickup?.lat ? { lat: pickup.lat, lng: pickup.lng } : userCoords)}
                onSelect={(item) => {
                  setDrop(item);
                  dispatch({ type: 'SET_DROP', payload: item });
                }}
              />
            </div>
          </div>

          {/* Stitch Package Weight Presets + Slider + Numeric Input (1–200 kg & up) */}
          <div className="pt-2.5 border-t border-[#E2E8F0] space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-[#0F172A] flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-[#FF7A00]" />
                <span>Package weight</span>
              </label>
              {cargoWeightKg != null && cargoWeightKg > 0 ? (
                <span className="text-xs font-semibold text-[#0F172A] bg-[#FFF4E5] border border-[#0F172A] px-2.5 py-0.5 rounded-full tabular-nums">
                  {cargoWeightKg} kg
                </span>
              ) : (
                <span className="text-[11px] text-[#475569] font-semibold">Set weight (1–200+ kg)</span>
              )}
            </div>

            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Weight presets">
              {[
                { label: '1–5 kg', value: 5 },
                { label: '6–20 kg', value: 18 },
                { label: '21–75 kg', value: 45 },
                { label: '76–200 kg', value: 120 },
              ].map((preset) => {
                const isPresetActive =
                  cargoWeightKg != null &&
                  ((preset.value === 5 && cargoWeightKg <= 5) ||
                    (preset.value === 18 && cargoWeightKg >= 6 && cargoWeightKg <= 20) ||
                    (preset.value === 45 && cargoWeightKg >= 21 && cargoWeightKg <= 75) ||
                    (preset.value === 120 && cargoWeightKg >= 76 && cargoWeightKg <= 200));
                return (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => {
                      setWeightInputStr(String(preset.value));
                      setCargoWeightKg(preset.value);
                      dispatch({ type: 'SET_WEIGHT', payload: preset.value });
                    }}
                    className={`py-1.5 px-1 rounded-[10px] text-[11px] font-semibold tabular-nums transition-colors duration-120 ease-out cursor-pointer border ${
                      isPresetActive
                        ? 'bg-[#0F172A] text-white border-[#0F172A]'
                        : 'bg-white text-[#0F172A] border-[#E2E8F0] hover:border-[#0F172A]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[14px] px-2.5 py-2 flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease weight by 1 kg"
                onClick={() => {
                  const next = Math.max(1, (Number(cargoWeightKg) || 1) - 1);
                  setWeightInputStr(String(next));
                  setCargoWeightKg(next);
                  dispatch({ type: 'SET_WEIGHT', payload: next });
                }}
                className="w-8 h-8 rounded-[10px] bg-white border border-[#E2E8F0] flex items-center justify-center text-[#0F172A] font-bold hover:border-[#0F172A] cursor-pointer shrink-0"
              >
                -
              </button>

              <input
                type="range"
                min="1"
                max="200"
                value={Math.min(200, Math.max(1, Number(cargoWeightKg) || 1))}
                aria-label="Package weight slider"
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setWeightInputStr(String(val));
                  setCargoWeightKg(val);
                  dispatch({ type: 'SET_WEIGHT', payload: val });
                }}
                className="swift-slider flex-1"
              />

              <button
                type="button"
                aria-label="Increase weight by 1 kg"
                onClick={() => {
                  const next = Math.min(20000, (Number(cargoWeightKg) || 0) + 1);
                  setWeightInputStr(String(next));
                  setCargoWeightKg(next);
                  dispatch({ type: 'SET_WEIGHT', payload: next });
                }}
                className="w-8 h-8 rounded-[10px] bg-white border border-[#E2E8F0] flex items-center justify-center text-[#0F172A] font-bold hover:border-[#0F172A] cursor-pointer shrink-0"
              >
                +
              </button>

              <div className="relative w-20 shrink-0">
                <input
                  type="number"
                  min="0.1"
                  max="20000"
                  step="0.5"
                  placeholder="kg"
                  aria-label="Exact cargo weight in kg"
                  value={weightInputStr}
                  onChange={(e) => {
                    const val = e.target.value;
                    setWeightInputStr(val);
                    const num = parseFloat(val);
                    if (val === '' || isNaN(num) || num <= 0) {
                      setCargoWeightKg(null);
                      dispatch({ type: 'SET_WEIGHT', payload: null });
                    } else {
                      setCargoWeightKg(num);
                      dispatch({ type: 'SET_WEIGHT', payload: num });
                    }
                  }}
                  className="w-full px-2 py-1.5 rounded-[10px] border border-[#E2E8F0] bg-white text-xs font-semibold text-[#0F172A] tabular-nums focus:outline-none focus:border-[#0F172A]"
                />
              </div>
            </div>
          </div>

          {/* Real Route Metrics & Turn-by-Turn Telemetry Bar */}
          {routeData && (
            <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between text-xs tabular-nums">
              <div className="flex items-center gap-2">
                <span className="font-bold text-[#0F172A]">{routeData.distanceKm} km</span>
                <span className="text-[#475569]">&bull;</span>
                <span className="font-bold text-[#10B981]">{routeData.durationMins} mins</span>
                {liveEta && (
                  <>
                    <span className="text-[#475569]">&bull;</span>
                    <span className="text-xs font-semibold text-[#0F172A]">ETA {liveEta.arrivalTimeStr}</span>
                  </>
                )}
              </div>

              {routeData.steps?.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowManeuvers(!showManeuvers)}
                  className="text-xs font-semibold text-[#0F172A] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <span>{routeData.steps.length} Steps</span>
                  {showManeuvers ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
          )}

          {/* Deterministic Pricing Breakdown Pill */}
          {quote && (
            <div className="p-2.5 rounded-[14px] bg-[#FFF4E5] border border-[#0F172A] text-xs space-y-0.5 tabular-nums">
              <div className="flex items-center justify-between font-bold text-[#0F172A]">
                <span>Calculated Fare</span>
                <span className="text-sm font-bold text-[#0F172A]">₹{quote.totalPrice}</span>
              </div>
              <div className="text-[11px] text-[#475569] leading-tight">
                Base: {quote.breakdown.base} &bull; Dist: {quote.breakdown.distance} &bull; Wt: {quote.breakdown.weight}
              </div>
            </div>
          )}

          {routingError && (
            <div className="text-xs text-[#0F172A] bg-[#FFF4E5] p-2.5 rounded-[14px] border border-[#FF7A00]">
              {routingError}
            </div>
          )}
        </div>

        {/* Turn-by-Turn Maneuvers Drawer */}
        {showManeuvers && routeData?.steps && (
          <div className="mt-2 bg-white border border-[#E2E8F0] rounded-[20px] shadow-[0_2px_8px_rgba(15,23,42,0.06)] p-3 max-h-56 overflow-y-auto space-y-2 text-xs">
            <div className="font-bold text-[#0F172A] text-xs uppercase tracking-wider mb-1 flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-[#FF7A00]" />
              <span>Turn-by-Turn Road Directions</span>
            </div>
            {routeData.steps.map((st, idx) => (
              <div key={idx} className="flex items-start gap-2 py-1 border-b border-[#E2E8F0] last:border-none">
                <span className="w-5 h-5 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] font-mono text-[10px] flex items-center justify-center flex-shrink-0 mt-0.5 tabular-nums">
                  {idx + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <span className="font-semibold text-[#0F172A] block truncate">{st.instruction}</span>
                  <span className="text-[11px] text-[#475569] font-mono tabular-nums">
                    {st.distanceMeters}m ({Math.round(st.durationSeconds)}s)
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 6. Floating Vehicle Selection Dock (z-index: 20) */}
      <div className="vehicle-selector-dock absolute bottom-0 left-0 right-0 z-20 pointer-events-auto">
        <VehicleSelector
          selectedTierId={selectedTierId}
          onSelectTier={(tierId) => setSelectedTierId(tierId)}
          distanceKm={routeData?.distanceKm || null}
          weightKg={cargoWeightKg}
          quote={quote}
          onConfirmBooking={handleConfirmBooking}
          isBooking={isBooking}
          nearbyDriversCount={nearbySearchDone ? nearbyVehicles.length : null}
          isSearchingDrivers={isLoadingVehicles}
          onRefreshDrivers={() =>
            pickup?.lat && pickup?.lng && fetchNearbyDrivers(pickup.lat, pickup.lng, selectedTierId)
          }
        />
      </div>

      {/* 7. Live Customer Broadcasting Radar Overlay (z-index: 10000) */}
      {activeBroadcastOrder && (
        <div className="fixed inset-0 bg-[#0F172A]/80 z-[10000] flex items-center justify-center p-4 select-none">
          <div className="bg-white rounded-[20px] p-6 max-w-sm w-full text-center shadow-[0_8px_24px_rgba(15,23,42,0.16)] border border-[#E2E8F0]">
            <div className="relative w-20 h-20 mx-auto mb-4 flex items-center justify-center">
              <div className="w-16 h-16 rounded-[20px] bg-[#FFF4E5] border-2 border-[#0F172A] flex items-center justify-center">
                <Radio className="w-7 h-7 text-[#FF7A00] animate-pulse" />
              </div>
            </div>

            {dispatchTimedOut ? (
              <>
                <div className="inline-flex p-2 rounded-full bg-[#FFF4E5] text-[#FF7A00] border border-[#0F172A] mb-2">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-[#0F172A]">No driver accepted yet — try again</h3>
                <p className="text-xs text-[#475569] mt-1 mb-5 leading-relaxed">
                  Online drivers near pickup have not accepted yet. You have not been charged.
                </p>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setDispatchTimedOut(false);
                      try {
                        if (activeBroadcastOrder?.id) {
                          const res = await ApiClient.post(`/api/orders/${activeBroadcastOrder.id}/redispatch`);
                          dispatchRealtime.broadcastNewOrder(res?.data || activeBroadcastOrder);
                          return;
                        }
                      } catch (err) {
                        console.warn('Server redispatch error:', err.message);
                      }
                      dispatchRealtime.broadcastNewOrder(activeBroadcastOrder);
                    }}
                    className="w-full py-3 rounded-[14px] bg-[#FF7A00] hover:brightness-95 text-[#0F172A] font-semibold text-xs cursor-pointer"
                  >
                    Try Again (Re-Dispatch)
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelBroadcast}
                    disabled={isCancellingBroadcast}
                    className="w-full py-3 rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] font-semibold text-xs cursor-pointer"
                  >
                    {isCancellingBroadcast ? 'Cancelling...' : 'Cancel Request'}
                  </button>
                </div>
              </>
            ) : nearbyVehicles.length > 0 ? (
              <>
                <h3 className="text-lg font-bold text-[#0F172A]">Waiting for Driver Acceptance</h3>
                <p className="text-xs text-[#475569] mt-1.5 mb-3 leading-relaxed tabular-nums">
                  Sent request to <strong className="text-[#0F172A]">{nearbyVehicles.length}</strong> real online{' '}
                  <strong className="text-[#0F172A] capitalize">
                    {CANONICAL_VEHICLE_TIERS[selectedTierId]?.name || 'Cargo'}
                  </strong>{' '}
                  driver{nearbyVehicles.length > 1 ? 's' : ''} near pickup. Payment unlocks after delivery completes.
                </p>
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-xs font-semibold text-[#0F172A] mb-3">
                  <span className="w-2 h-2 rounded-full bg-[#FF7A00]" />
                  <span>Awaiting Driver Acceptance...</span>
                </div>

                <div className="space-y-1.5 mb-4 text-left max-h-28 overflow-y-auto">
                  {nearbyVehicles.slice(0, 3).map((veh) => (
                    <div
                      key={veh.id}
                      className="px-3 py-2 rounded-[14px] bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between text-xs tabular-nums"
                    >
                      <span className="font-semibold text-[#0F172A] truncate">
                        {veh.driver_name || veh.model_name}
                      </span>
                      <span className="font-semibold text-[#10B981] flex-shrink-0">
                        {veh.distanceKm != null ? `${veh.distanceKm} km` : 'Online'}
                      </span>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={handleCancelBroadcast}
                  disabled={isCancellingBroadcast}
                  className="w-full py-3 rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] font-semibold text-xs cursor-pointer"
                >
                  {isCancellingBroadcast ? 'Cancelling...' : 'Cancel Request'}
                </button>
              </>
            ) : (
              <>
                <div className="inline-flex p-2 rounded-full bg-[#FFF4E5] text-[#FF7A00] border border-[#0F172A] mb-2">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-[#0F172A]">0 Available Drivers</h3>
                <p className="text-xs text-[#475569] mt-1 mb-5 leading-relaxed">
                  No online drivers available in or near this area right now.
                </p>
                <button
                  type="button"
                  onClick={handleCancelBroadcast}
                  disabled={isCancellingBroadcast}
                  className="w-full py-3 rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] font-semibold text-xs cursor-pointer"
                >
                  {isCancellingBroadcast ? 'Cancelling...' : 'Close & Cancel Request'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 8. Atomic Ride Confirmed Auto-Transition Modal (z-index: 10001) */}
      {confirmedRide && (
        <div className="fixed inset-0 bg-[#0F172A]/80 z-[10001] flex items-center justify-center p-4 select-none">
          <div className="bg-white rounded-[20px] p-6 max-w-sm w-full text-center shadow-[0_8px_24px_rgba(15,23,42,0.16)] border border-[#E2E8F0]">
            <div className="w-14 h-14 rounded-[14px] bg-[#FFF4E5] text-[#10B981] border-2 border-[#0F172A] flex items-center justify-center mx-auto mb-3">
              <CheckCircle2 className="w-8 h-8" />
            </div>

            <h3 className="text-xl font-bold text-[#0F172A] tracking-tight">Driver Accepted!</h3>
            <p className="text-xs text-[#475569] mt-1 mb-4">
              Your delivery partner is en route to pickup. Pay via SwiftLoad Checkout after ride completion.
            </p>

            <div className="p-4 rounded-[14px] bg-[#F8FAFC] border border-[#E2E8F0] text-left space-y-3 mb-5">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                <div>
                  <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
                    Delivery Partner
                  </span>
                  <span className="font-bold text-[#0F172A] text-sm">
                    {confirmedRide.driverDetails?.name || confirmedRide.assigned_driver_name || 'Assigned Driver'}
                  </span>
                  <span className="text-xs text-[#10B981] block">
                    Marketplace Protected Settlement
                  </span>
                </div>
                {confirmedRide.driverDetails?.phone && (
                  <a
                    href={`tel:${confirmedRide.driverDetails.phone.replace(/\s/g, '')}`}
                    className="p-2 rounded-[12px] bg-white text-[#10B981] border border-[#E2E8F0] hover:border-[#0F172A] transition-colors"
                    title="Call Partner"
                  >
                    <Phone className="w-4 h-4" />
                  </a>
                )}
              </div>

              <div className="flex items-center justify-between tabular-nums">
                <div>
                  <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
                    Vehicle Registration
                  </span>
                  <div className="inline-block px-2.5 py-0.5 mt-0.5 rounded-[8px] border border-[#0F172A] bg-[#FFF4E5] text-[#0F172A] font-mono font-bold text-xs tracking-wider">
                    {confirmedRide.driverDetails?.registrationNo || 'Verified Vehicle'}
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
                    Est. Arrival
                  </span>
                  <span className="font-mono font-bold text-xs text-[#0F172A]">
                    {Math.max(3, Math.round((confirmedRide.distance_km || 4) * 2.5))} mins
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setConfirmedRide(null);
                dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
              }}
              className="w-full py-3.5 bg-[#FF7A00] hover:brightness-95 text-[#0F172A] rounded-[14px] font-semibold text-sm transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <Navigation className="w-4 h-4" />
              <span>Launch Live GPS Tracking</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
