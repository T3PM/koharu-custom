# Koharu Next-Gen Feature Roadmap & Architecture Plan (`R3`)

> **Design & Implementation Plan Only (Not Implemented)**  
> This document is a scoped engineering proposal for next-generation Koharu capabilities beyond the self-contained "Add Source" & Chapter Import feature (`R2`). **Zero features proposed below are implemented in Milestone M1.**

---

## 1. Architecture Context & Feasibility Split

Koharu (`c:\Users\sakae\koharu`, `MIT OR Apache-2.0`) already provides substantial semantic, pipeline, glossary/persona, WebGPU canvas, and chapter-level IPC primitives (`packages/bridge/src/protocol.ts`, `packages/koharu/lib/`, `packages/koharu/components/editor/`). However, `crates/` and `Cargo.toml` are **absent** from the current workspace, and `target/release/koharu.exe` (Tauri v3 / CEF 152) is a prebuilt desktop binary whose compiled plugin surface includes `plugin:webview` and `plugin:window` (plus internal `reqwest`, `html5ever`, `selectors`, `image`, `zip`, `keyring`, `koharu-pipeline`, `koharu-translator`, `koharu-psd`, `koharu-renderer`, while `koharu_secrets` appears in `target/release/koharu.pdb` / `.fingerprint/koharu-secrets-*` and is documented in `packages/docs/en/development/architecture.mdx:59`), while lacking `plugin:fs`, `plugin:http`, `plugin:shell`, and `plugin:dialog`.

Accordingly, every proposal in this plan explicitly separates work into two feasibility phases:

1. **Phase A — Local Frontend-Only (`packages/koharu`, `packages/ui`, `packages/bridge`)**
   - Deliverable purely in TypeScript/React/Web Workers/`OffscreenCanvas`, IndexedDB/Zustand state, and existing `commands.*` Specta IPC (`packages/bridge/src/protocol.ts`).
2. **Phase B — Upstream Rust (`crates/*`)**
   - Requires upstream Rust changes in `koharu-app`, `koharu-pipeline`, `koharu-scene`, `koharu-storage`, `koharu-rasterizer`, `koharu-translator`, `koharu-psd`, or a new `koharu-sources` crate, followed by `cargo run -p koharu-app --bin generate` (`packages/docs/en/development/setup.mdx:56`) to regenerate `packages/bridge/src/protocol.ts`.

### Key Verified Workspace Invariants Governing R3
- **Single Active Processing Job Lock**: `packages/docs/en/guides/processing.mdx:43` enforces *"Only one processing job runs at a time, and pages cannot be imported while one is running."*
- **PSD Dimension Cap**: `packages/docs/en/guides/export.mdx:19` enforces *"Pages larger than 30000 pixels on a side cannot be exported as PSD."*
- **WebGPU Tile Cache Budget**: `packages/docs/en/development/rendering.mdx:57` specifies *"Raster resources use 1024-pixel logical tiles with one-pixel interior sampling gutters."*
- **Revision-Ordered Mutations**: `packages/docs/en/development/scene.mdx:29-31` rejects stale patches when `expectedRevision` mismatches.

---

## 2. Prioritized Roadmap Matrix

| Priority | Proposal | Primary User & Engineering Value | Phase A (Local FE) | Phase B (Upstream Rust) |
|---|---|---|---|---|
| **P0** | **1. Automated End-to-End Pipeline** (`Fetch -> Detect -> OCR -> Translate -> Inpaint -> Typeset -> Export`) | Converts chapter import into zero-touch batch translation, auto-fit, QA, and export | `PipelineOrchestrator` (natively imported `.khrproj` chapters / frontend mode), job queue store, `Auto-Fit All`, `providers.tsx` debounce | `import_chapter_bytes` (zero-touch source-downloaded -> `commands.process`), `commands.queueJobs`, native `typesetting` stage in `koharu-pipeline`, `commands.exportChapters` (`Full + Export CBZ`) |
| **P0** | **3. Cross-Chapter Series Memory & Speaker/Glossary Continuity** | Eliminates pronoun, name, honorific, and speaker drift across chapters & volumes | Multi-page `context_window_pages`, `ChapterMemoryDigest`, `PageRail.tsx:432` fix, `COR-01`/`COR-03` fixes, Series Memory Pack, auto post-chapter `lintGlossary` + filters | Mirror `ChapterMemoryDigest` + `context_window_pages` in `koharu-translator`, `~/.koharu/series/` storage |
| **P0 / P1** | **7. Security, Licensing, Architecture & DX Hardening** | Remediates `SEC-04`/`05`/`07`, `LEGAL-01`, `PERF-01`/`03`/`04`, `ARCH-01`/`02`; adds signed connectors & Playwright E2E | Password/memory session secrets (`SEC-04`/`07`), HTTPS guard (`SEC-05`), remove `scripts/kinde.ts` (`LEGAL-01`), `ConnectorManifest` schema, editor decomposition, Playwright E2E | Unified Rust `koharu-translator` gateway, `~/.koharu/connectors/` pack loader, `tauri build` packaging |
| **P1** | **4. Native Rust `koharu-sources` HTTP/Cookie Proxy & Hidden `WebviewWindow` Challenge Runner** | Unlocks 1,200+ HaruNeko-style connectors & Cloudflare Turnstile with zero external servers | Pluggable `SourceTransport` interface in `packages/koharu/lib/sources/` | `crates/koharu-sources` (`reqwest` + `CookieJar` + SSRF filter), `WebviewWindow` solver, `import_chapter_bytes` |
| **P1** | **5. Webtoon Vertical-Strip Slicer & Tile-Descrambler Pre-Processor** | Prevents >30k PSD failures, boosts OCR/RF-DETR accuracy on tall strips & scrambled canvas tiles (strictly non-DRM) | Web Worker + `OffscreenCanvas` `TileDescrambleRecipe` & gutter-aware `SmartVerticalSlicer`, auto `seamless` preview | Native `image`-crate streaming slicer/descrambler bypassing browser canvas size caps |
| **P1** | **6. Reading-Direction (`RTL/LTR/vertical-scroll`) & Double-Page Spread Detection + Batch Per-Chapter CBZ/PSD Export** | Fixes RTL ordering on translated horizontal text, supports 2-page spreads, enables bulk export with `ComicInfo.xml` | `ReadingDirection` setting, panel-aware `sortTextLayersInReadingOrder`, spread badges, `spread-rtl`/`spread-ltr` preview, `BatchExportDialog` | `reading_direction` in `koharu-scene`, `commands.exportChapters` (single picker + `ComicInfo.xml`) |
| **P2** | **2. Series Watchlist & Incremental Chapter Sync** | Auto-tracks followed series and imports only newly released chapters without duplication | `WatchlistStore` (IndexedDB), delta diff vs `PageSummary.chapter`, `StartView`/`PageRail` update UI | Portable `source_binding.json` inside `.khrproj` (`koharu-storage`) + silent `import_chapter_bytes` for active/inactive projects |

