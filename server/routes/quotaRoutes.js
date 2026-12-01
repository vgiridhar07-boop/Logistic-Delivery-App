import express from 'express';
import crypto from 'node:crypto';
import { authenticateUser } from '../middleware/authenticate.js';
import { QuotaService } from '../services/quotaService.js';
import { appDb } from '../db/database.js';
import { getPaymentDb } from '../payments_dist/db/client.js';
import { runPaymentMigrations } from '../payments_dist/db/migrate.js';

export const quotaRouter = express.Router();

export const QUOTA_UPGRADE_PRICES_MINOR = {
  free: 0,
  standard: 49900,   // INR 499
  enterprise: 249900, // INR 2,499
};

quotaRouter.use(authenticateUser);

/**
 * Get real-time usage meter and quota status
 */
quotaRouter.get('/', (req, res) => {
  try {
    const quota = QuotaService.getQuota(req.user.id);
    res.json({
      success: true,
      data: quota,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Upgrade user tier (requires verified payment settlement or admin approval)
 */
quotaRouter.post('/upgrade', (req, res) => {
  try {
    const { tier, paymentIntentId, userId } = req.body || {};
    if (!tier || !Object.hasOwn(QUOTA_UPGRADE_PRICES_MINOR, tier)) {
      return res.status(400).json({
        success: false,
        error: `Invalid tier: ${tier}. Valid options: free, standard, enterprise`,
      });
    }

    const isAdmin = req.user.role === 'admin';
    const targetUserId = isAdmin && userId ? userId : req.user.id;
    const requiredMinor = QUOTA_UPGRADE_PRICES_MINOR[tier] || 0;

    if (!isAdmin && requiredMinor > 0) {
      if (!paymentIntentId || typeof paymentIntentId !== 'string') {
        return res.status(402).json({
          success: false,
          code: 'PAYMENT_REQUIRED_FOR_UPGRADE',
          requiredAmountMinor: requiredMinor,
          currency: 'INR',
          error: `Upgrading to ${tier} requires verified payment settlement or admin authorization`,
        });
      }

      const alreadyRedeemed = appDb.queryOne(
        'SELECT id FROM quota_upgrades WHERE payment_intent_id = ?',
        [paymentIntentId]
      );
      if (alreadyRedeemed) {
        return res.status(409).json({
          success: false,
          code: 'PAYMENT_INTENT_ALREADY_REDEEMED',
          error: 'This payment intent has already been redeemed for a quota upgrade',
        });
      }

      const payDb = getPaymentDb();
      runPaymentMigrations(payDb);
      const intent = payDb.queryOne(
        'SELECT id, captured_minor, currency, status, metadata FROM payment_intents WHERE id = ?',
        [paymentIntentId]
      );

      if (!intent || !['captured', 'settled'].includes(intent.status)) {
        return res.status(402).json({
          success: false,
          code: 'PAYMENT_NOT_CAPTURED',
          error: 'Quota upgrade payment intent has not been captured',
        });
      }

      let meta = {};
      try {
        meta = JSON.parse(intent.metadata || '{}');
      } catch {
        meta = {};
      }

      if (
        meta?.purpose !== 'quota_upgrade' ||
        meta?.tier !== tier ||
        meta?.user_id !== req.user.id ||
        intent.currency !== 'INR' ||
        Number(intent.captured_minor) < requiredMinor
      ) {
        return res.status(403).json({
          success: false,
          code: 'PAYMENT_INTENT_INVALID_FOR_UPGRADE',
          error: 'Payment intent metadata, owner, or amount does not match requested quota upgrade',
        });
      }

      appDb.transaction(() => {
        appDb.execute(
          `INSERT INTO quota_upgrades (id, user_id, tier, payment_intent_id, amount_minor, currency)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            `qupg-${crypto.randomUUID()}`,
            req.user.id,
            tier,
            paymentIntentId,
            Number(intent.captured_minor),
            intent.currency,
          ]
        );

        appDb.execute(
          `INSERT INTO security_audit_logs (id, user_id, action, ip_address, device_type, details)
           VALUES (?, ?, 'QUOTA_UPGRADE_PAID', ?, ?, ?)`,
          [
            `sec-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
            req.user.id,
            req.ip || '127.0.0.1',
            req.deviceInfo?.deviceType || 'unknown',
            JSON.stringify({ tier, paymentIntentId }),
          ]
        );

        QuotaService.upgradeTier(targetUserId, tier);
      });

      const updatedAfterPaid = QuotaService.getQuota(targetUserId);
      return res.json({
        success: true,
        message: `Plan upgraded to ${tier} successfully`,
        data: updatedAfterPaid,
      });
    }

    const updated = QuotaService.upgradeTier(targetUserId, tier);
    res.json({
      success: true,
      message: `Plan upgraded to ${tier} successfully`,
      data: updated,
    });
  } catch (err) {
    const isUniqueConflict = String(err.message || '').includes('UNIQUE constraint failed');
    res.status(isUniqueConflict ? 409 : err.statusCode || 400).json({
      success: false,
      code: isUniqueConflict ? 'PAYMENT_INTENT_ALREADY_REDEEMED' : undefined,
      error: isUniqueConflict ? 'This payment intent has already been redeemed for a quota upgrade' : err.message,
    });
  }
});
