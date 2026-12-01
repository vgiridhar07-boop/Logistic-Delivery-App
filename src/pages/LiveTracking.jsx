import { useState, useEffect, useRef, useCallback } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  CircleMarker,
  useMap,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  CheckCircle2,
  Phone,
  Truck,
  Clock,
  ShieldCheck,
  RotateCw,
  Navigation,
  Compass,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLiveClock } from '../hooks/useLiveClock';
import { RoutingService } from '../services/routingService';
import { ApiClient } from '../services/apiClient';
import { formatLocationAddress } from '../services/locationSearchService.js';
import MarketplaceCheckoutModal from '../components/payment/MarketplaceCheckoutModal.jsx';
import { JOB_STATUSES, deriveJobStatus } from '../utils/upiValidation.js';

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

function createVehicleMarkerIcon() {
  const svg = `
    <div style="background-color: #2563eb; width: 36px; height: 36px; border-radius: 50%; border: 3px solid #ffffff; box-shadow: 0 4px 12px rgba(37,99,235,0.4); display: flex; align-items: center; justify-content: center; color: white;">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <rect x="1" y="3" width="15" height="13"/>
        <polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/>
        <circle cx="5.5" cy="18.5" r="2.5"/>
        <circle cx="18.5" cy="18.5" r="2.5"/>
      </svg>
    </div>
  `;
  return L.divIcon({
    html: svg,
    className: 'live-vehicle-marker',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
    popupAnchor: [0, -18],
  });
}

const pickupPin = createCustomPin('#16a34a', 'P');
const dropPin = createCustomPin('#dc2626', 'D');
const vehicleIcon = createVehicleMarkerIcon();

function MapBoundsController({ routeCoords, pickup, drop }) {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    if (container?.isConnected) map.invalidateSize();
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
        map.fitBounds(bounds, { padding: [80, 80], maxZoom: 15 });
      }
    } else if (points.length === 1) {
      map.setView(points[0], 15);
    }
  }, [map, routeCoords, pickup, drop]);

  return null;
}

