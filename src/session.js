import { randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'sid';
export const SESSION_MAX_AGE_SECONDS = 28800; // 8h

const DEFAULT_TTL_MS = SESSION_MAX_AGE_SECONDS * 1000;

/** sid -> { username, expiresAt } */
const sessions = new Map();

/**
 * Create a session and return its opaque id.
 * `ttlMs` is overridable so tests can produce an expired session deterministically.
 */
export function createSession(username, { ttlMs = DEFAULT_TTL_MS } = {}) {
  const sid = randomBytes(32).toString('hex');
  sessions.set(sid, { username, expiresAt: Date.now() + ttlMs });
  return sid;
}

/** Returns the live session, or null when missing/expired. */
export function getSession(sid) {
  if (typeof sid !== 'string' || sid.length === 0) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(sid);
    return null;
  }
  return session;
}

export function destroySession(sid) {
  if (typeof sid === 'string' && sid.length > 0) sessions.delete(sid);
}

/** Test hook: drop every session so cases never depend on execution order. */
export function clearAllSessions() {
  sessions.clear();
}

export function parseCookies(header) {
  const jar = Object.create(null);
  if (typeof header !== 'string' || header.length === 0) return jar;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name.length === 0) continue;
    if (name in jar) continue;
    try {
      jar[name] = decodeURIComponent(value);
    } catch {
      jar[name] = value;
    }
  }
  return jar;
}

/**
 * Serialize the session cookie.
 * Deliberately NO `Secure` attribute: the app is served over plain HTTP locally
 * and in CI, and a Secure cookie is silently dropped there, which would break
 * session persistence on reload (design R6).
 */
export function serializeSessionCookie(sid) {
  return `${SESSION_COOKIE}=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
}

export function serializeClearedSessionCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export function sessionIdFromRequest(req) {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE] || null;
}

export function currentSession(req) {
  return getSession(sessionIdFromRequest(req));
}
