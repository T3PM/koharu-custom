# Koharu Cross-Page Seam OCR, Interactive Adjacent-Page Transfer & Canvas Glass Harmony Implementation Plan (Plan 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add automatic cross-page seam-stitch OCR repair via `agy` Vision, single-click adjacent page switching + drag-text-across-pages transfer (plus one-click cross-page move inside `koharu.exe`), and harmonized Acrylic Glass canvas pasteboard styling.

**Architecture:** Extend Plan 1's local AGY Bridge with `seam-repair.mjs` (`POST /api/agy/repair-seam`) and a Seam Preview + Move-Text section in the shared `/panel` UI; add `packages/koharu/lib/cross-page-transfer.ts` integrated into `CanvasWorkspace.tsx` and `AdjacentPagePreviewOverlay.tsx`; and harmonize `--workspace-background-rgb` + subtle perimeter vignette in `GlassSynchronizer.tsx`, `CanvasWorkspace.tsx`, and `scripts/create_patched_exe.js`.

**Tech Stack:** Node.js 26 (`node:test`), TypeScript 7, React 19, Next.js 16 static export, Zustand 5, TanStack Query 5, Vitest 5, Testing Library, `oxlint`.

**Spec:** `docs/superpowers/specs/2026-11-25-canvas-seam-ocr-adjacent-transfer-design.md`  
**Prerequisite:** Plan 1 (`docs/superpowers/plans/2026-11-25-agy-director-series-memory-colab-proxy.md`)

## Global Constraints

- Zero Rust `crates/` modifications; zero new npm runtime dependencies.
- Preserve every existing glass regression guard in `packages/koharu/tests/adversarial-glass.test.tsx` and `packages/koharu/tests/components/challenger-glass-theme.test.tsx`:
  - `scripts/create_patched_exe.js` MUST keep `descriptor.alphaMode = 'opaque'`, `Object.assign({}, descriptor, { alphaMode: 'opaque' })`, and MUST NOT contain `beginRenderPass`.
  - `packages/koharu/app/globals.css` MUST NOT define `--surface-canvas` inside `:root[data-glass='true']`, `.dark[data-glass='true']`, or `html[data-glass='true']`.
  - `CanvasWorkspace` root `<main>` and interactive surface MUST have NO `glass-surface` class, NO inline `backdropFilter`, and MUST keep `bg-[var(--surface-canvas)]`.
- Cross-page text transfer MUST create and fully populate target layers on `targetPageId` BEFORE deleting source layers on `sourcePageId`; if target creation fails, source layers remain untouched.
- Seam OCR repair uses Plan 1's isolated `agy acp` client (`gemini-3.8-flash`, `thought_level: 'low'`, safety text-only fallback) and gates deletion of leftover broken fragments behind explicit user confirmation.
- Verification commands in PowerShell:
  - Bridge tests: `node --test scripts\agy-bridge\tests\*.test.mjs`
  - Typecheck & lint: `node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit && node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
  - Koharu tests: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`

## Review Focus

1. **Cross-page transfer failure atomicity**: If `addTextBox` or `setTypography` throws on the target page, `deleteLayers` must NEVER be called on the source page, and the source page must stay intact (pinned in Task 2).
2. **Mixed-selection & pan safety on adjacent pages**: Dragging a raster layer (or mixed raster+text selection) over an adjacent page must NOT trigger cross-page text transfer; dragging to pan (`movement >= 5px`) starting on an adjacent page must NOT trigger single-click page switching (pinned in Task 3).
3. **Seam-split missed-OCR & fragment-delete safety**: When OCR completely missed a cut-off half-bubble (`targetLayerId: null`), `applySeamRepair` must create a new text box on the winning page via `add_text_box` + `set_source_text`, and any `removeLayerIds` must stay gated behind confirmation (pinned in Task 1).
4. **Scaled adjacent page coordinate mapping**: When `prevPage` and `currPage` have different pixel widths (e.g. `1280px` vs `800px`), `mapFrameToAdjacentPage` must divide by `adjacentFrame.scale` and clamp within target page bounds (pinned in Task 2).
5. **Glass regression invariants under pasteboard polish**: Updating `--workspace-background-rgb` and adding perimeter vignette polish must pass 100% of `adversarial-glass.test.tsx`, `challenger-glass-theme.test.tsx`, and `node scripts/create_patched_exe.js` without breaking opaque WebGPU texture presentation (pinned in Task 4).

