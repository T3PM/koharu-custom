import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

const BRIDGE_DIR = path.resolve(import.meta.dirname, '..')
const PANEL_HTML_PATH = path.join(BRIDGE_DIR, 'panel.html')
const PANEL_JS_PATH = path.join(BRIDGE_DIR, 'panel.js')

test('panel.html preserves all legacy IDs and streamlined AGY Director controls', async () => {
  const html = await fs.readFile(PANEL_HTML_PATH, 'utf8')

  const requiredIds = [
    'agy-model-select',
    'agy-thought-select',
    'director-scope-select',
    'prepare-translate-btn',
    'prepare-tag-only-btn',
    'prepare-page-btn',
    'prepare-chapter-btn',
    'director-progress-text',
    'fix-seam-btn',
    'scan-seams-btn',
    'selected-layer-banner',
    'move-layer-select',
    'move-prev-btn',
    'move-next-btn',
    'seam-preview-card',
    'command-input',
    'send-command-btn',
  ]

  for (const id of requiredIds) {
    assert.equal(html.includes(`id="${id}"`), true, `expected panel.html to include id="${id}"`)
  }

  assert.equal(html.includes('1. Auto Translate (AGY)'), true)
  assert.equal(html.includes('2. Cut-Off Bubbles &amp; Move Text'), true)
  assert.equal(html.includes('3. Batch Edit Chat'), true)
  assert.equal((html.match(/class="scope-btn/g) ?? []).length >= 2, true)
  assert.equal((html.match(/class="chat-chip"/g) ?? []).length >= 3, true)
})

test('panel.js syncs #move-layer-select selection and filters stale IDs in resolveLayerIdsForMove', async () => {
  const src = await fs.readFile(PANEL_JS_PATH, 'utf8')

  assert.equal(
    src.includes('state.selectedLayerIds = chosenId ? [chosenId] : []'),
    true,
    'expected #move-layer-select change listener to update state.selectedLayerIds',
  )

  const match = src.match(/function resolveLayerIdsForMove\(\)\s*\{[\s\S]*?\n\}/)
  assert.ok(match, 'resolveLayerIdsForMove definition present')

  const state = {
    page: {
      layers: [
        { id: 'txt-1', type: 'text' },
        { id: 'txt-2', type: 'text' },
        { id: 'img-1', type: 'image' },
      ],
    },
    selectedLayerIds: ['stale-from-old-page', 'img-1'],
  }
  const selectEl = { value: 'txt-2' }
  const fn = new Function(
    'state',
    'el',
    `${match[0]}\nreturn resolveLayerIdsForMove()`,
  )

  assert.deepEqual(
    fn(state, (id) => (id === 'move-layer-select' ? selectEl : null)),
    ['txt-2'],
    'falls back to #move-layer-select when state.selectedLayerIds has only stale or non-text IDs',
  )

  state.selectedLayerIds = ['txt-1']
  assert.deepEqual(
    fn(state, (id) => (id === 'move-layer-select' ? selectEl : null)),
    ['txt-1'],
    'keeps valid text layer selection on current page',
  )
})

test('panel.html includes the Sources 5th tab and all required Sources controls', async () => {
  const html = await fs.readFile(PANEL_HTML_PATH, 'utf8')

  assert.equal(html.includes('grid-template-columns: repeat(5, 1fr)'), true)
  assert.equal(html.includes('data-tab="sources"'), true)
  assert.equal(html.includes('>Sources</button>'), true)
  assert.equal(html.includes('id="tab-sources"'), true)

  const sourcesIds = [
    'source-url-or-query',
    'source-lang-select',
    'source-search-btn',
    'source-inspect-btn',
    'source-results-card',
    'source-search-results',
    'source-series-title',
    'source-select-all-btn',
    'source-clear-btn',
    'source-chapter-list',
    'source-project-name',
    'source-download-import-btn',
    'source-status-text',
  ]

  for (const id of sourcesIds) {
    assert.equal(html.includes(`id="${id}"`), true, `expected panel.html to include id="${id}"`)
  }

  for (const lang of ['all', 'th', 'en', 'ja', 'ko']) {
    assert.equal(html.includes(`value="${lang}"`), true, `expected language option "${lang}"`)
  }
})

test('panel.js Sources helpers and end-to-end handlers align with bridge + Tauri RPC contracts', async () => {
  const src = await fs.readFile(PANEL_JS_PATH, 'utf8')

  assert.equal(src.includes("'/api/sources/inspect'"), true)
  assert.equal(src.includes("'/api/sources/download'"), true)
  assert.equal(src.includes('/api/sources/search?'), true)
  assert.equal(src.includes("invokeTauri('import_folder_as_project'"), true)
  assert.equal(src.includes("invokeTauri('get_pages'"), true)
  assert.equal(src.includes("'set_page_chapter'"), true)
  assert.equal(src.includes("invokeTauri('select_page'"), true)

  const startIdx = src.indexOf('let sourcesBusy = false')
  const endIdx = src.indexOf("el('source-search-btn')")
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Sources helper block present in panel.js')
  const sourcesBlock = src.slice(startIdx, endIdx)

  function makeElement(tag = 'div') {
    const classes = new Set()
    const listeners = new Map()
    const node = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      value: '',
      checked: false,
      disabled: false,
      type: '',
      _textContent: '',
      className: '',
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          if (force === undefined) classes.has(n) ? classes.delete(n) : classes.add(n)
          else if (force) classes.add(n)
          else classes.delete(n)
        },
        contains: (n) => classes.has(n),
      },
      appendChild(child) {
        this.children.push(child)
        return child
      },
      remove() {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      dispatch(type) {
        for (const fn of listeners.get(type) ?? []) fn({ target: this })
      },
      querySelectorAll(selector) {
        const cls = selector.startsWith('.') ? selector.slice(1) : null
        const found = []
        const walk = (cur) => {
          for (const ch of cur.children ?? []) {
            if (!cls || (ch.className && ch.className.split(/\s+/).includes(cls))) {
              found.push(ch)
            }
            walk(ch)
          }
        }
        walk(this)
        return found
      },
      get textContent() {
        return this._textContent
      },
      set textContent(v) {
        this._textContent = String(v)
        if (v === '') this.children = []
      },
    }
    return node
  }

  const domMap = new Map([
    ['source-url-or-query', makeElement('input')],
    ['source-lang-select', Object.assign(makeElement('select'), { value: 'th' })],
    ['source-search-btn', makeElement('button')],
    ['source-inspect-btn', makeElement('button')],
    ['source-results-card', makeElement('div')],
    ['source-search-results', makeElement('div')],
    ['source-series-title', makeElement('span')],
    ['source-select-all-btn', makeElement('button')],
    ['source-clear-btn', makeElement('button')],
    ['source-chapter-list', makeElement('div')],
    ['source-project-name', makeElement('input')],
    ['source-download-import-btn', makeElement('button')],
    ['source-status-text', makeElement('div')],
  ])

  const fetchCalls = []
  const rpcCalls = []
  let syncCalls = 0
  const state = { sourceInspect: null, sourceChapters: [] }

  const mockDocument = {
    createElement: (tag) => makeElement(tag),
  }

  const mockFetch = async (url, init = {}) => {
    fetchCalls.push({ url, init })
    if (url.startsWith('/api/sources/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          results: [
            {
              id: 'md-1',
              source: 'mangadex',
              title: 'Solo Test',
              description: 'Action manhwa',
              coverUrl: '',
              url: 'https://mangadex.org/title/md-1',
            },
          ],
        }),
      }
    }
    if (url === '/api/sources/inspect') {
      const body = JSON.parse(init.body)
      if (body.url.includes('/chapter/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            source: 'mangadex',
            title: 'Single Chapter Manga',
            url: body.url,
            chapters: [
              { id: 'ch-single', number: '42', title: 'Single Ep', language: 'th', url: body.url, pageCount: 2 },
            ],
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          source: 'mangadex',
          title: 'Solo Test',
          url: body.url,
          chapters: [
            { id: 'ch-1', number: '1', title: 'Ep 1', language: 'th', url: 'https://mangadex.org/chapter/ch-1', pageCount: 2 },
            { id: 'ch-2', number: '2', title: 'Ep 2', language: 'th', url: 'https://mangadex.org/chapter/ch-2', pageCount: 1 },
          ],
        }),
      }
    }
    if (url === '/api/sources/download') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          stagingDir: '/tmp/koharu-downloads/solo-test-123',
          projectName: 'Solo Test',
          downloadedPages: 3,
          failedPages: 0,
          chapters: [
            { label: 'Ch. 1', pageCount: 2 },
            { label: 'Ch. 2', pageCount: 1 },
          ],
        }),
      }
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }

  const mockInvokeTauri = async (method, params = {}) => {
    rpcCalls.push({ method, params })
    if (method === 'get_pages') {
      return [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]
    }
    if (method === 'set_page_chapter' && params.page === 'p2') {
      throw new Error('simulated non-fatal chapter error')
    }
    return null
  }

  const factory = new Function(
    'state',
    'el',
    'document',
    'bridgeFetch',
    'invokeTauri',
    'syncHostSnapshot',
    `${sourcesBlock}
     return {
       buildSourcesSearchPath,
       assignChaptersToImportedPages,
       searchSources,
       inspectSourceUrl,
       downloadAndImportSources,
       getSelectedSourceChapters,
       setSourcesBusy,
     }`,
  )

  const api = factory(
    state,
    (id) => domMap.get(id) ?? null,
    mockDocument,
    mockFetch,
    mockInvokeTauri,
    async () => {
      syncCalls += 1
    },
  )

  assert.equal(api.buildSourcesSearchPath('solo', 'all'), '/api/sources/search?q=solo')
  assert.equal(api.buildSourcesSearchPath('solo', 'th'), '/api/sources/search?q=solo&lang=th')

  // 1. Search flow + clicking result calls inspect
  domMap.get('source-url-or-query').value = 'Solo Test'
  await api.searchSources()
  assert.equal(fetchCalls[0].url, '/api/sources/search?q=Solo+Test&lang=th')
  const resultButtons = domMap.get('source-search-results').children
  assert.equal(resultButtons.length, 1)
  assert.equal(domMap.get('source-search-results').classList.contains('hidden'), false)

  // 2. Inspect multi-chapter series (not auto-checked when > 1 chapter)
  await api.inspectSourceUrl('https://mangadex.org/title/md-1')
  assert.equal(domMap.get('source-series-title').textContent, 'Solo Test')
  assert.equal(domMap.get('source-project-name').value, 'Solo Test')
  assert.equal(api.getSelectedSourceChapters().length, 0)

  // Select both chapters manually and run Download & Import
  const multiBoxes = domMap.get('source-chapter-list').querySelectorAll('.source-chapter-checkbox')
  assert.equal(multiBoxes.length, 2)
  multiBoxes.forEach((cb) => {
    cb.checked = true
  })

  await api.downloadAndImportSources()
  assert.deepEqual(
    rpcCalls,
    [
      { method: 'import_folder_as_project', params: { folderPath: '/tmp/koharu-downloads/solo-test-123' } },
      { method: 'get_pages', params: {} },
      { method: 'set_page_chapter', params: { page: 'p1', chapter: 'Ch. 1' } },
      { method: 'set_page_chapter', params: { page: 'p2', chapter: 'Ch. 1' } },
      { method: 'set_page_chapter', params: { page: 'p3', chapter: 'Ch. 2' } },
      { method: 'select_page', params: { page: 'p1' } },
      { method: 'refresh_ui', params: {} },
    ],
  )
  assert.equal(syncCalls, 1)
  assert.equal(domMap.get('source-status-text').classList.contains('source-status-ok'), true)

  // 3. Single-chapter URL auto-checks its checkbox
  await api.inspectSourceUrl('https://mangadex.org/chapter/ch-single')
  assert.equal(api.getSelectedSourceChapters().length, 1)
  assert.equal(api.getSelectedSourceChapters()[0].id, 'ch-single')

  // 4. Busy guard blocks double-submit
  const beforeFetchCount = fetchCalls.length
  api.setSourcesBusy(true, 'Busy')
  assert.equal(domMap.get('source-download-import-btn').disabled, true)
  await api.downloadAndImportSources()
  assert.equal(fetchCalls.length, beforeFetchCount)
  api.setSourcesBusy(false)
  assert.equal(domMap.get('source-download-import-btn').disabled, false)
})

