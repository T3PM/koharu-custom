# Page-Batch + Vision Translation & Chapter Proofreading Table Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended), superpowers:executing-plans, or /swarm workers with strictly disjoint file ownership. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a unified Page-Batch + Vision LLM translation engine backed by human-verified Hybrid Translation Memory (`approved: true`) and a full-width Chapter Proofreading & QA Table integrated into Koharu's editor.

**Architecture:** Extract pure/modular frontend libraries (`translation-memory.ts`, `translation-vision.ts`, `text-search.ts`, `translation-batch.ts`, `proofread-commits.ts`) shared by `PipelineOrchestrator`, `PageRail.tsx`, `GlossaryPanel.tsx`, and `ProofreadTable.tsx`. Toggle `Editor.tsx` between `CanvasWorkspace` (hidden via CSS to keep WebGPU alive) and `ProofreadTable` from `CanvasCommandBar.tsx`.

**Tech Stack:** TypeScript 7, React 19, Next.js 16 (`output: 'export'`), Zustand 5, TanStack Query 5, IndexedDB (`localStorage` fallback in jsdom), Vitest 5, Testing Library, `oxlint`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-25-page-batch-vision-proofreading-design.md`

## Global Constraints

- Phase A only (`packages/koharu`): `crates/` and `Cargo.toml` are absent; zero Rust edits.
- Dual-licensed `MIT OR Apache-2.0`; no new runtime dependencies in `packages/koharu/package.json`.
- `[SEC-04]` / `[SEC-05]`: API keys stay strictly in `sessionApiKey` memory (never persisted to `localStorage` or IndexedDB); `validateCustomEndpoint` HTTPS enforcement remains intact.
- `[COR-03]`: Never fall back or swallow `SAFETY_BLOCKED`, `REFUSAL`, HTTP `401`/`403`, or `EMPTY_RESPONSE` without surfacing `TranslationError` (fallback applies only to malformed JSON / partial bubble coverage / Vision HTTP `400`/`422` image rejection).
- WebGPU `<canvas>` in `CanvasWorkspace.tsx` must stay mounted (hidden with CSS `hidden`) when `workspaceMode === 'proofread'` so `useCanvas` never disposes/recreates WebGPU.
- Hybrid TM stores only `approved: true` entries; SFX auto-reuse requires `approved === true` AND `normalizeTmSource(source).length <= 8` AND `classifyTmKind(source, balloonShape) === 'sfx'`.
- All `ProofreadTable` commits (`setTranslation`, `setBubbleSpeaker`, `setBalloonShape`, `setTypography`, row `Re-translate`) run through a serialized commit queue, reading fresh `commands.getProject()` revision before `setBubbleSpeaker` / `setBalloonShape`, and calling `commands.selectPage(row.pageId)` in Tauri mode (`isTauriRuntime() && !localProjectBackend.isActive()`) when editing an off-page row.
- Verification commands in PowerShell:
  - Lint: `npm --prefix packages/koharu run lint`
  - Tests: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run <path>; Pop-Location`
  - Full suite: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`

## Review Focus

1. **Multi-page Tauri commit race & WebGPU preservation**: Rapidly editing Translation, Speaker, and Balloon Shape across different pages in `Full Chapter` scope must serialize `selectPage` + `getProject` + setter calls without revision mismatch, must keep `This Page` scope anchored, must keep `CanvasWorkspace` mounted (`hidden`, not unmounted), and must restore `proofreadAnchorPageId` on `Canvas` toggle exit (while skipping restore on `Jump to Canvas`). (Pinned in Task 5 tests.)
2. **Page-scoped glossary token collision**: Two bubbles on the same page sharing or mixing glossary terms must map to one page-scoped `tokenMap` (`__GLOSS_0__`, `__GLOSS_1__`, ...) so restoring tokens after batch JSON parse never swaps terms between bubbles. (Pinned in Task 4 tests.)
3. **Partial batch JSON + `[COR-03]` boundary**: When an LLM returns partial bubble IDs or malformed JSON, missing bubbles fall back to `executeTranslation` while keeping succeeded bubbles; when an LLM returns `SAFETY_BLOCKED`, `REFUSAL`, or HTTP `401`/`403`, `translatePageWithEngine` throws `TranslationError` without falling back. (Pinned in Task 4 tests.)
4. **Vision HTTP `400`/`422` & non-canvas fallback**: When Vision image encoding fails in `jsdom`/headless env, `prepareVisionAnnotatedPageImage` degrades cleanly without throwing; when an endpoint rejects Vision payloads with HTTP `400`/`422`, `translatePageWithEngine` retries once without image and emits a non-fatal warning. (Pinned in Tasks 2 & 4 tests.)
5. **Hybrid TM strict `<= 8`-char SFX vs dialogue & Balloon Shape role font**: Short dialogue phrases like `"わかりました"` (`6` chars? dialogue punctuation/words) or `> 8` chars must remain hint-only and never blind-replace; changing `Balloon Shape` to `'shout'` with `Auto-Fit on edit` ON must switch `preferred_font` to `typesetting.shout_font`, whereas `'None'` (`null`) must preserve the existing font. (Pinned in Tasks 1, 4 & 5 tests.)

---

## File Structure

- **Create `packages/koharu/lib/translation-memory.ts`**: IndexedDB (`localStorage` fallback) store for `approved: true` TM entries, SFX classification (`<= 8` chars), hint retrieval, and LRU eviction.
- **Create `packages/koharu/lib/translation-vision.ts`**: Page image fetcher (`localProjectBackend` or `commands.getThumbnail`), `<= 1280px` downscaler, and numbered bounding-box `[1]..[N]` canvas annotator with graceful fallback.
- **Create `packages/koharu/lib/text-search.ts`**: Shared `replaceTextOccurrences` and `scanPagesTextMatches` extracted from `GlossaryPanel.tsx`.
- **Modify `packages/koharu/lib/translation.ts`**: Add `visionEnabled`, `tmEnabled`, `tmSfxAutoReuse` to `TranslationSettings` (preserving `[SEC-04]`), export prompt helpers needed by `translation-batch.ts`.
- **Create `packages/koharu/lib/translation-batch.ts`**: `translatePageWithEngine` (Hybrid TM SFX auto-reuse + hints, page-scoped `tokenMap`, structured JSON LLM calls for `openai`/`openrouter`/`gemini`/`claude` with Vision + `400`/`422` text retry, `[COR-03]` guards, per-bubble fallback).
- **Modify `packages/koharu/lib/store.ts`**: Add `workspaceMode`, `proofreadAutoFitOnEdit`, `tmReusedLayers`, `approvedTranslationLayers` (persisted per project), `qaLastUpdatedSource`, and `selectActiveQaIssues`.
- **Modify `packages/koharu/lib/pipeline/orchestrator.ts`**: Add `forceRoleFont` option to `computeChapterAutoFitUpdates` and route chapter translation through `translatePageWithEngine`.
- **Create `packages/koharu/lib/proofread-commits.ts`**: Serialized cross-page commit queue for `ProofreadTable` (`setTranslation`, `setBubbleSpeaker`, `setBalloonShape`, `setTypography`, `Approve to TM`, `Re-translate`), fresh revision reads, Tauri `selectPage` coordination.
- **Create `packages/koharu/components/editor/ProofreadTable.tsx`**: Chapter Proofreading & QA Table UI (filters, inline editing, TM hint chips, QA badges, `Verify QA`, `Re-translate Unapproved` / `Force Re-translate All`, scoped Find & Replace, `Jump to Canvas`).
- **Modify `packages/koharu/components/editor/Editor.tsx` & `CanvasCommandBar.tsx`**: `Canvas | Proofread` toggle + QA count badge + CSS-hidden `CanvasWorkspace`.
- **Modify `packages/koharu/components/editor/TranslationSettingsPopover.tsx`**: Vision, TM, and SFX auto-reuse toggles.
- **Modify `packages/koharu/components/editor/PageRail.tsx` & `GlossaryPanel.tsx`**: Route `PageRail.handleTranslateChapter` through `translatePageWithEngine` + `qaLastUpdatedSource`; route `GlossaryPanel` search/replace through `lib/text-search.ts` and QA precedence through `selectActiveQaIssues`.
- **Modify `packages/koharu/tests/setup.ts` & `packages/koharu/public/locales/en-US/translation.json`**: Reset new store/TM state in tests; add UI strings.

---

### Task 1: Hybrid Translation Memory (`translation-memory.ts`)

**Files:**
- Create: `packages/koharu/lib/translation-memory.ts`
- Test: `packages/koharu/tests/lib/translation-memory.test.ts`

**Interfaces:**
- Consumes: `BalloonShape` (`@koharu/bridge/protocol`), `findSeriesMemoryPackForProject` (`@/lib/series-memory`)
- Produces:
  - `TranslationMemoryEntry` (`id`, `seriesScope`, `source`, `normalizedSource`, `translation`, `kind: 'sfx' | 'dialogue'`, `approved: true`, `useCount`, `updatedAt`)
  - `normalizeTmSource(text: string): string`
  - `classifyTmKind(source: string, balloonShape: BalloonShape | null): 'sfx' | 'dialogue'`
  - `isEligibleAutoReuseSfx(source: string, balloonShape: BalloonShape | null, entry: TranslationMemoryEntry): boolean`
  - `resolveSeriesScopeKey(projectName: string | undefined, targetLanguage: string): string`
  - `hydrateTranslationMemory(seriesScope: string): Promise<void>`
  - `recordApprovedTranslation(input: { seriesScope: string; source: string; translation: string; balloonShape?: BalloonShape | null }): Promise<TranslationMemoryEntry | null>`
  - `lookupTranslationMemory(seriesScope: string, source: string): TranslationMemoryEntry | null`
  - `findTranslationMemoryHints(seriesScope: string, sources: readonly string[], limit?: number): TranslationMemoryEntry[]`
  - `clearTranslationMemoryCacheForTest(): void`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/translation-memory.test.ts`**
  Cover `normalizeTmSource`, strict `<= 8`-char SFX classification (`"ドンッ"` -> `'sfx'`, `"どうしたの？"` -> `'dialogue'`, `"123456789"` `> 8` chars -> `'dialogue'`, `balloonShape === 'narration'` -> `'dialogue'`), `approved: true`-only enforcement, `isEligibleAutoReuseSfx` rejecting `> 8` chars or dialogue, hint lookup (max 8), and 2000-entry LRU eviction.
