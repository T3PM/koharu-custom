import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
const overlayPath = path.join(repoRoot, 'scripts', 'agy-bridge', 'koharu-overlay.js')

function createOverlayTestEnv(options = {}) {
  const listeners = new Map()
  const invoked = []
  const postedToIframe = []
  const fetchCalls = []
  const elements = []

  const iframeWindow = {
    postMessage(data, targetOrigin) {
      postedToIframe.push({ data, targetOrigin })
    },
  }

  function makeElement(tag) {
    const elListeners = new Map()
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      style: {},
      children: [],
      attributes: {},
      _listeners: elListeners,
      parentNode: null,
      parentElement: null,
      get nextSibling() {
        const parent = this.parentNode || this.parentElement
        if (!parent || !Array.isArray(parent.children)) return null
        const idx = parent.children.indexOf(this)
        return idx >= 0 && idx + 1 < parent.children.length ? parent.children[idx + 1] : null
      },
      contentWindow: tag === 'iframe' ? iframeWindow : null,
      setAttribute(k, v) {
        this.attributes[k] = String(v)
      },
      getAttribute(k) {
        return this.attributes[k] ?? null
      },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child)
        }
        child.parentNode = this
        child.parentElement = this
        this.children.push(child)
        return child
      },
      insertBefore(child, refNode) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child)
        }
        child.parentNode = this
        child.parentElement = this
        if (!refNode) {
          this.children.push(child)
          return child
        }
        const idx = this.children.indexOf(refNode)
        if (idx >= 0) {
          this.children.splice(idx, 0, child)
        } else {
          this.children.push(child)
        }
        return child
      },
      removeChild(child) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        if (child.parentNode === this) child.parentNode = null
        if (child.parentElement === this) child.parentElement = null
        return child
      },
      contains(node) {
        let cur = node
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode || cur.parentElement
        }
        return false
      },
      querySelectorAll(sel) {
        const out = []
        function matches(node, s) {
          if (s === 'button') return node.tagName === 'BUTTON'
          if (s.startsWith('#')) return node.id === s.slice(1)
          const attrMatch = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(s)
          if (attrMatch) {
            const val = node.attributes ? node.attributes[attrMatch[1]] : undefined
            if (attrMatch[2] !== undefined) return val === attrMatch[2]
            return val !== undefined
          }
          return false
        }
        function walk(node) {
          for (const c of node.children || []) {
            if (matches(c, sel)) out.push(c)
            walk(c)
          }
        }
        walk(this)
        return out
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null
      },
      addEventListener(type, fn) {
        const list = elListeners.get(type) ?? []
        list.push(fn)
        elListeners.set(type, list)
      },
      async dispatchEvent(type, ev = {}) {
        const list = elListeners.get(type) ?? []
        for (const fn of list) {
          await fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev })
        }
      },
      remove() {
        const p = this.parentNode || this.parentElement
        if (p && typeof p.removeChild === 'function') p.removeChild(this)
      },
    }
    elements.push(el)
    return el
  }

  const document = {
    head: makeElement('head'),
    body: makeElement('body'),
    createElement: makeElement,
    getElementById(id) {
      return elements.find((e) => e.id === id) ?? null
    },
    querySelectorAll() {
      return []
    },
  }

  const windowObj = {
    document,
    __TAURI_INTERNALS__: {
      async invoke(cmd, args) {
        invoked.push({ cmd, args })
        if (cmd === 'get_project') return { name: 'TestSeries', revision: 3, active_page: 'p1' }
        if (cmd === 'get_pages') return [{ id: 'p1', label: '001', size: { width: 800, height: 1200 }, chapter: 'Ch1' }]
        if (cmd === 'get_page') return { id: 'p1', label: '001', size: { width: 800, height: 1200 }, layers: [] }
        if (cmd === 'get_glossary') return { revision: 1, entries: [] }
        return null
      },
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener() {},
    setInterval() {
      return 1
    },
    clearInterval() {},
    setTimeout(fn) {
      return 1
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init })
      return { ok: true, async json() { return { ok: true } } }
    },
  }

  return {
    windowObj,
    document,
    listeners,
    invoked,
    postedToIframe,
    fetchCalls,
    iframeWindow,
    async dispatchMessage(origin, data, source = iframeWindow) {
      const fns = listeners.get('message') ?? []
      for (const fn of fns) {
        await fn({ origin, data, source })
      }
    },
  }
}

test('koharu-overlay.js rejects untrusted origins and relays allowlisted Tauri commands', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  // Must never hijack localized Run button DOM clicks
  assert.equal(/aria-label.*Run|querySelector.*Run/i.test(source), false)

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: env.windowObj.setTimeout,
    console,
  })
  await new Promise((r) => setTimeout(r, 15))
  env.invoked.length = 0
  env.postedToIframe.length = 0

  // Untrusted origin must be ignored
  await env.dispatchMessage('https://evil.example', {
    type: 'koharu-agy:rpc',
    id: 'req-evil',
    method: 'get_project',
    params: {},
  })
  assert.equal(env.invoked.length, 0)
  assert.equal(env.postedToIframe.length, 0)

  // Disallowed command must be rejected even from trusted origin
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-bad-cmd',
    method: 'delete_project',
    params: { path: '/tmp/foo' },
  })
  assert.equal(env.invoked.length, 0)
  assert.equal(env.postedToIframe.length, 1)
  assert.equal(env.postedToIframe[0].data.ok, false)

  // Allowlisted command succeeds
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-ok',
    method: 'process',
    params: { scope: { scope: 'project' }, operation: { operation: 'only', stage: 'translation' } },
  })
  assert.equal(env.invoked.some((c) => c.cmd === 'process'), true)
  const okReply = env.postedToIframe.find((m) => m.data.id === 'req-ok')
  assert.equal(okReply.data.ok, true)
  assert.equal(okReply.targetOrigin, 'http://127.0.0.1:17420')
})

test('koharu-overlay.js handles all required allowlisted commands cleanly', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  for (const cmd of [
    'get_project',
    'get_page',
    'get_fonts',
    'get_glossary',
    'set_bubble_speaker',
    'set_typography',
    'add_glossary_entry',
    'delete_layers',
    'process',
    'undo',
    'save_preferences',
    'import_folder_as_project',
    'set_page_chapter',
    'create_project',
  ]) {
    assert.ok(source.includes(`'${cmd}'`) || source.includes(`"${cmd}"`), `Missing allowlisted command ${cmd}`)
  }
})

test('koharu-overlay.js renders adjacent prev/next page strip inside canvas viewport and switches on click', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const canvasListeners = new Map()
  const viewportEl = {
    clientWidth: 1000,
    clientHeight: 800,
    children: [],
    appendChild(c) {
      c.parentElement = this
      this.children.push(c)
      return c
    },
    addEventListener(type, fn) {
      const list = canvasListeners.get(type) ?? []
      list.push(fn)
      canvasListeners.set(type, list)
    },
    querySelectorAll() {
      return []
    },
  }
  const footerEl = { textContent: '24%' }
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return { parentElement: viewportEl }
    if (sel === 'main footer') return footerEl
    return null
  }
  env.document.getElementById = () => null
  env.document.documentElement = { classList: { contains: () => true } }

  const pagesList = [
    { id: 'p1', label: '1.webp', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p2', label: '2.webp', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p3', label: '3.webp', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
  ]
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'Manga', revision: 5, active_page: 'p2' }
    if (cmd === 'get_pages') return pagesList
    if (cmd === 'get_page') return { id: 'p2', label: '2.webp', size: { width: 1000, height: 1500 }, layers: [] }
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    if (cmd === 'get_thumbnail') return [0x89, 0x50, 0x4e, 0x47]
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: env.windowObj.setTimeout,
    URL: { createObjectURL: () => 'blob:mock-thumb' },
    Blob,
    console,
  })

  // Let initial syncActiveContext + renderAdjacentStrip microtasks settle
  await new Promise((r) => setTimeout(r, 30))

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent strip layer mounted')
  const prevCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-prev')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(prevCard && nextCard, 'both prev and next page cards rendered')
  assert.ok(parseInt(prevCard.style.top, 10) < parseInt(nextCard.style.top, 10))
})

test('koharu-overlay.js encodes ArrayBuffer thumbnails as data URLs and retries after initial failure', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const canvasListeners = new Map()
  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.addEventListener = (type, fn) => {
    const list = canvasListeners.get(type) ?? []
    list.push(fn)
    canvasListeners.set(type, list)
  }

  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return { parentElement: viewportEl }
    if (sel === 'main footer') return { textContent: '50%' }
    return null
  }

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
  let p1Attempts = 0
  const pagesList = [
    { id: 'p1', label: '1.png', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p2', label: '2.png', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p3', label: '3.jpg', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
  ]
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'Manga', revision: 7, active_page: 'p2' }
    if (cmd === 'get_pages') return pagesList
    if (cmd === 'get_page') return { id: 'p2', label: '2.png', size: { width: 1000, height: 1500 }, layers: [] }
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    if (cmd === 'get_thumbnail') {
      if (args.page === 'p1') {
        p1Attempts += 1
        // First call transiently returns null; retry must succeed and not stay cached as null
        if (p1Attempts === 1) return null
        return pngBytes.buffer.slice(0)
      }
      if (args.page === 'p3') {
        return { data: Array.from(jpegBytes) }
      }
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 30))

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent layer created')
  const prevCardInitial = layer.children.find((c) => c.id === 'koharu-exe-adjacent-prev')
  const nextCardInitial = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.equal(prevCardInitial.children.some((c) => c.tagName === 'IMG'), false, 'no img when initial p1 fetch failed')
  const nextImg = nextCardInitial.children.find((c) => c.tagName === 'IMG')
  assert.ok(nextImg, 'next card img rendered from { data }')
  assert.equal(nextImg.src, 'data:image/jpeg;base64,' + Buffer.from(jpegBytes).toString('base64'))

  // Trigger retry via refresh_ui RPC (simulating transient recovery)
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-refresh',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 30))

  assert.equal(p1Attempts, 2, 'p1 thumbnail retried instead of caching null')
  const prevCardAfter = layer.children.find((c) => c.id === 'koharu-exe-adjacent-prev')
  const prevImg = prevCardAfter.children.find((c) => c.tagName === 'IMG')
  assert.ok(prevImg, 'prev card img rendered on retry from ArrayBuffer')
  assert.equal(prevImg.src, 'data:image/png;base64,' + Buffer.from(pngBytes).toString('base64'))
  assert.equal(prevImg.src.startsWith('blob:'), false)
})