---

## 3. Detailed Proposals

---

### Proposal 1 (P0): Automated End-to-End `Fetch -> Detect -> OCR -> Translate -> Inpaint -> Typeset -> Export` Pipeline

#### Motivation & User Value
After chapters land in a `.khrproj` (in Phase A via native disk import `commands.import` / `commands.importFolderAsProject` or frontend/mock project mode; and for source-downloaded chapters inside `koharu.exe` once Phase B `import_chapter_bytes` is added, since `koharu.exe` currently exposes no WebView `Uint8Array -> .khrproj` IPC command), users currently must manually:
1. Trigger `commands.process` from `ChapterProcessPopover` (`packages/koharu/components/editor/PageRail.tsx:1545-1652`) or `CanvasCommandBar` (`packages/koharu/components/editor/CanvasCommandBar.tsx:9-40`).
2. Manually run `handleTranslateChapter()` (`PageRail.tsx:420-500`) if using JS LLM providers (`packages/koharu/lib/translation.ts:50`).
3. Manually click `Smart Auto-Fit Font Size` (`Inspector.tsx:167-186`) per layer.
4. Manually trigger `commands.exportChapter` (`PageRail.tsx:413-418`).

A single **"Auto-Translate Chapters"** queue turns Koharu into an end-to-end batch workbench where natively imported `.khrproj` chapters (or frontend/mock chapters in Phase A, and zero-touch source-downloaded chapters inside `koharu.exe` in Phase B) progress automatically from raw pages to cleaned, translated, auto-typeset, and glossary-linted outputs (with unattended batch CBZ export in Phase B).

#### High-Level Integration Fit
- **Queue & Orchestrator (`packages/koharu/lib/pipeline/orchestrator.ts`, `lib/store.ts`)**:
  - Extend `ChapterImportAdapter` (`lib/sources/importer.ts`) and native import triggers to emit `{ chapterName, pageIds[] }` batches into a Zustand-backed `AutomationQueueItem[]` queue in `lib/store.ts`. In Phase A without `crates/`, `commands.process` / `guessPageSpeakers` / `setTypography` / `lintGlossary` automation inside `koharu.exe` is scoped strictly to **natively imported `.khrproj` chapters** (via `commands.import` / `commands.importFolderAsProject`) or frontend/mock mode; zero-touch `source-downloaded -> Rust commands.process` inside `koharu.exe` is gated on Phase B `import_chapter_bytes`.
- **Stage Execution Graph**:
  1. **Native Detection, OCR & Inpainting**: Dispatch `commands.process({ scope: 'pages', value: pageIds }, { operation: 'stages', stages: ['detection', 'ocr', 'inpainting'] })` (`packages/bridge/src/protocol.ts:60, 528, 643, 653`), or `{ operation: 'full' }` when using a Rust-native `Provider`. Await `Job.state === 'finished'` on the anonymous `channel<Job>((job) => ...)` subscription passed to `commands.subscribe` (`packages/koharu/app/providers.tsx:53-60`; `onJob` parameter at `protocol.ts:15`).
  2. **Speaker & Shape Attribution**: If `TranslationConfig.auto_guess_speakers` (`protocol.ts:693`) is enabled, call `commands.guessPageSpeakers(project.revision, pageId)` (`protocol.ts:90`) per page.
  3. **Translation Dispatch**:
     - `'local'` / Rust provider: `commands.process({ scope: 'entities', value: translatableIds }, { operation: 'only', stage: 'translation' })`.
     - External JS providers (`lib/translation.ts:295-546`): Execute context-aware translation with bounded concurrency and commit via `commands.setTranslation(layerId, text)`.
  4. **Auto-Typeset & Overflow Fit Pass**: Map `layer.balloon_shape` (`protocol.ts:465`) to `TypesettingConfig` font slots (`dialogue_font`, `shout_font`, `thought_font`, `whisper_font`, `narration_font`, `sfx_font` at `protocol.ts:717-727`), compute `estimateOptimalFontSize()` (`packages/koharu/lib/text-metrics.ts:58-90`) against `getTargetBubbleBox()` (`:21-51`), and batch-commit via `commands.setTypography(updates)` (`protocol.ts:53`).
  5. **QA & Optional Export**: Run `commands.lintGlossary(chapterName)` (`protocol.ts:115`) and attach issue counts to the queue item in `ActivityCenter.tsx`. Because `commands.export` / `commands.exportChapter(chapterName, format)` (`protocol.ts:93`) may trigger native OS folder pickers per chapter in `koharu.exe` (see Proposal 6), Phase A keeps export manual/interactive, while unattended zero-touch `Full + Export CBZ` (`commands.exportChapters`) is deferred to Phase B.
