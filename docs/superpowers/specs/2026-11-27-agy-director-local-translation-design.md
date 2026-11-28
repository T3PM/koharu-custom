# Koharu AGY Director Local Translation & Local-First Proxy Design

> **Status**: Ready for Review & Approval (Builder Check Passed & Incorporated)  
> **Target Workspace**: `c:\Users\sakae\koharu` (`MIT OR Apache-2.0`)  
> **Scope**: `scripts/agy-bridge/` (`config.mjs`, `colab-proxy.mjs`, `server.mjs`, `action-executor.mjs`, `panel.html`, `panel.js`, `koharu-overlay.js`), `packages/koharu/` (`lib/agy-host-relay.ts`, `lib/page-composite.ts`, `components/editor/AdjacentPagePreviewOverlay.tsx`, `app/providers.tsx`), and test suites. Zero Rust `crates/` edits.

---

## 1. Intent & Why

Today, AGY Director's translation proxy (`scripts/agy-bridge/colab-proxy.mjs`) assumes a single upstream URL (`colabBaseUrl` pointing to a rotating `https://*.trycloudflare.com/v1` Colab tunnel), and the panel (`panel.html`, `panel.js`) has no way to select or route translation to a local model.

When the owner wants to translate without starting Google Colab, two local paths exist in Koharu's ecosystem:

1. **Local OpenAI-compatible Server** (Ollama on `http://127.0.0.1:11434/v1` or LM Studio on `http://127.0.0.1:1234/v1`) routed through AGY Bridge Proxy (`http://127.0.0.1:17420/v1`), preserving `<= 380`-token Series Memory (`StoryBeats`, `Addressee`, `recentTranslatedLines`), persona deduplication, and system directives, with automatic fallback to Colab if the local server is closed.
2. **Koharu Built-in Local GGUF** (`provider: "local"`, e.g. `gemma4-e4b-it` `Q4_K_XL` configured in `config.toml`) executed directly inside `koharu.exe`.

This design makes AGY Director support **both** local translation paths, defaults to **Local Server -> Colab** (`local-first`), and automatically synchronizes Koharu's active `pipeline.translation.model` from the AGY Director panel.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Default `local-first` Proxy Routing**: Try `localBaseUrl` (default `http://127.0.0.1:11434/v1`) first on `/v1/chat/completions`, and automatically fall back to `colabBaseUrl` on connection/network errors, timeouts, or HTTP `5xx` responses when `colabBaseUrl` is configured.
- **Explicit 4-Mode Translation Target Selector**: Support `local-first` (`Local Server -> Colab`), `local-only` (`Local Server Only`), `colab-only` (`Colab Only`), and `koharu-local` (`Koharu Local GGUF`) directly in the Director tab and Proxy tab.
- **Independent Local & Colab Configuration + Model Mapping**: Separate `localBaseUrl`, `localApiKey`, `localModelAlias` (with `/v1/models` auto-discovery and quick presets for Ollama `11434/v1` and LM Studio `1234/v1`) from `colabBaseUrl`, `colabApiKey`, `colabModelAlias`. Rewrite the outgoing `model` field per upstream so Colab never receives a local-only model ID and Local never receives `koharu-translator`.
- **Automatic Koharu `pipeline.translation.model` Sync**: Expose `get_translation_models` in both Host Relays (`agy-host-relay.ts` and `koharu-overlay.js`), list installed `provider === 'local'` models in AGY Director, and automatically update Koharu's `preferences` (`pipeline.translation.model` and `providers.openai-compatible.settings.base_url`) when switching targets or clicking **Prepare & Translate**.
- **Preserve Existing Contracts**: Keep all existing `panel.html` element IDs, `config.mjs` fields, SSRF validation rules, and Series Memory / token-budget behavior intact.

### Non-Goals
- Replacing `agy acp` (Gemini Vision) for page speaker/layout tagging.
- Modifying Rust `crates/` or injecting `StoryBeats` / `recentTranslatedLines` into `config.toml`'s `[pipeline.translation].instructions` for `koharu-local` (which would pollute user instructions on disk).
- Auto-starting external Ollama/LM Studio processes from Node.

