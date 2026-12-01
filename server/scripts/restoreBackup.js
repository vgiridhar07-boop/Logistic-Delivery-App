import path from 'node:path';
import { BackupService } from '../services/backupService.js';
import { env } from '../config/env.js';

async function main() {
  const backupFile = process.argv[2];
  const targetDb = process.argv[3] || env.DATABASE_PATH;

  if (!backupFile) {
    console.error('Usage: node server/scripts/restoreBackup.js <path-to-backup.db.enc> [target-db-path]');
    process.exit(1);
  }

  console.log(`--- Initiating AES-256 Decryption and Restore from ${backupFile} ---`);
  try {
    const result = BackupService.restoreBackup(path.resolve(backupFile), path.resolve(targetDb));
    console.log('Restore Succeeded:');
    console.log(`- Target Database:   ${result.targetDbPath}`);
    console.log(`- Decrypted Size:    ${result.sizeBytes} bytes`);
    console.log(`- PRAGMA Integrity:  ${result.integrityCheck}`);
  } catch (err) {
    console.error('Restore Failed:', err.message);
    process.exit(1);
  }
}

main();
