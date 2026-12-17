// Credential-free replacements for the paid data providers, built from the
// research in data/free-alternatives/. Only sources verified 200 on this host
// are here. Deliberately absent: general web search (no keyless engine offers
// one), scraped SERPs (ToS-hostile and fragile), and anything involving a
// person's contact details.
import { fetchDoc, assertPublicUrl, ToolError, REQUEST_BUDGET_MS } from './tools.mjs';

const base = { additionalProperties: false };

// maxBytes is explicit per call: Arbeitnow is ~2.4 MB and SEC EDGAR ~3.8 MB, and
// the shared 2 MB default would truncate them into unparseable JSON.
async function jsonDoc(url, accept = 'application/json', timeoutMs = REQUEST_BUDGET_MS, maxBytes = 2_000_000) {
  const doc = await fetchDoc(url, { accept, timeoutMs, maxBytes });
  try {
    return JSON.parse(doc.text);
  } catch {
    throw new ToolError('upstream_invalid', 'upstream returned a non-JSON body');
  }
}

const stripTags = (s) => String(s).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

export const DATA_PROVIDERS = [
  { id: 'jina', name: 'Jina Reader', description: 'Turn any public page into clean Markdown through r.jina.ai, the closest free stand-in for a scraping API. No key.', url: 'https://r.jina.ai', docs_url: 'https://jina.ai/reader/' },
  { id: 'arbeitnow', name: 'Arbeitnow', description: 'European job board with a fully open JSON API: title, company, location, tags and remote flag. No key required.', url: 'https://www.arbeitnow.com', docs_url: 'https://www.arbeitnow.com/api/job-board-api' },
  { id: 'sec-edgar', name: 'SEC EDGAR', description: 'Official US filings and XBRL company facts from the Securities and Exchange Commission. Public, no key.', url: 'https://www.sec.gov/edgar', docs_url: 'https://www.sec.gov/edgar/sec-api-documentation' },
  { id: 'tranco', name: 'Tranco', description: 'Research-grade ranking of the top one million domains, rebuilt daily. Useful as a free Domain Rating proxy.', url: 'https://tranco-list.eu', docs_url: 'https://tranco-list.eu/api_documentation' },
  { id: 'vies', name: 'EU VIES', description: 'Official EU VAT number validation returning the registered business name and address. No key required.', url: 'https://ec.europa.eu/taxation_customs/vies', docs_url: 'https://ec.europa.eu/taxation_customs/vies/' },
  { id: 'yahoo-finance-free', name: 'Yahoo Finance', description: 'Public quote and OHLC history endpoint used by the Yahoo Finance site. No key, unofficial and rate limited.', url: 'https://finance.yahoo.com', docs_url: 'https://query1.finance.yahoo.com/v8/finance/chart/AAPL' },
];

export const DATA_ENDPOINTS = [
  {
    id: 'jina--reader', provider: 'jina', name: 'Read Page As Markdown', description: 'Fetch any public URL and return its main content as clean Markdown, with links preserved.', price_micros: 0, category: 'web', tags: ['free', 'no-markup', 'scraping'],
    handler: 'jina--reader',
    input: { ...base, type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri', example: 'https://example.com', description: 'Public http(s) URL' } } },
  },
  {
    id: 'arbeitnow--jobs', provider: 'arbeitnow', name: 'Job Search', description: 'Search open jobs by keyword, returning title, company, location, tags and the remote flag.', price_micros: 0, category: 'jobs', tags: ['free', 'no-markup', 'jobs'],
    handler: 'arbeitnow--jobs',
    input: { ...base, type: 'object', properties: { query: { type: 'string', example: 'engineer', description: 'Keyword filter; omit for the newest postings' }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } } },
  },
  {
    id: 'sec-edgar--company-facts', provider: 'sec-edgar', name: 'Company Facts', description: 'XBRL facts for one SEC registrant by CIK, optionally filtered to a single tag such as Revenues.', price_micros: 0, category: 'finance', tags: ['free', 'no-markup', 'filings'],
    handler: 'sec-edgar--company-facts',
    input: { ...base, type: 'object', required: ['cik'], properties: { cik: { type: 'string', pattern: '^[0-9]{1,10}$', example: '320193', description: 'SEC central index key, digits only' }, tag: { type: 'string', example: 'Revenues', description: 'Optional XBRL tag to return in full' } } },
  },
  {
    id: 'tranco--rank', provider: 'tranco', name: 'Domain Rank', description: 'Tranco rank for a domain, with the list date. A free stand-in for a proprietary Domain Rating.', price_micros: 0, category: 'seo', tags: ['free', 'no-markup', 'seo'],
    handler: 'tranco--rank',
    input: { ...base, type: 'object', required: ['domain'], properties: { domain: { type: 'string', pattern: '^[a-z0-9.-]{3,253}$', example: 'example.com', description: 'Bare domain, no scheme' } } },
  },
  {
    id: 'vies--vat-check', provider: 'vies', name: 'VAT Number Check', description: 'Validate an EU VAT number and return the registered business name and address when valid.', price_micros: 0, category: 'company-enrichment', tags: ['free', 'no-markup', 'verification'],
    handler: 'vies--vat-check',
    input: { ...base, type: 'object', required: ['country', 'vat'], properties: { country: { type: 'string', pattern: '^[A-Z]{2}$', example: 'DE', description: 'Two-letter member state code' }, vat: { type: 'string', pattern: '^[A-Za-z0-9+*.]{2,14}$', example: 'DE123456789', description: 'VAT number including the country prefix' } } },
  },
  {
    id: 'yahoo-finance-free--chart', provider: 'yahoo-finance-free', name: 'Quote History', description: 'Daily closes and volume for a ticker over a range, from the public Yahoo Finance chart endpoint.', price_micros: 0, category: 'finance', tags: ['free', 'no-markup', 'quotes'],
    handler: 'yahoo-finance-free--chart',
    input: { ...base, type: 'object', required: ['symbol'], properties: { symbol: { type: 'string', pattern: '^[A-Za-z0-9.^=-]{1,15}$', example: 'AAPL', description: 'Ticker symbol' }, range: { type: 'string', enum: ['5d', '1mo', '3mo', '1y'], default: '1mo' } } },
  },
];

