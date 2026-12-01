/**
 * PCI-DSS Scope Isolation: Luhn-Aware Structured Logger & Recursive Secret Redactor
 *
 * Strips all 13-19 digit Luhn-valid Primary Account Numbers (PANs), CVV/CVC values,
 * track data, and secret tokens from objects, strings, stdout/stderr, and Error stacks.
 */

const PROHIBITED_CARD_KEYS = new Set([
  'pan',
  'cardnumber',
  'card_number',
  'primaryaccountnumber',
  'primary_account_number',
  'accountnumber',
  'account_number',
]);

const PROHIBITED_CVV_KEYS = new Set([
  'cvv',
  'cvc',
  'cvv2',
  'cvc2',
  'cav',
  'cid',
  'securitycode',
  'security_code',
  'trackdata',
  'track_data',
  'track1',
  'track2',
  'magstripe',
  'pin',
]);

const SECRET_KEYS = new Set([
  'password',
  'secret',
  'apikey',
  'api_key',
  'x_api_key',
  'authorization',
  'private_key',
  'privatekey',
  'webhook_secret',
  'webhooksecret',
  'client_secret',
]);

/**
 * Standard Mod-10 Luhn checksum validation
 */
export function isLuhnValid(digits: string): boolean {
  const clean = digits.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(clean)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = clean.length - 1; i >= 0; i -= 1) {
    let digit = clean.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Scrubs any Luhn-valid 13-19 digit PAN candidate (contiguous or space/dash grouped)
 * and inline cvv/cvc key=value pairs from arbitrary strings (messages, stack traces, URLs).
 */
export function redactLuhnStrings(input: string): string {
  if (!input) return input;

  // Match 13 to 19 digits optionally separated by single spaces or dashes
  let scrubbed = input.replace(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, (match) => {
    const digitsOnly = match.replace(/[\s-]/g, '');
    if (digitsOnly.length >= 13 && digitsOnly.length <= 19 && isLuhnValid(digitsOnly)) {
      return `[REDACTED_PAN_****${digitsOnly.slice(-4)}]`;
    }
    return match;
  });

  // Scrub inline cvv/cvc/track representations in URLs/messages/errors
  scrubbed = scrubbed.replace(
    /((?:cvv2?|cvc2?|security_code|track_?data|pin)["'=:\s]+)([^\s&,"'}]+)/gi,
    '$1[REDACTED]'
  );

  return scrubbed;
}

/**
 * Deeply clones and redacts arbitrary values, objects, arrays, and Error instances
 */
export function redactForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'string') {
    return redactLuhnStrings(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLuhnStrings(value.message || ''),
      stack: value.stack ? redactLuhnStrings(value.stack) : undefined,
      code: (value as Error & { code?: string }).code,
    };
  }

  if (Buffer.isBuffer(value)) {
    return redactLuhnStrings(value.toString('utf8'));
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase().replace(/[-\s]/g, '');

    if (PROHIBITED_CVV_KEYS.has(normalizedKey) || PROHIBITED_CVV_KEYS.has(key.toLowerCase())) {
      out[key] = '[REDACTED_CVV]';
    } else if (
      PROHIBITED_CARD_KEYS.has(normalizedKey) ||
      PROHIBITED_CARD_KEYS.has(key.toLowerCase())
    ) {
      const digits = String(val ?? '').replace(/\D/g, '');
      out[key] = digits.length >= 4 ? `****-****-****-${digits.slice(-4)}` : '[REDACTED_PAN]';
    } else if (
      SECRET_KEYS.has(normalizedKey) ||
      SECRET_KEYS.has(key.toLowerCase()) ||
      key.toLowerCase().includes('secret') ||
      key.toLowerCase().includes('password')
    ) {
      out[key] = '[REDACTED_SECRET]';
    } else {
      out[key] = redactForLog(val, seen);
    }
  }

  return out;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export type LogSink = (level: LogLevel, serializedLine: string) => void;

export class RedactedLogger {
  private readonly sink: LogSink;

  constructor(sink?: LogSink) {
    this.sink =
      sink ||
      ((level, line) => {
        if (level === 'error') {
          console.error(line);
        } else if (level === 'warn') {
          console.warn(line);
        } else {
          console.log(line);
        }
      });
  }

  private emit(level: LogLevel, event: string, context: Record<string, unknown> = {}): string {
    const sanitizedContext = redactForLog(context);
    const record = {
      ts: new Date().toISOString(),
      level,
      event: redactLuhnStrings(event),
      ...(typeof sanitizedContext === 'object' && sanitizedContext !== null ? sanitizedContext : {}),
    };
    const serialized = JSON.stringify(record);
    const finalLine = redactLuhnStrings(serialized);
    this.sink(level, finalLine);
    return finalLine;
  }

  public info(event: string, context?: Record<string, unknown>): string {
    return this.emit('info', event, context);
  }

  public warn(event: string, context?: Record<string, unknown>): string {
    return this.emit('warn', event, context);
  }

  public error(event: string, context?: Record<string, unknown>): string {
    return this.emit('error', event, context);
  }
}

export const paymentLogger = new RedactedLogger();
