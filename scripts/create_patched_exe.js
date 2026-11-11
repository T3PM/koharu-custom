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
  // 1. Inject Styles
  const style = document.createElement('style');
  style.id = 'koharu-acrylic-styles';
  style.textContent = \`
    :root[data-glass='true'] {
      --glass-bg: rgba(255, 255, 255, var(--glass-opacity, 0.8));
      --glass-blur: 16px;
      --glass-border: rgba(255, 255, 255, 0.18);
    }
    .dark[data-glass='true'], :root[data-glass='true'] .dark {
      --glass-bg: rgba(18, 18, 20, var(--glass-opacity, 0.8));
      --glass-border: rgba(255, 255, 255, 0.08);
    }
    .glass-surface,
    :root[data-glass='true'] [data-tauri-drag-region],
    :root[data-glass='true'] header,
    :root[data-glass='true'] aside,
    :root[data-glass='true'] footer {
      background-color: var(--glass-bg, var(--surface-panel)) !important;
      backdrop-filter: blur(var(--glass-blur, 16px)) saturate(160%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 16px)) saturate(160%) !important;
    }
  \`;
  document.head.appendChild(style);

  // 2. Settings Management
  const STORAGE_KEY = 'koharu_glass_settings';
  function getSettings() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch(e) {}
    return { enabled: true, blur: 16, opacity: 0.8 };
  }
  function saveSettings(s) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    applySettings(s);
  }
  function applySettings(s) {
    const root = document.documentElement;
    if (s.enabled) {
      root.setAttribute('data-glass', 'true');
      root.style.setProperty('--glass-blur', s.blur + 'px');
      root.style.setProperty('--glass-opacity', s.opacity);
    } else {
      root.removeAttribute('data-glass');
      root.style.removeProperty('--glass-blur');
      root.style.removeProperty('--glass-opacity');
    }
  }

  // Initial apply
  applySettings(getSettings());

  // 3. UI Injection
  function checkAndInjectUI() {
    if (document.getElementById('acrylic-glass-section')) return;

    // Check if we are on the Appearance page
    const pageText = document.body.innerText || '';
    if (!pageText.includes('Appearance') && !pageText.includes('Match your workspace')) return;

    // Find the Language select trigger or theme buttons
    const langTrigger = document.querySelector('button[role="combobox"], [data-slot="select-trigger"]');
    if (!langTrigger) return;

    const row = langTrigger.closest('.grid') || langTrigger.parentElement;
    const sectionContainer = row ? row.closest('section') : null;
    if (!sectionContainer || !sectionContainer.parentElement) return;

    const s = getSettings();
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
            <button type="button" id="acrylic-toggle-btn" role="switch" aria-checked="\${s.enabled}" data-state="\${s.enabled ? 'checked' : 'unchecked'}"
              style="position: relative; display: inline-flex; height: 18.4px; width: 32px; shrink: 0; cursor: pointer; align-items: center; border-radius: 9999px; border: 1px solid transparent; transition: all 0.2s; outline: none; background-color: \${s.enabled ? 'var(--primary, #e11d48)' : 'var(--input, #333)'};">
              <span style="pointer-events: none; display: block; height: 14px; width: 14px; border-radius: 9999px; background-color: #fff; transition: transform 0.2s; transform: translateX(\${s.enabled ? '15px' : '2px'});"></span>
            </button>
          </div>
        </div>
        <div id="acrylic-sub-options" style="\${s.enabled ? '' : 'display: none;'}">
          <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
            <div>
              <p class="text-[12px] font-medium">Blur Radius</p>
              <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Adjust background frosted blur intensity (8px - 32px).</p>
            </div>
            <div class="min-w-0 flex items-center gap-3">
              <input type="range" id="acrylic-blur-slider" min="8" max="32" value="\${s.blur}"
                style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
              <span id="acrylic-blur-text" class="text-[11px] font-mono w-10 text-right text-muted-foreground">\${s.blur}px</span>
            </div>
          </div>
          <div class="grid grid-cols-[minmax(150px,0.9fr)_minmax(220px,1.1fr)] gap-6 py-3.5 items-center border-t border-border">
            <div>
              <p class="text-[12px] font-medium">Glass Opacity</p>
              <p class="mt-0.5 text-[10px] leading-4 text-muted-foreground">Adjust surface background opacity (40% - 95%).</p>
            </div>
            <div class="min-w-0 flex items-center gap-3">
              <input type="range" id="acrylic-opacity-slider" min="40" max="95" value="\${Math.round(s.opacity * 100)}"
                style="flex: 1; accent-color: var(--primary, #e11d48); cursor: pointer; height: 4px;">
              <span id="acrylic-opacity-text" class="text-[11px] font-mono w-10 text-right text-muted-foreground">\${Math.round(s.opacity * 100)}%</span>
            </div>
          </div>
        </div>
      </div>
    \`;

    sectionContainer.parentElement.appendChild(newSection);

    // Event handlers
    const toggleBtn = document.getElementById('acrylic-toggle-btn');
    const subOptions = document.getElementById('acrylic-sub-options');
    const blurSlider = document.getElementById('acrylic-blur-slider');
    const blurText = document.getElementById('acrylic-blur-text');
    const opacitySlider = document.getElementById('acrylic-opacity-slider');
    const opacityText = document.getElementById('acrylic-opacity-text');

    toggleBtn.addEventListener('click', () => {
      const cfg = getSettings();
      cfg.enabled = !cfg.enabled;
      saveSettings(cfg);
      toggleBtn.setAttribute('aria-checked', String(cfg.enabled));
      toggleBtn.style.backgroundColor = cfg.enabled ? 'var(--primary, #e11d48)' : 'var(--input, #333)';
      toggleBtn.firstElementChild.style.transform = cfg.enabled ? 'translateX(15px)' : 'translateX(2px)';
      subOptions.style.display = cfg.enabled ? 'block' : 'none';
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