test('panel.html includes translation route, local presets, Proxy tab label, and offline fallback controls', async () => {
  const html = await fs.readFile(PANEL_HTML_PATH, 'utf8')

  const requiredIds = [
    'colab-url-input',
    'colab-directive-input',
    'save-config-btn',
    'wire-koharu-btn',
    'proxy-status-text',
    'translate-route-select',
    'koharu-local-row',
    'koharu-local-model-select',
    'proxy-offline-fallback-row',
    'switch-koharu-local-btn',
    'proxy-route-select',
    'local-url-input',
    'preset-ollama-btn',
    'preset-lmstudio-btn',
    'local-model-input',
    'local-model-datalist',
    'detect-local-btn',
    'colab-model-input',
    'proxy-upstream-status',
  ]

  for (const id of requiredIds) {
    assert.equal(html.includes(`id="${id}"`), true, `expected panel.html to include id="${id}"`)
  }

  assert.equal(html.includes('data-tab="proxy"'), true)
  assert.equal(html.includes('>Proxy</button>'), true)
  assert.equal(html.includes('list="local-model-datalist"'), true)

  for (const route of ['local-first', 'local-only', 'colab-only', 'koharu-local']) {
    assert.equal(html.includes(`value="${route}"`), true, `expected route option "${route}"`)
  }
})