- [ ] **Step 2: Run test to verify it fails**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-memory.test.ts; Pop-Location`
  Expected: FAIL (`Cannot find module '@/lib/translation-memory'`)
- [ ] **Step 3: Implement `packages/koharu/lib/translation-memory.ts`**
  IndexedDB (`koharu_translation_memory_v1`, store `entries`, index `seriesScope`) with synchronous in-memory `Map<string, Map<string, TranslationMemoryEntry>>`, `localStorage` fallback when `indexedDB` is unavailable, and `2000`-entry LRU eviction per `seriesScope`.
- [ ] **Step 4: Run test to verify it passes**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-memory.test.ts; Pop-Location`
  Expected: PASS

---

### Task 2: Vision Annotated Page Image Prep (`translation-vision.ts`)

**Files:**
- Create: `packages/koharu/lib/translation-vision.ts`
- Test: `packages/koharu/tests/lib/translation-vision.test.ts`

**Interfaces:**
- Consumes: `commands`, `EntityId`, `Frame`, `PageSize` (`@koharu/bridge/protocol`), `call` (`@/lib/backend`), `detectImageMimeType` (`@/lib/sources`), `localProjectBackend` (`@/lib/sources/local-project`)
- Produces:
  - `VisionBubbleBox` (`{ index: number; id: EntityId; frame: Frame }`)
  - `VisionImagePayload` (`{ mimeType: 'image/webp' | 'image/png' | 'image/jpeg'; base64: string; width: number; height: number; annotated: boolean }`)
  - `fetchPageImageBytes(pageId: EntityId): Promise<{ bytes: Uint8Array; mimeType: 'image/webp' | 'image/png' | 'image/jpeg' } | null>`
  - `prepareVisionAnnotatedPageImage(input: { pageId: EntityId; pageSize: PageSize; bubbles: readonly VisionBubbleBox[]; maxEdge?: number }): Promise<VisionImagePayload | null>`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/translation-vision.test.ts`**
  Cover `fetchPageImageBytes` (preferring `localProjectBackend.getPageImageBytes` when active, else `commands.getThumbnail`), `<= 1280px` scaling + numbered `[1]`/`[2]` canvas draw calls with mocked `OffscreenCanvas`/`createImageBitmap`, fallback to clean unannotated image (`annotated: false`) when canvas is unavailable (`jsdom`), and returning `null` on empty/corrupt bytes.
- [ ] **Step 2: Run test to verify it fails**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-vision.test.ts; Pop-Location`
  Expected: FAIL (`Cannot find module '@/lib/translation-vision'`)
