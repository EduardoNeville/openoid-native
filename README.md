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

## Layout

- `handler.mjs` — exports `{ PROVIDERS, ENDPOINTS, HANDLERS }`
- `server.mjs` — Node 22 built-in HTTP server, `createServer()` exported for tests
- `lib/tools.mjs`, `lib/catalog.mjs`, `lib/free*.mjs` — copied unchanged from
  the `openoid` repo pin; imports stay relative inside `lib/`
- `test/contract.mjs` — offline checks: 49 endpoints/49 unique ids/every
  handler present/no extras, plus HTTP health, unknown endpoint and
  `compute--uuid` round-trip

## Status

`node test/contract.mjs` runs offline against `createServer()` on an ephemeral
port; handlers that call upstream providers are not exercised by the contract
test.

## License

MIT — see [LICENSE](LICENSE).
