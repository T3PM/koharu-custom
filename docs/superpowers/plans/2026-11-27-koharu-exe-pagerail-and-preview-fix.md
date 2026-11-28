# Koharu EXE PageRail Padding & Variant-0 Cleanup Preview Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix left `#pages` sidebar spacing, card separation, and footer clearance in the patched desktop `.exe` (`koharu-app.exe`), and decode Koharu `0.83.5`'s real `KHRMANF\0` v4 + `KHRRSRC\0` v3 `variant 0` (`RgbaRaster`) `Cleanup` packets so edited adjacent page previews render accurately in both `koharu-app.exe` and `packages/koharu`.

**Architecture:** `koharu-app.exe` serves frozen Next.js chunks (`0e6p12gu2b7o5.js`, `06xec65nrvc7b.js`) from `koharu.exe.orig` layered with runtime CSS in `scripts/create_patched_exe.js` and `scripts/agy-bridge/koharu-overlay.js`. Replicating React-side fixes inside `PageRail.tsx` does not alter `.exe` UI, and `koharu.exe.orig`'s `KHRRSRC\0` `variant 0` encoder omits inline `(width, height)`, relying on `(width, height)` stored in `KHRMANF\0` resource entries. Therefore we align `scripts/create_patched_exe.js` styles to the frozen `74px` virtualizer DOM, pass manifest `(width, height)` metadata into `variant 0` decoding in both `koharu-overlay.js` and `packages/koharu/lib/page-composite.ts`, pin tests against exact binary layouts, and rebuild `Koharu Custom`.

**Tech Stack:** Node.js (`node:test`), TypeScript, Next.js (`webpack` static export), Vitest, Playwright (headless Chromium), Tauri desktop `.exe` binary patcher (`create_patched_exe.js`, `build_installers.js`).

**Spec:** Address the two verified gaps reported against `Koharu Custom` desktop `.exe` (`11/26/2026`):
1. Left sidebar (`#pages`) inside `koharu-app.exe` needs bottom scroll clearance, card spacing within the frozen `74px` (`estimateSize: () => 72, gap: 2`) virtualizer pitch, and a bordered padded footer.
2. Adjacent page previews (`koharu-overlay.js` and `packages/koharu/lib/page-composite.ts`) must composite `Cleanup`/`Paint` (`KHRRSRC\0` `variant === 0` raw RGBA) using dimensions from `KHRMANF\0` v4 without `layersVar.value * 90` scan overshoot or incomplete-layer cache poisoning.

## Global Constraints

- Preserve frozen binary compatibility with `target/release/koharu.exe.orig` (`0.83.5`): do not alter user files in `%USERPROFILE%\.koharu-custom`.
- Binary encoders in `koharu.exe.orig` define the wire format:
  - `KHRMANF\0` v4 resource entry `kind === 1` encodes `32B raw hash` + `0x01` + `varint(w)` + `varint(h)` + `varint(sz)` (`kind === 0` omits `(w, h)`).
  - `KHRRSRC\0` v3 `variant === 0` (`RgbaRaster`) encodes `"KHRRSRC\0"` + `varint(3)` + `0x00` + `32B raw hash` + `varint(pixelLen)` + `pixelLen` RGBA bytes (`width * height * 4`), with zero width/height bytes inside `KHRRSRC\0`.
- Keep changes DRY/YAGNI between `scripts/agy-bridge/koharu-overlay.js` and `packages/koharu/lib/page-composite.ts`; every claim of passing requires running checks after the final edit.
- All command paths use repository root `c:\Users\sakae\koharu`.

## Review Focus

