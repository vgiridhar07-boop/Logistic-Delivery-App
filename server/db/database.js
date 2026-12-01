import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { runVersionedMigrations } from './migrationRunner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class AppDatabase {
  constructor(dbPath = env.DATABASE_PATH, isAdmin = false) {
    this.dbPath = dbPath;
    this.isAdmin = isAdmin;

    // Ensure directory exists
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.initPragmas();

    if (this.isAdmin) {
      this.runMigrations();
    }
  }

  initPragmas() {
    this.db.exec(`
      PRAGMA busy_timeout = 10000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -64000;
    `);
  }

  runMigrations() {
    // 1. First ensure existing tables have new columns before index creation
    try {
      const userColumns = this.db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
      if (userColumns.length > 0) {
        if (!userColumns.includes('google_id')) {
          this.db.exec('ALTER TABLE users ADD COLUMN google_id TEXT');
        }
        if (!userColumns.includes('auth_provider')) {
          this.db.exec("ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'local'");
        }
        if (!userColumns.includes('email_verified')) {
          this.db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0');
        }
        if (!userColumns.includes('avatar_url')) {
          this.db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT');
        }
        if (!userColumns.includes('upi_id')) {
          this.db.exec("ALTER TABLE users ADD COLUMN upi_id TEXT DEFAULT ''");
        }
        if (!userColumns.includes('phonepe_number')) {
          this.db.exec("ALTER TABLE users ADD COLUMN phonepe_number TEXT DEFAULT ''");
        }
        if (!userColumns.includes('phone_number')) {
          this.db.exec('ALTER TABLE users ADD COLUMN phone_number TEXT');
        }
        if (!userColumns.includes('phone_verified_at')) {
          this.db.exec('ALTER TABLE users ADD COLUMN phone_verified_at DATETIME');
        }
        if (!userColumns.includes('upi_registered_name')) {
          this.db.exec('ALTER TABLE users ADD COLUMN upi_registered_name TEXT');
        }
        if (!userColumns.includes('vpa_verification_status')) {
          this.db.exec("ALTER TABLE users ADD COLUMN vpa_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'");
        }
        if (!userColumns.includes('vpa_verified_at')) {
          this.db.exec('ALTER TABLE users ADD COLUMN vpa_verified_at DATETIME');
        }
        if (!userColumns.includes('upi_verification_status')) {
          this.db.exec("ALTER TABLE users ADD COLUMN upi_verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED'");
        }
        // Backfill legacy already-verified accounts so they retain Stage 1 VPA verified state
        this.db.exec(
          "UPDATE users SET vpa_verification_status = 'VERIFIED', vpa_verified_at = COALESCE(vpa_verified_at, upi_verified_at) WHERE upi_verification_status = 'VERIFIED' AND vpa_verification_status != 'VERIFIED'"
        );
        if (!userColumns.includes('upi_verification_method')) {
          this.db.exec('ALTER TABLE users ADD COLUMN upi_verification_method TEXT');
        }
        if (!userColumns.includes('upi_verification_ref_id')) {
          this.db.exec('ALTER TABLE users ADD COLUMN upi_verification_ref_id TEXT');
        }
        if (!userColumns.includes('upi_verified_at')) {
          this.db.exec('ALTER TABLE users ADD COLUMN upi_verified_at DATETIME');
        }
        if (!userColumns.includes('upi_failure_reason')) {
          this.db.exec('ALTER TABLE users ADD COLUMN upi_failure_reason TEXT');
        }
      }

      const orderColumns = this.db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
      if (orderColumns.length > 0) {
        if (!orderColumns.includes('job_status')) {
          this.db.exec("ALTER TABLE orders ADD COLUMN job_status TEXT DEFAULT 'DISPATCHED_PENDING_ACCEPTANCE'");
        }
        if (!orderColumns.includes('assigned_driver_name')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN assigned_driver_name TEXT');
        }
        if (!orderColumns.includes('assigned_driver_phonepe')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN assigned_driver_phonepe TEXT');
        }
        if (!orderColumns.includes('assigned_driver_upi_id')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN assigned_driver_upi_id TEXT');
        }
        if (!orderColumns.includes('payment_status')) {
          this.db.exec("ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT 'LOCKED'");
        }
        if (!orderColumns.includes('completed_at')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN completed_at DATETIME');
        }
        if (!orderColumns.includes('paid_at')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN paid_at DATETIME');
        }
        if (!orderColumns.includes('arrival_distance_meters')) {
          this.db.exec('ALTER TABLE orders ADD COLUMN arrival_distance_meters REAL');
        }
      }

      const upiColumns = this.db.prepare('PRAGMA table_info(upi_transactions)').all().map((c) => c.name);
      if (upiColumns.length > 0) {
        if (!upiColumns.includes('payee_vpa')) {
          this.db.exec('ALTER TABLE upi_transactions ADD COLUMN payee_vpa TEXT');
        }
        if (!upiColumns.includes('payee_name')) {
          this.db.exec('ALTER TABLE upi_transactions ADD COLUMN payee_name TEXT');
        }
      }
    } catch (err) {
      console.error('Migration pre-check error:', err.message);
    }

    // 2. Execute schema.sql to create tables and indices
    const schemaPath = path.join(__dirname, 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      const sql = fs.readFileSync(schemaPath, 'utf8');
      this.db.exec(sql);
    }

    // 3. Apply versioned, reversible marketplace migrations
    runVersionedMigrations(this.db);
  }

  /**
   * Safe parameterized query executor (SELECT)
   */
  query(sql, params = []) {
    if (typeof sql !== 'string' || !sql.trim().toUpperCase().startsWith('SELECT')) {
      throw new Error('Security Violation: query() may only execute SELECT queries');
    }
    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  /**
   * Safe parameterized single-row query (SELECT)
   */
  queryOne(sql, params = []) {
    if (typeof sql !== 'string' || !sql.trim().toUpperCase().startsWith('SELECT')) {
      throw new Error('Security Violation: queryOne() may only execute SELECT queries');
    }
    const stmt = this.db.prepare(sql);
    return stmt.get(...params);
  }

  /**
   * Safe parameterized mutation (INSERT, UPDATE, DELETE)
   */
  execute(sql, params = []) {
    const upper = sql.trim().toUpperCase();
    if (upper.startsWith('SELECT')) {
      throw new Error('Security Violation: execute() is for mutations only; use query() for SELECT');
    }
    const stmt = this.db.prepare(sql);
    return stmt.run(...params);
  }

  /**
   * Transaction execution helper
   */
  transaction(fn) {
    this.db.exec('BEGIN TRANSACTION');
    try {
      const result = fn(this);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Check SQLite integrity
   */
  checkIntegrity() {
    const result = this.db.prepare('PRAGMA integrity_check').get();
    return result.integrity_check === 'ok';
  }

  close() {
    this.db.close();
  }
}

// 1. Restricted Administrator Instance (used for migrations, disaster recovery, backups)
export const adminDb = new AppDatabase(env.DATABASE_PATH, true);

// 2. Least-Privilege Runtime Application Instance (for regular app queries)
export const appDb = new AppDatabase(env.DATABASE_PATH, false);