---

## File Structure

- **Create `scripts/agy-bridge/seam-repair.mjs`**: `detectSeamSplitCandidates()`, seam prompt builder & parser (`parseSeamRepairResponse()`), `applySeamRepairViaHost()`.
- **Modify `scripts/agy-bridge/server.mjs`, `panel.html`, `panel.js`, `action-executor.mjs`**: Add `POST /api/agy/repair-seam`, canvas zero-gap seam stitcher (`bottom 25% + top 25%`), Seam Preview card, and **`Move Selected Text -> Prev / Next Page`** action for `koharu.exe`.
- **Create `packages/koharu/lib/cross-page-transfer.ts`**: `mapFrameToAdjacentPage()`, `findAdjacentDropTarget()`, and `transferTextLayersToPage()`.
- **Modify `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx` & `CanvasWorkspace.tsx`**: Single-click switch (`< 5px` move), live drag-over drop highlight ring (`dropTargetDirection`), and `finishTransform` cross-page text transfer.
- **Modify `packages/koharu/lib/store.ts`, `packages/koharu/components/app/GlassSynchronizer.tsx`, `packages/koharu/components/editor/CanvasWorkspace.tsx`, `scripts/create_patched_exe.js`**: Harmonized `--workspace-background-rgb` (`28 24 46` dark / `236 232 246` light), optional `pasteboardTone` preset (`aurora-slate` | `midnight-indigo` | `neutral-graphite`), and non-occluding perimeter glass vignette.

---

### Task 1: Cross-Page Seam Stitch OCR Repair (`seam-repair.mjs` + `/api/agy/repair-seam`)

**Files:**
- Create: `scripts/agy-bridge/seam-repair.mjs`
- Modify: `scripts/agy-bridge/server.mjs`
- Modify: `scripts/agy-bridge/panel.html`
- Modify: `scripts/agy-bridge/panel.js`
- Test: `scripts/agy-bridge/tests/seam-repair.test.mjs`

**Interfaces:**
- Consumes: `acpClient.runPrompt()` (`./acp-client.mjs`), `HostRpcClient` (`./action-executor.mjs`)
- Produces:
  - `detectSeamSplitCandidates(prevPage, currPage, edgeThresholdRatio?: number): { hasCandidate: boolean; prevEdgeLayers: Layer[]; currEdgeLayers: Layer[] }`
  - `buildSeamRepairPrompt(input: { prevPageLabel: string; currPageLabel: string; prevEdgeBubbles: SeamBubbleInfo[]; currEdgeBubbles: SeamBubbleInfo[]; targetLanguage: string }): { systemInstruction: string; userText: string }`
  - `parseSeamRepairResponse(rawText: string): { reply: string; repairs: SeamRepairItem[] }`
  - `applySeamRepairViaHost({ hostRpc, prevPageId, currPageId, prevPageSize, currPageSize, repairs, onRequireDeleteConfirmation }): Promise<SeamApplySummary>`
  - Bridge HTTP route: `POST /api/agy/repair-seam`

- [ ] **Step 1: Write failing tests in `scripts/agy-bridge/tests/seam-repair.test.mjs`**

