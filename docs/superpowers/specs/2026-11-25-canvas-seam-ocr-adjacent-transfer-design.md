# Koharu Cross-Page Seam OCR, Interactive Adjacent-Page Transfer & Canvas Glass Harmony Design (Plan 2)

> **Status**: Companion Specification (Plan 2 — Builds on Plan 1 `2026-11-25-agy-director-series-memory-colab-proxy-design.md`)  
> **Target Workspace**: `c:\Users\sakae\koharu` (`MIT OR Apache-2.0`)  
> **Scope**: Seam Stitch OCR via AGY Bridge (`scripts/agy-bridge/`), Cross-Page Text Transfer & Interactive Adjacent-Page Preview (`packages/koharu/` + shared AGY Panel), and Canvas Pasteboard Glass Harmony (`scripts/create_patched_exe.js` + `packages/koharu/`), zero Rust `crates/` modifications.

---

## 1. Intent & Why

Three daily editing friction points remain in vertical sliced-strip manga/webtoon translation (e.g., `1280 x 1804` slices):

1. **Split Speech Bubbles Across Page Seams**: When a speech bubble straddles the bottom edge of Page `N-1` and the top edge of Page `N`, single-page OCR reads broken fragments or misses half-cut glyphs completely, forcing manual retyping.
2. **High-Friction Adjacent Page Navigation & Cross-Page Layer Movement**: `AdjacentPagePreviewOverlay.tsx` currently requires double-clicking or hitting a small pill button to switch pages, and dragging a text box downward/upward onto the next/previous page leaves it stranded off-canvas on the original page instead of transferring it.
3. **Harsh Canvas Background Clash in Acrylic Glass Theme**: Because `scripts/create_patched_exe.js` forces WebGPU `alphaMode = 'opaque'` (preventing D3D12/CEF manga texture washout) and paints `--workspace-background-rgb: 11 7 24`, the center canvas looks like an opaque near-black slab clashing sharply with the frosted translucent sidebars.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Automatic Cross-Page Seam Stitch OCR (`koharu.exe` + `packages/koharu`)**: Detect edge-touching bubbles/regions within `5%` of the bottom of Page `N-1` or top of Page `N` (plus on-demand seam scan even when OCR missed a split bubble), stitch the bottom 25% of Page `N-1` flush (`gap = 0`) with the top 25% of Page `N`, inspect with `agy acp` Vision (`gemini-3.8-flash`, `thought_level: 'low'`), repair `source_text` on the winning page (or create a text box if missed), and queue removal of the broken fragment on the other page (with confirmation / Undo).
- **Single-Click Adjacent Page Switch & Drag-Text-Across-Pages (`packages/koharu`) + One-Click Transfer (`koharu.exe`)**:
  - In `packages/koharu`: allow single-clicking an adjacent page thumbnail (when pointer travel `< 5px`) to switch directly to that page, and allow dragging text layer(s) onto `prev`/`next` adjacent frames with a live drop highlight to transfer full layer data (`source`, `translation`, `typography`, `speaker`, `balloon_shape`, `visibility`) to the target page and delete the old layer cleanly.
  - In `koharu.exe` (where compiled `_next` chunks hide WebGPU's live pan/zoom `camera` state in React/Zustand closures): expose a one-click **`Move Selected Text -> Prev / Next Page`** action and **Seam Preview** directly inside Plan 1's shared AGY Panel.
- **Canvas Pasteboard Glass Harmony (`koharu.exe` + `packages/koharu`)**: Harmonize dark/light `--workspace-background-rgb` tones (`28 24 46` dark / `236 232 246` light, plus optional pasteboard tone presets) and add a subtle non-occluding perimeter vignette & toolbar rim blend without breaking WebGPU opaque swapchain rendering or existing glass regression tests.

### Non-Goals
- Modifying Rust `crates/` or injecting a fake camera tracker into `koharu.exe`'s opaque `_next` closures.
- Changing WebGPU `alphaMode` away from `'opaque'` or adding `backdrop-filter` / `glass-surface` onto `CanvasWorkspace`'s `<main>` or interactive surface.

### Anti-Goals
- **Never regress `adversarial-glass.test.tsx` or `challenger-glass-theme.test.tsx`**: Keep `descriptor.alphaMode = 'opaque'`, keep `beginRenderPass` absent from `create_patched_exe.js`, keep `--surface-canvas` out of `:root[data-glass='true']` / `.dark[data-glass='true']` in `globals.css`, and keep `glass-surface` / `backdropFilter` off `CanvasWorkspace` `<main>` and surface.
- **Never lose layer data if cross-page transfer fails mid-way**: Always create and populate the target layer FIRST; only delete the source layer AFTER target creation + property writes succeed.
- **Never delete broken seam fragments silently without confirmation or Undo path**.

---

## 3. Architecture & Detailed Design

### 3.1 Cross-Page Seam Stitch OCR (`scripts/agy-bridge/seam-repair.mjs`)

1. **Candidate Detection**:
   - `detectSeamSplitCandidates(prevPage, currPage, edgeThresholdRatio = 0.05)`:
     - Finds text layers or automatic regions on `prevPage` whose bottom edge `y + height >= prevPage.size.height * (1 - edgeThresholdRatio)` AND/OR on `currPage` whose top edge `y <= currPage.size.height * edgeThresholdRatio`.
     - Also allows manual/chapter-wide seam scans (`force: true`) when single-page OCR completely dropped a split bubble so no layer exists yet.
2. **Zero-Gap Seam Strip Stitching**:
   - Crops bottom `25%` of `prevPage` image + top `25%` of `currPage` image, scaled to common width (`<= 1280px`), drawn seamlessly (`gap = 0`) with a subtle dashed horizontal seam guide at `y = seamY` and numbered boxes `[P1..Pm]` (from `prevPage`) and `[C1..Ck]` (from `currPage`).
3. **Bridge Endpoint (`POST /api/agy/repair-seam`)**:
   - Sends stitched seam image + `[P1..Pm]` / `[C1..Ck]` OCR snippets to `agy acp` (Plan 1's isolated `acp-client.mjs`, with safety text-only fallback).
   - Returns structured `SeamRepairResult`:
     ```ts
     export interface SeamRepairItem {
       mergedSourceText: string
       keepOnPage: 'prev' | 'curr'
       targetLayerId: string | null // null if OCR missed it and a new text box is needed
       targetFrameNormalized?: [number, number, number, number] | null // normalized within target page
       removeLayerIds: Array<{ page: 'prev' | 'curr'; layerId: string }>
       reason: string
     }
     ```
4. **Apply & Safety**:
   - Updates `set_source_text` (or creates `add_text_box` + `set_source_text`) on the winning page via Host Relay.
   - Displays a **Seam Preview** card in the shared AGY Panel showing the stitched strip + repaired text, gating `delete_layers` for `removeLayerIds` behind explicit confirmation (while keeping native `Undo`).

### 3.2 Cross-Page Text Transfer & Interactive Adjacent-Page Canvas (`packages/koharu` + Shared Panel)

1. **Coordinate Mapping & Atomic-Ordered Transfer (`packages/koharu/lib/cross-page-transfer.ts` & mirrored helper in `scripts/agy-bridge/action-executor.mjs`)**:
   - `mapFrameToAdjacentPage(frame, adjacentFrame, targetPageSize)`:
     - Computes `x = frame.x / adjacentFrame.scale`, `y = (frame.y - adjacentFrame.frame.y) / adjacentFrame.scale`, `width = frame.width / adjacentFrame.scale`, `height = frame.height / adjacentFrame.scale`, clamped cleanly inside `[0, targetPageSize.width]` and `[0, targetPageSize.height]` with minimum `24x24` size.
   - `transferTextLayersToPage(...)`:
     - Copies each layer's `source.text`, `translation.text`, `typography`, `speaker`, `balloon_shape`, and `visibility`.
     - Step 1: `selectPage(targetPageId)` -> `addTextBox(targetFrame)` -> write `setSourceText`, `setTranslation`, `setTypography`, `setBubbleSpeaker(freshRev)`, `setBalloonShape(freshRev)`, `setVisibility`.
     - Step 2 (only after Step 1 succeeds for every layer): `selectPage(sourcePageId)` -> `deleteLayers(sourceLayerIds)`.
     - Step 3: `selectPage(targetPageId)` and select `[...createdLayerIds]`.
2. **Single-Click Switch & Drag-Drop on Adjacent Pages (`CanvasWorkspace.tsx` + `AdjacentPagePreviewOverlay.tsx`)**:
   - Single-click: On `pointerDown` (`select` tool, hitting no active-page layer) inside `adjacentFrames.prev.frame` or `adjacentFrames.next.frame`, record a lightweight `adjacentClick` candidate; on `pointerUp` with `< 5px` pointer distance, invoke `handleSwitchAdjacentPage(targetId, frame.y)`.
   - Drag-text-to-transfer: During `gesture.kind === 'move'`, when all dragged layers are `isTextLayer` and the dragged selection center crosses into `adjacentFrames.prev.frame` or `adjacentFrames.next.frame`, set `adjacentDropTarget = 'prev' | 'next'` (rendering a glowing drop ring + `"Drop to move to <label>"` badge on `AdjacentPageCard`). On `finishTransform()`, cancel local transform and run `transferTextLayersToPage(...)`.
3. **`koharu.exe` Shared Panel Fallback**:
   - Adds **`Move Selected Text -> Prev Page`** / **`Next Page`** buttons inside Plan 1's shared AGY Panel (works in `koharu.exe` immediately via `window.__TAURI_INTERNALS__.invoke`).

### 3.3 Canvas Pasteboard & Glass UI Harmony (`create_patched_exe.js` + `GlassSynchronizer.tsx` + `CanvasWorkspace.tsx`)

- Update `--workspace-background-rgb` under `data-glass='true'` in both `scripts/create_patched_exe.js` and `packages/koharu/components/app/GlassSynchronizer.tsx`:
  - Dark default (`aurora-slate`): `28 24 46` (soft frosted plum-indigo matching dark sidebars instead of pitch-black `11 7 24`).
  - Light default: `236 232 246`.
  - Optional `Pasteboard Tone` preset in Acrylic settings (`aurora-slate` `28 24 46` | `midnight-indigo` `20 17 36` | `neutral-graphite` `32 32 38`), persisted in `koharu_glass_settings`.
- Add a non-occluding `pointer-events-none` subtle radial edge vignette overlay (`z-5`, inner shadow softening the junction between the opaque WebGPU canvas and frosted top/bottom bars) inside `CanvasWorkspace.tsx` and `create_patched_exe.js`, strictly preserving `alphaMode = 'opaque'` and all `adversarial-glass.test.tsx` / `challenger-glass-theme.test.tsx` assertions.
