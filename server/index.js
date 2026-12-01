import express from 'express';
import http from 'node:http';
import cors from 'cors';
import { env } from './config/env.js';
import { logCashfreeStartupStatus } from './config/cashfree.js';
import { locationDb } from './db.js';

// Hardened Security Middlewares
import { deviceDetectionMiddleware } from './middleware/deviceDetector.js';
import { requestTimeoutMiddleware } from './middleware/botProtection.js';
import { telemetryMiddleware } from './middleware/telemetryMiddleware.js';

// Route Handlers
import { authRouter, handleGoogleOAuthCallback } from './routes/authRoutes.js';
import { driverAuthRouter } from './routes/driverAuthRoutes.js';
import { driverUpiRouter, upiVerificationWebhookRouter } from './routes/driverUpiRoutes.js';
import { driverEarningsRouter } from './routes/driverEarningsRoutes.js';
import { sessionRouter } from './routes/sessionRoutes.js';
import { quotaRouter } from './routes/quotaRoutes.js';
import { analyticsRouter } from './routes/analyticsRoutes.js';
import { orderRouter } from './routes/orderRoutes.js';
import { proxyRouter } from './routes/proxyRoutes.js';
import { dispatchRouter } from './routes/dispatchRoutes.js';
import { paymentRouter } from './routes/paymentRoutes.js';
import { marketplacePaymentRouter } from './routes/marketplacePaymentRoutes.js';
import { upiRouter } from './routes/upiRoutes.js';
import { trackingRouter } from './routes/trackingRoutes.js';
import { assertPaymentGatewayStartupHealth } from './services/payments/paymentProvider.js';
import { initTrackingGateway } from './services/trackingGateway.js';
import { runPaymentMigrations } from './payments_dist/db/migrate.js';
import { getPaymentDb } from './payments_dist/db/client.js';
import { createPaymentV1Router } from './payments_dist/api/v1Router.js';
import { PaymentOrchestrator } from './payments_dist/orchestrator/paymentOrchestrator.js';
import { TimeoutReconciliationWorker } from './payments_dist/orchestrator/timeoutWorker.js';
import { WebhookDispatcher } from './payments_dist/outbox/outboxService.js';

const app = express();
const PORT = env.PORT;

// Trust reverse proxy for accurate IP determination in rate limiters
app.set('trust proxy', 1);

// 1. Security & Parsing Middleware (explicit CORS origin allowlist for credentialed cookies)
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // Allow non-browser / top-level redirects / curl
      const allowedOrigins = new Set([env.FRONTEND_URL, ...env.CORS_ALLOWED_ORIGINS]);
      if (allowedOrigins.has(origin)) {
        return callback(null, true);
      }
      console.warn(`[CORS Blocked] Rejected unauthorized origin: ${origin}`);
      return callback(Object.assign(new Error(`CORS policy does not allow origin: ${origin}`), { statusCode: 403 }));
    },
    credentials: true,
  })
);
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBodyBuffer = buf;
    },
  })
); // Strict 1MB JSON body limit + raw buffer capture for webhook HMAC verification
app.use(requestTimeoutMiddleware(15000));  // 15-second request timeout guard
app.use(deviceDetectionMiddleware);       // Device, OS, Browser, and IP classifier
app.use(telemetryMiddleware);             // Privacy-first response latency & event telemetry

// Request console logger for auditability
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (req.path.startsWith('/api')) {
      const devType = req.deviceInfo?.deviceType || 'unknown';
      console.log(`[${req.method}] ${req.originalUrl} - ${res.statusCode} (${duration}ms) [${devType}]`);
    }
  });
  next();
});

// Root endpoint supporting Google OAuth redirect_uri `http://localhost:3001` cleanly
app.get('/', (req, res) => {
  if (req.query.code !== undefined || req.query.error !== undefined || req.query.state !== undefined) {
    return handleGoogleOAuthCallback(req, res);
  }
  return res.json({
    status: 'ok',
    service: 'Goods Transportation Logistics Backend API',
    frontendUrl: env.FRONTEND_URL,
  });
});

// 2. Health & Diagnostic Check
app.get('/api/health', (req, res) => {
  const locationStats = locationDb.getStats();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    system: 'Goods Transportation Logistics - Hardened Security Core',
    securityStatus: {
      secretIsolation: 'active',
      deviceAwareAuth: 'active',
      rateLimiting: 'active',
      quotaEnforcement: 'active',
      encryptedBackups: 'active',
      telemetry: 'active',
      realTimeTracking: 'active',
      paymentEnvelopeEncryption: 'active',
      distributedRateLimiter: 'active',
      geospatialDispatchEngine: 'active',
    },
    locationRegistry: locationStats,
  });
});

// Drift-free server time synchronization endpoint (Phase 4)
app.get('/api/time', (req, res) => {
  res.json({
    success: true,
    serverTimeUtc: new Date().toISOString(),
    timestampMs: Date.now(),
  });
});

