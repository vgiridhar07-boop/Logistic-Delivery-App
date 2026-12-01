import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'goodstransport-test-'));
const appDbPath = path.join(tmpDir, 'goods_logistics.test.db');
const payDbPath = path.join(tmpDir, 'payments_core.test.db');
const upiKmsPath = path.join(tmpDir, 'upi_gateway_kms.test.json');

const testFiles = fs
  .readdirSync(path.resolve('tests'))
  .filter((f) => f.endsWith('.test.js'))
  .sort()
  .map((f) => path.join('tests', f));

const args = ['--test', '--test-concurrency=1', ...testFiles];

let exitCode = 1;
try {
  const result = spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_PATH: appDbPath,
      PAYMENT_DATABASE_PATH: payDbPath,
      UPI_KMS_KEY_PATH: upiKmsPath,
    },
  });
  exitCode = result.status ?? 1;
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Ignore transient Windows file lock on cleanup
  }
}

process.exit(exitCode);