### Anti-Goals
- **Never fall back to Colab on HTTP `4xx` from Local Server**: A `404` (misspelled `localModelAlias`) or `400` indicates a local configuration bug and must surface clearly instead of silently burning Colab.
- **Never forward a local-only model ID (e.g. `gemma4:e4b`) to Colab**, and never forward `colabModelAlias` (`koharu-translator`) to Local Server when `localModelAlias` is set or discoverable.
- **Never overwrite `preferences.pipeline.translation.instructions`, `target_language`, or `generation`** when syncing `pipeline.translation.model` or `openai-compatible` `base_url`.
- **Never bypass SSRF/loopback validation**: `localBaseUrl` must pass the exact same `validateEndpointUrl` rules as `colabBaseUrl` (`https://` or loopback `http://`, no credentials, no RFC1918/metadata IPs).

---

## 3. Approaches Considered & Selection

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. Dual-Path Bridge Routing + Auto-Synced Host Preferences *(Selected)*** | Extend `AgyBridgeConfig` with `translationRouteMode`, `localBaseUrl`, `localApiKey`, `localModelAlias`, `koharuLocalModel`, and `koharuLocalQuantization`. Build a candidate upstream list in `colab-proxy.mjs` per route mode, expose `GET /api/proxy/status` in `server.mjs`, expose `get_translation_models` in both Host Relays, and sync `pipeline.translation.model` via `action-executor.mjs`. | Supports both Ollama/LM Studio (with full Series Memory + Colab fallback) and Koharu built-in GGUF (`gemma4-e4b-it`) from one UI without touching Rust `crates/`. |
| **2. Single-URL Profile Presets Only** | Keep one `colabBaseUrl` field and add UI buttons to overwrite it with Ollama/LM Studio/Colab URLs. | Rejected: destroys saved Colab URL on switch, cannot perform `local-first` -> `colab` automatic fallback, and cannot switch to Koharu Local GGUF. |
| **3. Mutate `config.toml` Instructions for `koharu-local` Series Memory** | Write `<series_context>` into `pipeline.translation.instructions` before calling `process`. | Rejected: `process` returns an async `jobId` with no synchronous completion hook in the overlay, risking stale `<series_context>` permanently stuck in `config.toml`. |

**Decision**: Proceed with **Approach 1**.

---

## 4. Architecture & Domain Design

### 4.1 Domain Types & Config (`scripts/agy-bridge/config.mjs`)

```ts
export type TranslationRouteMode = 'local-first' | 'local-only' | 'colab-only' | 'koharu-local'

export interface AgyBridgeConfig {
  port: number // default 17420
  translationRouteMode: TranslationRouteMode // default "local-first"
  localBaseUrl: string // default "http://127.0.0.1:11434/v1"
  localApiKey: string // default ""
  localModelAlias: string // default "" (empty = auto-discover /models or payload.model)
  localRequestTimeoutMs: number // default 30000 (headers/first-byte timeout)
  koharuLocalModel: string // default "" (e.g. "gemma4-e4b-it")
  koharuLocalQuantization: string // default "" (e.g. "Q4_K_XL")
  colabBaseUrl: string // default ""
  colabApiKey: string // default ""
  colabModelAlias: string // default "koharu-translator"
  colabContextBudgetTokens: number // default 380
  colabSystemDirective: string // default ""
  agyDefaultModel: string // default "gemini-3.8-flash"
  agyDefaultThoughtLevel: 'low' | 'medium' | 'high' | 'xhigh' // default "low"
  acpMaxTurnsPerSession: number // default 4
}
```

- `validateColabBaseUrl(rawUrl)` remains exported under its original name (plus an alias `validateEndpointUrl(rawUrl, fieldName)`) and validates both `colabBaseUrl` and `localBaseUrl`.
- Existing `normalizeConfig(raw)` in `config.mjs` keeps its exact export name. Missing fields in existing `%USERPROFILE%\.koharu\agy-bridge-config.json` files normalize cleanly to defaults (`translationRouteMode: 'local-first'`, `localBaseUrl: 'http://127.0.0.1:11434/v1'`).
- `agy-bridge-config.json` remains shared in `%USERPROFILE%\.koharu\agy-bridge-config.json` across Normal and Custom installs (`KOHARU_BRIDGE_CONFIG_PATH` override still respected).

### 4.2 Proxy Upstream Candidate Table & Fallback (`scripts/agy-bridge/colab-proxy.mjs`)

Model routing as a pure candidate-builder function `buildUpstreamCandidates(config, payloadModel, discoveredLocalModels)` plus alias matcher `isColabAliasModel(model, colabModelAlias)`:

