import { useState, useEffect } from 'react';
import {
  Mail,
  Lock,
  Phone,
  User,
  ArrowRight,
  ArrowLeft,
  Loader2,
  AlertCircle,
  AlertOctagon,
  Smartphone,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { ApiClient } from '../services/apiClient.js';
import HoneypotField from '../components/security/HoneypotField.jsx';
import DriverOtpLoginPanel from '../components/auth/DriverOtpLoginPanel.jsx';
import { normalizeDriverUpiTarget } from '../utils/upiValidation.js';

const LANG_COPY = {
  EN: {
    heading: 'How are you using the app today?',
    sub: 'Instant local delivery for goods from 1 kg to 200 kg.',
    custTitle: "I'm a Customer",
    custDesc: 'Send parcels & heavy goods (1–200 kg)',
    custChip: 'Bikes • Cars • Trucks',
    drvTitle: "I'm a Driver Partner",
    drvDesc: 'Accept nearby delivery loads & earn daily',
    drvChip: 'Instant Payouts',
    ctaCust: 'Continue as Customer →',
    ctaDrv: 'Continue as Driver Partner →',
    switchNote: 'You can switch roles anytime.',
  },
  HI: {
    heading: 'आप आज ऐप का उपयोग कैसे कर रहे हैं?',
    sub: '1 किग्रा से 200 किग्रा तक के सामान की तुरंत स्थानीय डिलीवरी।',
    custTitle: 'मैं एक ग्राहक हूँ',
    custDesc: 'पार्सल और भारी सामान भेजें (1–200 किग्रा)',
    custChip: 'बाइक • कार • ट्रक',
    drvTitle: 'मैं एक ड्राइवर पार्टनर हूँ',
    drvDesc: 'नज़दीकी डिलीवरी ऑर्डर स्वीकार करें और कमाएँ',
    drvChip: 'तुरंत भुगतान',
    ctaCust: 'ग्राहक के रूप में जारी रखें →',
    ctaDrv: 'ड्राइवर पार्टनर के रूप में जारी रखें →',
    switchNote: 'आप कभी भी भूमिका बदल सकते हैं।',
  },
  ES: {
    heading: '¿Cómo usarás la app hoy?',
    sub: 'Entrega local instantánea de mercancías de 1 kg a 200 kg.',
    custTitle: 'Soy Cliente',
    custDesc: 'Envía paquetes y carga pesada (1–200 kg)',
    custChip: 'Motos • Autos • Camiones',
    drvTitle: 'Soy Socio Conductor',
    drvDesc: 'Acepta envíos cercanos y gana a diario',
    drvChip: 'Pagos al Instante',
    ctaCust: 'Continuar como Cliente →',
    ctaDrv: 'Continuar como Conductor →',
    switchNote: 'Puedes cambiar de rol en cualquier momento.',
  },
};

const LANG_ORDER = ['EN', 'HI', 'ES'];

function SwiftLoadMark({ size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M4 7.5L12 3.5L20 7.5V16.5L12 20.5L4 16.5V7.5Z" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.75" strokeLinejoin="round" />
      <path d="M12 12L20 7.5V16.5L12 20.5V12Z" fill="#FF7A00" />
      <path d="M12 3.5V12M12 12L20 7.5M12 12L4 7.5" stroke="#FFFFFF" strokeWidth="1.75" strokeLinejoin="round" />
      <path d="M13 9L9.5 13.5H12.2L10.8 18L15 12.8H12.2L13 9Z" fill="#FFFFFF" />
    </svg>
  );
}

function ParcelBoxIllustration() {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M3 14.5H10" stroke="#FF7A00" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M1.5 21.5H8.5" stroke="#0F172A" strokeWidth="2" strokeLinecap="round" />
      <path d="M4.5 28.5H10.5" stroke="#FB923C" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M14 14L26 8L38 14L26 20L14 14Z" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
      <path d="M14 14L26 20V35L14 29V14Z" fill="#FFFFFF" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
      <path d="M26 20L38 14V29L26 35V20Z" fill="#FF7A00" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
      <path d="M19.5 11.25L31.5 17.25V23L28.5 21.5V18.75L16.5 12.75L19.5 11.25Z" fill="#FB923C" stroke="#0F172A" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M17.5 24.5L22.5 27M17.5 28L20.5 29.5" stroke="#0F172A" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function DriverWheelIllustration() {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <circle cx="19" cy="25" r="11.5" fill="#FFEDD5" stroke="#0F172A" strokeWidth="2" />
      <circle cx="19" cy="25" r="7.5" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.75" />
      <path d="M11.5 23.5H26.5M19 28.5V33.5" stroke="#0F172A" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="19" cy="25" r="3.2" fill="#FF7A00" stroke="#0F172A" strokeWidth="1.75" />
      <path d="M32 6C28.134 6 25 9.13401 25 13C25 18.25 32 24.5 32 24.5C32 24.5 39 18.25 39 13C39 9.13401 35.866 6 32 6Z" fill="#FF7A00" stroke="#0F172A" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="32" cy="13" r="2.6" fill="#FFFFFF" />
    </svg>
  );
}