export default function LiveTracking() {
  const { state, dispatch } = useApp();

  // Phase 4: Drift-free real-time clock
  const { formattedTime, formattedDate, timeZone, computeLiveEta } = useLiveClock();

  const [routeData, setRouteData] = useState(null);
  const [liveDriverPos, setLiveDriverPos] = useState(null);
  const [liveOrder, setLiveOrder] = useState(state.activeOrder);
  const [tripStatus, setTripStatus] = useState(() => deriveJobStatus(state.activeOrder));
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showPostRideUpiModal, setShowPostRideUpiModal] = useState(false);
  const [paymentDismissed, setPaymentDismissed] = useState(false);

  const activeOrder = liveOrder || state.activeOrder;
  const currentJobStatus = deriveJobStatus(activeOrder);
  const isCompletedOrPendingPay =
    (currentJobStatus === JOB_STATUSES.COMPLETED || currentJobStatus === JOB_STATUSES.PAYMENT_PENDING) &&
    currentJobStatus !== JOB_STATUSES.PAID;
  const isPaid = currentJobStatus === JOB_STATUSES.PAID;
  const pickup = activeOrder?.pickup_address ? {
    address: activeOrder.pickup_address,
    lat: activeOrder.pickup_lat,
    lng: activeOrder.pickup_lng,
  } : state.pickup;

  const drop = activeOrder?.drop_address ? {
    address: activeOrder.drop_address,
    lat: activeOrder.drop_lat,
    lng: activeOrder.drop_lng,
  } : state.drop;

  // Phase 5: Fetch genuine road-network route
  useEffect(() => {
    if (!pickup?.lat || !pickup?.lng || !drop?.lat || !drop?.lng) return;

    RoutingService.computeDrivingRoute(
      { lat: Number(pickup.lat), lng: Number(pickup.lng) },
      { lat: Number(drop.lat), lng: Number(drop.lng) }
    )
      .then((data) => {
        setRouteData(data);
        if (data.coordinates?.length > 0) {
          setLiveDriverPos(data.coordinates[0]);
        }
      })
      .catch(() => {});
  }, [pickup?.lat, pickup?.lng, drop?.lat, drop?.lng]);

  // Poll live telemetry AND real order jobStatus (COMPLETED triggers post-ride UPI checkout!)
  const fetchLiveTelemetry = useCallback(async () => {
    const orderId = state.activeOrder?.id || activeOrder?.id;
    if (!orderId) return;
    setIsRefreshing(true);
    try {
      const [trackRes, orderRes] = await Promise.all([
        ApiClient.get(`/api/tracking/trip/${orderId}`).catch(() => null),
        ApiClient.get(`/api/orders/${orderId}`).catch(() => null),
      ]);

      if (trackRes?.success && trackRes.lastPosition?.latitude && trackRes.lastPosition?.longitude) {
        setLiveDriverPos([trackRes.lastPosition.latitude, trackRes.lastPosition.longitude]);
      }

      if (orderRes?.success && orderRes.data) {
        setLiveOrder(orderRes.data);
        const derived = deriveJobStatus(orderRes.data);
        setTripStatus(derived);
        dispatch({ type: 'SET_ACTIVE_ORDER', payload: orderRes.data });

        if (
          (derived === JOB_STATUSES.COMPLETED || derived === JOB_STATUSES.PAYMENT_PENDING) &&
          derived !== JOB_STATUSES.PAID &&
          !paymentDismissed
        ) {
          setShowPostRideUpiModal(true);
        } else if (derived === JOB_STATUSES.PAID) {
          setShowPostRideUpiModal(false);
        }
      } else if (trackRes?.jobStatus) {
        setTripStatus(trackRes.jobStatus);
      }
    } catch {
      // Telemetry poll fallback
    } finally {
      setIsRefreshing(false);
    }
  }, [state.activeOrder?.id, activeOrder?.id, paymentDismissed, dispatch]);

  useEffect(() => {
    fetchLiveTelemetry();
    const interval = setInterval(fetchLiveTelemetry, 2500);
    return () => clearInterval(interval);
  }, [fetchLiveTelemetry]);

  useEffect(() => {
    if (isCompletedOrPendingPay && !paymentDismissed) {
      setShowPostRideUpiModal(true);
    } else if (isPaid) {
      setShowPostRideUpiModal(false);
    }
  }, [isCompletedOrPendingPay, isPaid, paymentDismissed]);

  const liveEta = routeData?.durationSeconds ? computeLiveEta(routeData.durationSeconds) : null;

  const hasValidCoords =
    Number.isFinite(Number(pickup?.lat)) &&
    Number.isFinite(Number(pickup?.lng)) &&
    Number.isFinite(Number(drop?.lat)) &&
    Number.isFinite(Number(drop?.lng));

  if (!hasValidCoords) {
    return (
      <div className="flex h-full min-h-[400px] flex-col items-center justify-center p-6 bg-slate-50 text-center">
        <div className="max-w-sm rounded-3xl bg-white p-6 shadow-xl border border-slate-200">
          <MapPin className="w-12 h-12 text-blue-600 mx-auto mb-2" />
          <h2 className="text-lg font-bold text-slate-800">No Active Shipment Selected</h2>
          <p className="text-xs text-slate-500 mt-1">
            Please book a transportation consignment from the portal to view live road tracking.
          </p>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_PAGE', payload: 'customerPortal' })}
            className="mt-5 w-full py-2.5 rounded-xl bg-blue-600 text-white font-bold text-xs hover:bg-blue-700 cursor-pointer shadow-md shadow-blue-600/30"
          >
            Return to Portal Map
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden select-none bg-slate-100">
      {/* 1. Map Canvas with Road Network Polyline */}
      <div className="absolute inset-0 w-full h-full">
        <MapContainer
          center={[Number(pickup.lat), Number(pickup.lng)]}
          zoom={14}
          zoomControl={false}
          className="w-full h-full"
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          <MapBoundsController
            routeCoords={routeData?.coordinates}
            pickup={pickup}
            drop={drop}
          />

          {/* Pickup Marker */}
          <Marker position={[Number(pickup.lat), Number(pickup.lng)]} icon={pickupPin}>
            <Popup>
              <div className="p-1 text-xs">
                <span className="font-bold text-emerald-800 block">Pickup Location</span>
                <span className="text-[11px] text-slate-600">
                  {formatLocationAddress(pickup.address, pickup.displayName || pickup.name)}
                </span>
              </div>
            </Popup>
          </Marker>

          {/* Drop Marker */}
          <Marker position={[Number(drop.lat), Number(drop.lng)]} icon={dropPin}>
            <Popup>
              <div className="p-1 text-xs">
                <span className="font-bold text-red-800 block">Drop-Off Destination</span>
                <span className="text-[11px] text-slate-600">
                  {formatLocationAddress(drop.address, drop.displayName || drop.name)}
                </span>
              </div>
            </Popup>
          </Marker>

          {/* Real Live Driver Position Marker */}
          {liveDriverPos && (
            <Marker position={liveDriverPos} icon={vehicleIcon}>
              <Popup>
                <div className="p-1 text-center text-xs">
                  <span className="font-bold text-blue-800 block">Delivery Partner Live GPS</span>
                  <span className="text-[10px] text-slate-500 font-mono">
                    {liveDriverPos[0].toFixed(5)}, {liveDriverPos[1].toFixed(5)}
                  </span>
                </div>
              </Popup>
            </Marker>
          )}

          {/* Phase 5: Google-Style Dual-Stroke Road Network Polyline */}
          {routeData?.coordinates && routeData.coordinates.length > 1 && (
            <>
              <Polyline
                positions={routeData.coordinates}
                pathOptions={{
                  color: '#185ABC',
                  weight: 8,
                  opacity: 0.95,
                  lineJoin: 'round',
                  lineCap: 'round',
                }}
              />
              <Polyline
                positions={routeData.coordinates}
                pathOptions={{
                  color: '#4285F4',
                  weight: 5,
                  opacity: 1.0,
                  lineJoin: 'round',
                  lineCap: 'round',
                }}
              />
            </>
          )}
        </MapContainer>
      </div>

      {/* 2. Top Status Bar & Drift-Free Live Clock */}
      <div className="absolute top-3 left-3 right-3 sm:left-4 sm:max-w-md z-30 pointer-events-auto space-y-2">
        <div className="bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-2xl shadow-xl p-3 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <span className="font-bold text-slate-800 capitalize">
              Status: {tripStatus.replace(/_/g, ' ')}
            </span>
          </div>

          <div className="flex items-center gap-2 font-mono text-slate-600 font-bold">
            <Clock className="w-3.5 h-3.5 text-blue-600" />
            <span>{formattedTime}</span>
          </div>
        </div>

        {/* Dynamic Road ETA & Distance Badge */}
        {routeData && (
          <div className="bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-2xl shadow-xl p-3 flex items-center justify-between text-xs">
            <div>
              <span className="text-[10px] font-bold text-slate-400 block uppercase">Road Distance</span>
              <span className="text-sm font-black text-slate-800 font-mono">{routeData.distanceKm} km</span>
            </div>

            <div>
              <span className="text-[10px] font-bold text-slate-400 block uppercase">Est. Transit Time</span>
              <span className="text-sm font-black text-emerald-600 font-mono">{routeData.durationMins} mins</span>
            </div>

            {liveEta && (
              <div className="text-right">
                <span className="text-[10px] font-bold text-slate-400 block uppercase">Estimated Arrival</span>
                <span className="text-sm font-black text-blue-600 font-mono">{liveEta.arrivalTimeStr}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3. Bottom Active Consignment Card */}
      <div className="absolute bottom-4 left-3 right-3 sm:left-auto sm:right-4 sm:max-w-md z-30 pointer-events-auto">
        <div className="bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-3xl shadow-2xl p-4 space-y-3">
          <div className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span className="font-bold text-slate-800">
                {isPaid
                  ? 'Ride Completed & Paid'
                  : isCompletedOrPendingPay
                    ? 'Ride Completed — Payment Ready'
                    : 'GPS Verified Trip'}
              </span>
            </div>
            <span className="font-mono text-slate-500 text-[10px]">
              {activeOrder?.id ? `Order #${String(activeOrder.id).slice(0, 10)}` : 'Active Shipment'}
            </span>
          </div>

          {activeOrder?.driverDetails && (
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-between text-xs">
              <div>
                <span className="font-bold text-slate-800 block">{activeOrder.driverDetails.name}</span>
                <span className="text-[11px] font-mono text-slate-500">
                  {activeOrder.driverDetails.registrationNo || 'Verified Driver'}
                </span>
              </div>
              {activeOrder.driverDetails.phone && (
                <a
                  href={`tel:${String(activeOrder.driverDetails.phone).replace(/\s/g, '')}`}
                  className="p-2 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200"
                  title="Call Driver"
                >
                  <Phone className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          <div className="space-y-1.5 text-xs">
            <div className="flex items-start gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 mt-1 flex-shrink-0" />
              <span className="text-slate-700 truncate">
                {formatLocationAddress(pickup.address, pickup.displayName || pickup.name)}
              </span>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-2 h-2 rounded-full bg-red-500 mt-1 flex-shrink-0" />
              <span className="text-slate-700 truncate">
                {formatLocationAddress(drop.address, drop.displayName || drop.name)}
              </span>
            </div>
          </div>

          {!isCompletedOrPendingPay && !isPaid && (
            <div className="px-3 py-2 rounded-xl bg-slate-100 text-[11px] font-medium text-slate-600 text-center">
              Fare ₹{activeOrder?.total_price || 0} &bull; Payment unlocks after ride completes
            </div>
          )}

          {isCompletedOrPendingPay && (
            <button
              type="button"
              onClick={() => {
                setPaymentDismissed(false);
                setShowPostRideUpiModal(true);
              }}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-lg shadow-emerald-600/30 cursor-pointer"
            >
              Pay via SwiftLoad Checkout • ₹{activeOrder?.total_price || 0}
            </button>
          )}

          {isPaid && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold text-center">
              Paid ₹{activeOrder?.total_price || 0} via SwiftLoad Marketplace (Partner: {activeOrder?.assigned_driver_name || activeOrder?.driverDetails?.name || 'Driver'})
            </div>
          )}

          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_PAGE', payload: 'customerPortal' })}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition-colors cursor-pointer"
          >
            Back to Customer Portal
          </button>
        </div>
      </div>

      {/* Post-Completion Server-Verified Marketplace Checkout Modal */}
      {showPostRideUpiModal && isCompletedOrPendingPay && activeOrder?.id && (
        <MarketplaceCheckoutModal
          orderId={activeOrder.id}
          amountRupees={Number(activeOrder.total_price || 0)}
          onClose={() => {
            setPaymentDismissed(true);
            setShowPostRideUpiModal(false);
          }}
          onPaymentSuccess={(receipt) => {
            setShowPostRideUpiModal(false);
            const paidOrder = {
              ...activeOrder,
              job_status: JOB_STATUSES.PAID,
              payment_status: 'PAID',
              receipt,
            };
            setLiveOrder(paidOrder);
            setTripStatus(JOB_STATUSES.PAID);
            dispatch({ type: 'SET_ORDER_STATUS', payload: JOB_STATUSES.PAID });
            dispatch({ type: 'SET_ACTIVE_ORDER', payload: paidOrder });
          }}
        />
      )}
    </div>
  );
}