Assert:
- `detectSeamSplitCandidates` flags a bubble ending at `y + height = 1760` on an `1804px`-tall `prevPage` (`<= 5%` from bottom) and a bubble starting at `y = 12` on `currPage`, and returns `hasCandidate: false` for centered bubbles.
- `parseSeamRepairResponse` parses both `targetLayerId` updates and missed-OCR `targetLayerId: null` creations with `targetFrameNormalized`.
- `applySeamRepairViaHost` calls `set_source_text` on existing winning layer (or `add_text_box` + `set_source_text` when `targetLayerId === null`) and withholds `delete_layers` on `removeLayerIds` until `onRequireDeleteConfirmation` returns `true`.
- `POST /api/agy/repair-seam` routes stitched seam image through `acpClient.runPrompt` and returns parsed `repairs`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\seam-repair.test.mjs`
Expected: FAIL

- [ ] **Step 3: Implement `scripts/agy-bridge/seam-repair.mjs` and wire `/api/agy/repair-seam` + Seam Preview card in `server.mjs`, `panel.html`, and `panel.js`**

Stitch `bottom 25%` of `prevPage` + `top 25%` of `currPage` flush (`gap = 0`) on canvas inside `panel.js`, render dashed seam guide + `[P1..Pm]` / `[C1..Ck]` boxes, preview the stitched image + repaired text before applying, and support both `Fix Current Seam` and `Scan Chapter Seams`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\seam-repair.test.mjs scripts\agy-bridge\tests\server.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/seam-repair.mjs scripts/agy-bridge/server.mjs scripts/agy-bridge/panel.html scripts/agy-bridge/panel.js scripts/agy-bridge/tests/seam-repair.test.mjs
git commit -m "feat(agy-bridge): add cross-page seam stitch OCR repair via AGY Vision"
```

---

### Task 2: Cross-Page Text Layer Transfer Core (`cross-page-transfer.ts` + Shared Panel Move Action)

**Files:**
- Create: `packages/koharu/lib/cross-page-transfer.ts`
- Modify: `scripts/agy-bridge/action-executor.mjs`
- Modify: `scripts/agy-bridge/panel.html`
- Modify: `scripts/agy-bridge/panel.js`
- Test: `packages/koharu/tests/lib/cross-page-transfer.test.ts`

**Interfaces:**
- Consumes: `commands` (`@koharu/bridge/protocol`), `call` (`@/lib/backend`), `AdjacentPageFrame`, `AdjacentPageFramesResult` (`@/components/editor/AdjacentPagePreviewOverlay`)
- Produces:
  - `findAdjacentDropTarget(frames: readonly TransformFrame[], adjacent: AdjacentPageFramesResult | null): { direction: 'prev' | 'next'; target: AdjacentPageFrame } | null`
  - `mapFrameToAdjacentPage(frame: Frame, adjacentTarget: AdjacentPageFrame, targetPageSize: PageSize): Frame`
  - `transferTextLayersToPage(input: { sourcePageId: EntityId; targetPageId: EntityId; items: ReadonlyArray<{ layer: Extract<Layer, { type: 'text' }>; targetFrame: Frame }> }): Promise<{ createdLayerIds: EntityId[] }>`
  - Shared Panel helper `moveSelectedTextToAdjacentPageViaHost({ hostRpc, direction: 'prev' | 'next' })` for `koharu.exe`

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/cross-page-transfer.test.ts`**

Assert:
- `findAdjacentDropTarget` returns `'next'` when dragged text center `y > page.size.height` inside `adjacent.next.frame`, `'prev'` when `y < 0` inside `adjacent.prev.frame`, and `null` when inside active page.
- `mapFrameToAdjacentPage` divides coordinates by `adjacentTarget.scale` (e.g. `scale = 1.6`) and clamps inside target page bounds with `>= 24x24` minimum size.
- `transferTextLayersToPage` creates target text box via `addTextBox`, copies `source`, `translation`, `typography`, `speaker` (fresh revision), `balloon_shape` (fresh revision), `visibility`, then deletes originals from `sourcePageId` and selects `createdLayerIds` on `targetPageId`.
- If `addTextBox` or `setTypography` throws on target page, `commands.deleteLayers` is NEVER called on `sourcePageId`.

- [ ] **Step 2: Run test to verify it fails**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\cross-page-transfer.test.ts; Pop-Location`
Expected: FAIL

- [ ] **Step 3: Implement `packages/koharu/lib/cross-page-transfer.ts` and add `Move Selected Text -> Prev / Next Page` button to `scripts/agy-bridge/action-executor.mjs`, `panel.html`, and `panel.js`**

