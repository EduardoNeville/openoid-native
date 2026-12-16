import { fetchDoc, ToolError } from './tools.mjs';
import { lruCache, singleFlight } from './cache.mjs';

// ---------------------------------------------------------------- providers
export const FREE_PROVIDERS = [
  {
    id: 'openmeteo',
    name: 'Open-Meteo',
    description: 'Free weather forecast and geocoding APIs with 10,000 requests per day per IP, no API key required.',
    url: 'https://open-meteo.com',
    docs_url: 'https://open-meteo.com/en/docs',
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia',
    description: 'Search Wikipedia articles via the MediaWiki API with no authentication required.',
    url: 'https://www.wikipedia.org',
    docs_url: 'https://www.mediawiki.org/wiki/API:Search',
  },
  {
    id: 'openalex',
    name: 'OpenAlex',
    description: 'Open scholarly metadata for papers, authors, and institutions with a shared free tier.',
    url: 'https://openalex.org',
    docs_url: 'https://docs.openalex.org',
  },
  {
    // arXiv was the original choice here: correct data, but 14-30 s per query makes it
    // a bad marketplace endpoint. Crossref answers the same need in ~2.8 s.
    id: 'crossref',
    name: 'Crossref',
    description: 'Search 150M+ scholarly records for titles, authors, DOIs and publication years.',
    url: 'https://www.crossref.org',
    docs_url: 'https://api.crossref.org/swagger-ui/index.html',
  },
  {
    id: 'openlibrary',
    name: 'Open Library',
    description: 'Book search covering millions of titles with cover images, authors, and publish years.',
    url: 'https://openlibrary.org',
    docs_url: 'https://openlibrary.org/developers/api',
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    description: 'Top stories and item details from the Firebase-backed Hacker News API.',
    url: 'https://news.ycombinator.com',
    docs_url: 'https://github.com/HackerNews/API',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Public repository metadata via the unauthenticated GitHub REST API (60 requests per hour).',
    url: 'https://github.com',
    docs_url: 'https://docs.github.com/en/rest',
  },
  {
    id: 'devto',
    name: 'dev.to',
    description: 'Latest articles from the developer community platform with tags and reading time.',
    url: 'https://dev.to',
    docs_url: 'https://developers.forem.com/api',
  },
  {
    id: 'frankfurter',
    name: 'Frankfurter',
    description: 'Latest foreign exchange rates from the European Central Bank with no API key needed.',
    url: 'https://api.frankfurter.dev',
    docs_url: 'https://www.frankfurter.app/docs',
  },
  {
    id: 'coingecko',
    name: 'CoinGecko',
    description: 'Cryptocurrency prices and health checks via the demo tier (10–30 requests per minute).',
    url: 'https://www.coingecko.com',
    docs_url: 'https://www.coingecko.com/en/api/documentation',
  },
  {
    id: 'binance',
    name: 'Binance',
    description: 'Real-time spot prices for any trading pair via the public Binance API (1200 requests per minute).',
    url: 'https://www.binance.com',
    docs_url: 'https://binance-docs.github.io/apidocs/spot/en',
  },
  {
    id: 'coinbase',
    name: 'Coinbase',
    description: 'Spot prices for crypto-fiat pairs via the public Coinbase API (10 requests per second).',
    url: 'https://www.coinbase.com',
    docs_url: 'https://docs.cloud.coinbase.com/exchange/reference',
  },
  {
    id: 'nominatim',
    name: 'Nominatim (OpenStreetMap)',
    description: 'Geocode place names to coordinates with a strict one request per second limit and mandatory User-Agent.',
    url: 'https://nominatim.openstreetmap.org',
    docs_url: 'https://nominatim.org/release-docs/latest/api/Search/',
  },
  {
    id: 'httpbin',
    name: 'httpbin',
    description: 'HTTP request and response debugging service that echoes headers, IP, and query parameters.',
    url: 'https://httpbin.org',
    docs_url: 'https://httpbin.org',
  },
  {
    id: 'dictionaryapi',
    name: 'Dictionary API',
    description: 'Word definitions, phonetics, audio, examples, and synonyms from Wiktionary data.',
    url: 'https://api.dictionaryapi.dev',
    docs_url: 'https://dictionaryapi.dev',
  },
  {
    id: 'genderize',
    name: 'Genderize.io',
    description: 'Gender probability predictions for a given name on a shared free tier that rate limits callers.',
    url: 'https://genderize.io',
    docs_url: 'https://genderize.io',
  },
  {
    id: 'nationalize',
    name: 'Nationalize.io',
    description: 'Country probability predictions for a given name on a shared free tier that rate limits callers.',
    url: 'https://nationalize.io',
    docs_url: 'https://nationalize.io',
  },
  {
    id: 'defillama-free',
    name: 'DefiLlama',
    description: 'DeFi protocol listings with TVL, chains, and descriptions from the community-run API.',
    url: 'https://defillama.com',
    docs_url: 'https://defillama.com/docs/api',
  },
];

