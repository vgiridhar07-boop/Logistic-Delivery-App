import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { PaymentDatabase, getPaymentDb } from '../db/client.js';
import { pciGuardMiddleware } from '../cde/pciGuard.js';
import { HostedFieldsVaultProvider } from '../cde/vault.js';
import { createApiAuthMiddleware, requireScopes } from '../idempotency/authMiddleware.js';
import { SlidingWindowMerchantLimiter } from '../idempotency/rateLimiter.js';
import { withIdempotency } from '../idempotency/idempotencyMiddleware.js';
import { PaymentOrchestrator } from '../orchestrator/paymentOrchestrator.js';
import { PaymentCoreError, ValidationError } from '../domain/errors.js';
import { assertValidCurrency, parseMinorUnits } from '../domain/money.js';
import {
  InboundWebhookProcessor,
  OutboxService,
  WebhookDispatcher,
  verifyWebhookSignatureHeader,
} from '../outbox/outboxService.js';
import { ReconciliationService } from '../reconciliation/reconciliationService.js';
import { DEFAULT_PLATFORM_WEBHOOK_SECRET } from '../db/client.js';
import { paymentLogger } from '../cde/logger.js';

const tokenRequestSchema = z.object({
  cardNumber: z.string().min(13).max(25),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2024).max(2099),
  cvv: z.string().regex(/^\d{3,4}$/),
  methodType: z.enum(['card', 'upi', 'netbanking', 'wallet']).optional(),
});