export default function AuthPage({ onLoginSuccess, onOpenPasswordReset }) {
  const { login, loginWithGoogleRedirect, register, rateLimitLockout } = useAuth();
  const [step, setStep] = useState('role'); // 'role' (Stitch Screen 1) | 'credentials'
  const [langIndex, setLangIndex] = useState(0);
  const [isRegister, setIsRegister] = useState(false);
  const [role, setRole] = useState('customer'); // 'customer' | 'driver' | 'admin'

  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    upiOrPhonePe: '',
  });

  const [honeypot, setHoneypot] = useState('');
  const [driverUseEmailLogin, setDriverUseEmailLogin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [googleClientConfigured, setGoogleClientConfigured] = useState(true);

  const langCode = LANG_ORDER[langIndex];
  const copy = LANG_COPY[langCode];

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('auth_error');
    const authMessage = params.get('auth_message');

    if (authError || authMessage) {
      setError(authMessage || `Google sign-in failed (${authError}). Please try again.`);
      setStep('credentials');
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    let mounted = true;
    ApiClient.get('/api/auth/google/config')
      .then((res) => {
        if (mounted && typeof res?.configured === 'boolean') {
          setGoogleClientConfigured(res.configured);
        }
      })
      .catch(() => {
        const cid = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';
        if (mounted) {
          setGoogleClientConfigured(
            Boolean(cid && !cid.includes('dummy') && !cid.includes('your-google-client-id'))
          );
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  const handleContinueWithGoogle = async () => {
    setError('');
    if (role === 'admin') {
      setError('Admin accounts must sign in with email and password.');
      return;
    }
    setLoading(true);
    try {
      await loginWithGoogleRedirect(role, '/');
    } catch (err) {
      setError(err.message || 'Unable to redirect to Google sign-in.');
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      if (isRegister) {
        if (role === 'admin') {
          setError('Admin self-registration is disabled. Sign up as Customer or Driver.');
          setLoading(false);
          return;
        }
        let upiFields = {};
        if (role === 'driver') {
          const norm = normalizeDriverUpiTarget(form.upiOrPhonePe);
          if (!norm.valid) {
            setError(norm.error || 'Please enter a valid PhonePe number or UPI ID for driver payouts.');
            setLoading(false);
            return;
          }
          upiFields = { upiId: norm.upiId, phonePeNumber: norm.phonePeNumber };
        }
        await register(
          {
            name: form.name.trim(),
            email: form.email.trim().toLowerCase(),
            phone: form.phone.trim(),
            password: form.password,
            role,
            ...upiFields,
          },
          honeypot
        );
      } else {
        await login(form.email.trim().toLowerCase(), form.password, honeypot);
      }

      if (onLoginSuccess) onLoginSuccess();
    } catch (err) {
      setError(err.message || 'Authentication failed. Please verify your credentials.');
    } finally {
      setLoading(false);
    }
  };

  if (step === 'role') {
    const isCustomer = role !== 'driver';
    return (
      <div className="min-h-dvh w-full bg-[#F8FAFC] md:py-8 md:px-4 flex flex-col items-center justify-center">
        <div className="min-h-dvh md:min-h-0 w-full max-w-md bg-white md:rounded-[20px] md:border md:border-[#E2E8F0] md:shadow-[0_2px_8px_rgba(15,23,42,0.04)] flex flex-col justify-between overflow-hidden">
          <div className="flex flex-col px-5 pt-5 pb-5 gap-7">
            {/* 1. Top Utility Row */}
            <header className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-[8px] bg-[#0F172A] flex items-center justify-center shrink-0">
                  <SwiftLoadMark size={22} />
                </div>
                <span className="font-bold text-[18px] leading-[24px] tracking-[-0.2px] text-[#0F172A]">
                  SwiftLoad
                </span>
              </div>

              <button
                type="button"
                onClick={() => setLangIndex((prev) => (prev + 1) % LANG_ORDER.length)}
                aria-label="Switch language"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-full text-[#0F172A] font-semibold text-xs transition-colors duration-120 ease-out hover:border-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F172A] cursor-pointer"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
                <span>{langCode}</span>
              </button>
            </header>

            {/* 2. Hero Header */}
            <section className="flex flex-col gap-2">
              <h1 className="text-[28px] leading-[34px] tracking-[-0.5px] font-bold text-[#0F172A] text-balance">
                {copy.heading}
              </h1>
              <p className="text-sm leading-5 text-[#475569] tabular-nums text-pretty">
                {copy.sub}
              </p>
            </section>

            {/* 3. Selectable Role Cards */}
            <main className="flex flex-col gap-4" role="radiogroup" aria-label="Select your role">
              {/* Customer Role Card */}
              <div
                role="radio"
                tabIndex={0}
                aria-checked={isCustomer}
                onClick={() => setRole('customer')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setRole('customer');
                  }
                }}
                className={`relative flex items-start gap-4 rounded-[20px] p-5 shadow-[0_2px_8px_rgba(15,23,42,0.04)] cursor-pointer transition-colors duration-120 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F172A] focus-visible:ring-offset-2 ${
                  isCustomer
                    ? 'bg-[#FFF4E5] border-2 border-[#0F172A]'
                    : 'bg-white border border-[#E2E8F0] hover:border-[#0F172A]'
                }`}
              >
                {isCustomer && (
                  <span aria-hidden="true" className="absolute top-4 right-4 w-6 h-6 rounded-full bg-[#FF7A00] text-[#0F172A] flex items-center justify-center border border-[#0F172A]">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6L9 17l-5-5" />
                    </svg>
                  </span>
                )}

                <div className={`w-14 h-14 rounded-[14px] border border-[#E2E8F0] flex items-center justify-center shrink-0 ${isCustomer ? 'bg-white' : 'bg-[#F8FAFC]'}`}>
                  <ParcelBoxIllustration />
                </div>

                <div className="flex-1 min-w-0 pr-7 flex flex-col items-start gap-1">
                  <h2 className="text-[18px] leading-6 font-bold text-[#0F172A] tracking-[-0.2px]">
                    {copy.custTitle}
                  </h2>
                  <p className="text-sm text-[#475569] tabular-nums">
                    {copy.custDesc}
                  </p>
                  <div className="pt-1">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-[#E2E8F0] rounded-full text-xs font-semibold text-[#0F172A]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#FF7A00]" aria-hidden="true" />
                      <span>{copy.custChip}</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Driver Role Card */}
              <div
                role="radio"
                tabIndex={0}
                aria-checked={role === 'driver'}
                onClick={() => setRole('driver')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setRole('driver');
                  }
                }}
                className={`relative flex items-start gap-4 rounded-[20px] p-5 shadow-[0_2px_8px_rgba(15,23,42,0.04)] cursor-pointer transition-colors duration-120 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F172A] focus-visible:ring-offset-2 ${
                  role === 'driver'
                    ? 'bg-[#FFF4E5] border-2 border-[#0F172A]'
                    : 'bg-white border border-[#E2E8F0] hover:border-[#0F172A]'
                }`}
              >
                {role === 'driver' && (
                  <span aria-hidden="true" className="absolute top-4 right-4 w-6 h-6 rounded-full bg-[#FF7A00] text-[#0F172A] flex items-center justify-center border border-[#0F172A]">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6L9 17l-5-5" />
                    </svg>
                  </span>
                )}

                <div className={`w-14 h-14 rounded-[14px] border border-[#E2E8F0] flex items-center justify-center shrink-0 ${role === 'driver' ? 'bg-white' : 'bg-[#F8FAFC]'}`}>
                  <DriverWheelIllustration />
                </div>

                <div className="flex-1 min-w-0 pr-7 flex flex-col items-start gap-1">
                  <h2 className="text-[18px] leading-6 font-bold text-[#0F172A] tracking-[-0.2px]">
                    {copy.drvTitle}
                  </h2>
                  <p className="text-sm text-[#475569]">
                    {copy.drvDesc}
                  </p>
                  <div className="pt-1">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-[#E2E8F0] rounded-full text-xs font-semibold text-[#0F172A]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" aria-hidden="true" />
                      <span>{copy.drvChip}</span>
                    </span>
                  </div>
                </div>
              </div>
            </main>
          </div>

          {/* 4. Sticky Bottom CTA Bar */}
          <footer className="sticky bottom-0 z-20 bg-white border-t border-[#E2E8F0] px-5 pt-4 pb-5 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setError('');
                setStep('credentials');
              }}
              className="w-full min-h-[54px] inline-flex items-center justify-center gap-2 px-5 bg-[#FF7A00] text-[#0F172A] rounded-[14px] font-semibold text-base transition-colors duration-120 ease-out hover:brightness-95 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F172A] focus-visible:ring-offset-2 cursor-pointer"
            >
              <span>{role === 'driver' ? copy.ctaDrv : copy.ctaCust}</span>
            </button>

            <div className="flex items-center justify-between w-full text-[13px] text-[#475569]">
              <span>{copy.switchNote}</span>
              <button
                type="button"
                onClick={() => {
                  setIsRegister(false);
                  setRole('admin');
                  setError('');
                  setStep('credentials');
                }}
                className="font-semibold text-[#0F172A] hover:underline cursor-pointer"
              >
                Admin Login
              </button>
            </div>
          </footer>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[#F8FAFC] flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md bg-white rounded-[20px] shadow-[0_2px_8px_rgba(15,23,42,0.04)] border border-[#E2E8F0] p-5 sm:p-7 overflow-hidden relative">
        {/* Top Row with Stitch Back Icon Button & Brand */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setStep('role');
                if (role === 'admin') setRole('customer');
                setError('');
              }}
              aria-label="Back to role selection"
              className="inline-flex items-center justify-center w-10 h-10 bg-[#F8FAFC] text-[#0F172A] border border-[#E2E8F0] rounded-[14px] transition-colors duration-120 ease-out hover:border-[#0F172A] cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-[6px] bg-[#0F172A] flex items-center justify-center shrink-0">
                  <SwiftLoadMark size={15} />
                </div>
                <h1 className="text-lg font-bold text-[#0F172A] tracking-tight">SwiftLoad</h1>
              </div>
              <p className="text-xs text-[#475569] flex items-center gap-1 mt-0.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
                <span>{isRegister ? 'Create new account' : 'Sign in with verified session'}</span>
              </p>
            </div>
          </div>

          <span className="px-2.5 py-1 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-xs font-semibold text-[#0F172A] capitalize">
            {role}
          </span>
        </div>

        {/* Role Toggle Selector (Admin sign-in available on Login tab only) */}
        <div className={`grid ${isRegister ? 'grid-cols-2' : 'grid-cols-3'} gap-1 bg-[#F8FAFC] border border-[#E2E8F0] p-1 rounded-[14px] mb-5 text-xs font-semibold`}>
          <button
            type="button"
            onClick={() => setRole('customer')}
            className={`min-h-[42px] py-2 rounded-[10px] transition-colors duration-120 ease-out cursor-pointer ${
              role === 'customer'
                ? 'bg-[#0F172A] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Customer
          </button>
          <button
            type="button"
            onClick={() => setRole('driver')}
            className={`min-h-[42px] py-2 rounded-[10px] transition-colors duration-120 ease-out cursor-pointer ${
              role === 'driver'
                ? 'bg-[#0F172A] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Driver
          </button>
          {!isRegister && (
            <button
              type="button"
              onClick={() => setRole('admin')}
              className={`min-h-[42px] py-2 rounded-[10px] transition-colors duration-120 ease-out cursor-pointer ${
                role === 'admin'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Admin
            </button>
          )}
        </div>

        {/* Rate-Limit Lockout Banner */}
        {rateLimitLockout && (
          <div className="mb-4 bg-red-50 border border-[#EF4444] rounded-[14px] p-3 flex items-start gap-2.5 text-xs text-red-900">
            <AlertOctagon className="w-5 h-5 text-[#EF4444] flex-shrink-0 mt-0.5" />
            <div>
              <span className="font-bold block">Rate Limit Lockout Active</span>
              <span>{rateLimitLockout.message}</span>
              <span className="block mt-1 font-mono text-[11px] tabular-nums">
                Retry after {rateLimitLockout.retryAfter} seconds
              </span>
            </div>
          </div>
        )}

        {/* General Error Message */}
        {error && !rateLimitLockout && (
          <div className="mb-4 bg-red-50 border border-[#EF4444] rounded-[14px] p-3 flex items-center gap-2 text-xs text-red-900 font-medium">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-[#EF4444]" />
            <span>{error}</span>
          </div>
        )}

        {/* Official Google OAuth 2.0 Sign-In Block */}
        {role !== 'admin' && (
          <div className="mb-4">
            <div id="googleSignInBtnContainer" className="flex justify-center w-full min-h-[44px]">
              <button
                type="button"
                onClick={handleContinueWithGoogle}
                disabled={loading || Boolean(rateLimitLockout) || !googleClientConfigured}
                aria-label="Continue with Google"
                className="w-full flex items-center justify-center gap-3 py-2.5 px-4 bg-white border border-[#E2E8F0] hover:border-[#0F172A] rounded-full font-semibold text-sm text-[#0F172A] transition-colors duration-120 ease-out cursor-pointer disabled:opacity-50"
              >
                <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Continue with Google</span>
              </button>
            </div>
            {!googleClientConfigured && (
              <p className="text-[11px] text-[#0F172A] bg-[#FFF4E5] border border-[#0F172A] rounded-[8px] px-2.5 py-1.5 text-center mt-2">
                Google OAuth credentials missing on server (.env). Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.
              </p>
            )}

            <div className="relative my-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-[#E2E8F0]" />
              </div>
              <div className="relative flex justify-center text-[11px] uppercase">
                <span className="bg-white px-3 text-[#475569] font-semibold tracking-wider">
                  Or continue with credentials
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Driver OTP Login (Phone Number or UPI ID) vs Standard Form */}
        {role === 'driver' && !isRegister && !driverUseEmailLogin ? (
          <DriverOtpLoginPanel
            onUsePasswordLogin={() => {
              setDriverUseEmailLogin(true);
              setError('');
            }}
            onLoginSuccess={onLoginSuccess}
          />
        ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <HoneypotField value={honeypot} onChange={setHoneypot} />

          {isRegister && (
            <>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Full Name</label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Rajesh Kumar"
                    className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Phone Number</label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    required
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="+91 98765 43210"
                    className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm text-[#0F172A] tabular-nums focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
                  />
                </div>
              </div>

              {role === 'driver' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-[#0F172A]">
                      PhonePe Number or UPI ID (Required for Payouts)
                    </label>
                    {form.phone && (
                      <button
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, upiOrPhonePe: prev.phone }))}
                        className="text-xs font-semibold text-[#0F172A] underline cursor-pointer"
                      >
                        Use Phone Number
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Smartphone className="w-4 h-4 text-[#10B981] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      value={form.upiOrPhonePe}
                      onChange={(e) => setForm({ ...form, upiOrPhonePe: e.target.value })}
                      placeholder="10-digit PhonePe number or driver@ybl"
                      className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
                    />
                  </div>
                  {form.upiOrPhonePe && (() => {
                    const preview = normalizeDriverUpiTarget(form.upiOrPhonePe);
                    return preview.valid ? (
                      <p className="mt-1 text-xs font-mono text-[#10B981]">
                        Verified payout UPI target: {preview.upiId}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs text-[#FF7A00]">{preview.error}</p>
                    );
                  })()}
                </div>
              )}
            </>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#0F172A] mb-1">Email Address</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="name@example.com"
                className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-[#0F172A]">Password</label>
              {!isRegister && (
                <button
                  type="button"
                  onClick={onOpenPasswordReset}
                  className="text-xs font-semibold text-[#0F172A] hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              )}
            </div>
            <div className="relative">
              <Lock className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="••••••••••••"
                className="w-full pl-10 pr-4 py-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] text-sm text-[#0F172A] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F172A] focus:border-[#0F172A]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading || Boolean(rateLimitLockout)}
            className="w-full min-h-[52px] py-3 px-4 rounded-[14px] font-semibold text-base text-[#0F172A] bg-[#FF7A00] hover:brightness-95 active:scale-[0.99] transition-colors duration-120 ease-out flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <span>{isRegister ? `Create ${role} Account` : `Sign In as ${role}`}</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          {role === 'driver' && !isRegister && driverUseEmailLogin && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => {
                  setDriverUseEmailLogin(false);
                  setError('');
                }}
                className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] underline cursor-pointer"
              >
                Use Phone Number / UPI ID OTP instead
              </button>
            </div>
          )}
        </form>
        )}

        {/* Toggle between Login and Register */}
        <div className="mt-5 pt-4 border-t border-[#E2E8F0] text-center">
          <button
            type="button"
            onClick={() => {
              const nextIsRegister = !isRegister;
              setIsRegister(nextIsRegister);
              if (nextIsRegister && role === 'admin') {
                setRole('customer');
              }
              setError('');
            }}
            className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer"
          >
            {isRegister
              ? 'Already registered? Sign in to your account'
              : "Don't have an account yet? Register now"}
          </button>
        </div>
      </div>
    </div>
  );
}
