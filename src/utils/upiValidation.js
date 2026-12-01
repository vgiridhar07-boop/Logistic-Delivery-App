/**
 * Shared UPI / PhonePe Validation, Job Lifecycle State Machine & Geofence Helpers
 * Safe for both Node backend and Vite/React frontend execution.
 */

export const JOB_STATUSES = Object.freeze({
  DRAFT_LOCATION: 'DRAFT_LOCATION',
  SEARCHING_DRIVERS: 'SEARCHING_DRIVERS',
  NO_DRIVERS_AVAILABLE: 'NO_DRIVERS_AVAILABLE',
  DISPATCHED_PENDING_ACCEPTANCE: 'DISPATCHED_PENDING_ACCEPTANCE',
  DRIVER_ACCEPTED: 'DRIVER_ACCEPTED',
  IN_TRANSIT: 'IN_TRANSIT',
  COMPLETED: 'COMPLETED',
  PAYMENT_PENDING: 'PAYMENT_PENDING',
  PAID: 'PAID',
  CANCELLED: 'CANCELLED',
});

export const DEFAULT_ARRIVAL_GEOFENCE_METERS = 150;

const UPI_VPA_BASE_REGEX = /^[a-z0-9._-]{2,256}@[a-z]{2,64}$/;
const INDIAN_MOBILE_REGEX = /^[6-9]\d{9}$/;

export const COMMON_UPI_HANDLES = Object.freeze([
  '@ybl',
  '@okhdfcbank',
  '@okicici',
  '@oksbi',
  '@okaxis',
  '@paytm',
  '@upi',
]);

/**
 * Normalizes an Indian mobile number (10-digit, 0-prefixed, or +91-prefixed) to strict E.164 (+91XXXXXXXXXX).
 */
export function normalizeIndianPhone(rawPhone) {
  if (rawPhone == null || typeof rawPhone !== 'string') {
    return { valid: false, error: '10-digit mobile number is required', phoneE164: '', phone10: '' };
  }
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return { valid: false, error: '10-digit mobile number is required', phoneE164: '', phone10: '' };
  }

  let digits = trimmed.replace(/[\s\-()+]/g, '');
  if (!/^\d+$/.test(digits)) {
    return { valid: false, error: 'Enter a valid 10-digit Indian mobile number', phoneE164: '', phone10: '' };
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  if (!INDIAN_MOBILE_REGEX.test(digits)) {
    return { valid: false, error: 'Enter a valid 10-digit Indian mobile number starting with 6-9', phoneE164: '', phone10: '' };
  }

  return {
    valid: true,
    phoneE164: `+91${digits}`,
    phone10: digits,
  };
}

/**
 * Masks an E.164 or 10-digit Indian phone number safely for pre-auth display (+91 ••••••3210).
 */
export function maskPhoneNumber(rawPhone) {
  const norm = normalizeIndianPhone(String(rawPhone || ''));
  const tail = norm.valid ? norm.phone10.slice(-4) : String(rawPhone || '').replace(/\D/g, '').slice(-4);
  if (!tail || tail.length < 4) return '+91 ••••••••••';
  return `+91 ••••••${tail}`;
}

/**
 * Strictly validates & normalizes a UPI VPA string (lowercase trimmed; rejects spaces, .., leading/trailing . or - before @).
 */
export function validateStrictUpiId(rawVpa) {
  if (rawVpa == null || typeof rawVpa !== 'string') {
    return { valid: false, error: 'UPI ID is required', upiId: '', localPart: '', handle: '' };
  }
  const normalized = rawVpa.trim().toLowerCase();
  if (!normalized) {
    return { valid: false, error: 'UPI ID is required', upiId: '', localPart: '', handle: '' };
  }
  if (/\s/.test(normalized)) {
    return { valid: false, error: 'UPI ID cannot contain spaces', upiId: '', localPart: '', handle: '' };
  }
  if (!UPI_VPA_BASE_REGEX.test(normalized)) {
    return {
      valid: false,
      error: 'Enter a valid UPI ID (e.g. ramesh.k@okhdfcbank or 9876543210@ybl)',
      upiId: '',
      localPart: '',
      handle: '',
    };
  }
  const [localPart, handle] = normalized.split('@');
  if (
    localPart.startsWith('.') ||
    localPart.startsWith('-') ||
    localPart.endsWith('.') ||
    localPart.endsWith('-') ||
    localPart.includes('..')
  ) {
    return {
      valid: false,
      error: 'UPI ID cannot start/end with dots or hyphens before @ or contain consecutive dots',
      upiId: '',
      localPart: '',
      handle: '',
    };
  }
  return {
    valid: true,
    upiId: normalized,
    localPart,
    handle: `@${handle}`,
  };
}

/**
 * Compares profile name vs NPCI registered name, returning EXACT | PARTIAL | MISMATCH.
 */
