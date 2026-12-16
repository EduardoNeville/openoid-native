# openoid-native — native tools backend
Remaining work for future agents: see [ROADMAP.md](ROADMAP.md).

Internal backend for the 49 native endpoints that Node Openoid executes
in-process (`src/catalog.mjs`, `src/tools.mjs`, `src/free*.mjs` before Phase D).
It speaks the same HTTP contract as the 14 hosted server repos, so the gateway
can route native endpoints to one `/v1/run` origin.

The catalog holds the provider and endpoint schemas; this repo only exposes the
handlers over HTTP.

## Run it

Node 22+, no dependencies.

```sh
node server.mjs            # PORT=8080, HOST=0.0.0.0 by default
node test/contract.mjs     # offline contract test, prints "<N> ok"
```

Endpoints:

- `GET /health` → `200 {"ok":true,"provider":"openoid-native","endpoints":49}`
- `POST /v1/run` with `{endpoint, input}` → `200 {ok:true,endpoint,data}`
  - unknown endpoint → `404 {ok:false,error:{code:'unknown_endpoint',message}}`
  - handler error → `{ok:false,error:{code,message}}` with status map
    (`invalid_input`: 400, `not_found`: 404, `rate_limited`: 429, else 502)
  - body cap 1 MB; bad JSON → `400 invalid_input`
- anything else → `404 {ok:false,error:{code:'not_found',message}}`

```sh
curl -s localhost:8080/health
curl -s -X POST localhost:8080/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"compute--uuid","input":{}}'
```

## Layout

- `handler.mjs` — exports `{ PROVIDERS, ENDPOINTS, HANDLERS }`
- `server.mjs` — Node 22 built-in HTTP server, `createServer()` exported for tests
- `lib/tools.mjs`, `lib/catalog.mjs`, `lib/free*.mjs` — copied unchanged from
  the `openoid` repo pin; imports stay relative inside `lib/`
- `test/contract.mjs` — offline checks: 49 endpoints/49 unique ids/every
  handler present/no extras, plus HTTP health, unknown endpoint and
  `compute--uuid` round-trip

## Caching and rate limiting

- `github--repo` uses a bounded per-key LRU cache (`lib/cache.mjs`:
  `lruCache` + `singleFlight`): **100 entries**, 10-minute TTL, and concurrent
  requests for the same `owner/repo` share one upstream fetch.
- An audit of `lib/` found no unbounded `Map` cache anywhere else; the only
  module-level mutable state is the GitHub cache and `nominatimLastCall`.
- `nominatim--search` pacing is unchanged: it keeps the 1 request/second
  timestamp guard and throws `rate_limited` (HTTP 429) instead of queueing.
- Any future cache added to instance-parameterized handlers (`mastodon`,
  `lemmy`, `peertube`) must be bounded (documented LRU cap) and coalesced via
  `lib/cache.mjs`; never add an unbounded module-level `Map`.

`test/cache.mjs` covers this offline (stubbed `fetch` and DNS lookup): cache
hits within TTL, single-flight for concurrent same-key calls, eviction past the
cap, and refetch after TTL.

## Status

`node test/contract.mjs` runs offline against `createServer()` on an ephemeral
port; handlers that call upstream providers are not exercised by the contract
test.

## License

MIT — see [LICENSE](LICENSE).