test('koharu-overlay.js tracks live [data-element] zoom/pan via MutationObserver and keeps fallback camera on empty pages', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const canvasListeners = new Map()
  const observers = []

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb
      this.targets = []
      observers.push(this)
    }
    observe(target, opts) {
      this.targets.push({ target, opts })
    }
    disconnect() {}
    trigger(records) {
      this.cb(records)
    }
  }

  const artEl = env.document.createElement('div')
  artEl.setAttribute('data-element', 'art-1')
  artEl.style = { left: '120px', top: '80px', width: '500px', height: '750px' }

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 900
  viewportEl.appendChild(artEl)
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 900 })
  viewportEl.querySelector = (sel) => {
    if (sel === '[data-element="art-1"]') return artEl
    return null
  }
  viewportEl.addEventListener = (type, fn) => {
    const list = canvasListeners.get(type) ?? []
    list.push(fn)
    canvasListeners.set(type, list)
  }

  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return { parentElement: viewportEl }
    if (sel === 'main footer') return { textContent: '50%' }
    return null
  }

  let activePageObj = {
    id: 'p2',
    label: '2.png',
    size: { width: 1000, height: 1500 },
    layers: [
      {
        id: 'art-1',
        type: 'artwork',
        visible: true,
        geometry: { points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1500 }, { x: 0, y: 1500 }] },
      },
    ],
  }
  const pagesList = [
    { id: 'p1', label: '1.png', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p2', label: '2.png', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
    { id: 'p3', label: '3.png', size: { width: 1000, height: 1500 }, chapter: 'Ch1' },
  ]
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd) => {
    if (cmd === 'get_project') return { name: 'Manga', revision: 10, active_page: 'p2' }
    if (cmd === 'get_pages') return pagesList
    if (cmd === 'get_page') return activePageObj
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    if (cmd === 'get_thumbnail') return new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    return null
  }

  const rafQueue = []
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length },
    MutationObserver: MockMutationObserver,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 30))

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  const prevCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-prev')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.equal(prevCard.style.left, '120px')
  assert.equal(prevCard.style.width, '500px')
  assert.equal(prevCard.style.height, '750px')
  assert.equal(prevCard.style.top, '-686px') // 80 - 750 - 16
  assert.equal(nextCard.style.top, '846px') // 80 + 750 + 16

  // Simulate zoom to 0.8 and pan to (40, -100) via live [data-element] DOM update
  artEl.style.left = '40px'
  artEl.style.top = '-100px'
  artEl.style.width = '800px'
  artEl.style.height = '1200px'

  const vpObs = observers.find((o) => o.targets.some((t) => t.target === viewportEl))
  assert.ok(vpObs, 'MutationObserver attached to viewportEl')
  vpObs.trigger([{ type: 'attributes', target: artEl }])
  while (rafQueue.length) rafQueue.shift()()
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(prevCard.style.left, '40px')
  assert.equal(prevCard.style.width, '800px')
  assert.equal(prevCard.style.height, '1200px')
  assert.equal(prevCard.style.top, '-1316px') // -100 - 1200 - 16
  assert.equal(nextCard.style.top, '1116px') // -100 + 1200 + 16

  // Verify self-mutations inside adjacentLayerEl do NOT re-schedule rAF
  vpObs.trigger([{ type: 'attributes', target: prevCard }])
  assert.equal(rafQueue.length, 0, 'adjacentLayerEl mutations ignored to prevent loops')

  // Verify zero-[data-element] fallback: cursor-centered zoom + left-drag pan (never snaps back to centered)
  activePageObj = { id: 'p2', label: '2.png', size: { width: 1000, height: 1500 }, layers: [] }
  artEl.style.width = '0px'
  viewportEl.querySelector = () => null
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-empty',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 20))

  const beforePanLeft = parseInt(prevCard.style.left, 10)
  for (const fn of canvasListeners.get('pointerdown') ?? []) fn({ button: 0, clientX: 200, clientY: 200, target: viewportEl })
  for (const fn of canvasListeners.get('pointermove') ?? []) fn({ button: 0, clientX: 265, clientY: 230 })
  for (const fn of canvasListeners.get('pointerup') ?? []) fn({ button: 0, clientX: 265, clientY: 230 })
  while (rafQueue.length) rafQueue.shift()()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(parseInt(prevCard.style.left, 10), beforePanLeft + 65, 'left-drag pan shifts fallback camera')

  // Cursor-centered ctrl+wheel zoom keeps cursor anchor fixed
  const leftBeforeZoom = parseInt(prevCard.style.left, 10)
  for (const fn of canvasListeners.get('wheel') ?? []) fn({ ctrlKey: true, deltaY: -200, clientX: 500, clientY: 400 })
  while (rafQueue.length) rafQueue.shift()()
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(parseInt(prevCard.style.width, 10) > 800, 'ctrl+wheel zooms in fallback mode')
  assert.notEqual(parseInt(prevCard.style.left, 10), leftBeforeZoom, 'cursor-centered zoom adjusts offset instead of centering')
})

test('koharu-overlay.js mounts #koharu-agy-header-btn beside Run in main header and self-heals root/drawer placement', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const observers = []

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb
      this.targets = []
      observers.push(this)
    }
    observe(target, opts) {
      this.targets.push({ target, opts })
    }
    disconnect() {}
    trigger(records) {
      this.cb(records)
    }
  }

  let hasHeader = true
  const mainHeader = env.document.createElement('header')
  const modeGroup = env.document.createElement('div')
  const canvasBtn = env.document.createElement('button')
  canvasBtn.textContent = 'Canvas'
  modeGroup.appendChild(canvasBtn)
  const runContainer = env.document.createElement('div')
  const selectorBtn = env.document.createElement('button')
  selectorBtn.textContent = 'Gemini'
  const runBtn = env.document.createElement('button')
  runBtn.textContent = 'Run'
  runContainer.appendChild(selectorBtn)
  runContainer.appendChild(runBtn)
  mainHeader.appendChild(modeGroup)
  mainHeader.appendChild(runContainer)

  env.document.querySelector = (sel) => {
    if (sel === 'main header') return hasHeader ? mainHeader : null
    return null
  }
  env.document.documentElement = { classList: { contains: () => true } }

  const rafQueue = []
  let intervalFn = null
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: (fn) => { intervalFn = fn; return 1 },
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length },
    MutationObserver: MockMutationObserver,
    console,
  })

  await new Promise((r) => setTimeout(r, 20))

  const root = env.document.getElementById('koharu-agy-overlay-root')
  const drawer = env.document.getElementById('koharu-agy-drawer')
  const cornerToggle = env.document.getElementById('koharu-agy-toggle')
  const headerBtn = env.document.getElementById('koharu-agy-header-btn')

  assert.ok(root && root.parentNode === env.document.body, 'root mounted on document.body')
  assert.ok(headerBtn, 'header button created')
  assert.equal(headerBtn.parentNode, runContainer, 'header button mounted inside Run parent container')
  assert.equal(runContainer.children.indexOf(headerBtn), runContainer.children.indexOf(runBtn) + 1, 'header button positioned right beside Run')
  assert.equal(cornerToggle.style.display, 'none', 'corner toggle hidden when main header button is visible')
  assert.equal(drawer.style.top, '58px')
  assert.equal(drawer.style.right, '18px')

  // Clicking header button opens drawer and triggers host-hello + active sync
  env.postedToIframe.length = 0
  await headerBtn.dispatchEvent('click')
  assert.equal(drawer.style.display, 'block')
  assert.ok(env.postedToIframe.some((m) => m.data.type === 'koharu-agy:host-hello'))

  // Simulate React hydration removing root and headerBtn, then self-heal via interval/observer
  env.document.body.removeChild(root)
  runContainer.removeChild(headerBtn)
  assert.equal(root.parentNode, null)
  assert.equal(headerBtn.parentNode, null)
  if (intervalFn) intervalFn()
  assert.equal(root.parentNode, env.document.body, 'mountRoot self-healed overlay root')
  assert.equal(headerBtn.parentNode, runContainer, 'mountRoot self-healed header button without duplicates')
  assert.equal(runContainer.children.filter((c) => c.id === 'koharu-agy-header-btn').length, 1)

  // Welcome/Start screen (no main header): corner toggle becomes visible and drawer anchors bottom-right
  hasHeader = false
  if (intervalFn) intervalFn()
  assert.equal(headerBtn.parentNode, null)
  assert.equal(cornerToggle.style.display, 'inline-flex')
  assert.equal(drawer.style.bottom, '42px')
  assert.equal(drawer.style.right, '18px')

  // panel-ready handshake triggers host-hello and sync
  env.postedToIframe.length = 0
  env.invoked.length = 0
  await env.dispatchMessage('http://127.0.0.1:17420', { type: 'koharu-agy:panel-ready' })
  assert.ok(env.postedToIframe.some((m) => m.data.type === 'koharu-agy:host-hello'))
  assert.ok(env.invoked.some((c) => c.cmd === 'get_project'))
})

test('koharu-overlay.js moves #koharu-agy-header-btn to visible Proofread header when Canvas header is hidden', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const observers = []

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb
      this.targets = []
      observers.push(this)
    }
    observe(target, opts) {
      this.targets.push({ target, opts })
    }
    disconnect() {}
    trigger(records) {
      this.cb(records)
    }
  }

  // Hidden CanvasWorkspace wrapper (<div aria-hidden="true" class="hidden"><main><header>...</header></main></div>)
  const canvasWrapper = env.document.createElement('div')
  canvasWrapper.setAttribute('aria-hidden', 'true')
  canvasWrapper.className = 'hidden'
  const canvasMain = env.document.createElement('main')
  const canvasHeader = env.document.createElement('header')
  const canvasRunContainer = env.document.createElement('div')
  const canvasRunBtn = env.document.createElement('button')
  canvasRunBtn.textContent = 'Run'
  canvasRunContainer.appendChild(canvasRunBtn)
  canvasHeader.appendChild(canvasRunContainer)
  canvasMain.appendChild(canvasHeader)
  canvasWrapper.appendChild(canvasMain)

  // Visible ProofreadTable (<main><header>...</header></main>)
  const proofreadMain = env.document.createElement('main')
  const proofreadHeader = env.document.createElement('header')
  const proofreadRunContainer = env.document.createElement('div')
  const proofreadRunBtn = env.document.createElement('button')
  proofreadRunBtn.textContent = 'Run'
  proofreadRunContainer.appendChild(proofreadRunBtn)
  proofreadHeader.appendChild(proofreadRunContainer)
  proofreadMain.appendChild(proofreadHeader)

  env.document.body.appendChild(canvasWrapper)
  env.document.body.appendChild(proofreadMain)

  env.document.querySelector = (sel) => {
    if (sel === 'main header') return canvasHeader
    return null
  }
  env.document.querySelectorAll = (sel) => {
    if (sel === 'main header') return [canvasHeader, proofreadHeader]
    if (sel === '#koharu-agy-header-btn') {
      const btn = env.document.getElementById('koharu-agy-header-btn')
      return btn && (btn.parentNode || btn.parentElement) ? [btn] : []
    }
    return []
  }

  const rafQueue = []
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length },
    MutationObserver: MockMutationObserver,
    console,
  })

  await new Promise((r) => setTimeout(r, 20))

  const headerBtn = env.document.getElementById('koharu-agy-header-btn')
  const cornerToggle = env.document.getElementById('koharu-agy-toggle')
  assert.ok(headerBtn, 'header button exists')
  assert.equal(headerBtn.parentNode, proofreadRunContainer, 'header button mounted in visible Proofread header instead of hidden Canvas header')
  assert.equal(cornerToggle.style.display, 'none', 'corner toggle stays hidden while visible Proofread header button is mounted')

  // Switch back to Canvas mode (canvasWrapper becomes visible, proofreadMain becomes hidden)
  canvasWrapper.setAttribute('aria-hidden', 'false')
  canvasWrapper.className = ''
  proofreadMain.style.display = 'none'
  const rootObs = observers.find((o) => o.targets.some((t) => t.target === env.document.body))
  assert.ok(rootObs, 'root MutationObserver attached')
  rootObs.trigger([{ type: 'attributes', target: canvasWrapper }])
  while (rafQueue.length) rafQueue.shift()()
  await new Promise((r) => setTimeout(r, 10))

  assert.equal(headerBtn.parentNode, canvasRunContainer, 'header button moves to visible Canvas header on mode switch')
  assert.equal(proofreadRunContainer.children.filter((c) => c.id === 'koharu-agy-header-btn').length, 0)
})

