import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Package,
  MapPin,
  Scale,
  Truck,
  Clock,
  RefreshCw,
  LogOut,
  Bell,
  CheckCircle2,
  AlertTriangle,
  X,
  Phone,
  Navigation,
  Star,
  Wallet,
  ArrowRight,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useLiveGeolocation } from '../hooks/useLiveGeolocation';
import { useLiveClock } from '../hooks/useLiveClock';
import { ApiClient } from '../services/apiClient';
import { dispatchRealtime, alertSoundEngine } from '../services/dispatchRealtimeService';
import { formatLocationAddress } from '../services/locationSearchService.js';
import { CANONICAL_VEHICLE_TIERS, normalizeVehicleType } from '../data/canonicalVehicles.js';
import LocationSearchInput from '../components/LocationSearchInput.jsx';
import DriverUpiVerificationCard from '../components/driver/DriverUpiVerificationCard.jsx';

function formatWeight(kg) {
  if (!kg) return '0 kg';
  if (kg >= 1000) return `${(kg / 1000).toFixed(1)} ton`;
  return `${kg} kg`;
}

function shortenAddress(address) {
  const safeAddr = formatLocationAddress(address);
  if (!safeAddr) return 'Location';
  if (safeAddr.length > 38) return safeAddr.substring(0, 36) + '…';
  return safeAddr;
}

function maskPhone(phone) {
  if (!phone) return 'Confidential';
  const clean = String(phone).replace(/\D/g, '');
  if (clean.length >= 10) {
    return `+91 ${clean.slice(0, 2)}*** *${clean.slice(-4)}`;
  }
  return phone;
}

