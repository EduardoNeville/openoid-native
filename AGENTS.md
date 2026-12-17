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
  matching catalog row update in `openoid/data/catalog.native.json` (and
  retiring any removed id in openoid's SQLite; see Ownership).

## Rules

- Node 22 built-ins only: no npm dependencies, no build step, ESM.
- `lib/*.mjs` are canonical in this repo (the handler implementations and the
  id → handler index; no longer copied from `openoid`); their imports must
  stay relative inside `lib/` and they must load with `node --check`.
- Keep the HTTP status map: `invalid_input` 400, `not_found` 404,
  `rate_limited` 429, any other handler error 502, unknown endpoint 404.
- Update `test/contract.mjs` when the endpoint/handler count or contract
  changes.
- Timeout budget: the gateway `[upstream] request_timeout` is 25 s, so every
  handler path must finish inside `REQUEST_BUDGET_MS` (20 s) in `lib/tools.mjs`.
  Keep per-call timeouts under that constant; multi-hop handlers must share one
  absolute deadline via `budgetTimeout()` rather than independent timers.

## Ownership: handlers vs. served schemas

- **This repo (`openoid-native`) owns the handlers and the id → handler index:**
  `lib/catalog.mjs` `ENDPOINTS` (`id`, `provider`, `handler`, `input`), the
  `HANDLERS` implementations in `lib/tools.mjs` / `lib/free*.mjs` /
  `lib/free-registry.mjs`, and `server.mjs`, which builds its route table from
  `ENDPOINTS[].handler` (`BY_ENDPOINT`).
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

## Done

- `node --check` passes on changed files
- `node test/contract.mjs` exits 0 and prints `<N> ok`
- `node test/timeout.mjs` exits 0 and prints `<N> ok`
- `git status` is clean and the commit message names the change