1. **Manifest layer-stride overshoot (`layersVar.value * 90`) on `KHRMANF\0` v4:** When `layersVar.value >= 1` and serialized layers average `< 90` bytes (`raster` ~86B, `group` <60B), scanning from `layersVar.nextOffset + layersVar.value * 90` skips past the resource vector header and loses `(width, height)` needed for `variant 0` decoding (pinned by Task 1 & Task 2 binary fixture tests with compact layers <70B/layer).
2. **`KHRRSRC\0` v3 `variant === 0` raw RGBA without inline dimensions + incomplete-composite cache poisoning:** When `Cleanup` is `variant 0`, omitting manifest `(width, height)` causes `decodeCanvasResourcePacket` to return `null`; if `tryLoadHighResPageUrl` still caches `[Original artwork]` under `visualCacheKey` containing `cleanupHash`, future checks serve raw artwork indefinitely (pinned by Task 1 & Task 2 `variant 0` + failed-raster cache-guard tests).
3. **Frozen `0e6p12gu2b7o5.js` `PageRail` card overflow (`~78px` in `74px` slot) and clipped scroll-end against unbordered footer:** Adding `1px` card border to `h-16` (`64px`) + `p-1.5` (`12px`) inside `translateY(idx * 74px)` overlaps adjacent cards and crowds `footer.mt-auto.shrink-0`; CSS overrides in `create_patched_exe.js` must fit cards comfortably under `74px`, preserve chapter-list card margins, separate the footer with a hairline border and bottom padding, and clear the scroll-area viewport/content bottom (pinned by Task 3 Playwright DOM geometry test matching exact frozen `0e6p12gu2b7o5.js` classes).
4. **Stale `highResRetryAfter` throttle after `project.revision` change:** Falling back once to `get_thumbnail` during rapid OCR/edit ticks sets an `8000ms` retry cooldown in `highResRetryAfter`, blocking updated composites even when `currentProjectRevision` increments unless `projectRevision !== currentProjectRevision` supersedes the cooldown (pinned by Task 1 revision-bust test).
5. **Dual-runtime + installer drift (`koharu-overlay.js` / `lib/page-composite.ts` / `dist/koharu-custom`):** Updating only React source or `target/release/koharu-app.exe` without updating `dist/koharu-custom` and prompting/installing `Koharu Custom` leaves the user's running `.exe` unchanged (pinned by Task 4 full rebuild, `inspect_embedded.js`, `build_installers.js custom`, and installed-artifact hash check).

---

### Task 1: Decode `KHRMANF\0` v4 Metadata & `KHRRSRC\0` v3 `variant 0` Raw RGBA + Cache Guard in `koharu-overlay.js`

**Files:**
- Modify: `scripts/agy-bridge/koharu-overlay.js:696-863`, `1187-1286`
- Test: `scripts/agy-bridge/tests/overlay-contract.test.mjs`

**Interfaces:**
- Produces in `scripts/agy-bridge/koharu-overlay.js` IIFE scope:
  - `readManifestResourceVectorAt(bytes, startOffset) -> Array<{ id: string, kind: number, width: number, height: number, area: number, byteSize: number }> | null`
  - `findManifestResourceSearchBounds(bytes) -> { exactOffset: number | null, minOffset: number }`
  - `extractManifestResourceMetadata(manifestBytes, expectedIds) -> { ids: string[], dimensionsById: Map<string, { width: number, height: number }> }`
  - `extractManifestResourceIds(manifestBytes) -> string[]`
  - `decodeCanvasResourcePacket(bytes, dimensionsHint) -> { kind: 'encoded', mimeType: string, bytes: Uint8Array } | { kind: 'rgba', width: number, height: number, pixels: Uint8Array } | null`
  - `fetchDecodedOverlayResource(pageId, revision, resourceId, dimensionsHint)`

- [ ] **Step 1: Write the failing test in `scripts/agy-bridge/tests/overlay-contract.test.mjs`**

Append a new `test('koharu-overlay.js decodes compiled KHRMANF v4 (<90B/layer) + KHRRSRC v3 variant=0 Cleanup RGBA using manifest dimensions and avoids partial cache poison', ...)` that:
1. Builds a compiled `KHRMANF\0` v4 buffer with `layersCount = 2`, two compact synthetic layer stubs totaling `100` bytes (`50` bytes/layer < `90` bytes, ensuring `layersVar.value * 90` would overshoot!), followed by a 2-entry resource vector ending cleanly at EOF:
   - `artHash` (`'aa'.repeat(32)`), `kind = 1`, `w = 4`, `h = 4`, `sz = pngBytes.length`
   - `cleanupHash` (`'bb'.repeat(32)`), `kind = 1`, `w = 4`, `h = 4`, `sz = 64`