- **UI Entry Points**:
  - `AddSourceDialog` / `PageRail`: Toggle *"Auto-process after import"* with Phase A presets (`OCR + Inpaint Only`, `Full Translate + Auto-Fit`) for natively imported `.khrproj` chapters / frontend mode, plus Phase B preset (`Full + Export CBZ`) gated on `import_chapter_bytes` + `commands.exportChapters`.
  - `ActivityCenter.tsx`: Batch queue drawer with per-chapter stage progress and `Pause / Skip / Retry / Cancel` (`commands.stopJob` at `protocol.ts:61`).

#### Risks & Constraints
- **Single Active Job Lock (`processing.mdx:43`)**: Only one Rust `commands.process` job can run at a time, and imports cannot run concurrently with a processing job. Phase A's orchestrator must serialize `commands.process` chapter-by-chapter and pause new imports while a Rust job is active.
- **Revision Staleness (`scene.mdx:29-31`)**: Fetch fresh `ProjectInfo` (`commands.getProject`) before each `expectedRevision`-checked commit (`guessPageSpeakers` at `protocol.ts:90`; note `commands.setTypography(updates)` at `protocol.ts:53` takes no `expectedRevision`).
- **Query Invalidation Storm (`PERF-03`)**: `app/providers.tsx:57-59` currently invalidates `projectKey`, `pagesKey`, and `pageKey` on every `job.completed` increment. Multi-chapter automation requires debouncing/scoping invalidations (see Proposal 7C).
- **Dual Translation Split (`ARCH-02`)**: JS-side `executeTranslation` vs Rust `koharu-translator` divergence persists until Phase B unifies provider execution in Rust.

#### Phased Rollout Plan
- **Phase A (Local FE)**: Implement `PipelineOrchestrator` in `packages/koharu/lib/pipeline/orchestrator.ts` scoped to natively imported `.khrproj` chapters (`commands.import` / `commands.importFolderAsProject`) or frontend/mock mode, debounce `providers.tsx` job invalidations, add `"Auto-process after import"` presets (`OCR + Inpaint Only`, `Full Translate + Auto-Fit`) in `AddSourceDialog` / `PageRail`, and add chapter-wide `"Auto-Fit All"` in `PageRail.tsx`.
- **Phase B (Upstream Rust)**: Add `import_chapter_bytes` (unlocking zero-touch `source-downloaded -> Rust commands.process` inside `koharu.exe`), `commands.queueJobs(requests)`, a native `typesetting` `Stage` (`"detection" | "ocr" | "translation" | "inpainting" | "typesetting"`) inside `koharu-pipeline`, and unattended `commands.exportChapters` (`Full + Export CBZ`) without per-chapter OS dialogs.

#### Acceptance & Verification Criteria
- Vitest integration test simulating natively imported / mocked chapter queue -> `commands.process` `Job` channel transitions -> `guessPageSpeakers` -> `setTranslation` -> `setTypography` -> `lintGlossary`, verifying `commands.stopJob` preserves completed chapters and halts remaining queued chapters cleanly (with Phase B `import_chapter_bytes` + `commands.exportChapters` verified once `crates/` is present).

---

### Proposal 2 (P2): Series Watchlist & Incremental Chapter Sync

#### Motivation & User Value
Ongoing serialized manga release chapters weekly. Without a watchlist, users must repeatedly open `AddSourceDialog`, re-search a title, manually inspect `PageRail.tsx` (`PageSummary.chapter` at `protocol.ts:556`) to figure out which chapters are missing, and import them one by one. A Series Watchlist tracks followed series, detects newly published chapters, and incrementally appends only the delta.

#### High-Level Integration Fit
- **Data Model (`packages/koharu/lib/sources/watchlist.ts`)**:
  ```ts
  export interface WatchlistEntry {
    id: string // `${sourceId}:${mangaId}`
    sourceId: string
    mangaId: string
    title: string
    coverUrl?: string
    linkedProjectName: string
    linkedProjectPath: string
    knownChapterIds: string[]
    knownChapterLabels: Record<string, string> // chapterId -> PageSummary.chapter
    lastCheckedAt: string | null
    latestPublishedAt: string | null
    syncPolicy: 'manual' | 'on-startup' | 'interval'
    autoProcessPresetId?: string | null // links to Proposal 1
  }
  ```
- **Delta Engine**:
  1. Call `connector.listChapters(entry.mangaId)` with bounded concurrency (`<= 2` concurrent checks per source, jittered backoff on HTTP 429).
  2. Diff returned `SourceChapter[]` against `entry.knownChapterIds`, live `pages.map((p) => p.chapter)` in the linked project, and `TrashItem` records (`commands.getTrashItems` at `protocol.ts:117`) so deleted/renamed chapters are not spuriously re-imported.
  3. Render a **"N New Chapters"** badge on project rows in `StartView.tsx` and a **"Check for Updates"** action in `PageRail.tsx`.
  4. Download only delta chapters via `ChapterDownloader`, append via `ChapterImportAdapter` (in Phase A via frontend/local-project runtime state or staged folder + `commands.importFolderAsProject`, and in Phase B via silent `import_chapter_bytes`), and optionally enqueue into Proposal 1's `PipelineOrchestrator`.

