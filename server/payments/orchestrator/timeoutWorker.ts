import { PaymentDatabase, getPaymentDb } from '../db/client.js';
import { AcquirerAdapter, PaymentIntentStatus } from '../domain/types.js';
import { createMoney } from '../domain/money.js';
import { PaymentStateMachine, PaymentIntentRow } from './stateMachine.js';
import { paymentLogger } from '../cde/logger.js';

export interface ReconciliationHooks {
  onCaptured?: (tx: any, intent: PaymentIntentRow, actor: string) => void;
  onOutboxEvent?: (tx: any, merchantId: string, eventType: string, aggregateId: string, payload: Record<string, unknown>) => void;
}

export class TimeoutReconciliationWorker {
  private readonly db: PaymentDatabase;
  private readonly acquirers: Map<string, AcquirerAdapter>;
  private readonly hooks: ReconciliationHooks;
  private intervalHandle: NodeJS.Timeout | null = null;

  constructor(
    db?: PaymentDatabase,
    adapters: AcquirerAdapter[] = [],
    hooks: ReconciliationHooks = {}
  ) {
    this.db = db || getPaymentDb();
    this.acquirers = new Map(adapters.map((a) => [a.name, a]));
    this.hooks = hooks;
  }

  public registerAdapter(adapter: AcquirerAdapter): void {
    this.acquirers.set(adapter.name, adapter);
  }

  /**
   * Polls all pending_reconciliation charge_attempts once and resolves them cleanly.
   */
  public async pollOnce(): Promise<{
    scanned: number;
    resolved: Array<{ intentId: string; status: PaymentIntentStatus; acquirerTxId: string | null }>;
  }> {
    const pendingRows = this.db.query<{
      intent_id: string;
      merchant_id: string;
      capture_method: 'automatic' | 'manual';
      amount_minor: bigint;
      currency: string;
      attempt_id: string;
      acquirer_name: string;
      acquirer_tx_id: string | null;
    }>(
      `SELECT p.id AS intent_id, p.merchant_id, p.capture_method, p.amount_minor, p.currency,
              ca.id AS attempt_id, ca.acquirer_name, ca.acquirer_tx_id
       FROM payment_intents p
       JOIN charge_attempts ca ON ca.payment_intent_id = p.id
       WHERE p.status = 'pending_reconciliation'
         AND ca.status = 'pending_reconciliation'
       ORDER BY ca.created_at ASC`
    );

    const resolved: Array<{ intentId: string; status: PaymentIntentStatus; acquirerTxId: string | null }> = [];

    for (const row of pendingRows) {
      const adapter = this.acquirers.get(row.acquirer_name);
      if (!adapter || !row.acquirer_tx_id) {
        continue;
      }

      const upstreamStatus = await adapter.getTransactionStatus(row.acquirer_tx_id);
      if (upstreamStatus === 'UNKNOWN') {
        continue;
      }

      const targetStatus: PaymentIntentStatus =
        upstreamStatus === 'CAPTURED'
          ? 'captured'
          : upstreamStatus === 'AUTHORIZED'
          ? 'authorized'
          : 'failed';

      const attemptTarget =
        upstreamStatus === 'CAPTURED'
          ? 'captured'
          : upstreamStatus === 'AUTHORIZED'
          ? 'authorized'
          : 'hard_declined';

      const traceId = `reconcile_timeout_${row.attempt_id}`;

      const updatedIntent = this.db.withTransaction((tx) => {
        tx.execute(
          `UPDATE charge_attempts
           SET status = ?, updated_at = ?
           WHERE id = ?`,
          [attemptTarget, new Date().toISOString(), row.attempt_id]
        );

        const nextCaptured = targetStatus === 'captured' ? row.amount_minor : undefined;
        const transitioned = PaymentStateMachine.transition(tx, {
          intentId: row.intent_id,
          merchantId: row.merchant_id,
          nextStatus: targetStatus,
          actor: 'timeout_reconciliation_worker',
          reason: `Resolved pending_reconciliation from acquirer ${row.acquirer_name}: ${upstreamStatus}`,
          traceId,
          capturedMinor: nextCaptured,
        });

        if (targetStatus === 'captured' && this.hooks.onCaptured) {
          this.hooks.onCaptured(tx, transitioned, 'timeout_reconciliation_worker');
        }

        if (this.hooks.onOutboxEvent) {
          this.hooks.onOutboxEvent(
            tx,
            row.merchant_id,
            `payment_intent.${targetStatus}`,
            row.intent_id,
            {
              paymentIntentId: row.intent_id,
              status: targetStatus,
              amountMinor: transitioned.amount_minor.toString(),
              capturedMinor: transitioned.captured_minor.toString(),
              currency: transitioned.currency,
              resolvedBy: 'timeout_reconciliation_worker',
            }
          );
        }

        // Verify valid Money domain construct on resolved amount
        createMoney(transitioned.amount_minor, transitioned.currency);
        return transitioned;
      });

      paymentLogger.info('timeout_reconciliation_resolved', {
        intentId: row.intent_id,
        acquirerName: row.acquirer_name,
        resolvedStatus: targetStatus,
      });

      resolved.push({
        intentId: row.intent_id,
        status: updatedIntent.status,
        acquirerTxId: row.acquirer_tx_id,
      });
    }

    return { scanned: pendingRows.length, resolved };
  }

  public start(intervalMs = 5000): void {
    if (this.intervalHandle) return;
    this.intervalHandle = setInterval(() => {
      this.pollOnce().catch((err) => {
        paymentLogger.error('timeout_reconciliation_worker_error', { err });
      });
    }, intervalMs);
    this.intervalHandle.unref?.();
  }

  public stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }
}