2. Builds `artPacket` as `KHRRSRC\0` v3 `variant = 1` (`EncodedRaster` 1x1 valid PNG) and `cleanupPacket` as exact `fn2` `KHRRSRC\0` v3 `variant = 0`:
   `[...'KHRRSRC\0', 0x03, 0x00, ...Buffer.from(cleanupHash, 'hex'), 64, ...rgbaBytes(4x4 solid green 0,220,90,255)]` (no width/height bytes inside `cleanupPacket`).
3. Mocks `prepare_canvas_page` for `p2` with `artwork` (`artHash`) + visible `raster` (`cleanupHash`) and asserts:
   - `drawOrder` draws artwork first, then decoded `rgba` `Cleanup` canvas (`putImageData` called with `width = 4, height = 4` and green pixel `[0, 220, 90, 255]`), and `nextImg.getAttribute('data-preview-source') === 'highres'`.
4. Tests Review Focus #2 & #4 in the same or paired test: if `get_canvas_page_resource` initially fails for `cleanupHash` at `projectRevision = 1`, `p2` falls back/omits `visualCacheKey` poisoning, and when `projectRevision` advances to `2` (`highResRetryAfter` still within `8000ms`), `cleanupHash` resolves immediately on the next tick and updates `nextImg.src`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\overlay-contract.test.mjs`
Expected: FAIL — `cleanup` packet is skipped (`decodeCanvasResourcePacket` returns `null` for `variant 0`, `layers * 90` overshoots manifest resource table, only 1 layer draws).

- [ ] **Step 3: Implement manifest metadata extraction, `variant 0` decoding, and cache guards in `scripts/agy-bridge/koharu-overlay.js`**

Update `scripts/agy-bridge/koharu-overlay.js`:
1. In `readManifestResourceVectorAt` (`696-728`), preserve `width: w.value`, `height: h.value` for `kind === 1` (and `0` for `kind === 0`) alongside `id`, `kind`, `area`, `byteSize`.
2. In `findManifestResourceSearchBounds` (`730-758`), replace `layersVar.value * 90` with conservative `Math.min(bytes.length, layersVar.nextOffset + layersVar.value * 40)` (while allowing `extractManifestResourceMetadata` to fall back down to `layersVar.nextOffset` if needed).
3. Add `extractManifestResourceMetadata(manifestBytes, expectedIds)`:
   - Collect valid `readManifestResourceVectorAt(manifestBytes, pos)` matches (ending cleanly at `pos === manifestBytes.length`). If multiple candidates exist, select the one intersecting the most `expectedIds`, otherwise earliest match.
   - Build `dimensionsById` (`Map`) mapping each `kind === 1` `id` to `{ width, height }`, plus sorted `ids` (`kind === 1` largest area first, then `kind === 0` and ASCII 64-hex fallback). Keep `extractManifestResourceIds(manifestBytes)` returning `extractManifestResourceMetadata(manifestBytes).ids`.
4. Extend `decodeCanvasResourcePacket(bytes, dimensionsHint)` (`823-862`) for `variant === 0`:
   - Verify `ver.nextOffset + 33 < bytes.length` and `readPostcardVarint(bytes, ver.nextOffset + 33, { canonical: true })` yields `pixelLen` where `pixelLen.value > 0 && pixelLen.value % 4 === 0 && pixelLen.nextOffset + pixelLen.value === bytes.length`.
   - Resolve `{ width, height }` matching `width * height * 4 === pixelLen.value` in priority order: `dimensionsHint.manifest`, then integer `dimensionsHint.frame`, then `dimensionsHint.pageSize`. Return `{ kind: 'rgba', width, height, pixels }` or `null`.
5. Update `fetchDecodedOverlayResource(pageId, revision, resourceId, dimensionsHint)` and `tryLoadHighResPageUrl(summary)` (`1187-1273`):
   - Pass `{ manifest: manifestMeta.dimensionsById.get(spec.imageId) || null, frame: spec.frame, pageSize: prepared.page.size }` into `fetchDecodedOverlayResource`.
   - Track `hadMissingVisualLayer` when any visible spec with `spec.imageId` fails to decode; only write `thumbnailUrlCache.set(visualCacheKey, entry)` if `!hadMissingVisualLayer`.