const createIntentSchema = z.object({
  amountMinor: z.union([z.number(), z.string()]),
  currency: z.string(),
  captureMethod: z.enum(['automatic', 'manual']).optional(),
  customerRef: z.string().optional(),
  paymentToken: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const confirmIntentSchema = z.object({
  paymentToken: z.string().optional(),
  forceOutcome: z.string().optional(),
  ipCountryCode: z.string().length(2).optional(),
});

const captureIntentSchema = z.object({
  amountMinor: z.union([z.number(), z.string()]).optional(),
});

const cancelIntentSchema = z.object({
  reason: z.string().max(255).optional(),
});

const createRefundSchema = z.object({
  paymentIntentId: z.string().uuid(),
  amountMinor: z.union([z.number(), z.string()]),
  reason: z.string().max(255).optional(),
});

const threeDsCallbackSchema = z.object({
  intentId: z.string().uuid(),
  attemptId: z.string().uuid(),
  sig: z.string().min(32),
  cresStatus: z.enum(['Y', 'N']),
  cavv: z.string().optional(),
  eci: z.string().optional(),
  dsTransId: z.string().optional(),
});

export interface CreateV1RouterOptions {
  db?: PaymentDatabase;
  orchestrator?: PaymentOrchestrator;
  rateLimiter?: SlidingWindowMerchantLimiter;
  extraRoutes?: (router: Router, helpers: {
    db: PaymentDatabase;
    authenticate: ReturnType<typeof createApiAuthMiddleware>;
    idempotency: ReturnType<typeof withIdempotency>;
  }) => void;
}

export function createPaymentV1Router(options: CreateV1RouterOptions = {}): Router {
  const db = options.db || getPaymentDb();
  const vault = new HostedFieldsVaultProvider(db);
  const orchestrator = options.orchestrator || new PaymentOrchestrator({ db, vault });
  const authenticate = createApiAuthMiddleware(() => db);
  const rateLimiter =
    options.rateLimiter ||
    new SlidingWindowMerchantLimiter({ maxRequests: 120, windowMs: 60_000, keyPrefix: 'v1_pay' });
  const idempotency = withIdempotency(() => db);

  const router = Router();

  /**
   * ISOLATED CDE EDGE: Hosted-Fields Tokenization Endpoint.
   * Never attaches pciGuardMiddleware because this IS the simulated browser-to-vault CDE endpoint.
   * Returns opaque `tok_...` and discards PAN/CVV immediately without logging or storing raw digits.
   */
  router.post(
    '/vault/tokenize',
    authenticate,
    rateLimiter.middleware(),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = tokenRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid card tokenization fields', 'INVALID_CARD_SUBMISSION');
        }
        const tokenized = vault.tokenizeCard({
          merchantId: req.merchantAuth!.merchantId,
          cardNumber: parsed.data.cardNumber,
          expMonth: parsed.data.expMonth,
          expYear: parsed.data.expYear,
          cvv: parsed.data.cvv,
          methodType: parsed.data.methodType,
        });

        res.status(201).json({
          success: true,
          data: {
            vaultToken: tokenized.vaultToken,
            vaultProvider: tokenized.vaultProvider,
            cardBrand: tokenized.cardBrand,
            cardLast4: tokenized.cardLast4,
            cardBin: tokenized.cardBin,
            expMonth: tokenized.expMonth,
            expYear: tokenized.expYear,
            fingerprint: tokenized.fingerprint,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Enforce strict PCI Guard on ALL core payment endpoints beyond /vault/tokenize
  const coreRouter = Router();
  coreRouter.use(pciGuardMiddleware);

  // Create PaymentIntent
  coreRouter.post(
    '/payment-intents',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:write']),
    idempotency,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = createIntentSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid PaymentIntent payload', 'INVALID_PAYLOAD', {
            issues: parsed.error.issues.map((i) => i.message),
          });
        }

        const currency = assertValidCurrency(parsed.data.currency);
        const amountMinor = parseMinorUnits(parsed.data.amountMinor, { fieldName: 'amountMinor' });
        const customerRef =
          req.merchantAuth!.customerRefRestriction || parsed.data.customerRef || null;

        const created = orchestrator.createIntent({
          merchantId: req.merchantAuth!.merchantId,
          amountMinor,
          currency,
          captureMethod: parsed.data.captureMethod,
          customerRef,
          paymentToken: parsed.data.paymentToken,
          metadata: parsed.data.metadata,
          actor: req.merchantAuth!.actor,
        });

        res.status(201).json({ success: true, data: created });
      } catch (err) {
        next(err);
      }
    }
  );

  // List PaymentIntents (merchant-scoped + customer-scoped for JWT customers)
  coreRouter.get(
    '/payment-intents',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:read']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const list = orchestrator.listIntents(
          req.merchantAuth!.merchantId,
          req.merchantAuth!.customerRefRestriction
        );
        res.json({ success: true, count: list.length, data: list });
      } catch (err) {
        next(err);
      }
    }
  );

  // Get single PaymentIntent + attempts + immutable timeline + refunds
  coreRouter.get(
    '/payment-intents/:id',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:read']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const intent = orchestrator.getIntent(
          req.merchantAuth!.merchantId,
          String(req.params.id),
          req.merchantAuth!.customerRefRestriction
        );
        res.json({ success: true, data: intent });
      } catch (err) {
        next(err);
      }
    }
  );

  // Confirm PaymentIntent
  coreRouter.post(
    '/payment-intents/:id/confirm',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:write']),
    idempotency,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = confirmIntentSchema.safeParse(req.body || {});
        if (!parsed.success) {
          throw new ValidationError('Invalid confirm payload', 'INVALID_PAYLOAD');
        }

        const result = await orchestrator.confirmIntent({
          merchantId: req.merchantAuth!.merchantId,
          intentId: String(req.params.id),
          paymentToken: parsed.data.paymentToken,
          forceOutcome: parsed.data.forceOutcome,
          ipAddress: req.ip || '127.0.0.1',
          ipCountryCode: parsed.data.ipCountryCode || 'IN',
          environment: req.merchantAuth!.environment,
          actor: req.merchantAuth!.actor,
          customerRefRestriction: req.merchantAuth!.customerRefRestriction,
        });

        const statusCode = result.status === 'pending_reconciliation' ? 202 : 200;
        res.status(statusCode).json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Capture Authorized PaymentIntent (Full or Partial)
  coreRouter.post(
    '/payment-intents/:id/capture',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:write']),
    idempotency,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = captureIntentSchema.safeParse(req.body || {});
        if (!parsed.success) {
          throw new ValidationError('Invalid capture payload', 'INVALID_PAYLOAD');
        }

        const amountMinor =
          parsed.data.amountMinor !== undefined
            ? parseMinorUnits(parsed.data.amountMinor, { fieldName: 'amountMinor' })
            : undefined;

        const result = await orchestrator.captureIntent({
          merchantId: req.merchantAuth!.merchantId,
          intentId: String(req.params.id),
          amountMinor,
          actor: req.merchantAuth!.actor,
        });

        res.json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Cancel PaymentIntent
  coreRouter.post(
    '/payment-intents/:id/cancel',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:write']),
    idempotency,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = cancelIntentSchema.safeParse(req.body || {});
        if (!parsed.success) {
          throw new ValidationError('Invalid cancel payload', 'INVALID_PAYLOAD');
        }

        const result = await orchestrator.cancelIntent({
          merchantId: req.merchantAuth!.merchantId,
          intentId: String(req.params.id),
          reason: parsed.data.reason,
          actor: req.merchantAuth!.actor,
          customerRefRestriction: req.merchantAuth!.customerRefRestriction,
        });

        res.json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Signed EMV 3-D Secure (3DS2) Challenge Callback Verification & Capture Resume
  coreRouter.post(
    '/3ds/callback',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['payments:write']),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = threeDsCallbackSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid 3DS2 callback payload', 'INVALID_PAYLOAD');
        }

        const result = await orchestrator.completeThreeDsChallenge({
          merchantId: req.merchantAuth!.merchantId,
          intentId: parsed.data.intentId,
          attemptId: parsed.data.attemptId,
          signature: parsed.data.sig,
          cresStatus: parsed.data.cresStatus,
          cavv: parsed.data.cavv,
          eci: parsed.data.eci,
          dsTransId: parsed.data.dsTransId,
          actor: req.merchantAuth!.actor,
          customerRefRestriction: req.merchantAuth!.customerRefRestriction,
        });

        res.json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Create Full or Partial Refund
  coreRouter.post(
    '/refunds',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['refunds:write']),
    idempotency,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = createRefundSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new ValidationError('Invalid refund payload', 'INVALID_PAYLOAD');
        }

        const amountMinor = parseMinorUnits(parsed.data.amountMinor, { fieldName: 'amountMinor' });
        const result = await orchestrator.createRefund({
          merchantId: req.merchantAuth!.merchantId,
          paymentIntentId: parsed.data.paymentIntentId,
          amountMinor,
          reason: parsed.data.reason,
          actor: req.merchantAuth!.actor,
        });

        res.status(201).json({ success: true, data: result });
      } catch (err) {
        next(err);
      }
    }
  );

  // Read Computed Double-Entry Ledger Balances (zero mutable columns)
  coreRouter.get(
    '/ledger/accounts',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['ledger:read']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const balances = orchestrator
          .getLedgerService()
          .listMerchantBalances(req.merchantAuth!.merchantId)
          .map((b) => ({
            ...b,
            debitsMinor: b.debitsMinor.toString(),
            creditsMinor: b.creditsMinor.toString(),
            normalBalanceMinor: b.normalBalanceMinor.toString(),
            netSignedMinor: b.netSignedMinor.toString(),
          }));
        res.json({ success: true, data: balances });
      } catch (err) {
        next(err);
      }
    }
  );

  coreRouter.get(
    '/ledger/transactions',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['ledger:read']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const txs = orchestrator
          .getLedgerService()
          .listRecentTransactions(req.merchantAuth!.merchantId);
        res.json({ success: true, data: txs });
      } catch (err) {
        next(err);
      }
    }
  );

  // Transactional Outbox & Webhook Management
  const outboxService = orchestrator.getOutboxService();
  const dispatcher = new WebhookDispatcher({ db });
  const inboundProcessor = new InboundWebhookProcessor(
    db,
    orchestrator.getAcquirerRouter().getAllAdapters(),
    orchestrator.getLedgerService(),
    outboxService
  );
  const reconciliationService = new ReconciliationService(db);

  coreRouter.get(
    '/outbox/events',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['outbox:manage']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const events = outboxService.listEvents(req.merchantAuth!.merchantId);
        res.json({ success: true, data: events });
      } catch (err) {
        next(err);
      }
    }
  );

  coreRouter.post(
    '/outbox/dispatch',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['outbox:manage']),
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const summary = await dispatcher.dispatchBatch(20);
        res.json({ success: true, data: summary });
      } catch (err) {
        next(err);
      }
    }
  );

  coreRouter.post(
    '/outbox/events/:id/replay',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['outbox:manage']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const replayed = outboxService.replayEvent(
          req.merchantAuth!.merchantId,
          String(req.params.id)
        );
        res.json({ success: true, data: replayed });
      } catch (err) {
        next(err);
      }
    }
  );

  // Signed Loopback Sink for Dev/Local Outbox Delivery Verification
  coreRouter.post('/webhooks/loopback-sink', (req: Request, res: Response) => {
    const rawBuf = req.rawBodyBuffer || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const sig = req.header('signature');
    const secret = process.env.OUTBOX_SIGNING_SECRET || DEFAULT_PLATFORM_WEBHOOK_SECRET;
    const verification = verifyWebhookSignatureHeader(rawBuf, sig, secret, 300);
    if (!verification.valid) {
      res.status(401).json({ success: false, code: 'INVALID_SIGNATURE', error: verification.reason });
      return;
    }
    res.json({ success: true, verified: true, eventId: req.body?.id });
  });

  // Inbound Acquirer Webhook Verification & Deduplication
  coreRouter.post('/webhooks/:acquirer', (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawBuf = req.rawBodyBuffer || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }

      const result = inboundProcessor.processInbound({
        acquirerName: String(req.params.acquirer),
        rawBody: rawBuf,
        headers,
      });

      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  // Daily Three-Way Reconciliation Endpoints
  coreRouter.get(
    '/reconciliation/runs',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['reconciliation:write']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const runs = reconciliationService.listRuns(req.merchantAuth!.merchantId);
        res.json({ success: true, data: runs });
      } catch (err) {
        next(err);
      }
    }
  );

  coreRouter.post(
    '/reconciliation/run',
    authenticate,
    rateLimiter.middleware(),
    requireScopes(['reconciliation:write']),
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { runDate, acquirerName, settlementRecords } = req.body || {};
        if (!runDate || !acquirerName || settlementRecords === undefined) {
          throw new ValidationError(
            'runDate, acquirerName, and settlementRecords (array or CSV) are required',
            'INVALID_RECONCILIATION_PAYLOAD'
          );
        }
        const summary = reconciliationService.run({
          merchantId: req.merchantAuth!.merchantId,
          runDate: String(runDate),
          acquirerName: String(acquirerName),
          settlementRecords,
        });
        res.status(201).json({ success: true, data: summary });
      } catch (err) {
        next(err);
      }
    }
  );

  if (options.extraRoutes) {
    options.extraRoutes(coreRouter, { db, authenticate, idempotency });
  }

  router.use('/', coreRouter);

  // Structured redacted error handler
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof PaymentCoreError) {
      res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
      return;
    }

    paymentLogger.error('v1_payment_unhandled_error', { err });
    res.status(500).json({
      success: false,
      code: 'INTERNAL_PAYMENT_ERROR',
      error: 'An internal payment processing error occurred',
    });
  });

  return router;
}
