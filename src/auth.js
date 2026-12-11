import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { KEY_LEN, hashPassword, verifyPassword } from './password.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_PATH = path.join(ROOT, 'fixtures', 'user.json');

// A salt used only when the requested user does not exist, so that the
// unknown-user path costs the same as the wrong-password path (AC-2.4).
const DECOY_SALT = 'decoy0000000000000000000000000000';

function normalizeAccount(raw, source) {
  if (!raw || typeof raw.username !== 'string' || typeof raw.hash !== 'string' || typeof raw.salt !== 'string') {
    throw new Error(`invalid credential fixture: ${source}`);
  }
  return { username: raw.username, salt: raw.salt, hash: raw.hash, keylen: Number(raw.keylen) || KEY_LEN };
}

/**
 * Resolve the single dev account.
 * Priority: APP_TEST_USER + APP_TEST_PASSWORD (hashed in memory, never written to disk)
 *           -> fixtures/user.json (hash only).
 */
const accounts = (() => {
  const envUser = process.env.APP_TEST_USER;
  const envPassword = process.env.APP_TEST_PASSWORD;
  if (envUser && envPassword) {
    return [normalizeAccount({ ...hashPassword(envPassword), username: envUser }, 'environment')];
  }
  const parsed = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((entry) => normalizeAccount(entry, FIXTURE_PATH));
})();

/** Account names available for login (dev fixture / environment). */
export function listAccountNames() {
  return accounts.map((account) => account.username);
}

/** Constant-shape verification: an unknown user still performs one scrypt derivation. */
export function verifyCredentials(username, password) {
  const candidate = typeof username === 'string' ? username : '';
  const secret = typeof password === 'string' ? password : '';
  const match = accounts.find((account) => account.username === candidate);
  if (!match) {
    verifyPassword(secret, { salt: DECOY_SALT, hash: '00'.repeat(KEY_LEN) });
    return false;
  }
  if (secret.length === 0) return false;
  return verifyPassword(secret, match);
}
