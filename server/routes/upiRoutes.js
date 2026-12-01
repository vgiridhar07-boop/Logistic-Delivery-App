import crypto from 'node:crypto';
import { Router } from 'express';
import { upiService, UpiPaymentError } from '../services/upiService.js';
import { upiKmsService } from '../services/upiKmsService.js';
import { authenticateToken } from '../middleware/authenticate.js';
import { paymentRateLimiter } from '../middleware/distributedRateLimiter.js';
import { appDb } from '../db/database.js';
import { env } from '../config/env.js';

export const upiRouter = Router();

// Short-lived single-use SSE tickets (avoids exposing persistent tokens in query logs)
const sseTickets = new Map();

function issueSseTicket(transactionId, userId, role) {
  const now = Date.now();
  for (const [k, v] of sseTickets.entries()) {
    if (v.expiresAt <= now) sseTickets.delete(k);
  }
  const ticket = crypto.randomBytes(24).toString('hex');
  sseTickets.set(ticket, {
    transactionId,
    userId,
    role,
    expiresAt: now + 30_000,
  });
  return ticket;
}

function consumeSseTicket(ticket, transactionId) {
  const entry = sseTickets.get(ticket);
  if (!entry) return null;
  sseTickets.delete(ticket);
  if (entry.expiresAt <= Date.now()) return null;
  if (entry.transactionId !== transactionId) return null;
  return { id: entry.userId, userId: entry.userId, role: entry.role };
}

function assertUpiTransactionAccess(transactionId, user) {
  const row = appDb.queryOne(
    `SELECT u.id, u.user_id, u.order_id, o.user_id AS order_user_id, o.driver_id AS order_driver_id
     FROM upi_transactions u
     LEFT JOIN orders o ON o.id = u.order_id
     WHERE u.id = ? OR u.transaction_ref = ?`,
    [transactionId, transactionId]
  );

  if (!row) {
    throw new UpiPaymentError('Transaction not found', 404);
  }

  const userId = user?.id || user?.userId;
  const isAllowed =
    user?.role === 'admin' ||
    row.user_id === userId ||
    row.order_user_id === userId ||
    (row.order_driver_id && row.order_driver_id === userId);

  if (!isAllowed) {
    throw new UpiPaymentError('Forbidden: you do not have access to this UPI transaction', 403);
  }

  return row;
}

/**
 * GET /api/v1/payments/upi/public-key
 * Returns Gateway RSA-OAEP Public Key for Client-Side Zero-Knowledge Encryption
 */
upiRouter.get('/public-key', (req, res) => {
  try {
    const keyInfo = upiKmsService.getPublicKey();
    res.json({ success: true, data: keyInfo });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/v1/payments/upi/initiate
 * DEPRECATED: Direct-to-driver UPI VPA payment intents are disabled.
 * Customers must pay through SwiftLoad Marketplace Checkout (/api/payments/marketplace/initiate).
 */
upiRouter.post('/initiate', authenticateToken, paymentRateLimiter, (req, res) => {
  return res.status(410).json({
    success: false,
    code: 'DIRECT_DRIVER_UPI_DEPRECATED',
    error: 'Direct-to-driver UPI intents have been deprecated. Use /api/payments/marketplace/initiate for verified SwiftLoad checkout.',
  });
});

/**
 * POST /api/v1/payments/upi/collect
 * DEPRECATED: Replaced by SwiftLoad Marketplace Checkout.
 */
upiRouter.post('/collect', authenticateToken, paymentRateLimiter, (req, res) => {
  return res.status(410).json({
    success: false,
    code: 'DIRECT_DRIVER_UPI_DEPRECATED',
    error: 'Direct-to-driver UPI collect has been deprecated. Use /api/payments/marketplace/initiate.',
  });
});

/**
 * GET /api/v1/payments/upi/status/:transactionId
 * Polling endpoint for real-time status checking
 */
upiRouter.get('/status/:transactionId', authenticateToken, (req, res) => {
  try {
    const { transactionId } = req.params;
    assertUpiTransactionAccess(transactionId, req.user);
    const result = upiService.getTransactionStatus(transactionId);
    res.json({ success: true, data: result });
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/v1/payments/upi/:transactionId/sse-ticket
 * Issues a single-use short-lived (30s) ticket for EventSource SSE streams
 */
upiRouter.post('/:transactionId/sse-ticket', authenticateToken, (req, res) => {
  try {
    const { transactionId } = req.params;
    assertUpiTransactionAccess(transactionId, req.user);
    const userId = req.user.id || req.user.userId;
    const ticket = issueSseTicket(transactionId, userId, req.user.role);
    res.json({ success: true, ticket, expiresInSeconds: 30 });
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/v1/payments/upi/stream/:transactionId
 * Server-Sent Events (SSE) stream for zero-latency checkout updates.
 * Accepts either a short-lived single-use ?ticket= OR standard cookie/Bearer auth.
 */
upiRouter.get('/stream/:transactionId', (req, res, next) => {
  const ticket = req.query?.ticket ? String(req.query.ticket) : '';
  if (ticket) {
    const ticketUser = consumeSseTicket(ticket, req.params.transactionId);
    if (!ticketUser) {
      return res.status(401).json({ success: false, error: 'Invalid or expired SSE ticket' });
    }
    req.user = ticketUser;
    return next();
  }
  return authenticateToken(req, res, next);
}, (req, res) => {
  try {
    const { transactionId } = req.params;
    assertUpiTransactionAccess(transactionId, req.user);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    upiService.registerSseClient(transactionId, res);
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/v1/payments/upi/webhook
 * Cryptographically verifies upstream bank/NPCI webhook callback
 */
upiRouter.post('/webhook', async (req, res) => {
  try {
    const signature =
      req.headers['x-upi-signature'] ||
      req.headers['x-webhook-signature'] ||
      req.headers['x-signature'];

    if (!signature) {
      return res.status(401).json({ success: false, error: 'Missing webhook signature header' });
    }

    const rawBody = Buffer.isBuffer(req.rawBodyBuffer)
      ? req.rawBodyBuffer.toString('utf8')
      : typeof req.rawBody === 'string'
        ? req.rawBody
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body ?? {});
    const idempotencyKey = req.headers['idempotency-key'];

    const result = await upiService.processWebhook({
      rawBody,
      signature,
      idempotencyKey,
    });

    res.json(result);
  } catch (err) {
    const status = err.statusCode || 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

/**
 * POST /api/v1/payments/upi/simulate-capture
 * DEPRECATED: Demo payments must go through /api/payments/marketplace/demo-action when PAYMENT_MODE=DEMO.
 */
upiRouter.post('/simulate-capture', authenticateToken, (req, res) => {
  return res.status(410).json({
    success: false,
    code: 'LEGACY_UPI_SIMULATION_DEPRECATED',
    error: 'Legacy UPI simulate-capture is disabled. Use SwiftLoad Marketplace Demo Checkout (/api/payments/marketplace/demo-action).',
  });
});

/**
 * POST /api/v1/payments/upi/confirm-paid
 * DISABLED (Security Hardening): Clients may never self-mark an order PAID without server verification.
 */
upiRouter.post('/confirm-paid', authenticateToken, paymentRateLimiter, (req, res) => {
  return res.status(403).json({
    success: false,
    code: 'CLIENT_CONFIRM_PAID_DISABLED',
    error: 'Forbidden: clients cannot mark orders as PAID directly. Payment verification is strictly server-controlled.',
  });
});
