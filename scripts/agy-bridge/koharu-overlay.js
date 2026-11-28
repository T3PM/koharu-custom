(function () {
  if (window.__KOHARU_AGY_OVERLAY_MOUNTED__) return
  window.__KOHARU_AGY_OVERLAY_MOUNTED__ = true

  const BRIDGE_ORIGIN = 'http://127.0.0.1:17420'
  const ALLOWED_COMMANDS = new Set([
    'get_project',
    'get_pages',
    'get_page',
    'select_page',
    'create_project',
    'import_folder_as_project',
    'set_page_chapter',
    'get_thumbnail',
    'get_fonts',
    'get_glossary',
    'add_glossary_entry',
    'update_glossary_entry',
    'update_character_profile',
    'delete_glossary_entries',
    'set_bubble_speaker',
    'set_balloon_shape',
    'set_typography',
    'set_source_text',
    'set_translation',
    'set_visibility',
    'set_geometry',
    'move_layer',
    'add_text_box',
    'delete_layers',
    'get_preferences',
    'get_translation_models',
    'save_preferences',
    'process',
    'undo',
    'refresh_ui',
  ])

  let tauriInvoke = function (cmd, args) {
    const internals = window.__TAURI_INTERNALS__
    if (!internals || typeof internals.invoke !== 'function') {
      return Promise.reject(new Error('__TAURI_INTERNALS__.invoke unavailable'))
    }
    return internals.invoke(cmd, args || {})
  }

  function queryFirst(selector) {
    if (typeof document.querySelector !== 'function') return null
    try {
      return document.querySelector(selector)
    } catch (_) {
      return null
    }
  }

  function setStyleIfChanged(el, prop, value) {
    if (!el || !el.style) return
    if (el.style[prop] !== value) {
      el.style[prop] = value
    }
  }

  function detectThemeMode() {
    const rootEl = document.documentElement
    if (rootEl && rootEl.classList && rootEl.classList.contains('dark')) return 'dark'
    if (document.body && document.body.classList && document.body.classList.contains('dark')) return 'dark'
    return 'light'
  }

  const root = document.createElement('div')
  root.id = 'koharu-agy-overlay-root'
  Object.assign(root.style, {
    position: 'fixed',
    right: '18px',
    bottom: '42px',
    top: 'auto',
    zIndex: '2147483000',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: '10px',
    pointerEvents: 'none',
  })

  const drawer = document.createElement('div')
  drawer.id = 'koharu-agy-drawer'
  Object.assign(drawer.style, {
    display: 'none',
    width: '430px',
    height: '640px',
    maxWidth: 'calc(100vw - 36px)',
    maxHeight: 'calc(100vh - 108px)',
    right: '18px',
    bottom: '42px',
    top: 'auto',
    borderRadius: '20px',
    overflow: 'hidden',
    border: '1px solid rgba(255, 255, 255, 0.16)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 8px 28px rgba(14, 10, 30, 0.20)',
    background: 'rgba(22, 18, 40, 0.56)',
    backdropFilter: 'blur(28px) saturate(190%)',
    webkitBackdropFilter: 'blur(28px) saturate(190%)',
    pointerEvents: 'auto',
  })

  const iframe = document.createElement('iframe')
  iframe.id = 'koharu-agy-panel-iframe'
  iframe.src = BRIDGE_ORIGIN + '/panel'
  iframe.setAttribute('title', 'Koharu AGY Director')
  Object.assign(iframe.style, {
    width: '100%',
    height: '100%',
    border: '0',
    background: 'transparent',
  })
  drawer.appendChild(iframe)

  const toggleBtn = document.createElement('button')
  toggleBtn.id = 'koharu-agy-toggle'
  toggleBtn.type = 'button'
  toggleBtn.textContent = 'AGY Director'
  Object.assign(toggleBtn.style, {
    pointerEvents: 'auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '7px',
    padding: '8px 16px',
    borderRadius: '999px',
    border: '1px solid rgba(255, 255, 255, 0.20)',
    background: 'rgba(30, 24, 56, 0.72)',
    color: '#f4f1fc',
    fontSize: '12px',
    fontWeight: '600',
    letterSpacing: '0.01em',
    cursor: 'pointer',
    backdropFilter: 'blur(20px) saturate(180%)',
    webkitBackdropFilter: 'blur(20px) saturate(180%)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.26), 0 4px 16px rgba(14, 10, 30, 0.18)',
  })

  const headerBtn = document.createElement('button')
  headerBtn.id = 'koharu-agy-header-btn'
  headerBtn.type = 'button'
  headerBtn.textContent = 'AGY Director'
  headerBtn.title = 'Toggle Koharu AGY Director'
  Object.assign(headerBtn.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    height: '28px',
    padding: '0 11px',
    borderRadius: '999px',
    border: '1px solid rgba(196, 181, 253, 0.34)',
    background: 'rgba(139, 92, 246, 0.24)',
    color: '#f4f1fc',
    fontSize: '11px',
    fontWeight: '600',
    lineHeight: '1',
    letterSpacing: '0.01em',
    whiteSpace: 'nowrap',
    flexShrink: '0',
    cursor: 'pointer',
    backdropFilter: 'blur(16px) saturate(180%)',
    webkitBackdropFilter: 'blur(16px) saturate(180%)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 2px 8px rgba(14, 10, 30, 0.20)',
    transition: 'background 120ms ease, border-color 120ms ease',
  })

  let isOpen = false
  let lastAppliedThemeKey = ''

  function applyControlTheme() {
    const mode = detectThemeMode()
    const key = mode + ':' + (isOpen ? '1' : '0')
    if (key === lastAppliedThemeKey) return
    lastAppliedThemeKey = key
    if (mode === 'dark') {
      setStyleIfChanged(
        headerBtn,
        'background',
        isOpen ? 'rgba(139, 92, 246, 0.42)' : 'rgba(139, 92, 246, 0.24)',
      )
      setStyleIfChanged(
        headerBtn,
        'border',
        isOpen ? '1px solid rgba(216, 180, 254, 0.62)' : '1px solid rgba(196, 181, 253, 0.34)',
      )
      setStyleIfChanged(headerBtn, 'color', '#f4f1fc')
      setStyleIfChanged(
        headerBtn,
        'boxShadow',
        'inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 2px 8px rgba(14, 10, 30, 0.20)',
      )
      setStyleIfChanged(toggleBtn, 'background', 'rgba(30, 24, 56, 0.78)')
      setStyleIfChanged(toggleBtn, 'color', '#f4f1fc')
      setStyleIfChanged(toggleBtn, 'border', '1px solid rgba(255, 255, 255, 0.20)')
    } else {
      setStyleIfChanged(
        headerBtn,
        'background',
        isOpen ? 'rgba(109, 40, 217, 0.22)' : 'rgba(109, 40, 217, 0.12)',
      )
      setStyleIfChanged(
        headerBtn,
        'border',
        isOpen ? '1px solid rgba(109, 40, 217, 0.52)' : '1px solid rgba(109, 40, 217, 0.28)',
      )
      setStyleIfChanged(headerBtn, 'color', '#2e1065')
      setStyleIfChanged(
        headerBtn,
        'boxShadow',
        'inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 1px 4px rgba(14, 10, 30, 0.08)',
      )
      setStyleIfChanged(toggleBtn, 'background', 'rgba(248, 246, 255, 0.86)')
      setStyleIfChanged(toggleBtn, 'color', '#2e1065')
      setStyleIfChanged(toggleBtn, 'border', '1px solid rgba(109, 40, 217, 0.25)')
    }
  }

  function notifyIframeHello(shouldSync) {
    try {
      if (!iframe.contentWindow) return
      iframe.contentWindow.postMessage({ type: 'koharu-agy:host-hello' }, BRIDGE_ORIGIN)
      iframe.contentWindow.postMessage({ type: 'koharu-agy:theme', theme: detectThemeMode() }, BRIDGE_ORIGIN)
      if (shouldSync) {
        iframe.contentWindow.postMessage({ type: 'koharu-agy:trigger', action: 'sync' }, BRIDGE_ORIGIN)
      }
    } catch (_) {}
  }

  iframe.addEventListener('load', function () {
    notifyIframeHello(true)
    setTimeout(function () { notifyIframeHello(true) }, 160)
  })

  function collectToolbarButtons(container) {
    if (!container) return []
    if (typeof container.querySelectorAll === 'function') {
      try {
        const list = container.querySelectorAll('button')
        if (list && list.length) {
          const out = []
          for (let i = 0; i < list.length; i += 1) {
            if (list[i] && list[i] !== headerBtn && list[i].id !== 'koharu-agy-header-btn') {
              out.push(list[i])
            }
          }
          if (out.length) return out
        }
      } catch (_) {}
    }
    const walked = []
    function walk(node) {
      if (!node || !node.children) return
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i]
        if (!child || child === headerBtn || child.id === 'koharu-agy-header-btn') continue
        if (String(child.tagName || '').toUpperCase() === 'BUTTON') {
          walked.push(child)
        }
        walk(child)
      }
    }
    walk(container)
    return walked
  }

  function findPrimaryActionButton(mainHeader) {
    const buttons = collectToolbarButtons(mainHeader)
    if (!buttons.length) return null
    for (let i = buttons.length - 1; i >= 0; i -= 1) {
      const btn = buttons[i]
      const label = typeof btn.textContent === 'string' ? btn.textContent.trim().toLowerCase() : ''
      if (label === 'run' || label === 'stop') return btn
    }
    return buttons[buttons.length - 1]
  }

  function isDescendantOf(ancestor, node) {
    if (!ancestor || !node) return false
    if (ancestor === node) return true
    if (typeof ancestor.contains === 'function') {
      try {
        return ancestor.contains(node)
      } catch (_) {}
    }
    let cur = node
    while (cur) {
      if (cur === ancestor) return true
      cur = cur.parentNode || cur.parentElement
    }
    return false
  }

  function isElementVisibleInDom(el) {
    if (!el) return false
    let cur = el
    while (cur && cur !== document && cur !== document.documentElement) {
      const ariaHidden =
        typeof cur.getAttribute === 'function'
          ? cur.getAttribute('aria-hidden')
          : (cur.attributes ? cur.attributes['aria-hidden'] : null)
      if (ariaHidden === 'true') return false
      if (cur.classList && typeof cur.classList.contains === 'function' && cur.classList.contains('hidden')) {
        return false
      }
      if (typeof cur.className === 'string' && /(?:^|\s)hidden(?:\s|$)/.test(cur.className)) {
        return false
      }
      if (cur.style && cur.style.display === 'none') {
        return false
      }
      if (typeof getComputedStyle === 'function') {
        try {
          if (getComputedStyle(cur).display === 'none') return false
        } catch (_) {}
      }
      cur = cur.parentNode || cur.parentElement
    }
    if (typeof el.getClientRects === 'function') {
      try {
        const rects = el.getClientRects()
        if (rects && rects.length === 0) return false
      } catch (_) {}
    }
    return true
  }

  function isStartViewHeader(header) {
    if (!header) return false
    let cur = header.parentNode || header.parentElement
    if (cur && String(cur.tagName || '').toUpperCase() === 'SECTION') return true
    while (cur && cur !== document && cur !== document.documentElement) {
      const labelledBy =
        typeof cur.getAttribute === 'function'
          ? cur.getAttribute('aria-labelledby')
          : (cur.attributes ? cur.attributes['aria-labelledby'] : null)
      if (labelledBy === 'start-title') return true
      cur = cur.parentNode || cur.parentElement
    }
    if (typeof header.querySelector === 'function') {
      try {
        if (header.querySelector('#start-title')) return true
      } catch (_) {}
    }
    return false
  }

  function findVisibleMainHeader() {
    if (typeof document.querySelectorAll === 'function') {
      try {
        const headers = document.querySelectorAll('main header')
        if (headers && headers.length) {
          for (let i = 0; i < headers.length; i += 1) {
            if (isElementVisibleInDom(headers[i]) && !isStartViewHeader(headers[i])) return headers[i]
          }
          return null
        }
      } catch (_) {}
    }
    const single = queryFirst('main header')
    return isElementVisibleInDom(single) && !isStartViewHeader(single) ? single : null
  }

  function ensureHeaderButton() {
    if (typeof document.querySelectorAll === 'function') {
      try {
        const docDupes = document.querySelectorAll('#koharu-agy-header-btn')
        for (let i = 0; i < docDupes.length; i += 1) {
          if (docDupes[i] !== headerBtn) {
            const p = docDupes[i].parentNode || docDupes[i].parentElement
            if (p && typeof p.removeChild === 'function') p.removeChild(docDupes[i])
          }
        }
      } catch (_) {}
    }
    const mainHeader = findVisibleMainHeader()
    if (!mainHeader) {
      const curParent = headerBtn.parentNode || headerBtn.parentElement
      if (curParent && typeof curParent.removeChild === 'function') {
        curParent.removeChild(headerBtn)
      }
      if (headerBtn.parentNode) headerBtn.parentNode = null
      if (headerBtn.parentElement) headerBtn.parentElement = null
      return false
    }
    if (typeof mainHeader.querySelectorAll === 'function') {
      try {
        const dupes = mainHeader.querySelectorAll('#koharu-agy-header-btn')
        for (let i = 0; i < dupes.length; i += 1) {
          if (dupes[i] !== headerBtn) {
            const p = dupes[i].parentNode || dupes[i].parentElement
            if (p && typeof p.removeChild === 'function') p.removeChild(dupes[i])
          }
        }
      } catch (_) {}
    }
    const anchorBtn = findPrimaryActionButton(mainHeader)
    const targetParent = (anchorBtn && (anchorBtn.parentNode || anchorBtn.parentElement)) || mainHeader
    const currentParent = headerBtn.parentNode || headerBtn.parentElement
    if (currentParent !== targetParent) {
      if (anchorBtn && anchorBtn.nextSibling && typeof targetParent.insertBefore === 'function') {
        targetParent.insertBefore(headerBtn, anchorBtn.nextSibling)
      } else if (typeof targetParent.appendChild === 'function') {
        targetParent.appendChild(headerBtn)
      }
      if (!headerBtn.parentNode && !headerBtn.parentElement) {
        headerBtn.parentNode = targetParent
      }
    } else if (anchorBtn && anchorBtn.nextSibling && anchorBtn.nextSibling !== headerBtn && typeof targetParent.insertBefore === 'function') {
      targetParent.insertBefore(headerBtn, anchorBtn.nextSibling)
    }
    return (headerBtn.parentNode || headerBtn.parentElement) === targetParent
  }

  function updateDrawerPlacement(hasHeaderBtn) {
    if (hasHeaderBtn) {
      setStyleIfChanged(toggleBtn, 'display', 'none')
      setStyleIfChanged(root, 'top', '58px')
      setStyleIfChanged(root, 'bottom', 'auto')
      setStyleIfChanged(root, 'right', '18px')
      setStyleIfChanged(drawer, 'top', '58px')
      setStyleIfChanged(drawer, 'bottom', 'auto')
      setStyleIfChanged(drawer, 'right', '18px')
      setStyleIfChanged(drawer, 'maxHeight', 'calc(100vh - 76px)')
    } else {
      setStyleIfChanged(toggleBtn, 'display', 'inline-flex')
      setStyleIfChanged(root, 'top', 'auto')
      setStyleIfChanged(root, 'bottom', '42px')
      setStyleIfChanged(root, 'right', '18px')
      setStyleIfChanged(drawer, 'top', 'auto')
      setStyleIfChanged(drawer, 'bottom', '42px')
      setStyleIfChanged(drawer, 'right', '18px')
      setStyleIfChanged(drawer, 'maxHeight', 'calc(100vh - 108px)')
    }
  }

  function toggleDrawer(forceOpen) {
    isOpen = typeof forceOpen === 'boolean' ? forceOpen : !isOpen
    setStyleIfChanged(drawer, 'display', isOpen ? 'block' : 'none')
    headerBtn.setAttribute('aria-pressed', isOpen ? 'true' : 'false')
    toggleBtn.setAttribute('aria-pressed', isOpen ? 'true' : 'false')
    applyControlTheme()
    updateDrawerPlacement(ensureHeaderButton())
    if (isOpen) {
      notifyIframeHello(true)
      syncActiveContext(true).catch(function () {})
    }
  }

  toggleBtn.addEventListener('click', function () { toggleDrawer() })
  headerBtn.addEventListener('click', function () { toggleDrawer() })

  root.appendChild(drawer)
  root.appendChild(toggleBtn)

  function mountRoot() {
    if (!document.body) return
    if (root.parentNode !== document.body && root.parentElement !== document.body) {
      if (typeof document.body.appendChild === 'function') {
        document.body.appendChild(root)
      }
      if (!root.parentNode && !root.parentElement) {
        root.parentNode = document.body
      }
    }
    const hasHeaderBtn = ensureHeaderButton()
    updateDrawerPlacement(hasHeaderBtn)
    applyControlTheme()
  }

  mountRoot()
  if (!document.body && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', mountRoot)
  }

  let adjacentLayerEl = null
  function isInsideAdjacentLayer(node) {
    return isDescendantOf(adjacentLayerEl, node)
  }

  let mountHealPending = false
  function scheduleMountHeal() {
    if (mountHealPending) return
    mountHealPending = true
    const run = function () {
      mountHealPending = false
      mountRoot()
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run)
    } else {
      setTimeout(run, 0)
    }
  }

  if (typeof MutationObserver === 'function') {
    try {
      const rootObsTarget = document.body || document.documentElement
      if (rootObsTarget) {
        const rootObserver = new MutationObserver(function (records) {
          for (let i = 0; i < records.length; i += 1) {
            const t = records[i] && records[i].target
            if (t === root || t === drawer || t === toggleBtn || t === headerBtn) continue
            if (isDescendantOf(root, t)) continue
            if (adjacentLayerEl && isInsideAdjacentLayer(t)) continue
            const missingRoot = document.body && root.parentNode !== document.body && root.parentElement !== document.body
            const headerEl = findVisibleMainHeader()
            const headerAttached = Boolean(headerBtn.parentNode || headerBtn.parentElement)
            const headerValid = headerEl ? (headerAttached && isDescendantOf(headerEl, headerBtn)) : !headerAttached
            if (missingRoot || !headerValid) {
              scheduleMountHeal()
              return
            }
          }
          const vp = findCanvasViewport()
          if (vp && cachedActivePage && Array.isArray(cachedPages) && cachedPages.length >= 2) {
            if (!adjacentLayerEl || !isDescendantOf(vp, adjacentLayerEl)) {
              scheduleStripRender()
            }
          }
        })
        rootObserver.observe(rootObsTarget, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'aria-hidden'],
        })
      }
    } catch (_) {}
  }

  // --- Adjacent Page Strip Preview inside prebuilt koharu.exe canvas ---
  const thumbnailUrlCache = new Map()
  const thumbnailInflight = new Map()
  const preparedPagesCache = new Map()
  let hookedViewportEl = null
  let viewportResizeObserver = null
  let viewportMutationObserver = null
  let footerMutationObserver = null
  let cachedPages = []
  let cachedActivePage = null
  let currentProjectRevision = 0
  let activeSelectedLayerId = null
  let lastTrackedPageId = null
  let pointerDragState = null
  let stripRafPending = false
  let stripRetryTimer = null
  let lastRailSyncAt = 0
  let lastRailSyncLabel = ''
  let syncSeq = 0
  let lastWheelZoomAt = 0
  let pageTransition = {
    active: false,
    targetPageId: null,
    startedAt: 0,
  }
  let fallbackCamera = {
    pageId: null,
    zoom: 1,
    x: 0,
    y: 0,
    initialized: false,
  }

  function detectImageMime(bytes) {
    if (!bytes || bytes.length < 4) return 'image/webp'
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp'
    return 'image/webp'
  }

  function detectStrictImageMime(bytes) {
    if (!bytes || bytes.length < 4) return null
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp'
    }
    return null
  }

  function normalizeThumbBytes(raw) {
    if (!raw) return null
    if (raw instanceof ArrayBuffer || Object.prototype.toString.call(raw) === '[object ArrayBuffer]') {
      const view = new Uint8Array(raw)
      return view.length > 0 ? view : null
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(raw)) {
      const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      return view.length > 0 ? view : null
    }
    if (Array.isArray(raw)) {
      return raw.length > 0 ? new Uint8Array(raw) : null
    }
    if (typeof raw === 'object' && raw.data != null) {
      return normalizeThumbBytes(raw.data)
    }
    return null
  }

  function bytesToBase64(bytes) {
    const encodeBtoa =
      typeof btoa === 'function'
        ? btoa
        : (typeof window !== 'undefined' && typeof window.btoa === 'function' ? window.btoa.bind(window) : null)
    if (encodeBtoa) {
      let binary = ''
      const chunkSize = 0x2000
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize)
        binary += String.fromCharCode.apply(null, chunk)
      }
      return encodeBtoa(binary)
    }
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let out = ''
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i]
      const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
      const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
      out += chars[b0 >> 2]
      out += chars[((b0 & 3) << 4) | (b1 >> 4)]
      out += i + 1 < bytes.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : '='
      out += i + 2 < bytes.length ? chars[b2 & 63] : '='
    }
    return out
  }

  function readPostcardVarint(bytes, startOffset, options) {
    const requireCanonical = Boolean(options && options.canonical)
    let value = 0
    let shift = 0
    let offset = startOffset
    while (offset < bytes.length && shift <= 49) {
      const b = bytes[offset]
      if (requireCanonical && b === 0 && shift > 0) return null
      offset += 1
      value += (b & 0x7f) * Math.pow(2, shift)
      if ((b & 0x80) === 0) {
        return Number.isSafeInteger(value) ? { value: value, nextOffset: offset } : null
      }
      shift += 7
    }
    return null
  }

  function hasMagicPrefix(bytes, ascii) {
    if (!bytes || bytes.length < ascii.length) return false
    for (let i = 0; i < ascii.length; i += 1) {
      if (bytes[i] !== ascii.charCodeAt(i)) return false
    }
    return true
  }

  function isHexCharByte(b) {
    return (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66) || (b >= 0x41 && b <= 0x46)
  }

  function bytesToHex64(bytes, offset) {
    if (!bytes || offset < 0 || offset + 32 > bytes.length) return null
    let hex = ''
    for (let i = 0; i < 32; i += 1) {
      const b = bytes[offset + i]
      hex += (b < 16 ? '0' : '') + b.toString(16)
    }
    return hex
  }

  function readU32LE(bytes, offset) {
    if (!bytes || offset < 0 || offset + 4 > bytes.length) return null
    return (
      (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>> 0
    )
  }

  function readU64LE(bytes, offset) {
    if (!bytes || offset < 0 || offset + 8 > bytes.length) return null
    const lo = readU32LE(bytes, offset)
    const hi = readU32LE(bytes, offset + 4)
    if (lo === null || hi === null) return null
    const val = lo + hi * 4294967296
    return Number.isSafeInteger(val) ? val : null
  }

  function readManifestResourceVectorAt(bytes, startOffset) {
    const countVar = readPostcardVarint(bytes, startOffset, { canonical: true })
    if (!countVar || countVar.value < 1 || countVar.value > 256) return null
    let pos = countVar.nextOffset
    if (pos + countVar.value * 34 > bytes.length) return null
    const entries = []
    for (let i = 0; i < countVar.value; i += 1) {
      if (pos + 34 > bytes.length) return null
      const id = bytesToHex64(bytes, pos)
      if (!id) return null
      pos += 32
      const kind = bytes[pos]
      pos += 1
      if (kind === 1) {
        const w = readPostcardVarint(bytes, pos, { canonical: true })
        if (!w || w.value < 1 || w.value > 65536) return null
        const h = readPostcardVarint(bytes, w.nextOffset, { canonical: true })
        if (!h || h.value < 1 || h.value > 65536) return null
        const sz = readPostcardVarint(bytes, h.nextOffset, { canonical: true })
        if (!sz || sz.value < 1) return null
        pos = sz.nextOffset
        entries.push({
          id: id,
          kind: 1,
          width: w.value,
          height: h.value,
          area: w.value * h.value,
          byteSize: sz.value,
        })
      } else if (kind === 0) {
        const sz = readPostcardVarint(bytes, pos, { canonical: true })
        if (!sz || sz.value < 1) return null
        pos = sz.nextOffset
        entries.push({ id: id, kind: 0, width: 0, height: 0, area: 0, byteSize: sz.value })
      } else {
        return null
      }
    }
    return pos === bytes.length ? entries : null
  }

  function findManifestResourceSearchBounds(bytes) {
    if (!hasMagicPrefix(bytes, 'KHRMANF\0') || bytes.length < 79) {
      return { exactOffset: null, minOffset: 8 }
    }
    const ver = readPostcardVarint(bytes, 8, { canonical: true })
    if (!ver || ver.value !== 4) {
      return { exactOffset: null, minOffset: 8 }
    }
    const rev = readPostcardVarint(bytes, ver.nextOffset, { canonical: true })
    if (!rev) return { exactOffset: null, minOffset: 8 }
    let p = rev.nextOffset + 16
    for (let k = 0; k < 4; k += 1) {
      const v = readPostcardVarint(bytes, p, { canonical: true })
      if (!v) return { exactOffset: null, minOffset: 8 }
      p = v.nextOffset
    }
    p += 48
    const layersVar = readPostcardVarint(bytes, p, { canonical: true })
    if (!layersVar || layersVar.nextOffset > bytes.length) {
      return { exactOffset: null, minOffset: 8 }
    }
    if (layersVar.value === 0) {
      return { exactOffset: layersVar.nextOffset, minOffset: layersVar.nextOffset }
    }
    return {
      exactOffset: null,
      minOffset: Math.min(bytes.length, layersVar.nextOffset + layersVar.value * 40),
    }
  }

  function extractManifestResourceMetadata(manifestBytes, expectedIds) {
    const empty = { ids: [], orderedRasterIds: [], dimensionsById: new Map(), fingerprint: '' }
    if (!manifestBytes || manifestBytes.length < 34) return empty
    const out = []
    const orderedRasterIds = []
    const seen = new Set()
    const dimensionsById = new Map()
    let fingerprint = ''
    const addId = function (id) {
      if (!id || seen.has(id)) return
      seen.add(id)
      out.push(id)
    }

    if (hasMagicPrefix(manifestBytes, 'KHRMANF\0')) {
      const bounds = findManifestResourceSearchBounds(manifestBytes)
      let parsed =
        bounds.exactOffset !== null
          ? readManifestResourceVectorAt(manifestBytes, bounds.exactOffset)
          : null
      if (!parsed && bounds.exactOffset === null) {
        const expectedSet = expectedIds ? new Set(expectedIds) : null
        const candidates = []
        const minOff = Math.max(8, bounds.minOffset)
        for (let pos = minOff; pos <= manifestBytes.length - 34; pos += 1) {
          const hit = readManifestResourceVectorAt(manifestBytes, pos)
          if (hit) candidates.push(hit)
        }
        if (candidates.length === 0 && minOff > 8) {
          for (let pos = 8; pos < minOff && pos <= manifestBytes.length - 34; pos += 1) {
            const hit = readManifestResourceVectorAt(manifestBytes, pos)
            if (hit) candidates.push(hit)
          }
        }
        if (candidates.length > 0) {
          if (expectedSet && expectedSet.size > 0 && candidates.length > 1) {
            let best = candidates[0]
            let bestScore = -1
            for (let c = 0; c < candidates.length; c += 1) {
              let score = 0
              for (let j = 0; j < candidates[c].length; j += 1) {
                if (expectedSet.has(candidates[c][j].id)) score += 1
              }
              if (score > bestScore) {
                bestScore = score
                best = candidates[c]
              }
            }
            parsed = best
          } else {
            parsed = candidates[0]
          }
        }
      }
      if (parsed && parsed.length > 0) {
        fingerprint = parsed.map(function (entry) {
          return entry.id + ':' + entry.kind + ':' + entry.width + ':' + entry.height + ':' + entry.byteSize
        }).join('|')
        for (let i = 0; i < parsed.length; i += 1) {
          const entry = parsed[i]
          if (entry.kind === 1 && entry.width > 0 && entry.height > 0 && !dimensionsById.has(entry.id)) {
            dimensionsById.set(entry.id, { width: entry.width, height: entry.height })
          }
        }
        const rasters = parsed.filter(function (e) { return e.kind === 1 })
        for (let i = 0; i < rasters.length; i += 1) {
          if (orderedRasterIds.indexOf(rasters[i].id) === -1) {
            orderedRasterIds.push(rasters[i].id)
          }
        }
        rasters.sort(function (a, b) { return b.area - a.area })
        for (let i = 0; i < rasters.length; i += 1) {
          addId(rasters[i].id)
        }
        if (rasters.length === 0) {
          for (let i = 0; i < parsed.length; i += 1) {
            addId(parsed[i].id)
          }
        }
      }
    }

    if (manifestBytes.length >= 64) {
      for (let i = 0; i <= manifestBytes.length - 64; i += 1) {
        if (i > 0 && isHexCharByte(manifestBytes[i - 1])) continue
        if (i + 64 < manifestBytes.length && isHexCharByte(manifestBytes[i + 64])) continue
        let ok = true
        let id = ''
        for (let j = 0; j < 64; j += 1) {
          const b = manifestBytes[i + j]
          if (!isHexCharByte(b)) {
            ok = false
            break
          }
          id += String.fromCharCode(b)
        }
        if (ok) {
          addId(id.toLowerCase())
          i += 63
        }
      }
    }
    return {
      ids: out,
      orderedRasterIds: orderedRasterIds.length > 0 ? orderedRasterIds : out.slice(),
      dimensionsById: dimensionsById,
      fingerprint: fingerprint || out.join(','),
    }
  }

  function extractManifestResourceIds(manifestBytes) {
    return extractManifestResourceMetadata(manifestBytes).ids
  }

  function decodeCanvasResourcePacket(bytes, dimensionsHint) {
    if (!bytes || bytes.length < 4) return null
    const rawMime = detectStrictImageMime(bytes)
    if (rawMime) {
      return { kind: 'encoded', mimeType: rawMime, bytes: bytes }
    }
    if (!hasMagicPrefix(bytes, 'KHRRSRC\0')) return null

    // 0. Exact KHRRSRC\0 v3 structured postcard packet
    const ver = readPostcardVarint(bytes, 8, { canonical: true })
    if (ver && ver.value >= 1 && ver.value <= 8 && ver.nextOffset < bytes.length) {
      const variant = bytes[ver.nextOffset]
      if (variant === 1 && ver.nextOffset + 33 < bytes.length) {
        const metaStart = ver.nextOffset + 33
        const w = readPostcardVarint(bytes, metaStart, { canonical: true })
        const h = w && w.value >= 1 && w.value <= 65536 ? readPostcardVarint(bytes, w.nextOffset, { canonical: true }) : null
        const mLen = h && h.value >= 1 && h.value <= 65536 ? readPostcardVarint(bytes, h.nextOffset, { canonical: true }) : null
        if (mLen && mLen.value >= 5 && mLen.value <= 64 && mLen.nextOffset + mLen.value < bytes.length) {
          let mime = ''
          let validAscii = true
          for (let k = 0; k < mLen.value; k += 1) {
            const ch = bytes[mLen.nextOffset + k]
            if (ch < 0x2d || ch > 0x7a) { validAscii = false; break }
            mime += String.fromCharCode(ch)
          }
          if (validAscii && mime.indexOf('image/') === 0) {
            const dataLen = readPostcardVarint(bytes, mLen.nextOffset + mLen.value, { canonical: true })
            if (dataLen && dataLen.value > 0 && dataLen.nextOffset + dataLen.value <= bytes.length) {
              const payload = bytes.subarray(dataLen.nextOffset, dataLen.nextOffset + dataLen.value)
              const detected = detectStrictImageMime(payload)
              return {
                kind: 'encoded',
                mimeType: detected || mime,
                bytes: payload,
              }
            }
          }
        }
      } else if (variant === 0 && ver.nextOffset + 33 < bytes.length) {
        const pixelLen = readPostcardVarint(bytes, ver.nextOffset + 33, { canonical: true })
        if (
          pixelLen &&
          pixelLen.value > 0 &&
          pixelLen.nextOffset + pixelLen.value === bytes.length
        ) {
          const payload = bytes.subarray(pixelLen.nextOffset, pixelLen.nextOffset + pixelLen.value)
          const detected = detectStrictImageMime(payload)
          if (detected) {
            return {
              kind: 'encoded',
              mimeType: detected,
              bytes: payload,
            }
          }
          if (pixelLen.value % 4 === 0) {
            const expectedPixels = pixelLen.value / 4
            const candidates = []
            if (dimensionsHint && dimensionsHint.manifest) candidates.push(dimensionsHint.manifest)
            if (dimensionsHint && dimensionsHint.frame) candidates.push(dimensionsHint.frame)
            if (dimensionsHint && dimensionsHint.pageSize) candidates.push(dimensionsHint.pageSize)
            for (let c = 0; c < candidates.length; c += 1) {
              const cand = candidates[c]
              if (!cand) continue
              const w = cand.width
              const h = cand.height
              if (
                typeof w === 'number' &&
                typeof h === 'number' &&
                Number.isInteger(w) &&
                Number.isInteger(h) &&
                w >= 1 &&
                h >= 1 &&
                w * h === expectedPixels
              ) {
                return {
                  kind: 'rgba',
                  width: w,
                  height: h,
                  pixels: payload,
                }
              }
            }
          }
        }
      }
    }

    // 1. Scan header region for length-prefixed image MIME ("image/...") -> EncodedRaster (varint / LE32 / LE64)
    const scanLimit = Math.min(bytes.length - 8, 512)
    for (let i = 8; i < scanLimit; i += 1) {
      const mLen = bytes[i]
      if (mLen < 8 || mLen > 24 || i + 1 + mLen >= bytes.length) continue
      if (
        bytes[i + 1] === 0x69 && bytes[i + 2] === 0x6d && bytes[i + 3] === 0x61 &&
        bytes[i + 4] === 0x67 && bytes[i + 5] === 0x65 && bytes[i + 6] === 0x2f
      ) {
        let mime = ''
        let validAscii = true
        for (let k = 0; k < mLen; k += 1) {
          const ch = bytes[i + 1 + k]
          if (ch < 0x2d || ch > 0x7a) { validAscii = false; break }
          mime += String.fromCharCode(ch)
        }
        if (validAscii) {
          const lenStart = i + 1 + mLen
          const candidates = []
          const dataLenVar = readPostcardVarint(bytes, lenStart)
          if (dataLenVar && dataLenVar.value > 0 && dataLenVar.nextOffset + dataLenVar.value <= bytes.length) {
            candidates.push({ offset: dataLenVar.nextOffset, len: dataLenVar.value })
          }
          const dataLen32 = readU32LE(bytes, lenStart)
          if (dataLen32 && dataLen32 > 0 && lenStart + 4 + dataLen32 <= bytes.length) {
            candidates.push({ offset: lenStart + 4, len: dataLen32 })
          }
          const dataLen64 = readU64LE(bytes, lenStart)
          if (dataLen64 && dataLen64 > 0 && lenStart + 8 + dataLen64 <= bytes.length) {
            candidates.push({ offset: lenStart + 8, len: dataLen64 })
          }
          for (let c = 0; c < candidates.length; c += 1) {
            const payload = bytes.subarray(candidates[c].offset, candidates[c].offset + candidates[c].len)
            const detected = detectStrictImageMime(payload)
            if (detected || candidates.length === 1) {
              return {
                kind: 'encoded',
                mimeType: detected || mime,
                bytes: payload,
              }
            }
          }
        }
      }
    }

    // 2. Direct embedded PNG / RIFF-WEBP / JPEG / GIF container magic scan
    for (let i = 8; i < scanLimit; i += 1) {
      const slice = bytes.subarray(i)
      const detected = detectStrictImageMime(slice)
      if (detected) {
        let payload = slice
        if (detected === 'image/webp') {
          const riffSize = readU32LE(bytes, i + 4)
          if (riffSize && riffSize >= 4 && i + 8 + riffSize <= bytes.length) {
            payload = bytes.subarray(i, i + 8 + riffSize)
          }
        }
        return {
          kind: 'encoded',
          mimeType: detected,
          bytes: payload,
        }
      }
    }

    // 3. Try NativeRasterTile RGBA pixel tails: LE32 (width, height, len) or varint (width, height, len)
    const rgbaScanLimit = Math.min(bytes.length - 12, 256)
    for (let i = 8; i <= rgbaScanLimit; i += 1) {
      const w32 = readU32LE(bytes, i)
      const h32 = readU32LE(bytes, i + 4)
      if (w32 && h32 && w32 >= 1 && w32 <= 32768 && h32 >= 1 && h32 <= 32768) {
        const expectedLen = w32 * h32 * 4
        const len32 = readU32LE(bytes, i + 8)
        if (len32 === expectedLen && i + 12 + expectedLen === bytes.length) {
          return {
            kind: 'rgba',
            width: w32,
            height: h32,
            pixels: bytes.subarray(i + 12, i + 12 + expectedLen),
          }
        }
        if (i + 8 + expectedLen === bytes.length) {
          return {
            kind: 'rgba',
            width: w32,
            height: h32,
            pixels: bytes.subarray(i + 8, i + 8 + expectedLen),
          }
        }
      }

      const wVar = readPostcardVarint(bytes, i)
      if (wVar && wVar.value >= 1 && wVar.value <= 32768) {
        const hVar = readPostcardVarint(bytes, wVar.nextOffset)
        if (hVar && hVar.value >= 1 && hVar.value <= 32768) {
          const lenVar = readPostcardVarint(bytes, hVar.nextOffset)
          const expectedLen = wVar.value * hVar.value * 4
          if (lenVar && lenVar.value === expectedLen && lenVar.nextOffset + expectedLen === bytes.length) {
            return {
              kind: 'rgba',
              width: wVar.value,
              height: hVar.value,
              pixels: bytes.subarray(lenVar.nextOffset, lenVar.nextOffset + expectedLen),
            }
          }
        }
      }
    }

    return null
  }

  function decodedResourceToDataUrl(decoded) {
    if (!decoded) return null
    if (decoded.kind === 'encoded') {
      const b64 = bytesToBase64(decoded.bytes)
      return b64 ? 'data:' + decoded.mimeType + ';base64,' + b64 : null
    }
    if (decoded.kind === 'rgba' && typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = decoded.width
        canvas.height = decoded.height
        const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
        if (!ctx) return null
        let imgData = null
        if (typeof ImageData === 'function') {
          imgData = new ImageData(new Uint8ClampedArray(decoded.pixels), decoded.width, decoded.height)
        } else if (typeof ctx.createImageData === 'function') {
          imgData = ctx.createImageData(decoded.width, decoded.height)
          if (imgData && imgData.data) {
            imgData.data.set(decoded.pixels)
          }
        }
        if (!imgData || typeof ctx.putImageData !== 'function' || typeof canvas.toDataURL !== 'function') {
          return null
        }
        ctx.putImageData(imgData, 0, 0)
        const url = canvas.toDataURL('image/png')
        return typeof url === 'string' && url.length > 0 ? url : null
      } catch (_) {
        return null
      }
    }
    return null
  }

  const MAX_THUMB_CACHE_ENTRIES = 60
  function setBoundedThumbCache(key, entry) {
    if (!key) return
    if (thumbnailUrlCache.has(key)) {
      thumbnailUrlCache.delete(key)
    }
    thumbnailUrlCache.set(key, entry)
    while (thumbnailUrlCache.size > MAX_THUMB_CACHE_ENTRIES) {
      const oldestKey = thumbnailUrlCache.keys().next().value
      if (oldestKey === undefined) break
      thumbnailUrlCache.delete(oldestKey)
    }
  }

  function getBoundedThumbCache(key) {
    if (!key || !thumbnailUrlCache.has(key)) return undefined
    const entry = thumbnailUrlCache.get(key)
    thumbnailUrlCache.delete(key)
    thumbnailUrlCache.set(key, entry)
    return entry
  }

  function hasVisibleCleanupOrPaint(preparedPage) {
    const layers = preparedPage && Array.isArray(preparedPage.layers) ? preparedPage.layers : []
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]
      if (!l || l.type !== 'raster') continue
      const vis = effectiveLayerVisibility(layers, l)
      if (vis.visible && vis.opacity > 0 && typeof l.image === 'string' && l.image.trim().length > 0) {
        return true
      }
    }
    return false
  }

  function collectVisualLayerSpecs(preparedPage) {
    const pageW = preparedPage && preparedPage.size && preparedPage.size.width > 0 ? preparedPage.size.width : 1000
    const pageH = preparedPage && preparedPage.size && preparedPage.size.height > 0 ? preparedPage.size.height : 1500
    const fullPageFrame = { x: 0, y: 0, width: pageW, height: pageH, angle_degrees: 0 }
    const layers = preparedPage && Array.isArray(preparedPage.layers) ? preparedPage.layers : []
    const specs = []
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]
      if (!l || (l.type !== 'artwork' && l.type !== 'raster' && l.type !== 'image')) continue
      const vis = effectiveLayerVisibility(layers, l)
      if (!vis.visible || vis.opacity <= 0) continue
      const imageId = typeof l.image === 'string' && l.image.trim() ? l.image.trim() : null
      const frame = l.type === 'raster' ? fullPageFrame : (deriveLayerFrameFromLayer(l) || fullPageFrame)
      specs.push({
        id: String(l.id || i),
        type: l.type,
        imageId: imageId,
        opacity: vis.opacity,
        frame: frame,
      })
    }
    return specs
  }

  function buildVisualLayerSignature(preparedPage) {
    if (!preparedPage) return { signature: 'none', hasUnkeyed: false }
    const specs = collectVisualLayerSpecs(preparedPage)
    if (specs.length === 0) return { signature: 'empty', hasUnkeyed: false }
    let hasUnkeyed = false
    const parts = []
    for (let i = 0; i < specs.length; i += 1) {
      const s = specs[i]
      if (!s.imageId) hasUnkeyed = true
      parts.push(
        s.id + ':' + s.type + ':' + (s.imageId || '') + ':' + s.opacity + ':' +
        s.frame.x + ',' + s.frame.y + ',' + s.frame.width + ',' + s.frame.height + ',' + (s.frame.angle_degrees || 0)
      )
    }
    return { signature: parts.join('|'), hasUnkeyed: hasUnkeyed }
  }

  function decodeToCanvasDrawable(decoded) {
    if (!decoded) return Promise.resolve(null)
    if (decoded.kind === 'rgba') {
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return Promise.resolve(null)
      }
      try {
        const temp = document.createElement('canvas')
        temp.width = decoded.width
        temp.height = decoded.height
        const tempCtx = typeof temp.getContext === 'function' ? temp.getContext('2d') : null
        if (!tempCtx) return Promise.resolve(null)
        let imgData = null
        if (typeof ImageData === 'function') {
          imgData = new ImageData(new Uint8ClampedArray(decoded.pixels), decoded.width, decoded.height)
        } else if (typeof tempCtx.createImageData === 'function') {
          imgData = tempCtx.createImageData(decoded.width, decoded.height)
          if (imgData && imgData.data) imgData.data.set(decoded.pixels)
        }
        if (!imgData || typeof tempCtx.putImageData !== 'function') return Promise.resolve(null)
        tempCtx.putImageData(imgData, 0, 0)
        return Promise.resolve({ source: temp, cleanup: function () {} })
      } catch (_) {
        return Promise.resolve(null)
      }
    }

    const dataUrl = decodedResourceToDataUrl(decoded)
    if (!dataUrl) return Promise.resolve(null)
    if (typeof Image === 'undefined') return Promise.resolve(null)
    return new Promise(function (resolve) {
      try {
        const img = new Image()
        img.onload = function () { resolve({ source: img, cleanup: function () {} }) }
        img.onerror = function () { resolve(null) }
        img.src = dataUrl
      } catch (_) {
        resolve(null)
      }
    })
  }

  async function compositeDecodedLayersToDataUrl(layers, pageSize) {
    if (!layers || layers.length === 0) return null
    const baseW = pageSize && pageSize.width > 0 ? pageSize.width : 1000
    const baseH = pageSize && pageSize.height > 0 ? pageSize.height : 1500
    if (layers.length === 1) {
      const only = layers[0]
      const isFullUnrotated =
        only.opacity >= 0.999 &&
        Math.abs(only.frame.angle_degrees || 0) < 1e-4 &&
        Math.abs(only.frame.x || 0) < 1e-4 &&
        Math.abs(only.frame.y || 0) < 1e-4 &&
        Math.abs(only.frame.width - baseW) <= 1 &&
        Math.abs(only.frame.height - baseH) <= 1
      if (isFullUnrotated) {
        return decodedResourceToDataUrl(only.decoded)
      }
    }

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        const scale = Math.min(1, 2048 / Math.max(baseW, baseH))
        const outW = Math.max(1, Math.round(baseW * scale))
        const outH = Math.max(1, Math.round(baseH * scale))
        const canvas = document.createElement('canvas')
        canvas.width = outW
        canvas.height = outH
        const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
        if (ctx && typeof ctx.drawImage === 'function') {
          let drewAny = false
          const cleanups = []
          try {
            for (let i = 0; i < layers.length; i += 1) {
              const layer = layers[i]
              const drawable = await decodeToCanvasDrawable(layer.decoded)
              if (!drawable) {
                if (layers.length > 1) return null
                continue
              }
              cleanups.push(drawable.cleanup)
              ctx.save()
              ctx.globalAlpha = layer.opacity
              const dx = layer.frame.x * scale
              const dy = layer.frame.y * scale
              const dw = layer.frame.width * scale
              const dh = layer.frame.height * scale
              if (layer.frame.angle_degrees) {
                const cx = dx + dw * 0.5
                const cy = dy + dh * 0.5
                ctx.translate(cx, cy)
                ctx.rotate((layer.frame.angle_degrees * Math.PI) / 180)
                ctx.drawImage(drawable.source, -dw * 0.5, -dh * 0.5, dw, dh)
              } else {
                ctx.drawImage(drawable.source, dx, dy, dw, dh)
              }
              ctx.restore()
              drewAny = true
            }
            if (drewAny && typeof canvas.toDataURL === 'function') {
              const url = canvas.toDataURL('image/png')
              if (typeof url === 'string' && url.length > 0) return url
            }
          } finally {
            for (let c = 0; c < cleanups.length; c += 1) {
              try { cleanups[c]() } catch (_) {}
            }
          }
        }
      } catch (_) {}
    }

    if (layers.length > 1) return null

    return decodedResourceToDataUrl(layers[0].decoded)
  }

  async function fetchDecodedOverlayResource(pageId, revision, resourceId, dimensionsHint) {
    const resRaw = await tauriInvoke('get_canvas_page_resource', {
      page: pageId,
      revision: revision,
      resource: resourceId,
    }).catch(function () { return null })
    const resBytes = normalizeThumbBytes(resRaw)
    return resBytes ? decodeCanvasResourcePacket(resBytes, dimensionsHint) : null
  }

  async function tryLoadHighResPageUrl(summary) {
    const prepared = await tauriInvoke('prepare_canvas_page', { page: summary.id }).catch(function () { return null })
    if (!prepared || !prepared.page || prepared.revision == null) return null
    preparedPagesCache.set(summary.id, prepared)
    const revision = prepared.revision
    const sigInfo = buildVisualLayerSignature(prepared.page)
    const hasCleanup = hasVisibleCleanupOrPaint(prepared.page)

    const manifestRaw = await tauriInvoke('get_canvas_page_manifest', {
      page: summary.id,
      revision: revision,
    }).catch(function () { return null })
    const manifestBytes = normalizeThumbBytes(manifestRaw)
    if (!manifestBytes) return null
    const specs = collectVisualLayerSpecs(prepared.page)
    const expectedIds = specs.map(function (s) { return s.imageId }).filter(Boolean)
    const manifestMeta = extractManifestResourceMetadata(manifestBytes, expectedIds)
    if (hasMagicPrefix(manifestBytes, 'KHRMANF\0') === false && manifestMeta.ids.length === 0) {
      return null
    }

    const visualCacheKey =
      summary.id + ':' + (summary.source_asset || '') + ':' + sigInfo.signature + ':' +
      (manifestMeta.fingerprint || '') + ':' + (sigInfo.hasUnkeyed ? String(revision) : '')
    const cachedVisual = getBoundedThumbCache(visualCacheKey)
    if (cachedVisual) {
      const updatedEntry = {
        url: cachedVisual.url,
        source: 'highres',
        hasCleanup: hasCleanup,
        visualKey: visualCacheKey,
        projectRevision: currentProjectRevision,
        layerCount: summary.layer_count || 0,
      }
      setBoundedThumbCache(summary.id + ':' + (summary.source_asset || ''), updatedEntry)
      return updatedEntry
    }

    const decodedBySpecIndex = new Array(specs.length)
    const resolvedIds = new Set()
    const manifestIdSet = new Set(manifestMeta.ids || [])
    const orderedRasterIds = Array.isArray(manifestMeta.orderedRasterIds)
      ? manifestMeta.orderedRasterIds
      : (manifestMeta.ids || [])
    const rasterBackedSpecs = specs.filter(function (s) {
      return Boolean(s && s.imageId) || (s && s.type === 'artwork')
    })
    const canPositionalFallback = orderedRasterIds.length >= rasterBackedSpecs.length
    let hasBaseArtwork = false
    let hadMissingVisualLayer = false
    let hadMissingNonArtworkLayer = false

    // Pass 1: resolve specs whose imageId exists directly in manifestIdSet
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i]
      if (!spec || !spec.imageId || !manifestIdSet.has(spec.imageId)) continue
      const targetId = spec.imageId
      const decoded = await fetchDecodedOverlayResource(summary.id, revision, targetId, {
        manifest: manifestMeta.dimensionsById.get(targetId) || null,
        frame: spec.frame,
        pageSize: prepared.page.size,
      })
      if (!decoded) {
        hadMissingVisualLayer = true
        if (spec.type !== 'artwork') hadMissingNonArtworkLayer = true
        continue
      }
      resolvedIds.add(targetId)
      if (spec.type === 'artwork') hasBaseArtwork = true
      decodedBySpecIndex[i] = { decoded: decoded, opacity: spec.opacity, frame: spec.frame }
    }

    // Pass 2: resolve remaining keyed specs whose imageId is not in manifestIdSet
    let rasterBackedIndex = 0
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i]
      const isRasterBacked = Boolean(spec && spec.imageId) || (spec && spec.type === 'artwork')
      const myRasterIdx = rasterBackedIndex
      if (isRasterBacked) rasterBackedIndex += 1
      if (!spec || !spec.imageId || manifestIdSet.has(spec.imageId)) continue

      let targetId = spec.imageId
      let decoded = await fetchDecodedOverlayResource(summary.id, revision, targetId, {
        manifest: manifestMeta.dimensionsById.get(targetId) || null,
        frame: spec.frame,
        pageSize: prepared.page.size,
      })
      if (!decoded && canPositionalFallback) {
        const fallbackId = orderedRasterIds[myRasterIdx]
        if (fallbackId && !resolvedIds.has(fallbackId)) {
          const fallbackDecoded = await fetchDecodedOverlayResource(summary.id, revision, fallbackId, {
            manifest: manifestMeta.dimensionsById.get(fallbackId) || null,
            frame: spec.frame,
            pageSize: prepared.page.size,
          })
          if (fallbackDecoded) {
            decoded = fallbackDecoded
            targetId = fallbackId
          }
        }
      }
      if (!decoded) {
        hadMissingVisualLayer = true
        if (spec.type !== 'artwork') hadMissingNonArtworkLayer = true
        continue
      }
      resolvedIds.add(targetId)
      if (spec.type === 'artwork') hasBaseArtwork = true
      decodedBySpecIndex[i] = { decoded: decoded, opacity: spec.opacity, frame: spec.frame }
    }

    const decodedLayers = decodedBySpecIndex.filter(Boolean)

    if (hadMissingNonArtworkLayer) {
      return null
    }

    const hasVisibleArtworkSpec = specs.some(function (s) { return s.type === 'artwork' })
    if ((hasVisibleArtworkSpec || decodedLayers.length === 0) && !hasBaseArtwork) {
      const pageW = prepared.page.size && prepared.page.size.width > 0 ? prepared.page.size.width : 1000
      const pageH = prepared.page.size && prepared.page.size.height > 0 ? prepared.page.size.height : 1500
      const fullFrame = { x: 0, y: 0, width: pageW, height: pageH, angle_degrees: 0 }
      const manifestIds = manifestMeta.ids
      for (let i = 0; i < manifestIds.length; i += 1) {
        if (resolvedIds.has(manifestIds[i])) continue
        const decoded = await fetchDecodedOverlayResource(summary.id, revision, manifestIds[i], {
          manifest: manifestMeta.dimensionsById.get(manifestIds[i]) || null,
          frame: fullFrame,
          pageSize: prepared.page.size,
        })
        if (!decoded) continue
        decodedLayers.unshift({ decoded: decoded, opacity: 1, frame: fullFrame })
        break
      }
    }

    if (decodedLayers.length > 0) {
      const url = await compositeDecodedLayersToDataUrl(decodedLayers, prepared.page.size)
      if (url) {
        const entry = {
          url: url,
          source: 'highres',
          hasCleanup: hasCleanup,
          visualKey: visualCacheKey,
          projectRevision: currentProjectRevision,
          layerCount: summary.layer_count || 0,
        }
        if (!hadMissingVisualLayer) {
          setBoundedThumbCache(visualCacheKey, entry)
        }
        setBoundedThumbCache(summary.id + ':' + (summary.source_asset || ''), entry)
        return entry
      }
    }
    return null
  }

  const highResRetryAfter = new Map()
  const highResRetryCount = new Map()
  const MAX_HIGH_RES_RETRIES = 3

  function isThumbEntryStale(cached, summary) {
    if (!cached) return true
    if ((cached.projectRevision || 0) !== currentProjectRevision) return true
    if (cached.source !== 'highres') {
      return Date.now() >= (highResRetryAfter.get(summary.id + ':' + (summary.source_asset || '')) || 0)
    }
    if ((cached.layerCount || 0) !== (summary.layer_count || 0)) return true
    if (!preparedPagesCache.has(summary.id)) return true
    return false
  }

  function recordHighResRetryFailure(baseKey, cached) {
    const count = (highResRetryCount.get(baseKey) || 0) + 1
    highResRetryCount.set(baseKey, count)
    if (count < MAX_HIGH_RES_RETRIES) {
      highResRetryAfter.set(baseKey, Date.now() + 1500)
      scheduleStripRetry(1550)
    }
    if (cached && cached.source === 'highres' && cached.hasCleanup === true) {
      return cached
    }
    thumbnailUrlCache.delete(baseKey)
    return null
  }

  async function ensureThumbUrl(summary) {
    if (!summary || !summary.id) return null
    const baseKey = summary.id + ':' + (summary.source_asset || '')
    const cached = getBoundedThumbCache(baseKey)
    if (cached && !isThumbEntryStale(cached, summary)) return cached
    if ((highResRetryCount.get(baseKey) || 0) >= MAX_HIGH_RES_RETRIES) {
      return cached && cached.source === 'highres' && cached.hasCleanup ? cached : null
    }
    const retryAt = highResRetryAfter.get(baseKey) || 0
    const nowMs = Date.now()
    if (nowMs < retryAt) {
      const remainingMs = retryAt - nowMs
      if (remainingMs <= 100) {
        scheduleStripRetry(remainingMs + 25)
      }
      return cached && !isThumbEntryStale(cached, summary)
        ? cached
        : (cached && cached.source === 'highres' && cached.hasCleanup ? cached : null)
    }
    if (thumbnailInflight.has(baseKey)) {
      return thumbnailInflight.get(baseKey)
    }
    const promise = (async function () {
      try {
        highResRetryAfter.set(baseKey, Date.now() + 8000)
        const highResEntry = await tryLoadHighResPageUrl(summary)
        if (highResEntry) {
          highResRetryAfter.delete(baseKey)
          highResRetryCount.delete(baseKey)
          return highResEntry
        }

        const prepared = preparedPagesCache.get(summary.id)
        const hasCleanup = hasVisibleCleanupOrPaint(prepared && prepared.page)
        if (hasCleanup) {
          return recordHighResRetryFailure(baseKey, cached)
        }

        if (cached) return cached

        const raw = await tauriInvoke('get_thumbnail', { page: summary.id })
        const bytes = normalizeThumbBytes(raw)
        if (!bytes) return null
        const mime = detectImageMime(bytes)
        const b64 = bytesToBase64(bytes)
        if (!b64) return null
        const url = 'data:' + mime + ';base64,' + b64
        const entry = {
          url: url,
          source: 'thumbnail',
          hasCleanup: false,
          projectRevision: currentProjectRevision,
          layerCount: summary.layer_count || 0,
        }
        setBoundedThumbCache(baseKey, entry)
        return entry
      } catch (_) {
        const prepared = preparedPagesCache.get(summary.id)
        if (hasVisibleCleanupOrPaint(prepared && prepared.page)) {
          return recordHighResRetryFailure(baseKey, cached)
        }
        return cached || null
      } finally {
        thumbnailInflight.delete(baseKey)
      }
    })()
    thumbnailInflight.set(baseKey, promise)
    return promise
  }

  function findCanvasViewport() {
    if (typeof document.querySelectorAll === 'function') {
      try {
        const canvases = document.querySelectorAll('main canvas')
        if (canvases && canvases.length) {
          for (let i = 0; i < canvases.length; i += 1) {
            const c = canvases[i]
            if (c && c.parentElement && isElementVisibleInDom(c)) {
              return c.parentElement
            }
          }
        }
      } catch (_) {}
    }
    const canvas = queryFirst('main canvas')
    if (!canvas || !canvas.parentElement) return null
    return canvas.parentElement
  }

  function readLiveZoom(viewportEl, page) {
    const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
    const footer = queryFirst('main footer')
    const txt = footer && typeof footer.textContent === 'string' ? footer.textContent : ''
    const m = txt.match(/(\d+(?:\.\d+)?)\s*%/)
    if (m) {
      const z = Number(m[1]) / 100 / dpr
      if (Number.isFinite(z) && z >= 0.01 && z <= 16) return z
    }
    const vw = (viewportEl && viewportEl.clientWidth) || 800
    const vh = (viewportEl && viewportEl.clientHeight) || 600
    const pw = page && page.size && page.size.width > 0 ? page.size.width : 1000
    const ph = page && page.size && page.size.height > 0 ? page.size.height : 1500
    return Math.max(1e-6, Math.min(vw / pw, vh / ph))
  }

  function clampFallbackCamera(viewportEl, page) {
    if (!viewportEl || !page) return
    const vw = viewportEl.clientWidth || 800
    const vh = viewportEl.clientHeight || 600
    const pageW = page.size && page.size.width > 0 ? page.size.width : 1000
    const pageH = page.size && page.size.height > 0 ? page.size.height : 1500
    const z = fallbackCamera.zoom
    const scaledW = pageW * z
    const scaledH = pageH * z
    const minOverlap = 100
    const minX = minOverlap - scaledW
    const maxX = vw - minOverlap
    const minY = minOverlap - scaledH
    const maxY = vh - minOverlap
    fallbackCamera.x =
      minX <= maxX ? Math.min(maxX, Math.max(minX, fallbackCamera.x)) : (vw - scaledW) * 0.5
    fallbackCamera.y =
      minY <= maxY ? Math.min(maxY, Math.max(minY, fallbackCamera.y)) : (vh - scaledH) * 0.5
  }

  function ensureAdjacentLayer(viewportEl) {
    if (adjacentLayerEl && (adjacentLayerEl.parentElement === viewportEl || adjacentLayerEl.parentNode === viewportEl)) {
      return adjacentLayerEl
    }
    const existing = typeof document.getElementById === 'function' ? document.getElementById('koharu-exe-adjacent-layer') : null
    if (existing && (existing.parentElement === viewportEl || existing.parentNode === viewportEl)) {
      adjacentLayerEl = existing
      return existing
    }
    const layer = document.createElement('div')
    layer.id = 'koharu-exe-adjacent-layer'
    Object.assign(layer.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '12',
      pointerEvents: 'none',
      overflow: 'hidden',
    })
    viewportEl.appendChild(layer)
    adjacentLayerEl = layer
    return layer
  }

  function deriveLayerFrameFromLayer(layer) {
    const pts = layer && layer.geometry && Array.isArray(layer.geometry.points) ? layer.geometry.points : null
    if (!pts || pts.length === 0) return null
    for (let i = 0; i < pts.length; i += 1) {
      if (!pts[i] || !Number.isFinite(pts[i].x) || !Number.isFinite(pts[i].y)) return null
    }
    if (
      layer.type === 'text' &&
      typeof layer.angle_degrees === 'number' &&
      Number.isFinite(layer.angle_degrees) &&
      layer.angle_degrees !== 0
    ) {
      const angle = (layer.angle_degrees * Math.PI) / 180
      const cos = Math.cos(angle)
      const sin = Math.sin(angle)
      let left = Infinity
      let top = Infinity
      let right = -Infinity
      let bottom = -Infinity
      for (let i = 0; i < pts.length; i += 1) {
        const rx = pts[i].x * cos + pts[i].y * sin
        const ry = -pts[i].x * sin + pts[i].y * cos
        if (rx < left) left = rx
        if (ry < top) top = ry
        if (rx > right) right = rx
        if (ry > bottom) bottom = ry
      }
      const width = right - left
      const height = bottom - top
      if (width <= 1e-6 || height <= 1e-6) return null
      const centerX = (left + right) / 2
      const centerY = (top + bottom) / 2
      return {
        x: centerX * cos - centerY * sin - width / 2,
        y: centerX * sin + centerY * cos - height / 2,
        width: width,
        height: height,
        angle_degrees: layer.angle_degrees,
      }
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i < pts.length; i += 1) {
      if (pts[i].x < minX) minX = pts[i].x
      if (pts[i].y < minY) minY = pts[i].y
      if (pts[i].x > maxX) maxX = pts[i].x
      if (pts[i].y > maxY) maxY = pts[i].y
    }
    const width = maxX - minX
    const height = maxY - minY
    if (width <= 1e-6 || height <= 1e-6) return null
    return {
      x: minX,
      y: minY,
      width: width,
      height: height,
      angle_degrees: layer.angle_degrees || 0,
    }
  }

  function findDataElementNode(viewportEl, layerId) {
    if (!viewportEl || layerId == null) return null
    const idStr = String(layerId)
    if (typeof viewportEl.querySelector === 'function') {
      try {
        const escaped =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(idStr)
            : idStr.replace(/"/g, '\\"')
        const found = viewportEl.querySelector('[data-element="' + escaped + '"]')
        if (found) return found
      } catch (_) {}
    }
    if (typeof viewportEl.querySelectorAll === 'function') {
      try {
        const all = viewportEl.querySelectorAll('[data-element]')
        for (let i = 0; i < all.length; i += 1) {
          const el = all[i]
          if (el && typeof el.getAttribute === 'function' && el.getAttribute('data-element') === idStr) {
            return el
          }
        }
      } catch (_) {}
    }
    return null
  }

  function readElementDomBox(el, viewportEl, allowBoundingRect) {
    if (!el) return null
    if (
      allowBoundingRect !== false &&
      typeof el.getBoundingClientRect === 'function' &&
      viewportEl &&
      typeof viewportEl.getBoundingClientRect === 'function'
    ) {
      const er = el.getBoundingClientRect()
      const vr = viewportEl.getBoundingClientRect()
      if (
        er &&
        vr &&
        Number.isFinite(vr.width) &&
        Number.isFinite(vr.height) &&
        vr.width > 0 &&
        vr.height > 0 &&
        Number.isFinite(er.width) &&
        Number.isFinite(er.height) &&
        er.width > 0 &&
        er.height > 0
      ) {
        return {
          left: er.left - vr.left,
          top: er.top - vr.top,
          width: er.width,
          height: er.height,
        }
      }
    }
    const st = el.style
    if (st) {
      const sLeft = parseFloat(st.left)
      const sTop = parseFloat(st.top)
      const sWidth = parseFloat(st.width)
      const sHeight = parseFloat(st.height)
      if (
        Number.isFinite(sLeft) &&
        Number.isFinite(sTop) &&
        Number.isFinite(sWidth) &&
        Number.isFinite(sHeight) &&
        sWidth > 0 &&
        sHeight > 0
      ) {
        return { left: sLeft, top: sTop, width: sWidth, height: sHeight }
      }
    }
    return null
  }

  function effectiveLayerVisibility(layers, layer) {
    if (!layer) return { visible: false, opacity: 0 }
    let visible = isLayerVisible(layer)
    let opacity =
      layer.visibility && typeof layer.visibility.opacity === 'number'
        ? layer.visibility.opacity
        : typeof layer.opacity === 'number'
          ? layer.opacity
          : 1
    let parentId = layer.parent
    const list = Array.isArray(layers) ? layers : []
    const visited = new Set([layer.id])
    while (parentId != null) {
      if (visited.has(parentId)) break
      visited.add(parentId)
      let group = null
      for (let i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].id === parentId && list[i].type === 'group') {
          group = list[i]
          break
        }
      }
      if (!group) break
      if (!isLayerVisible(group)) visible = false
      const groupOpacity =
        group.visibility && typeof group.visibility.opacity === 'number'
          ? group.visibility.opacity
          : typeof group.opacity === 'number'
            ? group.opacity
            : 1
      opacity *= groupOpacity
      parentId = group.parent
    }
    return {
      visible: visible && opacity > 0,
      opacity: Math.min(1, Math.max(0, opacity)),
    }
  }

  function isLayerVisible(layer) {
    if (!layer) return false
    if (layer.visible === false) return false
    if (typeof layer.opacity === 'number' && layer.opacity <= 0) return false
    if (layer.visibility) {
      if (layer.visibility.visible === false) return false
      if (typeof layer.visibility.opacity === 'number' && layer.visibility.opacity <= 0) return false
    }
    return true
  }

  function computePageRectFromDom(viewportEl, page) {
    const pageW = page.size && page.size.width > 0 ? page.size.width : 1000
    const pageH = page.size && page.size.height > 0 ? page.size.height : 1500
    const layers = Array.isArray(page.layers) ? page.layers : []
    const buckets = [[], [], [], []]

    for (let i = 0; i < layers.length; i += 1) {
      const layer = layers[i]
      if (!isLayerVisible(layer)) continue
      const lf = deriveLayerFrameFromLayer(layer)
      if (!lf || lf.width <= 0 || lf.height <= 0) continue
      if (layer.type === 'artwork' || layer.type === 'image') {
        const coversPage =
          Math.abs(lf.x) <= 2 &&
          Math.abs(lf.y) <= 2 &&
          Math.abs(lf.width - pageW) <= 4 &&
          Math.abs(lf.height - pageH) <= 4
        buckets[coversPage ? 0 : 1].push({ layer: layer, frame: lf })
      } else if (layer.type === 'text') {
        const isRotated = typeof layer.angle_degrees === 'number' && Math.abs(layer.angle_degrees) > 1e-4
        buckets[isRotated ? 3 : 2].push({ layer: layer, frame: lf })
      }
    }

    for (let b = 0; b < buckets.length; b += 1) {
      const list = buckets[b]
      for (let j = 0; j < list.length; j += 1) {
        const item = list[j]
        const el = findDataElementNode(viewportEl, item.layer.id)
        const isRotated = typeof item.layer.angle_degrees === 'number' && Math.abs(item.layer.angle_degrees) > 1e-4
        const domBox = readElementDomBox(el, viewportEl, !isRotated)
        if (!domBox || domBox.width <= 0 || domBox.height <= 0) continue
        const scaleX = domBox.width / item.frame.width
        const scaleY = domBox.height / item.frame.height
        if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0.01 || scaleX > 32) continue
        if (Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY) > 0.25) continue
        return {
          left: domBox.left - item.frame.x * scaleX,
          top: domBox.top - item.frame.y * scaleY,
          width: pageW * scaleX,
          height: pageH * scaleX,
          scale: scaleX,
          fromDom: true,
        }
      }
    }

    if (typeof viewportEl.querySelector === 'function') {
      try {
        const localImg = viewportEl.querySelector('[data-testid="local-page-image"]')
        const domBox = readElementDomBox(localImg, viewportEl, true)
        if (domBox && domBox.width > 0 && domBox.height > 0) {
          const scaleX = domBox.width / pageW
          const scaleY = domBox.height / pageH
          if (
            Number.isFinite(scaleX) &&
            Number.isFinite(scaleY) &&
            scaleX > 0.01 &&
            scaleX <= 32 &&
            Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY) <= 0.25
          ) {
            return {
              left: domBox.left,
              top: domBox.top,
              width: domBox.width,
              height: pageH * scaleX,
              scale: scaleX,
              fromDom: true,
            }
          }
        }
      } catch (_) {}
    }

    return null
  }

  function resolveActivePageRect(viewportEl, page) {
    const pageW = page.size && page.size.width > 0 ? page.size.width : 1000
    const pageH = page.size && page.size.height > 0 ? page.size.height : 1500
    const domRect = computePageRectFromDom(viewportEl, page)
    if (domRect) {
      fallbackCamera = {
        pageId: page.id,
        zoom: domRect.scale,
        x: domRect.left,
        y: domRect.top,
        initialized: true,
      }
      return domRect
    }

    const vw = viewportEl.clientWidth || 800
    const vh = viewportEl.clientHeight || 600
    if (!fallbackCamera.initialized || fallbackCamera.pageId !== page.id) {
      const z = readLiveZoom(viewportEl, page)
      const w = pageW * z
      const h = pageH * z
      fallbackCamera = {
        pageId: page.id,
        zoom: z,
        x: (vw - w) / 2,
        y: (vh - h) / 2,
        initialized: true,
      }
    }
    clampFallbackCamera(viewportEl, page)
    return {
      left: fallbackCamera.x,
      top: fallbackCamera.y,
      width: pageW * fallbackCamera.zoom,
      height: pageH * fallbackCamera.zoom,
      scale: fallbackCamera.zoom,
      fromDom: false,
    }
  }

  async function moveLayerToAdjacentExe(targetSummary, direction, snapshotOverride) {
    if (!cachedActivePage || !targetSummary) return
    let snap = snapshotOverride || null
    if (!snap) {
      if (!activeSelectedLayerId) return
      const layer = (cachedActivePage.layers || []).find(function (l) {
        return l.type === 'text' && l.id === activeSelectedLayerId
      })
      if (!layer) return
      snap = {
        id: layer.id,
        frame: deriveLayerFrameFromLayer(layer) || { x: 40, y: 40, width: 180, height: 80, angle_degrees: 0 },
        sourceText: layer.content && layer.content.source && layer.content.source.text,
        translationText: layer.content && layer.content.translation && layer.content.translation.text,
        typography: layer.typography || null,
        speaker: layer.speaker != null ? layer.speaker : null,
        balloon_shape: layer.balloon_shape != null ? layer.balloon_shape : null,
        visibility: layer.visibility || null,
      }
    }
    const frame = snap.frame || { x: 40, y: 40, width: 180, height: 80, angle_degrees: 0 }
    const activeW =
      cachedActivePage.size && cachedActivePage.size.width > 0 ? cachedActivePage.size.width : 1000
    const targetW = targetSummary.size && targetSummary.size.width > 0 ? targetSummary.size.width : frame.width
    const targetH = targetSummary.size && targetSummary.size.height > 0 ? targetSummary.size.height : frame.height
    const scaleX = targetW / activeW
    const scaledWidth = Math.min(targetW, Math.max(24, Math.round(frame.width * scaleX)))
    const scaledHeight = Math.min(targetH, Math.max(24, Math.round(frame.height * scaleX)))
    const mappedFrame = {
      x: Math.min(Math.max(0, Math.round(frame.x * scaleX)), Math.max(0, targetW - scaledWidth)),
      y: direction === 'prev' ? Math.max(0, targetH - scaledHeight - 24) : 24,
      width: scaledWidth,
      height: scaledHeight,
      angle_degrees: frame.angle_degrees || 0,
    }
    const sourcePageId = cachedActivePage.id
    // Let React pointerup finishGesture + set_geometry settle before mutating layers
    await new Promise(function (resolve) { setTimeout(resolve, 40) })
    await tauriInvoke('select_page', { page: targetSummary.id })
    const created = await tauriInvoke('add_text_box', { frame: mappedFrame })
    const newLayerId = created && created.layer
    if (!newLayerId) {
      await tauriInvoke('select_page', { page: sourcePageId }).catch(function () {})
      return
    }
    try {
      if (snap.sourceText) await tauriInvoke('set_source_text', { layer: newLayerId, text: snap.sourceText })
      if (snap.translationText) await tauriInvoke('set_translation', { layer: newLayerId, text: snap.translationText })
      if (snap.typography) {
        await tauriInvoke('set_typography', { updates: [{ layer: newLayerId, typography: snap.typography }] })
      }
      if (snap.visibility && (snap.visibility.visible === false || (typeof snap.visibility.opacity === 'number' && snap.visibility.opacity < 1))) {
        await tauriInvoke('set_visibility', {
          layers: [newLayerId],
          visible: snap.visibility.visible !== false,
          opacity: typeof snap.visibility.opacity === 'number' ? snap.visibility.opacity : null,
        })
      }
      if (snap.speaker != null) {
        const proj = await tauriInvoke('get_project', {})
        await tauriInvoke('set_bubble_speaker', { expectedRevision: proj.revision, layer: newLayerId, speaker: snap.speaker })
      }
      if (snap.balloon_shape != null) {
        const proj = await tauriInvoke('get_project', {})
        await tauriInvoke('set_balloon_shape', { expectedRevision: proj.revision, layer: newLayerId, shape: snap.balloon_shape })
      }
    } catch (err) {
      await tauriInvoke('delete_layers', { layers: [newLayerId] }).catch(function () {})
      await tauriInvoke('select_page', { page: sourcePageId }).catch(function () {})
      throw err
    }
    await tauriInvoke('select_page', { page: sourcePageId })
    await tauriInvoke('delete_layers', { layers: [snap.id] })
    preparedPagesCache.delete(sourcePageId)
    preparedPagesCache.delete(targetSummary.id)
    beginPageTransition(targetSummary.id)
    activeSelectedLayerId = newLayerId
    const railArticle = findPageRailArticle(targetSummary, direction)
    if (railArticle && typeof railArticle.click === 'function') {
      railArticle.click()
      setTimeout(function () { syncActiveContext(true).catch(function () {}) }, 80)
      return
    }
    await tauriInvoke('select_page', { page: targetSummary.id })
    await syncActiveContext(true)
  }

  function hitTestTextLayerAtClientPoint(viewportEl, page, clientX, clientY) {
    if (!viewportEl || !page || !Array.isArray(page.layers)) return null
    const activeRect = resolveActivePageRect(viewportEl, page)
    if (!activeRect || !Number.isFinite(activeRect.scale) || activeRect.scale <= 0) return null
    const vpRect =
      typeof viewportEl.getBoundingClientRect === 'function'
        ? viewportEl.getBoundingClientRect()
        : { left: 0, top: 0 }
    const px = (clientX - (vpRect.left || 0) - activeRect.left) / activeRect.scale
    const py = (clientY - (vpRect.top || 0) - activeRect.top) / activeRect.scale
    const tol = 8 / activeRect.scale

    const hitsFrame = function (l) {
      if (!l || l.type !== 'text' || !effectiveLayerVisibility(page.layers, l).visible) return false
      const lf = deriveLayerFrameFromLayer(l)
      if (!lf || lf.width <= 0 || lf.height <= 0) return false
      return (
        px >= lf.x - tol &&
        px <= lf.x + lf.width + tol &&
        py >= lf.y - tol &&
        py <= lf.y + lf.height + tol
      )
    }

    if (activeSelectedLayerId) {
      const sel = page.layers.find(function (l) { return String(l.id) === String(activeSelectedLayerId) })
      if (hitsFrame(sel)) return sel
    }
    for (let i = page.layers.length - 1; i >= 0; i -= 1) {
      if (hitsFrame(page.layers[i])) return page.layers[i]
    }
    return null
  }

  function buildDraggedClientBBox(viewportEl, dragState, clientX, clientY) {
    if (!viewportEl || !cachedActivePage || !dragState || !dragState.dragSnapshot || !dragState.dragSnapshot.frame) {
      return null
    }
    const activeRect = resolveActivePageRect(viewportEl, cachedActivePage)
    if (!activeRect || !Number.isFinite(activeRect.scale) || activeRect.scale <= 0) return null
    const vpRect =
      typeof viewportEl.getBoundingClientRect === 'function'
        ? viewportEl.getBoundingClientRect()
        : { left: 0, top: 0 }
    const f = dragState.dragSnapshot.frame
    const dx = clientX - dragState.startX
    const dy = clientY - dragState.startY
    const left = (vpRect.left || 0) + activeRect.left + f.x * activeRect.scale + dx
    const top = (vpRect.top || 0) + activeRect.top + f.y * activeRect.scale + dy
    const width = f.width * activeRect.scale
    const height = f.height * activeRect.scale
    return { left: left, top: top, right: left + width, bottom: top + height }
  }

  function doesDragHitCardRect(rect, clientX, clientY, draggedBBox) {
    if (!rect) return false
    const pointHits =
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    if (pointHits) return true
    if (!draggedBBox) return false
    return (
      draggedBBox.right >= rect.left &&
      draggedBBox.left <= rect.right &&
      draggedBBox.bottom >= rect.top &&
      draggedBBox.top <= rect.bottom
    )
  }

  let windowCaptureHooksAttached = false
  const handledPointerEvents = typeof WeakSet === 'function' ? new WeakSet() : null

  function isSelectToolActiveInHost() {
    if (typeof document.querySelectorAll !== 'function') return true
    try {
      const buttons = document.querySelectorAll('main aside button[data-active]')
      if (!buttons || !buttons.length) return true
      for (let i = 0; i < buttons.length; i += 1) {
        const btn = buttons[i]
        const active =
          (typeof btn.getAttribute === 'function' && btn.getAttribute('data-active') === 'true') ||
          (btn.attributes && btn.attributes['data-active'] === 'true')
        if (active) return i === 0
      }
    } catch (_) {}
    return true
  }

  function handleCanvasPointerDown(e) {
    const vp = hookedViewportEl
    if (!vp || !e) return
    if (handledPointerEvents) {
      if (handledPointerEvents.has(e)) return
      handledPointerEvents.add(e)
    }
    if (e.button != null && e.button !== 0 && e.button !== 1) return
    const target = e.target
    if (target && target !== vp && typeof vp.contains === 'function' && !vp.contains(target)) return
    if (isInsideAdjacentLayer(target)) return
    if (
      target &&
      typeof target.closest === 'function' &&
      target.closest('[data-canvas-control],[data-resize-handle],[data-rotate-handle],[data-testid="selection-controls"]')
    ) {
      return
    }

    const canDragSelectText = (e.button === 0 || e.button == null) && isSelectToolActiveInHost()
    let foundLayer = null
    if (canDragSelectText && target && typeof target.closest === 'function') {
      const layerEl = target.closest('[data-element]')
      if (layerEl) {
        const cid = layerEl.getAttribute('data-element')
        foundLayer =
          cachedActivePage && Array.isArray(cachedActivePage.layers)
            ? cachedActivePage.layers.find(function (l) { return String(l.id) === String(cid) })
            : null
      }
    }
    if (canDragSelectText && !foundLayer && cachedActivePage) {
      foundLayer = hitTestTextLayerAtClientPoint(vp, cachedActivePage, e.clientX || 0, e.clientY || 0)
    }

    let clickedTextLayerId = null
    let dragSnapshot = null
    if (foundLayer && (foundLayer.type === 'text' || foundLayer.type === 'image')) {
      activeSelectedLayerId = foundLayer.id
      if (iframe.contentWindow) {
        try {
          iframe.contentWindow.postMessage(
            { type: 'koharu-agy:selection', layerIds: activeSelectedLayerId ? [activeSelectedLayerId] : [] },
            BRIDGE_ORIGIN,
          )
        } catch (_) {}
      }
    } else if (e.button === 0 && canDragSelectText && activeSelectedLayerId) {
      activeSelectedLayerId = null
      if (iframe.contentWindow) {
        try {
          iframe.contentWindow.postMessage(
            { type: 'koharu-agy:selection', layerIds: [] },
            BRIDGE_ORIGIN,
          )
        } catch (_) {}
      }
    }
    if (foundLayer && foundLayer.type === 'text') {
      clickedTextLayerId = foundLayer.id
      dragSnapshot = {
        id: foundLayer.id,
        frame: deriveLayerFrameFromLayer(foundLayer) || { x: 40, y: 40, width: 180, height: 80, angle_degrees: 0 },
        text: getLayerDisplayText(foundLayer),
        sourceText: foundLayer.content && foundLayer.content.source && foundLayer.content.source.text,
        translationText: foundLayer.content && foundLayer.content.translation && foundLayer.content.translation.text,
        typography: foundLayer.typography || null,
        speaker: foundLayer.speaker != null ? foundLayer.speaker : null,
        balloon_shape: foundLayer.balloon_shape != null ? foundLayer.balloon_shape : null,
        visibility: foundLayer.visibility || null,
      }
    }

    const isMiddle = e.button === 1
    const isLeftBgPan = (e.button === 0 || e.button == null) && !clickedTextLayerId
    pointerDragState = {
      startX: e.clientX || 0,
      startY: e.clientY || 0,
      lastX: e.clientX || 0,
      lastY: e.clientY || 0,
      isPan: isMiddle || isLeftBgPan,
      draggingLayerId: clickedTextLayerId,
      dragSnapshot: dragSnapshot,
      hoverDirection: null,
    }
  }

  function handleCanvasPointerMove(e) {
    const vp = hookedViewportEl
    if (!pointerDragState || !vp || !e) return
    if (handledPointerEvents) {
      if (handledPointerEvents.has(e)) return
      handledPointerEvents.add(e)
    }
    const cx = e.clientX || 0
    const cy = e.clientY || 0
    if (pointerDragState.isPan) {
      const dx = cx - pointerDragState.lastX
      const dy = cy - pointerDragState.lastY
      pointerDragState.lastX = cx
      pointerDragState.lastY = cy
      if (cachedActivePage && !computePageRectFromDom(vp, cachedActivePage)) {
        if (!fallbackCamera.initialized || fallbackCamera.pageId !== cachedActivePage.id) {
          resolveActivePageRect(vp, cachedActivePage)
        }
        fallbackCamera.x += dx
        fallbackCamera.y += dy
        clampFallbackCamera(vp, cachedActivePage)
      }
      scheduleStripRender()
      return
    }
    const dist = Math.hypot(cx - pointerDragState.startX, cy - pointerDragState.startY)
    if (dist < 10 || !pointerDragState.draggingLayerId || !adjacentLayerEl) return
    const draggedBBox = buildDraggedClientBBox(vp, pointerDragState, cx, cy)
    const cards = adjacentLayerEl.querySelectorAll ? adjacentLayerEl.querySelectorAll('[data-adjacent-dir]') : []
    let matchedDir = null
    const idx = cachedPages.findIndex(function (p) { return p.id === (cachedActivePage && cachedActivePage.id) })
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i]
      if (typeof card.getBoundingClientRect !== 'function') continue
      const rect = card.getBoundingClientRect()
      const inside = doesDragHitCardRect(rect, cx, cy, draggedBBox)
      const dir = card.getAttribute('data-adjacent-dir')
      if (inside && !matchedDir) matchedDir = dir
      card.style.borderColor = inside ? 'rgba(155, 130, 255, 0.95)' : 'rgba(255, 255, 255, 0.20)'
      card.style.boxShadow = inside ? '0 0 0 2px rgba(155, 130, 255, 0.45)' : 'none'
    }
    pointerDragState.hoverDirection = matchedDir
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i]
      const dir = card.getAttribute('data-adjacent-dir')
      const targetSummary = dir === 'prev' ? cachedPages[idx - 1] : cachedPages[idx + 1]
      if (targetSummary && cachedActivePage) {
        ensureCardOverlapPreviews(card, dir, cachedActivePage, targetSummary)
      }
    }
  }

  function finishOrCancelDrag(e, isCancel) {
    if (e && handledPointerEvents) {
      if (handledPointerEvents.has(e)) return
      handledPointerEvents.add(e)
    }
    const vp = hookedViewportEl
    const drag = pointerDragState
    pointerDragState = null
    if (!drag || drag.isPan || !drag.draggingLayerId || !adjacentLayerEl) return
    const cards = adjacentLayerEl.querySelectorAll ? adjacentLayerEl.querySelectorAll('[data-adjacent-dir]') : []
    for (let i = 0; i < cards.length; i += 1) {
      cards[i].style.borderColor = 'rgba(255, 255, 255, 0.18)'
      cards[i].style.boxShadow = 'none'
    }
    if (isCancel) {
      scheduleStripRender()
      return
    }
    const cx = (e && e.clientX) || 0
    const cy = (e && e.clientY) || 0
    const dist = Math.hypot(cx - drag.startX, cy - drag.startY)
    if (dist < 10) {
      if (drag.hoverDirection) scheduleStripRender()
      return
    }
    let droppedOnCard = false
    const draggedBBox = vp ? buildDraggedClientBBox(vp, drag, cx, cy) : null
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i]
      if (typeof card.getBoundingClientRect !== 'function') continue
      const rect = card.getBoundingClientRect()
      if (doesDragHitCardRect(rect, cx, cy, draggedBBox)) {
        droppedOnCard = true
        const dir = card.getAttribute('data-adjacent-dir')
        const idx = cachedPages.findIndex(function (p) { return p.id === (cachedActivePage && cachedActivePage.id) })
        const targetSummary = dir === 'prev' ? cachedPages[idx - 1] : cachedPages[idx + 1]
        if (targetSummary) {
          moveLayerToAdjacentExe(targetSummary, dir, drag.dragSnapshot).catch(function () {})
        }
        break
      }
    }
    if (!droppedOnCard && drag.hoverDirection) {
      scheduleStripRender()
    }
  }

  function ensureWindowCaptureHooks() {
    if (windowCaptureHooksAttached || typeof window.addEventListener !== 'function') return
    windowCaptureHooksAttached = true
    window.addEventListener('pointerdown', handleCanvasPointerDown, true)
    window.addEventListener('pointermove', handleCanvasPointerMove, true)
    window.addEventListener('pointerup', function (e) { finishOrCancelDrag(e, false) }, true)
    window.addEventListener('pointercancel', function (e) { finishOrCancelDrag(e, true) }, true)
  }

  function scheduleStripRender() {
    if (stripRafPending) return
    stripRafPending = true
    const run = function () {
      stripRafPending = false
      renderAdjacentStrip().catch(function () {})
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run)
    } else {
      setTimeout(run, 0)
    }
  }

  let lastZoomKey = ''
  function attachCanvasHooks(viewportEl) {
    if (!viewportEl || hookedViewportEl === viewportEl || typeof viewportEl.addEventListener !== 'function') return
    if (viewportResizeObserver) {
      try { viewportResizeObserver.disconnect() } catch (_) {}
      viewportResizeObserver = null
    }
    if (viewportMutationObserver) {
      try { viewportMutationObserver.disconnect() } catch (_) {}
      viewportMutationObserver = null
    }
    if (footerMutationObserver) {
      try { footerMutationObserver.disconnect() } catch (_) {}
      footerMutationObserver = null
    }
    hookedViewportEl = viewportEl

    if (typeof ResizeObserver === 'function') {
      try {
        viewportResizeObserver = new ResizeObserver(function () {
          scheduleStripRender()
        })
        viewportResizeObserver.observe(viewportEl)
      } catch (_) {}
    }

    if (typeof MutationObserver === 'function') {
      try {
        viewportMutationObserver = new MutationObserver(function (records) {
          for (let i = 0; i < records.length; i += 1) {
            const rec = records[i]
            if (!rec) continue
            if (isInsideAdjacentLayer(rec.target)) continue
            if (rec.type === 'childList' && rec.target === viewportEl) {
              let onlyAdjacentAdded = true
              const added = rec.addedNodes || []
              const removed = rec.removedNodes || []
              for (let r = 0; r < removed.length; r += 1) {
                if (removed[r] === adjacentLayerEl || removed[r]) {
                  onlyAdjacentAdded = false
                  break
                }
              }
              if (onlyAdjacentAdded) {
                for (let a = 0; a < added.length; a += 1) {
                  if (added[a] !== adjacentLayerEl) { onlyAdjacentAdded = false; break }
                }
              }
              if (onlyAdjacentAdded && added.length > 0) continue
            }
            scheduleStripRender()
            return
          }
        })
        viewportMutationObserver.observe(viewportEl, {
          attributes: true,
          attributeFilter: ['style', 'aria-busy'],
          childList: true,
          subtree: true,
        })
      } catch (_) {}
    }

    const footerEl = queryFirst('main footer')
    if (footerEl && typeof MutationObserver === 'function') {
      try {
        footerMutationObserver = new MutationObserver(function () {
          if (!cachedActivePage) return
          const z = readLiveZoom(viewportEl, cachedActivePage)
          const zKey = String(z)
          if (zKey !== lastZoomKey) {
            lastZoomKey = zKey
            if (
              !computePageRectFromDom(viewportEl, cachedActivePage) &&
              fallbackCamera.initialized &&
              fallbackCamera.pageId === cachedActivePage.id &&
              Date.now() - lastWheelZoomAt > 120 &&
              Math.abs(z - fallbackCamera.zoom) > 0.015
            ) {
              const vw = viewportEl.clientWidth || 800
              const vh = viewportEl.clientHeight || 600
              const cx = vw / 2
              const cy = vh / 2
              const pageX = (cx - fallbackCamera.x) / fallbackCamera.zoom
              const pageY = (cy - fallbackCamera.y) / fallbackCamera.zoom
              fallbackCamera.zoom = z
              fallbackCamera.x = cx - pageX * z
              fallbackCamera.y = cy - pageY * z
              clampFallbackCamera(viewportEl, cachedActivePage)
            }
            scheduleStripRender()
          }
        })
        footerMutationObserver.observe(footerEl, { childList: true, subtree: true, characterData: true })
      } catch (_) {}
    }

    viewportEl.addEventListener('wheel', function (e) {
      if (cachedActivePage && !computePageRectFromDom(viewportEl, cachedActivePage)) {
        if (!fallbackCamera.initialized || fallbackCamera.pageId !== cachedActivePage.id) {
          resolveActivePageRect(viewportEl, cachedActivePage)
        }
        if (e.ctrlKey || e.metaKey) {
          const rect =
            typeof viewportEl.getBoundingClientRect === 'function'
              ? viewportEl.getBoundingClientRect()
              : { left: 0, top: 0 }
          const cx = (e.clientX || 0) - rect.left
          const cy = (e.clientY || 0) - rect.top
          const oldZoom = fallbackCamera.zoom
          const nextZoom = Math.min(16, Math.max(0.02, oldZoom * Math.exp(-(e.deltaY || 0) * 0.0015)))
          const pageX = (cx - fallbackCamera.x) / oldZoom
          const pageY = (cy - fallbackCamera.y) / oldZoom
          fallbackCamera.zoom = nextZoom
          fallbackCamera.x = cx - pageX * nextZoom
          fallbackCamera.y = cy - pageY * nextZoom
          clampFallbackCamera(viewportEl, cachedActivePage)
          lastWheelZoomAt = Date.now()
          scheduleStripRender()
          return
        }
        let dx = e.deltaX || 0
        let dy = e.deltaY || 0
        if (e.shiftKey && dx === 0) {
          dx = dy
          dy = 0
        }
        fallbackCamera.x -= dx
        fallbackCamera.y -= dy
        clampFallbackCamera(viewportEl, cachedActivePage)
        scheduleStripRender()
        return
      }
      scheduleStripRender()
      if (e.ctrlKey || e.metaKey) {
        setTimeout(scheduleStripRender, 32)
      }
    }, { passive: true })

    ensureWindowCaptureHooks()
    viewportEl.addEventListener('pointerdown', handleCanvasPointerDown)
    viewportEl.addEventListener('pointermove', handleCanvasPointerMove)
    viewportEl.addEventListener('pointerup', function (e) { finishOrCancelDrag(e, false) })
    viewportEl.addEventListener('pointercancel', function (e) { finishOrCancelDrag(e, true) })
  }

  function findAdjacentCard(layerEl, direction) {
    const id = 'koharu-exe-adjacent-' + direction
    const children = (layerEl && layerEl.children) || []
    for (let i = 0; i < children.length; i += 1) {
      if (children[i] && children[i].id === id) return children[i]
    }
    return null
  }

  function removeAdjacentCard(layerEl, direction) {
    const existing = findAdjacentCard(layerEl, direction)
    if (!existing) return
    if (typeof existing.remove === 'function') {
      existing.remove()
    }
    if (layerEl && Array.isArray(layerEl.children)) {
      const idx = layerEl.children.indexOf(existing)
      if (idx >= 0) layerEl.children.splice(idx, 1)
    }
    if (existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
      existing.parentNode.removeChild(existing)
    }
  }

  function ensureCardImage(card, summary, thumbEntry) {
    if (!card || !thumbEntry) return
    const thumbUrl = typeof thumbEntry === 'string' ? thumbEntry : thumbEntry.url
    const sourceKind = typeof thumbEntry === 'string' ? 'thumbnail' : (thumbEntry.source || 'thumbnail')
    if (!thumbUrl) return
    const children = card.children || []
    let img = null
    for (let i = 0; i < children.length; i += 1) {
      if (children[i] && String(children[i].tagName || '').toUpperCase() === 'IMG') {
        img = children[i]
        break
      }
    }
    if (!img) {
      img = document.createElement('img')
      img.alt = summary.label || ''
      img.draggable = false
      Object.assign(img.style, {
        width: '100%',
        height: '100%',
        objectFit: 'fill',
        display: 'block',
        pointerEvents: 'none',
      })
      if (card.children && card.children.length > 0 && typeof card.insertBefore === 'function') {
        card.insertBefore(img, card.children[0])
      } else if (typeof card.appendChild === 'function') {
        card.appendChild(img)
      }
    }
    if (img.src !== thumbUrl) {
      if (
        img.src &&
        typeof Image !== 'undefined' &&
        typeof HTMLImageElement !== 'undefined' &&
        typeof HTMLImageElement.prototype.decode === 'function'
      ) {
        if (card.__koharuPendingSrc === thumbUrl) return
        const targetImg = img
        const targetCard = card
        const probe = new Image()
        probe.src = thumbUrl
        targetCard.__koharuPendingSrc = thumbUrl
        void probe.decode().then(
          function () {
            if (targetCard.__koharuPendingSrc === thumbUrl) {
              targetCard.__koharuPendingSrc = null
              targetImg.src = thumbUrl
              if (typeof targetImg.setAttribute === 'function') {
                targetImg.setAttribute('data-preview-source', sourceKind)
              }
            }
          },
          function () {
            if (targetCard.__koharuPendingSrc === thumbUrl) {
              targetCard.__koharuPendingSrc = null
              targetImg.src = thumbUrl
              if (typeof targetImg.setAttribute === 'function') {
                targetImg.setAttribute('data-preview-source', sourceKind)
              }
            }
          },
        )
        return
      }
      card.__koharuPendingSrc = null
      img.src = thumbUrl
    } else {
      card.__koharuPendingSrc = null
    }
    if (typeof img.setAttribute === 'function') {
      img.setAttribute('data-preview-source', sourceKind)
    }
  }

  function getLayerDisplayText(layer) {
    if (!layer || !layer.content) return ''
    const tr = layer.content.translation && typeof layer.content.translation.text === 'string'
      ? layer.content.translation.text.trim()
      : ''
    if (tr) return tr
    const src = layer.content.source && typeof layer.content.source.text === 'string'
      ? layer.content.source.text.trim()
      : ''
    return src
  }

  function findCardChildByAttr(card, attrName, expectedValue) {
    const children = (card && card.children) || []
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i]
      if (!ch) continue
      const val =
        typeof ch.getAttribute === 'function'
          ? ch.getAttribute(attrName)
          : (ch.attributes && ch.attributes[attrName])
      if (val === expectedValue) return ch
    }
    return null
  }

  function removeCardChildrenWithAttr(card, attrName) {
    const children = (card && card.children) || []
    if (!children || !children.length) return
    const toRemove = []
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i]
      if (!ch) continue
      const hasAttr =
        (typeof ch.getAttribute === 'function' && ch.getAttribute(attrName) != null) ||
        (ch.attributes && ch.attributes[attrName] !== undefined)
      if (hasAttr) toRemove.push(ch)
    }
    for (let i = 0; i < toRemove.length; i += 1) {
      if (typeof toRemove[i].remove === 'function') {
        toRemove[i].remove()
      } else if (typeof card.removeChild === 'function') {
        card.removeChild(toRemove[i])
      }
      if (Array.isArray(card.children)) {
        const idx = card.children.indexOf(toRemove[i])
        if (idx >= 0) card.children.splice(idx, 1)
      }
    }
  }

  function ensureCardTextLayers(card, preparedPage, summary) {
    if (!card || !summary || !summary.size || summary.size.width <= 0 || summary.size.height <= 0) return
    const layers = preparedPage && Array.isArray(preparedPage.layers) ? preparedPage.layers : []
    const items = []
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]
      if (!l || l.type !== 'text') continue
      const vis = effectiveLayerVisibility(layers, l)
      if (!vis.visible) continue
      const text = getLayerDisplayText(l)
      if (!text) continue
      const lf = deriveLayerFrameFromLayer(l)
      if (!lf || lf.width <= 0 || lf.height <= 0) continue
      items.push({ id: String(l.id || ''), text: text, frame: lf, opacity: vis.opacity })
    }
    const textSig = items
      .map(function (it) {
        return (
          it.id + ':' + it.text + ':' + it.frame.x + ',' + it.frame.y + ',' +
          it.frame.width + ',' + it.frame.height + ',' + (it.frame.angle_degrees || 0) + ':' + it.opacity
        )
      })
      .join('|')
    if (card.__koharuTextSig === textSig) return
    card.__koharuTextSig = textSig

    removeCardChildrenWithAttr(card, 'data-adjacent-text-layer')
    if (items.length === 0) return
    const pill = findCardChildByAttr(card, 'data-adjacent-pill', 'true')
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const lf = item.frame
      const el = document.createElement('div')
      el.setAttribute('data-adjacent-text-layer', item.id)
      el.textContent = item.text
      Object.assign(el.style, {
        position: 'absolute',
        left: ((lf.x / summary.size.width) * 100) + '%',
        top: ((lf.y / summary.size.height) * 100) + '%',
        width: ((lf.width / summary.size.width) * 100) + '%',
        height: ((lf.height / summary.size.height) * 100) + '%',
        transform: lf.angle_degrees ? 'rotate(' + lf.angle_degrees + 'deg)' : 'none',
        transformOrigin: '50% 50%',
        opacity: String(item.opacity),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        overflow: 'hidden',
        padding: '1px 3px',
        boxSizing: 'border-box',
        background: 'rgba(255, 255, 255, 0.88)',
        color: '#111111',
        fontSize: '9px',
        lineHeight: '1.15',
        borderRadius: '2px',
        pointerEvents: 'none',
      })
      if (pill && typeof card.insertBefore === 'function') {
        card.insertBefore(el, pill)
      } else if (typeof card.appendChild === 'function') {
        card.appendChild(el)
      }
    }
  }

  function computeOverlapPreviewItems(direction, activePage, targetSummary) {
    const items = []
    if (
      !activePage ||
      !activePage.size ||
      activePage.size.width <= 0 ||
      activePage.size.height <= 0 ||
      !targetSummary ||
      !targetSummary.size ||
      targetSummary.size.width <= 0 ||
      targetSummary.size.height <= 0
    ) {
      return items
    }
    const activeW = activePage.size.width
    const activeH = activePage.size.height
    const targetW = targetSummary.size.width
    const targetH = targetSummary.size.height
    const scaleX = targetW / activeW
    const layers = Array.isArray(activePage.layers) ? activePage.layers : []
    const seenIds = new Set()

    if (
      pointerDragState &&
      !pointerDragState.isPan &&
      pointerDragState.draggingLayerId &&
      pointerDragState.hoverDirection === direction &&
      pointerDragState.dragSnapshot
    ) {
      const snap = pointerDragState.dragSnapshot
      const f = snap.frame
      const w = Math.min(targetW, Math.max(20, f.width * scaleX))
      const h = Math.min(targetH, Math.max(16, f.height * scaleX))
      const x = Math.min(Math.max(0, f.x * scaleX), Math.max(0, targetW - w))
      const y = direction === 'prev' ? Math.max(0, targetH - h - 24) : 24
      items.push({
        id: String(snap.id),
        text: snap.text || 'Text',
        frame: { x: x, y: y, width: w, height: h, angle_degrees: f.angle_degrees || 0 },
      })
      seenIds.add(String(snap.id))
    }

    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]
      if (!l || l.type !== 'text' || !effectiveLayerVisibility(layers, l).visible || seenIds.has(String(l.id))) continue
      const lf = deriveLayerFrameFromLayer(l)
      if (!lf || lf.width <= 0 || lf.height <= 0) continue
      const text = getLayerDisplayText(l)
      if (!text) continue
      if (direction === 'prev' && lf.y < 0) {
        const w = Math.min(targetW, lf.width * scaleX)
        const h = Math.min(targetH, Math.max(16, -lf.y * scaleX))
        const x = Math.min(Math.max(0, lf.x * scaleX), Math.max(0, targetW - w))
        items.push({
          id: String(l.id),
          text: text,
          frame: { x: x, y: Math.max(0, targetH - h), width: w, height: h, angle_degrees: lf.angle_degrees || 0 },
        })
      } else if (direction === 'next' && lf.y + lf.height > activeH) {
        const w = Math.min(targetW, lf.width * scaleX)
        const overflowH = lf.y < activeH ? (lf.y + lf.height - activeH) : lf.height
        const h = Math.min(targetH, Math.max(16, overflowH * scaleX))
        const x = Math.min(Math.max(0, lf.x * scaleX), Math.max(0, targetW - w))
        const y = lf.y > activeH ? Math.min(Math.max(0, (lf.y - activeH) * scaleX), Math.max(0, targetH - h)) : 0
        items.push({
          id: String(l.id),
          text: text,
          frame: { x: x, y: y, width: w, height: h, angle_degrees: lf.angle_degrees || 0 },
        })
      }
    }
    return items
  }

  function ensureCardOverlapPreviews(card, direction, activePage, targetSummary) {
    if (!card) return
    removeCardChildrenWithAttr(card, 'data-overlap-preview')
    const items = computeOverlapPreviewItems(direction, activePage, targetSummary)
    if (!items.length || !targetSummary || !targetSummary.size) return
    const pill = findCardChildByAttr(card, 'data-adjacent-pill', 'true')
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const el = document.createElement('div')
      el.setAttribute('data-overlap-preview', item.id)
      el.textContent = item.text
      Object.assign(el.style, {
        position: 'absolute',
        left: ((item.frame.x / targetSummary.size.width) * 100) + '%',
        top: ((item.frame.y / targetSummary.size.height) * 100) + '%',
        width: ((item.frame.width / targetSummary.size.width) * 100) + '%',
        height: ((item.frame.height / targetSummary.size.height) * 100) + '%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        overflow: 'hidden',
        padding: '1px 3px',
        boxSizing: 'border-box',
        border: '1px dashed rgba(155, 130, 255, 0.95)',
        background: 'rgba(155, 130, 255, 0.22)',
        color: '#ffffff',
        fontSize: '9px',
        fontWeight: '600',
        lineHeight: '1.15',
        borderRadius: '2px',
        pointerEvents: 'none',
      })
      if (pill && typeof card.insertBefore === 'function') {
        card.insertBefore(el, pill)
      } else if (typeof card.appendChild === 'function') {
        card.appendChild(el)
      }
    }
  }

  function clearAdjacentCards() {
    if (adjacentLayerEl) {
      removeAdjacentCard(adjacentLayerEl, 'prev')
      removeAdjacentCard(adjacentLayerEl, 'next')
      adjacentLayerEl.textContent = ''
    }
  }

  function beginPageTransition(targetPageId) {
    pageTransition = {
      active: true,
      targetPageId: targetPageId || null,
      startedAt: Date.now(),
    }
    fallbackCamera.initialized = false
    fallbackCamera.pageId = null
    clearAdjacentCards()
  }

  function extractArticlePageLabel(article) {
    if (!article) return ''
    if (typeof article.querySelector === 'function') {
      try {
        const spans = article.querySelectorAll ? article.querySelectorAll('span') : []
        for (let i = 0; i < spans.length; i += 1) {
          const sp = spans[i]
          if (!sp || (typeof sp.closest === 'function' && sp.closest('button,[role="menuitem"]'))) continue
          const txt = typeof sp.textContent === 'string' ? sp.textContent.trim() : ''
          if (txt && txt.length > 0 && !/^\d+\s*[×x]\s*\d+$/.test(txt)) {
            return txt
          }
        }
      } catch (_) {}
    }
    const children = article.children || []
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i]
      if (ch && ch.tagName === 'SPAN' && typeof ch.textContent === 'string' && ch.textContent.trim()) {
        return ch.textContent.trim()
      }
    }
    return typeof article.textContent === 'string' ? article.textContent.trim() : ''
  }

  function findPageRailArticle(summary, direction) {
    if (!summary || typeof document.querySelectorAll !== 'function') return null
    let articles = []
    try {
      const scoped = document.querySelectorAll('#pages aside article[draggable]')
      if (scoped && scoped.length) {
        articles = Array.prototype.slice.call(scoped)
      } else {
        const asideScoped = document.querySelectorAll('aside article[draggable]')
        if (asideScoped && asideScoped.length) {
          articles = Array.prototype.slice.call(asideScoped)
        } else {
          const fallback = document.querySelectorAll('article[draggable]')
          if (fallback && fallback.length) {
            articles = Array.prototype.slice.call(fallback)
          }
        }
      }
    } catch (_) {
      return null
    }
    if (!articles.length) return null

    const targetLabel = String(summary.label || '').trim()
    const matches = []
    let activeIdx = -1
    for (let i = 0; i < articles.length; i += 1) {
      const art = articles[i]
      if (!art) continue
      const isActive =
        (typeof art.getAttribute === 'function' && art.getAttribute('data-active') === 'true') ||
        (art.attributes && art.attributes['data-active'] === 'true')
      if (isActive) activeIdx = i

      const lbl = extractArticlePageLabel(art)
      const fullTxt = typeof art.textContent === 'string' ? art.textContent : ''
      if (
        (targetLabel && lbl === targetLabel) ||
        (targetLabel && fullTxt.indexOf(targetLabel) !== -1)
      ) {
        matches.push({ idx: i, article: art, exact: lbl === targetLabel })
      }
    }
    if (!matches.length) return null

    const exactMatches = matches.filter(function (m) { return m.exact })
    const pool = exactMatches.length ? exactMatches : matches
    if (pool.length === 1 || activeIdx < 0) return pool[0].article

    if (direction === 'prev') {
      for (let i = pool.length - 1; i >= 0; i -= 1) {
        if (pool[i].idx < activeIdx) return pool[i].article
      }
    } else if (direction === 'next') {
      for (let i = 0; i < pool.length; i += 1) {
        if (pool[i].idx > activeIdx) return pool[i].article
      }
    }
    return pool[0].article
  }

  function buildAdjacentCardEl(direction, summary, frameBox, thumbUrl) {
    const card = document.createElement('div')
    card.id = 'koharu-exe-adjacent-' + direction
    card.setAttribute('data-adjacent-dir', direction)
    card.setAttribute('data-page-id', String(summary.id))
    card.title = 'Click to switch to ' + summary.label
    Object.assign(card.style, {
      position: 'absolute',
      left: Math.round(frameBox.left) + 'px',
      top: Math.round(frameBox.top) + 'px',
      width: Math.max(40, Math.round(frameBox.width)) + 'px',
      height: Math.max(40, Math.round(frameBox.height)) + 'px',
      borderRadius: '0px',
      overflow: 'hidden',
      border: '1px solid rgba(255, 255, 255, 0.18)',
      background: 'rgba(255, 255, 255, 0.04)',
      opacity: '0.84',
      pointerEvents: 'auto',
      cursor: 'pointer',
      transition: 'opacity 140ms ease, border-color 140ms ease',
    })
    if (thumbUrl) {
      ensureCardImage(card, summary, thumbUrl)
    }
    const pill = document.createElement('div')
    pill.setAttribute('data-adjacent-pill', 'true')
    pill.textContent = (direction === 'prev' ? '↑ ' : '↓ ') + summary.label
    Object.assign(pill.style, {
      position: 'absolute',
      left: '50%',
      transform: 'translateX(-50%)',
      bottom: direction === 'prev' ? '8px' : 'auto',
      top: direction === 'next' ? '8px' : 'auto',
      padding: '2px 8px',
      borderRadius: '4px',
      background: 'rgba(18, 14, 34, 0.82)',
      border: '1px solid rgba(255, 255, 255, 0.20)',
      color: '#f4f1fc',
      fontSize: '10px',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      backdropFilter: 'blur(10px)',
      pointerEvents: 'none',
    })
    card.appendChild(pill)
    card.addEventListener('mouseenter', function () { card.style.opacity = '1' })
    card.addEventListener('mouseleave', function () { card.style.opacity = '0.84' })
    const stopCardPointer = function (ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
    }
    card.addEventListener('pointerdown', stopCardPointer)
    card.addEventListener('mousedown', stopCardPointer)
    card.addEventListener('pointerup', stopCardPointer)
    card.addEventListener('click', function (ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
      beginPageTransition(summary.id)
      const railArticle = findPageRailArticle(summary, direction)
      if (railArticle && typeof railArticle.click === 'function') {
        railArticle.click()
        setTimeout(function () { syncActiveContext(true).catch(function () {}) }, 80)
        return
      }
      tauriInvoke('select_page', { page: summary.id })
        .then(function () { return syncActiveContext(true) })
        .catch(function () {
          pageTransition.active = false
        })
    })
    return card
  }

  function removeCardImages(card) {
    if (!card) return
    card.__koharuPendingSrc = null
    const children = card.children || []
    const imgs = []
    for (let i = 0; i < children.length; i += 1) {
      if (children[i] && String(children[i].tagName || '').toUpperCase() === 'IMG') imgs.push(children[i])
    }
    for (let i = 0; i < imgs.length; i += 1) {
      if (typeof imgs[i].remove === 'function') {
        imgs[i].remove()
      } else if (typeof card.removeChild === 'function') {
        card.removeChild(imgs[i])
      }
      if (Array.isArray(card.children)) {
        const idx = card.children.indexOf(imgs[i])
        if (idx >= 0) card.children.splice(idx, 1)
      }
    }
  }

  function clearAllAdjacentTextLayers() {
    if (!adjacentLayerEl || !adjacentLayerEl.children) return
    for (let i = 0; i < adjacentLayerEl.children.length; i += 1) {
      const card = adjacentLayerEl.children[i]
      if (!card) continue
      card.__koharuTextSig = null
      removeCardChildrenWithAttr(card, 'data-adjacent-text-layer')
    }
  }

  function upsertAdjacentCard(layerEl, direction, summary, frameBox, thumbUrl) {
    const existing = findAdjacentCard(layerEl, direction)
    const existingPageId = existing && typeof existing.getAttribute === 'function'
      ? existing.getAttribute('data-page-id')
      : (existing && existing.attributes ? existing.attributes['data-page-id'] : null)
    if (existing && existingPageId === String(summary.id)) {
      setStyleIfChanged(existing, 'left', Math.round(frameBox.left) + 'px')
      setStyleIfChanged(existing, 'top', Math.round(frameBox.top) + 'px')
      setStyleIfChanged(existing, 'width', Math.max(40, Math.round(frameBox.width)) + 'px')
      setStyleIfChanged(existing, 'height', Math.max(40, Math.round(frameBox.height)) + 'px')
      setStyleIfChanged(existing, 'borderRadius', '0px')
      if (thumbUrl) {
        ensureCardImage(existing, summary, thumbUrl)
      } else {
        removeCardImages(existing)
      }
      return existing
    }
    if (existing) {
      removeAdjacentCard(layerEl, direction)
    }
    const card = buildAdjacentCardEl(direction, summary, frameBox, thumbUrl)
    layerEl.appendChild(card)
    return card
  }

  function getActivePageRailLabel() {
    if (typeof document.querySelector !== 'function') return null
    try {
      const activeArt =
        document.querySelector('#pages aside article[draggable][data-active="true"]') ||
        document.querySelector('aside article[draggable][data-active="true"]')
      if (!activeArt) return null
      const lbl = extractArticlePageLabel(activeArt)
      return lbl || null
    } catch (_) {
      return null
    }
  }

  function scheduleStripRetry(delayMs) {
    if (stripRetryTimer !== null) return
    stripRetryTimer = setTimeout(function () {
      stripRetryTimer = null
      renderAdjacentStrip().catch(function () {})
    }, delayMs)
  }

  function clearStripRetry() {
    if (stripRetryTimer !== null) {
      if (typeof clearTimeout === 'function') clearTimeout(stripRetryTimer)
      stripRetryTimer = null
    }
  }

  async function renderAdjacentStrip() {
    const viewportEl = findCanvasViewport()
    if (!viewportEl || !cachedActivePage || !Array.isArray(cachedPages) || cachedPages.length < 2) {
      clearStripRetry()
      clearAdjacentCards()
      return
    }
    attachCanvasHooks(viewportEl)
    const activeRailLabel = getActivePageRailLabel()
    if (
      activeRailLabel &&
      cachedActivePage.label &&
      activeRailLabel !== String(cachedActivePage.label).trim() &&
      cachedPages.some(function (p) { return String(p.label || '').trim() === activeRailLabel })
    ) {
      clearAdjacentCards()
      const now = Date.now()
      if (activeRailLabel !== lastRailSyncLabel || now - lastRailSyncAt > 400) {
        lastRailSyncLabel = activeRailLabel
        lastRailSyncAt = now
        beginPageTransition(null)
        syncActiveContext(true).catch(function () {})
      }
      return
    }
    const isBusy =
      typeof viewportEl.getAttribute === 'function' && viewportEl.getAttribute('aria-busy') === 'true'
    if (isBusy) {
      if (
        pageTransition.active ||
        !adjacentLayerEl ||
        !adjacentLayerEl.children ||
        adjacentLayerEl.children.length === 0
      ) {
        clearAdjacentCards()
      }
      scheduleStripRetry(32)
      return
    }
    const idx = cachedPages.findIndex(function (p) { return p.id === cachedActivePage.id })
    if (idx < 0) {
      clearStripRetry()
      clearAdjacentCards()
      return
    }

    const layerEl = ensureAdjacentLayer(viewportEl)
    const vw = viewportEl.clientWidth || 0
    const vh = viewportEl.clientHeight || 0
    if (vw <= 0 || vh <= 0) return

    if (pageTransition.active) {
      const targetReached =
        !pageTransition.targetPageId || cachedActivePage.id === pageTransition.targetPageId
      const hasVisibleLayers =
        Array.isArray(cachedActivePage.layers) &&
        cachedActivePage.layers.some(function (l) {
          return isLayerVisible(l) && deriveLayerFrameFromLayer(l)
        })
      const domReady = hasVisibleLayers ? Boolean(computePageRectFromDom(viewportEl, cachedActivePage)) : true
      const timedOut = Date.now() - pageTransition.startedAt >= 250
      if (!targetReached || (!domReady && !timedOut)) {
        clearAdjacentCards()
        if (!timedOut) {
          scheduleStripRetry(32)
        }
        return
      }
      clearStripRetry()
      pageTransition.active = false
      pageTransition.targetPageId = null
    }

    const activeRect = resolveActivePageRect(viewportEl, cachedActivePage)
    if (
      !activeRect ||
      !Number.isFinite(activeRect.left) ||
      !Number.isFinite(activeRect.top) ||
      !Number.isFinite(activeRect.width) ||
      !Number.isFinite(activeRect.height) ||
      activeRect.width < 1 ||
      activeRect.height < 1
    ) {
      clearAdjacentCards()
      return
    }

    const activeW = activeRect.width
    const activeH = activeRect.height
    const activeLeft = activeRect.left
    const activeTop = activeRect.top
    const gap = 16

    const prevSummary = cachedPages[idx - 1] || null
    const nextSummary = cachedPages[idx + 1] || null

    const prevKey = prevSummary ? (prevSummary.id + ':' + (prevSummary.source_asset || '')) : null
    const nextKey = nextSummary ? (nextSummary.id + ':' + (nextSummary.source_asset || '')) : null
    const prevCachedThumb = prevKey ? (getBoundedThumbCache(prevKey) || null) : null
    const nextCachedThumb = nextKey ? (getBoundedThumbCache(nextKey) || null) : null
    const pickThumbForCard = function (summary, cachedThumb) {
      if (!summary || !cachedThumb) return null
      const prepared = preparedPagesCache.get(summary.id)
      if (prepared && prepared.page && hasVisibleCleanupOrPaint(prepared.page) && !cachedThumb.hasCleanup) {
        return null
      }
      return cachedThumb
    }
    const prevThumbForCard = pickThumbForCard(prevSummary, prevCachedThumb)
    const nextThumbForCard = pickThumbForCard(nextSummary, nextCachedThumb)

    if (prevSummary && prevSummary.size && prevSummary.size.width > 0) {
      const scale = activeW / prevSummary.size.width
      const h = Math.max(40, Math.round(prevSummary.size.height * scale))
      let prevTop = Math.round(activeTop - h - gap)
      if (prevTop + h > Math.floor(activeTop) - gap) {
        prevTop = Math.floor(activeTop - gap - h)
      }
      if (prevTop + h <= activeTop - gap + 0.5) {
        const prevCard = upsertAdjacentCard(
          layerEl,
          'prev',
          prevSummary,
          { left: activeLeft, top: prevTop, width: activeW, height: h },
          prevThumbForCard,
        )
        const prevPrepared = preparedPagesCache.get(prevSummary.id)
        if (prevPrepared && prevPrepared.page) {
          ensureCardTextLayers(prevCard, prevPrepared.page, prevSummary)
        }
        ensureCardOverlapPreviews(prevCard, 'prev', cachedActivePage, prevSummary)
      } else {
        removeAdjacentCard(layerEl, 'prev')
      }
    } else {
      removeAdjacentCard(layerEl, 'prev')
    }

    if (nextSummary && nextSummary.size && nextSummary.size.width > 0) {
      const scale = activeW / nextSummary.size.width
      const h = Math.max(40, Math.round(nextSummary.size.height * scale))
      let nextTop = Math.ceil(activeTop + activeH + gap)
      if (nextTop < activeTop + activeH + gap) {
        nextTop = Math.ceil(activeTop + activeH + gap)
      }
      if (nextTop >= activeTop + activeH + gap - 0.5) {
        const nextCard = upsertAdjacentCard(
          layerEl,
          'next',
          nextSummary,
          { left: activeLeft, top: nextTop, width: activeW, height: h },
          nextThumbForCard,
        )
        const nextPrepared = preparedPagesCache.get(nextSummary.id)
        if (nextPrepared && nextPrepared.page) {
          ensureCardTextLayers(nextCard, nextPrepared.page, nextSummary)
        }
        ensureCardOverlapPreviews(nextCard, 'next', cachedActivePage, nextSummary)
      } else {
        removeAdjacentCard(layerEl, 'next')
      }
    } else {
      removeAdjacentCard(layerEl, 'next')
    }

    const pending = []
    if (prevSummary && (!prevCachedThumb || isThumbEntryStale(prevCachedThumb, prevSummary))) {
      pending.push(
        ensureThumbUrl(prevSummary).then(function (url) {
          if (cachedActivePage && cachedPages.some(function (p) { return p.id === prevSummary.id })) {
            const card = findAdjacentCard(layerEl, 'prev')
            const pid = card && (typeof card.getAttribute === 'function' ? card.getAttribute('data-page-id') : (card.attributes && card.attributes['data-page-id']))
            if (card && pid === String(prevSummary.id)) {
              if (url) {
                ensureCardImage(card, prevSummary, url)
              } else {
                removeCardImages(card)
              }
              const prevPrepared = preparedPagesCache.get(prevSummary.id)
              if (prevPrepared && prevPrepared.page) {
                ensureCardTextLayers(card, prevPrepared.page, prevSummary)
              }
              ensureCardOverlapPreviews(card, 'prev', cachedActivePage, prevSummary)
            }
          }
        }),
      )
    }
    if (nextSummary && (!nextCachedThumb || isThumbEntryStale(nextCachedThumb, nextSummary))) {
      pending.push(
        ensureThumbUrl(nextSummary).then(function (url) {
          if (cachedActivePage && cachedPages.some(function (p) { return p.id === nextSummary.id })) {
            const card = findAdjacentCard(layerEl, 'next')
            const pid = card && (typeof card.getAttribute === 'function' ? card.getAttribute('data-page-id') : (card.attributes && card.attributes['data-page-id']))
            if (card && pid === String(nextSummary.id)) {
              if (url) {
                ensureCardImage(card, nextSummary, url)
              } else {
                removeCardImages(card)
              }
              const nextPrepared = preparedPagesCache.get(nextSummary.id)
              if (nextPrepared && nextPrepared.page) {
                ensureCardTextLayers(card, nextPrepared.page, nextSummary)
              }
              ensureCardOverlapPreviews(card, 'next', cachedActivePage, nextSummary)
            }
          }
        }),
      )
    }
    if (pending.length > 0) {
      await Promise.all(pending)
    }
  }

  let lastContextKey = ''
  let lastSeenProjectRevision = null
  let lastSeenProjectName = null
  async function syncActiveContext(force) {
    const mySeq = ++syncSeq
    try {
      const project = await tauriInvoke('get_project', {})
      if (mySeq !== syncSeq) return
      if (!project || !project.name) {
        cachedActivePage = null
        cachedPages = []
        lastTrackedPageId = null
        lastSeenProjectRevision = null
        lastSeenProjectName = null
        lastContextKey = ''
        thumbnailUrlCache.clear()
        preparedPagesCache.clear()
        highResRetryAfter.clear()
        highResRetryCount.clear()
        clearAllAdjacentTextLayers()
        pageTransition.active = false
        fallbackCamera.initialized = false
        fallbackCamera.pageId = null
        clearAdjacentCards()
        mountRoot()
        return
      }
      if (lastSeenProjectName !== null && project.name !== lastSeenProjectName) {
        thumbnailUrlCache.clear()
        preparedPagesCache.clear()
        highResRetryAfter.clear()
        highResRetryCount.clear()
        lastContextKey = ''
        clearAllAdjacentTextLayers()
      }
      lastSeenProjectName = project.name
      const nextRevision = project.revision || 0
      if (lastSeenProjectRevision !== null && nextRevision !== lastSeenProjectRevision) {
        highResRetryAfter.clear()
        highResRetryCount.clear()
        preparedPagesCache.clear()
        clearAllAdjacentTextLayers()
      }
      lastSeenProjectRevision = nextRevision
      const key = project.name + ':' + project.revision + ':' + (project.active_page || '')
      if (!force && key === lastContextKey) {
        mountRoot()
        const vp = findCanvasViewport()
        if (
          vp &&
          cachedActivePage &&
          Array.isArray(cachedPages) &&
          cachedPages.length >= 2 &&
          (vp !== hookedViewportEl || !adjacentLayerEl || !isDescendantOf(vp, adjacentLayerEl))
        ) {
          renderAdjacentStrip().catch(function () {})
        }
        return
      }
      const pageChanged = lastTrackedPageId !== null && project.active_page !== lastTrackedPageId
      lastTrackedPageId = project.active_page || null
      currentProjectRevision = nextRevision
      if (pageChanged) {
        beginPageTransition(project.active_page)
      }
      lastContextKey = key
      const [page, pages, glossary] = await Promise.all([
        tauriInvoke('get_page', {}).catch(function () { return null }),
        tauriInvoke('get_pages', {}).catch(function () { return [] }),
        tauriInvoke('get_glossary', {}).catch(function () { return null }),
      ])
      if (mySeq !== syncSeq) return
      cachedActivePage = page
      cachedPages = Array.isArray(pages) ? pages : []
      mountRoot()
      renderAdjacentStrip().catch(function () {})

      await fetch(BRIDGE_ORIGIN + '/api/context/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: project.name,
          activePageId: (page && page.id) || project.active_page || null,
          pages: page ? [page] : [],
          pageSummaries: pages,
          glossary: glossary,
        }),
      })
      if (mySeq !== syncSeq) return
      notifyIframeHello(true)
    } catch (_) {}
  }

  window.addEventListener('message', async function (event) {
    if (event.origin !== BRIDGE_ORIGIN) return
    const msg = event.data
    if (msg && typeof msg === 'object' && msg.type === 'koharu-agy:panel-ready') {
      notifyIframeHello(true)
      syncActiveContext(true).catch(function () {})
      return
    }
    if (!msg || typeof msg !== 'object' || msg.type !== 'koharu-agy:rpc') return

    const id = msg.id
    const method = msg.method
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {}

    const reply = function (ok, result, error) {
      if (iframe.contentWindow) {
        iframe.contentWindow.postMessage(
          { type: 'koharu-agy:rpc-response', id: id, ok: ok, result: result, error: error },
          BRIDGE_ORIGIN,
        )
      }
    }

    if (!ALLOWED_COMMANDS.has(method)) {
      reply(false, null, 'Disallowed command: ' + String(method))
      return
    }

    try {
      if (method === 'refresh_ui') {
        highResRetryAfter.clear()
        highResRetryCount.clear()
        await syncActiveContext(true)
        reply(true, null, null)
        return
      }
      const res = await tauriInvoke(method, params)
      if (method === 'select_page') {
        beginPageTransition(params.page)
      }
      if (method === 'process') {
        preparedPagesCache.clear()
        thumbnailUrlCache.clear()
        highResRetryAfter.clear()
        highResRetryCount.clear()
        clearAllAdjacentTextLayers()
        await syncActiveContext(true)
      } else if (method === 'import_folder_as_project' || method === 'create_project') {
        preparedPagesCache.clear()
        thumbnailUrlCache.clear()
        highResRetryAfter.clear()
        highResRetryCount.clear()
        clearAdjacentCards()
        await syncActiveContext(true)
        setTimeout(function () {
          syncActiveContext(true).catch(function () {})
        }, 120)
      } else if (
        method === 'undo' ||
        method === 'delete_layers' ||
        method === 'add_text_box' ||
        method === 'set_source_text' ||
        method === 'set_translation' ||
        method === 'set_visibility' ||
        method === 'set_geometry' ||
        method === 'move_layer' ||
        method === 'set_page_chapter'
      ) {
        preparedPagesCache.clear()
        thumbnailUrlCache.clear()
        highResRetryAfter.clear()
        highResRetryCount.clear()
        clearAllAdjacentTextLayers()
        syncActiveContext(true).catch(function () {})
      } else if (method === 'select_page') {
        syncActiveContext(true).catch(function () {})
      }
      reply(true, res, null)
    } catch (err) {
      reply(false, null, (err && err.message) || String(err))
    }
  })

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', function () {
      scheduleStripRender()
    })
  }

  syncActiveContext(true).catch(function () {})
  setInterval(function () {
    mountRoot()
    syncActiveContext(false).catch(function () {})
  }, 1500)
})()
