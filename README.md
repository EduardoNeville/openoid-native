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
node test/timeout.mjs      # offline timeout-budget test, prints "<N> ok"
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
- `lib/tools.mjs`, `lib/catalog.mjs`, `lib/free*.mjs` — copied unchanged from
  the `openoid` repo pin; imports stay relative inside `lib/`
- `test/contract.mjs` — offline checks: 49 endpoints/49 unique ids/every
  handler present/no extras, plus HTTP health, unknown endpoint and
  `compute--uuid` round-trip
- `test/timeout.mjs` — offline timeout-budget checks: abort behavior, error
  mapping and multi-hop budget arithmetic

## Status

`node test/contract.mjs` runs offline against `createServer()` on an ephemeral
port; handlers that call upstream providers are not exercised by the contract
test.

## License

MIT — see [LICENSE](LICENSE).
