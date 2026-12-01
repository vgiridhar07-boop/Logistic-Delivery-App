import crypto from 'node:crypto';
import { PaymentDatabase, PaymentQueryExecutor, getPaymentDb } from '../db/client.js';
import { ISO4217Currency, LedgerAccountType, LedgerDirection, LedgerReferenceType } from '../domain/types.js';
import { computeProportionalRefundSplit, createMoney, splitGrossAmount } from '../domain/money.js';
import { ValidationError } from '../domain/errors.js';

export interface LedgerEntryInput {
  accountCode: string;
  accountType: LedgerAccountType;
  merchantId?: string | null;
  direction: LedgerDirection;
  amountMinor: bigint;
  currency: ISO4217Currency;
}

export interface PostTransactionParams {
  referenceType: LedgerReferenceType;
  referenceId: string;
  description: string;
  entries: LedgerEntryInput[];
}

export interface ComputedAccountBalance {
  accountId: string;
  accountCode: string;
  accountType: LedgerAccountType;
  merchantId: string | null;
  currency: ISO4217Currency;
  debitsMinor: bigint;
  creditsMinor: bigint;
  /** Positive in normal accounting direction (Debit-normal for asset/expense, Credit-normal for liability/equity/revenue) */
  normalBalanceMinor: bigint;
  /** Signed debits minus credits */
  netSignedMinor: bigint;
}

export const SYSTEM_ACCOUNTS = {
  customerClearing: (ccy: ISO4217Currency) => `SYS:CUSTOMER_CLEARING:${ccy}`,
  platformFeeRevenue: (ccy: ISO4217Currency) => `SYS:PLATFORM_FEE_REVENUE:${ccy}`,
  bankSettlement: (ccy: ISO4217Currency) => `SYS:BANK_SETTLEMENT:${ccy}`,
  merchantPayable: (merchantId: string, ccy: ISO4217Currency) => `MERCH:${merchantId}:PAYABLE:${ccy}`,
  merchantReserveHold: (merchantId: string, ccy: ISO4217Currency) => `MERCH:${merchantId}:RESERVE_HOLD:${ccy}`,
};

export class LedgerService {
  private readonly db: PaymentDatabase;
  private readonly defaultFeeBps: bigint;

  constructor(db?: PaymentDatabase, defaultFeeBps = 200n) {
    this.db = db || getPaymentDb();
    this.defaultFeeBps = defaultFeeBps;
  }

  public ensureAccount(
    tx: PaymentQueryExecutor,
    params: {
      accountCode: string;
      accountType: LedgerAccountType;
      currency: ISO4217Currency;
      merchantId?: string | null;
    }
  ): string {
    const existing = tx.queryOne<{ id: string }>(
      'SELECT id FROM ledger_accounts WHERE account_code = ?',
      [params.accountCode]
    );
    if (existing) {
      return existing.id;
    }

    const id = crypto.randomUUID();
    tx.execute(
      `INSERT INTO ledger_accounts (id, merchant_id, account_code, account_type, currency)
       VALUES (?, ?, ?, ?, ?)`,
      [id, params.merchantId || null, params.accountCode, params.accountType, params.currency]
    );
    return id;
  }

  /**
   * Provisions standard Chart of Accounts for a merchant + currency inside active tx
   */
  public ensureChartOfAccounts(tx: PaymentQueryExecutor, merchantId: string, currency: ISO4217Currency): void {
    this.ensureAccount(tx, {
      accountCode: SYSTEM_ACCOUNTS.customerClearing(currency),
      accountType: 'asset',
      currency,
      merchantId: null,
    });
    this.ensureAccount(tx, {
      accountCode: SYSTEM_ACCOUNTS.merchantPayable(merchantId, currency),
      accountType: 'liability',
      currency,
      merchantId,
    });
    this.ensureAccount(tx, {
      accountCode: SYSTEM_ACCOUNTS.platformFeeRevenue(currency),
      accountType: 'revenue',
      currency,
      merchantId: null,
    });
    this.ensureAccount(tx, {
      accountCode: SYSTEM_ACCOUNTS.merchantReserveHold(merchantId, currency),
      accountType: 'liability',
      currency,
      merchantId,
    });
    this.ensureAccount(tx, {
      accountCode: SYSTEM_ACCOUNTS.bankSettlement(currency),
      accountType: 'asset',
      currency,
      merchantId: null,
    });
  }

