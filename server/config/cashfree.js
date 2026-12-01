import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

function cleanEnvValue(value) {
  return String(value ?? '').trim();
}

function isPlaceholderValue(value) {
  if (!value) return true;
  const lower = value.toLowerCase();
  return (
    lower.startsWith('your_') ||
    lower === 'changeme' ||
    lower === 'replace_me' ||
    lower === 'xxx'
  );
}

function loadOptionalPublicKey() {
  const inlineKey = cleanEnvValue(process.env.CASHFREE_PUBLIC_KEY);
  if (inlineKey && !isPlaceholderValue(inlineKey)) {
    return inlineKey.replace(/\\n/g, '\n');
  }

  const keyPath = cleanEnvValue(process.env.CASHFREE_PUBLIC_KEY_PATH);
  if (!keyPath || isPlaceholderValue(keyPath)) {
    return '';
  }

  try {
    const resolved = path.isAbsolute(keyPath) ? keyPath : path.resolve(rootDir, keyPath);
    if (fs.existsSync(resolved)) {
      return fs.readFileSync(resolved, 'utf8').trim();
    }
  } catch {
    // Non-fatal: surface missing/unreadable key via signature call if needed
  }
  return '';
}

/**
 * Resolves Cashfree Secure ID / Verification Suite V2 configuration lazily from process.env.
 * Safe after dotenv.config() and runtime env updates; never reads stale module-load values.
 */
export function getCashfreeConfig() {
  const clientId = cleanEnvValue(process.env.CASHFREE_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.CASHFREE_CLIENT_SECRET);
  const missing = [];

  if (isPlaceholderValue(clientId)) missing.push('CASHFREE_CLIENT_ID');
  if (isPlaceholderValue(clientSecret)) missing.push('CASHFREE_CLIENT_SECRET');

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  const defaultEnv =
    cleanEnvValue(process.env.NODE_ENV).toLowerCase() === 'production' ? 'production' : 'sandbox';
  const rawEnv = cleanEnvValue(process.env.CASHFREE_ENV || defaultEnv).toLowerCase();
  const cfEnv = rawEnv === 'production' ? 'production' : 'sandbox';
  const baseUrl =
    cfEnv === 'production'
      ? 'https://api.cashfree.com/verification'
      : 'https://sandbox.cashfree.com/verification';
  const apiVersion = cleanEnvValue(process.env.CASHFREE_API_VERSION) || '2024-12-01';
  const publicKey = loadOptionalPublicKey();

  return {
    ok: true,
    config: {
      clientId,
      clientSecret,
      env: cfEnv,
      baseUrl,
      apiVersion,
      publicKey,
    },
  };
}

/**
 * Generates optional Cashfree 2FA x-cf-signature header when RSA Public Key mode is enabled
 * instead of IP whitelisting.
 */
export function generateCashfreeSignature(clientId, publicKeyPem) {
  if (!clientId || !publicKeyPem) return '';
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = `${clientId}.${timestamp}`;
  const encrypted = crypto.publicEncrypt(
    {
      key: publicKeyPem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    },
    Buffer.from(payload, 'utf8')
  );
  return encrypted.toString('base64');
}

/**
 * Logs non-secret Cashfree Verification Suite readiness diagnostic on backend boot.
 */
export function logCashfreeStartupStatus(logger = console) {
  const provider = cleanEnvValue(process.env.UPI_VERIFICATION_PROVIDER || 'cashfree').toLowerCase();
  if (provider !== 'cashfree') {
    logger.log(`[UPI Verification] Active provider=${provider}`);
    return { configured: true, provider };
  }

  const res = getCashfreeConfig();
  if (!res.ok) {
    logger.warn(
      `[Cashfree UPI Verification] UNCONFIGURED — missing ${res.missing.join(', ')} (Check VPA & Bank Verification return HTTP 503 SERVICE_NOT_CONFIGURED)`
    );
    return { configured: false, provider: 'cashfree', missing: res.missing };
  }

  const prefix = res.config.clientId.length >= 4 ? `${res.config.clientId.slice(0, 4)}****` : '****';
  logger.log(
    `[Cashfree UPI Verification] CONFIGURED (env=${res.config.env}, baseUrl=${res.config.baseUrl}, apiVersion=${res.config.apiVersion}, clientId=${prefix}, twoFaPublicKey=${Boolean(res.config.publicKey)})`
  );
  return { configured: true, provider: 'cashfree', env: res.config.env };
}