- [ ] **Step 3: Implement `packages/koharu/lib/translation-vision.ts`**
  Pure byte encoding helper (`uint8ArrayToBase64`), proportional downscale (`maxEdge = 1280`), high-contrast box + pill badge rendering `[index]`, and clean graceful fallback chain.
- [ ] **Step 4: Run test to verify it passes**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-vision.test.ts; Pop-Location`
  Expected: PASS

---

### Task 3: Shared Text Search & Replace (`text-search.ts`)

**Files:**
- Create: `packages/koharu/lib/text-search.ts`
- Test: `packages/koharu/tests/lib/text-search.test.ts`

**Interfaces:**
- Consumes: `EntityId`, `Page`, `PageSummary` (`@koharu/bridge/protocol`), `isTextLayer` (`@/lib/document`)
- Produces:
  - `ProjectTextMatch` (`{ pageId: EntityId; pageLabel: string; layerId: EntityId; sourceText: string; translationText: string }`)
  - `replaceTextOccurrences(input: string, needle: string, replacement: string, caseSensitive: boolean): string`
  - `scanPagesTextMatches(input: { pages: readonly PageSummary[]; findText: string; caseSensitive: boolean; loadPage: (pageId: EntityId) => Promise<Page | null> }): Promise<ProjectTextMatch[]>`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/text-search.test.ts`**
  Cover literal `$1`/`$&` replacement safety in `replaceTextOccurrences`, case-sensitive vs insensitive matching, and `scanPagesTextMatches` scanning across multiple pages while skipping non-text layers or null pages.