6. Update `isThumbEntryStale(cached, summary)` (`1277-1286`):
   - Check `if ((cached.projectRevision || 0) !== currentProjectRevision) return true` BEFORE checking `cached.source !== 'highres'` so edits immediately invalidate fallback `'thumbnail'` retries without waiting 8000ms.

- [ ] **Step 4: Run test suite to verify it passes**

Run: `node --test scripts\agy-bridge\tests\overlay-contract.test.mjs`
Expected: PASS (all tests including new `variant 0` + `<90B/layer` + cache-guard cases pass with 0 failures).

- [ ] **Step 5: Commit**

```bash
git add scripts/agy-bridge/koharu-overlay.js scripts/agy-bridge/tests/overlay-contract.test.mjs
git commit -m "fix(overlay): decode KHRRSRC v3 variant 0 RGBA via KHRMANF v4 dimensions"
```

---

### Task 2: Mirror `KHRMANF\0` v4 Bounds & `KHRRSRC\0` v3 `variant 0` Decoding + Real Binary Fixtures in `packages/koharu`

**Files:**
- Modify: `packages/koharu/lib/page-composite.ts:116-224`, `249-427`, `742-785`
- Modify: `packages/koharu/tests/lib/page-composite.test.ts`
- Modify: `packages/koharu/tests/components/adjacent-page-transfer.test.tsx:696-722`, `856-881`

**Interfaces:**
- Produces in `packages/koharu/lib/page-composite.ts`:
  - `ResourceDimensionsHint = { manifest?: { width: number; height: number } | null; frame?: { width: number; height: number } | null; pageSize?: { width: number; height: number } | null }`
  - `extractManifestResourceMetadata(manifestBytes: Uint8Array, expectedIds?: Iterable<string>): { ids: string[]; dimensionsById: Map<string, { width: number; height: number }> }`
  - `decodeCanvasResourcePacket(bytes: Uint8Array, dimensionsHint?: ResourceDimensionsHint | null): DecodedResource | null`
  - `loadPreparedPageComposite(...) -> Promise<string | null>`: remains backwards-compatible for existing callers, throwing `Error('Incomplete composite: missing visual layer resource')` if a visible non-artwork (`raster`/`image`) layer with a non-null `imageId` fails to decode after `artwork` loaded, preventing React Query (`staleTime: Infinity`) from permanently caching an uncleaned page under its visual signature key.

- [ ] **Step 1: Write failing tests in `packages/koharu/tests/lib/page-composite.test.ts` and `packages/koharu/tests/components/adjacent-page-transfer.test.tsx`**

1. In `packages/koharu/tests/lib/page-composite.test.ts`:
   Add a test `decodes compiled KHRMANF v4 (<90B/layer) + KHRRSRC v3 variant=0 Cleanup RGBA using manifest dimensions` with compact synthetic layers (`<90B/layer`), `variant 1` PNG artwork (`11`.repeat(32)), and `variant 0` raw `4x4` green RGBA `Cleanup` (`0x03, 0x00, 32B id, varint(64), RGBA`) asserting `putImageData` receives green RGBA `[0, 220, 90, 255]` and `drawImage` composites artwork then cleanup.
   Also add a test asserting that when a visible `raster` resource returns `null` while `artwork` succeeds, `loadPreparedPageComposite` rejects with `/Incomplete composite/` so React Query falls back instead of poisoning `staleTime: Infinity`.
2. In `packages/koharu/tests/components/adjacent-page-transfer.test.tsx` (`696-722`, `856-881`):
   Add/update `Cleanup` mock packets to use real compiled `KHRMANF\0` v4 (`kind = 1` `(w, h)` for both `artwork` and `cleanupHash`) and real `KHRRSRC\0` v3 `variant 0` raw RGBA (`0x03, 0x00, 32B id, varint(pixelLen), pixels`) alongside existing `variant 1` coverage.

- [ ] **Step 2: Run Vitest tests to verify they fail**