function encodeVarint(n) {
  const out = []
  let v = n >>> 0
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return Uint8Array.from(out)
}

function buildEncodedRasterPacket(mime, payloadBytes) {
  const magic = Buffer.from('KHRRSRC\0', 'ascii')
  const ver = Buffer.from([0x03])
  const tag = Buffer.from([0x01])
  const mimeBuf = Buffer.from(mime, 'ascii')
  return Uint8Array.from(
    Buffer.concat([
      magic,
      ver,
      tag,
      Buffer.from(encodeVarint(mimeBuf.length)),
      mimeBuf,
      Buffer.from(encodeVarint(payloadBytes.length)),
      Buffer.from(payloadBytes),
    ]),
  )
}

function buildManifestPacket(resourceIds) {
  const parts = [Buffer.from('KHRMANF\0', 'ascii'), Buffer.from([0x04])]
  for (const id of resourceIds) {
    parts.push(Buffer.from([0x40]), Buffer.from(id, 'ascii'))
  }
  return Uint8Array.from(Buffer.concat(parts))
}

test('koharu-overlay.js renders sharp 0px corners, decodes high-res KHRRSRC packets with thumbnail fallback, and switches via PageRail DOM click', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const canvasListeners = new Map()
  let viewportPointerDownCount = 0

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  viewportEl.addEventListener = (type, fn) => {
    const list = canvasListeners.get(type) ?? []
    list.push(fn)
    canvasListeners.set(type, list)
  }
  viewportEl.addEventListener('pointerdown', () => {
    viewportPointerDownCount += 1
  })

  // Mock #pages aside PageRail articles
  const pagesContainer = env.document.createElement('div')
  pagesContainer.id = 'pages'
  const aside = env.document.createElement('aside')
  let railClickedLabels = []
  let activeId = 'p2'
  let activeLabel = '2.webp'
  function makeRailArticle(id, label, active) {
    const art = env.document.createElement('article')
    art.setAttribute('draggable', 'true')
    art.setAttribute('data-active', active ? 'true' : 'false')
    const sp = env.document.createElement('span')
    sp.textContent = label
    art.appendChild(sp)
    art.click = () => {
      railClickedLabels.push(label)
      activeId = id
      activeLabel = label
      for (const child of aside.children) {
        child.setAttribute('data-active', child === art ? 'true' : 'false')
      }
    }
    return art
  }
  const rail1 = makeRailArticle('p1', '1.webp', false)
  const rail2 = makeRailArticle('p2', '2.webp', true)
  const rail3 = makeRailArticle('p3', '3.webp', false)
  aside.appendChild(rail1)
  aside.appendChild(rail2)
  aside.appendChild(rail3)
  pagesContainer.appendChild(aside)
  env.document.body.appendChild(pagesContainer)

  // StartView header with Settings gear MUST NOT get #koharu-agy-header-btn
  const startSection = env.document.createElement('section')
  startSection.setAttribute('aria-labelledby', 'start-title')
  const startHeader = env.document.createElement('header')
  const settingsBtn = env.document.createElement('button')
  settingsBtn.textContent = 'Settings'
  startHeader.appendChild(settingsBtn)
  startSection.appendChild(startHeader)
  env.document.body.appendChild(startSection)

  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return { parentElement: viewportEl }
    if (sel === 'main footer') return { textContent: '50%' }
    if (sel === '#pages aside article[draggable][data-active="true"]') {
      return aside.children.find((c) => c.getAttribute('data-active') === 'true') ?? null
    }
    return null
  }
  env.document.querySelectorAll = (sel) => {
    if (sel === 'main canvas') return [{ parentElement: viewportEl }]
    if (sel === 'main header') return [startHeader]
    if (sel === '#pages aside article[draggable]') return [rail1, rail2, rail3]
    return []
  }

  const resIdPrev = 'a'.repeat(64)
  const highResPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
  const thumbJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
  const pagesList = [
    { id: 'p1', label: '1.webp', size: { width: 1000, height: 1500 }, source_asset: 'asset-1', chapter: 'Ch1' },
    { id: 'p2', label: '2.webp', size: { width: 1000, height: 1500 }, source_asset: 'asset-2', chapter: 'Ch1' },
    { id: 'p3', label: '3.webp', size: { width: 1000, height: 1500 }, source_asset: 'asset-3', chapter: 'Ch1' },
  ]
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'Manga', revision: 12, active_page: activeId }
    if (cmd === 'get_pages') return pagesList
    if (cmd === 'get_page') return { id: activeId, label: activeLabel, size: { width: 1000, height: 1500 }, layers: [] }
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    if (cmd === 'prepare_canvas_page') {
      if (args.page === 'p1') {
        return {
          revision: 12,
          page: {
            id: 'p1',
            label: '1.webp',
            size: { width: 1000, height: 1500 },
            layers: [{ id: 'art-p1', type: 'artwork', visibility: { visible: true, opacity: 1 }, image: resIdPrev }],
          },
        }
      }
      return null // p3 falls back to get_thumbnail
    }
    if (cmd === 'get_canvas_page_manifest' && args.page === 'p1') {
      return buildManifestPacket([resIdPrev])
    }
    if (cmd === 'get_canvas_page_resource' && args.page === 'p1' && args.resource === resIdPrev) {
      return buildEncodedRasterPacket('image/png', highResPng)
    }
    if (cmd === 'get_thumbnail' && args.page === 'p3') {
      return thumbJpeg
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 40))

  // StartView header did NOT receive #koharu-agy-header-btn
  assert.equal(startHeader.children.some((c) => c.id === 'koharu-agy-header-btn'), false)

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent layer mounted')
  const prevCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-prev')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(prevCard && nextCard, 'both cards rendered')

  // 1. Sharp 0px corners
  assert.equal(prevCard.style.borderRadius, '0px')
  assert.equal(nextCard.style.borderRadius, '0px')

  // 2. High-res KHRRSRC decoded for p1; p3 fell back cleanly to get_thumbnail
  const prevImg = prevCard.children.find((c) => c.tagName === 'IMG')
  const nextImg = nextCard.children.find((c) => c.tagName === 'IMG')
  assert.ok(prevImg && nextImg)
  assert.equal(prevImg.src, 'data:image/png;base64,' + Buffer.from(highResPng).toString('base64'))
  assert.equal(nextImg.src, 'data:image/jpeg;base64,' + Buffer.from(thumbJpeg).toString('base64'))

  // 3. Hard non-overlap invariant & clamping on pan
  const activeBottom = 25 + 750 // (800 - 1500*0.5)/2 = 25, height = 750
  assert.ok(parseInt(prevCard.style.top, 10) + parseInt(prevCard.style.height, 10) <= 25 - 16)
  assert.ok(parseInt(nextCard.style.top, 10) >= activeBottom + 16)

  // 4. Clicking prev card stops pointer propagation and clicks PageRail article (clearing stale cards)
  let stopped = 0
  const evBase = { stopPropagation() { stopped += 1 } }
  await prevCard.dispatchEvent('pointerdown', evBase)
  await prevCard.dispatchEvent('mousedown', evBase)
  await prevCard.dispatchEvent('pointerup', evBase)
  await prevCard.dispatchEvent('click', evBase)
  assert.equal(stopped, 4, 'stopPropagation called on pointerdown, mousedown, pointerup, click')
  assert.equal(viewportPointerDownCount, 0, 'viewport pointerdown was not triggered')
  assert.deepEqual(railClickedLabels, ['1.webp'], 'clicked matching PageRail article')
  assert.equal(layer.children.length, 0, 'stale adjacent cards cleared immediately during page switch')
})

