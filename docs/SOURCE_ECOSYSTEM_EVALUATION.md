# Manga Source Ecosystem Evaluation & Selection (`R1`)

> **Status**: Architecture Evaluation & Selection Record (Milestone M1)  
> **Target Application**: Koharu (`c:\Users\sakae\koharu`, dual-licensed `MIT OR Apache-2.0`)  
> **Selected Architecture**: **HaruNeko-Inspired TypeScript Connector Architecture**

---

## 1. Executive Summary

This document evaluates three open-source manga source and downloader ecosystems—**Suwayomi** (`Suwayomi/Suwayomi-Server`), **FMD2** (`dazedcat19/FMD2`), and **HaruNeko** (`manga-download/haruneko`)—to select the best-fitting, self-contained source acquisition architecture for **Koharu**.

**Decision**: Select a **clean-room, HaruNeko-inspired TypeScript Connector Architecture** implemented directly inside `packages/koharu/lib/sources/`.

**Why HaruNeko's Pattern Wins**:
1. **Native Stack & Self-Contained Execution**: HaruNeko's core connector abstractions (`DecoratableMangaScraper`, `MediaContainer`, `FetchProvider`, `ImageDirectoryExporter`) are pure TypeScript, compiling and executing inside Koharu's existing Next.js 16 + React 19 + TypeScript bundle with zero external companion servers, JVMs, or native helper executables.
2. **License Compatibility**: HaruNeko is dedicated to the public domain under **The Unlicense**, introducing zero copyleft conflict with Koharu's **`MIT OR Apache-2.0`** license—whereas FMD2 (`GPL-2.0`) is legally incompatible and Suwayomi (`MPL-2.0`) introduces file-level copyleft plus Android/JVM dependencies.
3. **1:1 Pipeline Format Fidelity**: Koharu translates raw raster pages (`PNG`, `JPEG`, `WebP`) grouped by `PageSummary.chapter` inside `.khrproj` directories. HaruNeko's image-directory model fetches raw page images directly without CBZ/PDF/EPUB archive round-trips. In Phase A without `crates/` (where no IPC command accepts WebView `Uint8Array` bytes directly into `koharu-scene`), `ChapterImportAdapter` bridges downloaded pages via frontend/local-project runtime state (or user-disk folder staging + `commands.importFolderAsProject`), while zero-picker native `.khrproj` byte ingestion requires Phase B `import_chapter_bytes`.
4. **Honest Boundary Scoping**: Because the current checkout lacks Rust source (`crates/`) and `target/release/koharu.exe` omits `plugin:fs`, `plugin:http`, `plugin:shell`, and `plugin:dialog`, the frontend engine runs cleanly in browser/WebView `fetch()` for CORS-enabled feeds, user-configured CORS relays, and deterministic test fixtures today, while keeping a clean transport and `DownloadedChapter` boundary ready for a native Rust `reqwest` + hidden `WebviewWindow` proxy and `import_chapter_bytes` command when `crates/` is available.

---

## 2. Koharu Target Runtime, Licensing & Constraints

Every candidate ecosystem must satisfy the verified architectural, binary, and legal constraints of `c:\Users\sakae\koharu`:

### 2.1 Application Stack (`packages/koharu/`)
- **Frontend Bundle**: Next.js `^16.3.8` configured with `output: 'export'` and `images: { unoptimized: true }` (`packages/koharu/next.config.ts:6-9`), producing a static client export in `packages/koharu/out/` (no Next.js Node server at runtime).
- **UI & State**: React `^19.3.0`, TypeScript `^7.0.2`, Zustand `^5.0.15`, TanStack Query `^5.104.0`, `i18next` `^26.4.2`, `@koharu/ui`, `@koharu/bridge` (`packages/koharu/package.json:14-52`).
- **Tooling**: `oxlint` `^1.86.0` and Vitest `^5.0.3` (`jsdom` environment).
- **Absent Frontend Libraries**: `packages/koharu/package.json` declares **no** HTTP client library (`axios`/`ofetch`), **no** ZIP/CBZ library (`jszip`/`fflate`), **no** HTML parser (`cheerio`), and **no** Lua or QuickJS sandbox.
- **Existing `fetch()` Pattern**: `packages/koharu/lib/translation.ts:91-127, 397, 421, 448, 475, 509` already issues browser `fetch()` calls guarded by `validateCustomEndpoint()` (blocking non-`http:`/`https:` schemes and cloud metadata IPs `169.254.*`, `metadata.google.internal`, `fd00:ec2::254`) and `sanitizeErrorMessage()` (redacting tokens/paths).

