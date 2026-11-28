# Koharu Preview Clarity, Text Overlay & Drag, AGY Director UX, and Launcher Shutdown Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make adjacent page previews sharp with rendered text layers and live cross-page overlap, make dragging text onto an adjacent preview move the box and switch Koharu to that page, simplify the AGY Director panel, and ensure closing `koharu.exe` terminates its `node.exe` bridge process tree.

**Architecture:** Fix `KHRMANF\0` and `KHRRSRC\0` manifest/packet parsing across both `scripts/agy-bridge/koharu-overlay.js` and `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx`, render cached `prepare_canvas_page` text layers plus live drag-overlap ghosts on preview cards, wire capture-phase coordinate drag-and-drop into `PageRail` UI page switching, clarify `scripts/agy-bridge/panel.html` and `panel.js` around goal-based tasks without breaking DOM IDs, and enforce launcher process-tree ownership plus orphan-bridge cleanup in `scripts/agy-launcher/main.rs` and `scripts/agy-bridge/server.mjs`.

**Tech Stack:** Rust (`scripts/agy-launcher/main.rs`), Node.js ESM (`scripts/agy-bridge/`), Browser DOM overlay (`koharu-overlay.js`), TypeScript / React 19 / Vitest (`packages/koharu`), Windows Installer XML (`scripts/build_installers.js`).

**Spec:** User feedback session `2026-11-26` (sharp preview artwork, adjacent text rendering and cross-page overlap preview, drag text onto bottom preview to move text and switch page, clearer AGY Director UI, automatic `node.exe` shutdown when closing Koharu).

## Global Constraints

- Preserve existing `scripts/agy-bridge/panel.html` and `panel.js` element IDs (`#prepare-page-btn`, `#prepare-chapter-btn`, `#prepare-translate-btn`, `#fix-seam-btn`, `#scan-seams-btn`, `#move-layer-select`, `#move-prev-btn`, `#move-next-btn`, `#command-input`, `#send-command-btn`) and `ALLOWED_COMMANDS` allowlist invariants.
- Keep `0px` sharp corners (`borderRadius: '0px'` and `rounded-none`) on adjacent page preview cards and preserve non-overlap invariants (`prevBottom <= activeTop - gap`, `nextTop >= activeBottom + gap`).
- Keep `node.exe` hidden (`CREATE_NO_WINDOW`) on Windows and honor `KOHARU_AGY_KEEP_BRIDGE=1` when explicitly requested for shared/dev sessions.
- Rebuild `target/release/koharu.exe`, `target/release/koharu-app.exe`, `dist/koharu-custom/`, and `dist/Koharu Custom_0.83.5_x64-setup.exe` after all edits, and run `node --test`, `tsc --noEmit`, `oxlint`, `vitest run`, and `next build`.

## Review Focus

- `KHRMANF\0` / `KHRRSRC\0` packets encoded with `u32` or `u64` little-endian lengths or prefixed by a 64-byte ASCII `content_id` fail strict postcard `0x40` offset assumptions and silently degrade previews to blurry thumbnails; decoder tests must pin both LE and varint layouts plus raw image signature scanning.
- When `koharu-app.exe` uses WebGPU `<canvas>` capture (`setPointerCapture`), `pointerdown` `e.target` hits `<canvas>` instead of `[data-element]`; drag detection must hit-test page-space text frames directly and track `pointermove`/`pointerup` on `window` in capture phase.
- Dropping a text box onto `#koharu-exe-adjacent-next` while Koharu commits its own `pointerup` `set_geometry` races `delete_layers`; transfer must snapshot source text/style before drop, let React settle, create and populate the target box atomically, delete the source box, then click `PageRail` to switch pages visually.
- Leftover orphan `node.exe` on port `17420` from prior runs or `.bat` scripts previously caused `main.rs` to set `owned_bridge = None`, leaving stale overlay scripts loaded and `node.exe` running after close; startup must evict stale un-owned bridges when no sibling `koharu-app.exe` exists and kill the full process tree on exit.
- Reshaping `panel.html` cards and copy without synchronizing `panel.js` state indicators (such as selected layer preview or scope toggle) leaves duplicate or dead controls; every visible control must drive live state.

