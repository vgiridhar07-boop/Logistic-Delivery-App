import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { MarketplacePaymentError } from './commissionAndLedgerService.js';

function getDemoSigningSecret() {
  return process.env.SESSION_SECRET || env.SESSION_SECRET || env.JWT_SECRET;
}

/**
 * Portfolio / Simulation Payment Adapter (PAYMENT_MODE=DEMO).
 * Moves zero real money and requires zero Cashfree credentials, while exercising the full
 * server-side verification, HMAC webhook replay, commission calculation, and ledger allocation flow.
 */
export class DemoPaymentAdapter {
  constructor() {
    this.mode = 'DEMO';
    this.providerName = 'demo';
    this.isDemo = true;
  }

  async createOrder({ internalOrderId, grossAmountPaise }) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const gatewayOrderId = `demo_cf_${internalOrderId.slice(0, 12)}_${Date.now()}_${suffix}`;
    const nonce = crypto.randomBytes(12).toString('hex');
    const sig = crypto
      .createHmac('sha256', getDemoSigningSecret())
      .update(`${gatewayOrderId}:${grossAmountPaise}:${nonce}`)
      .digest('hex')
      .slice(0, 24);
    const paymentSessionId = `demo_session_${nonce}_${sig}`;

    return {
      gatewayOrderId,
      paymentSessionId,
      environment: 'DEMO',
      isDemo: true,
    };
  }

  /**
   * Generates an authentic signed simulated webhook payload for server verification & replay tests.
   */
  buildSignedDemoWebhook({ gatewayOrderId, orderAmountRupees, status = 'SUCCESS', eventId = null, timestampMs = Date.now() }) {
    const resolvedEventId = eventId || `demo_evt_${crypto.randomUUID()}`;
    const rawBody = JSON.stringify({
      type: status === 'SUCCESS' ? 'PAYMENT_SUCCESS_WEBHOOK' : 'PAYMENT_FAILED_WEBHOOK',
      event_id: resolvedEventId,
      data: {
        order: {
          order_id: gatewayOrderId,
          order_amount: orderAmountRupees,
          order_currency: 'INR',
        },
        payment: {
          cf_payment_id: `demo_pay_${crypto.randomBytes(6).toString('hex')}`,
          payment_amount: orderAmountRupees,
          payment_status: status,
          payment_message: status === 'SUCCESS' ? 'Demo UPI payment captured' : 'Simulated bank decline',
        },
      },
    });
    const timestamp = String(timestampMs);
    const signature = crypto
      .createHmac('sha256', getDemoSigningSecret())
      .update(`${timestamp}${rawBody}`)
      .digest('base64');

    return { rawBody, timestamp, signature, eventId: resolvedEventId };
  }

  verifyWebhook({ rawBody, headers, maxDriftSeconds = 300 }) {
    const signature = String(headers['x-webhook-signature'] || headers['x-demo-signature'] || '');
    const timestamp = String(headers['x-webhook-timestamp'] || '');

    if (!signature || !timestamp) {
      throw new MarketplacePaymentError('Missing demo webhook signature or timestamp headers', 401, 'MISSING_WEBHOOK_SIGNATURE');
    }

    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > maxDriftSeconds * 1000) {
      throw new MarketplacePaymentError('Webhook timestamp outside replay protection window', 401, 'WEBHOOK_REPLAY_EXPIRED');
    }

    const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
    const expected = crypto
      .createHmac('sha256', getDemoSigningSecret())
      .update(`${timestamp}${rawText}`)
      .digest('base64');

    const bufA = Buffer.from(expected, 'utf8');
    const bufB = Buffer.from(signature, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      throw new MarketplacePaymentError('Invalid demo webhook cryptographic signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }

    const parsed = JSON.parse(rawText);
    const orderData = parsed?.data?.order || {};
    const paymentData = parsed?.data?.payment || {};

    return {
      eventKey: `demo_${parsed.event_id || crypto.createHash('sha256').update(rawText).digest('hex')}`,
      gatewayOrderId: String(orderData.order_id || ''),
      gatewayPaymentId: String(paymentData.cf_payment_id || ''),
      verifiedAmountPaise: Math.round(Number(paymentData.payment_amount ?? orderData.order_amount ?? 0) * 100),
      status: String(paymentData.payment_status || '').toUpperCase() === 'SUCCESS' ? 'SUCCESS' : 'FAILED',
      failureReason: paymentData.payment_message || 'Simulated payment failure',
      rawPayload: parsed,
    };
  }

  async fetchOrderStatusFromGateway({ paymentRecord }) {
    return {
      gatewayOrderId: paymentRecord.gateway_order_id,
      status: paymentRecord.payment_status,
      verifiedAmountPaise: Number(paymentRecord.gross_amount_paise),
      isDemo: true,
    };
  }

  async createRefund({ gatewayOrderId, refundId, refundAmountPaise }) {
    return {
      refundId,
      gatewayOrderId,
      refundAmountPaise,
      status: 'SUCCESS',
      isDemo: true,
    };
  }
}