// ---------------------------------------------------------------- rate limiting helpers
const nominatimLastCall = { ts: 0 };
async function nominatimRateLimit() {
  const now = Date.now();
  const elapsed = now - nominatimLastCall.ts;
  if (elapsed < 1000) {
    throw new ToolError('rate_limited', 'Nominatim allows only 1 request per second');
  }
  nominatimLastCall.ts = now;
}

// Per-repo LRU cache: 100 entries (~1 KB parsed metadata each) with a 10-minute TTL.
// Concurrent requests for the same repo share one upstream fetch.
const GITHUB_CACHE_MAX = 100;
const GITHUB_CACHE_TTL = 10 * 60 * 1000;
const githubCache = lruCache(GITHUB_CACHE_MAX);
const githubFlight = singleFlight();

// One guarded parse for every parser below: an HTML error page, a truncated body
// or an {"error":...} envelope must become a typed upstream_error, never a raw
// SyntaxError or a TypeError deep inside a mapper.
function parseJson(text, label = 'upstream') {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const head = String(text).trim().slice(0, 60).replace(/\s+/g, ' ');
    throw new ToolError('upstream_error', `${label} returned a non-JSON body: ${head}`);
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.error) {
    throw new ToolError('upstream_error', `${label} error: ${String(parsed.error).slice(0, 120)}`);
  }
  return parsed;
}

function parseWikipediaSearch(json) {
  const data = parseJson(json);
  const results = data.query?.search || [];
  return results.slice(0, 20).map((r) => ({
    pageid: r.pageid,
    title: r.title,
    snippet: r.snippet?.replace(/<[^>]+>/g, ''),
    wordcount: r.wordcount,
  }));
}

function parseOpenLibrary(json) {
  const data = parseJson(json);
  const docs = data.docs || [];
  return docs.slice(0, 20).map((d) => ({
    key: d.key,
    title: d.title,
    author_name: d.author_name?.slice(0, 5),
    first_publish_year: d.first_publish_year,
    cover_i: d.cover_i,
    edition_count: d.edition_count,
  }));
}

function parseHackerNewsTopstories(json) {
  const ids = parseJson(json);
  return ids.slice(0, 20);
}

function parseDevTo(json) {
  const data = parseJson(json);
  return data.slice(0, 20).map((a) => ({
    id: a.id,
    title: a.title,
    description: a.description,
    tags: a.tag_list,
    url: a.url,
    published_at: a.published_at,
    reading_time_minutes: a.reading_time_minutes,
  }));
}

// A 200 with the wrong shape is still a failure: an unknown symbol or id must be
// reported, not returned as an empty object the caller can mistake for data.
function requireShape(cond, label, code = 'not_found') {
  if (!cond) throw new ToolError(code, `${label} did not return a usable record`);
}

function parseGitHubRepo(json) {
  const data = parseJson(json);
  requireShape(!!data.full_name, 'GitHub repository');
  return {
    id: data.id,
    name: data.name,
    full_name: data.full_name,
    description: data.description,
    stargazers_count: data.stargazers_count,
    forks_count: data.forks_count,
    open_issues_count: data.open_issues_count,
    license: data.license?.spdx_id,
    topics: data.topics,
    html_url: data.html_url,
    owner: { login: data.owner?.login, avatar_url: data.owner?.avatar_url },
  };
}

function parseNominatim(json) {
  const data = parseJson(json, 'Nominatim');
  // Nominatim answers with an array for json/jsonv2 and with an object for
  // geojson/xml/errors. Previously that surfaced as `data.slice is not a function`.
  if (!Array.isArray(data)) {
    throw new ToolError('upstream_error', `Nominatim returned ${typeof data} where a result array was expected — request format json or jsonv2`);
  }
  return data.slice(0, 20).map((r) => ({
    place_id: r.place_id,
    licence: r.licence,
    osm_type: r.osm_type,
    osm_id: r.osm_id,
    lat: r.lat,
    lon: r.lon,
    display_name: r.display_name,
    class: r.class,
    type: r.type,
    importance: r.importance,
  }));
}

