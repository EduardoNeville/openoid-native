# AGENTS — `openoid-native`

`openoid-native` is the internal backend for the 49 native endpoints that Node
Openoid used to run in-process. It is a Node 22 ESM HTTP service (built-ins
only) that the gateway calls as provider `openoid-native` over
`POST /v1/run`, with the same envelope as the 14 hosted server repos.

## Commands

- `node --check handler.mjs server.mjs lib/*.mjs test/contract.mjs test/timeout.mjs` — syntax check
- `node test/contract.mjs` — offline contract test; must exit 0 and print `<N> ok`
- `node test/timeout.mjs` — offline timeout-budget test; must exit 0 and print `<N> ok`
- `node server.mjs` — run locally (`PORT` defaults to 8080, `HOST` to 0.0.0.0)

## Never change

- Endpoint ids, provider ids, handler names, input fields, enums and validation
  semantics in `lib/catalog.mjs` and `lib/free*.mjs`.
- Response envelope: `POST /v1/run` → `{ok:true,endpoint,data}` or
  `{ok:false,error:{code,message}}`; `/health` →
  `{ok:true,provider:'openoid-native',endpoints:49}`.
- The 1:1 mapping between the 49 `ENDPOINTS[].handler` names and the 49 keys
  in `HANDLERS`; no endpoint or handler may be added or dropped without a
  catalog change in Openoid.

## Rules

- Node 22 built-ins only: no npm dependencies, no build step, ESM.
- `lib/*.mjs` are copied from the `openoid` repo; their imports must stay
  relative inside `lib/` and they must load with `node --check`.
- Keep the HTTP status map: `invalid_input` 400, `not_found` 404,
  `rate_limited` 429, any other handler error 502, unknown endpoint 404.
- Update `test/contract.mjs` when the endpoint/handler count or contract
  changes.
- Timeout budget: the gateway `[upstream] request_timeout` is 25 s, so every
  handler path must finish inside `REQUEST_BUDGET_MS` (20 s) in `lib/tools.mjs`.
  Keep per-call timeouts under that constant; multi-hop handlers must share one
  absolute deadline via `budgetTimeout()` rather than independent timers.

## Done

- `node --check` passes on changed files
- `node test/contract.mjs` exits 0 and prints `<N> ok`
- `node test/timeout.mjs` exits 0 and prints `<N> ok`
- `git status` is clean and the commit message names the change