test('koharu-overlay.js decodes LE32/content-id KHRMANF/KHRRSRC packets, renders adjacent text & overlap ghosts, and drags canvas text to PageRail switch', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  const windowCaptureListeners = new Map()
  env.windowObj.addEventListener = (type, fn, capture) => {
    const key = capture ? `${type}:capture` : type
    const list = windowCaptureListeners.get(key) ?? []
    list.push(fn)
    windowCaptureListeners.set(key, list)
    const allList = env.listeners.get(type) ?? []
    allList.push(fn)
    env.listeners.set(type, allList)
  }
  env.windowObj.removeEventListener = (type, fn, capture) => {
    const key = capture ? `${type}:capture` : type
    const list = windowCaptureListeners.get(key) ?? []
    const idx = list.indexOf(fn)
    if (idx >= 0) list.splice(idx, 1)
  }
  async function dispatchWindowPointer(type, ev) {
    const capList = windowCaptureListeners.get(`${type}:capture`) ?? []
    for (const fn of [...capList]) {
      await fn({ target: canvasEl, stopPropagation() {}, preventDefault() {}, ...ev })
    }
  }

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)

  // Mock #pages aside PageRail articles
  const pagesContainer = env.document.createElement('div')
  pagesContainer.id = 'pages'
  const aside = env.document.createElement('aside')
  const railClickedLabels = []
  let activeId = 'p1'
  function makeRailArticle(id, label, active) {
    const art = env.document.createElement('article')
    art.setAttribute('draggable', 'true')
    art.setAttribute('data-active', active ? 'true' : 'false')
    const sp = env.document.createElement('span')
    sp.textContent = label
    art.appendChild(sp)
    art.click = () => {
      railClickedLabels.push(label)
      activeId = id
      for (const child of aside.children) {
        child.setAttribute('data-active', child === art ? 'true' : 'false')
      }
    }
    return art
  }
  const rail1 = makeRailArticle('p1', '1.webp', true)
  const rail2 = makeRailArticle('p2', '2.webp', false)
  aside.appendChild(rail1)
  aside.appendChild(rail2)
  pagesContainer.appendChild(aside)
  env.document.body.appendChild(pagesContainer)

  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    if (sel === '#pages aside article[draggable][data-active="true"]') {
      return aside.children.find((c) => c.getAttribute('data-active') === 'true') ?? null
    }
    return null
  }
  env.document.querySelectorAll = (sel) => {
    if (sel === 'main canvas') return [canvasEl]
    if (sel === 'main header') return []
    if (sel === '#pages aside article[draggable]') return [rail1, rail2]
    return []
  }

  const resIdNext = 'c'.repeat(64)
  const contentId = 'd'.repeat(64)
  // LE32 length prefix (0x40 0x00 0x00 0x00) in KHRMANF\0
  const manifestLe32 = Uint8Array.from([
    ...Buffer.from('KHRMANF\0', 'ascii'),
    0x04, 0x00, 0x00, 0x00,
    0x40, 0x00, 0x00, 0x00,
    ...Buffer.from(resIdNext, 'ascii'),
  ])
  // KHRRSRC\0 with 64-byte content_id before RIFF...WEBP
  const webpPayload = Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ])
  const resourceWithContentId = Uint8Array.from([
    ...Buffer.from('KHRRSRC\0', 'ascii'),
    0x03, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x00, 0x00,
    0x40, 0x00, 0x00, 0x00,
    ...Buffer.from(contentId, 'ascii'),
    0x0a, 0x00, 0x00, 0x00,
    ...Buffer.from('image/webp', 'ascii'),
    webpPayload.length, 0x00, 0x00, 0x00,
    ...webpPayload,
  ])

  const pagesList = [
    { id: 'p1', label: '1.webp', size: { width: 1000, height: 1000 }, source_asset: 'a1', chapter: 'Ch1' },
    { id: 'p2', label: '2.webp', size: { width: 1000, height: 1000 }, source_asset: 'a2', chapter: 'Ch1' },
  ]
  const activeTextLayer = {
    id: 'txt-p1',
    type: 'text',
    visibility: { visible: true, opacity: 1 },
    geometry: {
      points: [
        { x: 200, y: 920 },
        { x: 500, y: 920 },
        { x: 500, y: 1040 }, // Extends past y = 1000 active page bottom!
        { x: 200, y: 1040 },
      ],
    },
    angle_degrees: 0,
    content: {
      source: { text: 'Src P1', language: 'ja' },
      translation: { text: 'Crossing Seam!', language: 'en' },
    },
    typography: { size: 24, alignment: 'Center' },
    speaker: 'Hero',
    balloon_shape: 'normal_speech',
  }
  const nextPageTextLayer = {
    id: 'txt-p2',
    type: 'text',
    visibility: { visible: true, opacity: 1 },
    geometry: {
      points: [
        { x: 100, y: 200 },
        { x: 400, y: 200 },
        { x: 400, y: 300 },
        { x: 100, y: 300 },
      ],
    },
    angle_degrees: 0,
    content: {
      source: { text: 'Next Page Source', language: 'ja' },
      translation: { text: 'Next Page Bubble', language: 'en' },
    },
  }

  let deletedOnPage = null
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'Manga', revision: 12, active_page: activeId }
    if (cmd === 'get_pages') return pagesList
    if (cmd === 'get_page') {
      return activeId === 'p1'
        ? { id: 'p1', label: '1.webp', size: { width: 1000, height: 1000 }, layers: [activeTextLayer] }
        : { id: 'p2', label: '2.webp', size: { width: 1000, height: 1000 }, layers: [nextPageTextLayer] }
    }
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    if (cmd === 'prepare_canvas_page' && args.page === 'p2') {
      return {
        revision: 12,
        page: {
          id: 'p2',
          label: '2.webp',
          size: { width: 1000, height: 1000 },
          layers: [
            { id: 'art-p2', type: 'artwork', visibility: { visible: true, opacity: 1 }, image: resIdNext },
            nextPageTextLayer,
          ],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest' && args.page === 'p2') return manifestLe32
    if (cmd === 'get_canvas_page_resource' && args.page === 'p2' && args.resource === resIdNext) return resourceWithContentId
    if (cmd === 'add_text_box') return { revision: 13, layer: 'new-txt-p2' }
    if (cmd === 'delete_layers') {
      deletedOnPage = activeId
      return null
    }
    if (cmd === 'select_page') {
      activeId = args.page
      return null
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 50))

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent layer mounted')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard, 'next card rendered')

  // Task 1: LE32 + content_id KHRRSRC decoded as highres
  const nextImg = nextCard.children.find((c) => c.tagName === 'IMG')
  assert.ok(nextImg, 'next card image rendered')
  assert.equal(nextImg.getAttribute('data-preview-source'), 'highres')
  assert.equal(nextImg.src, 'data:image/webp;base64,' + Buffer.from(webpPayload).toString('base64'))

  // Task 2: Adjacent text layer rendered & boundary-crossing overlap preview rendered
  const adjTextEls = nextCard.querySelectorAll('[data-adjacent-text-layer]')
  assert.equal(adjTextEls.length, 1, 'adjacent text layer rendered on next card')
  assert.equal(adjTextEls[0].textContent, 'Next Page Bubble')

  const overlapEls = nextCard.querySelectorAll('[data-overlap-preview]')
  assert.equal(overlapEls.length, 1, 'cross-page overlap preview ghost rendered on next card')
  assert.equal(overlapEls[0].textContent, 'Crossing Seam!')

  // Task 3: Canvas pointerdown (no [data-element]) inside text layer bounds + drag onto nextCard + pointerup
  // Zoom = 0.4, viewport = 1000x800 -> active page centered at left=(1000-400)/2=300, top=(800-400)/2=200
  // activeTextLayer x=[200..500], y=[920..1040] -> client x=[380..500], y=[568..616]
  nextCard.getBoundingClientRect = () => ({
    left: parseFloat(nextCard.style.left),
    top: parseFloat(nextCard.style.top),
    right: parseFloat(nextCard.style.left) + parseFloat(nextCard.style.width),
    bottom: parseFloat(nextCard.style.top) + parseFloat(nextCard.style.height),
    width: parseFloat(nextCard.style.width),
    height: parseFloat(nextCard.style.height),
  })
  const dropClientX = parseFloat(nextCard.style.left) + 50
  const dropClientY = parseFloat(nextCard.style.top) + 40

  await dispatchWindowPointer('pointerdown', { button: 0, clientX: 420, clientY: 580, target: canvasEl })
  await dispatchWindowPointer('pointermove', { clientX: dropClientX, clientY: dropClientY, target: canvasEl })
  await dispatchWindowPointer('pointerup', { button: 0, clientX: dropClientX, clientY: dropClientY, target: canvasEl })
  await new Promise((r) => setTimeout(r, 60))

  assert.equal(env.invoked.some((c) => c.cmd === 'add_text_box'), true, 'add_text_box called on target page')
  assert.equal(env.invoked.some((c) => c.cmd === 'delete_layers' && c.args.layers[0] === 'txt-p1'), true, 'delete_layers removed source box')
  assert.equal(deletedOnPage, 'p1', 'delete_layers ran on source page p1')
  assert.deepEqual(railClickedLabels, ['2.webp'], 'clicked matching PageRail article on drop')
})

