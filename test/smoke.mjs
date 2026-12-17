// Manual live smoke test: every one of the 49 endpoints once through the HTTP
// server, with a response-shape check per endpoint. `node test/smoke.mjs`
// prints "<N> ok" and exits 0 when the live upstreams are healthy; any failure
// names the endpoint id and exits non-zero. Not part of CI: it depends on live
// third-party upstreams.
import { ENDPOINTS } from '../handler.mjs';
import { createServer } from '../server.mjs';

let n = 0;
const ok = (cond, label) => {
  if (!cond) throw new Error(label);
  n++;
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isNumOrNull = (v) => v === null || isNum(v);
const isOptNum = (v) => v === undefined || isNumOrNull(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isStrOrNull = (v) => v === null || typeof v === 'string';
const isOptStr = (v) => v === undefined || isStrOrNull(v);
const keys = (obj, names, label) => {
  ok(obj !== null && typeof obj === 'object' && !Array.isArray(obj), `${label}: not an object`);
  for (const k of names) ok(Object.hasOwn(obj, k), `${label}: missing key ${k}`);
};
const nonEmpty = (v, label) => {
  ok(Array.isArray(v), `${label}: not an array`);
  ok(v.length > 0, `${label}: empty`);
  return v;
};

// [id, input] in catalog order; each block below asserts the live shape.
const calls = [
  ['webgraph--page_meta', { url: 'https://example.com' }],
  ['webgraph--fetch_markdown', { url: 'https://example.com' }],
  ['webgraph--tech_fingerprint', { url: 'https://example.com' }],
  ['webgraph--well_known', { origin: 'https://example.com' }],
  ['sitedata--sitemap', { url: 'https://www.sitemaps.org/sitemap.xml' }],
  ['sitedata--robots', { url: 'https://www.google.com/robots.txt' }],
  ['sitedata--rss', { url: 'https://hnrss.org/frontpage' }],
  ['netintel--http_headers', { url: 'https://example.com' }],
  ['netintel--dns', { name: 'example.com', type: 'A' }],
  ['compute--hash', { text: 'openoid', algorithm: 'sha256' }],
  ['compute--uuid', { count: 2 }],
  ['openmeteo--forecast', { latitude: 52.52, longitude: 13.41 }],
  ['openmeteo--geocoding', { name: 'berlin', count: 3 }],
  ['wikipedia--search', { q: 'quantum computing', limit: 3 }],
  ['openalex--works-search', { q: 'machine learning', per_page: 3 }],
  ['crossref--works-search', { q: 'transformer architecture' }],
  ['openlibrary--search', { q: 'harry potter', limit: 3 }],
  ['hackernews--topstories', {}],
  ['github--repo', { owner: 'nodejs', repo: 'node' }],
  ['devto--articles', { tag: 'javascript', per_page: 3 }],
  ['frankfurter--latest', { base: 'EUR', symbols: 'USD,GBP' }],
  ['coingecko--ping', {}],
  ['coingecko--simple-price', { ids: 'bitcoin,ethereum', vs_currencies: 'usd' }],
  ['binance--ticker-price', { symbol: 'BTCUSDT' }],
  ['coinbase--spot-price', { base: 'BTC', currency: 'USD' }],
  ['nominatim--search', { q: 'berlin', limit: 3 }],
  ['httpbin--get', {}],
  ['dictionaryapi--define', { word: 'serendipity' }],
  ['genderize--predict', { name: 'alex' }],
  ['nationalize--predict', { name: 'alex' }],
  ['defillama-free--protocols', {}],
  ['youtube--video-metadata', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
  ['youtube--channel-uploads', { channel_id: 'UCBa659QWEk1AI4Tg--mrJ2A' }],
  ['tiktok--oembed', { url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' }],
  ['vimeo--oembed', { url: 'https://vimeo.com/76979871' }],
  ['dailymotion--videos', { search: 'music', limit: 3 }],
  ['hackernews--search', { query: 'openai', tags: 'story', limit: 3 }],
  ['mastodon--tag-timeline', { tag: 'mastodon', instance: 'mastodon.social', limit: 3 }],
  ['lemmy--communities', { instance: 'lemmy.world', limit: 3 }],
  ['peertube--videos', { instance: 'framatube.org', count: 3 }],
  ['openverse--images', { q: 'cat', page_size: 3 }],
  ['jina--reader', { url: 'https://example.com' }],
  ['arbeitnow--jobs', { query: 'engineer', limit: 3 }],
  ['sec-edgar--company-facts', { cik: '320193' }],
  ['tranco--rank', { domain: 'example.com' }],
  ['vies--vat-check', { country: 'DE', vat: 'DE123456789' }],
  ['yahoo-finance-free--chart', { symbol: 'AAPL', range: '5d' }],
  ['pollinations--image', { prompt: 'a red cube on white', width: 128, height: 128 }],
  ['openrouter-models--list', { free_only: true, limit: 3 }],
];

const checks = {
  'webgraph--page_meta'(d) {
    keys(d, ['url', 'status', 'bytes', 'truncated', 'meta'], 'page_meta');
    ok(isStr(d.url) && d.url.startsWith('http') && d.status === 200, 'page_meta: url/status');
    ok(isNum(d.bytes) && d.bytes > 0 && typeof d.truncated === 'boolean', 'page_meta: bytes/truncated');
    keys(d.meta, ['title', 'description', 'canonical', 'lang', 'og', 'twitter', 'jsonld_types', 'h1', 'h2'], 'page_meta.meta');
    ok(isStr(d.meta.title) && isStrOrNull(d.meta.description), 'page_meta: title/description');
    ok(isStrOrNull(d.meta.canonical) && isStrOrNull(d.meta.lang), 'page_meta: canonical/lang');
    ok(d.meta.og && typeof d.meta.og === 'object' && !Array.isArray(d.meta.og), 'page_meta: og');
    ok(d.meta.twitter && typeof d.meta.twitter === 'object' && !Array.isArray(d.meta.twitter), 'page_meta: twitter');
    ok(Array.isArray(d.meta.jsonld_types) && Array.isArray(d.meta.h1) && Array.isArray(d.meta.h2), 'page_meta: arrays');
  },

  'webgraph--fetch_markdown'(d) {
    keys(d, ['url', 'status', 'content_type', 'title', 'chars', 'truncated', 'markdown'], 'fetch_markdown');
    ok(isStr(d.url) && d.status === 200, 'fetch_markdown: url/status');
    ok(isStr(d.content_type) && d.content_type.includes('text/html'), 'fetch_markdown: content_type');
    ok(isStr(d.title) && isNum(d.chars) && d.chars > 0, 'fetch_markdown: title/chars');
    ok(typeof d.truncated === 'boolean' && isStr(d.markdown), 'fetch_markdown: truncated/markdown');
  },

  'webgraph--tech_fingerprint'(d) {
    keys(d, ['url', 'status', 'title', 'findings', 'inline_script_count', 'external_script_count'], 'tech_fingerprint');
    ok(isStr(d.url) && d.status === 200 && isStr(d.title), 'tech_fingerprint: base');
    ok(Array.isArray(d.findings), 'tech_fingerprint: findings');
    for (const f of d.findings) {
      keys(f, ['name', 'evidence'], 'tech_fingerprint finding');
      ok(isStr(f.name) && isStr(f.evidence), 'tech_fingerprint: finding shape');
    }
    ok(Number.isInteger(d.inline_script_count) && d.inline_script_count >= 0, 'tech_fingerprint: inline scripts');
    ok(Number.isInteger(d.external_script_count) && d.external_script_count >= 0, 'tech_fingerprint: external scripts');
  },

  'webgraph--well_known'(d) {
    keys(d, ['origin', 'present', 'probes'], 'well_known');
    ok(d.origin === 'https://example.com', 'well_known: origin');
    ok(Number.isInteger(d.present) && d.present >= 0 && d.present <= d.probes.length, 'well_known: present');
    const probes = nonEmpty(d.probes, 'well_known.probes');
    ok(probes.length === 12, 'well_known: 12 probes');
    for (const p of probes) {
      ok(isStr(p.path) && p.path.startsWith('/'), 'well_known probe: path');
      ok(p.status === null || Number.isInteger(p.status), 'well_known probe: status');
    }
  },

  'sitedata--sitemap'(d) {
    keys(d, ['url', 'kind', 'count', 'children', 'urls', 'lastmod'], 'sitemap');
    ok(isStr(d.url) && d.url.includes('sitemaps.org'), 'sitemap: url');
    ok(['sitemapindex', 'urlset', 'unknown'].includes(d.kind), 'sitemap: kind');
    ok(Number.isInteger(d.count) && d.count > 0, 'sitemap: count');
    ok(Array.isArray(d.children) && Array.isArray(d.urls), 'sitemap: lists');
    ok((d.kind === 'urlset' ? d.urls.length : d.children.length) > 0, 'sitemap: no entries');
    ok(isStrOrNull(d.lastmod), 'sitemap: lastmod');
  },

  'sitedata--robots'(d) {
    keys(d, ['url', 'groups', 'sitemaps', 'content_signal'], 'robots');
    ok(isStr(d.url), 'robots: url');
    const groups = nonEmpty(d.groups, 'robots.groups');
    for (const g of groups) {
      keys(g, ['agent', 'rules'], 'robots group');
      ok(typeof g.agent === 'string' && Array.isArray(g.rules), 'robots: group shape');
    }
    ok(groups.some((g) => g.rules.length > 0), 'robots: no rules');
    for (const r of groups.flatMap((g) => g.rules).slice(0, 5)) {
      keys(r, ['allow', 'path'], 'robots rule');
      ok(typeof r.allow === 'boolean' && typeof r.path === 'string', 'robots: rule shape');
    }
    ok(Array.isArray(d.sitemaps), 'robots: sitemaps');
    ok(isStrOrNull(d.content_signal), 'robots: content_signal');
  },

  'sitedata--rss'(d) {
    keys(d, ['url', 'kind', 'title', 'count', 'items'], 'rss');
    ok(isStr(d.url), 'rss: url');
    ok(d.kind === 'rss' || d.kind === 'atom', 'rss: kind');
    ok(isStrOrNull(d.title), 'rss: title');
    ok(Number.isInteger(d.count) && d.count > 0, 'rss: count');
    const items = nonEmpty(d.items, 'rss.items');
    ok(d.count >= items.length, 'rss: count/items');
    for (const it of items.slice(0, 3)) {
      ok(typeof it.title === 'string', 'rss item: title');
      ok(isOptStr(it.link) && isOptStr(it.date), 'rss item: link/date');
    }
  },

  'netintel--http_headers'(d) {
    keys(d, ['url', 'status', 'redirects', 'chain', 'server', 'content_type', 'cache_control', 'hsts', 'csp', 'x_frame_options', 'powered_by', 'edge', 'headers'], 'http_headers');
    ok(isStr(d.url) && d.url.startsWith('http') && d.status === 200, 'http_headers: url/status');
    ok(Number.isInteger(d.redirects) && d.redirects >= 0, 'http_headers: redirects');
    const chain = nonEmpty(d.chain, 'http_headers.chain');
    ok(chain.length === d.redirects + 1, 'http_headers: chain length');
    for (const h of chain) {
      keys(h, ['url', 'status', 'location'], 'http_headers hop');
      ok(isStr(h.url) && Number.isInteger(h.status) && isStrOrNull(h.location), 'http_headers: hop shape');
    }
    ok(isStrOrNull(d.server) && isStrOrNull(d.content_type) && isStrOrNull(d.cache_control), 'http_headers: server/cache fields');
    ok(isStrOrNull(d.hsts) && isStrOrNull(d.x_frame_options) && isStrOrNull(d.powered_by), 'http_headers: security/edge fields');
    ok(typeof d.csp === 'boolean', 'http_headers: csp');
    ok(Array.isArray(d.edge) && d.edge.every((e) => typeof e === 'string'), 'http_headers: edge');
    ok(d.headers && typeof d.headers === 'object' && !Array.isArray(d.headers), 'http_headers: headers');
  },

  'netintel--dns'(d) {
    keys(d, ['name', 'type', 'count', 'records'], 'dns');
    ok(d.name === 'example.com' && d.type === 'A', 'dns: echo');
    ok(Number.isInteger(d.count) && d.count > 0, 'dns: count');
    const records = nonEmpty(d.records, 'dns.records');
    ok(records.length === d.count, 'dns: count/records');
    ok(records.every((r) => isStr(r) && /^[0-9a-fA-F:.]+$/.test(r)), 'dns: records shape');
  },

  'compute--hash'(d) {
    keys(d, ['algorithm', 'input_chars', 'digest'], 'hash');
    ok(d.algorithm === 'sha256' && d.input_chars === 7, 'hash: echo');
    ok(d.digest === '1ec61fa3a6e16f516ce70b552630266c7cce263a5192b7637ad14e8a5ec74263', 'hash: sha256 digest');
  },

  'compute--uuid'(d) {
    keys(d, ['count', 'uuids'], 'uuid');
    ok(d.count === 2, 'uuid: count');
    const uuids = nonEmpty(d.uuids, 'uuid.uuids');
    ok(uuids.length === 2, 'uuid: length');
    ok(uuids.every((u) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u)), 'uuid: v4 format');
  },

  'openmeteo--forecast'(d) {
    keys(d, ['latitude', 'longitude', 'generationtime_ms', 'utc_offset_seconds', 'timezone', 'current', 'current_units'], 'forecast');
    ok(isNum(d.latitude) && isNum(d.longitude) && isNum(d.generationtime_ms), 'forecast: coords/timing');
    ok(isNum(d.utc_offset_seconds) && isStr(d.timezone), 'forecast: timezone');
    keys(d.current, ['time', 'interval', 'temperature_2m', 'relative_humidity_2m', 'wind_speed_10m'], 'forecast.current');
    ok(isStr(d.current.time) && isNum(d.current.temperature_2m) && isNum(d.current.relative_humidity_2m) && isNum(d.current.wind_speed_10m), 'forecast: current values');
    ok(d.current_units && typeof d.current_units === 'object' && isStr(d.current_units.temperature_2m), 'forecast: units');
  },

  'openmeteo--geocoding'(d) {
    const rows = nonEmpty(d, 'geocoding');
    ok(rows.length <= 3, 'geocoding: limit');
    for (const r of rows) {
      keys(r, ['id', 'name', 'latitude', 'longitude', 'country', 'country_code'], 'geocoding row');
      ok(Number.isInteger(r.id) && isStr(r.name) && isNum(r.latitude) && isNum(r.longitude), 'geocoding: row identity');
      ok(isStr(r.country) && /^[A-Z]{2}$/.test(r.country_code), 'geocoding: country');
      ok(isOptStr(r.admin1) && isOptNum(r.population) && (r.postcodes === undefined || Array.isArray(r.postcodes)), 'geocoding: optional fields');
    }
  },

  'wikipedia--search'(d) {
    const rows = nonEmpty(d, 'wikipedia');
    ok(rows.length <= 3, 'wikipedia: limit');
    for (const r of rows) {
      keys(r, ['pageid', 'title', 'snippet', 'wordcount'], 'wikipedia row');
      ok(Number.isInteger(r.pageid) && isStr(r.title), 'wikipedia: identity');
      ok(isOptStr(r.snippet) && Number.isInteger(r.wordcount), 'wikipedia: snippet/wordcount');
    }
  },

  'openalex--works-search'(d) {
    const rows = nonEmpty(d, 'openalex');
    ok(rows.length <= 3, 'openalex: limit');
    for (const r of rows) {
      keys(r, ['id', 'title', 'publication_year', 'cited_by_count', 'open_access', 'primary_location', 'doi'], 'openalex row');
      ok(isStr(r.id) && r.id.startsWith('https://openalex.org/'), 'openalex: id');
      ok(isStrOrNull(r.title), 'openalex: title');
      ok(r.authors === undefined || (Array.isArray(r.authors) && r.authors.every((a) => typeof a === 'string')), 'openalex: authors');
      ok(r.publication_year === null || Number.isInteger(r.publication_year), 'openalex: year');
      ok(Number.isInteger(r.cited_by_count), 'openalex: citations');
      ok(r.open_access === null || typeof r.open_access === 'object', 'openalex: open_access');
      ok(isStrOrNull(r.primary_location) && isStrOrNull(r.doi), 'openalex: location/doi');
    }
  },

  'crossref--works-search'(d) {
    keys(d, ['query', 'total', 'count', 'items'], 'crossref');
    ok(d.query === 'transformer architecture', 'crossref: query echo');
    ok(isNumOrNull(d.total) && Number.isInteger(d.count) && d.count > 0, 'crossref: total/count');
    const items = nonEmpty(d.items, 'crossref.items');
    ok(items.length === d.count, 'crossref: count/items');
    for (const it of items.slice(0, 3)) {
      keys(it, ['title', 'authors', 'year', 'type', 'doi', 'url'], 'crossref row');
      ok(isStrOrNull(it.title), 'crossref: title');
      ok(Array.isArray(it.authors) && it.authors.every((a) => typeof a === 'string'), 'crossref: authors');
      ok(it.year === null || Number.isInteger(it.year), 'crossref: year');
      ok(isStrOrNull(it.type) && isStrOrNull(it.doi) && isStrOrNull(it.url), 'crossref: type/doi/url');
    }
  },

  'openlibrary--search'(d) {
    const rows = nonEmpty(d, 'openlibrary');
    ok(rows.length <= 3, 'openlibrary: limit');
    for (const r of rows) {
      ok(isStr(r.key) && isStr(r.title), 'openlibrary: key/title');
      ok(r.author_name === undefined || (Array.isArray(r.author_name) && r.author_name.every((a) => typeof a === 'string')), 'openlibrary: authors');
      ok(isOptNum(r.first_publish_year) && isOptNum(r.cover_i) && isOptNum(r.edition_count), 'openlibrary: numbers');
    }
  },

  'hackernews--topstories'(d) {
    const ids = nonEmpty(d, 'topstories');
    ok(ids.length === 20, 'topstories: 20 ids');
    ok(ids.every((v) => Number.isInteger(v) && v > 0), 'topstories: ids shape');
  },

  'github--repo'(d) {
    keys(d, ['id', 'name', 'full_name', 'description', 'stargazers_count', 'forks_count', 'open_issues_count', 'license', 'topics', 'html_url', 'owner', 'cached'], 'github');
    ok(d.full_name === 'nodejs/node' && d.name === 'node' && Number.isInteger(d.id), 'github: identity');
    ok(isStrOrNull(d.description) && Number.isInteger(d.stargazers_count) && Number.isInteger(d.forks_count) && Number.isInteger(d.open_issues_count), 'github: counts');
    ok(isStrOrNull(d.license) && Array.isArray(d.topics) && isStr(d.html_url), 'github: license/topics/url');
    keys(d.owner, ['login', 'avatar_url'], 'github.owner');
    ok(d.owner.login === 'nodejs' && typeof d.owner.avatar_url === 'string', 'github: owner');
    ok(d.cached === false, 'github: cached flag');
  },

  'devto--articles'(d) {
    const rows = nonEmpty(d, 'devto');
    ok(rows.length <= 3, 'devto: limit');
    for (const r of rows) {
      keys(r, ['id', 'title', 'description', 'tags', 'url', 'published_at', 'reading_time_minutes'], 'devto row');
      ok(Number.isInteger(r.id) && isStr(r.title) && isStrOrNull(r.description), 'devto: id/title/description');
      ok(Array.isArray(r.tags) && isStr(r.url) && isStr(r.published_at) && isNum(r.reading_time_minutes), 'devto: tags/url/date/read');
    }
  },

  'frankfurter--latest'(d) {
    keys(d, ['base', 'date', 'rates'], 'frankfurter');
    ok(d.base === 'EUR', 'frankfurter: base');
    ok(/^\d{4}-\d{2}-\d{2}$/.test(d.date), 'frankfurter: date');
    keys(d.rates, ['USD', 'GBP'], 'frankfurter.rates');
    ok(isNum(d.rates.USD) && d.rates.USD > 0 && isNum(d.rates.GBP) && d.rates.GBP > 0, 'frankfurter: rates');
  },

  'coingecko--ping'(d) {
    keys(d, ['gecko_says'], 'coingecko ping');
    ok(isStr(d.gecko_says), 'coingecko ping: message');
  },

  'coingecko--simple-price'(d) {
    keys(d, ['bitcoin', 'ethereum'], 'coingecko price');
    for (const id of ['bitcoin', 'ethereum']) {
      keys(d[id], ['usd'], `coingecko price ${id}`);
      ok(isNum(d[id].usd) && d[id].usd > 0, `coingecko price ${id}: usd`);
    }
  },

  'binance--ticker-price'(d) {
    keys(d, ['symbol', 'price'], 'binance');
    ok(d.symbol === 'BTCUSDT' && isNum(d.price) && d.price > 0, 'binance: ticker');
  },

  'coinbase--spot-price'(d) {
    keys(d, ['base', 'currency', 'amount'], 'coinbase');
    ok(d.base === 'BTC' && d.currency === 'USD' && isNum(d.amount) && d.amount > 0, 'coinbase: spot');
  },

  'nominatim--search'(d) {
    const rows = nonEmpty(d, 'nominatim');
    ok(rows.length <= 3, 'nominatim: limit');
    for (const r of rows) {
      keys(r, ['place_id', 'licence', 'osm_type', 'osm_id', 'lat', 'lon', 'display_name', 'class', 'type', 'importance'], 'nominatim row');
      ok(Number.isInteger(r.place_id) && isStr(r.licence) && isStr(r.osm_type) && isNum(Number(r.osm_id)), 'nominatim: ids');
      ok(isStr(r.lat) && isNum(Number(r.lat)) && isStr(r.lon) && isNum(Number(r.lon)), 'nominatim: coords');
      ok(isStr(r.display_name) && isStr(r.class) && isStr(r.type) && isNum(r.importance), 'nominatim: place/importance');
    }
  },

  'httpbin--get'(d) {
    keys(d, ['origin', 'url', 'headers', 'args'], 'httpbin');
    ok(isStr(d.origin) && isStr(d.url) && d.url.includes('httpbin.org/get'), 'httpbin: origin/url');
    ok(d.headers && typeof d.headers === 'object' && !Array.isArray(d.headers), 'httpbin: headers');
    ok(d.args && typeof d.args === 'object' && !Array.isArray(d.args), 'httpbin: args');
  },

  'dictionaryapi--define'(d) {
    const entries = nonEmpty(d, 'dictionaryapi');
    ok(entries.length <= 5, 'dictionaryapi: limit');
    const entry = entries[0];
    keys(entry, ['word', 'phonetics', 'meanings'], 'dictionaryapi entry');
    ok(entry.word === 'serendipity' && Array.isArray(entry.phonetics), 'dictionaryapi: word/phonetics');
    const meanings = nonEmpty(entry.meanings, 'dictionaryapi.meanings');
    for (const m of meanings) {
      keys(m, ['partOfSpeech', 'definitions'], 'dictionaryapi meaning');
      ok(isStr(m.partOfSpeech), 'dictionaryapi: partOfSpeech');
      const defs = nonEmpty(m.definitions, 'dictionaryapi.definitions');
      for (const df of defs) {
        ok(isStr(df.definition), 'dictionaryapi: definition');
        ok(isOptStr(df.example), 'dictionaryapi: example');
        ok(df.synonyms === undefined || Array.isArray(df.synonyms), 'dictionaryapi: synonyms');
        ok(df.antonyms === undefined || Array.isArray(df.antonyms), 'dictionaryapi: antonyms');
      }
    }
  },

  'genderize--predict'(d) {
    keys(d, ['name', 'gender', 'probability', 'count'], 'genderize');
    ok(d.name === 'alex' && isStr(d.gender), 'genderize: name/gender');
    ok(isNum(d.probability) && d.probability >= 0 && d.probability <= 1, 'genderize: probability');
    ok(Number.isInteger(d.count) && d.count > 0, 'genderize: count');
  },

  'nationalize--predict'(d) {
    keys(d, ['name', 'country'], 'nationalize');
    ok(d.name === 'alex', 'nationalize: name');
    const countries = nonEmpty(d.country, 'nationalize.country');
    ok(countries.length <= 5, 'nationalize: top 5');
    for (const c of countries) {
      keys(c, ['country_id', 'probability'], 'nationalize row');
      ok(/^[A-Z]{2}$/.test(c.country_id) && isNum(c.probability), 'nationalize: row shape');
    }
  },

  'defillama-free--protocols'(d) {
    keys(d, ['count', 'top'], 'defillama');
    ok(Number.isInteger(d.count) && d.count > 0, 'defillama: count');
    const top = nonEmpty(d.top, 'defillama.top');
    ok(top.length === Math.min(20, d.count), 'defillama: top 20');
    ok(d.count >= top.length, 'defillama: count/top');
    keys(top[0], ['id', 'name', 'symbol', 'tvl', 'chain', 'chains', 'category', 'url'], 'defillama row');
    for (const p of top) {
      ok(isStr(p.id) && isStr(p.name) && isNum(p.tvl), 'defillama: core');
      ok(p.chains === undefined || Array.isArray(p.chains), 'defillama: chains');
      ok(isOptStr(p.symbol) && isOptStr(p.chain) && isOptStr(p.category) && isOptStr(p.url), 'defillama: fields');
    }
  },

  'youtube--video-metadata'(d) {
    keys(d, ['url', 'title', 'author', 'author_url', 'thumbnail', 'html', 'width', 'height', 'provider'], 'youtube video');
    ok(d.url === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube video: url echo');
    ok(isStr(d.title) && isStr(d.author), 'youtube video: title/author');
    ok(isStr(d.thumbnail) && isStr(d.html), 'youtube video: thumbnail/html');
    ok(isNum(d.width) && isNum(d.height) && isStr(d.provider), 'youtube video: dims/provider');
  },

  'youtube--channel-uploads'(d) {
    keys(d, ['channel_id', 'count', 'videos'], 'youtube channel');
    ok(d.channel_id === 'UCBa659QWEk1AI4Tg--mrJ2A', 'youtube channel: id');
    ok(Number.isInteger(d.count) && d.count > 0, 'youtube channel: count');
    const videos = nonEmpty(d.videos, 'youtube channel.videos');
    ok(videos.length === d.count, 'youtube channel: count/videos');
    for (const v of videos.slice(0, 3)) {
      keys(v, ['title', 'url', 'published', 'views'], 'youtube video row');
      ok(isStr(v.title) && isStr(v.url) && isStr(v.published), 'youtube video row: shape');
      ok(v.views === null || Number.isInteger(v.views), 'youtube video row: views');
    }
  },

  'tiktok--oembed'(d) {
    keys(d, ['url', 'title', 'author', 'author_url', 'thumbnail', 'html', 'width', 'height', 'provider'], 'tiktok');
    ok(d.url === 'https://www.tiktok.com/@scout2015/video/6718335390845095173', 'tiktok: url echo');
    ok(isStr(d.html) && isNum(d.width) && isNum(d.height), 'tiktok: embed/dims');
    ok(isStr(d.provider), 'tiktok: provider');
    ok(isStrOrNull(d.title) && isStrOrNull(d.author) && isStrOrNull(d.author_url) && isStrOrNull(d.thumbnail), 'tiktok: nullable metadata');
  },

  'vimeo--oembed'(d) {
    keys(d, ['url', 'title', 'author', 'author_url', 'thumbnail', 'html', 'width', 'height', 'provider'], 'vimeo');
    ok(d.url === 'https://vimeo.com/76979871', 'vimeo: url echo');
    ok(isStr(d.title) && isStr(d.author), 'vimeo: title/author');
    ok(isStr(d.thumbnail) && isStr(d.html), 'vimeo: thumbnail/html');
    ok(isNum(d.width) && isNum(d.height) && isStr(d.provider), 'vimeo: dims/provider');
  },

  'dailymotion--videos'(d) {
    keys(d, ['count', 'videos'], 'dailymotion');
    ok(Number.isInteger(d.count) && d.count > 0 && d.count <= 3, 'dailymotion: count');
    const videos = nonEmpty(d.videos, 'dailymotion.videos');
    ok(videos.length === d.count, 'dailymotion: count/videos');
    for (const v of videos) {
      keys(v, ['id', 'title', 'url', 'duration_s', 'views', 'created'], 'dailymotion row');
      ok(isStr(v.id) && typeof v.title === 'string' && isStr(v.url), 'dailymotion: identity');
      ok(isNumOrNull(v.duration_s) && isNumOrNull(v.views) && isNumOrNull(v.created), 'dailymotion: metrics');
    }
  },

  'hackernews--search'(d) {
    keys(d, ['query', 'total', 'hits'], 'hn search');
    ok(d.query === 'openai' && isNum(d.total) && d.total > 0, 'hn search: query/total');
    const hits = nonEmpty(d.hits, 'hn search.hits');
    ok(hits.length <= 3, 'hn search: limit');
    for (const h of hits) {
      keys(h, ['title', 'url', 'points', 'author', 'created', 'comments'], 'hn search row');
      ok(isStr(h.title) && isStrOrNull(h.url), 'hn search: title/url');
      ok(isNumOrNull(h.points) && isStr(h.author) && isStr(h.created) && isNumOrNull(h.comments), 'hn search: row metrics');
    }
  },

  'mastodon--tag-timeline'(d) {
    keys(d, ['instance', 'tag', 'count', 'posts'], 'mastodon');
    ok(d.instance === 'mastodon.social' && d.tag === 'mastodon', 'mastodon: echo');
    ok(Number.isInteger(d.count) && d.count > 0 && d.count <= 3, 'mastodon: count');
    const posts = nonEmpty(d.posts, 'mastodon.posts');
    ok(posts.length === d.count, 'mastodon: count/posts');
    for (const p of posts) {
      keys(p, ['id', 'url', 'author', 'created', 'text', 'boosts', 'favourites'], 'mastodon row');
      ok(isStr(p.id) && isStrOrNull(p.url) && isStr(p.author) && isStr(p.created), 'mastodon: identity');
      ok(typeof p.text === 'string' && isNum(p.boosts) && isNum(p.favourites), 'mastodon: text/counts');
    }
  },

  'lemmy--communities'(d) {
    keys(d, ['instance', 'count', 'communities'], 'lemmy');
    ok(d.instance === 'lemmy.world', 'lemmy: instance');
    ok(Number.isInteger(d.count) && d.count > 0 && d.count <= 3, 'lemmy: count');
    const communities = nonEmpty(d.communities, 'lemmy.communities');
    ok(communities.length === d.count, 'lemmy: count/communities');
    for (const c of communities) {
      keys(c, ['name', 'title', 'url', 'subscribers', 'posts'], 'lemmy row');
      ok(isStr(c.name) && isStr(c.title) && isStr(c.url), 'lemmy: identity');
      ok(isNum(c.subscribers) && isNum(c.posts), 'lemmy: counts');
    }
  },

  'peertube--videos'(d) {
    keys(d, ['instance', 'count', 'videos'], 'peertube');
    ok(d.instance === 'framatube.org', 'peertube: instance');
    ok(Number.isInteger(d.count) && d.count > 0 && d.count <= 3, 'peertube: count');
    const videos = nonEmpty(d.videos, 'peertube.videos');
    ok(videos.length === d.count, 'peertube: count/videos');
    for (const v of videos) {
      keys(v, ['name', 'url', 'duration_s', 'views', 'channel', 'published'], 'peertube row');
      ok(isStr(v.name) && isStr(v.url) && isStr(v.published), 'peertube: identity');
      ok(isNumOrNull(v.duration_s) && isNumOrNull(v.views) && isStrOrNull(v.channel), 'peertube: metrics');
    }
  },

  'openverse--images'(d) {
    keys(d, ['query', 'total', 'images'], 'openverse');
    ok(d.query === 'cat' && isNumOrNull(d.total), 'openverse: query/total');
    const images = nonEmpty(d.images, 'openverse.images');
    ok(images.length <= 3, 'openverse: limit');
    for (const i of images) {
      keys(i, ['title', 'creator', 'licence', 'url', 'thumbnail', 'width', 'height'], 'openverse row');
      ok(isStr(i.url) && isStr(i.thumbnail), 'openverse: urls');
      ok(isStrOrNull(i.title) && isStrOrNull(i.creator) && isStrOrNull(i.licence), 'openverse: metadata');
      ok(isNumOrNull(i.width) && isNumOrNull(i.height), 'openverse: dims');
    }
  },

  'jina--reader'(d) {
    keys(d, ['url', 'chars', 'truncated', 'markdown'], 'jina');
    ok(isStr(d.url) && d.url.startsWith('https://r.jina.ai/'), 'jina: url');
    ok(Number.isInteger(d.chars) && d.chars > 0, 'jina: chars');
    ok(typeof d.truncated === 'boolean' && isStr(d.markdown), 'jina: truncated/markdown');
    ok(d.chars >= d.markdown.length, 'jina: chars/markdown');
  },

  'arbeitnow--jobs'(d) {
    keys(d, ['source_total', 'matched', 'jobs'], 'arbeitnow');
    ok(Number.isInteger(d.source_total) && d.source_total > 0, 'arbeitnow: source_total');
    ok(Number.isInteger(d.matched) && d.matched > 0 && d.matched <= d.source_total, 'arbeitnow: matched');
    const jobs = nonEmpty(d.jobs, 'arbeitnow.jobs');
    ok(jobs.length <= 3, 'arbeitnow: limit');
    for (const j of jobs) {
      keys(j, ['title', 'company', 'location', 'remote', 'tags', 'url', 'created'], 'arbeitnow row');
      ok(isStr(j.title) && isStr(j.company) && isStr(j.url), 'arbeitnow: identity');
      ok(isStrOrNull(j.location) && typeof j.remote === 'boolean' && Array.isArray(j.tags) && isNum(j.created), 'arbeitnow: fields');
    }
  },

  'sec-edgar--company-facts'(d) {
    keys(d, ['cik', 'entity', 'taxonomies', 'sample_tags'], 'sec-edgar');
    ok(d.cik === '0000320193' && isStr(d.entity) && d.entity.includes('Apple'), 'sec-edgar: identity');
    const taxonomies = d.taxonomies;
    ok(taxonomies && typeof taxonomies === 'object' && !Array.isArray(taxonomies) && Object.keys(taxonomies).length > 0, 'sec-edgar: taxonomies');
    ok(Object.values(taxonomies).every((v) => Number.isInteger(v) && v > 0), 'sec-edgar: taxonomy counts');
    const tags = nonEmpty(d.sample_tags, 'sec-edgar.sample_tags');
    ok(tags.every((t) => isStr(t)), 'sec-edgar: sample_tags');
  },

  'tranco--rank'(d) {
    keys(d, ['domain', 'rank', 'lists'], 'tranco');
    ok(d.domain === 'example.com', 'tranco: domain');
    ok(Number.isInteger(d.rank) && d.rank > 0, 'tranco: rank');
    const lists = nonEmpty(d.lists, 'tranco.lists');
    for (const l of lists) {
      keys(l, ['date', 'rank'], 'tranco list');
      ok(/^\d{4}-\d{2}-\d{2}$/.test(l.date) && Number.isInteger(l.rank) && l.rank > 0, 'tranco list: shape');
    }
  },

  'vies--vat-check'(d) {
    keys(d, ['country', 'vat', 'valid', 'name', 'address', 'request_date'], 'vies');
    ok(d.country === 'DE' && d.vat === 'DE123456789', 'vies: echo');
    ok(typeof d.valid === 'boolean', 'vies: valid boolean');
    ok(isOptStr(d.name) && isOptStr(d.address) && isOptStr(d.request_date), 'vies: fields');
  },

  'yahoo-finance-free--chart'(d) {
    keys(d, ['symbol', 'currency', 'exchange', 'points'], 'yahoo');
    ok(d.symbol === 'AAPL' && isStr(d.currency) && isStrOrNull(d.exchange), 'yahoo: meta');
    const points = nonEmpty(d.points, 'yahoo.points');
    for (const p of points) {
      keys(p, ['date', 'close'], 'yahoo point');
      ok(/^\d{4}-\d{2}-\d{2}$/.test(p.date) && isNum(p.close), 'yahoo point: shape');
    }
  },

  'pollinations--image'(d) {
    keys(d, ['prompt', 'url', 'image', 'note'], 'pollinations');
    ok(d.prompt === 'a red cube on white' && d.url.startsWith('https://image.pollinations.ai/prompt/'), 'pollinations: prompt/url');
    keys(d.image, ['content_type', 'bytes', 'elapsed_ms', 'width', 'height'], 'pollinations.image');
    ok(d.image.content_type.startsWith('image/') && Number.isInteger(d.image.bytes) && d.image.bytes > 0, 'pollinations: image bytes/type');
    ok(isNum(d.image.elapsed_ms) && d.image.width === 128 && d.image.height === 128, 'pollinations: dims/timing');
    ok(isStr(d.note), 'pollinations: note');
  },

  'openrouter-models--list'(d) {
    keys(d, ['total_models', 'free_models', 'models'], 'openrouter');
    ok(Number.isInteger(d.total_models) && d.total_models > 0, 'openrouter: total_models');
    ok(Number.isInteger(d.free_models) && d.free_models > 0 && d.free_models <= d.total_models, 'openrouter: free_models');
    const models = nonEmpty(d.models, 'openrouter.models');
    ok(models.length <= 3, 'openrouter: limit');
    for (const m of models) {
      keys(m, ['id', 'name', 'context_length', 'modality', 'pricing'], 'openrouter row');
      ok(isStr(m.id) && isStr(m.name), 'openrouter: id/name');
      ok(isNumOrNull(m.context_length) && isStrOrNull(m.modality), 'openrouter: context/modality');
      if (m.pricing !== null) {
        keys(m.pricing, ['prompt', 'completion'], 'openrouter pricing');
        ok(typeof m.pricing.prompt === 'string' || isNum(m.pricing.prompt), 'openrouter: prompt price');
        ok(typeof m.pricing.completion === 'string' || isNum(m.pricing.completion), 'openrouter: completion price');
      }
    }
  },
};

// Guard against a catalog change silently dropping an endpoint from the smoke run.
const catalogIds = ENDPOINTS.map((e) => e.id).sort();
const callIds = calls.map(([id]) => id).sort();
const checkIds = Object.keys(checks).sort();
ok(calls.length === catalogIds.length && JSON.stringify(callIds) === JSON.stringify(catalogIds), 'calls cover every catalog endpoint');
ok(JSON.stringify(checkIds) === JSON.stringify(catalogIds), 'checks cover every catalog endpoint');

const server = createServer();
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const base = `http://127.0.0.1:${server.address().port}`;
const REQUEST_TIMEOUT_MS = 30_000;

async function run(id, input) {
  const res = await fetch(`${base}/v1/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: id, input }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => null);
  ok(res.status === 200, `/v1/run status ${res.status}${body?.error ? ` (${body.error.code}: ${body.error.message})` : ''}`);
  ok(body?.ok === true, '/v1/run ok envelope');
  ok(body?.endpoint === id, '/v1/run endpoint echo');
  ok(body?.data !== null && typeof body?.data === 'object', '/v1/run data object');
  checks[id](body.data);
}

const failures = [];
try {
  for (const [id, input] of calls) {
    try {
      await run(id, input);
    } catch (e) {
      failures.push(`${id}: ${e.message}`);
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}

if (failures.length) {
  console.error(`FAIL (${failures.length}):\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`${n} ok`);
