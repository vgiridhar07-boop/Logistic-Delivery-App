import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function ensureColumn(db, tableName, columnName, definitionSql) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name);
  if (cols.length > 0 && !cols.includes(columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql}`);
    return true;
  }
  return false;
}

/**
 * Applies versioned, reversible SQLite migrations for goods_logistics.db without dropping data.
 */
export function runVersionedMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => String(r.version))
  );

  // Migration 001: Marketplace Payments, Commission Paise Ledger & Easy Split Readiness
  if (!applied.has('001')) {
    const upPath = path.join(MIGRATIONS_DIR, '001_marketplace_payments_and_ledger.up.sql');
    const upSql = fs.readFileSync(upPath, 'utf8');

    db.exec('BEGIN TRANSACTION');
    try {
      // 1. Safe additive columns on users (Easy Split vendor & KYC readiness)
      ensureColumn(db, 'users', 'vendor_id', 'TEXT');
      ensureColumn(db, 'users', 'kyc_status', "TEXT NOT NULL DEFAULT 'NOT_SUBMITTED'");
      ensureColumn(db, 'users', 'split_eligible', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'users', 'payout_bank_status', "TEXT NOT NULL DEFAULT 'UNVERIFIED'");

      // 2. Safe additive columns on orders (Integer-paise pricing & marketplace statuses)
      ensureColumn(db, 'orders', 'gross_amount_paise', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'orders', 'commission_paise', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'orders', 'driver_share_paise', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn(db, 'orders', 'marketplace_payment_status', "TEXT NOT NULL DEFAULT 'UNPAID'");
      ensureColumn(db, 'orders', 'settlement_status', "TEXT NOT NULL DEFAULT 'PENDING'");
      ensureColumn(db, 'orders', 'is_demo', 'INTEGER NOT NULL DEFAULT 0');

      // Backfill existing orders cleanly without mutating user-visible rupees
      db.exec(`
        UPDATE orders
        SET gross_amount_paise = ROUND(COALESCE(total_price, 0) * 100)
        WHERE gross_amount_paise = 0 AND COALESCE(total_price, 0) > 0;

        UPDATE orders
        SET marketplace_payment_status = CASE
          WHEN UPPER(COALESCE(payment_status, '')) = 'PAID' THEN 'PAID'
          WHEN UPPER(COALESCE(payment_status, '')) = 'PAYMENT_PENDING' THEN 'UNPAID'
          WHEN UPPER(COALESCE(payment_status, '')) = 'INITIATED' THEN 'INITIATED'
          WHEN UPPER(COALESCE(payment_status, '')) = 'FAILED' THEN 'FAILED'
          WHEN UPPER(COALESCE(payment_status, '')) = 'REFUND_PENDING' THEN 'REFUND_PENDING'
          WHEN UPPER(COALESCE(payment_status, '')) = 'REFUNDED' THEN 'REFUNDED'
          ELSE 'UNPAID'
        END;
      `);

      // 3. Safe Demo/Live isolation flags on wallet & legacy payment tables
      ensureColumn(db, 'wallets', 'is_demo', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'wallets', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
      ensureColumn(db, 'wallet_transactions', 'is_demo', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'wallet_transactions', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
      ensureColumn(db, 'encrypted_payment_records', 'is_demo', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'encrypted_payment_records', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");
      ensureColumn(db, 'upi_transactions', 'is_demo', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'upi_transactions', 'environment', "TEXT NOT NULL DEFAULT 'DEMO'");

      // 4. Execute Migration 001 DDL (tables & indexes)
      db.exec(upSql);

      // 5. Add unique partial index on vendor_id for drivers
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_vendor_id_unique
        ON users(vendor_id)
        WHERE vendor_id IS NOT NULL AND TRIM(vendor_id) != '';
      `);

      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
        '001',
        'marketplace_payments_and_ledger'
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

export function rollbackMigration(db, version = '001') {
  const downPath = path.join(MIGRATIONS_DIR, `${version}_marketplace_payments_and_ledger.down.sql`);
  if (!fs.existsSync(downPath)) {
    throw new Error(`Rollback script not found for migration version ${version}`);
  }
  const downSql = fs.readFileSync(downPath, 'utf8');
  db.exec('BEGIN TRANSACTION');
  try {
    db.exec(downSql);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