---

### Task 1: Crisp High-Res Packet Decoding (`KHRMANF\0` & `KHRRSRC\0`)

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js:660-896`
- Modify: `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx:82-238`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`
- Test: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`

**Interfaces:**
- Consumes: Tauri IPC `prepare_canvas_page`, `get_canvas_page_manifest`, `get_canvas_page_resource`, `get_thumbnail`
- Produces: `extractManifestResourceIds(manifestBytes: Uint8Array): string[]`, `decodeCanvasResourcePacket(bytes: Uint8Array): { kind: 'encoded' | 'rgba', ... } | null`, and `data-preview-source="highres" | "thumbnail"` attribute on card `<img>`

- [ ] **Step 1: Write failing tests for LE32/LE64/content-id-prefixed `KHRMANF\0` and `KHRRSRC\0` packets**

Add test cases in `scripts/agy-bridge/tests/overlay-contract.test.mjs` and `packages/koharu/tests/components/adjacent-page-transfer.test.tsx` where `KHRMANF\0` stores resource hashes with `u32` LE length (`0x40 0x00 0x00 0x00`), and `KHRRSRC\0` stores a 64-byte `content_id` before `image/webp` RIFF bytes or a `NativeRasterTile` LE32 RGBA buffer, asserting `data-preview-source="highres"` on the rendered `<img>`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
Expected: FAIL falling back to `get_thumbnail` / null decode on LE32 + `content_id` packets.

- [ ] **Step 3: Upgrade manifest and packet decoders in `koharu-overlay.js` and `AdjacentPagePreviewOverlay.tsx`**

Update `extractManifestResourceIds` to find bounded 64-char hex sequences regardless of varint vs LE32/LE64 length prefix, update `decodeCanvasResourcePacket` to scan `KHRRSRC\0` for direct PNG/RIFF-WEBP/JPEG magic containers and LE32/varint RGBA pixel tails (`width * height * 4` remaining bytes after optional `content_id`), allow non-64-char `layer.image` candidates when returned directly, and tag `img.setAttribute('data-preview-source', sourceKind)`.

- [ ] **Step 4: Run targeted tests to verify they pass**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs` and `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\adjacent-page-transfer.test.tsx`
Expected: PASS on all test cases.

---

### Task 2: Render Text Layers & Cross-Page Overlap Previews on Adjacent Cards

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js:1570-1850`
- Modify: `packages/koharu/components/editor/AdjacentPagePreviewOverlay.tsx:304-583`
- Modify: `packages/koharu/components/editor/CanvasWorkspace.tsx:800-835,1215-1230`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`
- Test: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`

**Interfaces:**
- Consumes: `preparedPagesCache` (populated from `prepare_canvas_page` or active cache) and active drag/edge text frame state
- Produces: Scaled text overlay layer (`[data-adjacent-text-layer]`) inside `#koharu-exe-adjacent-prev` / `next`, plus live cross-page overlap ghost (`[data-overlap-preview]`) whenever an active text layer extends past `y < 0` or `y + height > page.size.height` or hovers an adjacent card during drag

- [ ] **Step 1: Write failing tests for adjacent text rendering and cross-page overlap ghosting**

Add unit tests verifying:
1. Adjacent `next` preview card renders visible translated text layers (fallback to source text when untranslated) from `prepare_canvas_page` at scaled percentage bounds.
2. When an active text layer crosses the active page edge (`y + height > page.size.height`) or drags over the bottom preview card, a `[data-overlap-preview]` box renders inside the adjacent preview card showing the text where it overlaps/lands.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
Expected: FAIL (`[data-adjacent-text-layer]` and `[data-overlap-preview]` absent).

- [ ] **Step 3: Implement adjacent text layer rendering and overlap ghost projection**

