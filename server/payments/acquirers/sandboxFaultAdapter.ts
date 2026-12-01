import crypto from 'node:crypto';
import { AcquirerAdapter, AcquirerAuthRequest, AcquirerAuthResult, Money } from '../domain/types.js';

export interface SandboxFaultDirective {
  mode: 'SUCCESS' | 'SOFT_DECLINE' | 'HARD_DECLINE' | 'TIMEOUT' | 'REQUIRES_3DS' | 'CIRCUIT_FAIL';
  resolveAfterTimeoutTo?: 'AUTHORIZED' | 'CAPTURED' | 'FAILED';
  declineCode?: string;
}

/**
 * Deterministic Sandbox Acquirer Adapter (strictly restricted to sandbox/test environments).
 * Never runs live mock approvals in production paths.
 */
export class SandboxAcquirerAdapter implements AcquirerAdapter {
  public readonly name: string;
  private readonly txRegistry = new Map<
    string,
    {
      status: 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'NOT_FOUND' | 'UNKNOWN';
      amount: Money;
      pendingTarget?: 'AUTHORIZED' | 'CAPTURED' | 'FAILED';
    }
  >();
  private readonly signingSecret: string;

  constructor(name = 'sandbox_primary', signingSecret = 'sandbox_acquirer_webhook_secret_32chars') {
    this.name = name;
    this.signingSecret = signingSecret;
  }

  public getRegistryStatus(acquirerTxId: string) {
    return this.txRegistry.get(acquirerTxId);
  }

  public setTransactionStatus(
    acquirerTxId: string,
    status: 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'NOT_FOUND' | 'UNKNOWN'
  ): void {
    const existing = this.txRegistry.get(acquirerTxId);
    if (existing) {
      existing.status = status;
    } else {
      this.txRegistry.set(acquirerTxId, {
        status,
        amount: { amountMinor: 100n, currency: 'INR' },
      });
    }
  }

  private resolveDirective(req: AcquirerAuthRequest): SandboxFaultDirective {
    const tag = (req.forceOutcome || '').toUpperCase();
    if (tag === 'SOFT_DECLINE') return { mode: 'SOFT_DECLINE', declineCode: 'insufficient_funds' };
    if (tag === 'HARD_DECLINE') return { mode: 'HARD_DECLINE', declineCode: 'stolen_card' };
    if (tag === 'TIMEOUT') {
      return { mode: 'TIMEOUT', resolveAfterTimeoutTo: req.captureMethod === 'automatic' ? 'CAPTURED' : 'AUTHORIZED' };
    }
    if (tag === 'TIMEOUT_FAIL') return { mode: 'TIMEOUT', resolveAfterTimeoutTo: 'FAILED' };
    if (tag === 'REQUIRES_3DS') return { mode: 'REQUIRES_3DS' };

    // Deterministic minor-unit ending patterns in sandbox:
    // ...91 = soft decline (only on primary so failover secondary succeeds!)
    // ...92 = hard decline
    // ...94 = network 504 timeout
    // ...93 = requires 3DS challenge (unless threeDsData already provided)
    const mod = req.amount.amountMinor % 100n;
    if (mod === 91n && this.name.includes('primary')) {
      return { mode: 'SOFT_DECLINE', declineCode: 'processor_temporary_decline' };
    }
    if (mod === 92n) {
      return { mode: 'HARD_DECLINE', declineCode: 'do_not_honor_permanent' };
    }
    if (mod === 94n) {
      return {
        mode: 'TIMEOUT',
        resolveAfterTimeoutTo: req.captureMethod === 'automatic' ? 'CAPTURED' : 'AUTHORIZED',
      };
    }
    if (mod === 93n && !req.threeDsData) {
      return { mode: 'REQUIRES_3DS' };
    }

    return { mode: 'SUCCESS' };
  }

