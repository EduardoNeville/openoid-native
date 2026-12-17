// Offline timeout-budget test: every handler must stay under the gateway's
// 25 s request_timeout. Stubs DNS/HTTP/AbortSignal.timeout; no network.
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { REQUEST_BUDGET_MS, budgetTimeout, fetchDoc, HANDLERS as TOOL_HANDLERS } from '../lib/tools.mjs';
import { DATA_HANDLERS } from '../lib/free-data.mjs';
import { AI_HANDLERS } from '../lib/free-ai.mjs';
import { SOCIAL_HANDLERS } from '../lib/free-social.mjs';
import { FREE_HANDLERS } from '../lib/free.mjs';

let count = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`timeout failed: ${message}`);
  count++;
}

const realHttpRequest = http.request;
const realHttpsRequest = https.request;
const realLookup = dns.lookup;
const realTimeout = AbortSignal.timeout;
const realDateNow = Date.now;
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const resp = (status = 200, body = '', headers = {}) => ({ status, body, headers });
const json = (body, status = 200) => resp(status, JSON.stringify(body), { 'content-type': 'application/json' });

// AbortSignal.timeout timers are unref'd; hold the event loop while awaiting them.
const keepAlive = setTimeout(() => {}, 10_000);

let responder = async () => resp(200);
function stubRequest() {
  return (options, onResponse) => {
    const req = new EventEmitter();
    req.end = () => {
      queueMicrotask(async () => {
        try {
          const out = await responder(options);
          const res = Readable.from(out.chunks ?? [Buffer.from(out.body ?? '')]);
          res.statusCode = out.status ?? 200;
          res.headers = out.headers ?? {};
          onResponse(res);
        } catch (err) {
          req.emit('error', err);
        }
      });
    };
    return req;
  };
}
const hangUntilAborted = (options) => new Promise((_, reject) => {
  const signal = options.signal;
  if (signal?.aborted) return reject(signal.reason);
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
});

http.request = stubRequest();
https.request = stubRequest();

let requested = [];
function captureTimeouts(limitMs = 500) {
  requested = [];
  AbortSignal.timeout = (ms) => {
    requested.push(ms);
    return realTimeout.call(AbortSignal, Math.min(ms, limitMs));
  };
}

