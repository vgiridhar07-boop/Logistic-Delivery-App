import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PLATFORM_WEBHOOK_SECRET,
  PLATFORM_MERCHANT_ID,
  PaymentDatabase,
  getPaymentDb,
} from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SANDBOX_API_KEY_PREFIX = 'gk_test_platform';
export const SANDBOX_API_KEY_FULL = 'gk_test_platform_0123456789abcdef0123456789abcdef';

export function hashApiKey(rawKey: string, pepper?: string): string {
  const secretPepper =
    pepper ||
    process.env.MERCHANT_KEY_HMAC_PEPPER ||
    process.env.PAYMENT_BLIND_INDEX_PEPPER ||
    'default_merchant_api_key_pepper_32chars_min';
  return crypto.createHmac('sha256', secretPepper).update(rawKey.trim()).digest('hex');
}

export function runPaymentMigrations(db: PaymentDatabase = getPaymentDb()): void {
  // Resolve migrations directory cleanly from both TS source and compiled payments_dist
  const candidates = [
    path.resolve(__dirname, '../migrations/001_initial_payment_core.sqlite.sql'),
    path.resolve(__dirname, '../../payments/migrations/001_initial_payment_core.sqlite.sql'),
  ];
  const migrationFile = candidates.find((p) => fs.existsSync(p));
  if (!migrationFile) {
    throw new Error(`Payment SQLite migration file not found in candidates: ${candidates.join(', ')}`);
  }

  const sql = fs.readFileSync(migrationFile, 'utf8');
  db.execRaw(sql);

  seedDefaultPlatformMerchant(db);
}

export function seedDefaultPlatformMerchant(db: PaymentDatabase = getPaymentDb()): void {
  db.withTransaction((tx) => {
    const existing = tx.queryOne<{ id: string }>('SELECT id FROM merchants WHERE id = ?', [
      PLATFORM_MERCHANT_ID,
    ]);

    if (!existing) {
      tx.execute(
        `INSERT INTO merchants (
          id, name, operating_mode, status, webhook_url, webhook_secret_enc, default_currency
        ) VALUES (?, ?, 'gateway_only', 'active', ?, ?, 'INR')`,
        [
          PLATFORM_MERCHANT_ID,
          'GoodsTransport Core Platform',
          process.env.PLATFORM_WEBHOOK_URL || 'http://127.0.0.1:3001/api/v1/webhooks/loopback-sink',
          process.env.OUTBOX_SIGNING_SECRET || DEFAULT_PLATFORM_WEBHOOK_SECRET,
        ]
      );
    }

    const keyHash = hashApiKey(SANDBOX_API_KEY_FULL);
    const existingKey = tx.queryOne<{ id: string }>('SELECT id FROM api_keys WHERE key_hash = ?', [keyHash]);

    if (!existingKey) {
      const scopes = JSON.stringify([
        'payments:read',
        'payments:write',
        'refunds:write',
        'ledger:read',
        'reconciliation:write',
        'outbox:manage',
      ]);
      tx.execute(
        `INSERT INTO api_keys (id, merchant_id, key_prefix, key_hash, scopes, environment)
         VALUES (?, ?, ?, ?, ?, 'sandbox')`,
        ['00000000-0000-4000-8000-000000000101', PLATFORM_MERCHANT_ID, SANDBOX_API_KEY_PREFIX, keyHash, scopes]
      );
    }
  });
}
