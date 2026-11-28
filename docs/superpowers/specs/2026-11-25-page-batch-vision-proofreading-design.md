# Koharu Page-Batch + Vision Translation & Chapter Proofreading Table Design

> **Status**: Reviewed Design Specification (Builder Check Resolved — Pending Owner Approval)  
> **Target Workspace**: `c:\Users\sakae\koharu` (`MIT OR Apache-2.0`)  
> **Scope**: Phase A — Frontend & Static Export (`packages/koharu`, zero Rust `crates/` modifications)

---

## 1. Intent & Why

Koharu already provides per-chapter automation (`PipelineOrchestrator` in `packages/koharu/lib/pipeline/orchestrator.ts`), Series Memory (`ChapterMemoryDigest`, `SeriesMemoryPack`, `context_window_pages`), and Glossary QA linting (`GlossaryPanel.tsx`), but two major bottlenecks remain in daily manga translation:

1. **Slow, Fragmented Bubble-by-Bubble LLM Calls**: Both `PipelineOrchestrator` (`orchestrator.ts:513-550`) and `PageRail.tsx` (`handleTranslateChapter`, `PageRail.tsx:667-715`) invoke `executeTranslation()` separately for every single text bubble. On a 12-bubble page, the system prompt, glossary, `ChapterMemoryDigest`, and surrounding context are resent 12 times without seeing the page artwork or reusing consistent SFX/short phrases.
2. **High-Friction Chapter Proofreading**: Reviewing and fixing translations, speaker attributions, balloon shapes, and QA lint errors across a whole chapter currently requires clicking individual bubbles one by one on the WebGPU canvas (`CanvasWorkspace.tsx` + `Inspector.tsx`).

This design introduces a **unified Page-Batch + Vision Translation Engine** backed by **Hybrid Translation Memory (TM)** and a full-width **Chapter Proofreading & QA Table** directly inside Koharu's editor.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Page-Batch Structured JSON Translation**: Translate targeted text bubbles of a page in a single structured JSON LLM request for `'openai'`, `'openrouter'`, `'gemini'`, and `'claude'`, with automatic per-bubble fallback (`executeTranslation`) for any missing or unparseable bubble IDs.
- **Optional Annotated Vision Context**: Add a user-toggleable Vision mode in `TranslationSettingsPopover.tsx` that attaches a downscaled (`<= 1280px` max edge) copy of the page image with high-contrast numbered bounding boxes (`[1]`, `[2]`, ...) matching the JSON bubble list, with automatic fallback to clean image or text-only when canvas/image APIs are unavailable.
- **Hybrid Translation Memory (TM)**: Persist human-verified (`approved: true`) translation pairs in IndexedDB (with `localStorage`/in-memory fallback) scoped by series/project and target language. Auto-reuse verified short SFX entries (`<= 8` chars) before hitting the LLM, and inject dialogue matches as prompt hints without blind auto-replacement.
- **Chapter Proofreading & QA Table**: Add a `Canvas ↔ Proofread` center-workspace mode toggle in `CanvasCommandBar.tsx` that preserves the live WebGPU canvas instance while offering chapter-wide filtering, inline editing (translation, speaker, balloon shape), single-row/chapter re-translation, scoped Find & Replace, TM approval/suggestion, optional `Auto-Fit on edit`, QA verification/badges, and one-click jump back to the exact bubble on Canvas.
- **Single Shared Translation & Search Helpers**: Unify `PipelineOrchestrator`, `PageRail.tsx` (`handleTranslateChapter`), and `ProofreadTable.tsx` onto `translatePageWithEngine()`, and extract shared text search/replace helpers from `GlossaryPanel.tsx`.