export function compareVpaRegisteredName(profileName, registeredName) {
  const tokenize = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

  const aTokens = tokenize(profileName);
  const bTokens = tokenize(registeredName);
  if (aTokens.length === 0 || bTokens.length === 0) return 'MISMATCH';

  const aJoined = aTokens.join(' ');
  const bJoined = bTokens.join(' ');
  if (aJoined === bJoined) return 'EXACT';

  // Compare without single-letter middle initials
  const aNoInit = aTokens.filter((t, i) => !(t.length === 1 && i > 0 && i < aTokens.length - 1));
  const bNoInit = bTokens.filter((t, i) => !(t.length === 1 && i > 0 && i < bTokens.length - 1));
  if (aNoInit.length > 0 && aNoInit.join(' ') === bNoInit.join(' ')) return 'EXACT';

  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let shared = 0;
  for (const t of setA) {
    if (setB.has(t)) shared += 1;
  }
  const minLen = Math.min(setA.size, setB.size);
  if (minLen > 0 && shared / minLen >= 0.5 && shared >= 1) {
    return 'PARTIAL';
  }
  return 'MISMATCH';
}

/**
 * Normalizes a PhonePe 10-digit mobile number or UPI ID (VPA) into a canonical UPI handle.
 * Examples:
 * - "9876543210" -> { valid: true, upiId: "9876543210@ybl", phonePeNumber: "9876543210" }
 * - "+91 98765 43210" -> { valid: true, upiId: "9876543210@ybl", phonePeNumber: "9876543210" }
 * - "ravi.driver@okicici" -> { valid: true, upiId: "ravi.driver@okicici", phonePeNumber: "" }
 * - "9876543210@ibl" -> { valid: true, upiId: "9876543210@ibl", phonePeNumber: "9876543210" }
 */
export function normalizeDriverUpiTarget(rawInput, defaultPhonePeHandle = '@ybl') {
  if (rawInput == null || typeof rawInput !== 'string') {
    return { valid: false, error: 'PhonePe number or UPI ID is required', upiId: '', phonePeNumber: '' };
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, error: 'PhonePe number or UPI ID is required', upiId: '', phonePeNumber: '' };
  }

  if (trimmed.includes('@')) {
    const vpaCheck = validateStrictUpiId(trimmed);
    if (!vpaCheck.valid) {
      return {
        valid: false,
        error: vpaCheck.error,
        upiId: '',
        phonePeNumber: '',
      };
    }

    const phonePeNumber = INDIAN_MOBILE_REGEX.test(vpaCheck.localPart) ? vpaCheck.localPart : '';
    return {
      valid: true,
      upiId: vpaCheck.upiId,
      phonePeNumber,
      displayHandle: vpaCheck.upiId,
    };
  }

  const phoneCheck = normalizeIndianPhone(trimmed);
  if (!phoneCheck.valid) {
    return {
      valid: false,
      error: 'Enter a valid 10-digit PhonePe mobile number or UPI ID (e.g. name@ybl)',
      upiId: '',
      phonePeNumber: '',
    };
  }

  const handle = defaultPhonePeHandle.startsWith('@') ? defaultPhonePeHandle : `@${defaultPhonePeHandle}`;
  return {
    valid: true,
    upiId: `${phoneCheck.phone10}${handle}`,
    phonePeNumber: phoneCheck.phone10,
    displayHandle: `${phoneCheck.phone10}${handle}`,
  };
}

export function validatePhonePeOrUpiInput(rawInput) {
  const res = normalizeDriverUpiTarget(rawInput);
  return res.valid ? '' : res.error;
}

/**
 * Derives canonical jobStatus from an order row safely across both legacy and new fields.
 */
export function deriveJobStatus(order) {
  if (!order) return JOB_STATUSES.DRAFT_LOCATION;

  if (order.payment_status === 'PAID' || order.paid_at || order.job_status === JOB_STATUSES.PAID) {
    return JOB_STATUSES.PAID;
  }

  const explicit = order.job_status || order.jobStatus;
  if (explicit && Object.values(JOB_STATUSES).includes(explicit)) {
    return explicit;
  }

  switch (String(order.status || '').toLowerCase()) {
    case 'pending':
      return JOB_STATUSES.DISPATCHED_PENDING_ACCEPTANCE;
    case 'assigned':
      return JOB_STATUSES.DRIVER_ACCEPTED;
    case 'picked_up':
    case 'in_transit':
      return JOB_STATUSES.IN_TRANSIT;
    case 'delivered':
      return order.payment_status === 'PAYMENT_PENDING'
        ? JOB_STATUSES.PAYMENT_PENDING
        : JOB_STATUSES.COMPLETED;
    case 'cancelled':
      return JOB_STATUSES.CANCELLED;
    default:
      return JOB_STATUSES.DRAFT_LOCATION;
  }
}

/**
 * Computes Haversine distance (meters) between two lat/lng points and checks arrival geofence.
 */
export function isWithinGeofenceMeters(lat1, lng1, lat2, lng2, radiusMeters = DEFAULT_ARRIVAL_GEOFENCE_METERS) {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);

  if (!Number.isFinite(aLat) || !Number.isFinite(aLng) || !Number.isFinite(bLat) || !Number.isFinite(bLng)) {
    return { withinGeofence: false, distanceMeters: null };
  }

  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const a = sinHalfLat * sinHalfLat + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinHalfLng * sinHalfLng;
  const distanceMeters = Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));

  return {
    withinGeofence: distanceMeters <= radiusMeters,
    distanceMeters,
  };
}