Run: `node node_modules\vitest\vitest.mjs run --root packages\koharu tests\lib\page-composite.test.ts tests\components\adjacent-page-transfer.test.tsx`
Expected: FAIL — `decodeCanvasResourcePacket` does not handle `variant 0`, `layers * 90` skips manifest table, and missing raster does not guard cache.

- [ ] **Step 3: Implement `KHRMANF\0` v4 metadata lookup, `variant 0` decoding, and incomplete-raster guard in `packages/koharu/lib/page-composite.ts`**

Update `packages/koharu/lib/page-composite.ts`:
1. Mirror `readManifestResourceVectorAt`, `findManifestResourceSearchBounds` (`* 40` conservative lower bound + fallback to `layersVar.nextOffset`), and `extractManifestResourceMetadata(manifestBytes, expectedIds)` (`dimensionsById` Map for `kind === 1`).
2. Update `decodeCanvasResourcePacket(bytes, dimensionsHint)` to handle `KHRRSRC\0` v3 `variant === 0` (`0x00 + 32B id + varint(pixelLen) + rawRGBA`) using `dimensionsHint.manifest`, then `dimensionsHint.frame`, then `dimensionsHint.pageSize` where `width * height * 4 === pixelLen.value`.
3. In `loadPreparedPageComposite`, forward `{ manifest: manifestMeta.dimensionsById.get(spec.imageId), frame: spec.frame, pageSize: preparedPage.size }` when fetching each layer's resource; if a visible non-artwork (`raster`/`image`) spec with `spec.imageId` fails to decode while `artwork` succeeded, throw `new Error('Incomplete composite: missing visual layer resource')` (updating `PageRail.tsx` / `AdjacentPagePreviewOverlay.tsx` query functions if needed — note both already handle query errors/nulls and fall back to thumbnail while retrying later instead of poisoning `staleTime: Infinity`). Verify call sites in `PageRail.tsx` & `AdjacentPagePreviewOverlay.tsx` allow error fallback cleanly to thumbnail without unhandled rejection!

- [ ] **Step 4: Run Vitest tests to verify they pass**

Run: `node node_modules\vitest\vitest.mjs run --root packages\koharu tests\lib\page-composite.test.ts tests\components\adjacent-page-transfer.test.tsx tests\components\ui-fixes.test.tsx`
Expected: PASS (0 failed, 0 skipped).

- [ ] **Step 5: Commit**

```bash
git add packages/koharu/lib/page-composite.ts packages/koharu/tests/lib/page-composite.test.ts packages/koharu/tests/components/adjacent-page-transfer.test.tsx
git commit -m "fix(composite): decode KHRRSRC v3 variant 0 RGBA via KHRMANF v4 dimensions"
```

---

### Task 3: Fix Left `#pages` Sidebar Padding, Frozen `74px` Virtualizer Card Fit & Footer Separator in `scripts/create_patched_exe.js`

**Files:**
- Modify: `scripts/create_patched_exe.js:255-323`
- Create: `scripts/agy-bridge/tests/patched-exe-css.test.mjs`

**Interfaces:**
- Produces in `scripts/create_patched_exe.js`: updated `<style id="koharu-acrylic-styles">` CSS rules scoped to `:root[data-glass='true'] #pages ...` matching the frozen DOM in `0e6p12gu2b7o5.js` + `06xec65nrvc7b.js`:
  - `#pages aside:not(aside aside)`
  - `#pages aside [data-slot="scroll-area"]` (`margin-bottom: 6px !important;`)
  - `#pages aside [data-slot="scroll-area-viewport"]` (`padding: 8px 8px 18px 8px !important; box-sizing: border-box !important;`)
  - `#pages aside [data-slot="scroll-area-content"]` (`padding-bottom: 18px !important; box-sizing: border-box !important;`)
  - `#pages aside [data-index] > article[draggable]` (`grid-template-columns: 42px minmax(0, 1fr) !important; padding: 5px 8px !important; gap: 8px !important; margin-inline: 2px !important; margin-block: 0 !important; box-sizing: border-box !important;`) and thumbnail wrapper (`width: 42px !important; height: 54px !important;`) so card height `<= 68px` inside frozen `74px` row pitch (`>= 6px` gap between consecutive cards).
  - `#pages aside > div.mt-auto.shrink-0` (`border-top: 1px solid var(--glass-hairline) !important; padding: 10px 10px 14px 10px !important; margin-top: 2px !important;`)
  - Non-virtualized chapter list cards (`#pages aside article[draggable]:not([data-index] > article[draggable])`) retain `margin-block: 4px !important; margin-inline: 4px !important;`.