- **`isColabAliasModel(model, colabModelAlias)`**: normalizes optional `:latest` tag suffixes so both `koharu-translator` and `koharu-translator:latest` (the actual value observed in `.koharu-custom/config.toml`) match `config.colabModelAlias`.

| `translationRouteMode` | Ordered Upstream Candidates | Behavior When Empty / Unconfigured |
|---|---|---|
| `local-first` | `[localCandidate, colabCandidate]` (skipping any unconfigured side) | `400` (`no_upstream_configured`) if both `localBaseUrl` and `colabBaseUrl` are empty |
| `local-only` | `[localCandidate]` | `400` (`invalid_local_base_url`) if `localBaseUrl` is empty |
| `colab-only` | `[colabCandidate]` | `400` (`invalid_colab_base_url`) if `colabBaseUrl` is empty |
| `koharu-local` | Falls back to `[localCandidate, colabCandidate]` if `/v1/chat/completions` is called directly (e.g. manual `Run`) | Same as `local-first` |

Each candidate carries `{ kind: 'local' | 'colab', baseUrl, apiKey, model }`:
- **Partial config safety**: inside `colab-proxy.mjs`, treat `localBaseUrl` as configured ONLY when `typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== ''`. Never auto-default `undefined` to `DEFAULT_LOCAL_BASE_URL` inside `colab-proxy.mjs` (only `normalizeConfig` in `config.mjs` supplies that default) so existing partial-config callers/tests remain intact. Validate non-empty `localBaseUrl` and `colabBaseUrl` with `validateEndpointUrl` before fetching.
- **Model resolution** *(Architect call resolving empty `/models`, `:latest` tags, and cold-cache edge cases)*:
  - Validate request JSON and `Array.isArray(payload.messages)` BEFORE probing `/models`.
  - For `local`: use `config.localModelAlias` if non-empty; else consult a short-lived (10s TTL, successful probes only, never caching failures) `${localBaseUrl}/models` cache returning `{ ok, models, error }`, performing a blocking `1500ms` `GET ${localBaseUrl}/models` probe if uncached.
    - If that `/models` probe fails (`ok === false`, network error/timeout/`5xx`), treat `local` as unreachable and fall back to `colab` (in `local-first`) or return `502` (in `local-only`).
    - If `/models` returns `>= 1` model, use `models[0].id`.
    - If `/models` returns `[]` and `isColabAliasModel(payload.model, config.colabModelAlias)` is true (or `payload.model` is empty), skip `local` in `local-first` (fall back to `colab`) or return `400` (`no_local_model_configured`) in `local-only`; otherwise use `payload.model`.
  - For `colab`: if `isColabAliasModel(payload.model, config.colabModelAlias)` is true, rewrite explicitly to `config.colabModelAlias || 'koharu-translator'` (stripping `:latest` mismatch). Otherwise, if `payload.model` is non-empty AND does not equal `config.localModelAlias` and is not a discovered local-only model ID, use `payload.model`; otherwise use `config.colabModelAlias || 'koharu-translator'`.
- **Timeout & Header Auth Policy** *(Architect calls)*:
  - **Local response-headers timeout**: pass an `AbortController` with `localRequestTimeoutMs` (default `30000`ms, configurable) to `fetchFn` for `local` `/chat/completions`, clearing the timer as soon as response headers arrive so `ECONNREFUSED` fails immediately, hung sockets time out, and slow cold-loaded local streams are never cut off mid-generation.
  - **API key precedence**: treat incoming `Authorization: Bearer koharu-agy-bridge` as an empty placeholder. When `candidate.apiKey` is non-empty, send `Bearer ${candidate.apiKey}` for that upstream; otherwise forward any non-placeholder incoming `Authorization` header.
- **Fallback rule in `handleChatCompletions`**:
  - Try candidate `i` in order using `fetchFn`.
  - If `fetchFn` rejects (connection refused, DNS error, abort/timeout) OR returns `status >= 500`:
    - If another candidate exists, cancel/bound reading the failed `5xx` body so stalled error streams never block fallback, record the error, and continue to the next candidate (`x-koharu-upstream-fallback` response header set when fallback occurs).
    - If no candidates remain, return HTTP `502` OpenAI-format JSON error summarizing attempted upstreams.
  - If upstream returns HTTP `4xx`: return that `4xx` response immediately without falling back.
  - If upstream returns `200`: emit `x-koharu-upstream-kind: local | colab` (and `x-koharu-upstream-fallback` when fallback occurred) across all 3 response paths (JSON, SSE, raw text fallback), stream SSE or forward JSON verbatim, and capture `(source -> translated Thai)` pairs into `seriesStore.appendTranslatedLines()` identically for both `local` and `colab`.