function parseOpenMeteoForecast(json) {
  const data = parseJson(json);
  return {
    latitude: data.latitude,
    longitude: data.longitude,
    generationtime_ms: data.generationtime_ms,
    utc_offset_seconds: data.utc_offset_seconds,
    timezone: data.timezone,
    current: data.current,
    current_units: data.current_units,
  };
}

function parseOpenMeteoGeocoding(json) {
  const data = parseJson(json);
  const results = data.results || [];
  return results.slice(0, 20).map((r) => ({
    id: r.id,
    name: r.name,
    latitude: r.latitude,
    longitude: r.longitude,
    country: r.country,
    country_code: r.country_code,
    admin1: r.admin1,
    timezone: r.timezone,
    population: r.population,
    postcodes: r.postcodes,
  }));
}

function parseFrankfurter(json) {
  const data = parseJson(json);
  requireShape(data.rates && Object.keys(data.rates).length > 0, 'Frankfurter', 'invalid_input');
  return {
    base: data.base,
    date: data.date,
    rates: data.rates,
  };
}

function parseCoinGeckoPing(json) {
  const data = parseJson(json);
  return { gecko_says: data.gecko_says };
}

function parseCoinGeckoSimplePrice(json) {
  const data = parseJson(json);
  requireShape(data && Object.keys(data).length > 0, 'CoinGecko');
  return data;
}

function parseBinanceTicker(json) {
  const data = parseJson(json);
  requireShape(data.symbol && Number(data.price) > 0, 'Binance');
  return { symbol: data.symbol, price: Number(data.price) };
}

function parseCoinbaseSpot(json) {
  const data = parseJson(json);
  requireShape(data?.data?.amount && Number(data.data.amount) > 0, 'Coinbase');
  return {
    base: data.data.base,
    currency: data.data.currency,
    amount: Number(data.data.amount),
  };
}

function parseDictionaryApi(json) {
  const data = parseJson(json);
  return data.slice(0, 5).map((entry) => ({
    word: entry.word,
    phonetics: entry.phonetics?.slice(0, 3).map((p) => ({ text: p.text, audio: p.audio })),
    meanings: entry.meanings?.slice(0, 3).map((m) => ({
      partOfSpeech: m.partOfSpeech,
      definitions: m.definitions?.slice(0, 3).map((d) => ({
        definition: d.definition,
        example: d.example,
        synonyms: d.synonyms?.slice(0, 5),
        antonyms: d.antonyms?.slice(0, 5),
      })),
    })),
  }));
}

function parseGenderize(json) {
  const data = parseJson(json);
  return {
    name: data.name,
    gender: data.gender,
    probability: data.probability,
    count: data.count,
  };
}

function parseNationalize(json) {
  const data = parseJson(json);
  return {
    name: data.name,
    country: data.country?.slice(0, 5).map((c) => ({ country_id: c.country_id, probability: c.probability })),
  };
}

function parseHttpbin(json) {
  const data = parseJson(json);
  return {
    origin: data.origin,
    url: data.url,
    headers: data.headers,
    args: data.args,
  };
}

function parseDefiLlama(json) {
  const data = parseJson(json);
  const sorted = [...data].sort((a, b) => (b.tvl || 0) - (a.tvl || 0));
  const top = sorted.slice(0, 20).map((p) => ({
    id: p.id,
    name: p.name,
    symbol: p.symbol,
    tvl: p.tvl,
    chain: p.chain,
    chains: p.chains?.slice(0, 5),
    category: p.category,
    url: p.url,
  }));
  return { count: data.length, top };
}

function parseOpenAlex(json) {
  const data = parseJson(json);
  const results = data.results || [];
  return results.slice(0, 20).map((w) => ({
    id: w.id,
    title: w.title,
    authors: w.authorships?.slice(0, 5).map((a) => a.author?.display_name).filter(Boolean),
    publication_year: w.publication_year,
    cited_by_count: w.cited_by_count,
    open_access: w.open_access,
    primary_location: w.primary_location?.source?.display_name,
    doi: w.doi,
  }));
}