#### Risks & Constraints
- **Single Open Project Lock (`projects.mdx:56-57`) & `import_chapter_bytes` Boundary**: Because `koharu-app` opens one exclusive project at a time and `protocol.ts` lacks `import_chapter_bytes`, Phase A syncing of an inactive project requires opening it (`commands.openProject(path)`) when idle (with frontend/local-project runtime state or staged-folder `importFolderAsProject`), whereas silent WebView byte append into `.khrproj` inside `koharu.exe` requires Phase B `import_chapter_bytes` for **both active and inactive** projects.
- **Rate-Limit / Ban Risk**: Startup polling across many series risks HTTP 429 or Cloudflare challenges; enforce per-domain token buckets and opt-in sync policies.

#### Phased Rollout Plan
- **Phase A (Local FE)**: Implement `WatchlistStore` (IndexedDB), chapter delta calculator against `PageSummary.chapter` + `TrashItem`, `StartView.tsx` update badges, and `PageRail.tsx` `"Sync New Chapters"`.
- **Phase B (Upstream Rust)**: Persist `source_binding.json` inside `<project>.khrproj/` via `koharu-storage` (portable across `.khrproj` backups per `reference/data.mdx:37-46`) and expose `commands.importChapterBytes` for silent byte append into active and inactive projects.

#### Acceptance & Verification Criteria
- Unit tests verifying delta detection across newly published chapters, reordered chapter lists, already-present `PageSummary.chapter` labels, trashed chapters, and mocked HTTP 429 exponential backoff.

---

### Proposal 3 (P0): Cross-Chapter Series Memory & Speaker/Glossary Continuity

#### Motivation & User Value
Koharu already has strong structural continuity primitives—`CharacterProfile` (`gender`, `firstPerson`, `secondPerson`, `tone`, `honorificPolicy`, `customInstructions` at `protocol.ts:175-183`), `GlossaryLintKind` (`speaker_first_person_mismatch`, `speaker_honorific_conflict`, `cross_chapter_speaker_drift` at `protocol.ts:380`), `TranslationConfig.context_window_pages` (`protocol.ts:692`), and `buildPageTranslationContext` (`packages/koharu/lib/translation.ts:209-270`). However, three verified defects limit multi-chapter quality:
1. `buildPageTranslationContext()` hard-codes **at most 1 previous page** (`prevPage`, 3 lines) + 6 active-page lines, completely ignoring `TranslationConfig.context_window_pages` (which also lacks a UI control in `TranslationPreferences.tsx` / `GlossarySettingsPopover.tsx`).
2. `PageRail.tsx:432` resets `let prevPageDetail: Page | null = null` at the start of every `handleTranslateChapter()` call, severing context across chapter boundaries (and across separate `.khrproj` volume files).
3. `packages/koharu/lib/glossary.ts:105,152,154` contains `[COR-01]` (`target` passed directly to `.replace(..., target)` allowing `$&`/`$1` corruption, plus ASCII-only `\w` word boundary checks failing on CJK), while `packages/koharu/lib/translation.ts:441,465,496,522` contains `[COR-03]` (silent `|| textToTranslate` fallback masking empty/safety-refused LLM responses).

#### High-Level Integration Fit
- **1. Multi-Page & Cross-Chapter Context Window (`packages/koharu/lib/translation.ts`, `PageRail.tsx`)**:
  - Upgrade `buildPageTranslationContext(page, targetLayerId, contextPages: Page[], ...)` to consume up to `TranslationConfig.context_window_pages ?? 3` preceding pages across chapter boundaries, plus a compact **`ChapterMemoryDigest`** (5–8 bullet rolling summary of scene context, active speaker relationships, and unresolved pronoun antecedents generated at the end of Chapter $k-1$ and injected into Chapter $k$).
  - Fix `PageRail.tsx:432` to seed `prevPageDetail` (or `contextPages`) from the trailing pages of Chapter $k-1$ when present in `pages`.
  - Add a `context_window_pages` numeric control in `TranslationPreferences.tsx` / `GlossarySettingsPopover.tsx`.
- **2. Series Memory Pack (`packages/koharu/lib/glossary.ts`, `GlossaryPanel.tsx`)**:
  - Compose `commands.exportGlossary()` (`protocol.ts:110`) with `commands.previewGlossaryImport()` and `commands.applyGlossaryImport()` (`protocol.ts:108-109`) so multiple `.khrproj` volumes can link to a shared **Series Memory Pack** (IndexedDB in Phase A; `~/.koharu/series/<slug>.glossary.json` in Phase B), auto-syncing newly introduced `CharacterProfile` entries and `forbiddenVariants`.
- **3. Automated Post-Chapter Continuity Linting & Filterable Review Queue (`GlossaryPanel.tsx`, `lib/queries.ts`)**:
  - `GlossaryPanel.tsx:358-376, 781-834` already implements manual `Verify QA` (`commands.lintGlossary(null)`), renders `qaIssues`, and navigates to offending bubbles via `focusPageEntity(issue.pageId, issue.layerId)` (`GlossaryPanel.tsx:810`, `lib/queries.ts:499-513`).
  - Proposal 3 adds **automatic post-chapter triggering** (`commands.lintGlossary(chapterName)` at `protocol.ts:115`) after chapter translation finishes, **kind-filtering** across `cross_chapter_speaker_drift`, `speaker_first_person_mismatch`, `speaker_honorific_conflict`, and `forbidden_variant_used`, and **chapter-scoped review badges**.
- **4. Core Engine Correctness Fixes (`COR-01`, `COR-03`)**:
  - Fix `COR-01` in `lib/glossary.ts:154` using a literal replacer function `() => target` and Unicode/CJK-aware segmentation (`\p{Script=Han}` / `Intl.Segmenter`) at `:105,152`.
  - Fix `COR-03` in `lib/translation.ts:441,465,496,522` by throwing a structured `TranslationError` when providers return empty text or `SAFETY` / refusal `finishReason` instead of silently echoing `textToTranslate`.

