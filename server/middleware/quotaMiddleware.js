import { QuotaService } from '../services/quotaService.js';

export function quotaEnforcementMiddleware(req, res, next) {
  if (!req.user || !req.user.id) {
    // If route isn't authenticated yet, let downstream auth handle 401
    return next();
  }

  // Admins are exempt from operational quotas
  if (req.user.role === 'admin') {
    return next();
  }

  const result = QuotaService.checkAndIncrementQuota(req.user.id, 1);
  const quota = result.quota;

  res.setHeader('X-Quota-Tier', quota.tier);
  res.setHeader('X-Quota-Limit', quota.requestsLimit);
  res.setHeader('X-Quota-Remaining', quota.requestsRemaining);
  res.setHeader('X-Quota-Reset', quota.billingPeriodEnd);

  if (!result.allowed) {
    return res.status(429).json({
      success: false,
      error: 'Usage Quota Exceeded: You have consumed 100% of your allocated monthly API requests.',
      message: `Your quota will automatically reset on ${new Date(quota.billingPeriodEnd).toLocaleDateString()}. Please upgrade your plan for higher capacity.`,
      quota,
    });
  }

  // Attach quota metadata to request for logging/reporting
  req.quota = quota;
  next();
}
