import { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldCheck,
  Smartphone,
  RefreshCw,
  Loader2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  COMMON_UPI_HANDLES,
  normalizeDriverUpiTarget,
  normalizeIndianPhone,
  validateStrictUpiId,
} from '../../utils/upiValidation.js';

const STATUS_BADGES = {
  VERIFIED: {
    label: 'Verified',
    className: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    icon: CheckCircle2,
  },
  PENDING_VERIFICATION: {
    label: 'Pending Verification',
    className: 'bg-amber-100 text-amber-800 border-amber-200',
    icon: Clock,
  },
  FAILED: {
    label: 'Verification Failed',
    className: 'bg-red-100 text-red-800 border-red-200',
    icon: XCircle,
  },
  UNVERIFIED: {
    label: 'Not Verified',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
    icon: AlertTriangle,
  },
};

export default function DriverUpiVerificationCard({ onVerifiedToast }) {
  const {
    user,
    validateDriverUpi,
    verifyDriverUpiAccount,
    refreshDriverUpiStatus,
    updateDriverPaymentProfile,
  } = useAuth();

  const initialPending = (() => {
    try {
      const pending = sessionStorage.getItem('vgiri_pending_upi_verify');
      if (pending) {
        sessionStorage.removeItem('vgiri_pending_upi_verify');
        return pending;
      }
    } catch {
      // Ignore storage error
    }
    return '';
  })();

  const [upiInput, setUpiInput] = useState(
    initialPending || user?.upiId || user?.phonePeNumber || ''
  );
  const [isEditing, setIsEditing] = useState(
    user?.upiVerificationStatus !== 'VERIFIED' || Boolean(initialPending)
  );
  const [hasEditedInput, setHasEditedInput] = useState(Boolean(initialPending));
  const [vpaLookup, setVpaLookup] = useState(null);
  const [verificationResult, setVerificationResult] = useState(null);
  const [isCheckingVpa, setIsCheckingVpa] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [error, setError] = useState('');
  const [errorMeta, setErrorMeta] = useState(null);

  const checkAbortRef = useRef(null);
  const verifyAbortRef = useRef(null);
  const checkSeqRef = useRef(0);
  const verifySeqRef = useRef(0);

  const verificationStatus = hasEditedInput
    ? 'UNVERIFIED'
    : user?.upiVerificationStatus || 'UNVERIFIED';
  const badge =
    isCheckingVpa || isVerifying
      ? {
          label: isCheckingVpa ? 'Checking VPA...' : 'Verifying Account...',
          className: 'bg-amber-100 text-amber-800 border-amber-200',
          icon: Loader2,
        }
      : STATUS_BADGES[verificationStatus] || STATUS_BADGES.UNVERIFIED;
  const BadgeIcon = badge.icon;

  const phoneNorm = normalizeIndianPhone(user?.phoneNumber || user?.phone || '');
  const inputVpaCheck = validateStrictUpiId(upiInput);
  const normalizedInput = inputVpaCheck.valid ? inputVpaCheck.upiId : upiInput.trim().toLowerCase();
  const savedUpiNormalized = String(user?.upiId || '').trim().toLowerCase();

  // Bank Verification (Stage 2) stays locked until Check VPA (Stage 1) succeeds for the exact current input
  const isStage1VerifiedForInput = Boolean(
    inputVpaCheck.valid &&
      ((vpaLookup?.valid && vpaLookup.upiId === normalizedInput) ||
        (!hasEditedInput &&
          user?.vpaVerificationStatus === 'VERIFIED' &&
          savedUpiNormalized === normalizedInput))
  );

  useEffect(() => {
    if (!upiInput && (user?.upiId || user?.phonePeNumber)) {
      setUpiInput(user.upiId || user.phonePeNumber);
    }
  }, [user?.upiId, user?.phonePeNumber]);

  useEffect(() => {
    return () => {
      checkAbortRef.current?.abort();
      verifyAbortRef.current?.abort();
    };
  }, []);

  // Poll server verification status smoothly while PENDING_VERIFICATION
  const pollStatus = useCallback(async () => {
    try {
      const st = await refreshDriverUpiStatus();
      if (st?.upiVerificationStatus === 'VERIFIED') {
        setIsEditing(false);
        setVerificationResult(null);
        if (onVerifiedToast) onVerifiedToast(`UPI ID ${st.upiId} verified cleanly!`);
      }
    } catch {
      // Non-fatal polling retry
    }
  }, [refreshDriverUpiStatus, onVerifiedToast]);

  useEffect(() => {
    if (verificationStatus !== 'PENDING_VERIFICATION') return;
    const t = setInterval(pollStatus, 4000);
    return () => clearInterval(t);
  }, [verificationStatus, pollStatus]);

  const resetLocalVerificationOnEdit = useCallback((nextValue) => {
    checkAbortRef.current?.abort();
    checkSeqRef.current += 1;
    setIsCheckingVpa(false);
    setUpiInput(nextValue);
    setHasEditedInput(true);
    setVpaLookup(null);
    setVerificationResult(null);
    setError('');
    setErrorMeta(null);
  }, []);

  const applyHandleChip = (handle) => {
    const raw = upiInput.trim().toLowerCase();
    const atIdx = raw.indexOf('@');
    const prefix = atIdx >= 0 ? raw.slice(0, atIdx) : raw;
    const base = prefix || (phoneNorm.valid ? phoneNorm.phone10 : '');
    resetLocalVerificationOnEdit(`${base}${handle}`);
  };

  const handlePrefillPhonePrefix = () => {
    if (!phoneNorm.valid) return;
    resetLocalVerificationOnEdit(`${phoneNorm.phone10}@`);
  };

  const formatVerificationError = (err, fallbackAction, fallbackMessage) => {
    const code = err?.code || '';
    const status = err?.status || 0;
    const retryable = Boolean(
      err?.retryable ||
        err?.data?.retryable ||
        status === 503 ||
        status === 504 ||
        status === 429
    );
    if (code === 'SERVICE_NOT_CONFIGURED' || code === 'PROVIDER_AUTH_FAILED') {
      return {
        message: err.message || 'UPI verification service is not configured yet.',
        meta: { code, status, retryable: false, action: fallbackAction },
      };
    }
    return {
      message: err?.message || fallbackMessage,
      meta: { code, status, retryable, action: fallbackAction },
    };
  };

  const handleCheckVpa = async () => {
    if (isCheckingVpa || isVerifying) return;
    const norm = inputVpaCheck.valid ? inputVpaCheck : normalizeDriverUpiTarget(upiInput);
    if (!norm.valid) {
      setError(norm.error || 'Enter a valid UPI ID (e.g., driver@okhdfcbank)');
      setErrorMeta({ code: 'INVALID_VPA', retryable: false, action: 'check' });
      return;
    }

    checkAbortRef.current?.abort();
    const controller = new AbortController();
    checkAbortRef.current = controller;
    const seq = ++checkSeqRef.current;

    setIsCheckingVpa(true);
    setError('');
    setErrorMeta(null);
    setVpaLookup(null);
    try {
      const res = await validateDriverUpi(norm.upiId, { signal: controller.signal });
      if (seq !== checkSeqRef.current) return;
      setUpiInput(res.upiId);
      setHasEditedInput(false);
      setVpaLookup(res);
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== checkSeqRef.current) return;
      const formatted = formatVerificationError(err, 'check', 'Could not verify VPA existence');
      setError(formatted.message);
      setErrorMeta(formatted.meta);
    } finally {
      if (seq === checkSeqRef.current) {
        setIsCheckingVpa(false);
      }
    }
  };

  const handleInitiateUpiVerification = async () => {
    if (isVerifying || isCheckingVpa) return;
    const norm = inputVpaCheck.valid ? inputVpaCheck : normalizeDriverUpiTarget(upiInput);
    if (!norm.valid) {
      setError(norm.error || 'Enter a valid UPI ID (e.g., driver@okhdfcbank)');
      setErrorMeta({ code: 'INVALID_VPA', retryable: false, action: 'verify' });
      return;
    }
    if (!isStage1VerifiedForInput) {
      setError('Click "Check VPA" first to verify this UPI ID before starting ₹1 Bank Verification.');
      setErrorMeta({ code: 'VPA_NOT_VERIFIED', retryable: false, action: 'check' });
      return;
    }

    verifyAbortRef.current?.abort();
    const controller = new AbortController();
    verifyAbortRef.current = controller;
    const seq = ++verifySeqRef.current;

    setIsVerifying(true);
    setError('');
    setErrorMeta(null);
    try {
      const res = await verifyDriverUpiAccount(norm.upiId, 'REVERSE_PENNY_DROP', {
        signal: controller.signal,
      });
      if (seq !== verifySeqRef.current) return;
      setHasEditedInput(false);
      setVerificationResult(res);
      if (res.verificationStatus === 'VERIFIED') {
        setIsEditing(false);
        if (onVerifiedToast) onVerifiedToast(`UPI Account ${res.user?.upiId} verified!`);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== verifySeqRef.current) return;
      const formatted = formatVerificationError(err, 'verify', 'UPI account verification failed');
      setError(formatted.message);
      setErrorMeta(formatted.meta);
    } finally {
      if (seq === verifySeqRef.current) {
        setIsVerifying(false);
      }
    }
  };

  const handleSaveUnverifiedPayout = async (e) => {
    e.preventDefault();
    if (isSavingDraft) return;
    const norm = inputVpaCheck.valid ? inputVpaCheck : normalizeDriverUpiTarget(upiInput);
    if (!norm.valid) {
      setError(norm.error || 'Enter a valid UPI ID before saving');
      setErrorMeta({ code: 'INVALID_VPA', retryable: false, action: 'save' });
      return;
    }
    setIsSavingDraft(true);
    setError('');
    setErrorMeta(null);
    try {
      const updated = await updateDriverPaymentProfile(upiInput);
      setUpiInput(updated.upiId || upiInput);
      setHasEditedInput(false);
      setVpaLookup(null);
      setVerificationResult(null);
      if (onVerifiedToast) {
        onVerifiedToast('Payout UPI ID updated. Click Check VPA to verify.');
      }
    } catch (err) {
      setError(err.message || 'Failed to update UPI payout target');
      setErrorMeta({ code: err?.code || 'SAVE_FAILED', retryable: false, action: 'save' });
    } finally {
      setIsSavingDraft(false);
    }
  };

  return (
    <div
      className={`rounded-[20px] p-4 border shadow-[0_2px_8px_rgba(15,23,42,0.04)] ${
        verificationStatus === 'VERIFIED'
          ? 'bg-white border-[#E2E8F0]'
          : 'bg-[#FFF4E5] border-2 border-[#0F172A]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xs font-black uppercase tracking-wider text-slate-800 flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0F172A]" />
            <span>Driver Payout &amp; UPI Account Verification</span>
            <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}>
              <BadgeIcon className={`w-3 h-3 ${isCheckingVpa || isVerifying ? 'animate-spin' : ''}`} />
              <span>{badge.label}</span>
            </span>
          </h2>

          {verificationStatus === 'VERIFIED' && !isEditing ? (
            <div className="mt-1.5 text-xs text-slate-700 space-y-0.5">
              <p className="font-mono">
                Verified UPI ID: <strong>{user?.upiId}</strong>
                {user?.upiRegisteredName ? ` • Holder: ${user.upiRegisteredName}` : ''}
              </p>
              {user?.upiVerifiedAt && (
                <p className="text-[11px] text-slate-500">
                  Verified on {new Date(user.upiVerifiedAt).toLocaleString()}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-700 mt-1">
              Validate your UPI ID against NPCI rails and verify bank ownership before payouts settle. Changing your UPI ID clears prior verification.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {verificationStatus === 'PENDING_VERIFICATION' && (
            <button
              type="button"
              onClick={pollStatus}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer flex items-center gap-1"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh Status</span>
            </button>
          )}
          {user?.upiId && !isEditing && (
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Change / Re-verify UPI
            </button>
          )}
        </div>
      </div>

      {verificationStatus === 'FAILED' && user?.upiFailureReason && (
        <div className="mt-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-center gap-2">
          <XCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
          <span>{user.upiFailureReason}</span>
        </div>
      )}

      {verificationResult?.paymentUri && verificationStatus === 'PENDING_VERIFICATION' && (
        <div className="mt-3 p-3 rounded-xl bg-white border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div>
            <span className="font-bold text-slate-900 block">Complete ₹1 Reverse Penny-Drop Verification</span>
            <span className="text-slate-600">Authorize the ₹1 refundable UPI request in your UPI app (Ref: {verificationResult.referenceId}).</span>
          </div>
          <a
            href={verificationResult.paymentUri}
            className="px-3.5 py-2 rounded-xl bg-[#FF7A00] text-[#0F172A] font-bold text-xs text-center flex-shrink-0"
          >
            Open UPI App
          </a>
        </div>
      )}

      {(isEditing || verificationStatus !== 'VERIFIED') && (
        <form onSubmit={handleSaveUnverifiedPayout} className="mt-3 space-y-3">
          {/* Step Progress Strip */}
          <div className="grid grid-cols-3 gap-2 text-[11px] font-semibold">
            <div className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[#0F172A]">
              1. Enter UPI ID
            </div>
            <div className={`px-2.5 py-1.5 rounded-lg border ${isStage1VerifiedForInput ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-slate-200 text-slate-600'}`}>
              2. Check VPA &amp; Name
            </div>
            <div className={`px-2.5 py-1.5 rounded-lg border ${verificationStatus === 'VERIFIED' ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-slate-200 text-slate-600'}`}>
              3. ₹1 Bank Verify
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="driver-verify-upi-input" className="text-xs font-semibold text-slate-800">
              UPI ID (VPA)
            </label>
            {phoneNorm.valid && (
              <button
                type="button"
                onClick={handlePrefillPhonePrefix}
                className="text-xs font-semibold text-[#0F172A] underline cursor-pointer"
              >
                Use {phoneNorm.phone10}@
              </button>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Smartphone className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="driver-verify-upi-input"
                type="text"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={upiInput}
                onChange={(e) => resetLocalVerificationOnEdit(e.target.value)}
                placeholder="driver@okhdfcbank or 9876543210@ybl"
                aria-invalid={Boolean(upiInput.trim() && !inputVpaCheck.valid)}
                className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0F172A]"
              />
            </div>

            <button
              type="button"
              onClick={handleCheckVpa}
              disabled={isCheckingVpa || isVerifying || !upiInput.trim()}
              className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-[#0F172A] text-xs font-bold text-[#0F172A] cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {isCheckingVpa && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isCheckingVpa ? 'Verifying...' : 'Check VPA'}</span>
            </button>

            <button
              type="button"
              onClick={handleInitiateUpiVerification}
              disabled={isVerifying || isCheckingVpa || !isStage1VerifiedForInput}
              title={!isStage1VerifiedForInput ? 'Complete Check VPA first to unlock ₹1 Bank Verification' : undefined}
              className="px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
            >
              {isVerifying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isVerifying
                  ? 'Verifying...'
                  : verificationStatus === 'FAILED'
                    ? 'Retry Verify'
                    : 'Verify ₹1'}
              </span>
            </button>

            <button
              type="submit"
              disabled={isSavingDraft}
              className="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isSavingDraft ? 'Saving...' : 'Save UPI'}
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {COMMON_UPI_HANDLES.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => applyHandleChip(h)}
                className="px-2.5 py-1 rounded-full bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-mono font-semibold text-[#0F172A] cursor-pointer"
              >
                {h}
              </button>
            ))}
          </div>

          {vpaLookup && (
            <div
              className={`p-3 rounded-xl border text-xs ${
                vpaLookup.nameMatchStatus === 'EXACT'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span className="font-bold block">
                Bank Registered Name: {vpaLookup.registeredName || 'Unavailable'} ({vpaLookup.nameMatchStatus})
              </span>
              {vpaLookup.nameMatchStatus !== 'EXACT' && (
                <span className="block mt-0.5 text-[11px]">
                  Note: Registered bank account name differs slightly from profile name ({user?.name}). You may still proceed if this UPI account belongs to you.
                </span>
              )}
            </div>
          )}

          {upiInput.trim() && !inputVpaCheck.valid && !error && (
            <p role="alert" className="text-[11px] font-semibold text-red-700">
              {inputVpaCheck.error || 'Enter a valid UPI ID (example: name@okhdfcbank).'}
            </p>
          )}

          {hasEditedInput && inputVpaCheck.valid && !isStage1VerifiedForInput && !isCheckingVpa && (
            <div role="status" className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900">
              UPI ID edited — click <strong>Check VPA</strong> to verify this VPA before unlocking ₹1 Bank Verification.
            </div>
          )}

          {error && (
            <div role="alert" className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              {errorMeta?.retryable && (
                <button
                  type="button"
                  onClick={errorMeta.action === 'verify' ? handleInitiateUpiVerification : handleCheckVpa}
                  className="px-2.5 py-1 rounded-lg bg-white border border-red-300 text-red-800 font-bold text-[11px] cursor-pointer flex-shrink-0 hover:bg-red-100"
                >
                  Retry
                </button>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
}