- [ ] **Step 1: Write the failing Playwright DOM geometry test `scripts/agy-bridge/tests/patched-exe-css.test.mjs`**

Create `scripts/agy-bridge/tests/patched-exe-css.test.mjs` using `node:test`, `node:assert/strict`, and `playwright` (`chromium.launch`):
1. Reads `scripts/create_patched_exe.js` and extracts the `<style id="koharu-acrylic-styles">...</style>` block verbatim (using a helper checking `match(/<style id="koharu-acrylic-styles">([\s\S]*?)<\/style>/)`).
2. Launches headless Chromium on an HTML page with `:root[data-glass="true"]`, viewport `1280x760`, embedding the extracted `<style id="koharu-acrylic-styles">` plus minimal utility classes matching frozen `0e6p12gu2b7o5.js` (`px-1.5 py-1.5`, `grid-cols-[48px_minmax(0,1fr)] gap-2.5 rounded-xl p-1.5`, `h-16 w-12`, `mt-auto flex shrink-0 items-center gap-2 px-2 py-2`, `min-h-0 flex-1`, `relative w-full`, `absolute top-0 left-0 w-full`, etc.) and exact DOM markup from `0e6p12gu2b7o5.js` + `06xec65nrvc7b.js` with `15` virtualized rows at `translateY(i * 74px)` (`height: 15 * 74 - 2px`).
3. Asserts in Chromium `getComputedStyle` & `getBoundingClientRect()`:
   - Every consecutive visible virtualized `article[draggable]` satisfies `nextBox.top - prevBox.bottom >= 4` (no vertical touching or `-4px` overlap).
   - Footer element (`#pages aside > div.mt-auto.shrink-0`) has `parseFloat(borderTopWidth) >= 1` and `parseFloat(paddingBottom) >= 12`.
   - Scroll viewport (`[data-slot="scroll-area-viewport"]`) bottom (`scrollViewportRect.bottom`) sits above footer top (`footerRect.top >= scrollViewportRect.bottom + 4`).
   - When scrolled to `scrollHeight`, `[data-slot="scroll-area-content"]` bottom minus last card (`index=14`) bottom is `>= 14px` (bottom padding clearance at scroll end).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts\agy-bridge\tests\patched-exe-css.test.mjs`
Expected: FAIL — extracted `<style id="koharu-acrylic-styles">` currently gives `nextBox.top - prevBox.bottom <= 0`, footer `borderTopWidth` = `0px`, and bottom clearance `< 14px`.

- [ ] **Step 3: Update `<style id="koharu-acrylic-styles">` in `scripts/create_patched_exe.js`**

Add the targeted `#pages aside` scroll-area viewport/content bottom padding, virtualized card `42x54` / `5px 8px` sizing, chapter-card margin, and `#pages aside > div.mt-auto.shrink-0` footer `border-top` + `padding: 10px 10px 14px 10px` rules inside `<style id="koharu-acrylic-styles">` in `scripts/create_patched_exe.js` right after lines `255-323`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts\agy-bridge\tests\patched-exe-css.test.mjs`
Expected: PASS — all Playwright geometry and computed-style assertions pass cleanly.

- [ ] **Step 5: Commit**

```bash
git add scripts/create_patched_exe.js scripts/agy-bridge/tests/patched-exe-css.test.mjs
git commit -m "fix(exe-ui): add PageRail bottom padding, footer divider, and card fit in create_patched_exe"
```

---

### Task 4: Full Verification Gate, EXE Patch, Custom Installer Build & Installed Parity Check

