import crypto from 'node:crypto';
import { PaymentDatabase, PaymentQueryExecutor, getPaymentDb } from '../db/client.js';
import {
  AcquirerAdapter,
  AcquirerAuthResult,
  CaptureMethod,
  ISO4217Currency,
  Money,
  PaymentIntentStatus,
  RiskEvaluationResult,
} from '../domain/types.js';
import { createMoney, parseMinorUnits } from '../domain/money.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../domain/errors.js';
import { HostedFieldsVaultProvider, TokenizedPaymentMethod } from '../cde/vault.js';
import { PaymentStateMachine, PaymentIntentRow } from './stateMachine.js';
import { SandboxAcquirerAdapter } from '../acquirers/sandboxFaultAdapter.js';
import { SmartAcquirerRouter } from '../acquirers/router.js';
import { PreAuthRiskEngine } from '../risk/riskEngine.js';
import { LedgerService } from '../ledger/ledgerService.js';
import { OutboxService } from '../outbox/outboxService.js';
import { paymentLogger } from '../cde/logger.js';

export interface OrchestratorHooks {
  evaluateRisk?: (tx: PaymentQueryExecutor, params: {
    merchantId: string;
    token: TokenizedPaymentMethod | null;
    ipAddress: string;
    ipCountryCode: string;
    amountMinor: bigint;
    currency: ISO4217Currency;
  }) => RiskEvaluationResult;

  onCaptured?: (tx: PaymentQueryExecutor, params: {
    intent: PaymentIntentRow;
    captureMinor: bigint;
    captureReferenceId: string;
    actor: string;
  }) => void;

  onRefunded?: (tx: PaymentQueryExecutor, params: {
    intent: PaymentIntentRow;
    refundId: string;
    refundMinor: bigint;
    actor: string;
  }) => void;

  onOutboxEvent?: (tx: PaymentQueryExecutor, params: {
    merchantId: string;
    eventType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
  }) => void;

  routeAcquirers?: (cardBin: string | null, attemptIndex: number) => AcquirerAdapter[];
}

export interface CreateIntentInput {
  merchantId: string;
  amountMinor: bigint | number | string;
  currency: ISO4217Currency;
  captureMethod?: CaptureMethod;
  customerRef?: string | null;
  paymentToken?: string;
  metadata?: Record<string, unknown>;
  actor: string;
  traceId?: string;
}

export interface ConfirmIntentInput {
  merchantId: string;
  intentId: string;
  paymentToken?: string;
  ipAddress?: string;
  ipCountryCode?: string;
  forceOutcome?: string;
  environment?: 'sandbox' | 'live';
  threeDsData?: { cavv: string; eci: string; dsTransId: string };
  actor: string;
  customerRefRestriction?: string;
  traceId?: string;
}

export class PaymentOrchestrator {
  private readonly db: PaymentDatabase;
  private readonly vault: HostedFieldsVaultProvider;
  private readonly ledger: LedgerService;
  private readonly outbox: OutboxService;
  private readonly riskEngine: PreAuthRiskEngine;
  private readonly acquirerRouter: SmartAcquirerRouter;
  private readonly defaultAdapter: AcquirerAdapter;
  private hooks: OrchestratorHooks;
  private readonly threeDsSecret: string;

  constructor(options: {
    db?: PaymentDatabase;
    vault?: HostedFieldsVaultProvider;
    ledger?: LedgerService;
    outbox?: OutboxService;
    riskEngine?: PreAuthRiskEngine;
    acquirerRouter?: SmartAcquirerRouter;
    defaultAdapter?: AcquirerAdapter;
    hooks?: OrchestratorHooks;
  } = {}) {
    this.db = options.db || getPaymentDb();
    this.vault = options.vault || new HostedFieldsVaultProvider(this.db);
    this.ledger = options.ledger || new LedgerService(this.db);
    this.outbox = options.outbox || new OutboxService(this.db);
    this.riskEngine = options.riskEngine || new PreAuthRiskEngine();
    const primaryAdapter = options.defaultAdapter || new SandboxAcquirerAdapter('sandbox_primary');
    const secondaryAdapter = new SandboxAcquirerAdapter('sandbox_secondary');
    this.acquirerRouter = options.acquirerRouter || new SmartAcquirerRouter(primaryAdapter, secondaryAdapter);
    this.defaultAdapter = primaryAdapter;
    this.hooks = {
      evaluateRisk: (tx, p) =>
        this.riskEngine.evaluate(tx, {
          merchantId: p.merchantId,
          fingerprint: p.token?.fingerprint || null,
          ipAddress: p.ipAddress,
          cardBin: p.token?.cardBin || null,
          ipCountryCode: p.ipCountryCode,
          amountMinor: p.amountMinor,
          currency: p.currency,
        }),
      routeAcquirers: (cardBin) => this.acquirerRouter.selectAdapters(cardBin),
      onCaptured: (tx, { intent, captureMinor }) => {
        this.ledger.postCaptureJournal(tx, {
          merchantId: intent.merchant_id,
          paymentIntentId: intent.id,
          captureMinor,
          currency: intent.currency as ISO4217Currency,
        });
      },
      onRefunded: (tx, { intent, refundId, refundMinor }) => {
        this.ledger.postRefundJournal(tx, {
          merchantId: intent.merchant_id,
          paymentIntentId: intent.id,
          refundId,
          refundMinor,
          capturedGrossMinor: intent.captured_minor,
          previouslyRefundedGrossMinor: intent.refunded_minor - refundMinor,
          currency: intent.currency as ISO4217Currency,
        });
      },
      onOutboxEvent: (tx, { merchantId, eventType, aggregateId, payload }) => {
        this.outbox.enqueue(tx, { merchantId, eventType, aggregateId, payload });
      },
      ...options.hooks,
    };
    this.threeDsSecret =
      process.env.THREE_DS_CALLBACK_SECRET || 'threeds_acs_callback_signing_secret_32chars_min';
  }

