// The catalog and id -> handler index, canonical in this repo. Served input
// JSON Schema lives in openoid/data/catalog.native.json; handler names map to
// HANDLERS in lib/tools.mjs, lib/free*.mjs and lib/free-registry.mjs.

import { ALL_FREE_PROVIDERS as FREE_PROVIDERS, ALL_FREE_ENDPOINTS as FREE_ENDPOINTS } from './free-registry.mjs';

const url = { type: 'string', format: 'uri', description: 'Absolute http(s) URL' };

export const PROVIDERS = [
  {
    id: 'webgraph',
    name: 'Webgraph',
    description: 'Turn any live page into structured facts: clean text, social metadata, framework fingerprints and well-known discovery files.',
    url: 'https://example.invalid/webgraph',
  },
  {
    id: 'sitedata',
    name: 'SiteData',
    description: 'Site-level discovery: sitemaps, robots directives and feeds, parsed into JSON.',
    url: 'https://example.invalid/sitedata',
  },
  {
    id: 'netintel',
    name: 'NetIntel',
    description: 'HTTP and DNS reconnaissance: redirect chains, edge and server headers, resolver records.',
    url: 'https://example.invalid/netintel',
  },
  {
    id: 'compute',
    name: 'Compute',
    description: 'Deterministic primitives that cost nothing to run and nothing to trust.',
    url: 'https://example.invalid/compute',
  },
];

// Append free (credential-free) providers
PROVIDERS.push(...FREE_PROVIDERS);

const base = { additionalProperties: false };

export const ENDPOINTS = [
  {
    id: 'webgraph--page_meta',
    provider: 'webgraph',
    name: 'Page metadata',
    description: 'Title, description, canonical, Open Graph, Twitter card, JSON-LD types and top headings for one page.',
    price_micros: 1_000,
    category: 'web',
    tags: ['no-markup', 'seo', 'scraping'],
    handler: 'page_meta',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'webgraph--fetch_markdown',
    provider: 'webgraph',
    name: 'Readable page text',
    description: 'Fetch a page and reduce it to clean readable text with scripts, styles and markup stripped.',
    price_micros: 2_000,
    category: 'web',
    tags: ['no-markup', 'scraping', 'llm'],
    handler: 'fetch_markdown',
    input: {
      ...base,
      type: 'object',
      required: ['url'],
      properties: { url, max_chars: { type: 'integer', minimum: 1000, maximum: 200000, default: 20000 } },
    },
  },
  {
    id: 'webgraph--tech_fingerprint',
    provider: 'webgraph',
    name: 'Technology fingerprint',
    description: 'Detect the framework, CDN and analytics stack behind a site, with the exact evidence for each finding.',
    price_micros: 5_000,
    category: 'web',
    tags: ['no-markup', 'research', 'security'],
    handler: 'tech_fingerprint',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'webgraph--well_known',
    provider: 'webgraph',
    name: 'Agent discovery probe',
    description: 'Probe the machine-readable surface of an origin: llms.txt, SKILL.md, openapi.json, sitemaps and .well-known artefacts, as a status matrix.',
    price_micros: 4_000,
    category: 'web',
    tags: ['no-markup', 'agents', 'research'],
    handler: 'well_known',
    input: {
      ...base,
      type: 'object',
      required: ['origin'],
      properties: { origin: { type: 'string', format: 'uri', description: 'Scheme and host, e.g. https://example.com' } },
    },
  },
  {
    id: 'sitedata--sitemap',
    provider: 'sitedata',
    name: 'Sitemap parser',
    description: 'Parse a sitemap or sitemap index into URL lists with counts and last-modified.',
    price_micros: 1_000,
    category: 'seo',
    tags: ['no-markup', 'seo'],
    handler: 'sitemap',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'sitedata--robots',
    provider: 'sitedata',
    name: 'Robots parser',
    description: 'Parse robots.txt into per-agent rules, sitemap declarations and any content-signal directives.',
    price_micros: 500,
    category: 'seo',
    tags: ['no-markup', 'seo', 'agents'],
    handler: 'robots',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'sitedata--rss',
    provider: 'sitedata',
    name: 'Feed reader',
    description: 'Parse an RSS or Atom feed into normalized items with title, link and date.',
    price_micros: 1_000,
    category: 'web',
    tags: ['no-markup', 'content'],
    handler: 'rss',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'netintel--http_headers',
    provider: 'netintel',
    name: 'Header and redirect audit',
    description: 'Follow the redirect chain and report status, server, cache policy, HSTS, CSP and the CDN edge in front of a URL.',
    price_micros: 1_000,
    category: 'infrastructure',
    tags: ['no-markup', 'security', 'ops'],
    handler: 'http_headers',
    input: { ...base, type: 'object', required: ['url'], properties: { url } },
  },
  {
    id: 'netintel--dns',
    provider: 'netintel',
    name: 'DNS records',
    description: 'Resolve A, AAAA, MX, TXT, NS, CNAME or SOA records for a hostname.',
    price_micros: 500,
    category: 'infrastructure',
    tags: ['no-markup', 'ops'],
    handler: 'dns',
    input: {
      ...base,
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,253}$', description: 'Bare hostname, no scheme' },
        type: { type: 'string', enum: ['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME', 'SOA'], default: 'A' },
      },
    },
  },
  {
    id: 'compute--hash',
    provider: 'compute',
    name: 'Hash text',
    description: 'Digest a string with sha256, sha1, md5 or sha512.',
    price_micros: 100,
    category: 'compute',
    tags: ['no-markup', 'deterministic'],
    handler: 'hash',
    input: {
      ...base,
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Text to digest' },
        algorithm: { type: 'string', enum: ['sha256', 'sha1', 'md5', 'sha512'], default: 'sha256' },
      },
    },
  },
  {
    id: 'compute--uuid',
    provider: 'compute',
    name: 'UUID generator',
    description: 'Generate up to 100 random version-4 UUIDs. Free, because it is a local computation.',
    price_micros: 0,
    category: 'compute',
    tags: ['free', 'deterministic'],
    handler: 'uuid',
    input: { ...base, type: 'object', properties: { count: { type: 'integer', minimum: 1, maximum: 100, default: 1 } } },
  },
];

// Append free (credential-free) endpoints
ENDPOINTS.push(...FREE_ENDPOINTS);

export const CATEGORIES = [
  { id: 'web', name: 'Web', description: 'Extract facts from live pages.' },
  { id: 'seo', name: 'Search & discovery', description: 'Sitemaps, robots and feeds.' },
  { id: 'infrastructure', name: 'Infrastructure', description: 'HTTP, DNS and edge behaviour.' },
  { id: 'compute', name: 'Compute', description: 'Deterministic primitives.' },
  { id: 'weather', name: 'Weather', description: 'Current conditions and forecasts.' },
  { id: 'geo', name: 'Geocoding', description: 'Place search and coordinate lookup.' },
  { id: 'reference', name: 'Reference', description: 'Encyclopedias, scholarly works, and books.' },
  { id: 'news', name: 'News', description: 'Tech news and community stories.' },
  { id: 'dev', name: 'Developer', description: 'Code platforms and technical content.' },
  { id: 'finance', name: 'Finance', description: 'FX rates and market data.' },
  { id: 'crypto', name: 'Crypto', description: 'Cryptocurrency prices and DeFi data.' },
  { id: 'debug', name: 'Debug', description: 'HTTP and connectivity testing.' },
  { id: 'demographics', name: 'Demographics', description: 'Name-based gender and nationality analytics.' },
];