- [ ] **Step 2: Run test to verify it fails**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\text-search.test.ts; Pop-Location`
  Expected: FAIL (`Cannot find module '@/lib/text-search'`)
- [ ] **Step 3: Implement `packages/koharu/lib/text-search.ts`**
- [ ] **Step 4: Run test to verify it passes**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\text-search.test.ts; Pop-Location`
  Expected: PASS

---

### Task 4: Batch + Vision Engine, Settings, Store & Orchestrator

**Files:**
- Modify: `packages/koharu/lib/translation.ts`
- Create: `packages/koharu/lib/translation-batch.ts`
- Modify: `packages/koharu/lib/store.ts`
- Modify: `packages/koharu/lib/pipeline/orchestrator.ts`
- Modify: `packages/koharu/tests/setup.ts`
- Test: `packages/koharu/tests/lib/translation-batch.test.ts`
- Modify: `packages/koharu/tests/lib/store.test.ts`

**Interfaces:**
- Consumes: Tasks 1 & 2 (`translation-memory.ts`, `translation-vision.ts`), `translation.ts`, `glossary.ts`, `series-memory.ts`
- Produces:
  - `TranslationSettings` additions: `visionEnabled?: boolean`, `tmEnabled?: boolean`, `tmSfxAutoReuse?: boolean`
  - `useKoharuStore` additions: `workspaceMode: 'canvas' | 'proofread'`, `proofreadAutoFitOnEdit: boolean`, `tmReusedLayers: Record<EntityId, true>`, `approvedTranslationLayers: Record<EntityId, true>`, `qaLastUpdatedSource: 'none' | 'chapter' | 'manual'`, `selectActiveQaIssues(state, activeChapter)`
  - `translatePageWithEngine(options: PageTranslationOptions): Promise<PageTranslationResult>` (`translations: Record<EntityId, string>`, `tmReusedLayerIds: EntityId[]`, `failedLayers: Array<{ layerId: EntityId; error: string }>`, `visionUsed: boolean`, `visionFallbackWarning?: string`)
  - `computeChapterAutoFitUpdates(pages, frames, typesetting, options?: { forceRoleFont?: boolean }): TypographyUpdate[]`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/translation-batch.test.ts` and `tests/lib/store.test.ts`**
  Test:
  1. Single structured JSON batch call translating multiple bubbles in 1 request with page-scoped `__GLOSS_n__` tokens (no collision across bubbles).
  2. Partial/missing ID fallback to `executeTranslation`, preserving already-parsed bubbles.
  3. `[COR-03]` invariant: `SAFETY_BLOCKED` / `REFUSAL` / HTTP `401` throws `TranslationError` with ZERO fallback.
  4. Vision attachment formatted for OpenAI/Gemini/Claude + HTTP `400`/`422` retry once without image + warning.
  5. Hybrid TM SFX auto-reuse (`<= 8` chars, `approved: true`) skips LLM call unless `bypassTmAutoReuse: true`, while dialogue `approved: true` injects prompt hints without blind-replacing.
  6. `store.ts`: `workspaceMode`, `proofreadAutoFitOnEdit`, `approvedTranslationLayers` persistence, `selectActiveQaIssues` precedence.
  7. `computeChapterAutoFitUpdates(..., { forceRoleFont: true })` switches `preferred_font` to role font vs preserving when `false`.
- [ ] **Step 2: Run tests to verify they fail**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-batch.test.ts tests\lib\store.test.ts; Pop-Location`
  Expected: FAIL
