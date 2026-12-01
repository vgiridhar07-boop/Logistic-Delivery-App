import crypto from 'node:crypto';
import { PaymentDatabase, PaymentQueryExecutor, getPaymentDb } from '../db/client.js';
import { AcquirerAdapter, PaymentIntentStatus } from '../domain/types.js';
import { assertValidCurrency } from '../domain/money.js';
import { PaymentStateMachine, PaymentIntentRow } from '../orchestrator/stateMachine.js';
import { LedgerService } from '../ledger/ledgerService.js';
import { ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '../domain/errors.js';
import { paymentLogger } from '../cde/logger.js';

export interface OutboxEnqueueParams {
  merchantId: string;
  eventType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

export interface OutboxEventRow {
  id: string;
  merchant_id: string;
  event_type: string;
  aggregate_id: string;
  payload: string;
  status: 'pending' | 'processing' | 'delivered' | 'dead_letter';
  attempt_count: bigint;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

export function computeWebhookSignatureHeader(
  rawBody: string | Buffer,
  secret: string,
  timestampUnixSec = Math.floor(Date.now() / 1000)
): string {
  const payloadStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const signedPayload = `${timestampUnixSec}.${payloadStr}`;
  const hmacHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex');
  return `t=${timestampUnixSec},v1=${hmacHex}`;
}

export function verifyWebhookSignatureHeader(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string,
  maxAgeSeconds = 300,
  nowUnixSec = Math.floor(Date.now() / 1000)
): { valid: boolean; reason?: string; timestamp?: number } {
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { valid: false, reason: 'Missing Signature header' };
  }

  const parsed = signatureHeader.split(',').reduce<Record<string, string>>((acc, seg) => {
    const idx = seg.indexOf('=');
    if (idx > 0) {
      acc[seg.slice(0, idx).trim()] = seg.slice(idx + 1).trim();
    }
    return acc;
  }, {});

  if (!parsed.t || !parsed.v1) {
    return { valid: false, reason: 'Malformed signature header (expected t=...,v1=...)' };
  }

  const tsSec = Number.parseInt(parsed.t, 10);
  if (!Number.isFinite(tsSec)) {
    return { valid: false, reason: 'Invalid signature timestamp' };
  }

  if (Math.abs(nowUnixSec - tsSec) > maxAgeSeconds) {
    return { valid: false, reason: `Webhook timestamp outside ${maxAgeSeconds}s replay window` };
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${parsed.t}.${bodyStr}`, 'utf8')
    .digest('hex');

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const receivedBuf = Buffer.from(parsed.v1, 'hex');
    if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return { valid: false, reason: 'HMAC-SHA256 signature mismatch' };
    }
    return { valid: true, timestamp: tsSec };
  } catch {
    return { valid: false, reason: 'Invalid hex signature digest' };
  }
}

export class OutboxService {
  private readonly db: PaymentDatabase;

  constructor(db?: PaymentDatabase) {
    this.db = db || getPaymentDb();
  }

  /**
   * MUST be called inside the caller's active ACID DB transaction alongside payment/ledger writes.
   */
  public enqueue(tx: PaymentQueryExecutor, params: OutboxEnqueueParams): string {
    const id = crypto.randomUUID();
    const serialized = JSON.stringify(params.payload, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

    tx.execute(
      `INSERT INTO outbox_events (id, merchant_id, event_type, aggregate_id, payload, status, attempt_count, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`,
      [id, params.merchantId, params.eventType, params.aggregateId, serialized, new Date().toISOString()]
    );
    return id;
  }

  public listEvents(merchantId: string, limit = 50) {
    const rows = this.db.query<OutboxEventRow>(
      `SELECT * FROM outbox_events
       WHERE merchant_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [merchantId, limit]
    );
    return rows.map((r) => ({
      id: r.id,
      merchantId: r.merchant_id,
      eventType: r.event_type,
      aggregateId: r.aggregate_id,
      payload: JSON.parse(r.payload),
      status: r.status,
      attemptCount: Number(r.attempt_count),
      nextAttemptAt: r.next_attempt_at,
      lastError: r.last_error,
      createdAt: r.created_at,
      deliveredAt: r.delivered_at,
    }));
  }

  public replayEvent(merchantId: string, eventId: string) {
    const updated = this.db.withTransaction((tx) => {
      const existing = tx.queryOne<OutboxEventRow>(
        'SELECT * FROM outbox_events WHERE id = ? AND merchant_id = ?',
        [eventId, merchantId]
      );
      if (!existing) {
        throw new NotFoundError('Outbox event not found', 'OUTBOX_EVENT_NOT_FOUND');
      }
      tx.execute(
        `UPDATE outbox_events
         SET status = 'pending', next_attempt_at = ?, last_error = NULL
         WHERE id = ? AND merchant_id = ?`,
        [new Date().toISOString(), eventId, merchantId]
      );
      return tx.queryOne<OutboxEventRow>('SELECT * FROM outbox_events WHERE id = ?', [eventId]);
    });
    return updated;
  }
}

export type HttpDeliveryFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number }>;

export class WebhookDispatcher {
  private readonly db: PaymentDatabase;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly deliverFn: HttpDeliveryFn;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: {
    db?: PaymentDatabase;
    maxAttempts?: number;
    baseBackoffMs?: number;
    deliverFn?: HttpDeliveryFn;
  } = {}) {
    this.db = options.db || getPaymentDb();
    this.maxAttempts = options.maxAttempts ?? 8;
    this.baseBackoffMs = options.baseBackoffMs ?? 1000;
    this.deliverFn =
      options.deliverFn ||
      (async (url, init) => {
        const res = await fetch(url, init);
        return { ok: res.ok, status: res.status };
      });
  }

  /**
   * Claims due pending rows atomically (`BEGIN IMMEDIATE`), delivers signed HTTP webhooks,
   * and updates delivery status or exponential backoff + jitter (dead_letter after maxAttempts).
   */
  public async dispatchBatch(limit = 20): Promise<{
    claimed: number;
    delivered: number;
    retried: number;
    deadLettered: number;
  }> {
    const nowIso = new Date().toISOString();

    const claimed = this.db.withTransaction((tx) => {
      const dueRows = tx.query<
        OutboxEventRow & { webhook_url: string | null; webhook_secret_enc: string | null }
      >(
        `SELECT o.*, m.webhook_url, m.webhook_secret_enc
         FROM outbox_events o
         JOIN merchants m ON m.id = o.merchant_id
         WHERE o.status = 'pending' AND o.next_attempt_at <= ?
         ORDER BY o.created_at ASC
         LIMIT ?`,
        [nowIso, limit]
      );

      for (const row of dueRows) {
        tx.execute(
          `UPDATE outbox_events SET status = 'processing' WHERE id = ? AND status = 'pending'`,
          [row.id]
        );
      }
      return dueRows;
    });

    let delivered = 0;
    let retried = 0;
    let deadLettered = 0;

    for (const row of claimed) {
      const attemptNum = Number(row.attempt_count) + 1;

      if (!row.webhook_url || !row.webhook_secret_enc) {
        this.db.withTransaction((tx) => {
          tx.execute(
            `UPDATE outbox_events
             SET status = 'dead_letter', attempt_count = ?, last_error = ?
             WHERE id = ?`,
            [attemptNum, 'Merchant webhook_url or webhook_secret not configured', row.id]
          );
        });
        deadLettered += 1;
        continue;
      }

      const envelopeBody = JSON.stringify({
        id: row.id,
        eventType: row.event_type,
        aggregateId: row.aggregate_id,
        createdAt: row.created_at,
        data: JSON.parse(row.payload),
      });

      const signature = computeWebhookSignatureHeader(envelopeBody, row.webhook_secret_enc);

      let deliveryOk = false;
      let errMsg = '';
      try {
        const res = await this.deliverFn(row.webhook_url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Signature: signature,
            'X-Outbox-Event-Id': row.id,
          },
          body: envelopeBody,
          signal: AbortSignal.timeout(5000),
        });
        deliveryOk = res.ok;
        if (!res.ok) {
          errMsg = `HTTP ${res.status}`;
        }
      } catch (err) {
        errMsg = err instanceof Error ? err.message : 'Network error';
      }

      if (deliveryOk) {
        this.db.withTransaction((tx) => {
          tx.execute(
            `UPDATE outbox_events
             SET status = 'delivered', attempt_count = ?, delivered_at = ?, last_error = NULL
             WHERE id = ?`,
            [attemptNum, new Date().toISOString(), row.id]
          );
        });
        delivered += 1;
      } else if (attemptNum >= this.maxAttempts) {
        this.db.withTransaction((tx) => {
          tx.execute(
            `UPDATE outbox_events
             SET status = 'dead_letter', attempt_count = ?, last_error = ?
             WHERE id = ?`,
            [attemptNum, errMsg || 'Max retry attempts exhausted', row.id]
          );
        });
        deadLettered += 1;
      } else {
        // Exponential backoff + randomized jitter (up to +25%)
        const expDelay = this.baseBackoffMs * Math.pow(2, attemptNum - 1);
        const jitter = Math.floor(Math.random() * Math.max(10, expDelay * 0.25));
        const nextIso = new Date(Date.now() + expDelay + jitter).toISOString();
        this.db.withTransaction((tx) => {
          tx.execute(
            `UPDATE outbox_events
             SET status = 'pending', attempt_count = ?, next_attempt_at = ?, last_error = ?
             WHERE id = ?`,
            [attemptNum, nextIso, errMsg, row.id]
          );
        });
        retried += 1;
      }
    }

    return { claimed: claimed.length, delivered, retried, deadLettered };
  }

  public start(intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.dispatchBatch(20).catch((err) => {
        paymentLogger.error('outbox_webhook_dispatcher_error', { err });
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export class InboundWebhookProcessor {
  private readonly db: PaymentDatabase;
  private readonly adapters: Map<string, AcquirerAdapter>;
  private readonly ledger: LedgerService;
  private readonly outbox: OutboxService;

  constructor(
    db: PaymentDatabase,
    adapters: AcquirerAdapter[],
    ledger?: LedgerService,
    outbox?: OutboxService
  ) {
    this.db = db;
    this.adapters = new Map(adapters.map((a) => [a.name, a]));
    this.ledger = ledger || new LedgerService(db);
    this.outbox = outbox || new OutboxService(db);
  }

  public processInbound(params: {
    acquirerName: string;
    rawBody: Buffer;
    headers: Record<string, string | undefined>;
  }): { deduplicated: boolean; updated: boolean; eventId: string; status?: string } {
    const adapter = this.adapters.get(params.acquirerName);
    if (!adapter) {
      throw new NotFoundError(`Unknown acquirer '${params.acquirerName}'`, 'UNKNOWN_ACQUIRER');
    }

    const sigValid = adapter.verifyInboundWebhook(params.rawBody, params.headers);
    if (!sigValid) {
      throw new UnauthorizedError(
        'Invalid or expired inbound webhook signature',
        'INVALID_WEBHOOK_SIGNATURE'
      );
    }

    let parsed: {
      eventId?: string;
      eventType?: string;
      acquirerTxId?: string;
      paymentIntentId?: string;
    };
    try {
      parsed = JSON.parse(params.rawBody.toString('utf8'));
    } catch {
      throw new ValidationError('Invalid JSON payload in inbound webhook', 'INVALID_JSON');
    }

    if (!parsed.eventId || !parsed.eventType) {
      throw new ValidationError('Webhook must include eventId and eventType', 'MISSING_WEBHOOK_FIELDS');
    }

    const payloadHash = crypto.createHash('sha256').update(params.rawBody).digest('hex');

    return this.db.withTransaction((tx) => {
      // 1. Deduplicate by (acquirer_name, external_event_id)
      const dup = tx.queryOne<{ id: string }>(
        'SELECT id FROM inbound_webhook_events WHERE acquirer_name = ? AND external_event_id = ?',
        [params.acquirerName, parsed.eventId!]
      );
      if (dup) {
        return { deduplicated: true, updated: false, eventId: parsed.eventId! };
      }

      tx.execute(
        `INSERT INTO inbound_webhook_events (id, acquirer_name, external_event_id, payload_hash)
         VALUES (?, ?, ?, ?)`,
        [crypto.randomUUID(), params.acquirerName, parsed.eventId!, payloadHash]
      );

      // 2. Locate PaymentIntent via paymentIntentId or acquirerTxId
      let intentRow: PaymentIntentRow | undefined;
      if (parsed.paymentIntentId) {
        intentRow = tx.queryOne<PaymentIntentRow>('SELECT * FROM payment_intents WHERE id = ?', [
          parsed.paymentIntentId,
        ]);
      } else if (parsed.acquirerTxId) {
        const attempt = tx.queryOne<{ payment_intent_id: string }>(
          'SELECT payment_intent_id FROM charge_attempts WHERE acquirer_tx_id = ? AND acquirer_name = ?',
          [parsed.acquirerTxId, params.acquirerName]
        );
        if (attempt) {
          intentRow = tx.queryOne<PaymentIntentRow>('SELECT * FROM payment_intents WHERE id = ?', [
            attempt.payment_intent_id,
          ]);
        }
      }

      if (!intentRow) {
        return { deduplicated: false, updated: false, eventId: parsed.eventId! };
      }

      let targetStatus: PaymentIntentStatus | null = null;
      if (parsed.eventType === 'charge.captured') targetStatus = 'captured';
      else if (parsed.eventType === 'charge.authorized') targetStatus = 'authorized';
      else if (parsed.eventType === 'charge.failed') targetStatus = 'failed';
      else if (parsed.eventType === 'charge.settled') targetStatus = 'settled';

      if (!targetStatus) {
        return { deduplicated: false, updated: false, eventId: parsed.eventId! };
      }

      // Guard out-of-order / stale webhooks cleanly without breaking state machine
      if (
        intentRow.status === targetStatus ||
        !PaymentStateMachine.isTransitionAllowed(intentRow.status, targetStatus)
      ) {
        return {
          deduplicated: false,
          updated: false,
          eventId: parsed.eventId!,
          status: intentRow.status,
        };
      }

      const captureMinor = targetStatus === 'captured' ? intentRow.amount_minor : undefined;
      const updated = PaymentStateMachine.transition(tx, {
        intentId: intentRow.id,
        merchantId: intentRow.merchant_id,
        nextStatus: targetStatus,
        actor: `inbound_webhook:${params.acquirerName}`,
        reason: `Inbound webhook ${parsed.eventType} (${parsed.eventId})`,
        traceId: `wh_${parsed.eventId}`,
        capturedMinor: captureMinor,
      });

      if (targetStatus === 'captured' && intentRow.captured_minor === 0n) {
        this.ledger.postCaptureJournal(tx, {
          merchantId: updated.merchant_id,
          paymentIntentId: updated.id,
          captureMinor: updated.captured_minor,
          currency: assertValidCurrency(updated.currency),
        });
      }

      this.outbox.enqueue(tx, {
        merchantId: updated.merchant_id,
        eventType: `payment_intent.${targetStatus}`,
        aggregateId: updated.id,
        payload: {
          paymentIntentId: updated.id,
          status: updated.status,
          via: 'inbound_acquirer_webhook',
        },
      });

      return {
        deduplicated: false,
        updated: true,
        eventId: parsed.eventId!,
        status: updated.status,
      };
    });
  }
}