  /**
   * Appends an immutable, balanced double-entry journal batch inside the caller's ACID transaction.
   * Sealed in ledger_seals to trigger DB-level zero-sum assertion.
   */
  public postTransaction(tx: PaymentQueryExecutor, params: PostTransactionParams): string {
    const { referenceType, referenceId, description, entries } = params;

    if (entries.length < 2) {
      throw new ValidationError('Double-entry transaction requires at least 2 ledger legs', 'LEDGER_TOO_FEW_LEGS');
    }

    const currencies = new Set<ISO4217Currency>();
    let totalDebits = 0n;
    let totalCredits = 0n;

    for (const leg of entries) {
      createMoney(leg.amountMinor, leg.currency); // rejects non-bigint / non-positive / bad ISO-4217
      currencies.add(leg.currency);
      if (leg.direction === 'DEBIT') {
        totalDebits += leg.amountMinor;
      } else if (leg.direction === 'CREDIT') {
        totalCredits += leg.amountMinor;
      } else {
        throw new ValidationError(`Invalid ledger direction '${String(leg.direction)}'`, 'INVALID_LEDGER_DIRECTION');
      }
    }

    if (currencies.size !== 1) {
      throw new ValidationError('Single ledger transaction cannot mix currencies', 'LEDGER_MIXED_CURRENCY');
    }

    if (totalDebits !== totalCredits) {
      throw new ValidationError(
        `Unbalanced ledger transaction: debits (${totalDebits}) !== credits (${totalCredits})`,
        'LEDGER_UNBALANCED'
      );
    }

    const txId = crypto.randomUUID();
    tx.execute(
      `INSERT INTO ledger_transactions (id, reference_type, reference_id, description)
       VALUES (?, ?, ?, ?)`,
      [txId, referenceType, referenceId, description]
    );

    for (const leg of entries) {
      const accountId = this.ensureAccount(tx, {
        accountCode: leg.accountCode,
        accountType: leg.accountType,
        currency: leg.currency,
        merchantId: leg.merchantId ?? null,
      });

      tx.execute(
        `INSERT INTO ledger_entries (id, ledger_transaction_id, ledger_account_id, direction, amount_minor, currency)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), txId, accountId, leg.direction, leg.amountMinor, leg.currency]
      );
    }

    // Triggers SQLite zero-sum + single-currency + min-2-legs check trigger at DB level
    tx.execute(`INSERT INTO ledger_seals (ledger_transaction_id) VALUES (?)`, [txId]);

    return txId;
  }

  /**
   * Posts balanced capture journal inside capture transaction:
   * - DEBIT SYS:CUSTOMER_CLEARING:<CCY> (gross)
   * - CREDIT MERCH:<id>:PAYABLE:<CCY> (net)
   * - CREDIT SYS:PLATFORM_FEE_REVENUE:<CCY> (fee, when > 0)
   */
  public postCaptureJournal(
    tx: PaymentQueryExecutor,
    params: {
      merchantId: string;
      paymentIntentId: string;
      captureMinor: bigint;
      currency: ISO4217Currency;
      platformFeeBps?: bigint;
    }
  ): string {
    const feeBps = params.platformFeeBps ?? this.defaultFeeBps;
    this.ensureChartOfAccounts(tx, params.merchantId, params.currency);

    const grossMoney = createMoney(params.captureMinor, params.currency);
    const split = splitGrossAmount(grossMoney, feeBps);

    const entries: LedgerEntryInput[] = [
      {
        accountCode: SYSTEM_ACCOUNTS.customerClearing(params.currency),
        accountType: 'asset',
        merchantId: null,
        direction: 'DEBIT',
        amountMinor: split.gross.amountMinor,
        currency: params.currency,
      },
      {
        accountCode: SYSTEM_ACCOUNTS.merchantPayable(params.merchantId, params.currency),
        accountType: 'liability',
        merchantId: params.merchantId,
        direction: 'CREDIT',
        amountMinor: split.merchantNet.amountMinor,
        currency: params.currency,
      },
    ];

    if (split.platformFee.amountMinor > 0n) {
      entries.push({
        accountCode: SYSTEM_ACCOUNTS.platformFeeRevenue(params.currency),
        accountType: 'revenue',
        merchantId: null,
        direction: 'CREDIT',
        amountMinor: split.platformFee.amountMinor,
        currency: params.currency,
      });
    }

    return this.postTransaction(tx, {
      referenceType: 'capture',
      referenceId: params.paymentIntentId,
      description: `Capture for PaymentIntent ${params.paymentIntentId} (${split.gross.amountMinor} ${params.currency}, fee ${split.platformFee.amountMinor})`,
      entries,
    });
  }

  /**
   * Posts reversing journal legs for full or partial refund inside the refund ACID transaction:
   * - DEBIT MERCH:<id>:PAYABLE:<CCY> (proportional net)
   * - DEBIT SYS:PLATFORM_FEE_REVENUE:<CCY> (proportional fee, bounded by captured fee)
   * - CREDIT SYS:CUSTOMER_CLEARING:<CCY> (gross refund)
   */
  public postRefundJournal(
    tx: PaymentQueryExecutor,
    params: {
      merchantId: string;
      paymentIntentId: string;
      refundId: string;
      refundMinor: bigint;
      capturedGrossMinor: bigint;
      previouslyRefundedGrossMinor: bigint;
      currency: ISO4217Currency;
    }
  ): string {
    const {
      merchantId,
      paymentIntentId,
      refundId,
      refundMinor,
      capturedGrossMinor,
      previouslyRefundedGrossMinor,
      currency,
    } = params;

    this.ensureChartOfAccounts(tx, merchantId, currency);

    // Derive exact captured platform fee & previously refunded fee strictly from posted ledger entries
    const capFeeRow = tx.queryOne<{ total: bigint | number }>(
      `SELECT COALESCE(SUM(le.amount_minor), 0) AS total
       FROM ledger_entries le
       JOIN ledger_transactions lt ON lt.id = le.ledger_transaction_id
       JOIN ledger_seals ls ON ls.ledger_transaction_id = lt.id
       JOIN ledger_accounts la ON la.id = le.ledger_account_id
       WHERE lt.reference_type = 'capture'
         AND lt.reference_id = ?
         AND la.account_code = ?
         AND le.direction = 'CREDIT'`,
      [paymentIntentId, SYSTEM_ACCOUNTS.platformFeeRevenue(currency)]
    );

    const prevRefFeeRow = tx.queryOne<{ total: bigint | number }>(
      `SELECT COALESCE(SUM(le.amount_minor), 0) AS total
       FROM ledger_entries le
       JOIN ledger_transactions lt ON lt.id = le.ledger_transaction_id
       JOIN ledger_seals ls ON ls.ledger_transaction_id = lt.id
       JOIN ledger_accounts la ON la.id = le.ledger_account_id
       WHERE lt.reference_type = 'refund'
         AND lt.reference_id IN (SELECT id FROM refunds WHERE payment_intent_id = ? AND status = 'succeeded' AND id <> ?)
         AND la.account_code = ?
         AND le.direction = 'DEBIT'`,
      [paymentIntentId, refundId, SYSTEM_ACCOUNTS.platformFeeRevenue(currency)]
    );

    const capturedFeeMinor = BigInt(capFeeRow?.total || 0);
    const prevRefundedFeeMinor = BigInt(prevRefFeeRow?.total || 0);

    const { refundFeeMinor, refundNetMinor } = computeProportionalRefundSplit({
      refundMinor,
      capturedGrossMinor,
      capturedFeeMinor,
      previouslyRefundedMinor: previouslyRefundedGrossMinor,
      previouslyRefundedFeeMinor: prevRefundedFeeMinor,
      currency,
    });

    const entries: LedgerEntryInput[] = [
      {
        accountCode: SYSTEM_ACCOUNTS.customerClearing(currency),
        accountType: 'asset',
        merchantId: null,
        direction: 'CREDIT',
        amountMinor: refundMinor,
        currency,
      },
    ];

    if (refundNetMinor > 0n) {
      entries.push({
        accountCode: SYSTEM_ACCOUNTS.merchantPayable(merchantId, currency),
        accountType: 'liability',
        merchantId,
        direction: 'DEBIT',
        amountMinor: refundNetMinor,
        currency,
      });
    }

    if (refundFeeMinor > 0n) {
      entries.push({
        accountCode: SYSTEM_ACCOUNTS.platformFeeRevenue(currency),
        accountType: 'revenue',
        merchantId: null,
        direction: 'DEBIT',
        amountMinor: refundFeeMinor,
        currency,
      });
    }

    return this.postTransaction(tx, {
      referenceType: 'refund',
      referenceId: refundId,
      description: `Refund ${refundId} for PaymentIntent ${paymentIntentId} (${refundMinor} ${currency})`,
      entries,
    });
  }

  /**
   * Computes account balance strictly from sealed immutable ledger_entries (zero mutable columns).
   */
  public getAccountBalance(accountCode: string, tx?: PaymentQueryExecutor): ComputedAccountBalance | null {
    const exec = tx || this.db;
    const acc = exec.queryOne<{
      id: string;
      account_code: string;
      account_type: LedgerAccountType;
      merchant_id: string | null;
      currency: ISO4217Currency;
    }>('SELECT id, account_code, account_type, merchant_id, currency FROM ledger_accounts WHERE account_code = ?', [
      accountCode,
    ]);

    if (!acc) return null;

    const sums = exec.queryOne<{ debits: bigint | number; credits: bigint | number }>(
      `SELECT
         COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount_minor ELSE 0 END), 0) AS debits,
         COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount_minor ELSE 0 END), 0) AS credits
       FROM ledger_entries le
       JOIN ledger_seals ls ON ls.ledger_transaction_id = le.ledger_transaction_id
       WHERE le.ledger_account_id = ?`,
      [acc.id]
    );

    const debitsMinor = BigInt(sums?.debits || 0);
    const creditsMinor = BigInt(sums?.credits || 0);
    const netSignedMinor = debitsMinor - creditsMinor;
    const isDebitNormal = acc.account_type === 'asset' || acc.account_type === 'expense';
    const normalBalanceMinor = isDebitNormal ? debitsMinor - creditsMinor : creditsMinor - debitsMinor;

    return {
      accountId: acc.id,
      accountCode: acc.account_code,
      accountType: acc.account_type,
      merchantId: acc.merchant_id,
      currency: acc.currency,
      debitsMinor,
      creditsMinor,
      normalBalanceMinor,
      netSignedMinor,
    };
  }

  public listMerchantBalances(merchantId: string): ComputedAccountBalance[] {
    const accounts = this.db.query<{ account_code: string }>(
      `SELECT account_code FROM ledger_accounts
       WHERE merchant_id = ? OR merchant_id IS NULL
       ORDER BY account_code ASC`,
      [merchantId]
    );
    return accounts
      .map((a) => this.getAccountBalance(a.account_code))
      .filter((b): b is ComputedAccountBalance => b !== null);
  }

  public listRecentTransactions(merchantId: string, limit = 50) {
    const txRows = this.db.query<{
      id: string;
      reference_type: string;
      reference_id: string;
      description: string;
      posted_at: string;
    }>(
      `SELECT DISTINCT lt.id, lt.reference_type, lt.reference_id, lt.description, lt.posted_at
       FROM ledger_transactions lt
       JOIN ledger_seals ls ON ls.ledger_transaction_id = lt.id
       JOIN ledger_entries le ON le.ledger_transaction_id = lt.id
       JOIN ledger_accounts la ON la.id = le.ledger_account_id
       WHERE la.merchant_id = ? OR la.merchant_id IS NULL
       ORDER BY lt.posted_at DESC
       LIMIT ?`,
      [merchantId, limit]
    );

    return txRows.map((txRow) => {
      const legs = this.db.query<{
        id: string;
        account_code: string;
        account_type: string;
        direction: string;
        amount_minor: bigint;
        currency: string;
      }>(
        `SELECT le.id, la.account_code, la.account_type, le.direction, le.amount_minor, le.currency
         FROM ledger_entries le
         JOIN ledger_accounts la ON la.id = le.ledger_account_id
         WHERE le.ledger_transaction_id = ?`,
        [txRow.id]
      );

      return {
        ...txRow,
        entries: legs.map((l) => ({
          ...l,
          amount_minor: l.amount_minor.toString(),
        })),
      };
    });
  }
}