test('koharu-overlay.js works with HTMLCollection-like card.children and skips handles, right-clicks, and non-select tools', async () => {
  const baseEnv = createOverlayTestEnv()
  const toolbarSelectBtn = {
    tagName: 'BUTTON',
    attributes: { 'data-active': 'true' },
    getAttribute(k) { return this.attributes[k] ?? null },
  }
  const toolbarBrushBtn = {
    tagName: 'BUTTON',
    attributes: { 'data-active': 'false' },
    getAttribute(k) { return this.attributes[k] ?? null },
  }
  const resizeHandleEl = {
    tagName: 'DIV',
    attributes: { 'data-canvas-control': 'true', 'data-resize-handle': 'se' },
    closest(sel) {
      return /data-canvas-control|data-resize-handle/.test(sel) ? this : null
    },
  }
  const canvasEl = {
    tagName: 'CANVAS',
    closest() { return null },
  }
  const toHtmlCollection = (arr) => new Proxy({
    item(i) { return arr[i] ?? null },
    [Symbol.iterator]() { return arr[Symbol.iterator]() },
  }, {
    get(target, prop) {
      if (prop === 'length') return arr.length
      if (typeof prop === 'string' && /^\d+$/.test(prop)) return arr[Number(prop)]
      return target[prop]
    },
  })

  function createDomEl(tagName) {
    const _children = []
    const attrs = {}
    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      title: '',
      src: '',
      alt: '',
      draggable: true,
      style: {},
      attributes: new Proxy({}, {
        get(_, prop) {
          if (prop === 'length') return Object.keys(attrs).length
          return attrs[prop] !== undefined ? { name: prop, value: String(attrs[prop]) } : undefined
        },
      }),
      listeners: {},
      children: toHtmlCollection(_children),
      appendChild(child) {
        child.parentNode = el
        _children.push(child)
        return child
      },
      insertBefore(child, ref) {
        child.parentNode = el
        const idx = _children.indexOf(ref)
        if (idx >= 0) _children.splice(idx, 0, child)
        else _children.push(child)
        return child
      },
      removeChild(child) {
        const idx = _children.indexOf(child)
        if (idx >= 0) _children.splice(idx, 1)
        child.parentNode = null
      },
      remove() {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el)
        }
      },
      setAttribute(k, v) {
        attrs[k] = String(v)
        if (k === 'id') el.id = String(v)
      },
      getAttribute(k) { return attrs[k] ?? null },
      querySelectorAll(sel) {
        const out = []
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (sel === '[data-adjacent-dir]' && ch.getAttribute('data-adjacent-dir')) out.push(ch)
            if (sel === '[data-adjacent-text-layer]' && ch.getAttribute('data-adjacent-text-layer')) out.push(ch)
            if (sel === '[data-overlap-preview]' && ch.getAttribute('data-overlap-preview')) out.push(ch)
            walk(ch)
          }
        }
        walk(el)
        return toHtmlCollection(out)
      },
      closest(sel) {
        if (sel === '[data-adjacent-dir]') return el.getAttribute('data-adjacent-dir') ? el : null
        return null
      },
      getBoundingClientRect() {
        return {
          left: parseFloat(el.style.left) || 0,
          top: parseFloat(el.style.top) || 0,
          width: parseFloat(el.style.width) || 0,
          height: parseFloat(el.style.height) || 0,
          right: (parseFloat(el.style.left) || 0) + (parseFloat(el.style.width) || 0),
          bottom: (parseFloat(el.style.top) || 0) + (parseFloat(el.style.height) || 0),
        }
      },
      addEventListener(type, fn) {
        if (!el.listeners[type]) el.listeners[type] = []
        el.listeners[type].push(fn)
      },
    }
    return el
  }

  const viewportEl = createDomEl('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 })
  viewportEl.contains = (node) => node === canvasEl || node === resizeHandleEl || node === viewportEl
  canvasEl.parentElement = viewportEl
  viewportEl.appendChild(canvasEl)

  const pages = [
    { id: 'p1', label: '1.webp', size: { width: 1000, height: 1000 }, source_asset: 's1', layer_count: 1 },
    { id: 'p2', label: '2.webp', size: { width: 1000, height: 1000 }, source_asset: 's2', layer_count: 1 },
  ]
  const activeTextLayer = {
    type: 'text',
    id: 'txt-p1',
    geometry: { points: [{ x: 200, y: 920 }, { x: 500, y: 920 }, { x: 500, y: 1040 }, { x: 200, y: 1040 }] },
    visibility: { visible: true, opacity: 1 },
    content: { source: { text: 'はみ出し' }, translation: { text: 'Crossing!' } },
  }
  const p1Data = { id: 'p1', label: '1.webp', size: { width: 1000, height: 1000 }, layers: [activeTextLayer] }
  const p2Data = {
    id: 'p2',
    label: '2.webp',
    size: { width: 1000, height: 1000 },
    layers: [{
      type: 'text',
      id: 'txt-p2',
      geometry: { points: [{ x: 100, y: 80 }, { x: 400, y: 80 }, { x: 400, y: 180 }, { x: 100, y: 180 }] },
      visibility: { visible: true, opacity: 1 },
      content: { source: { text: '次ページ' }, translation: { text: 'Page 2 Bubble' } },
    }],
  }
  const tinyThumb = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  const footerEl = { textContent: '40%' }

  baseEnv.document.createElement = createDomEl
  baseEnv.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return footerEl
    return null
  }
  baseEnv.document.querySelectorAll = (sel) => {
    if (sel === 'main canvas') return [canvasEl]
    if (sel === 'main header') return []
    if (sel === 'main aside button[data-active]') return [toolbarSelectBtn, toolbarBrushBtn]
    return []
  }

  const windowListeners = {}
  baseEnv.windowObj.addEventListener = (type, fn) => {
    if (!windowListeners[type]) windowListeners[type] = []
    windowListeners[type].push(fn)
  }

  baseEnv.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    baseEnv.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'MangaTest', revision: 1, active_page: 'p1' }
    if (cmd === 'get_pages') return pages
    if (cmd === 'get_page') return p1Data
    if (cmd === 'prepare_canvas_page') return args.page === 'p2' ? { revision: 2, page: p2Data } : { revision: 1, page: p1Data }
    if (cmd === 'get_thumbnail') return tinyThumb
    if (cmd === 'add_text_box') return { layer: 'new-p2-txt' }
    return null
  }

  const dispatchWin = async (type, eventObj) => {
    for (const fn of windowListeners[type] || []) {
      await fn(eventObj)
    }
  }

  const source = await fs.readFile(overlayPath, 'utf8')
  vm.runInNewContext(source, {
    window: baseEnv.windowObj,
    document: baseEnv.document,
    fetch: baseEnv.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: baseEnv.windowObj.setInterval,
    clearInterval: baseEnv.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 60))

  const layer = [...viewportEl.children].find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent layer mounted cleanly with HTMLCollection')
  const nextCard = [...layer.children].find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard, 'nextCard rendered without crashing on card.children.find')
  assert.equal([...nextCard.querySelectorAll('[data-adjacent-text-layer]')].length, 1)
  assert.equal([...nextCard.querySelectorAll('[data-overlap-preview]')].length, 1)

  const dropX = parseFloat(nextCard.style.left) + 50
  const dropY = parseFloat(nextCard.style.top) + 40

  // Guard 1: right-click must NOT drag/move text layer
  await dispatchWin('pointerdown', { button: 2, clientX: 420, clientY: 580, target: canvasEl })
  await dispatchWin('pointermove', { clientX: dropX, clientY: dropY, target: canvasEl })
  await dispatchWin('pointerup', { button: 2, clientX: dropX, clientY: dropY, target: canvasEl })

  // Guard 2: resize handle must NOT hijack into moveLayerToAdjacentExe
  await dispatchWin('pointerdown', { button: 0, clientX: 420, clientY: 580, target: resizeHandleEl })
  await dispatchWin('pointermove', { clientX: dropX, clientY: dropY, target: resizeHandleEl })
  await dispatchWin('pointerup', { button: 0, clientX: dropX, clientY: dropY, target: resizeHandleEl })

  // Guard 3: non-select tool active in ToolBar must NOT drag/move text layer
  toolbarSelectBtn.attributes['data-active'] = 'false'
  toolbarBrushBtn.attributes['data-active'] = 'true'
  await dispatchWin('pointerdown', { button: 0, clientX: 420, clientY: 580, target: canvasEl })
  await dispatchWin('pointermove', { clientX: dropX, clientY: dropY, target: canvasEl })
  await dispatchWin('pointerup', { button: 0, clientX: dropX, clientY: dropY, target: canvasEl })

  await new Promise((r) => setTimeout(r, 40))
  assert.equal(baseEnv.invoked.some((c) => c.cmd === 'add_text_box'), false, 'guards prevented unintended move')
})

test('koharu-overlay.js decodes compiled KHRMANF v4 (32B hashes) + KHRRSRC v3 (tag=1 raster) and prefers largest raster', async () => {
  const encodeVarint = (n) => {
    const out = []
    let v = n
    do {
      let b = v & 0x7f
      v = Math.floor(v / 128)
      if (v > 0) b |= 0x80
      out.push(b)
    } while (v > 0)
    return out
  }

  const fontHashHex = 'aa'.repeat(32)
  const smallCropHashHex = 'bb'.repeat(32)
  const fullArtHashHex = 'cc'.repeat(32)

  // Real KHRMANF\0 v4 binary layout (revision=2, 16B frameId, w/h/x/y varints, 6*f64, 0 layers, 3 resources)
  const manifestBytes = Uint8Array.from([
    ...Buffer.from('KHRMANF\0', 'ascii'),
    ...encodeVarint(4),
    ...encodeVarint(2),
    ...new Array(16).fill(0x11), // frame UUID
    ...encodeVarint(1280),
    ...encodeVarint(1804),
    0, 0, // x, y zigzag
    ...new Array(48).fill(0), // 6 * f64
    ...encodeVarint(0), // 0 layers
    ...encodeVarint(3), // 3 resources:
    // 1. Font (kind=0, size=4096)
    ...Buffer.from(fontHashHex, 'hex'),
    0,
    ...encodeVarint(4096),
    // 2. Small crop overlay (kind=1, 100x80, size=500)
    ...Buffer.from(smallCropHashHex, 'hex'),
    1,
    ...encodeVarint(100),
    ...encodeVarint(80),
    ...encodeVarint(500),
    // 3. Main page artwork (kind=1, 1280x1804, size=120000)
    ...Buffer.from(fullArtHashHex, 'hex'),
    1,
    ...encodeVarint(1280),
    ...encodeVarint(1804),
    ...encodeVarint(120000),
  ])

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  // Real KHRRSRC\0 v3 (version=3, variant=1, 32B content_id, w=1280, h=1804, media_type, bytes)
  const resourcePacket = Uint8Array.from([
    ...Buffer.from('KHRRSRC\0', 'ascii'),
    ...encodeVarint(3),
    1,
    ...Buffer.from(fullArtHashHex, 'hex'),
    ...encodeVarint(1280),
    ...encodeVarint(1804),
    ...encodeVarint(mimeBuf.length),
    ...mimeBuf,
    ...encodeVarint(pngBytes.length),
    ...pngBytes,
  ])
  const tinyWebpThumb = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ])

  const env = createOverlayTestEnv()
  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => {
    if (sel === 'main canvas') return [canvasEl]
    return []
  }

  const pages = [
    { id: 'p1', name: '1.webp', size: { width: 1280, height: 1804 } },
    { id: 'p2', name: '2.webp', size: { width: 1280, height: 1804 } },
  ]
  const p1Data = {
    id: 'p1',
    name: '1.webp',
    size: { width: 1280, height: 1804 },
    layers: [],
  }
  const p2Data = {
    id: 'p2',
    name: '2.webp',
    size: { width: 1280, height: 1804 },
    layers: [{ id: 'art-p2', type: 'artwork', visibility: { visible: true, opacity: 1 } }],
  }

  const fetchedResources = []
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'get_project') return { name: 'MangaTest', revision: 1, active_page: 'p1' }
    if (cmd === 'get_pages') return pages
    if (cmd === 'get_page') return p1Data
    if (cmd === 'prepare_canvas_page') return args.page === 'p2' ? { revision: 2, page: p2Data } : { revision: 1, page: p1Data }
    if (cmd === 'get_canvas_page_manifest' && args.page === 'p2') return Array.from(manifestBytes)
    if (cmd === 'get_canvas_page_resource' && args.page === 'p2') {
      fetchedResources.push(args.resource)
      if (args.resource === fullArtHashHex) return Array.from(resourcePacket)
      return null
    }
    if (cmd === 'get_thumbnail') return tinyWebpThumb
    return null
  }

  const source = await fs.readFile(overlayPath, 'utf8')
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 80))

  assert.equal(fetchedResources[0], fullArtHashHex, 'picked largest kind=1 raster hash from 32B KHRMANF v4 table first')
  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer, 'adjacent layer rendered')
  const nextCard = [...layer.children].find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard, 'next card rendered')
  const nextImg = [...nextCard.children].find((c) => c.tagName === 'IMG')
  assert.ok(nextImg, 'next preview img present')
  assert.equal(nextImg.getAttribute('data-preview-source'), 'highres')
  assert.ok(String(nextImg.src).startsWith('data:image/png;base64,'), 'decoded KHRRSRC v3 PNG data url')
})

test('koharu-overlay.js allows import_folder_as_project/set_page_chapter/create_project RPCs and resyncs active context on import', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  let activeProject = { name: 'OldProject', revision: 1, active_page: 'old-p1' }
  let activePages = [{ id: 'old-p1', label: '001', size: { width: 800, height: 1200 } }]

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    env.invoked.push({ cmd, args })
    if (cmd === 'import_folder_as_project') {
      activeProject = { name: 'ImportedManga', revision: 2, active_page: 'imp-p1' }
      activePages = [
        { id: 'imp-p1', label: '0001_0001.jpg', size: { width: 800, height: 1200 } },
        { id: 'imp-p2', label: '0001_0002.jpg', size: { width: 800, height: 1200 } },
      ]
      return { name: 'ImportedManga' }
    }
    if (cmd === 'set_page_chapter') return null
    if (cmd === 'create_project') return { name: args.name || 'NewProj' }
    if (cmd === 'get_project') return activeProject
    if (cmd === 'get_pages') return activePages
    if (cmd === 'get_page') return { id: activeProject.active_page, label: '001', size: { width: 800, height: 1200 }, layers: [] }
    if (cmd === 'get_glossary') return { revision: 1, entries: [] }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    setInterval: env.windowObj.setInterval,
    clearInterval: env.windowObj.clearInterval,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    console,
  })
  await new Promise((r) => setTimeout(r, 25))
  env.invoked.length = 0
  env.postedToIframe.length = 0
  env.fetchCalls.length = 0

  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-import',
    method: 'import_folder_as_project',
    params: { folderPath: '/tmp/koharu-downloads/test' },
  })
  await new Promise((r) => setTimeout(r, 25))

  const importReply = env.postedToIframe.find((m) => m.data.id === 'req-import')
  assert.equal(importReply?.data.ok, true)
  assert.ok(env.invoked.some((c) => c.cmd === 'import_folder_as_project'))
  assert.ok(env.invoked.some((c) => c.cmd === 'get_project'), 'syncActiveContext re-queried project after import')
  const contextPost = env.fetchCalls.find((c) => String(c.url).endsWith('/api/context/active'))
  assert.ok(contextPost, 'syncActiveContext posted updated project to /api/context/active')
  assert.equal(JSON.parse(contextPost.init.body).projectName, 'ImportedManga')

  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-chap',
    method: 'set_page_chapter',
    params: { page: 'imp-p1', chapter: 'Ch. 1' },
  })
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'req-create',
    method: 'create_project',
    params: { name: 'NewProj' },
  })

  assert.equal(env.postedToIframe.find((m) => m.data.id === 'req-chap')?.data.ok, true)
  assert.equal(env.postedToIframe.find((m) => m.data.id === 'req-create')?.data.ok, true)
})