#### Risks & Constraints
- **Prompt Token Inflation**: Multi-page context + full glossaries increase prompt size; mitigate by filtering glossary entries to terms relevant to the active chapter/window (plus pinned `person` characters) and enforcing a configurable line/token budget.
- **Dual-Path Parity**: Frontend JS translation gets multi-page + `ChapterMemoryDigest` in Phase A; Rust `koharu-translator` (`local` / Rust providers) requires Phase B mirroring.

#### Phased Rollout Plan
- **Phase A (Local FE)**: Fix `COR-01` and `COR-03`; upgrade `buildPageTranslationContext` to honor `context_window_pages` across chapters; seed trailing pages in `PageRail.tsx`; add `ChapterMemoryDigest`, IndexedDB Series Memory Pack (`exportGlossary`/`applyGlossaryImport`), UI setting for `context_window_pages`, and automatic post-chapter `lintGlossary` triggering, kind-filtering, and chapter-scoped review badges in `GlossaryPanel.tsx`.
- **Phase B (Upstream Rust)**: Mirror `context_window_pages` + `ChapterMemoryDigest` prompt assembly in `koharu-translator` and persist `~/.koharu/series/` glossary packs in `koharu-storage`.

#### Acceptance & Verification Criteria
- `tests/lib/glossary.test.ts`: Tests verifying `$1.00`/`$&` literal replacement safety and CJK `wholeWord` boundaries (`COR-01`).
- `tests/lib/translation.test.ts`: Tests verifying multi-page/cross-chapter context assembly, `ChapterMemoryDigest` injection, and explicit `TranslationError` throws on empty/safety-blocked responses (`COR-03`).

---

### Proposal 4 (P1): Native Rust `koharu-sources` HTTP/Cookie Proxy & Hidden Tauri `WebviewWindow` Challenge Runner

#### Motivation & User Value
Pure-TypeScript connectors running inside the CEF webview (`packages/koharu`) cannot bypass browser CORS (`Access-Control-Allow-Origin`), cannot set forbidden headers (`Referer`, `Origin`, `Cookie`, `User-Agent`) required by sites like MangaDex v5 (`api.mangadex.org/docs`) and image CDNs, and cannot solve Cloudflare Managed Challenges / Turnstile. Unlike Suwayomi (which requires an external FlareSolverr container) or FMD2 (WinINet + external cookie tools), `target/release/koharu.exe` **already embeds `reqwest`, `reqwest-middleware`, `reqwest-retry`, `tokio`, `html5ever`, `selectors`, `plugin:webview`, and `plugin:window`**. Surfacing these in upstream Rust gives Koharu full HaruNeko-class connector parity with zero external servers.

#### High-Level Integration Fit
- **1. Upstream Crate `crates/koharu-sources/` + Specta IPC (`packages/bridge/src/protocol.ts`)**:
  - `sourceHttpRequest(req: SourceHttpRequest): Promise<SourceHttpResponse>` — executes HTTP via `reqwest` with custom `Referer`/`Origin`/`User-Agent` and a persistent per-domain `CookieJar` (`~/.koharu/sources-cookies.json`, optionally protected by `koharu-secrets`).
  - `sourceDownloadChapter(req: SourceDownloadRequest): Promise<DownloadId>` — streams page bytes natively, checks `PNG`/`JPEG`/`WebP` magic bytes, emits `Channel<Download>` progress (`protocol.ts:222-229`), and writes directly into `.khrproj` blobs via `koharu-scene`/`koharu-storage` (avoiding base64 IPC copies or OS picker prompts).
  - `sourceSolveChallenge(url: string, options: { interactive?: boolean; timeoutMs: number }): Promise<ChallengeCookieResult>` — invokes the hidden `WebviewWindow` Challenge Runner.
- **2. Hidden Tauri `WebviewWindow` Challenge Runner (`koharu-app`, `plugin:webview` + `plugin:window`)**:
  - Opens an isolated, initially hidden CEF `WebviewWindow` (`visible: false`) to the challenged URL.
  - Polls via minimal injected probe for clearance of Cloudflare/Turnstile markers; if interactive verification is required, promotes the window to visible with a clear prompt, captures `cf_clearance` cookies + `navigator.userAgent` into `koharu-sources`'s `CookieJar`, and closes the window.
- **3. Pluggable Frontend `SourceTransport` (`packages/koharu/lib/sources/`)**:
  - Abstract HTTP calls in M2/M3 connectors behind `SourceTransport`, defaulting to browser `fetch()` today and transparently delegating to `commands.sourceHttpRequest` / `commands.sourceSolveChallenge` when running on a Rust host that exposes them.

