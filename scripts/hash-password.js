#!/usr/bin/env node
/**
 * Regenerate fixtures/user.json for the dev account.
 *
 * Usage: node scripts/hash-password.js <password> [username]
 *
 * Only the scrypt salt + hash are written; the clear-text password never lands
 * in the repository (AC-2.5 / QR-6).
 */
import { hashPassword } from '../src/password.js';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , password, username = 'demo'] = process.argv;

if (!password) {
  console.error('usage: node scripts/hash-password.js <password> [username]');
  process.exit(1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(ROOT, 'fixtures', 'user.json');

const account = { username, ...hashPassword(password) };
writeFileSync(target, `${JSON.stringify(account, null, 2)}\n`, 'utf8');
console.log(`wrote ${path.relative(ROOT, target)} for user "${username}"`);
