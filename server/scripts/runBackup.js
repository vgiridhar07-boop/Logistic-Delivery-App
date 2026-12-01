import { BackupService } from '../services/backupService.js';

async function main() {
  console.log('--- Initiating Automated Encrypted SQLite Database Dump ---');
  try {
    const result = await BackupService.createEncryptedBackup();
    console.log('Backup Succeeded:');
    console.log(`- Encrypted Archive: ${result.backupPath}`);
    console.log(`- SHA-256 Checksum:  ${result.checksum}`);
    console.log(`- Archive Size:      ${result.sizeBytes} bytes`);
    console.log(`- Retention Status:  Kept ${result.retentionSummary.kept}, Pruned ${result.retentionSummary.pruned}`);
  } catch (err) {
    console.error('Backup Failed:', err.message);
    process.exit(1);
  }
}

main();