#### Risks & Constraints
- **100% Phase B Dependency**: Cannot run in `c:\Users\sakae\koharu` until `crates/` is restored (`koharu.exe` currently omits `plugin:http` and `plugin:fs`).
- **SSRF & Cookie Isolation**: Bypassing browser CORS requires strict Rust-side SSRF enforcement (blocking `169.254.0.0/16`, `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, non-`https:` schemes unless explicitly whitelisted), domain-pinning per connector manifest (Proposal 7B), and isolated `WebviewWindow` data directories so third-party challenge pages never share storage with Koharu's main UI.

#### Phased Rollout Plan
- **Phase A (Local FE Prep)**: Ensure all M2/M3 `SourceConnector` implementations route HTTP through `SourceTransport` rather than raw `window.fetch`.
- **Phase B (Upstream Rust)**: Implement `crates/koharu-sources`, `WebviewWindow` challenge runner, `Channel<Download>` streaming, and `import_chapter_bytes`, then regenerate `protocol.ts`.

#### Acceptance & Verification Criteria
- `cargo test -p koharu-sources` verifying private/link-local SSRF rejection (`169.254.169.254`, `127.0.0.1`), custom `Referer`/`User-Agent` forwarding, `cf_clearance` capture against a mock HTTP 403/503 challenge server, and direct `.khrproj` ingestion.

---

### Proposal 5 (P1): Webtoon Vertical-Strip Slicer & Tile-Descrambler Pre-Processor

#### Motivation & User Value
Long-strip webtoons (`800 × 28,000px` or `1280 × 45,000px`) and official web-manga viewers with canvas tile-shuffling create two severe bottlenecks:
1. **30,000px PSD Limit & WebGPU Tile Thrashing**: `packages/docs/en/guides/export.mdx:19` forbids PSD export on pages $> 30,000\text{px}$, while `RF-DETR` / OCR models lose accuracy when downsampling ultra-tall images and 1024px WebGPU tiles (`rendering.mdx:57`) thrash memory.
2. **Non-DRM Canvas Tile-Scrambling**: Public webcomic viewers sometimes permute grid tiles (`cols × rows` or strips) before drawing to `<canvas>`.

> **Strict Compliance Boundary**: Tile descrambling applies **strictly** to publicly served, unencrypted canvas tile permutations—**never** DRM decryption or authenticated paywall circumvention (`LEGAL-01`).

#### High-Level Integration Fit
- **1. Tile-Descrambler (`packages/koharu/lib/sources/preprocess/descramble.ts`)**:
  - Extend `SourcePage` with optional `transform?: TileDescrambleRecipe`:
    ```ts
    export interface TileDescrambleRecipe {
      kind: 'grid-permutation' | 'strip-shuffle'
      tileWidth: number
      tileHeight: number
      mapping: Array<{ sx: number; sy: number; dx: number; dy: number; w: number; h: number }>
    }
    ```
  - Execute in a **Web Worker + `OffscreenCanvas`** (Phase A) before `ChapterImportAdapter` imports the page, emitting lossless PNG or high-quality WebP.
- **2. Gutter-Aware Vertical-Strip Slicer (`packages/koharu/lib/sources/preprocess/slicer.ts`)**:
  - Configurable `maxSliceHeight` (default `4096px`, hard cap `< 28000px` for PSD safety).
  - Scans horizontal pixel rows inside `[0.75 * maxH, 1.05 * maxH]` for minimum row variance / uniform solid-color gutters ($\ge 16\text{px}$ tall) so cuts avoid bisecting speech bubbles or artwork.
  - Auto-configures `AdjacentPagePreviewOverlay.tsx:57` (`gapMode: 'seamless'`) when opening sliced webtoon chapters.

#### Risks & Constraints
- **Browser Canvas Dimension Caps (Phase A)**: Chromium `OffscreenCanvas` hits max-dimension limits around `16,384px`–`32,767px`. Mitigate via chunked `createImageBitmap` region crops in Phase A, and migrate to Rust `image`-crate streaming in Phase B.
- **Generational Re-Encoding Loss**: Emit lossless PNG or high-quality WebP (`q >= 95`) to avoid JPEG recompression artifacts around text edges.

#### Phased Rollout Plan
- **Phase A (Local FE)**: Implement `TileDescrambleRecipe` + `SmartVerticalSlicer` in a Web Worker (`OffscreenCanvas`), add import option (`Auto-slice tall webtoons > 4096px`), and auto-enable `adjacentPreview.gapMode = 'seamless'`.
- **Phase B (Upstream Rust)**: Move slicing/descrambling into `koharu-sources` / `koharu-rasterizer` using the `image` crate (already compiled into `koharu.exe`).

#### Acceptance & Verification Criteria
- Vitest pixel-buffer unit tests confirming: (a) a scrambled `4×4` tile fixture reconstructs bit-for-bit to reference pixel data; (b) a synthetic `800 × 10,000px` strip with bubble pixels across `y=3900..4200` selects the uniform gutter at `y=4240` rather than slicing through `y=4096`.

---

### Proposal 6 (P1): Reading-Direction (`RTL/LTR/vertical-scroll`) & Double-Page Spread Detection + Batch Per-Chapter CBZ/PSD Export

#### Motivation & User Value
1. **Reading Direction**: `sortTextLayersInReadingOrder()` (`packages/koharu/lib/translation.ts:162-203`) infers RTL per horizontal row *only* if `row.some((item) => item.layer.typography?.writing_mode === 'Vertical')` (`:195`). Once Japanese manga is translated into horizontal English text—or when bubbles have `writing_mode: null`—`sortTextLayersInReadingOrder` flips to LTR, scrambling `contextLines`.
2. **Double-Page Spreads**: Landscape two-page spreads (`2400 × 1700px` among `1200 × 1700px` single pages) need aspect-ratio detection, optional splitting, and side-by-side preview (`AdjacentPagePreviewOverlay.tsx:47-94` currently only renders `prev`/`next` vertically).
3. **Batch Per-Chapter Export**: `PageRail.tsx:413` only triggers `commands.exportChapter` one chapter at a time, despite `ExportOptions.template` (`protocol.ts:244`) already existing in the protocol.

#### High-Level Integration Fit
- **1. Reading Direction & Panel-Aware Ordering**:
  - Introduce `ReadingDirection = 'rtl' | 'ltr' | 'vertical-scroll'` per project/chapter (Phase A: persisted alongside `koharu:custom-folders:${project.name}`; Phase B: stored in `koharu-scene` `ProjectInfo`).
  - Update `sortTextLayersInReadingOrder(page, readingDirection)` (`lib/translation.ts:162`) to respect explicit `readingDirection`: first sort `AnalysisRegion` panels (`kind === 'panel'` on `Page.regions` at `protocol.ts:137-143, 535`) themselves (top-to-bottom row bands, ordered RTL or LTR within rows according to `readingDirection`), then sort bubbles within each panel, falling back to geometric Y-band + reading-direction ordering when panel regions are absent.
- **2. Spread Detection & Horizontal Spread Preview**:
  - Flag wide pages (`width / height >= 1.25` vs median project aspect ratio) in `PageRail.tsx` with a Spread badge and optional *"Split Spread (RTL / LTR)"* helper.
  - Extend `computeAdjacentPageFrames` (`AdjacentPagePreviewOverlay.tsx:47-94`, toggled from `StatusBar.tsx`) with `layoutMode: 'vertical' | 'spread-rtl' | 'spread-ltr'`. Because `computeAdjacentPageFrames` (`:63-86`) currently scales by width (`activePage.size.width / summary.size.width`) and returns only vertical allowances (`extraTopAllowance`, `extraBottomAllowance`), horizontal `spread-rtl` / `spread-ltr` modes require scaling by **height** (`activePage.size.height / summary.size.height`) and adding horizontal camera allowances (`extraLeftAllowance`, `extraRightAllowance`).
- **3. Batch Per-Chapter Exporter (`components/editor/BatchExportDialog.tsx`)**:
  - Multi-select chapters from `PageRail.tsx` or `TitleBar -> File -> Batch Export Chapters...`, applying naming templates via `ExportOptions.template` (`protocol.ts:244`).
  - In Phase B (Upstream Rust `koharu-app`), emit standard `ComicInfo.xml` inside `.cbz` archives (series, chapter, translator, `<Manga>YesAndRightToLeft</Manga>`).

#### Risks & Constraints
- **Native OS Folder Picker Repetition**: `packages/docs/en/guides/export.mdx:24` notes `commands.export` opens a native OS folder picker. If `commands.exportChapter` also prompts per call in `koharu.exe`, looping it 20 times in Phase A would trigger 20 dialogs; true zero-friction multi-chapter export therefore depends on verifying `exportChapter` prompt behavior or adding Phase B `commands.exportChapters(chapters, outDir, options)` with a single directory prompt.

#### Phased Rollout Plan
- **Phase A (Local FE)**: Add `ReadingDirection` store setting + panel-first `sortTextLayersInReadingOrder`, spread badges in `PageRail.tsx`, height-scaled `spread-rtl`/`spread-ltr` layout + horizontal allowances in `AdjacentPagePreviewOverlay.tsx` + `StatusBar.tsx`, and `BatchExportDialog` UI.
- **Phase B (Upstream Rust)**: Persist `reading_direction` in `koharu-scene`, add `commands.exportChapters` with single folder prompt + `ComicInfo.xml` CBZ metadata + native spread splitting.

#### Acceptance & Verification Criteria
- Unit tests for `sortTextLayersInReadingOrder` proving `AnalysisRegion` panels are sorted before intra-panel bubbles and horizontal translated text sorts RTL when `readingDirection === 'rtl'` and LTR when `'ltr'`, plus `computeAdjacentPageFrames` tests verifying height-scaled `spread-rtl` (`prev` at `x >= activePage.size.width`, `next` at `x < 0`) and `spread-ltr` (`prev` at `x < 0`, `next` at `x >= activePage.size.width`) coordinates along with `extraLeftAllowance`/`extraRightAllowance`.

---

### Proposal 7 (P0 / P1): Security, Licensing, Architecture & DX Hardening

Grounded directly in verified findings from `CODE_REVIEW.md` and current workspace inspection (omitting findings already remediated in the current codebase such as `BUILD-01..03`, `SEC-06`, `COR-02`, and `COR-05` where `visited` cycle guards are already present in `packages/koharu/lib/document.ts:21,41`):

#### 7A. Secret Storage Hardening & Unified Translation Gateway (P0 — Security)
- **Observed Gap**: `packages/koharu/lib/translation.ts:61-89` still persists external LLM API keys in plaintext `window.localStorage` (`koharu_translation_provider_settings_v1`, `[SEC-04]`), `ProviderPreferences.tsx:113,121` masks credentials via `type='text'` + `[-webkit-text-security:disc]` (`[SEC-07]`), `validateCustomEndpoint` (`translation.ts:91-112`) blocks metadata IPs (`169.254.*`, `metadata.google.internal`, `fd00:ec2::254`) but still permits non-localhost `http://` and RFC1918 LAN IPs (`[SEC-05]`), and JS `fetch()` duplicates Rust `koharu-translator` (`[ARCH-02]`). Additionally, `commands.getPreferences()` returns `CredentialInput.value: null` whenever `configured: true` (`ProviderPreferences.tsx:100-103`, `protocol.ts:198-202`) and the Rust `Provider` union (`protocol.ts:610`) excludes `'google'`.
- **Plan**:
  - **Phase A (Local FE)**: Switch `ProviderPreferences.tsx:113` to `type='password'` with an accessible show/hide toggle; stop persisting raw `apiKey` values in `localStorage` and retain JS-side `executeTranslation` keys in memory-only session state (since `commands.getPreferences()` never returns stored secrets back to WebView JS and `Provider` omits `'google'`), while continuing to route Rust-side provider credentials via `commands.savePreferences` (`protocol.ts:67,198`); tighten `validateCustomEndpoint` to require `https:` for all non-loopback hosts unless an explicit local-model flag is set.
  - **Phase B (Upstream Rust)**: Add a unified `commands.translateText` / `koharu-translator` proxy so API keys never enter WebView JS memory and all provider execution (with OS keyring persistence) is served from Rust.

#### 7B. Legal Hygiene & Signed Declarative Connector Registry (P1 — Legal & Extensibility)
- **Observed Gap**: `scripts/kinde.ts:1-6` still contains `// SPDX-License-Identifier: GPL-3.0-only` and Kindle AES-128-GCM decryption inside an `MIT OR Apache-2.0` repository (`[LEGAL-01]`); M2/M3 connectors are statically bundled in `packages/koharu/out/`.
- **Plan**:
  - **Immediate Hygiene (Phase A)**: Remove `scripts/kinde.ts` from the repository to eliminate GPL-3.0 copyleft contamination and DMCA Section 1201 exposure (`CODE_REVIEW.md:363-380`).
  - **Signed `ConnectorManifest` Registry**: Define the manifest schema and validation contract (`id`, `version`, `allowedDomains[]`, `rateLimitRpm`, `capabilities`, `sha256`, `signature`) in TypeScript (Phase A), and implement loading community connector packs from `~/.koharu/connectors/` in **Phase B (Upstream Rust)** (`koharu.exe` lacks `plugin:fs`), enabling connector packs to update independently of `koharu.exe` releases while enforcing strict domain allowlists so a connector cannot exfiltrate cookies or request unrelated origins.

#### 7C. Monolithic Editor Decomposition & Render/Query Performance (P1 — Maintainability & Performance)
- **Observed Gap**: Four editor components total **5,827 lines** (`PageRail.tsx`: 1,788; `Inspector.tsx`: 1,592; `GlossaryPanel.tsx`: 1,261; `CanvasWorkspace.tsx`: 1,186 — `[ARCH-01]`); `app/providers.tsx:53-60` invalidates `projectKey`, `pagesKey`, and `pageKey` on every single `job.completed` tick (`[PERF-03]`); `CanvasWorkspace.tsx:134` tracks high-frequency `cursor` coordinates in React `useState` (`[PERF-01]`); `PageRail.tsx:420-500` runs chapter translation loops inside a component handler without an `AbortController` (`[PERF-04]`).
- **Plan**:
  - **Phase A (Local FE)**: Decompose `PageRail.tsx` (`ChapterGroupList`, `PageRailItem`, `ChapterProcessPopover`, `useChapterActions`) and `Inspector.tsx` (`TypeInspector`, `LayersInspector`, `LayerSpeakerShapeFields`); debounce/scope `Job` query invalidations in `app/providers.tsx:57-59`; move `CanvasWorkspace.tsx:134` pointer coordinates to ref/DOM updates; migrate `PageRail.tsx:420` into Proposal 1's abortable `PipelineOrchestrator`.

#### 7D. Real Desktop CEF/Playwright E2E Harness & Authoritative Packaging Path (P1 — DX & QA)
- **Observed Gap**: Current `tests/e2e/tier*.test.tsx` execute under Vitest `jsdom`; `scripts/create_patched_exe.js` patches only `/index.html` inside `target/release/koharu.exe.orig` and cannot update `_next/static/chunks/*` when `crates/` is absent.
- **Plan**:
  - **Phase A (Local FE)**: Add a Playwright E2E harness (`packages/koharu/tests/playwright/`) serving the real static Next.js production export (`packages/koharu/out/`) against a deterministic local HTTP manga fixture server + mocked `__TAURI_INTERNALS__`, plus an optional CDP runner attaching to debug CEF builds (`http://127.0.0.1:4000` per `packages/docs/en/development/setup.mdx:32`).
  - **Phase B (Upstream Rust)**: Standardize desktop builds via `tauri build` once `crates/` is present, deprecating fragile PE offset patching.

#### Acceptance & Verification Criteria (Proposal 7)
- `localStorage` never contains plaintext API keys after saving provider settings (`SEC-04`); `scripts/kinde.ts` absent (`LEGAL-01`); `providers.tsx` `Job` tick stress test reduces `refresh()` calls from $O(\text{pages})$ to debounced ticks (`PERF-03`); Playwright suite passes against `packages/koharu/out/`.

---

## 4. Verification Reference (Read-Only Baseline Checks)

All symbol, line-number, and constraint claims in this plan can be re-verified read-only from `c:\Users\sakae\koharu`:

- **Protocol & Types**: `packages/bridge/src/protocol.ts` (`:15-121` commands, `:175-183` `CharacterProfile`, `:198-202` `CredentialInput`, `:222-245` `Download`/`ExportFormat`/`ExportOptions`, `:365-409` `GlossaryLintIssue`/`GlossaryLintKind`, `:429-442` `Job`, `:528-557` `Operation`/`PageSummary`, `:610` `Provider`, `:643-694` `Scope`/`Stage`/`TranslationConfig`, `:717-727` `TypesettingConfig`).
- **Frontend Modules**: `packages/koharu/lib/translation.ts`, `packages/koharu/lib/glossary.ts`, `packages/koharu/lib/text-metrics.ts`, `packages/koharu/lib/document.ts`, `packages/koharu/lib/queries.ts` (`:499-513` `focusPageEntity`), `packages/koharu/app/providers.tsx`, `packages/koharu/components/editor/PageRail.tsx`, `packages/koharu/components/editor/GlossaryPanel.tsx` (`:358-376, 781-834`), `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx` (`:47-94`), `packages/koharu/components/preferences/ProviderPreferences.tsx` (`:100-121`).
- **Docs & Review**: `packages/docs/en/guides/processing.mdx:43`, `packages/docs/en/guides/export.mdx:19,24`, `packages/docs/en/development/architecture.mdx:59`, `packages/docs/en/development/rendering.mdx:57`, `packages/docs/en/development/setup.mdx:32,56`, `CODE_REVIEW.md`.
