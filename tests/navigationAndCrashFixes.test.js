import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const rootDir = process.cwd();
const readSrc = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

function loadAppReducer() {
  const src = readSrc('src/context/AppContext.jsx');
  const startIdx = src.indexOf('const initialState =');
  const endIdx = src.indexOf('export function AppProvider');
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Could not locate initialState/appReducer in AppContext.jsx');
  const snippet = `${src.slice(startIdx, endIdx)}\n;({ initialState, appReducer })`;
  return vm.runInNewContext(snippet);
}

test('Navigation & State Reset: appReducer handles SET_DRIVER, SET_ACTIVE_ORDER, and RESET cleanly', () => {
  const { initialState, appReducer } = loadAppReducer();

  const dirty = appReducer(initialState, {
    type: 'SET_DRIVER',
    payload: { id: 'drv-1', name: 'Ravi', vehicleNumber: 'KA-01-AA-1111' },
  });
  assert.deepStrictEqual(dirty.assignedDriver, {
    id: 'drv-1',
    name: 'Ravi',
    vehicleNumber: 'KA-01-AA-1111',
  });

  const withOrder = appReducer(dirty, {
    type: 'SET_ACTIVE_ORDER',
    payload: { id: 'ord-42', status: 'assigned' },
  });
  assert.equal(withOrder.activeOrder.id, 'ord-42');

  const reset = appReducer(withOrder, { type: 'RESET' });
  assert.deepStrictEqual(reset, initialState);
  assert.equal(reset.assignedDriver, null);
  assert.equal(reset.activeOrder, null);
  assert.equal(reset.currentPage, 'roleSelection');
});

test('Navigation & Error Boundary: App.jsx isolates sessions, switches tabs from OrdersList, supports liveTracking across roles, and sets fullBleed', () => {
  const appSrc = readSrc('src/App.jsx');
  const layoutSrc = readSrc('src/components/layout/AppLayout.jsx');
  const cssSrc = readSrc('src/portal.css');

  assert.match(appSrc, /class PageErrorBoundary extends Component/);
  assert.match(appSrc, /resetKey=\{\`\$\{user\?\.id \|\| 'anon'\}:\$\{activeTab\}:\$\{state\.currentPage\}\`\}/);
  assert.match(appSrc, /dispatch\(\{ type: 'RESET' \}\);\s*setActiveTab\(user\?\.role === 'admin' \? 'analytics' : 'transport'\);\s*\}, \[user\?\.id, user\?\.role, dispatch\]\)/);
  assert.match(appSrc, /<OrdersList\s+onSelectOrder=\{\(\) => \{/);
  assert.match(appSrc, /dispatch\(\{ type: 'SET_PAGE', payload: 'driverOrderDetail' \}\);/);
  assert.match(appSrc, /onSelectTab\('transport'\)/);
  assert.match(appSrc, /user\?\.role === 'driver'[\s\S]*?state\.currentPage === 'liveTracking'[\s\S]*?<LiveTracking \/>/);
  assert.match(appSrc, /user\?\.role === 'admin'[\s\S]*?state\.currentPage === 'liveTracking'[\s\S]*?<LiveTracking \/>/);
  assert.match(appSrc, /fullBleed=\{isFullBleedMap\}/);

  assert.match(layoutSrc, /fullBleed = false/);
  assert.match(layoutSrc, /fullBleed \? 'w-full h-full' : 'max-w-7xl mx-auto p-3 sm:p-6'/);
  assert.doesNotMatch(cssSrc, /100vw|100vh/);
});

test('CustomerPortal & OrdersList: unconditional MapContainer mount, finite coordinate guards, overrideMethod guard, and SET_DRIVER wiring', () => {
  const portalSrc = readSrc('src/pages/CustomerPortal.jsx');
  const ordersSrc = readSrc('src/components/OrdersList.jsx');

  assert.doesNotMatch(portalSrc, /SET_ASSIGNED_DRIVER/);
  assert.match(portalSrc, /type: 'SET_DRIVER'/);
  assert.match(portalSrc, /typeof overrideMethod === 'string' && overrideMethod\.trim\(\)\s*\?\s*overrideMethod\s*:\s*paymentMethod/);
  assert.doesNotMatch(portalSrc, /\{userCoords && \(\s*<MapContainer/);
  assert.match(portalSrc, /const initialMapCenter = hasValidUserCoords[\s\S]*?\[12\.9716, 77\.5946\]/);
  assert.match(portalSrc, /\{hasValidUserCoords && \(\s*<CircleMarker/);
  assert.match(portalSrc, /Number\.isFinite\(Number\(pickup\?\.lat\)\) && Number\.isFinite\(Number\(pickup\?\.lng\)\)/);
  assert.match(portalSrc, /Number\.isFinite\(Number\(drop\?\.lat\)\) && Number\.isFinite\(Number\(drop\?\.lng\)\)/);

  assert.match(ordersSrc, /dispatch\(\{ type: 'SET_ACTIVE_ORDER', payload: order \}\)/);
  assert.match(ordersSrc, /String\(order\.id \|\| ''\)\.slice\(0, 12\)/);
  assert.match(ordersSrc, /\(order\.status \|\| 'pending'\)\.replace\('_', ' '\)/);
});

test('Driver & Quota Flows: DriverOrderDetail coordinate normalization, DriverAssigned fallback, DriverHome own-order guard, Quota non-null state, UPI ref guard', () => {
  const detailSrc = readSrc('src/pages/DriverOrderDetail.jsx');
  const assignedSrc = readSrc('src/pages/DriverAssigned.jsx');
  const homeSrc = readSrc('src/pages/DriverHome.jsx');
  const quotaSrc = readSrc('src/components/security/QuotaUsageMeter.jsx');
  const upiSrc = readSrc('src/components/payment/UpiCheckoutModal.jsx');

  assert.match(detailSrc, /const normalizedPickup = order\.pickup\?\.lat != null/);
  assert.match(detailSrc, /order\.pickup_lat \?\? order\.pickupLat/);
  assert.match(detailSrc, /<MapPreview pickup=\{normalizedPickup\} drop=\{normalizedDrop\}/);

  assert.match(assignedSrc, /if \(!driver && !activeOrder\)/);
  assert.match(assignedSrc, /const effectiveDriver = driver \|\|/);
  assert.match(assignedSrc, /\{effectiveDriver\.name\}/);

  assert.match(homeSrc, /order\.driver_id && order\.driver_id === user\?\.id/);
  assert.match(homeSrc, /'Open Trip Details'/);

  assert.doesNotMatch(quotaSrc, /if \(!quota\) return null;/);
  assert.match(quotaSrc, /Promise\.resolve\(refreshQuota\(\)\)/);

  assert.match(upiSrc, /statusRef\.current === 'CAPTURED' \|\| expiredRef\.current/);
  assert.match(upiSrc, /notifySuccessOnce\(/);
});