- **`GET /v1/models`**:
  - Respects `translationRouteMode` (e.g. `colab-only` does not probe `localBaseUrl`), uses `resolveOutgoingAuthorization` so placeholder `Bearer koharu-agy-bridge` is never leaked, merges discovered models from active upstreams plus `colabModelAlias` / `localModelAlias` fallback entries so Koharu's model list is never empty.

### 4.3 Bridge HTTP Endpoints (`scripts/agy-bridge/server.mjs`)

- Add `GET /api/proxy/status`: validates non-empty URLs via `validateEndpointUrl`, probes `localBaseUrl/models` and `colabBaseUrl/models` (short `1500ms` timeout) and returns `{ ok: true, routeMode, local: { configured, reachable, baseUrl, models, error }, colab: { configured, reachable, baseUrl, models, error } }`.
- Keep existing `/api/config` (`GET`, `POST`, `PUT`): statically import `ALLOWED_ROUTE_MODES` and `validateEndpointUrl` from `./config.mjs` (never dereferencing nullable `configMod`), validate both `colabBaseUrl` and `localBaseUrl` when non-empty, and validate `translationRouteMode` against `ALLOWED_ROUTE_MODES` (returning `400` `{ ok: false, error, message }`).

### 4.4 Host Relay & Action Executor (`agy-host-relay.ts`, `koharu-overlay.js`, `action-executor.mjs`)

1. **Allowlist `get_translation_models`**:
   - Add `'get_translation_models'` to `ALLOWED_COMMANDS` in `scripts/agy-bridge/koharu-overlay.js`.
   - Add `case 'get_translation_models': return await call(commands.getTranslationModels)` to `dispatchAllowlistedRpc` AND exclude `'get_translation_models'` from the post-RPC `options.onRefresh()` trigger in `packages/koharu/lib/agy-host-relay.ts`.
2. **`syncTranslationTargetViaHost({ hostRpc, config, bridgeOrigin })` in `action-executor.mjs`**:
   - Reads `prefs = await hostRpc.invoke('get_preferences')`.
   - When `config.translationRouteMode === 'koharu-local'` *(Architect call for downloaded-only safety)*:
     - Fetches `models = await hostRpc.invoke('get_translation_models').catch(() => [])`.
     - Filters `provider === 'local'` models to entries having at least one quantization with `downloaded === true` (and filters quantizations to `downloaded === true`).
     - Selects matching downloaded model by `config.koharuLocalModel`, falling back to existing `prefs.pipeline.translation.model` (if `provider === 'local'` and `model` is set) or the first downloaded `local` model. If `models` has no downloaded entries AND `prefs.pipeline.translation.model.provider === 'local'`, preserves the existing local selection safely without dereferencing a null `chosenModel`. If no downloaded `local` model exists and current provider is not `'local'`, throws an actionable error instead of triggering an unintended multi-GB download.
     - Resolves quantization (`config.koharuLocalQuantization` if present in `chosenModel`'s downloaded quantizations, else existing quantization ONLY if present in `chosenModel`'s downloaded quantizations, else first downloaded quantization `id ?? null`) and copies `vision` / `reasoning` booleans from the matched `Model` entry (defaulting to `false`).
     - Calls `save_preferences` updating only `pipeline.translation.model` (preserving `instructions`, `target_language`, `generation`, `providers`, `typesetting`).
   - When `config.translationRouteMode` is `'local-first'`, `'local-only'`, or `'colab-only'`:
     - Updates `providers.entries` so `openai-compatible` points `settings.base_url` to `${bridgeOrigin}/v1` (with fallback credential `'koharu-agy-bridge'` if unconfigured).
     - Preserves existing `prefs.pipeline.translation.model.vision` and `reasoning` booleans (defaulting to `false` only if undefined) while updating `provider: 'openai-compatible'`, `model: activeProxyModel`, `quantization: null` where `activeProxyModel` prefers `config.localModelAlias` (when local-first/local-only) or `config.colabModelAlias || 'koharu-translator'`.
     - Calls `save_preferences` preserving all other `pipeline.translation`, `providers`, and `typesetting` fields.
