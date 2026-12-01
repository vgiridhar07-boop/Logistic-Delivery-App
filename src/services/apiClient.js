/**
 * Centralized API Client using secure HttpOnly cookie sessions,
 * CSRF double-submit protection, screen telemetry headers, and transparent 401 refresh.
 * Zero authentication tokens or secrets are stored in browser localStorage.
 */

let inFlightRefresh = null;

function readCookie(name) {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const pairs = document.cookie.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    if (pair.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return pair.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

async function ensureCsrfToken() {
  let token = readCookie('gt_csrf');
  if (!token && typeof fetch !== 'undefined') {
    await fetch('/api/auth/csrf', { method: 'GET', credentials: 'include' }).catch(() => {});
    token = readCookie('gt_csrf');
  }
  return token;
}

async function refreshCookieSession() {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const csrfToken = await ensureCsrfToken();
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export class ApiClient {
  static clearAuth() {
    // No client storage used; session cleanup occurs server-side via HttpOnly cookie clearing.
  }

  static async request(endpoint, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    // Attach double-submit CSRF header on mutating browser requests
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const csrfToken = await ensureCsrfToken();
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken;
      }
    }

    // Pass screen telemetry hints to server for accurate device classification
    if (typeof window !== 'undefined') {
      headers['x-screen-width'] = String(window.innerWidth || 0);
      headers['x-has-touch'] =
        'ontouchstart' in window || navigator.maxTouchPoints > 0 ? 'true' : 'false';
    }

    const config = {
      ...options,
      method,
      headers,
      credentials: 'include',
    };

    let response;
    try {
      response = await fetch(endpoint, config);
    } catch (networkErr) {
      if (networkErr?.name === 'AbortError') {
        throw networkErr;
      }
      const err = new Error(`Network Error: Unable to communicate with server. ${networkErr.message}`);
      err.retryable = true;
      throw err;
    }

    // Intercept 401 Unauthorized: attempt one silent refresh using HttpOnly gt_refresh cookie
    const skipRefreshPaths = [
      '/api/auth/login',
      '/api/auth/register',
      '/api/auth/refresh',
      '/api/auth/logout',
      '/api/auth/google',
    ];

    if (
      response.status === 401 &&
      !options._retriedRefresh &&
      !skipRefreshPaths.some((p) => endpoint.startsWith(p))
    ) {
      const refreshed = await refreshCookieSession();
      if (refreshed) {
        return this.request(endpoint, { ...options, _retriedRefresh: true });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('app:unauthorized', { detail: { endpoint } }));
      }
    } else if (response.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app:unauthorized', { detail: { endpoint } }));
    }

    // Intercept 429 Too Many Requests
    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const errorJson = await response.json().catch(() => ({}));
      const err = new Error(
        errorJson.message || errorJson.error || 'Rate limit exceeded. Please wait before retrying.'
      );
      err.status = 429;
      err.code = errorJson.code || 'RATE_LIMIT_EXCEEDED';
      err.retryable = errorJson.retryable ?? true;
      err.data = errorJson;
      err.retryAfterSeconds = retryAfter ? parseInt(retryAfter, 10) : errorJson.retryAfterSeconds || 60;
      throw err;
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const err = new Error(
        data.error || data.message || `Request failed with status ${response.status}`
      );
      err.status = response.status;
      err.code = data.code;
      err.retryable = Boolean(data.retryable);
      err.data = data;
      throw err;
    }

    return data;
  }

  static get(endpoint, options = {}) {
    return this.request(endpoint, { ...options, method: 'GET' });
  }

  static post(endpoint, body, options = {}) {
    return this.request(endpoint, {
      ...options,
      method: 'POST',
      body: JSON.stringify(body || {}),
    });
  }

  static put(endpoint, body, options = {}) {
    return this.request(endpoint, {
      ...options,
      method: 'PUT',
      body: JSON.stringify(body || {}),
    });
  }

  static patch(endpoint, body, options = {}) {
    return this.request(endpoint, {
      ...options,
      method: 'PATCH',
      body: JSON.stringify(body || {}),
    });
  }

  static delete(endpoint, options = {}) {
    return this.request(endpoint, { ...options, method: 'DELETE' });
  }
}
