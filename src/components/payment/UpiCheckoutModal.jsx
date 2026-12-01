import { useState, useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import {
  ShieldCheck,
  Smartphone,
  QrCode,
  Send,
  Clock,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Copy,
  Check,
  Lock,
  ArrowRight,
  ExternalLink,
  ChevronRight,
  Loader2,
  X,
  Sparkles,
} from 'lucide-react';
import { encryptZeroKnowledgePayload } from '../../services/upiCryptoService.js';
import { ApiClient } from '../../services/apiClient.js';

const isMobileDevice = () => {
  if (typeof window === 'undefined') return false;
  return (
    /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
    ('ontouchstart' in window && window.innerWidth < 768)
  );
};

const VPA_HANDLE_PRESETS = [
  '@okaxis',
  '@okhdfcbank',
  '@okicici',
  '@oksbi',
  '@ybl',
  '@ibl',
  '@paytm',
  '@upi',
  '@apl',
  '@cred',
];

const POPULAR_UPI_APPS = [
  { id: 'gpay', name: 'Google Pay', color: 'from-blue-500 to-emerald-500', logo: 'GPay' },
  { id: 'phonepe', name: 'PhonePe', color: 'from-purple-600 to-indigo-700', logo: 'PhonePe' },
  { id: 'paytm', name: 'Paytm', color: 'from-sky-500 to-blue-700', logo: 'Paytm' },
  { id: 'bhim', name: 'BHIM UPI', color: 'from-orange-500 to-green-600', logo: 'BHIM' },
  { id: 'cred', name: 'CRED Pay', color: 'from-slate-900 to-slate-700', logo: 'CRED' },
  { id: 'amazonpay', name: 'Amazon Pay', color: 'from-amber-500 to-orange-600', logo: 'Amazon' },
  { id: 'whatsapp', name: 'WhatsApp', color: 'from-emerald-500 to-green-600', logo: 'WhatsApp' },
  { id: 'universal', name: 'Any UPI App', color: 'from-blue-600 to-indigo-600', logo: 'UPI' },
];

export default function UpiCheckoutModal({
  orderId,
  amountRupees,
  amountCents,
  driverDetails = null,
  onClose,
  onPaymentSuccess,
}) {
  const [activeTab, setActiveTab] = useState(() => (isMobileDevice() ? 'intent' : 'qr')); // 'qr' | 'intent' | 'collect'
  const [transaction, setTransaction] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Collect tab state
  const [vpaUsername, setVpaUsername] = useState('');
  const [selectedHandle, setSelectedHandle] = useState('@okaxis');
  const [collectLoading, setCollectLoading] = useState(false);
  const [collectMessage, setCollectMessage] = useState('');

  // Timer & Expiration state (5 minutes = 300 seconds)
  const [secondsRemaining, setSecondsRemaining] = useState(300);
  const [isExpired, setIsExpired] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedVpa, setCopiedVpa] = useState(false);
  const [isConfirmingPaid, setIsConfirmingPaid] = useState(false);

  // App Switch Return & Verification Burst state
  const [hasLaunchedIntent, setHasLaunchedIntent] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isSimulating, setIsSimulating] = useState(false);

  // Status state: 'INITIATED' | 'AWAITING_USER_APPROVAL' | 'PROCESSING_AT_BANK' | 'CAPTURED' | 'FAILED' | 'EXPIRED'
  const [paymentStatus, setPaymentStatus] = useState('INITIATED');
  const [receiptData, setReceiptData] = useState(null);

  const eventSourceRef = useRef(null);
  const burstIntervalRef = useRef(null);
  const isMountedRef = useRef(true);
  const statusRef = useRef(paymentStatus);
  const expiredRef = useRef(isExpired);
  const successTimerRef = useRef(null);
  const successDispatchedRef = useRef(false);

  statusRef.current = paymentStatus;
  expiredRef.current = isExpired;

  const notifySuccessOnce = (data, delayMs = 1500) => {
    if (!onPaymentSuccess || successDispatchedRef.current) return;
    successDispatchedRef.current = true;
    successTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) onPaymentSuccess(data);
    }, delayMs);
  };

  // 1. Initiate Transaction on Mount
  useEffect(() => {
    isMountedRef.current = true;
    let isMounted = true;

    async function init() {
      setLoading(true);
      setError('');
      try {
        const idempotencyKey = `idemp_${orderId}_${Date.now()}`;
        const res = await ApiClient.post(
          '/api/v1/payments/upi/initiate',
          {
            order_id: orderId,
            amount_cents: amountCents || Math.round(Number(amountRupees) * 100),
          },
          {
            headers: {
              'Idempotency-Key': idempotencyKey,
              'X-Request-Timestamp': Date.now().toString(),
            },
          }
        );

        if (res.success && res.data && isMounted) {
          const txn = res.data;
          setTransaction(txn);
          setPaymentStatus(txn.status || 'INITIATED');

          // Generate high-resolution scannable QR Code data URL
          const qrUrl = await QRCode.toDataURL(txn.upiIntentUri, {
            errorCorrectionLevel: 'H',
            margin: 2,
            width: 320,
            color: {
              dark: '#0F172A',
              light: '#FFFFFF',
            },
          });
          if (!isMounted) return;
          setQrDataUrl(qrUrl);

          // Calculate remaining seconds
          const expTime = new Date(txn.expiresAt).getTime();
          const remSecs = Math.max(0, Math.floor((expTime - Date.now()) / 1000));
          setSecondsRemaining(remSecs);

          // Start Server-Sent Events (SSE) listener for real-time bank notifications
          connectSse(txn.transactionId);
        }
      } catch (err) {
        if (isMounted) {
          setError(err.message || 'Failed to initialize UPI transaction');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    init();

    return () => {
      isMounted = false;
      isMountedRef.current = false;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
      if (burstIntervalRef.current) {
        clearInterval(burstIntervalRef.current);
        burstIntervalRef.current = null;
      }
      if (successTimerRef.current) {
        clearTimeout(successTimerRef.current);
        successTimerRef.current = null;
      }
    };
  }, [orderId, amountCents, amountRupees]);

  // 2. Countdown Timer
  useEffect(() => {
    if (paymentStatus === 'CAPTURED' || isExpired) return;

    const timer = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setIsExpired(true);
          setPaymentStatus('EXPIRED');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [paymentStatus, isExpired]);

  // 3. Real-Time Server-Sent Events (SSE) Connection via short-lived single-use ticket
  const connectSse = async (txnId) => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }

    let streamUrl = `/api/v1/payments/upi/stream/${txnId}`;
    try {
      const ticketRes = await ApiClient.post(`/api/v1/payments/upi/${txnId}/sse-ticket`, {});
      if (ticketRes?.success && ticketRes?.ticket) {
        streamUrl = `${streamUrl}?ticket=${encodeURIComponent(ticketRes.ticket)}`;
      }
    } catch {
      // Fallback to cookie-authenticated EventSource
    }

    if (!isMountedRef.current) return;
    const sse = new EventSource(streamUrl, { withCredentials: true });
    eventSourceRef.current = sse;

    sse.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.status) {
          setPaymentStatus(data.status);
          if (data.message) setCollectMessage(data.message);

          if (data.status === 'CAPTURED') {
            setReceiptData(data);
            sse.close();
            if (burstIntervalRef.current) {
              clearInterval(burstIntervalRef.current);
              burstIntervalRef.current = null;
            }
            if (isMountedRef.current) setIsVerifying(false);
            notifySuccessOnce(data, 2500);
          } else if (data.status === 'FAILED' || data.status === 'EXPIRED') {
            sse.close();
          }
        }
      } catch {
        // Ignore heartbeat/ping parse errors
      }
    };

    sse.onerror = () => {
      // Fallback to light periodic polling if SSE is blocked by proxy
      pollStatus(txnId);
    };
  };

  // 4. Polling Fallback & Burst Verification
  const pollStatus = async (txnId) => {
    if (!isMountedRef.current || statusRef.current === 'CAPTURED' || expiredRef.current) return;
    try {
      const res = await ApiClient.get(`/api/v1/payments/upi/status/${txnId}`);
      if (!isMountedRef.current) return;
      if (res.success && res.data) {
        setPaymentStatus(res.data.status);
        if (res.data.status === 'CAPTURED') {
          setReceiptData(res.data);
          if (eventSourceRef.current) eventSourceRef.current.close();
          if (burstIntervalRef.current) {
            clearInterval(burstIntervalRef.current);
            burstIntervalRef.current = null;
          }
          setIsVerifying(false);
          notifySuccessOnce(res.data, 1500);
        }
      }
    } catch {
      // Silent catch on poll
    }
  };

  const triggerVerificationBurst = async (txnId) => {
    const targetId = txnId || transaction?.transactionId;
    if (!targetId || !isMountedRef.current || statusRef.current === 'CAPTURED' || expiredRef.current) return;

    setIsVerifying(true);
    if (burstIntervalRef.current) clearInterval(burstIntervalRef.current);

    // Initial immediate check
    await pollStatus(targetId);

    let attempts = 0;
    burstIntervalRef.current = setInterval(async () => {
      attempts += 1;
      if (!isMountedRef.current || attempts >= 8 || statusRef.current === 'CAPTURED' || expiredRef.current) {
        clearInterval(burstIntervalRef.current);
        burstIntervalRef.current = null;
        if (isMountedRef.current) setIsVerifying(false);
        return;
      }
      await pollStatus(targetId);
    }, 2000);
  };

  // 4b. Detect App-Switch Return (visibilitychange / window focus)
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && transaction?.transactionId) {
        if (statusRef.current !== 'CAPTURED' && !expiredRef.current) {
          // Re-establish SSE if closed
          if (!eventSourceRef.current || eventSourceRef.current.readyState === EventSource.CLOSED) {
            connectSse(transaction.transactionId);
          }
          triggerVerificationBurst(transaction.transactionId);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      if (burstIntervalRef.current) clearInterval(burstIntervalRef.current);
    };
  }, [transaction, paymentStatus, isExpired]);

  // 4c. Dev Sandbox Simulation
  const handleSimulateCapture = async () => {
    if (!transaction?.transactionId || isSimulating) return;
    setIsSimulating(true);
    setError('');
    try {
      const res = await ApiClient.post('/api/v1/payments/upi/simulate-capture', {
        transaction_id: transaction.transactionId,
      });
      if (!isMountedRef.current) return;
      if (res.success && res.data) {
        setPaymentStatus('CAPTURED');
        setReceiptData(res.data);
        if (eventSourceRef.current) eventSourceRef.current.close();
        if (burstIntervalRef.current) {
          clearInterval(burstIntervalRef.current);
          burstIntervalRef.current = null;
        }
        notifySuccessOnce(res.data, 1500);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setError(err.message || 'Simulation capture failed');
      }
    } finally {
      if (isMountedRef.current) {
        setIsSimulating(false);
      }
    }
  };

  // 5. Handle VPA Collect Submission with Zero-Knowledge Encryption
  const handleVpaCollectSubmit = async (e) => {
    e.preventDefault();
    if (!vpaUsername.trim()) return;

    const fullVpa = `${vpaUsername.trim()}${selectedHandle}`;
    const vpaRegex = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;
    if (!vpaRegex.test(fullVpa)) {
      setError('Please enter a valid UPI ID (e.g. yourname@okaxis)');
      return;
    }

    setCollectLoading(true);
    setError('');
    setCollectMessage('');

    try {
      // Execute Client-Side Zero-Knowledge Encryption
      // Application server will only see opaque ciphertext blob
      const zeroKnowledgePayload = await encryptZeroKnowledgePayload({
        vpa: fullVpa,
        timestamp: Date.now(),
      });

      const res = await ApiClient.post('/api/v1/payments/upi/collect', {
        transaction_id: transaction.transactionId,
        encrypted_payload: zeroKnowledgePayload,
        blind_index: zeroKnowledgePayload.blindIndex,
      });

      if (res.success) {
        setPaymentStatus('AWAITING_USER_APPROVAL');
        setCollectMessage(`Collect request sent to ${fullVpa.slice(0, 3)}***${selectedHandle}. Open your UPI app to approve.`);
      }
    } catch (err) {
      setError(err.message || 'Failed to dispatch collect request');
    } finally {
      setCollectLoading(false);
    }
  };

  const driverPayeeName = transaction?.payeeName || driverDetails?.name || 'Assigned Driver';
  const driverPayeeVpa = transaction?.payeeVpa || driverDetails?.upiId || '';

  const handleCopyLink = () => {
    if (!transaction?.upiIntentUri) return;
    navigator.clipboard.writeText(transaction.upiIntentUri);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleCopyVpa = () => {
    if (!driverPayeeVpa) return;
    navigator.clipboard.writeText(driverPayeeVpa);
    setCopiedVpa(true);
    setTimeout(() => setCopiedVpa(false), 2000);
  };

  const launchUpiDeepLink = (deepLink) => {
    const targetUri = deepLink || transaction?.upiIntentUri;
    if (!targetUri) return;
    setHasLaunchedIntent(true);
    triggerVerificationBurst(transaction?.transactionId);
    try {
      window.location.href = targetUri;
    } catch {
      // Fall back safely to anchor href default action
    }
  };

  const handleConfirmPaid = async () => {
    if (isConfirmingPaid || statusRef.current === 'CAPTURED') return;
    setIsConfirmingPaid(true);
    setError('');
    try {
      const res = await ApiClient.post('/api/v1/payments/upi/confirm-paid', {
        transaction_id: transaction?.transactionId,
        order_id: orderId,
      });
      if (!isMountedRef.current) return;
      if (res.success && res.data) {
        setPaymentStatus('CAPTURED');
        setReceiptData(res.data);
        if (eventSourceRef.current) eventSourceRef.current.close();
        if (burstIntervalRef.current) {
          clearInterval(burstIntervalRef.current);
          burstIntervalRef.current = null;
        }
        notifySuccessOnce(res.data, 1200);
      }
    } catch (err) {
      if (isMountedRef.current) {
        setError(err.message || 'Could not confirm UPI payment');
      }
    } finally {
      if (isMountedRef.current) setIsConfirmingPaid(false);
    }
  };

  const formatTimer = (totalSeconds) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden relative flex flex-col max-h-[92vh]">
        {/* Header Bar */}
        <div className="bg-slate-900 text-white p-5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center shadow-md shadow-blue-500/20">
              <ShieldCheck className="w-6 h-6 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black tracking-tight text-base">Pay Driver via UPI</span>
                <span className="bg-emerald-500/20 text-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded-full border border-emerald-500/30">
                  Direct Driver Payout
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Payee: {driverPayeeName} {driverPayeeVpa ? `(${driverPayeeVpa})` : ''}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 flex items-center justify-center text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Amount & Timer Ribbon */}
        <div className="bg-slate-50 border-b border-slate-200/80 px-6 py-3.5 flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
              Final Ride Fare ({driverPayeeName})
            </span>
            <span className="text-2xl font-black text-slate-900">₹{amountRupees}</span>
          </div>

          {/* Expiration Timer Indicator */}
          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-slate-200 shadow-sm">
            <Clock className={`w-4 h-4 ${secondsRemaining < 60 ? 'text-red-500 animate-pulse' : 'text-blue-600'}`} />
            <div className="text-right">
              <span className="text-[10px] font-semibold text-slate-400 block leading-none">Expires In</span>
              <span className={`text-xs font-mono font-bold ${secondsRemaining < 60 ? 'text-red-600 font-extrabold' : 'text-slate-700'}`}>
                {formatTimer(secondsRemaining)}
              </span>
            </div>
          </div>
        </div>

        {/* Zero Layout Shift Tab Navigation (Fixed Height) */}
        {paymentStatus !== 'CAPTURED' && !isExpired && (
          <div className="grid grid-cols-3 gap-1 p-2 bg-slate-100 border-b border-slate-200 text-xs font-bold text-slate-600">
            <button
              type="button"
              onClick={() => setActiveTab('qr')}
              className={`py-2.5 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${activeTab === 'qr' ? 'bg-white text-blue-600 shadow-sm' : 'hover:text-slate-900'
                }`}
            >
              <QrCode className="w-4 h-4" />
              <span>Scan QR</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('intent')}
              className={`py-2.5 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${activeTab === 'intent' ? 'bg-white text-blue-600 shadow-sm' : 'hover:text-slate-900'
                }`}
            >
              <Smartphone className="w-4 h-4" />
              <span>UPI Apps</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('collect')}
              className={`py-2.5 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${activeTab === 'collect' ? 'bg-white text-blue-600 shadow-sm' : 'hover:text-slate-900'
                }`}
            >
              <Send className="w-4 h-4" />
              <span>UPI ID / VPA</span>
            </button>
          </div>
        )}

        {/* Content Body (Strict Zero Layout Shift Container) */}
        <div className="flex-1 overflow-y-auto p-6 min-h-[360px] flex flex-col justify-center">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500">
              <Loader2 className="w-10 h-10 animate-spin text-blue-600 mb-3" />
              <p className="text-sm font-semibold">Generating NPCI Signed Transaction...</p>
              <p className="text-xs text-slate-400 mt-1">Establishing Zero-Knowledge Encrypted Session</p>
            </div>
          ) : error ? (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-5 text-center">
              <AlertTriangle className="w-10 h-10 text-red-500 mx-auto mb-2" />
              <h3 className="text-sm font-bold text-red-800">Transaction Initialization Issue</h3>
              <p className="text-xs text-red-600 mt-1">{error}</p>
              <button
                onClick={onClose}
                className="mt-4 px-4 py-2 bg-red-600 text-white rounded-xl text-xs font-bold hover:bg-red-700 transition cursor-pointer"
              >
                Close & Try Again
              </button>
            </div>
          ) : paymentStatus === 'CAPTURED' ? (
            /* Success Receipt Screen */
            <div className="flex flex-col items-center justify-center py-6 text-center animate-in zoom-in-95 duration-200">
              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mb-4 shadow-lg shadow-emerald-500/20">
                <CheckCircle2 className="w-10 h-10" />
              </div>
              <h3 className="text-xl font-black text-slate-900">Payment Completed</h3>
              <p className="text-xs text-slate-500 mt-1">
                Paid directly to {driverPayeeName} {driverPayeeVpa ? `(${driverPayeeVpa})` : ''}
              </p>

              <div className="mt-5 w-full bg-slate-50 rounded-2xl p-4 border border-slate-200 text-left text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-500">Amount Settled</span>
                  <span className="font-bold text-slate-900">₹{amountRupees}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Driver UPI ID</span>
                  <span className="font-mono font-bold text-slate-800">{driverPayeeVpa || 'Driver UPI'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">NPCI RRN</span>
                  <span className="font-mono font-bold text-blue-600">{receiptData?.npciRrn || 'RRN-VERIFIED'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Txn Reference</span>
                  <span className="font-mono text-slate-700">{transaction?.transactionRef}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Status Code</span>
                  <span className="font-bold text-emerald-600">00 (PAID)</span>
                </div>
              </div>

              <div className="mt-6 flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 px-4 py-2 rounded-xl">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Closing payment screen and updating ride receipt...</span>
              </div>
            </div>
          ) : isExpired ? (
            /* Expired Screen */
            <div className="text-center py-8">
              <RotateCcw className="w-12 h-12 text-amber-500 mx-auto mb-3" />
              <h3 className="text-base font-bold text-slate-800">Payment Window Expired</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                The 5:00-minute NPCI dynamic security window has expired. Please initiate a new payment session.
              </p>
              <button
                onClick={onClose}
                className="mt-5 px-5 py-2.5 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 transition cursor-pointer"
              >
                Start New Session
              </button>
            </div>
          ) : (
            <>
              {/* TAB 1: SCAN DYNAMIC QR CODE */}
              {activeTab === 'qr' && (
                <div className="flex flex-col items-center">
                  <div className="p-3 bg-white rounded-2xl border-2 border-slate-900 shadow-xl relative group">
                    {qrDataUrl && (
                      <img
                        src={qrDataUrl}
                        alt="Scan UPI QR Code"
                        className="w-52 h-52 object-contain rounded-lg"
                      />
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-white/10 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
                  </div>

                  <p className="text-xs text-slate-600 font-semibold mt-3.5 text-center">
                    Scan with PhonePe, GPay, Paytm, or any UPI app to pay {driverPayeeName} ₹{amountRupees}
                  </p>

                  {driverPayeeVpa && (
                    <div className="mt-2.5 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-xs">
                      <span className="font-mono font-bold text-slate-800">{driverPayeeVpa}</span>
                      <button
                        type="button"
                        onClick={handleCopyVpa}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-700 cursor-pointer"
                      >
                        {copiedVpa ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedVpa ? 'Copied' : 'Copy UPI'}</span>
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-2 mt-3 w-full">
                    <button
                      type="button"
                      onClick={() => launchUpiDeepLink(transaction?.upiIntentUri)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open UPI App</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
                    >
                      {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedLink ? 'Copied URI' : 'Copy Intent Link'}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleConfirmPaid}
                    disabled={isConfirmingPaid}
                    className="mt-3 w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isConfirmingPaid ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Confirming Payment...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Mark Payment Completed</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* TAB 2: IN-APP DEEP LINKING (UPI INTENT BUTTONS) */}
              {activeTab === 'intent' && (
                <div>
                  <button
                    type="button"
                    onClick={() => launchUpiDeepLink(transaction?.upiIntentUri)}
                    className="w-full mb-3 py-3 px-4 rounded-2xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white font-black text-sm shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>Pay {driverPayeeName} via UPI App (₹{amountRupees})</span>
                  </button>

                  {(hasLaunchedIntent || isVerifying) && (
                    <div className="mb-3 p-3 bg-blue-50 border border-blue-200 rounded-xl flex items-center justify-between text-xs animate-in fade-in">
                      <div className="flex items-center gap-2 text-blue-900 font-semibold">
                        <Loader2 className="w-4 h-4 animate-spin text-blue-600 flex-shrink-0" />
                        <span>Verifying payment with your bank...</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => triggerVerificationBurst(transaction?.transactionId)}
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-[11px] transition cursor-pointer"
                      >
                        Re-check
                      </button>
                    </div>
                  )}

                  <p className="text-xs text-slate-500 mb-3 text-center">
                    Or pick your installed UPI app to pay <span className="font-mono font-bold text-slate-700">{driverPayeeVpa || driverPayeeName}</span>:
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    {POPULAR_UPI_APPS.map((app) => {
                      const deepLink = transaction?.deepLinks?.[app.id] || transaction?.upiIntentUri;
                      return (
                        <a
                          key={app.id}
                          href={deepLink}
                          onClick={(e) => {
                            e.preventDefault();
                            launchUpiDeepLink(deepLink);
                          }}
                          className="flex items-center justify-between p-3 rounded-2xl border border-slate-200 hover:border-blue-500 hover:shadow-md bg-white hover:bg-blue-50/40 transition group cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5">
                            <div className={`w-8 h-8 rounded-xl bg-gradient-to-tr ${app.color} text-white font-black text-[10px] flex items-center justify-center shadow-sm`}>
                              {app.logo.slice(0, 3)}
                            </div>
                            <span className="text-xs font-bold text-slate-800 group-hover:text-blue-600">{app.name}</span>
                          </div>
                          <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-blue-500 group-hover:translate-x-0.5 transition-all" />
                        </a>
                      );
                    })}
                  </div>

                  {/* Manual Confirmation, Status Check & Dev Simulation Controls */}
                  <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={handleConfirmPaid}
                      disabled={isConfirmingPaid}
                      className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {isConfirmingPaid ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Confirming Payment...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          <span>I Completed Payment in UPI App &bull; Mark Paid</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => triggerVerificationBurst(transaction?.transactionId)}
                      disabled={isVerifying}
                      className="w-full py-2 px-4 rounded-xl border border-blue-600 text-blue-600 hover:bg-blue-50 font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {isVerifying ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Checking Status with Bank...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-blue-600" />
                          <span>Refresh Payment Status</span>
                        </>
                      )}
                    </button>

                    {import.meta.env.DEV && (
                      <button
                        type="button"
                        onClick={handleSimulateCapture}
                        disabled={isSimulating}
                        className="w-full py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        <span>{isSimulating ? 'Simulating Bank...' : 'Dev Sandbox: Simulate Bank Success'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: VPA COLLECT REQUEST */}
              {activeTab === 'collect' && (
                <form onSubmit={handleVpaCollectSubmit} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                      <span>Enter your UPI ID / VPA</span>
                      <span className="text-[10px] text-emerald-600 flex items-center gap-1 font-semibold">
                        <Lock className="w-3 h-3" /> Zero-Knowledge Blinded
                      </span>
                    </label>

                    {/* VPA Input + Handle Picker */}
                    <div className="flex rounded-xl border border-slate-300 overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500 bg-white">
                      <input
                        type="text"
                        required
                        placeholder="username"
                        value={vpaUsername}
                        onChange={(e) => setVpaUsername(e.target.value.replace(/[^a-zA-Z0-9.\-_]/g, ''))}
                        className="flex-1 px-3.5 py-2.5 text-sm outline-none text-slate-900 font-medium"
                      />
                      <select
                        value={selectedHandle}
                        onChange={(e) => setSelectedHandle(e.target.value)}
                        className="bg-slate-100 px-3 py-2.5 text-xs font-bold text-slate-700 border-l border-slate-300 outline-none cursor-pointer hover:bg-slate-200 transition"
                      >
                        {VPA_HANDLE_PRESETS.map((handle) => (
                          <option key={handle} value={handle}>
                            {handle}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Quick Pill Suggestions */}
                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      {VPA_HANDLE_PRESETS.slice(0, 5).map((handle) => (
                        <button
                          key={handle}
                          type="button"
                          onClick={() => setSelectedHandle(handle)}
                          className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition cursor-pointer ${selectedHandle === handle
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
                            }`}
                        >
                          {handle}
                        </button>
                      ))}
                    </div>
                  </div>

                  {collectMessage && (
                    <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-800 flex items-start gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-blue-600 flex-shrink-0 mt-0.5" />
                      <span>{collectMessage}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={collectLoading || !vpaUsername.trim()}
                    className="w-full py-3 px-4 rounded-xl font-bold text-sm text-white bg-blue-600 hover:bg-blue-700 active:scale-[0.99] transition shadow-lg shadow-blue-500/25 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {collectLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Encrypting & Dispatching Request...</span>
                      </>
                    ) : (
                      <>
                        <span>Send Collect Notification</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              )}
            </>
          )}
        </div>

        {/* Security & NPCI Footer */}
        <div className="bg-slate-900 text-slate-400 px-6 py-3 border-t border-slate-800 flex items-center justify-between text-[11px]">
          <div className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            <span>Encrypted with RSA-OAEP + AES-256-GCM</span>
          </div>
          <span className="font-mono text-slate-500 text-[10px]">Driver UPI: {driverPayeeVpa || transaction?.transactionRef || 'Assigned Driver'}</span>
        </div>
      </div>
    </div>
  );
}
