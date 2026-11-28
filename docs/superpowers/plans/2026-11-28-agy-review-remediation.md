# AGY Bridge & Adjacent Preview Code-Review Remediation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve all 4 Critical, 5 Important, and 7 Minor findings from the final code review across `scripts/agy-bridge/`, `packages/koharu/`, and `scripts/build_installers.js`, then rebuild and verify `Koharu Custom` without touching Rust `crates/`.

**Architecture:** Harden SSRF/config boundaries in `config.mjs`, `server.mjs`, and `colab-proxy.mjs`; unify two-pass manifest matching, bounded retries, no-flicker rendering, and project-switch cache eviction across `koharu-overlay.js`, `page-composite.ts`, `AdjacentPagePreviewOverlay.tsx`, and `providers.tsx`; enforce `Object.hasOwn` and argument validation in `agy-host-relay.ts`; upgrade Proxy tab `Detect` / Koharu Local GGUF discovery, atomic config rollback, and downward card-header tooltips in `panel.html` and `panel.js`; and guard WiX bridge bundling in `build_installers.js`.

**Tech Stack:** Node.js (ESM `.mjs`, `node:test`), TypeScript, React 19, TanStack Query, Vitest, Testing Library, `tsc`, `oxlint`, Next.js, WiX (`build_installers.js`).

