import crypto from 'node:crypto';
import { appDb } from '../db/database.js';

export class AnalyticsService {
  /**
   * Record a structured telemetry event
   */
  static recordEvent(event) {
    const id = `evt-${crypto.randomUUID()}`;
    const {
      eventType,
      userId = null,
      deviceInfo = {},
      statusCode = 200,
      latencyMs = 0,
      metadata = null,
    } = event;

    try {
      appDb.execute(
        `INSERT INTO analytics_events (id, event_type, user_id, device_type, os_name, browser_name, ip_address, status_code, latency_ms, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          eventType,
          userId,
          deviceInfo.deviceType || null,
          deviceInfo.osName || null,
          deviceInfo.clientName || null,
          deviceInfo.ipAddress || null,
          statusCode,
          latencyMs,
          metadata ? JSON.stringify(metadata) : null,
        ]
      );
    } catch (err) {
      console.warn('Analytics event record error:', err.message);
    }
  }

  /**
   * Calculate percentile from a sorted array of numbers
   */
  static calculatePercentile(sortedValues, percentile) {
    if (!sortedValues || sortedValues.length === 0) return 0;
    const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
    return parseFloat(sortedValues[Math.max(0, Math.min(index, sortedValues.length - 1))].toFixed(2));
  }

  /**
   * Get complete telemetry metrics summary for Admin Dashboard
   */
  static getTelemetrySummary() {
    // 1. Device Type breakdown for active sessions
    const deviceRows = appDb.query(
      `SELECT device_type, count(*) as count 
       FROM user_sessions 
       WHERE is_revoked = 0 
       GROUP BY device_type`
    );
    const deviceRatios = { mobile: 0, tablet: 0, desktop: 0 };
    let totalActiveSessions = 0;
    for (const r of deviceRows) {
      if (deviceRatios[r.device_type] !== undefined) {
        deviceRatios[r.device_type] = r.count;
      }
      totalActiveSessions += r.count;
    }

    // 2. OS distribution
    const osDistribution = appDb.query(
      `SELECT os_name, count(*) as count 
       FROM user_sessions 
       GROUP BY os_name 
       ORDER BY count DESC LIMIT 5`
    );

    // 3. Security & Rate-limiting triggers
    const securityEventCounts = appDb.query(
      `SELECT event_type, count(*) as count 
       FROM analytics_events 
       WHERE event_type IN ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'RATE_LIMIT_AUTH_TRIGGERED', 'BOT_HONEYPOT_BLOCKED', 'PASSWORD_RESET_REQUESTED')
       GROUP BY event_type`
    );

    const securityMetrics = {
      loginSuccess: 0,
      loginFailed: 0,
      rateLimitTriggers: 0,
      botBlocks: 0,
      passwordResets: 0,
    };

    for (const r of securityEventCounts) {
      if (r.event_type === 'LOGIN_SUCCESS') securityMetrics.loginSuccess = r.count;
      if (r.event_type === 'LOGIN_FAILED') securityMetrics.loginFailed = r.count;
      if (r.event_type === 'RATE_LIMIT_AUTH_TRIGGERED') securityMetrics.rateLimitTriggers = r.count;
      if (r.event_type === 'BOT_HONEYPOT_BLOCKED') securityMetrics.botBlocks = r.count;
      if (r.event_type === 'PASSWORD_RESET_REQUESTED') securityMetrics.passwordResets = r.count;
    }

    // 4. API Latency percentiles (p50, p95, p99) over last 24h
    const latencyRows = appDb.query(
      `SELECT latency_ms FROM analytics_events 
       WHERE latency_ms IS NOT NULL AND latency_ms > 0 
       ORDER BY latency_ms ASC`
    );

    const latencies = latencyRows.map((r) => r.latency_ms);
    const p50 = this.calculatePercentile(latencies, 50);
    const p95 = this.calculatePercentile(latencies, 95);
    const p99 = this.calculatePercentile(latencies, 99);

    // 5. Daily Active Users (DAU)
    const dauResult = appDb.queryOne(
      `SELECT count(DISTINCT user_id) as count 
       FROM user_sessions 
       WHERE last_active_time >= datetime('now', '-24 hours') AND is_revoked = 0`
    );

    // 6. Top Quota Consumers
    const topConsumers = appDb.query(
      `SELECT u.name, u.email, q.tier, q.api_requests_count, q.max_requests_limit,
              ROUND((CAST(q.api_requests_count AS REAL) / q.max_requests_limit) * 100, 1) as percent_used
       FROM user_quotas q
       JOIN users u ON q.user_id = u.id
       ORDER BY q.api_requests_count DESC
       LIMIT 5`
    );

    // 7. Recent Security Alerts
    const recentAlerts = appDb.query(
      `SELECT action, ip_address, device_type, details, created_at 
       FROM security_audit_logs 
       ORDER BY created_at DESC 
       LIMIT 10`
    );

    return {
      timestamp: new Date().toISOString(),
      dailyActiveUsers: dauResult ? dauResult.count : 0,
      totalActiveSessions,
      deviceRatios: {
        ...deviceRatios,
        mobilePercent: totalActiveSessions > 0 ? parseFloat(((deviceRatios.mobile / totalActiveSessions) * 100).toFixed(1)) : 0,
        desktopPercent: totalActiveSessions > 0 ? parseFloat(((deviceRatios.desktop / totalActiveSessions) * 100).toFixed(1)) : 0,
      },
      osDistribution,
      securityMetrics,
      latencies: {
        sampleSize: latencies.length,
        p50Ms: p50,
        p95Ms: p95,
        p99Ms: p99,
      },
      topConsumers,
      recentAlerts,
    };
  }
}
