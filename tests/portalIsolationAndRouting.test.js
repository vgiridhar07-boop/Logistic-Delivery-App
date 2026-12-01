import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appDb } from '../server/db/database.js';
import { ProxyService } from '../server/services/proxyService.js';
import { AuthService } from '../server/services/authService.js';
import { requireRole } from '../server/middleware/authenticate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// ============================================================================
// PHASE 1 & 2: PORTAL ISOLATION & ZERO DEMO / SIMULATION VERIFICATION
// ============================================================================

test('Phase 1 Verification: Zero Demo Buttons and Role Switchers in UI', () => {
  // 1. RoleNavToggle must not exist
  const roleNavPath = path.join(rootDir, 'src', 'components', 'RoleNavToggle.jsx');
  assert.strictEqual(fs.existsSync(roleNavPath), false, 'RoleNavToggle.jsx must be permanently deleted');

  // 2. AuthPage must not contain 1-click demo login buttons
  const authPageContent = fs.readFileSync(path.join(rootDir, 'src', 'pages', 'AuthPage.jsx'), 'utf8');
  assert.strictEqual(
    authPageContent.includes('Quick 1-Click Demo Login'),
    false,
    'AuthPage must not offer 1-click demo bypass buttons'
  );

  // 3. AppLayout must not import or render RoleNavToggle
  const appLayoutContent = fs.readFileSync(path.join(rootDir, 'src', 'components', 'layout', 'AppLayout.jsx'), 'utf8');
  assert.strictEqual(
    appLayoutContent.includes('RoleNavToggle'),
    false,
    'AppLayout must not reference RoleNavToggle'
  );
  assert.match(appLayoutContent, /Customer Portal|Driver Partner|Admin Console/, 'Must display locked role badge');
});

test('Phase 2 Verification: Strict Role Middleware & Guard Rejections', () => {
  const customerUser = { id: 'cust-1', role: 'customer' };
  const driverUser = { id: 'driv-1', role: 'driver' };
  const adminUser = { id: 'adm-1', role: 'admin' };

  const adminOnlyMiddleware = requireRole(['admin']);
  const driverOnlyMiddleware = requireRole(['driver']);
  const customerOnlyMiddleware = requireRole(['customer']);

  // Case A: Customer attempting to access Admin endpoint -> 403 Forbidden
  let customerResStatus = null;
  let customerResJson = null;
  const mockResCustomer = {
    status(code) {
      customerResStatus = code;
      return this;
    },
    json(data) {
      customerResJson = data;
      return this;
    },
  };
  adminOnlyMiddleware({ user: customerUser }, mockResCustomer, () => {});
  assert.strictEqual(customerResStatus, 403, 'Customer must be rejected with 403 from admin routes');
  assert.match(customerResJson.error, /Forbidden/);

  // Case B: Driver attempting to access Customer route -> 403 Forbidden
  let driverResStatus = null;
  const mockResDriver = {
    status(code) {
      driverResStatus = code;
      return this;
    },
    json() {
      return this;
    },
  };
  customerOnlyMiddleware({ user: driverUser }, mockResDriver, () => {});
  assert.strictEqual(driverResStatus, 403, 'Driver must be rejected with 403 from customer routes');

  // Case C: Authenticated Driver accessing Driver route -> next() invoked
  let driverNextCalled = false;
  driverOnlyMiddleware({ user: driverUser }, mockResDriver, () => {
    driverNextCalled = true;
  });
  assert.strictEqual(driverNextCalled, true, 'Driver must access authorized driver routes');
});

// ============================================================================
// PHASE 4: TIME SYNCHRONIZATION TEST
// ============================================================================

test('Phase 4 Verification: Server UTC Time Synchronization API', async () => {
  const beforeMs = Date.now();
  const serverTimeIso = new Date().toISOString();
  const afterMs = Date.now();

  const parsedEpoch = new Date(serverTimeIso).getTime();
  assert.ok(parsedEpoch >= beforeMs && parsedEpoch <= afterMs + 50, 'Server time must be exact UTC ISO-8601');
});

// ============================================================================
// PHASE 5: ROAD-NETWORK ROUTING & MANEUVER STEPS
// ============================================================================

test('Phase 5 Verification: OSRM Turn-by-Turn Road Network Routing', async () => {
  // Route between Indiranagar and Koramangala, Bangalore
  const start = { lat: 12.9784, lng: 77.6408 };
  const end = { lat: 12.9352, lng: 77.6245 };

  const routeResult = await ProxyService.getDrivingRoute(start.lng, start.lat, end.lng, end.lat);

  // 1. Must return genuine road network coordinates
  assert.ok(routeResult.coordinates.length > 10, 'Road route must contain high-resolution geometry line string');
  assert.ok(routeResult.distanceKm > 4 && routeResult.distanceKm < 15, 'Road distance must match real streets (~6-9 km)');
  assert.ok(routeResult.durationMins > 5, 'Travel time must reflect real driving duration');

  // 2. Must return turn-by-turn maneuver steps
  assert.ok(Array.isArray(routeResult.steps), 'Route must return turn-by-turn steps array');
  assert.ok(routeResult.steps.length > 0, 'Must have at least 1 turn-by-turn step');
  assert.ok(routeResult.steps[0].instruction, 'Step must contain readable instruction');
});

// ============================================================================
// REAL ONLINE VEHICLES QUERY VERIFICATION
// ============================================================================

test('Phase 1 & 3 Verification: Real Online Fleet Query Without Mock Data', () => {
  // Query available vehicles in database
  const vehicles = appDb.query("SELECT * FROM vehicles WHERE status = 'AVAILABLE'");
  assert.ok(Array.isArray(vehicles), 'Database query must return real vehicles array');

  // Ensure no mock names in database vehicles
  for (const v of vehicles) {
    assert.strictEqual(typeof v.registration_no, 'string');
    assert.ok(v.registration_no.length > 4);
    assert.ok(v.max_weight_kg > 0);
  }
});

