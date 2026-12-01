import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEnvironment } from '../server/config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

test('Secret Isolation: .env.example exists and contains no live secrets', () => {
  const examplePath = path.join(rootDir, '.env.example');
  assert.ok(fs.existsSync(examplePath), '.env.example template file must exist');

  const content = fs.readFileSync(examplePath, 'utf8');
  assert.match(content, /JWT_SECRET=/);
  assert.match(content, /BACKUP_ENCRYPTION_KEY=/);
  assert.doesNotMatch(content, /BEGIN RSA PRIVATE KEY/);
});

test('Secret Isolation: .gitignore ignores .env, .db, and encrypted backups', () => {
  const gitignorePath = path.join(rootDir, '.gitignore');
  assert.ok(fs.existsSync(gitignorePath), '.gitignore file must exist');

  const content = fs.readFileSync(gitignorePath, 'utf8');
  assert.ok(content.includes('.env'), '.gitignore must ignore .env');
  assert.ok(content.includes('*.db'), '.gitignore must ignore *.db databases');
  assert.ok(content.includes('*.enc'), '.gitignore must ignore *.enc encrypted backup archives');
});

test('Secret Isolation: Environment validator halts on missing/short secrets', () => {
  const originalEnv = { ...process.env };
  try {
    delete process.env.JWT_SECRET;
    assert.throws(
      () => validateEnvironment(false),
      /Missing required environment variable: JWT_SECRET/
    );

    process.env.JWT_SECRET = 'short_key';
    assert.throws(
      () => validateEnvironment(false),
      /Environment variable JWT_SECRET is too short/
    );

    process.env.JWT_SECRET = 'valid_length_key_that_is_at_least_32_characters_long';
    process.env.SESSION_SECRET = 'valid_session_signing_secret_min_32_chars';
    process.env.BACKUP_ENCRYPTION_KEY = 'invalid_not_32_bytes';
    assert.throws(
      () => validateEnvironment(false),
      /must be exactly 32 bytes for AES-256/
    );
  } finally {
    process.env = originalEnv;
  }
});

test('Secret Isolation: Frontend source files contain zero sensitive environment prefixes', () => {
  const srcDir = path.join(rootDir, 'src');
  function scanDir(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.isFile() && /\.(js|jsx|ts|tsx)$/.test(entry.name)) {
        const text = fs.readFileSync(fullPath, 'utf8');
        assert.doesNotMatch(
          text,
          /VITE_.*(SECRET|PASSWORD|PRIVATE|TOKEN|DATABASE)/i,
          `Found client-exposed sensitive secret in ${fullPath}`
        );
      }
    }
  }
  scanDir(srcDir);
});

test('Secret Isolation: Compiled production client bundles contain zero sensitive secrets', () => {
  const distDir = path.join(rootDir, 'dist');
  assert.ok(fs.existsSync(distDir), 'dist directory must exist');

  function scanDist(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDist(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        const text = fs.readFileSync(fullPath, 'utf8');
        // Ensure real secrets from .env are never present in the client bundle
        assert.doesNotMatch(text, /super_secure_production_jwt_secret/);
        assert.doesNotMatch(text, /super_secure_production_session_signing_secret/);
        assert.doesNotMatch(text, /0123456789abcdef0123456789abcdef/);
      }
    }
  }
  scanDist(distDir);
});