export default function DriverHome({ onOpenEarnings }) {
  const { state, dispatch } = useApp();
  const { user, logout } = useAuth();

  // Drift-free real-time clock
  const { formattedTime } = useLiveClock();

  // Hardware Geolocation pipeline for driver live positioning
  const { coords: driverCoords, isReady: isGpsReady } = useLiveGeolocation();

  const [isOnline, setIsOnline] = useState(false);
  const [selectedTier, setSelectedTier] = useState('tier_1_bike');
  const [manualDriverLocation, setManualDriverLocation] = useState(null);
  const [showManualGpsBox, setShowManualGpsBox] = useState(false);
  const [earningsSummary, setEarningsSummary] = useState(null);

  const [orders, setOrders] = useState([]);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);
  const [incomingOrder, setIncomingOrder] = useState(null);
  const [isAccepting, setIsAccepting] = useState(false);
  const [notificationToast, setNotificationToast] = useState(null);

  const declinedOrderIdsRef = useRef(new Set());
  const toastTimeoutRef = useRef(null);
  const incomingOrderRef = useRef(null);
  const hydratedStatusRef = useRef(false);

  useEffect(() => {
    incomingOrderRef.current = incomingOrder;
  }, [incomingOrder]);

  const effectiveDriverCoords = useMemo(() => {
    if (
      driverCoords &&
      Number.isFinite(Number(driverCoords.lat)) &&
      Number.isFinite(Number(driverCoords.lng))
    ) {
      return driverCoords;
    }
    if (
      manualDriverLocation &&
      Number.isFinite(Number(manualDriverLocation.lat)) &&
      Number.isFinite(Number(manualDriverLocation.lng))
    ) {
      return manualDriverLocation;
    }
    return null;
  }, [driverCoords, manualDriverLocation]);

  const hasValidDriverCoords = Boolean(effectiveDriverCoords);
  const driverName = user?.name || state?.driverProfile?.name || 'Driver Partner';

  // Hydrate persisted vehicle tier & initial online status safely from backend
  useEffect(() => {
    let mounted = true;
    ApiClient.get('/api/tracking/driver-status')
      .then((res) => {
        if (!mounted) return;
        hydratedStatusRef.current = true;
        if (!res?.success) return;
        if (res.vehicleTier) {
          setSelectedTier(normalizeVehicleType(res.vehicleTier));
        }
        const hasPersistedCoords =
          res.vehicle?.current_lat != null && res.vehicle?.current_lng != null;
        if (hasPersistedCoords && !driverCoords) {
          setManualDriverLocation({
            lat: Number(res.vehicle.current_lat),
            lng: Number(res.vehicle.current_lng),
            address: 'Saved Hub Coordinates',
          });
        }
        if (
          (res.status === 'AVAILABLE' || res.status === 'BUSY') &&
          (hasPersistedCoords || Boolean(driverCoords))
        ) {
          setIsOnline(true);
        }
      })
      .catch(() => {
        if (mounted) hydratedStatusRef.current = true;
      });
    return () => {
      mounted = false;
    };
  }, []);

  const showToast = useCallback((msg, type = 'info') => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setNotificationToast({ message: msg, type });
    toastTimeoutRef.current = setTimeout(() => {
      setNotificationToast(null);
    }, 4500);
  }, []);

  const handleToggleOnline = () => {
    if (!isOnline && !hasValidDriverCoords) {
      setShowManualGpsBox(true);
      showToast('Valid GPS or hub coordinates are required before going Online.', 'warning');
      return;
    }
    setIsOnline((prev) => !prev);
  };

  // 1. Fetch real orders & server-backed driver earnings summary from database
  const fetchRealOrders = useCallback(async () => {
    setIsLoadingOrders(true);
    try {
      const [ordersRes, summaryRes] = await Promise.allSettled([
        ApiClient.get('/api/orders'),
        ApiClient.get('/api/driver/earnings/summary'),
      ]);
      if (ordersRes.status === 'fulfilled' && ordersRes.value?.success && Array.isArray(ordersRes.value.data)) {
        setOrders(ordersRes.value.data);
      }
      if (summaryRes.status === 'fulfilled' && summaryRes.value?.success && summaryRes.value.data) {
        setEarningsSummary(summaryRes.value.data);
      }
    } catch {
      // Non-fatal
    } finally {
      setIsLoadingOrders(false);
    }
  }, []);

  useEffect(() => {
    fetchRealOrders();
  }, [fetchRealOrders]);

  // 2. Broadcast driver online status, vehicle tier & live GPS heartbeat (every 20s) to backend telemetry
  useEffect(() => {
    if (!hydratedStatusRef.current) return;
    if (isOnline && !hasValidDriverCoords) {
      setIsOnline(false);
      return;
    }
    if (!effectiveDriverCoords && !isOnline) return;

    const syncDriverStatus = () => {
      ApiClient.post('/api/tracking/driver-status', {
        isOnline: isOnline && hasValidDriverCoords,
        latitude: effectiveDriverCoords?.lat ?? null,
        longitude: effectiveDriverCoords?.lng ?? null,
        heading: effectiveDriverCoords?.heading || 0,
        speedKmh: effectiveDriverCoords?.speedKmh || 0,
        vehicleTier: selectedTier,
      }).catch((err) => {
        if (err?.code === 'GPS_COORDS_REQUIRED') {
          setIsOnline(false);
          setShowManualGpsBox(true);
          showToast(err.message, 'warning');
        }
      });
    };

    syncDriverStatus();
    if (!isOnline || !hasValidDriverCoords) return;
    const heartbeat = setInterval(syncDriverStatus, 20000);
    return () => clearInterval(heartbeat);
  }, [isOnline, savedUpiCheck.valid, hasValidDriverCoords, effectiveDriverCoords, selectedTier, showToast]);

  // 3. Real-Time Broadcast Listener & Channel Sync (stable subscription without incomingOrder tear-down)
  useEffect(() => {
    const unsubscribe = dispatchRealtime.subscribe((event) => {
      if (!event) return;
      const activeModalOrder = incomingOrderRef.current;

      if (event.type === 'ORDER_BROADCAST') {
        const newOrder = event.order;
        if (
          isOnline &&
          newOrder &&
          normalizeVehicleType(newOrder.vehicle_type || newOrder.vehicleType) === selectedTier &&
          !declinedOrderIdsRef.current.has(newOrder.id) &&
          (!activeModalOrder || activeModalOrder.id !== newOrder.id)
        ) {
          setIncomingOrder(newOrder);
          alertSoundEngine.playIncomingOrderChime();
        }
        fetchRealOrders();
      }

      if (event.type === 'ORDER_ACCEPTED') {
        if (activeModalOrder && activeModalOrder.id === event.orderId) {
          if (event.driverId !== user?.id) {
            setIncomingOrder(null);
            showToast('This order was accepted by another driver.', 'warning');
          }
        }
        fetchRealOrders();
      }

      if (event.type === 'ORDER_CANCELLED') {
        if (activeModalOrder && activeModalOrder.id === event.orderId) {
          setIncomingOrder(null);
          showToast('Order was cancelled by the customer.', 'info');
        }
        fetchRealOrders();
      }

      if (event.type === 'WS_RECONNECTED') {
        fetchRealOrders();
      }
    });

    return () => {
      unsubscribe();
    };
  }, [isOnline, selectedTier, user?.id, fetchRealOrders, showToast]);

  // 4. Polling for pending broadcasts (fallback when online)
  useEffect(() => {
    if (!isOnline || !hasValidDriverCoords) {
      setIncomingOrder(null);
      return;
    }

    const checkPendingBroadcasts = async () => {
      try {
        const res = await dispatchRealtime.fetchPendingBroadcasts(effectiveDriverCoords);
        if (res.success && Array.isArray(res.data) && res.data.length > 0) {
          const activeModalOrder = incomingOrderRef.current;
          const eligible = res.data.find(
            (o) => o.status === 'pending' && !declinedOrderIdsRef.current.has(o.id)
          );
          if (eligible && (!activeModalOrder || activeModalOrder.id !== eligible.id)) {
            setIncomingOrder(eligible);
            alertSoundEngine.playIncomingOrderChime();
          }
        }
      } catch {
        // Non-fatal
      }
    };

    checkPendingBroadcasts();
    const interval = setInterval(checkPendingBroadcasts, 4000);
    return () => clearInterval(interval);
  }, [isOnline, hasValidDriverCoords, effectiveDriverCoords, selectedTier]);

  // Real stats sourced from server earnings summary with local completed fallback
  const stats = useMemo(() => {
    const completed = orders.filter((o) => o.status === 'delivered');
    if (earningsSummary) {
      return {
        netEarnings: Number(earningsSummary.netDriverEarningsRupees ?? earningsSummary.netEarningsRupees ?? 0),
        pendingSettlement: Number(earningsSummary.pendingSettlementRupees || 0),
        tripsCompleted: Number(earningsSummary.totalCompletedOrders ?? completed.length),
        rating: 5.0,
      };
    }
    const earnings = completed.reduce((acc, o) => acc + (o.total_price || 0), 0);
    return {
      netEarnings: earnings,
      pendingSettlement: 0,
      tripsCompleted: completed.length,
      rating: 5.0,
    };
  }, [orders, earningsSummary]);

  // Filter available pending cargo orders and driver's own active orders
  const availableOrders = useMemo(() => {
    if (!isOnline) return [];
    return orders.filter(
      (o) =>
        (o.status === 'pending' ||
          (['assigned', 'picked_up', 'in_transit'].includes(o.status) && o.driver_id === user?.id)) &&
        !declinedOrderIdsRef.current.has(o.id)
    );
  }, [isOnline, orders, user?.id]);

  // Atomic Order Acceptance Handler ("First-Accept Wins") or resume own active trip
  async function handleAcceptOrder(order) {
    if (!order?.id || isAccepting) return;

    if (order.driver_id && order.driver_id === user?.id) {
      setIncomingOrder(null);
      dispatch({ type: 'SET_ACTIVE_ORDER', payload: order });
      dispatch({ type: 'SET_PAGE', payload: 'driverOrderDetail' });
      return;
    }

    setIsAccepting(true);

    try {
      const result = await dispatchRealtime.acceptOrderAtomic(order.id);

      if (result.success && result.confirmed) {
        setIncomingOrder(null);
        dispatch({ type: 'SET_ACTIVE_ORDER', payload: result.data });
        dispatch({ type: 'SET_PAGE', payload: 'driverOrderDetail' });
      } else if (result.conflict) {
        setIncomingOrder(null);
        declinedOrderIdsRef.current.add(order.id);
        showToast(result.error || 'This order was accepted by another driver.', 'warning');
        fetchRealOrders();
      }
    } catch (err) {
      if (err.statusCode === 409 || err.message?.includes('already accepted')) {
        setIncomingOrder(null);
        declinedOrderIdsRef.current.add(order.id);
        showToast('This order was accepted by another driver.', 'warning');
      } else {
        alert(`Acceptance Failed: ${err.message}`);
      }
    } finally {
      setIsAccepting(false);
    }
  }

  // Decline Order: Dismisses locally for this driver without cancelling for others
  function handleDeclineOrder(orderId) {
    if (orderId) {
      declinedOrderIdsRef.current.add(orderId);
    }
    setIncomingOrder(null);
    showToast('Order dismissed. Still waiting for next dispatch.', 'info');
  }

  return (
    <div className="min-h-dvh bg-slate-50 flex flex-col select-none relative">
      {/* Toast Notification Banner */}
      {notificationToast && (
        <div className="fixed top-4 right-4 z-[10001] max-w-sm w-full bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-2xl border border-slate-700 flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2">
            {notificationToast.type === 'warning' ? (
              <AlertTriangle className="w-5 h-5 text-amber-400 flex-shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-blue-400 flex-shrink-0" />
            )}
            <span className="text-xs font-semibold">{notificationToast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotificationToast(null)}
            className="p-1 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* High-Priority Incoming Ride Pop-Up Card (Layered at z-index: 9999) */}
      {incomingOrder && (
        <div className="fixed inset-0 z-[9999] bg-[#0F172A]/80 flex items-center justify-center p-4">
          <div className="bg-white rounded-[20px] max-w-md w-full shadow-[0_8px_24px_rgba(15,23,42,0.16)] border border-[#E2E8F0] overflow-hidden">
            {/* Pop-up Header */}
            <div className="bg-[#0F172A] text-white px-5 py-4 flex items-center justify-between border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-[12px] bg-[#FF7A00] text-[#0F172A]">
                  <Bell className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold tracking-tight">New Incoming Dispatch</h3>
                  <p className="text-[11px] text-slate-300 font-medium tabular-nums">
                    Order ID: #{incomingOrder.id.slice(0, 10)}
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-[#FF7A00] text-[#0F172A] font-semibold text-xs">
                Live Broadcast
              </span>
            </div>

            {/* Pop-up Body */}
            <div className="p-5 space-y-4">
              {/* Earnings & Pricing Highlight */}
              <div className="flex items-center justify-between p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
                <div>
                  <span className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider block">
                    Estimated Net Fare
                  </span>
                  <span className="text-2xl font-black text-emerald-700 font-mono">
                    ₹{incomingOrder.total_price || incomingOrder.totalPrice || 0}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                    Required Fleet Tier
                  </span>
                  <span className="text-xs font-bold text-slate-800 uppercase font-mono">
                    {(incomingOrder.vehicle_type || incomingOrder.vehicleType || 'cargo').replace(/_/g, ' ')}
                  </span>
                </div>
              </div>

              {/* Customer Details */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Customer Partner
                  </span>
                  <span className="font-bold text-slate-800 text-sm">
                    {incomingOrder.customerName || incomingOrder.customer_name || 'Customer'}
                  </span>
                  <span className="text-[11px] text-slate-500 block font-mono">
                    {maskPhone(incomingOrder.customerPhone || incomingOrder.customer_phone)}
                  </span>
                </div>
                {incomingOrder.customerPhone && (
                  <a
                    href={`tel:${String(incomingOrder.customerPhone).replace(/\s/g, '')}`}
                    className="p-2 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 transition-colors"
                    title="Call Customer"
                  >
                    <Phone className="w-4 h-4" />
                  </a>
                )}
              </div>

              {/* Route & Distance Details */}
              <div className="space-y-2 text-xs">
                <div className="flex items-start gap-2.5">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 mt-1 flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Pickup Address
                    </span>
                    <p className="font-semibold text-slate-800 leading-snug">
                      {formatLocationAddress(incomingOrder.pickup_address ?? incomingOrder.pickupAddress) || 'Pickup Location'}
                    </p>
                    {incomingOrder.driverToPickupDistanceKm != null && (
                      <span className="text-[10px] font-bold text-emerald-600 font-mono mt-0.5 inline-block">
                        {incomingOrder.driverToPickupDistanceKm} km from your current GPS
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-start gap-2.5">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-500 mt-1 flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                      Drop-Off Destination
                    </span>
                    <p className="font-semibold text-slate-800 leading-snug">
                      {formatLocationAddress(incomingOrder.drop_address ?? incomingOrder.dropAddress) || 'Drop Destination'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Cargo & Transit Specs */}
              <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-slate-100 text-center text-xs">
                <div>
                  <span className="text-[10px] text-slate-500 block">Cargo Weight</span>
                  <span className="font-bold text-slate-800">
                    {formatWeight(incomingOrder.weight_kg || incomingOrder.weightKg)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 block">Trip Road Distance</span>
                  <span className="font-bold text-slate-800 font-mono">
                    {incomingOrder.distance_km || incomingOrder.distanceKm || 0} km
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => handleDeclineOrder(incomingOrder.id)}
                  disabled={isAccepting}
                  className="py-3 px-4 rounded-xl border border-slate-300 hover:bg-slate-100 active:scale-95 text-slate-700 font-bold text-xs transition-all cursor-pointer"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => handleAcceptOrder(incomingOrder)}
                  disabled={isAccepting}
                  className="py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 disabled:opacity-50 text-white font-bold text-xs shadow-lg shadow-emerald-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isAccepting ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Locking Order...</span>
                    </>
                  ) : (
                    <span>Accept Order</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top Header */}
      <header className="bg-white border-b border-[#E2E8F0] sticky top-0 z-30">
        <div className="flex items-center justify-between px-4 py-3 max-w-7xl mx-auto w-full">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-[14px] bg-[#FF7A00] border border-[#0F172A] flex items-center justify-center text-[#0F172A] font-bold text-base">
              {driverName.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold text-[#0F172A] leading-tight">Driver Partner Portal</h1>
                <span className="px-2 py-0.5 rounded-full bg-[#FFF4E5] text-[10px] font-semibold text-[#0F172A] border border-[#0F172A]">
                  Active
                </span>
              </div>
              <p className="text-xs text-[#475569] font-medium">{driverName}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Live Drift-Free Clock */}
            <div className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-mono text-[#0F172A] font-semibold tabular-nums">
              <Clock className="w-3.5 h-3.5 text-[#FF7A00]" />
              <span>{formattedTime}</span>
            </div>

            {/* Online/Offline Toggle */}
            <button
              type="button"
              onClick={handleToggleOnline}
              className="flex items-center gap-2 cursor-pointer p-1 rounded-[12px] hover:bg-[#F8FAFC] transition-colors"
              aria-label={isOnline ? 'Go offline' : 'Go online'}
            >
              <span className={`text-xs font-bold ${isOnline ? 'text-[#10B981]' : 'text-[#475569]'}`}>
                {isOnline ? 'Online' : 'Offline'}
              </span>
              <div
                className={`relative w-12 h-6 rounded-full transition-colors duration-200 border ${
                  isOnline ? 'bg-[#10B981] border-[#0F172A]' : 'bg-[#E2E8F0] border-[#E2E8F0]'
                }`}
              >
                <div
                  className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform duration-200 ${
                    isOnline ? 'translate-x-6' : 'translate-x-0.5'
                  }`}
                />
              </div>
            </button>

            {/* Sign Out */}
            <button
              type="button"
              onClick={logout}
              className="p-2 rounded-[12px] text-[#475569] hover:text-[#EF4444] hover:bg-[#F8FAFC] border border-transparent hover:border-[#E2E8F0] transition-colors cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Body */}
      <main className="flex-1 overflow-y-auto max-w-7xl mx-auto w-full p-4 space-y-4">
        {/* Real Server-Side Driver UPI Account Verification & Payout Destination Card */}
        <DriverUpiVerificationCard onVerifiedToast={(msg) => showToast(msg, 'info')} />

        {/* Active Vehicle Tier Selector Card */}
        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-blue-600" />
                <span>My Active Vehicle Tier & Capacity</span>
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Select your actual vehicle class so customers searching that tier can match with you.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-bold font-mono self-start sm:self-auto">
              Max {CANONICAL_VEHICLE_TIERS[selectedTier]?.maxWeightKg || 20} kg
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {Object.values(CANONICAL_VEHICLE_TIERS).map((tier) => {
              const active = selectedTier === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => setSelectedTier(tier.id)}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-blue-300'
                  }`}
                >
                  <p className="text-xs font-bold leading-tight">{tier.shortName}</p>
                  <p className={`text-[10px] mt-0.5 font-mono ${active ? 'text-blue-100' : 'text-slate-500'}`}>
                    Up to {tier.maxWeightKg.toLocaleString()} kg
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Real Stats Section */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 flex items-center justify-between sm:block sm:text-center">
            <div>
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Net Settled Earnings</p>
              <p className="text-xl font-black text-emerald-600 font-mono">
                ₹{stats.netEarnings.toLocaleString('en-IN')}
              </p>
              {stats.pendingSettlement > 0 && (
                <p className="text-[10px] font-semibold text-amber-600 mt-0.5">
                  + ₹{stats.pendingSettlement.toLocaleString('en-IN')} pending payout
                </p>
              )}
            </div>
            {onOpenEarnings && (
              <button
                type="button"
                onClick={onOpenEarnings}
                className="sm:mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer"
              >
                <Wallet className="w-3 h-3" />
                <span>Earnings Ledger</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 text-center flex flex-col justify-center">
            <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Trips Completed</p>
            <p className="text-xl font-black text-slate-800 font-mono">{stats.tripsCompleted}</p>
          </div>
          <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 text-center flex flex-col justify-center">
            <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Fleet Rating</p>
            <div className="flex items-center justify-center gap-1">
              <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
              <p className="text-xl font-black text-amber-500 font-mono">{stats.rating.toFixed(1)}</p>
            </div>
          </div>
        </div>

        {/* Live GPS Status Bar */}
        <div className="bg-white rounded-2xl p-3 border border-slate-200 shadow-sm space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full ${hasValidDriverCoords ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'}`} />
              <span className="font-semibold text-slate-700">
                {effectiveDriverCoords
                  ? `GPS Telemetry Active: ${Number(effectiveDriverCoords.lat).toFixed(5)}, ${Number(effectiveDriverCoords.lng).toFixed(5)}${!driverCoords && manualDriverLocation ? ' (Hub Override)' : ''}`
                  : 'Waiting for hardware GPS coordinates — set location below to go Online'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowManualGpsBox((v) => !v)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                {showManualGpsBox ? 'Hide Location Picker' : 'Set City / Hub Location'}
              </button>
              <button
                type="button"
                onClick={fetchRealOrders}
                className="p-1 rounded-lg text-slate-400 hover:text-blue-600 transition-colors cursor-pointer"
                title="Refresh Orders"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingOrders ? 'animate-spin text-blue-600' : ''}`} />
              </button>
            </div>
          </div>

          {showManualGpsBox && (
            <div className="pt-2 border-t border-slate-100">
              <LocationSearchInput
                placeholder="Search your current city, area or standby hub..."
                value={manualDriverLocation}
                onSelect={(loc) => {
                  if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng))) {
                    setManualDriverLocation({
                      lat: Number(loc.lat),
                      lng: Number(loc.lng),
                      address: formatLocationAddress(loc.address, loc.name),
                    });
                    setShowManualGpsBox(false);
                    showToast('Hub coordinates updated. You can toggle Online now.', 'info');
                  }
                }}
              />
            </div>
          )}
        </div>

        {/* Active Cargo Dispatch Queue */}
        {isOnline ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                Live Cargo Requests
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-bold text-xs">
                {availableOrders.length} Available
              </span>
            </div>

            {availableOrders.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center shadow-sm">
                <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <h3 className="text-base font-bold text-slate-800">No Orders in Dispatch Queue</h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  0 shipments currently pending in your dispatch zone. You are online and ready to accept new bookings in real time.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {availableOrders.map((order) => (
                  <div
                    key={order.id}
                    className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3 hover:shadow-md transition-shadow"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2 text-xs">
                      <span className="font-mono font-bold text-slate-700">ID: #{order.id.slice(0, 12)}</span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold text-[10px] capitalize">
                        {order.status}
                      </span>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-start gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 mt-1 flex-shrink-0" />
                        <div>
                          <span className="text-[10px] font-bold text-slate-400 block uppercase">Pickup Location</span>
                          <span className="font-semibold text-slate-800">{shortenAddress(order.pickup_address)}</span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2">
                        <span className="w-2 h-2 rounded-full bg-red-500 mt-1 flex-shrink-0" />
                        <div>
                          <span className="text-[10px] font-bold text-slate-400 block uppercase">Drop Destination</span>
                          <span className="font-semibold text-slate-800">{shortenAddress(order.drop_address)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 bg-slate-50 p-2 rounded-xl text-center text-xs">
                      <div>
                        <span className="text-[10px] text-slate-400 block">Distance</span>
                        <span className="font-bold text-slate-700 font-mono">{order.distance_km || 0} km</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block">Weight</span>
                        <span className="font-bold text-slate-700">{formatWeight(order.weight_kg)}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-400 block">Vehicle</span>
                        <span className="font-bold text-slate-700 capitalize">{order.vehicle_type?.replace(/_/g, ' ')}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <div>
                        <span className="text-[10px] text-slate-400 block">Fare Payout</span>
                        <span className="text-xl font-black text-emerald-700 font-mono">₹{order.total_price || 0}</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleAcceptOrder(order)}
                        disabled={isAccepting}
                        className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-emerald-600/30 transition-all cursor-pointer"
                      >
                        {order.driver_id && order.driver_id === user?.id
                          ? 'Open Trip Details'
                          : 'Accept Shipment'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center shadow-sm">
            <div className="w-16 h-16 rounded-full bg-slate-100 flex items-center justify-center mx-auto mb-4 text-slate-400">
              <Truck className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-bold text-slate-800">You are currently Offline</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto mb-6">
              Switch your status to Online to start receiving live delivery dispatch notifications.
            </p>
            <button
              type="button"
              onClick={handleToggleOnline}
              className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-lg shadow-emerald-600/30 transition-transform active:scale-95 cursor-pointer"
            >
              {savedUpiCheck.valid ? 'Go Online Now' : 'Set PhonePe / UPI & Go Online'}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