Ensure revision-checked setters (`setBubbleSpeaker`, `setBalloonShape`) read fresh `getProject().revision` right before each call.

- [ ] **Step 4: Run tests to verify pass**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\lib\cross-page-transfer.test.ts; Pop-Location && node --test scripts\agy-bridge\tests\action-executor.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/koharu/lib/cross-page-transfer.ts packages/koharu/tests/lib/cross-page-transfer.test.ts scripts/agy-bridge/action-executor.mjs scripts/agy-bridge/panel.html scripts/agy-bridge/panel.js
git commit -m "feat(koharu): add atomic cross-page text layer transfer core and panel move action"
```

---

### Task 3: Interactive Adjacent-Page Single-Click Switch & Drag-Text-Across-Pages (`CanvasWorkspace` + `AdjacentPagePreviewOverlay`)

**Files:**
- Modify: `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx`
- Modify: `packages/koharu/components/editor/CanvasWorkspace.tsx`
- Test: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`

**Interfaces:**
- Consumes: `findAdjacentDropTarget`, `mapFrameToAdjacentPage`, `transferTextLayersToPage` (`@/lib/cross-page-transfer`)
- Produces:
  - `AdjacentPagePreviewOverlayProps` extended with optional `dropTargetDirection?: 'prev' | 'next' | null` (renders glowing drop border + `"Drop to move to {{label}}"` pill)
  - `CanvasWorkspace`:
    - Single-click without drag (`< 5px` travel) on `adjacentFrames.prev` or `adjacentFrames.next` calls `handleSwitchAdjacentPage(...)`.
    - Dragging text-only selection onto `prev`/`next` sets `dropTargetDirection` live and triggers `transferTextLayersToPage(...)` on drop (`finishTransform`), while mixed raster+text selections remain on the current page.

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`**

Assert:
- Single-clicking inside `adjacent.next` (`pointerDown` + `pointerUp` with `< 5px` movement) calls `commands.selectPage(nextPageId)`; panning (`>= 10px` drag) on `adjacent.next` does NOT switch pages.
- Dragging a text layer onto `adjacent.next` shows `data-drop-target="true"` on `adjacent-page-next`, and releasing calls `transferTextLayersToPage` (canceling local `commitTransform` and moving layer to `nextPageId`).
- Dragging a non-text/raster layer onto `adjacent.next` does NOT show `dropTargetDirection` and commits normally on the current page.

- [ ] **Step 2: Run test to verify it fails**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\adjacent-page-transfer.test.tsx; Pop-Location`
Expected: FAIL

- [ ] **Step 3: Update `AdjacentPagePreviewOverlay.tsx` and `CanvasWorkspace.tsx`**

Preserve existing `onDoubleClick`, `switch-adjacent-prev`/`next` buttons, and WebGPU `cancelTransform` / `commitPending` lifecycle cleanly.

- [ ] **Step 4: Run tests (new + existing workspace & editor regressions)**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\adjacent-page-transfer.test.tsx tests\components\workspace.test.tsx tests\components\editor-components.test.tsx; Pop-Location`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx packages/koharu/components/editor/CanvasWorkspace.tsx packages/koharu/tests/components/adjacent-page-transfer.test.tsx
git commit -m "feat(canvas): add single-click adjacent page switch and drag-text-across-pages transfer"
```

---

### Task 4: Canvas Pasteboard & Acrylic Glass UI Harmony (`GlassSynchronizer`, `CanvasWorkspace`, `create_patched_exe.js`)

**Files:**
- Modify: `packages/koharu/lib/store.ts`
- Modify: `packages/koharu/components/app/GlassSynchronizer.tsx`
- Modify: `packages/koharu/components/editor/CanvasWorkspace.tsx`
- Modify: `scripts/create_patched_exe.js`
- Test: `packages/koharu/tests/components/canvas-glass-harmony.test.tsx`

