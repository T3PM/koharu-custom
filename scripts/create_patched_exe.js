const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const { execFileSync } = require('child_process');
const { patchExe } = require('./patch_pe');

const root = path.resolve(__dirname, '..');
const targetRelease = path.join(root, 'target', 'release');
const srcExe = path.join(targetRelease, 'koharu.exe');
const appExe = path.join(targetRelease, 'koharu-app.exe');
const bakExe = path.join(targetRelease, 'koharu.exe.orig');

if (!fs.existsSync(bakExe)) {
  if (!fs.existsSync(srcExe) || fs.statSync(srcExe).size < 5 * 1024 * 1024) {
    throw new Error('Missing original Koharu Tauri binary to create koharu.exe.orig backup.');
  }
  console.log('Creating pristine backup koharu.exe.orig...');
  fs.copyFileSync(srcExe, bakExe);
}

const origBuf = fs.readFileSync(bakExe);
const origSlice = origBuf.slice(0x46aa7ef, 0x46aa7ef + 2347);
const origHtml = zlib.brotliDecompressSync(origSlice).toString('utf8');

const injectionScript = `
<script id="koharu-acrylic-runtime">
(function() {
  // WebGPU Canvas Transparency & Texture Integrity Handler
  // Ensures manga page textures (1.webp, etc.) render completely opaque, crisp, and vivid.
  // Preserves native swapchain texture presentation without interfering with WebGPU render pass clearing.
  // Canvas element visibility is controlled smoothly by React (opacity-0 when no page is loaded to reveal the animated aurora,
  // opacity-100 when a page is open, with a seamless --workspace-background-rgb pasteboard matching the aurora background).
  try {
    if (typeof GPUCanvasContext !== 'undefined' && GPUCanvasContext.prototype) {
      const origConfigure = GPUCanvasContext.prototype.configure;
      GPUCanvasContext.prototype.configure = function(descriptor) {
        let finalDescriptor = descriptor;
        if (descriptor) {
          try {
            // Guarantee WebGPU swapchain renders completely opaque and crisp,
            // preventing D3D12/CEF swapchain compositing from washing out or clearing manga page artwork.
            descriptor.alphaMode = 'opaque';
          } catch (_) {
            try {
              finalDescriptor = Object.assign({}, descriptor, { alphaMode: 'opaque' });
            } catch (_) {}
          }
        }
        return origConfigure.call(this, finalDescriptor);
      };
    }
  } catch (e) {
    console.warn('[koharu-acrylic] WebGPU transparency handler notice:', e);
  }

  // 1. Inject Styles (defeating * { animation: none !important; } and opaque dark tokens in 273xgo7wei_d5.css)
  const style = document.createElement('style');
  style.id = 'koharu-acrylic-styles';
  style.textContent = \`
    :root[data-glass='true'] {
      --glass-blur: 24px;
      --glass-opacity: 0.78;
      --aurora-speed: 1;
      --aurora-intensity: 0.90;
      --aurora-dur-1: 20s;
      --aurora-dur-2: 24s;
      --aurora-dur-3: 28s;
      --aurora-dur-4: 32s;

      /* Light mode calibrated frosted glass tokens */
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

      --glass-hairline: rgba(17, 17, 28, 0.10);
      --glass-hairline-strong: rgba(17, 17, 28, 0.16);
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
      --surface-canvas: transparent;
      --workspace-background-rgb: 236 232 246;
    }

    .dark[data-glass='true'],
    :root.dark[data-glass='true'],
    :root[data-glass='true'] .dark {
      /* Dark mode calibrated Spotify / Vision glass tokens */
      --glass-panel-alpha: clamp(0.42, (var(--glass-opacity, 0.78) - 0.4) * 0.65 + 0.42, 0.78);
      --glass-toolbar-alpha: clamp(0.38, (var(--glass-opacity, 0.78) - 0.4) * 0.60 + 0.38, 0.72);
      --glass-floating-alpha: clamp(0.46, (var(--glass-opacity, 0.78) - 0.4) * 0.65 + 0.46, 0.84);
      --glass-canvas-alpha: clamp(0.06, (var(--glass-opacity, 0.78) - 0.4) * 0.28 + 0.06, 0.26);
      --glass-popover-alpha: clamp(0.68, (var(--glass-opacity, 0.78) - 0.4) * 0.50 + 0.68, 0.94);

      --glass-titlebar-bg: rgba(18, 15, 30, var(--glass-panel-alpha));
      --glass-panel-bg: rgba(18, 15, 30, var(--glass-panel-alpha));
      --glass-toolbar-bg: rgba(16, 14, 28, var(--glass-toolbar-alpha));
      --glass-floating-bg: rgba(24, 20, 42, var(--glass-floating-alpha));
      --glass-canvas-bg: rgba(14, 10, 26, var(--glass-canvas-alpha));
      --glass-popover-bg: rgba(22, 17, 38, var(--glass-popover-alpha));
      --glass-card-bg: rgba(24, 20, 40, 0.56);
      --glass-subpanel-bg: rgba(255, 255, 255, 0.06);
      --glass-input-bg: rgba(255, 255, 255, 0.08);
      --glass-pill-bg: rgba(28, 22, 48, 0.85);

      --glass-hairline: rgba(255, 255, 255, 0.12);
      --glass-hairline-strong: rgba(255, 255, 255, 0.18);
      --glass-specular-top: rgba(255, 255, 255, 0.24);
      --glass-specular-bottom: rgba(255, 255, 255, 0.05);
      --glass-specular: rgba(255, 255, 255, 0.24);
      --glass-edge: rgba(255, 255, 255, 0.12);
      --glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.22), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.05), inset 0 0 0 1px rgba(255, 255, 255, 0.12);
      --glass-border: var(--glass-hairline);
      --shadow-toolrail: 0 6px 18px -4px rgba(18, 12, 38, 0.16), 0 2px 6px 0 rgba(18, 12, 38, 0.08);

      --background: rgba(22, 19, 36, 0.62);
      --card: #161324;
      --popover: rgba(24, 20, 38, 0.92);
      --muted: rgba(255, 255, 255, 0.08);
      --secondary: rgba(255, 255, 255, 0.09);
      --muted-foreground: #c0bdd0;
      --accent: rgba(240, 123, 137, 0.22);
      --accent-foreground: #ffd6dd;
      --border: rgba(255, 255, 255, 0.12);
      --input: rgba(255, 255, 255, 0.16);
      --surface-titlebar: var(--glass-titlebar-bg);
      --surface-sidebar: var(--glass-panel-bg);
      --surface-toolbar: var(--glass-toolbar-bg);
      --surface-panel: var(--glass-panel-bg);
      --surface-floating: var(--glass-floating-bg);
      --surface-canvas: transparent !important;
      --workspace-background-rgb: 28 24 46;
    }

    /* Clear root window and body background colors so the full-screen aurora shows through */
    :root[data-glass='true'],
    :root[data-glass='true'] html,
    :root[data-glass='true'] body {
      background-color: transparent !important;
    }

    /* Root app wrapper: keep transparent so #koharu-aurora-bg shines behind all views */
    :root[data-glass='true'] div.h-screen.w-screen {
      position: relative;
      z-index: 1;
      background-color: transparent !important;
    }

    /* Top TitleBar / Navigation Bar */
    :root[data-glass='true'] header[data-tauri-drag-region] {
      margin: 10px 14px 6px 14px !important;
      border-radius: 16px !important;
      overflow: hidden !important;
      background-color: var(--glass-titlebar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: var(--glass-rim), 0 4px 16px -4px rgba(18, 12, 38, 0.10) !important;
    }

    /* Resizable panel group & floating island layout */
    :root[data-glass='true'] [data-panel-group-id="editor"],
    :root[data-glass='true'] [data-slot="resizable-panel-group"] {
      padding: 6px 14px 14px 14px !important;
      background-color: transparent !important;
      box-sizing: border-box !important;
    }

    :root[data-glass='true'] [data-slot="resizable-handle"],
    :root[data-glass='true'] [data-panel-resize-handle-id] {
      width: 10px !important;
      background-color: transparent !important;
      border: none !important;
    }

    :root[data-glass='true'] [data-slot="resizable-panel"] {
      background-color: transparent !important;
      border: none !important;
    }

    :root[data-glass='true'] [data-slot="resizable-panel"][id="pages"],
    :root[data-glass='true'] [data-panel][id="pages"] {
      padding-right: 6px !important;
    }

    :root[data-glass='true'] [data-slot="resizable-panel"][id="canvas"],
    :root[data-glass='true'] [data-panel][id="canvas"] {
      padding-left: 6px !important;
      padding-right: 6px !important;
    }

    :root[data-glass='true'] [data-slot="resizable-panel"][id="inspector"],
    :root[data-glass='true'] [data-panel][id="inspector"] {
      padding-left: 6px !important;
    }

    :root[data-glass='true'] .workspace-corner-mask {
      overflow: visible !important;
    }

    :root[data-glass='true'] .workspace-corner-mask::before {
      display: none !important;
    }

    /* CanvasCommandBar Navigation Bar & StatusBar */
    :root[data-glass='true'] header[class*="surface-toolbar"] {
      background-color: var(--glass-toolbar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border-bottom: 1px solid var(--glass-hairline) !important;
      box-shadow: inset 0 1px 1px 0 var(--glass-specular-top), inset 0 -1px 1px 0 var(--glass-specular-bottom) !important;
    }

    :root[data-glass='true'] footer[class*="surface-toolbar"],
    :root[data-glass='true'] footer {
      background-color: var(--glass-toolbar-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border-top: 1px solid var(--glass-hairline) !important;
    }

    /* Editor sidebars (PageRail & RightSidebar) + Settings nav: clear outer ResizablePanel wrapper and inner wrapper div first */
    :root[data-glass='true'] [data-panel] > div,
    :root[data-glass='true'] [data-slot="resizable-panel"] > div,
    :root[data-glass='true'] [data-slot="resizable-panel"][class*="surface-panel"] {
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      border: none !important;
      box-shadow: none !important;
    }

    /* Left Sidebar (PageRail) floating island */
    :root[data-glass='true'] [data-panel][id="pages"] aside:not(aside aside),
    :root[data-glass='true'] [data-slot="resizable-panel"][id="pages"] aside:not(aside aside),
    :root[data-glass='true'] #pages aside:not(aside aside) {
      border-radius: 20px !important;
      overflow: hidden !important;
      background-color: var(--glass-panel-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: var(--glass-rim), 0 4px 18px -4px rgba(18, 12, 38, 0.10) !important;
    }

    /* Right Sidebar (Inspector, Glossary, Agent) floating island */
    :root[data-glass='true'] [data-panel][id="inspector"] aside:not(aside aside),
    :root[data-glass='true'] [data-slot="resizable-panel"][id="inspector"] aside:not(aside aside),
    :root[data-glass='true'] #inspector aside:not(aside aside) {
      border-radius: 20px !important;
      overflow: hidden !important;
      background-color: var(--glass-panel-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: var(--glass-rim), 0 4px 18px -4px rgba(18, 12, 38, 0.10) !important;
    }

    /* Settings Navigation floating island */
    :root[data-glass='true'] .settings-page > nav {
      border-radius: 20px !important;
      overflow: hidden !important;
      background-color: var(--glass-panel-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: var(--glass-rim), 0 4px 18px -4px rgba(18, 12, 38, 0.10) !important;
    }

    /* Rounded cards, thumbnail containers, and smooth pill capsules */
    :root[data-glass='true'] aside article[draggable] {
      border-radius: 14px !important;
      margin-inline: 4px !important;
      background-color: var(--glass-subpanel-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: none !important;
      transition: background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease !important;
    }

    :root[data-glass='true'] aside article[draggable] [class*="surface-well"],
    :root[data-glass='true'] aside article[draggable] .rounded-lg:has(canvas, img) {
      border-radius: 12px !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: 0 2px 8px rgba(18, 12, 38, 0.10) !important;
    }

    :root[data-glass='true'] aside article[draggable][data-active="true"] {
      background-color: color-mix(in srgb, var(--primary) 11%, var(--glass-floating-bg)) !important;
      border-color: color-mix(in srgb, var(--primary) 62%, transparent) !important;
      box-shadow: inset 0 1px 0 0 var(--glass-specular-top) !important;
    }

    /* Chapter groups in PageRail */
    :root[data-glass='true'] aside div:has(> .cursor-pointer:has(.lucide-folder)),
    :root[data-glass='true'] aside .overflow-hidden.rounded-xl.border {
      border-radius: 16px !important;
      border: 1px solid var(--glass-hairline) !important;
      background-color: var(--glass-subpanel-bg) !important;
      overflow: hidden !important;
    }

    /* PageRail scroll clearance, frozen 74px virtualizer card fit, and bordered padded footer */
    :root[data-glass='true'] #pages aside [data-slot="scroll-area"] {
      margin-bottom: 6px !important;
      overflow: hidden !important;
    }

    :root[data-glass='true'] #pages aside [data-slot="scroll-area-viewport"] {
      padding: 8px 8px 18px 8px !important;
      box-sizing: border-box !important;
    }

    :root[data-glass='true'] #pages aside [data-slot="scroll-area-content"] {
      padding-bottom: 18px !important;
      box-sizing: border-box !important;
    }

    :root[data-glass='true'] #pages aside [data-index] > article[draggable] {
      grid-template-columns: 42px minmax(0, 1fr) !important;
      padding: 5px 8px !important;
      gap: 8px !important;
      margin-inline: 2px !important;
      margin-block: 0 !important;
      box-sizing: border-box !important;
    }

    :root[data-glass='true'] #pages aside [data-index] > article[draggable] > div:first-child {
      width: 42px !important;
      height: 54px !important;
    }

    :root[data-glass='true'] #pages aside article[draggable]:not([data-index] > article[draggable]) {
      margin-block: 4px !important;
      margin-inline: 4px !important;
    }

    :root[data-glass='true'] #pages aside > div.mt-auto.shrink-0 {
      border-top: 1px solid var(--glass-hairline) !important;
      padding: 10px 10px 14px 10px !important;
      margin-top: 2px !important;
    }

    /* PageRail filter input */
    :root[data-glass='true'] aside label:has(> input[aria-label]) {
      border-radius: 9999px !important;
      padding: 4px 10px !important;
      background-color: var(--glass-input-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
    }

    /* Page count & pill capsules */
    :root[data-glass='true'] aside .rounded-full.bg-primary\/\[0\.07\],
    :root[data-glass='true'] aside .rounded-full.bg-primary\/\[0\.08\],
    :root[data-glass='true'] aside span.rounded-full {
      border-radius: 9999px !important;
      padding: 2px 8px !important;
      background-color: var(--glass-pill-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
    }

    /* Prevent nested alpha & backdrop-filter stacking */
    :root[data-glass='true'] aside aside,
    :root[data-glass='true'] #inspector aside aside,
    :root[data-glass='true'] #pages aside aside,
    :root[data-glass='true'] aside [class*="surface-panel"],
    :root[data-glass='true'] aside [class*="surface-sidebar"],
    :root[data-glass='true'] aside [class*="surface-toolbar"],
    :root[data-glass='true'] aside [class*="surface-titlebar"] {
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      box-shadow: none !important;
    }

    :root[data-glass='true'] aside [data-slot="tabs-list"][data-variant="default"],
    :root[data-glass='true'] #inspector [data-slot="tabs-list"],
    :root[data-glass='true'] aside [data-slot="tabs-list"] {
      border-radius: 14px !important;
      padding: 3px !important;
      background-color: var(--glass-subpanel-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
    }

    :root[data-glass='true'] aside [data-slot="tabs-trigger"] {
      border-radius: 10px !important;
      transition: all 160ms ease !important;
    }

    :root[data-glass='true'] aside [data-slot="tabs-trigger"]:is([data-active], [data-state="active"]) {
      background-color: var(--glass-floating-bg) !important;
      box-shadow: 0 1px 4px rgb(18 12 38 / 0.12), inset 0 1px 0 0 var(--glass-specular-top) !important;
    }

    :root[data-glass='true'] #pages .border-b,
    :root[data-glass='true'] #pages .border-t,
    :root[data-glass='true'] #inspector .border-b,
    :root[data-glass='true'] #inspector .border-t {
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] #inspector section {
      border-radius: 0 !important;
      background-color: transparent !important;
      border: none !important;
      box-shadow: none !important;
    }

    :root[data-glass='true'] aside [data-slot="input"]:not(.border-0):not([data-slot="number-field-input"]),
    :root[data-glass='true'] aside [data-slot="textarea"]:not(.border-0):not(#agent-message),
    :root[data-glass='true'] aside [data-slot="select-trigger"],
    :root[data-glass='true'] aside label:has(> [data-slot="input"]:not([data-slot="number-field-input"])),
    :root[data-glass='true'] #inspector input:not([data-slot="number-field-input"]):not([type="checkbox"]):not([type="radio"]),
    :root[data-glass='true'] #inspector select,
    :root[data-glass='true'] #inspector textarea:not(.border-0):not(#agent-message),
    :root[data-glass='true'] #inspector [data-slot="input"]:not(.border-0):not([data-slot="number-field-input"]),
    :root[data-glass='true'] #inspector [data-slot="textarea"]:not(.border-0):not(#agent-message),
    :root[data-glass='true'] #inspector [data-slot="select-trigger"],
    :root[data-glass='true'] #inspector [data-slot="number-field-group"],
    :root[data-glass='true'] #inspector [data-testid="type-font-picker"],
    :root[data-glass='true'] #inspector button[aria-haspopup="dialog"]:not([data-testid="typography-presets-trigger"]),
    :root[data-glass='true'] #inspector button[role="combobox"],
    :root[data-glass='true'] .settings-page > main [data-slot="input"],
    :root[data-glass='true'] .settings-page > main [data-slot="select-trigger"] {
      border-radius: 10px !important;
      background-color: var(--glass-input-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: none !important;
    }

    :root[data-glass='true'] #inspector [data-slot="number-field-input"] {
      border: none !important;
      border-radius: 0 !important;
      background-color: transparent !important;
      box-shadow: none !important;
    }

    :root[data-glass='true'] #inspector [data-slot="number-field-decrement"],
    :root[data-glass='true'] #inspector [data-slot="number-field-increment"],
    :root[data-glass='true'] #inspector [data-slot="number-field-group"] > button {
      border-color: var(--glass-hairline) !important;
    }

    /* Inspector ALIGNMENT segmented control (frosted translucent track + sharp active state, never #000000) */
    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] {
      border-radius: 10px !important;
      background-color: var(--glass-subpanel-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
      padding: 2px !important;
      gap: 2px !important;
    }

    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button {
      border-radius: 7px !important;
      background-color: transparent !important;
      border: 1px solid transparent !important;
      color: var(--foreground) !important;
      opacity: 0.78 !important;
      transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease !important;
    }

    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button:hover:not(:disabled) {
      background-color: var(--glass-input-bg) !important;
      opacity: 1 !important;
    }

    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button:disabled {
      opacity: 0.48 !important;
    }

    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button[data-active="true"] {
      background-color: rgba(216, 91, 106, 0.20) !important;
      border-color: rgba(216, 91, 106, 0.46) !important;
      color: var(--accent-foreground) !important;
      opacity: 1 !important;
    }

    .dark[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button[data-active="true"],
    :root.dark[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button[data-active="true"] {
      background-color: rgba(240, 123, 137, 0.24) !important;
      border-color: rgba(240, 123, 137, 0.46) !important;
      color: #ffe4e8 !important;
    }

    :root[data-glass='true'] #inspector .grid.grid-cols-3[class*="bg-background"] > button[data-active="true"]:disabled {
      opacity: 0.72 !important;
    }

    /* Floating ToolBar pill (<aside> inside editor workspace <main>), ActivityOverlay (<aside aria-label>), & .glass-surface */
    :root[data-glass='true'] main:not(:has(section[aria-labelledby="start-title"])) > div > aside:not([aria-label="Activity"]),
    :root[data-glass='true'] aside[class*="surface-floating"],
    :root[data-glass='true'] aside[aria-label],
    :root[data-glass='true'] .glass-surface {
      background-color: var(--glass-floating-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim), var(--shadow-toolrail) !important;
    }

    /* Control Center floating capsule: style floating editor ToolBar only (never StartView aside) */
    :root[data-glass='true'] main:not(:has(section[aria-labelledby="start-title"])) > div > aside:not([aria-label="Activity"]) {
      border-radius: 9999px !important;
      box-shadow: var(--glass-rim), 0 6px 18px -4px rgba(18, 12, 38, 0.16) !important;
    }

    /* Popovers, dropdown menus, menubar menus, select popups, and dialogs */
    :root[data-glass='true'] [data-slot="popover-content"],
    :root[data-glass='true'] [data-slot="dropdown-menu-content"],
    :root[data-glass='true'] [data-slot="dropdown-menu-sub-content"],
    :root[data-glass='true'] [data-slot="menubar-content"],
    :root[data-glass='true'] [data-slot="menubar-sub-content"],
    :root[data-glass='true'] [data-slot="select-content"] {
      border-radius: 16px !important;
      background-color: var(--glass-popover-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim), 0 8px 24px -6px rgba(18, 12, 38, 0.18) !important;
    }

    :root[data-glass='true'] [data-slot="dialog-content"],
    :root[data-glass='true'] [data-slot="alert-dialog-content"] {
      border-radius: 20px !important;
      background-color: var(--glass-popover-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(200%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim), 0 8px 24px -6px rgba(18, 12, 38, 0.18) !important;
    }

    :root[data-glass='true'] [data-slot="select-scroll-up-button"],
    :root[data-glass='true'] [data-slot="select-scroll-down-button"] {
      background-color: transparent !important;
    }

    /* Center Canvas Workspace floating island */
    :root[data-glass='true'] [data-panel][id="canvas"] main,
    :root[data-glass='true'] [data-slot="resizable-panel"][id="canvas"] main,
    :root[data-glass='true'] main:has([data-testid="webgpu-canvas"]) {
      border-radius: 20px !important;
      border: 1px solid var(--glass-hairline) !important;
      overflow: hidden !important;
      box-shadow: var(--glass-rim), 0 4px 18px -4px rgba(18, 12, 38, 0.10) !important;
      background-color: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
    }

    :root[data-glass='true'] main:has([data-testid="webgpu-canvas"]) > header {
      border-top-left-radius: 20px !important;
      border-top-right-radius: 20px !important;
    }

    :root[data-glass='true'] main:has([data-testid="webgpu-canvas"]) > footer {
      border-bottom-left-radius: 20px !important;
      border-bottom-right-radius: 20px !important;
    }

    :root[data-glass='true'] div[tabindex="0"]:has(> canvas[data-testid="webgpu-canvas"]),
    :root[data-glass='true'] [data-panel][id="canvas"] div[tabindex="0"],
    :root[data-glass='true'] [class*="surface-canvas"],
    :root[data-glass='true'] .bg-\[var\(--surface-canvas\)\] {
      background-color: transparent !important;
    }

    /* Canvas element visibility & smooth transitions (workspace island main handles outer rounded clipping) */
    :root[data-glass='true'] canvas[data-testid="webgpu-canvas"] {
      transition: opacity 160ms cubic-bezier(0.16, 1, 0.3, 1) !important;
    }
    :root[data-glass='true'] canvas[data-testid="webgpu-canvas"].opacity-100 {
      opacity: 1 !important;
      visibility: visible !important;
    }
    :root[data-glass='true'] canvas[data-testid="webgpu-canvas"].opacity-0 {
      opacity: 0 !important;
    }

    /* Clean inner edge rim without dark perimeter shadow */
    .dark:root[data-glass='true'] main:has([data-testid="webgpu-canvas"]) div[tabindex="0"]:not(:has([data-testid="canvas-glass-vignette"]))::after,
    :root.dark[data-glass='true'] main:has([data-testid="webgpu-canvas"]) div[tabindex="0"]:not(:has([data-testid="canvas-glass-vignette"]))::after {
      content: '';
      position: absolute;
      inset: 0;
      z-index: 5;
      pointer-events: none;
      box-shadow: inset 0 1px 0 0 rgba(255, 255, 255, 0.12);
    }

    /* Soft pill scrollbars */
    :root[data-glass='true'] ::-webkit-scrollbar {
      width: 8px !important;
      height: 8px !important;
    }
    :root[data-glass='true'] ::-webkit-scrollbar-track {
      background: transparent !important;
    }
    :root[data-glass='true'] ::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.16) !important;
      border-radius: 9999px !important;
      border: 2px solid transparent !important;
      background-clip: padding-box !important;
    }
    :root[data-glass='true'] ::-webkit-scrollbar-thumb:hover {
      background: rgba(255, 255, 255, 0.28) !important;
    }

    /* SettingsPage, StartView, Loading & StartupSplash translucent aurora canvases */
    :root[data-glass='true'] .settings-page {
      padding: 8px 12px 12px 12px !important;
      gap: 12px !important;
      background-color: transparent !important;
    }

    :root[data-glass='true'] .koharu-aurora-canvas {
      background-color: transparent !important;
    }

    :root[data-glass='true'] .settings-page > main {
      border-radius: 20px !important;
      border: 1px solid var(--glass-hairline) !important;
      box-shadow: var(--glass-rim), 0 4px 18px -4px rgba(18, 12, 38, 0.10) !important;
      overflow: hidden !important;
      background-color: var(--glass-canvas-bg) !important;
      backdrop-filter: blur(calc(var(--glass-blur, 24px) * 0.5)) saturate(160%) !important;
      -webkit-backdrop-filter: blur(calc(var(--glass-blur, 24px) * 0.5)) saturate(160%) !important;
    }

    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]),
    :root[data-glass='true'] main.place-items-center {
      background-color: var(--glass-canvas-bg) !important;
      backdrop-filter: blur(calc(var(--glass-blur, 24px) * 0.5)) saturate(160%) !important;
      -webkit-backdrop-filter: blur(calc(var(--glass-blur, 24px) * 0.5)) saturate(160%) !important;
    }

    :root[data-glass='true'] .settings-page > main > header {
      border-top-left-radius: 20px !important;
      border-top-right-radius: 20px !important;
      background-color: transparent !important;
      border-bottom: 1px solid var(--glass-hairline) !important;
    }

    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]) section[aria-labelledby="start-title"] {
      border-radius: 0 !important;
      border: none !important;
      box-shadow: none !important;
      overflow: visible !important;
      background: transparent !important;
    }

    :root[data-glass='true'] .settings-page > main [class*="surface-panel"],
    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]) [class*="surface-panel"] {
      border-radius: 20px !important;
      background-color: var(--glass-card-bg) !important;
      backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 24px)) saturate(190%) contrast(102%) !important;
      border: 1px solid var(--glass-hairline-strong) !important;
      box-shadow: var(--glass-rim), 0 20px 44px -12px rgba(18, 12, 38, 0.24) !important;
    }

    :root[data-glass='true'] main [class*="surface-panel"] > aside {
      border-radius: 0 !important;
      background-color: var(--glass-subpanel-bg) !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      box-shadow: none !important;
      border-color: var(--glass-hairline) !important;
    }

    :root[data-glass='true'] main:has(section[aria-labelledby="start-title"]) span[class*="surface-titlebar"] {
      background-color: var(--glass-pill-bg) !important;
      border: 1px solid var(--glass-hairline) !important;
    }

    :root[data-glass='true'] .settings-page > main .grid.grid-cols-3[class*="bg-background"] {
      background-color: var(--glass-subpanel-bg) !important;
      border-color: var(--glass-hairline) !important;
    }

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

    /* Full-viewport Spotify / Apple Vision frosted aurora background */
    #koharu-aurora-bg {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      overflow: hidden;
      user-select: none;
      background-color: #f4effb;
      background-image:
        radial-gradient(ellipse 90% 70% at 50% 25%, #faf5ff 0%, #f3ecfb 60%, #eee4f7 100%),
        radial-gradient(circle at 18% 18%, rgba(236, 72, 153, 0.22), transparent 54%),
        radial-gradient(circle at 82% 24%, rgba(56, 189, 248, 0.20), transparent 52%),
        radial-gradient(circle at 70% 85%, rgba(251, 146, 60, 0.18), transparent 52%),
        radial-gradient(circle at 24% 82%, rgba(45, 212, 191, 0.18), transparent 52%);
    }

    .dark #koharu-aurora-bg,
    :root.dark #koharu-aurora-bg {
      background-color: #0b0718;
      background-image:
        radial-gradient(ellipse 90% 70% at 50% 30%, #161033 0%, #0b0718 55%, #05030b 100%),
        radial-gradient(circle at 18% 22%, rgba(217, 70, 239, 0.42), transparent 58%),
        radial-gradient(circle at 82% 25%, rgba(14, 165, 233, 0.38), transparent 56%),
        radial-gradient(circle at 75% 82%, rgba(236, 72, 153, 0.28), transparent 56%),
        radial-gradient(circle at 22% 80%, rgba(20, 184, 166, 0.30), transparent 56%);
    }

    #koharu-aurora-orbs {
      position: absolute;
      inset: 0;
      opacity: var(--aurora-intensity, 0.90);
      transition: opacity 250ms ease !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb {
      position: absolute;
      border-radius: 9999px;
      filter: blur(64px);
      will-change: transform;
      pointer-events: none;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1 {
      top: -14%;
      left: -10%;
      width: 72vmax;
      height: 72vmax;
      background: radial-gradient(circle at 45% 45%, rgba(232, 121, 249, 0.58) 0%, rgba(168, 85, 247, 0.32) 42%, transparent 74%);
      animation: koharu-aurora-drift-1 var(--aurora-dur-1, 20s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2 {
      top: -10%;
      right: -8%;
      width: 70vmax;
      height: 70vmax;
      background: radial-gradient(circle at 50% 50%, rgba(56, 189, 248, 0.52) 0%, rgba(129, 140, 248, 0.30) 44%, transparent 76%);
      animation: koharu-aurora-drift-2 var(--aurora-dur-2, 24s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3 {
      bottom: -14%;
      right: 2%;
      width: 68vmax;
      height: 68vmax;
      background: radial-gradient(circle at 50% 50%, rgba(236, 72, 153, 0.42) 0%, rgba(192, 132, 252, 0.28) 44%, transparent 76%);
      animation: koharu-aurora-drift-3 var(--aurora-dur-3, 28s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4 {
      bottom: -10%;
      left: -4%;
      width: 66vmax;
      height: 66vmax;
      background: radial-gradient(circle at 50% 50%, rgba(45, 212, 191, 0.46) 0%, rgba(96, 165, 250, 0.26) 44%, transparent 76%);
      animation: koharu-aurora-drift-4 var(--aurora-dur-4, 32s) ease-in-out infinite alternate !important;
    }

    #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-5 {
      top: 15%;
      left: 20%;
      width: 65vmax;
      height: 65vmax;
      background: radial-gradient(circle at 50% 50%, rgba(168, 85, 247, 0.38) 0%, rgba(56, 189, 248, 0.22) 45%, transparent 75%);
      animation: koharu-aurora-drift-1 calc(var(--aurora-dur-1, 20s) * 1.5) ease-in-out infinite alternate-reverse !important;
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-1 {
      background: radial-gradient(circle at 45% 45%, rgba(217, 70, 239, 0.78) 0%, rgba(168, 85, 247, 0.52) 36%, rgba(109, 40, 217, 0.22) 64%, transparent 78%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-2 {
      background: radial-gradient(circle at 50% 50%, rgba(14, 165, 233, 0.72) 0%, rgba(99, 102, 241, 0.52) 38%, rgba(59, 130, 246, 0.20) 66%, transparent 80%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-3 {
      background: radial-gradient(circle at 50% 50%, rgba(236, 72, 153, 0.52) 0%, rgba(168, 85, 247, 0.36) 42%, rgba(99, 102, 241, 0.16) 68%, transparent 80%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-4 {
      background: radial-gradient(circle at 50% 50%, rgba(20, 184, 166, 0.65) 0%, rgba(56, 189, 248, 0.42) 42%, rgba(139, 92, 246, 0.18) 66%, transparent 80%);
    }

    .dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-5,
    :root.dark #koharu-aurora-bg #koharu-aurora-orbs .koharu-aurora-orb-5 {
      background: radial-gradient(circle at 50% 50%, rgba(168, 85, 247, 0.48) 0%, rgba(56, 189, 248, 0.30) 45%, transparent 75%);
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
      background: #0b0718;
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
      background: radial-gradient(circle, rgba(217, 70, 239, 0.75), rgba(147, 51, 234, 0.35) 55%, transparent 75%);
      animation: koharu-aurora-drift-1 var(--aurora-dur-1, 20s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-2 {
      top: -15px;
      right: -25px;
      width: 170px;
      height: 170px;
      background: radial-gradient(circle, rgba(14, 165, 233, 0.70), rgba(99, 102, 241, 0.32) 55%, transparent 75%);
      animation: koharu-aurora-drift-2 var(--aurora-dur-2, 24s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-3 {
      bottom: -40px;
      left: 30%;
      width: 180px;
      height: 180px;
      background: radial-gradient(circle, rgba(236, 72, 153, 0.55), rgba(168, 85, 247, 0.34) 55%, transparent 75%);
      animation: koharu-aurora-drift-3 var(--aurora-dur-3, 28s) ease-in-out infinite alternate !important;
    }
    #koharu-glass-preview .koharu-preview-orb-4 {
      bottom: -30px;
      right: 25%;
      width: 170px;
      height: 170px;
      background: radial-gradient(circle, rgba(20, 184, 166, 0.60), rgba(56, 189, 248, 0.30) 55%, transparent 75%);
      animation: koharu-aurora-drift-4 var(--aurora-dur-4, 32s) ease-in-out infinite alternate !important;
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
  const VALID_PASTEBOARD_TONES = ['aurora-slate', 'midnight-indigo', 'neutral-graphite'];
  const DEFAULT_SETTINGS = {
    enabled: true,
    blur: 24,
    opacity: 0.78,
    animatedAurora: true,
    auroraSpeed: 1,
    auroraIntensity: 0.90,
    pasteboardTone: 'aurora-slate',
  };

  function resolveWorkspaceRgb(isDark, tone) {
    if (!isDark) return '236 232 246';
    if (tone === 'midnight-indigo') return '20 17 36';
    if (tone === 'neutral-graphite') return '32 32 38';
    return '28 24 46';
  }

  function clamp(val, min, max, fallback) {
    return typeof val === 'number' && isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const tone = VALID_PASTEBOARD_TONES.indexOf(src.pasteboardTone) >= 0
      ? src.pasteboardTone
      : DEFAULT_SETTINGS.pasteboardTone;
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
      blur: clamp(src.blur, 8, 32, DEFAULT_SETTINGS.blur),
      opacity: clamp(src.opacity, 0.4, 0.95, DEFAULT_SETTINGS.opacity),
      animatedAurora: typeof src.animatedAurora === 'boolean' ? src.animatedAurora : DEFAULT_SETTINGS.animatedAurora,
      auroraSpeed: clamp(src.auroraSpeed, 0.5, 2.0, DEFAULT_SETTINGS.auroraSpeed),
      auroraIntensity: clamp(src.auroraIntensity, 0.3, 1.0, DEFAULT_SETTINGS.auroraIntensity),
      pasteboardTone: tone,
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
          '<div class="koharu-aurora-orb koharu-aurora-orb-5"></div>' +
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
    const panelAlpha = Math.min(0.78, Math.max(0.42, (s.opacity - 0.4) * 0.65 + 0.42));
    const lightAlpha = Math.min(0.84, Math.max(0.24, (s.opacity - 0.4) * 0.78 + 0.22));
    const bgVal = s.enabled
      ? (isDark ? 'rgba(18, 15, 30, ' + panelAlpha.toFixed(3) + ')' : 'rgba(255, 252, 255, ' + lightAlpha.toFixed(3) + ')')
      : (isDark ? '#0b0b0b' : '#ffffff');
    const blurVal = s.enabled ? 'blur(' + s.blur + 'px) saturate(190%) contrast(102%)' : 'none';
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
      root.style.setProperty('--workspace-background-rgb', resolveWorkspaceRgb(isDark, s.pasteboardTone));
      root.style.setProperty('--surface-canvas', 'transparent');
    } else {
      root.style.removeProperty('--workspace-background-rgb');
      root.style.removeProperty('--surface-canvas');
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

  // Watch for theme switch (dark/light) on <html>
  const themeObserver = new MutationObserver(function() {
    applySettings(getSettings());
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  // Initial apply (head phase + once body is ready)
  applySettings(getSettings());
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      applySettings(getSettings());
    });
  }

  // 4. Injected Switch Markup Helper
  function renderSwitchMarkup(id, label, checked, disabled) {
    const stateAttr = checked ? 'checked' : 'unchecked';
    const bgClass = checked ? 'bg-primary' : 'bg-input';
    const translateClass = checked ? 'translate-x-4' : 'translate-x-0';
    const disabledAttr = disabled ? 'disabled' : '';
    const opacityClass = disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer';
    return \`
      <button type="button" role="switch" id="\${id}" aria-label="\${label}" aria-checked="\${checked}" data-state="\${stateAttr}" \${disabledAttr}
        class="group/switch focus-visible:border-ring focus-visible:ring-ring/50 peer inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent shadow-xs transition-all outline-none focus-visible:ring-[3px] \${bgClass} \${opacityClass}">
        <span data-state="\${stateAttr}" class="pointer-events-none block size-4 rounded-full bg-background ring-0 transition-transform \${translateClass}"></span>
      </button>
    \`;
  }

  function updateSwitchDOM(btn, checked) {
    if (!btn) return;
    const thumb = btn.querySelector('span');
    btn.setAttribute('aria-checked', String(checked));
    btn.setAttribute('data-state', checked ? 'checked' : 'unchecked');
    btn.classList.toggle('bg-primary', checked);
    btn.classList.toggle('bg-input', !checked);
    if (thumb) {
      thumb.setAttribute('data-state', checked ? 'checked' : 'unchecked');
      thumb.classList.toggle('translate-x-4', checked);
      thumb.classList.toggle('translate-x-0', !checked);
    }
  }

  // 5. Inject Acrylic Settings Section into Appearance Settings Page
  function tryInjectAcrylicSection() {
    try {
      const s = getSettings();
      if (document.body && s.enabled && !document.getElementById('koharu-aurora-bg')) {
        syncAuroraContainer(s);
      }

      // Check if Settings dialog/page is in the DOM
      const settingsRoot = document.querySelector('[data-slot="dialog-content"], main.settings-page, [role="dialog"], main:has(nav)');
      if (!settingsRoot) return;

      const existingSection = document.getElementById('acrylic-glass-section');
      if (existingSection) {
        if (!settingsRoot.contains(existingSection)) {
          existingSection.remove();
        } else {
          return;
        }
      }

      // Check if we are on the Appearance tab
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
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
                <span id="acrylic-speed-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${s.auroraSpeed.toFixed(1)}x</span>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Aurora Intensity</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Adjust brightness and opacity of ambient light orbs (30% - 100%).</p>
              </div>
              <div class="min-w-0 flex items-center gap-3">
                <input type="range" id="acrylic-intensity-slider" aria-label="Aurora Intensity" min="30" max="100" step="1" value="\${intensityPct}" \${auroraSubDisabled ? 'disabled' : ''}
                  style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
                <span id="acrylic-intensity-text" class="text-[11px] font-mono w-12 text-right text-muted-foreground">\${intensityPct}%</span>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
              <div>
                <p class="text-[12px] font-medium">Pasteboard Tone</p>
                <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Harmonize dark canvas pasteboard tint with frosted glass sidebars.</p>
              </div>
              <div class="min-w-0 flex justify-end">
                <select id="acrylic-pasteboard-tone-select" aria-label="Pasteboard Tone"
                  class="h-8 rounded-lg border border-border bg-background px-2.5 text-[11px] text-foreground">
                  <option value="aurora-slate" \${s.pasteboardTone === 'aurora-slate' ? 'selected' : ''}>Aurora Slate (28 24 46)</option>
                  <option value="midnight-indigo" \${s.pasteboardTone === 'midnight-indigo' ? 'selected' : ''}>Midnight Indigo (20 17 36)</option>
                  <option value="neutral-graphite" \${s.pasteboardTone === 'neutral-graphite' ? 'selected' : ''}>Neutral Graphite (32 32 38)</option>
                </select>
              </div>
            </div>
            <div class="py-3.5 border-t border-border">
              <div class="mb-2 flex items-center justify-between">
                <p class="text-[11px] font-medium text-muted-foreground">Live Material Preview</p>
                <span id="koharu-preview-summary" class="text-[10px] font-mono text-muted-foreground"></span>
              </div>
              <div id="koharu-glass-preview" data-aurora="\${s.enabled && s.animatedAurora ? 'true' : 'false'}">
                <div id="koharu-preview-orbs" class="koharu-preview-orbs" style="\${s.enabled && s.animatedAurora ? '' : 'display: none;'} opacity: \${s.auroraIntensity};">
                  <div class="koharu-preview-orb koharu-preview-orb-1"></div>
                  <div class="koharu-preview-orb koharu-preview-orb-2"></div>
                  <div class="koharu-preview-orb koharu-preview-orb-3"></div>
                  <div class="koharu-preview-orb koharu-preview-orb-4"></div>
                </div>
                <div class="relative z-10 grid grid-cols-2 gap-2.5">
                  <div data-preview-pane="true" class="rounded-xl border border-white/20 p-2.5 shadow-sm">
                    <p class="text-[11px] font-semibold text-foreground">Navigation Rail</p>
                    <p class="mt-0.5 text-[9px] text-muted-foreground">Page thumbnail list</p>
                  </div>
                  <div data-preview-pane="true" class="rounded-xl border border-white/20 p-2.5 shadow-sm">
                    <p class="text-[11px] font-semibold text-foreground">Inspector</p>
                    <p class="mt-0.5 text-[9px] text-muted-foreground">Layer typography</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      \`;

      sectionContainer.parentElement.appendChild(newSection);
      syncInjectedPreview(s);

      // Bind Event Listeners
      const toggleBtn = document.getElementById('acrylic-toggle-btn');
      const auroraBtn = document.getElementById('acrylic-aurora-toggle-btn');
      const blurSlider = document.getElementById('acrylic-blur-slider');
      const opacitySlider = document.getElementById('acrylic-opacity-slider');
      const speedSlider = document.getElementById('acrylic-speed-slider');
      const intensitySlider = document.getElementById('acrylic-intensity-slider');
      const pasteboardToneSelect = document.getElementById('acrylic-pasteboard-tone-select');
      const subOptions = document.getElementById('acrylic-sub-options');

      if (toggleBtn) {
        toggleBtn.addEventListener('click', function() {
          const cur = getSettings();
          const next = !cur.enabled;
          cur.enabled = next;
          saveSettings(cur);
          updateSwitchDOM(toggleBtn, next);
          if (subOptions) subOptions.style.display = next ? '' : 'none';
          if (auroraBtn) {
            auroraBtn.disabled = !next;
            auroraBtn.classList.toggle('opacity-50', !next);
            auroraBtn.classList.toggle('cursor-not-allowed', !next);
          }
        });
      }

      if (auroraBtn) {
        auroraBtn.addEventListener('click', function() {
          const cur = getSettings();
          const next = !cur.animatedAurora;
          cur.animatedAurora = next;
          saveSettings(cur);
          updateSwitchDOM(auroraBtn, next);
          if (speedSlider) speedSlider.disabled = !next;
          if (intensitySlider) intensitySlider.disabled = !next;
        });
      }

      if (blurSlider) {
        blurSlider.addEventListener('input', function(e) {
          const val = parseInt(e.target.value, 10);
          const lbl = document.getElementById('acrylic-blur-text');
          if (lbl) lbl.textContent = val + 'px';
          const cur = getSettings();
          cur.blur = val;
          saveSettings(cur);
        });
      }

      if (opacitySlider) {
        opacitySlider.addEventListener('input', function(e) {
          const val = parseInt(e.target.value, 10);
          const lbl = document.getElementById('acrylic-opacity-text');
          if (lbl) lbl.textContent = val + '%';
          const cur = getSettings();
          cur.opacity = val / 100;
          saveSettings(cur);
        });
      }

      if (speedSlider) {
        speedSlider.addEventListener('input', function(e) {
          const val = parseFloat(e.target.value);
          const lbl = document.getElementById('acrylic-speed-text');
          if (lbl) lbl.textContent = val.toFixed(1) + 'x';
          const cur = getSettings();
          cur.auroraSpeed = val;
          saveSettings(cur);
        });
      }

      if (intensitySlider) {
        intensitySlider.addEventListener('input', function(e) {
          const val = parseInt(e.target.value, 10);
          const lbl = document.getElementById('acrylic-intensity-text');
          if (lbl) lbl.textContent = val + '%';
          const cur = getSettings();
          cur.auroraIntensity = val / 100;
          saveSettings(cur);
        });
      }

      if (pasteboardToneSelect) {
        pasteboardToneSelect.addEventListener('change', function(e) {
          const cur = getSettings();
          cur.pasteboardTone = e.target.value;
          saveSettings(cur);
        });
      }
    } catch (e) {
      console.warn('[koharu-acrylic] Error injecting settings section:', e);
    }
  }

  // 6. Observer for dynamic React route/modal mounting
  const obs = new MutationObserver(function() {
    tryInjectAcrylicSection();
  });
  obs.observe(document.body || document.documentElement, { childList: true, subtree: true });
  setTimeout(tryInjectAcrylicSection, 150);
  setTimeout(tryInjectAcrylicSection, 600);
})();
</script>
<script id="koharu-agy-loader">
(function() {
  var retryDelays = [400, 1000, 2000, 4000];
  function loadOverlay(attempt) {
    try {
      if (window.__KOHARU_AGY_OVERLAY_MOUNTED__) return;
      var old = document.getElementById('koharu-agy-overlay-script');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var s = document.createElement('script');
      s.id = 'koharu-agy-overlay-script';
      s.async = true;
      s.src = 'http://127.0.0.1:17420/koharu-overlay.js';
      s.onerror = function() {
        try { s.remove(); } catch (_) {}
        if (attempt < retryDelays.length) {
          setTimeout(function() { loadOverlay(attempt + 1); }, retryDelays[attempt]);
        }
      };
      (document.head || document.documentElement).appendChild(s);
    } catch (_) {}
  }
  loadOverlay(0);
})();
</script>
`;

const patchedHtml = origHtml.replace('</head>', injectionScript + '</head>');
console.log('Original HTML size:', origHtml.length);
console.log('Patched HTML size:', patchedHtml.length);

console.log('Patching PE binary:', appExe);
patchExe(bakExe, appExe, patchedHtml);
console.log('Patched Tauri host binary successfully!');

const launcherBuildScript = path.join(__dirname, 'agy-launcher', 'build.mjs');
if (fs.existsSync(launcherBuildScript)) {
  console.log('Building integrated native AGY launcher:', srcExe);
  execFileSync(process.execPath, [launcherBuildScript, srcExe], { stdio: 'inherit', cwd: root });
}
