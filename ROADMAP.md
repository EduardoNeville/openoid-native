# openoid-native — ROADMAP

Remaining work for future agents. Last verified 2026-12-16 against `main`
(`12ccf75`, the only commit in this repo) and the sibling checkouts
`~/projects/openoid`, `~/projects/openoid-gateway` and
`~/projects/openoid-gateway-plan`.

`openoid-native` is the internal HTTP backend for the **49 native endpoints**
over **38 providers** that Node Openoid used to execute in-process. It is now
the canonical home of those handlers: the gateway routes catalog rows with
`kind: "native"` here. Full design history:
`/home/eduardoneville/projects/openoid-gateway-plan/` (`PHASE-D-CUTOVER.md`,
`M3.md`, `M0.md`, `DECISIONS.md`, `DOMAIN-OPENOID-DEV.md`).

## Where the system stands

- **Canonical source of truth.** `lib/tools.mjs`, `lib/catalog.mjs`,
  `lib/free.mjs`, `lib/free-ai.mjs`, `lib/free-data.mjs`,
  `lib/free-social.mjs`, `lib/free-registry.mjs` are byte-identical copies of
  the files in `openoid` at `29ab070^` (verified with `diff` against
  `git show 29ab070^:src/<file>`). `openoid` commit `29ab070` ("cut over to
  the gateway and strip the Node tool plane") deleted them from `openoid/src`;
  `openoid/src` no longer contains any `tools.mjs`, `catalog.mjs` or
  `free*.mjs`. Copy them **here**, never back into `openoid`.
- **Handler surface.** `handler.mjs` exports `{ PROVIDERS, ENDPOINTS, HANDLERS }`,
  merging `HANDLERS` from `lib/tools.mjs` and `ALL_FREE_HANDLERS` from
  `lib/free-registry.mjs`; `lib/catalog.mjs` exports 49 `ENDPOINTS` / 38
  `PROVIDERS`; there is a 1:1 mapping between `ENDPOINTS[].handler` and the 49
  `HANDLERS` keys.
- **HTTP surface** (`server.mjs`, Node built-ins only, ESM, `package.json`
  `engines.node >= 22.5`, `"start": "node server.mjs"`):
  - `GET /health` → `200 {"ok":true,"provider":"openoid-native","endpoints":49}`
  - `POST /v1/run` `{endpoint,input}` → `200 {ok:true,endpoint,data}`; unknown
    endpoint → `404 {ok:false,error:{code:"unknown_endpoint",message}}`;
    handler errors → `{ok:false,error:{code,message}}` with status map
    `invalid_input` 400, `not_found` 404, `rate_limited` 429, everything else
    502 (including `dns_failure`, `blocked_target`, `fetch_failure`,
    `upstream_*`); body cap 1 MB; bad JSON → `400 invalid_input`.
  - Anything else → `404 {ok:false,error:{code:"not_found",message}}`.
  - `createServer()` is exported for tests; `PORT` defaults to `8080`, `HOST`
    to `0.0.0.0`.
- **Offline test.** `node test/contract.mjs` prints `20 ok`: 7 lib import/
  export checks, 6 catalog/handler checks (49 endpoints, 49 unique ids, every
  handler exists, 49 handlers, no extras), and 7 HTTP checks on an ephemeral
  port (`/health`, unknown endpoint, `compute--uuid`). It never calls a live
  upstream.
- **Build and routing.**
  - `openoid-gateway` pins this repo as submodule `servers/openoid-native`
    (currently `12ccf75`, matching this repo's `main`).
  - `openoid-gateway/deploy/Dockerfile.servers` builds one
    `openoid-servers` image (`node:24-bookworm-slim`) with
    `COPY servers/ /srv/servers/`, so this repo ships in that image.
  - Compose service `openoid-native` in
    `openoid-gateway/deploy/docker-compose.yml` uses the shared anchor:
    `command: ["node", "/srv/servers/openoid-native/server.mjs"]`, 192 MB
    memory / 0.5 CPU, `networks: [gw-net]` (`openoid-gw-net`) only, **no
    published ports**. `openoid-gateway/deploy/servers.json` maps
    `openoid-native` → `http://openoid-native:8080`.
  - Gateway builds its registry from the static hosted registry plus Node's
    `GET /internal/catalog` snapshot (refreshed every 30 s). Snapshot rows
    with `kind: "native"` become `Exec::Native { backend: "openoid-native" }`
    (`gateway/src/registry.rs:308`); `gateway/src/upstream.rs:80,123` posts
    `{endpoint: <canonical catalog id>, input}` to `{base_url}/v1/run`.
    Gateway validates `input` against the catalog `input_schema` before claim
    (`gateway/src/rest.rs:291`).
  - `deploy/gateway.toml` sets `[upstream] request_timeout = "25s"` and
    `max_inflight_per_backend = 16`, and `[breaker] failures_to_open = 5`,
    `open_for = "15s"`. All 49 native endpoints share that one
    `openoid-native` backend, semaphore and breaker.
- **Schemas survive in Node, not here.** `openoid/data/catalog.native.json`
  carries the 38 providers / 49 endpoints (`input` on all 49; free rows also
  carry a duplicate `input_schema`), identical ids/handlers/inputs to this repo's
  `lib/catalog.mjs`. `openoid/src/core.mjs` seeds from `e.input` into SQLite
  `input_schema` on every server boot (`openoid/src/server.mjs:33`); the
  gateway consumes that through `/internal/catalog`. `openoid/deploy/entrypoint.sh`
  refreshes `data/catalog.native.json` from `/app/seed` (copied in
  `openoid/Dockerfile:29`) so catalog changes ship with the image.
- **Stale wording to fix while documenting ownership (see item 3):**
  `README.md:42-43` ("copied unchanged from the `openoid` repo pin"),
  `AGENTS.md:28` ("`lib/*.mjs` are copied from the `openoid` repo"), and
  `lib/catalog.mjs:1-2` ("Handlers are implemented in `src/tools.mjs`").

## Contracts future work must not break

- Endpoint ids, provider ids, `ENDPOINTS[].handler` names, input fields, enums,
  patterns and validation semantics are the wire contract. The gateway routes
  by canonical endpoint id from Node's catalog and validates input against
  Node's `input_schema`; this server maps `endpoint` → `HANDLERS[handler]` via
  `BY_ENDPOINT` built from `ENDPOINTS` at startup (`server.mjs`).
- 1:1 mapping: 49 `ENDPOINTS` entries ↔ exactly 49 `HANDLERS` keys, no extras,
  no dropped endpoints (enforced by `test/contract.mjs`; update the test only
  with an intentional catalog change in Openoid).
- Response envelope: `{ok:true,endpoint,data}` or
  `{ok:false,error:{code,message}}`; `/health` shape
  `{ok:true,provider:"openoid-native",endpoints:49}`; status map as above;
  1 MB body cap; `404 unknown_endpoint` vs `404 not_found` distinction.
- Node 22 built-ins only: no npm dependencies, no build step, ESM. Imports
  inside `lib/` stay relative (`./tools.mjs` etc.). `node --check handler.mjs
  server.mjs lib/*.mjs test/contract.mjs` and `node test/contract.mjs` (`20 ok`)
  must stay green.
- Internal-only: never publish ports and never attach the service to
  `proxy-net`; it lives on `openoid-gw-net` and is reached only by the gateway.
  `PORT=8080`, `HOST=0.0.0.0` defaults are relied on by compose/healthcheck.
- Timeout hierarchy: gateway `request_timeout` is 25 s, so every handler path
  (including multi-hop fetches) must finish well inside 25 s and return a
  typed error before the gateway records a backend failure.
- SSRF safety: every user-supplied URL (`webgraph--page_meta`,
  `webgraph--fetch_markdown`, `webgraph--tech_fingerprint`,
  `webgraph--well_known`, all `sitedata--*`, `netintel--http_headers`, and the
  `url` passed to `jina--reader`) must be validated against
  private/loopback/link-local/CGNAT/metadata/multicast targets, with the
  connection pinned to the validated IP and every redirect hop re-validated.

## Remaining work

### 1. [P1] IP-pinned SSRF guard in `lib/tools.mjs`

`assertPublicUrl` resolves once, rejects private addresses, then `fetchDoc`
fetches **by hostname again** with `redirect: "follow"` — the DNS-rebinding
TOCTOU is explicitly marked at `lib/tools.mjs:56` ("shortcut: DNS-rebinding
TOCTOU remains (resolve here, fetch by name again)"), inherited from the old
`openoid` copy. Verified additional gaps in the same guard:

- `fetchDoc` (`lib/tools.mjs:79-86`) uses `redirect: "follow"`; redirect
  targets are never re-validated, so a public URL can 302 to
  `http://169.254.169.254/` or `http://127.0.0.1/` and bypass
  `assertPublicUrl` entirely.
- `isPrivateIp` (`lib/tools.mjs:19-42`) only matches dotted IPv4-mapped IPv6
  (`::ffff:10.0.0.1`); WHATWG `URL` normalizes that to the hex form
  (`::ffff:a00:1`), which slips through. IPv6 multicast (`ff00::/8`) is not
  blocked either.
- `netintel--http_headers` re-validates each hop manually but still uses
  `assertPublicUrl` + `fetch` by name (`lib/tools.mjs:258-267`);
  `webgraph--well_known` validates only `origin` once and then probes fixed
  paths (`lib/tools.mjs:357-369`).

All user-URL handlers above go through `fetchDoc`/`assertPublicUrl`, and every
fixed-URL HTTP handler also uses `fetchDoc` (`netintel--dns` calls
`dns.resolve*` directly), so fix the shared guard once rather than patching
individual handlers.

**Files:** `lib/tools.mjs` (`isPrivateIp`, `assertPublicUrl`, `fetchDoc`,
`http_headers`, `well_known`); new offline test, e.g. `test/ssrf.mjs`.

**Reference implementation:** `openoid-gateway/servers/secform4/lib.mjs`
(`resolvePublicUrl`/`isPrivateIp`, commit `8785288`) and
`openoid-gateway/servers/the-companies-api/lib/http.mjs` (commit `9a48617`)
already implement the M3 IP-pinned pattern: resolve once per hop, reject any
private address (including IPv4-mapped hex), connect to the pinned IP via a
custom `lookup` while preserving original `Host` and TLS `servername`,
re-validate and re-pin redirect hops (max 5), decode gzip/br.

**Acceptance criteria:**

- One DNS resolution per hop, pinned connection to the validated IP with
  original `Host`/SNI; all private/loopback/link-local/CGNAT/metadata/
  multicast v4+v6 ranges blocked (including `::ffff:a00:1` and `ff00::/8`).
- Manual redirect handling in `fetchDoc` (max 5 hops), each hop resolved,
  validated and re-pinned; `finalUrl`, `status`, `contentType`, `headers`,
  `text`, `bytes`, `truncated`, `elapsedMs` and the existing 4xx error codes
  (`not_found`, `rate_limited`, `upstream_forbidden`, `upstream_error`) stay
  the same.
- Offline rebinding test (stub `dns.lookup`): first lookup returns a public
  IP, second returns `127.0.0.1`/`10.0.0.1`; the connection must use the
  pinned first IP and never reach the private target. Also cover redirect to a
  private IP and IPv4-mapped-hex IPv6 rejection.
- `node --check handler.mjs server.mjs lib/*.mjs test/contract.mjs` passes and
  `node test/contract.mjs` still prints `20 ok`.

### 2. [P2] Live smoke test for the 49 handlers

`test/contract.mjs` only calls `compute--uuid`; none of the other 48 handlers
(47 of them call an upstream) are exercised in-repo, so parser drift in
webgraph, sitedata, netintel,
openmeteo, wikipedia, openalex, crossref, openlibrary, hackernews, github,
devto, frankfurter, coingecko, binance, coinbase, nominatim, httpbin,
dictionaryapi, genderize, nationalize, defillama, youtube, tiktok, vimeo,
dailymotion, mastodon, lemmy, peertube, openverse, jina, arbeitnow, sec-edgar,
tranco, vies, yahoo-finance-free, pollinations or openrouter-models goes
unnoticed.

**Files:** new `test/smoke.mjs` (mirror the style of e.g.
`~/projects/openoid-servers/nasdaq/test/smoke.mjs`: a `calls` list plus
per-endpoint shape checks, prints `<N> ok`, exits non-zero on drift). Optionally
add a `smoke` script to `package.json` only if useful; no CI workflow exists in
this repo, so keep it manual and do not add CI that depends on live upstreams.

**Acceptance criteria:**

- `node test/smoke.mjs` calls a live origin for every one of the 49 endpoint
  ids (or each handler group plus at least one response-shape check per
  endpoint), prints `<N> ok` and exits 0 on healthy upstreams; exits non-zero
  with the failing endpoint id on parser/shape drift.
- Uses representative inputs (e.g. `compute--uuid`, `compute--hash`,
  `netintel--dns`, `webgraph--page_meta`, one each per free cluster) with
  timeouts inside the handler budget; no credentials or keys.
- Document in `README.md` that the smoke test is manual/live and why it is
  not in CI; `node test/contract.mjs` (`20 ok`) remains the offline gate.

### 3. [P2] Document schema/index ownership and deploy bump procedure

Today the handler/index lives here while the served schemas live in Node's
catalog. A handler id or input-field change that misses either side causes
gateway `400 invalid_input` rejections (schema stale) or `404 unknown_endpoint`
from this server (id/handler missing). Write the ownership and bump runbook
into `README.md` and `AGENTS.md`, and fix the stale wording noted in "Where the
system stands" (`README.md:42-43`, `AGENTS.md:28`, `lib/catalog.mjs:1-2`).

Ownership facts to document:

- This repo owns the **handlers and the id → handler index**:
  `lib/catalog.mjs` `ENDPOINTS` (`id`, `provider`, `handler`, `input`) +
  `HANDLERS` in `lib/tools.mjs` / `lib/free*.mjs` / `lib/free-registry.mjs`;
  `server.mjs` builds its route table from `ENDPOINTS[].handler`.
- `openoid/data/catalog.native.json` owns the **served catalog rows and input
  JSON Schema** (`openoid/src/core.mjs` seeds `input` into SQLite
  `input_schema` on boot; gateway validates requests against it via
  `/internal/catalog`). Edit `input` (all 49 rows); on free rows keep the
  duplicate `input_schema` equal too — only `input` is seeded.
- Changing a field/enum/description in only one repo drifts the gateway's
  validation from the handler. `data/catalog.native.json` has no tombstone
  field and `openoid/src/core.mjs` seed is `on conflict(id) do update` only
  (never deletes), so removing/renaming a native id also requires explicitly
  retiring the old row in openoid's SQLite (`update endpoints set retired = 1
  where id = ...`) — otherwise the stale row stays listed and runnable while
  the native server returns `404 unknown_endpoint`. Existing runs keep
  referencing retired rows.

**Bump procedure (write verbatim into README/AGENTS):**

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

**Acceptance criteria:** README and AGENTS describe this repo as canonical for
handlers, Node as owner of served schemas, the exact update order including
submodule bump + both deploys, and the retired-id rule; stale copied-from
wording and `lib/catalog.mjs` header comment are corrected; no code behavior
changes.

### 4. [P2] Bounded cache / single-flight audit

The copied free modules were not part of the M0 hosted-server cache audit, but
an audit of the actual code shows **no unbounded `Map` cache exists** in
`lib/` today (contrary to the assumption that there are `Map` caches to cap):

- `lib/free.mjs:146-147` `githubCache = { key, data, expires }` with a 10-minute
  TTL (`GITHUB_CACHE_TTL`) and single-slot storage. It is bounded by size, but
  holds one repo only and has **no single-flight**, so concurrent
  `github--repo` calls for the same repo each fetch upstream; alternating
  repos thrash the slot.
- `lib/free.mjs:136-144` `nominatimLastCall` is one timestamp used for the
  1 req/s pacing guard (throws `rate_limited` rather than queueing); not a
  cache.
- `lib/tools.mjs` and the other free modules keep no module-level cache.

**Files:** `lib/free.mjs` (`githubCache`, `github--repo`); new offline test,
e.g. `test/cache.mjs`.

**Acceptance criteria:**

- Replace `githubCache` with a per-key bounded LRU (cap documented, e.g. 100
  entries) plus TTL and in-flight coalescing, following the already-proven
  helpers in `openoid-gateway/servers/the-companies-api/lib/cache.mjs`
  (`lruCache`/`singleFlight`; the M0 pattern).
- Offline test (stub `globalThis.fetch`) proves: repeated same key hits the
  cache within TTL, concurrent same-key calls make one upstream fetch, entry
  count never exceeds the cap, expired entries refetch.
- Re-audit and record in ROADMAP/README that any future cache added to
  instance-parameterized handlers (`mastodon`, `lemmy`, `peertube`) is bounded
  and coalesced; leave `nominatim` pacing behavior (429) unchanged unless a
  product decision says otherwise.
- `node test/contract.mjs` stays `20 ok`; no dependencies added.

**Done:** `githubCache` replaced by a 100-entry LRU with 10-minute TTL and
in-flight coalescing (`lib/cache.mjs` `lruCache`/`singleFlight`, used by
`lib/free.mjs`); offline coverage in `test/cache.mjs`. Re-audit confirmed no
unbounded `Map` cache exists in `lib/`; nominatim pacing (`rate_limited`/429)
is unchanged. Any future cache for instance-parameterized handlers
(`mastodon`, `lemmy`, `peertube`) must be bounded and coalesced the same way.

### 5. [P3] Timeout budget (handler < gateway 25 s)

The gateway's `[upstream] request_timeout = "25s"` is the hard ceiling; when a
handler exceeds it the gateway records a failure on the shared
`openoid-native` breaker (5 failures / 15 s opens all 49 native endpoints for
all callers). Verified current offenders:

| Handler | Current timeout | File |
| --- | --- | --- |
| `pollinations--image` | **60 000 ms** | `lib/free-ai.mjs:61` |
| `sec-edgar--company-facts` | **40 000 ms** | `lib/free-data.mjs:90` (via `jsonDoc`, default 20 s at `:12`) |
| `arbeitnow--jobs` | **30 000 ms** | `lib/free-data.mjs:77` |
| `jina--reader` | **25 000 ms** (equal to gateway limit, no margin) | `lib/free-data.mjs:70` |
| `openrouter-models--list` | **25 000 ms** (equal to gateway limit, no margin) | `lib/free-ai.mjs:74` |
| `netintel--http_headers` | up to **6 hops × 12 000 ms = 72 s** sequential | `lib/tools.mjs:258-267` |
| `webgraph--well_known` | 12 parallel probes × 8 000 ms (max ~8 s) | `lib/tools.mjs:361-363` |
| `fetchDoc` default / social `jsonDoc` / crossref | 12-15 s | `lib/tools.mjs:79`, `lib/free-social.mjs:20`, `lib/free.mjs:425` |

**Files:** `lib/free-ai.mjs`, `lib/free-data.mjs`, `lib/tools.mjs`,
`lib/free.mjs`, `lib/free-social.mjs`; test exercising the timeout/abort
behavior (offline stub or small budget helper).

**Acceptance criteria:**

- Every handler's worst-case wall time is safely below 25 s (target ≤ ~20 s),
  including sequential redirect hops: use a single overall deadline/budget per
  request (or per-hop budget that sums under the cap) rather than independent
  12-40 s timers. Specifically bring `pollinations--image`, `arbeitnow--jobs`,
  `sec-edgar--company-facts`, `jina--reader`, `openrouter-models--list` and
  `http_headers` under budget.
- Keep upstream error mapping intact (`rate_limited` 429, 4xx mapping,
  `fetch_failure`/`upstream_error` → 502) and document the 25 s gateway budget
  in `README.md`/`AGENTS.md`.
- Offline test proves a slow/never-resolving upstream is aborted within the
  budget (or the budget arithmetic for multi-hop paths is asserted); `node
  test/contract.mjs` stays `20 ok`.

### 6. [P3] Document that there is no `/openapi.json` here (do not add one)

`server.mjs` serves only `GET /health` and `POST /v1/run`; `/openapi.json`,
`/SKILL.md` and every other path return `404 not_found`. Adding an OpenAPI
document here would create a second source of truth alongside
`openoid/data/catalog.native.json` (which already holds all endpoint input
schemas and is what the gateway validates and `/openapi.json` on the gateway
documents). The route addition is explicitly **not** needed; only the
documentation note is required.

**Files:** `README.md` (one short paragraph).

**Acceptance criteria:** README states that this service intentionally has no
`/openapi.json` (and why schemas live in `openoid/data/catalog.native.json`);
no route code is added; `server.mjs` still returns 404 for unknown paths.

## Ops / runbooks

- **Local run / checks:**
  ```sh
  cd ~/projects/openoid-native
  node --check handler.mjs server.mjs lib/*.mjs test/contract.mjs
  node test/contract.mjs          # offline, prints "20 ok"
  node server.mjs                 # PORT=8080 HOST=0.0.0.0 by default
  node test/smoke.mjs             # once added; live, manual, not CI
  curl -s localhost:8080/health
  curl -s -X POST localhost:8080/v1/run \
    -H 'content-type: application/json' \
    -d '{"endpoint":"compute--uuid","input":{}}'
  ```
- **Deploy:** only through `openoid-gateway`'s workflow
  (`.github/workflows/deploy.yml`, runner `[self-hosted, linux, x64, phalanx]`).
  It checks out submodules recursively, builds
  `ghcr.io/eduardoneville/openoid-servers:sha-<gateway-sha>` locally, runs
  `docker compose -f deploy/docker-compose.yml up -d --wait --wait-timeout 180`,
  health-checks the gateway at `http://127.0.0.1:8892/health`, and rolls back
  to the previous `sha-*` tag on failure. There is no GHCR push in this
  deploy path.
- **Promote a new `openoid-native` commit:** push this repo, then bump
  `servers/openoid-native` in `openoid-gateway` and push gateway `main` (see
  item 3). Verify `git -C servers/openoid-native rev-parse HEAD` equals the new
  `main` sha before pushing.
- **Any catalog/schema change:** follow the 5-step procedure in item 3; the
  gateway polls Node `/internal/catalog` every 30 s and the native backend
  must already have the handler before the id is exposed.
- **Do not:** publish ports for `openoid-native`, attach it to `proxy-net`,
  run it as a sidecar of the Node control plane, or move `lib/*.mjs` back into
  `openoid/src`.

## History

- **2026-12-15 — Phase D cutover.** `openoid-native` was created (`12ccf75`) to
  carry the 49 native handlers after Node Openoid stopped executing tools.
  `openoid` commit `29ab070` deleted `src/tools.mjs`, `src/catalog.mjs`,
  `src/free*.mjs`, `src/free-registry.mjs`, `executor.mjs`, `mcp.mjs`,
  `docs.mjs` and their tests/audit suites; the native metadata moved to
  `openoid/data/catalog.native.json` (38 providers / 49 endpoints / 13
  categories). The files in this repo's `lib/` are byte-identical to the
  pre-cutover `openoid` copies.
- **2026-12-15 — gateway integration.** `openoid-gateway` added
  `servers/openoid-native` as a submodule, `deploy/servers.json` entry
  `openoid-native → http://openoid-native:8080`, compose service
  `openoid-native` on `openoid-gw-net`, and `kind: "native"` →
  `Exec::Native { backend: "openoid-native" }` routing from Node's snapshot.
- **2026-12-15 — M3 hardening reference.** `secform4` (`8785288`) and
  `the-companies-api` (`9a48617`) got the IP-pinned SSRF fetch pattern
  (`servers/secform4/lib.mjs`, `servers/the-companies-api/lib/http.mjs`);
  native modules were copied from the older `openoid` code and have **not**
  been migrated yet (item 1).
- **Design record:** `/home/eduardoneville/projects/openoid-gateway-plan/`,
  especially `PHASE-D-CUTOVER.md`, `M3.md`, `M0.md`, `DECISIONS.md`,
  `DOMAIN-OPENOID-DEV.md`.