**Interfaces:**
- Consumes: `GlassSettings` (`@/lib/store`), `workspaceColor()` (`@koharu/bridge/canvas`)
- Produces:
  - `GlassPasteboardTone = 'aurora-slate' | 'midnight-indigo' | 'neutral-graphite'` (optional field on `GlassSettings`, default `'aurora-slate'`)
  - `resolveGlassWorkspaceRgb(isDark: boolean, tone?: GlassPasteboardTone): string` returning `'28 24 46'` (`aurora-slate` dark), `'20 17 36'` (`midnight-indigo` dark), `'32 32 38'` (`neutral-graphite` dark), or `'236 232 246'` (light)
  - Non-occluding perimeter vignette overlay (`data-testid="canvas-glass-vignette"`, `pointer-events-none`) inside `CanvasWorkspace` and mirrored in `scripts/create_patched_exe.js` (plus `Pasteboard Tone` selector in injected Acrylic Glass settings)

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/components/canvas-glass-harmony.test.tsx`**

Assert:
- `GlassSynchronizer` sets `--workspace-background-rgb` to `'28 24 46'` in dark glass mode (`aurora-slate`) and `'236 232 246'` in light glass mode, updating when `pasteboardTone` changes.
- `CanvasWorkspace` renders `canvas-glass-vignette` (`pointer-events-none`) without adding `glass-surface` or `backdropFilter` to `<main>` or surface.
- `scripts/create_patched_exe.js` uses harmonized `'28 24 46'` dark pasteboard default while keeping `descriptor.alphaMode = 'opaque'` and zero `beginRenderPass` hooks.

- [ ] **Step 2: Run test to verify it fails**

Run: `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\canvas-glass-harmony.test.tsx; Pop-Location`
Expected: FAIL

- [ ] **Step 3: Implement `store.ts`, `GlassSynchronizer.tsx`, `CanvasWorkspace.tsx`, and `scripts/create_patched_exe.js` updates**

Keep `globals.css` compliant with `adversarial-glass.test.tsx` and `challenger-glass-theme.test.tsx` (never overriding `--surface-canvas` in glass blocks).

- [ ] **Step 4: Run full verification suite (Glass regressions + Bridge + Typecheck + Lint + Vitest + Next build + PE Patch)**

Run:
1. `node --test scripts\agy-bridge\tests\*.test.mjs`
2. `node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit && node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
3. `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\canvas-glass-harmony.test.tsx tests\adversarial-glass.test.tsx tests\components\challenger-glass-theme.test.tsx; Pop-Location`
4. `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`
5. `node node_modules\next\dist\bin\next build packages\koharu --webpack`
6. `node scripts\create_patched_exe.js && node scripts\inspect_embedded.js`

Expected: All new and existing glass/canvas/bridge tests pass, static build succeeds, and patched `koharu.exe` verifies cleanly.

- [ ] **Step 5: Commit**

```bash
git add packages/koharu/lib/store.ts packages/koharu/components/app/GlassSynchronizer.tsx packages/koharu/components/editor/CanvasWorkspace.tsx scripts/create_patched_exe.js packages/koharu/tests/components/canvas-glass-harmony.test.tsx
git commit -m "feat(glass): harmonize WebGPU canvas pasteboard tone and perimeter vignette"
```

---

## Self-Review Check (Plan 2 Completed)

- **Spec coverage**: Covers Seam Stitch OCR (`seam-repair.mjs` + `/api/agy/repair-seam` + Seam Preview card), Cross-Page Text Transfer (`cross-page-transfer.ts` + `koharu.exe` Panel `Move Selected Text`), Interactive Adjacent-Page single-click + drag-drop (`AdjacentPagePreviewOverlay.tsx` + `CanvasWorkspace.tsx`), and Canvas Glass Harmony (`GlassSynchronizer.tsx` + `CanvasWorkspace.tsx` + `create_patched_exe.js`).
- **Regression alignment**: Explicitly preserves `adversarial-glass.test.tsx` and `challenger-glass-theme.test.tsx` invariants (`alphaMode = 'opaque'`, no `--surface-canvas` override in `globals.css`, no `glass-surface` / `backdropFilter` on `CanvasWorkspace` `<main>` or surface).
- **Review Focus coverage**: All 5 failure modes are pinned to automated tests across Tasks 1–4.
