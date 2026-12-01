import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import MapPreview from '../components/MapPreview';
import { ApiClient } from '../services/apiClient';
import { formatLocationAddress } from '../services/locationSearchService.js';
import {
  DEFAULT_ARRIVAL_GEOFENCE_METERS,
  deriveJobStatus,
  isWithinGeofenceMeters,
} from '../utils/upiValidation.js';

const STEPS = [
  { key: 'accepted', label: 'Accepted' },
  { key: 'headingToPickup', label: 'Heading to Pickup' },
  { key: 'pickedUp', label: 'Picked Up' },
  { key: 'inTransit', label: 'In Transit' },
  { key: 'delivered', label: 'Completed' },
];

function stepIndexFromOrder(order) {
  const job = deriveJobStatus(order);
  if (job === 'COMPLETED' || job === 'PAYMENT_PENDING' || job === 'PAID' || order?.status === 'delivered') {
    return 4;
  }
  if (order?.status === 'in_transit' || job === 'IN_TRANSIT') return 3;
  if (order?.status === 'picked_up') return 2;
  return 0;
}

export default function DriverOrderDetail() {
  const { state, dispatch } = useApp();
  const order = state?.activeOrder;
  const [currentStep, setCurrentStep] = useState(() => stepIndexFromOrder(order));
  const [showNavHint, setShowNavHint] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [dropDistanceMeters, setDropDistanceMeters] = useState(null);
  const [statusError, setStatusError] = useState(null);

  useEffect(() => {
    setCurrentStep(stepIndexFromOrder(order));
  }, [order?.id, order?.status, order?.job_status]);

  // Live driver GPS telemetry + automatic destination geofence arrival detection
  useEffect(() => {
    if (!order?.id || currentStep >= 4 || currentStep < 1) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (Number.isFinite(Number(order.drop_lat)) && Number.isFinite(Number(order.drop_lng))) {
          const check = isWithinGeofenceMeters(
            lat,
            lng,
            order.drop_lat,
            order.drop_lng,
            DEFAULT_ARRIVAL_GEOFENCE_METERS
          );
          if (check.distanceMeters != null) setDropDistanceMeters(check.distanceMeters);
        }

        try {
          const telRes = await ApiClient.post('/api/tracking/telemetry', {
            vehicle_id: order.vehicle_id || order.driverDetails?.vehicleId || '',
            trip_id: order.tripId || order.id,
            latitude: lat,
            longitude: lng,
            heading: pos.coords.heading || 0,
            speed_kmh: pos.coords.speed ? Math.round(pos.coords.speed * 3.6) : 0,
            accuracy_m: pos.coords.accuracy || 10,
            timestamp: Date.now(),
          });
          if (telRes?.telemetryStatus?.geofenceCompleted && telRes.telemetryStatus.order) {
            setCurrentStep(4);
            dispatch({ type: 'SET_ORDER_STATUS', payload: 'COMPLETED' });
            dispatch({ type: 'SET_ACTIVE_ORDER', payload: telRes.telemetryStatus.order });
          }
        } catch {
          // Telemetry retry continues cleanly on next fix
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [order?.id, order?.status, currentStep, dispatch]);

  function handleGoBack() {
    dispatch({ type: 'SET_PAGE', payload: 'driverHome' });
  }

  async function handleNavigateToPickup() {
    setStatusError(null);
    setShowNavHint(true);
    setCurrentStep(1);
    dispatch({ type: 'SET_ORDER_STATUS', payload: 'toPickup' });
    try {
      if (order?.id) {
        const res = await ApiClient.patch(`/api/orders/${order.id}/status`, { status: 'assigned' });
        if (res?.data) dispatch({ type: 'SET_ACTIVE_ORDER', payload: { ...order, ...res.data } });
      }
    } catch (err) {
      setStatusError(err?.message || 'Unable to update pickup navigation status.');
    }
  }

  async function handlePickedUp() {
    setStatusError(null);
    setShowNavHint(false);
    try {
      if (order?.id) {
        const res = await ApiClient.patch(`/api/orders/${order.id}/status`, { status: 'picked_up' });
        if (res?.data) dispatch({ type: 'SET_ACTIVE_ORDER', payload: { ...order, ...res.data } });
      }
      setCurrentStep(2);
      dispatch({ type: 'SET_ORDER_STATUS', payload: 'pickedUp' });
    } catch (err) {
      setStatusError(err?.message || 'Failed to update status to Picked Up.');
    }
  }

  async function handleStartTransit() {
    setStatusError(null);
    try {
      if (order?.id) {
        const res = await ApiClient.patch(`/api/orders/${order.id}/status`, { status: 'in_transit' });
        if (res?.data) dispatch({ type: 'SET_ACTIVE_ORDER', payload: { ...order, ...res.data } });
      }
      setCurrentStep(3);
      dispatch({ type: 'SET_ORDER_STATUS', payload: 'toDrop' });
    } catch (err) {
      setStatusError(err?.message || 'Failed to update status to In Transit.');
    }
  }

  async function handleDelivered() {
    if (isUpdatingStatus || currentStep === 4) return;
    setStatusError(null);
    setIsUpdatingStatus(true);
    try {
      if (order?.id) {
        const res = await ApiClient.post(`/api/orders/${order.id}/complete`, {
          trigger: 'driver_manual',
          arrivalDistanceMeters: dropDistanceMeters,
        });
        if (res?.data) {
          dispatch({ type: 'SET_ACTIVE_ORDER', payload: res.data });
        }
      }
      setCurrentStep(4);
      dispatch({ type: 'SET_ORDER_STATUS', payload: 'COMPLETED' });
    } catch (err) {
      setStatusError(err?.message || 'Could not confirm ride completion.');
    } finally {
      setIsUpdatingStatus(false);
    }
  }

  function handleBackToHome() {
    dispatch({ type: 'SET_ACTIVE_ORDER', payload: null });
    dispatch({ type: 'SET_PAGE', payload: 'driverHome' });
  }

  if (!order) {
    return (
      <div className="min-h-dvh bg-gray-100 flex flex-col items-center justify-center p-6">
        <div className="w-16 h-16 rounded-full bg-gray-200 flex items-center justify-center mb-4">
          <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
        </div>
        <p className="text-gray-500 text-sm mb-4">No active order found.</p>
        <button
          onClick={handleGoBack}
          className="px-6 py-2 bg-emerald-600 text-white text-sm font-semibold rounded-lg hover:bg-emerald-700 transition-colors cursor-pointer"
        >
          Back to Home
        </button>
      </div>
    );
  }

  const isDelivered = currentStep === 4;
  const grossPaise = Number.isInteger(order.gross_amount_paise)
    ? order.gross_amount_paise
    : Math.round(Number(order.total_price || order.price || 0) * 100);
  const commissionPaise = Number.isInteger(order.platform_commission_paise)
    ? order.platform_commission_paise
    : Math.round((grossPaise * 1000) / 10000);
  const netPaise = Number.isInteger(order.driver_net_paise)
    ? order.driver_net_paise
    : Math.max(0, grossPaise - commissionPaise);
  const orderPrice = grossPaise / 100;
  const platformFee = commissionPaise / 100;
  const netEarnings = netPaise / 100;
  const weightKg = Number(order.weight_kg || order.weight || 0);
  const distanceKm = Number(order.distance_km || order.distance || 0);
  const vehicleLabel = String(order.vehicle_type || order.vehicleType || 'Cargo Vehicle').replace(/_/g, ' ');
  const pickupAddress = formatLocationAddress(
    order.pickup_address ?? order.pickupAddress ?? order.pickup?.address ?? order.pickup?.display_name,
    'Pickup Address'
  );
  const dropAddress = formatLocationAddress(
    order.drop_address ?? order.dropAddress ?? order.drop?.address ?? order.drop?.display_name,
    'Drop Address'
  );
  const normalizedPickup = order.pickup?.lat != null
    ? order.pickup
    : Number.isFinite(Number(order.pickup_lat ?? order.pickupLat)) && Number.isFinite(Number(order.pickup_lng ?? order.pickupLng))
      ? { address: pickupAddress, lat: Number(order.pickup_lat ?? order.pickupLat), lng: Number(order.pickup_lng ?? order.pickupLng) }
      : null;
  const normalizedDrop = order.drop?.lat != null
    ? order.drop
    : Number.isFinite(Number(order.drop_lat ?? order.dropLat)) && Number.isFinite(Number(order.drop_lng ?? order.dropLng))
      ? { address: dropAddress, lat: Number(order.drop_lat ?? order.dropLat), lng: Number(order.drop_lng ?? order.dropLng) }
      : null;
  const customerName = order.customerName || 'Customer Partner';

  return (
    <div className="min-h-dvh bg-gray-100 flex flex-col">
      {/* Header */}
      <header className="bg-white shadow-sm sticky top-0 z-30">
        <div className="flex items-center gap-3 px-4 py-3">
          <button
            onClick={handleGoBack}
            className="p-1.5 rounded-full hover:bg-gray-100 transition-colors cursor-pointer"
            aria-label="Go back"
          >
            <svg className="w-5 h-5 text-gray-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-lg font-bold text-gray-900">Order Details</h1>
          <span className="ml-auto text-xs font-medium text-gray-400 font-mono">#{order.id}</span>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto pb-6">
        {statusError && (
          <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-center justify-between">
            <span>{statusError}</span>
            <button
              type="button"
              onClick={() => setStatusError(null)}
              className="ml-2 text-red-500 hover:text-red-700 font-bold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
        {/* Map */}
        <div className="h-56 bg-gray-200 relative">
          <MapPreview pickup={normalizedPickup} drop={normalizedDrop} showRoute={true} height="100%" />
          {showNavHint && (
            <div className="absolute bottom-3 left-3 right-3 bg-blue-600 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg flex items-center gap-2 z-[1000]">
              <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              <span className="truncate">Navigate to pickup: <strong>{pickupAddress}</strong></span>
            </div>
          )}
        </div>

        {/* Progress Stepper */}
        <div className="bg-white px-4 py-4 shadow-sm">
          <div className="flex items-center justify-between">
            {STEPS.map((step, idx) => {
              const isCompleted = idx < currentStep;
              const isActive = idx === currentStep;
              return (
                <div key={step.key} className="flex flex-col items-center flex-1 relative">
                  {idx > 0 && (
                    <div
                      className={`absolute top-3 right-1/2 w-full h-0.5 -z-0 ${
                        idx <= currentStep ? 'bg-emerald-500' : 'bg-gray-200'
                      }`}
                    />
                  )}
                  <div
                    className={`relative z-10 w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold border-2 transition-colors ${
                      isCompleted
                        ? 'bg-emerald-500 border-emerald-500 text-white'
                        : isActive
                        ? 'bg-white border-emerald-500 text-emerald-600'
                        : 'bg-white border-gray-300 text-gray-400'
                    }`}
                  >
                    {isCompleted ? (
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                      </svg>
                    ) : (
                      idx + 1
                    )}
                  </div>
                  <span
                    className={`mt-1 text-[10px] text-center leading-tight ${
                      isCompleted || isActive ? 'text-emerald-600 font-semibold' : 'text-gray-400'
                    }`}
                  >
                    {step.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Order Details Card */}
        <div className="px-4 pt-4 space-y-3">
          <div className="bg-white rounded-xl shadow-sm p-4">
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">
              Order Information
            </h2>

            {/* Customer */}
            <div className="flex items-center gap-3 mb-4 pb-4 border-b border-gray-100">
              <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-600 font-bold text-sm">
                {customerName.charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-gray-800 truncate">{customerName}</p>
                <p className="text-xs text-gray-500">{order.customerPhone || 'Customer Partner'}</p>
              </div>
              {order.customerPhone && (
                <a
                  href={`tel:${order.customerPhone.replace(/\s/g, '')}`}
                  className="px-3 py-1 bg-green-100 text-green-700 text-xs font-semibold rounded-full hover:bg-green-200 transition-colors"
                >
                  Call Client
                </a>
              )}
            </div>

            {/* Addresses */}
            <div className="flex items-start gap-3 mb-4">
              <div className="flex flex-col items-center mt-0.5">
                <div className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                <div className="w-px h-8 bg-gray-300 my-1" />
                <div className="w-2.5 h-2.5 rounded-full bg-red-500" />
              </div>
              <div className="flex-1 space-y-3 min-w-0">
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-gray-400 font-medium">Pickup</p>
                  <p className="text-sm text-gray-800 break-words">{pickupAddress}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-gray-400 font-medium">Drop-off</p>
                  <p className="text-sm text-gray-800 break-words">{dropAddress}</p>
                </div>
              </div>
            </div>

            {/* Meta info */}
            <div className="grid grid-cols-3 gap-3 pt-3 border-t border-gray-100">
              <div className="text-center">
                <p className="text-[10px] uppercase tracking-wide text-gray-400 font-medium">Weight</p>
                <p className="text-sm font-semibold text-gray-800">
                  {weightKg >= 1000 ? `${(weightKg / 1000).toFixed(1)} ton` : `${weightKg} kg`}
                </p>
              </div>
              <div className="text-center">
                <p className="text-[10px] uppercase tracking-wide text-gray-400 font-medium">Vehicle</p>
                <p className="text-sm font-semibold text-gray-800 truncate capitalize">{vehicleLabel}</p>
              </div>
              <div className="text-center">
                <p className="text-[10px] uppercase tracking-wide text-gray-400 font-medium">Distance</p>
                <p className="text-sm font-semibold text-gray-800">{distanceKm} km</p>
              </div>
            </div>
          </div>

          {/* Price Card */}
          {!isDelivered && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between">
              <span className="text-sm font-medium text-emerald-700">Gross Price Offered</span>
              <span className="text-2xl font-bold text-emerald-700">₹{orderPrice.toLocaleString()}</span>
            </div>
          )}

          {/* Earnings Summary (after delivery) */}
          {isDelivered && (
            <div className="bg-white rounded-xl shadow-sm overflow-hidden">
              <div className="bg-emerald-600 px-4 py-3">
                <p className="text-white text-sm font-semibold text-center">Consignment Delivered Successfully!</p>
              </div>
              <div className="p-4 space-y-3">
                <h3 className="text-sm font-semibold text-gray-700 mb-2">Earnings Summary</h3>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Order Amount</span>
                  <span className="text-gray-800 font-medium">₹{orderPrice.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Platform Fee (10%)</span>
                  <span className="text-red-500 font-medium">- ₹{platformFee.toLocaleString()}</span>
                </div>
                <div className="border-t border-gray-200 pt-3 flex justify-between">
                  <span className="text-base font-semibold text-gray-800">Net Driver Payout</span>
                  <span className="text-xl font-bold text-emerald-600">₹{netEarnings.toLocaleString()}</span>
                </div>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 pb-4">
            {currentStep === 0 && (
              <button
                onClick={handleNavigateToPickup}
                className="w-full py-3.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 active:scale-[0.98] transform cursor-pointer"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                Navigate to Pickup
              </button>
            )}

            {currentStep === 1 && (
              <button
                onClick={handlePickedUp}
                className="w-full py-3.5 bg-amber-500 hover:bg-amber-600 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 active:scale-[0.98] transform cursor-pointer"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 8h14M5 8a2 2 0 110-4h14a2 2 0 110 4M5 8v10a2 2 0 002 2h10a2 2 0 002-2V8m-9 4h4" />
                </svg>
                Confirm Goods Loaded (Picked Up)
              </button>
            )}

            {currentStep === 2 && (
              <button
                onClick={handleStartTransit}
                className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 active:scale-[0.98] transform cursor-pointer"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                Start Transit to Drop-off
              </button>
            )}

            {currentStep === 3 && (
              <div className="space-y-2">
                {dropDistanceMeters != null && (
                  <p className="text-center text-xs font-mono text-slate-600">
                    Distance to drop-off geofence: {dropDistanceMeters} m (auto-completes within {DEFAULT_ARRIVAL_GEOFENCE_METERS} m)
                  </p>
                )}
                <button
                  onClick={handleDelivered}
                  disabled={isUpdatingStatus}
                  className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 active:scale-[0.98] transform cursor-pointer"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {isUpdatingStatus ? 'Completing...' : 'Complete Ride (Mark Delivered)'}
                </button>
              </div>
            )}

            {isDelivered && (
              <button
                onClick={handleBackToHome}
                className="w-full py-3.5 bg-gray-800 hover:bg-gray-900 text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 active:scale-[0.98] transform cursor-pointer"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-4 0a1 1 0 01-1-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 01-1 1h-2z" />
                </svg>
                Complete Trip & Return to Dashboard
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
