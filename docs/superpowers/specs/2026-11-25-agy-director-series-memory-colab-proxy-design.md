# Koharu AGY Director, Per-Series Memory & Colab Proxy Design

> **Status**: Reviewed & Hardened Specification (v2 — Post-Review Revisions Applied)  
> **Target Workspace**: `c:\Users\sakae\koharu` (`MIT OR Apache-2.0`)  
> **Scope**: Local Node AGY Bridge + Single Shared Panel UI (`scripts/agy-bridge/`), Thin Next.js Host Relay (`packages/koharu/`), and Thin `koharu.exe` Overlay Loader (`scripts/create_patched_exe.js`), zero Rust `crates/` modifications.

---

## 1. Intent & Why

The owner runs Detection, OCR, and Inpainting natively in `koharu.exe`, then translates adult/uncensored manga into natural Thai using an Ollama GGUF model (`koharu-translator`, `CTX_SIZE = 4096`, `num_predict = 1024`) running on Google Colab behind a rotating `cloudflared` tunnel (`https://*.trycloudflare.com/v1`), triggered via Koharu's built-in `Run` button (`OpenAI-compatible` provider).

Three bottlenecks break translation quality and workflow speed today:

1. **Unassigned Speakers & Missing Gender/Persona Metadata**: After OCR completes, text layers start with `speaker: null` (`None / Unassigned`). Without explicit character identity and gender (`male` / `female`), Thai translations fail on pronouns (`ผม`/`ฉัน`/`หนู`/`ข้า`) and speech particles (`ครับ`/`ค่ะ`).
2. **Broken Story Continuity & Ollama `Modelfile` Override Within `CTX_SIZE = 4096`**: `koharu.exe`'s Rust `koharu-translator` sends a `system` message (`You are a professional manga translator...`) plus `Character Personas & Speech Styles:` when speakers exist, but lacks persistent cross-chapter story memory, addressee context, and recent translated Thai lines. Moreover, sending a `role: "system"` message to Ollama overrides the `Modelfile` `SYSTEM` block (which holds the owner's uncensored Thai and stray-OCR rules), and dumping unbounded history overflows `CTX_SIZE = 4096`.
3. **Manual Pre-Translation Setup & No Visual Character Discovery**: Checking who is speaking on a page image, adding new characters (including unnamed characters whose names have not yet appeared in text), cleaning stray OCR symbols (`/`, `|`, `\`), and tuning `balloon_shape`, `preferred_font`, `font_weight`, and `size` must currently be done manually layer by layer.

This design adds a **Local AGY Bridge** (`http://127.0.0.1:17420`) backed by an isolated `agy acp` session, **Disk-Backed Per-Series Memory** (with character visual traits, `+15%`-padded cropped portraits + manual portrait replace, story logs, and a recent translated Thai ring buffer), a **Single Shared AGY Director Panel** (`http://127.0.0.1:17420/panel`) hosted via thin `postMessage` relays inside both `packages/koharu` and `koharu.exe`, and a **Deduplicating OpenAI-Compatible Colab Proxy** that preserves Ollama `Modelfile` rules and injects compact `<= 380`-token continuity context whenever Koharu runs translation.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Low-Overhead Isolated `agy acp` Integration**: Spawn `agy acp --include-default-customizations=false --gemini-dir <persistent-bridge-dir>` using the owner's active Antigravity OAuth session (`oauth-personal`), cutting baseline input overhead by ~69% (`9,633` vs `30,711` input tokens measured) and setting `thought_level: 'low'` by default (`0` thought tokens on simple prompts). Rotate ACP sessions every `3–4` pages so full-page manga images never pile up in conversation history.
- **Keep Koharu's Native `Run` Intact + Clean `Prepare + Translate` Action**: Never hijack clicks on Koharu's localized `Run` DOM button. Koharu's `OpenAI-compatible` `base_url` points permanently to `http://127.0.0.1:17420/v1`, and the shared AGY panel adds a clean **`Prepare + Translate`** button that prepares unassigned pages first and then calls `process(..., { operation: 'only', stage: 'translation' })` via typed IPC.
- **Deduplicating Colab Proxy + `Modelfile` Preservation + Recent Thai Lines**: Inspect incoming `/v1/chat/completions` requests from `koharu.exe` (or `packages/koharu`) so existing `Character Personas & Speech Styles:` entries are never duplicated inside `CTX_SIZE = 4096`. Inject only missing high-value story continuity (`Story Beats`, `Addressee`, missing `gender`, and the last 4–6 `(source -> translated Thai)` lines captured from Colab responses) within `<= 380` tokens, plus an optional configurable `Thai Style / Uncensored` system directive to prevent `koharu.exe`'s generic English prompt from overriding the user's Colab `Modelfile` `SYSTEM` rules.
- **Visual Character Inspection, Auto-Add & Manual Portrait Control**: Inspect downscaled (`<= 1280px`) annotated page images (`[1]..[N]` bubble boxes) alongside up to 4 active cast portrait crops to identify speakers, addressees, and genders (`male | female | non_binary | unspecified`), auto-add named or temporary unnamed (`Visual Cast #N`) characters with `+15%`-padded (`>= 64px`) cropped portraits, support renaming/merging placeholders across pages, and allow manual portrait replacement in the Cast drawer.
- **Single Shared UI + Thin Host Relays**: Serve one self-contained Acrylic-styled AGY Director UI and one validated Action Executor from `http://127.0.0.1:17420/panel`. Mount it via thin `postMessage` Host Relays in BOTH `packages/koharu` (`AgentPanel.tsx`) and `koharu.exe` (`koharu-overlay.js` loaded by `scripts/create_patched_exe.js`), eliminating dual-UI maintenance drift.
- **Full Layer, Font & Weight Control with Safety Gates**: Support one-click **Prepare Page / Prepare Chapter** and freeform **AGY Command Chat** to edit `speaker`, `balloon_shape`, `typography` (`preferred_font`, `font_weight`, `size`, `alignment`, `auto_fit`, `color`), OCR `source_text`, `geometry`, `visibility`, and layers via Koharu IPC (preserving `Undo`). Validate fonts/weights strictly against `commands.getFonts()`, reject all `agy acp` tool-permission RPCs, and gate `delete_layers` behind explicit user confirmation.

### Non-Goals
- Modifying Rust `crates/` (`crates/` and `Cargo.toml` are absent from `c:\Users\sakae\koharu`).
- Replacing the user's Colab Ollama GGUF model as the Thai translator.
- Mutating `.khrproj` files directly on disk behind `koharu-app`'s exclusive lock.
- Autonomous raster painting (`commitPaint`, `commitInpaint`, `commitErase`).

### Anti-Goals
- **Never accumulate 10–25 full-page images inside one `agy acp` session**: Rotate sessions every `3–4` pages (`acpMaxTurnsPerSession: 4`), carrying forward compact text `cast.json` + `story.json` + up to 4 portrait thumbnails only.
- **Never leave `agy acp` `session/request_permission` / `fs/*` / `terminal/*` RPCs unanswered**: Always deny/reject client tool execution requests so `session/prompt` never hangs.
- **Never duplicate `Character Personas & Speech Styles:` already sent by `koharu.exe`** or exceed `<= colabContextBudgetTokens` (`380`) inside Colab's `CTX_SIZE = 4096`.
- **Never delete `--gemini-dir` while `agy.exe` is running** (causes Windows `EPERM` lock errors); use a persistent dedicated directory `%USERPROFILE%\.koharu\agy-acp-home`.
- **Never hijack `Run` via localized DOM selectors (`aria-label`)**: Invoke `process` via typed IPC from **`Prepare + Translate`** while keeping Koharu's native `Run` untouched.
- **Never fail a chapter when cloud Vision refuses an explicit manga page**: Retry once without the page image (`visionFallback: true`) using OCR text + surrounding context + Series Memory.
- **Never execute `delete_layers` without user confirmation**, never assign unvalidated font names, and never bind the Bridge outside `127.0.0.1` or forward to unsafe SSRF/non-HTTPS URLs.

---

## 3. Verified Workspace & Protocol Constraints

- **No Rust Source & Confirmed `koharu.exe` Capabilities (Observed in `target/release/koharu.exe.orig`)**:
  - `default-src` and `connect-src` CSP directives are absent in `koharu.exe.orig` and its embedded `/index.html`, permitting `http://127.0.0.1:17420/koharu-overlay.js`, `<iframe src="http://127.0.0.1:17420/panel">`, and loopback `fetch`.
  - Compiled Tauri commands confirmed present: `set_bubble_speaker`, `set_balloon_shape`, `add_glossary_entry`, `update_glossary_entry`, `update_character_profile`, `guess_page_speakers`, `openai-compatible`, plus full `protocol.ts` command set via `window.__TAURI_INTERNALS__.invoke`.
  - `koharu-translator` inside `koharu.exe.orig` already sends a `system` message (`You are a professional manga translator...`) with `Character Personas & Speech Styles:` and `Glossary / Character names reference:`.
  - In `packages/koharu/app/providers.tsx:124-144`, `onProject` invalidates `pagesKey` and `pageKey` on mutation, but does **not** invalidate `glossaryKey(project.name)`; the Next.js Host Relay must explicitly invalidate `glossaryKey(projectName)` after glossary mutations, while the shared AGY Panel always displays live Cast data directly in the drawer for `koharu.exe`.
- **Verified `agy acp` Protocol (Server v1.5.17)**:
  - Must execute `initialize` (`protocolVersion: 1`) -> `authenticate` (`{ methodId: 'oauth-personal' }`) -> `session/new` -> `session/set_config_option` (`model`, `thought_level`) -> `session/prompt`.
  - Spawning with `--include-default-customizations=false --gemini-dir <persistent-dir>` and `thought_level: 'low'` reduces baseline input from `30,711` to `9,633` tokens (`-69%`) and `thoughtTokens` from `579` to `0`.
  - `session/prompt` supports `{ type: 'image', mimeType, data }` (`>= 64x64` PNG/WebP verified; `2x2` fails with `INVALID_ARGUMENT (code 400)`).
  - Sessions open in `default` mode ("Ask before edits and commands"), requiring explicit rejection of any tool permission RPC.
- **Revision & Active-Page Invariants**:
  - `setBubbleSpeaker`, `setBalloonShape`, `addGlossaryEntry`, `updateGlossaryEntry`, `updateCharacterProfile`, `deleteGlossaryEntries`, and `commitTransform` require fresh revisions read immediately before each serialized call.
  - Off-page edits in Tauri mode call `selectPage(pageId)` before mutating layers and restore the anchor page after chapter batches.

---

## 4. Approaches Considered & Selection

| Approach | Summary | Trade-offs |
|---|---|---|
| **1. Unified Local AGY Bridge + Single Shared Panel (`127.0.0.1:17420/panel`) + Thin Host Relays *(Selected)*** | Single Node service (`scripts/agy-bridge/`) owns `agy acp`, disk Series Memory, Colab Proxy, AND serves one self-contained Acrylic UI + Action Executor at `/panel`. Both `packages/koharu` (`AgentPanel.tsx`) and `koharu.exe` (`koharu-overlay.js` via `create_patched_exe.js`) act as ~150-line `postMessage` Host Relays to `commands.*` / `window.__TAURI_INTERNALS__`. | Eliminates dual-UI drift and halves code size; works identically inside `koharu.exe` (with native OCR/Inpaint/`Run` + `Undo`) and `packages/koharu`. Requires running the local Bridge process via launcher `.bat`. |
| **2. Local Bridge + Two Separate Full UIs (React + Vanilla Overlay)** | Re-implements Cast Drawer, Portraits, Merge, Command Chat, and Action Executor twice across `AgentPanel.tsx` and `koharu-overlay.js`. | Rejected in code review: doubles maintenance burden and guarantees divergence between `packages/koharu` and `koharu.exe`. |
| **3. Direct `.khrproj` Disk Mutation + Colab Proxy** | Bridge writes `.khrproj` files directly on disk outside `koharu.exe`. | Rejected: violates `koharu-app` exclusive lock and opaque `koharu-storage` internals, breaks live canvas sync, and loses `commands.undo()`. |

**Decision**: Proceed with **Approach 1**.

---

## 5. Architecture & Detailed Design

```
+-------------------------------------------------------------------------+
| Koharu Host (packages/koharu AgentPanel  OR  koharu.exe patched overlay)|
| - Thin Host Relay (~150 LOC): bridges postMessage <-> Koharu/Tauri IPC  |
| - Mounts <iframe src="http://127.0.0.1:17420/panel"> (Acrylic Glass)    |
| - Pushes active snapshot -> POST /api/context/active                    |
| - Native "Run" or Panel "Prepare + Translate" -> 127.0.0.1:17420/v1     |
+------------------------+-------------------------------+----------------+
                         | postMessage + HTTP            | POST /v1/chat/completions
                         v                               v
+-------------------------------------------------------------------------+
| Local Node AGY Bridge (scripts/agy-bridge/server.mjs, 127.0.0.1:17420)  |
| 1. Hardened ACP Client (--gemini-dir agy-acp-home, 4-page rotation,     |
|    tool-RPC deny, safety text-only fallback)                            |
| 2. Series Memory Store (%USERPROFILE%\.koharu\series-memory\<slug>\)    |
|    - cast.json, portraits/*.webp (+15% pad + manual replace), story.json|
|    - recentTranslatedLines ring buffer (zero AGY cost)                  |
| 3. Shared Panel UI + Action Validator (/panel, /panel.js, /overlay.js)  |
| 4. Deduplicating Colab Proxy (<=380-token context + Modelfile directive)|---> Google Colab
+-------------------------------------------------------------------------+     Ollama GGUF
                                                                                (trycloudflare)
```

### 5.1 Domain Data Shapes & Disk Series Memory

Storage root: `%USERPROFILE%\.koharu\series-memory\` (overridable via `KOHARU_SERIES_MEMORY_DIR`).
Isolated ACP home: `%USERPROFILE%\.koharu\agy-acp-home\` (persistent across runs, overridable via `KOHARU_AGY_ACP_HOME`).
Bridge config: `%USERPROFILE%\.koharu\agy-bridge-config.json` (overridable via `KOHARU_BRIDGE_CONFIG_PATH`):

```ts
export interface AgyBridgeConfig {
  port: number // default 17420
  colabBaseUrl: string // e.g. "https://xxxx.trycloudflare.com/v1"
  colabApiKey: string // optional fallback if incoming request lacks Authorization
  colabModelAlias: string // default "koharu-translator"
  colabContextBudgetTokens: number // default 380 (hard cap inside CTX_SIZE=4096)
  colabSystemDirective: string // optional Thai/uncensored Modelfile rules to preserve when koharu.exe sends a generic system prompt
  agyDefaultModel: string // default "gemini-3.8-flash"
  agyDefaultThoughtLevel: 'low' | 'medium' | 'high' | 'xhigh' // default "low"
  acpMaxTurnsPerSession: number // default 4 (prevents multi-page image history bloat)
}
```

Per-series folder `%USERPROFILE%\.koharu\series-memory\<series-slug>\`:
- `series.json`: `SeriesManifest` (`id`, `name`, `slug`, `linkedProjects[]`, `targetLanguage`, `defaultFontRoleMap`, `updatedAt`).
- `cast.json` + `portraits/<characterId>.webp`:
  ```ts
  export interface SeriesCharacter {
    id: string // maps to GlossaryEntryView.id when synced
    sourceNames: string[] // e.g. ["魔法少女", "まどか"] or ["[Visual #1]"]
    displayName: string // Thai name or temporary visual label
    isUnnamedPlaceholder: boolean
    gender: 'male' | 'female' | 'non_binary' | 'unspecified'
    firstPerson: string | null
    secondPerson: string | null
    tone: string | null
    honorificPolicy: string | null
    customInstructions: string | null
    visualTraits: string
    portraitPath: string | null // relative path "portraits/<id>.webp"
    portraitSource: 'auto-crop' | 'manual' | null
    firstSeenChapter: string | null
    updatedAt: string
  }
  ```
- `story.json` (plus auto-generated human-readable `story.md`):
  ```ts
  export interface SeriesStoryState {
    rollingSynopsis: string // <= 1200 chars overall plot summary
    recentBeats: Array<{
      id: string
      chapter: string
      pageLabel: string
      summary: string // 1-2 short sentences
      activeCharacterIds: string[]
      relationshipNotes?: string
      updatedAt: string
    }> // capped at 30 on disk; last 3-5 injected
    recentTranslatedLines: Array<{
      source: string
      translation: string
      speakerName?: string | null
      pageLabel?: string | null
      updatedAt: string
    }> // ring buffer capped at 12 on disk; last 4-6 injected to Colab at zero AGY cost
    keyTerms: Array<{ source: string; translation: string; note?: string }>
  }
  ```

#### Portrait Cropping, Manual Replace & Unnamed Merge
1. Auto-cropped portraits from `portraitBoxNormalized` (`[x, y, w, h]` in `0..1000`) expand by **`+15%` padding** on each side (clamped to `[0..imageWidth, 0..imageHeight]`) and enforce a **`>= 64px` minimum / `<= 256px` maximum** edge so `agy acp` never rejects tiny crops with `INVALID_ARGUMENT (code 400)`.
2. Users can replace any character's portrait directly inside the Cast drawer (`POST /api/series/:slug/characters/:id/portrait` accepting uploaded PNG/WebP/JPEG base64, setting `portraitSource: 'manual'`), protecting manual portraits from being overwritten by later auto-crops.
3. Merging an unnamed placeholder (`POST /api/series/:slug/characters/merge`) combines `sourceNames`, preserves the best portrait (preferring `manual`), updates Glossary entries, and rewrites `layer.speaker` across open project pages via the Host Relay.

### 5.2 Hardened `agy acp` Client (`scripts/agy-bridge/acp-client.mjs`)

1. Spawns `agy acp --include-default-customizations=false --gemini-dir <acpHomeDir>`.
2. Runs strict handshake: `initialize` (`protocolVersion: 1`) -> `authenticate` (`{ methodId: 'oauth-personal' }`) -> `session/new` -> `session/set_config_option` (`model`, `thought_level`).
3. **Tool-RPC Deny Guard**: Any incoming JSON-RPC request from `agy` (`session/request_permission`, `fs/*`, `terminal/*`, etc.) receives an immediate error/cancellation response (`{ code: -32601, message: 'Tool execution disabled in AGY Director JSON planner mode' }` or permission reject), guaranteeing `session/prompt` cannot hang.
4. **4-Page Session Rotation**: Tracks `turns` per `sessionScopeKey`; once `turns >= acpMaxTurnsPerSession` (`4` default) or on session error, closes/replaces the session with a fresh `session/new` while carrying forward compact text `cast.json` + `story.json` + up to 4 active portraits, preventing multi-page image history bloat.
5. **Safety Refusal Fallback**: If `session/prompt` returns a content/safety block (`SAFETY`, `PROHIBITED_CONTENT`, `REFUSAL`, or image `INVALID_ARGUMENT`), retries **once** with `images: []` (text-only role inference from OCR lines + surrounding context + Series Memory) and returns `{ visionFallback: true }`.
6. Structured JSON contract (`AgyResponse` with `reply`, `storyBeat`, `newCharacters[]`, `mergeSuggestions[]`, `actions[]` covering `set_speaker`, `set_balloon_shape`, `set_typography`, `fix_source_text`, `set_translation`, `set_visibility`, `set_geometry`, `move_layer`, `add_text_box`, and confirmation-gated `delete_layers`).

### 5.3 Deduplicating Colab Proxy & Recent Thai Ring Buffer (`scripts/agy-bridge/colab-proxy.mjs`)

1. Koharu `Settings -> Providers -> OpenAI-compatible` `base_url` points permanently to `http://127.0.0.1:17420/v1` (one-click wire button inside the AGY Panel).
2. On `POST /v1/chat/completions`:
   - Matches incoming `user` text against `activeContext.pages` pushed by the Host Relay.
   - **Deduplication**: Checks whether the incoming `system` message already contains `Character Personas & Speech Styles:` and which speaker names are already described there, omitting redundant persona lines so tokens are never wasted inside `CTX_SIZE = 4096`.
   - **Modelfile Directive Preservation**: If `colabSystemDirective` is configured (non-empty) and not already present in the incoming `system` message, prepends it so `koharu.exe`'s English system prompt does not clobber Ollama's Thai/uncensored `Modelfile` rules.
   - **Strict `<= colabContextBudgetTokens` (`380`) `<series_context>` Injection**:
     - Priority 1 (never dropped): active speaker `gender` + `firstPerson` (if not already present) + `addressee` (`talking to: <Name> [gender]`) + `balloonShape`.
     - Priority 2: last 4–6 entries from `recentTranslatedLines` (`"source" -> "Thai"`) to lock actual Thai pronouns & phrasing across pages at zero `agy` cost.
     - Priority 3: last 3 `recentBeats` and truncated `rollingSynopsis`.
   - Forwards both JSON and `stream: true` SSE responses verbatim to `${colabBaseUrl}/chat/completions`, and captures completed `(source -> translated Thai)` pairs back into `seriesStore.appendTranslatedLines()` when bubble matches are unambiguous.
   - Enforces SSRF validation on `colabBaseUrl` (`https://` or loopback `http://`, no embedded credentials, no RFC1918/link-local/metadata IPs) and returns clean OpenAI-format JSON errors on tunnel `502`/`524` failures.

### 5.4 Single Shared Panel UI & Thin Host Relay Protocol

1. **Shared Panel (`scripts/agy-bridge/panel.html`, `panel.js`, `action-executor.mjs`)**:
   - Served at `http://127.0.0.1:17420/panel` (styled with Acrylic Glass tokens matching `koharu-acrylic-styles`).
   - Owns all UI & business logic once:
     - Bridge health + Colab URL + `colabSystemDirective` editor + one-click `Point Koharu OpenAI-compatible to Bridge`.
     - Live `agy` model & `thought_level` selectors (`gemini-3.8-flash` / `low` default).
     - Actions: **`Prepare Page`**, **`Prepare Chapter`**, **`Prepare + Translate`** (runs AGY on unassigned non-SFX pages, then invokes `process` stage `translation` directly via Host Relay — zero DOM click hijacking on `Run`), and **AGY Command Chat**.
     - **Series Cast & Story Drawer**: Displays live cast with cropped portraits, manual portrait upload/replace button, gender/pronoun/tone editor, **Merge Placeholder** button, and editable `Story Log` + `Recent Thai Lines`.
     - **Confirm Delete Layers Modal**: Displays exact layer IDs and source snippets whenever AGY proposes `delete_layers`.
   - Contains the **one validated Action Executor** (font/weight snapping against `get_fonts`, fresh `get_project`/`get_glossary` revision reads, `select_page` + anchor restore, auto-skip for empty or already-tagged non-SFX pages, `+15%` padded `>= 64px` portrait cropper).
2. **Host Relay Protocol (`postMessage`)**:
   - Strict origin check: accepts messages only from `http://127.0.0.1:17420` (inside host) and allowed loopback/tauri parent origins (inside panel).
   - Host implements one tiny RPC handler (`koharu-agy:rpc`) forwarding typed calls (`get_project`, `get_pages`, `get_page`, `select_page`, `get_thumbnail`, `get_fonts`, `get_glossary`, `add_glossary_entry`, `update_glossary_entry`, `update_character_profile`, `delete_glossary_entries`, `set_bubble_speaker`, `set_balloon_shape`, `set_typography`, `set_source_text`, `set_translation`, `set_visibility`, `set_geometry`, `move_layer`, `add_text_box`, `delete_layers`, `get_preferences`, `save_preferences`, `process`, `undo`, `refresh_ui`).
   - **Next.js Host (`packages/koharu`)**: `lib/agy-host-relay.ts` maps RPC calls to `call(commands[...])` and explicitly refreshes `projectKey`, `pagesKey`, `pageKey`, AND `glossaryKey(projectName)`. `AgentPanel.tsx` embeds `<iframe src="http://127.0.0.1:17420/panel">` in `AGY Director` mode (with `Codex` tab preserved). `Inspector.tsx` and `PageRail.tsx` add quick buttons that open/trigger `Prepare Page` / `Prepare Chapter`.
   - **`koharu.exe` Host (`scripts/agy-bridge/koharu-overlay.js` + `scripts/create_patched_exe.js`)**: `#koharu-agy-loader` non-blockingly loads `http://127.0.0.1:17420/koharu-overlay.js` without disturbing `#koharu-acrylic-runtime`. The overlay (~150–200 LOC) mounts a floating Acrylic dock button + `<iframe src="http://127.0.0.1:17420/panel">` and relays RPCs directly to `window.__TAURI_INTERNALS__.invoke(cmd, args)` plus periodic/event-driven `/api/context/active` sync.

---

## 6. Left to the Builder

- Exact CSS spacing, responsive drawer sizing, and icon SVGs inside `scripts/agy-bridge/panel.html` and `koharu-overlay.js` within Koharu's Acrylic Glass tokens.
- Exact internal HTTP router helpers in `scripts/agy-bridge/server.mjs` using Node 26 built-ins (`node:http`, `node:fs/promises`, `node:path`, `node:child_process`).
- Exact heuristic weights inside `estimateTokens()` as long as CJK/Thai tokens are conservatively overestimated so injected context never exceeds `colabContextBudgetTokens`.
- Exact locale strings in `packages/koharu/public/locales/en-US/translation.json` with English/Thai fallbacks.

---

## 7. Verification Strategy

1. **Bridge `node --test` Suites (`scripts/agy-bridge/tests/*.test.mjs`)**:
   - Config/SSRF guard, token budgeter (`<= 380` tokens under 40+ characters & 30 beats), and prompt deduplication against `koharu.exe`'s `Character Personas & Speech Styles:`.
   - Disk Series Memory CRUD, portrait save/manual-replace protection, `recentTranslatedLines` ring buffer, and placeholder character merge.
   - `agy acp` client: `--gemini-dir <persistent>` spawn, `initialize -> authenticate -> session/new -> set_config_option -> prompt` ordering, **tool-RPC rejection without hang**, **4-page session rotation**, and safety-refusal text-only fallback (`visionFallback: true`).
   - Colab Proxy: `Modelfile` directive preservation, deduplicated context injection, SSE streaming + JSON capture into `recentTranslatedLines`, and `502`/`524` error formatting.
   - Shared Action Executor & Panel contract: font/weight validation against `get_fonts`, `+15%`-padded `>= 64px` portrait crop clamp, `delete_layers` confirm gate, `Prepare + Translate` IPC dispatch without DOM hijacking, and `koharu-overlay.js` offline resilience.
2. **Koharu Frontend Vitest & Static Gates**:
   - `packages/koharu/tests/lib/agy-host-relay.test.ts` and `packages/koharu/tests/components/agy-director.test.tsx` verifying `postMessage` origin filtering, `glossaryKey` cache invalidation, `Codex` fallback, and `Inspector`/`PageRail` triggers.
   - `tsc --noEmit`, `oxlint`, `vitest run`, `next build --webpack`.
3. **Live Smoke & PE Patch Check**:
   - Real `agy acp` smoke (`--gemini-dir` isolated, 64x64+ test image -> `AgyResponse` JSON, measuring reduced input tokens) + mock Colab proxy check (`<= 380` injected tokens).
   - `node scripts/create_patched_exe.js` + `node scripts/inspect_embedded.js` verifying `#koharu-acrylic-runtime` and `#koharu-agy-loader` both exist cleanly.