3. **`prepareAndTranslateViaHost` in `action-executor.mjs`**:
   - Accepts optional `bridgeConfig` and `bridgeOrigin`.
   - For proxy modes (`local-first`, `local-only`, `colab-only`), when `bridgeConfig` is provided, performs a pre-flight `GET /api/proxy/status` reachability check (`checkProxyRouteReachable`) before running `prepare-page` or `process`. Treat `local` as usable ONLY when `local.reachable && (Boolean(bridgeConfig.localModelAlias?.trim()) || local.models.length > 0)`. If no permitted upstream is usable for the selected route mode, throws a structured error (`code: 'NO_REACHABLE_UPSTREAM'`) instead of wasting Gemini Vision calls or silently switching providers.
   - Calls `syncTranslationTargetViaHost` before invoking `hostRpc.invoke('process', { scope, operation: { operation: 'only', stage: 'translation' } })`.

### 4.5 Shared Panel UI (`scripts/agy-bridge/panel.html`, `panel.js`)

- **Director Tab (`1. Auto Translate (AGY)`)**:
  - Add **Translate Target** `<select id="translate-route-select">` (`Local -> Colab`, `Local Only`, `Colab Only`, `Koharu Local (GGUF)`).
  - Add **Local Model** `<select id="koharu-local-model-select">` (visible when `koharu-local` is selected, populated from `get_translation_models` downloaded `provider === 'local'` models, e.g. `gemma4-e4b-it (Q4_K_XL)`).
  - Add hidden quick-recovery banner (`#proxy-offline-fallback-row` with `#switch-koharu-local-btn`) that appears when `Prepare & Translate` in a proxy mode fails pre-flight because no permitted upstream is usable, offering a one-click switch to `Koharu Local (GGUF)` without silently altering the provider behind the user's back.
  - Switching `#translate-route-select` or `#koharu-local-model-select` saves bridge config (`/api/config`) and runs `syncTranslationTargetViaHost`.
  - Keep all existing IDs (`agy-model-select`, `agy-thought-select`, `director-scope-select`, `prepare-translate-btn`, etc.).
- **Proxy Tab (`tab-proxy`, label `Proxy` so all 5 tabs fit cleanly at 430px)**:
  - Add **Translation Route** selector (`#proxy-route-select`, synced with `#translate-route-select`), **Local Server URL** (`#local-url-input`), quick preset buttons (`#preset-ollama-btn` Ollama 11434, `#preset-lmstudio-btn` LM Studio 1234), **Local Model** (`#local-model-input` + `<datalist id="local-model-datalist">` + `#detect-local-btn` calling `/api/proxy/status`), **Colab Model** (`#colab-model-input`), live **Upstream Status** indicator (`#proxy-upstream-status`), while keeping `#colab-url-input`, `#colab-directive-input`, `#save-config-btn`, `#wire-koharu-btn`, and `#proxy-status-text` intact.
  - `#save-config-btn` saves all editable config fields (`translationRouteMode`, `localBaseUrl`, `localModelAlias`, `colabBaseUrl`, `colabModelAlias`, `colabSystemDirective`, `koharuLocalModel`, `koharuLocalQuantization`, `agyDefaultModel`, `agyDefaultThoughtLevel`); `localRequestTimeoutMs` remains preserved via `saveBridgeConfig` merge.

### 4.6 Adjacent Canvas Preview Freshness & Cleanup Composite Integrity (`koharu-overlay.js`, `AdjacentPagePreviewOverlay.tsx`, `page-composite.ts`, `providers.tsx`)

When a page (e.g. next page `12.webp`) has its text layers deleted and its speech bubbles erased/inpainted (`Cleanup` / `Paint` raster layers), returning to an adjacent page must render the **cleaned** page rather than stale cached pre-edit artwork or raw uncleaned artwork:

