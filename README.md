# openoid-native — native tools backend
Remaining work for future agents: see [ROADMAP.md](ROADMAP.md).

Internal backend for the 49 native endpoints that Node Openoid used to execute
in-process (`src/catalog.mjs`, `src/tools.mjs`, `src/free*.mjs` before Phase D).
It speaks the same HTTP contract as the 14 hosted server repos, so the gateway
can route native endpoints to one `/v1/run` origin. This repo is now the
canonical home of those handlers.

## Ownership: handlers vs. served schemas

- **This repo (`openoid-native`) owns the handlers and the id → handler index:**
  `lib/catalog.mjs` `ENDPOINTS` (`id`, `provider`, `handler`, `input`), the
  `HANDLERS` implementations in `lib/tools.mjs` / `lib/free*.mjs` /
  `lib/free-registry.mjs`, and `server.mjs`, which builds its route table from
  `ENDPOINTS[].handler` (`BY_ENDPOINT`). These files are canonical in this repo;
  they are no longer copied from `openoid`.
- **`openoid/data/catalog.native.json` owns the served catalog rows and input
  JSON Schema.** `openoid/src/core.mjs` seeds each row's `input` into SQLite
  `input_schema` on boot, and the gateway validates requests against that
  schema via the `/internal/catalog` snapshot. Edit `input` on all 49 rows;
  on free rows keep the duplicate `input_schema` equal to `input` too — only
  `input` is seeded.
- **Drift consequences:** a change made in only one repo makes the gateway's
  validation disagree with the handler — a stale schema yields gateway
  `400 invalid_input`; an id/handler missing here yields `404
  unknown_endpoint` from this server while the stale catalog row stays listed
  and routable.
- **Retired ids:** `data/catalog.native.json` has no tombstone field and the
  `openoid/src/core.mjs` seed is `on conflict(id) do update` only (never
  deletes). Removing or renaming a native id therefore also requires explicitly
  retiring the old row in `openoid`'s SQLite
  (`update endpoints set retired = 1 where id = '...'`); otherwise the stale
  row stays listed and runnable while the native server returns
  `404 unknown_endpoint`. Existing runs keep referencing retired rows.

## Deploy bump procedure

1. Change handlers/metadata in this repo (`lib/…`), run
   `node --check handler.mjs server.mjs lib/*.mjs test/contract.mjs` and
   `node test/contract.mjs` (expect `20 ok`; update the count and test only for
   an intentional endpoint/handler count change).
2. Commit and push `openoid-native` (`main`).
3. In `~/projects/openoid-gateway`, bump the submodule pointer:
   `git -C servers/openoid-native fetch origin && git -C servers/openoid-native
   checkout <new-sha> && git add servers/openoid-native && git commit -m
   "chore: bump openoid-native to <new-sha>" && git push`. Pushing
   `openoid-native` alone does **not** deploy; the gateway's
   `.github/workflows/deploy.yml` rebuilds `openoid-servers` locally from the
   checked-out submodules on gateway `main` and runs `compose up -d --wait`.
   Do this **before** exposing a new id in Node's catalog, so the handler is
   already live when the gateway starts routing it.
4. Update `openoid/data/catalog.native.json` with matching `id`, `handler`,
   `input` (and provider/category metadata), commit/push `openoid`; its image
   copies the JSON to `/app/seed` (`Dockerfile:29`), `deploy/entrypoint.sh`
   refreshes `/app/data`, and `src/server.mjs:33` re-seeds SQLite on boot.
   The gateway picks up the new snapshot on the next `[control]
   catalog_refresh = 30s` poll (ETag/304). For a schema-only change, changing
   `openoid/data/catalog.native.json` and redeploying `openoid` is the minimum
   (plus updating `lib/catalog.mjs` `input` here to keep the repo consistent).
5. Verify: `openoid-native` container `/health` is 200, gateway
   `GET /health` shows the backend up, and one live `POST /v1/run` through the
   gateway for the changed endpoint returns `{ok:true,...}`. On gateway deploy
   failure the workflow rolls back to the previous `sha-*` tag automatically.

