// Offline cache test for github--repo (lib/free.mjs). Stubs HTTP requests and
// DNS lookup; never touches the network. Exits 0 and prints "<N> ok" on success.
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { FREE_HANDLERS } from '../lib/free.mjs';

const GITHUB_CACHE_TTL = 10 * 60 * 1000;
const GITHUB_CACHE_MAX = 100;

let count = 0;
function ok(condition, message) {
  if (!condition) throw new Error(`cache failed: ${message}`);
  count++;
}

const origLookup = dns.lookup;
const origRequest = https.request;
const origNow = Date.now;

let fetchCalls = [];
let gate = null;

function repoBody(owner, repo) {
  return JSON.stringify({
    id: 1,
    name: repo,
    full_name: `${owner}/${repo}`,
    description: 'stubbed',
    stargazers_count: 7,
    forks_count: 3,
    open_issues_count: 1,
    license: { spdx_id: 'MIT' },
    topics: ['stub'],
    html_url: `https://github.com/${owner}/${repo}`,
    owner: { login: owner, avatar_url: 'https://example.invalid/a.png' },
  });
}

dns.lookup = async () => [{ address: '140.82.121.4', family: 4 }];
https.request = (options, onResponse) => {
  const req = new EventEmitter();
  req.end = () => {
    queueMicrotask(async () => {
      const match = String(options.path).match(/^\/repos\/([^/]+)\/([^/?]+)(?:\?.*)?$/);
      const owner = decodeURIComponent(match[1]);
      const repo = decodeURIComponent(match[2]);
      fetchCalls.push(`${owner}/${repo}`);
      if (gate) await gate.promise;
      const res = Readable.from([Buffer.from(repoBody(owner, repo))]);
      res.statusCode = 200;
      res.headers = { 'content-type': 'application/json' };
      onResponse(res);
    });
  };
  return req;
};

const repo = (owner, name) => FREE_HANDLERS['github--repo']({ owner, repo: name });

try {
  // 1. Repeated same key hits the cache within the TTL.
  fetchCalls = [];
  const first = await repo('acme', 'widgets');
  ok(first.cached === false && first.full_name === 'acme/widgets', 'first call fetches upstream');
  ok(fetchCalls.length === 1, 'first call makes one upstream fetch');
  const second = await repo('acme', 'widgets');
  ok(second.cached === true, 'second call is served from cache');
  ok(second.full_name === 'acme/widgets' && second.stargazers_count === 7, 'cached response keeps shape');
  ok(fetchCalls.length === 1, 'second call makes no upstream fetch');

  // 2. Concurrent same-key calls share one upstream fetch.
  fetchCalls = [];
  let release;
  gate = { promise: new Promise((resolve) => { release = resolve; }) };
  const p1 = repo('acme', 'gizmos');
  const p2 = repo('acme', 'gizmos');
  await new Promise((resolve) => setTimeout(resolve, 10));
  ok(fetchCalls.length === 1, 'concurrent same-key calls issue one upstream fetch');
  release();
  gate = null;
  const [r1, r2] = await Promise.all([p1, p2]);
  ok(r1.full_name === 'acme/gizmos' && r2.full_name === 'acme/gizmos', 'both concurrent callers get the repo');
  ok(fetchCalls.length === 1, 'no extra fetch after coalesced calls resolve');

  // 3. Entry count never exceeds the documented cap (100): filling the cap evicts
  // the least-recently-used keys, so an evicted key refetches while a fresh one hits.
  fetchCalls = [];
  for (let i = 0; i <= GITHUB_CACHE_MAX; i++) {
    const r = await repo('cap', `repo${i}`);
    ok(r.cached === false, `cap fill ${i} is a cache miss`);
  }
  const callsAfterFill = fetchCalls.length;
  ok(callsAfterFill === GITHUB_CACHE_MAX + 1, 'cap fill fetched each distinct key once');
  const oldest = await repo('cap', 'repo0');
  ok(oldest.cached === false && fetchCalls.length === callsAfterFill + 1, 'oldest key evicted past the cap refetches');
  const newest = await repo('cap', `repo${GITHUB_CACHE_MAX}`);
  ok(newest.cached === true && fetchCalls.length === callsAfterFill + 1, 'newest key remains cached (size stayed at cap)');

  // 4. Expired entries refetch after the 10-minute TTL.
  fetchCalls = [];
  const fresh = await repo('ttl', 'expiring');
  ok(fresh.cached === false && fetchCalls.length === 1, 'ttl key first fetch');
  const cached = await repo('ttl', 'expiring');
  ok(cached.cached === true && fetchCalls.length === 1, 'ttl key cached before expiry');
  Date.now = () => origNow() + GITHUB_CACHE_TTL + 1;
  const expired = await repo('ttl', 'expiring');
  ok(expired.cached === false && fetchCalls.length === 2, 'expired entry refetches upstream');
  Date.now = origNow;
} finally {
  https.request = origRequest;
  dns.lookup = origLookup;
  Date.now = origNow;
}

console.log(`${count} ok`);