Fetch/cache `prepare_canvas_page` summary pages alongside artwork loading in `koharu-overlay.js`, render scaled text chips with typography/rotation inside `ensureCardTextLayers(card, preparedPage, summary, scale)`, and render live overlap/drag-ghost boxes inside `prev`/`next` cards from both boundary-crossing layers and active drag coordinates. Expose matching `overlapPreview` prop in `AdjacentPagePreviewOverlay.tsx` and compute it during drag in `CanvasWorkspace.tsx`.

- [ ] **Step 4: Run targeted tests to verify they pass**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs` and `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run tests\components\adjacent-page-transfer.test.tsx`
Expected: PASS.

---

### Task 3: Fix Drag-Text-to-Adjacent-Page Drop & UI Page Switch in `koharu-overlay.js`

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js:1243-1293,1448-1545`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`

**Interfaces:**
- Consumes: `resolveActivePageRect(viewportEl, page)`, `deriveLayerFrameFromLayer(layer)`, `findPageRailArticle(summary, direction)`
- Produces: Capture-phase page-coordinate text hit-test + `window` drag tracking + atomic `moveLayerToAdjacentExe` that switches React UI via `PageRail` click

- [ ] **Step 1: Write failing test for canvas-coordinate text drag onto bottom preview card**

In `scripts/agy-bridge/tests/overlay-contract.test.mjs`, dispatch `pointerdown` directly on `<canvas>` (not `[data-element]`) inside a visible text layer's page bounds, drag onto `#koharu-exe-adjacent-next`, release `pointerup`, and assert `add_text_box` runs on page 2, `delete_layers` removes the box on page 1, AND the matching `PageRail` `<article draggable>` receives `.click()`.

- [ ] **Step 2: Run targeted test to verify it fails**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
Expected: FAIL because `pointerdown` without `[data-element]` treats the drag as pan and `moveLayerToAdjacentExe` does not click `PageRail`.

- [ ] **Step 3: Implement coordinate hit-test, capture tracking, and PageRail switch on drop**

Add `hitTestTextLayerAtClientPoint(viewportEl, page, clientX, clientY)` (with 8px tolerance and selected-layer priority), listen on `window` (`pointermove`, `pointerup`, `pointercancel`) in capture phase while dragging a text layer, check intersection of pointer or dragged box bbox against adjacent cards, snapshot source text/style cleanly, settle past React's `pointerup` frame before deleting source layer, and switch UI page via `findPageRailArticle(targetSummary, direction)?.click()` plus `select_page` and `refresh_ui`.

- [ ] **Step 4: Run targeted tests to verify they pass**

Run: `node --test scripts/agy-bridge/tests/overlay-contract.test.mjs`
Expected: PASS.

---

### Task 4: Clarify and Streamline `AGY Director` Panel UI

**Files:**
- Modify: `scripts/agy-bridge/panel.html:444-505`
- Modify: `scripts/agy-bridge/panel.js:630-740,940-1030`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs` / `scripts/agy-bridge/tests/server.test.mjs`

**Interfaces:**
- Preserves IDs: `#agy-model-select`, `#agy-thought-select`, `#prepare-page-btn`, `#prepare-chapter-btn`, `#prepare-translate-btn`, `#fix-seam-btn`, `#scan-seams-btn`, `#move-layer-select`, `#move-prev-btn`, `#move-next-btn`, `#command-input`, `#send-command-btn`

- [ ] **Step 1: Write failing contract assertion for streamlined Director scope & quick chips**

