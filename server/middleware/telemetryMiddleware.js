import { AnalyticsService } from '../services/analyticsService.js';

export function telemetryMiddleware(req, res, next) {
  const start = performance.now();

  res.on('finish', () => {
    const latencyMs = parseFloat((performance.now() - start).toFixed(2));

    // Only record API requests
    if (req.path.startsWith('/api')) {
      const eventType = req.path.startsWith('/api/auth')
        ? (res.statusCode < 400 ? 'AUTH_REQUEST_OK' : 'AUTH_REQUEST_ERR')
        : (res.statusCode < 400 ? 'API_REQUEST_OK' : 'API_REQUEST_ERR');

      AnalyticsService.recordEvent({
        eventType,
        userId: req.user?.id || null,
        deviceInfo: req.deviceInfo || {},
        statusCode: res.statusCode,
        latencyMs,
        metadata: {
          method: req.method,
          path: req.baseUrl + req.path,
        },
      });
    }
  });

  next();
}