try {
  ok(REQUEST_BUDGET_MS > 0 && REQUEST_BUDGET_MS <= 20_000, 'request budget stays within the ~20 s target');
  ok(REQUEST_BUDGET_MS < 25_000, 'request budget leaves margin below the 25 s gateway ceiling');

  // Budget arithmetic for multi-hop paths.
  const now = Date.now();
  ok(budgetTimeout(now + 20_000, 12_000) <= 12_000 && budgetTimeout(now + 20_000, 12_000) > 11_000, 'per-hop cap applies while budget remains');
  ok(budgetTimeout(now + 5_000, 12_000) <= 5_000 && budgetTimeout(now + 5_000, 12_000) > 4_000, 'remaining budget caps a later hop');
  ok(budgetTimeout(now - 1, 12_000) === 0, 'expired budget returns 0');

  dns.lookup = publicLookup;

  // A never-resolving upstream aborts within an explicit deadline.
  responder = hangUntilAborted;
  let err;
  let started = Date.now();
  try {
    await fetchDoc('http://1.1.1.1/', { deadline: Date.now() + 60 });
  } catch (e) {
    err = e;
  }
  const abortedIn = Date.now() - started;
  ok(err?.code === 'fetch_failure', 'never-resolving upstream becomes fetch_failure');
  ok(abortedIn < 1000, 'never-resolving upstream is aborted within the deadline');

  // fetchDoc clamps oversized timeouts and honors an earlier deadline.
  captureTimeouts();
  responder = async () => resp(200, '<title>ok</title>', { 'content-type': 'text/html' });
  await fetchDoc('http://1.1.1.1/', { timeoutMs: 60_000 });
  ok(requested[0] === REQUEST_BUDGET_MS, 'fetchDoc caps a 60 s call at the request budget');
  captureTimeouts();
  await fetchDoc('http://1.1.1.1/', { timeoutMs: 60_000, deadline: Date.now() + 4000 });
  ok(requested[0] <= 4000 && requested[0] > 3000, 'fetchDoc clamps to an earlier deadline');

  // Upstream error mapping stays intact.
  for (const [status, code] of [[404, 'not_found'], [429, 'rate_limited'], [403, 'upstream_forbidden'], [500, 'upstream_error']]) {
    responder = async () => resp(status, 'upstream error', { 'content-type': 'text/plain' });
    let e;
    try {
      await fetchDoc('http://1.1.1.1/');
    } catch (x) {
      e = x;
    }
    ok(e?.code === code, `fetchDoc maps ${status} to ${code}`);
  }

  // Default fetchDoc handler path.
  captureTimeouts();
  responder = async () => resp(200, '<html><head><title>T</title></head><body><h1>H</h1></body></html>', { 'content-type': 'text/html' });
  await TOOL_HANDLERS.page_meta({ url: 'http://1.1.1.1/' });
  ok(requested.every((ms) => ms <= REQUEST_BUDGET_MS), 'fetchDoc default path fits the budget');

  // Offenders and verified single-fetch paths.
  const checks = [
    ['pollinations--image', () => AI_HANDLERS['pollinations--image']({ prompt: 'a cube' }),
      async () => ({ status: 200, headers: { 'content-type': 'image/png' }, chunks: [Buffer.from([1, 2, 3])] })],
    ['openrouter-models--list', () => AI_HANDLERS['openrouter-models--list']({}), async () => json({ data: [] })],
    ['arbeitnow--jobs', () => DATA_HANDLERS['arbeitnow--jobs']({}), async () => json({ data: [] })],
    ['sec-edgar--company-facts', () => DATA_HANDLERS['sec-edgar--company-facts']({ cik: '320193' }),
      async () => json({ entityName: 'X', facts: { 'us-gaap': { Revenues: {} } } })],
    ['jina--reader', () => DATA_HANDLERS['jina--reader']({ url: 'http://1.1.1.1/' }),
      async () => resp(200, '# hi', { 'content-type': 'text/plain' })],
    ['social jsonDoc', () => SOCIAL_HANDLERS['dailymotion--videos']({}), async () => json({ list: [] })],
    ['crossref', () => FREE_HANDLERS['crossref--works-search']({ q: 'x' }), async () => json({ message: { items: [] } })],
  ];
  for (const [label, call, response] of checks) {
    captureTimeouts();
    responder = async () => response();
    await call();
    ok(requested.length === 1 && requested[0] > 0 && requested[0] <= REQUEST_BUDGET_MS, `${label} timeout fits the request budget`);
  }

  // Redirect chain shares one deadline instead of 6 independent 12 s timers.
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;
  captureTimeouts(50);
  responder = async () => {
    fakeNow += requested.at(-1);
    return resp(302, '', { location: 'http://1.1.1.1/next' });
  };
  let chainErr;
  try {
    await TOOL_HANDLERS.http_headers({ url: 'http://1.1.1.1/' });
  } catch (e) {
    chainErr = e;
  }
  Date.now = realDateNow;
  ok(chainErr?.code === 'fetch_failure', 'http_headers stops with fetch_failure once the budget is exhausted');
  ok(requested.length === 2, 'http_headers caps a redirect chain at the shared budget, not 6 x 12 s');
  ok(requested[0] === 12_000 && requested[1] === 8_000, 'http_headers shrinks later hops to the remaining budget');
  ok(requested.reduce((a, b) => a + b, 0) <= REQUEST_BUDGET_MS, 'http_headers total hop budget fits the request budget');

  // A hanging handler upstream rejects fast once its signal fires.
  captureTimeouts(50);
  responder = hangUntilAborted;
  started = Date.now();
  let hangErr;
  try {
    await AI_HANDLERS['openrouter-models--list']({});
  } catch (e) {
    hangErr = e;
  }
  const hungFor = Date.now() - started;
  ok(hangErr?.code === 'fetch_failure', 'hanging handler upstream rejects with fetch_failure');
  ok(hungFor < 1000, 'hanging handler upstream aborts without waiting for the gateway ceiling');
  ok(requested.at(-1) <= REQUEST_BUDGET_MS, 'handler asked for at most the request budget');
} finally {
  clearTimeout(keepAlive);
  http.request = realHttpRequest;
  https.request = realHttpsRequest;
  dns.lookup = realLookup;
  AbortSignal.timeout = realTimeout;
  Date.now = realDateNow;
}

console.log(`${count} ok`);