1. **Never Serve Stale `thumbnailUrlCache` or Raw Uncleaned `get_thumbnail` for Cleaned Pages (`koharu-overlay.js`)**:
   - Define `hasVisibleCleanupOrPaint(preparedPage)`: true when `preparedPage.layers` contains any layer with `type === 'raster'`, `effectiveLayerVisibility(layers, layer).visible === true`, `opacity > 0`, and a non-empty `image` (matches both `'cleanup' | 'paint'` from `protocol.ts` and `'inpainting'` in tests, while respecting hidden parent groups).
   - Move `visualCacheKey` lookup in `tryLoadHighResPageUrl` AFTER `get_canvas_page_manifest` + `extractManifestResourceMetadata`, folding the manifest resource metadata `fingerprint` (`id:kind:w:h:byteSize` or fallback `ids.join(',')`) into `visualCacheKey` so in-place `Cleanup` edits never collide with stale `thumbnailUrlCache` entries. Store `hasCleanup: hasVisibleCleanupOrPaint(prepared.page)` on cached high-res entries.
   - Guard `if (hadMissingNonArtworkLayer) return null` regardless of `hasBaseArtwork` (also covers unkeyed artwork layers resolved via manifest).
   - Gate `ensureThumbUrl(summary)` on `Date.now() < highResRetryAfter.get(baseKey)` EVEN when `cached` is `null` (so `scheduleStripRetry(1500)` cannot spin infinitely in production or under 0ms test timer stubs; `highResRetryAfter` is cleared immediately whenever `project.revision` advances or mutating RPCs run).
   - In `ensureThumbUrl(summary)`:
     - Only return `cached` immediately when `!isThumbEntryStale(cached, summary)`.
     - If `tryLoadHighResPageUrl(summary)` returns `null` after `isThumbEntryStale(cached, summary)` was true:
       - Check freshest `prepared = preparedPagesCache.get(summary.id)`. If `hasVisibleCleanupOrPaint(prepared?.page)` is true, NEVER fall back to raw uncleaned `get_thumbnail`! Keep `cached` ONLY if `cached.source === 'highres' && cached.hasCleanup === true`; otherwise delete stale `cached`, set `highResRetryAfter` to `Date.now() + 1500`, schedule `scheduleStripRetry(1500)`, and return `null`.
       - Only fall back to `get_thumbnail` when the page has NO visible `Cleanup`/`Paint` raster layers.
   - In `renderAdjacentStrip` and `upsertAdjacentCard`:
     - Do not pass stale `prevCachedThumb` / `nextCachedThumb` into `upsertAdjacentCard` when `isThumbEntryStale` is true and `!cached.hasCleanup`; remove any stale `<img>` child from the card when `thumbUrl` is cleared to `null` for a cleaned page so old uncleaned artwork never remains visible in the DOM.
     - Always call `ensureCardTextLayers(card, prepared.page, summary)` right after `ensureThumbUrl` settles (even when `url` is `null` during retry) whenever `preparedPagesCache.get(summary.id)` has fresh `page` data, and remove stale `[data-adjacent-text-layer]` nodes when `preparedPagesCache` is cleared.
   - Track `lastSeenProjectRevision` in `syncActiveContext`: when `project.revision` advances, clear `highResRetryAfter` and `preparedPagesCache`. When mutating RPCs (`process`, `undo`, `delete_layers`, `add_text_box`, `set_source_text`, `set_translation`, `set_visibility`, `set_geometry`, `move_layer`, `set_page_chapter`) finish, clear `preparedPagesCache`, `thumbnailUrlCache`, and `highResRetryAfter` before re-syncing.
2. **Fail Closed Inside and After Multi-Layer Compositing (`koharu-overlay.js`, `page-composite.ts`)**:
   - In BOTH `compositeDecodedLayersToDataUrl` (`koharu-overlay.js`) and `compositeDecodedLayersToBlob` (`page-composite.ts`), when `layers.length > 1` (e.g. base `artwork` + `Cleanup`/`Paint` `raster`):
     - Inside the draw loop, if ANY layer's `decodeToCanvasDrawable` / `decodeToCanvasSource` returns `null` (or throws), abort and return `null` instead of `continue`-ing and producing an artwork-only PNG stamped as `highres`.
     - After the draw loop, if `canvas.toDataURL` / `canvas.toBlob` fails or returns empty, return `null` instead of falling back to `layers[0]`.
   - In `page-composite.ts` (`loadPreparedPageComposite`), guard `if (hadMissingNonArtworkLayer)` regardless of `hasBaseArtwork`.
   - In `decodeCanvasResourcePacket` (`koharu-overlay.js` and `page-composite.ts`), for `variant === 0`, run `detectStrictImageMime` / `detectImageMimeType` on the `pixelLen` payload slice BEFORE checking `pixelLen.value % 4 === 0` so non-4-byte-aligned encoded PNG/WebP/JPEG payloads inside `variant === 0` decode cleanly.
