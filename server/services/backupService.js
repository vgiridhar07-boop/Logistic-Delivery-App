import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from '../config/env.js';
import { appDb } from '../db/database.js';

export class BackupService {
  /**
   * Create an AES-256-GCM encrypted backup of the database with SHA-256 checksum
   */
  static async createEncryptedBackup(dbPath = env.DATABASE_PATH, storageDir = env.BACKUP_STORAGE_DIR) {
    if (!fs.existsSync(storageDir)) {
      fs.mkdirSync(storageDir, { recursive: true });
    }

    // 1. Force WAL checkpoint to ensure all uncommitted WAL pages are flushed into main db
    try {
      appDb.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (err) {
      console.warn('WAL checkpoint notice:', err.message);
    }

    if (!fs.existsSync(dbPath)) {
      throw new Error(`Database file not found at ${dbPath}`);
    }

    const rawDbBuffer = fs.readFileSync(dbPath);

    // 2. Encrypt with AES-256-GCM
    const iv = crypto.randomBytes(12); // Standard 96-bit IV for GCM
    const key = Buffer.from(env.BACKUP_ENCRYPTION_KEY, 'utf8');

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encryptedData = Buffer.concat([cipher.update(rawDbBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag(); // 16-byte authentication tag

    // Payload structure: [12-byte IV][16-byte Tag][Ciphertext]
    const backupPayload = Buffer.concat([iv, authTag, encryptedData]);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `backup-${timestamp}.db.enc`;
    const backupFilePath = path.join(storageDir, backupFileName);

    fs.writeFileSync(backupFilePath, backupPayload);

    // 3. Compute and write SHA-256 checksum file
    const checksum = crypto.createHash('sha256').update(backupPayload).digest('hex');
    const checksumFilePath = `${backupFilePath}.sha256`;
    fs.writeFileSync(checksumFilePath, `${checksum}  ${backupFileName}\n`);

    // 4. Run automated retention rotation
    const retentionSummary = this.applyRetentionPolicy(storageDir);

    return {
      success: true,
      backupFile: backupFileName,
      backupPath: backupFilePath,
      checksumPath: checksumFilePath,
      checksum,
      sizeBytes: backupPayload.length,
      retentionSummary,
    };
  }

  /**
   * Enforce retention policy: 7 daily, 4 weekly, 6 monthly backups
   */
  static applyRetentionPolicy(storageDir = env.BACKUP_STORAGE_DIR) {
    if (!fs.existsSync(storageDir)) return { kept: 0, pruned: 0 };

    const files = fs.readdirSync(storageDir)
      .filter((f) => f.endsWith('.db.enc'))
      .map((f) => {
        const fullPath = path.join(storageDir, f);
        const stats = fs.statSync(fullPath);
        return {
          name: f,
          path: fullPath,
          checksumPath: `${fullPath}.sha256`,
          mtime: stats.mtime,
        };
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime()); // newest first

    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const weekMs = 7 * dayMs;
    const monthMs = 30 * dayMs;

    const keptFiles = new Set();
    let dailyCount = 0;
    let weeklyCount = 0;
    let monthlyCount = 0;

    for (const file of files) {
      const ageMs = now - file.mtime.getTime();

      // Tier 1: Keep up to 7 daily backups (< 7 days old)
      if (ageMs <= 7 * dayMs && dailyCount < 7) {
        keptFiles.add(file.path);
        dailyCount++;
        continue;
      }

      // Tier 2: Keep up to 4 weekly backups (< 4 weeks old)
      if (ageMs <= 4 * weekMs && weeklyCount < 4) {
        keptFiles.add(file.path);
        weeklyCount++;
        continue;
      }

      // Tier 3: Keep up to 6 monthly backups (< 6 months old)
      if (ageMs <= 6 * monthMs && monthlyCount < 6) {
        keptFiles.add(file.path);
        monthlyCount++;
        continue;
      }
    }

    let prunedCount = 0;
    for (const file of files) {
      if (!keptFiles.has(file.path)) {
        try {
          fs.unlinkSync(file.path);
          if (fs.existsSync(file.checksumPath)) {
            fs.unlinkSync(file.checksumPath);
          }
          prunedCount++;
        } catch (err) {
          console.warn(`Could not prune backup ${file.name}:`, err.message);
        }
      }
    }

    return {
      kept: keptFiles.size,
      pruned: prunedCount,
      dailyCount,
      weeklyCount,
      monthlyCount,
    };
  }

  /**
   * Decrypt and restore backup, verifying SHA-256 checksum and SQLite PRAGMA integrity
   */
  static restoreBackup(backupFilePath, targetDbPath) {
    if (!fs.existsSync(backupFilePath)) {
      throw new Error(`Backup file does not exist: ${backupFilePath}`);
    }

    // 1. Verify SHA-256 checksum if .sha256 file exists
    const checksumFilePath = `${backupFilePath}.sha256`;
    if (fs.existsSync(checksumFilePath)) {
      const expectedChecksum = fs.readFileSync(checksumFilePath, 'utf8').trim().split(/\s+/)[0];
      const backupBuffer = fs.readFileSync(backupFilePath);
      const actualChecksum = crypto.createHash('sha256').update(backupBuffer).digest('hex');

      if (actualChecksum !== expectedChecksum) {
        throw new Error(`Security Violation: Backup checksum mismatch! Expected ${expectedChecksum}, got ${actualChecksum}`);
      }
    }

    const payload = fs.readFileSync(backupFilePath);
    if (payload.length < 28) {
      throw new Error('Corrupt backup file: payload is too small to contain IV and Auth Tag');
    }

    // 2. Extract IV (12 bytes), Auth Tag (16 bytes), and Ciphertext
    const iv = payload.subarray(0, 12);
    const authTag = payload.subarray(12, 28);
    const ciphertext = payload.subarray(28);

    const key = Buffer.from(env.BACKUP_ENCRYPTION_KEY, 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    let decryptedDbBuffer;
    try {
      decryptedDbBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (err) {
      throw new Error(`Decryption failed: Integrity check error or invalid encryption key (${err.message})`);
    }

    // 3. Write decrypted database to target path
    const targetDir = path.dirname(targetDbPath);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    fs.writeFileSync(targetDbPath, decryptedDbBuffer);

    // 4. Verify SQLite database integrity
    const testDb = new DatabaseSync(targetDbPath);
    const integrityResult = testDb.prepare('PRAGMA integrity_check').get();
    testDb.close();

    if (integrityResult.integrity_check !== 'ok') {
      throw new Error(`SQLite database integrity check failed: ${integrityResult.integrity_check}`);
    }

    return {
      success: true,
      targetDbPath,
      sizeBytes: decryptedDbBuffer.length,
      integrityCheck: 'ok',
    };
  }
}