- [ ] **Step 3: Implement updates in `translation.ts`, `translation-batch.ts`, `store.ts`, `orchestrator.ts`, and `tests/setup.ts`**
- [ ] **Step 4: Run tests to verify they pass**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\translation-batch.test.ts tests\lib\store.test.ts tests\lib\pipeline-orchestrator.test.ts tests\lib\translation.test.ts; Pop-Location`
  Expected: PASS

---

### Task 5: Proofreading Commit Queue, `ProofreadTable.tsx`, `Editor.tsx` & `CanvasCommandBar.tsx`

**Files:**
- Create: `packages/koharu/lib/proofread-commits.ts`
- Create: `packages/koharu/components/editor/ProofreadTable.tsx`
- Modify: `packages/koharu/components/editor/Editor.tsx`
- Modify: `packages/koharu/components/editor/CanvasCommandBar.tsx`
- Test: `packages/koharu/tests/components/proofread-table.test.tsx`

**Interfaces:**
- Consumes: `translatePageWithEngine` (`@/lib/translation-batch`), `computeChapterAutoFitUpdates` (`@/lib/pipeline/orchestrator`), `recordApprovedTranslation` / `lookupTranslationMemory` (`@/lib/translation-memory`), `replaceTextOccurrences` / `scanPagesTextMatches` (`@/lib/text-search`), `useKoharuStore` / `selectActiveQaIssues` (`@/lib/store`)
- Produces:
  - `ProofreadCommitQueue` (`enqueue`, serialized Tauri `selectPage` + fresh `getProject` revision + `preparedPageKey` cache updates)
  - `ProofreadTable` component + `Canvas | Proofread` mode switcher in `CanvasCommandBar` + CSS-hidden `CanvasWorkspace` in `Editor`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/components/proofread-table.test.tsx`**
  Test:
  1. Switching `Canvas ↔ Proofread` in `CanvasCommandBar` keeps `CanvasWorkspace` mounted in DOM (CSS `hidden`) and restores `proofreadAnchorPageId` on return to `Canvas` (while `Jump to Canvas` jumps straight to `row.pageId` + `selectLayers([row.layerId])`).
  2. Scope (`This Page` / `Full Chapter`) and Status (`All` / `Untranslated` / `QA Issues` / `TM Auto-Reused`) filtering.
  3. Inline Translation commit -> serialized Tauri `selectPage` for off-page rows -> TM `approved: true` upsert -> `approvedTranslationLayers` update -> `Auto-Fit on edit` typography commit.
  4. Inline Speaker & Balloon Shape commits -> fresh revision fetch -> `forceRoleFont: true` for non-null shapes vs `false` for `None`.
  5. `Approve to TM` button, single-row `Re-translate` (`targetLayerIds: [row.layerId]`, `bypassTmAutoReuse: true`), `Re-translate Unapproved` vs `Force Re-translate All`, scoped Find & Replace learning to TM, and `Verify QA` button updating `qaLastUpdatedSource`.