### 2.2 Binary & IPC Boundaries (`target/release/koharu.exe`, `packages/bridge/src/protocol.ts`)
- **`crates/` Absent**: Neither `crates/` nor `Cargo.toml` exists in `c:\Users\sakae\koharu`. All editable application code lives in `packages/koharu`, `packages/ui`, `packages/bridge`, `packages/docs`, and `scripts/`.
- **Prebuilt Desktop Host**: `target/release/koharu.exe` is a prebuilt Tauri v3 / CEF 152 binary. `scripts/create_patched_exe.js` only patches `/index.html` inside `target/release/koharu.exe.orig` and cannot recompile Rust or rebundle `_next/static/chunks/*`.
- **Compiled Tauri Plugins**: Binary inspection of `target/release/koharu.exe` confirms:
  - **Present**: `plugin:app`, `plugin:event`, `plugin:image`, `plugin:menu`, `plugin:opener`, `plugin:path`, `plugin:process`, `plugin:resources`, `plugin:tray`, `plugin:updater`, `plugin:webview`, `plugin:window`.
  - **Absent**: `plugin:fs`, `plugin:http`, `plugin:shell`, `plugin:dialog`.
- **Available Project/Import IPC (`packages/bridge/src/protocol.ts`)**:
  - `commands.createProject(name: string)` (`:42`)
  - `commands.openProject(path: string)` (`:43`)
  - `commands.import(source: "files" | "folder", chapter: string | null)` (`:46, 538`) — always invokes a native OS picker dialog in Rust.
  - `commands.importFolderAsProject(folderPath: string | null)` (`:92`) — accepts an explicit `folderPath` string or `null` for picker.
  - `commands.setPageChapter(page: EntityId, chapter: string | null)` (`:88`)
  - **Absent from IPC**: There is currently no `importBytes`, `importChapterBytes`, `httpFetch`, or `fetchWindowScript` command in `protocol.ts`.

### 2.3 Licensing & Legal Baseline
- **Dual License**: `LICENSE-MIT:1`, `LICENSE-APACHE:1`, and `packages/koharu/package.json:5` license Koharu under **`MIT OR Apache-2.0`**.
- **Existing Legal Hazard (`[LEGAL-01]`)**: `CODE_REVIEW.md:29, 363-379` explicitly flags `scripts/kinde.ts` (`// SPDX-License-Identifier: GPL-3.0-only`, Kindle AES-128-GCM decryption adapted from `Alexia/kandle-downloader`) for GPL-3.0 copyleft contamination and DMCA Section 1201 risk. Any new source subsystem **must** avoid copyleft license contamination and DRM circumvention.

### 2.4 Translation & Storage Format Baseline
- `.khrproj` projects store content-addressed raster page blobs (`PNG`, `JPEG`, `WebP` imported 1:1; `CBZ`/`ZIP`/`RAR` unpacked to images; `PDF` rasterized at 300 DPI) (`packages/docs/en/guides/projects.mdx:43-49`, `packages/docs/en/reference/data.mdx:9-18`).
- Chapters are logical groupings via `PageSummary.chapter: string | null` (`packages/bridge/src/protocol.ts:556`, `packages/koharu/components/editor/PageRail.tsx:121`).

---

## 3. Candidate Ecosystem Profiles

### 3.1 Suwayomi (`Suwayomi/Suwayomi-Server`)
- **Language & Runtime**: **Kotlin** on the **JVM** (requires **Java 21** as of `v2.0.1727`), built with the **Javalin** web framework and **H2 / PostgreSQL** database persistence (`server/src`).
- **Extension Execution Model**: Runs Android-compiled **Mihon / Tachiyomi** `.apk` extensions on desktop/server via:
  - **`AndroidCompat`**: An Android SDK compatibility/stubbing layer (originally by `@null-dev` for *TachiWeb-Server*) mocking classes such as `Context`, `Intent`, `PackageManager`, `WebView`, and `android.net.Network*` (with known edge cases around unmocked Android lifecycle hooks such as `WebView.onResume()`).
  - **`dex2jar` + `URLClassLoader`**: `Extension.kt` validates the APK manifest (`tachiyomi.extension`), converts Dalvik DEX bytecode into JVM JAR classes via `dex2jar`, and loads them dynamically with `URLClassLoader` and file-lock guards.