  public async authorize(req: AcquirerAuthRequest): Promise<AcquirerAuthResult> {
    const started = Date.now();
    const directive = this.resolveDirective(req);
    const acquirerTxId = `acq_${this.name}_${crypto.randomBytes(8).toString('hex')}`;

    // Small async tick to emulate network I/O cleanly for concurrency tests
    await new Promise((resolve) => setTimeout(resolve, 10));
    const latencyMs = Math.max(1, Date.now() - started);

    if (directive.mode === 'SOFT_DECLINE') {
      return {
        outcome: 'DECLINED',
        acquirerTxId,
        declineCategory: 'SOFT_DECLINE',
        normalizedDeclineCode: directive.declineCode || 'soft_decline',
        rawAcquirerCode: '91_SOFT_DECLINE',
        latencyMs,
      };
    }

    if (directive.mode === 'HARD_DECLINE') {
      return {
        outcome: 'DECLINED',
        acquirerTxId,
        declineCategory: 'HARD_DECLINE',
        normalizedDeclineCode: directive.declineCode || 'hard_decline',
        rawAcquirerCode: '05_HARD_DO_NOT_HONOR',
        latencyMs,
      };
    }

    if (directive.mode === 'TIMEOUT') {
      // Upstream may actually process the transaction despite socket 504!
      const delayedStatus = directive.resolveAfterTimeoutTo || 'CAPTURED';
      this.txRegistry.set(acquirerTxId, {
        status: delayedStatus,
        amount: req.amount,
        pendingTarget: delayedStatus,
      });
      return {
        outcome: 'TIMEOUT',
        acquirerTxId,
        declineCategory: 'NETWORK_TIMEOUT',
        normalizedDeclineCode: 'gateway_timeout_504',
        rawAcquirerCode: '504_GATEWAY_TIMEOUT',
        latencyMs,
      };
    }

    if (directive.mode === 'REQUIRES_3DS') {
      return {
        outcome: 'REQUIRES_3DS',
        acquirerTxId,
        threeDsChallengeUrl: `/api/v1/3ds/challenge/${req.paymentIntentId}?attemptId=${req.attemptId}`,
        latencyMs,
      };
    }

    const finalOutcome = req.captureMethod === 'automatic' ? 'CAPTURED' : 'AUTHORIZED';
    this.txRegistry.set(acquirerTxId, {
      status: finalOutcome,
      amount: req.amount,
    });

    return {
      outcome: finalOutcome,
      acquirerTxId,
      latencyMs,
    };
  }

  public async capture(
    acquirerTxId: string,
    amount: Money,
    _traceId: string
  ): Promise<{ status: 'CAPTURED' | 'TIMEOUT' | 'FAILED' }> {
    const existing = this.txRegistry.get(acquirerTxId);
    if (!existing) {
      return { status: 'CAPTURED' };
    }
    if (amount.amountMinor > existing.amount.amountMinor) {
      return { status: 'FAILED' };
    }
    existing.status = 'CAPTURED';
    return { status: 'CAPTURED' };
  }

  public async void(acquirerTxId: string, _traceId: string): Promise<{ status: 'VOIDED' | 'FAILED' }> {
    const existing = this.txRegistry.get(acquirerTxId);
    if (existing) {
      existing.status = 'FAILED';
    }
    return { status: 'VOIDED' };
  }

  public async refund(
    _acquirerTxId: string,
    _amount: Money,
    _traceId: string
  ): Promise<{ refundId?: string; status: 'SUCCEEDED' | 'PENDING' | 'FAILED' }> {
    return {
      refundId: `ref_${this.name}_${crypto.randomBytes(8).toString('hex')}`,
      status: 'SUCCEEDED',
    };
  }

  public async getTransactionStatus(
    acquirerTxId: string
  ): Promise<'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'NOT_FOUND' | 'UNKNOWN'> {
    const record = this.txRegistry.get(acquirerTxId);
    if (!record) return 'NOT_FOUND';
    return record.status;
  }

  public verifyInboundWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): boolean {
    const sigHeader = headers['x-acquirer-signature'] || headers['signature'];
    if (!sigHeader) return false;

    const parts = sigHeader.split(',').reduce<Record<string, string>>((acc, seg) => {
      const idx = seg.indexOf('=');
      if (idx > 0) {
        acc[seg.slice(0, idx).trim()] = seg.slice(idx + 1).trim();
      }
      return acc;
    }, {});

    if (!parts.t || !parts.v1) return false;
    const tsSec = Number.parseInt(parts.t, 10);
    if (!Number.isFinite(tsSec)) return false;

    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsSec) > 300) {
      return false;
    }

    const signedPayload = `${parts.t}.${rawBody.toString('utf8')}`;
    const expectedHex = crypto
      .createHmac('sha256', this.signingSecret)
      .update(signedPayload, 'utf8')
      .digest('hex');

    try {
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      const receivedBuf = Buffer.from(parts.v1, 'hex');
      return expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
    } catch {
      return false;
    }
  }
}
