// Offline SSRF guard test: stubbed dns.lookup and http(s).request, no network.
// Exits 0 and prints "<N> ok" on success.
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { HANDLERS, assertPublicUrl, fetchDoc, isPrivateIp } from '../lib/tools.mjs';

let count = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`ssrf check failed: ${message}`);
  count++;
}

const realLookup = dns.lookup;
const realHttpRequest = http.request;
const realHttpsRequest = https.request;

function stubRequest(handler) {
  return (options, onResponse) => {
    const req = new EventEmitter();
    req.end = () => {
      queueMicrotask(async () => {
        try {
          const out = await handler(options);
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

const lookupSync = (options, opts) => new Promise((resolve, reject) => {
  options.lookup(options.hostname, opts, (err, address, family) => {
    if (err) reject(err);
    else resolve(opts?.all ? address : { address, family });
  });
});

async function rejectsCode(promise, code, message) {
  let got = null;
  await promise.catch((err) => { got = err.code; });
  ok(got === code, message);
}

try {
  // Range classification: v4 + v6 private/loopback/link-local/CGNAT/metadata/
  // multicast, including WHATWG-normalised IPv4-mapped hex, are all blocked.
  const blocked = [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254',
    '100.64.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1',
    '::', '::1', 'fe80::1', 'febf::1', 'fc00::1', 'fd00::1',
    'ff00::1', 'ff02::1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:7f00:1',
    '::ffff:ac10:1', '::ffff:c0a8:101',
  ];
  for (const ip of blocked) ok(isPrivateIp(ip) === true, `${ip} is private`);
  for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:808:808']) {
    ok(isPrivateIp(ip) === false, `${ip} is public`);
  }

  // Literal private targets and normalised mapped/multicast literals are
  // rejected without touching DNS.
  dns.lookup = async () => { throw new Error('lookup must not run for IP literals'); };
  for (const literal of ['http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:a00:1]/', 'http://[ff02::1]/']) {
    await rejectsCode(assertPublicUrl(literal), 'blocked_target', `${literal} is blocked`);
  }
  await rejectsCode(assertPublicUrl('ftp://example.test/'), 'invalid_input', 'non-http scheme rejects as invalid_input');
  await rejectsCode(assertPublicUrl('http://user:pass@example.test/'), 'invalid_input', 'URL credentials reject as invalid_input');

  // Every DNS answer is validated: one private answer rejects the whole lookup.
  dns.lookup = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.1', family: 4 },
  ];
  await rejectsCode(assertPublicUrl('https://mixed.test/'), 'blocked_target', 'mixed public/private DNS answers are rejected');

  // Rebinding: the resolver returns a public IP first and loopback afterwards.
  // The fetch must resolve exactly once and pin the connection to the first IP,
  // so the second lookup (the private target) is never consulted.
  let lookups = 0;
  const lookupHosts = [];
  dns.lookup = async (host) => {
    lookups++;
    lookupHosts.push(host);
    return [{ address: lookups === 1 ? '93.184.216.34' : '127.0.0.1', family: 4 }];
  };
  let captured;
  let requests = 0;
  http.request = stubRequest((options) => {
    requests++;
    captured = options;
    return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'pinned body' };
  });
  const doc = await fetchDoc('http://rebind.test/hello?x=1', { timeoutMs: 2000 });
  ok(doc.text === 'pinned body', 'rebound fetch returns body');
  ok(doc.status === 200, 'rebound fetch status');
  ok(doc.finalUrl === 'http://rebind.test/hello?x=1', 'finalUrl preserved');
  ok(typeof doc.bytes === 'number' && doc.bytes === Buffer.byteLength('pinned body'), 'bytes preserved');
  ok(doc.truncated === false, 'truncated preserved');
  ok(typeof doc.elapsedMs === 'number', 'elapsedMs preserved');
  ok(doc.contentType === 'text/plain', 'contentType preserved');
  ok(lookups === 1 && lookupHosts.join() === 'rebind.test', 'hostname resolved exactly once');
  ok(requests === 1, 'exactly one request made');
  ok(captured.hostname === 'rebind.test', 'request hostname is the original name');
  ok(captured.headers.host === 'rebind.test', 'Host header keeps the original hostname');
  ok(captured.path === '/hello?x=1', 'path and query preserved');
  const pinnedAll = await lookupSync(captured, { all: true });
  const pinnedOne = await lookupSync(captured, {});
  ok(pinnedAll[0].address === '93.184.216.34', 'pinned lookup returns the validated first IP');
  ok(pinnedOne.address === '93.184.216.34' && pinnedOne.family === 4, 'single-answer pinned lookup matches');
  ok(lookups === 1, 'pinned lookup never re-resolves');
  ok(pinnedAll[0].address !== '127.0.0.1', 'connection never uses the rebound private IP');

  // TLS keeps SNI and Host on the original hostname while connecting to the pin.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  let tlsCaptured;
  https.request = stubRequest((options) => {
    tlsCaptured = options;
    return { status: 200, headers: {}, body: 'tls-ok' };
  });
  const tlsDoc = await fetchDoc('https://tls.test/page', { timeoutMs: 2000 });
  ok(tlsDoc.text === 'tls-ok', 'https fetch returns body');
  ok(tlsCaptured.hostname === 'tls.test', 'https request hostname is the original name');
  ok(tlsCaptured.servername === 'tls.test', 'https servername keeps the original hostname');
  ok(tlsCaptured.headers.host === 'tls.test', 'https Host header keeps the original hostname');
  ok((await lookupSync(tlsCaptured, { all: true }))[0].address === '93.184.216.34', 'https pinned lookup returns the validated IP');

  // Redirect to a private target: the hop is re-validated before connecting.
  const asked = [];
  dns.lookup = async (host) => {
    asked.push(host);
    return [{ address: host === 'public.test' ? '93.184.216.34' : '10.0.0.9', family: 4 }];
  };
  let redirectRequests = 0;
  const redirectSeen = [];
  http.request = stubRequest((options) => {
    redirectRequests++;
    redirectSeen.push(options.hostname);
    return { status: 302, headers: { location: 'http://internal.test/secret' }, body: '' };
  });
  await rejectsCode(fetchDoc('http://public.test/start', { timeoutMs: 2000 }), 'blocked_target', 'redirect to a private address is blocked');
  ok(redirectRequests === 1 && redirectSeen.join() === 'public.test', 'private redirect target is never requested');
  ok(asked.join() === 'public.test,internal.test', 'redirect hop is resolved and re-validated');

  // Redirect to a public target is followed, re-pinned, and reported in finalUrl.
  dns.lookup = async (host) => [{ address: host === 'a.test' ? '93.184.216.34' : '93.184.216.35', family: 4 }];
  const hops = [];
  http.request = stubRequest((options) => {
    hops.push({ host: options.hostname, path: options.path, lookup: options.lookup });
    if (options.hostname === 'a.test') return { status: 302, headers: { location: 'http://b.test/next' }, body: '' };
    return { status: 200, headers: {}, body: 'final' };
  });
  const followed = await fetchDoc('http://a.test/start', { timeoutMs: 2000 });
  ok(followed.text === 'final' && followed.finalUrl === 'http://b.test/next', 'public redirect is followed');
  ok(hops.length === 2 && hops[1].host === 'b.test', 'redirect hop requests the new hostname');
  ok((await lookupSync(hops[1], { all: true }))[0].address === '93.184.216.35', 'redirect hop is pinned to its own resolved IP');

  // More than 5 redirect hops fails with fetch_failure.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  let loopRequests = 0;
  http.request = stubRequest(() => {
    loopRequests++;
    return { status: 302, headers: { location: '/loop' }, body: '' };
  });
  await rejectsCode(fetchDoc('http://loop.test/', { timeoutMs: 2000 }), 'fetch_failure', 'redirect loop is capped');
  ok(loopRequests === 6, 'at most 5 redirect hops are followed');

  // maxBytes truncation flag still matches fetch's readCapped behaviour.
  http.request = stubRequest(() => ({ status: 200, headers: {}, body: '0123456789' }));
  const clipped = await fetchDoc('http://clip.test/', { maxBytes: 4, timeoutMs: 2000 });
  ok(clipped.text === '0123' && clipped.truncated === true && clipped.bytes === 4, 'maxBytes truncation preserved');

  // Automatic content decoding (gzip/deflate/br) still matches global fetch.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const encoded = [
    ['gzip', zlib.gzipSync('{"ok":true}')],
    ['deflate', zlib.deflateSync('{"ok":true}')],
    ['br', zlib.brotliCompressSync('{"ok":true}')],
  ];
  for (const [encoding, body] of encoded) {
    http.request = stubRequest(() => ({
      status: 200,
      headers: { 'content-type': 'application/json', 'content-encoding': encoding },
      chunks: [body],
    }));
    const decoded = await fetchDoc('http://encoded.test/data', { accept: 'application/json', timeoutMs: 2000 });
    ok(decoded.text === '{"ok":true}', `${encoding} body is decoded`);
    ok(decoded.bytes === Buffer.byteLength('{"ok":true}'), `${encoding} bytes counts decoded body`);
    ok(decoded.contentType === 'application/json', `${encoding} contentType preserved`);
  }

  // Existing 4xx/5xx -> error code mapping is unchanged.
  for (const [status, code] of [[404, 'not_found'], [429, 'rate_limited'], [401, 'upstream_forbidden'], [403, 'upstream_forbidden'], [500, 'upstream_error']]) {
    http.request = stubRequest(() => ({ status, headers: { 'content-type': 'text/plain' }, body: 'error body' }));
    await rejectsCode(fetchDoc('http://status.test/', { timeoutMs: 2000 }), code, `HTTP ${status} maps to ${code}`);
  }

  // netintel--http_headers follows redirects through the pinned path and blocks
  // a redirect hop that resolves private.
  dns.lookup = async (host) => [{ address: host === 'public.test' ? '93.184.216.34' : '10.0.0.1', family: 4 }];
  let headerRequests = 0;
  http.request = stubRequest(() => {
    headerRequests++;
    return { status: 302, headers: { location: 'http://private.test/secret' }, body: '' };
  });
  await rejectsCode(HANDLERS.http_headers({ url: 'http://public.test/' }), 'blocked_target', 'http_headers blocks a private redirect hop');
  ok(headerRequests === 1, 'http_headers never requests the private hop');

  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  http.request = stubRequest((options) => {
    if (options.path === '/') return { status: 301, headers: { location: '/next' }, body: '' };
    return { status: 200, headers: { 'content-type': 'text/html', server: 'test', 'cf-ray': '123' }, body: 'ok' };
  });
  const headerResult = await HANDLERS.http_headers({ url: 'http://headers.test/' });
  ok(headerResult.status === 200 && headerResult.redirects === 1, 'http_headers reports redirect chain');
  ok(headerResult.chain.length === 2 && headerResult.chain[0].location === '/next', 'http_headers chain shape preserved');
  ok(headerResult.url === 'http://headers.test/next', 'http_headers url is the final hop');
  ok(headerResult.edge.includes('cloudflare') && headerResult.headers['cf-ray'] === '123', 'http_headers header output preserved');

  // webgraph--well_known validates the origin once and pins every probe to it.
  let wellKnownLookups = 0;
  dns.lookup = async () => {
    wellKnownLookups++;
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const probes = [];
  https.request = stubRequest(async (options) => {
    probes.push({ path: options.path, lookup: options.lookup, host: options.headers.host, servername: options.servername });
    if (options.path === '/.well-known/security.txt') {
      return { status: 200, headers: { 'content-type': 'text/plain', 'content-length': '12' }, body: 'Contact: x\n' };
    }
    return { status: 404, headers: {}, body: '' };
  });
  const wk = await HANDLERS.well_known({ origin: 'https://wellknown.test' });
  ok(wk.origin === 'https://wellknown.test', 'well_known origin preserved');
  ok(wk.probes.length === 12 && probes.length === 12, 'well_known probes all 12 paths');
  ok(wk.present === 1, 'well_known counts present probes');
  ok(wk.probes[0].status === 200 && wk.probes[0].content_type === 'text/plain' && wk.probes[0].length === 12, 'well_known probe shape preserved');
  ok(wk.probes[1].status === 404 && wk.probes[1].content_type === null && wk.probes[1].length === null, 'well_known missing probe shape preserved');
  ok(wellKnownLookups === 1, 'well_known resolves the origin once');
  ok((await lookupSync(probes[0], { all: true }))[0].address === '93.184.216.34', 'well_known probes use the pinned lookup');
  ok(probes.every((p) => p.host === 'wellknown.test'), 'well_known probes keep the Host header');
  ok(probes.every((p) => p.servername === 'wellknown.test'), 'well_known probes keep TLS SNI');

  // A private origin is rejected before any probe is sent.
  dns.lookup = async () => [{ address: '127.0.0.1', family: 4 }];
  let wkRequests = 0;
  http.request = stubRequest(() => { wkRequests++; return { status: 200, headers: {}, body: '' }; });
  await rejectsCode(HANDLERS.well_known({ origin: 'http://private.test' }), 'blocked_target', 'well_known rejects a private origin without probing');
  ok(wkRequests === 0, 'well_known sends no probes to a private origin');
} finally {
  dns.lookup = realLookup;
  http.request = realHttpRequest;
  https.request = realHttpsRequest;
}

console.log(`${count} ok`);
