import crypto from 'node:crypto';
import { PaymentQueryExecutor } from '../db/client.js';
import { PaymentIntentStatus } from '../domain/types.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';

/**
 * Frozen Contract C: Deterministic State Transition Matrix
 */
export const TRANSITION_MATRIX: Readonly<Record<PaymentIntentStatus, readonly PaymentIntentStatus[]>> = {
  created: ['requires_payment_method', 'processing', 'canceled'],
  requires_payment_method: ['processing', 'canceled'],
  processing: ['requires_action', 'authorized', 'captured', 'pending_reconciliation', 'failed'],
  requires_action: ['processing', 'failed', 'canceled'],
  pending_reconciliation: ['authorized', 'captured', 'failed'],
  authorized: ['captured', 'canceled', 'failed'],
  captured: ['settled', 'partially_refunded', 'refunded'],
  settled: ['partially_refunded', 'refunded'],
  partially_refunded: ['partially_refunded', 'refunded'],
  refunded: [],
  failed: [],
  canceled: [],
};

export const TERMINAL_STATUSES: ReadonlySet<PaymentIntentStatus> = new Set([
  'refunded',
  'failed',
  'canceled',
]);

export interface PaymentIntentRow {
  id: string;
  merchant_id: string;
  customer_ref: string | null;
  amount_minor: bigint;
  captured_minor: bigint;
  refunded_minor: bigint;
  currency: string;
  capture_method: 'automatic' | 'manual';
  status: PaymentIntentStatus;
  payment_token_id: string | null;
  metadata: string;
  version: bigint;
  created_at: string;
  updated_at: string;
}

export interface TransitionParams {
  intentId: string;
  merchantId: string;
  nextStatus: PaymentIntentStatus;
  actor: string;
  reason: string;
  traceId: string;
  capturedMinor?: bigint;
  refundedMinor?: bigint;
  paymentTokenId?: string;
}

export class PaymentStateMachine {
  public static isTransitionAllowed(from: PaymentIntentStatus, to: PaymentIntentStatus): boolean {
    const allowed = TRANSITION_MATRIX[from];
    return Array.isArray(allowed) && allowed.includes(to);
  }

  /**
   * Executes a row-locked optimistic/serialized state transition inside an active ACID transaction.
   * Increments `version` and appends an immutable audit row to `payment_state_events`.
   */
  public static transition(tx: PaymentQueryExecutor, params: TransitionParams): PaymentIntentRow {
    const { intentId, merchantId, nextStatus, actor, reason, traceId, capturedMinor, refundedMinor, paymentTokenId } = params;

    const current = tx.queryOne<PaymentIntentRow>(
      'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
      [intentId, merchantId]
    );

    if (!current) {
      throw new NotFoundError('PaymentIntent not found for merchant', 'PAYMENT_INTENT_NOT_FOUND');
    }

    if (TERMINAL_STATUSES.has(current.status)) {
      throw new ConflictError(
        `PaymentIntent '${intentId}' is in immutable terminal state '${current.status}' and cannot transition to '${nextStatus}'`,
        'ILLEGAL_STATE_TRANSITION',
        { from: current.status, to: nextStatus }
      );
    }

    if (!this.isTransitionAllowed(current.status, nextStatus)) {
      throw new ConflictError(
        `Illegal state transition for PaymentIntent '${intentId}': ${current.status} -> ${nextStatus}`,
        'ILLEGAL_STATE_TRANSITION',
        { from: current.status, to: nextStatus }
      );
    }

    const nextCaptured = capturedMinor !== undefined ? capturedMinor : current.captured_minor;
    const nextRefunded = refundedMinor !== undefined ? refundedMinor : current.refunded_minor;
    const nextTokenId = paymentTokenId !== undefined ? paymentTokenId : current.payment_token_id;
    const nowIso = new Date().toISOString();

    const res = tx.execute(
      `UPDATE payment_intents
       SET status = ?,
           captured_minor = ?,
           refunded_minor = ?,
           payment_token_id = ?,
           version = version + 1,
           updated_at = ?
       WHERE id = ? AND merchant_id = ? AND version = ?`,
      [nextStatus, nextCaptured, nextRefunded, nextTokenId, nowIso, intentId, merchantId, current.version]
    );

    if (Number(res.changes) !== 1) {
      throw new ConflictError(
        `Concurrent modification detected on PaymentIntent '${intentId}'`,
        'CONCURRENT_MODIFICATION'
      );
    }

    tx.execute(
      `INSERT INTO payment_state_events (id, payment_intent_id, from_status, to_status, actor, reason, trace_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), intentId, current.status, nextStatus, actor, reason, traceId]
    );

    const updated = tx.queryOne<PaymentIntentRow>(
      'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
      [intentId, merchantId]
    );

    if (!updated) {
      throw new Error('Failed to reload PaymentIntent after transition');
    }

    return updated;
  }
}
