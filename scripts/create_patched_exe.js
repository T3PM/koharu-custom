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
      --glass-bg: rgba(255, 255, 255, var(--glass-opacity, 0.78));
      --glass-blur: 20px;
      --glass-border: rgba(255, 255, 255, 0.4);
      --aurora-speed: 1;
      --aurora-intensity: 0.85;
    }
    .dark[data-glass='true'], :root[data-glass='true'] .dark {
      --glass-bg: rgba(18, 18, 20, var(--glass-opacity, 0.78));
      --glass-border: rgba(255, 255, 255, 0.1);
    }
    .glass-surface,
    :root[data-glass='true'] [data-tauri-drag-region],
    :root[data-glass='true'] header,
    :root[data-glass='true'] aside,
    :root[data-glass='true'] footer {
      background-color: var(--glass-bg, var(--surface-panel)) !important;
      backdrop-filter: blur(var(--glass-blur, 20px)) saturate(160%) !important;
      -webkit-backdrop-filter: blur(var(--glass-blur, 20px)) saturate(160%) !important;
    }
    :root[data-glass='true'] .koharu-aurora-canvas,
    :root[data-glass='true'] .settings-page > main {
      background-color: color-mix(in srgb, var(--surface-canvas, #ffffff) calc(var(--glass-opacity, 0.78) * 70%), transparent) !important;
      backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.5)) !important;
      -webkit-backdrop-filter: blur(calc(var(--glass-blur, 20px) * 0.5)) !important;
    }
    :root[data-glass='true'] .settings-page {
      background-color: transparent !important;
    }
    :root[data-glass='true'] body > div:not(#koharu-aurora-bg) {
      position: relative;
      z-index: 10;
    }
    @keyframes koharu-aurora-drift-1 {
      0% { transform: translate3d(-6%, -4%, 0) scale(1) rotate(0deg); }
      50% { transform: translate3d(8%, 6%, 0) scale(1.12) rotate(12deg); }
      100% { transform: translate3d(-2%, 10%, 0) scale(0.95) rotate(-8deg); }
    }
    @keyframes koharu-aurora-drift-2 {
      0% { transform: translate3d(6%, -6%, 0) scale(1.05) rotate(0deg); }
      50% { transform: translate3d(-10%, 4%, 0) scale(0.92) rotate(-14deg); }
      100% { transform: translate3d(4%, 8%, 0) scale(1.1) rotate(10deg); }
    }
    @keyframes koharu-aurora-drift-3 {
      0% { transform: translate3d(0%, 8%, 0) scale(0.96) rotate(0deg); }
      50% { transform: translate3d(10%, -6%, 0) scale(1.1) rotate(16deg); }
      100% { transform: translate3d(-8%, -2%, 0) scale(1.02) rotate(-10deg); }
    }
    #koharu-aurora-bg {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      overflow: hidden;
      user-select: none;
      background-color: #f4f1f8;
    }
    .dark #koharu-aurora-bg, :root.dark #koharu-aurora-bg {
      background-color: #07050f;
    }
    #koharu-aurora-orbs {
      position: absolute;
      inset: 0;
      transition: opacity 250ms ease !important;
    }
    #koharu-aurora-bg .koharu-aurora-orb {
      position: absolute;
      border-radius: 9999px;
      filter: blur(72px);
      will-change: transform;
    }
    #koharu-aurora-bg .koharu-aurora-orb-1 {
      top: -12%;
      left: -8%;
      width: 55vw;
      height: 55vw;
      background: radial-gradient(circle, rgba(217, 70, 239, 0.42), rgba(139, 92, 246, 0.14) 60%, transparent 75%);
      animation: koharu-aurora-drift-1 18s ease-in-out infinite alternate !important;
    }
    #koharu-aurora-bg .koharu-aurora-orb-2 {
      top: 14%;
      right: -10%;
      width: 50vw;
      height: 50vw;
      background: radial-gradient(circle, rgba(6, 182, 212, 0.36), rgba(99, 102, 241, 0.14) 60%, transparent 75%);
      animation: koharu-aurora-drift-2 22s ease-in-out infinite alternate !important;
    }
    #koharu-aurora-bg .koharu-aurora-orb-3 {
      bottom: -15%;
      left: 22%;
      width: 52vw;
      height: 52vw;
      background: radial-gradient(circle, rgba(244, 63, 94, 0.34), rgba(245, 158, 11, 0.12) 60%, transparent 75%);
      animation: koharu-aurora-drift-3 26s ease-in-out infinite alternate !important;
    }
    #koharu-aurora-bg[data-aurora-paused='true'] .koharu-aurora-orb {
      animation-play-state: paused !important;
    }
    #koharu-aurora-noise {
      position: absolute;
      inset: 0;
      opacity: 0.03;
      background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    }
    @media (prefers-reduced-motion: reduce) {
      #koharu-aurora-bg .koharu-aurora-orb {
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
    const src = raw && typeof raw === 'object' ? raw : {};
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
  function updateAuroraPauseState() {
    const bg = document.getElementById('koharu-aurora-bg');
    if (!bg) return;
    const paused = Boolean(document.hidden || windowBlurred);
    if (paused) {
      bg.setAttribute('data-aurora-paused', 'true');
    } else {
      bg.removeAttribute('data-aurora-paused');
    }
    const orbs = bg.querySelectorAll('.koharu-aurora-orb');
    for (let i = 0; i < orbs.length; i++) {
      orbs[i].style.animationPlayState = paused ? 'paused' : 'running';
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
        '</div>' +
        '<div id="koharu-aurora-noise"></div>';
      document.body.insertBefore(bg, document.body.firstChild);
    }

    const orbsWrap = document.getElementById('koharu-aurora-orbs');
    if (orbsWrap) {
      orbsWrap.style.display = s.animatedAurora ? 'block' : 'none';
      orbsWrap.style.opacity = String(s.auroraIntensity);
      const speed = Math.max(0.25, s.auroraSpeed);
      const orb1 = orbsWrap.querySelector('.koharu-aurora-orb-1');
      const orb2 = orbsWrap.querySelector('.koharu-aurora-orb-2');
      const orb3 = orbsWrap.querySelector('.koharu-aurora-orb-3');
      if (orb1) orb1.style.animationDuration = (18 / speed).toFixed(2) + 's';
      if (orb2) orb2.style.animationDuration = (22 / speed).toFixed(2) + 's';
      if (orb3) orb3.style.animationDuration = (26 / speed).toFixed(2) + 's';
    }
    updateAuroraPauseState();
  }

  function applySettings(raw) {
    const s = normalizeSettings(raw);
    const root = document.documentElement;
    root.setAttribute('data-glass', s.enabled ? 'true' : 'false');
    root.setAttribute('data-aurora', s.enabled && s.animatedAurora ? 'true' : 'false');
    root.style.setProperty('--glass-blur', s.blur + 'px');
    root.style.setProperty('--glass-opacity', String(s.opacity));
    root.style.setProperty('--aurora-speed', String(s.auroraSpeed));
    root.style.setProperty('--aurora-intensity', String(s.auroraIntensity));
    syncAuroraContainer(s);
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

  function checkAndInjectUI() {
    const s = getSettings();
    if (document.body && s.enabled && !document.getElementById('koharu-aurora-bg')) {
      syncAuroraContainer(s);
    }

    if (document.getElementById('acrylic-glass-section')) return;

    // Check if we are on the Appearance page and avoid duplicating native React controls
    const pageText = document.body ? (document.body.innerText || '') : '';
    if (!pageText.includes('Appearance') && !pageText.includes('Match your workspace')) return;
    if (pageText.includes('Acrylic Glass') || document.querySelector('[aria-label="Acrylic Glass Theme"]')) return;

    // Find the Language select trigger or theme buttons
    const langTrigger = document.querySelector('button[role="combobox"], [data-slot="select-trigger"]');
    if (!langTrigger) return;

    const row = langTrigger.closest('.grid') || langTrigger.parentElement;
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