test('koharu-overlay.js keeps adjacent cards during aria-busy OCR ticks and updates edited Cleanup + text state', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  const artHash = '77'.repeat(32)
  const cleanupHash = '88'.repeat(32)
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  const makeResource = (extra = 0) =>
    Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        pngBytes.length + extra,
        ...pngBytes,
        ...new Array(extra).fill(0x2a),
      ]),
    )
  const manifestBytes = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x40,
      ...Buffer.from(artHash, 'ascii'),
    ]),
  )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let projectRevision = 1
  let p2Layers = [
    {
      id: 'art-2',
      type: 'artwork',
      visibility: { visible: true, opacity: 1 },
      image: artHash,
      geometry: { points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1500 }, { x: 0, y: 1500 }] },
    },
  ]

  const fetchedResources = []
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'MangaTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 1000, height: 1500 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 1000, height: 1500 }, layer_count: p2Layers.length },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 1000, height: 1500 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: projectRevision,
        page: { id: args.page, label: args.page, size: { width: 1000, height: 1500 }, layers: args.page === 'p2' ? p2Layers : [] },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return manifestBytes
    if (cmd === 'get_canvas_page_resource') {
      fetchedResources.push(args.resource)
      if (args.resource === artHash) return makeResource(0)
      if (args.resource === cleanupHash) return makeResource(1)
      return null
    }
    if (cmd === 'get_thumbnail') return Array.from(pngBytes)
    return null
  }

  const drawOrder = []
  const origCreateElement = env.document.createElement.bind(env.document)
  env.document.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      const fakeCtx = {
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        globalAlpha: 1,
        drawImage(src) {
          drawOrder.push(src && src.src ? src.src : 'canvas')
        },
      }
      el.getContext = () => fakeCtx
      el.toDataURL = () => 'data:image/png;base64,COMPOSITED'
    }
    return el
  }

  class MockImage {
    set src(value) {
      this._src = value
      queueMicrotask(() => {
        if (typeof this.onload === 'function') this.onload()
      })
    }
    get src() {
      return this._src
    }
  }

  let intervalCb = null
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: MockImage,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: (fn) => {
      intervalCb = fn
      return 1
    },
    clearInterval: () => {},
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    console,
  })

  await new Promise((r) => setTimeout(r, 60))

  const layer = viewportEl.children.find((c) => c.id === 'koharu-exe-adjacent-layer')
  assert.ok(layer)
  assert.ok(layer.children.find((c) => c.id === 'koharu-exe-adjacent-next'))

  viewportEl.setAttribute('aria-busy', 'true')
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'busy-refresh',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 30))
  assert.ok(
    layer.children.find((c) => c.id === 'koharu-exe-adjacent-next'),
    'adjacent card must stay mounted during aria-busy OCR updates',
  )
  viewportEl.setAttribute('aria-busy', 'false')

  projectRevision = 2
  p2Layers = [
    ...p2Layers,
    {
      id: 'cleanup-2',
      type: 'raster',
      kind: 'inpainting',
      name: 'Cleanup',
      visibility: { visible: true, opacity: 1 },
      image: cleanupHash,
    },
    {
      id: 'hidden-group-2',
      type: 'group',
      visibility: { visible: false, opacity: 1 },
      name: 'Hidden Group',
    },
    {
      id: 'txt-hidden-2',
      type: 'text',
      parent: 'hidden-group-2',
      visibility: { visible: true, opacity: 1 },
      geometry: { points: [{ x: 100, y: 300 }, { x: 400, y: 300 }, { x: 400, y: 400 }, { x: 100, y: 400 }] },
      content: { translation: { text: 'Hidden by parent group' } },
    },
    {
      id: 'txt-2',
      type: 'text',
      visibility: { visible: true, opacity: 1 },
      geometry: { points: [{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 200 }, { x: 100, y: 200 }] },
      content: { source: { text: 'こんばんは' }, translation: { text: 'Updated text!' } },
    },
  ]

  await intervalCb()
  await new Promise((r) => setTimeout(r, 60))

  assert.ok(fetchedResources.includes(cleanupHash), 'fetched Cleanup raster resource after p2 edit')
  assert.equal(drawOrder.length, 2, 'composited both artwork and Cleanup onto 2D canvas')
  assert.ok(
    drawOrder[0].length < drawOrder[1].length,
    'drew base artwork (shorter payload) first and Cleanup (longer payload) second',
  )
  const updatedCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  const nextImg = [...updatedCard.children].find((c) => c.tagName === 'IMG')
  assert.equal(nextImg.src, 'data:image/png;base64,COMPOSITED')
  const updatedText = [...updatedCard.children].find(
    (c) => c.getAttribute && c.getAttribute('data-adjacent-text-layer') === 'txt-2',
  )
  assert.ok(updatedText, 'updated text layer rendered on adjacent preview')
  assert.equal(updatedText.textContent, 'Updated text!')
  const hiddenText = [...updatedCard.children].find(
    (c) => c.getAttribute && c.getAttribute('data-adjacent-text-layer') === 'txt-hidden-2',
  )
  assert.equal(hiddenText, undefined, 'child text inside hidden parent group must not render')

  // 3. Partial layer failure fallback: artwork has missing id while Cleanup resolves -> manifest base artwork unshifted first
  projectRevision = 3
  drawOrder.length = 0
  p2Layers = [
    {
      id: 'art-2',
      type: 'artwork',
      visibility: { visible: true, opacity: 1 },
      image: 'missing-art-id',
      geometry: { points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1500 }, { x: 0, y: 1500 }] },
    },
    {
      id: 'cleanup-2',
      type: 'raster',
      kind: 'inpainting',
      name: 'Cleanup',
      visibility: { visible: true, opacity: 1 },
      image: cleanupHash,
    },
  ]
  await intervalCb()
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(drawOrder.length, 2, 'composited manifest fallback artwork + Cleanup on partial resource failure')
  assert.ok(
    drawOrder[0].length < drawOrder[1].length,
    'manifest fallback base artwork drawn before Cleanup',
  )
})

test('koharu-overlay.js decodes compiled KHRMANF v4 (<90B/layer) + KHRRSRC v3 variant=0 Cleanup RGBA using manifest dimensions and avoids partial cache poison', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  const artHash = 'aa'.repeat(32)
  const cleanupHash = 'bb'.repeat(32)
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  const artPacket = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x01,
      mimeBuf.length,
      ...mimeBuf,
      pngBytes.length,
      ...pngBytes,
    ]),
  )
  const rgbaBytes = new Uint8Array(4 * 4 * 4)
  for (let i = 0; i < 16; i += 1) {
    rgbaBytes[i * 4] = 0
    rgbaBytes[i * 4 + 1] = 220
    rgbaBytes[i * 4 + 2] = 90
    rgbaBytes[i * 4 + 3] = 255
  }
  const cleanupPacket = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x00,
      ...Buffer.from(cleanupHash, 'hex'),
      64,
      ...rgbaBytes,
    ]),
  )
  // Compiled KHRMANF\0 v4 with 2 compact layers (50B/layer = 100B total < 2*90B)
  const manifestBytes = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...new Array(100).fill(0x11),
      0x02,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      pngBytes.length,
      ...Buffer.from(cleanupHash, 'hex'),
      0x01,
      0x04,
      0x04,
      64,
    ]),
  )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let projectRevision = 1
  let cleanupAvailable = false
  const p2Layers = [
    {
      id: 'art-2',
      type: 'artwork',
      visibility: { visible: true, opacity: 1 },
      image: artHash,
      geometry: { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }] },
    },
    {
      id: 'cleanup-2',
      type: 'raster',
      kind: 'inpainting',
      name: 'Cleanup',
      visibility: { visible: true, opacity: 1 },
      image: cleanupHash,
    },
  ]

  let getThumbnailCalls = 0
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'MangaTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: p2Layers.length },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: projectRevision,
        page: { id: args.page, label: args.page, size: { width: 4, height: 4 }, layers: args.page === 'p2' ? p2Layers : [] },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return manifestBytes
    if (cmd === 'get_canvas_page_resource') {
      if (args.resource === artHash) return artPacket
      if (args.resource === cleanupHash) return cleanupAvailable ? cleanupPacket : null
      return null
    }
    if (cmd === 'get_thumbnail') {
      getThumbnailCalls += 1
      return Array.from(pngBytes)
    }
    return null
  }

  const drawOrder = []
  const putImageCalls = []
  const origCreateElement = env.document.createElement.bind(env.document)
  env.document.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      const fakeCtx = {
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        globalAlpha: 1,
        createImageData(w, h) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
        },
        putImageData(imgData) {
          putImageCalls.push({
            width: imgData.width,
            height: imgData.height,
            firstPixel: Array.from(imgData.data.slice(0, 4)),
          })
        },
        drawImage(src) {
          drawOrder.push(src && src.src ? src.src : 'canvas')
        },
      }
      el.getContext = () => fakeCtx
      el.toDataURL = () => 'data:image/png;base64,COMPOSITED'
    }
    return el
  }

  class MockImage {
    set src(value) {
      this._src = value
      queueMicrotask(() => {
        if (typeof this.onload === 'function') this.onload()
      })
    }
    get src() {
      return this._src
    }
  }

  let intervalCb = null
  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: MockImage,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: (fn) => {
      intervalCb = fn
      return 1
    },
    clearInterval: () => {},
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: {
      createObjectURL: () => 'blob:mock-url',
      revokeObjectURL: () => {},
    },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 80))
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const card1 = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  const img1 = [...card1.children].find((c) => c.tagName === 'IMG')
  assert.equal(
    img1,
    undefined,
    'missing Cleanup raster must NOT fall back to raw thumbnail',
  )
  assert.equal(
    getThumbnailCalls,
    0,
    'get_thumbnail must NOT be called when visible Cleanup/Paint layer exists',
  )

  // Advance projectRevision within 8000ms retry cooldown and make Cleanup variant=0 available
  projectRevision = 2
  cleanupAvailable = true
  drawOrder.length = 0
  putImageCalls.length = 0

  await intervalCb()
  await new Promise((r) => setTimeout(r, 80))

  assert.equal(putImageCalls.length, 1, 'decoded variant=0 Cleanup RGBA via putImageData')
  assert.equal(putImageCalls[0].width, 4)
  assert.equal(putImageCalls[0].height, 4)
  assert.deepEqual(putImageCalls[0].firstPixel, [0, 220, 90, 255])
  assert.equal(drawOrder.length, 2, 'drew artwork first and variant=0 Cleanup canvas second')
  assert.equal(drawOrder[1], 'canvas')
  const card2 = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  const img2 = [...card2.children].find((c) => c.tagName === 'IMG')
  assert.equal(img2.getAttribute('data-preview-source'), 'highres')
  assert.equal(img2.src, 'data:image/png;base64,COMPOSITED')
})

