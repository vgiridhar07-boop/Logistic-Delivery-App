import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { PaymentDatabase, getPaymentDb } from '../db/client.js';
import { ConflictError, ValidationError } from '../domain/errors.js';

/**
 * Deterministic recursive canonical JSON serializer.
 * Sorts all object keys lexicographically and preserves bigint precision deterministically.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'bigint') return `"__bigint:${value.toString()}"`;
  if (typeof value !== 'object') return JSON.stringify(value);

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();

  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(record[k])}`);
  return `{${entries.join(',')}}`;
}

export function hashCanonicalPayload(payload: unknown, requestPath: string): string {
  const canonical = `${requestPath}:${canonicalStringify(payload ?? {})}`;
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface IdempotencyLockResult {
  action: 'ACQUIRED' | 'REPLAY';
  responseStatus?: number;
  responseBody?: unknown;
}

export function acquireIdempotencyLock(
  db: PaymentDatabase,
  params: {
    merchantId: string;
    idempotencyKey: string;
    requestPath: string;
    requestHash: string;
    ttlSeconds?: number;
  }
): IdempotencyLockResult {
  const { merchantId, idempotencyKey, requestPath, requestHash, ttlSeconds = 86400 } = params;
  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  return db.withTransaction((tx) => {
    const existing = tx.queryOne<{
      request_path: string;
      request_hash: string;
      status: string;
      response_status: number | bigint | null;
      response_body: string | null;
      expires_at: string;
    }>(
      `SELECT request_path, request_hash, status, response_status, response_body, expires_at
       FROM idempotency_keys
       WHERE merchant_id = ? AND idempotency_key = ?`,
      [merchantId, idempotencyKey]
    );

    if (existing) {
      if (existing.expires_at <= nowIso) {
        // Expired key: replace cleanly
        tx.execute(
          `UPDATE idempotency_keys
           SET request_path = ?, request_hash = ?, status = 'in_progress',
               response_status = NULL, response_body = NULL, locked_at = ?, expires_at = ?
           WHERE merchant_id = ? AND idempotency_key = ?`,
          [requestPath, requestHash, nowIso, expiresAtIso, merchantId, idempotencyKey]
        );
        return { action: 'ACQUIRED' };
      }

      if (existing.request_hash !== requestHash) {
        throw new ConflictError(
          'Idempotency-Key reused with different request payload or endpoint',
          'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH'
        );
      }

      if (existing.status === 'in_progress') {
        throw new ConflictError(
          'A request with this Idempotency-Key is currently in progress',
          'IDEMPOTENCY_CONCURRENT_REQUEST'
        );
      }

      if (existing.status === 'completed' && existing.response_status != null && existing.response_body != null) {
        return {
          action: 'REPLAY',
          responseStatus: Number(existing.response_status),
          responseBody: JSON.parse(existing.response_body),
        };
      }

      // If previous attempt crashed (`failed`), re-acquire for safe retry
      tx.execute(
        `UPDATE idempotency_keys
         SET status = 'in_progress', locked_at = ?
         WHERE merchant_id = ? AND idempotency_key = ?`,
        [nowIso, merchantId, idempotencyKey]
      );
      return { action: 'ACQUIRED' };
    }

    tx.execute(
      `INSERT INTO idempotency_keys (
        merchant_id, idempotency_key, request_path, request_hash, status, locked_at, expires_at
      ) VALUES (?, ?, ?, ?, 'in_progress', ?, ?)`,
      [merchantId, idempotencyKey, requestPath, requestHash, nowIso, expiresAtIso]
    );

    return { action: 'ACQUIRED' };
  });
}

export function completeIdempotencyLock(
  db: PaymentDatabase,
  merchantId: string,
  idempotencyKey: string,
  responseStatus: number,
  responseBody: unknown
): void {
  const serialized = JSON.stringify(responseBody, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  db.withTransaction((tx) => {
    tx.execute(
      `UPDATE idempotency_keys
       SET status = 'completed', response_status = ?, response_body = ?
       WHERE merchant_id = ? AND idempotency_key = ?`,
      [responseStatus, serialized, merchantId, idempotencyKey]
    );
  });
}

export function failIdempotencyLock(
  db: PaymentDatabase,
  merchantId: string,
  idempotencyKey: string
): void {
  db.withTransaction((tx) => {
    tx.execute(
      `UPDATE idempotency_keys
       SET status = 'failed'
       WHERE merchant_id = ? AND idempotency_key = ? AND status = 'in_progress'`,
      [merchantId, idempotencyKey]
    );
  });
}

/**
 * Express middleware enforcing Idempotency-Key lock/replay on mutating APIs
 */
export function withIdempotency(dbProvider: () => PaymentDatabase = getPaymentDb) {
  return function idempotencyMiddleware(req: Request, res: Response, next: NextFunction): void {
    const rawKey = req.header('idempotency-key');
    if (!rawKey || rawKey.trim().length === 0 || rawKey.trim().length > 255) {
      const err = new ValidationError(
        'Missing or invalid required Idempotency-Key header on mutating endpoint',
        'IDEMPOTENCY_KEY_REQUIRED'
      );
      res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
      return;
    }

    const merchantId = req.merchantAuth?.merchantId;
    if (!merchantId) {
      res.status(401).json({ success: false, code: 'UNAUTHORIZED', error: 'Merchant context missing' });
      return;
    }

    const idempotencyKey = rawKey.trim();
    const requestPath = `${req.method}:${req.baseUrl}${req.path}`;
    const requestHash = hashCanonicalPayload(req.body || {}, requestPath);
    const db = dbProvider();

    let lockResult: IdempotencyLockResult;
    try {
      lockResult = acquireIdempotencyLock(db, {
        merchantId,
        idempotencyKey,
        requestPath,
        requestHash,
      });
    } catch (err) {
      if (err instanceof ConflictError) {
        res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
        return;
      }
      next(err);
      return;
    }

    if (lockResult.action === 'REPLAY') {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(lockResult.responseStatus || 200).json(lockResult.responseBody);
      return;
    }

    // Intercept outgoing response so completed result is persisted atomically in idempotency_keys
    const originalJson = res.json.bind(res);
    let finalized = false;

    res.json = ((body: unknown) => {
      if (!finalized) {
        finalized = true;
        const statusCode = res.statusCode || 200;
        if (statusCode >= 500) {
          failIdempotencyLock(db, merchantId, idempotencyKey);
        } else {
          completeIdempotencyLock(db, merchantId, idempotencyKey, statusCode, body);
        }
      }
      return originalJson(body);
    }) as typeof res.json;

    res.on('close', () => {
      if (!finalized && !res.writableEnded) {
        failIdempotencyLock(db, merchantId, idempotencyKey);
      }
    });

    next();
  };
}