- **License**: **Mozilla Public License 2.0 (MPL-2.0)** at repository root, incorporating Apache-2.0-licensed `AndroidCompat` and Mihon/Tachiyomi extension components.
- **Anti-Bot / Cloudflare**: Extensions use OkHttp via `AndroidCompat`; Cloudflare-protected sites require an **external FlareSolverr** (or Byparr) proxy container/service to obtain `cf_clearance` cookies.
- **Output Formats & APIs**: Multi-client server exposing **GraphQL** (`/api/graphql`), **REST + Swagger** (`/api/v1`), and **OPDS / OPDS-PSE** (`/api/opds/v1.2`) for external frontends (`Suwayomi-WebUI`, `Suwayomi-VUI`, `Tachidesk-Sorayomi`, `Tachidesk-JUI`). Chapters download as image folders or **CBZ** archives.
- **Maintenance**: Actively maintained (`v2.0` through `v2.4+` releases across 2025–2026).

### 3.2 FMD2 (`dazedcat19/FMD2`)
- **Lineage & Maintenance**: Descended from `riderkick/FMD` and `fmd-project-team/FMD` (both inactive/archived); actively maintained as `dazedcat19/FMD2` (`2.0.31.0`–`2.0.34.x` releases).
- **Language & Runtime**: Native desktop GUI application written in **Object Pascal**, compiled with **Lazarus IDE** and **Free Pascal Compiler (FPC)** (Windows-primary Win32/Win64 binaries).
- **Extension Execution Model**: Site scrapers are `.lua` scripts under `lua/modules/` tightly coupled to native Object Pascal host bindings:
  - **`TXQuery`** (from Pascal *InternetTools*) for HTML/XML/XPath DOM extraction (`TXQuery.Create()`, `x.xpathstring()`, `x.xpathhrefall()`).
  - **Ararat `Synapse`** (`HTTPSend`) and Windows **`WinINet`** for HTTP/HTTPS, cookie handling, authentication, and HTTP/SOCKS4/SOCKS5 proxies.
  - VirtualTreeView UI bindings.
- **License**: **GNU General Public License v2.0 (GPL-2.0)** (`LICENSE`).
- **Anti-Bot / Cloudflare**: Relies on brittle manual cookie / `User-Agent` headers, `cf_bypass` helpers, or external proxy/cookie tools (`FlareSolverr`, Python `rookiepy` browser cookie extraction).
- **Output Formats**: Multi-connection download queue exporting directly to **ZIP, CBZ, PDF, and EPUB** (plus WebP/JXL support).

### 3.3 HaruNeko (`manga-download/haruneko`)
- **Language & Runtime**: Modern **TypeScript + Vite** rewrite (v10 architecture) of **HakuNeko** (`manga-download/hakuneko`). Core engine lives in `web/src/engine/`, packaged in thin desktop shells under `/app/electron` and `/app/nw`.
- **Extension Execution Model**:
  - **`DecoratableMangaScraper`** (`web/src/engine/providers/MangaPlugin.ts`) and **`MediaContainer`**: Declarative TypeScript classes with decorators (`Tags.Media.Manga`, etc.) providing standardized search, manga enumeration, chapter listing, and page fetching contracts.
  - **`FetchProvider`** (`web/src/engine/platform/FetchProvider.ts`): Exposes `FetchJSON`, `FetchCSS`, `FetchWindowScript`, and `FetchWindowPreloadScript`. Inside Electron/NW.js, desktop runtime hooks bypass browser CORS, rewrite `Referer`/`Origin`/cookie headers, and launch hidden windows (`FetchWindowScript`) for Cloudflare Turnstile or JS-hydrated SPAs.
- **License**: **The Unlicense** (`"license": "Unlicense"` in `package.json`), dedicating the code to the public domain.
- **Output Formats (`MangaExporterRegistry.ts`)**:
  - `ImageDirectoryExporter`: Raw `PNG`, `JPEG`, `WebP` image files in structured folders.
  - `ComicBookArchiveExporter`: `.cbz` with `ComicInfo.xml`.
  - `PortableDocumentFormatExporter`: `.pdf`.
  - `ElectronicPublicationExporter`: `.epub` 3.0.
