import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { MarketplacePaymentError } from './commissionAndLedgerService.js';

function isPlaceholder(val) {
  const s = String(val || '').trim().toLowerCase();
  return !s || s.startsWith('your_') || s === 'changeme' || s === 'replace_me';
}

export function getLiveCashfreePgConfig() {
  const appId = String(process.env.CASHFREE_APP_ID || process.env.CASHFREE_CLIENT_ID || env.CASHFREE_APP_ID || '').trim();
  const secretKey = String(process.env.CASHFREE_SECRET_KEY || process.env.CASHFREE_CLIENT_SECRET || env.CASHFREE_SECRET_KEY || '').trim();
  const webhookSecret = String(process.env.CASHFREE_WEBHOOK_SECRET || secretKey).trim();
  const pgEnv = String(process.env.CASHFREE_PG_ENV || process.env.CASHFREE_ENV || env.CASHFREE_PG_ENV || 'sandbox')
    .trim()
    .toLowerCase();
  const apiVersion = String(process.env.CASHFREE_PG_API_VERSION || env.CASHFREE_PG_API_VERSION || '2023-08-01').trim();
  const easySplitEnabled = String(process.env.CASHFREE_EASY_SPLIT_ENABLED || 'false').trim().toLowerCase() === 'true';

  const missing = [];
  if (isPlaceholder(appId)) missing.push('CASHFREE_APP_ID');
  if (isPlaceholder(secretKey)) missing.push('CASHFREE_SECRET_KEY');
  if (isPlaceholder(webhookSecret)) missing.push('CASHFREE_WEBHOOK_SECRET');

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  const normalizedEnv = pgEnv === 'production' ? 'production' : 'sandbox';
  const baseUrl =
    normalizedEnv === 'production'
      ? 'https://api.cashfree.com/pg'
      : 'https://sandbox.cashfree.com/pg';

  return {
    ok: true,
    config: {
      appId,
      secretKey,
      webhookSecret,
      env: normalizedEnv,
      baseUrl,
      apiVersion,
      easySplitEnabled,
    },
  };
}

/**
 * Cashfree PG v2023-08-01+ Adapter (PAYMENT_MODE=LIVE).
 * Fails fast if required backend secrets are missing and never falls back to direct-to-driver UPI.
 */
export class CashfreePaymentAdapter {
  constructor(fetchImpl = fetch) {
    this.mode = 'LIVE';
    this.providerName = 'cashfree';
    this.isDemo = false;
    this.fetchImpl = fetchImpl;
  }

  assertConfigured() {
    const res = getLiveCashfreePgConfig();
    if (!res.ok) {
      throw new MarketplacePaymentError(
        `Live Cashfree PG gateway is not configured. Missing required backend variables: ${res.missing.join(', ')}.`,
        503,
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        { missingEnvVars: res.missing }
      );
    }
    return res.config;
  }

  _headers(config) {
    return {
      'Content-Type': 'application/json',
      'x-api-version': config.apiVersion,
      'x-client-id': config.appId,
      'x-client-secret': config.secretKey,
    };
  }