function makeMockElement(tag = 'div') {
  const classes = new Set()
  const listeners = new Map()
  return {
    tagName: tag.toUpperCase(),
    id: '',
    children: [],
    options: [],
    dataset: {},
    style: {},
    value: '',
    disabled: false,
    _textContent: '',
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (n, force) => {
        if (force === undefined) classes.has(n) ? classes.delete(n) : classes.add(n)
        else if (force) classes.add(n)
        else classes.delete(n)
      },
      contains: (n) => classes.has(n),
    },
    appendChild(child) {
      this.children.push(child)
      if (this.tagName === 'SELECT' && child.tagName === 'OPTION') {
        this.options.push(child)
      }
      return child
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) fn({ target: this })
    },
    get textContent() {
      return this._textContent
    },
    set textContent(v) {
      this._textContent = String(v)
      if (v === '') {
        this.children = []
        this.options = []
      }
    },
  }
}

async function loadTranslationProxyHarness(overrides = {}) {
  const src = await fs.readFile(PANEL_JS_PATH, 'utf8')
  const startMarker = '// --- Translation Target & Proxy Controls ---'
  const endMarker = '// --- End Translation Target & Proxy Controls ---'
  const startIdx = src.indexOf(startMarker)
  const endIdx = src.indexOf(endMarker)
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'Translation Target & Proxy Controls block present in panel.js')
  const block = src.slice(startIdx, endIdx)

  const domMap = new Map([
    ['translate-route-select', Object.assign(makeMockElement('select'), { value: 'local-first' })],
    ['proxy-route-select', Object.assign(makeMockElement('select'), { value: 'local-first' })],
    ['koharu-local-row', makeMockElement('label')],
    ['koharu-local-model-select', makeMockElement('select')],
    ['proxy-offline-fallback-row', makeMockElement('div')],
    ['switch-koharu-local-btn', makeMockElement('button')],
    ['local-url-input', makeMockElement('input')],
    ['local-model-input', makeMockElement('input')],
    ['local-model-datalist', makeMockElement('datalist')],
    ['local-model-chips', makeMockElement('div')],
    ['local-detect-hint', makeMockElement('div')],
    ['detect-local-btn', Object.assign(makeMockElement('button'), { textContent: 'Detect' })],
    ['proxy-koharu-local-summary', makeMockElement('div')],
    ['proxy-upstream-fields', makeMockElement('div')],
    ['colab-url-input', makeMockElement('input')],
    ['colab-model-input', makeMockElement('input')],
    ['colab-directive-input', makeMockElement('textarea')],
    ['agy-model-select', Object.assign(makeMockElement('select'), { value: 'gemini-3.8-flash' })],
    ['agy-thought-select', Object.assign(makeMockElement('select'), { value: 'low' })],
    ['proxy-status-text', makeMockElement('div')],
    ['proxy-upstream-status', makeMockElement('div')],
    ['director-progress-text', makeMockElement('div')],
  ])
  domMap.get('koharu-local-row').classList.add('hidden')
  domMap.get('proxy-offline-fallback-row').classList.add('hidden')
  domMap.get('local-model-chips').classList.add('hidden')
  domMap.get('local-detect-hint').classList.add('hidden')
  domMap.get('proxy-koharu-local-summary').classList.add('hidden')

  const state = overrides.state ?? { bridgeConfig: null, page: { id: 'p1' }, seriesSlug: 'test-series' }
  const statusCalls = []
  const progressCalls = []
  const syncCalls = []

  const factory = new Function(
    'state',
    'el',
    'document',
    'bridgeFetch',
    'hostRpc',
    'syncTranslationTargetViaHost',
    'prepareAndTranslateViaHost',
    'BRIDGE_ORIGIN',
    'setStatus',
    'setProgress',
    'syncHostSnapshot',
    'buildAnnotatedPagePayload',
    'cropPortraitFromPage',
    'requestDeleteConfirmation',
    'shouldSkipAutoPreparePage',
    'executeAgyResponse',
    `${block}
     return {
       loadConfigAndModels,
       populateKoharuLocalModels,
       refreshProxyStatus,
       applyTranslationRouteChange,
       applyKoharuLocalSelection,
       wireKoharuOpenAiCompatible,
       saveProxyAndDirectorConfig,
       applyLocalPreset,
       runPrepareScope,
     }`,
  )

  const api = factory(
    state,
    (id) => domMap.get(id) ?? null,
    { createElement: (tag) => makeMockElement(tag) },
    overrides.bridgeFetch ?? (async () => ({ ok: true, status: 200, json: async () => ({}) })),
    overrides.hostRpc ?? { invoke: async () => null },
    overrides.syncTranslationTargetViaHost ?? (async (args) => { syncCalls.push(args) }),
    overrides.prepareAndTranslateViaHost ?? (async () => ({ preparedPageIds: ['p1'], skippedPageIds: [] })),
    'http://127.0.0.1:17420',
    (text, offline) => statusCalls.push({ text, offline }),
    (text) => {
      progressCalls.push(text)
      const p = domMap.get('director-progress-text')
      if (p) p.textContent = text
    },
    async () => {},
    async () => null,
    async () => null,
    async () => true,
    () => false,
    async () => ({ appliedActions: [] }),
  )

  return { api, domMap, state, statusCalls, progressCalls, syncCalls }
}

