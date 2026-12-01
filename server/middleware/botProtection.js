import { env } from '../config/env.js';
import { appDb } from '../db/database.js';

export class BotProtection {
  /**
   * Verify invisible honeypot decoy fields
   */
  static checkHoneypots(body) {
    if (!body || typeof body !== 'object') {
      return { isBot: false };
    }

    const honeypotKeys = ['website', 'hp_trap', 'bot_check', 'company_fax', 'address_line_3_hidden'];
    for (const key of honeypotKeys) {
      if (body[key] && typeof body[key] === 'string' && body[key].trim().length > 0) {
        return {
          isBot: true,
          field: key,
          value: body[key],
        };
      }
    }
    return { isBot: false };
  }

  /**
   * Verify invisible bot token (Cloudflare Turnstile or reCAPTCHA v3)
   */
  static async verifyBotToken(token, clientIp) {
    if (!env.ENABLE_BOT_VERIFICATION) {
      // In development or test environments, allow if verification is not enabled
      return { success: true, score: 1.0 };
    }

    if (!token || typeof token !== 'string') {
      return {
        success: false,
        error: 'Missing bot verification token',
      };
    }

    // If using Cloudflare Turnstile:
    try {
      const verifyUrl = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
      const formData = new URLSearchParams();
      formData.append('secret', env.BOT_PROTECTION_SECRET);
      formData.append('response', token);
      if (clientIp) formData.append('remoteip', clientIp);

      const res = await fetch(verifyUrl, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        return { success: false, error: 'Bot verification provider unreachable' };
      }

      const result = await res.json();
      return {
        success: Boolean(result.success),
        score: result.score ?? 1.0,
      };
    } catch (err) {
      console.warn('Bot verification warning:', err.message);
      return { success: false, error: err.message };
    }
  }
}

/**
 * Express middleware for honeypot check and bot token verification
 */
export async function botProtectionMiddleware(req, res, next) {
  // 1. Honeypot check
  const honeypotResult = BotProtection.checkHoneypots(req.body);
  if (honeypotResult.isBot) {
    const ip = req.deviceInfo?.ipAddress || req.ip || '127.0.0.1';

    // Log bot block in analytics
    try {
      appDb.execute(
        `INSERT INTO analytics_events (id, event_type, ip_address, status_code, metadata_json)
         VALUES (?, 'BOT_HONEYPOT_BLOCKED', ?, 400, ?)`,
        [
          `evt-${Date.now()}-${Math.random().toString(36).substring(7)}`,
          ip,
          JSON.stringify({ field: honeypotResult.field }),
        ]
      );
    } catch {
      // ignore
    }

    return res.status(400).json({
      success: false,
      error: 'Submission Rejected: Automated or suspicious interaction detected.',
    });
  }

  // 2. Token verification if present in body or headers
  const botToken = req.body?.botToken || req.headers['x-bot-token'];
  if (env.ENABLE_BOT_VERIFICATION && botToken) {
    const ip = req.deviceInfo?.ipAddress || req.ip || '127.0.0.1';
    const verifyResult = await BotProtection.verifyBotToken(botToken, ip);
    if (!verifyResult.success) {
      return res.status(403).json({
        success: false,
        error: 'Bot verification failed. Please complete human verification to continue.',
      });
    }
  }

  next();
}

/**
 * 15-second request timeout guard to prevent slowloris and resource exhaustion attacks
 */
export function requestTimeoutMiddleware(timeoutMs = 15000) {
  return (req, res, next) => {
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(504).json({
          success: false,
          error: 'Gateway Timeout: Request processing exceeded allowable duration threshold.',
        });
      }
    }, timeoutMs);

    res.on('finish', () => clearTimeout(timer));
    res.on('close', () => clearTimeout(timer));

    next();
  };
}
