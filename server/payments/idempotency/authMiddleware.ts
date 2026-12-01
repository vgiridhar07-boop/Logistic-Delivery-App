import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { PaymentDatabase, PLATFORM_MERCHANT_ID, getPaymentDb } from '../db/client.js';
import { hashApiKey } from '../db/migrate.js';
import { ForbiddenError, UnauthorizedError } from '../domain/errors.js';

export interface MerchantAuthContext {
  merchantId: string;
  keyId: string;
  scopes: string[];
  environment: 'sandbox' | 'live';
  actor: string;
  customerRefRestriction?: string;
}

declare global {
  namespace Express {
    interface Request {
      merchantAuth?: MerchantAuthContext;
      rawBodyBuffer?: Buffer;
    }
  }
}

export function createApiAuthMiddleware(dbOrProvider?: PaymentDatabase | (() => PaymentDatabase)) {
  const getDb = (): PaymentDatabase => {
    if (!dbOrProvider) return getPaymentDb();
    return typeof dbOrProvider === 'function' ? dbOrProvider() : dbOrProvider;
  };

  return function authenticateMerchantOrSession(req: Request, res: Response, next: NextFunction): void {
    const apiKeyHeader = req.header('x-api-key');
    const authHeader = req.header('authorization');

    let rawApiKey: string | null = null;
    if (apiKeyHeader && apiKeyHeader.trim().length > 0) {
      rawApiKey = apiKeyHeader.trim();
    } else if (authHeader && authHeader.startsWith('Bearer gk_')) {
      rawApiKey = authHeader.slice('Bearer '.length).trim();
    }

    // 1. Scoped Merchant API Key Authentication (prefix lookup + crypto.timingSafeEqual)
    if (rawApiKey) {
      const lastUnderscore = rawApiKey.lastIndexOf('_');
      if (lastUnderscore <= 0) {
        res.status(401).json({
          success: false,
          code: 'INVALID_API_KEY_FORMAT',
          error: 'Malformed API key format',
        });
        return;
      }

      const keyPrefix = rawApiKey.slice(0, lastUnderscore);
      const database = getDb();
      const candidates = database.query<{
        id: string;
        merchant_id: string;
        key_prefix: string;
        key_hash: string;
        scopes: string;
        environment: 'sandbox' | 'live';
        merchant_status: string;
      }>(
        `SELECT k.id, k.merchant_id, k.key_prefix, k.key_hash, k.scopes, k.environment, m.status AS merchant_status
         FROM api_keys k
         JOIN merchants m ON m.id = k.merchant_id
         WHERE k.key_prefix = ? AND k.revoked_at IS NULL`,
        [keyPrefix]
      );

      const candidateHashHex = hashApiKey(rawApiKey);
      const candidateBuf = Buffer.from(candidateHashHex, 'hex');

      let matched: (typeof candidates)[number] | null = null;
      for (const row of candidates) {
        const storedBuf = Buffer.from(row.key_hash, 'hex');
        if (storedBuf.length === candidateBuf.length && crypto.timingSafeEqual(storedBuf, candidateBuf)) {
          matched = row;
          break;
        }
      }

      if (!matched) {
        const err = new UnauthorizedError('Invalid or revoked merchant API key', 'INVALID_API_KEY');
        res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
        return;
      }

      if (matched.merchant_status !== 'active') {
        const err = new ForbiddenError('Merchant account is not active', 'MERCHANT_INACTIVE');
        res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
        return;
      }

      let parsedScopes: string[] = [];
      try {
        parsedScopes = JSON.parse(matched.scopes) as string[];
      } catch {
        parsedScopes = [];
      }

      req.merchantAuth = {
        merchantId: matched.merchant_id,
        keyId: matched.id,
        scopes: parsedScopes,
        environment: matched.environment,
        actor: `api_key:${matched.key_prefix}:${matched.id.slice(0, 8)}`,
      };
      next();
      return;
    }

    // 2. Fallback Bridge: Authenticated Platform JWT (Bearer OR HttpOnly gt_session cookie)
    let jwtToken: string | null = null;
    let jwtSource: 'bearer' | 'cookie' | null = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      jwtToken = authHeader.slice('Bearer '.length).trim();
      jwtSource = 'bearer';
    } else if (req.headers.cookie) {
      const match = req.headers.cookie
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('gt_session='));
      if (match) {
        try {
          jwtToken = decodeURIComponent(match.slice('gt_session='.length));
        } catch {
          jwtToken = match.slice('gt_session='.length);
        }
        jwtSource = 'cookie';
      }
    }

    if (jwtToken) {
      const method = req.method.toUpperCase();
      if (jwtSource === 'cookie' && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        const csrfHeader = req.header('x-csrf-token') || '';
        const csrfMatch = (req.headers.cookie || '')
          .split(';')
          .map((c) => c.trim())
          .find((c) => c.startsWith('gt_csrf='));
        const csrfCookie = csrfMatch ? decodeURIComponent(csrfMatch.slice('gt_csrf='.length)) : '';
        const a = Buffer.from(csrfHeader.trim(), 'utf8');
        const b = Buffer.from(csrfCookie, 'utf8');
        if (!csrfHeader || !csrfCookie || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          res.status(403).json({
            success: false,
            code: 'CSRF_TOKEN_INVALID',
            error: 'Missing or invalid CSRF validation token',
          });
          return;
        }
      }

      const token = jwtToken;
      const jwtSecret = process.env.JWT_SECRET;
      if (!jwtSecret) {
        res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Authentication required' });
        return;
      }

      try {
        const decoded = jwt.verify(token, jwtSecret) as {
          userId?: string;
          id?: string;
          role?: string;
          email?: string;
        };
        const userId = decoded.userId || decoded.id;
        if (!userId || !decoded.role) {
          throw new UnauthorizedError('Invalid authentication token claims');
        }

        if (decoded.role === 'admin') {
          req.merchantAuth = {
            merchantId: PLATFORM_MERCHANT_ID,
            keyId: `jwt_admin_${userId}`,
            scopes: [
              'payments:read',
              'payments:write',
              'refunds:write',
              'ledger:read',
              'reconciliation:write',
              'outbox:manage',
            ],
            environment: process.env.NODE_ENV === 'production' ? 'live' : 'sandbox',
            actor: `admin:${userId}`,
          };
          next();
          return;
        }

        if (decoded.role === 'customer') {
          req.merchantAuth = {
            merchantId: PLATFORM_MERCHANT_ID,
            keyId: `jwt_cust_${userId}`,
            scopes: ['payments:read', 'payments:write'],
            environment: process.env.NODE_ENV === 'production' ? 'live' : 'sandbox',
            actor: `customer:${userId}`,
            customerRefRestriction: userId,
          };
          next();
          return;
        }

        res.status(403).json({
          success: false,
          code: 'ROLE_FORBIDDEN',
          error: 'Role is not authorized for payment operations',
        });
        return;
      } catch {
        res.status(401).json({
          success: false,
          code: 'INVALID_JWT_TOKEN',
          error: 'Invalid or expired authentication token',
        });
        return;
      }
    }

    res.status(401).json({
      success: false,
      code: 'AUTHENTICATION_REQUIRED',
      error: 'Missing X-API-Key or Bearer authorization credentials',
    });
  };
}

export function requireScopes(requiredScopes: readonly string[]) {
  return function scopeGuard(req: Request, res: Response, next: NextFunction): void {
    const auth = req.merchantAuth;
    if (!auth) {
      res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Unauthenticated request' });
      return;
    }

    const missing = requiredScopes.filter((s) => !auth.scopes.includes(s));
    if (missing.length > 0) {
      res.status(403).json({
        success: false,
        code: 'INSUFFICIENT_SCOPES',
        error: `Missing required API scopes: ${missing.join(', ')}`,
      });
      return;
    }

    next();
  };
}