- [ ] **Step 2: Run test to verify it fails**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\proofread-table.test.tsx; Pop-Location`
  Expected: FAIL
- [ ] **Step 3: Implement `proofread-commits.ts`, `ProofreadTable.tsx`, `Editor.tsx`, and `CanvasCommandBar.tsx`**
- [ ] **Step 4: Run test to verify it passes**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\proofread-table.test.tsx tests\components\editor-components.test.tsx; Pop-Location`
  Expected: PASS

---

### Task 6: Consumer Wiring (`TranslationSettingsPopover`, `PageRail`, `GlossaryPanel`, Locales)

**Files:**
- Modify: `packages/koharu/components/editor/TranslationSettingsPopover.tsx`
- Modify: `packages/koharu/components/editor/PageRail.tsx`
- Modify: `packages/koharu/components/editor/GlossaryPanel.tsx`
- Modify: `packages/koharu/public/locales/en-US/translation.json`
- Test: `packages/koharu/tests/components/translation-settings.test.tsx`

**Interfaces:**
- Consumes: `translatePageWithEngine`, `lib/text-search.ts`, `selectActiveQaIssues` (`@/lib/store`)
- Produces: Unified `PageRail` chapter translation using `translatePageWithEngine`, `GlossaryPanel` sharing `lib/text-search.ts` and `selectActiveQaIssues`, and `TranslationSettingsPopover` Vision/TM/SFX controls preserving `[SEC-04]`.

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/components/translation-settings.test.tsx`**
  Test `TranslationSettingsPopover` toggling `visionEnabled`, `tmEnabled`, and `tmSfxAutoReuse` for LLM providers while keeping `apiKey` out of `localStorage` (`[SEC-04]`).
- [ ] **Step 2: Run test to verify it fails**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\translation-settings.test.tsx; Pop-Location`
  Expected: FAIL
- [ ] **Step 3: Update `TranslationSettingsPopover.tsx`, `PageRail.tsx`, `GlossaryPanel.tsx`, and `en-US/translation.json`**
- [ ] **Step 4: Run tests to verify all consumer & regression tests pass**
  Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\translation-settings.test.tsx tests\components\glossary.test.tsx tests\components\editor-components.test.tsx; Pop-Location`
  Expected: PASS

---

### Task 7: Full Verification, Production Build & Playwright E2E Audit

**Files:**
- Modify (if E2E extended): `packages/koharu/tests/e2e-prod/add-source.prod.mjs` (or create `packages/koharu/tests/e2e-prod/proofread-batch.prod.mjs`)

- [ ] **Step 1: Run `oxlint`, full Vitest suite, and `next build` static export**
  Run:
  - `npm --prefix packages/koharu run lint`
  - `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`
  - `Push-Location packages\koharu; node ..\..\node_modules\next\dist\bin\next build; Pop-Location`
- [ ] **Step 2: Run Playwright verification against `packages/koharu/out/`**
  Verify real rendered static export UI: `Canvas ↔ Proofread` toggle, inline translation/speaker/shape edit, `Re-translate` batch JSON + Vision mock server, `Verify QA`, `Jump to Canvas`, and capture screenshot evidence.