3. **Invalidate `preparedPageKey` on `project.revision` Changes & Block Raw Fallback on Cleaned Pages (`AdjacentPagePreviewOverlay.tsx`, `providers.tsx`)**:
   - In `AdjacentPagePreviewOverlay.tsx`:
     - Read `project?.revision` via `useProject()` and invalidate `preparedPageKey(summary.id)` whenever `project.revision` changes (even if `summary.layer_count` is unchanged).
     - Set `imageRevisionKey = (hasUnkeyedVisualLayer || hasVisibleCleanupOrPaint(prepared?.page)) ? preparedRevision : null` so in-place `Cleanup` edits (same `image` ID, bumped `prepared.revision`) always re-composite instead of hitting `staleTime: Infinity`.
     - Inside `artworkResult` `useQuery`: override global `retry: false` with bounded `retry: (failureCount) => hasCleanup && failureCount < 3` and `retryDelay: 1500`. When `hasCleanup` is `true` and `loadPreparedPageComposite(prepared)` returns `null` OR throws, rethrow instead of falling through to `commands.getThumbnail(summary.id)`. When `artworkResult` enters error state (`artworkQuery.isError`) and prior `imageInfo` was not from a cleaned `highres` composite, clear `imageInfo` so stale uncleaned artwork is never stuck.
   - In `packages/koharu/app/providers.tsx`, invalidate `['prepared-page']` when `project.revision` or `project.name` changes inside `onProject`, and call `queryClient.removeQueries({ queryKey: ['prepared-page'] })` when `project === null`.

### 4.7 Koharu Custom Runtime Sync

- Because the owner runs installed `C:\Users\sakae\AppData\Local\Koharu Custom\koharu.exe`, which bundles `agy-bridge/` in its install directory (and builds from `dist/koharu-custom/agy-bridge/`), final delivery includes syncing the updated `scripts/agy-bridge/` runtime files into `dist/koharu-custom/agy-bridge/` and (with owner confirmation) `C:\Users\sakae\AppData\Local\Koharu Custom\agy-bridge/`, then restarting `Koharu Custom` directly (note `POST /api/shutdown` requires the running launcher's secret `x-koharu-shutdown-token`).

---

## 5. Left to the Builder

- Exact CSS classes and layout details in `scripts/agy-bridge/panel.html` within existing Acrylic Glass tokens.
- Exact probe timeout (`1500ms`) and cache/debounce inside `/api/proxy/status`.
- Exact error message wording for `502` combined local+colab upstream failure responses.

---

## 6. Verification Plan

1. **Node Unit & Integration Tests (`node --test scripts/agy-bridge/tests/*.test.mjs`)**:
   - `config-and-budget.test.mjs`: `localBaseUrl` SSRF/loopback validation, `translationRouteMode` defaults & validation, backward-compatible config load.
   - `colab-proxy.test.mjs`: `local-first` success on local without hitting Colab, `local-first` fallback to Colab on local `ECONNREFUSED` and `502` with model rewrite (`localModelAlias` vs `colabModelAlias`), no fallback on local `404`/`400`, `local-only` & `colab-only` strict routing, SSE streaming + `recentTranslatedLines` capture from local upstream.
   - `server.test.mjs`: `GET /api/proxy/status`, `POST /api/config` validation for `localBaseUrl` and `translationRouteMode`.
   - `action-executor.test.mjs`: `syncTranslationTargetViaHost` for `koharu-local` (preserving `instructions`/`target_language`) and `local-first` (wiring `openai-compatible` -> Bridge and switching `pipeline.translation.model`).
   - `panel-contract.test.mjs` & `overlay-contract.test.mjs`: existing IDs preserved, new controls wired, `get_translation_models` in `ALLOWED_COMMANDS`, stale cache not returned on revision bump when highres fails, multi-layer composite never degrades to raw `layers[0]` alone when `Cleanup` fails to draw, and `preparedPagesCache` invalidated on mutating RPCs.
2. **Frontend Vitest & Typecheck (`packages/koharu`)**:
   - `agy-host-relay.test.ts`: test `get_translation_models` RPC dispatch.
   - `adjacent-page-transfer.test.tsx` & `page-composite.test.ts`: test `preparedPageKey` invalidation on `projectRevision` change (even when `layer_count` is unchanged), and `compositeDecodedLayersToBlob` returning `null` when multi-layer `Cleanup` draw fails.
   - Run `vitest run`, `tsc --noEmit`, `oxlint`.