- **Maintenance**: Active commits on `master` and automated CI snapshot builds in 2025–2026; maintainers explicitly note that snapshot builds are an evolving WIP/prototype where internal settings formats can break between snapshots.

---

## 4. Comparison Matrix & Detailed Evaluation

### 4.1 Side-by-Side Comparison Matrix

| Evaluation Dimension | **Suwayomi** (`Suwayomi/Suwayomi-Server`) | **FMD2** (`dazedcat19/FMD2`) | **HaruNeko** (`manga-download/haruneko`) | **Koharu Target Fit** (`c:\Users\sakae\koharu`) |
|---|---|---|---|---|
| **Language / Runtime** | Kotlin / **Java 21 JVM**, Javalin, H2/Postgres, `AndroidCompat` + `dex2jar` + `URLClassLoader` | Object Pascal (**Lazarus / FPC**), Windows-primary exe + **Lua** (`TXQuery`, `Synapse`, `WinINet`) | **TypeScript** + Vite (`web/src/engine/`), Electron / NW.js shells | Next.js 16 static export + React 19 + TS + Tauri v3/CEF (`crates/` absent) |
| **Extension Model** | Android `.apk` (DEX) extensions from Mihon/Tachiyomi repos | `.lua` modules coupled to Pascal host APIs | TS classes extending `DecoratableMangaScraper` + `MediaContainer` | Native TS `SourceConnector` modules in `packages/koharu/lib/sources/` |
| **License & Legal Fit** | **MPL-2.0** (core) + Apache-2.0 (`AndroidCompat`) — file-level weak copyleft | **GPL-2.0** — strong copyleft; **incompatible** with `MIT OR Apache-2.0` | **The Unlicense** — public domain; **100% compatible** | Dual **`MIT OR Apache-2.0`** (`CODE_REVIEW.md` `LEGAL-01` flags GPL risk) |
| **Self-Contained Feasibility** | **FAIL** — requires external/sidecar JVM + server + `.apk` DEX loader | **FAIL** — requires Windows Pascal host binary or absent Rust Lua VM (`mlua`) | **PASS (Pattern)** — TS connectors bundle directly into `packages/koharu` | Must run in-process without external servers or companion apps |
| **Anti-Bot / Cloudflare** | Depends on external **FlareSolverr** / Byparr proxy server | Brittle `cf_bypass`/cookies or external **FlareSolverr** / `rookiepy` | `FetchWindowScript` / `FetchWindowPreloadScript` (Electron/NW.js) | Standard WebView `fetch()` only (`crates/` absent -> no `WebviewWindow` proxy yet) |
| **Output Formats** | Image dir / **CBZ** + GraphQL/REST/OPDS APIs | ZIP, **CBZ**, PDF, EPUB queue | **ImageDirectory** (`PNG`/`JPEG`/`WebP`), CBZ, PDF, EPUB | `.khrproj` uses raw `PNG`/`JPEG`/`WebP` (CBZ/PDF/EPUB add overhead) |
| **Maintenance Status** | Active (`v2.0`–`v2.4+`, 2025–2026) | Active community fork (`2.0.31`–`2.0.34.x`; `riderkick` archived) | Active commits on `master`, WIP snapshot builds (2025–2026) | Clean-room TS interface insulates Koharu from WIP snapshot churn |

### 4.2 Detailed Evaluation Across Criteria

#### (a) Architectural Compatibility with Koharu
- **Suwayomi**: Completely mismatched. Embedding or talking to Suwayomi requires running a Java 21 JVM process, Javalin HTTP/GraphQL server, H2/PostgreSQL storage, and Android DEX-to-JAR bytecode conversion (`AndroidCompat`/`dex2jar`). Koharu is a TypeScript/React desktop frontend over a prebuilt Tauri/CEF Rust core with no JVM and no `plugin:shell`.
- **FMD2**: Mismatched. FMD2's `.lua` site scripts are not standalone Lua; they invoke Object Pascal host globals (`TXQuery`, `HTTPSend`/`Synapse`, `WinINet`). Because `crates/` is absent and `koharu.exe` contains no Lua VM (`mlua`/`rlua`), Koharu cannot execute FMD2 Lua modules natively, nor can a Pascal DLL/EXE be compiled into Koharu's cross-platform TypeScript layer.
- **HaruNeko**: Direct architectural match. HaruNeko's `web/src/engine/` is written in modern TypeScript using `async/await`, `fetch`-style providers (`FetchJSON`, `FetchCSS`), and typed scraper interfaces (`DecoratableMangaScraper`). Adapting this pattern into `packages/koharu/lib/sources/` aligns 1:1 with Koharu's TypeScript (`tsconfig.json`), `oxlint`, Zustand/TanStack Query, and Vitest test stack.

