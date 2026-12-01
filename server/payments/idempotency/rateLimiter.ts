import { Request, Response, NextFunction } from 'express';

export interface MerchantRateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  keyPrefix?: string;
}

export class SlidingWindowMerchantLimiter {
  private readonly windows = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly keyPrefix: string;

  constructor(options: MerchantRateLimiterOptions) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.keyPrefix = options.keyPrefix || 'pay_rl';
  }

  public check(merchantId: string, nowMs = Date.now()): {
    allowed: boolean;
    limit: number;
    remaining: number;
    resetUnixSeconds: number;
    retryAfterSeconds: number;
  } {
    const bucketKey = `${this.keyPrefix}:${merchantId}`;
    const cutoff = nowMs - this.windowMs;
    const existing = this.windows.get(bucketKey) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length < this.maxRequests) {
      active.push(nowMs);
      this.windows.set(bucketKey, active);
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: Math.max(0, this.maxRequests - active.length),
        resetUnixSeconds: Math.ceil((nowMs + this.windowMs) / 1000),
        retryAfterSeconds: 0,
      };
    }

    this.windows.set(bucketKey, active);
    const oldest = active[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));

    return {
      allowed: false,
      limit: this.maxRequests,
      remaining: 0,
      resetUnixSeconds: Math.ceil((oldest + this.windowMs) / 1000),
      retryAfterSeconds,
    };
  }

  public middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const merchantId = req.merchantAuth?.merchantId || req.ip || 'anonymous';
      const result = this.check(merchantId);

      res.setHeader('X-RateLimit-Limit', String(result.limit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(result.resetUnixSeconds));

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({
          success: false,
          code: 'RATE_LIMIT_EXCEEDED',
          error: `Merchant rate limit exceeded (${result.limit} requests per ${Math.round(this.windowMs / 1000)}s).`,
          retryAfterSeconds: result.retryAfterSeconds,
        });
        return;
      }

      next();
    };
  }
}
