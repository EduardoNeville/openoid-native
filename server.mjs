// HTTP front door for the native handlers: Openoid calls `POST /v1/run`. Node 22
// built-ins only.
import http from 'node:http';
import { ENDPOINTS, HANDLERS } from './handler.mjs';

const STATUS = { invalid_input: 400, not_found: 404, rate_limited: 429 };
// Catalog endpoint ids map to short handler names (`compute--uuid` -> `uuid`).
const BY_ENDPOINT = new Map(ENDPOINTS.map((e) => [e.id, HANDLERS[e.handler]]));

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(json) });
  res.end(json);
}

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 1_000_000) throw Object.assign(new Error('request body too large'), { code: 'invalid_input' });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { code: 'invalid_input' });
  }
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, { ok: true, provider: 'openoid-native', endpoints: ENDPOINTS.length });
  }

  if (req.method === 'POST' && url.pathname === '/v1/run') {
    let body;
    try {
      body = await readJson(req);
    } catch (e) {
      return send(res, 400, { ok: false, error: { code: e.code ?? 'invalid_input', message: e.message } });
    }
    const endpoint = String(body?.endpoint ?? '');
    const handler = BY_ENDPOINT.get(endpoint);
    if (typeof handler !== 'function') return send(res, 404, { ok: false, error: { code: 'unknown_endpoint', message: `no endpoint named ${endpoint || '(empty)'}` } });
    try {
      return send(res, 200, { ok: true, endpoint, data: await handler(body.input ?? {}) });
    } catch (e) {
      const code = e.code ?? 'upstream_error';
      return send(res, STATUS[code] ?? 502, { ok: false, error: { code, message: e.message } });
    }
  }

  send(res, 404, { ok: false, error: { code: 'not_found', message: `no route for ${req.method} ${url.pathname}` } });
}

export function createServer() {
  return http.createServer((req, res) => {
    route(req, res).catch((e) => send(res, 500, { ok: false, error: { code: 'internal_error', message: e.message } }));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '0.0.0.0';
  createServer().listen(port, host, () => console.log(`openoid-native on http://${host}:${port}`));
}
