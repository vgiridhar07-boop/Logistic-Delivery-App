import crypto from 'node:crypto';
import { PaymentDatabase, getPaymentDb } from '../db/client.js';
import { ISO4217Currency } from '../domain/types.js';
import { parseMinorUnits } from '../domain/money.js';
import { ValidationError } from '../domain/errors.js';
import { SYSTEM_ACCOUNTS } from '../ledger/ledgerService.js';

export interface SettlementRecordInput {
  acquirerTxId: string;
  paymentIntentId?: string;
  grossMinor: bigint | number | string;
  feeMinor: bigint | number | string;
  currency: ISO4217Currency;
  status: 'captured' | 'settled' | 'refunded';
}

export type DiscrepancyType =
  | 'missing_in_ledger'
  | 'missing_in_acquirer'
  | 'amount_mismatch'
  | 'fee_drift'
  | 'status_mismatch';

export interface ReconciliationDiscrepancyOutput {
  id: string;
  paymentIntentId: string | null;
  acquirerTxId: string | null;
  discrepancyType: DiscrepancyType;
  expectedMinor: string | null;
  actualMinor: string | null;
  currency: string;
}

export class ReconciliationService {
  private readonly db: PaymentDatabase;

  constructor(db?: PaymentDatabase) {
    this.db = db || getPaymentDb();
  }

  /**
   * Parses deterministic minor-unit CSV rows without any floating-point math.
   * Columns: acquirer_tx_id,payment_intent_id,gross_minor,fee_minor,currency,status
   */
  public parseSettlementCsv(csvText: string): SettlementRecordInput[] {
    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    if (lines.length === 0) return [];

    const firstLower = lines[0]!.toLowerCase();
    const startIdx = firstLower.includes('acquirer_tx_id') ? 1 : 0;

    const records: SettlementRecordInput[] = [];
    for (let i = startIdx; i < lines.length; i += 1) {
      const parts = lines[i]!.split(',').map((s) => s.trim());
      if (parts.length < 6) {
        throw new ValidationError(`Malformed CSV settlement line ${i + 1}`, 'INVALID_SETTLEMENT_CSV');
      }
      const [acquirerTxId, paymentIntentId, grossStr, feeStr, currency, status] = parts;
      if (!acquirerTxId || !currency || !status) {
        throw new ValidationError(`Missing fields in settlement line ${i + 1}`, 'INVALID_SETTLEMENT_CSV');
      }
      records.push({
        acquirerTxId,
        paymentIntentId: paymentIntentId || undefined,
        grossMinor: parseMinorUnits(grossStr, { allowZero: true, fieldName: 'grossMinor' }),
        feeMinor: parseMinorUnits(feeStr, { allowZero: true, fieldName: 'feeMinor' }),
        currency: currency as ISO4217Currency,
        status: status as SettlementRecordInput['status'],
      });
    }
    return records;
  }