  async createOrder({ internalOrderId, grossAmountPaise, currency = 'INR', customer, easySplit }) {
    const config = this.assertConfigured();
    const gatewayOrderId = `cf_${internalOrderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}_${Date.now()}`;
    const orderAmount = Number((grossAmountPaise / 100).toFixed(2));

    const cleanPhone = String(customer?.phone_number || customer?.phone || '9999999999')
      .replace(/\D/g, '')
      .slice(-10) || '9999999999';

    const body = {
      order_id: gatewayOrderId,
      order_amount: orderAmount,
      order_currency: currency,
      customer_details: {
        customer_id: String(customer?.id || 'cust').slice(0, 48),
        customer_name: customer?.name || 'SwiftLoad Customer',
        customer_email: customer?.email || 'customer@swiftload.local',
        customer_phone: cleanPhone,
      },
      order_meta: {
        return_url: `${env.FRONTEND_URL}/pay/${encodeURIComponent(internalOrderId)}?cf_order_id={order_id}`,
      },
    };

    // Only attach Cashfree Easy Split order_splits when explicitly approved & enabled
    if (config.easySplitEnabled && easySplit?.eligible && easySplit?.payload?.order_splits) {
      body.order_splits = easySplit.payload.order_splits;
    }

    const res = await this.fetchImpl(`${config.baseUrl}/orders`, {
      method: 'POST',
      headers: this._headers(config),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.payment_session_id) {
      throw new MarketplacePaymentError(
        data.message || `Cashfree PG createOrder failed (${res.status})`,
        res.status >= 400 && res.status < 500 ? 422 : 502,
        'CASHFREE_ORDER_ERROR'
      );
    }

    return {
      gatewayOrderId: data.order_id || gatewayOrderId,
      paymentSessionId: data.payment_session_id,
      cfOrderId: data.cf_order_id || null,
      environment: 'LIVE',
      isDemo: false,
    };
  }

  /**
   * Verifies Cashfree PG Webhook signature:
   * Base64(HMAC-SHA256(secret, x-webhook-timestamp + rawBody)) with replay tolerance window.
   */
  verifyWebhook({ rawBody, headers, maxDriftSeconds = 300 }) {
    const config = this.assertConfigured();
    const signature = String(headers['x-webhook-signature'] || '');
    const timestamp = String(headers['x-webhook-timestamp'] || '');

    if (!signature || !timestamp) {
      throw new MarketplacePaymentError('Missing Cashfree x-webhook-signature or x-webhook-timestamp', 401, 'MISSING_WEBHOOK_SIGNATURE');
    }

    const tsNum = Number(timestamp);
    // Cashfree timestamps can be ms or seconds; normalize seconds to ms when < 1e12
    const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > maxDriftSeconds * 1000) {
      throw new MarketplacePaymentError('Webhook timestamp rejected (replay window exceeded)', 401, 'WEBHOOK_REPLAY_EXPIRED');
    }

    const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
    const expected = crypto
      .createHmac('sha256', config.webhookSecret)
      .update(`${timestamp}${rawText}`)
      .digest('base64');

    const bufA = Buffer.from(expected, 'utf8');
    const bufB = Buffer.from(signature, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      throw new MarketplacePaymentError('Invalid Cashfree webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }

    const parsed = JSON.parse(rawText);
    const orderData = parsed?.data?.order || {};
    const paymentData = parsed?.data?.payment || {};
    const rawPayStatus = String(paymentData.payment_status || parsed.type || '').toUpperCase();
    const isSuccess = rawPayStatus === 'SUCCESS' || parsed.type === 'PAYMENT_SUCCESS_WEBHOOK';

    return {
      eventKey: `cf_${paymentData.cf_payment_id || crypto.createHash('sha256').update(rawText).digest('hex')}`,
      gatewayOrderId: String(orderData.order_id || ''),
      gatewayPaymentId: String(paymentData.cf_payment_id || ''),
      verifiedAmountPaise: Math.round(Number(paymentData.payment_amount ?? orderData.order_amount ?? 0) * 100),
      status: isSuccess ? 'SUCCESS' : 'FAILED',
      failureReason: paymentData.payment_message || parsed?.data?.error_details?.error_description || 'Cashfree payment failed',
      rawPayload: parsed,
    };
  }

  /**
   * Server-side authoritative verification via Cashfree PG GET /pg/orders/{order_id} and /payments.
   */
  async fetchOrderStatusFromGateway({ gatewayOrderId }) {
    const config = this.assertConfigured();
    const [orderRes, payRes] = await Promise.all([
      this.fetchImpl(`${config.baseUrl}/orders/${encodeURIComponent(gatewayOrderId)}`, {
        method: 'GET',
        headers: this._headers(config),
        signal: AbortSignal.timeout(10000),
      }),
      this.fetchImpl(`${config.baseUrl}/orders/${encodeURIComponent(gatewayOrderId)}/payments`, {
        method: 'GET',
        headers: this._headers(config),
        signal: AbortSignal.timeout(10000),
      }),
    ]);

    const orderData = await orderRes.json().catch(() => ({}));
    if (!orderRes.ok) {
      throw new MarketplacePaymentError(
        orderData.message || `Cashfree status check failed (${orderRes.status})`,
        502,
        'CASHFREE_VERIFY_ERROR'
      );
    }

    const payments = await payRes.json().catch(() => []);
    const successPayment = Array.isArray(payments)
      ? payments.find((p) => String(p.payment_status || '').toUpperCase() === 'SUCCESS')
      : null;

    const paid = String(orderData.order_status || '').toUpperCase() === 'PAID' || Boolean(successPayment);
    const verifiedAmountPaise = Math.round(
      Number(successPayment?.payment_amount ?? orderData.order_amount ?? 0) * 100
    );

    return {
      gatewayOrderId,
      gatewayPaymentId: successPayment?.cf_payment_id ? String(successPayment.cf_payment_id) : null,
      status: paid ? 'PAID' : String(orderData.order_status || 'INITIATED').toUpperCase(),
      verifiedAmountPaise,
      isDemo: false,
    };
  }

  async createRefund({ gatewayOrderId, refundId, refundAmountPaise, reason }) {
    const config = this.assertConfigured();
    const res = await this.fetchImpl(`${config.baseUrl}/orders/${encodeURIComponent(gatewayOrderId)}/refunds`, {
      method: 'POST',
      headers: this._headers(config),
      body: JSON.stringify({
        refund_amount: Number((refundAmountPaise / 100).toFixed(2)),
        refund_id: refundId,
        refund_note: String(reason || 'Marketplace refund').slice(0, 100),
        refund_speed: 'STANDARD',
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new MarketplacePaymentError(
        data.message || `Cashfree refund failed (${res.status})`,
        502,
        'CASHFREE_REFUND_ERROR'
      );
    }
    return {
      refundId: data.refund_id || refundId,
      cfRefundId: data.cf_refund_id || null,
      gatewayOrderId,
      refundAmountPaise,
      status: data.refund_status || 'PENDING',
      isDemo: false,
    };
  }

  /**
   * UNVERIFIED_EXTERNAL_DEPENDENCY: Cashfree Easy Split Vendor Registration (POST /pg/easy-split/vendors).
   * Exact vendor KYC & bank settlement sub-object fields vary by Cashfree Easy Split onboarding tier
   * and require live Cashfree Easy Split merchant approval before enabling.
   */
  async registerEasySplitVendor({ vendorId, name, email, phone, upiId }) {
    const config = this.assertConfigured();
    if (!config.easySplitEnabled) {
      throw new MarketplacePaymentError(
        'Cashfree Easy Split is disabled (CASHFREE_EASY_SPLIT_ENABLED=false). Requires Cashfree Easy Split merchant approval.',
        503,
        'EASY_SPLIT_DISABLED'
      );
    }
    const res = await this.fetchImpl(`${config.baseUrl}/easy-split/vendors`, {
      method: 'POST',
      headers: this._headers(config),
      body: JSON.stringify({
        vendor_id: vendorId,
        status: 'ACTIVE',
        name,
        email,
        phone,
        verify_account: false,
        dashboard_access: false,
        schedule_option: 1,
        upi: upiId ? { vpa: upiId, account_holder: name } : undefined,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new MarketplacePaymentError(
        data.message || `Easy Split vendor onboarding error (${res.status})`,
        502,
        'EASY_SPLIT_VENDOR_ERROR'
      );
    }
    return data;
  }
}
