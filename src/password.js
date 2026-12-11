import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const KEY_LEN = 64;
const SALT_BYTES = 16;

/** Derive a scrypt hash for `password`. The clear-text value is never returned or logged. */
export function hashPassword(password, salt = randomBytes(SALT_BYTES).toString('hex')) {
  const hash = scryptSync(String(password), salt, KEY_LEN).toString('hex');
  return { salt, hash, keylen: KEY_LEN };
}

/** Constant-time comparison of a clear-text candidate against a stored salt+hash. */
export function verifyPassword(password, { salt, hash, keylen = KEY_LEN }) {
  const derived = scryptSync(String(password), salt, keylen);
  const expected = Buffer.from(hash, 'hex');
  if (derived.length === 0 || derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
