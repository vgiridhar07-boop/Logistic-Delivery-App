import { useState, useEffect } from 'react';
import { Smartphone, CreditCard, Wallet, Truck, Lock } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { ApiClient } from '../services/apiClient';
import Header from '../components/Header';
import MarketplaceCheckoutModal from '../components/payment/MarketplaceCheckoutModal';
import CardTokenCheckoutPanel from '../components/payments/CardTokenCheckoutPanel';
import { rupeesToMinorInt } from '../services/hostedVaultClient';
import { JOB_STATUSES, deriveJobStatus } from '../utils/upiValidation.js';
import { CANONICAL_VEHICLE_TIERS, normalizeVehicleType } from '../data/canonicalVehicles.js';
import { calculateDeliveryQuote } from '../services/pricingService.js';
import { formatLocationAddress } from '../services/locationSearchService.js';

const PAYMENT_METHODS = [
  { id: 'upi', label: 'UPI / Marketplace Checkout', icon: Smartphone },
  { id: 'card', label: 'Credit / Debit Card', icon: CreditCard },
  { id: 'wallet', label: 'SwiftLoad Wallet', icon: Wallet },
];

export default function Payment() {
  const { state, dispatch } = useApp();
  const [paymentMethod, setPaymentMethod] = useState('upi');
  const [isProcessing, setIsProcessing] = useState(false);
  const [showUpiModal, setShowUpiModal] = useState(false);
  const [showCardModal, setShowCardModal] = useState(false);
  const [walletSummary, setWalletSummary] = useState(null);

  useEffect(() => {
    ApiClient.get('/api/payments/wallet')
      .then((res) => {
        if (res?.success && res.data) setWalletSummary(res.data);
      })
      .catch(() => {});
  }, []);

  const activeOrder = state.activeOrder;
  const jobStatus = deriveJobStatus(activeOrder);
  const canPayOrder =
    Boolean(activeOrder?.id) &&
    Boolean(activeOrder?.driver_id) &&
    [JOB_STATUSES.COMPLETED, JOB_STATUSES.PAYMENT_PENDING].includes(jobStatus);

  const canonicalTierKey = normalizeVehicleType(
    activeOrder?.vehicle_type || state.selectedVehicle?.id || state.selectedVehicle?.name
  );
  const canonicalVehicle = CANONICAL_VEHICLE_TIERS[canonicalTierKey] || CANONICAL_VEHICLE_TIERS.tier_1_bike;
  const distanceKm = Number(activeOrder?.distance_km || state.distance || 0);
  const weightKg = Number(activeOrder?.weight_kg || state.weight || 0);
  const serverQuote =
    distanceKm > 0 && weightKg > 0
      ? calculateDeliveryQuote({ distanceKm, weightKg, vehicleOrTier: canonicalTierKey })
      : null;

  const totalAmount = Number(
    activeOrder?.total_price || state.totalPrice || serverQuote?.totalPrice || canonicalVehicle.baseFare
  );
  const transportCharge = serverQuote
    ? serverQuote.baseFare + serverQuote.distanceFare
    : Math.max(0, totalAmount - (serverQuote?.weightFare || 0));
  const weightSurcharge = serverQuote?.weightFare || 0;
  const residualAdjustment = Math.max(0, totalAmount - transportCharge - weightSurcharge);

  if (!canPayOrder) {
    return (
      <div className="flex min-h-dvh flex-col bg-gray-50">
        <Header
          title="Payment Locked"
          onBack={() => dispatch({ type: 'SET_PAGE', payload: activeOrder ? 'liveTracking' : 'customerPortal' })}
          showBack={true}
        />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-slate-900">Payment Available Only After Ride Completion</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              {jobStatus === JOB_STATUSES.PAID
                ? 'This order has already been paid.'
                : 'A driver must accept and complete your ride/delivery before payment opens.'}
            </p>
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_PAGE', payload: activeOrder ? 'liveTracking' : 'customerPortal' })}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
            >
              {activeOrder ? 'Return to Live Tracking' : 'Back to Customer Portal'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleConfirm = async () => {
    if (isProcessing || !canPayOrder) return;
    setIsProcessing(true);

    try {
      if (paymentMethod === 'upi') {
        setShowUpiModal(true);
      } else if (paymentMethod === 'card') {
        setShowCardModal(true);
      } else if (paymentMethod === 'wallet') {
        const walRes = await ApiClient.post('/api/payments/wallet/pay', {
          order_id: activeOrder.id,
        });
        if (walRes?.success && walRes.data) {
          setWalletSummary(walRes.data.wallet || null);
          dispatch({ type: 'SET_ORDER_STATUS', payload: 'PAID' });
          dispatch({
            type: 'SET_ACTIVE_ORDER',
            payload: { ...activeOrder, job_status: 'PAID', payment_status: 'PAID' },
          });
          dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
        }
      }
    } catch (err) {
      alert(`Payment failed: ${err.message}`);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-gray-50">
      <Header
        title="Payment & Checkout"
        onBack={
          isProcessing
            ? undefined
            : () => dispatch({ type: 'SET_PAGE', payload: activeOrder ? 'liveTracking' : 'customerPortal' })
        }
        showBack={!isProcessing}
      />

      <div className="flex-1 overflow-y-auto px-4 pb-28 pt-4 max-w-2xl mx-auto w-full">
        {/* Order summary */}
        <div className="mb-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Order Summary
          </h2>

          <div className="space-y-2.5 text-sm">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 text-green-500">●</span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-gray-500">Pickup</p>
                <p className="truncate font-medium text-gray-800">
                  {formatLocationAddress(state.pickup?.address || activeOrder?.pickup_address, 'Not set')}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2">
              <span className="mt-0.5 text-red-500">●</span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-gray-500">Drop</p>
                <p className="truncate font-medium text-gray-800">
                  {formatLocationAddress(state.drop?.address || activeOrder?.drop_address, 'Not set')}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-gray-100 pt-2">
              <span className="text-gray-500">Distance</span>
              <span className="font-medium text-gray-800">
                {distanceKm} km
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-gray-500">Goods Weight</span>
              <span className="font-medium text-gray-800">
                {weightKg} kg
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-gray-500">Selected Vehicle</span>
              <span className="font-medium text-gray-800 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-blue-600" />
                <span>{canonicalVehicle.name}</span>
              </span>
            </div>
          </div>
        </div>

        {/* Price breakdown */}
        <div className="mb-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Price Breakdown
          </h2>

          <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-gray-600">Base & Distance Transport Charge</span>
                <p className="text-xs text-gray-400">
                  ₹{canonicalVehicle.baseFare} base + ₹{canonicalVehicle.perKmRate}
                  /km × {distanceKm} km
                </p>
              </div>
              <span className="font-medium text-gray-700">
                ₹{transportCharge}
              </span>
            </div>

            {weightSurcharge > 0 && (
              <div className="flex items-center justify-between text-xs text-gray-600 pt-1">
                <span>Cargo Weight Surcharge ({weightKg} kg)</span>
                <span className="font-medium text-gray-700">
                  + ₹{weightSurcharge}
                </span>
              </div>
            )}

            {residualAdjustment > 0 && (
              <div className="flex items-center justify-between text-xs text-gray-500 pt-1">
                <span>Service Adjustments</span>
                <span className="font-medium text-gray-600">
                  + ₹{residualAdjustment}
                </span>
              </div>
            )}

            <div className="border-t border-gray-100 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-base font-bold text-gray-800">
                  Total Payable
                </span>
                <span className="text-xl font-bold text-blue-600">
                  ₹{totalAmount}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Payment methods */}
        <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Select Payment Method
          </h2>

          <div className="space-y-2">
            {PAYMENT_METHODS.map((method) => (
              <label
                key={method.id}
                className={`flex cursor-pointer items-center gap-3 rounded-lg border-2 px-4 py-3 transition-all ${
                  paymentMethod === method.id
                    ? 'border-blue-500 bg-blue-50/70 shadow-sm'
                    : 'border-gray-200 hover:border-gray-300'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value={method.id}
                  checked={paymentMethod === method.id}
                  onChange={() => setPaymentMethod(method.id)}
                  className="h-4 w-4 border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <method.icon className="w-5 h-5 text-gray-600 flex-shrink-0" />
                <span
                  className={`text-sm font-medium flex-1 ${
                    paymentMethod === method.id
                      ? 'text-blue-700 font-semibold'
                      : 'text-gray-700'
                  }`}
                >
                  {method.label}
                </span>
                {method.id === 'wallet' && walletSummary && (
                  <span className="text-xs font-semibold text-slate-600 tabular-nums">
                    Bal: ₹{walletSummary.balanceRupees}
                  </span>
                )}
              </label>
            ))}
          </div>
          {paymentMethod === 'wallet' && walletSummary && walletSummary.balanceRupees < totalAmount && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span>Wallet balance (₹{walletSummary.balanceRupees}) is below ₹{totalAmount}.</span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const topRes = await ApiClient.post('/api/payments/wallet/topup', {
                      amount_rupees: Math.max(500, Math.ceil(totalAmount - walletSummary.balanceRupees + 100)),
                    });
                    if (topRes?.success && topRes.data) setWalletSummary(topRes.data);
                  } catch (err) {
                    alert(err.message || 'Top-up unavailable');
                  }
                }}
                className="px-2.5 py-1 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer flex-shrink-0"
              >
                Add Funds
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Confirm button */}
      <div className="fixed inset-x-0 bottom-0 border-t border-gray-200 bg-white px-4 py-4 z-20">
        <div className="max-w-2xl mx-auto">
          <button
            type="button"
            disabled={isProcessing}
            onClick={handleConfirm}
            className={`flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-base font-bold transition-all cursor-pointer ${
              isProcessing
                ? 'cursor-wait bg-blue-400 text-white'
                : 'bg-blue-600 text-white shadow-lg shadow-blue-200 hover:bg-blue-700 active:scale-[0.98]'
            }`}
          >
            {isProcessing ? (
              <>
                <svg
                  className="h-5 w-5 animate-spin"
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
                Processing Payment...
              </>
            ) : (
              <>Complete Payment • ₹{totalAmount}</>
            )}
          </button>
        </div>
      </div>

      {/* Server-Verified Marketplace Checkout Modal */}
      {showUpiModal && activeOrder && (
        <MarketplaceCheckoutModal
          orderId={activeOrder.id}
          amountRupees={totalAmount}
          onClose={() => setShowUpiModal(false)}
          onPaymentSuccess={(receipt) => {
            setShowUpiModal(false);
            dispatch({ type: 'SET_ORDER_STATUS', payload: 'PAID' });
            dispatch({
              type: 'SET_ACTIVE_ORDER',
              payload: { ...activeOrder, job_status: 'PAID', payment_status: 'PAID', receipt },
            });
            dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
          }}
        />
      )}

      {/* PCI-Isolated Hosted Card Token Checkout Modal */}
      {showCardModal && activeOrder && (
        <CardTokenCheckoutPanel
          orderId={activeOrder.id}
          amountMinor={rupeesToMinorInt(totalAmount)}
          currency="INR"
          onCancel={() => setShowCardModal(false)}
          onPaymentSuccess={async (paymentReceipt) => {
            try {
              const settleRes = await ApiClient.post(`/api/orders/${activeOrder.id}/settle-card`, {
                paymentIntentId: paymentReceipt.id,
              });
              setShowCardModal(false);
              dispatch({ type: 'SET_ORDER_STATUS', payload: 'PAID' });
              dispatch({
                type: 'SET_ACTIVE_ORDER',
                payload: {
                  ...(settleRes?.data || activeOrder),
                  job_status: 'PAID',
                  payment_status: 'PAID',
                  paymentReceipt,
                },
              });
              dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
            } catch (err) {
              alert(`Card payment authorized, but order update failed: ${err.message}`);
            }
          }}
        />
      )}
    </div>
  );
}
