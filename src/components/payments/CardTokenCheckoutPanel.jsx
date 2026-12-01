import { useState, useRef } from 'react';
import { CreditCard, ShieldCheck, Lock, AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';
import {
  tokenizeCardViaHostedVault,
  generateClientIdempotencyKey,
  formatMinorCurrency,
} from '../../services/hostedVaultClient.js';

export default function CardTokenCheckoutPanel({
  orderId,
  amountMinor,
  currency = 'INR',
  customMetadata = null,
  onPaymentSuccess,
  onCancel,
}) {
  const [cardNumber, setCardNumber] = useState('');
  const [expMonth, setExpMonth] = useState('12');
  const [expYear, setExpYear] = useState('2030');
  const [cvv, setCvv] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [threeDsState, setThreeDsState] = useState(null);
  const [reconciliationState, setReconciliationState] = useState(null);

  // Per-checkout stable Idempotency-Keys prevent duplicate charges on double-submit or network retry
  const createKeyRef = useRef(generateClientIdempotencyKey(`create_${orderId}`));
  const confirmKeyRef = useRef(generateClientIdempotencyKey(`confirm_${orderId}`));

  const handleCardSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError('');
    setIsSubmitting(true);

    try {
      // 1. Tokenize strictly at isolated CDE Vault endpoint (PAN/CVV cleared right after)
      const tokenized = await tokenizeCardViaHostedVault({
        cardNumber,
        expMonth,
        expYear,
        cvv,
      });

      // Immediately clear sensitive raw input fields from React component state
      setCardNumber('');
      setCvv('');

      // 2. Create idempotent PaymentIntent using integer minor units
      const intentRes = await ApiClient.post(
        '/api/v1/payment-intents',
        {
          amountMinor: String(amountMinor),
          currency,
          captureMethod: 'automatic',
          metadata: customMetadata || { order_id: orderId, rail: 'card_hosted_token' },
        },
        {
          headers: { 'Idempotency-Key': createKeyRef.current },
        }
      );

      const intent = intentRes.data;

      // 3. Confirm PaymentIntent with ONLY opaque vaultToken (`tok_...`)
      const confirmRes = await ApiClient.post(
        `/api/v1/payment-intents/${intent.id}/confirm`,
        {
          paymentToken: tokenized.vaultToken,
          ipCountryCode: 'IN',
        },
        {
          headers: { 'Idempotency-Key': confirmKeyRef.current },
        }
      );

      const result = confirmRes.data;

      if (result.status === 'requires_action' && result.threeDsChallenge) {
        setThreeDsState({
          intentId: result.id,
          attemptId: result.threeDsChallenge.attemptId,
          sig: result.threeDsChallenge.signature,
          cardLast4: tokenized.cardLast4,
        });
        setIsSubmitting(false);
        return;
      }

      if (result.status === 'pending_reconciliation') {
        setReconciliationState({
          intentId: result.id,
          message: 'Upstream bank confirmation timed out; queued safely for automatic reconciliation.',
        });
        setIsSubmitting(false);
        return;
      }

      if (result.status === 'captured' || result.status === 'authorized') {
        onPaymentSuccess(result);
        return;
      }

      throw new Error(`Payment declined (${result.declineCode || result.status})`);
    } catch (err) {
      setError(err.message || 'Card payment failed. Please check card details or retry.');
      // Reset confirm idempotency key on new user submission after a domain failure
      confirmKeyRef.current = generateClientIdempotencyKey(`confirm_${orderId}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleThreeDsDecision = async (cresStatus) => {
    if (!threeDsState || isSubmitting) return;
    setError('');
    setIsSubmitting(true);

    try {
      const res = await ApiClient.post('/api/v1/3ds/callback', {
        intentId: threeDsState.intentId,
        attemptId: threeDsState.attemptId,
        sig: threeDsState.sig,
        cresStatus,
      });

      if (res.data?.status === 'captured' || res.data?.status === 'authorized') {
        setThreeDsState(null);
        onPaymentSuccess(res.data);
      } else {
        setThreeDsState(null);
        setError('3DS2 authentication was declined or canceled.');
      }
    } catch (err) {
      setError(err.message || '3DS2 verification failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePollStatus = async () => {
    if (!reconciliationState || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const res = await ApiClient.get(`/api/v1/payment-intents/${reconciliationState.intentId}`);
      if (res.data?.status === 'captured' || res.data?.status === 'authorized') {
        onPaymentSuccess(res.data);
      } else if (res.data?.status === 'failed') {
        setReconciliationState(null);
        setError('Transaction failed after reconciliation.');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="bg-slate-900 px-5 py-4 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center">
              <CreditCard className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-bold tracking-tight">Hosted Tokenized Card Checkout</h3>
              <p className="text-[11px] font-mono text-slate-400">
                PCI-Isolated • Payable {formatMinorCurrency(amountMinor, currency)}
              </p>
            </div>
          </div>
          <Lock className="w-4 h-4 text-emerald-400" />
        </div>

        <div className="p-5 space-y-4">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 flex items-start gap-2 text-xs text-red-700">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {reconciliationState ? (
            <div className="space-y-4 py-2 text-center">
              <Clock className="w-10 h-10 text-amber-500 mx-auto" />
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-slate-900">Pending Bank Reconciliation</h4>
                <p className="text-xs text-slate-600">{reconciliationState.message}</p>
                <p className="text-[11px] font-mono text-slate-400">
                  Intent: {reconciliationState.intentId}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handlePollStatus}
                  disabled={isSubmitting}
                  className="flex-1 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                >
                  Check Settlement Status
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          ) : threeDsState ? (
            <div className="space-y-4 py-2">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
                <div className="flex items-center gap-2 text-amber-800 font-bold text-xs uppercase tracking-wider">
                  <ShieldCheck className="w-4 h-4" />
                  <span>EMV 3-D Secure Challenge Required</span>
                </div>
                <p className="text-xs text-amber-900">
                  Your issuing bank requires OTP/biometric confirmation for card ending in{' '}
                  <span className="font-mono font-bold">{threeDsState.cardLast4}</span>.
                </p>
                <p className="text-[11px] font-mono text-amber-700 truncate">
                  Attempt ID: {threeDsState.attemptId}
                </p>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleThreeDsDecision('Y')}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{isSubmitting ? 'Verifying...' : 'Approve 3DS2 Challenge'}</span>
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleThreeDsDecision('N')}
                  className="px-4 py-2.5 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCardSubmit} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Card Number (Vault-Tokenized)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  required
                  value={cardNumber}
                  onChange={(e) => setCardNumber(e.target.value)}
                  placeholder="4111 1111 1111 1111"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                    Exp Month
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    required
                    value={expMonth}
                    onChange={(e) => setExpMonth(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                    Exp Year
                  </label>
                  <input
                    type="number"
                    min="2025"
                    max="2099"
                    required
                    value={expYear}
                    onChange={(e) => setExpYear(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                    CVV
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={cvv}
                    onChange={(e) => setCvv(e.target.value)}
                    placeholder="123"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2 border border-slate-200">
                <span className="font-mono">Idempotency-Key Locked</span>
                <span>Zero Raw PAN Storage</span>
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`flex-1 py-3 rounded-xl text-xs font-bold text-white transition-colors cursor-pointer ${
                    isSubmitting ? 'bg-slate-400 cursor-wait' : 'bg-slate-900 hover:bg-slate-800'
                  }`}
                >
                  {isSubmitting
                    ? 'Tokenizing & Authorizing...'
                    : `Pay ${formatMinorCurrency(amountMinor, currency)}`}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={onCancel}
                  className="px-4 py-3 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