test('overlay highResRetryAfter prevents 0ms timer spin and fail-closed unkeyed/multi-layer composite', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const artHash = '12'.repeat(32)
  const cleanupHash = '34'.repeat(32)
  // 9-byte PNG (not divisible by 4) inside variant=0 KHRRSRC
  const png9Bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x77])
  const variant0PngPacket = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x00,
      ...Buffer.from(artHash, 'hex'),
      png9Bytes.length,
      ...png9Bytes,
    ]),
  )
  const manifestBytes = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...new Array(100).fill(0x11),
      0x01,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      png9Bytes.length,
    ]),
  )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let cleanupFetches = 0
  let thumbFetches = 0
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'SpinTest', revision: 1, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 2 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: 1,
        page: {
          id: args.page,
          label: args.page,
          size: { width: 4, height: 4 },
          layers:
            args.page === 'p2'
              ? [
                  // Unkeyed artwork + Cleanup
                  {
                    id: 'art-2',
                    type: 'artwork',
                    visibility: { visible: true, opacity: 1 },
                    geometry: { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }] },
                  },
                  {
                    id: 'cleanup-2',
                    type: 'raster',
                    kind: 'inpainting',
                    name: 'Cleanup',
                    visibility: { visible: true, opacity: 1 },
                    image: cleanupHash,
                  },
                ]
              : [],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return manifestBytes
    if (cmd === 'get_canvas_page_resource') {
      if (args.resource === artHash) return variant0PngPacket
      if (args.resource === cleanupHash) {
        cleanupFetches += 1
        return null
      }
      return null
    }
    if (cmd === 'get_thumbnail') {
      thumbFetches += 1
      return Array.from(png9Bytes)
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: class {
      set src(v) {
        this._src = v
        queueMicrotask(() => this.onload && this.onload())
      }
      get src() { return this._src }
    },
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 80))
  assert.equal(cleanupFetches, 1, '0ms setTimeout stub must not cause infinite retry spin')
  assert.equal(thumbFetches, 0, 'unkeyed artwork + missing Cleanup must fail closed without thumbnail fallback')
})

test('overlay invalidates cache on manifest fingerprint change and clears deleted text DOM on delete_layers RPC', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const artHash = '56'.repeat(32)
  const cleanupHash1 = '78'.repeat(32)
  const cleanupHash2 = '9a'.repeat(32)
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  const makePacket = (payload) =>
    Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        payload.length,
        ...payload,
      ]),
    )
  const makeManifest = (cHash, cSize) =>
    Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x02,
        ...new Array(100).fill(0x11),
        0x02,
        ...Buffer.from(artHash, 'hex'),
        0x01,
        0x04,
        0x04,
        pngBytes.length,
        ...Buffer.from(cHash, 'hex'),
        0x01,
        0x04,
        0x04,
        cSize,
      ]),
    )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let currentCleanupHash = cleanupHash1
  let currentManifest = makeManifest(cleanupHash1, 10)
  let hasTextLayer = true
  let compositeCount = 0

  const origCreateElement = env.document.createElement.bind(env.document)
  env.document.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = () => ({
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        globalAlpha: 1,
        drawImage() {},
      })
      el.toDataURL = () => {
        compositeCount += 1
        return 'data:image/png;base64,COMP' + compositeCount
      }
    }
    return el
  }

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'FpTest', revision: 1, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 2 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      const layers = [
        {
          id: 'art-2',
          type: 'artwork',
          visibility: { visible: true, opacity: 1 },
          image: artHash,
          geometry: { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }] },
        },
        {
          id: 'cleanup-2',
          type: 'raster',
          kind: 'inpainting',
          name: 'Cleanup',
          visibility: { visible: true, opacity: 1 },
          image: currentCleanupHash,
        },
      ]
      if (hasTextLayer) {
        layers.push({
          id: 'txt-2',
          type: 'text',
          visibility: { visible: true, opacity: 1 },
          geometry: { points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }] },
          content: { translation: { text: 'Old Bubble' } },
        })
      }
      return {
        revision: 1,
        page: { id: args.page, label: args.page, size: { width: 4, height: 4 }, layers: args.page === 'p2' ? layers : [] },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return currentManifest
    if (cmd === 'get_canvas_page_resource') return makePacket(pngBytes)
    if (cmd === 'delete_layers') {
      hasTextLayer = false
      currentCleanupHash = cleanupHash2
      currentManifest = makeManifest(cleanupHash2, 12)
      return null
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: class {
      set src(v) {
        this._src = v
        queueMicrotask(() => this.onload && this.onload())
      }
      get src() { return this._src }
    },
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 80))
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const card1 = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(
    card1.children.some((c) => c.getAttribute && c.getAttribute('data-adjacent-text-layer') === 'txt-2'),
    'initial adjacent text layer is rendered',
  )
  assert.equal(compositeCount, 1)

  // Trigger delete_layers RPC via bridge message
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 99,
    method: 'delete_layers',
    params: { layers: ['txt-2'] },
  })
  await new Promise((r) => setTimeout(r, 80))

  const card2 = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.equal(
    card2.children.some((c) => c.getAttribute && c.getAttribute('data-adjacent-text-layer')),
    false,
    'deleted text layer DOM node must be removed after delete_layers RPC',
  )
  assert.equal(compositeCount, 2, 'manifest fingerprint change triggers fresh re-composite')
})

test('overlay orderedRasterIds positional fallback resolves PreparedResource::encoded_raster hash mismatch even after skipped null imageId spec', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const staleCleanupHash = 'aa'.repeat(32)
  const encodedCleanupHash = 'bb'.repeat(32)
  const artHash = 'cc'.repeat(32)
  const artBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02])
  const cleanupBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03, 0x04])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  const makePacket = (payload) =>
    Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        payload.length,
        ...payload,
      ]),
    )
  // Real KHRMANF v4 bottom-to-top resource order: artHash at index 0, encodedCleanupHash at index 1
  const manifestBytes = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...new Array(100).fill(0x11),
      0x02,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      artBytes.length,
      ...Buffer.from(encodedCleanupHash, 'hex'),
      0x01,
      0x04,
      0x04,
      cleanupBytes.length,
    ]),
  )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  const drawOrder = []
  const origCreateElement = env.document.createElement.bind(env.document)
  env.document.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = () => ({
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        globalAlpha: 1,
        drawImage(src) {
          drawOrder.push(src && src._src ? src._src : String(src))
        },
      })
      el.toDataURL = () => 'data:image/png;base64,ENCODED_FALLBACK_OK'
    }
    return el
  }

  const requestedResources = []
  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'FallbackTest', revision: 1, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 2 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: 1,
        page: {
          id: args.page,
          label: args.page,
          size: { width: 4, height: 4 },
          layers:
            args.page === 'p2'
              ? [
                  // Index 0: unkeyed artwork (imageId === null -> skipped in keyed loop)
                  {
                    id: 'art-2',
                    type: 'artwork',
                    visibility: { visible: true, opacity: 1 },
                    geometry: { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }] },
                  },
                  // Index 1: Cleanup layer with raw hash that mismatches PreparedResource::encoded_raster hash
                  {
                    id: 'cleanup-2',
                    type: 'raster',
                    kind: 'inpainting',
                    name: 'Cleanup',
                    visibility: { visible: true, opacity: 1 },
                    image: staleCleanupHash,
                  },
                ]
              : [],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return manifestBytes
    if (cmd === 'get_canvas_page_resource') {
      requestedResources.push(args.resource)
      if (args.resource === artHash) return makePacket(artBytes)
      if (args.resource === encodedCleanupHash) return makePacket(cleanupBytes)
      return null
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: class {
      set src(v) {
        this._src = v
        queueMicrotask(() => this.onload && this.onload())
      }
      get src() { return this._src }
    },
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: (blob) => 'blob:' + blob.size, revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 80))
  assert.equal(requestedResources.includes(staleCleanupHash), true, 'initially attempts layer.image hash')
  assert.equal(requestedResources.includes(encodedCleanupHash), true, 'falls back to orderedRasterIds[1] for keyed cleanup spec')
  assert.deepEqual(
    drawOrder,
    [
      'data:image/png;base64,' + artBytes.toString('base64'),
      'data:image/png;base64,' + cleanupBytes.toString('base64'),
    ],
    'Artwork (artHash) must be drawn BEFORE Cleanup (encodedCleanupHash)',
  )
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  const img = nextCard.children.find((c) => String(c.tagName || '').toUpperCase() === 'IMG')
  assert.ok(img, 'high-res composite rendered via positional fallback')
  assert.equal(img.src, 'data:image/png;base64,ENCODED_FALLBACK_OK')
})

test('overlay catch path clears stale uncleaned thumbnail on hasCleanup error, uses >1500ms retry margin, and process RPC clears caches after invoke', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03])

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let projectRevision = 1
  let hasCleanupNow = false
  let throwManifest = false
  const scheduledDelays = []
  const callOrder = []

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    callOrder.push(cmd)
    if (cmd === 'get_project') return { name: 'CatchTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: hasCleanupNow ? 2 : 1 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: projectRevision,
        page: {
          id: args.page,
          label: args.page,
          size: { width: 4, height: 4 },
          layers:
            args.page === 'p2' && hasCleanupNow
              ? [
                  {
                    id: 'cleanup-2',
                    type: 'raster',
                    kind: 'inpainting',
                    name: 'Cleanup',
                    visibility: { visible: true, opacity: 1 },
                    image: 'dd'.repeat(32),
                  },
                ]
              : [],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest') {
      if (throwManifest) throw new Error('transient manifest read error')
      return null
    }
    if (cmd === 'get_thumbnail') return Array.from(pngBytes)
    if (cmd === 'process') return { ok: true }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn, delay) => {
      scheduledDelays.push(delay)
      const t = setTimeout(fn, 2500)
      if (t && typeof t.unref === 'function') t.unref()
      return t
    },
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 60))
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard.children.some((c) => c.tagName === 'IMG'), 'initial uncleaned thumbnail rendered')

  // Simulate lowercase img tagName to verify case-insensitive removeCardImages
  nextCard.children.find((c) => c.tagName === 'IMG').tagName = 'img'

  // Bump revision with Cleanup present and manifest throwing -> catch must evict stale thumbnail and schedule >1500ms retry
  projectRevision = 2
  hasCleanupNow = true
  throwManifest = true
  scheduledDelays.length = 0
  callOrder.length = 0

  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'proc-1',
    method: 'process',
    params: { scope: { scope: 'project' } },
  })
  await new Promise((r) => setTimeout(r, 60))

  assert.equal(callOrder[0], 'process', 'tauriInvoke("process") must run BEFORE syncActiveContext/get_project')
  assert.ok(scheduledDelays.some((d) => d > 1500), `expected retry delay > 1500ms for jitter safety margin, got ${JSON.stringify(scheduledDelays)}`)
  assert.equal(
    nextCard.children.some((c) => String(c.tagName || '').toUpperCase() === 'IMG'),
    false,
    'stale uncleaned thumbnail must be evicted on catch path when hasCleanup is true',
  )
})

