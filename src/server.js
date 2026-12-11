import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { handleItems, handleLogin, handleLogout } from './handlers.js';
import { currentSession } from './session.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

const DEFAULT_PORT = 3000;
const DEFAULT_HOST = '127.0.0.1';

const STATIC_ROUTES = new Map([
  ['/assets/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
  ['/assets/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
]);

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(html);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sendNotFound(res) {
  sendText(res, 404, 'not found');
}

export function createServer() {
  return http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const method = req.method ?? 'GET';

  if (method === 'GET' && url.pathname === '/healthz') {
    sendText(res, 200, 'ok');
    return;
  }

  if (method === 'GET' && url.pathname === '/login') {
    sendHtml(res, 200, readPublic('login.html'));
    return;
  }

  if (method === 'POST' && url.pathname === '/api/auth/login') {
    await handleLogin(req, res);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/auth/logout') {
    handleLogout(req, res);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/items') {
    handleItems(req, res, url);
    return;
  }

  if (method === 'GET' && STATIC_ROUTES.has(url.pathname)) {
    const asset = STATIC_ROUTES.get(url.pathname);
    try {
      const body = readPublic(asset.file);
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      sendNotFound(res);
    }
    return;
  }

  if (method === 'GET' && url.pathname === '/') {
    // QR-7: the guard lives in the HTTP layer, so an unauthenticated client never
    // receives any protected HTML — there is no window in which the empty state
    // could flash before a client-side redirect.
    if (!currentSession(req)) {
      res.writeHead(302, { Location: '/login', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    sendHtml(res, 200, readPublic('index.html'));
    return;
  }

  sendNotFound(res);
}

const cache = new Map();

function readPublic(fileName) {
  if (!cache.has(fileName)) {
    cache.set(fileName, readFileSync(path.join(PUBLIC_DIR, fileName), 'utf8'));
  }
  return cache.get(fileName);
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMain()) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const host = process.env.HOST || DEFAULT_HOST;
  const server = createServer();
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    // eslint-disable-next-line no-console
    console.log(`Listening on http://${host}:${actualPort}`);
  });
}
