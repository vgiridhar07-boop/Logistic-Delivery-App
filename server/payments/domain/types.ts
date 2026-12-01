export type ISO4217Currency = 'INR' | 'USD' | 'EUR' | 'GBP';

export const SUPPORTED_CURRENCIES: readonly ISO4217Currency[] = ['INR', 'USD', 'EUR', 'GBP'] as const;

export interface Money {
  readonly amountMinor: bigint;
  readonly currency: ISO4217Currency;
}

export type PaymentIntentStatus =
  | 'created'
  | 'requires_payment_method'
  | 'requires_action'
  | 'processing'
  | 'pending_reconciliation'
  | 'authorized'
  | 'captured'
  | 'settled'
  | 'partially_refunded'
  | 'refunded'
  | 'failed'
  | 'canceled';

export type CaptureMethod = 'automatic' | 'manual';

export type DeclineCategory = 'HARD_DECLINE' | 'SOFT_DECLINE' | 'NETWORK_TIMEOUT';

export interface AcquirerAuthRequest {
  paymentIntentId: string;
  attemptId: string;
  vaultToken: string;
  amount: Money;
  captureMethod: CaptureMethod;
  threeDsData?: { cavv: string; eci: string; dsTransId: string };
  cardBin?: string | null;
  fingerprint?: string | null;
  forceOutcome?: string;
  traceId: string;
}

export interface AcquirerAuthResult {
  outcome: 'AUTHORIZED' | 'CAPTURED' | 'REQUIRES_3DS' | 'DECLINED' | 'TIMEOUT';
  acquirerTxId?: string;
  declineCategory?: DeclineCategory;
  normalizedDeclineCode?: string;
  rawAcquirerCode?: string;
  threeDsChallengeUrl?: string;
  latencyMs: number;
}

export interface AcquirerAdapter {
  readonly name: string;
  authorize(req: AcquirerAuthRequest): Promise<AcquirerAuthResult>;
  capture(
    acquirerTxId: string,
    amount: Money,
    traceId: string
  ): Promise<{ status: 'CAPTURED' | 'TIMEOUT' | 'FAILED' }>;
  void(
    acquirerTxId: string,
    traceId: string
  ): Promise<{ status: 'VOIDED' | 'FAILED' }>;
  refund(
    acquirerTxId: string,
    amount: Money,
    traceId: string
  ): Promise<{ refundId?: string; status: 'SUCCEEDED' | 'PENDING' | 'FAILED' }>;
  getTransactionStatus(
    acquirerTxId: string
  ): Promise<'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'NOT_FOUND' | 'UNKNOWN'>;
  verifyInboundWebhook(
    rawBody: Buffer,
    headers: Record<string, string | undefined>
  ): boolean;
}

export type LedgerAccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type LedgerDirection = 'DEBIT' | 'CREDIT';
export type LedgerReferenceType =
  | 'authorization'
  | 'capture'
  | 'fee'
  | 'refund'
  | 'reserve_hold'
  | 'reserve_release'
  | 'payout'
  | 'chargeback'
  | 'reversal';

export interface RiskEvaluationInput {
  merchantId: string;
  fingerprint: string | null;
  ipAddress: string;
  cardBin: string | null;
  ipCountryCode: string;
  amountMinor: bigint;
  currency: ISO4217Currency;
}

export type RiskDecision = 'ALLOW' | 'CHALLENGE_3DS' | 'BLOCK';

export interface RiskEvaluationResult {
  score: number;
  decision: RiskDecision;
  reasons: string[];
  latencyMs: number;
}
