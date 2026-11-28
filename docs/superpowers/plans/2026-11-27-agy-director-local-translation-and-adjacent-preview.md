# AGY Director Local Translation and Adjacent Canvas Preview Implementation Plan

> **For agentic workers:** Use subagent-driven-development or executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable AGY Director to translate using Local OpenAI-compatible servers (`local-first` default with Colab fallback) or Koharu built-in Local GGUF (`koharu-local`), fix adjacent canvas preview cards so deleted text layers and erased/inpainted `Cleanup` artwork never revert to stale or uncleaned raw pages, and sync the updated bridge runtime into `Koharu Custom`.

**Architecture:** Extend `AgyBridgeConfig` (`normalizeConfig` in `config.mjs`) with separate `local*` and `koharuLocal*` fields alongside `colab*` fields while keeping `%USERPROFILE%\.koharu\agy-bridge-config.json` shared across installs. Route `/v1/chat/completions` and `/v1/models` through `buildUpstreamCandidates` with `:latest`-aware alias matching, response-header timeout, and `5xx`/network fallback without defaulting `undefined` partial configs inside `colab-proxy.mjs`. Expose `GET /api/proxy/status` in `startBridgeServer` (`server.mjs`) for live probing and pre-flight checks. Allowlist `get_translation_models` in both Host Relays (`agy-host-relay.ts` and `koharu-overlay.js`), synchronize `preferences` via `syncTranslationTargetViaHost` (preserving `instructions`, `target_language`, `vision`, and `reasoning`), add Director/Proxy controls plus one-click `Koharu Local (GGUF)` recovery in `panel.html` and `panel.js`, harden adjacent preview freshness and Cleanup compositing across `koharu-overlay.js`, `page-composite.ts`, `AdjacentPagePreviewOverlay.tsx`, and `providers.tsx`, and sync updated runtime files to `Koharu Custom`. Zero Rust `crates/` files are modified.

**Tech Stack:** Node.js (ESM `.mjs`, built-in `node:test`), TypeScript, React 19, TanStack Query, Vitest, Testing Library, `tsc`, `oxlint`.