test('panel.js populateKoharuLocalModels filters downloaded local GGUFs and delegates route sync', async () => {
  const rpcCalls = []
  const { api, domMap, state, syncCalls } = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: {
        translationRouteMode: 'local-first',
        koharuLocalModel: 'qwen-7b',
        koharuLocalQuantization: 'q4_k_m',
      },
    },
    bridgeFetch: async (url) => {
      if (url === '/api/config') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...state.bridgeConfig,
            translationRouteMode: 'koharu-local',
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ local: { models: [] } }) }
    },
    hostRpc: {
      invoke: async (method) => {
        rpcCalls.push(method)
        if (method === 'get_translation_models') {
          return [
            {
              provider: 'openai-compatible',
              model: 'remote-x',
              quantizations: [{ id: 'fp16', downloaded: true }],
            },
            {
              provider: 'local',
              model: 'qwen-7b',
              name: 'Qwen 7B',
              quantizations: [
                { id: 'q8_0', name: 'Q8_0', downloaded: false },
                { id: 'q4_k_m', name: 'Q4_K_M', downloaded: true },
              ],
            },
          ]
        }
        return null
      },
    },
  })

  await api.populateKoharuLocalModels()
  assert.equal(rpcCalls.includes('get_translation_models'), true)
  const sel = domMap.get('koharu-local-model-select')
  assert.equal(sel.options.length, 1)
  assert.equal(sel.options[0].value, 'qwen-7b::q4_k_m')
  assert.equal(sel.options[0].textContent, 'Qwen 7B (Q4_K_M)')
  assert.equal(sel.value, 'qwen-7b::q4_k_m')

  await api.applyTranslationRouteChange('koharu-local')
  assert.equal(domMap.get('translate-route-select').value, 'koharu-local')
  assert.equal(domMap.get('proxy-route-select').value, 'koharu-local')
  assert.equal(domMap.get('koharu-local-row').classList.contains('hidden'), false)
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0].config.translationRouteMode, 'koharu-local')

  await api.wireKoharuOpenAiCompatible()
  assert.equal(syncCalls.length, 2)
})