## Run it

Node 22+, no dependencies.

```sh
node server.mjs            # PORT=8080, HOST=0.0.0.0 by default
node test/contract.mjs     # offline contract test, prints "20 ok"
node test/timeout.mjs      # offline timeout-budget test, prints "<N> ok"
node test/smoke.mjs        # manual live smoke test, prints "<N> ok"
```

Endpoints:

- `GET /health` → `200 {"ok":true,"provider":"openoid-native","endpoints":49}`
- `POST /v1/run` with `{endpoint, input}` → `200 {ok:true,endpoint,data}`
  - unknown endpoint → `404 {ok:false,error:{code:'unknown_endpoint',message}}`
  - handler error → `{ok:false,error:{code,message}}` with status map
    (`invalid_input`: 400, `not_found`: 404, `rate_limited`: 429, else 502)
  - body cap 1 MB; bad JSON → `400 invalid_input`
- anything else → `404 {ok:false,error:{code:'not_found',message}}`

This service intentionally serves only `GET /health` and `POST /v1/run`:
`/openapi.json`, `/SKILL.md` and every other path return `404 not_found`.
There is no OpenAPI document here because it would be a second source of
truth alongside `openoid/data/catalog.native.json`, which already holds the
input schema of all 49 endpoints and is what the gateway validates against
and documents through its own `/openapi.json`.

```sh
curl -s localhost:8080/health
curl -s -X POST localhost:8080/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"compute--uuid","input":{}}'
```

## Timeout budget

The gateway's `[upstream] request_timeout = "25s"` is the hard ceiling for
`POST /v1/run`: exceeding it records a failure on the shared `openoid-native`
breaker. Handlers share one request budget of `REQUEST_BUDGET_MS` = 20 s
(`lib/tools.mjs`). `fetchDoc` clamps every per-call timeout to that budget and
to any earlier deadline; multi-hop paths (`netintel--http_headers`) derive each
hop's timeout from a single absolute deadline via `budgetTimeout()` instead of
independent 12 s timers. A slow upstream therefore returns a typed error
(`fetch_failure`/`upstream_error`, HTTP 502) before the gateway cuts the call.

## Layout

- `handler.mjs` — exports `{ PROVIDERS, ENDPOINTS, HANDLERS }`
- `server.mjs` — Node 22 built-in HTTP server, `createServer()` exported for tests
- `lib/tools.mjs`, `lib/catalog.mjs`, `lib/free*.mjs` — canonical handler
  implementations and id → handler index for this repo; imports stay relative
  inside `lib/`
- `test/contract.mjs` — offline checks: 49 endpoints/49 unique ids/every
  handler present/no extras, plus HTTP health, unknown endpoint and
  `compute--uuid` round-trip
- `test/ssrf.mjs` — offline SSRF guard checks: IP pinning, redirect revalidation,
  private-range blocking
- `test/cache.mjs` — offline bounded-cache checks: TTL hits, single-flight, LRU
  cap eviction, expiry refetch
- `test/timeout.mjs` — offline timeout-budget checks: abort behavior, error
  mapping and multi-hop budget arithmetic
- `test/smoke.mjs` — manual live check: every one of the 49 endpoints through
  `POST /v1/run` with a response-shape check per endpoint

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

`test/cache.mjs` covers this offline (stubbed HTTP requests and DNS lookup):
TTL hits, single-flight for concurrent same-key calls, eviction past the cap,
and refetch after TTL.

## Status

`node test/contract.mjs` runs offline against `createServer()` on an ephemeral
port and prints `20 ok`; it is the deterministic offline gate. Handlers that
call upstream providers are not exercised by the contract test.

`node test/smoke.mjs` is a manual live test: it calls every endpoint against
its real upstream with representative inputs and checks each response shape,
printing `<N> ok` when healthy or naming the failing endpoint and exiting
non-zero on drift. It is not run in CI because this repo has no CI workflow
and the upstreams are third-party services that can be slow, rate-limited or
temporarily unavailable.

## License

MIT — see [LICENSE](LICENSE).