### Non-Goals
- Rust `crates/` modifications (`crates/` and `Cargo.toml` are absent in `c:\Users\sakae\koharu`).
- Rewriting Rust-native `'local'` GGUF execution (`commands.process` stage `'translation'`) or batching Google Translate (`gtx`) / DeepL REST protocols beyond existing single-bubble translation (though `'google'`/`'deepl'` still benefit from Hybrid TM SFX auto-reuse).
- Reading Direction (`RTL`/`LTR`) panel sorting overhaul (`Proposal 6`), Webtoon Slicer (`Proposal 5`), or `PageRail.tsx`/`Inspector.tsx` full decomposition (`ARCH-01`) — those remain separate sub-projects.

### Anti-Goals
- **Never dispose/recreate the WebGPU `<canvas>` on mode switch**: Unmounting `CanvasWorkspace.tsx` triggers `useCanvas.ts:87-92` disposal (`owned?.dispose()`); switching to `Proofread` must hide `CanvasWorkspace` via CSS (`hidden`) rather than unmounting it.
- **Never silently swallow safety/refusal/auth failures**: Preserve `[COR-03]` (`TranslationError` throws for `SAFETY_BLOCKED`, `REFUSAL`, HTTP 401/403, and empty responses). Fallback applies only to malformed JSON / partial bubble coverage / vision-image rejection (`400`/`422` unsupported image input).
- **Never persist API keys to `localStorage` or IndexedDB**: Preserve `[SEC-04]` (`sessionApiKey` in memory only) and `[SEC-05]` (`validateCustomEndpoint` HTTPS enforcement).
- **Never blind-overwrite dialogue lines from TM or silently wipe manual edits**: Dialogue reuse is hint-only, auto-reuse applies strictly to verified `<= 8`-char SFX entries, and `ProofreadTable`'s default `Re-translate Chapter` skips human-edited/approved rows unless `Force Re-translate All` is explicitly chosen.

---

## 3. Verified Workspace Constraints & Invariants

- **Runtime & Licensing**: Next.js 16 static export (`output: 'export'`), React 19, TypeScript 7, Zustand 5, TanStack Query 5, `MIT OR Apache-2.0`, no new heavy/copyleft runtime dependencies (`packages/koharu/package.json`).
- **Revision-Ordered Mutations**: `commands.setBubbleSpeaker(expectedRevision, layer, speaker)` (`protocol.ts:89`) and `commands.setBalloonShape(expectedRevision, layer, shape)` (`protocol.ts:91`) fail on revision mismatch (`local-project.ts:1368-1408` and Rust backend). Callers must serialize mutations and read fresh `commands.getProject()` revision right before each revision-checked call.
- **Active-Page Coupling in Tauri Desktop**: As established in `GlossaryPanel.tsx:606-645`, `commands.setTranslation` (and related layer setters) in the prebuilt desktop host target the active page; multi-page edits must ensure `commands.selectPage(targetPageId)` is active before mutating layers on non-active pages in Tauri mode (`isTauriRuntime() && !localProjectBackend.isActive()`).
- **Image Byte Sources**:
  - When `localProjectBackend.isActive()`, `localProjectBackend.getPageImageBytes(pageId)` returns raw `{ bytes, mimeType }`.
  - In Tauri native projects, `call(commands.getThumbnail, pageId)` returns `ThumbnailBytes` (`number[]`) used across `PageRail.tsx` and `AdjacentPagePreviewOverlay.tsx`.
- **Single Active Processing Job Lock**: Native `commands.process` cannot overlap with another `commands.process` job (`processing.mdx:43`); `PipelineOrchestrator` already serializes chapter runs and must preserve this invariant.

---

## 4. Approaches Considered & Selection