**Spec:** [2026-11-27-agy-director-local-translation-design.md](file:///c:/Users/sakae/koharu/docs/superpowers/specs/2026-11-27-agy-director-local-translation-design.md)

---

## Global Constraints

- Follow TDD strictly for every code task. Write the failing test, observe it fail for the expected reason, write the minimal production change, and verify the test passes before advancing (`Sequence Work into Verifiable Units`).
- Preserve all existing DOM IDs (`#colab-url-input`, `#colab-directive-input`, `#save-config-btn`, `#wire-koharu-btn`, `#proxy-status-text`, `#agy-model-select`, `#agy-thought-select`, `#director-scope-select`, `#prepare-translate-btn`, `#prepare-tag-only-btn`, `#prepare-page-btn`, `#prepare-chapter-btn`, `#director-progress-text`), existing exports (`validateColabBaseUrl`, `normalizeConfig`, `startBridgeServer`), and existing `panel-contract.test.mjs` slice markers (`resolveLayerIdsForMove`, `let sourcesBusy = false`..`el('source-search-btn')`).
- Treat incoming `Authorization: Bearer koharu-agy-bridge` as an empty placeholder. Send configured `candidate.apiKey` when non-empty; otherwise forward any non-placeholder incoming `Authorization` header.
- Never fall back to Colab when Local returns HTTP `4xx`, and never inject `<series_context>` into `%USERPROFILE%\.koharu\config.toml` or `%USERPROFILE%\.koharu-custom\config.toml`.
- Keep all endpoint URLs (`localBaseUrl`, `colabBaseUrl`) constrained by `validateEndpointUrl` (`https://` or loopback `http://`, no embedded credentials, no non-loopback raw IPv4/metadata hosts) in `config.mjs`, `colab-proxy.mjs`, and `server.mjs`.
- Never fall back to raw uncleaned `get_thumbnail` when `prepared.page` contains a visible `Cleanup` or `Paint` raster layer (`hasVisibleCleanupOrPaint`), and bound/cooldown retries so neither `koharu-overlay.js` (0ms test timer stubs) nor TanStack Query (`retry: false` default) loops infinitely or fails to retry.
- Never use live external processes (Ollama, LM Studio, Colab) or real network calls in unit/integration tests. Stub `fetchFn` or use ephemeral `127.0.0.1:0` loopback fixtures.
- Ask owner confirmation before overwriting files outside the repo workspace (`C:\Users\sakae\AppData\Local\Koharu Custom\agy-bridge`) or restarting a running `Koharu Custom` process.

## Review Focus

Before marking the implementation complete, verify these 5 areas in the final diff and test runs.

1. Domain model fidelity (`Model the Domain`): `buildUpstreamCandidates` and `isColabAliasModel` encode the 4 route modes (`local-first`, `local-only`, `colab-only`, `koharu-local`), rewrite `:latest` variants (`koharu-translator:latest`) back to `colabModelAlias` on Colab fallback, never auto-default `undefined` `localBaseUrl` inside `colab-proxy.mjs`, and never leak local model IDs to Colab.
2. Boundary discipline (`Boundary Discipline`): `validateEndpointUrl` guards both `localBaseUrl` and `colabBaseUrl` across config, proxy, and `/api/proxy/status`; `get_translation_models` is allowlisted in both host relays and excluded from `onRefresh()` in `agy-host-relay.ts`; `koharu-local` filters strictly to `quantizations[].downloaded === true`; pre-flight `checkProxyRouteReachable` requires `local.reachable && (localModelAlias || local.models.length > 0)`.
3. Fallback, streaming, and timeout safety: `localRequestTimeoutMs` clears as soon as response headers arrive; failed `/models` probes return `{ ok: false }` (uncached, `502` in `local-only`) distinct from `200 []` (`400 no_local_model_configured`); HTTP `5xx` body reads are cancelled/bounded before fallback; `x-koharu-upstream-kind` and `x-koharu-upstream-fallback` headers are emitted across JSON, SSE, and raw text responses.
4. Preferences preservation: `syncTranslationTargetViaHost` preserves `vision`/`reasoning` on proxy modes, copies `Model.vision`/`Model.reasoning` on `koharu-local`, validates reused quantizations against the selected model's downloaded quantizations, handles empty `get_translation_models` safely when already on `local`, and never touches `instructions`, `target_language`, `generation`, or `typesetting`.
5. Adjacent preview integrity: `koharu-overlay.js` looks up `visualCacheKey` AFTER `extractManifestResourceMetadata` (including manifest `fingerprint`), stores `hasCleanup`, removes stale `<img>` and `[data-adjacent-text-layer]` nodes during retries, gates `ensureThumbUrl` on `highResRetryAfter` even when `cached` is `null`; BOTH `koharu-overlay.js` and `page-composite.ts` fail closed inside the draw loop (`if (!drawable) return null` for `layers.length > 1`), guard `if (hadMissingNonArtworkLayer)` regardless of `hasBaseArtwork`, and check `detectStrictImageMime` / `detectImageMimeType` BEFORE `% 4 === 0` in `variant === 0`; `AdjacentPagePreviewOverlay.tsx` includes `preparedRevision` in `imageRevisionKey` when `hasVisibleCleanupOrPaint(prepared?.page)` is true, overrides `retry: false` with bounded `1500ms` retry, rethrows errors/null composites on cleaned pages instead of falling through to `getThumbnail`, and clears stale uncleaned `imageInfo` on error.

---

### Task 1: Bridge Config Extensions (`scripts/agy-bridge/config.mjs`)

**Files:**
- Modify: `scripts/agy-bridge/config.mjs`
- Modify: `scripts/agy-bridge/tests/config-and-budget.test.mjs`

**Interfaces:**
- Export `ALLOWED_ROUTE_MODES = Object.freeze(['local-first', 'local-only', 'colab-only', 'koharu-local'])`
- Export `DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1'`
- Export `DEFAULT_LOCAL_REQUEST_TIMEOUT_MS = 30000`
- Export `validateEndpointUrl(rawUrl, fieldName = 'URL')` and keep `validateColabBaseUrl(rawUrl)` delegating to `validateEndpointUrl(rawUrl, 'Colab URL')`
- Export `normalizeConfig(raw)` (existing function name, extended with `translationRouteMode`, `localBaseUrl`, `localApiKey`, `localModelAlias`, `localRequestTimeoutMs`, `koharuLocalModel`, `koharuLocalQuantization`). Keep `resolveBridgeConfigPath` defaulting to `~/.koharu/agy-bridge-config.json`.

**Steps:**

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/config-and-budget.test.mjs`**

Append tests verifying default `local-first` config fields, `validateEndpointUrl` accepting loopback Ollama/LM Studio URLs and rejecting embedded credentials or RFC1918 IPs on `localBaseUrl`, `normalizeConfig` preserving backward compatibility with legacy config files lacking `local*` keys, preserving explicit `localBaseUrl: ''`, clamping/defaulting out-of-range `localRequestTimeoutMs`, and `saveBridgeConfig` merging patches without clobbering existing `localBaseUrl` or `colabBaseUrl`.

- [ ] **Step 2: Run the config test file and verify it fails**

Run: `node --test scripts/agy-bridge/tests/config-and-budget.test.mjs`
Expected: FAIL because `ALLOWED_ROUTE_MODES`, `validateEndpointUrl`, and `normalizeConfig` export/fields are not present yet.

- [ ] **Step 3: Implement config extensions in `scripts/agy-bridge/config.mjs`**

Add `ALLOWED_ROUTE_MODES`, `DEFAULT_LOCAL_BASE_URL`, `DEFAULT_LOCAL_REQUEST_TIMEOUT_MS`, extend `DEFAULT_BRIDGE_CONFIG`, generalize `validateColabBaseUrl` into `validateEndpointUrl(rawUrl, fieldName = 'URL')` while keeping `export function validateColabBaseUrl(rawUrl)`, and export `normalizeConfig(raw)` handling all new fields safely (preserving `''` when `raw.localBaseUrl === ''`, defaulting to `DEFAULT_LOCAL_BASE_URL` when `raw.localBaseUrl === undefined`).

- [ ] **Step 4: Run tests to verify Task 1 passes**

Run: `node --test scripts/agy-bridge/tests/config-and-budget.test.mjs`
Expected: PASS (all tests in `config-and-budget.test.mjs` green).

---

### Task 2: Local-First Upstream Routing, `:latest` Alias Mapping, Auth & Timeout Fallback (`scripts/agy-bridge/colab-proxy.mjs`)

**Files:**
- Modify: `scripts/agy-bridge/colab-proxy.mjs`
- Modify: `scripts/agy-bridge/tests/colab-proxy.test.mjs`

**Interfaces:**
- Export `PLACEHOLDER_PROXY_API_KEY = 'koharu-agy-bridge'`.
- Export `isColabAliasModel(model, colabModelAlias = 'koharu-translator')` matching exact alias and `:latest` variants.
- Export `buildUpstreamCandidates(config, payloadModel, discoveredLocalModels = [])` returning ordered `{ kind: 'local' | 'colab', baseUrl, apiKey, model }[]`. Treat `localBaseUrl` as configured ONLY when `typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== ''` (never auto-defaulting `undefined` to `DEFAULT_LOCAL_BASE_URL` inside `colab-proxy.mjs` so existing partial-config callers/tests remain intact).
- Internal 10s-TTL `/models` cache (`probeLocalModelsCached`) returning `{ ok: boolean, models: string[], error?: string }` with `1500ms` timeout, caching ONLY `ok === true` results so starting Ollama recovers immediately.
- Response headers: emit `x-koharu-upstream-kind: local | colab` (and `x-koharu-upstream-fallback: local->colab` when fallback occurred) across all 3 response paths (`sendJson`, SSE `writeHead`, raw text fallback).

**Steps:**

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/colab-proxy.test.mjs`**

Keep all 4 existing tests untouched (verifying zero regression on partial configs `{ colabBaseUrl: '' }` and `{ colabBaseUrl: 'https://...' }`), and add new unit and integration tests covering:
1. `isColabAliasModel('koharu-translator:latest', 'koharu-translator') === true` and `isColabAliasModel('koharu-translator', 'koharu-translator:latest') === true`, while `isColabAliasModel('gemma4:e4b', 'koharu-translator') === false`.
2. `local-first` routes to `localBaseUrl` with discovered `/models` ID (even when incoming `payload.model` is `'koharu-translator:latest'`), never calls `colabBaseUrl` when local returns `200`, emits `x-koharu-upstream-kind: local` on both JSON and SSE responses, strips placeholder `Bearer koharu-agy-bridge`, and captures `(source -> translated)` pairs into `seriesStore`.
3. `local-first` falls back to `colabBaseUrl` with rewritten `model: 'koharu-translator'` (normalizing `:latest`), `x-koharu-upstream-kind: colab`, and `x-koharu-upstream-fallback: local->colab` when local fails with `ECONNREFUSED`, local `/models` probe fails (uncached), local returns `[]` for `'koharu-translator:latest'`, local times out (`localRequestTimeoutMs`), or local returns HTTP `502` (with body stream cancelled/bounded).
4. `local-first` does NOT fall back to Colab when local returns HTTP `404` or `400`.
5. `local-only` returns `502` on local `/models` probe failure or `/chat/completions` failure, and returns `400` (`no_local_model_configured`) if `/models` returns `200 []` and `isColabAliasModel(payload.model, config.colabModelAlias)` is true.
6. `colab-only` skips local completely (both `/v1/chat/completions` and `/v1/models`) and never forwards `localModelAlias` or discovered local model IDs to Colab.
7. API key header precedence: placeholder `Bearer koharu-agy-bridge` is stripped on both `/v1/models` and `/v1/chat/completions`; configured `candidate.apiKey` overrides placeholder or empty incoming auth; explicit non-placeholder incoming `Authorization` forwards when `candidate.apiKey` is empty.
8. Slow SSE stream after local response headers arrive survives `localRequestTimeoutMs` without aborting mid-stream.
9. Invalid JSON or missing `payload.messages` returns `400` BEFORE probing `/models`, and invalid/SSRF `localBaseUrl` fails with `400` without calling `fetchFn`.

- [ ] **Step 2: Run the proxy test file and verify it fails**

Run: `node --test scripts/agy-bridge/tests/colab-proxy.test.mjs`
Expected: FAIL because `isColabAliasModel`, `buildUpstreamCandidates`, local routing, header timeout, and fallback are not implemented yet.

- [ ] **Step 3: Implement upstream candidate builder, `:latest` alias matcher, header timeout, and fallback routing in `scripts/agy-bridge/colab-proxy.mjs`**

Implement cleanly separated helpers in `scripts/agy-bridge/colab-proxy.mjs`:
- `normalizeAliasBase(name)` and `isColabAliasModel(model, colabModelAlias = 'koharu-translator')`.
- `resolveOutgoingAuthorization(incomingAuth, candidateApiKey)` treating `Bearer koharu-agy-bridge` as empty.
- `buildUpstreamCandidates(config, payloadModel, discoveredLocalModels = [])`:
  - Only adds `local` when `typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== ''` and mode allows local (`'local-first'`, `'local-only'`, `'koharu-local'`).
  - Only adds `colab` when `typeof config?.colabBaseUrl === 'string' && config.colabBaseUrl.trim() !== ''` and mode allows colab (`'local-first'`, `'colab-only'`, `'koharu-local'`).
  - For `colab`: if `isColabAliasModel(payloadModel, colabAlias)` is true, rewrite explicitly to `colabAlias`; else keep `payloadModel` only if non-empty and not equal to `localModelAlias` and not in `discoveredLocalModels`; else use `colabAlias`.
- `probeLocalModelsCached(localBaseUrl, apiKey)`: 10s TTL cache for `ok === true` results only, `1500ms` `AbortController` timeout, returns `{ ok, models, error }`.
- `fetchWithHeaderTimeout(url, init, timeoutMs)`: clears timeout immediately once `await fetchFn(url, ...)` resolves headers.
- `sendJson(res, statusCode, payload, extraHeaders = {})`, SSE `res.writeHead(200, { ..., ...extraHeaders })`, and raw text fallback all include `x-koharu-upstream-kind` and (when applicable) `x-koharu-upstream-fallback`.
- Validate `JSON.parse(bodyText)` and `Array.isArray(payload.messages)` BEFORE probing `/models`. Validate candidate URLs with `validateEndpointUrl` before calling `fetchFn`.
- On `status >= 500` when another candidate remains, cancel `upstreamRes.body?.cancel?.()` (or bound read) and proceed immediately to next candidate.
- Update `handleModelsRequest` to respect `translationRouteMode` and use `resolveOutgoingAuthorization`.

- [ ] **Step 4: Run tests to verify Task 2 passes**

Run: `node --test scripts/agy-bridge/tests/colab-proxy.test.mjs`
Expected: PASS (all existing and new proxy tests green).

---

### Task 3: Bridge Server `/api/proxy/status` Probe & `/api/config` Validation (`scripts/agy-bridge/server.mjs`)

**Files:**
- Modify: `scripts/agy-bridge/server.mjs`
- Modify: `scripts/agy-bridge/tests/server.test.mjs`

**Interfaces:**
- Extend existing `startBridgeServer(options = {})` (NOT `createAgyBridgeServer`) to accept optional `fetchFn` and pass it to both `createColabProxy` and `probeUpstreamModels`.
- Statically import `ALLOWED_ROUTE_MODES` and `validateEndpointUrl` from `./config.mjs` (never reading `configMod.*`, which is `null` when mock deps supply all 4 config callbacks in `server.test.mjs`).
- Add `GET /api/proxy/status` returning `{ ok: true, routeMode, local: { configured, reachable, baseUrl, models, error }, colab: { configured, reachable, baseUrl, models, error } }`, validating non-empty URLs via `validateEndpointUrl` before probing.
- Extend `POST / PUT /api/config` to validate `localBaseUrl` (when non-empty) via `validateEndpointUrl(body.localBaseUrl, 'Local URL')` and `translationRouteMode` against `ALLOWED_ROUTE_MODES`, returning `400` `{ ok: false, error, message }`.

**Steps:**

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/server.test.mjs`**

Add tests verifying:
1. Existing mock-deps server startup (where `configMod` is `null`) still passes all existing tests AND validates `localBaseUrl` (`400`, `error: 'invalid_local_base_url'`) and `translationRouteMode` (`400`, `error: 'invalid_translation_route_mode'`) on `POST /api/config`.
2. `POST /api/config` accepts valid Ollama/LM Studio `localBaseUrl`, `localRequestTimeoutMs`, and `koharu-local`.
3. `GET /api/proxy/status` returns `{ ok: true, routeMode, local: { configured: true, reachable: true, models: [...] }, colab: { configured: false, reachable: false, models: [] } }` using an injected mock `fetchFn`, and reports `reachable: false` without calling `fetchFn` if a persisted URL fails `validateEndpointUrl`.

- [ ] **Step 2: Run the server test file and verify it fails**

Run: `node --test scripts/agy-bridge/tests/server.test.mjs`
Expected: FAIL because `/api/proxy/status` returns 404 and `/api/config` lacks `localBaseUrl` and `translationRouteMode` validation.

- [ ] **Step 3: Implement server validation and status probe in `scripts/agy-bridge/server.mjs`**

Update `scripts/agy-bridge/server.mjs`:
- Statically import `ALLOWED_ROUTE_MODES` and `validateEndpointUrl` from `./config.mjs`.
- Forward `options.fetchFn` into `createColabProxy` and `probeUpstreamModels(baseUrl, apiKey, fetchFn, timeoutMs = 1500)`.
- Validate `localBaseUrl` and `translationRouteMode` in `POST / PUT /api/config`.
- Add `GET /api/proxy/status` probing `local` and `colab` in parallel with `Promise.all`.

- [ ] **Step 4: Run tests to verify Task 3 passes**

Run: `node --test scripts/agy-bridge/tests/server.test.mjs`
Expected: PASS (all tests in `server.test.mjs` green).

---

### Task 4: Host Relay `get_translation_models` RPC, `syncTranslationTargetViaHost`, & Pre-Flight Reachability (`agy-host-relay.ts`, `koharu-overlay.js`, `action-executor.mjs`)

**Files:**
- Modify: `packages/koharu/lib/agy-host-relay.ts`
- Modify: `packages/koharu/tests/lib/agy-host-relay.test.ts`
- Modify: `scripts/agy-bridge/koharu-overlay.js`
- Modify: `scripts/agy-bridge/action-executor.mjs`
- Modify: `scripts/agy-bridge/tests/action-executor.test.mjs`

**Interfaces:**
- Allowlist `'get_translation_models'` in `dispatchAllowlistedRpc` (`agy-host-relay.ts`) and `ALLOWED_COMMANDS` (`koharu-overlay.js`), AND add `method !== 'get_translation_models'` to the read-only `options.onRefresh()` exclusion guard in `agy-host-relay.ts:404-415`.
- Export `syncTranslationTargetViaHost({ hostRpc, config, bridgeOrigin = 'http://127.0.0.1:17420' })` in `scripts/agy-bridge/action-executor.mjs`.
- Export `checkProxyRouteReachable({ bridgeFetch, routeMode, localModelAlias = '' })` in `scripts/agy-bridge/action-executor.mjs`.
- Extend `prepareAndTranslateViaHost` to accept optional `bridgeConfig` and `bridgeOrigin`: run pre-flight `checkProxyRouteReachable` for proxy modes before running `prepare-page` (throwing `err.code = 'NO_REACHABLE_UPSTREAM'` when no permitted upstream is usable), and call `syncTranslationTargetViaHost` before invoking `process`.

**Steps:**

- [ ] **Step 1: Write failing tests in `agy-host-relay.test.ts` and `action-executor.test.mjs`**

In `packages/koharu/tests/lib/agy-host-relay.test.ts`, add a test verifying `dispatchAllowlistedRpc('get_translation_models', {})` invokes `commands.getTranslationModels`, returns the model array, and does NOT trigger `onRefresh()`.

In `scripts/agy-bridge/tests/action-executor.test.mjs`, add tests for:
1. `syncTranslationTargetViaHost` in `koharu-local`: picks downloaded `provider === 'local'` model matching `koharuLocalModel`, filters quantizations to `downloaded === true`, only reuses existing `prefs.pipeline.translation.model.quantization` if downloaded for the selected model (otherwise picks first downloaded quantization), copies `vision`/`reasoning` from the matched `Model`, calls `save_preferences` updating `pipeline.translation.model` while preserving `instructions`, `target_language`, `generation`, `providers`, and `typesetting`.
2. `syncTranslationTargetViaHost` in `koharu-local` when `get_translation_models` returns `[]` and current provider is already `'local'`: preserves existing selection safely without crashing; when current provider is NOT `'local'` and zero downloaded local models exist: rejects with an actionable error and never calls `save_preferences`.
3. `syncTranslationTargetViaHost` in `local-first` / `local-only` / `colab-only`: sets `openai-compatible.settings.base_url` to `${bridgeOrigin}/v1`, updates `pipeline.translation.model` (`provider: 'openai-compatible'`, `model: activeProxyModel`, `quantization: null`), and preserves existing `vision`, `reasoning`, `instructions`, `target_language`, and `generation`.
4. `prepareAndTranslateViaHost` with `bridgeConfig`:
   - In `local-first`, when `/api/proxy/status` reports `local.reachable: true, local.models: []` with `localModelAlias: ''` AND `colab.reachable: false`, rejects BEFORE calling `/api/agy/prepare-page` or `process` with `err.code === 'NO_REACHABLE_UPSTREAM'`.
   - In `local-first`, when `/api/proxy/status` reports `local.reachable: false` and `colab.reachable: false`, rejects BEFORE calling `/api/agy/prepare-page` or `process` with `err.code === 'NO_REACHABLE_UPSTREAM'`.
   - In `local-first`, when `/api/proxy/status` reports `local.reachable: true, local.models: ['gemma4:e4b']`, runs `prepare-page`, syncs preferences, and calls `process`.
   - In `koharu-local`, skips `/api/proxy/status`, runs `prepare-page`, syncs `koharu-local` preferences, and calls `process`.

- [ ] **Step 2: Run both test files and verify they fail**

Run:
`node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/agy-host-relay.test.ts`
`node --test scripts/agy-bridge/tests/action-executor.test.mjs`
Expected: FAIL because `get_translation_models` is disallowed and `syncTranslationTargetViaHost` / `checkProxyRouteReachable` do not exist yet.

- [ ] **Step 3: Implement host relay allowlist, `syncTranslationTargetViaHost`, and pre-flight check**

1. In `packages/koharu/lib/agy-host-relay.ts`: add `case 'get_translation_models': return await call(commands.getTranslationModels)` AND add `method !== 'get_translation_models'` to the `options.onRefresh()` exclusion check.
2. In `scripts/agy-bridge/koharu-overlay.js`: add `'get_translation_models'` to `ALLOWED_COMMANDS`.
3. In `scripts/agy-bridge/action-executor.mjs`: implement `syncTranslationTargetViaHost` and `checkProxyRouteReachable`, and wire them into `prepareAndTranslateViaHost` when `bridgeConfig` is provided.

- [ ] **Step 4: Run tests to verify Task 4 passes**

Run:
`node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/agy-host-relay.test.ts`
`node --test scripts/agy-bridge/tests/action-executor.test.mjs`
Expected: PASS.

---

### Task 5: Shared AGY Director Panel UI, Presets & One-Click Recovery (`scripts/agy-bridge/panel.html`, `scripts/agy-bridge/panel.js`)

**Files:**
- Modify: `scripts/agy-bridge/panel.html`
- Modify: `scripts/agy-bridge/panel.js`
- Modify: `scripts/agy-bridge/tests/panel-contract.test.mjs`

**Interfaces:**
- `#tab-director`: add `<select id="translate-route-select">`, `#koharu-local-row` with `<select id="koharu-local-model-select">`, and `#proxy-offline-fallback-row` (hidden by default) with `#switch-koharu-local-btn`.
- `#tab-proxy` (tab button text `Proxy` so all 5 tabs fit cleanly at 430px): add `<select id="proxy-route-select">`, `<input id="local-url-input">`, `#preset-ollama-btn`, `#preset-lmstudio-btn`, `<input id="local-model-input" list="local-model-datalist">`, `<datalist id="local-model-datalist">`, `#detect-local-btn`, `<input id="colab-model-input">`, `#proxy-upstream-status`, preserving all existing IDs.
- In `panel.js`: initialize `state.bridgeConfig = null`, keep existing slice markers (`resolveLayerIdsForMove`, `let sourcesBusy = false`..`el('source-search-btn')`) intact, and place new translation-route / preset / proxy-status / offline-recovery helpers in a dedicated sliceable block (bounded by clear comment markers `// --- Translation Target & Proxy Controls ---` .. `// --- End Translation Target & Proxy Controls ---`) so `panel-contract.test.mjs` can exercise them directly with injected `syncTranslationTargetViaHost`.

**Steps:**

- [ ] **Step 1: Write failing contract tests in `scripts/agy-bridge/tests/panel-contract.test.mjs`**

Add tests verifying:
1. All required new and legacy element IDs exist in `panel.html`.
2. Selecting `koharu-local` calls `get_translation_models`, populates only downloaded `provider === 'local'` options in `#koharu-local-model-select`, saves config to `/api/config`, updates `state.bridgeConfig`, and calls `syncTranslationTargetViaHost` preserving `instructions`.
3. Clicking `#preset-ollama-btn` sets `#local-url-input` to `http://127.0.0.1:11434/v1`; clicking `#preset-lmstudio-btn` sets it to `http://127.0.0.1:1234/v1`; clicking `#detect-local-btn` calls `/api/proxy/status` and populates `#local-model-datalist` and `#proxy-upstream-status`.
4. Saving config submits all editable fields (`translationRouteMode`, `localBaseUrl`, `localModelAlias`, `colabBaseUrl`, `colabModelAlias`, `colabSystemDirective`, `koharuLocalModel`, `koharuLocalQuantization`, `agyDefaultModel`, `agyDefaultThoughtLevel`) and formats `{ error, message }` cleanly on `400`.
5. When `Prepare & Translate` fails with `NO_REACHABLE_UPSTREAM`, `#proxy-offline-fallback-row` becomes visible, and clicking `#switch-koharu-local-btn` switches route mode to `koharu-local`, hides the banner, and syncs Koharu preferences.

- [ ] **Step 2: Run the panel contract test file and verify it fails**

Run: `node --test scripts/agy-bridge/tests/panel-contract.test.mjs`
Expected: FAIL because new UI controls and sliceable handlers are not implemented yet.

- [ ] **Step 3: Implement UI controls and handlers in `scripts/agy-bridge/panel.html` and `scripts/agy-bridge/panel.js`**

- Import `syncTranslationTargetViaHost` from `/action-executor.mjs` in `panel.js` so `wireKoharuOpenAiCompatible` and route switches share one implementation.
- Hydrate `state.bridgeConfig` in `loadConfigAndModels()` and keep it updated on config save and route/model changes.
- Pass `bridgeConfig: state.bridgeConfig` and `bridgeOrigin: BRIDGE_ORIGIN` into `prepareAndTranslateViaHost` inside `runPrepareScope`.
- On `err?.code === 'NO_REACHABLE_UPSTREAM'`, show `#proxy-offline-fallback-row` with `#switch-koharu-local-btn`; hide it when switching target or starting a new run.

- [ ] **Step 4: Run tests to verify Task 5 passes**

Run: `node --test scripts/agy-bridge/tests/panel-contract.test.mjs`
Expected: PASS (all existing and new panel tests green).

---

### Task 6: Adjacent Canvas Preview Freshness & Cleanup Composite Integrity

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js`
- Modify: `scripts/agy-bridge/tests/overlay-contract.test.mjs`
- Modify: `packages/koharu/lib/page-composite.ts`
- Modify: `packages/koharu/tests/lib/page-composite.test.ts`
- Modify: `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx`
- Modify: `packages/koharu/app/providers.tsx`
- Modify: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`

**Interfaces:**
- Helper `hasVisibleCleanupOrPaint(preparedPage)` in both `koharu-overlay.js` and `packages/koharu/lib/page-composite.ts`: returns `true` when any layer has `layer.type === 'raster'`, `effectiveLayerVisibility(layers, layer).visible === true`, `opacity > 0`, and non-empty `image`.
- Manifest fingerprint in `extractManifestResourceMetadata`: return `{ ids, dimensionsById, fingerprint }` where `fingerprint` is built from parsed resource records (`id:kind:w:h:byteSize`, or fallback `ids.join(',')`).
- In `koharu-overlay.js`:
  - Move `visualCacheKey` lookup in `tryLoadHighResPageUrl` AFTER `get_canvas_page_manifest` + `extractManifestResourceMetadata`, folding `manifestMeta.fingerprint` into `visualCacheKey` and storing `hasCleanup: hasVisibleCleanupOrPaint(prepared.page)` on cached entries.
  - Guard `if (hadMissingNonArtworkLayer) return null` regardless of `hasBaseArtwork`.
  - In `compositeDecodedLayersToDataUrl`: when `layers.length > 1`, immediately `return null` inside the draw loop if `!drawable` or `drawImage` throws, and `return null` after the loop if `toDataURL` fails (never falling back to `layers[0]`).
  - In `decodeCanvasResourcePacket` (`variant === 0`): check `detectStrictImageMime(payloadSlice)` BEFORE checking `pixelLen.value % 4 === 0`.
  - In `ensureThumbUrl(summary)`: gate on `Date.now() < highResRetryAfter.get(baseKey)` EVEN when `cached` is `null` (so 0ms timer stubs and production retries cannot spin infinitely). When `tryLoadHighResPageUrl` returns `null`:
    - If `hasVisibleCleanupOrPaint(preparedPagesCache.get(summary.id)?.page)` is `true`, NEVER fall back to `get_thumbnail`; keep `cached` ONLY if `cached?.source === 'highres' && cached?.hasCleanup === true`; otherwise delete stale `cached`, set `highResRetryAfter.set(baseKey, Date.now() + 1500)`, call `scheduleStripRetry(1500)`, and return `null`.
    - Only fall back to `get_thumbnail` when the page has NO visible `Cleanup`/`Paint` raster layer.
  - In `renderAdjacentStrip` and `upsertAdjacentCard`: do not pass stale `prevCachedThumb` / `nextCachedThumb` when `isThumbEntryStale` is true and `!cached.hasCleanup`; remove stale `<img>` child when `thumbUrl === null` on a cleaned card; always invoke `ensureCardTextLayers(card, prepared.page, summary)` right after `ensureThumbUrl` settles (even if `url === null`), and clear stale `[data-adjacent-text-layer]` nodes when `preparedPagesCache` is cleared on `project.revision` advance or mutating RPCs (`process`, `undo`, `delete_layers`, `add_text_box`, `set_source_text`, `set_translation`, `set_visibility`, `set_geometry`, `move_layer`, `set_page_chapter`).
- In `packages/koharu/lib/page-composite.ts`:
  - Export `hasVisibleCleanupOrPaint(preparedPage: Page | null | undefined): boolean`.
  - In `decodeCanvasResourcePacket` (`variant === 0`): check `detectImageMimeType(payloadSlice)` BEFORE `pixelLen.value % 4 === 0`.
  - In `loadPreparedPageComposite`: guard `if (hadMissingNonArtworkLayer)` regardless of `hasBaseArtwork`.
  - In `compositeDecodedLayersToBlob`: when `layers.length > 1`, immediately `return null` inside the draw loop if `!drawable` or `drawImage` throws, and `return null` after the loop if `toBlob` returns `null` (never falling back to `layers[0]`).
- In `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx` and `packages/koharu/app/providers.tsx`:
  - In `AdjacentPageCard`: read `project?.revision` via `useProject()`, invalidate `preparedPageKey(summary.id)` whenever `project.revision` changes, set `imageRevisionKey = (hasUnkeyedVisualLayer || hasCleanup) ? preparedRevision : null`, override global `retry: false` with `retry: (count) => hasCleanup && count < 3` and `retryDelay: 1500`, rethrow on `blob === null` or caught error when `hasCleanup` is `true` (never falling through to `commands.getThumbnail`), and clear stale uncleaned `imageInfo` if `artworkQuery.isError` occurs.
  - In `providers.tsx`: invalidate `['prepared-page']` when `project.revision` or `project.name` changes, and call `queryClient.removeQueries({ queryKey: ['prepared-page'] })` when `project === null`.

**Steps:**

- [ ] **Step 1: Write failing tests and update the superseded missing-Cleanup assertion**

1. In `scripts/agy-bridge/tests/overlay-contract.test.mjs`:
   - Update existing test at lines `1995-2124` (which previously asserted `data-preview-source === 'thumbnail'` when `Cleanup` was missing) to assert the new invariant: `get_thumbnail` is NOT called and no `data-preview-source="thumbnail"` `IMG` is rendered while `cleanupAvailable === false`, no infinite retry spin occurs under the 0ms timer stub, and once `cleanupAvailable = true` and `projectRevision` advances, the card transitions cleanly to `data-preview-source="highres"`.
   - Add tests verifying:
     - Stale revision-1 uncleaned cache is deleted and never shown when revision advances and `Cleanup` fails compositing.
     - `compositeDecodedLayersToDataUrl` with `[artwork, Cleanup]` returns `null` when `decodeToCanvasDrawable` returns `null` for `Cleanup` inside the draw loop.
     - Unkeyed artwork + missing `Cleanup` fails closed (`return null`).
     - In-place `Cleanup` edit (same `image` ID, different manifest `byteSize`, bumped `project.revision`) bypasses stale `visualCacheKey` and re-composites fresh `Cleanup`.
     - `decodeCanvasResourcePacket` decodes a non-4-byte-aligned PNG inside `KHRRSRC` `variant === 0`.
     - Deleting text layers + advancing `project.revision` clears stale `[data-adjacent-text-layer]` DOM elements even while high-res image is retrying.

2. In `packages/koharu/tests/lib/page-composite.test.ts`:
   - Test `hasVisibleCleanupOrPaint` (visible raster vs hidden group vs `image: null`).
   - Test `loadPreparedPageComposite` with `[artwork, Cleanup]` returns `null` when `Cleanup` fails `decodeToCanvasSource` inside the draw loop OR when `canvas.getContext('2d')` / `toBlob` fails after the loop, AND when artwork is unkeyed while `Cleanup` resource is missing.
   - Test `decodeCanvasResourcePacket` decodes a non-4-byte-aligned PNG inside `KHRRSRC` `variant === 0`.

3. In `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`:
   - Test that when `project.revision` advances (`1 -> 2`) with unchanged `layer_count = 2` and an in-place `Cleanup` edit (same `image` ID, bumped `prepared.revision`) on next page `page-3`, `prepareCanvasPage('page-3')` and `loadPreparedPageComposite` re-run and update the rendered `<img>`.
   - Test that when `page-3` has a visible `Cleanup` raster layer and `getCanvasPageResource` fails for `Cleanup` (throwing `Incomplete composite`), `AdjacentPagePreviewOverlay` does NOT call `commands.getThumbnail('page-3')`.

- [ ] **Step 2: Run the 3 test files and verify they fail**

Run:
`node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
`node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/page-composite.test.ts tests/components/adjacent-page-transfer.test.tsx`
Expected: FAIL on all newly added freshness, loop fail-closed, unkeyed-artwork guard, and cleaned-page no-raw-thumbnail tests.

- [ ] **Step 3: Implement fixes in `koharu-overlay.js`, `page-composite.ts`, `AdjacentPagePreviewOverlay.tsx`, and `providers.tsx`**

Apply all 4 targeted file updates matching the Interfaces section above.

- [ ] **Step 4: Run tests to verify Task 6 passes**

Run:
`node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
`node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/page-composite.test.ts tests/components/adjacent-page-transfer.test.tsx`
Expected: PASS (all tests in those 3 files green).

---

### Task 7: Full Automated Verification Sweep

**Files:**
- None (verification only)

**Steps:**

- [ ] **Step 1: Run full AGY bridge test suite**

Run: `node --test scripts/agy-bridge/tests/*.test.mjs`
Expected: PASS (every bridge test passes, zero failures).

- [ ] **Step 2: Run Koharu frontend test, typecheck, and lint suite (including all caller regression tests)**

Run:
`node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/agy-host-relay.test.ts tests/lib/page-composite.test.ts tests/lib/providers-debounce.test.ts tests/components/agy-director.test.tsx tests/components/adjacent-page-transfer.test.tsx tests/components/editor-components.test.tsx tests/components/ui-fixes.test.tsx`
`node .\node_modules\typescript\bin\tsc -p packages\koharu\tsconfig.json --noEmit`
`node .\node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
Expected: All 7 Vitest files pass, `tsc --noEmit` exits 0, `oxlint` reports zero errors.

---

### Task 8: Sync Updated Bridge Runtime into Koharu Custom

**Files:**
- Sync runtime `.mjs`, `.js`, `.html` files from `scripts/agy-bridge/` to `dist/koharu-custom/agy-bridge/` (and, after owner confirmation, to `C:\Users\sakae\AppData\Local\Koharu Custom\agy-bridge\`).

**Steps:**

- [ ] **Step 1: Sync `scripts/agy-bridge/` runtime files into `dist/koharu-custom/agy-bridge/`**

Copy only runtime files (`*.mjs`, `*.js`, `*.html`, excluding `tests/`) from `scripts/agy-bridge/` to `dist/koharu-custom/agy-bridge/` and verify matching SHA-256 hashes (`Get-FileHash`).

- [ ] **Step 2: Confirm with owner before syncing installed `AppData\Local\Koharu Custom\agy-bridge\` and restarting Koharu Custom**

Once the owner approves writing outside the workspace and restarting the app:
1. Copy the verified runtime files into `C:\Users\sakae\AppData\Local\Koharu Custom\agy-bridge\`.
2. Restart `Koharu Custom` directly (do not call `POST /api/shutdown` without the running launcher's secret `x-koharu-shutdown-token`).
3. Verify `GET http://127.0.0.1:17420/api/proxy/status` returns `{ ok: true, routeMode: 'local-first', ... }`.

---

## Self-Review

1. Spec coverage: Every section (4.1 through 4.7) in [2026-11-27-agy-director-local-translation-design.md](file:///c:/Users/sakae/koharu/docs/superpowers/specs/2026-11-27-agy-director-local-translation-design.md) maps directly to Tasks 1 through 8.
2. Adversarial review audit (14 findings, 5 P0 / 7 P1 / 2 P2): Every finding is resolved across Spec and Plan (`normalizeConfig`, `startBridgeServer`, static `config.mjs` imports, partial-config safety in `colab-proxy.mjs`, `:latest` rewrite on Colab fallback, uncached failed `/models` probes, SSE/JSON/text response headers, `get_translation_models` excluded from `onRefresh()`, `panel-contract.test.mjs` slice preservation, `overlay-contract.test.mjs:1995-2124` contract update + `highResRetryAfter` spin guard, `visualCacheKey` after manifest fetch, `AdjacentPagePreviewOverlay.tsx` bounded retry + rethrow + keyed-Cleanup `preparedRevision` + error clearing, caller regression tests in Task 7, and direct Koharu Custom restart in Task 8).
3. Placeholder scan: Zero TBDs, zero guessed symbols, zero skipped assertions.
4. Safety invariants: `validateEndpointUrl` SSRF guard, downloaded-only `koharu-local` check, no `4xx` fallback to Colab, no mutation of `config.toml` instructions, pre-flight reachability check with explicit one-click recovery, and no raw `get_thumbnail` fallback on pages with visible `Cleanup`/`Paint` layers are enforced and tested.
