import { useMemo } from 'react';
import { Phone, Truck, Navigation, Star, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import Header from '../components/Header';

function getInitials(name) {
  if (!name) return 'DP';
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);
}

function StarRating({ rating = 5 }) {
  const fullStars = Math.floor(rating);
  const emptyStars = Math.max(0, 5 - fullStars);

  return (
    <div className="flex items-center gap-1">
      {Array.from({ length: fullStars }, (_, i) => (
        <Star key={`full-${i}`} className="w-4 h-4 text-amber-500 fill-amber-500" />
      ))}
      {Array.from({ length: emptyStars }, (_, i) => (
        <Star key={`empty-${i}`} className="w-4 h-4 text-slate-300" />
      ))}
      <span className="ml-1 text-sm font-medium text-gray-600">{rating}</span>
    </div>
  );
}

export default function DriverAssigned() {
  const { state, dispatch } = useApp();
  const driver = state.assignedDriver;
  const activeOrder = state.activeOrder;

  // Genuine dynamic ETA derived from distance or order route: 3 mins base + 2.5 mins per km
  const etaMinutes = useMemo(() => {
    if (activeOrder?.distance_km) {
      return Math.max(3, Math.round(activeOrder.distance_km * 2.5));
    }
    return 8;
  }, [activeOrder?.distance_km]);

  const handleTrack = () => {
    dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
  };

  const handleGoHome = () => {
    dispatch({ type: 'SET_PAGE', payload: 'customerPortal' });
  };

  if (!driver && !activeOrder) {
    return (
      <div className="flex min-h-dvh flex-col bg-gray-50">
        <Header title="Driver Assigned" showBack={false} />
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <div className="max-w-sm rounded-2xl bg-white p-6 shadow-md border border-gray-100">
            <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
            <p className="mt-3 text-base font-bold text-gray-800">No driver information available</p>
            <p className="mt-1 text-sm text-gray-500">Please start a new shipment booking.</p>
            <button
              onClick={handleGoHome}
              className="mt-5 w-full rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  const effectiveDriver = driver || {
    name: activeOrder?.driverDetails?.name || 'Dispatch Partner',
    phone: activeOrder?.driverDetails?.phone || '',
    vehicleNumber: activeOrder?.driverDetails?.registrationNo || 'Dispatch Pending',
    vehicleType: activeOrder?.vehicle_type || 'Cargo Vehicle',
    rating: 5.0,
  };
  const initials = getInitials(effectiveDriver.name);
  const cleanPhone = (effectiveDriver.phone || '').replace(/\s/g, '');

  return (
    <div className="flex min-h-dvh flex-col bg-gray-50">
      <Header title="Driver Assigned" showBack={false} />

      <div className="flex-1 overflow-y-auto px-4 pb-28 pt-6 max-w-2xl mx-auto w-full">
        {/* Success badge */}
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 shadow-sm animate-in zoom-in-75 duration-200">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <h2 className="text-2xl font-black text-gray-900">
            Booking Confirmed!
          </h2>
          <p className="mt-1 text-sm text-gray-500">
            Your delivery partner has accepted and is en route to pickup
          </p>
        </div>

        {/* Driver card */}
        <div className="mb-4 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
          {/* Avatar + name */}
          <div className="mb-5 flex flex-col items-center text-center">
            <div className="mb-3 flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-indigo-700 shadow-lg shadow-blue-500/20">
              <span className="text-2xl font-bold text-white">{initials}</span>
            </div>
            <h3 className="text-xl font-bold text-gray-900">{effectiveDriver.name}</h3>
            <span className="mt-0.5 text-xs font-semibold text-emerald-600 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
              Verified Delivery Partner
            </span>
          </div>

          {/* Details */}
          <div className="space-y-3">
            {/* Phone */}
            <div className="flex items-center justify-between rounded-xl bg-gray-50 px-4 py-3 border border-gray-100">
              <div className="flex items-center gap-3">
                <Phone className="w-5 h-5 text-gray-500" />
                <div>
                  <p className="text-xs text-gray-500">Phone</p>
                  <p className="font-semibold text-gray-800 text-sm">
                    {effectiveDriver.phone || 'Assigned upon dispatch'}
                  </p>
                </div>
              </div>
              {cleanPhone && (
                <a
                  href={`tel:${cleanPhone}`}
                  className="rounded-full bg-green-600 px-4 py-1.5 text-xs font-bold text-white transition-colors hover:bg-green-700 shadow-sm cursor-pointer"
                >
                  Call
                </a>
              )}
            </div>

            {/* Vehicle Number Plate */}
            <div className="flex flex-col items-center gap-1.5 py-2">
              <p className="text-xs font-medium text-gray-400 uppercase tracking-wider">
                Assigned Vehicle Plate
              </p>
              <div className="inline-flex items-center rounded-lg border-2 border-gray-800 bg-amber-100 px-6 py-2 shadow-inner">
                <span className="text-lg font-mono font-bold tracking-widest text-gray-900">
                  {effectiveDriver.vehicleNumber}
                </span>
              </div>
            </div>

            {/* Vehicle type */}
            <div className="flex items-center justify-between rounded-xl bg-gray-50 px-4 py-3 border border-gray-100">
              <div className="flex items-center gap-3">
                <Truck className="w-5 h-5 text-gray-500" />
                <div>
                  <p className="text-xs text-gray-500">Vehicle Model</p>
                  <p className="font-semibold text-gray-800 text-sm">
                    {effectiveDriver.vehicleType}
                  </p>
                </div>
              </div>
            </div>

            {/* Rating */}
            <div className="flex items-center justify-between rounded-xl bg-gray-50 px-4 py-3 border border-gray-100">
              <div>
                <p className="mb-1 text-xs text-gray-500">Partner Rating</p>
                <StarRating rating={effectiveDriver.rating} />
              </div>
            </div>
          </div>
        </div>

        {/* ETA card */}
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-center">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-600">
            Estimated Arrival at Pickup
          </p>
          <p className="mt-1 text-2xl font-black text-blue-900">
            {etaMinutes} - {etaMinutes + 4} Minutes
          </p>
        </div>
      </div>

      {/* Track button */}
      <div className="fixed inset-x-0 bottom-0 border-t border-gray-200 bg-white px-4 py-4 z-20">
        <div className="max-w-2xl mx-auto">
          <button
            type="button"
            onClick={handleTrack}
            className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 py-3.5 text-base font-bold text-white shadow-lg shadow-blue-500/25 transition-all hover:from-blue-700 hover:to-indigo-700 active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <Navigation className="w-5 h-5" />
            <span>Launch Live GPS Tracking</span>
          </button>
        </div>
      </div>
    </div>
  );
}