// 3. Register Hardened Subsystems
app.use('/api/auth', authRouter);
app.use('/api/driver/auth', driverAuthRouter);
app.use('/api/driver/upi', driverUpiRouter);
app.use('/api/driver/earnings', driverEarningsRouter);
app.use('/api/webhooks', upiVerificationWebhookRouter);
app.use('/api/sessions', sessionRouter);
app.use('/api/quota', quotaRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/orders', orderRouter);
app.use('/api/proxy', proxyRouter);
app.use('/api/dispatch', dispatchRouter);
app.use('/api/payments/marketplace', marketplacePaymentRouter);
app.use('/api/payments', paymentRouter);
app.use('/api/v1/payments/upi', upiRouter);
app.use('/api/payments/upi', upiRouter);
app.use('/api/tracking', trackingRouter);

// Hardened Double-Entry Payment Gateway v1 Subsystem
runPaymentMigrations(getPaymentDb());
const paymentOrchestrator = new PaymentOrchestrator({ db: getPaymentDb() });
app.use('/api/v1', createPaymentV1Router({ db: getPaymentDb(), orchestrator: paymentOrchestrator }));

// 4. Preserved Indian Locations Registry Endpoints (with client fallback compatibility)
app.get('/api/locations/states', (req, res) => {
  try {
    const states = locationDb.getAllStates();
    res.json({ success: true, count: states.length, data: states });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/locations/districts', (req, res) => {
  try {
    const { state } = req.query;
    const districts = locationDb.getDistricts(state || null);
    res.json({ success: true, count: districts.length, state: state || 'All', data: districts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/locations/places', (req, res) => {
  try {
    const { state, district } = req.query;
    const places = locationDb.getPlaces(state || null, district || null);
    res.json({ success: true, count: places.length, data: places });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/locations/search', async (req, res) => {
  try {
    const { q, state, district, limit = 25 } = req.query;
    if (!q || q.trim().length === 0) {
      return res.json({ success: true, count: 0, data: [] });
    }
    const results = locationDb.searchLocations(q.trim(), state || null, district || null, parseInt(limit, 10));
    res.json({ success: true, query: q.trim(), count: results.length, data: results });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/locations/pincode/:pincode', (req, res) => {
  const { pincode } = req.params;
  const cached = locationDb.getCachedPincode(pincode);
  if (cached && cached.length > 0) {
    return res.json({
      success: true,
      pincode,
      source: 'local_database',
      count: cached.length,
      state: cached[0].state,
      district: cached[0].district,
      offices: cached,
    });
  }
  res.status(404).json({ success: false, error: 'Not in local cache. Use /api/proxy/pincode/:pincode' });
});

// 5. Global 404 & Error Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: `API route ${req.method} ${req.originalUrl} not found`,
  });
});

app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  const status = err.statusCode || 500;
  res.status(status).json({
    success: false,
    error: err.message || 'Internal Server Error',
  });
});

export default app;

if (process.env.NODE_ENV !== 'test' && process.env.SKIP_SERVER_LISTEN !== 'true') {
  const server = http.createServer(app);
  initTrackingGateway(server);

  const timeoutWorker = new TimeoutReconciliationWorker(
    getPaymentDb(),
    paymentOrchestrator.getAcquirerRouter().getAllAdapters(),
    {
      onCaptured: (tx, intent) => {
        paymentOrchestrator.getLedgerService().postCaptureJournal(tx, {
          merchantId: intent.merchant_id,
          paymentIntentId: intent.id,
          captureMinor: intent.captured_minor,
          currency: intent.currency,
        });
      },
      onOutboxEvent: (tx, merchantId, eventType, aggregateId, payload) => {
        paymentOrchestrator.getOutboxService().enqueue(tx, { merchantId, eventType, aggregateId, payload });
      },
    }
  );
  timeoutWorker.start(10_000);

  const webhookDispatcher = new WebhookDispatcher({ db: getPaymentDb() });
  webhookDispatcher.start(10_000);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Hardened Logistics Server] Listening on 0.0.0.0:${PORT}`);
    console.log(`[Hardened Logistics Server] Environment: ${env.NODE_ENV}`);
    console.log(`[Hardened Logistics Server] Database: ${env.DATABASE_PATH}`);
    console.log(`[Hardened Logistics Server] WebSocket Tracking: ws://localhost:${PORT}/ws/tracking`);
    logCashfreeStartupStatus();
    assertPaymentGatewayStartupHealth();
    if (!env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID.includes('dummy')) {
      console.log(`[Google Identity Services] Running in local/dev mode (set GOOGLE_CLIENT_ID in .env for production GIS verification)`);
    } else {
      console.log(`[Google Identity Services] Configured with Client ID: ${env.GOOGLE_CLIENT_ID.slice(0, 16)}...`);
    }
    console.log(`[UPI Payment Engine] Universal NPCI router active (Merchant VPA: ${env.UPI_MERCHANT_VPA})`);
  });
}