#### (b) Self-Contained Feasibility Without External Servers or Programs
- **Suwayomi**: Fails R1's self-contained mandate. Suwayomi *is* an external server process (and depends on a second external container, FlareSolverr, for Cloudflare). Even bundling a sidecar JRE + JAR would violate the requirement that users never launch or manage a separate external program, and `koharu.exe` lacks `plugin:shell` to spawn sidecar processes.
- **FMD2**: Fails. Running FMD2 would require launching an external Windows-only executable (impossible without `plugin:shell` and non-portable beyond Windows) or re-implementing Pascal `TXQuery`/`Synapse` bindings from scratch in an absent Rust layer.
- **HaruNeko**: Passes. A clean-room TypeScript connector registry (`SourceRegistry`), connector interface (`SourceConnector`), and chapter downloader (`ChapterDownloader`) compile directly into `packages/koharu`'s static client bundle and execute entirely inside Koharu's existing WebView/CEF process.

#### (c) Maintenance & Licensing Compatibility
- **FMD2 (`GPL-2.0`)**: Strong copyleft (`GPL-2.0`) is incompatible with Koharu's `MIT OR Apache-2.0` licensing (`LICENSE-MIT`, `LICENSE-APACHE`). `CODE_REVIEW.md` (`[LEGAL-01]`) already highlights the legal hazard posed by GPL-3.0 code (`scripts/kinde.ts`) inside Koharu's repository.
- **Suwayomi (`MPL-2.0`)**: Weak file-level copyleft plus tight coupling to Mihon/Tachiyomi's Android APK extension ecosystem.
- **HaruNeko (`The Unlicense`)**: Public-domain dedication grants unrestricted compatibility with `MIT OR Apache-2.0`. Because HaruNeko's `master` branch is explicitly a WIP prototype whose internal preferences/APIs still shift across snapshot builds, Koharu should adopt a **clean-room, stable TypeScript interface** inspired by HaruNeko rather than vendoring unstable upstream snapshot internals.

#### (d) Format Support & Translation Pipeline Fit
- Koharu's detection (`RF-DETR`), OCR, inpainting, and WebGPU canvas rendering operate on raw raster page images (`PNG`, `JPEG`, `WebP`) tracked as `PageSummary` entries grouped by `chapter: string | null`.
- **Suwayomi** and **FMD2** prioritize CBZ/ZIP/PDF/EPUB archives for e-reader consumption. Generating `.cbz`/`.pdf`/`.epub` during acquisition only to immediately unpack/rasterize them inside Koharu wastes CPU/memory and would force adding ZIP dependencies absent from `packages/koharu/package.json`.
- **HaruNeko's `ImageDirectoryExporter` pattern** maps directly to Koharu: `ChapterDownloader` fetches raw `PNG`/`JPEG`/`WebP` byte streams, verifies image magic bytes (matching the approach in `scripts/download_bluearchive_comics.ts`), and passes `DownloadedChapter` payloads directly into Koharu's `ChapterImportAdapter` (`lib/sources/importer.ts`) with zero transcoding loss.

#### (e) Honest Assessment of CORS, Cloudflare & Local-Checkout IPC Boundaries

A rigorous evaluation must explicitly distinguish what works in the current `crates/`-absent checkout versus what requires upstream Rust support:

1. **MangaDex v5 CORS & Forbidden Header Policy (`api.mangadex.org/docs`)**:
   - MangaDex's official *Limitations and Requirements* documentation explicitly states: *"We do not send CORS responses for other websites than ours; MUST proxy the requests your users make to our services, and inject your own CORS responses and headers where relevant."*
   - In addition, MangaDex mandates a custom `User-Agent` header (which Chromium/CEF `fetch()` treats as a **Forbidden Header Name** and strips/rejects) and enforces image hotlink protections on `uploads.mangadex.org`.
   - **Consequence**: Unlike HaruNeko's Electron/NW.js shells—which intercept `webRequest` headers to strip CORS restrictions and inject `Referer`/`Origin`/`User-Agent`—standard browser/CEF `fetch()` inside `packages/koharu` **cannot** complete unproxied requests to `api.mangadex.org` or `Referer`-locked image CDNs.
