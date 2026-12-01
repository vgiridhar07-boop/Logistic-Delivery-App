import { useState, useEffect, useRef } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  RotateCw,
  Loader2,
  X,
  AlertTriangle,
  FlaskConical,
  CreditCard,
  RefreshCw,
} from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';

export default function MarketplaceCheckoutModal({
  orderId,
  amountRupees,
  onClose,
  onPaymentSuccess,
}) {
  const [config, setConfig] = useState(null);
  const [payment, setPayment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const idempotencyKeyRef = useRef(`mp_ui_${orderId}_${Date.now()}`);

  useEffect(() => {
    let mounted = true;

    async function initCheckout() {
      setLoading(true);
      setError('');
      try {
        const cfgRes = await ApiClient.get('/api/payments/marketplace/config');
        if (!mounted) return;
        if (cfgRes?.success) setConfig(cfgRes.data);

        const initRes = await ApiClient.post(
          '/api/payments/marketplace/initiate',
          { order_id: orderId },
          { headers: { 'Idempotency-Key': idempotencyKeyRef.current } }
        );
        if (!mounted) return;
        if (initRes?.success && initRes.data) {
          setPayment(initRes.data);
        }
      } catch (err) {
        if (mounted) {
          setError(err.message || 'Unable to initialize SwiftLoad Checkout');
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }

    initCheckout();
    return () => {
      mounted = false;
    };
  }, [orderId]);

  const handleDemoAction = async (action) => {
    if (!payment?.gatewayOrderId || actionLoading) return;
    setActionLoading(true);
    setError('');
    setInfoMessage('');
    try {
      const res = await ApiClient.post('/api/payments/marketplace/demo-action', {
        gateway_order_id: payment.gatewayOrderId,
        action,
      });
      if (res?.success && res.data) {
        setPayment(res.data);
        if (res.data.paymentStatus === 'PAID') {
          if (action === 'SIMULATE_WEBHOOK_REPLAY') {
            setInfoMessage(
              res.idempotentReplay
                ? 'Duplicate webhook safely deduplicated (idempotent replay verified; zero double-credit).'
                : 'Signed webhook processed cleanly.'
            );
          }
          setTimeout(() => {
            if (onPaymentSuccess) onPaymentSuccess(res.data);
          }, action === 'SIMULATE_WEBHOOK_REPLAY' ? 1400 : 1000);
        } else if (res.data.paymentStatus === 'FAILED') {
          setInfoMessage('Simulated payment failure recorded cleanly. Retry checkout to initiate a new attempt.');
        }
      }
    } catch (err) {
      setError(err.message || 'Demo checkout action failed');
    } finally {
      setActionLoading(false);
    }
  };

  const handleRetryAfterFailure = async () => {
    if (actionLoading) return;
    setActionLoading(true);
    setError('');
    setInfoMessage('');
    try {
      idempotencyKeyRef.current = `mp_retry_${orderId}_${Date.now()}`;
      const res = await ApiClient.post(
        '/api/payments/marketplace/initiate',
        { order_id: orderId },
        { headers: { 'Idempotency-Key': idempotencyKeyRef.current } }
      );
      if (res?.success && res.data) {
        setPayment(res.data);
      }
    } catch (err) {
      setError(err.message || 'Could not start a new payment attempt');
    } finally {
      setActionLoading(false);
    }
  };

  const handleVerifyLiveStatus = async () => {
    if (!payment?.gatewayOrderId || actionLoading) return;
    setActionLoading(true);
    setError('');
    setInfoMessage('');
    try {
      const res = await ApiClient.post('/api/payments/marketplace/verify', {
        gateway_order_id: payment.gatewayOrderId,
      });
      if (res?.success && res.data) {
        setPayment(res.data);
        if (res.data.paymentStatus === 'PAID') {
          setTimeout(() => {
            if (onPaymentSuccess) onPaymentSuccess(res.data);
          }, 900);
        } else {
          setInfoMessage(`Current gateway status: ${res.data.paymentStatus}`);
        }
      }
    } catch (err) {
      setError(err.message || 'Server payment verification failed');
    } finally {
      setActionLoading(false);
    }
  };

  const handleLaunchCashfreeSdk = async () => {
    if (!payment?.paymentSessionId) return;
    setError('');
    try {
      if (typeof window !== 'undefined' && !window.Cashfree) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
          script.onload = resolve;
          script.onerror = () => reject(new Error('Failed to load Cashfree Web Checkout SDK'));
          document.head.appendChild(script);
        });
      }
      if (typeof window !== 'undefined' && window.Cashfree) {
        const cashfree = window.Cashfree({
          mode: config?.cashfreeEnv === 'production' ? 'production' : 'sandbox',
        });
        await cashfree.checkout({
          paymentSessionId: payment.paymentSessionId,
          redirectTarget: '_modal',
        });
        await handleVerifyLiveStatus();
      }
    } catch (err) {
      setError(err.message || 'Cashfree Checkout SDK error');
    }
  };

  const displayAmount = payment?.grossAmountRupees ?? amountRupees;
  const isDemoMode = payment ? payment.isDemo : config?.isDemo !== false;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-white rounded-[20px] shadow-2xl border border-[#E2E8F0] overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-[#0F172A] text-white p-5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-[12px] bg-[#FF7A00] text-[#0F172A] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-base tracking-tight">SwiftLoad Checkout</h3>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                    isDemoMode
                      ? 'bg-amber-400/20 text-amber-200 border-amber-400/40'
                      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  }`}
                >
                  {isDemoMode ? 'DEMO MODE' : 'CASHFREE LIVE'}
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Server-verified marketplace settlement
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close checkout"
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Amount Ribbon */}
        <div className="bg-[#F8FAFC] border-b border-[#E2E8F0] px-5 py-3.5 flex items-center justify-between tabular-nums">
          <div>
            <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
              Order Total
            </span>
            <span className="text-2xl font-bold text-[#0F172A]">₹{displayAmount}</span>
          </div>
          {payment && (
            <div className="text-right text-[11px] font-mono text-[#475569]">
              <span className="block">Status: <strong className="text-[#0F172A]">{payment.paymentStatus}</strong></span>
              <span className="block truncate max-w-[170px]">{payment.gatewayOrderId}</span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center text-slate-500 gap-3">
              <Loader2 className="w-8 h-8 animate-spin text-[#FF7A00]" />
              <p className="text-xs font-semibold text-[#0F172A]">Creating verified SwiftLoad payment session...</p>
            </div>
          ) : error ? (
            <div className="rounded-[14px] border border-red-200 bg-red-50 p-4 text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-red-600 mx-auto" />
              <p className="text-xs font-semibold text-red-800">{error}</p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-[10px] bg-red-600 text-white text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          ) : payment?.paymentStatus === 'PAID' ? (
            <div className="py-4 text-center space-y-4">
              <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div>
                <h4 className="text-lg font-bold text-[#0F172A]">Payment Verified</h4>
                <p className="text-xs text-[#475569] mt-1">
                  Funds accounted in SwiftLoad ledger ({isDemoMode ? 'Demo Simulation' : 'Cashfree PG'}).
                </p>
              </div>
              <div className="bg-[#F8FAFC] rounded-[14px] border border-[#E2E8F0] p-3.5 text-xs space-y-1.5 text-left tabular-nums">
                <div className="flex justify-between">
                  <span className="text-[#475569]">Gross Paid</span>
                  <span className="font-bold text-[#0F172A]">₹{payment.grossAmountRupees}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#475569]">Platform Fee ({(payment.commissionBps / 100).toFixed(1)}%)</span>
                  <span className="font-semibold text-[#0F172A]">₹{payment.commissionRupees}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#475569]">Driver Net Share</span>
                  <span className="font-bold text-emerald-700">₹{payment.driverShareRupees}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#475569]">Settlement Status</span>
                  <span className="font-mono font-semibold text-[#0F172A]">{payment.settlementStatus}</span>
                </div>
              </div>
              {isDemoMode && (
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => handleDemoAction('SIMULATE_WEBHOOK_REPLAY')}
                  className="w-full py-2.5 rounded-[12px] border border-[#E2E8F0] hover:border-[#0F172A] text-xs font-semibold text-[#0F172A] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>Simulate Webhook Replay (Test Idempotency)</span>
                </button>
              )}
              {infoMessage && (
                <p className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
                  {infoMessage}
                </p>
              )}
            </div>
          ) : payment?.paymentStatus === 'FAILED' ? (
            <div className="py-4 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
                <XCircle className="w-7 h-7" />
              </div>
              <div>
                <h4 className="text-base font-bold text-[#0F172A]">Payment Failed</h4>
                <p className="text-xs text-red-700 mt-1">{payment.failureReason || 'Transaction declined'}</p>
              </div>
              <button
                type="button"
                disabled={actionLoading}
                onClick={handleRetryAfterFailure}
                className="w-full py-3 rounded-[14px] bg-[#FF7A00] hover:brightness-95 text-[#0F172A] text-xs font-bold cursor-pointer"
              >
                {actionLoading ? 'Starting Retry Session...' : 'Retry Payment'}
              </button>
            </div>
          ) : isDemoMode ? (
            <div className="space-y-3">
              <div className="rounded-[14px] bg-[#FFF4E5] border border-[#0F172A] p-3.5 text-xs space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-[#0F172A]">
                  <FlaskConical className="w-4 h-4 text-[#FF7A00]" />
                  <span>Simulated Checkout (Demo Mode)</span>
                </div>
                <p className="text-[#475569] leading-relaxed">
                  Zero real money moves. Each action triggers server-side signed webhook verification, commission split ({(payment?.commissionBps || 1000) / 100}%), and driver ledger allocation.
                </p>
              </div>

              {infoMessage && (
                <div className="rounded-xl bg-slate-100 border border-slate-300 p-2.5 text-xs text-slate-700">
                  {infoMessage}
                </div>
              )}

              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleDemoAction('SIMULATE_SUCCESS')}
                className="w-full py-3 rounded-[14px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>Simulate UPI Success (₹{displayAmount})</span>
              </button>

              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleDemoAction('SIMULATE_FAILURE')}
                className="w-full py-2.5 rounded-[14px] border border-red-300 bg-red-50 hover:bg-red-100 text-red-800 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-4 h-4" />
                <span>Simulate Payment Failure</span>
              </button>

              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleDemoAction('SIMULATE_WEBHOOK_REPLAY')}
                className="w-full py-2.5 rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] bg-white text-[#0F172A] font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Simulate Webhook Replay</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-[14px] bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 text-xs space-y-1">
                <p className="font-bold text-[#0F172A]">Cashfree Payment Gateway Checkout</p>
                <p className="text-[#475569]">
                  Session: <span className="font-mono">{payment?.paymentSessionId}</span>
                </p>
              </div>

              {infoMessage && (
                <p className="text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-xl p-2.5">
                  {infoMessage}
                </p>
              )}

              <button
                type="button"
                disabled={actionLoading}
                onClick={handleLaunchCashfreeSdk}
                className="w-full py-3 rounded-[14px] bg-[#FF7A00] hover:brightness-95 text-[#0F172A] font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <CreditCard className="w-4 h-4" />
                <span>Pay ₹{displayAmount} via Cashfree Checkout</span>
              </button>

              <button
                type="button"
                disabled={actionLoading}
                onClick={handleVerifyLiveStatus}
                className="w-full py-2.5 rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] text-xs font-semibold text-[#0F172A] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${actionLoading ? 'animate-spin' : ''}`} />
                <span>Verify Payment Status with Server</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