| Approach | Summary | Trade-offs |
|---|---|---|
| **A. Unified Page-Translation Engine + Dedicated Proofread Store *(Selected)*** | Extract `lib/translation-batch.ts`, `lib/translation-vision.ts`, `lib/translation-memory.ts`, and `lib/text-search.ts` shared by `orchestrator.ts`, `PageRail.tsx`, `GlossaryPanel.tsx`, and a dedicated `ProofreadTable.tsx`. Switch center view via CSS-hidden `CanvasWorkspace`. | Touches `PageRail.tsx` and `GlossaryPanel.tsx` to replace duplicated inline loops/search helpers (requires regression coverage), but keeps modules modular, DRY, and prevents `ARCH-01` growth while keeping WebGPU alive. |
| **B. Minimal-Touch Inline Extension** | Append batch/vision/TM code directly into `lib/translation.ts` (currently 882 lines) and duplicate page-loading/replace logic inside `ProofreadTable.tsx`. | Fewer initial edits to `PageRail.tsx`/`GlossaryPanel.tsx`, but creates divergent translation behavior, duplicates Find & Replace logic, and bloats `translation.ts` past 1,400+ lines. |
| **C. Full Web Worker Pipeline** | Move batch orchestration, TM indexing, and image drawing into a dedicated Web Worker. | Smooth under huge loads, but Tauri IPC (`commands.getThumbnail`, `commands.setTranslation`, `localProjectBackend`) remains main-thread bound, and worker messaging complicates Vitest `jsdom` tests with negligible latency win over `async fetch` + `OffscreenCanvas`. |

**Decision**: Proceed with **Approach A**.

---

## 5. Architecture & Detailed Design

### 5.1 Settings & Store Extensions

1. **`TranslationSettings` (`packages/koharu/lib/translation.ts`)**:
   - Add non-secret preference fields persisted in `localStorage` (`koharu_translation_provider_settings_v1`):
     - `visionEnabled?: boolean` (when `undefined`, defaults to `preferences?.pipeline?.translation?.generation?.vision ?? false`)
     - `tmEnabled?: boolean` (default `true`)
     - `tmSfxAutoReuse?: boolean` (default `true`)
   - Retain existing `[SEC-04]` rule: `apiKey` stays strictly in `sessionApiKey` memory and is scrubbed (`apiKey: ''`) on load/save.

2. **`TranslationSettingsPopover.tsx` (`packages/koharu/components/editor/TranslationSettingsPopover.tsx`)**:
   - When `isCloud` (`provider` is `'openai' | 'openrouter' | 'gemini' | 'claude'`), display toggles for:
     - **Page Vision** (`visionEnabled`) — attaches annotated page image to LLM batch requests.
     - **Translation Memory** (`tmEnabled`) and **Auto-Reuse Short SFX** (`tmSfxAutoReuse`).

