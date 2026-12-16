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
node test/contract.mjs     # offline contract test, prints "20 ok"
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

```sh
curl -s localhost:8080/health
curl -s -X POST localhost:8080/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"compute--uuid","input":{}}'
```

## Layout

- `handler.mjs` — exports `{ PROVIDERS, ENDPOINTS, HANDLERS }`
- `server.mjs` — Node 22 built-in HTTP server, `createServer()` exported for tests
- `lib/tools.mjs`, `lib/catalog.mjs`, `lib/free*.mjs` — seeded from the
  `openoid` repo pin; imports stay relative inside `lib/`
- `test/contract.mjs` — offline checks: 49 endpoints/49 unique ids/every
  handler present/no extras, plus HTTP health, unknown endpoint and
  `compute--uuid` round-trip
- `test/smoke.mjs` — manual live check: every one of the 49 endpoints through
  `POST /v1/run` with a response-shape check per endpoint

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
