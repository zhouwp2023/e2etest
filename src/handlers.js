import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyCredentials } from './auth.js';
import {
  createSession,
  currentSession,
  destroySession,
  serializeClearedSessionCookie,
  serializeSessionCookie,
  sessionIdFromRequest,
} from './session.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ITEMS_FIXTURE = path.join(ROOT, 'fixtures', 'items.json');
const MAX_BODY_BYTES = 8 * 1024;

export const ERROR_UNAUTHENTICATED = 'unauthenticated';
export const ERROR_INVALID_CREDENTIALS = 'invalid_credentials';
export const ERROR_BAD_REQUEST = 'bad_request';
export const ERROR_LOAD_FAILED = 'load_failed';

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function handleLogin(req, res) {
  let payload;
  try {
    const raw = await readBody(req);
    payload = raw.length === 0 ? null : JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: ERROR_BAD_REQUEST });
    return;
  }
  if (!payload || typeof payload.username !== 'string' || typeof payload.password !== 'string') {
    sendJson(res, 400, { error: ERROR_BAD_REQUEST });
    return;
  }

  if (!verifyCredentials(payload.username, payload.password)) {
    // Same status and same message for unknown user and wrong password (AC-2.4).
    sendJson(res, 401, { error: ERROR_INVALID_CREDENTIALS });
    return;
  }

  const sid = createSession(payload.username);
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': serializeSessionCookie(sid) });
}

export function handleLogout(req, res) {
  destroySession(sessionIdFromRequest(req));
  res.writeHead(204, {
    'Set-Cookie': serializeClearedSessionCookie(),
    'Cache-Control': 'no-store',
  });
  res.end();
}

/** `[]` on success, never `null` (AC-2.1); 401 is decided by the router before this runs. */
function loadItems() {
  const parsed = JSON.parse(readFileSync(ITEMS_FIXTURE, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('items fixture must be an array');
  return parsed;
}

export function handleItems(req, res, url) {
  if (!currentSession(req)) {
    sendJson(res, 401, { error: ERROR_UNAUTHENTICATED });
    return;
  }

  // Fault injection for proving "error state != empty state" (QR-1). Never in production.
  if (process.env.NODE_ENV !== 'production' && url.searchParams.get('simulate') === 'error') {
    sendJson(res, 500, { error: ERROR_LOAD_FAILED });
    return;
  }

  try {
    sendJson(res, 200, { items: loadItems() });
  } catch {
    sendJson(res, 500, { error: ERROR_LOAD_FAILED });
  }
}