  /**
   * Three-Way Reconciliation comparing:
   * 1) Acquirer settlement records
   * 2) Internal PaymentIntents + ChargeAttempts
   * 3) Double-entry sealed Ledger transactions
   */
  public run(params: {
    merchantId: string;
    runDate: string;
    acquirerName: string;
    settlementRecords: SettlementRecordInput[] | string;
  }) {
    const records =
      typeof params.settlementRecords === 'string'
        ? this.parseSettlementCsv(params.settlementRecords)
        : params.settlementRecords;

    const runId = crypto.randomUUID();

    return this.db.withTransaction((tx) => {
      tx.execute(
        `INSERT INTO reconciliation_runs (id, run_date, acquirer_name, status, matched_count, discrepancy_count)
         VALUES (?, ?, ?, 'running', 0, 0)`,
        [runId, params.runDate, params.acquirerName]
      );

      const seenIntentIds = new Set<string>();
      const discrepancies: ReconciliationDiscrepancyOutput[] = [];
      let matchedCount = 0;

      const recordDiscrepancy = (d: {
        paymentIntentId: string | null;
        acquirerTxId: string | null;
        type: DiscrepancyType;
        expectedMinor: bigint | null;
        actualMinor: bigint | null;
        currency: string;
      }) => {
        const id = crypto.randomUUID();
        tx.execute(
          `INSERT INTO reconciliation_discrepancies (
            id, reconciliation_run_id, payment_intent_id, acquirer_tx_id,
            discrepancy_type, expected_minor, actual_minor, currency
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            runId,
            d.paymentIntentId,
            d.acquirerTxId,
            d.type,
            d.expectedMinor,
            d.actualMinor,
            d.currency,
          ]
        );
        discrepancies.push({
          id,
          paymentIntentId: d.paymentIntentId,
          acquirerTxId: d.acquirerTxId,
          discrepancyType: d.type,
          expectedMinor: d.expectedMinor !== null ? d.expectedMinor.toString() : null,
          actualMinor: d.actualMinor !== null ? d.actualMinor.toString() : null,
          currency: d.currency,
        });
      };

      for (const rec of records) {
        const grossMinor = parseMinorUnits(rec.grossMinor, { allowZero: true, fieldName: 'grossMinor' });
        const feeMinor = parseMinorUnits(rec.feeMinor, { allowZero: true, fieldName: 'feeMinor' });

        // Locate ChargeAttempt & PaymentIntent for this merchant
        const attempt = tx.queryOne<{
          payment_intent_id: string;
          acquirer_name: string;
        }>(
          `SELECT ca.payment_intent_id, ca.acquirer_name
           FROM charge_attempts ca
           JOIN payment_intents pi ON pi.id = ca.payment_intent_id
           WHERE pi.merchant_id = ? AND (ca.acquirer_tx_id = ? OR pi.id = ?)
           ORDER BY ca.attempt_number DESC LIMIT 1`,
          [params.merchantId, rec.acquirerTxId, rec.paymentIntentId || '']
        );

        const intent = attempt
          ? tx.queryOne<{
              id: string;
              captured_minor: bigint;
              currency: string;
              status: string;
            }>('SELECT id, captured_minor, currency, status FROM payment_intents WHERE id = ? AND merchant_id = ?', [
              attempt.payment_intent_id,
              params.merchantId,
            ])
          : rec.paymentIntentId
          ? tx.queryOne<{
              id: string;
              captured_minor: bigint;
              currency: string;
              status: string;
            }>('SELECT id, captured_minor, currency, status FROM payment_intents WHERE id = ? AND merchant_id = ?', [
              rec.paymentIntentId,
              params.merchantId,
            ])
          : undefined;

        if (!intent) {
          recordDiscrepancy({
            paymentIntentId: null,
            acquirerTxId: rec.acquirerTxId,
            type: 'missing_in_ledger',
            expectedMinor: grossMinor,
            actualMinor: 0n,
            currency: rec.currency,
          });
          continue;
        }

        seenIntentIds.add(intent.id);

        // Verify posted sealed capture ledger entries exist
        const clearingSumRow = tx.queryOne<{ total: bigint | number }>(
          `SELECT COALESCE(SUM(le.amount_minor), 0) AS total
           FROM ledger_entries le
           JOIN ledger_transactions lt ON lt.id = le.ledger_transaction_id
           JOIN ledger_seals ls ON ls.ledger_transaction_id = lt.id
           JOIN ledger_accounts la ON la.id = le.ledger_account_id
           WHERE lt.reference_type = 'capture'
             AND lt.reference_id = ?
             AND la.account_code = ?
             AND le.direction = 'DEBIT'`,
          [intent.id, SYSTEM_ACCOUNTS.customerClearing(rec.currency)]
        );
        const ledgerGrossMinor = BigInt(clearingSumRow?.total || 0);

        if (ledgerGrossMinor === 0n) {
          recordDiscrepancy({
            paymentIntentId: intent.id,
            acquirerTxId: rec.acquirerTxId,
            type: 'missing_in_ledger',
            expectedMinor: grossMinor,
            actualMinor: 0n,
            currency: rec.currency,
          });
          continue;
        }

        let hasMismatch = false;

        // Check status alignment
        const validSettledStatuses = ['captured', 'settled', 'partially_refunded', 'refunded'];
        if (!validSettledStatuses.includes(intent.status)) {
          recordDiscrepancy({
            paymentIntentId: intent.id,
            acquirerTxId: rec.acquirerTxId,
            type: 'status_mismatch',
            expectedMinor: grossMinor,
            actualMinor: intent.captured_minor,
            currency: rec.currency,
          });
          hasMismatch = true;
        }

        // Check gross amount alignment across Acquirer Settlement vs Ledger vs Intent
        if (ledgerGrossMinor !== grossMinor || intent.captured_minor !== grossMinor) {
          recordDiscrepancy({
            paymentIntentId: intent.id,
            acquirerTxId: rec.acquirerTxId,
            type: 'amount_mismatch',
            expectedMinor: grossMinor,
            actualMinor: ledgerGrossMinor,
            currency: rec.currency,
          });
          hasMismatch = true;
        }

        // Check fee drift against PLATFORM_FEE_REVENUE credit in ledger
        const feeSumRow = tx.queryOne<{ total: bigint | number }>(
          `SELECT COALESCE(SUM(le.amount_minor), 0) AS total
           FROM ledger_entries le
           JOIN ledger_transactions lt ON lt.id = le.ledger_transaction_id
           JOIN ledger_seals ls ON ls.ledger_transaction_id = lt.id
           JOIN ledger_accounts la ON la.id = le.ledger_account_id
           WHERE lt.reference_type = 'capture'
             AND lt.reference_id = ?
             AND la.account_code = ?
             AND le.direction = 'CREDIT'`,
          [intent.id, SYSTEM_ACCOUNTS.platformFeeRevenue(rec.currency)]
        );
        const ledgerFeeMinor = BigInt(feeSumRow?.total || 0);

        if (ledgerFeeMinor !== feeMinor) {
          recordDiscrepancy({
            paymentIntentId: intent.id,
            acquirerTxId: rec.acquirerTxId,
            type: 'fee_drift',
            expectedMinor: ledgerFeeMinor,
            actualMinor: feeMinor,
            currency: rec.currency,
          });
          hasMismatch = true;
        }

        if (!hasMismatch) {
          matchedCount += 1;
        }
      }

      // Check for captured intents for this acquirer missing from settlement file
      const internalCapturedForAcquirer = tx.query<{
        id: string;
        captured_minor: bigint;
        currency: string;
        acquirer_tx_id: string | null;
      }>(
        `SELECT pi.id, pi.captured_minor, pi.currency, ca.acquirer_tx_id
         FROM payment_intents pi
         JOIN charge_attempts ca ON ca.payment_intent_id = pi.id
         WHERE pi.merchant_id = ?
           AND pi.captured_minor > 0
           AND ca.acquirer_name = ?
           AND ca.status = 'captured'`,
        [params.merchantId, params.acquirerName]
      );

      for (const internalRow of internalCapturedForAcquirer) {
        if (!seenIntentIds.has(internalRow.id)) {
          recordDiscrepancy({
            paymentIntentId: internalRow.id,
            acquirerTxId: internalRow.acquirer_tx_id,
            type: 'missing_in_acquirer',
            expectedMinor: internalRow.captured_minor,
            actualMinor: 0n,
            currency: internalRow.currency,
          });
        }
      }

      const finalStatus = discrepancies.length === 0 ? 'matched' : 'discrepancies_found';
      tx.execute(
        `UPDATE reconciliation_runs
         SET status = ?, matched_count = ?, discrepancy_count = ?
         WHERE id = ?`,
        [finalStatus, matchedCount, discrepancies.length, runId]
      );

      return {
        runId,
        runDate: params.runDate,
        acquirerName: params.acquirerName,
        status: finalStatus,
        matchedCount,
        discrepancyCount: discrepancies.length,
        discrepancies,
      };
    });
  }

  public listRuns(merchantId: string, limit = 20) {
    const runs = this.db.query<Record<string, unknown>>(
      'SELECT * FROM reconciliation_runs ORDER BY created_at DESC LIMIT ?',
      [limit]
    );
    return runs.map((run) => {
      const discrepancies = this.db.query<Record<string, unknown>>(
        `SELECT rd.*
         FROM reconciliation_discrepancies rd
         LEFT JOIN payment_intents pi ON pi.id = rd.payment_intent_id
         WHERE rd.reconciliation_run_id = ?
           AND (rd.payment_intent_id IS NULL OR pi.merchant_id = ?)`,
        [run.id as string, merchantId]
      );
      return {
        ...run,
        matched_count: Number(run.matched_count),
        discrepancy_count: Number(run.discrepancy_count),
        discrepancies: discrepancies.map((d) => ({
          ...d,
          expected_minor: d.expected_minor !== null ? String(d.expected_minor) : null,
          actual_minor: d.actual_minor !== null ? String(d.actual_minor) : null,
        })),
      };
    });
  }
}
