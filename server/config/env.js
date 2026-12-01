import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../../');

dotenv.config({ path: path.join(rootDir, '.env') });

const REQUIRED_CONFIGS = [
  { key: 'JWT_SECRET', minLength: 32, desc: 'JWT signing secret key' },
  { key: 'SESSION_SECRET', minLength: 32, desc: 'Session signing secret key' },
  { key: 'BACKUP_ENCRYPTION_KEY', exactLength: 32, desc: 'AES-256 backup encryption key (32 bytes)' },
];

export function validateEnvironment(exitOnError = true) {
  const errors = [];

  for (const item of REQUIRED_CONFIGS) {
    const val = process.env[item.key];
    if (!val || typeof val !== 'string' || val.trim().length === 0) {
      errors.push(`Missing required environment variable: ${item.key} (${item.desc})`);
      continue;
    }

    if (item.minLength && val.length < item.minLength) {
      errors.push(`Environment variable ${item.key} is too short (min ${item.minLength} chars, found ${val.length})`);
    }

    if (item.exactLength && Buffer.byteLength(val, 'utf8') !== item.exactLength) {
      errors.push(`Environment variable ${item.key} must be exactly ${item.exactLength} bytes for AES-256 (found ${Buffer.byteLength(val, 'utf8')} bytes)`);
    }
  }

  // Production safety checks: disallow known default/fallback secrets
  if (process.env.NODE_ENV === 'production') {
    const prodDisallowedFallbacks = [
      { key: 'BOT_PROTECTION_SECRET', bad: 'dev_secret' },
      { key: 'PAYMENT_MASTER_KEK', bad: '0123456789abcdef0123456789abcdef' },
      { key: 'PAYMENT_BLIND_INDEX_PEPPER', bad: 'default_secure_blind_index_pepper_key_32_chars' },
      { key: 'OUTBOX_SIGNING_SECRET', bad: 'whsec_outbox_platform_default_secret_min_32chars' },
      { key: 'STRIPE_WEBHOOK_SECRET', bad: 'whsec_default_secret_for_testing_32chars' },
      { key: 'RAZORPAY_WEBHOOK_SECRET', bad: 'rzp_sec_default_secret_for_testing' },
    ];
    for (const check of prodDisallowedFallbacks) {
      const actual = process.env[check.key];
      if (!actual || actual === check.bad) {
        errors.push(`Production Security Violation: ${check.key} must be explicitly configured (default fallback disallowed in production).`);
      }
    }
  }

  // Security Check: Ensure no client-exposed variables contain sensitive keywords
  for (const [key, val] of Object.entries(process.env)) {
    if (key.startsWith('VITE_') || key.startsWith('NEXT_PUBLIC_') || key.startsWith('EXPO_PUBLIC_')) {
      const lower = key.toLowerCase();
      if (lower.includes('secret') || lower.includes('key') || lower.includes('password') || lower.includes('token')) {
        errors.push(`Security Violation: Sensitive secret exposed to frontend via client prefix: ${key}`);
      }
    }
  }

  if (errors.length > 0) {
    const errorMsg = [
      '=================================================================',
      'CRITICAL APPLICATION SECURITY ERROR - STARTUP VALIDATION HALTED',
      '=================================================================',
      ...errors,
      '=================================================================',
    ].join('\n');

    console.error(errorMsg);
    if (exitOnError) {
      process.exit(1);
    }
    throw new Error(errorMsg);
  }

  return {
    NODE_ENV: process.env.NODE_ENV || 'development',
    PORT: parseInt(process.env.PORT || '3001', 10),
    JWT_SECRET: process.env.JWT_SECRET,
    SESSION_SECRET: process.env.SESSION_SECRET,
    BACKUP_ENCRYPTION_KEY: process.env.BACKUP_ENCRYPTION_KEY,
    NOMINATIM_USER_AGENT: process.env.NOMINATIM_USER_AGENT || 'GoodsTransportLogisticsApp/2.0',
    INDIA_POST_API_BASE: process.env.INDIA_POST_API_BASE || 'https://api.postalpincode.in',
    OSRM_ROUTING_API_BASE: process.env.OSRM_ROUTING_API_BASE || 'https://router.project-osrm.org',
    BOT_PROTECTION_SECRET: process.env.BOT_PROTECTION_SECRET || 'dev_secret',
    ENABLE_BOT_VERIFICATION: process.env.ENABLE_BOT_VERIFICATION === 'true',
    DATABASE_PATH: path.resolve(rootDir, process.env.DATABASE_PATH || 'server/db/goods_logistics.db'),
    PAYMENT_DATABASE_PATH: path.resolve(rootDir, process.env.PAYMENT_DATABASE_PATH || 'server/db/payments_core.db'),
    PAYMENT_DATABASE_URL: process.env.PAYMENT_DATABASE_URL || '',
    MERCHANT_KEY_HMAC_PEPPER: process.env.MERCHANT_KEY_HMAC_PEPPER || process.env.PAYMENT_BLIND_INDEX_PEPPER || 'default_merchant_api_key_pepper_32chars_min',
    HOSTED_VAULT_SECRET: process.env.HOSTED_VAULT_SECRET || process.env.PAYMENT_BLIND_INDEX_PEPPER || 'hosted_vault_fingerprint_pepper_32chars_minimum',
    OUTBOX_SIGNING_SECRET: process.env.OUTBOX_SIGNING_SECRET || 'whsec_outbox_platform_default_secret_min_32chars',
    THREE_DS_CALLBACK_SECRET: process.env.THREE_DS_CALLBACK_SECRET || 'threeds_acs_callback_signing_secret_32chars_min',
    BACKUP_STORAGE_DIR: path.resolve(rootDir, process.env.BACKUP_STORAGE_DIR || 'server/backups'),
    PAYMENT_MASTER_KEK: process.env.PAYMENT_MASTER_KEK || '0123456789abcdef0123456789abcdef',
    PAYMENT_BLIND_INDEX_PEPPER: process.env.PAYMENT_BLIND_INDEX_PEPPER || 'default_secure_blind_index_pepper_key_32_chars',
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || 'whsec_default_secret_for_testing_32chars',
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET || 'rzp_sec_default_secret_for_testing',
    GOOGLE_PROJECT_ID: process.env.GOOGLE_PROJECT_ID || 'gen-lang-client-0796063167',
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || 'dummy-google-client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
    GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001',
    GOOGLE_AUTH_URI: process.env.GOOGLE_AUTH_URI || 'https://accounts.google.com/o/oauth2/auth',
    GOOGLE_TOKEN_URI: process.env.GOOGLE_TOKEN_URI || 'https://oauth2.googleapis.com/token',
    FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:5173',
    CORS_ALLOWED_ORIGINS: (process.env.CORS_ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    SESSION_LIFETIME_DAYS: Math.max(1, parseInt(process.env.SESSION_LIFETIME_DAYS || '7', 10)),
    COOKIE_SAMESITE: process.env.COOKIE_SAMESITE || 'lax',
    COOKIE_SECURE: process.env.COOKIE_SECURE === 'true',
    GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
    UPI_MERCHANT_VPA: process.env.UPI_MERCHANT_VPA || 'goodstransport@icici',
    UPI_MERCHANT_NAME: process.env.UPI_MERCHANT_NAME || 'Goods Transport Logistics',
    UPI_MERCHANT_CODE: process.env.UPI_MERCHANT_CODE || '4214',
    UPI_WEBHOOK_SECRET: process.env.UPI_WEBHOOK_SECRET || 'whsec_upi_webhook_secret_key_minimum_32_characters_long',
    UPI_KMS_KEY_PATH: path.resolve(rootDir, process.env.UPI_KMS_KEY_PATH || 'server/config/upi_gateway_kms.json'),
    SMS_OTP_PROVIDER: String(process.env.SMS_OTP_PROVIDER || 'twilio').trim().toLowerCase(),
    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID || '',
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN || '',
    TWILIO_FROM_NUMBER: process.env.TWILIO_FROM_NUMBER || '',
    MSG91_AUTH_KEY: process.env.MSG91_AUTH_KEY || '',
    MSG91_TEMPLATE_ID: process.env.MSG91_TEMPLATE_ID || '',
    UPI_VERIFICATION_PROVIDER: String(process.env.UPI_VERIFICATION_PROVIDER || 'cashfree').trim().toLowerCase(),
    UPI_VERIFICATION_MODE: String(process.env.UPI_VERIFICATION_MODE || 'REVERSE_PENNY_DROP').trim().toUpperCase(),
    CASHFREE_ENV: String(process.env.CASHFREE_ENV || 'sandbox').trim().toLowerCase(),
    CASHFREE_API_VERSION: String(process.env.CASHFREE_API_VERSION || '2024-12-01').trim(),
    CASHFREE_CLIENT_ID: String(process.env.CASHFREE_CLIENT_ID || '').trim(),
    CASHFREE_CLIENT_SECRET: String(process.env.CASHFREE_CLIENT_SECRET || '').trim(),
    CASHFREE_PUBLIC_KEY: String(process.env.CASHFREE_PUBLIC_KEY || '').trim(),
    CASHFREE_PUBLIC_KEY_PATH: String(process.env.CASHFREE_PUBLIC_KEY_PATH || '').trim(),
    PAYMENT_MODE: String(process.env.PAYMENT_MODE || 'DEMO').trim().toUpperCase() === 'LIVE' ? 'LIVE' : 'DEMO',
    PLATFORM_COMMISSION_BPS: (() => {
      const raw = process.env.PLATFORM_COMMISSION_BPS;
      if (raw === undefined || raw === null || String(raw).trim() === '') return 1000;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10000) return 1000;
      return parsed;
    })(),
    CASHFREE_PG_ENV: String(process.env.CASHFREE_PG_ENV || process.env.CASHFREE_ENV || 'sandbox').trim().toLowerCase(),
    CASHFREE_PG_API_VERSION: String(process.env.CASHFREE_PG_API_VERSION || '2023-08-01').trim(),
    CASHFREE_APP_ID: String(process.env.CASHFREE_APP_ID || process.env.CASHFREE_CLIENT_ID || '').trim(),
    CASHFREE_SECRET_KEY: String(process.env.CASHFREE_SECRET_KEY || process.env.CASHFREE_CLIENT_SECRET || '').trim(),
    CASHFREE_WEBHOOK_SECRET: String(
      process.env.CASHFREE_WEBHOOK_SECRET || process.env.CASHFREE_SECRET_KEY || process.env.CASHFREE_CLIENT_SECRET || ''
    ).trim(),
    CASHFREE_EASY_SPLIT_ENABLED: process.env.CASHFREE_EASY_SPLIT_ENABLED === 'true',
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID || '',
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET || '',
    RAZORPAYX_ACCOUNT_NUMBER: process.env.RAZORPAYX_ACCOUNT_NUMBER || '',
  };
}

export const env = validateEnvironment(process.env.NODE_ENV !== 'test');