// ---------------------------------------------------------------- handlers
export const FREE_HANDLERS = {
  async 'openmeteo--forecast'({ latitude, longitude, current = 'temperature_2m,relative_humidity_2m,wind_speed_10m' }) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(latitude)}&longitude=${encodeURIComponent(longitude)}&current=${encodeURIComponent(current)}`;
    const doc = await fetchDoc(url);
    return parseOpenMeteoForecast(doc.text);
  },

  async 'openmeteo--geocoding'({ name, count = 10, language = 'en', format = 'json' }) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=${Math.min(20, Math.max(1, Number(count)))}&language=${encodeURIComponent(language)}&format=${encodeURIComponent(format)}`;
    const doc = await fetchDoc(url);
    return parseOpenMeteoGeocoding(doc.text);
  },

  async 'wikipedia--search'({ q, limit = 20 }) {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=${Math.min(50, Math.max(1, Number(limit)))}&format=json`;
    const doc = await fetchDoc(url);
    return parseWikipediaSearch(doc.text);
  },

  async 'openalex--works-search'({ q, per_page = 20 }) {
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=${Math.min(50, Math.max(1, Number(per_page)))}`;
    const doc = await fetchDoc(url);
    return parseOpenAlex(doc.text);
  },

  async 'crossref--works-search'({ q, rows = 10 }) {
    const n = Math.min(20, Math.max(1, Number(rows)));
    const url = `https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=${n}&select=title,author,issued,DOI,URL,type`;
    const doc = await fetchDoc(url, { accept: 'application/json', timeoutMs: 15_000 });
    let parsed;
    try {
      parsed = JSON.parse(doc.text);
    } catch {
      throw new ToolError('upstream_invalid', 'Crossref returned a non-JSON body');
    }
    const items = (parsed?.message?.items || []).map((w) => ({
      title: (w.title || [])[0] || null,
      authors: (w.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).slice(0, 6),
      year: w.issued?.['date-parts']?.[0]?.[0] ?? null,
      type: w.type ?? null,
      doi: w.DOI ?? null,
      url: w.URL ?? null,
    }));
    return { query: q, total: parsed?.message?.['total-results'] ?? null, count: items.length, items };
  },

  async 'openlibrary--search'({ q, limit = 20 }) {
    const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=${Math.min(100, Math.max(1, Number(limit)))}`;
    const doc = await fetchDoc(url);
    return parseOpenLibrary(doc.text);
  },

  async 'hackernews--topstories'({}) {
    const url = 'https://hacker-news.firebaseio.com/v0/topstories.json';
    const doc = await fetchDoc(url);
    return parseHackerNewsTopstories(doc.text);
  },

  async 'github--repo'({ owner, repo }) {
    // encodeURIComponent leaves ".." intact, which escaped /repos/ into /search.
    for (const [field, value] of [['owner', owner], ['repo', repo]]) {
      if (!/^[A-Za-z0-9._-]+$/.test(String(value)) || /^\.{1,2}$/.test(String(value))) {
        throw new ToolError('invalid_input', `${field} must be a GitHub name (letters, digits, dot, dash, underscore)`);
      }
    }
    const cacheKey = `${owner}/${repo}`;
    const hit = githubCache.get(cacheKey);
    if (hit && hit.expires > Date.now()) {
      return { ...hit.data, cached: true };
    }
    const parsed = await githubFlight(cacheKey, async () => {
      const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const doc = await fetchDoc(url);
      const repoData = parseGitHubRepo(doc.text);
      githubCache.set(cacheKey, { data: repoData, expires: Date.now() + GITHUB_CACHE_TTL });
      return repoData;
    });
    return { ...parsed, cached: false };
  },

  async 'devto--articles'({ tag, per_page = 20 }) {
    let url = `https://dev.to/api/articles?per_page=${Math.min(100, Math.max(1, Number(per_page)))}`;
    if (tag) url += `&tag=${encodeURIComponent(tag)}`;
    const doc = await fetchDoc(url);
    return parseDevTo(doc.text);
  },

  async 'frankfurter--latest'({ base = 'EUR', symbols }) {
    let url = `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(base)}`;
    if (symbols) url += `&symbols=${encodeURIComponent(symbols)}`;
    const doc = await fetchDoc(url);
    return parseFrankfurter(doc.text);
  },

  async 'coingecko--ping'({}) {
    const url = 'https://api.coingecko.com/api/v3/ping';
    const doc = await fetchDoc(url);
    return parseCoinGeckoPing(doc.text);
  },

  async 'coingecko--simple-price'({ ids, vs_currencies = 'usd' }) {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=${encodeURIComponent(vs_currencies)}`;
    const doc = await fetchDoc(url);
    return parseCoinGeckoSimplePrice(doc.text);
  },

  async 'binance--ticker-price'({ symbol = 'BTCUSDT' }) {
    const url = `https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`;
    const doc = await fetchDoc(url);
    return parseBinanceTicker(doc.text);
  },

  async 'coinbase--spot-price'({ base = 'BTC', currency = 'USD' }) {
    const url = `https://api.coinbase.com/v2/prices/${encodeURIComponent(base)}-${encodeURIComponent(currency)}/spot`;
    const doc = await fetchDoc(url);
    return parseCoinbaseSpot(doc.text);
  },

  async 'nominatim--search'({ q, format = 'json', limit = 10, addressdetails = 1 }) {
    await nominatimRateLimit();
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=${encodeURIComponent(format)}&limit=${Math.min(50, Math.max(1, Number(limit)))}&addressdetails=${Number(addressdetails)}`;
    const doc = await fetchDoc(url);
    return parseNominatim(doc.text);
  },

  async 'httpbin--get'({}) {
    const url = 'https://httpbin.org/get';
    const doc = await fetchDoc(url);
    return parseHttpbin(doc.text);
  },

  async 'dictionaryapi--define'({ word }) {
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
    const doc = await fetchDoc(url);
    return parseDictionaryApi(doc.text);
  },

  async 'genderize--predict'({ name }) {
    const url = `https://api.genderize.io?name=${encodeURIComponent(name)}`;
    const doc = await fetchDoc(url);
    return parseGenderize(doc.text);
  },

  async 'nationalize--predict'({ name }) {
    const url = `https://api.nationalize.io?name=${encodeURIComponent(name)}`;
    const doc = await fetchDoc(url);
    return parseNationalize(doc.text);
  },

  async 'defillama-free--protocols'({}) {
    const url = 'https://api.llama.fi/protocols';
    const doc = await fetchDoc(url, { maxBytes: 15_000_000 });
    return parseDefiLlama(doc.text);
  },
};

