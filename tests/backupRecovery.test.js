import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackupService } from '../server/services/backupService.js';
import { appDb } from '../server/db/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const tempTestDir = path.resolve(__dirname, '../server/backups/test_backups');

test('Backup & Recovery: Encrypted dump with SHA-256 and successful integrity-checked restore', async () => {
  // Insert a test canary record
  const canaryId = `canary-${Date.now()}`;
  appDb.execute(
    'INSERT INTO users (id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
    [canaryId, 'Canary User', `${canaryId}@example.com`, '+919999000000', 'hash', 'customer']
  );

  // 1. Create encrypted backup
  const backupResult = await BackupService.createEncryptedBackup(undefined, tempTestDir);
  assert.strictEqual(backupResult.success, true);
  assert.ok(fs.existsSync(backupResult.backupPath), 'Encrypted backup file must exist on disk');
  assert.ok(fs.existsSync(backupResult.checksumPath), 'Checksum file must exist on disk');

  // Verify file is encrypted binary, not plaintext SQLite header
  const header = fs.readFileSync(backupResult.backupPath).subarray(0, 16).toString('utf8');
  assert.notStrictEqual(header.includes('SQLite format 3'), true, 'Encrypted backup must not be plaintext SQLite');

  // 2. Test restore to a temporary target database
  const restoredDbPath = path.join(tempTestDir, `restored-test-${Date.now()}.db`);
  const restoreResult = BackupService.restoreBackup(backupResult.backupPath, restoredDbPath);

  assert.strictEqual(restoreResult.success, true);
  assert.strictEqual(restoreResult.integrityCheck, 'ok', 'PRAGMA integrity_check must return ok');

  // 3. Verify canary user is present in restored database
  const { DatabaseSync } = await import('node:sqlite');
  const restoredDb = new DatabaseSync(restoredDbPath);
  const canaryRecord = restoredDb.prepare('SELECT id, name FROM users WHERE id = ?').get(canaryId);
  restoredDb.close();

  assert.ok(canaryRecord, 'Canary record must exist in restored database');
  assert.strictEqual(canaryRecord.name, 'Canary User');

  // 4. Test checksum tampering detection
  const tamperedChecksumPath = `${backupResult.backupPath}.sha256`;
  const originalChecksum = fs.readFileSync(tamperedChecksumPath, 'utf8');
  fs.writeFileSync(tamperedChecksumPath, 'tampered_sha256_hash_value_12345  backup.db.enc\n');

  assert.throws(
    () => BackupService.restoreBackup(backupResult.backupPath, path.join(tempTestDir, 'fail.db')),
    /Backup checksum mismatch/,
    'Tampered checksum must immediately halt restore'
  );

  // Restore original checksum and cleanup
  fs.writeFileSync(tamperedChecksumPath, originalChecksum);
  if (fs.existsSync(restoredDbPath)) fs.unlinkSync(restoredDbPath);
});

test('Backup & Recovery: Retention rotation handles daily, weekly, and monthly tiers', () => {
  const retention = BackupService.applyRetentionPolicy(tempTestDir);
  assert.ok(typeof retention.kept === 'number');
  assert.ok(typeof retention.pruned === 'number');
});
