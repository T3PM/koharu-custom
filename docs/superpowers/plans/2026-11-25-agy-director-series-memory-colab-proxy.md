# Koharu AGY Director, Per-Series Memory & Colab Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an isolated local `agy acp` bridge, disk-backed per-series visual/story memory, a single shared AGY Director panel + validated action executor mounted via thin Host Relays in both `packages/koharu` and `koharu.exe`, and a deduplicating `4096`-safe OpenAI-compatible Colab proxy.

**Architecture:** One local Node HTTP service (`scripts/agy-bridge/server.mjs` bound strictly to `127.0.0.1:17420`) owns `agy acp`, `%USERPROFILE%\.koharu\series-memory\<slug>\`, the deduplicating Colab proxy (`/v1/chat/completions`), AND serves one shared Acrylic Glass UI + validated Action Executor (`/panel`, `/panel.js`, `/action-executor.mjs`). Both Next.js (`packages/koharu/lib/agy-host-relay.ts`) and `koharu.exe` (`scripts/agy-bridge/koharu-overlay.js` loaded by `scripts/create_patched_exe.js`) act as thin `postMessage` Host Relays to `commands.*` / `window.__TAURI_INTERNALS__.invoke`, avoiding duplicated UI code and fragile DOM click hijacking.

**Tech Stack:** Node.js 26 (`node:http`, `node:child_process`, `node:fs/promises`, `node:test`, zero new runtime dependencies), TypeScript 7, React 19, Next.js 16 static export, Zustand 5, TanStack Query 5, Vitest 5, Testing Library, `oxlint`.

**Spec:** `docs/superpowers/specs/2026-11-25-agy-director-series-memory-colab-proxy-design.md`

## Global Constraints

- Zero Rust `crates/` modifications (`crates/` and `Cargo.toml` are absent in `c:\Users\sakae\koharu`).
- Dual-licensed `MIT OR Apache-2.0`; no new npm runtime dependencies in `packages/koharu/package.json` or `scripts/agy-bridge/`.
- Bridge binds strictly to `127.0.0.1` (default port `17420`, configurable via `KOHARU_AGY_BRIDGE_PORT`); `colabBaseUrl` allows only `https://` or loopback `http://`, blocking credentials and RFC1918/link-local/metadata IPs.
- `agy acp` spawns with `--include-default-customizations=false --gemini-dir <persistent-dir>` (`%USERPROFILE%\.koharu\agy-acp-home`, never deleted while `agy.exe` holds locks), executes `initialize` -> `authenticate` (`oauth-personal`) -> `session/new` -> `session/set_config_option` (`gemini-3.8-flash`, `thought_level: 'low'`) -> `session/prompt`, denies all incoming `session/request_permission` / `fs/*` / `terminal/*` tool RPCs, and rotates sessions every `acpMaxTurnsPerSession` (`4` default) pages.
- Cloud vision safety/content refusals on explicit pages fall back once to text-only `agy` inference (`visionFallback: true`) without aborting chapter prep.
- Portrait auto-crops apply `+15%` padding clamped to image bounds and enforce `>= 64px` minimum / `<= 256px` maximum edge; manual portraits (`portraitSource: 'manual'`) are never overwritten by auto-crops.
- `set_typography` validates `preferred_font` and `font_weight` against `get_fonts`; `delete_layers` pauses for explicit confirmation before execution; revision-checked calls read fresh `get_project` / `get_glossary` revisions immediately before execution.
- Colab proxy (`CTX_SIZE = 4096`, `num_predict = 1024`) deduplicates against `koharu.exe`'s existing `Character Personas & Speech Styles:`, preserves optional `colabSystemDirective` against Ollama `Modelfile` override, enforces `<= colabContextBudgetTokens` (`380`), and captures translated Thai lines into a 12-entry disk ring buffer (`4–6` injected).
- Never hijack `Run` button clicks via localized DOM selectors; expose **`Prepare + Translate`** inside the shared panel dispatching typed `process` (`{ operation: 'only', stage: 'translation' }`) via Host Relay.
- Verification commands in PowerShell:
  - Bridge tests: `node --test scripts\agy-bridge\tests\*.test.mjs`
  - Typecheck & lint: `node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit && node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
  - Koharu tests: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`

## Review Focus