3. **`useKoharuStore` (`packages/koharu/lib/store.ts`)**:
   - `workspaceMode: 'canvas' | 'proofread'` (default `'canvas'`), `setWorkspaceMode(mode)`
   - `proofreadAutoFitOnEdit: boolean` (default `true`, persisted under `koharu_proofread_autofit_v1`), `setProofreadAutoFitOnEdit(enabled)`
   - `tmReusedLayers: Record<EntityId, true>` — session indicator map marking layers populated via TM SFX auto-reuse (cleared on project close/switch or when manually edited/re-translated).
   - `approvedTranslationLayers: Record<EntityId, true>` — tracks layers confirmed/edited by the user (manual edit, Find & Replace, or `Approve to TM` click), cleared on project close/switch *(Architect's call: also persisted per project name in `localStorage` under `koharu_approved_layers_v1` capped at recent projects so `Re-translate Unapproved` survives reload)*.
   - `qaLastUpdatedSource: 'none' | 'chapter' | 'manual'` *(Architect's call: replaces component-local `qaSource` in `GlossaryPanel.tsx` so `GlossaryPanel`, `CanvasCommandBar`, and `ProofreadTable` share identical QA issue precedence)*.

---

### 5.2 Unified Page-Batch + Vision Engine (`lib/translation-batch.ts`, `lib/translation-vision.ts`)

#### Shared Page Runner (`translatePageWithEngine`)
Consumed by `PipelineOrchestrator`, `PageRail.tsx` (`handleTranslateChapter`), and `ProofreadTable.tsx` (`Re-translate Chapter` & single-row `Re-translate`):

```ts
export interface PageTranslationOptions {
  page: Page
  settings: TranslationSettings
  targetLanguage: string
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null
  glossarySettings?: GlossarySettings
  prevPages?: readonly Page[]
  chapterDigest?: ChapterMemoryDigest | null
  projectName?: string
  targetLayerIds?: readonly EntityId[] // when provided (e.g. single row or unapproved subset), translates ONLY these layers while keeping full page context
  bypassTmAutoReuse?: boolean // true for single-row Re-translate & Force Re-translate All
  visionEnabled?: boolean
  signal?: AbortSignal
}
```

1. **Extract, Order & Filter Target Bubbles**:
   - Order all non-empty text layers on `page` via `sortTextLayersInReadingOrder(page)`.
   - Determine target layers: if `targetLayerIds` is passed, restrict translation targets to that subset (while still passing all ordered bubbles as surrounding page context and numbered visual markers!).
2. **Hybrid TM Pre-Pass (when `tmEnabled !== false` and `!bypassTmAutoReuse`)**:
   - Resolve `seriesKey` from `findSeriesMemoryPackForProject(projectName)?.id ?? normalizedProjectName`.
   - For each target bubble:
     - Look up exact normalized `approved: true` match in TM (`lookupTranslationMemory`).
     - If `tmSfxAutoReuse !== false` and `isEligibleAutoReuseSfx(source, layer.balloon_shape, tmEntry)` holds: mark layer in `tmReusedLayers`, apply glossary `postReplace` if enabled, and resolve it immediately without sending it to the LLM for translation.
     - Collect up to **8 unique approved TM hints** matching full or substring phrases across the target bubbles for LLM prompt injection.
3. **Provider Routing**:
   - `'local'`: Delegates to existing native Rust `commands.process(..., { operation: 'only', stage: 'translation' })` flow in `PipelineOrchestrator` / `PageRail.tsx`.
   - `'google'` / `'deepl'`: Translates remaining non-TM target bubbles sequentially via existing `executeTranslation(...)`.
   - LLM providers (`'openai'`, `'openrouter'`, `'gemini'`, `'claude'`): Runs **Page-Batch Structured JSON** (even when `targetLayerIds` has 1 row, if Vision is enabled or page batch is active—otherwise single-row without Vision can use `executeTranslation` directly or 1-item structured batch; routing single-row with Vision through `translatePageWithEngine` guarantees Vision works seamlessly for row `Re-translate`!).
4. **Page-Scoped Glossary Pre-Substitution**:
   - Run `substituteGlossaryTokens` across each target bubble using a **single shared `tokenMap` per page** (`__GLOSS_0__`, `__GLOSS_1__`, ...), preventing index collisions across bubbles in one prompt.
5. **Structured JSON Request & Vision Attachment**:
   - Build a single system prompt combining:
     - `settings.systemPrompt`
     - Active glossary definitions + speaker persona details (`CharacterProfile`)
     - `ChapterMemoryDigest` (previous chapter memory)
     - Surrounding context lines from `prevPages` (`context_window_pages`), non-target bubbles on the current page, and any TM-reused bubbles on the current page
     - Approved Hybrid TM Hints (`- "source" -> "preferred translation"`)
     - Strict output contract: return ONLY a JSON object `{ "translations": [ { "id": "<layerId>", "translation": "<text>" }, ... ] }` preserving every requested `id`.
   - Build user payload listing each target bubble in reading order (`index` `1..N`, `id`, pre-tokenized `source`, `speaker`, `balloonShape`, normalized bounding box `[x, y, width, height]` scaled `0..1000` relative to `page.size`).
   - **Vision Attachment (`lib/translation-vision.ts`)**:
     - When `visionEnabled` resolves `true`:
       - Fetch bytes from `localProjectBackend.getPageImageBytes(page.id)` (if active) or `call(commands.getThumbnail, page.id)`.
       - Decode image (`createImageBitmap` or `Image`), scale proportionally so `max(width, height) <= 1280`, draw onto `OffscreenCanvas` (or `HTMLCanvasElement`), and render numbered badges/boxes (`[1]`, `[2]`, ... matching `bubbles[i].index` using `layerFrame(layer)` or `layer.geometry.points`) with crisp semi-opaque label pills + stroked outline.
       - Export to `image/webp` (quality `0.85`, fallback `image/png` / `image/jpeg`) base64.
       - **Provider Formatting**:
         - OpenAI / OpenRouter: `user` message content array `[{ type: 'text', text }, { type: 'image_url', image_url: { url: dataUrl } }]`
         - Gemini: `contents[0].parts` includes `{ text }` and `{ inline_data: { mime_type, data } }`
         - Claude: `messages[0].content` array includes `{ type: 'image', source: { type: 'base64', media_type, data } }` and `{ type: 'text', text }`
       - **Vision Graceful Degradation**:
         - If canvas/image decoding fails (e.g., `jsdom` or missing bytes), emit unannotated valid bytes if available or drop image attachment cleanly and run text-only batch.
         - If an LLM provider responds HTTP `400`/`422` rejecting image input, retry **once** as text-only batch without vision and surface a non-fatal warning toast.
6. **Response Parsing, Post-Processing & Safe Fallback**:
   - Check provider safety/refusal/empty/auth guards identically to `[COR-03]` (`SAFETY_BLOCKED`, `REFUSAL`, `PROVIDER_ERROR` for `401`/`403`, and `EMPTY_RESPONSE`). Never fall back on `SAFETY_BLOCKED`, `REFUSAL`, or HTTP `401`/`403`.
   - Strip optional ` ```json ... ``` ` fencing, parse JSON `{ translations: [...] }` (or top-level array `[{ id, translation }]`), and map by `id` (fallback matching by numeric `index` only when `id` omitted and length matches unambiguously).
   - Strip echoed `[Speaker: ...]` tags, run `restoreGlossaryTokens(text, pageTokenMap)`, and apply `applyGlossaryReplacements` when `postReplace` is enabled.
   - **Per-Bubble Fallback**: Any target bubble ID missing from the JSON response or returning empty text—or if batch JSON parsing failed—falls back per-missing-bubble to `executeTranslation(...)` with `contextLines` (respecting `AbortSignal`), recording any unrecovered bubble errors individually without losing succeeded bubbles.

---

### 5.3 Hybrid Translation Memory (`packages/koharu/lib/translation-memory.ts`)

1. **Persistence**:
   - Store **only human-verified (`approved: true`)** entries in IndexedDB database `koharu_translation_memory_v1`, object store `entries` (keyed by `id`, indexed by `seriesScope` = `${seriesKey}::${targetLanguage}`).
   - Maintain a synchronous in-memory `Map` hydrated asynchronously per `seriesScope`, with `localStorage` fallback when `typeof indexedDB === 'undefined'` (e.g., Vitest `jsdom`).
   - Bounded cap of `2000` entries per `seriesScope` (evicting least-recently-used / lowest-`useCount` entries).

2. **Normalization & Strict SFX Eligibility**:
   - `normalizeTmSource(text)`: `text.trim().replace(/[\s\u3000]+/g, ' ')`.
   - `classifyTmKind(source, balloonShape)`: returns `'sfx'` when ALL hold:
     - `normalizeTmSource(source).length <= 8`,
     - `balloonShape !== 'narration'`,
     - Contains no sentence-ending dialogue clause punctuation (`。`, `？`, `！」`, `. ` with multiple words) and matches predominantly Katakana/Hiragana/SFX glyphs or short sound-effect marks (`ッ`, `ー`, `！`, `？`, `!?`, uppercase ASCII sound effects).
     - Otherwise `'dialogue'`.
   - `isEligibleAutoReuseSfx(source, balloonShape, entry)`: strictly requires `entry.approved === true` AND `normalizeTmSource(source).length <= 8` AND (`entry.kind === 'sfx'` || `classifyTmKind(source, balloonShape) === 'sfx'`).

3. **Write & Approval Rules**:
   - All writes to TM carry `approved: true`:
     - Manual translation edit in `ProofreadTable`,
     - `Find & Replace` in `ProofreadTable`, or
     - Explicit click on **`Approve to TM`** per row in `ProofreadTable`.
   - Machine batch translations are **not** persisted automatically to TM until human-edited or approved (preventing unverified mistranslation feedback loops).

---

### 5.4 Shared Project Text Search & Replace (`packages/koharu/lib/text-search.ts`)

Extract from `GlossaryPanel.tsx`:
- `replaceTextOccurrences(text, query, replacement, caseSensitive)`
- `scanPagesTextMatches({ pages, findText, caseSensitive, loadPage })`: scans an ordered `PageSummary[]` using `preparedPageKey` cache first and `prepareCanvasPage` fallback.
- Refactor `GlossaryPanel.tsx` to import these helpers so project-wide and chapter-scoped Find & Replace share one implementation.

---

### 5.5 Chapter Proofreading & QA Table (`packages/koharu/components/editor/ProofreadTable.tsx`)

1. **Workspace Integration (`Editor.tsx`, `CanvasCommandBar.tsx`)**:
   - `CanvasCommandBar.tsx`: Add a `Canvas | Proofread` segmented toggle on the left side of the header (disabled only when `!page`), showing an active QA issue count badge derived from `selectActiveQaIssues(...)`.
   - `Editor.tsx`: Keep `CanvasWorkspace` mounted in DOM and toggle visibility via CSS (`className={workspaceMode === 'canvas' ? 'h-full' : 'hidden'}`) so `useCanvas` WebGPU surface never disposes/recreates; render `ProofreadTable` inside the center `ResizablePanel` (`id='canvas'`) when `workspaceMode === 'proofread'`.

2. **Active-Page Tracking, Serialized Commits & QA Lifecycle *(Architect's Calls)***:
   - **Serialized Commit Queue & Tauri `selectPage` Handling**:
     - Route **all** `ProofreadTable` mutations (`setTranslation`, `setBubbleSpeaker`, `setBalloonShape`, `setTypography`, and single-row `Re-translate`) through one serialized async commit queue.
     - In Tauri desktop runtime (`isTauriRuntime() && !localProjectBackend.isActive()`), whenever `row.pageId !== currentActivePageId`, call `await call(commands.selectPage, row.pageId)` before invoking any layer setter (and fetch fresh `commands.getProject()` revision immediately before `setBubbleSpeaker` / `setBalloonShape`).
     - Decouple `This Page` filter from background `selectPage` side effects by tracking `proofreadScopePageId` (initialized from the active page on entering `Proofread` or when switching pages in `PageRail`).
     - Capture `proofreadAnchorPageId` on `Canvas -> Proofread` switch and restore `selectPage(proofreadAnchorPageId)` once when toggling back via the top `Canvas` switch (zero WebGPU reload per cell blur; clicking `Jump to Canvas` skips restore and jumps straight to `row.pageId` + `selectLayers([row.layerId])`).
   - **Unified QA Precedence & Triggers**:
     - `selectActiveQaIssues(state, activeChapter)`: returns `manualQaIssues` when `qaLastUpdatedSource === 'manual' && manualQaIssues !== null`; otherwise returns `chapterQaIssues[activeChapter]` when `activeChapter` is non-empty, falling back to `manualQaIssues`. Both `GlossaryPanel.tsx` and `ProofreadTable.tsx` consume this helper.
     - Add a **`Verify QA`** toolbar button in `ProofreadTable` calling `commands.lintGlossary(activeChapter || null)` (storing into `setChapterQaIssues` when `activeChapter` is non-empty or `setManualQaIssues` when `null`, updating `qaLastUpdatedSource`).
     - Automatically refresh `lintGlossary(activeChapter || null)` once after `Re-translate Chapter` or chapter `Find & Replace` (debounced ~800ms after speaker edits; never blocking per-keystroke translation blur).

3. **Data Loading, Filters & Toolbar**:
   - Loads active chapter pages (grouped by active `PageSummary.chapter`, or ungrouped pages when `chapter === null`) from `preparedPageKey(pageSummary.id)` cache and lazily invokes `call(commands.prepareCanvasPage, pageSummary.id)` with cancellation on chapter/project change.
   - **Scope Filter**: `This Page` | `Full Chapter` (default `Full Chapter` when chapter has `> 1` pages).
   - **Status Filter**: `All` | `Untranslated` | `QA Issues` | `TM Auto-Reused`.
   - **Search & Scoped Find & Replace**: Uses `lib/text-search.ts` across active chapter pages, saving replacements into Hybrid TM (`approved: true`), marking replaced layers approved, and re-running Auto-Fit if `proofreadAutoFitOnEdit` is enabled.
   - **Batch Actions**:
     - `Re-translate Chapter`: split/dropdown action defaulting to **`Re-translate Unapproved`** (translates only empty or unapproved rows; uses Hybrid TM SFX auto-reuse), plus **`Force Re-translate All`** (overwrites all rows in chapter including manual edits and sets `bypassTmAutoReuse: true`).
     - `Auto-Fit Chapter`: calls `computeChapterAutoFitUpdates(..., { forceRoleFont: false })`.
     - `Verify QA` button + `Auto-Fit on edit` switch (`proofreadAutoFitOnEdit`, default `true`).

4. **Table Columns & Inline Interactions**:
   - Rows ordered by chapter page order, then `sortTextLayersInReadingOrder(page)`.
   - **Page / `#` & Jump**: Shows page label + `#index`; clicking jumps to Canvas (`selectPage(row.pageId)` if needed, `selectLayers([row.layerId])`, `setWorkspaceMode('canvas')`).
   - **Source & Status**: Shows `source` text, `GlossaryLintIssue` badges, `TM` badge if auto-reused, `Approved` checkmark indicator, and clickable **TM Hint chip** when an approved TM suggestion differs from current translation.
   - **Translation Cell**: Auto-resizing `<textarea>` committing on blur or `Ctrl+Enter`/`Cmd+Enter` (if changed) via the serialized commit queue:
     1. Commits `call(commands.setTranslation, row.layerId, nextText || null)`.
     2. Clears `tmReusedLayers[row.layerId]`; if `nextText.trim()` is non-empty, upserts `(source, nextText)` to Hybrid TM (`approved: true`) and marks `approvedTranslationLayers[row.layerId] = true`.
     3. If `proofreadAutoFitOnEdit` is `true` and `nextText.trim()` is non-empty, runs `computeChapterAutoFitUpdates` for that layer (`forceRoleFont: false`) and commits `call(commands.setTypography, [update])`.
     4. Updates `preparedPageKey(row.pageId)` cache cleanly.
   - **Speaker Cell**: Selector populated from `glossary.entries` (`kind === 'person'` + current custom speaker if any). Serialized commit reads fresh `commands.getProject()` revision -> `call(commands.setBubbleSpeaker, project.revision, row.layerId, speakerId)`.
   - **Balloon Shape Cell**: Selector (`normal_speech`, `shout`, `thought`, `whisper`, `narration`, `None`). Serialized commit reads fresh `commands.getProject()` revision -> `call(commands.setBalloonShape, project.revision, row.layerId, shape)`. When `proofreadAutoFitOnEdit` is `true`:
     - If `shape !== null`: recalculates typography via `computeChapterAutoFitUpdates(..., { forceRoleFont: true })` (switching `preferred_font` to `selectFontForBalloonShape(shape, typesetting)` when configured in `TypesettingConfig`, else keeping existing font, and fitting optimal size).
     - If `shape === null` (`None`): recalculates size via `computeChapterAutoFitUpdates(..., { forceRoleFont: false })` keeping existing `preferred_font`.
   - **Row Actions**:
     - `Approve to TM`: Saves current non-empty `(source, translation)` to Hybrid TM (`approved: true`) and marks `approvedTranslationLayers[row.layerId] = true`.
     - `Re-translate`: Calls `translatePageWithEngine` with `targetLayerIds: [row.layerId]` and `bypassTmAutoReuse: true` (preserving Vision & full page context), commits result, clears `tmReusedLayers[row.layerId]` and `approvedTranslationLayers[row.layerId]`.
     - `Auto-Fit`: Applies `computeChapterAutoFitUpdates` for that single row (`forceRoleFont: false`).

---

## 6. Left to the Builder

The implementation planner / engineer may freely choose:
- Exact visual styling, table virtualization thresholds (`@tanstack/react-virtual` is already in `package.json` if chapters exceed ~100 rows), and responsive column widths within Koharu's existing `@koharu/ui` design tokens and glass theme.
- Exact IndexedDB helper structure and key serialization inside `lib/translation-memory.ts`.
- Exact prompt phrasing and JSON schema instructions as long as the `{ translations: [{ id, translation }] }` contract, `tokenMap` preservation, and `[COR-03]` error classification hold.
- Locale translation keys across `packages/koharu/public/locales/*/translation.json` (with English defaults inline via `t(key, defaultValue)` matching `PageRail.tsx` / `StatusBar.tsx` conventions).

---

## 7. Verification Strategy

1. **Unit Tests (Vitest)**:
   - `tests/lib/translation-batch.test.ts`: Structured JSON parsing (with/without code fences), page-scoped `__GLOSS_n__` token preservation, partial missing-ID fallback to `executeTranslation`, `[COR-03]` `SAFETY_BLOCKED`/`REFUSAL`/`401` no-fallback enforcement, Vision `400`/`422` retry-without-image fallback, `targetLayerIds` + `bypassTmAutoReuse` semantics, and `PipelineOrchestrator` integration.
   - `tests/lib/translation-vision.test.ts`: Bounding-box annotation & `<= 1280px` scaling with canvas mocks + graceful fallback when canvas/image decoding is unavailable.
   - `tests/lib/translation-memory.test.ts`: IndexedDB/`localStorage` persistence, `normalizeTmSource`, strict `<= 8`-char SFX auto-reuse eligibility vs dialogue hint-only behavior, `approved: true`-only storage contract, and LRU eviction.
   - `tests/lib/text-search.test.ts`: Shared `replaceTextOccurrences` and chapter/project scan verification.
2. **Component & Integration Tests (Vitest + Testing Library)**:
   - `tests/components/proofread-table.test.tsx`: `Canvas ↔ Proofread` toggle preserving `CanvasWorkspace` mount, chapter loading, scope/status filtering (`QA Issues`, `Untranslated`, `TM Auto-Reused`), serialized inline Translation/Speaker/Balloon Shape commits with Tauri `selectPage` + fresh revision + deferred restore on exit, `forceRoleFont` on Balloon Shape change vs `None`, `Re-translate Unapproved` vs `Force Re-translate All`, `Approve to TM`, Find & Replace learning to TM, unified `Verify QA` precedence, and Jump-to-Canvas selection.
   - `tests/components/translation-settings.test.tsx`: `TranslationSettingsPopover` Vision and TM toggles + `SEC-04` invariant check (`apiKey` never persisted).
3. **Production Static Export E2E & Lint**:
   - `pnpm --filter @koharu/app lint` (`oxlint`), `pnpm --filter @koharu/app test`, `pnpm --filter @koharu/app build`, and extended Playwright check on `packages/koharu/out/` covering `Canvas ↔ Proofread` workflow.
