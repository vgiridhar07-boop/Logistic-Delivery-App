import { useState, useEffect, useRef } from 'react';
import {
  Phone,
  Smartphone,
  ArrowRight,
  ArrowLeft,
  Loader2,
  AlertCircle,
  KeyRound,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  COMMON_UPI_HANDLES,
  normalizeIndianPhone,
  validateStrictUpiId,
} from '../../utils/upiValidation.js';

export default function DriverOtpLoginPanel({ onUsePasswordLogin, onLoginSuccess }) {
  const { lookupDriverByUpi, sendDriverPhoneOtp, verifyDriverOtp } = useAuth();

  // Preserved across tab switches cleanly
  const [mode, setMode] = useState('phone'); // 'phone' | 'upi'
  const [phoneInput, setPhoneInput] = useState('');
  const [upiInput, setUpiInput] = useState('');

  // Step state: 'input' | 'link_phone' (unregistered VPA) | 'otp'
  const [flowStep, setFlowStep] = useState('input');
  const [challengeId, setChallengeId] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [pendingUpiId, setPendingUpiId] = useState('');
  const [otpDigits, setOtpDigits] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const otpInputRef = useRef(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [resendCooldown]);

  const phoneCheck = normalizeIndianPhone(phoneInput);
  const vpaCheck = validateStrictUpiId(upiInput);

  const applyUpiHandleChip = (handle) => {
    const raw = upiInput.trim().toLowerCase();
    const atIdx = raw.indexOf('@');
    const base = atIdx >= 0 ? raw.slice(0, atIdx) : raw;
    if (!base) {
      setUpiInput(handle);
    } else {
      setUpiInput(`${base}${handle}`);
    }
    setError('');
  };

  const handleSendPhoneOtp = async (e) => {
    if (e) e.preventDefault();
    if (loading) return;
    if (!phoneCheck.valid) {
      setError(phoneCheck.error);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const res = await sendDriverPhoneOtp(
        phoneCheck.phoneE164,
        flowStep === 'link_phone' ? pendingUpiId : ''
      );
      setChallengeId(res.challengeId);
      setMaskedPhone(res.maskedPhone);
      setResendCooldown(res.resendAfterSec || 30);
      setOtpDigits('');
      setFlowStep('otp');
      setTimeout(() => otpInputRef.current?.focus(), 60);
    } catch (err) {
      if (err?.retryAfterSec || err?.data?.retryAfterSec) {
        setResendCooldown(err.retryAfterSec || err.data.retryAfterSec);
      }
      setError(err.message || 'Unable to send OTP right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleLookupUpi = async (e) => {
    if (e) e.preventDefault();
    if (loading) return;
    if (!vpaCheck.valid) {
      setError(vpaCheck.error);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const res = await lookupDriverByUpi(vpaCheck.upiId);
      if (res.lookupStatus === 'OTP_SENT') {
        setPendingUpiId(res.normalizedUpiId || vpaCheck.upiId);
        setChallengeId(res.challengeId);
        setMaskedPhone(res.maskedPhone);
        setResendCooldown(res.resendAfterSec || 30);
        setOtpDigits('');
        setFlowStep('otp');
        setTimeout(() => otpInputRef.current?.focus(), 60);
      } else if (res.lookupStatus === 'PHONE_REQUIRED') {
        setPendingUpiId(res.normalizedUpiId || vpaCheck.upiId);
        setFlowStep('link_phone');
      }
    } catch (err) {
      if (err?.retryAfterSec || err?.data?.retryAfterSec) {
        setResendCooldown(err.retryAfterSec || err.data.retryAfterSec);
      }
      setError(err.message || 'Could not look up UPI ID.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (loading || resendCooldown > 0) return;
    setLoading(true);
    setError('');
    try {
      if (mode === 'upi' && !phoneCheck.valid && pendingUpiId) {
        const res = await lookupDriverByUpi(pendingUpiId);
        if (res.lookupStatus === 'OTP_SENT') {
          setChallengeId(res.challengeId);
          setMaskedPhone(res.maskedPhone);
          setResendCooldown(res.resendAfterSec || 30);
        }
      } else {
        const res = await sendDriverPhoneOtp(phoneCheck.phoneE164, pendingUpiId);
        setChallengeId(res.challengeId);
        setMaskedPhone(res.maskedPhone);
        setResendCooldown(res.resendAfterSec || 30);
      }
    } catch (err) {
      if (err?.retryAfterSec || err?.data?.retryAfterSec) {
        setResendCooldown(err.retryAfterSec || err.data.retryAfterSec);
      }
      setError(err.message || 'Could not resend OTP yet.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    if (e) e.preventDefault();
    if (loading) return;
    const cleanOtp = otpDigits.replace(/\D/g, '');
    if (cleanOtp.length !== 6) {
      setError('Enter the 6-digit verification code sent to your mobile.');
      return;
    }

    setLoading(true);
    setError('');
    try {
      await verifyDriverOtp({ challengeId, otp: cleanOtp });
      if (onLoginSuccess) onLoginSuccess();
    } catch (err) {
      setError(err.message || 'Verification failed. Please check the OTP and retry.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {flowStep === 'input' && (
        <div
          role="tablist"
          aria-label="Driver login method"
          className="grid grid-cols-2 gap-1 bg-[#F8FAFC] border border-[#E2E8F0] p-1 rounded-[14px] text-xs font-semibold"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'phone'}
            onClick={() => {
              setMode('phone');
              setError('');
            }}
            className={`min-h-[42px] py-2 rounded-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'phone' ? 'bg-[#0F172A] text-white' : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Phone className="w-3.5 h-3.5" />
            <span>Phone Number</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'upi'}
            onClick={() => {
              setMode('upi');
              setError('');
            }}
            className={`min-h-[42px] py-2 rounded-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
              mode === 'upi' ? 'bg-[#0F172A] text-white' : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span>UPI ID</span>
          </button>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-[#EF4444] rounded-[14px] p-3 flex items-start gap-2 text-xs text-red-900 font-medium">
          <AlertCircle className="w-4 h-4 flex-shrink-0 text-[#EF4444] mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Flow A: Phone Number Input */}
      {flowStep === 'input' && mode === 'phone' && (
        <form onSubmit={handleSendPhoneOtp} className="space-y-4">
          <div>
            <label htmlFor="driver-phone-input" className="block text-xs font-semibold text-[#0F172A] mb-1">
              Mobile Number (OTP Login)
            </label>
            <div className="flex items-stretch rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0F172A] focus-within:border-[#0F172A] overflow-hidden">
              <span className="px-3.5 flex items-center text-sm font-bold text-[#0F172A] bg-slate-100 border-r border-[#E2E8F0] select-none">
                +91
              </span>
              <input
                id="driver-phone-input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                required
                value={phoneInput}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[^\d+\s-]/g, '');
                  setPhoneInput(cleaned);
                  setError('');
                }}
                placeholder="98765 43210"
                className="flex-1 px-3.5 py-2.5 bg-transparent text-sm text-[#0F172A] tabular-nums focus:outline-none"
              />
            </div>
            {phoneInput.trim() && (
              <p className={`mt-1 text-[11px] font-medium ${phoneCheck.valid ? 'text-emerald-700' : 'text-amber-700'}`}>
                {phoneCheck.valid ? `Verified Indian mobile format: ${phoneCheck.phoneE164}` : phoneCheck.error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[52px] py-3 px-4 rounded-[14px] font-semibold text-base text-[#0F172A] bg-[#FF7A00] hover:brightness-95 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : (
              <>
                <span>Send 6-Digit OTP</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      )}

      {/* Flow B: UPI ID Input */}
      {flowStep === 'input' && mode === 'upi' && (
        <form onSubmit={handleLookupUpi} className="space-y-4">
          <div>
            <label htmlFor="driver-upi-login-input" className="block text-xs font-semibold text-[#0F172A] mb-1">
              Driver UPI ID (VPA)
            </label>
            <div className="relative">
              <Smartphone className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="driver-upi-login-input"
                type="text"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                value={upiInput}
                onChange={(e) => {
                  setUpiInput(e.target.value);
                  setError('');
                }}
                placeholder="ramesh.k@okhdfcbank"
                className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
              />
            </div>

            <div className="mt-2 flex flex-wrap gap-1.5">
              {COMMON_UPI_HANDLES.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => applyUpiHandleChip(h)}
                  className="px-2.5 py-1 rounded-full bg-[#F8FAFC] hover:bg-[#FFF4E5] border border-[#E2E8F0] hover:border-[#0F172A] text-[11px] font-mono font-semibold text-[#0F172A] cursor-pointer transition-colors"
                >
                  {h}
                </button>
              ))}
            </div>

            {upiInput.trim() && (
              <p className={`mt-1.5 text-[11px] font-medium ${vpaCheck.valid ? 'text-emerald-700 font-mono' : 'text-amber-700'}`}>
                {vpaCheck.valid ? `Normalized VPA: ${vpaCheck.upiId}` : vpaCheck.error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[52px] py-3 px-4 rounded-[14px] font-semibold text-base text-[#0F172A] bg-[#FF7A00] hover:brightness-95 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : (
              <>
                <span>Continue with UPI OTP</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      )}

      {/* Flow B Case 2: Unregistered VPA -> Prompt Mobile Number for OTP Identity Verification */}
      {flowStep === 'link_phone' && (
        <form onSubmit={handleSendPhoneOtp} className="space-y-4">
          <div className="p-3.5 rounded-[14px] bg-[#FFF4E5] border border-[#0F172A] text-xs text-[#0F172A] space-y-1">
            <span className="font-bold block">Verify Identity to Link UPI ID</span>
            <span>
              We will carry <strong className="font-mono">{pendingUpiId}</strong> into your account once your mobile OTP is verified.
            </span>
          </div>

          <div>
            <label htmlFor="driver-link-phone-input" className="block text-xs font-semibold text-[#0F172A] mb-1">
              Enter Your 10-Digit Mobile Number
            </label>
            <div className="flex items-stretch rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0F172A] overflow-hidden">
              <span className="px-3.5 flex items-center text-sm font-bold text-[#0F172A] bg-slate-100 border-r border-[#E2E8F0] select-none">
                +91
              </span>
              <input
                id="driver-link-phone-input"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                required
                value={phoneInput}
                onChange={(e) => {
                  setPhoneInput(e.target.value.replace(/[^\d+\s-]/g, ''));
                  setError('');
                }}
                placeholder="98765 43210"
                className="flex-1 px-3.5 py-2.5 bg-transparent text-sm text-[#0F172A] tabular-nums focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[52px] py-3 px-4 rounded-[14px] font-semibold text-base text-[#0F172A] bg-[#FF7A00] hover:brightness-95 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : (
              <>
                <span>Send Verification OTP</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setFlowStep('input');
              setError('');
            }}
            className="w-full py-2 text-xs font-semibold text-[#475569] hover:text-[#0F172A] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Change UPI ID</span>
          </button>
        </form>
      )}

      {/* OTP Entry Step */}
      {flowStep === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="p-3.5 rounded-[14px] bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#0F172A] flex items-center justify-between">
            <div>
              <span className="text-[#475569] block text-[11px]">Verification code sent to</span>
              <span className="font-bold font-mono text-sm">{maskedPhone}</span>
            </div>
            <KeyRound className="w-5 h-5 text-[#FF7A00]" />
          </div>

          <div>
            <label htmlFor="driver-otp-input" className="block text-xs font-semibold text-[#0F172A] mb-1">
              6-Digit Verification Code
            </label>
            <input
              ref={otpInputRef}
              id="driver-otp-input"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={otpDigits}
              onChange={(e) => {
                setOtpDigits(e.target.value.replace(/\D/g, '').slice(0, 6));
                setError('');
              }}
              placeholder="••••••"
              className="w-full px-4 py-3 text-center tracking-[0.45em] font-mono font-bold text-lg rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A]"
            />
          </div>

          <button
            type="submit"
            disabled={loading || otpDigits.replace(/\D/g, '').length !== 6}
            className="w-full min-h-[52px] py-3 px-4 rounded-[14px] font-semibold text-base text-[#0F172A] bg-[#FF7A00] hover:brightness-95 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : (
              <>
                <span>Verify &amp; Sign In</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>

          <div className="flex items-center justify-between text-xs pt-1">
            <button
              type="button"
              onClick={() => {
                setFlowStep('input');
                setOtpDigits('');
                setChallengeId('');
                setError('');
              }}
              className="font-semibold text-[#475569] hover:text-[#0F172A] flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Change phone / UPI ID</span>
            </button>

            <button
              type="button"
              disabled={loading || resendCooldown > 0}
              onClick={handleResendOtp}
              className="font-semibold text-[#0F172A] hover:underline disabled:text-slate-400 disabled:no-underline flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}</span>
            </button>
          </div>
        </form>
      )}

      {onUsePasswordLogin && (
        <div className="pt-2 text-center">
          <button
            type="button"
            onClick={onUsePasswordLogin}
            className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] underline cursor-pointer"
          >
            Sign in with Email &amp; Password instead
          </button>
        </div>
      )}
    </div>
  );
}