1. **ACP isolated `--gemini-dir`, tool-RPC deny, 4-page rotation & safety fallback**: Tests must prove `--gemini-dir` points to a persistent dir, `authenticate` precedes `session/new`, incoming `session/request_permission` RPCs are rejected immediately without hanging, sessions rotate after `4` turns so page images do not pile up, and vision refusals retry once text-only with `visionFallback: true` (pinned in Task 3).
2. **Colab `CTX_SIZE = 4096` deduplication, `Modelfile` directive & Thai ring buffer**: Under 40+ characters and 30 story beats, injected `<series_context>` must stay `<= 380` tokens, skip duplicating speakers already listed under `Character Personas & Speech Styles:`, prepend `colabSystemDirective` when configured, and feed captured `recentTranslatedLines` into subsequent requests (pinned in Tasks 1, 2 & 4).
3. **Font/weight validation, revision serialization, `delete_layers` confirm gate & `+15%` `>= 64px` portrait crop**: Invented fonts snap to `get_fonts`, `delete_layers` never runs without confirmation, off-page Tauri edits call `select_page` + anchor restore, tiny portrait boxes upscale to `>= 64px` with `+15%` padding, and `manual` portraits survive subsequent auto-crops (pinned in Tasks 2 & 5).
4. **Cross-origin `postMessage` isolation & `glossaryKey` invalidation**: Host Relays must reject `postMessage` frames from non-`127.0.0.1:17420` origins, and the Next.js Host Relay must invalidate `glossaryKey(projectName)` after `add_glossary_entry` / `update_character_profile` so `Inspector` and `GlossaryPanel` update immediately (pinned in Task 6).
5. **`koharu.exe` overlay compatibility & offline resilience**: `scripts/create_patched_exe.js` must preserve `#koharu-acrylic-runtime` untouched, `#koharu-agy-loader` must fail silently when Bridge is offline, and `koharu-overlay.js` must invoke `process` via typed IPC from `Prepare + Translate` without hijacking `Run` DOM clicks (pinned in Task 7).

---

## File Structure

