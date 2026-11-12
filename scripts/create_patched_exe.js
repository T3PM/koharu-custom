const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const { patchExe } = require('./patch_pe');

const root = path.resolve(__dirname, '..');
const targetRelease = path.join(root, 'target', 'release');
const srcExe = path.join(targetRelease, 'koharu.exe');
const bakExe = path.join(targetRelease, 'koharu.exe.orig');

if (!fs.existsSync(bakExe)) {
  console.log('Creating pristine backup koharu.exe.orig...');
  fs.copyFileSync(srcExe, bakExe);
}

const origBuf = fs.readFileSync(bakExe);
const origSlice = origBuf.slice(0x46aa7ef, 0x46aa7ef + 2347);
const origHtml = zlib.brotliDecompressSync(origSlice).toString('utf8');

const injectionScript = `
<script id="koharu-acrylic-runtime">
(function() {
  // 1. Inject Styles (defeating * { animation: none !important; } and opaque dark tokens in 273xgo7wei_d5.css)
  const style = document.createElement('style');
  style.id = 'koharu-acrylic-styles';
  style.textContent = \`
    :root[data-glass='true'] {
      --glass-blur: 20px;
      --glass-opacity: 0.78;
      --aurora-speed: 1;
      --aurora-intensity: 0.85;
      --aurora-dur-1: 20s;
      --aurora-dur-2: 24s;
      --aurora-dur-3: 28s;
      --aurora-dur-4: 32s;

      /* Light mode calibrated frosted glass tokens (0.40..0.95 slider -> luminous translucent white glass) */
      --glass-panel-alpha: clamp(0.24, (var(--glass-opacity, 0.78) - 0.4) * 0.78 + 0.22, 0.84);
      --glass-toolbar-alpha: clamp(0.22, (var(--glass-opacity, 0.78) - 0.4) * 0.76 + 0.21, 0.82);
      --glass-floating-alpha: clamp(0.32, (var(--glass-opacity, 0.78) - 0.4) * 0.82 + 0.32, 0.90);
      --glass-canvas-alpha: clamp(0.14, (var(--glass-opacity, 0.78) - 0.4) * 0.44 + 0.14, 0.52);
      --glass-popover-alpha: clamp(0.62, (var(--glass-opacity, 0.78) - 0.4) * 0.55 + 0.62, 0.94);

      --glass-titlebar-bg: rgba(252, 246, 252, var(--glass-panel-alpha));
      --glass-panel-bg: rgba(255, 252, 255, var(--glass-panel-alpha));
      --glass-toolbar-bg: rgba(255, 252, 255, var(--glass-toolbar-alpha));
      --glass-floating-bg: rgba(255, 255, 255, var(--glass-floating-alpha));
      --glass-canvas-bg: rgba(255, 252, 255, var(--glass-canvas-alpha));
      --glass-popover-bg: rgba(255, 255, 255, var(--glass-popover-alpha));
      --glass-card-bg: rgba(255, 255, 255, 0.54);
      --glass-subpanel-bg: rgba(250, 244, 252, 0.42);
      --glass-input-bg: rgba(255, 255, 255, 0.68);
      --glass-pill-bg: rgba(250, 244, 252, 0.88);

      --glass-hairline: rgba(17, 17, 28, 0.09);
      --glass-hairline-strong: rgba(17, 17, 28, 0.15);
      --glass-specular-top: rgba(255, 255, 255, 0.75);
      --glass-specular-bottom: rgba(255, 255, 255, 0.15);
      --glass-specular: rgba(255, 255, 255, 0.75);
      --glass-edge: rgba(255, 255, 255, 0.35);
      --glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35);
      --glass-border: var(--glass-hairline);
      --shadow-toolrail: 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12);

      --surface-titlebar: var(--glass-titlebar-bg);
      --surface-sidebar: var(--glass-panel-bg);
      --surface-toolbar: var(--glass-toolbar-bg);
      --surface-panel: var(--glass-panel-bg);
      --surface-floating: var(--glass-floating-bg);
    }

    .dark[data-glass='true'],
    :root.dark[data-glass='true'],
    :root[data-glass='true'] .dark {
      /* Dark mode calibrated frosted glass tokens (default 0.78..0.80 -> ~40% sheer dark slate, never pitch black) */
      --glass-panel-alpha: clamp(0.13, (var(--glass-opacity, 0.78) - 0.4) * 0.74 + 0.13, 0.70);
      --glass-toolbar-alpha: clamp(0.12, (var(--glass-opacity, 0.78) - 0.4) * 0.70 + 0.12, 0.66);
      --glass-floating-alpha: clamp(0.20, (var(--glass-opacity, 0.78) - 0.4) * 0.78 + 0.20, 0.78);
      --glass-canvas-alpha: clamp(0.08, (var(--glass-opacity, 0.78) - 0.4) * 0.34 + 0.08, 0.36);
      --glass-popover-alpha: clamp(0.58, (var(--glass-opacity, 0.78) - 0.4) * 0.58 + 0.58, 0.92);

      --glass-titlebar-bg: rgba(20, 17, 34, var(--glass-panel-alpha));
      --glass-panel-bg: rgba(22, 19, 36, var(--glass-panel-alpha));
      --glass-toolbar-bg: rgba(20, 17, 34, var(--glass-toolbar-alpha));
      --glass-floating-bg: rgba(26, 22, 42, var(--glass-floating-alpha));
      --glass-canvas-bg: rgba(16, 14, 28, var(--glass-canvas-alpha));
      --glass-popover-bg: rgba(22, 19, 36, var(--glass-popover-alpha));
      --glass-card-bg: rgba(22, 19, 36, 0.44);
      --glass-subpanel-bg: rgba(255, 255, 255, 0.045);
      --glass-input-bg: rgba(14, 12, 24, 0.52);
      --glass-pill-bg: rgba(26, 22, 42, 0.85);

      --glass-hairline: rgba(255, 255, 255, 0.12);
      --glass-hairline-strong: rgba(255, 255, 255, 0.18);
      --glass-specular-top: rgba(255, 255, 255, 0.28);
      --glass-specular-bottom: rgba(255, 255, 255, 0.05);
      --glass-specular: rgba(255, 255, 255, 0.28);
      --glass-edge: rgba(255, 255, 255, 0.14);
      --glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.05), inset 0 0 0 1px rgba(255, 255, 255, 0.14);
      --glass-border: var(--glass-hairline);
      --shadow-toolrail: 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12);

      --muted-foreground: #c0bdd0;
      --surface-titlebar: var(--glass-titlebar-bg);
      --surface-sidebar: var(--glass-panel-bg);
      --surface-toolbar: var(--glass-toolbar-bg);
      --surface-panel: var(--glass-panel-bg);
      --surface-floating: var(--glass-floating-bg);
    }

    .dark[data-glass='true'],
    :root.dark[data-glass='true'],
    :root[data-glass='true'] .dark {
      --workspace-background-rgb: 13 10 26 !important;
    }

    /* Root app wrapper (KoharuApp & StartupSplash): keep transparent so #koharu-aurora-bg shines behind all views,
       while establishing z-index: 1 above #koharu-aurora-bg (z-index: 0) and below BaseUI portals (z-index: 50). */
    :root[data-glass='true'] div.h-screen.w-screen {
      position: relative;
      z-index: 1;
      background-color: transparent !important;
    }

    /* Top TitleBar / Navigation Bar */
    :root[data-glass='true'] header[data-tauri-drag-region] {
      background-color: var(--glass-titlebar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-bottom: 1px solid rgba(255, 255, 255, 0.12) !important;
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top, rgba(255, 255, 255, 0.75)), inset 0 -1px 1px 0 var(--glass-specular-bottom, rgba(255, 255, 255, 0.15)) !important;
    }

    /* CanvasCommandBar Navigation Bar & StatusBar */
    :root[data-glass='true'] header[class*="surface-toolbar"] {
      background-color: var(--glass-toolbar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-bottom: 1px solid rgba(255, 255, 255, 0.12) !important;
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top, rgba(255, 255, 255, 0.75)), inset 0 -1px 1px 0 var(--glass-specular-bottom, rgba(255, 255, 255, 0.15)) !important;
    }

    :root[data-glass='true'] footer[class*="surface-toolbar"],
    :root[data-glass='true'] footer {
      background-color: var(--glass-toolbar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-color: var(--glass-hairline) !important;
    }

    /* Editor sidebars (PageRail & RightSidebar) + Settings nav: clear outer ResizablePanel wrapper and inner wrapper div first so
       #inspector's bg-[var(--surface-panel)] does not paint opaque black behind RightSidebar <aside>. */
    :root[data-glass='true'] [data-panel] > div,
    :root[data-glass='true'] [data-slot="resizable-panel"] > div,
    :root[data-glass='true'] [data-slot="resizable-panel"][class*="surface-panel"] {
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] [data-panel][id="pages"] aside,
    :root[data-glass='true'] [data-panel][id="inspector"] aside:not(aside aside),
    :root[data-glass='true'] [data-slot="resizable-panel"] aside:not(aside aside),
    :root[data-glass='true'] [data-slot="resizable-panel"] > aside,
    :root[data-glass='true'] .settings-page > nav {
      background-color: var(--glass-panel-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-color: var(--glass-hairline) !important;
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top, rgba(255, 255, 255, 0.75)), inset 0 -1px 1px 0 var(--glass-specular-bottom, rgba(255, 255, 255, 0.15)) !important;
    }

    /* Prevent nested alpha & backdrop-filter stacking (e.g., RightSidebar <aside> -> Inspector <aside>, PageRail inner elements) */
    :root[data-glass='true'] aside aside,
    :root[data-glass='true'] aside [class*="surface-panel"],
    :root[data-glass='true'] aside [class*="surface-sidebar"],
    :root[data-glass='true'] aside [class*="surface-toolbar"],
    :root[data-glass='true'] aside [class*="surface-titlebar"] {
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      box-shadow: none !important;
    }

    :root[data-glass='true'] aside [data-slot="tabs-list"][data-variant="default"] {
      background-color: var(--glass-subpanel-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
    }

    :root[data-glass='true'] aside .rounded-xl[class*="bg-background"] {
      background-color: var(--glass-subpanel-bg) !important;
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] aside [data-slot="input"],
    :root[data-glass='true'] aside [data-slot="textarea"],
    :root[data-glass='true'] aside [data-slot="select-trigger"],
    :root[data-glass='true'] aside label:has(> [data-slot="input"]),
    :root[data-glass='true'] .settings-page > main [data-slot="input"],
    :root[data-glass='true'] .settings-page > main [data-slot="select-trigger"] {
      background-color: var(--glass-input-bg) !important;
      border-color: var(--glass-hairline) !important;
    }

    /* Floating ToolBar pill (<aside> inside <main>), ActivityOverlay (<aside aria-label>), & .glass-surface */
    :root[data-glass='true'] main aside,
    :root[data-glass='true'] aside[class*="surface-floating"],
    :root[data-glass='true'] aside[aria-label],
    :root[data-glass='true'] .glass-surface {
      background-color: var(--glass-floating-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-color: var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35)), 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12) !important;
    }

    /* Control Center floating capsule: style floating main aside (ToolBar) */
    :root[data-glass='true'] main aside {
      border-radius: 1rem !important; /* rounded-2xl */
      box-shadow: var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35)), 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12) !important;
    }

    /* Popovers, dropdown menus, menubar menus, select popups, and dialogs */
    :root[data-glass='true'] [data-slot="popover-content"],
    :root[data-glass='true'] [data-slot="dropdown-menu-content"],
    :root[data-glass='true'] [data-slot="dropdown-menu-sub-content"],
    :root[data-glass='true'] [data-slot="menubar-content"],
    :root[data-glass='true'] [data-slot="menubar-sub-content"],
    :root[data-glass='true'] [data-slot="select-content"],
    :root[data-glass='true'] [data-slot="dialog-content"],
    :root[data-glass='true'] [data-slot="alert-dialog-content"] {
      background-color: var(--glass-popover-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(200%) contrast(102%) !important;
      border-color: var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35)), 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12) !important;
    }

    :root[data-glass='true'] [data-slot="select-scroll-up-button"],
    :root[data-glass='true'] [data-slot="select-scroll-down-button"] {
      background-color: transparent !important;
    }

    /* CanvasWorkspace <main> and canvas surface:
       Make <main> transparent at all times so CommandBar & ToolBar frost directly over the aurora.
       When no page is loaded (!page), show the frosted placeholder backdrop on the canvas surface.
       When a page is loaded, keep <main> and surface transparent so the WebGPU canvas seamlessly
       matches --workspace-background-rgb (#0d0a1a). */
    :root[data-glass='true'] main:has([data-testid="webgpu-canvas"]) {
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
    }

    :root[data-glass='true'] div[tabindex="0"]:has(> canvas[data-testid="webgpu-canvas"]) {
      background-color: transparent !important;
    }

    :root[data-glass='true'] div[tabindex="0"]:has(> canvas[data-testid="webgpu-canvas"]):has(> div.pointer-events-none.inset-0.grid.place-items-center) {
      background-color: var(--glass-canvas-bg) !important;
      backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.65)) saturate(155%) !important;
      -webkit-backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.65)) saturate(155%) !important;
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top, rgba(255, 255, 255, 0.75)), inset 0 -1px 1px 0 var(--glass-specular-bottom, rgba(255, 255, 255, 0.15)) !important;
    }

    :root[data-glass='true'] div[tabindex="0"]:has(> div.pointer-events-none.inset-0.grid.place-items-center) > canvas[data-testid="webgpu-canvas"] {
      opacity: 0 !important;
    }

    /* SettingsPage, StartView, Loading & StartupSplash translucent aurora canvases */
    :root[data-glass='true'] .settings-page,
    :root[data-glass='true'] .koharu-aurora-canvas {
      background-color: transparent !important;
    }

    :root[data-glass='true'] .settings-page > main,
    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]),
    :root[data-glass='true'] main.place-items-center {
      background-color: var(--glass-canvas-bg) !important;
      backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.65)) saturate(155%) !important;
      -webkit-backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.65)) saturate(155%) !important;
    }

    :root[data-glass='true'] .settings-page > main {
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top, rgba(255, 255, 255, 0.75)), inset 0 -1px 1px 0 var(--glass-specular-bottom, rgba(255, 255, 255, 0.15)), var(--shadow-content) !important;
    }

    :root[data-glass='true'] .settings-page > main > header {
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] .settings-page > main [class*="surface-panel"],
    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]) [class*="surface-panel"] {
      background-color: var(--glass-card-bg) !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      border-color: var(--glass-hairline) !important;
    }

    /* StartView card left column: higher specificity than "main aside" so it never stacks over the card */
    :root[data-glass='true'] main [class*="surface-panel"] > aside {
      background-color: var(--glass-subpanel-bg) !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      box-shadow: none !important;
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]) span[class*="surface-titlebar"] {
      background-color: var(--glass-pill-bg) !important;
      border-radius: 9999px;
    }

    :root[data-glass='true'] .settings-page > main .grid.grid-cols-3[class*="bg-background"] {
      background-color: var(--glass-input-bg) !important;
      border-color: var(--glass-hairline) !important;
    }

    /* GPU-only smooth aurora motion keyframes */
    @keyframes koharu-aurora-drift-1 {
      0% { transform: translate3d(-8%, -6%, 0) scale(1) rotate(0deg); }
      35% { transform: translate3d(14%, 6%, 0) scale(1.14) rotate(14deg); }
      70% { transform: translate3d(4%, 18%, 0) scale(0.94) rotate(-10deg); }
      100% { transform: translate3d(-6%, 8%, 0) scale(1.06) rotate(6deg); }
    }
    @keyframes koharu-aurora-drift-2 {
      0% { transform: translate3d(8%, -8%, 0) scale(1.06) rotate(0deg); }
      40% { transform: translate3d(-16%, 10%, 0) scale(0.92) rotate(-18deg); }
      75% { transform: translate3d(-4%, 18%, 0) scale(1.12) rotate(12deg); }
      100% { transform: translate3d(10%, 4%, 0) scale(1) rotate(-6deg); }
    }
    @keyframes koharu-aurora-drift-3 {
      0% { transform: translate3d(4%, 10%, 0) scale(0.98) rotate(0deg); }
      38% { transform: translate3d(-14%, -10%, 0) scale(1.14) rotate(16deg); }
      72% { transform: translate3d(10%, -14%, 0) scale(1.02) rotate(-14deg); }
      100% { transform: translate3d(-4%, 4%, 0) scale(1.08) rotate(8deg); }
    }
    @keyframes koharu-aurora-drift-4 {
      0% { transform: translate3d(-6%, 6%, 0) scale(1.02) rotate(0deg); }
      42% { transform: translate3d(16%, -12%, 0) scale(1.12) rotate(-16deg); }
      76% { transform: translate3d(8%, 12%, 0) scale(0.94) rotate(14deg); }
      100% { transform: translate3d(-10%, -4%, 0) scale(1.05) rotate(-8deg); }
    }

    /* Full-viewport Spotify Spicetify frosted aurora background */
    #koharu-aurora-bg {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      overflow: hidden;
      user-select: none;
      background-color: #f4effb;
      background-image:
        radial-gradient(circle at 18% 18%, rgba(236, 72, 153, 0.16), transparent 54%),
        radial-gradient(circle at 82% 24%, rgba(56, 189, 248, 0.16), transparent 52%),
        radial-gradient(circle at 70% 85%, rgba(251, 146, 60, 0.14), transparent 52%),
        radial-gradient(circle at 24% 82%, rgba(45, 212, 191, 0.14), transparent 52%);
    }

    .dark #koharu-aurora-bg,
    :root.dark #koharu-aurora-bg {
      background-color: #0d0a1a;
      background-image:
        radial-gradient(circle at 16% 20%, rgba(192, 38, 211, 0.30), transparent 56%),
        radial-gradient(circle at 84% 22%, rgba(56, 189, 248, 0.24), transparent 54%),
        radial-gradient(circle at 72% 84%, rgba(244, 63, 94, 0.22), transparent 54%),
        radial-gradient(circle at 22% 82%, rgba(20, 184, 166, 0.20), transparent 54%);
    }

    #koharu-aurora-orbs {
      position: absolute;
      inset: 0;
      opacity: var(--aurora-intensity, 0.85);
      transition: opacity 250ms ease !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb {
      position: absolute;
      border-radius: 9999px;
      filter: blur(48px);
      will-change: transform;
      pointer-events: none;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1 {
      top: -20%;
      left: -14%;
      width: 66vmax;
      height: 66vmax;
      background: radial-gradient(circle at 45% 45%, rgba(232, 121, 249, 0.52) 0%, rgba(168, 85, 247, 0.28) 42%, transparent 74%);
      animation: koharu-aurora-drift-1 var(--aurora-dur-1, 20s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2 {
      top: -16%;
      right: -12%;
      width: 64vmax;
      height: 64vmax;
      background: radial-gradient(circle at 50% 50%, rgba(56, 189, 248, 0.48) 0%, rgba(129, 140, 248, 0.26) 44%, transparent 76%);
      animation: koharu-aurora-drift-2 var(--aurora-dur-2, 24s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3 {
      bottom: -20%;
      right: 6%;
      width: 62vmax;
      height: 62vmax;
      background: radial-gradient(circle at 50% 50%, rgba(251, 113, 133, 0.46) 0%, rgba(251, 191, 36, 0.24) 44%, transparent 76%);
      animation: koharu-aurora-drift-3 var(--aurora-dur-3, 28s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4 {
      bottom: -16%;
      left: -6%;
      width: 58vmax;
      height: 58vmax;
      background: radial-gradient(circle at 50% 50%, rgba(45, 212, 191, 0.42) 0%, rgba(96, 165, 250, 0.22) 44%, transparent 76%);
      animation: koharu-aurora-drift-4 var(--aurora-dur-4, 32s) ease-in-out infinite alternate !important;
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1 {
      background: radial-gradient(circle at 45% 45%, rgba(217, 70, 239, 0.72) 0%, rgba(147, 51, 234, 0.48) 38%, rgba(109, 40, 217, 0.16) 66%, transparent 78%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2 {
      background: radial-gradient(circle at 50% 50%, rgba(56, 189, 248, 0.62) 0%, rgba(99, 102, 241, 0.46) 40%, rgba(59, 130, 246, 0.16) 68%, transparent 80%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3 {
      background: radial-gradient(circle at 50% 50%, rgba(244, 63, 94, 0.60) 0%, rgba(251, 146, 60, 0.36) 42%, rgba(245, 158, 11, 0.12) 68%, transparent 80%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4 {
      background: radial-gradient(circle at 50% 50%, rgba(20, 184, 166, 0.52) 0%, rgba(56, 189, 248, 0.32) 44%, rgba(139, 92, 246, 0.12) 68%, transparent 80%);
    }

    #koharu-aurora-bg[data-aurora-paused='true'] #koharu-aurora-orbs .koharu-aurora-orb,
    :root[data-aurora='false'] #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb {
      animation-play-state: paused !important;
    }

    #koharu-aurora-noise {
      position: absolute;
      inset: 0;
      opacity: 0.035;
      background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    }

    /* Live mini-preview card inside injected Settings Appearance section */
    #koharu-glass-preview {
      position: relative;
      overflow: hidden;
      border-radius: 16px;
      border: 1px solid var(--glass-hairline, rgba(255, 255, 255, 0.12));
      padding: 14px;
      background: #f4effb;
      box-shadow: 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12);
    }
    .dark #koharu-glass-preview {
      background: #0d0a1a;
      box-shadow: 0 16px 40px rgba(6, 4, 14, 0.52), 0 2px 8px rgba(6, 4, 14, 0.32);
    }
    #koharu-glass-preview .koharu-preview-orbs {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
    }
    #koharu-glass-preview .koharu-preview-orb {
      position: absolute;
      border-radius: 9999px;
      filter: blur(24px);
      will-change: transform;
    }
    #koharu-glass-preview .koharu-preview-orb-1 {
      top: -35px;
      left: -25px;
      width: 170px;
      height: 170px;
      background: radial-gradient(circle, rgba(217, 70, 239, 0.65), rgba(147, 51, 234, 0.25) 55%, transparent 75%);
      animation: koharu-aurora-drift-1 var(--aurora-dur-1, 20s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-2 {
      top: -15px;
      right: -25px;
      width: 170px;
      height: 170px;
      background: radial-gradient(circle, rgba(56, 189, 248, 0.58), rgba(99, 102, 241, 0.24) 55%, transparent 75%);
      animation: koharu-aurora-drift-2 var(--aurora-dur-2, 24s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-3 {
      bottom: -40px;
      left: 30%;
      width: 180px;
      height: 180px;
      background: radial-gradient(circle, rgba(244, 63, 94, 0.52), rgba(251, 146, 60, 0.22) 55%, transparent 75%);
      animation: koharu-aurora-drift-3 var(--aurora-dur-3, 28s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-4 {
      bottom: -30px;
      right: 25%;
      width: 170px;
      height: 170px;
      background: radial-gradient(circle, rgba(45, 212, 191, 0.48), rgba(56, 189, 248, 0.22) 55%, transparent 75%);
      animation: koharu-aurora-drift-4 var(--aurora-dur-4, 32s) ease-in-out infinite alternate !important;
    }
    }
    #koharu-glass-preview[data-aurora='false'] .koharu-preview-orb,
    #koharu-aurora-bg[data-aurora-paused='true'] ~ * #koharu-glass-preview .koharu-preview-orb {
      animation-play-state: paused !important;
    }

    @media (prefers-reduced-motion: reduce) {
      #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb,
      #koharu-glass-preview .koharu-preview-orb {
        animation: none !important;
      }
    }
  \`;
  document.head.appendChild(style);

  // 2. Settings Management
  const STORAGE_KEY = 'koharu_glass_settings';
  const DEFAULT_SETTINGS = {
    enabled: true,
    blur: 20,
    opacity: 0.78,
    animatedAurora: true,
    auroraSpeed: 1,
    auroraIntensity: 0.85,
  };

  function clamp(val, min, max, fallback) {
    return typeof val === 'number' && isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
      blur: clamp(src.blur, 8, 32, DEFAULT_SETTINGS.blur),
      opacity: clamp(src.opacity, 0.4, 0.95, DEFAULT_SETTINGS.opacity),
      animatedAurora: typeof src.animatedAurora === 'boolean' ? src.animatedAurora : DEFAULT_SETTINGS.animatedAurora,
      auroraSpeed: clamp(src.auroraSpeed, 0.5, 2.0, DEFAULT_SETTINGS.auroraSpeed),
      auroraIntensity: clamp(src.auroraIntensity, 0.3, 1.0, DEFAULT_SETTINGS.auroraIntensity),
    };
  }

  function getSettings() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return normalizeSettings(JSON.parse(saved));
    } catch (e) {}
    return normalizeSettings(DEFAULT_SETTINGS);
  }

  function saveSettings(s) {
    const normalized = normalizeSettings(s);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    } catch (e) {}
    applySettings(normalized);
  }

  // 3. Fixed Aurora Background Container & Auto-Pause
  let windowBlurred = false;
  function isReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function updateAuroraPauseState() {
    const bg = document.getElementById('koharu-aurora-bg');
    if (!bg) return;
    const auroraOff = document.documentElement.getAttribute('data-aurora') === 'false';
    const paused = Boolean(document.hidden || windowBlurred || auroraOff || isReducedMotion());
    if (paused) {
      bg.setAttribute('data-aurora-paused', 'true');
    } else {
      bg.removeAttribute('data-aurora-paused');
    }
  }

  function syncAuroraContainer(s) {
    if (!document.body) return;
    let bg = document.getElementById('koharu-aurora-bg');
    if (!s.enabled) {
      if (bg) bg.remove();
      return;
    }
    if (!bg) {
      bg = document.createElement('div');
      bg.id = 'koharu-aurora-bg';
      bg.setAttribute('aria-hidden', 'true');
      bg.innerHTML =
        '<div id="koharu-aurora-orbs">' +
          '<div class="koharu-aurora-orb koharu-aurora-orb-1"></div>' +
          '<div class="koharu-aurora-orb koharu-aurora-orb-2"></div>' +
          '<div class="koharu-aurora-orb koharu-aurora-orb-3"></div>' +
          '<div class="koharu-aurora-orb koharu-aurora-orb-4"></div>' +
        '</div>' +
        '<div id="koharu-aurora-noise"></div>';
      document.body.insertBefore(bg, document.body.firstChild);
    }

    const orbsWrap = document.getElementById('koharu-aurora-orbs');
    if (orbsWrap) {
      orbsWrap.style.display = s.animatedAurora ? 'block' : 'none';
      orbsWrap.style.opacity = String(s.auroraIntensity);
    }
    updateAuroraPauseState();
  }

  function syncInjectedPreview(s) {
    const preview = document.getElementById('koharu-glass-preview');
    if (!preview) return;
    const auroraActive = Boolean(s.enabled && s.animatedAurora && !isReducedMotion());
    preview.setAttribute('data-aurora', auroraActive ? 'true' : 'false');
    const orbs = document.getElementById('koharu-preview-orbs');
    if (orbs) {
      orbs.style.display = s.enabled && s.animatedAurora ? 'block' : 'none';
      orbs.style.opacity = String(s.auroraIntensity);
    }
    const panes = preview.querySelectorAll('[data-preview-pane="true"]');
    const isDark = document.documentElement.classList.contains('dark');
    const panelAlpha = Math.min(0.7, Math.max(0.13, (s.opacity - 0.4) * 0.74 + 0.13));
    const lightAlpha = Math.min(0.84, Math.max(0.24, (s.opacity - 0.4) * 0.78 + 0.22));
    const bgVal = s.enabled
      ? (isDark ? 'rgba(22, 19, 36, ' + panelAlpha.toFixed(3) + ')' : 'rgba(255, 252, 255, ' + lightAlpha.toFixed(3) + ')')
      : (isDark ? '#0b0b0b' : '#ffffff');
    const blurVal = s.enabled ? 'blur(' + s.blur + 'px) saturate(200%) contrast(102%)' : 'none';
    for (let i = 0; i < panes.length; i++) {
      panes[i].style.backgroundColor = bgVal;
      panes[i].style.backdropFilter = blurVal;
      panes[i].style.webkitBackdropFilter = blurVal;
    }
    const summary = document.getElementById('koharu-preview-summary');
    if (summary) {
      const summaryText = s.enabled
        ? ('Blur ' + s.blur + 'px | Opacity ' + Math.round(s.opacity * 100) + '% | Aurora ' + (s.animatedAurora ? s.auroraSpeed.toFixed(1) + 'x / ' + Math.round(s.auroraIntensity * 100) + '%' : 'Off'))
        : 'Acrylic Glass disabled';
      if (summary.textContent !== summaryText) {
        summary.textContent = summaryText;
      }
    }
  }

  function applySettings(raw) {
    const s = normalizeSettings(raw);
    const root = document.documentElement;
    const speed = Math.max(0.25, s.auroraSpeed);
    root.setAttribute('data-glass', s.enabled ? 'true' : 'false');
    root.setAttribute('data-aurora', s.enabled && s.animatedAurora ? 'true' : 'false');
    root.style.setProperty('--glass-blur', s.blur + 'px');
    root.style.setProperty('--glass-opacity', String(s.opacity));
    root.style.setProperty('--aurora-speed', String(s.auroraSpeed));
    root.style.setProperty('--aurora-intensity', String(s.auroraIntensity));
    root.style.setProperty('--aurora-dur-1', (20 / speed).toFixed(2) + 's');
    root.style.setProperty('--aurora-dur-2', (24 / speed).toFixed(2) + 's');
    root.style.setProperty('--aurora-dur-3', (28 / speed).toFixed(2) + 's');
    root.style.setProperty('--aurora-dur-4', (32 / speed).toFixed(2) + 's');
    if (s.enabled) {
      const isDark = root.classList.contains('dark') || (document.body && document.body.classList.contains('dark'));
      root.style.setProperty('--workspace-background-rgb', isDark ? '13 10 26' : '243 239 250');
    } else {
      root.style.removeProperty('--workspace-background-rgb');
    }
    syncAuroraContainer(s);
    syncInjectedPreview(s);
  }

  document.addEventListener('visibilitychange', updateAuroraPauseState);
  window.addEventListener('blur', function() {
    windowBlurred = true;
    updateAuroraPauseState();
  });
  window.addEventListener('focus', function() {
    windowBlurred = false;
    updateAuroraPauseState();
  });

  // Initial apply (head phase + once body is ready)
  applySettings(getSettings());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      applySettings(getSettings());
    });
  }

  // 4. Legacy Unpatched Binary UI Injection
  function renderSwitchMarkup(id, label, checked, disabled) {
    const bg = checked ? 'var(--primary, #e11d48)' : 'var(--input, #333)';
    const x = checked ? '15px' : '2px';
    const opacity = disabled ? '0.5' : '1';
    const cursor = disabled ? 'not-allowed' : 'pointer';
    return '<button type="button" id="' + id + '" aria-label="' + label + '" role="switch" aria-checked="' + checked + '" ' +
      (disabled ? 'disabled ' : '') +
      'data-state="' + (checked ? 'checked' : 'unchecked') + '" ' +
      'style="position: relative; display: inline-flex; height: 18.4px; width: 32px; flex-shrink: 0; cursor: ' + cursor + '; opacity: ' + opacity + '; align-items: center; border-radius: 9999px; border: 1px solid transparent; transition: all 0.2s; outline: none; background-color: ' + bg + ';">' +
      '<span style="pointer-events: none; display: block; height: 14px; width: 14px; border-radius: 9999px; background-color: #fff; transition: transform 0.2s; transform: translateX(' + x + ');"></span>' +
    '</button>';
  }

  function updateSwitchVisual(btn, checked, disabled) {
    btn.setAttribute('aria-checked', String(checked));
    btn.setAttribute('data-state', checked ? 'checked' : 'unchecked');
    btn.disabled = Boolean(disabled);
    btn.style.backgroundColor = checked ? 'var(--primary, #e11d48)' : 'var(--input, #333)';
    btn.style.opacity = disabled ? '0.5' : '1';
    btn.style.cursor = disabled ? 'not-allowed' : 'pointer';
    if (btn.firstElementChild) {
      btn.firstElementChild.style.transform = checked ? 'translateX(15px)' : 'translateX(2px)';
    }
  }

  let isCheckingUI = false;
  function checkAndInjectUI() {
    if (isCheckingUI) return;
    isCheckingUI = true;
    try {
      const s = getSettings();
      if (document.body && s.enabled && !document.getElementById('koharu-aurora-bg')) {
        syncAuroraContainer(s);
      }

      const settingsRoot = document.querySelector('.settings-page');
      if (!settingsRoot) return;

      // If acrylic glass section is already in DOM, NEVER mutate preview text or DOM here to avoid MutationObserver loop
      if (document.getElementById('acrylic-glass-section')) {
        return;
      }

      // Check if we are on the Appearance tab (works across English & localized UIs) and avoid duplicating native controls
      const pageText = settingsRoot.textContent || '';
      const navButtons = settingsRoot.querySelectorAll('nav button[data-active]');
      const activeNav = settingsRoot.querySelector('nav button[data-active="true"]');
      const isAppearanceTab =
        pageText.includes('Appearance') ||
        pageText.includes('Match your workspace') ||
        (navButtons.length > 0 && activeNav === navButtons[0] && Boolean(settingsRoot.querySelector('main .grid.grid-cols-3')));
      if (!isAppearanceTab) return;
      if (pageText.includes('Acrylic Glass') || document.querySelector('[aria-label="Acrylic Glass Theme"]')) return;

      // Find the Language select trigger or Theme switcher grid inside Appearance settings
      const langTrigger = settingsRoot.querySelector('main button[role="combobox"], main [data-slot="select-trigger"]');
      const themeGrid = settingsRoot.querySelector('main .grid.grid-cols-3');
      const anchor = langTrigger || themeGrid;
      if (!anchor) return;

      const row = anchor.closest('.grid') || anchor.parentElement;
      const sectionContainer = row ? row.closest('section') : null;
      if (!sectionContainer || !sectionContainer.parentElement) return;

      const opacityPct = Math.round(s.opacity * 100);
      const intensityPct = Math.round(s.auroraIntensity * 100);
      const auroraSubDisabled = !s.enabled || !s.animatedAurora;

      const newSection = document.createElement('section');
      newSection.id = 'acrylic-glass-section';
      newSection.className = 'mt-8';
      newSection.innerHTML = \`
        <div class="mb-3">
          <h3 class="text-[12px] font-semibold">Acrylic Glass</h3>
          <p class="mt-0.5 text-[11px] leading-4 text-muted-foreground">Translucent frosted glass surfaces with real-time backdrop blur.</p>
        </div>
        <div class="divide-y divide-border rounded-xl border border-border/80 bg-[var(--surface-panel)] px-5">
          <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center">
            <div>
              <p class="text-[12px] font-medium">Acrylic Glass Theme</p>
              <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Enable translucent frosted glass styling across toolbars and sidebars.</p>
            </div>
            <div class="min-w-0 flex justify-end">
              \${renderSwitchMarkup('acrylic-toggle-btn', 'Acrylic Glass Theme', s.enabled, false)}
            </div>
          </div>
          <div id="acrylic-sub-options" style="\${s.enabled ? '' : 'display: none;'}">
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Blur Radius</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Adjust backdrop blur radius (8px - 32px).</p>
              </div>
              <div class="min-w-0 flex items-center gap-3">
                <input type="range" id="acrylic-blur-slider" aria-label="Blur Radius" min="8" max="32" step="1" value="\${s.blur}"
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
                <span id="acrylic-blur-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${s.blur}px</span>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Surface Opacity</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Control background translucency level (40% - 95%).</p>
              </div>
              <div class="min-w-0 flex items-center gap-3">
                <input type="range" id="acrylic-opacity-slider" aria-label="Surface Opacity" min="40" max="95" step="1" value="\${opacityPct}"
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
                <span id="acrylic-opacity-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${opacityPct}%</span>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Animated Aurora Background</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Render smoothly drifting ambient gradient lights behind frosted glass surfaces.</p>
              </div>
              <div class="min-w-0 flex justify-end">
                \${renderSwitchMarkup('acrylic-aurora-toggle-btn', 'Animated Aurora Background', s.animatedAurora, !s.enabled)}
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Animation Speed</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Adjust ambient aurora motion speed (0.5x - 2.0x).</p>
              </div>
              <div class="min-w-0 flex items-center gap-3">
                <input type="range" id="acrylic-speed-slider" aria-label="Animation Speed" min="0.5" max="2.0" step="0.1" value="\${s.auroraSpeed}" \${auroraSubDisabled ? 'disabled' : ''}
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: \${auroraSubDisabled ? 'not-allowed' : 'pointer'}; opacity: \${auroraSubDisabled ? '0.5' : '1'}; height: 4px;">
                <span id="acrylic-speed-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${s.auroraSpeed.toFixed(1)}x</span>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Glow Intensity</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Control ambient glow vibrancy behind frosted panels (30% - 100%).</p>
              </div>
              <div class="min-w-0 flex items-center gap-3">
                <input type="range" id="acrylic-intensity-slider" aria-label="Glow Intensity" min="30" max="100" step="1" value="\${intensityPct}" \${auroraSubDisabled ? 'disabled' : ''}
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: \${auroraSubDisabled ? 'not-allowed' : 'pointer'}; opacity: \${auroraSubDisabled ? '0.5' : '1'}; height: 4px;">
                <span id="acrylic-intensity-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${intensityPct}%</span>
              </div>
            </div>
          </div>
          <div class="py-4 border-t border-border">
            <div id="koharu-glass-preview" data-aurora="\${s.enabled && s.animatedAurora ? 'true' : 'false'}">
              <div id="koharu-preview-orbs" class="koharu-preview-orbs" style="display: \${s.enabled && s.animatedAurora ? 'block' : 'none'}; opacity: \${s.auroraIntensity};">
                <div class="koharu-preview-orb koharu-preview-orb-1"></div>
                <div class="koharu-preview-orb koharu-preview-orb-2"></div>
                <div class="koharu-preview-orb koharu-preview-orb-3"></div>
                <div class="koharu-preview-orb koharu-preview-orb-4"></div>
              </div>
              <div style="position: relative; border-radius: 12px; overflow: hidden; border: 1px solid var(--glass-hairline, rgba(255,255,255,0.12)); box-shadow: var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35)), 0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12);">
                <div data-preview-pane="true" style="height: 24px; display: flex; align-items: center; justify-content: space-between; padding: 0 10px; border-bottom: 1px solid rgba(255, 255, 255, 0.12); box-shadow: inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15); font-size: 9px; font-weight: 600;">
                  <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="width: 7px; height: 7px; border-radius: 50%; background: rgba(244, 63, 94, 0.8);"></span>
                    <span style="width: 7px; height: 7px; border-radius: 50%; background: rgba(251, 191, 36, 0.8);"></span>
                    <span style="width: 7px; height: 7px; border-radius: 50%; background: rgba(52, 211, 153, 0.8);"></span>
                    <span style="margin-left: 4px;">Koharu</span>
                  </div>
                  <span style="opacity: 0.65; font-size: 8.5px; font-weight: 500;">Apple iOS Material</span>
                </div>
                <div style="display: flex; height: 76px;">
                  <div data-preview-pane="true" style="width: 48px; border-right: 1px solid var(--glass-hairline, rgba(255,255,255,0.12)); padding: 6px; display: flex; flex-direction: column; gap: 4px; box-shadow: inset 0 1px 1px 0 rgba(255, 255, 255, 0.35), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.1);">
                    <div style="height: 24px; border-radius: 6px; border: 1px solid rgba(240, 123, 137, 0.5); background: rgba(240, 123, 137, 0.16); box-shadow: inset 0 1px 1px 0 rgba(255, 255, 255, 0.6);"></div>
                    <div style="height: 24px; border-radius: 6px; border: 1px solid var(--glass-hairline, rgba(255,255,255,0.12));"></div>
                  </div>
                  <div style="flex: 1; display: flex; align-items: center; justify-content: center; font-size: 10px; opacity: 0.78; position: relative;">
                    <!-- Floating mini Control Center capsule inside preview -->
                    <div style="position: absolute; top: 6px; left: 8px; display: flex; flex-direction: column; gap: 3px; padding: 4px; border-radius: 8px; background: rgba(255, 255, 255, 0.25); border: 1px solid rgba(255, 255, 255, 0.35); box-shadow: inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), 0 4px 10px rgba(0, 0, 0, 0.15);">
                      <span style="width: 6px; height: 6px; border-radius: 2px; background: var(--primary, #e11d48);"></span>
                      <span style="width: 6px; height: 6px; border-radius: 2px; background: currentColor; opacity: 0.35;"></span>
                    </div>
                    <span id="koharu-preview-summary" style="font-family: ui-monospace, monospace; text-align: center; padding: 0 4px;"></span>
                  </div>
                  <div data-preview-pane="true" style="width: 56px; border-left: 1px solid var(--glass-hairline, rgba(255,255,255,0.12)); padding: 6px; display: flex; flex-direction: column; gap: 5px; box-shadow: inset 0 1px 1px 0 rgba(255, 255, 255, 0.35), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.1);">
                    <div style="height: 6px; border-radius: 3px; background: currentColor; opacity: 0.25;"></div>
                    <div style="height: 6px; border-radius: 3px; background: currentColor; opacity: 0.16; width: 75%;"></div>
                    <div style="height: 18px; border-radius: 4px; border: 1px solid var(--glass-hairline, rgba(255,255,255,0.12)); margin-top: auto;"></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      \`;

      sectionContainer.parentElement.appendChild(newSection);
      syncInjectedPreview(s);

      // Event handlers
      const toggleBtn = document.getElementById('acrylic-toggle-btn');
      const subOptions = document.getElementById('acrylic-sub-options');
      const blurSlider = document.getElementById('acrylic-blur-slider');
      const blurText = document.getElementById('acrylic-blur-text');
      const opacitySlider = document.getElementById('acrylic-opacity-slider');
      const opacityText = document.getElementById('acrylic-opacity-text');
      const auroraToggleBtn = document.getElementById('acrylic-aurora-toggle-btn');
      const speedSlider = document.getElementById('acrylic-speed-slider');
      const speedText = document.getElementById('acrylic-speed-text');
      const intensitySlider = document.getElementById('acrylic-intensity-slider');
      const intensityText = document.getElementById('acrylic-intensity-text');

      function syncAuroraControlStates(cfg) {
        const disabled = !cfg.enabled || !cfg.animatedAurora;
        updateSwitchVisual(auroraToggleBtn, cfg.animatedAurora, !cfg.enabled);
        speedSlider.disabled = disabled;
        speedSlider.style.opacity = disabled ? '0.5' : '1';
        speedSlider.style.cursor = disabled ? 'not-allowed' : 'pointer';
        intensitySlider.disabled = disabled;
        intensitySlider.style.opacity = disabled ? '0.5' : '1';
        intensitySlider.style.cursor = disabled ? 'not-allowed' : 'pointer';
      }

      toggleBtn.addEventListener('click', () => {
        const cfg = getSettings();
        cfg.enabled = !cfg.enabled;
        saveSettings(cfg);
        updateSwitchVisual(toggleBtn, cfg.enabled, false);
        subOptions.style.display = cfg.enabled ? 'block' : 'none';
        syncAuroraControlStates(cfg);
      });

      blurSlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        blurText.textContent = val + 'px';
        const cfg = getSettings();
        cfg.blur = val;
        saveSettings(cfg);
      });

      opacitySlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        opacityText.textContent = val + '%';
        const cfg = getSettings();
        cfg.opacity = val / 100;
        saveSettings(cfg);
      });

      auroraToggleBtn.addEventListener('click', () => {
        const cfg = getSettings();
        if (!cfg.enabled) return;
        cfg.animatedAurora = !cfg.animatedAurora;
        saveSettings(cfg);
        syncAuroraControlStates(cfg);
      });

      speedSlider.addEventListener('input', (e) => {
        const val = Math.round(parseFloat(e.target.value) * 10) / 10;
        speedText.textContent = val.toFixed(1) + 'x';
        const cfg = getSettings();
        cfg.auroraSpeed = val;
        saveSettings(cfg);
      });

      intensitySlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        intensityText.textContent = val + '%';
        const cfg = getSettings();
        cfg.auroraIntensity = val / 100;
        saveSettings(cfg);
      });
    } finally {
      isCheckingUI = false;
    }
  }

  // Periodic check & mutation observer
  setInterval(checkAndInjectUI, 300);
  const obs = new MutationObserver(checkAndInjectUI);
  obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
})();
</script>
`;

const patchedHtml = origHtml.replace('</head>', injectionScript + '</head>');
console.log('Writing patched executable...');
patchExe(bakExe, srcExe, patchedHtml);
console.log('Done!');
