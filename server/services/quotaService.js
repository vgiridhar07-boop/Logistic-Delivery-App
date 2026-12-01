import crypto from 'node:crypto';
import { appDb } from '../db/database.js';

export const TIER_LIMITS = {
  free: { maxRequests: 1000, maxStorageBytes: 100 * 1024 * 1024 },          // 1,000 reqs, 100 MB
  standard: { maxRequests: 10000, maxStorageBytes: 1024 * 1024 * 1024 },     // 10,000 reqs, 1 GB
  enterprise: { maxRequests: 100000, maxStorageBytes: 10 * 1024 * 1024 * 1024 }, // 100,000 reqs, 10 GB
};

export class QuotaService {
  /**
   * Get quota status for a user, auto-creating if missing
   */
  static getQuota(userId) {
    let quota = appDb.queryOne(
      'SELECT * FROM user_quotas WHERE user_id = ?',
      [userId]
    );

    if (!quota) {
      const quotaId = `qta-${crypto.randomUUID()}`;
      const now = new Date();
      const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      appDb.execute(
        `INSERT INTO user_quotas (id, user_id, tier, billing_period_start, billing_period_end, api_requests_count, max_requests_limit, max_storage_bytes)
         VALUES (?, ?, 'free', CURRENT_TIMESTAMP, ?, 0, ?, ?)`,
        [quotaId, userId, periodEnd.toISOString(), TIER_LIMITS.free.maxRequests, TIER_LIMITS.free.maxStorageBytes]
      );

      quota = appDb.queryOne('SELECT * FROM user_quotas WHERE user_id = ?', [userId]);
    }

    // Check if billing period expired and needs automated rollover
    const now = new Date();
    if (new Date(quota.billing_period_end).getTime() < now.getTime()) {
      const newPeriodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      appDb.execute(
        `UPDATE user_quotas 
         SET billing_period_start = CURRENT_TIMESTAMP, billing_period_end = ?, api_requests_count = 0, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ?`,
        [newPeriodEnd.toISOString(), userId]
      );
      quota = appDb.queryOne('SELECT * FROM user_quotas WHERE user_id = ?', [userId]);
    }

    const consumed = quota.api_requests_count;
    const limit = quota.max_requests_limit;
    const remaining = Math.max(0, limit - consumed);
    const percentUsed = Math.min(100, parseFloat(((consumed / limit) * 100).toFixed(1)));

    return {
      userId,
      tier: quota.tier,
      billingPeriodStart: quota.billing_period_start,
      billingPeriodEnd: quota.billing_period_end,
      requestsConsumed: consumed,
      requestsLimit: limit,
      requestsRemaining: remaining,
      percentUsed,
      storageBytesUsed: quota.storage_bytes_used,
      maxStorageBytes: quota.max_storage_bytes,
      isNearLimit: percentUsed >= 80 && percentUsed < 100, // 80% threshold warning
      isExceeded: percentUsed >= 100,                       // 100% threshold warning
    };
  }

  /**
   * Atomically check and increment quota consumption
   */
  static checkAndIncrementQuota(userId, count = 1) {
    const quota = this.getQuota(userId);

    if (quota.isExceeded) {
      return {
        allowed: false,
        error: 'Monthly usage quota exceeded',
        quota,
      };
    }

    // Atomic increment ensuring api_requests_count + count <= max_requests_limit
    const result = appDb.execute(
      `UPDATE user_quotas 
       SET api_requests_count = api_requests_count + ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND (api_requests_count + ?) <= max_requests_limit`,
      [count, userId, count]
    );

    if (result.changes === 0) {
      // Re-read current quota to provide exact numbers
      const updated = this.getQuota(userId);
      return {
        allowed: false,
        error: 'Monthly usage quota exceeded',
        quota: updated,
      };
    }

    const updated = this.getQuota(userId);
    return {
      allowed: true,
      quota: updated,
    };
  }

  /**
   * Upgrade user subscription tier
   */
  static upgradeTier(userId, newTier) {
    const limits = TIER_LIMITS[newTier];
    if (!limits) {
      throw new Error(`Invalid tier: ${newTier}. Allowed tiers: free, standard, enterprise`);
    }

    appDb.execute(
      `UPDATE user_quotas
       SET tier = ?, max_requests_limit = ?, max_storage_bytes = ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ?`,
      [newTier, limits.maxRequests, limits.maxStorageBytes, userId]
    );

    return this.getQuota(userId);
  }
}