test('panel.js supports Ollama/LM Studio presets and /api/proxy/status model detection', async () => {
  let lastStatusUrl = ''
  const { api, domMap } = await loadTranslationProxyHarness({
    bridgeFetch: async (url) => {
      if (url.startsWith('/api/proxy/status')) {
        lastStatusUrl = url
        return {
          ok: true,
          status: 200,
          json: async () => ({
            routeMode: 'local-first',
            local: { reachable: true, models: ['qwen2.5:14b', 'sakura-14b'] },
            colab: { reachable: false, models: [] },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
  })

  api.applyLocalPreset('ollama')
  assert.equal(domMap.get('local-url-input').value, 'http://127.0.0.1:11434/v1')

  api.applyLocalPreset('lmstudio')
  assert.equal(domMap.get('local-url-input').value, 'http://127.0.0.1:1234/v1')

  await api.refreshProxyStatus({ autoFill: true })
  assert.equal(lastStatusUrl.includes('localBaseUrl=http%3A%2F%2F127.0.0.1%3A1234%2Fv1'), true)
  const datalist = domMap.get('local-model-datalist')
  assert.equal(datalist.children.length, 2)
  assert.equal(datalist.children[0].value, 'qwen2.5:14b')
  assert.equal(datalist.children[1].value, 'sakura-14b')
  assert.equal(domMap.get('local-model-input').value, 'qwen2.5:14b')
  assert.equal(domMap.get('proxy-upstream-status').textContent.includes('qwen2.5:14b'), true)
})

test('panel.js saveProxyAndDirectorConfig posts full config and renders error + message on failure', async () => {
  let postedBody = null
  let shouldFail = false
  const { api, domMap, state } = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: {
        translationRouteMode: 'local-first',
        koharuLocalModel: 'qwen-7b',
        koharuLocalQuantization: 'q4_k_m',
      },
    },
    bridgeFetch: async (url, init = {}) => {
      if (url === '/api/config' && init.method === 'POST') {
        postedBody = JSON.parse(init.body)
        if (shouldFail) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: 'INVALID_URL', message: 'localBaseUrl must be http(s)' }),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => postedBody,
        }
      }
      if (url === '/api/proxy/status') {
        return { ok: true, status: 200, json: async () => ({ local: { models: [] } }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
  })

  domMap.get('proxy-route-select').value = 'local-only'
  domMap.get('local-url-input').value = 'http://127.0.0.1:11434/v1'
  domMap.get('local-model-input').value = 'qwen2.5:14b'
  domMap.get('colab-url-input').value = 'https://demo.trycloudflare.com/v1'
  domMap.get('colab-model-input').value = 'colab-qwen'
  domMap.get('colab-directive-input').value = 'Thai uncensored'

  await api.saveProxyAndDirectorConfig()
  assert.equal(postedBody.translationRouteMode, 'local-only')
  assert.equal(postedBody.localBaseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(postedBody.localModelAlias, 'qwen2.5:14b')
  assert.equal(postedBody.colabBaseUrl, 'https://demo.trycloudflare.com/v1')
  assert.equal(postedBody.colabModelAlias, 'colab-qwen')
  assert.equal(postedBody.colabSystemDirective, 'Thai uncensored')
  assert.equal(state.bridgeConfig.localModelAlias, 'qwen2.5:14b')

  shouldFail = true
  await api.saveProxyAndDirectorConfig()
  const statusText = domMap.get('proxy-status-text').textContent
  assert.equal(statusText.includes('INVALID_URL'), true)
  assert.equal(statusText.includes('localBaseUrl must be http(s)'), true)
})

test('panel.js reveals #proxy-offline-fallback-row on NO_REACHABLE_UPSTREAM during prepare & translate', async () => {
  let receivedArgs = null
  const { api, domMap, progressCalls } = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: { translationRouteMode: 'local-only', localModelAlias: 'qwen2.5:14b' },
      page: { id: 'p1' },
      seriesSlug: 'test-series',
    },
    prepareAndTranslateViaHost: async (args) => {
      receivedArgs = args
      const err = new Error('Local LLM is offline. Start Ollama or switch to Koharu Local (GGUF).')
      err.code = 'NO_REACHABLE_UPSTREAM'
      throw err
    },
  })

  await assert.rejects(
    () => api.runPrepareScope(['p1'], true),
    (err) => err?.code === 'NO_REACHABLE_UPSTREAM',
  )
  assert.equal(receivedArgs.bridgeOrigin, 'http://127.0.0.1:17420')
  assert.equal(receivedArgs.bridgeConfig.translationRouteMode, 'local-only')
  assert.equal(domMap.get('proxy-offline-fallback-row').classList.contains('hidden'), false)
  assert.equal(
    progressCalls.some((m) => m.includes('Local LLM is offline')),
    true,
  )
})

test('panel.js applyTranslationRouteChange reverts selects and skips /api/config POST when host sync fails', async () => {
  let configPosted = false
  const { api, domMap, state } = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: { translationRouteMode: 'local-first' },
    },
    bridgeFetch: async (url, init = {}) => {
      if (url === '/api/config' && init.method === 'POST') {
        configPosted = true
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
    syncTranslationTargetViaHost: async () => {
      throw new Error('No downloaded Koharu local GGUF translation model found')
    },
  })

  await assert.rejects(() => api.applyTranslationRouteChange('koharu-local'), /No downloaded Koharu local GGUF/)
  assert.equal(configPosted, false)
  assert.equal(state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(domMap.get('translate-route-select').value, 'local-first')
  assert.equal(domMap.get('proxy-route-select').value, 'local-first')
})

test('panel.html Thai .help-tip tooltips exist and wide labels avoid right-edge-clipping .tip-left', async () => {
  const html = await fs.readFile(PANEL_HTML_PATH, 'utf8')

  assert.equal(html.includes('.help-tip::after'), true)
  assert.equal(html.includes('.help-tip.tip-right::after'), true)
  assert.equal(html.includes('max-width: calc(100vw - 56px);'), true)

  const tipMatches = [...html.matchAll(/<span class="field-label">([^<]+)<span class="([^"]*help-tip[^"]*)"[^>]*data-tip="([^"]+)"/g)]
  assert.ok(tipMatches.length >= 14, `expected at least 14 .help-tip badges, got ${tipMatches.length}`)

  const byLabel = new Map(tipMatches.map((m) => [m[1].trim(), { cls: m[2], tip: m[3] }]))
  const wideLabels = [
    '1. Auto Translate (AGY)',
    'Koharu Local Model (GGUF)',
    '2. Cut-Off Bubbles &amp; Move Text',
    'Translation Proxy &amp; Upstreams',
    'Modelfile System Directive',
    '1. Source URL or Search',
  ]
  for (const label of wideLabels) {
    const entry = byLabel.get(label)
    assert.ok(entry, `expected .help-tip for wide label "${label}"`)
    assert.equal(
      entry.cls.split(/\s+/).includes('tip-left'),
      false,
      `wide label "${label}" must not use .tip-left (clips off 430px drawer right edge)`,
    )
    assert.ok(entry.tip.length > 0)
  }

  for (const rightLabel of ['Thought Level', '2. Cut-Off Bubbles &amp; Move Text', 'Translation Proxy &amp; Upstreams']) {
    const entry = byLabel.get(rightLabel)
    assert.ok(entry, `expected .help-tip for "${rightLabel}"`)
    assert.equal(entry.cls.split(/\s+/).includes('tip-right'), true, `"${rightLabel}" should use .tip-right`)
  }
})

test('panel.js applyKoharuLocalSelection is atomic and both route/model handlers revert on POST /api/config failure', async () => {
  const src = await fs.readFile(PANEL_JS_PATH, 'utf8')
  assert.equal(src.includes('function pidForCrop'), false, 'dead pidForCrop helper should be removed')

  // 1. applyKoharuLocalSelection runs host sync BEFORE POST /api/config and reverts on host sync error
  const order = []
  let hostFail = true
  const h1 = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: {
        translationRouteMode: 'local-first',
        koharuLocalModel: 'old-model',
        koharuLocalQuantization: 'q4',
      },
    },
    syncTranslationTargetViaHost: async (args) => {
      order.push(`host:${args.config.translationRouteMode}:${args.config.koharuLocalModel ?? ''}`)
      if (hostFail) throw new Error('host sync rejected')
    },
    bridgeFetch: async (url, init = {}) => {
      if (url === '/api/config' && init.method === 'POST') {
        order.push('config:post')
        return { ok: false, status: 500, json: async () => ({ error: 'WRITE_FAIL', message: 'disk full' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
  })
  const localSel = h1.domMap.get('koharu-local-model-select')
  const optOld = makeMockElement('option')
  optOld.value = 'old-model::q4'
  const optNew = makeMockElement('option')
  optNew.value = 'new-model::q8'
  localSel.appendChild(optOld)
  localSel.appendChild(optNew)
  localSel.value = 'new-model::q8'

  await assert.rejects(() => h1.api.applyKoharuLocalSelection(), /host sync rejected/)
  assert.deepEqual(order, ['host:koharu-local:new-model'])
  assert.equal(h1.state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(h1.domMap.get('translate-route-select').value, 'local-first')
  assert.equal(localSel.value, 'old-model::q4')

  // 2. Host sync succeeds, POST /api/config returns !res.ok -> reverts UI, state, and host target
  order.length = 0
  hostFail = false
  localSel.value = 'new-model::q8'
  await assert.rejects(() => h1.api.applyKoharuLocalSelection(), /WRITE_FAIL: disk full/)
  assert.deepEqual(order, [
    'host:koharu-local:new-model',
    'config:post',
    'host:local-first:old-model',
  ])
  assert.equal(h1.state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(h1.domMap.get('translate-route-select').value, 'local-first')
  assert.equal(localSel.value, 'old-model::q4')

  // 3. applyTranslationRouteChange checks res.ok and reverts on POST /api/config failure
  order.length = 0
  h1.domMap.get('proxy-status-text').textContent = 'initial'
  await assert.rejects(() => h1.api.applyTranslationRouteChange('colab-only'), /WRITE_FAIL: disk full/)
  assert.equal(h1.state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(h1.domMap.get('translate-route-select').value, 'local-first')
  assert.equal(h1.domMap.get('proxy-route-select').value, 'local-first')
  assert.equal(h1.domMap.get('proxy-status-text').textContent, 'initial')
})

test('panel.js refreshProxyStatus guards out-of-order responses, avoids passive auto-fill, and passes colabBaseUrl', async () => {
  const seenUrls = []
  let resolveFirst
  let callCount = 0
  const { api, domMap } = await loadTranslationProxyHarness({
    bridgeFetch: async (url) => {
      seenUrls.push(url)
      callCount += 1
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirst = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({
                local: { reachable: true, models: ['stale-model'] },
                colab: { reachable: false, models: [] },
              }),
            })
        })
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          local: { reachable: true, models: ['fresh-model'] },
          colab: { reachable: true, models: [] },
        }),
      }
    },
  })

  domMap.get('local-url-input').value = 'http://127.0.0.1:11434/v1'
  domMap.get('colab-url-input').value = 'https://demo.trycloudflare.com/v1'
  domMap.get('local-model-input').value = ''

  // Start slow passive request #1, then fast passive request #2
  const p1 = api.refreshProxyStatus({ autoFill: false })
  const p2 = api.refreshProxyStatus({ autoFill: false })
  await p2
  resolveFirst()
  await p1

  assert.equal(seenUrls[0].includes('colabBaseUrl=https%3A%2F%2Fdemo.trycloudflare.com%2Fv1'), true)
  assert.equal(domMap.get('local-model-datalist').children.length, 1)
  assert.equal(domMap.get('local-model-datalist').children[0].value, 'fresh-model', 'stale earlier response must not overwrite newer result')
  assert.equal(domMap.get('local-model-input').value, '', 'passive refreshProxyStatus must not auto-fill empty #local-model-input')

  // Explicit autoFill: true fills empty #local-model-input
  await api.refreshProxyStatus({ autoFill: true })
  assert.equal(domMap.get('local-model-input').value, 'fresh-model')
})

