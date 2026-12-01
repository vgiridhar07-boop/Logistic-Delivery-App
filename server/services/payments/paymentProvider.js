import { DemoPaymentAdapter } from './demoPaymentAdapter.js';
import { CashfreePaymentAdapter, getLiveCashfreePgConfig } from './cashfreePaymentAdapter.js';

export function getActivePaymentMode() {
  const raw = String(process.env.PAYMENT_MODE || 'DEMO').trim().toUpperCase();
  return raw === 'LIVE' ? 'LIVE' : 'DEMO';
}

export function getPaymentProvider(modeOverride = null) {
  const mode = modeOverride ? String(modeOverride).trim().toUpperCase() : getActivePaymentMode();
  if (mode === 'LIVE') {
    return new CashfreePaymentAdapter();
  }
  return new DemoPaymentAdapter();
}

/**
 * Validates Live gateway configuration at boot when PAYMENT_MODE=LIVE (fail-fast guarantee).
 */
export function assertPaymentGatewayStartupHealth(logger = console) {
  const mode = getActivePaymentMode();
  if (mode === 'DEMO') {
    logger.log('[Marketplace Payments] Running in PAYMENT_MODE=DEMO (Simulated checkout; zero real money)');
    return { mode: 'DEMO', configured: true };
  }

  const liveCfg = getLiveCashfreePgConfig();
  if (!liveCfg.ok) {
    const errMsg = `[CRITICAL] PAYMENT_MODE=LIVE requires Cashfree credentials: missing ${liveCfg.missing.join(', ')}`;
    logger.error(errMsg);
    throw new Error(errMsg);
  }
  logger.log(
    `[Marketplace Payments] Running in PAYMENT_MODE=LIVE (Cashfree PG env=${liveCfg.config.env}, apiVersion=${liveCfg.config.apiVersion}, easySplit=${liveCfg.config.easySplitEnabled})`
  );
  return { mode: 'LIVE', configured: true };
}