2. **Cloudflare / Turnstile (`FetchWindowScript`)**:
   - HaruNeko handles Cloudflare Managed Challenges and JS-rendered SPAs via hidden Electron/NW.js browser windows (`FetchWindowScript` / `FetchWindowPreloadScript`).
   - In Koharu's current checkout (`crates/` absent), JavaScript cannot create or scrape cross-origin `WebviewWindow`s via `FetchWindowScript` without Rust commands.
   - **What Works Self-Contained Today (M2/M3)**:
     - Genuinely **CORS-enabled** official/community manga APIs and Generic JSON Feeds.
     - User-configured **CORS proxy / relay base URLs** (validated through `validateCustomEndpoint` SSRF rules).
     - **Deterministic mock/fixture sources** and local HTTP test servers for automated Vitest and E2E verification.
     - Clear, structured error reporting whenever a target endpoint blocks browser CORS, returns HTTP 403/503 Cloudflare challenges, or fails image magic-byte validation.
3. **Local-Checkout Tauri IPC Import Limits (`packages/bridge/src/protocol.ts`)**:
   - `koharu.exe` compiles in `plugin:app`, `plugin:webview`, `plugin:window`, etc., **but omits `plugin:fs`, `plugin:http`, `plugin:shell`, and `plugin:dialog`**.
   - `packages/bridge/src/protocol.ts` exposes `commands.createProject`, `commands.openProject`, `commands.import("files" | "folder", chapter)` (native OS dialog), `commands.importFolderAsProject(folderPath: string | null)`, and `commands.setPageChapter`, **with no `importBytes` / `importChapterBytes` command**. Specifically, `commands.createProject` creates an **empty** `.khrproj` and `commands.setPageChapter` only tags an existing `EntityId`—no existing IPC command in `protocol.ts` ingests WebView `Uint8Array` bytes directly into Rust `koharu-scene` / `.khrproj` blobs inside `koharu.exe`.
   - Therefore, Phase A `ChapterImportAdapter` (`lib/sources/importer.ts`) bridges downloaded pages via frontend/local-project runtime state (or user-disk folder staging + `commands.importFolderAsProject`), whereas zero-picker native `.khrproj` byte ingestion inside `koharu.exe` requires the Phase B Rust `import_chapter_bytes` upgrade.

---

## 5. Selection Rationale & M2 / Upstream Rust Upgrade Path

### 5.1 Selected Architecture (M2/M3 Baseline)
Adopt a **HaruNeko-Inspired TypeScript Connector Architecture** in `packages/koharu/lib/sources/`:
- **Clean-Room `SourceConnector` Contract**: `listPopular`, `searchManga`, `listChapters`, `fetchChapterPages`, `fetchImageBytes` (with `AbortSignal` support and `SourceCapabilities` metadata).
- **`SourceRegistry`**: Manages built-in connectors (e.g., configurable MangaDex v5 connector with proxy/baseUrl support, Generic CORS JSON Feed connector, deterministic fixture/mock connectors) plus user-added custom JSON feed sources with URL validation (`validateCustomEndpoint`-grade SSRF protection).
- **`ChapterDownloader`**: Bounded-concurrency queue with retry/abort, magic-byte verification (`PNG`, `JPEG`, `WebP`), and structured error taxonomy (network/CORS failure, HTTP 4xx/5xx, malformed JSON, invalid image payload).
- **`ChapterImportAdapter`**: Bridges `DownloadedChapter` (`Uint8Array` pages) into Koharu via frontend/local-project runtime state (or user-disk folder staging + `commands.importFolderAsProject` / `setPageChapter`) ready for immediate editing and translation in Phase A; zero-picker native `.khrproj` byte ingestion inside `koharu.exe` (where `commands.createProject` creates only an empty `.khrproj` and `setPageChapter` tags an existing `EntityId`) is deferred to the Phase B Rust `import_chapter_bytes` upgrade.