- **Create `scripts/agy-bridge/config.mjs`**: Load/save `%USERPROFILE%\.koharu\agy-bridge-config.json`, `validateColabBaseUrl()`, `isAllowedLoopbackOrigin()`, persistent `resolveAcpHomeDir()`.
- **Create `scripts/agy-bridge/token-budget.mjs`**: `estimateTokens()`, `extractExistingPersonaNames()`, and deduplicating `buildBudgetedSeriesContext()` (`<= 380` tokens).
- **Create `scripts/agy-bridge/series-store.mjs`**: Disk persistence under `%USERPROFILE%\.koharu\series-memory\<slug>\` (`series.json`, `cast.json`, `story.json` with `recentTranslatedLines` ring buffer, `story.md`, `portraits/*.webp`), `savePortraitBase64(..., { source })`, `mergeCharacters()`.
- **Create `scripts/agy-bridge/acp-client.mjs` & `prompts.mjs`**: Isolated `--gemini-dir` ACP stdio client, `initialize -> authenticate -> session/new -> set_config_option -> prompt`, tool-RPC deny handler, 4-page session rotation, safety-refusal text fallback, `parseAgyResponse()`.
- **Create `scripts/agy-bridge/colab-proxy.mjs`**: Active page context registry, bubble matcher, deduplicating `<series_context>` + optional `colabSystemDirective` injector, SSE/JSON forwarder, and post-response `recentTranslatedLines` capture.
- **Create `scripts/agy-bridge/action-executor.mjs`**: Single shared Action Executor & validator (`validateTypographyUpdate`, `computePaddedPortraitRect` with `+15%` pad & `>= 64px` clamp, `shouldSkipAutoPreparePage`, `executeAgyResponse`, `mergeCharacterViaHost`, `prepareAndTranslateViaHost`) running over the `HostRpcClient` interface.
- **Create `scripts/agy-bridge/panel.html` & `panel.js`**: Single shared Acrylic Glass AGY Director UI (Bridge status, Colab URL & Modelfile directive, one-click Koharu `OpenAI-compatible` wire button, model/`thought_level`, `Prepare Page`, `Prepare Chapter`, `Prepare + Translate`, Command Chat, Cast Drawer with portraits + manual replace + merge, editable Story Log + Recent Thai Lines, Delete Confirm modal).
- **Create `scripts/agy-bridge/server.mjs`**: Loopback `127.0.0.1:17420` HTTP server exposing `/health`, `/api/*`, `/v1/*`, `/panel`, `/panel.js`, `/action-executor.mjs`, and `/koharu-overlay.js`.
- **Create `scripts/agy-bridge/koharu-overlay.js`**: Thin `koharu.exe` overlay (~150–200 LOC) mounting the floating Acrylic toggle + `<iframe src="http://127.0.0.1:17420/panel">` and relaying `postMessage` RPCs to `window.__TAURI_INTERNALS__.invoke`.
- **Create `packages/koharu/lib/agy-host-relay.ts`**: Thin Next.js Host Relay bridging `postMessage` <-> `call(commands[...])`, pushing `/api/context/active`, and invalidating `projectKey`, `pagesKey`, `pageKey`, and `glossaryKey(projectName)`.
- **Modify `packages/koharu/components/editor/AgentPanel.tsx`, `Inspector.tsx`, `PageRail.tsx`, `tests/setup.ts`, `public/locales/en-US/translation.json`**: Mount shared `/panel` iframe in `AgentPanel.tsx` (`AGY Director` | `Codex` switcher), wire `Inspector.tsx` & `PageRail.tsx` quick prepare triggers.
- **Modify `scripts/create_patched_exe.js`, `build.bat`, Create `scripts/start-koharu-agy.bat`**: Append non-blocking `#koharu-agy-loader` and one-click launcher.

---

### Task 1: Bridge Config, SSRF Guard & Deduplicating Token Budgeter

**Files:**
- Create: `scripts/agy-bridge/config.mjs`
- Create: `scripts/agy-bridge/token-budget.mjs`
- Test: `scripts/agy-bridge/tests/config-and-budget.test.mjs`

**Interfaces:**
- Consumes: Node `node:fs/promises`, `node:path`, `node:os`
- Produces:
  - `DEFAULT_BRIDGE_CONFIG` (`port: 17420`, `colabModelAlias: 'koharu-translator'`, `colabContextBudgetTokens: 380`, `colabSystemDirective: ''`, `agyDefaultModel: 'gemini-3.8-flash'`, `agyDefaultThoughtLevel: 'low'`, `acpMaxTurnsPerSession: 4`)
  - `resolveAcpHomeDir(overrideDir?: string): string`
  - `loadBridgeConfig(configPath?: string): Promise<AgyBridgeConfig>`
  - `saveBridgeConfig(patch: Partial<AgyBridgeConfig>, configPath?: string): Promise<AgyBridgeConfig>`
  - `validateColabBaseUrl(rawUrl: string): string`
  - `isAllowedLoopbackOrigin(origin: string | undefined): boolean`
  - `estimateTokens(text: string): number`
  - `extractExistingPersonaNames(systemText: string): Set<string>`
  - `buildBudgetedSeriesContext(input: { existingSystemText?: string; activeSpeakers: SeriesCharacter[]; addresseeName?: string | null; addresseeGender?: string | null; balloonShape?: string | null; storyState: SeriesStoryState; maxTokens: number }): string`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/config-and-budget.test.mjs`**

Assert:
- `validateColabBaseUrl` accepts `https://*.trycloudflare.com/v1` and `http://127.0.0.1:11434/v1`, rejects non-loopback `http://`, embedded credentials, `169.254.169.254`, and `192.168.x.x`.
- `isAllowedLoopbackOrigin` accepts `undefined`, `http://localhost:3000`, `http://127.0.0.1:17420`, `http://tauri.localhost`, `tauri://localhost`, rejects `https://evil.example`.
- `loadBridgeConfig` / `saveBridgeConfig` persist `colabBaseUrl`, `colabSystemDirective`, and `acpMaxTurnsPerSession: 4`.
- `buildBudgetedSeriesContext` skips duplicating persona lines when `existingSystemText` already contains `Character Personas & Speech Styles:\n- อาโออิ (1st-person: ฉัน; Tone: ห้าว ๆ)`, keeps `<= 380` tokens under 40 speakers + 30 beats + 12 Thai lines, prioritizes `addressee`, missing `gender`/`firstPerson`, and `recentTranslatedLines` before older beats.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\config-and-budget.test.mjs`
Expected: FAIL (`Cannot find module`)

- [ ] **Step 3: Implement `scripts/agy-bridge/config.mjs` and `scripts/agy-bridge/token-budget.mjs`**

Use `Math.ceil(cjk * 1.1 + thai * 0.65 + other / 4)` in `estimateTokens`, parse `- <Name>` lines under `Character Personas & Speech Styles:` in `extractExistingPersonaNames`, and assemble `<series_context>` greedily by priority until `estimateTokens(block) <= maxTokens`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\config-and-budget.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/config.mjs scripts/agy-bridge/token-budget.mjs scripts/agy-bridge/tests/config-and-budget.test.mjs
git commit -m "feat(agy-bridge): add config, SSRF guard, and deduplicating token budgeter"
```

---

### Task 2: Disk Series Memory Store, Portrait Protection & Recent Thai Ring Buffer

**Files:**
- Create: `scripts/agy-bridge/series-store.mjs`
- Test: `scripts/agy-bridge/tests/series-store.test.mjs`

**Interfaces:**
- Consumes: Node `node:fs/promises`, `node:path`, `node:os`, `node:crypto`
- Produces:
  - `createSeriesStore(rootDir?: string)` returning:
    - `listSeries(): Promise<SeriesManifest[]>`
    - `ensureSeriesForProject(projectName: string, targetLanguage?: string): Promise<SeriesBundle>`
    - `getSeries(slugOrId: string): Promise<SeriesBundle | null>`
    - `upsertCharacter(slug: string, input: UpsertSeriesCharacterInput): Promise<SeriesCharacter>`
    - `savePortraitBase64(slug: string, characterId: string, base64: string, options?: { mimeType?: string; source?: 'auto-crop' | 'manual' }): Promise<{ saved: boolean; portraitPath: string | null }>`
    - `readPortraitBase64(slug: string, characterId: string): Promise<{ mimeType: string; base64: string } | null>`
    - `mergeCharacters(slug: string, input: { fromCharacterId: string; intoCharacterId?: string; resolvedSourceName?: string | null; resolvedDisplayName?: string }): Promise<{ merged: SeriesCharacter; removedId: string | null }>`
    - `appendStoryBeat(slug: string, beat: StoryBeatInput): Promise<SeriesStoryState>`
    - `appendTranslatedLines(slug: string, lines: readonly TranslatedLineEntry[]): Promise<SeriesStoryState>`
    - `updateStoryState(slug: string, patch: Partial<SeriesStoryState>): Promise<SeriesStoryState>`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/series-store.test.mjs`**

Assert:
- Creating a series writes `series.json`, `cast.json`, `story.json`, and human-readable `story.md`.
- `savePortraitBase64` with `source: 'manual'` persists under `portraits/`, and a later `source: 'auto-crop'` call returns `{ saved: false }` without overwriting the manual portrait.
- `mergeCharacters` merges an unnamed placeholder into a named character, preserving `sourceNames`, `visualTraits`, and preferring `manual` portrait over `auto-crop`.
- `appendTranslatedLines` deduplicates adjacent identical `(source, translation)` pairs and caps `recentTranslatedLines` at `12`; `appendStoryBeat` caps `recentBeats` at `30`.
- Path-traversal `slug` / `characterId` inputs throw.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\series-store.test.mjs`
Expected: FAIL (`Cannot find module '../series-store.mjs'`)

- [ ] **Step 3: Implement `scripts/agy-bridge/series-store.mjs`**

Serialize writes per `slug`, enforce strict ID regex (`^[a-z0-9][a-z0-9_-]*$`), and regenerate `story.md` after cast or story mutations.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\series-store.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/series-store.mjs scripts/agy-bridge/tests/series-store.test.mjs
git commit -m "feat(agy-bridge): add series memory store with manual portrait lock and Thai ring buffer"
```

---

### Task 3: Hardened `agy acp` Client (Isolated Dir, Tool-RPC Deny, 4-Page Rotation & Safety Fallback)

**Files:**
- Create: `scripts/agy-bridge/acp-client.mjs`
- Create: `scripts/agy-bridge/prompts.mjs`
- Test: `scripts/agy-bridge/tests/acp-client.test.mjs`

**Interfaces:**
- Consumes: Node `node:child_process`, `node:fs/promises`, `resolveAcpHomeDir` (`./config.mjs`), `./prompts.mjs`
- Produces:
  - `createAcpClient(options?: { spawnFn?: typeof spawn; acpHomeDir?: string; authMethodId?: string; maxTurnsPerSession?: number })` returning:
    - `getModels(): Promise<{ models: AcpModelInfo[]; configOptions: AcpConfigOption[]; tier: string | null }>`
    - `runPrompt(input: { sessionScopeKey: string; model: string; thoughtLevel: string; systemInstruction: string; text: string; images?: Array<{ mimeType: string; base64: string }> }): Promise<{ text: string; usage?: unknown; visionFallback: boolean; sessionId: string }>`
    - `resetSession(sessionScopeKey?: string): Promise<void>`
    - `dispose(): Promise<void>`
  - `buildPreparePagePrompt(input: PreparePagePromptInput): { systemInstruction: string; userText: string }`
  - `buildCommandChatPrompt(input: CommandChatPromptInput): { systemInstruction: string; userText: string }`
  - `parseAgyResponse(rawText: string): AgyResponse`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/acp-client.test.mjs`**

Use a fake stdio child process double asserting:
1. Spawn arguments include `['acp', '--include-default-customizations=false', '--gemini-dir', acpHomeDir]` and `acpHomeDir` is created persistently (never unlinked during dispose).
2. Handshake order is strictly `initialize` -> `authenticate` (`oauth-personal`) -> `session/new` -> `session/set_config_option` (`model`, `thought_level`) -> `session/prompt`.
3. When fake server emits an incoming request `{ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: {...} }` mid-turn, `acp-client` immediately replies with a JSON-RPC denial for `id: 99` so the turn completes without hanging.
4. After `maxTurnsPerSession` (`4`) prompts on the same `sessionScopeKey`, the 5th prompt opens a fresh `session/new` (new `sessionId`) instead of letting page images accumulate.
5. When `session/prompt` yields a safety refusal (`PROHIBITED_CONTENT` / `SAFETY` / `REFUSAL` / image `INVALID_ARGUMENT`), `runPrompt` retries **once** with `images: []` and returns `{ visionFallback: true }`.
6. `parseAgyResponse` extracts both raw and ```` ```json ```` fenced `AgyResponse` payloads and throws on malformed output.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\acp-client.test.mjs`
Expected: FAIL (`Cannot find module '../acp-client.mjs'`)

- [ ] **Step 3: Implement `scripts/agy-bridge/prompts.mjs` and `scripts/agy-bridge/acp-client.mjs`**

Instruct `agy` in `prompts.mjs` to never call tools, treat manga images strictly for visual role/character/typography/layout analysis (never writing explicit dialogue prose), and return only the `AgyResponse` JSON schema.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\acp-client.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/acp-client.mjs scripts/agy-bridge/prompts.mjs scripts/agy-bridge/tests/acp-client.test.mjs
git commit -m "feat(agy-bridge): add hardened agy acp client with isolated dir, tool deny, and 4-page rotation"
```

---

### Task 4: Deduplicating Colab Proxy & Translated Thai Capture

**Files:**
- Create: `scripts/agy-bridge/colab-proxy.mjs`
- Test: `scripts/agy-bridge/tests/colab-proxy.test.mjs`

**Interfaces:**
- Consumes: `validateColabBaseUrl` (`./config.mjs`), `buildBudgetedSeriesContext`, `estimateTokens` (`./token-budget.mjs`), `SeriesStore` (`./series-store.mjs`)
- Produces:
  - `createColabProxy({ getConfig, seriesStore, fetchFn? })` returning:
    - `setActiveContext(snapshot: ActiveProjectContextSnapshot): void`
    - `getActiveContext(): ActiveProjectContextSnapshot | null`
    - `handleModelsRequest(req, res): Promise<void>`
    - `handleChatCompletions(req, res, bodyText): Promise<void>`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/colab-proxy.test.mjs`**

Assert against a mock upstream `fetchFn`:
1. Incoming request already containing `Character Personas & Speech Styles:\n- อาโออิ ...` does NOT receive duplicated persona lines for `อาโออิ`, while still receiving `addressee`, `Story Beats`, and `recentTranslatedLines` within `<= 380` tokens.
2. When `colabSystemDirective` is configured (e.g. uncensored Thai Modelfile rule), it is prepended once to the outgoing `system` message without clobbering `koharu.exe`'s formatting requirements.
3. Non-streaming JSON response from Colab captures matched `(source -> translated Thai)` into `seriesStore.appendTranslatedLines()`, and the next request receives that line in `<series_context>`.
4. `stream: true` forwards SSE chunks verbatim and captures assembled content into `recentTranslatedLines` on `[DONE]`.
5. Missing/invalid `colabBaseUrl` returns HTTP `400` OpenAI error JSON; upstream `524`/`502` or network failure returns HTTP `502` OpenAI error JSON.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\colab-proxy.test.mjs`
Expected: FAIL (`Cannot find module '../colab-proxy.mjs'`)

- [ ] **Step 3: Implement `scripts/agy-bridge/colab-proxy.mjs`**

Match normalized bubble `sourceText` from incoming `user` message against `activeContext.pages`, pass `existingSystemText` to `buildBudgetedSeriesContext()`, preserve `Authorization` (falling back to `config.colabApiKey`), and parse both JSON and SSE delta completions for `recentTranslatedLines` capture.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\colab-proxy.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/colab-proxy.mjs scripts/agy-bridge/tests/colab-proxy.test.mjs
git commit -m "feat(agy-bridge): add deduplicating Colab proxy with Modelfile directive and Thai line capture"
```

---

### Task 5: Shared Action Executor, Shared Panel UI & Loopback Bridge HTTP Server

**Files:**
- Create: `scripts/agy-bridge/action-executor.mjs`
- Create: `scripts/agy-bridge/panel.html`
- Create: `scripts/agy-bridge/panel.js`
- Create: `scripts/agy-bridge/server.mjs`
- Test: `scripts/agy-bridge/tests/action-executor.test.mjs`
- Test: `scripts/agy-bridge/tests/server.test.mjs`

**Interfaces:**
- Consumes: `config.mjs`, `series-store.mjs`, `acp-client.mjs`, `prompts.mjs`, `colab-proxy.mjs`
- Produces:
  - `action-executor.mjs`:
    - `computePaddedPortraitRect(normalizedBox, imgWidth, imgHeight)`: expands box `+15%` per side, clamps inside image, and enforces `>= 64px` minimum / `<= 256px` maximum target dimensions
    - `shouldSkipAutoPreparePage(page)`: returns `true` if `0` non-empty text layers or all non-SFX bubbles already have `speaker !== null` and `balloon_shape !== null`
    - `validateTypographyUpdate(action, availableFonts, currentTypography)`: snaps `preferred_font` and `font_weight` strictly against `FontFamily[]`
    - `executeAgyResponse({ hostRpc, pageId, response, availableFonts, cropPortraitFn, onRequireDeleteConfirmation })`: creates `newCharacters` + crops portraits, runs serialized revision-safe mutations with `select_page` + anchor restore, holds `delete_layers` behind `onRequireDeleteConfirmation`, refreshes host UI
    - `prepareAndTranslateViaHost({ hostRpc, bridgeFetch, scope, pageIds, model, thoughtLevel, onProgress, onRequireDeleteConfirmation })`: prepares only non-skipped pages, then dispatches typed `hostRpc.invoke('process', { scope, operation: { operation: 'only', stage: 'translation' } })`
    - `mergeCharacterViaHost({ hostRpc, bridgeFetch, seriesSlug, pages, fromCharacterId, intoCharacterId, resolvedSourceName, resolvedDisplayName })`
  - `server.mjs`:
    - `startBridgeServer(options?)` serving `/health`, `/api/config`, `/api/agy/models`, `/api/agy/prepare-page`, `/api/agy/command`, `/api/context/active`, `/api/series/:slug`, `/api/series/:slug/characters/:id/portrait`, `/api/series/:slug/characters/merge`, `/api/series/:slug/story`, `/v1/models`, `/v1/chat/completions`, `/panel`, `/panel.js`, `/action-executor.mjs`, and `/koharu-overlay.js`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/action-executor.test.mjs` and `scripts/agy-bridge/tests/server.test.mjs`**

Assert:
- `computePaddedPortraitRect([500, 500, 20, 20], 1000, 1000)` pads `+15%` and yields output width/height `>= 64`.
- `validateTypographyUpdate` snaps unknown font names to fallback and snaps `font_weight: 750` to closest supported face weight (`700`).
- `executeAgyResponse` creates `newCharacters`, maps `$new_1` -> real `GlossaryEntryId` in `set_bubble_speaker`, reads fresh `get_project` revision before each revision-checked call, switches pages + restores anchor, and never calls `delete_layers` unless `onRequireDeleteConfirmation` returns `true`.
- `prepareAndTranslateViaHost` skips already-tagged pages, runs `prepare-page` only on unassigned pages, and invokes `process` stage `translation` via `hostRpc`.
- `server.mjs` binds `127.0.0.1`, blocks non-loopback `Origin` with `403`, serves `/panel`, `/panel.js`, `/action-executor.mjs`, `/koharu-overlay.js`, and routes all `/api/*` and `/v1/*` endpoints cleanly.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test scripts\agy-bridge\tests\action-executor.test.mjs scripts\agy-bridge\tests\server.test.mjs`
Expected: FAIL

- [ ] **Step 3: Implement `action-executor.mjs`, `panel.html`, `panel.js`, and `server.mjs`**

Build `panel.html` + `panel.js` with Acrylic Glass styling, safe DOM text rendering (no `innerHTML` on OCR/user text), `postMessage` Host Relay client checking parent origin, Colab URL + `colabSystemDirective` form, one-click `Point Koharu OpenAI-compatible to Bridge`, Model/`thought_level`, `Prepare Page`, `Prepare Chapter`, `Prepare + Translate`, Command Chat, Cast Drawer (cropped portraits, manual portrait upload button, merge modal), editable Story Log + Recent Thai Lines viewer, and Delete Confirm modal.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test scripts\agy-bridge\tests\action-executor.test.mjs scripts\agy-bridge\tests\server.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/action-executor.mjs scripts/agy-bridge/panel.html scripts/agy-bridge/panel.js scripts/agy-bridge/server.mjs scripts/agy-bridge/tests/action-executor.test.mjs scripts/agy-bridge/tests/server.test.mjs
git commit -m "feat(agy-bridge): add shared Action Executor, shared Panel UI, and Bridge HTTP server"
```

---

### Task 6: Thin Next.js Host Relay & Koharu Editor Wiring

**Files:**
- Create: `packages/koharu/lib/agy-host-relay.ts`
- Modify: `packages/koharu/components/editor/AgentPanel.tsx`
- Modify: `packages/koharu/components/editor/Inspector.tsx`
- Modify: `packages/koharu/components/editor/PageRail.tsx`
- Modify: `packages/koharu/tests/setup.ts`
- Modify: `packages/koharu/public/locales/en-US/translation.json`
- Test: `packages/koharu/tests/lib/agy-host-relay.test.ts`
- Test: `packages/koharu/tests/components/agy-director.test.tsx`

**Interfaces:**
- Consumes: `commands` (`@koharu/bridge/protocol`), `call`, `invoke`, `savePreferences` (`@/lib/backend`), `refresh`, `projectKey`, `pagesKey`, `pageKey`, `glossaryKey` (`@/lib/queries`), `fetchPageImageBytes` (`@/lib/translation-vision`)
- Produces:
  - `DEFAULT_AGY_BRIDGE_ORIGIN = 'http://127.0.0.1:17420'`
  - `checkAgyBridgeHealth(origin?: string): Promise<{ ok: boolean; version?: string }>`
  - `createKoharuHostRelayHandler({ allowedOrigin, onRefresh? })`: handles `postMessage` RPC requests strictly from `allowedOrigin`, invokes corresponding Koharu `commands.*`, explicitly invalidates `projectKey`, `pagesKey`, `pageKey`, AND `glossaryKey(projectName)` on glossary/character mutations, and posts `koharu-agy:rpc-response` back to the iframe.
  - `publishActiveProjectContext(origin?: string): Promise<void>`: pushes current project/page/bubbles/glossary snapshot to `POST /api/context/active`.
  - `AgentPanel.tsx`: Mode toggle (`AGY Director` embedding `<iframe src="http://127.0.0.1:17420/panel">` when Bridge is reachable | `Codex` preserving all existing behavior).
  - `Inspector.tsx` & `PageRail.tsx`: Trigger `Prepare Page` / `Prepare Chapter` message to the AGY panel (falling back to native `guessPageSpeakers` when Bridge is offline).

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/agy-host-relay.test.ts` and `packages/koharu/tests/components/agy-director.test.tsx`**

Assert:
- `createKoharuHostRelayHandler` ignores `MessageEvent` from `https://evil.example` and executes allowed commands (`set_bubble_speaker`, `add_glossary_entry`, `set_typography`, `process`) from `http://127.0.0.1:17420`.
- Calling `add_glossary_entry` or `update_character_profile` via Host Relay invalidates `glossaryKey(projectName)` as well as `projectKey`/`pageKey`.
- `AgentPanel` renders the shared AGY iframe when Bridge `/health` returns `{ ok: true }`, shows clean offline instructions + `Codex` mode when unreachable, and preserves existing Codex login/chat behavior.

- [ ] **Step 2: Run tests to verify they fail**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\agy-host-relay.test.ts tests\components\agy-director.test.tsx; Pop-Location`
Expected: FAIL

- [ ] **Step 3: Implement `agy-host-relay.ts` and wire `AgentPanel.tsx`, `Inspector.tsx`, `PageRail.tsx`, `tests/setup.ts`, and `en-US/translation.json`**

Keep `AgentPanel.tsx` thin by delegating all AGY Director UI to the shared Bridge `/panel` iframe over the validated `postMessage` relay.

- [ ] **Step 4: Run Vitest tests (new + existing editor regressions)**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\agy-host-relay.test.ts tests\components\agy-director.test.tsx tests\components\editor-components.test.tsx; Pop-Location`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/koharu/lib/agy-host-relay.ts packages/koharu/components/editor/AgentPanel.tsx packages/koharu/components/editor/Inspector.tsx packages/koharu/components/editor/PageRail.tsx packages/koharu/tests/setup.ts packages/koharu/public/locales/en-US/translation.json packages/koharu/tests/lib/agy-host-relay.test.ts packages/koharu/tests/components/agy-director.test.tsx
git commit -m "feat(koharu): add thin AGY Host Relay and embed shared Director panel"
```

---

### Task 7: Thin `koharu.exe` Overlay Host Relay, PE Patch Loader, Launcher & Full Verification

**Files:**
- Create: `scripts/agy-bridge/koharu-overlay.js`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`
- Modify: `scripts/create_patched_exe.js`
- Create: `scripts/start-koharu-agy.bat`
- Modify: `build.bat`

**Interfaces:**
- Consumes: `window.__TAURI_INTERNALS__.invoke` inside `koharu.exe`, Bridge at `http://127.0.0.1:17420`
- Produces:
  - `koharu-overlay.js` (~150–200 LOC): Floating Acrylic Glass `AGY` pill button + collapsible docked `<iframe src="http://127.0.0.1:17420/panel">`, strict `origin === 'http://127.0.0.1:17420'` `postMessage` relay to `window.__TAURI_INTERNALS__.invoke(cmd, args)`, and active context snapshot sync to `/api/context/active` (NO DOM click hijacking on `Run`).
  - `scripts/create_patched_exe.js`: Appends minimal non-blocking `<script id="koharu-agy-loader">` that loads `http://127.0.0.1:17420/koharu-overlay.js` and degrades silently if offline, leaving `#koharu-acrylic-runtime` untouched.
  - `scripts/start-koharu-agy.bat` & `build.bat` shortcut (`agy` / `[11]`): Starts Bridge (`node scripts\agy-bridge\server.mjs`), waits for `/health`, and launches `koharu.exe` (or `next dev` with `--dev`).

- [ ] **Step 1: Write failing contract tests in `scripts/agy-bridge/tests/overlay-contract.test.mjs`**

Assert:
- `koharu-overlay.js` rejects `postMessage` from untrusted origins and relays allowlisted Tauri commands (`get_project`, `get_page`, `get_fonts`, `get_glossary`, `set_bubble_speaker`, `set_typography`, `add_glossary_entry`, `delete_layers`, `process`, `undo`, `save_preferences`) to `window.__TAURI_INTERNALS__.invoke`.
- `koharu-overlay.js` never queries or attaches click listeners to localized `Run` button `aria-label` selectors.
- `scripts/create_patched_exe.js` source retains `#koharu-acrylic-runtime` and injects `#koharu-agy-loader` pointing to `http://127.0.0.1:17420/koharu-overlay.js` with silent `onerror`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\overlay-contract.test.mjs`
Expected: FAIL

- [ ] **Step 3: Implement `scripts/agy-bridge/koharu-overlay.js`, update `scripts/create_patched_exe.js`, create `scripts/start-koharu-agy.bat`, and add `build.bat` shortcut**

Keep `koharu-overlay.js` small, allowlist every Tauri command forwarded from `postMessage`, and sync `/api/context/active` on project/page polling and before `process` commands.

- [ ] **Step 4: Run full verification suite (Bridge + Koharu + Live `agy acp` Smoke + PE Patch Check)**

Run:
1. `node --test scripts\agy-bridge\tests\*.test.mjs`
2. `node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit && node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
3. `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`
4. `node node_modules\next\dist\bin\next build packages\koharu --webpack`
5. `node scripts\create_patched_exe.js && node scripts\inspect_embedded.js`
6. Live smoke check against `scripts/agy-bridge/server.mjs` + real `agy acp` (isolated `--gemini-dir`, `>= 64px` test PNG -> `AgyResponse` JSON) + mock Colab `/v1/chat/completions` checking deduplication, `Modelfile` directive, `recentTranslatedLines`, and `<= 380` token cap.

Expected: All unit/component tests pass, typecheck + lint + Next.js static export succeed, PE patch retains Acrylic + adds loader cleanly, and live `agy acp` + Colab proxy smoke passes.

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/koharu-overlay.js scripts/agy-bridge/tests/overlay-contract.test.mjs scripts/create_patched_exe.js scripts/start-koharu-agy.bat build.bat
git commit -m "feat(koharu): add thin koharu.exe AGY overlay relay, PE loader, and launcher"
```

---

## Self-Review Check (v2 Completed)

- **Spec coverage**: Every v2 spec requirement maps to a concrete task (Tasks 1–5 own the Bridge, Series Memory, hardened ACP client, deduplicating Colab Proxy, and single shared Panel UI + Action Executor; Tasks 6–7 own the thin Next.js and `koharu.exe` Host Relays, PE loader, and launcher).
- **Eliminated duplication**: Only ONE Panel UI (`panel.html`/`panel.js`) and ONE Action Executor (`action-executor.mjs`) exist, eliminating the dual-UI rewrite from v1.
- **Type & protocol consistency**: Matches `@koharu/bridge/protocol`, verified `target/release/koharu.exe.orig` commands and `Character Personas & Speech Styles:` strings, and verified `agy acp` v1.5.17 RPC methods (`--gemini-dir`, `initialize`, `authenticate`, `session/new`, `session/set_config_option`, `session/prompt`).
- **Review Focus coverage**: All 5 failure modes are explicitly pinned to automated tests in Tasks 1, 2, 3, 4, 5, 6, and 7.
