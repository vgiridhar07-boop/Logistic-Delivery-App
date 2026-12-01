import { ApiClient } from './apiClient.js';

/**
 * Isolated Client SDK helper for Hosted-Fields Card Tokenization.
 * Sends card fields strictly to the isolated `/api/v1/vault/tokenize` CDE edge,
 * returning only opaque `tok_...` + masked metadata. Raw card numbers never enter core APIs.
 */
export async function tokenizeCardViaHostedVault({
  cardNumber,
  expMonth,
  expYear,
  cvv,
}) {
  const cleanDigits = String(cardNumber || '').replace(/[\s-]/g, '');
  const res = await ApiClient.post('/api/v1/vault/tokenize', {
    cardNumber: cleanDigits,
    expMonth: Number.parseInt(String(expMonth), 10),
    expYear: Number.parseInt(String(expYear), 10),
    cvv: String(cvv || '').trim(),
    methodType: 'card',
  });

  if (!res.success || !res.data?.vaultToken) {
    throw new Error(res.error || 'Card tokenization failed');
  }

  return res.data;
}

export function generateClientIdempotencyKey(prefix = 'pay') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

/**
 * Formats minor integer units (string or bigint) into exact INR display without float rounding artifacts.
 */
export function formatMinorCurrency(minorValue, currency = 'INR') {
  const str = String(minorValue ?? '0').replace(/[^\d-]/g, '') || '0';
  const isNeg = str.startsWith('-');
  const absDigits = isNeg ? str.slice(1) : str;
  const padded = absDigits.padStart(3, '0');
  const whole = padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = padded.slice(-2);
  const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? 'EUR ' : currency === 'GBP' ? 'GBP ' : '₹';
  return `${isNeg ? '-' : ''}${symbol}${whole}.${frac}`;
}

export function rupeesToMinorInt(rupees) {
  const cleaned = String(rupees ?? '0').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    throw new Error(`Invalid major currency value: ${rupees}`);
  }
  const negative = cleaned.startsWith('-');
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const [whole = '0', frac = ''] = unsigned.split('.');
  const paddedFrac = (frac + '00').slice(0, 2);
  const minorBigInt = BigInt(whole) * 100n + BigInt(paddedFrac);
  const signed = negative ? -minorBigInt : minorBigInt;
  return signed.toString();
}