// ---------------------------------------------------------------- endpoints
const base = { additionalProperties: false };

export const FREE_ENDPOINTS = [
  {
    id: 'openmeteo--forecast',
    provider: 'openmeteo',
    name: 'Weather Forecast',
    description: 'Current weather conditions including temperature, humidity, and wind for any latitude and longitude.',
    price_micros: 0,
    category: 'weather',
    tags: ['free', 'no-markup', 'weather'],
    handler: 'openmeteo--forecast',
    input: {
      ...base,
      type: 'object',
      required: ['latitude', 'longitude'],
      properties: {
        latitude: { type: 'number', minimum: -90, maximum: 90, description: 'Latitude in decimal degrees, e.g. 52.52' },
        longitude: { type: 'number', minimum: -180, maximum: 180, description: 'Longitude in decimal degrees, e.g. 13.41' },
        current: { type: 'string', pattern: '^[a-z0-9_,]{1,200}$', default: 'temperature_2m,relative_humidity_2m,wind_speed_10m', description: 'Comma-separated weather variables' },
      },
    },
  },
  {
    id: 'openmeteo--geocoding',
    provider: 'openmeteo',
    name: 'Geocoding Search',
    description: 'Search for places by name and get coordinates, timezone, population, and administrative hierarchy.',
    price_micros: 0,
    category: 'geo',
    tags: ['free', 'no-markup', 'geocoding'],
    handler: 'openmeteo--geocoding',
    input: {
      ...base,
      type: 'object',
      // Without `required`, { } validated and the handler searched for "undefined".
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Place name to search for, e.g. berlin' },
        count: { type: 'integer', minimum: 1, maximum: 20, default: 10, description: 'Maximum number of results' },
        language: { type: 'string', description: 'Language code for results', default: 'en' },
      },
    },
  },
  {
    id: 'wikipedia--search',
    provider: 'wikipedia',
    name: 'Wikipedia Search',
    description: 'Search Wikipedia articles and get titles, snippets, and page IDs for any query.',
    price_micros: 0,
    category: 'reference',
    tags: ['free', 'no-markup', 'encyclopedia'],
    handler: 'wikipedia--search',
    input: {
      ...base,
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', description: 'Search query, e.g. quantum computing' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Maximum number of results' },
      },
    },
  },
  {
    id: 'openalex--works-search',
    provider: 'openalex',
    name: 'OpenAlex Works Search',
    description: 'Search scholarly works including papers, books, and datasets with open access metadata.',
    price_micros: 0,
    category: 'reference',
    tags: ['free', 'no-markup', 'scholarly'],
    handler: 'openalex--works-search',
    input: {
      ...base,
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', description: 'Search query for works, e.g. machine learning' },
        per_page: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Results per page' },
      },
    },
  },
  {
    id: 'crossref--works-search',
    provider: 'crossref',
    name: 'Scholarly Works Search',
    description: 'Search scholarly records and get title, authors, year, DOI and the canonical link.',
    price_micros: 0,
    category: 'reference',
    tags: ['free', 'no-markup', 'research'],
    handler: 'crossref--works-search',
    input: {
      ...base,
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', description: 'Search query, e.g. transformer architecture' },
        max_results: { type: 'integer', minimum: 1, maximum: 30, default: 10, description: 'Maximum results to return' },
      },
    },
  },
  {
    id: 'openlibrary--search',
    provider: 'openlibrary',
    name: 'Open Library Book Search',
    description: 'Search millions of books by title, author, or subject with cover images and publish years.',
    price_micros: 0,
    category: 'reference',
    tags: ['free', 'no-markup', 'books'],
    handler: 'openlibrary--search',
    input: {
      ...base,
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', description: 'Search query, e.g. harry potter' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum number of results' },
      },
    },
  },
  {
    id: 'hackernews--topstories',
    provider: 'hackernews',
    name: 'Hacker News Top Stories',
    description: 'Get the current top story IDs from Hacker News (up to 500, returns first 20).',
    price_micros: 0,
    category: 'news',
    tags: ['free', 'no-markup', 'tech-news'],
    handler: 'hackernews--topstories',
    input: { ...base, type: 'object', properties: {} },
  },
  {
    id: 'github--repo',
    provider: 'github',
    name: 'GitHub Repository Info',
    description: 'Fetch public repository metadata including stars, forks, license, topics, and owner.',
    price_micros: 0,
    category: 'dev',
    tags: ['free', 'no-markup', 'github'],
    handler: 'github--repo',
    input: {
      ...base,
      type: 'object',
      required: ['owner', 'repo'],
      properties: {
        owner: { type: 'string', description: 'Repository owner, e.g. nodejs' },
        repo: { type: 'string', description: 'Repository name, e.g. node' },
      },
    },
  },
  {
    id: 'devto--articles',
    provider: 'devto',
    name: 'Devto Articles',
    description: 'Get latest articles from dev.to with optional tag filtering, including reading time and cover image.',
    price_micros: 0,
    category: 'dev',
    tags: ['free', 'no-markup', 'articles'],
    handler: 'devto--articles',
    input: {
      ...base,
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Optional tag to filter articles, e.g. javascript' },
        per_page: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Articles per page' },
      },
    },
  },
  {
    id: 'frankfurter--latest',
    provider: 'frankfurter',
    name: 'Frankfurter Latest FX Rates',
    description: 'Latest foreign exchange rates from the European Central Bank with base currency and optional symbols.',
    price_micros: 0,
    category: 'finance',
    tags: ['free', 'no-markup', 'fx'],
    handler: 'frankfurter--latest',
    input: {
      ...base,
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base currency code (ISO 4217)', default: 'EUR' },
        symbols: { type: 'string', description: 'Comma-separated target currency codes, e.g. USD,GBP,JPY' },
      },
    },
  },
  {
    id: 'coingecko--ping',
    provider: 'coingecko',
    name: 'CoinGecko Health Check',
    description: 'Simple health check endpoint that returns the API status message.',
    price_micros: 0,
    category: 'crypto',
    tags: ['free', 'no-markup', 'health'],
    handler: 'coingecko--ping',
    input: { ...base, type: 'object', properties: {} },
  },
  {
    id: 'coingecko--simple-price',
    provider: 'coingecko',
    name: 'CoinGecko Simple Price',
    description: 'Get cryptocurrency prices in fiat currencies for one or more coin IDs.',
    price_micros: 0,
    category: 'crypto',
    tags: ['free', 'no-markup', 'prices'],
    handler: 'coingecko--simple-price',
    input: {
      ...base,
      type: 'object',
      required: ['ids'],
      properties: {
        ids: { type: 'string', description: 'Comma-separated coin IDs, e.g. bitcoin,ethereum' },
        vs_currencies: { type: 'string', description: 'Comma-separated target currencies, e.g. usd,eur', default: 'usd' },
      },
    },
  },
  {
    id: 'binance--ticker-price',
    provider: 'binance',
    name: 'Binance Ticker Price',
    description: 'Real-time spot price for any trading pair on Binance.',
    price_micros: 0,
    category: 'crypto',
    tags: ['free', 'no-markup', 'spot-price'],
    handler: 'binance--ticker-price',
    input: {
      ...base,
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Trading pair symbol, e.g. BTCUSDT', default: 'BTCUSDT' },
      },
    },
  },
  {
    id: 'coinbase--spot-price',
    provider: 'coinbase',
    name: 'Coinbase Spot Price',
    description: 'Spot price for a crypto-fiat pair from Coinbase Exchange.',
    price_micros: 0,
    category: 'crypto',
    tags: ['free', 'no-markup', 'spot-price'],
    handler: 'coinbase--spot-price',
    input: {
      ...base,
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base currency, e.g. BTC', default: 'BTC' },
        currency: { type: 'string', description: 'Quote currency, e.g. USD', default: 'USD' },
      },
    },
  },
  {
    id: 'nominatim--search',
    provider: 'nominatim',
    name: 'Nominatim Geocoding Search',
    description: 'Geocode place names to latitude and longitude with address details using OpenStreetMap data.',
    price_micros: 0,
    category: 'geo',
    tags: ['free', 'no-markup', 'geocoding'],
    handler: 'nominatim--search',
    input: {
      // The base spread had been dropped here, so unknown fields were accepted.
      ...base,
      type: 'object',
      required: ['q'],
      properties: {
        q: { type: 'string', description: 'Place name or address to geocode, e.g. berlin' },
        format: { type: 'string', enum: ['json', 'jsonv2'], default: 'json', description: 'Response format; json or jsonv2 only' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: 'Maximum results' },
        addressdetails: { type: 'integer', enum: [0, 1], default: 1, description: 'Include address breakdown (0 or 1)' },
      },
    },
  },
  {
    id: 'httpbin--get',
    provider: 'httpbin',
    name: 'HTTPBin GET Echo',
    description: 'Echo the request headers, query parameters, and origin IP for connectivity testing.',
    price_micros: 0,
    category: 'debug',
    tags: ['free', 'no-markup', 'debug'],
    handler: 'httpbin--get',
    input: { ...base, type: 'object', properties: {} },
  },
  {
    id: 'dictionaryapi--define',
    provider: 'dictionaryapi',
    name: 'Dictionary Definition',
    description: 'Get word definitions, phonetics, audio, examples, synonyms, and antonyms from Wiktionary.',
    price_micros: 0,
    category: 'reference',
    tags: ['free', 'no-markup', 'dictionary'],
    handler: 'dictionaryapi--define',
    input: {
      ...base,
      type: 'object',
      required: ['word'],
      properties: {
        word: { type: 'string', description: 'English word to define, e.g. serendipity' },
      },
    },
  },
  {
    id: 'genderize--predict',
    provider: 'genderize',
    name: 'Genderize Prediction',
    description: 'Predict gender probability for a given name with count and confidence.',
    price_micros: 0,
    category: 'demographics',
    tags: ['free', 'no-markup', 'names'],
    handler: 'genderize--predict',
    input: {
      ...base,
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'First name to analyze, e.g. alex' },
      },
    },
  },
  {
    id: 'nationalize--predict',
    provider: 'nationalize',
    name: 'Nationalize Prediction',
    description: 'Predict country probabilities for a given name with top 5 countries and confidence.',
    price_micros: 0,
    category: 'demographics',
    tags: ['free', 'no-markup', 'names'],
    handler: 'nationalize--predict',
    input: {
      ...base,
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'First name to analyze, e.g. alex' },
      },
    },
  },
  {
    id: 'defillama-free--protocols',
    provider: 'defillama-free',
    name: 'DefiLlama Protocols',
    description: 'List all DeFi protocols with TVL, chains, and categories, returning the top 20 by TVL.',
    price_micros: 0,
    category: 'crypto',
    tags: ['free', 'no-markup', 'defi'],
    handler: 'defillama-free--protocols',
    input: { ...base, type: 'object', properties: {} },
  },
];