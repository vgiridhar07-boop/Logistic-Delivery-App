import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { ApiClient } from '../services/apiClient.js';

const AuthContext = createContext();

function normalizeUserRecord(u) {
  if (!u) return null;
  return {
    ...u,
    role: String(u.role || 'customer').trim().toLowerCase(),
  };
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [quota, setQuota] = useState(null);
  const [securityAlerts, setSecurityAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [rateLimitLockout, setRateLimitLockout] = useState(null);

  // Automatic login-state check using HttpOnly session cookie (no localStorage tokens)
  const loadProfile = useCallback(async () => {
    try {
      const res = await ApiClient.get('/api/auth/me');
      if (res.success && res.user) {
        setUser(normalizeUserRecord(res.user));
        setSession({ sessionId: res.sessionId });

        const [quotaRes, alertsRes] = await Promise.all([
          ApiClient.get('/api/quota').catch(() => null),
          ApiClient.get('/api/sessions/security-alerts').catch(() => null),
        ]);
        if (quotaRes?.success) setQuota(quotaRes.data);
        if (alertsRes?.success) setSecurityAlerts(alertsRes.data);
      } else {
        setUser(null);
        setSession(null);
      }
    } catch {
      setUser(null);
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProfile();

    const handleUnauthorized = () => {
      setUser(null);
      setSession(null);
      setQuota(null);
    };

    window.addEventListener('app:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('app:unauthorized', handleUnauthorized);
  }, [loadProfile]);

  // Live countdown timer for rate-limit lockout
  useEffect(() => {
    if (!rateLimitLockout || rateLimitLockout.retryAfter <= 0) return;

    const interval = setInterval(() => {
      setRateLimitLockout((prev) => {
        if (!prev || prev.retryAfter <= 1) {
          clearInterval(interval);
          return null;
        }
        return { ...prev, retryAfter: prev.retryAfter - 1 };
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [rateLimitLockout]);

  // Standard email/password login (sets HttpOnly session cookies)
  const login = async (email, password, honeypot = '') => {
    try {
      const payload = {
        email,
        password,
        website: honeypot,
        screenWidth: window.innerWidth,
        hasTouch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
      };

      const res = await ApiClient.post('/api/auth/login', payload);
      if (res.success) {
        const normalized = normalizeUserRecord(res.user);
        setUser(normalized);
        setSession(res.session);

        const quotaRes = await ApiClient.get('/api/quota').catch(() => null);
        if (quotaRes?.success) setQuota(quotaRes.data);

        if (res.session?.securityAlert) {
          setSecurityAlerts((prev) => [
            { details: res.session.securityAlert, created_at: new Date().toISOString() },
            ...prev,
          ]);
        }
        return { success: true, user: normalized };
      }
    } catch (err) {
      if (err.status === 429) {
        setRateLimitLockout({
          retryAfter: err.retryAfterSeconds,
          message: err.message,
        });
      }
      throw err;
    }
  };

  // Registration (sets HttpOnly session cookies)
  const register = async (userData, honeypot = '') => {
    const payload = {
      ...userData,
      website: honeypot,
      screenWidth: window.innerWidth,
      hasTouch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
    };

    const res = await ApiClient.post('/api/auth/register', payload);
    if (res.success) {
      const normalized = normalizeUserRecord(res.user);
      setUser(normalized);
      setSession(res.session);
      const quotaRes = await ApiClient.get('/api/quota').catch(() => null);
      if (quotaRes?.success) setQuota(quotaRes.data);
      return { success: true, user: normalized };
    }
  };

  // Official Google OAuth 2.0 Server Authorization Code Redirect Flow
  const loginWithGoogleRedirect = async (role = 'customer', returnTo = '/') => {
    const configRes = await ApiClient.get('/api/auth/google/config');
    if (!configRes?.configured) {
      throw new Error(
        'Google OAuth 2.0 is not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.'
      );
    }

    const startBase = configRes.oauthStartUrl || '/api/auth/google/start';
    const url = new URL(startBase, window.location.origin);
    url.searchParams.set('role', role);
    url.searchParams.set('returnTo', returnTo);
    window.location.assign(url.toString());
  };

  // Google GIS ID Token login fallback (sets HttpOnly session cookies)
  const loginWithGoogle = async (credential, role = 'customer') => {
    try {
      const res = await ApiClient.post('/api/auth/google', {
        credential,
        role,
        screenWidth: window.innerWidth,
        hasTouch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
      });

      if (res.success) {
        const normalized = normalizeUserRecord(res.user);
        setUser(normalized);
        setSession(res.session);

        const quotaRes = await ApiClient.get('/api/quota').catch(() => null);
        if (quotaRes?.success) setQuota(quotaRes.data);

        return { success: true, user: normalized };
      }
    } catch (err) {
      if (err.status === 429) {
        setRateLimitLockout({
          retryAfter: err.retryAfterSeconds,
          message: err.message,
        });
      }
      throw err;
    }
  };

  // Secure Logout (revokes DB session + clears HttpOnly cookies)
  const logout = async () => {
    try {
      await ApiClient.post('/api/auth/logout').catch(() => {});
    } finally {
      try {
        sessionStorage.removeItem('vgiri_booking_draft_v1');
      } catch {
        // Ignore storage restrictions
      }
      ApiClient.clearAuth();
      setUser(null);
      setSession(null);
      setQuota(null);
      setSecurityAlerts([]);
    }
  };

  const requestPasswordReset = async (email, honeypot = '') => {
    return ApiClient.post('/api/auth/password-reset/request', {
      email,
      website: honeypot,
    });
  };

  const confirmPasswordReset = async (token, newPassword, honeypot = '') => {
    return ApiClient.post('/api/auth/password-reset/confirm', {
      token,
      newPassword,
      website: honeypot,
    });
  };

  const revokeSession = async (sessionId) => {
    return ApiClient.post(`/api/sessions/${sessionId}/revoke`);
  };

  const revokeAllOtherSessions = async () => {
    return ApiClient.post('/api/sessions/revoke-others');
  };

  const refreshQuota = useCallback(async () => {
    if (!user) return;
    const res = await ApiClient.get('/api/quota').catch(() => null);
    if (res?.success) setQuota(res.data);
  }, [user]);

  const updateDriverPaymentProfile = useCallback(async (paymentInput) => {
    const res = await ApiClient.put('/api/auth/driver-payment-profile', { paymentInput });
    if (res?.success && res.user) {
      setUser(normalizeUserRecord(res.user));
      return res.user;
    }
    throw new Error(res?.error || 'Failed to update driver PhonePe / UPI profile');
  }, []);

  const lookupDriverByUpi = useCallback(async (upiId) => {
    return ApiClient.post('/api/driver/auth/login/upi', { upiId });
  }, []);

  const sendDriverPhoneOtp = useCallback(async (phoneNumber, pendingUpiId = '') => {
    return ApiClient.post('/api/driver/auth/otp/send', { phoneNumber, pendingUpiId });
  }, []);

  const verifyDriverOtp = useCallback(async ({ challengeId, otp }) => {
    const res = await ApiClient.post('/api/driver/auth/otp/verify', { challengeId, otp });
    if (res?.success && res.user) {
      if (res.pendingUpiId && res.requiresUpiVerification) {
        try {
          sessionStorage.setItem('vgiri_pending_upi_verify', res.pendingUpiId);
        } catch {
          // Ignore storage limitations
        }
      }
      const normalized = normalizeUserRecord(res.user);
      setUser(normalized);
      setSession(res.session);
      const quotaRes = await ApiClient.get('/api/quota').catch(() => null);
      if (quotaRes?.success) setQuota(quotaRes.data);
      return { ...res, user: normalized };
    }
    throw new Error(res?.error || 'OTP verification failed');
  }, []);

  const validateDriverUpi = useCallback(async (upiId, requestOptions = {}) => {
    const res = await ApiClient.post('/api/driver/upi/validate', { upiId }, requestOptions);
    if (res?.success && res.user) {
      setUser(normalizeUserRecord(res.user));
    }
    return res;
  }, []);

  const verifyDriverUpiAccount = useCallback(
    async (upiId, mode = 'REVERSE_PENNY_DROP', requestOptions = {}) => {
      const res = await ApiClient.post('/api/driver/upi/verify', { upiId, mode }, requestOptions);
      if (res?.success && res.data?.user) {
        setUser(normalizeUserRecord(res.data.user));
      }
      return res?.data || res;
    },
    []
  );

  const refreshDriverUpiStatus = useCallback(async () => {
    const res = await ApiClient.get('/api/driver/upi/status');
    if (res?.success && res.data) {
      setUser((prev) =>
        prev
          ? {
              ...prev,
              upiId: res.data.upiId ?? prev.upiId,
              phonePeNumber: res.data.phonePeNumber ?? prev.phonePeNumber,
              upiRegisteredName: res.data.upiRegisteredName ?? '',
              vpaVerificationStatus: res.data.vpaVerificationStatus ?? prev.vpaVerificationStatus ?? 'UNVERIFIED',
              vpaVerifiedAt: res.data.vpaVerifiedAt ?? null,
              upiVerificationStatus: res.data.upiVerificationStatus ?? 'UNVERIFIED',
              upiVerificationMethod: res.data.upiVerificationMethod ?? null,
              upiVerificationRefId: res.data.upiVerificationRefId ?? null,
              upiVerifiedAt: res.data.upiVerifiedAt ?? null,
              upiFailureReason: res.data.upiFailureReason ?? null,
            }
          : prev
      );
      return res.data;
    }
    return null;
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        quota,
        securityAlerts,
        loading,
        rateLimitLockout,
        login,
        loginWithGoogle,
        loginWithGoogleRedirect,
        register,
        logout,
        requestPasswordReset,
        confirmPasswordReset,
        revokeSession,
        revokeAllOtherSessions,
        refreshQuota,
        updateDriverPaymentProfile,
        lookupDriverByUpi,
        sendDriverPhoneOtp,
        verifyDriverOtp,
        validateDriverUpi,
        verifyDriverUpiAccount,
        refreshDriverUpiStatus,
        loadProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