Verify `panel.html` contains plain-language section copy, scope selector (`#director-scope-select` or scope toggle driving `#prepare-page-btn` / `#prepare-chapter-btn` / `#prepare-translate-btn`), `#selected-layer-banner` feedback, and clickable chat starter chips (`.chat-chip`), while retaining every legacy button/select ID.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/agy-bridge/tests/server.test.mjs`
Expected: FAIL before panel markup updates.

- [ ] **Step 3: Redesign `tab-director` in `panel.html` and wire helpers in `panel.js`**

Restructure `tab-director` into three clear cards:
1. **1. Auto Translate (AGY)** with concise 1-line explanation, Model/Thought row, `[This Page | Whole Chapter]` scope toggle, primary **`Prepare & Translate`** button (`#prepare-translate-btn`), and subtle **`Tags Only`** secondary action (retaining `#prepare-page-btn` and `#prepare-chapter-btn` wired to `runPrepareScope`).
2. **2. Cut-Off Bubbles & Move Text** with plain-English hint, `Fix Cut-Off Seam` / `Scan Chapter` buttons, auto-synced `#selected-layer-banner` readout, and `Move to Prev` / `Move to Next`.
3. **3. Batch Edit Chat** with 3 one-click starter chips (`Fix OCR`, `Bigger Shout`, `Match Fonts`) filling `#command-input` cleanly.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test scripts/agy-bridge/tests/server.test.mjs scripts/agy-bridge/tests/overlay-contract.test.mjs`
Expected: PASS.

---

### Task 5: Close `node.exe` Bridge Tree Unconditionally on Koharu Exit

**Files:**
- Modify: `scripts/agy-bridge/server.mjs:235-275,520-564`
- Modify: `scripts/agy-launcher/main.rs:175-215,303-468`
- Test: `scripts/agy-launcher/launcher.test.mjs`
- Test: `scripts/agy-bridge/tests/server.test.mjs`

**Interfaces:**
- Produces: `GET /health` JSON `{ ok, version, port, pid, assetsDir }`
- Produces: Launcher startup eviction of stale un-owned bridges (when `!keep_bridge` and no sibling `koharu-app.exe` runs) plus Job Object + `/api/shutdown` + `taskkill /F /T /PID` teardown on exit

- [ ] **Step 1: Write failing tests for `/health` `pid` field and stale orphan bridge replacement + process-tree teardown**

Update `scripts/agy-bridge/tests/server.test.mjs` to assert `GET /health` returns numeric `pid`. Update `scripts/agy-launcher/launcher.test.mjs` with a test starting an un-owned stub bridge process on the test port BEFORE launching `koharu.exe`, asserting `koharu.exe` shuts down or replaces the stale bridge when `koharu-app.exe` exits so `/health` fails afterward.

- [ ] **Step 2: Run launcher and server tests to verify the new cases fail**

Run: `node --test scripts/agy-bridge/tests/server.test.mjs scripts/agy-launcher/launcher.test.mjs`
Expected: FAIL because `GET /health` lacks `pid` and `main.rs` skips owning an existing bridge (`owned_bridge = None`).

- [ ] **Step 3: Implement `pid` health reporting, watchdog exit, and Win32 teardown**

1. In `scripts/agy-bridge/server.mjs`: include `pid: process.pid` and `assetsDir` in `GET /health`; force `setTimeout(() => process.exit(0), 100).unref()` inside `/api/shutdown`; if `KOHARU_HOST_APP_PID` is set, poll every `1500ms` and gracefully shut down if that host PID disappears.
2. In `scripts/agy-launcher/main.rs`: when `!keep_bridge`, if `is_bridge_healthy(port)` is true on startup and no sibling `koharu-app.exe` process is running, extract `pid` from `GET /health` and terminate the stale bridge process before spawning a fresh Job-Object-owned `node.exe`; after `app_child.wait()`, send `POST /api/shutdown`, wait up to `1200ms`, then fall back to `owned.child.kill()` plus hidden `taskkill /F /T /PID <pid>` so no `node.exe` or `agy` child survives.

- [ ] **Step 4: Rebuild launcher, custom EXE, installer, and run full verification**

Run:
- `node --test scripts\agy-bridge\tests\*.test.mjs scripts\agy-launcher\launcher.test.mjs`
- `node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit`
- `node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu`
- `Push-Location packages\koharu; node ..\..\node_modules\vitest\vitest.mjs run; Pop-Location`
- `node node_modules\next\dist\bin\next build packages\koharu --webpack`
- `node scripts\build_installers.js custom`
- `node scripts\inspect_embedded.js`
Expected: All suites exit 0 with 0 failures and refreshed artifacts in `target/release/koharu.exe`, `target/release/koharu-app.exe`, and `dist/Koharu Custom_0.83.5_x64-setup.exe`.
