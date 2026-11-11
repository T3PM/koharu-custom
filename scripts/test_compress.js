const fs = require('fs');
const zlib = require('zlib');
const exe = fs.readFileSync('target/release/koharu.exe');
const origSlice = exe.slice(0x46aa7ef, 0x46aa7ef + 2347);
const origHtml = zlib.brotliDecompressSync(origSlice).toString('utf8');

console.log('Original HTML size:', origHtml.length);
console.log('Original Brotli size:', origSlice.length);

// Let's create an injected script that adds Acrylic Glass styles and functionality
const injectionScript = `
<script id="koharu-acrylic-patch">
(function() {
  // 1. Inject Acrylic CSS
  const style = document.createElement('style');
  style.id = 'koharu-acrylic-css';
  style.textContent = \`
    :root[data-glass='true'] {
      --glass-bg: rgba(255, 255, 255, var(--glass-opacity, 0.8));
      --glass-blur: 16px;
      --glass-border: rgba(255, 255, 255, 0.18);
    }
    .dark[data-glass='true'] {
      --glass-bg: rgba(18, 18, 20, var(--glass-opacity, 0.8));
      --glass-border: rgba(255, 255, 255, 0.08);
    }
    .glass-surface {
      background: var(--glass-bg, var(--surface-panel)) !important;
      backdrop-filter: blur(var(--glass-blur, 16px)) saturate(160%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 16px)) saturate(160%) !important;
      border-color: var(--glass-border, var(--border)) !important;
    }
    .glass-slider-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 0;
      border-top: 1px solid rgba(255,255,255,0.06);
    }
    .glass-slider-label {
      font-size: 13px;
      font-weight: 500;
    }
    .glass-slider-desc {
      font-size: 11px;
      color: rgba(255,255,255,0.5);
    }
  \`;
  document.head.appendChild(style);

  // 2. Settings persistence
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

  // Apply immediately
  const currentSettings = getSettings();
  applySettings(currentSettings);

  // 3. Observer to tag glass surfaces and inject Appearance UI
  const observer = new MutationObserver(() => {
    // Tag titlebar, sidebars, toolbars
    const selectors = [
      'header', 'nav', 'aside',
      '[data-tauri-drag-region]',
      'footer',
      '.border-r', '.border-l', '.border-b'
    ];
    // Check for Settings Appearance page
    injectAppearanceUI();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  function injectAppearanceUI() {
    if (document.getElementById('acrylic-glass-section')) return;
    // Find Appearance form / container
    const h1s = Array.from(document.querySelectorAll('h1, h2, h3, span, div'));
    const appearanceHeader = h1s.find(el => el.textContent.trim() === 'Appearance' || el.textContent.trim() === 'การปรากฏ');
    if (!appearanceHeader) return;

    // Find the section containing Theme and Language
    const langSelect = document.querySelector('button[role="combobox"]');
    if (!langSelect) return;
    const langRow = langSelect.closest('.grid, .flex, div');
    if (!langRow || !langRow.parentElement) return;

    const parent = langRow.parentElement;
    const s = getSettings();

    const sec = document.createElement('div');
    sec.id = 'acrylic-glass-section';
    sec.className = 'mt-6 pt-6 border-t border-border/60';
    sec.innerHTML = \`
      <div style="margin-bottom: 16px;">
        <h3 style="font-size: 14px; font-weight: 600; margin: 0 0 4px 0;">Acrylic Glass</h3>
        <p style="font-size: 12px; color: var(--muted-foreground, #888); margin: 0;">Translucent frosted glass surfaces with real-time backdrop blur.</p>
      </div>
      <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px 18px;">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px;">
          <div>
            <div style="font-size: 13px; font-weight: 500;">Acrylic Glass Theme</div>
            <div style="font-size: 11px; color: rgba(255,255,255,0.5);">Enable frosted glass effect on sidebars and toolbars.</div>
          </div>
          <label style="position: relative; display: inline-block; width: 44px; height: 24px; cursor: pointer;">
            <input type="checkbox" id="acrylic-toggle" \${s.enabled ? 'checked' : ''} style="opacity: 0; width: 0; height: 0;">
            <span style="position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0; background-color: \${s.enabled ? '#e11d48' : '#333'}; transition: .3s; border-radius: 24px;"></span>
            <span style="position: absolute; height: 18px; width: 18px; left: \${s.enabled ? '23px' : '3px'}; bottom: 3px; background-color: white; transition: .3s; border-radius: 50%;"></span>
          </label>
        </div>
        <div id="acrylic-controls" style="\${s.enabled ? '' : 'opacity: 0.4; pointer-events: none;'}">
          <div style="margin-top: 12px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.06);">
            <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px;">
              <span>Blur Radius</span>
              <span id="acrylic-blur-val">\${s.blur}px</span>
            </div>
            <input type="range" id="acrylic-blur-slider" min="8" max="32" value="\${s.blur}" style="width: 100%; accent-color: #e11d48; cursor: pointer;">
          </div>
          <div style="margin-top: 12px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.06);">
            <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 6px;">
              <span>Opacity</span>
              <span id="acrylic-opacity-val">\${Math.round(s.opacity * 100)}%</span>
            </div>
            <input type="range" id="acrylic-opacity-slider" min="40" max="95" value="\${Math.round(s.opacity * 100)}" style="width: 100%; accent-color: #e11d48; cursor: pointer;">
          </div>
        </div>
      </div>
    \`;

    parent.appendChild(sec);

    // Wire up events
    const toggle = sec.querySelector('#acrylic-toggle');
    const blurSlider = sec.querySelector('#acrylic-blur-slider');
    const opacitySlider = sec.querySelector('#acrylic-opacity-slider');
    const blurVal = sec.querySelector('#acrylic-blur-val');
    const opacityVal = sec.querySelector('#acrylic-opacity-val');
    const controls = sec.querySelector('#acrylic-controls');

    toggle.addEventListener('change', (e) => {
      const cfg = getSettings();
      cfg.enabled = e.target.checked;
      saveSettings(cfg);
      controls.style.opacity = cfg.enabled ? '1' : '0.4';
      controls.style.pointerEvents = cfg.enabled ? 'auto' : 'none';
      const bgSpan = toggle.parentElement.querySelector('span:first-of-type');
      const knob = toggle.parentElement.querySelector('span:last-of-type');
      bgSpan.style.backgroundColor = cfg.enabled ? '#e11d48' : '#333';
      knob.style.left = cfg.enabled ? '23px' : '3px';
    });

    blurSlider.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      blurVal.textContent = val + 'px';
      const cfg = getSettings();
      cfg.blur = val;
      saveSettings(cfg);
    });

    opacitySlider.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      opacityVal.textContent = val + '%';
      const cfg = getSettings();
      cfg.opacity = val / 100;
      saveSettings(cfg);
    });
  }
})();
</script>
`;

// Insert injectionScript before </head>
const patchedHtml = origHtml.replace('</head>', injectionScript + '</head>');
console.log('Patched HTML size:', patchedHtml.length);

const compressed = zlib.brotliCompressSync(Buffer.from(patchedHtml, 'utf8'), {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: patchedHtml.length
  }
});
console.log('Compressed patched size:', compressed.length);
console.log('Available space:', origSlice.length);
console.log('Difference:', origSlice.length - compressed.length);