export const DATA_HANDLERS = {
  async 'jina--reader'({ url }) {
    // The target is fetched by Jina on our behalf, so validating only r.jina.ai
    // would let callers reach loopback, link-local and metadata addresses.
    await assertPublicUrl(url);
    const doc = await fetchDoc(`https://r.jina.ai/${url}`, { accept: 'text/plain', timeoutMs: REQUEST_BUDGET_MS, maxBytes: 2_000_000 });
    const text = doc.text.slice(0, 40_000);
    return { url: doc.finalUrl, chars: doc.text.length, truncated: doc.text.length > text.length, markdown: text };
  },

  async 'arbeitnow--jobs'({ query, limit = 20 }) {
    const n = Math.min(50, Math.max(1, Number(limit)));
    const d = await jsonDoc('https://www.arbeitnow.com/api/job-board-api', 'application/json', REQUEST_BUDGET_MS, 8_000_000);
    const all = d.data || [];
    const q = String(query || '').toLowerCase();
    const hits = q ? all.filter((j) => `${j.title} ${j.company_name} ${(j.tags || []).join(' ')} ${j.description || ''}`.toLowerCase().includes(q)) : all;
    return {
      source_total: all.length,
      matched: hits.length,
      jobs: hits.slice(0, n).map((j) => ({ title: j.title, company: j.company_name, location: j.location, remote: j.remote, tags: (j.tags || []).slice(0, 6), url: j.url, created: j.created_at })),
    };
  },

  async 'sec-edgar--company-facts'({ cik, tag }) {
    const padded = String(cik).padStart(10, '0');
    const d = await jsonDoc(`https://data.sec.gov/api/xbrl/companyfacts/CIK${padded}.json`, 'application/json', REQUEST_BUDGET_MS, 12_000_000);
    if (tag) {
      for (const taxonomy of Object.values(d.facts || {})) {
        if (taxonomy[tag]) {
          const units = Object.entries(taxonomy[tag].units || {}).map(([unit, rows]) => ({ unit, points: rows.slice(-20) }));
          return { cik: padded, entity: d.entityName, tag, units };
        }
      }
      // Do not reflect the caller's string back into the error message.
      throw new ToolError('not_found', 'that XBRL tag is not reported by this registrant');
    }
    if (!d || !d.entityName || !d.facts || Object.keys(d.facts).length === 0) {
      throw new ToolError('not_found', 'that CIK has no XBRL facts — check the central index key');
    }
    return {
      cik: padded,
      entity: d.entityName,
      taxonomies: Object.fromEntries(Object.entries(d.facts || {}).map(([k, v]) => [k, Object.keys(v).length])),
      sample_tags: Object.keys(Object.values(d.facts || {})[0] || {}).slice(0, 25),
    };
  },

  async 'tranco--rank'({ domain }) {
    const d = await jsonDoc(`https://tranco-list.eu/api/ranks/domain/${encodeURIComponent(domain)}`);
    const ranks = Array.isArray(d.ranks) ? d.ranks : [];
    const best = ranks.map((r) => r.rank).filter((n) => typeof n === 'number').sort((a, b) => a - b)[0] ?? null;
    return { domain, rank: best, lists: ranks.slice(0, 5) };
  },

  async 'vies--vat-check'({ country, vat }) {
    const d = await jsonDoc(`https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${encodeURIComponent(country)}/vat/${encodeURIComponent(vat)}`);
    return { country, vat, valid: d.valid === true || d.isValid === true, name: d.name || null, address: d.address || null, request_date: d.requestDate || null };
  },

  async 'yahoo-finance-free--chart'({ symbol, range = '1mo' }) {
    const d = await jsonDoc(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${encodeURIComponent(range)}`);
    const r = d?.chart?.result?.[0];
    if (!r) throw new ToolError('not_found', `no chart data for ${symbol}`);
    const ts = r.timestamp || [];
    const closes = r.indicators?.quote?.[0]?.close || [];
    const points = ts.map((t, i) => ({ date: new Date(t * 1000).toISOString().slice(0, 10), close: closes[i] == null ? null : Number(closes[i].toFixed(4)) })).filter((p) => p.close !== null);
    return { symbol: r.meta?.symbol || symbol, currency: r.meta?.currency || null, exchange: r.meta?.exchangeName || null, points: points.slice(-30) };
  },
};