**Spec:** [2026-11-27-agy-director-local-translation-design.md](file:///c:/Users/sakae/koharu/docs/superpowers/specs/2026-11-27-agy-director-local-translation-design.md)

## Global Constraints

- Zero edits under Rust `crates/`.
- Never run `git commit` (workspace contains extensive uncommitted user work).
- Never modify `C:\Users\sakae\AppData\Local\Koharu Custom\` or restart the installed app without explicit user approval.
- Follow TDD for every code task: write failing test, verify failure, implement minimal fix, verify pass.
- Preserve all existing DOM IDs in `scripts/agy-bridge/panel.html`, existing exports in `scripts/agy-bridge/config.mjs`, and existing slice markers in `scripts/agy-bridge/panel.js` (`// --- Translation Target & Proxy Controls ---` .. `// --- End Translation Target & Proxy Controls ---`, `resolveLayerIdsForMove`, `let sourcesBusy = false`..`el('source-search-btn')`).
- Never use real network calls or live Ollama/LM Studio/Colab processes in unit/integration tests.

## Review Focus

1. Real `KHRMANF v4` bottom-to-top resource order `[Artwork, Cleanup]` when Artwork has `imageId: null` and Cleanup's raw `layer.image` hash mismatches `PreparedResource::encoded_raster`: Artwork must always draw first (underneath) and Cleanup on top in both `koharu-overlay.js` and `page-composite.ts`.
2. Upstream HTTP `302` redirect to `http://169.254.169.254/...` or `http://127.0.0.1:...`, trailing-dot hostnames (`metadata.google.internal.`, `foo.local.`), and IPv4-compatible / NAT64 / multicast IPv6 addresses: all must be rejected without following redirects.
3. Permanent Cleanup resource failure on an adjacent page: both `AdjacentPagePreviewOverlay.tsx` and `koharu-overlay.js` must stop retrying after 3 attempts and only resume after `project.revision` advances or mutating RPCs run.
4. Direct Project A -> Project B switch (same revision `0`) and project close: both `providers.tsx` and `koharu-overlay.js` must evict adjacent image, manifest, prepared-page, and retry caches with zero cross-project bleed.
5. Proxy tab `Detect` when Ollama/LM Studio is offline while Koharu has downloaded built-in GGUF (`gemma4-e4b-uncensored`): user sees `Detecting...`, then an inline hint directly under `#local-model-input` with a one-click switch to `Koharu Local (GGUF)`, and any network error during route switching rolls back UI and host preferences cleanly.

---

### Task 1: SSRF Redirect/IPv6 Hardening, Config Validation & Proxy Cache Polish

**Files:**
- Modify: `scripts/agy-bridge/config.mjs:82-285`
- Modify: `scripts/agy-bridge/server.mjs:212-290, 442-484`
- Modify: `scripts/agy-bridge/colab-proxy.mjs:365-470, 690-740`
- Test: `scripts/agy-bridge/tests/config-and-budget.test.mjs`
- Test: `scripts/agy-bridge/tests/server.test.mjs`
- Test: `scripts/agy-bridge/tests/colab-proxy.test.mjs`

**Interfaces:**
- `validateEndpointUrl(rawUrl, fieldName = 'URL')` in `config.mjs`: strips trailing dots (`normalizedHost = host.replace(/\.+$/, '')`) before loopback and `.internal`/`.local` checks; blocks IPv4-compatible (`^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$`), NAT64 (`^64:ff9b(?::1)?:`), and multicast (`^ff[0-9a-f]{2}:`) IPv6 hosts.
- `normalizeConfig(raw = {}, options = {})` in `config.mjs`: accepts `{ strictUrls?: boolean }` (default `false` for backward-compatible disk load or preserve existing test contract; `saveBridgeConfig` passes `{ strictUrls: true }` so invalid `localBaseUrl` and `colabBaseUrl` both reject consistently, while `loadBridgeConfig` passes `{ strictUrls: false }` so a corrupted URL on disk resets safely instead of crashing startup).
- `POST / PUT /api/config` in `server.mjs`: rejects non-plain-object JSON bodies (`null`, arrays, primitives) with `400` (`invalid_config_body`), and rejects non-string `colabBaseUrl` / `localBaseUrl` when `!== undefined` with `400`.
- All upstream `fetchFn` / `fetchWithHeaderTimeout` calls in `server.mjs` (`probeUpstreamModels`) and `colab-proxy.mjs` (`probeLocalModelsCached`, `handleModelsRequest`, `handleChatCompletions`) pass `redirect: 'error'`.
- `probeLocalModelsCached` in `colab-proxy.mjs` caches only when `models.length > 0`; `handleChatCompletions` 4xx pass-through includes `{ 'x-koharu-upstream-kind': candidate.kind }`.

- [ ] **Step 1: Write failing tests**
  - In `config-and-budget.test.mjs`: test `validateEndpointUrl` rejects `https://metadata.google.internal./v1`, `https://printer.local./v1`, `https://[::169.254.169.254]/v1`, `https://[64:ff9b::169.254.169.254]/v1`, and `https://[ff02::1]/v1`; test `saveBridgeConfig({ localBaseUrl: 'http://192.168.1.50/v1' })` rejects; test `loadBridgeConfig` recovers gracefully when `colabBaseUrl` on disk is invalid.
  - In `server.test.mjs`: test `POST /api/config` with body `null` and with `{ localBaseUrl: 123 }` returns `400` (not `500`); test `GET /api/proxy/status` passes `redirect: 'error'` to `fetchFn` on both `/models` and `/api/tags`.
  - In `colab-proxy.test.mjs`: test `fetchFn` receives `redirect: 'error'` on `/models`, `/api/tags`, and `/chat/completions`; test `models: []` from local `/models` is NOT cached (second call re-probes and picks up a newly loaded model); test `4xx` pass-through emits `x-koharu-upstream-kind`.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `node --test scripts/agy-bridge/tests/config-and-budget.test.mjs scripts/agy-bridge/tests/server.test.mjs scripts/agy-bridge/tests/colab-proxy.test.mjs`
  - Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement minimal fixes in `config.mjs`, `server.mjs`, and `colab-proxy.mjs`**
  - Check existing assertions in `config-and-budget.test.mjs` before changing default `normalizeConfig` throw behavior so zero existing tests regress.

- [ ] **Step 4: Run tests to verify Task 1 passes**
  - Run: `node --test scripts/agy-bridge/tests/config-and-budget.test.mjs scripts/agy-bridge/tests/server.test.mjs scripts/agy-bridge/tests/colab-proxy.test.mjs`
  - Expected: PASS (all tests green).

---

### Task 2: Overlay & Page Composite Positional Fallback, Bounded Retries, No-Flicker & Project Cache Eviction

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js:1358-1538, 2995-3019, 3145-3295`
- Modify: `packages/koharu/lib/page-composite.ts:905-985`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`
- Test: `packages/koharu/tests/lib/page-composite.test.ts`

**Interfaces:**
- Unified two-pass manifest resolution in both `tryLoadHighResPageUrl` (`koharu-overlay.js`) and `loadPreparedPageComposite` (`page-composite.ts`):
  1. Partition specs into `rasterBackedSpecs = specs.filter(s => Boolean(s.imageId) || s.type === 'artwork')` and `keyedSpecs = specs.filter(s => Boolean(s.imageId))`.
  2. Pass 1: resolve every spec whose `spec.imageId` exists directly in `manifestIdSet` and record its ID in `resolvedIds`.
  3. Pass 2: for unresolved keyed specs whose `spec.imageId` is not in `manifestIdSet`, pick positional fallback index from `rasterBackedSpecs` when `orderedRasterIds.length >= rasterBackedSpecs.length`, else from `keyedSpecs` when `orderedRasterIds.length === keyedSpecs.length`, skipping any ID already in `resolvedIds`. Preserve original layer order (`specs` bottom-to-top) in `decodedLayers`.
  4. Unkeyed artwork fallback still `unshift`s the first unused manifest ID when `!hasBaseArtwork && (hasVisibleArtworkSpec || decodedLayers.length === 0)`.
- Bounded retry map `highResRetryCount = new Map()` in `koharu-overlay.js`: cap `MAX_HIGH_RES_RETRIES = 3` per `baseKey`. Increment on retryable failure, schedule `scheduleStripRetry(1550)` only while `count < MAX_HIGH_RES_RETRIES` (including when keeping a prior `cached.hasCleanup` entry on transient failure). Clear `highResRetryCount` alongside `highResRetryAfter` on `project.revision` bump, project switch/close, and mutating RPCs.
- No-flicker update in `renderAdjacentStrip` (`koharu-overlay.js:3150-3157`): pass `cached` to `upsertAdjacentCard` unless `preparedPagesCache.get(summary.id)` already indicates `hasVisibleCleanupOrPaint === true` while `!cached.hasCleanup`; rely on the async `ensureThumbUrl(...).then(url => ...)` handler to call `removeCardImages(card)` if `url === null`.
- Project switch/close eviction in `syncActiveContext` (`koharu-overlay.js:3263-3290`): track `lastSeenProjectName`; clear `thumbnailUrlCache`, `preparedPagesCache`, `highResRetryAfter`, `highResRetryCount`, `lastContextKey = ''`, and `clearAllAdjacentTextLayers()` when `!project || !project.name` OR when `lastSeenProjectName !== null && project.name !== lastSeenProjectName`.

- [ ] **Step 1: Write/update failing tests**
  - In `overlay-contract.test.mjs:2485-2648`: update manifest order to real bottom-to-top `[artHash, encodedCleanupHash]`, record `drawImage` source order, and assert Artwork (`artHash`) is drawn BEFORE Cleanup (`encodedCleanupHash`).
  - In `overlay-contract.test.mjs`: add tests for (a) retry cap stopping after 3 failed attempts on permanent missing Cleanup, (b) non-cleanup adjacent card NOT removing its `<img>` synchronously when `project.revision` increments, (c) closing project and switching Project A (rev 0) -> Project B (rev 0) clearing `thumbnailUrlCache` and `preparedPagesCache`, and (d) transient failure with existing `hasCleanup` cache still scheduling a bounded retry.
  - In `page-composite.test.ts`: add tests for two-pass direct-match preservation and `[Artwork(null), Cleanup(staleHash)]` with both `[artHash, encodedCleanupHash]` (2 ids) and `[encodedCleanupHash]` (1 id).

- [ ] **Step 2: Run tests to verify failure**
  - Run:
    `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
    `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/page-composite.test.ts`
  - Expected: FAIL on draw-order inversion, retry cap, no-flicker, and project switch tests.

- [ ] **Step 3: Implement fixes in `koharu-overlay.js` and `page-composite.ts`**

- [ ] **Step 4: Run tests to verify Task 2 passes**
  - Run:
    `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
    `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/page-composite.test.ts`
  - Expected: PASS.

---

### Task 3: Frontend Bounded Retries, React 19 Purity & Project Switch Eviction

**Files:**
- Modify: `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx:306-405`
- Modify: `packages/koharu/app/providers.tsx:124-150`
- Test: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`
- Test: `packages/koharu/tests/lib/providers-debounce.test.ts`

**Interfaces:**
- In `AdjacentPagePreviewOverlay.tsx`:
  - Remove `refetchInterval` from `preparedQuery`, `manifestQuery`, and `artworkQuery` (retain bounded `retry: (failureCount) => ... && failureCount < 3`, `retryDelay: 1500`, and revision-change `resetQueries`).
  - Replace render-time mutation of `knownCleanupRef.current` with React state `knownCleanup` (`useState<{ pageId: EntityId; hasCleanup: boolean }>`) updated in `useEffect` when `!preparedQuery.isError && prepared !== undefined`; derive `rememberedCleanup = knownCleanup.pageId === summary.id ? knownCleanup.hasCleanup : false` and `hasCleanup = hasCleanupFromPrepared || rememberedCleanup`.
- In `providers.tsx`:
  - Inside `if (previous?.name !== project?.name || (previous != null && project === null))`, call `queryClient.removeQueries` for `['prepared-page']`, `['adjacent-page-image']`, and `['adjacent-page-manifest']` so direct Project A -> Project B switches evict stale `Infinity` queries just like project close.

- [ ] **Step 1: Write failing tests**
  - In `adjacent-page-transfer.test.tsx`: add a test verifying that on permanent Cleanup composite failure, retries stop after 3 attempts (bounded) and do not keep polling on a 1.5s interval; wrap async/timer settlements cleanly to avoid React `act(...)` warnings.
  - In `providers-debounce.test.ts` (or a focused test case in `adjacent-page-transfer.test.tsx`): verify switching `project` directly from `{ name: 'ProjectA', revision: 1 }` to `{ name: 'ProjectB', revision: 1 }` removes `['adjacent-page-image']` and `['adjacent-page-manifest']` queries from `queryClient`.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/components/adjacent-page-transfer.test.tsx tests/lib/providers-debounce.test.ts`
  - Expected: FAIL on unbounded polling and direct project switch cache eviction.

- [ ] **Step 3: Implement fixes in `AdjacentPagePreviewOverlay.tsx` and `providers.tsx`**

- [ ] **Step 4: Run tests to verify Task 3 passes**
  - Run: `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/components/adjacent-page-transfer.test.tsx tests/lib/providers-debounce.test.ts`
  - Expected: PASS with clean test output.

---

### Task 4: Host Relay `readArg` Boundary Validation

**Files:**
- Modify: `packages/koharu/lib/agy-host-relay.ts:174-370`
- Test: `packages/koharu/tests/lib/agy-host-relay.test.ts`

**Interfaces:**
- Update `readArg<T>` to check `Object.prototype.hasOwnProperty.call(args, key)` (never prototype-chain `in`).
- Add typed boundary validators inside `agy-host-relay.ts`:
  - `requireNonEmptyStringArg(args, index, label, ...keys): string`
  - `requireFiniteNumberArg(args, index, label, ...keys): number`
  - `requireArrayArg<T>(args, index, label, ...keys): T[]`
  - `requirePlainObjectArg<T extends Record<string, unknown>>(args, index, label, ...keys): T`
- Apply them to mutating RPCs (`select_page`, `prepare_canvas_page`, `get_thumbnail`, `add_glossary_entry`, `update_glossary_entry`, `update_character_profile`, `delete_glossary_entries`, `set_bubble_speaker`, `set_balloon_shape`, `guess_page_speakers`, `set_typography`, `set_source_text`, `set_translation`, `set_visibility`, `set_geometry`, `move_layer`, `add_text_box`, `delete_layers`, `save_preferences`, `process`) throwing descriptive `Error('Invalid AGY RPC argument ...')` before invoking `commands.*`.

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/agy-host-relay.test.ts`**
  - Verify prototype keys like `toString` are not read by `readArg`.
  - Verify missing/malformed args to `select_page`, `save_preferences`, `delete_layers`, `set_typography`, and `move_layer` reject with a descriptive `Invalid AGY RPC argument` error without calling `commands.*`.

- [ ] **Step 2: Run test to verify failure**
  - Run: `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/agy-host-relay.test.ts`
  - Expected: FAIL.

- [ ] **Step 3: Implement boundary validators in `packages/koharu/lib/agy-host-relay.ts`**

- [ ] **Step 4: Run test to verify Task 4 passes**
  - Run: `node .\node_modules\vitest\vitest.mjs run --root packages\koharu tests/lib/agy-host-relay.test.ts`
  - Expected: PASS.

---

### Task 5: Panel Detect / Koharu Local GGUF UX, Atomic Rollback & Tooltip Clipping Fix

**Files:**
- Modify: `scripts/agy-bridge/panel.html:287-326, 832-875`
- Modify: `scripts/agy-bridge/panel.js:853-936, 1020-1220, 1540-1544`
- Test: `scripts/agy-bridge/tests/panel-contract.test.mjs`

**Interfaces:**
- In `panel.html`:
  - Add `.help-tip.tip-down::after { bottom: auto; top: calc(100% + 7px); }` and apply `tip-down` to card-header tooltips (`Translation Proxy & Upstreams`, `1. Auto Translate (AGY)`, `1. Source URL or Search`) so top-of-scroll tooltips never clip against `.shell`.
  - Add inline `<div id="local-detect-hint" class="muted hidden"></div>` directly under `#local-model-chips` (holds inline offline feedback and, when Koharu built-in GGUF models are downloaded, a one-click `#detect-use-koharu-local-btn` button).
  - Add `<div id="proxy-koharu-local-summary" class="muted hidden"></div>` under `#proxy-route-select` to show the active Koharu GGUF model when `#proxy-route-select` is `koharu-local`, while visually dimming proxy-only fields (`#proxy-upstream-fields`).
  - Keep all existing element IDs unchanged.
- In `panel.js` (inside `// --- Translation Target & Proxy Controls ---` .. `// --- End Translation Target & Proxy Controls ---`):
  - `refreshProxyStatus({ autoFill })`: disable `#detect-local-btn` and show `Detecting...` while probing (restore in `finally`). When `status.local.reachable === false`, inspect downloaded Koharu GGUF models (via `hostRpc.invoke('get_translation_models').catch(() => [])`) and render an inline message + one-click `Use Koharu Local (<model>)` button inside `#local-detect-hint` (using `textContent` and `createElement`, never `innerHTML`). When `autoFill` fills `#local-model-input` or user clicks a chip, show an inline reminder to click `Save Bridge Config`.
  - `syncRouteSelects(mode)`: also toggle `#proxy-koharu-local-summary` and dim `#proxy-upstream-fields` when `mode === 'koharu-local'`.
  - `applyTranslationRouteChange` and `applyKoharuLocalSelection`: wrap `POST /api/config` in `try/catch` so BOTH network rejections and `!res.ok` responses restore `prevCfg`, `<select>` values, and host preferences.
  - `saveProxyAndDirectorConfig`: after saving `/api/config` successfully, call `syncTranslationTargetViaHost` when host is connected (non-fatal warning in `#proxy-status-text` if host is offline).
  - `runPrepareScope(pageIds, true)`: if `!state.bridgeConfig`, load `/api/config` first before calling `prepareAndTranslateViaHost` (throw clear error if bridge config cannot be loaded).

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/panel-contract.test.mjs`**
  - Test `#detect-local-btn` toggles `disabled` / `Detecting...` during probe and restores afterward.
  - Test offline Ollama + downloaded Koharu GGUF (`gemma4-e4b-uncensored`) renders `#local-detect-hint` with `#detect-use-koharu-local-btn`, and clicking it switches route to `koharu-local`.
  - Test `applyTranslationRouteChange` and `applyKoharuLocalSelection` roll back UI, `state.bridgeConfig`, and host preferences when `bridgeFetch('/api/config')` rejects with a network error.
  - Test `runPrepareScope(..., true)` hydrates `state.bridgeConfig` via `GET /api/config` when initially `null`.
  - Test `saveProxyAndDirectorConfig` syncs Koharu translation target when host RPC is available.
  - Test `.tip-down` CSS rule exists in `panel.html`.

- [ ] **Step 2: Run panel contract tests to verify failure**
  - Run: `node --test scripts/agy-bridge/tests/panel-contract.test.mjs`
  - Expected: FAIL.

- [ ] **Step 3: Implement updates in `panel.html` and `panel.js`**

- [ ] **Step 4: Run panel contract tests to verify Task 5 passes**
  - Run: `node --test scripts/agy-bridge/tests/panel-contract.test.mjs`
  - Expected: PASS.

---

### Task 6: Installer Bundling Guard & Full Verification Rebuild

**Files:**
- Modify: `scripts/build_installers.js:17-38, 133-155`

**Interfaces:**
- Add `escapeXmlAttr(value)` helper in `scripts/build_installers.js` escaping `&`, `<`, `>`, `"`, `'` and apply it to WiX `Source` and `Name` attributes for generated `agy-bridge` components and config marker.
- In `getBridgeRuntimeFiles()`, throw an actionable error if any required entrypoint (`server.mjs`, `panel.html`, `panel.js`, `koharu-overlay.js`) is missing from `scripts/agy-bridge`.

- [ ] **Step 1: Implement guard and XML escaping in `scripts/build_installers.js`**

- [ ] **Step 2: Run full automated verification suite**
  - Run:
    1. `node --test scripts/agy-bridge/tests/*.test.mjs`
    2. `node .\node_modules\vitest\vitest.mjs run --root packages\koharu`
    3. `node .\node_modules\typescript\bin\tsc -p packages\koharu\tsconfig.json --noEmit`
    4. `node .\node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
    5. `npm --prefix packages\koharu run build`
    6. `node scripts/build_installers.js custom`
    7. Verify SHA-256 parity between `scripts/agy-bridge/*.{mjs,js,html}` and `dist/koharu-custom/agy-bridge/`
    8. Verify `git status --short crates/` outputs zero lines.
  - Expected: 0 failures, 0 errors, matching SHA-256 for all runtime files, updated `dist/Koharu Custom_0.83.5_x64-setup.exe`, zero Rust changes.

---

## Self-Review

1. **Coverage**: Maps all 4 Critical (#1-#4), 5 Important (#5-#9), and 7 Minor (#10-#16) review findings directly to Tasks 1-6.
2. **Boundary & Type Consistency**: Two-pass manifest matcher uses identical `rasterBackedSpecs` / `keyedSpecs` logic across `koharu-overlay.js` and `page-composite.ts`; `panel.js` preserves all `panel-contract.test.mjs` slice markers and DOM IDs.
3. **Safety**: Zero `crates/` edits, zero `git commit`, zero unapproved AppData writes.