### 5.2 Seamless Upstream Rust Upgrade Path (When `crates/` Is Present)
Because `target/release/koharu.exe` already links `reqwest`, `reqwest-middleware`, `reqwest-retry`, `tokio`, `html5ever`, `selectors`, `plugin:webview`, and `plugin:window`, adding upstream Rust support later requires **zero redesign** of `SourceConnector` or UI flows:
1. **Transport Upgrade (`koharu-sources` crate)**: Swap `SourceConnector`'s `fetch()` transport to a typed Tauri command (`source_http_request`) backed by `reqwest` + persistent cookie jar + SSRF IP filter, unlocking non-CORS APIs (including direct `api.mangadex.org` with custom `User-Agent`) and `Referer`-protected image CDNs.
2. **Built-In Challenge Solver (`FetchWindowScript` equivalent)**: Use Tauri's existing `plugin:webview` + `plugin:window` in Rust to open a hidden `WebviewWindow`, resolve Cloudflare/JS challenges, harvest `cf_clearance` cookies, and pass them to `reqwest`—achieving HaruNeko parity with **zero external FlareSolverr or Suwayomi servers**.
3. **Direct `.khrproj` Ingestion (`import_chapter_bytes`)**: Stream downloaded image bytes directly into Koharu's content-addressed `.khrproj` blob store via `koharu-scene`/`koharu-storage` without OS file-picker prompts or base64 IPC copies.

---

## 6. Verified Sources & Citations

| Target | Claim Verified | Primary Source / File Path | Verification Method |
|---|---|---|---|
| **Suwayomi-Server** | Kotlin / Java 21 JVM (`v2.0.1727`+), Javalin, `AndroidCompat` (Apache-2.0), `dex2jar`, `URLClassLoader`, `.apk` extensions, MPL-2.0, GraphQL/REST/OPDS, CBZ, FlareSolverr/Byparr dependency, `v2.0`–`v2.4+` | `https://github.com/Suwayomi/Suwayomi-Server` (`LICENSE`, `AndroidCompat`, `server/src`, Releases) | Primary-source web verification |
| **FMD2** | Active fork `dazedcat19/FMD2` (after `riderkick/FMD` & `fmd-project-team/FMD`), Object Pascal/Lazarus/FPC, `GPL-2.0`, Lua (`lua/modules/`), `TXQuery`, `Synapse`, `WinINet`, ZIP/CBZ/PDF/EPUB, `cf_bypass`/FlareSolverr/`rookiepy` | `https://github.com/dazedcat19/FMD2` (`README.md`, `LICENSE`, `lua/modules`) | Primary-source web verification |
| **HaruNeko** | TypeScript + Vite rewrite of HakuNeko, **The Unlicense** (`package.json`), `DecoratableMangaScraper`, `MediaContainer`, `FetchProvider` (`FetchJSON`, `FetchCSS`, `FetchWindowScript`, `FetchWindowPreloadScript`), `ImageDirectoryExporter` / `ComicBookArchiveExporter` / `PortableDocumentFormatExporter` / `ElectronicPublicationExporter` | `https://github.com/manga-download/haruneko` (`package.json`, `web/src/engine/...`) | Primary-source web verification |
| **MangaDex v5 CORS** | `api.mangadex.org` does NOT send CORS responses for external origins (`MUST proxy`), mandatory custom `User-Agent`, image hotlink restrictions | `https://api.mangadex.org/docs` (*Limitations and Requirements*) | Primary-source web verification |
| **Koharu Stack & License** | Next.js `16.3.8` (`output: 'export'`), React `19.3.0`, TS `7.0.2`, Zustand `5.0.15`, TanStack Query `5.104.0`, `MIT OR Apache-2.0`, no ZIP/HTML/Lua deps; `scripts/kinde.ts` GPL-3.0 `[LEGAL-01]` | `packages/koharu/package.json:1-53`, `next.config.ts:1-12`, `LICENSE-MIT:1`, `LICENSE-APACHE:1`, `CODE_REVIEW.md:29,363-379`, `scripts/kinde.ts:1-6` | Direct workspace inspection |
| **Koharu Binary & IPC** | `crates/` and `Cargo.toml` absent; `koharu.exe` has `plugin:webview`/`window`, lacks `plugin:fs`/`http`/`shell`/`dialog`; `commands.createProject`, `openProject`, `import`, `importFolderAsProject`, `setPageChapter`; `.khrproj` accepts `PNG`/`JPEG`/`WebP`/`CBZ`/`ZIP`/`RAR`/`PDF` | `packages/bridge/src/protocol.ts:42-46,88,92,538,556`, `packages/docs/en/guides/projects.mdx:43-49`, `packages/docs/en/reference/data.mdx:9-18`, `packages/koharu/lib/translation.ts:91-127` | Direct workspace & binary inspection |