  public getOutboxService(): OutboxService {
    return this.outbox;
  }

  public getLedgerService(): LedgerService {
    return this.ledger;
  }

  public getAcquirerRouter(): SmartAcquirerRouter {
    return this.acquirerRouter;
  }

  public setHooks(hooks: OrchestratorHooks): void {
    this.hooks = { ...this.hooks, ...hooks };
  }

  public getDefaultAdapter(): AcquirerAdapter {
    return this.defaultAdapter;
  }

  public formatIntent(row: PaymentIntentRow) {
    let parsedMetadata: Record<string, unknown> = {};
    try {
      parsedMetadata = JSON.parse(row.metadata);
    } catch {
      parsedMetadata = {};
    }

    return {
      id: row.id,
      merchantId: row.merchant_id,
      customerRef: row.customer_ref,
      amountMinor: row.amount_minor.toString(),
      capturedMinor: row.captured_minor.toString(),
      refundedMinor: row.refunded_minor.toString(),
      currency: row.currency,
      captureMethod: row.capture_method,
      status: row.status,
      paymentTokenId: row.payment_token_id,
      metadata: parsedMetadata,
      version: Number(row.version),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public createIntent(input: CreateIntentInput) {
    const money: Money = createMoney(input.amountMinor, input.currency);
    const captureMethod: CaptureMethod = input.captureMethod || 'automatic';
    if (captureMethod !== 'automatic' && captureMethod !== 'manual') {
      throw new ValidationError('captureMethod must be automatic or manual', 'INVALID_CAPTURE_METHOD');
    }

    const traceId = input.traceId || `tr_${crypto.randomUUID()}`;
    const intentId = crypto.randomUUID();

    let resolvedToken: TokenizedPaymentMethod | null = null;
    if (input.paymentToken) {
      resolvedToken = this.vault.resolveToken(input.merchantId, input.paymentToken);
    }

    const initialStatus: PaymentIntentStatus = 'requires_payment_method';
    const metaJson = JSON.stringify(input.metadata || {});

    const row = this.db.withTransaction((tx) => {
      tx.execute(
        `INSERT INTO payment_intents (
          id, merchant_id, customer_ref, amount_minor, captured_minor, refunded_minor,
          currency, capture_method, status, payment_token_id, metadata, version
        ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 1)`,
        [
          intentId,
          input.merchantId,
          input.customerRef || null,
          money.amountMinor,
          money.currency,
          captureMethod,
          initialStatus,
          resolvedToken?.id || null,
          metaJson,
        ]
      );

      tx.execute(
        `INSERT INTO payment_state_events (id, payment_intent_id, from_status, to_status, actor, reason, trace_id)
         VALUES (?, ?, NULL, ?, ?, 'PaymentIntent created', ?)`,
        [crypto.randomUUID(), intentId, initialStatus, input.actor, traceId]
      );

      if (this.hooks.onOutboxEvent) {
        this.hooks.onOutboxEvent(tx, {
          merchantId: input.merchantId,
          eventType: 'payment_intent.created',
          aggregateId: intentId,
          payload: {
            paymentIntentId: intentId,
            amountMinor: money.amountMinor.toString(),
            currency: money.currency,
            status: initialStatus,
          },
        });
      }

      return tx.queryOne<PaymentIntentRow>('SELECT * FROM payment_intents WHERE id = ?', [intentId]);
    });

    if (!row) {
      throw new Error('Failed to create PaymentIntent');
    }

    return this.formatIntent(row);
  }

  public getIntent(
    merchantId: string,
    intentId: string,
    customerRefRestriction?: string
  ) {
    const row = this.db.queryOne<PaymentIntentRow>(
      'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
      [intentId, merchantId]
    );
    if (!row) {
      throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
    }
    if (customerRefRestriction && row.customer_ref !== customerRefRestriction) {
      throw new ForbiddenError('Cannot access another customer PaymentIntent', 'CUSTOMER_IDOR_FORBIDDEN');
    }

    const attempts = this.db.query<Record<string, unknown>>(
      'SELECT * FROM charge_attempts WHERE payment_intent_id = ? ORDER BY attempt_number ASC',
      [intentId]
    );
    const events = this.db.query<Record<string, unknown>>(
      'SELECT * FROM payment_state_events WHERE payment_intent_id = ? ORDER BY created_at ASC, rowid ASC',
      [intentId]
    );
    const refunds = this.db.query<Record<string, unknown>>(
      'SELECT * FROM refunds WHERE payment_intent_id = ? AND merchant_id = ? ORDER BY created_at ASC',
      [intentId, merchantId]
    );

    const sanitizeRow = (r: Record<string, unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) {
        out[k] = typeof v === 'bigint' ? v.toString() : v;
      }
      return out;
    };

    return {
      ...this.formatIntent(row),
      chargeAttempts: attempts.map((a) => ({
        ...sanitizeRow(a),
        attempt_number: Number(a.attempt_number),
        risk_score: a.risk_score !== null && a.risk_score !== undefined ? Number(a.risk_score) : null,
      })),
      stateTimeline: events.map(sanitizeRow),
      refunds: refunds.map(sanitizeRow),
    };
  }

  public listIntents(merchantId: string, customerRefRestriction?: string, limit = 50) {
    const rows = customerRefRestriction
      ? this.db.query<PaymentIntentRow>(
          'SELECT * FROM payment_intents WHERE merchant_id = ? AND customer_ref = ? ORDER BY created_at DESC LIMIT ?',
          [merchantId, customerRefRestriction, limit]
        )
      : this.db.query<PaymentIntentRow>(
          'SELECT * FROM payment_intents WHERE merchant_id = ? ORDER BY created_at DESC LIMIT ?',
          [merchantId, limit]
        );

    return rows.map((r) => this.formatIntent(r));
  }

  public signThreeDsToken(intentId: string, attemptId: string, merchantId: string): string {
    return crypto
      .createHmac('sha256', this.threeDsSecret)
      .update(`${merchantId}:${intentId}:${attemptId}`)
      .digest('hex');
  }

  public verifyThreeDsToken(intentId: string, attemptId: string, merchantId: string, sig: string): boolean {
    const expected = this.signThreeDsToken(intentId, attemptId, merchantId);
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(sig || '', 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  public async confirmIntent(input: ConfirmIntentInput) {
    const traceId = input.traceId || `tr_${crypto.randomUUID()}`;
    const forceOutcome = input.environment === 'live' ? undefined : input.forceOutcome;

    // 1. Short ACID Lock Tx 1: validate ownership, resolve token, evaluate risk, transition -> processing
    const prep = this.db.withTransaction((tx) => {
      const intent = tx.queryOne<PaymentIntentRow>(
        'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
        [input.intentId, input.merchantId]
      );
      if (!intent) {
        throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
      }
      if (input.customerRefRestriction && intent.customer_ref !== input.customerRefRestriction) {
        throw new ForbiddenError('Cannot confirm another customer PaymentIntent', 'CUSTOMER_IDOR_FORBIDDEN');
      }

      let tokenObj: TokenizedPaymentMethod | null = null;
      if (input.paymentToken) {
        tokenObj = this.vault.resolveToken(input.merchantId, input.paymentToken);
      } else if (intent.payment_token_id) {
        const tokRow = tx.queryOne<{ vault_token: string }>(
          'SELECT vault_token FROM payment_method_tokens WHERE id = ? AND merchant_id = ?',
          [intent.payment_token_id, input.merchantId]
        );
        if (tokRow) {
          tokenObj = this.vault.resolveToken(input.merchantId, tokRow.vault_token);
        }
      }

      if (!tokenObj) {
        throw new ValidationError('Payment method vault token is required to confirm PaymentIntent', 'MISSING_PAYMENT_TOKEN');
      }

      // Transition created / requires_payment_method / requires_action -> processing
      const processingIntent = PaymentStateMachine.transition(tx, {
        intentId: input.intentId,
        merchantId: input.merchantId,
        nextStatus: 'processing',
        actor: input.actor,
        reason: input.threeDsData ? '3DS2 challenge completed; resuming authorization' : 'Confirmation initiated',
        traceId,
        paymentTokenId: tokenObj.id,
      });

      const riskResult: RiskEvaluationResult = input.threeDsData
        ? { score: 20, decision: 'ALLOW', reasons: ['3DS2_CHALLENGE_VERIFIED'], latencyMs: 1 }
        : this.hooks.evaluateRisk
        ? this.hooks.evaluateRisk(tx, {
            merchantId: input.merchantId,
            token: tokenObj,
            ipAddress: input.ipAddress || '127.0.0.1',
            ipCountryCode: input.ipCountryCode || 'IN',
            amountMinor: processingIntent.amount_minor,
            currency: processingIntent.currency as ISO4217Currency,
          })
        : { score: 10, decision: 'ALLOW', reasons: [], latencyMs: 1 };

      // Count prior attempts safely
      const countRow = tx.queryOne<{ max_num: bigint | number | null }>(
        'SELECT COALESCE(MAX(attempt_number), 0) AS max_num FROM charge_attempts WHERE payment_intent_id = ?',
        [input.intentId]
      );
      const nextAttemptNumber = Number(countRow?.max_num || 0) + 1;

      // Handle Risk BLOCK immediately inside Tx 1 -> transition processing -> failed
      if (riskResult.decision === 'BLOCK') {
        const blockedAttemptId = crypto.randomUUID();
        tx.execute(
          `INSERT INTO charge_attempts (
            id, payment_intent_id, attempt_number, acquirer_name, amount_minor, currency,
            status, decline_code, raw_acquirer_code, risk_score, latency_ms
          ) VALUES (?, ?, ?, 'risk_engine', ?, ?, 'hard_declined', 'risk_velocity_blocked', ?, ?, ?)`,
          [
            blockedAttemptId,
            input.intentId,
            nextAttemptNumber,
            processingIntent.amount_minor,
            processingIntent.currency,
            riskResult.reasons.join('; '),
            riskResult.score,
            riskResult.latencyMs,
          ]
        );

        const failedIntent = PaymentStateMachine.transition(tx, {
          intentId: input.intentId,
          merchantId: input.merchantId,
          nextStatus: 'failed',
          actor: 'risk_engine',
          reason: `Risk blocked: ${riskResult.reasons.join(', ') || 'HIGH_RISK'}`,
          traceId,
        });

        if (this.hooks.onOutboxEvent) {
          this.hooks.onOutboxEvent(tx, {
            merchantId: input.merchantId,
            eventType: 'payment_intent.failed',
            aggregateId: input.intentId,
            payload: {
              paymentIntentId: input.intentId,
              status: 'failed',
              reason: 'risk_velocity_blocked',
              riskScore: riskResult.score,
            },
          });
        }

        return {
          shortCircuited: true as const,
          intent: failedIntent,
          riskResult,
          attemptId: blockedAttemptId,
        };
      }

      // Handle Risk CHALLENGE_3DS when 3DS proof hasn't yet completed
      if (riskResult.decision === 'CHALLENGE_3DS' && !input.threeDsData) {
        const challengeAttemptId = crypto.randomUUID();
        const challengeSig = this.signThreeDsToken(input.intentId, challengeAttemptId, input.merchantId);
        const acsUrl = `/api/v1/3ds/callback?intentId=${input.intentId}&attemptId=${challengeAttemptId}&sig=${challengeSig}`;

        tx.execute(
          `INSERT INTO charge_attempts (
            id, payment_intent_id, attempt_number, acquirer_name, amount_minor, currency,
            status, three_ds_status, three_ds_acs_url, risk_score, latency_ms
          ) VALUES (?, ?, ?, 'emv_3ds2_server', ?, ?, 'requires_3ds_challenge', 'challenge_required', ?, ?, ?)`,
          [
            challengeAttemptId,
            input.intentId,
            nextAttemptNumber,
            processingIntent.amount_minor,
            processingIntent.currency,
            acsUrl,
            riskResult.score,
            riskResult.latencyMs,
          ]
        );

        const actionIntent = PaymentStateMachine.transition(tx, {
          intentId: input.intentId,
          merchantId: input.merchantId,
          nextStatus: 'requires_action',
          actor: 'emv_3ds2_server',
          reason: `3DS2 challenge required by risk engine: ${riskResult.reasons.join(', ')}`,
          traceId,
        });

        if (this.hooks.onOutboxEvent) {
          this.hooks.onOutboxEvent(tx, {
            merchantId: input.merchantId,
            eventType: 'payment_intent.requires_action',
            aggregateId: input.intentId,
            payload: {
              paymentIntentId: input.intentId,
              status: 'requires_action',
              threeDsChallengeUrl: acsUrl,
              attemptId: challengeAttemptId,
              challengeSig,
            },
          });
        }

        return {
          shortCircuited: true as const,
          intent: actionIntent,
          riskResult,
          attemptId: challengeAttemptId,
          threeDsChallenge: {
            attemptId: challengeAttemptId,
            acsUrl,
            signature: challengeSig,
          },
        };
      }

      return {
        shortCircuited: false as const,
        intent: processingIntent,
        tokenObj,
        riskResult,
        nextAttemptNumber,
      };
    });

    if (prep.shortCircuited) {
      return {
        ...this.formatIntent(prep.intent),
        riskScore: prep.riskResult.score,
        riskDecision: prep.riskResult.decision,
        threeDsChallenge: 'threeDsChallenge' in prep ? prep.threeDsChallenge : undefined,
      };
    }

    // 2. External Async Acquirer Execution (ZERO DB lock held open across network boundary!)
    const adapters = this.hooks.routeAcquirers
      ? this.hooks.routeAcquirers(prep.tokenObj.cardBin, prep.nextAttemptNumber)
      : [this.defaultAdapter];

    const money = createMoney(prep.intent.amount_minor, prep.intent.currency);
    let currentAttemptNumber = prep.nextAttemptNumber;
    let finalAuthResult: AcquirerAuthResult | null = null;
    let finalAttemptId = '';
    let finalAcquirerName = '';

    for (let idx = 0; idx < adapters.length; idx += 1) {
      const adapter = adapters[idx]!;
      const attemptId = crypto.randomUUID();
      finalAttemptId = attemptId;
      finalAcquirerName = adapter.name;

      // Persist initiated attempt row cleanly in short Tx before network call
      this.db.withTransaction((tx) => {
        tx.execute(
          `INSERT INTO charge_attempts (
            id, payment_intent_id, attempt_number, acquirer_name, amount_minor, currency,
            status, risk_score
          ) VALUES (?, ?, ?, ?, ?, ?, 'initiated', ?)`,
          [
            attemptId,
            input.intentId,
            currentAttemptNumber,
            adapter.name,
            money.amountMinor,
            money.currency,
            prep.riskResult.score,
          ]
        );
      });

      const authResult = await adapter.authorize({
        paymentIntentId: input.intentId,
        attemptId,
        vaultToken: prep.tokenObj.vaultToken,
        amount: money,
        captureMethod: prep.intent.capture_method,
        threeDsData: input.threeDsData,
        cardBin: prep.tokenObj.cardBin,
        fingerprint: prep.tokenObj.fingerprint,
        forceOutcome,
        traceId,
      });

      finalAuthResult = authResult;

      // Timeout Rule: ZERO retry and ZERO failover on 504 / socket timeout!
      if (authResult.outcome === 'TIMEOUT') {
        this.acquirerRouter.circuitBreaker.recordFailure(adapter.name);
        break;
      }

      // Hard Decline Rule: ZERO failover on permanent decline!
      if (authResult.outcome === 'DECLINED' && authResult.declineCategory === 'HARD_DECLINE') {
        break;
      }

      // Soft Decline Rule: mark this attempt soft_declined and fail over if another acquirer exists!
      if (authResult.outcome === 'DECLINED' && authResult.declineCategory === 'SOFT_DECLINE') {
        this.acquirerRouter.circuitBreaker.recordFailure(adapter.name);
        this.db.withTransaction((tx) => {
          tx.execute(
            `UPDATE charge_attempts
             SET status = 'soft_declined', acquirer_tx_id = ?, decline_code = ?, raw_acquirer_code = ?,
                 latency_ms = ?, updated_at = ?
             WHERE id = ?`,
            [
              authResult.acquirerTxId || null,
              authResult.normalizedDeclineCode || 'soft_decline',
              authResult.rawAcquirerCode || null,
              authResult.latencyMs,
              new Date().toISOString(),
              attemptId,
            ]
          );
        });
        currentAttemptNumber += 1;
        continue;
      }

      // Authorized, Captured, or Requires 3DS
      this.acquirerRouter.circuitBreaker.recordSuccess(adapter.name);
      break;
    }

    if (!finalAuthResult) {
      throw new Error('No acquirer adapters available for routing');
    }

    // 3. Short ACID Lock Tx 2: Commit attempt outcome, intent state, ledger entries (if captured), and outbox event atomically!
    const resultPayload = this.db.withTransaction((tx) => {
      let attemptStatus = 'hard_declined';
      let nextIntentStatus: PaymentIntentStatus = 'failed';
      let nextCaptured: bigint | undefined = undefined;
      let threeDsChallengeMeta: { attemptId: string; acsUrl: string; signature: string } | undefined = undefined;

      if (finalAuthResult!.outcome === 'CAPTURED') {
        attemptStatus = 'captured';
        nextIntentStatus = 'captured';
        nextCaptured = prep.intent.amount_minor;
      } else if (finalAuthResult!.outcome === 'AUTHORIZED') {
        attemptStatus = 'authorized';
        nextIntentStatus = 'authorized';
      } else if (finalAuthResult!.outcome === 'REQUIRES_3DS') {
        attemptStatus = 'requires_3ds_challenge';
        nextIntentStatus = 'requires_action';
        const sig = this.signThreeDsToken(input.intentId, finalAttemptId, input.merchantId);
        const signedAcsUrl = `/api/v1/3ds/callback?intentId=${input.intentId}&attemptId=${finalAttemptId}&sig=${sig}`;
        finalAuthResult!.threeDsChallengeUrl = signedAcsUrl;
        threeDsChallengeMeta = {
          attemptId: finalAttemptId,
          acsUrl: signedAcsUrl,
          signature: sig,
        };
      } else if (finalAuthResult!.outcome === 'TIMEOUT') {
        attemptStatus = 'pending_reconciliation';
        nextIntentStatus = 'pending_reconciliation';
      } else {
        attemptStatus =
          finalAuthResult!.declineCategory === 'SOFT_DECLINE' ? 'soft_declined' : 'hard_declined';
        nextIntentStatus = 'failed';
      }

      tx.execute(
        `UPDATE charge_attempts
         SET status = ?,
             acquirer_tx_id = ?,
             decline_code = ?,
             raw_acquirer_code = ?,
             three_ds_status = ?,
             three_ds_acs_url = ?,
             latency_ms = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          attemptStatus,
          finalAuthResult!.acquirerTxId || null,
          finalAuthResult!.normalizedDeclineCode || null,
          finalAuthResult!.rawAcquirerCode || null,
          finalAuthResult!.outcome === 'REQUIRES_3DS' ? 'challenge_required' : input.threeDsData ? 'authenticated' : null,
          finalAuthResult!.threeDsChallengeUrl || null,
          finalAuthResult!.latencyMs,
          new Date().toISOString(),
          finalAttemptId,
        ]
      );

      const updatedIntent = PaymentStateMachine.transition(tx, {
        intentId: input.intentId,
        merchantId: input.merchantId,
        nextStatus: nextIntentStatus,
        actor: input.actor,
        reason:
          nextIntentStatus === 'pending_reconciliation'
            ? `Acquirer ${finalAcquirerName} timeout; awaiting reconciliation`
            : `Acquirer ${finalAcquirerName} outcome: ${finalAuthResult!.outcome}`,
        traceId,
        capturedMinor: nextCaptured,
      });

      if (nextIntentStatus === 'captured' && this.hooks.onCaptured) {
        this.hooks.onCaptured(tx, {
          intent: updatedIntent,
          captureMinor: updatedIntent.captured_minor,
          captureReferenceId: updatedIntent.id,
          actor: input.actor,
        });
      }

      if (this.hooks.onOutboxEvent) {
        this.hooks.onOutboxEvent(tx, {
          merchantId: input.merchantId,
          eventType: `payment_intent.${nextIntentStatus}`,
          aggregateId: updatedIntent.id,
          payload: {
            paymentIntentId: updatedIntent.id,
            status: updatedIntent.status,
            amountMinor: updatedIntent.amount_minor.toString(),
            capturedMinor: updatedIntent.captured_minor.toString(),
            currency: updatedIntent.currency,
            acquirer: finalAcquirerName,
            acquirerTxId: finalAuthResult!.acquirerTxId || null,
            attemptNumber: currentAttemptNumber,
          },
        });
      }

      return {
        ...this.formatIntent(updatedIntent),
        acquirer: finalAcquirerName,
        acquirerTxId: finalAuthResult!.acquirerTxId || null,
        attemptNumber: currentAttemptNumber,
        riskScore: prep.riskResult.score,
        declineCode: finalAuthResult!.normalizedDeclineCode || null,
        threeDsChallenge: threeDsChallengeMeta,
      };
    });

    paymentLogger.info('payment_intent_confirm_completed', {
      intentId: resultPayload.id,
      status: resultPayload.status,
      acquirer: resultPayload.acquirer,
      attemptNumber: resultPayload.attemptNumber,
    });

    return resultPayload;
  }

  public async completeThreeDsChallenge(params: {
    merchantId: string;
    intentId: string;
    attemptId: string;
    signature: string;
    cresStatus: 'Y' | 'N';
    cavv?: string;
    eci?: string;
    dsTransId?: string;
    actor: string;
    customerRefRestriction?: string;
  }) {
    if (!this.verifyThreeDsToken(params.intentId, params.attemptId, params.merchantId, params.signature)) {
      throw new ForbiddenError('Invalid 3DS2 callback cryptographic signature', 'INVALID_3DS_SIGNATURE');
    }

    const existingIntent = this.db.queryOne<PaymentIntentRow>(
      'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
      [params.intentId, params.merchantId]
    );
    if (!existingIntent) {
      throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
    }
    if (params.customerRefRestriction && existingIntent.customer_ref !== params.customerRefRestriction) {
      throw new ForbiddenError('Cannot verify 3DS2 for another customer PaymentIntent', 'CUSTOMER_IDOR_FORBIDDEN');
    }
    if (existingIntent.status !== 'requires_action') {
      throw new ConflictError(
        `Cannot complete 3DS2 challenge for PaymentIntent in status '${existingIntent.status}'`,
        'ILLEGAL_STATE_TRANSITION'
      );
    }

    const attempt = this.db.queryOne<{ id: string; status: string }>(
      'SELECT id, status FROM charge_attempts WHERE id = ? AND payment_intent_id = ?',
      [params.attemptId, params.intentId]
    );
    if (!attempt) {
      throw new NotFoundError('ChargeAttempt not found for 3DS2 callback', 'ATTEMPT_NOT_FOUND');
    }

    const traceId = `tr_3ds_${crypto.randomUUID()}`;

    if (params.cresStatus !== 'Y') {
      return this.db.withTransaction((tx) => {
        const res = tx.execute(
          `UPDATE charge_attempts SET status = 'hard_declined', three_ds_status = 'challenge_failed', decline_code = 'three_ds_failed', updated_at = ?
           WHERE id = ? AND payment_intent_id = ? AND three_ds_status = 'challenge_required'`,
          [new Date().toISOString(), params.attemptId, params.intentId]
        );
        if (Number(res.changes) !== 1) {
          throw new ConflictError('3DS2 challenge already consumed or invalid state', 'THREE_DS_ALREADY_CONSUMED');
        }
        PaymentStateMachine.transition(tx, {
          intentId: params.intentId,
          merchantId: params.merchantId,
          nextStatus: 'processing',
          actor: 'emv_3ds2_server',
          reason: '3DS2 challenge failed or abandoned',
          traceId,
        });
        const failed = PaymentStateMachine.transition(tx, {
          intentId: params.intentId,
          merchantId: params.merchantId,
          nextStatus: 'failed',
          actor: 'emv_3ds2_server',
          reason: '3DS2 challenge rejected (cresStatus=N)',
          traceId,
        });
        if (this.hooks.onOutboxEvent) {
          this.hooks.onOutboxEvent(tx, {
            merchantId: params.merchantId,
            eventType: 'payment_intent.failed',
            aggregateId: params.intentId,
            payload: { paymentIntentId: params.intentId, status: 'failed', reason: 'three_ds_failed' },
          });
        }
        return this.formatIntent(failed);
      });
    }

    // Atomic single-use CAS claim on 3DS2 challenge attempt to prevent concurrent replay races
    this.db.withTransaction((tx) => {
      const res = tx.execute(
        `UPDATE charge_attempts SET three_ds_status = 'authenticated', updated_at = ?
         WHERE id = ? AND payment_intent_id = ? AND three_ds_status = 'challenge_required'`,
        [new Date().toISOString(), params.attemptId, params.intentId]
      );
      if (Number(res.changes) !== 1) {
        throw new ConflictError('3DS2 challenge already consumed', 'THREE_DS_ALREADY_CONSUMED');
      }
    });

    return this.confirmIntent({
      merchantId: params.merchantId,
      intentId: params.intentId,
      threeDsData: {
        cavv: params.cavv || crypto.randomBytes(16).toString('base64'),
        eci: params.eci || '05',
        dsTransId: params.dsTransId || crypto.randomUUID(),
      },
      actor: params.actor,
      customerRefRestriction: params.customerRefRestriction,
      traceId,
    });
  }

  public async captureIntent(params: {
    merchantId: string;
    intentId: string;
    amountMinor?: bigint | number | string;
    actor: string;
    traceId?: string;
  }) {
    const traceId = params.traceId || `tr_${crypto.randomUUID()}`;

    const prep = this.db.withTransaction((tx) => {
      const intent = tx.queryOne<PaymentIntentRow>(
        'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
        [params.intentId, params.merchantId]
      );
      if (!intent) {
        throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
      }

      if (!PaymentStateMachine.isTransitionAllowed(intent.status, 'captured')) {
        throw new ConflictError(
          `Cannot capture PaymentIntent in status '${intent.status}'`,
          'ILLEGAL_STATE_TRANSITION'
        );
      }

      const captureMinor =
        params.amountMinor !== undefined
          ? parseMinorUnits(params.amountMinor, { fieldName: 'amountMinor' })
          : intent.amount_minor;

      if (captureMinor > intent.amount_minor) {
        throw new ConflictError(
          `Capture amount ${captureMinor} exceeds authorized amount ${intent.amount_minor}`,
          'CAPTURE_EXCEEDS_AUTHORIZED'
        );
      }

      const authAttempt = tx.queryOne<{ acquirer_name: string; acquirer_tx_id: string | null }>(
        `SELECT acquirer_name, acquirer_tx_id FROM charge_attempts
         WHERE payment_intent_id = ? AND status = 'authorized'
         ORDER BY attempt_number DESC LIMIT 1`,
        [params.intentId]
      );

      return { intent, captureMinor, authAttempt };
    });

    const captureMoney = createMoney(prep.captureMinor, prep.intent.currency as ISO4217Currency);
    const adapters = this.hooks.routeAcquirers ? this.hooks.routeAcquirers(null, 1) : [this.defaultAdapter];
    const targetAdapter =
      adapters.find((a) => a.name === prep.authAttempt?.acquirer_name) || this.defaultAdapter;

    if (prep.authAttempt?.acquirer_tx_id) {
      const capRes = await targetAdapter.capture(prep.authAttempt.acquirer_tx_id, captureMoney, traceId);
      if (capRes.status !== 'CAPTURED') {
        throw new ConflictError(`Acquirer capture failed: ${capRes.status}`, 'ACQUIRER_CAPTURE_FAILED');
      }
    }

    return this.db.withTransaction((tx) => {
      const updated = PaymentStateMachine.transition(tx, {
        intentId: params.intentId,
        merchantId: params.merchantId,
        nextStatus: 'captured',
        actor: params.actor,
        reason: `Captured ${prep.captureMinor} ${prep.intent.currency}`,
        traceId,
        capturedMinor: prep.captureMinor,
      });

      tx.execute(
        `UPDATE charge_attempts SET status = 'captured', updated_at = ?
         WHERE payment_intent_id = ? AND status = 'authorized'`,
        [new Date().toISOString(), params.intentId]
      );

      if (this.hooks.onCaptured) {
        this.hooks.onCaptured(tx, {
          intent: updated,
          captureMinor: prep.captureMinor,
          captureReferenceId: updated.id,
          actor: params.actor,
        });
      }

      if (this.hooks.onOutboxEvent) {
        this.hooks.onOutboxEvent(tx, {
          merchantId: params.merchantId,
          eventType: 'payment_intent.captured',
          aggregateId: updated.id,
          payload: {
            paymentIntentId: updated.id,
            status: updated.status,
            amountMinor: updated.amount_minor.toString(),
            capturedMinor: updated.captured_minor.toString(),
            currency: updated.currency,
          },
        });
      }

      return this.formatIntent(updated);
    });
  }

  public async cancelIntent(params: {
    merchantId: string;
    intentId: string;
    reason?: string;
    actor: string;
    customerRefRestriction?: string;
    traceId?: string;
  }) {
    const traceId = params.traceId || `tr_${crypto.randomUUID()}`;

    const prep = this.db.withTransaction((tx) => {
      const intent = tx.queryOne<PaymentIntentRow>(
        'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
        [params.intentId, params.merchantId]
      );
      if (!intent) {
        throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
      }
      if (params.customerRefRestriction && intent.customer_ref !== params.customerRefRestriction) {
        throw new ForbiddenError('Cannot cancel another customer PaymentIntent', 'CUSTOMER_IDOR_FORBIDDEN');
      }
      if (!PaymentStateMachine.isTransitionAllowed(intent.status, 'canceled')) {
        throw new ConflictError(
          `Cannot cancel PaymentIntent in status '${intent.status}'`,
          'ILLEGAL_STATE_TRANSITION'
        );
      }

      const authAttempt = tx.queryOne<{ acquirer_name: string; acquirer_tx_id: string | null }>(
        `SELECT acquirer_name, acquirer_tx_id FROM charge_attempts
         WHERE payment_intent_id = ? AND status = 'authorized'
         ORDER BY attempt_number DESC LIMIT 1`,
        [params.intentId]
      );

      return { intent, authAttempt };
    });

    if (prep.authAttempt?.acquirer_tx_id) {
      const adapters = this.hooks.routeAcquirers ? this.hooks.routeAcquirers(null, 1) : [this.defaultAdapter];
      const adapter =
        adapters.find((a) => a.name === prep.authAttempt?.acquirer_name) || this.defaultAdapter;
      await adapter.void(prep.authAttempt.acquirer_tx_id, traceId);
    }

    return this.db.withTransaction((tx) => {
      const updated = PaymentStateMachine.transition(tx, {
        intentId: params.intentId,
        merchantId: params.merchantId,
        nextStatus: 'canceled',
        actor: params.actor,
        reason: params.reason || 'Canceled by request',
        traceId,
      });

      if (this.hooks.onOutboxEvent) {
        this.hooks.onOutboxEvent(tx, {
          merchantId: params.merchantId,
          eventType: 'payment_intent.canceled',
          aggregateId: updated.id,
          payload: {
            paymentIntentId: updated.id,
            status: updated.status,
            currency: updated.currency,
          },
        });
      }

      return this.formatIntent(updated);
    });
  }

  public async createRefund(params: {
    merchantId: string;
    paymentIntentId: string;
    amountMinor: bigint | number | string;
    reason?: string;
    actor: string;
    traceId?: string;
  }) {
    const traceId = params.traceId || `tr_${crypto.randomUUID()}`;
    const refundAmount = parseMinorUnits(params.amountMinor, { fieldName: 'amountMinor' });
    const refundId = crypto.randomUUID();

    // 1. Atomic ACID Lock Tx 1: reserve refundable quota using pending + settled refunds check
    const reservation = this.db.withTransaction((tx) => {
      const intent = tx.queryOne<PaymentIntentRow>(
        'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
        [params.paymentIntentId, params.merchantId]
      );
      if (!intent) {
        throw new NotFoundError('PaymentIntent not found', 'PAYMENT_INTENT_NOT_FOUND');
      }

      if (!['captured', 'settled', 'partially_refunded'].includes(intent.status)) {
        throw new ConflictError(
          `Cannot refund PaymentIntent in status '${intent.status}'`,
          'ILLEGAL_STATE_TRANSITION'
        );
      }

      const pendingRow = tx.queryOne<{ pending_minor: bigint | number }>(
        `SELECT COALESCE(SUM(amount_minor), 0) AS pending_minor
         FROM refunds
         WHERE payment_intent_id = ? AND merchant_id = ? AND status = 'pending'`,
        [params.paymentIntentId, params.merchantId]
      );

      const pendingMinor = BigInt(pendingRow?.pending_minor || 0);
      const totalCommitted = intent.refunded_minor + pendingMinor + refundAmount;

      if (totalCommitted > intent.captured_minor) {
        throw new ConflictError(
          `Refund amount ${refundAmount} exceeds remaining refundable balance (${intent.captured_minor - intent.refunded_minor - pendingMinor})`,
          'OVER_REFUND_EXCEEDS_CAPTURED'
        );
      }

      tx.execute(
        `INSERT INTO refunds (id, payment_intent_id, merchant_id, amount_minor, currency, reason, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
        [refundId, params.paymentIntentId, params.merchantId, refundAmount, intent.currency, params.reason || null]
      );

      const capAttempt = tx.queryOne<{ acquirer_name: string; acquirer_tx_id: string | null }>(
        `SELECT acquirer_name, acquirer_tx_id FROM charge_attempts
         WHERE payment_intent_id = ? AND status = 'captured'
         ORDER BY attempt_number DESC LIMIT 1`,
        [params.paymentIntentId]
      );

      return { intent, capAttempt };
    });

    // 2. Call external/sandbox acquirer refund outside open DB lock
    const refundMoney = createMoney(refundAmount, reservation.intent.currency as ISO4217Currency);
    const adapters = this.hooks.routeAcquirers ? this.hooks.routeAcquirers(null, 1) : [this.defaultAdapter];
    const adapter =
      adapters.find((a) => a.name === reservation.capAttempt?.acquirer_name) || this.defaultAdapter;

    let acquirerResult: { refundId?: string; status: 'SUCCEEDED' | 'PENDING' | 'FAILED' };
    try {
      acquirerResult = await adapter.refund(
        reservation.capAttempt?.acquirer_tx_id || 'acq_manual_capture',
        refundMoney,
        traceId
      );
    } catch (err) {
      this.db.withTransaction((tx) => {
        tx.execute(`UPDATE refunds SET status = 'failed', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          refundId,
        ]);
      });
      throw err;
    }

    if (acquirerResult.status === 'FAILED') {
      this.db.withTransaction((tx) => {
        tx.execute(`UPDATE refunds SET status = 'failed', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          refundId,
        ]);
      });
      throw new ConflictError('Acquirer rejected refund', 'ACQUIRER_REFUND_FAILED');
    }

    // 3. Finalize refund + PaymentIntent + Reversing Double-Entry Ledger + Outbox in ONE ACID transaction
    return this.db.withTransaction((tx) => {
      const freshIntent = tx.queryOne<PaymentIntentRow>(
        'SELECT * FROM payment_intents WHERE id = ? AND merchant_id = ?',
        [params.paymentIntentId, params.merchantId]
      );
      if (!freshIntent) {
        throw new NotFoundError('PaymentIntent disappeared during refund');
      }

      const nextRefundedMinor = freshIntent.refunded_minor + refundAmount;
      if (nextRefundedMinor > freshIntent.captured_minor) {
        tx.execute(`UPDATE refunds SET status = 'failed', updated_at = ? WHERE id = ?`, [
          new Date().toISOString(),
          refundId,
        ]);
        throw new ConflictError('Concurrent over-refund blocked', 'OVER_REFUND_EXCEEDS_CAPTURED');
      }

      const nextStatus: PaymentIntentStatus =
        nextRefundedMinor === freshIntent.captured_minor ? 'refunded' : 'partially_refunded';

      tx.execute(
        `UPDATE refunds
         SET status = 'succeeded', acquirer_refund_id = ?, updated_at = ?
         WHERE id = ?`,
        [acquirerResult.refundId || null, new Date().toISOString(), refundId]
      );

      const updatedIntent = PaymentStateMachine.transition(tx, {
        intentId: params.paymentIntentId,
        merchantId: params.merchantId,
        nextStatus,
        actor: params.actor,
        reason: `Refunded ${refundAmount} ${freshIntent.currency}${params.reason ? `: ${params.reason}` : ''}`,
        traceId,
        refundedMinor: nextRefundedMinor,
      });

      if (this.hooks.onRefunded) {
        this.hooks.onRefunded(tx, {
          intent: updatedIntent,
          refundId,
          refundMinor: refundAmount,
          actor: params.actor,
        });
      }

      if (this.hooks.onOutboxEvent) {
        this.hooks.onOutboxEvent(tx, {
          merchantId: params.merchantId,
          eventType: `refund.${nextStatus === 'refunded' ? 'succeeded' : 'partial'}`,
          aggregateId: refundId,
          payload: {
            refundId,
            paymentIntentId: updatedIntent.id,
            refundAmountMinor: refundAmount.toString(),
            totalRefundedMinor: updatedIntent.refunded_minor.toString(),
            capturedMinor: updatedIntent.captured_minor.toString(),
            currency: updatedIntent.currency,
            intentStatus: updatedIntent.status,
          },
        });
      }

      return {
        refund: {
          id: refundId,
          paymentIntentId: params.paymentIntentId,
          merchantId: params.merchantId,
          amountMinor: refundAmount.toString(),
          currency: updatedIntent.currency,
          reason: params.reason || null,
          status: 'succeeded',
          acquirerRefundId: acquirerResult.refundId || null,
        },
        paymentIntent: this.formatIntent(updatedIntent),
      };
    });
  }
}
