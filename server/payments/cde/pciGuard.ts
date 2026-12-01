import { Request, Response, NextFunction } from 'express';
import { PciViolationError } from '../domain/errors.js';
import { isLuhnValid, paymentLogger } from './logger.js';

const BANNED_PCI_FIELD_PATTERNS = [
  /^pan$/i,
  /^card_?number$/i,
  /^primary_?account_?number$/i,
  /^cvv2?$/i,
  /^cvc2?$/i,
  /^security_?code$/i,
  /^track_?(?:data|1|2)$/i,
  /^magstripe$/i,
  /^card_?pin$/i,
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function detectPciContamination(value: unknown, pathSoFar = '$', depth = 0): string | null {
  if (depth > 12 || value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    if (UUID_RE.test(value.trim())) {
      return null;
    }
    // Reject if a string contains a raw Luhn-valid 13-19 digit PAN anywhere
    const candidates = value.match(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g);
    if (candidates) {
      for (const candidate of candidates) {
        const cleanDigits = candidate.replace(/[\s-]/g, '');
        if (cleanDigits.length >= 13 && cleanDigits.length <= 19 && isLuhnValid(cleanDigits)) {
          return `Raw Luhn-valid PAN sequence detected at ${pathSoFar}`;
        }
      }
    }
    return null;
  }

  if (typeof value !== 'object') {
    return null;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = detectPciContamination(value[i], `${pathSoFar}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    for (const pattern of BANNED_PCI_FIELD_PATTERNS) {
      if (pattern.test(key)) {
        return `Prohibited raw cardholder field '${key}' detected at ${pathSoFar}.${key}`;
      }
    }

    const hit = detectPciContamination(child, `${pathSoFar}.${key}`, depth + 1);
    if (hit) return hit;
  }

  return null;
}

/**
 * CDE Boundary Protection Middleware:
 * Rejects any API request containing raw PANs, CVVs, or track data with HTTP 400.
 * Never logs raw request body payloads when rejecting.
 */
export function pciGuardMiddleware(req: Request, res: Response, next: NextFunction): void {
  const bodyViolation = detectPciContamination(req.body, 'body');
  if (bodyViolation) {
    paymentLogger.warn('pci_guard_blocked_request', {
      method: req.method,
      path: req.originalUrl || req.path,
      reason: bodyViolation,
    });
    const err = new PciViolationError(
      'Raw cardholder data (PAN/CVV/track) is strictly prohibited in core API endpoints. Use hosted tokenization.'
    );
    res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
    return;
  }

  const queryViolation = detectPciContamination(req.query, 'query');
  if (queryViolation) {
    paymentLogger.warn('pci_guard_blocked_query', {
      method: req.method,
      path: req.originalUrl || req.path,
      reason: queryViolation,
    });
    res.status(400).json({
      success: false,
      code: 'PCI_SCOPE_VIOLATION',
      error: 'Prohibited raw cardholder data in query parameters',
    });
    return;
  }

  next();
}