test('panel.js refreshProxyStatus disables #detect-local-btn with Detecting... during probe and restores afterward', async () => {
  let resolveProbe
  const { api, domMap } = await loadTranslationProxyHarness({
    bridgeFetch: async (url) => {
      if (url.startsWith('/api/proxy/status')) {
        return new Promise((resolve) => {
          resolveProbe = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({ local: { reachable: true, models: ['qwen2.5:14b'] }, colab: { reachable: false } }),
            })
        })
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
  })

  const btn = domMap.get('detect-local-btn')
  const probePromise = api.refreshProxyStatus({ autoFill: true })
  assert.equal(btn.disabled, true)
  assert.equal(btn.textContent, 'Detecting...')
  resolveProbe()
  await probePromise
  assert.equal(btn.disabled, false)
  assert.equal(btn.textContent, 'Detect')
})

test('panel.js refreshProxyStatus renders #local-detect-hint with #detect-use-koharu-local-btn when local is offline and Koharu GGUF is downloaded', async () => {
  const { api, domMap, syncCalls } = await loadTranslationProxyHarness({
    state: { bridgeConfig: { translationRouteMode: 'local-first' } },
    bridgeFetch: async (url, init = {}) => {
      if (url.startsWith('/api/proxy/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ local: { reachable: false, models: [], error: 'ECONNREFUSED' }, colab: { reachable: false } }),
        }
      }
      if (url === '/api/config' && init.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ translationRouteMode: 'koharu-local', koharuLocalModel: 'gemma4-e4b-uncensored', koharuLocalQuantization: 'q4_k_m' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
    hostRpc: {
      invoke: async (method) => {
        if (method === 'get_translation_models') {
          return [
            {
              provider: 'local',
              model: 'gemma4-e4b-uncensored',
              name: 'Gemma 4 E4B Uncensored',
              quantizations: [{ id: 'q4_k_m', name: 'Q4_K_M', downloaded: true }],
            },
          ]
        }
        return null
      },
    },
  })

  await api.refreshProxyStatus({ autoFill: true })
  const hint = domMap.get('local-detect-hint')
  assert.equal(hint.classList.contains('hidden'), false)
  const useBtn = hint.children.find((ch) => ch.id === 'detect-use-koharu-local-btn')
  assert.ok(useBtn, 'expected #detect-use-koharu-local-btn inside #local-detect-hint')
  assert.equal(useBtn.textContent.includes('gemma4-e4b-uncensored'), true)

  useBtn.dispatch('click')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(domMap.get('proxy-route-select').value, 'koharu-local')
  assert.equal(domMap.get('proxy-koharu-local-summary').classList.contains('hidden'), false)
  assert.equal(domMap.get('proxy-upstream-fields').style.opacity, '0.55')
  assert.equal(syncCalls.some((c) => c.config?.translationRouteMode === 'koharu-local'), true)
})

test('panel.js applyTranslationRouteChange and applyKoharuLocalSelection roll back on POST /api/config network rejection', async () => {
  const syncHistory = []
  const { api, domMap, state } = await loadTranslationProxyHarness({
    state: {
      bridgeConfig: {
        translationRouteMode: 'local-first',
        koharuLocalModel: 'old-model',
        koharuLocalQuantization: 'q4',
      },
    },
    syncTranslationTargetViaHost: async (args) => {
      syncHistory.push(args.config.translationRouteMode)
    },
    bridgeFetch: async (url, init = {}) => {
      if (url === '/api/config' && init.method === 'POST') {
        throw new TypeError('Failed to fetch')
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
  })

  await assert.rejects(() => api.applyTranslationRouteChange('colab-only'), /Failed to fetch/)
  assert.equal(state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(domMap.get('translate-route-select').value, 'local-first')
  assert.equal(domMap.get('proxy-route-select').value, 'local-first')
  assert.deepEqual(syncHistory, ['colab-only', 'local-first'])

  syncHistory.length = 0
  const localSel = domMap.get('koharu-local-model-select')
  const optOld = Object.assign(makeMockElement('option'), { value: 'old-model::q4' })
  const optNew = Object.assign(makeMockElement('option'), { value: 'new-model::q8' })
  localSel.appendChild(optOld)
  localSel.appendChild(optNew)
  localSel.value = 'new-model::q8'

  await assert.rejects(() => api.applyKoharuLocalSelection(), /Failed to fetch/)
  assert.equal(state.bridgeConfig.translationRouteMode, 'local-first')
  assert.equal(domMap.get('translate-route-select').value, 'local-first')
  assert.equal(localSel.value, 'old-model::q4')
  assert.deepEqual(syncHistory, ['koharu-local', 'local-first'])
})

test('panel.js runPrepareScope(pageIds, true) hydrates state.bridgeConfig via GET /api/config when initially null', async () => {
  let receivedConfig = null
  const { api, state } = await loadTranslationProxyHarness({
    state: { bridgeConfig: null, page: { id: 'p1' }, seriesSlug: 'test-series' },
    bridgeFetch: async (url) => {
      if (url === '/api/config') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ translationRouteMode: 'koharu-local', koharuLocalModel: 'gemma4-e4b-uncensored' }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    },
    prepareAndTranslateViaHost: async (args) => {
      receivedConfig = args.bridgeConfig
      return { preparedPageIds: ['p1'], skippedPageIds: [] }
    },
  })

  await api.runPrepareScope(['p1'], true)
  assert.equal(state.bridgeConfig?.translationRouteMode, 'koharu-local')
  assert.equal(receivedConfig?.koharuLocalModel, 'gemma4-e4b-uncensored')
})

test('panel.js saveProxyAndDirectorConfig syncs Koharu translation target when host RPC is available', async () => {
  const { api, domMap, syncCalls } = await loadTranslationProxyHarness({
    state: { bridgeConfig: { translationRouteMode: 'local-first' } },
    bridgeFetch: async (url, init = {}) => {
      if (url === '/api/config' && init.method === 'POST') {
        return { ok: true, status: 200, json: async () => JSON.parse(init.body) }
      }
      return { ok: true, status: 200, json: async () => ({ local: { reachable: false, models: [] }, colab: { reachable: false } }) }
    },
  })

  domMap.get('proxy-route-select').value = 'local-only'
  await api.saveProxyAndDirectorConfig()
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0].config.translationRouteMode, 'local-only')
})

test('panel.html includes .tip-down CSS rule, card-header tip-down classes, #local-detect-hint, #proxy-koharu-local-summary, and #proxy-upstream-fields', async () => {
  const html = await fs.readFile(PANEL_HTML_PATH, 'utf8')
  assert.equal(html.includes('.help-tip.tip-down::after'), true)
  assert.equal(html.includes('id="local-detect-hint"'), true)
  assert.equal(html.includes('id="proxy-koharu-local-summary"'), true)
  assert.equal(html.includes('id="proxy-upstream-fields"'), true)
})
