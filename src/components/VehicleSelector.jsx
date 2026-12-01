import React from 'react';
import { Clock, AlertCircle, RefreshCw } from 'lucide-react';
import { FLEET_OPTIONS } from '../data/fleetOptions.js';
import { calculateDeliveryQuote } from '../services/pricingService.js';

export { FLEET_OPTIONS };

function VehicleTierSvg({ tierNumber }) {
  if (tierNumber === 1) {
    return (
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <circle cx="9.5" cy="25" r="4.2" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
        <circle cx="9.5" cy="25" r="1.4" fill="#0F172A" />
        <circle cx="26.5" cy="25" r="4.2" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
        <circle cx="26.5" cy="25" r="1.4" fill="#0F172A" />
        <path d="M13 25H19L23.5 14H18" stroke="#0F172A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M23.5 14L26.5 25" stroke="#0F172A" strokeWidth="2" strokeLinecap="round" />
        <path d="M21 12H25.5" stroke="#0F172A" strokeWidth="2" strokeLinecap="round" />
        <rect x="6" y="10" width="9.5" height="7.5" rx="1.8" fill="#FF7A00" stroke="#0F172A" strokeWidth="2" />
        <path d="M8.5 13.5H13" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (tierNumber === 2) {
    return (
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M5 19.5L8.5 12H23L29.5 17.5V23.5H5V19.5Z" fill="#FFFFFF" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
        <path d="M18.5 12L23.5 17.5H14.5V12H18.5Z" fill="#FF7A00" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <path d="M9.5 17.5H14.5V12H11L9.5 17.5Z" fill="#FFEDD5" stroke="#0F172A" strokeWidth="1.75" strokeLinejoin="round" />
        <circle cx="11" cy="24.5" r="3.3" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
        <circle cx="24.5" cy="24.5" r="3.3" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
      </svg>
    );
  }
  return (
    <svg width="34" height="34" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="4" y="10.5" width="16" height="13" rx="1.8" fill="#FF7A00" stroke="#0F172A" strokeWidth="2" />
      <path d="M8 14.5H16M8 18.5H13" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M20 14H26.5L30.5 18.5V23.5H20V14Z" fill="#FFFFFF" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
      <path d="M22.5 16H26L28 18.5H22.5V16Z" fill="#FFEDD5" />
      <circle cx="10.5" cy="24.5" r="3.3" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
      <circle cx="25.5" cy="24.5" r="3.3" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
    </svg>
  );
}

export default function VehicleSelector({
  selectedTierId,
  onSelectTier,
  distanceKm = null,
  weightKg = null,
  quote = null,
  onConfirmBooking,
  isBooking = false,
  nearbyDriversCount = null,
  isSearchingDrivers = false,
  onRefreshDrivers = null,
}) {
  const selectedVehicle = FLEET_OPTIONS.find((v) => v.id === selectedTierId) || FLEET_OPTIONS[0];

  const hasValidRoute = distanceKm != null && distanceKm > 0;
  const hasValidWeight = weightKg != null && weightKg > 0;
  const hasRealDrivers = nearbyDriversCount === null || nearbyDriversCount > 0;
  const isReady = hasValidRoute && hasValidWeight && quote != null && !isSearchingDrivers && hasRealDrivers;

  const calculateEtaMinutes = (v) => {
    if (!hasValidRoute) return null;
    return Math.max(5, Math.ceil((distanceKm / v.speedKmh) * 60));
  };

  const activeEta = calculateEtaMinutes(selectedVehicle);

  return (
    <div className="w-full bg-white border-t border-[#E2E8F0] rounded-t-[20px] shadow-[0_-4px_16px_rgba(15,23,42,0.06)] p-4 sm:p-5 pointer-events-auto">
      {/* Header bar */}
      <div className="flex items-center justify-between mb-3 px-1">
        <div className="flex items-center gap-2">
          <span className="text-[18px] leading-6 font-bold text-[#0F172A] tracking-[-0.2px]">
            Choose vehicle
          </span>
          {hasValidRoute ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] border border-[#E2E8F0] tabular-nums">
              <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
              <span>{distanceKm.toFixed(1)} km</span>
              <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444]" />
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-full bg-[#F8FAFC] text-xs font-semibold text-[#475569] border border-[#E2E8F0]">
              Set route
            </span>
          )}
        </div>
        <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-xs font-semibold text-[#0F172A] tabular-nums">
          {hasValidWeight ? `${weightKg} kg` : '1–200 kg'}
        </span>
      </div>

      {/* Vehicle Tier Cards (Single-Click Interactive Selection) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mb-3.5" role="radiogroup" aria-label="Vehicle size">
        {FLEET_OPTIONS.map((tier) => {
          const isSelected = selectedTierId === tier.id;
          const isWeightExceeded = hasValidWeight && weightKg > tier.maxWeightKg;
          const eta = calculateEtaMinutes(tier);

          const tierQuote = hasValidRoute && hasValidWeight
            ? calculateDeliveryQuote({ distanceKm, weightKg, vehicleOrTier: tier.id })
            : null;

          return (
            <button
              key={tier.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-selected={isSelected}
              tabIndex={0}
              disabled={isWeightExceeded}
              onClick={() => onSelectTier(tier.id)}
              className={`relative rounded-[20px] p-3 text-left transition-colors duration-120 ease-out cursor-pointer flex flex-col justify-between shadow-[0_2px_8px_rgba(15,23,42,0.04)] ${
                isWeightExceeded
                  ? 'opacity-45 cursor-not-allowed border border-[#E2E8F0] bg-[#F8FAFC]'
                  : isSelected
                  ? 'border-2 border-[#0F172A] bg-[#FFF4E5]'
                  : 'border border-[#E2E8F0] bg-white hover:border-[#0F172A]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <div
                    className={`w-10 h-10 rounded-[12px] border border-[#E2E8F0] flex items-center justify-center ${
                      isSelected ? 'bg-white' : 'bg-[#F8FAFC]'
                    }`}
                  >
                    <VehicleTierSvg tierNumber={tier.tierNumber} />
                  </div>
                  {tier.tierNumber === 1 ? (
                    <span className="px-2 py-0.5 rounded-full bg-[#FF7A00] text-[#0F172A] text-[10px] font-semibold">
                      Fastest
                    </span>
                  ) : isSelected ? (
                    <span className="w-5 h-5 rounded-full bg-[#FF7A00] text-[#0F172A] border border-[#0F172A] flex items-center justify-center">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M20 6L9 17l-5-5" />
                      </svg>
                    </span>
                  ) : null}
                </div>

                <div className="font-semibold text-sm text-[#0F172A] leading-tight">{tier.name}</div>
                <div className="text-xs text-[#475569] mt-0.5 tabular-nums">
                  {isWeightExceeded ? (
                    <span className="text-[#EF4444] font-semibold flex items-center gap-0.5">
                      <AlertCircle className="w-3 h-3" /> Exceeds {tier.maxWeightKg} kg
                    </span>
                  ) : (
                    `Up to ${tier.maxWeightKg} kg`
                  )}
                </div>
              </div>

              <div className="mt-2.5 pt-2 border-t border-[#E2E8F0] flex items-baseline justify-between tabular-nums">
                <span className={`text-sm font-bold ${tierQuote ? 'text-[#0F172A]' : 'text-[#475569]'}`}>
                  {tierQuote ? `₹${tierQuote.totalPrice}` : '—'}
                </span>
                {eta != null && (
                  <span className="text-[11px] font-semibold text-[#475569] flex items-center gap-0.5">
                    <Clock className="w-3 h-3" />
                    {eta}m
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Zero Real Drivers Honest Banner */}
      {hasValidRoute && nearbyDriversCount === 0 && !isSearchingDrivers && (
        <div className="mb-3 p-3 rounded-[14px] bg-[#FFF4E5] border border-[#0F172A] flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[#0F172A]">
            <AlertCircle className="w-4 h-4 text-[#FF7A00] flex-shrink-0" />
            <span>
              <strong>0 available drivers:</strong> No online drivers available in or near this area right now.
            </span>
          </div>
          {onRefreshDrivers && (
            <button
              type="button"
              onClick={onRefreshDrivers}
              className="px-3 py-1.5 rounded-[10px] bg-[#0F172A] text-white font-semibold text-xs flex items-center gap-1 cursor-pointer flex-shrink-0 hover:opacity-90"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          )}
        </div>
      )}

      {/* Summary & Primary Stitch Blaze Orange CTA */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-[14px] p-3">
        <div className="flex items-center justify-between sm:justify-start gap-3 w-full sm:w-auto">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[#475569] flex items-center gap-2 flex-wrap tabular-nums">
              <span className="text-[#0F172A] font-bold">{selectedVehicle.name}</span>
              {hasValidWeight && <span>• {weightKg} kg</span>}
              {activeEta != null && (
                <span className="px-2 py-0.5 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] text-[11px] font-semibold">
                  {activeEta} min ETA
                </span>
              )}
              {nearbyDriversCount != null && nearbyDriversCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#E2E8F0] text-[#0F172A] text-[11px] font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                  {nearbyDriversCount} nearby
                </span>
              )}
            </div>

            <div className="text-base font-bold text-[#0F172A] flex items-baseline gap-2 flex-wrap tabular-nums mt-0.5">
              {quote && hasValidRoute && hasValidWeight ? (
                <>
                  <span>₹{quote.totalPrice}</span>
                  <span className="text-xs font-normal text-[#475569]">
                    Pay via UPI after delivery • Base ₹{quote.baseFare} + Dist ₹{quote.distanceFare}
                  </span>
                </>
              ) : (
                <span className="text-[#475569] text-xs font-normal">
                  {!hasValidRoute
                    ? 'Select pickup & drop-off points'
                    : !hasValidWeight
                    ? 'Set shipment weight (1–200 kg) to calculate fare'
                    : 'Calculating live route...'}
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onConfirmBooking}
          disabled={!isReady || isBooking}
          className={`w-full sm:w-auto min-h-[50px] px-6 py-2.5 rounded-[14px] font-semibold text-sm transition-colors duration-120 ease-out flex items-center justify-center gap-2 tabular-nums ${
            isReady && !isBooking
              ? 'bg-[#FF7A00] hover:brightness-95 active:scale-[0.99] text-[#0F172A] cursor-pointer'
              : 'bg-[#E2E8F0] text-[#475569] cursor-not-allowed'
          }`}
        >
          <span>
            {isBooking
              ? 'Dispatching...'
              : isSearchingDrivers
              ? 'Finding Nearby Drivers...'
              : nearbyDriversCount === 0 && hasValidRoute
              ? 'No Online Drivers Nearby'
              : !isReady
              ? 'Select Route & Weight →'
              : `Confirm ${selectedVehicle.name} (₹${quote.totalPrice}) →`}
          </span>
        </button>
      </div>
    </div>
  );
}
