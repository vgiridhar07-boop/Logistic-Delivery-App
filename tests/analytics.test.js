import test from 'node:test';
import assert from 'node:assert';
import { AnalyticsService } from '../server/services/analyticsService.js';
import { appDb } from '../server/db/database.js';

test('Analytics & Telemetry: Percentile calculation accurately derives p50, p95, p99', () => {
  // Generate 100 sample latencies: 1ms to 100ms
  const latencies = Array.from({ length: 100 }, (_, i) => i + 1);

  const p50 = AnalyticsService.calculatePercentile(latencies, 50);
  const p95 = AnalyticsService.calculatePercentile(latencies, 95);
  const p99 = AnalyticsService.calculatePercentile(latencies, 99);

  assert.strictEqual(p50, 50, 'p50 of 1..100 should be 50');
  assert.strictEqual(p95, 95, 'p95 of 1..100 should be 95');
  assert.strictEqual(p99, 99, 'p99 of 1..100 should be 99');
});

test('Analytics & Telemetry: Captures structured events and generates summary', async () => {
  const { AuthService } = await import('../server/services/authService.js');
  const user = await AuthService.registerUser({
    name: 'Telemetry Tester',
    email: `telemetry-${Date.now()}@example.com`,
    phone: '+919876543299',
    password: 'Password123!',
  });

  // Record sample event with valid user ID
  AnalyticsService.recordEvent({
    eventType: 'ORDER_PLACED_TEST',
    userId: user.id,
    deviceInfo: {
      deviceType: 'mobile',
      osName: 'Android',
      clientName: 'Chrome',
      ipAddress: '127.0.0.1',
    },
    statusCode: 201,
    latencyMs: 42.5,
  });

  const summary = AnalyticsService.getTelemetrySummary();
  assert.ok(summary.timestamp);
  assert.ok(summary.deviceRatios);
  assert.ok(typeof summary.deviceRatios.mobile === 'number');
  assert.ok(typeof summary.deviceRatios.desktop === 'number');
  assert.ok(Array.isArray(summary.osDistribution));
  assert.ok(summary.securityMetrics);
  assert.ok(summary.latencies);
  assert.ok(Array.isArray(summary.topConsumers));
});
