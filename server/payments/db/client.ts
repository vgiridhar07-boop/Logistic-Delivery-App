import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface PaymentQueryExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: readonly SQLInputValue[]): T[];
  queryOne<T = Record<string, unknown>>(sql: string, params?: readonly SQLInputValue[]): T | undefined;
  execute(sql: string, params?: readonly SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  execRaw(sql: string): void;
}

export const PLATFORM_MERCHANT_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_PLATFORM_WEBHOOK_SECRET = 'whsec_outbox_platform_default_secret_min_32chars';

export class PaymentDatabase implements PaymentQueryExecutor {
  public readonly dbPath: string;
  private readonly db: DatabaseSync;
  private txDepth = 0;
  private mutexQueue: Promise<unknown> = Promise.resolve();

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      process.env.PAYMENT_DATABASE_PATH ||
      path.resolve(__dirname, '../../db/payments_core.db');
    this.dbPath = resolvedPath;

    if (resolvedPath !== ':memory:') {
      const dir = path.dirname(resolvedPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }

    // Enable readBigInts: true so ALL INTEGER columns return exact 64-bit JS bigint values
    this.db = new DatabaseSync(resolvedPath, { readBigInts: true });
    this.db.exec(`
      PRAGMA busy_timeout = 10000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
    `);
  }

  public execRaw(sql: string): void {
    this.db.exec(sql);
  }

  public query<T = Record<string, unknown>>(sql: string, params: readonly SQLInputValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  public queryOne<T = Record<string, unknown>>(
    sql: string,
    params: readonly SQLInputValue[] = []
  ): T | undefined {
    const stmt = this.db.prepare(sql);
    return stmt.get(...params) as T | undefined;
  }

  public execute(
    sql: string,
    params: readonly SQLInputValue[] = []
  ): { changes: number | bigint; lastInsertRowid: number | bigint } {
    const stmt = this.db.prepare(sql);
    return stmt.run(...params);
  }

  /**
   * Synchronous ACID transaction using BEGIN IMMEDIATE write lock.
   * Supports nested savepoints safely when called inside an active transaction.
   */
  public withTransaction<T>(fn: (tx: PaymentQueryExecutor) => T): T {
    if (this.txDepth > 0) {
      const spName = `sp_pay_${this.txDepth}`;
      this.txDepth += 1;
      this.db.exec(`SAVEPOINT ${spName}`);
      try {
        const result = fn(this);
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.txDepth = 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(this);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback if already rolled back by SQLite constraint trigger
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  /**
   * Async mutex-serialized ACID transaction for workflows needing async steps safely.
   * Note: External HTTP calls MUST happen outside transactions per Sync/Async Boundary rule.
   */
  public withAsyncTransaction<T>(fn: (tx: PaymentQueryExecutor) => Promise<T>): Promise<T> {
    const run = this.mutexQueue.then(async () => {
      this.txDepth = 1;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this);
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore double-rollback
        }
        throw err;
      } finally {
        this.txDepth = 0;
      }
    });

    this.mutexQueue = run.catch(() => undefined);
    return run;
  }

  public close(): void {
    this.db.close();
  }
}

let defaultDbInstance: PaymentDatabase | null = null;

export function getPaymentDb(): PaymentDatabase {
  if (!defaultDbInstance) {
    defaultDbInstance = new PaymentDatabase();
  }
  return defaultDbInstance;
}

export function setDefaultPaymentDb(db: PaymentDatabase | null): void {
  defaultDbInstance = db;
}
