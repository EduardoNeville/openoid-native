import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';

const UA = 'OpenoidBot/0.1 (+self-hosted; contact: local)';
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
// The gateway's [upstream] request_timeout is 25 s; leave headroom so a slow
// upstream returns a typed error instead of tripping the shared breaker.
export const REQUEST_BUDGET_MS = 20_000;
// Milliseconds left for one fetch inside an absolute deadline, capped per hop.
export const budgetTimeout = (deadline, capMs) => Math.max(0, Math.min(capMs, deadline - Date.now()));

export class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const bad = (msg, details) => new ToolError('invalid_input', msg, details);

// ---------------------------------------------------------------- SSRF guard
// WHATWG URL normalises IPv4-mapped IPv6 to hex (::ffff:a00:1), so parse the
// 8 groups once and classify ranges by their leading bits.
function ipv6Words(ip) {
  let s = ip.toLowerCase();
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number);
    s = `${s.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const left = head ? head.split(':') : [];
  const right = tail !== undefined && tail ? tail.split(':') : [];
  const fill = Array(Math.max(0, 8 - left.length - right.length)).fill('0');
  return [...left, ...fill, ...right].map((x) => parseInt(x, 16));
}

function isPrivateIp(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;              // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;     // CGNAT
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;                             // multicast + reserved
    return false;
  }
  if (v !== 6) return false;
  const w = ipv6Words(ip);
  if (w.length !== 8 || w.some(Number.isNaN)) return true;
  const v4 = (hi, lo) => isPrivateIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  if (w.every((x) => x === 0)) return true;                            // ::
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return true;  // ::1
  if ((w[0] & 0xffc0) === 0xfe80) return true;                         // fe80::/10 link-local
  if ((w[0] & 0xfe00) === 0xfc00) return true;                         // fc00::/7 unique local
  if ((w[0] & 0xff00) === 0xff00) return true;                         // ff00::/8 multicast
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return v4(w[6], w[7]); // ::ffff:0:0/96
  if (w.slice(0, 6).every((x) => x === 0)) return v4(w[6], w[7]);      // ::/96 IPv4-compatible
  return false;
}

// Invariant: each hop resolves the hostname once, rejects any private answer,
// then connects to the pinned address through a custom lookup that never resolves
// again. Redirect hops run through this same function.
async function resolvePinned(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw bad('url must be an absolute http(s) URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad('only http and https are allowed');
  if (u.username || u.password) throw bad('credentials in the URL are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  if (literal) {
    if (isPrivateIp(host)) throw new ToolError('blocked_target', `refusing to fetch private address ${host}`);
    return { url: u, host, address: host, family: literal };
  }
  const addrs = await dns.lookup(host, { all: true }).catch(() => {
    throw new ToolError('dns_failure', `cannot resolve ${host}`);
  });
  if (!addrs.length) throw new ToolError('dns_failure', `cannot resolve ${host}`);
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new ToolError('blocked_target', `refusing to fetch private address ${a.address}`);
  }
  const address = addrs[0].address;
  return { url: u, host, address, family: addrs[0].family || isIP(address) };
}

export async function assertPublicUrl(raw) {
  return (await resolvePinned(raw)).url;
}

function pinnedLookup(address, family) {
  return (hostname, options, callback) => {
    if (options?.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

function decoderFor(encoding) {
  const enc = String(encoding || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean).pop();
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.createGunzip();
  if (enc === 'deflate') return zlib.createInflate();
  if (enc === 'br') return zlib.createBrotliDecompress();
  return null;
}

function requestPinned(target, { method = 'GET', accept = 'text/html,*/*', timeoutMs = 12_000 } = {}) {
  const { url, host, address, family } = target;
  const isHttps = url.protocol === 'https:';
  const signal = AbortSignal.timeout(timeoutMs);
  const options = {
    protocol: url.protocol,
    hostname: host,
    port: url.port || (isHttps ? 443 : 80),
    path: `${url.pathname}${url.search}`,
    method,
    headers: { 'user-agent': UA, accept, 'accept-encoding': 'gzip, deflate, br', host: url.host },
    lookup: pinnedLookup(address, family),
    signal,
  };
  // SNI and certificate validation keep the original hostname, never the pinned IP.
  if (isHttps && !isIP(host)) options.servername = host;
  const mod = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(options, (res) => {
      resolve({ status: res.statusCode, headers: res.headers, res });
    });
    req.on('error', (err) => reject(signal.aborted && signal.reason ? signal.reason : err));
    req.end();
  });
}

async function readCapped(stream, maxBytes, onLimit) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    if (bytes > maxBytes) {
      chunks.push(buf.subarray(0, Math.max(0, buf.length - (bytes - maxBytes))));
      stream.destroy();
      onLimit?.();
      return { buf: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(buf);
  }
  return { buf: Buffer.concat(chunks), truncated: false };
}

// fetch() used to decode these automatically; keep that behaviour on the pinned path.
async function readDecoded(res, maxBytes) {
  const decoder = decoderFor(res.headers['content-encoding']);
  let stream = res;
  if (decoder) {
    res.on('error', (err) => decoder.destroy(err));
    res.pipe(decoder);
    stream = decoder;
  }
  return readCapped(stream, maxBytes, () => res.destroy());
}

async function fetchDoc(rawUrl, { maxBytes = MAX_BYTES, timeoutMs = 12_000, accept = 'text/html,*/*', deadline } = {}) {
  const started = Date.now();
  const budgetEnd = Math.min(deadline ?? Infinity, started + Math.min(timeoutMs, REQUEST_BUDGET_MS));
  if (budgetEnd <= started) throw new ToolError('fetch_failure', 'request timeout budget exhausted');
  let current = rawUrl;
  let pinned;
  let res;
  for (let hops = 0; ; hops++) {
    pinned = await resolvePinned(current);
    const remaining = budgetEnd - Date.now();
    if (remaining <= 0) throw new ToolError('fetch_failure', 'TimeoutError: request timed out');
    res = await requestPinned(pinned, { accept, timeoutMs: remaining }).catch((err) => {
      throw new ToolError('fetch_failure', `${err.name}: ${err.message}`);
    });
    const location = res.headers.location;
    if (!location || !REDIRECT_CODES.has(res.status)) break;
    res.res.destroy();
    if (hops >= MAX_REDIRECTS) throw new ToolError('fetch_failure', 'too many redirects');
    try {
      current = new URL(location, pinned.url).href;
    } catch {
      throw new ToolError('fetch_failure', 'invalid redirect location');
    }
  }
  const { buf, truncated } = await readDecoded(res.res, maxBytes).catch((err) => {
    if (err instanceof ToolError) throw err;
    throw new ToolError('fetch_failure', `${err.name}: ${err.message}`);
  });
  const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]));

  // A non-2xx body is never data. Without this, an upstream 404/429/500 envelope
  // was parsed into a "successful" empty payload, and `run()` recorded it as ok.
  if (res.status >= 400) {
    const head = buf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 200);
    const code = res.status === 404 ? 'not_found'
      : res.status === 429 ? 'rate_limited'
      : res.status === 401 || res.status === 403 ? 'upstream_forbidden'
      : 'upstream_error';
    throw new ToolError(code, `upstream responded ${res.status}${head ? `: ${head}` : ''}`, { status: res.status, body: head });
  }

  return {
    finalUrl: pinned.url.href,
    status: res.status,
    contentType: headers['content-type'] || '',
    headers,
    text: buf.toString('utf8'),
    bytes: buf.length,
    truncated,
    elapsedMs: Date.now() - started,
  };
}

// ---------------------------------------------------------------- text utils
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '-', ndash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', copy: '(c)', reg: '(r)', trade: '(tm)' };

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function safeChar(code) {
  try { return String.fromCodePoint(code); } catch { return ''; }
}

export function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|li|tr|h[1-6]|header|footer|nav|blockquote|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

const attr = (html, name) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'))
    || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i'));
  return m ? decodeEntities(m[1]).trim() : null;
};
const tag = (html, name) => {
  const m = html.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? htmlToText(m[1]).trim() : null;
};
const first = (html, re) => {
  const m = html.match(re);
  return m ? m[1] : null;
};

// ---------------------------------------------------------------- handlers
export const HANDLERS = {
  async page_meta({ url }) {
    const doc = await fetchDoc(url);
    const html = doc.text;
    const meta = {
      title: tag(html, 'title') || attr(html, 'og:title'),
      description: attr(html, 'description') || attr(html, 'og:description'),
      canonical: first(html, /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i),
      lang: first(html, /<html[^>]+lang=["']([^"']+)["']/i),
      og: Object.fromEntries(['og:title', 'og:type', 'og:image', 'og:site_name', 'og:url'].map((k) => [k, attr(html, k)]).filter(([, v]) => v)),
      twitter: Object.fromEntries(['twitter:card', 'twitter:site', 'twitter:creator', 'twitter:image'].map((k) => [k, attr(html, k)]).filter(([, v]) => v)),
      jsonld_types: [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
        .flatMap((m) => { try { const v = JSON.parse(m[1]); return [].concat(v).map((x) => x?.['@type']).filter(Boolean); } catch { return []; } }),
      h1: [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => htmlToText(m[1]).trim()).filter(Boolean),
      h2: [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => htmlToText(m[1]).trim()).filter(Boolean).slice(0, 15),
    };
    return { url: doc.finalUrl, status: doc.status, bytes: doc.bytes, truncated: doc.truncated, meta };
  },

  async fetch_markdown({ url, max_chars = 20000 }) {
    const doc = await fetchDoc(url);
    const text = htmlToText(doc.text);
    const clipped = text.slice(0, Math.max(1000, Math.min(200_000, Number(max_chars) || 20000)));
    return {
      url: doc.finalUrl,
      status: doc.status,
      content_type: doc.contentType,
      title: tag(doc.text, 'title'),
      chars: text.length,
      truncated: doc.truncated || clipped.length < text.length,
      markdown: clipped,
    };
  },

  async sitemap({ url }) {
    const doc = await fetchDoc(url, { accept: 'application/xml,text/xml,*/*' });
    const locs = [...doc.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
    const isIndex = /<sitemapindex/i.test(doc.text);
    return {
      url: doc.finalUrl,
      kind: isIndex ? 'sitemapindex' : /<urlset/i.test(doc.text) ? 'urlset' : 'unknown',
      count: locs.length,
      children: isIndex ? locs.slice(0, 200) : [],
      urls: isIndex ? [] : locs.slice(0, 500),
      lastmod: first(doc.text, /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i),
    };
  },

  async robots({ url }) {
    const doc = await fetchDoc(url, { accept: 'text/plain,*/*' });
    const groups = [];
    let current = null;
    for (const raw of doc.text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      const [key, ...rest] = line.split(':');
      const value = rest.join(':').trim();
      const k = key.toLowerCase();
      if (k === 'user-agent') {
        if (!current || current.rules.length) { current = { agent: value, rules: [] }; groups.push(current); } else current.agent = value;
      } else if ((k === 'allow' || k === 'disallow') && current) {
        current.rules.push({ allow: k === 'allow', path: value });
      } else if (k === 'sitemap') {
        groups.sitemaps = groups.sitemaps || [];
        groups.sitemaps.push(value);
      } else if (k === 'content-signal') {
        groups.signal = value;
      }
    }
    return { url: doc.finalUrl, groups, sitemaps: groups.sitemaps || [], content_signal: groups.signal || null };
  },

  async rss({ url }) {
    const doc = await fetchDoc(url, { accept: 'application/rss+xml,application/atom+xml,text/xml,*/*' });
    const items = [...doc.text.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)];
    const entries = items.length
      ? items.map((m) => ({
        title: decodeEntities(first(m[0], /<title[^>]*>([\s\S]*?)<\/title>/i) || '').trim(),
        link: first(m[0], /<link[^>]*>([\s\S]*?)<\/link>/i)?.trim() || first(m[0], /<guid[^>]*>([\s\S]*?)<\/guid>/i),
        date: first(m[0], /<pubDate>([\s\S]*?)<\/pubDate>/i)?.trim(),
      }))
      : [...doc.text.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => ({
        title: decodeEntities(first(m[0], /<title[^>]*>([\s\S]*?)<\/title>/i) || '').trim(),
        link: first(m[0], /<link[^>]+href=["']([^"']+)["']/i),
        date: first(m[0], /<updated>([\s\S]*?)<\/updated>/i)?.trim(),
      }));
    return {
      url: doc.finalUrl,
      kind: /<feed/i.test(doc.text) ? 'atom' : 'rss',
      title: decodeEntities(first(doc.text, /<channel[\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/i) || '').trim() || null,
      count: entries.length,
      items: entries.slice(0, 50),
    };
  },

  async http_headers({ url }) {
    const deadline = Date.now() + REQUEST_BUDGET_MS;
    let target = String(url);
    const chain = [];
    let last = null;
    for (let hop = 0; hop < 6; hop++) {
      const pinned = await resolvePinned(target);
      const timeout = budgetTimeout(deadline, 12_000);
      if (timeout <= 0) throw new ToolError('fetch_failure', 'request timeout budget exhausted while following redirects');
      const res = await requestPinned(pinned, { accept: '*/*', timeoutMs: timeout }).catch((err) => {
        throw new ToolError('fetch_failure', `${err.name}: ${err.message}`);
      });
      res.res.destroy();
      const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]));
      chain.push({ url: pinned.url.href, status: res.status, location: headers.location || null });
      last = { status: res.status, headers, url: pinned.url.href };
      if (res.status >= 300 && res.status < 400 && headers.location) {
        target = new URL(headers.location, pinned.url).href;
        continue;
      }
      break;
    }
    const pick = (name) => last.headers[name] || null;
    const edge = [];
    if (pick('x-amz-cf-id')) edge.push('cloudfront');
    if (pick('x-vercel-id')) edge.push('vercel');
    if (pick('cf-ray')) edge.push('cloudflare');
    if (pick('x-served-by')) edge.push('fastly');
    if (/AmazonS3/i.test(pick('server') || '')) edge.push('s3');
    return {
      url: last.url,
      status: last.status,
      redirects: chain.length - 1,
      chain,
      server: pick('server'),
      content_type: pick('content-type'),
      cache_control: pick('cache-control'),
      hsts: pick('strict-transport-security'),
      csp: !!pick('content-security-policy'),
      x_frame_options: pick('x-frame-options'),
      powered_by: pick('x-powered-by'),
      edge,
      headers: last.headers,
    };
  },

  async dns({ name, type = 'A' }) {
    const t = String(type).toUpperCase();
    const fn = { A: 'resolve4', AAAA: 'resolve6', MX: 'resolveMx', TXT: 'resolveTxt', NS: 'resolveNs', CNAME: 'resolveCname', SOA: 'resolveSoa' }[t];
    if (!fn) throw bad(`unsupported record type ${type}`, { supported: ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA'] });
    if (!/^[a-z0-9._-]{1,253}$/i.test(String(name))) throw bad('name must be a bare hostname');
    try {
      const records = await dns[fn](String(name));
      return { name, type: t, count: records.length, records };
    } catch (err) {
      if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') return { name, type: t, count: 0, records: [], note: err.code };
      throw new ToolError('dns_failure', `${err.code}: ${err.message}`);
    }
  },

  async tech_fingerprint({ url }) {
    const doc = await fetchDoc(url);
    const html = doc.text;
    const h = doc.headers;
    const found = [];
    const add = (name, evidence) => found.push({ name, evidence });
    const head = `${h.server || ''} ${h['x-powered-by'] || ''}`;

    if (/_nuxt\//.test(html)) add('nuxt', '/_nuxt/ asset prefix');
    if (h['x-vercel-id'] || /__next_f|_next\/static/.test(html)) add('next', h['x-vercel-id'] ? 'x-vercel-id header' : '_next/static');
    if (/__NEXT_DATA__/.test(html)) add('next-pages', '__NEXT_DATA__');
    if (/\/_astro\//.test(html)) add('astro', '/_astro/');
    if (/mintlify/i.test(html)) add('mintlify', 'mintlify asset paths');
    if (/__docusaurus/.test(html)) add('docusaurus', '__docusaurus');
    if (/data-sveltekit|_app\/immutable/.test(html)) add('sveltekit', 'sveltekit markers');
    if (/wp-content|wp-includes/.test(html)) add('wordpress', 'wp-content');
    if (/cdn\.shopify\.com/.test(html)) add('shopify', 'cdn.shopify.com');
    if (/__vue__|data-v-[0-9a-f]{8}/.test(html)) add('vue', 'data-v-* scoped attrs');
    if (/react[.-]dom/i.test(html)) add('react', 'react-dom reference');

    for (const m of html.matchAll(/(G-[A-Z0-9]{8,12})/g)) { add('ga4', m[1]); break; }
    for (const m of html.matchAll(/(GTM-[A-Z0-9]{5,9})/g)) { add('gtm', m[1]); break; }
    if (/googletagmanager\.com/.test(html)) add('gtm-script', 'googletagmanager.com');
    if (/static\.ads-twitter\.com|analytics\.twitter\.com/.test(html)) add('x-ads-pixel', 'ads-twitter');
    if (/connect\.facebook\.net/.test(html)) add('meta-pixel', 'connect.facebook.net');
    if (/us(-assets)?\.i\.posthog\.com/.test(html)) add('posthog', 'posthog asset host');
    if (/us-assets\.i\.posthog\.com/.test(html)) add('posthog-assets', 'posthog assets');
    if (/bzrcdn\.openai\.com|bzr\.openai\.com/.test(html)) add('openai-ads', 'bzr.openai.com');
    if (/stats\.g\.doubleclick\.net/.test(html)) add('google-ads', 'doubleclick');
    if (/clarity\.ms/.test(html)) add('ms-clarity', 'clarity.ms');

    if (h['x-amz-cf-id']) add('cloudfront', 'x-amz-cf-id');
    if (/AmazonS3/i.test(h.server || '')) add('s3', 'server: AmazonS3');
    if (h['cf-ray']) add('cloudflare', 'cf-ray');
    if (h['x-vercel-id']) add('vercel', 'x-vercel-id');
    if (h['x-served-by']) add('fastly', 'x-served-by');
    if (/lighttpd|nginx|apache|caddy/i.test(head)) add('server:' + head.trim().split('/')[0].toLowerCase(), head.trim());

    const seen = new Set();
    return {
      url: doc.finalUrl,
      status: doc.status,
      title: tag(html, 'title'),
      findings: found.filter((f) => { const k = f.name + f.evidence; if (seen.has(k)) return false; seen.add(k); return true; }),
      inline_script_count: [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)].length,
      external_script_count: [...html.matchAll(/<script[^>]+\bsrc=/gi)].length,
    };
  },

  async well_known({ origin }) {
    const base = String(origin).replace(/\/$/, '');
    const paths = ['/.well-known/security.txt', '/.well-known/mcp.json', '/.well-known/api-catalog', '/.well-known/agent-skills/index.json', '/.well-known/ai-plugin.json', '/llms.txt', '/llms-full.txt', '/robots.txt', '/sitemap.xml', '/SKILL.md', '/openapi.json', '/.md'];
    const target = await resolvePinned(base);
    const results = await Promise.all(paths.map(async (p) => {
      try {
        const url = new URL(base + p);
        const res = await requestPinned({ ...target, url }, { accept: '*/*', timeoutMs: 8000 });
        res.res.destroy();
        const contentType = res.headers['content-type'] ?? null;
        const length = Number(res.headers['content-length'] || 0) || null;
        return { path: p, status: res.status, content_type: contentType, length };
      } catch (err) {
        return { path: p, status: null, error: err.name };
      }
    }));
    return { origin: base, present: results.filter((r) => r.status === 200).length, probes: results };
  },

  async hash({ text, algorithm = 'sha256' }) {
    const alg = String(algorithm).toLowerCase();
    if (!['sha256', 'sha1', 'md5', 'sha512'].includes(alg)) throw bad('unsupported algorithm');
    const input = String(text);
    return { algorithm: alg, input_chars: input.length, digest: createHash(alg).update(input).digest('hex') };
  },

  async uuid({ count = 1 }) {
    const n = Math.max(1, Math.min(100, Number(count) || 1));
    return { count: n, uuids: Array.from({ length: n }, () => randomUUID()) };
  },
};

export { fetchDoc, isPrivateIp };