**Files:**
- Rebuild: `packages/koharu/out` (gitignored), `target/release/koharu-app.exe` (gitignored), `dist/koharu-custom/` (gitignored), `dist/Koharu Custom_0.83.5_x64-setup.exe` (gitignored)

- [ ] **Step 1: Run full static & unit test checks from repo root**

Run:
```powershell
node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit; `
node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu; `
node node_modules\vitest\vitest.mjs run --root packages\koharu; `
node --test scripts\agy-bridge\tests\*.test.mjs; `
node --test scripts\agy-launcher\launcher.test.mjs
```
Expected: `tsc` exit 0; `oxlint` 0 warnings / 0 errors; `vitest` all files/tests pass; all `agy-bridge` tests (including `overlay-contract.test.mjs` and `patched-exe-css.test.mjs`) pass; `launcher.test.mjs` passes.

- [ ] **Step 2: Rebuild Next static export, patch `.exe`, inspect `.patch` HTML, and build `Koharu Custom` installer**

Run:
```powershell
node node_modules\next\dist\bin\next build packages\koharu --webpack && `
node scripts\create_patched_exe.js && `
node scripts\inspect_embedded.js && `
node scripts\build_installers.js custom
```
Expected:
- `next build` exits 0 (`packages/koharu/out` updated).
- `create_patched_exe.js` patches `target/release/koharu-app.exe` and copies `agy-bridge/koharu-overlay.js`.
- `inspect_embedded.js` confirms `.patch` section contains updated `#pages` CSS + `koharu-acrylic-runtime` + `koharu-agy-loader`.
- `build_installers.js custom` produces `dist/koharu-custom/` and `dist/Koharu Custom_0.83.5_x64-setup.exe`.

- [ ] **Step 3: Verify SHA-256 parity between built artifacts and `dist/koharu-custom`**

Run:
```powershell
Get-FileHash target\release\koharu-app.exe, dist\koharu-custom\koharu-app.exe, scripts\agy-bridge\koharu-overlay.js, dist\koharu-custom\agy-bridge\koharu-overlay.js -Algorithm SHA256 | Format-Table -AutoSize
```
Expected: `target\release\koharu-app.exe` hash equals `dist\koharu-custom\koharu-app.exe`, and `scripts\agy-bridge\koharu-overlay.js` hash equals `dist\koharu-custom\agy-bridge\koharu-overlay.js`.

- [ ] **Step 4: Install / update user's `Koharu Custom` desktop installation (after closing running Koharu processes)**

Ask user confirmation before modifying `%LOCALAPPDATA%\Koharu Custom` (or run `dist\Koharu Custom_0.83.5_x64-setup.exe /S` once Koharu is closed), then re-check SHA-256 against `C:\Users\sakae\AppData\Local\Koharu Custom\koharu-app.exe` and `C:\Users\sakae\AppData\Local\Koharu Custom\agy-bridge\koharu-overlay.js` and visually verify in the live desktop app:
1. `#pages` cards (`1.webp..12.webp`) have clear spacing, bottom scroll padding, and bordered padded footer.
2. Navigating to `5.webp` shows `↓ 6.webp` with cleaned white speech bubbles (`Cleanup` `variant 0`) matching `6.webp`'s edited state.

---

## Plan Self-Review Checklist (Completed)
- **Spec coverage:** Left sidebar bottom padding/card fit/footer divider -> Task 3 & Task 4; next-page preview edited `Cleanup` (`variant 0` + `KHRMANF\0` v4 bounds + cache guard + `projectRevision` retry bust) -> Task 1, Task 2 & Task 4; dual runtime + installer parity -> Task 1, Task 2 & Task 4.
- **Step scan:** Every step specifies exact files, function signatures, binary byte formats, commands, and pass conditions (`TBD`/vague placeholders avoided).
- **Type consistency:** `readManifestResourceVectorAt`, `findManifestResourceSearchBounds`, `extractManifestResourceMetadata`, `extractManifestResourceIds`, and `decodeCanvasResourcePacket(bytes, dimensionsHint)` align identically across Tasks 1 and 2.
- **Review Focus coverage:** All 5 high-risk failure modes are explicitly pinned by tests in Tasks 1, 2, 3, and hash/build checks in Task 4.