test('overlay bounds high-res retries to 3 attempts on permanent missing Cleanup and resumes after revision advance', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let projectRevision = 1
  let prepareCalls = 0
  let fakeNow = 1_000_000
  const retryTimers = []

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'RetryCapTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 2 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      prepareCalls += 1
      return {
        revision: projectRevision,
        page: {
          id: args.page,
          label: args.page,
          size: { width: 4, height: 4 },
          layers:
            args.page === 'p2'
              ? [
                  {
                    id: 'cleanup-2',
                    type: 'raster',
                    kind: 'inpainting',
                    name: 'Cleanup',
                    visibility: { visible: true, opacity: 1 },
                    image: 'ee'.repeat(32),
                  },
                ]
              : [],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return null
    return null
  }

  class FakeDate extends Date {
    static now() {
      return fakeNow
    }
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn, delay) => {
      if (delay >= 1500) {
        retryTimers.push({ fn, delay })
        return retryTimers.length
      }
      const t = setTimeout(fn, delay)
      if (t && typeof t.unref === 'function') t.unref()
      return t
    },
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date: FakeDate,
    console,
  })

  await new Promise((r) => setTimeout(r, 40))
  assert.equal(prepareCalls, 1, 'initial attempt runs once')
  assert.equal(retryTimers.length, 1, 'schedules retry #1')

  // Fire retry #1
  fakeNow += 2000
  retryTimers.shift().fn()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(prepareCalls, 2, 'retry #1 runs')
  assert.equal(retryTimers.length, 1, 'schedules retry #2')

  // Fire retry #2
  fakeNow += 2000
  retryTimers.shift().fn()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(prepareCalls, 3, 'retry #2 runs (3rd failed attempt)')
  assert.equal(retryTimers.length, 0, 'stops scheduling retries after 3 failed attempts')

  // Advancing project revision clears retry count and allows retrying again
  projectRevision = 2
  fakeNow += 2000
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'refresh-1',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(prepareCalls, 4, 'resumes after refresh_ui / revision advance')
})

test('overlay non-cleanup adjacent card does not synchronously remove img on revision bump (no flicker)', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05])

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let projectRevision = 1
  let resolveSlowPrepare = null
  let sawImgRemovedDuringPending = false

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'NoFlickerTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 1 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      if (projectRevision === 2 && args.page === 'p2') {
        return await new Promise((resolve) => {
          resolveSlowPrepare = resolve
        })
      }
      return {
        revision: projectRevision,
        page: { id: args.page, label: args.page, size: { width: 4, height: 4 }, layers: [] },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return null
    if (cmd === 'get_thumbnail') return Array.from(pngBytes)
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 60))
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard.children.some((c) => String(c.tagName || '').toUpperCase() === 'IMG'), 'initial thumbnail rendered')

  // Bump revision; while prepare_canvas_page is in-flight, img must remain attached
  projectRevision = 2
  const rpcPromise = env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'refresh-nf',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 30))
  sawImgRemovedDuringPending = !nextCard.children.some((c) => String(c.tagName || '').toUpperCase() === 'IMG')
  assert.equal(sawImgRemovedDuringPending, false, 'non-cleanup card must keep img while refresh is pending')

  if (resolveSlowPrepare) {
    resolveSlowPrepare({
      revision: 2,
      page: { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layers: [] },
    })
  }
  await rpcPromise
  await new Promise((r) => setTimeout(r, 40))
})

test('overlay evicts thumbnailUrlCache and preparedPagesCache on project close and direct ProjectA -> ProjectB switch at rev 0', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const pngA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x0a])
  const pngB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x0b])

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  let currentProject = { name: 'ProjectA', revision: 0, active_page: 'shared-p1' }
  const thumbCalls = []
  let intervalTick = null

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return currentProject
    if (cmd === 'get_pages') {
      return [
        { id: 'shared-p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'shared-p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 1 },
      ]
    }
    if (cmd === 'get_page') return { id: 'shared-p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: 0,
        page: { id: args.page, label: args.page, size: { width: 4, height: 4 }, layers: [] },
      }
    }
    if (cmd === 'get_canvas_page_manifest') return null
    if (cmd === 'get_thumbnail') {
      thumbCalls.push((currentProject ? currentProject.name : 'none') + ':' + args.page)
      return Array.from(currentProject && currentProject.name === 'ProjectB' ? pngB : pngA)
    }
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: (fn) => {
      intervalTick = fn
      return 1
    },
    clearInterval: () => {},
    setTimeout,
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(thumbCalls, ['ProjectA:shared-p2'])

  // Direct switch ProjectA (rev 0) -> ProjectB (rev 0) with identical page IDs
  currentProject = { name: 'ProjectB', revision: 0, active_page: 'shared-p1' }
  intervalTick()
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(thumbCalls, ['ProjectA:shared-p2', 'ProjectB:shared-p2'], 'must evict thumbnailUrlCache on ProjectA -> ProjectB switch even at rev 0')

  // Close project -> reopen ProjectB (rev 0)
  currentProject = null
  intervalTick()
  await new Promise((r) => setTimeout(r, 40))
  currentProject = { name: 'ProjectB', revision: 0, active_page: 'shared-p1' }
  intervalTick()
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(thumbCalls, ['ProjectA:shared-p2', 'ProjectB:shared-p2', 'ProjectB:shared-p2'], 'must evict caches on project close')
})

test('overlay schedules bounded retry when transient failure occurs with existing hasCleanup highres cache', async () => {
  const source = await fs.readFile(overlayPath, 'utf8')
  const env = createOverlayTestEnv()
  const artHash = '11'.repeat(32)
  const cleanupHash = '22'.repeat(32)
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x07])
  const mimeBuf = Buffer.from('image/png', 'ascii')
  const makePacket = (payload) =>
    Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        payload.length,
        ...payload,
      ]),
    )
  const manifestBytes = Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...new Array(100).fill(0x11),
      0x02,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      pngBytes.length,
      ...Buffer.from(cleanupHash, 'hex'),
      0x01,
      0x04,
      0x04,
      pngBytes.length,
    ]),
  )

  const viewportEl = env.document.createElement('div')
  viewportEl.clientWidth = 1000
  viewportEl.clientHeight = 800
  viewportEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 })
  const canvasEl = env.document.createElement('canvas')
  viewportEl.appendChild(canvasEl)
  env.document.querySelector = (sel) => {
    if (sel === 'main canvas') return canvasEl
    if (sel === 'main footer') return { textContent: '40%' }
    return null
  }
  env.document.querySelectorAll = (sel) => (sel === 'main canvas' ? [canvasEl] : [])

  const origCreateElement = env.document.createElement.bind(env.document)
  env.document.createElement = (tag) => {
    const el = origCreateElement(tag)
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = () => ({
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        globalAlpha: 1,
        drawImage() {},
      })
      el.toDataURL = () => 'data:image/png;base64,CLEANUP_HIGHRES_OK'
    }
    return el
  }

  let projectRevision = 1
  let failManifest = false
  const retryTimers = []

  env.windowObj.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === 'get_project') return { name: 'HasCleanupTransientTest', revision: projectRevision, active_page: 'p1' }
    if (cmd === 'get_pages') {
      return [
        { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layer_count: 1 },
        { id: 'p2', label: '2.webp', size: { width: 4, height: 4 }, layer_count: 2 },
      ]
    }
    if (cmd === 'get_page') return { id: 'p1', label: '1.webp', size: { width: 4, height: 4 }, layers: [] }
    if (cmd === 'prepare_canvas_page') {
      return {
        revision: projectRevision,
        page: {
          id: args.page,
          label: args.page,
          size: { width: 4, height: 4 },
          layers:
            args.page === 'p2'
              ? [
                  {
                    id: 'art-2',
                    type: 'artwork',
                    visibility: { visible: true, opacity: 1 },
                    image: artHash,
                  },
                  {
                    id: 'cleanup-2',
                    type: 'raster',
                    kind: 'inpainting',
                    name: 'Cleanup',
                    visibility: { visible: true, opacity: 1 },
                    image: cleanupHash,
                  },
                ]
              : [],
        },
      }
    }
    if (cmd === 'get_canvas_page_manifest') {
      if (failManifest) throw new Error('transient error')
      return manifestBytes
    }
    if (cmd === 'get_canvas_page_resource') return makePacket(pngBytes)
    return null
  }

  vm.runInNewContext(source, {
    window: env.windowObj,
    document: env.document,
    Image: class {
      set src(v) {
        this._src = v
        queueMicrotask(() => this.onload && this.onload())
      }
      get src() { return this._src }
    },
    fetch: env.windowObj.fetch,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    CSS: { escape: (s) => s },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn, delay) => {
      if (delay >= 1500) {
        retryTimers.push({ fn, delay })
        return retryTimers.length
      }
      const t = setTimeout(fn, delay)
      if (t && typeof t.unref === 'function') t.unref()
      return t
    },
    clearTimeout,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob,
    TextDecoder,
    AbortController,
    Uint8Array,
    Uint8ClampedArray,
    Map,
    Set,
    Math,
    Date,
    console,
  })

  await new Promise((r) => setTimeout(r, 60))
  const layer = env.document.getElementById('koharu-exe-adjacent-layer')
  const nextCard = layer.children.find((c) => c.id === 'koharu-exe-adjacent-next')
  assert.ok(nextCard.children.some((c) => String(c.tagName || '').toUpperCase() === 'IMG'), 'initial highres cleanup rendered')

  // Bump revision with transient manifest failure -> keeps prior hasCleanup image AND schedules bounded retry
  projectRevision = 2
  failManifest = true
  retryTimers.length = 0
  await env.dispatchMessage('http://127.0.0.1:17420', {
    type: 'koharu-agy:rpc',
    id: 'refresh-transient',
    method: 'refresh_ui',
    params: {},
  })
  await new Promise((r) => setTimeout(r, 60))

  assert.ok(nextCard.children.some((c) => String(c.tagName || '').toUpperCase() === 'IMG'), 'keeps prior hasCleanup image on transient failure')
  assert.equal(retryTimers.length, 1, 'schedules bounded retry even when keeping prior hasCleanup image')
})
