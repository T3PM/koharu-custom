import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { startBridgeServer } from '../server.mjs'

function createMockDeps() {
  let config = {
    port: 0,
    colabBaseUrl: 'https://tunnel.trycloudflare.com/v1',
    colabApiKey: '',
    colabModelAlias: 'koharu-translator',
    colabContextBudgetTokens: 380,
    colabSystemDirective: '',
    agyDefaultModel: 'gemini-3.8-flash',
    agyDefaultThoughtLevel: 'low',
    acpMaxTurnsPerSession: 4,
  }
  let activeContext = null
  const seriesMap = new Map()
  const acpCalls = []
  const proxyCalls = []

  const deps = {
    isAllowedLoopbackOrigin(origin) {
      if (!origin) return true
      return /^https?:\/\/(localhost|127\.0\.0\.1|tauri\.localhost)(:\d+)?$/i.test(origin) || origin === 'tauri://localhost'
    },
    validateColabBaseUrl(raw) {
      if (!raw) return ''
      const u = new URL(raw)
      if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
        throw new Error('Only https or loopback http allowed')
      }
      return raw.replace(/\/+$/, '')
    },
    async loadBridgeConfig() {
      return { ...config }
    },
    async saveBridgeConfig(patch) {
      if (patch.colabBaseUrl !== undefined && patch.colabBaseUrl !== '') {
        deps.validateColabBaseUrl(patch.colabBaseUrl)
      }
      config = { ...config, ...patch }
      return { ...config }
    },
    seriesStore: {
      async listSeries() {
        return Array.from(seriesMap.values()).map((b) => b.series)
      },
      async ensureSeriesForProject(projectName, targetLanguage = 'th') {
        const slug = projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'series'
        if (!seriesMap.has(slug)) {
          seriesMap.set(slug, {
            series: { id: slug, name: projectName, slug, linkedProjects: [projectName], targetLanguage, updatedAt: new Date().toISOString() },
            cast: [],
            story: { rollingSynopsis: '', recentBeats: [], recentTranslatedLines: [], keyTerms: [] },
          })
        }
        return seriesMap.get(slug)
      },
      async getSeries(slug) {
        return seriesMap.get(slug) ?? null
      },
      async upsertCharacter(slug, input) {
        const bundle = seriesMap.get(slug)
        if (!bundle) throw new Error('Series not found')
        const idx = bundle.cast.findIndex((c) => c.id === input.id)
        const char = { id: input.id || 'c1', displayName: input.displayName, sourceNames: input.sourceNames || [], gender: input.gender || 'unspecified', ...input }
        if (idx >= 0) bundle.cast[idx] = char
        else bundle.cast.push(char)
        return char
      },
      async savePortraitBase64(slug, id, base64, options) {
        const bundle = seriesMap.get(slug)
        if (!bundle) throw new Error('Series not found')
        bundle.portraits = bundle.portraits || new Map()
        bundle.portraits.set(id, { mimeType: options?.mimeType || 'image/webp', base64 })
        return { saved: true, portraitPath: `portraits/${id}.webp` }
      },
      async readPortraitBase64(slug, id) {
        return seriesMap.get(slug)?.portraits?.get(id) ?? null
      },
      async mergeCharacters(slug, input) {
        return { merged: { id: input.intoCharacterId || input.fromCharacterId, displayName: input.resolvedDisplayName || 'Merged' }, removedId: input.intoCharacterId ? input.fromCharacterId : null }
      },
      async appendStoryBeat(slug, beat) {
        const bundle = seriesMap.get(slug)
        if (!bundle) throw new Error('Series not found')
        bundle.story.recentBeats.push(beat)
        return bundle.story
      },
      async updateStoryState(slug, patch) {
        const bundle = seriesMap.get(slug)
        if (!bundle) throw new Error('Series not found')
        bundle.story = { ...bundle.story, ...patch }
        return bundle.story
      },
    },
    acpClient: {
      async getModels() {
        return { models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }], configOptions: [], tier: 'pro' }
      },
      async runPrompt(input) {
        acpCalls.push(input)
        if (input.sessionScopeKey?.startsWith('seam:')) {
          return {
            text: JSON.stringify({
              reply: 'Seam stitched',
              repairs: [
                {
                  mergedSourceText: 'ありがとう',
                  keepOnPage: 'curr',
                  targetLayerId: 'c1',
                  removeLayerIds: [{ page: 'prev', layerId: 'p1' }],
                  reason: 'Bubble split at seam',
                },
              ],
            }),
            visionFallback: false,
            sessionId: 'sess-seam-1',
          }
        }
        return {
          text: JSON.stringify({
            reply: 'Page prepared',
            storyBeat: { summary: 'Aoi greets the protagonist.' },
            newCharacters: [],
            mergeSuggestions: [],
            actions: [{ type: 'set_balloon_shape', layerId: 'l1', shape: 'normal_speech' }],
          }),
          visionFallback: false,
          sessionId: 'sess-1',
        }
      },
    },
    prompts: {
      buildPreparePagePrompt(input) {
        return { systemInstruction: 'prepare sys', userText: `page:${input.page?.id ?? ''}` }
      },
      buildCommandChatPrompt(input) {
        return { systemInstruction: 'command sys', userText: input.instruction }
      },
      parseAgyResponse(raw) {
        return JSON.parse(raw)
      },
    },
    seamRepair: {
      buildSeamRepairPrompt(input) {
        return { systemInstruction: 'seam sys', userText: `${input.prevPageLabel}->${input.currPageLabel}` }
      },
      parseSeamRepairResponse(raw) {
        return JSON.parse(raw)
      },
    },
    colabProxy: {
      setActiveContext(snap) {
        activeContext = snap
      },
      getActiveContext() {
        return activeContext
      },
      async handleModelsRequest(req, res) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'koharu-translator' }] }))
      },
      async handleChatCompletions(req, res, bodyText) {
        proxyCalls.push(JSON.parse(bodyText))
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'cmpl-1', choices: [{ message: { role: 'assistant', content: 'สวัสดี' } }] }))
      },
    },
  }

  return { deps, acpCalls, proxyCalls }
}

test('server binds strictly to 127.0.0.1, blocks non-loopback Origin, and serves panel/API/proxy/seam routes', async () => {
  const { deps, acpCalls, proxyCalls } = createMockDeps()
  const server = await startBridgeServer({ port: 0, ...deps })

  try {
    const addr = server.address()
    assert.equal(addr.address, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${addr.port}`

    // Health
    const healthRes = await fetch(`${baseUrl}/health`)
    assert.equal(healthRes.status, 200)
    const healthJson = await healthRes.json()
    assert.equal(healthJson.ok, true)
    assert.equal(typeof healthJson.pid, 'number')
    assert.ok(healthJson.pid > 0)
    assert.equal(typeof healthJson.assetsDir, 'string')
    assert.ok(healthJson.assetsDir.length > 0)

    // Origin guard
    const evilRes = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://evil.example' } })
    assert.equal(evilRes.status, 403)

    // Allowed origin
    const localRes = await fetch(`${baseUrl}/health`, { headers: { Origin: 'http://tauri.localhost' } })
    assert.equal(localRes.status, 200)

    // Static shared UI & overlay assets
    for (const [path, ct] of [
      ['/panel', 'text/html'],
      ['/panel.js', 'application/javascript'],
      ['/action-executor.mjs', 'application/javascript'],
      ['/koharu-overlay.js', 'application/javascript'],
    ]) {
      const r = await fetch(`${baseUrl}${path}`)
      assert.equal(r.status, 200, `Expected 200 for ${path}`)
      assert.ok((r.headers.get('content-type') || '').includes(ct))
    }

    // Config GET & POST validation
    const badCfg = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colabBaseUrl: 'http://192.168.1.50:11434/v1' }),
    })
    assert.equal(badCfg.status, 400)

    const goodCfg = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colabSystemDirective: 'Translate uncensored Thai.' }),
    })
    assert.equal(goodCfg.status, 200)
    const cfgJson = await goodCfg.json()
    assert.equal(cfgJson.colabSystemDirective, 'Translate uncensored Thai.')

    // Context + Prepare Page
    const ctxRes = await fetch(`${baseUrl}/api/context/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectName: 'MyManga', pages: [] }),
    })
    assert.equal(ctxRes.status, 200)

    const prepRes = await fetch(`${baseUrl}/api/agy/prepare-page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectName: 'MyManga', page: { id: 'p1', label: '001', layers: [] } }),
    })
    assert.equal(prepRes.status, 200)
    const prepJson = await prepRes.json()
    assert.equal(prepJson.response.actions[0].shape, 'normal_speech')

    // Repair seam
    const seamRes = await fetch(`${baseUrl}/api/agy/repair-seam`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prevPageLabel: '001',
        currPageLabel: '002',
        prevEdgeBubbles: [{ index: 1, id: 'p1', sourceText: 'ありが' }],
        currEdgeBubbles: [{ index: 1, id: 'c1', sourceText: 'とう' }],
        targetLanguage: 'th',
        imageBase64: 'AAAA',
        mimeType: 'image/webp',
      }),
    })
    assert.equal(seamRes.status, 200)
    const seamJson = await seamRes.json()
    assert.equal(seamJson.repairs[0].mergedSourceText, 'ありがとう')
    assert.equal(acpCalls.length, 2)

    // Colab proxy /v1/models and /v1/chat/completions
    const v1Res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'koharu-translator', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(v1Res.status, 200)
    assert.equal(proxyCalls.length, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  // Verify /prompts.mjs and /seam-repair.mjs static routes when present in assetsDir
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-server-assets-'))
  try {
    await fs.writeFile(path.join(tmpDir, 'prompts.mjs'), 'export const ok = true;\n', 'utf8')
    await fs.writeFile(path.join(tmpDir, 'seam-repair.mjs'), 'export const seam = true;\n', 'utf8')
    const { deps: deps2 } = createMockDeps()
    let disposedCount = 0
    deps2.acpClient.dispose = async () => {
      disposedCount += 1
    }
    const srv2 = await startBridgeServer({
      port: 0,
      assetsDir: tmpDir,
      shutdownToken: 'test-shutdown-secret',
      exitOnShutdown: false,
      ...deps2,
    })
    try {
      const addr2 = srv2.address()
      const base2 = `http://127.0.0.1:${addr2.port}`
      const pRes = await fetch(`${base2}/prompts.mjs`)
      assert.equal(pRes.status, 200)
      assert.ok((pRes.headers.get('content-type') || '').includes('application/javascript'))
      const sRes = await fetch(`${base2}/seam-repair.mjs`)
      assert.equal(sRes.status, 200)

      // Verify frame-ancestors CSP on /panel and 400 on malformed JSON
      const badJsonRes = await fetch(`${base2}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      })
      assert.equal(badJsonRes.status, 400)

      await fs.writeFile(path.join(tmpDir, 'panel.html'), '<html><body>panel</body></html>', 'utf8')
      const panelHtmlRes = await fetch(`${base2}/panel`)
      assert.equal(panelHtmlRes.status, 200)
      assert.ok((panelHtmlRes.headers.get('content-security-policy') || '').includes('frame-ancestors'))

      // Verify /api/context/active merges partial single-page snapshots without wiping prior pages
      await fetch(`${base2}/api/context/active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: 'MergeProj',
          activePageId: 'p1',
          targetLanguage: 'th',
          pages: [
            { id: 'p1', layers: [{ id: 'l1' }] },
            { id: 'p2', layers: [{ id: 'l2' }] },
          ],
        }),
      })
      await fetch(`${base2}/api/context/active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: 'MergeProj',
          activePageId: 'p1',
          pages: [{ id: 'p1', layers: [{ id: 'l1-updated' }] }],
        }),
      })
      const ctxRes = await fetch(`${base2}/api/context/active`)
      const ctxData = await ctxRes.json()
      assert.equal(ctxData.pages.length, 2)
      assert.equal(ctxData.pages.find((p) => p.id === 'p2').layers[0].id, 'l2')
      assert.equal(ctxData.targetLanguage, 'th')

      // /api/shutdown rejects missing/wrong token and shuts down cleanly on valid token
      const badShutdown = await fetch(`${base2}/api/shutdown`, { method: 'POST' })
      assert.equal(badShutdown.status, 403)
      const closedPromise = new Promise((resolve) => srv2.once('close', resolve))
      const okShutdown = await fetch(`${base2}/api/shutdown`, {
        method: 'POST',
        headers: { 'x-koharu-shutdown-token': 'test-shutdown-secret' },
      })
      assert.equal(okShutdown.status, 200)
      await closedPromise
      assert.equal(disposedCount, 1)
    } finally {
      if (srv2.listening) {
        await new Promise((resolve) => srv2.close(resolve))
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('server exposes /api/sources/search, /api/sources/inspect, and /api/sources/download with validation and CORS', async () => {
  const { deps } = createMockDeps()
  const calls = { search: [], inspect: [], download: [] }
  deps.mangaDownloader = {
    async validateRemoteUrl(rawUrl) {
      const u = new URL(rawUrl)
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
        throw new Error('Blocked loopback host')
      }
      return u
    },
    async searchMangaDex(input) {
      calls.search.push(input)
      return [
        {
          id: 'md-1',
          source: 'mangadex',
          title: 'Solo Test',
          description: 'desc',
          coverUrl: 'https://uploads.mangadex.org/covers/md-1/cover.jpg',
          url: 'https://mangadex.org/title/md-1',
        },
      ]
    },
    async inspectSourceUrl(input) {
      calls.inspect.push(input)
      if (input.url.includes('redirect-ssrf')) {
        throw new Error('Blocked redirect to private IP')
      }
      if (input.url.includes('upstream-down')) {
        throw new Error('Upstream 503 Service Unavailable')
      }
      return {
        source: 'mangadex',
        title: 'Solo Test',
        coverUrl: null,
        url: input.url,
        chapters: [{ id: 'ch-1', number: '1', title: 'Ch 1', language: 'th', url: 'https://mangadex.org/chapter/ch-1', pageCount: 12 }],
      }
    },
    async downloadChaptersToStaging(input) {
      calls.download.push(input)
      return {
        stagingDir: '/tmp/koharu-downloads/solo-test-123',
        projectName: input.title,
        downloadedPages: 12,
        failedPages: 0,
        chapters: [{ label: 'Ch. 1', pageCount: 12 }],
      }
    },
  }

  const server = await startBridgeServer({ port: 0, ...deps })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    // Search: empty q -> 400
    const emptySearch = await fetch(`${baseUrl}/api/sources/search?q=%20%20`)
    assert.equal(emptySearch.status, 400)

    // Search: valid q & lang=all normalized to undefined, CORS preserved
    const okSearch = await fetch(`${baseUrl}/api/sources/search?q=Solo&lang=all`, {
      headers: { Origin: 'http://tauri.localhost' },
    })
    assert.equal(okSearch.status, 200)
    assert.equal(okSearch.headers.get('access-control-allow-origin'), 'http://tauri.localhost')
    const searchJson = await okSearch.json()
    assert.equal(searchJson.ok, true)
    assert.equal(searchJson.results.length, 1)
    assert.deepEqual(calls.search[0], { query: 'Solo', lang: undefined })

    // Search: explicit lang preserved
    await fetch(`${baseUrl}/api/sources/search?q=Solo&lang=th`)
    assert.deepEqual(calls.search[1], { query: 'Solo', lang: 'th' })

    // Inspect: missing url -> 400
    const missingInspect = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(missingInspect.status, 400)

    // Inspect: blocked loopback url -> 400
    const blockedInspect = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:8080/secret' }),
    })
    assert.equal(blockedInspect.status, 400)

    // Inspect: blocked redirect error from inspectSourceUrl -> 400
    const redirectBlockedInspect = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/redirect-ssrf' }),
    })
    assert.equal(redirectBlockedInspect.status, 400)

    // Inspect: unexpected upstream error -> 500
    const upstreamErrInspect = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/upstream-down' }),
    })
    assert.equal(upstreamErrInspect.status, 500)

    // Inspect: valid url -> 200
    const okInspect = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://mangadex.org/title/md-1', lang: 'th' }),
    })
    assert.equal(okInspect.status, 200)
    const inspectJson = await okInspect.json()
    assert.equal(inspectJson.ok, true)
    assert.equal(inspectJson.title, 'Solo Test')
    assert.equal(inspectJson.chapters.length, 1)

    // Download: invalid title or empty chapters -> 400
    const badDownload1 = await fetch(`${baseUrl}/api/sources/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', chapters: [{ id: 'ch-1' }] }),
    })
    assert.equal(badDownload1.status, 400)

    const badDownload2 = await fetch(`${baseUrl}/api/sources/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Solo Test', chapters: [] }),
    })
    assert.equal(badDownload2.status, 400)

    // Download: valid -> 200
    const okDownload = await fetch(`${baseUrl}/api/sources/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Solo Test', chapters: [{ id: 'ch-1', number: '1', title: 'Ch 1' }] }),
    })
    assert.equal(okDownload.status, 200)
    const dlJson = await okDownload.json()
    assert.equal(dlJson.ok, true)
    assert.equal(dlJson.stagingDir, '/tmp/koharu-downloads/solo-test-123')
    assert.equal(dlJson.downloadedPages, 12)
    assert.equal(calls.download.length, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }

  // Verify default lazy import('./manga-downloader.mjs') handles SSRF/protocol validation when no mock is provided
  const { deps: lazyDeps } = createMockDeps()
  const lazyServer = await startBridgeServer({ port: 0, ...lazyDeps })
  try {
    const addr = lazyServer.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const badProto = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'ftp://example.com/manga' }),
    })
    assert.equal(badProto.status, 400)
    const badIp = await fetch(`${baseUrl}/api/sources/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
    })
    assert.equal(badIp.status, 400)
  } finally {
    await new Promise((resolve) => lazyServer.close(resolve))
  }
})

test('server validates localBaseUrl and translationRouteMode on /api/config even with mock deps (configMod === null)', async () => {
  const { deps } = createMockDeps()
  const server = await startBridgeServer({ port: 0, ...deps })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    // Reject invalid localBaseUrl
    const badLocalRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ localBaseUrl: 'http://192.168.1.50:11434/v1' }),
    })
    assert.equal(badLocalRes.status, 400)
    const badLocalJson = await badLocalRes.json()
    assert.equal(badLocalJson.ok, false)
    assert.equal(badLocalJson.error, 'invalid_local_base_url')
    assert.equal(typeof badLocalJson.message, 'string')

    // Reject unknown translationRouteMode
    const badModeRes = await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ translationRouteMode: 'unknown-mode' }),
    })
    assert.equal(badModeRes.status, 400)
    const badModeJson = await badModeRes.json()
    assert.equal(badModeJson.ok, false)
    assert.equal(badModeJson.error, 'invalid_translation_route_mode')
    assert.equal(badModeJson.message, 'Invalid translationRouteMode')

    // Reject invalid colabBaseUrl with structured error
    const badColabRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colabBaseUrl: 'http://192.168.1.50:11434/v1' }),
    })
    assert.equal(badColabRes.status, 400)
    const badColabJson = await badColabRes.json()
    assert.equal(badColabJson.ok, false)
    assert.equal(badColabJson.error, 'invalid_colab_base_url')

    // Accept valid localBaseUrl + koharu-local + localRequestTimeoutMs
    const okRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localBaseUrl: 'http://127.0.0.1:1234/v1/',
        translationRouteMode: 'koharu-local',
        localRequestTimeoutMs: 45000,
      }),
    })
    assert.equal(okRes.status, 200)
    const okJson = await okRes.json()
    assert.equal(okJson.localBaseUrl, 'http://127.0.0.1:1234/v1')
    assert.equal(okJson.translationRouteMode, 'koharu-local')
    assert.equal(okJson.localRequestTimeoutMs, 45000)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('GET /api/proxy/status probes configured upstreams with fetchFn and skips fetchFn for invalid persisted URLs', async () => {
  const { deps } = createMockDeps()
  let currentCfg = {
    port: 0,
    translationRouteMode: 'local-first',
    localBaseUrl: 'http://127.0.0.1:11434/v1',
    localApiKey: 'local-secret',
    colabBaseUrl: '',
    colabApiKey: '',
  }
  deps.loadBridgeConfig = async () => ({ ...currentCfg })

  const fetchCalls = []
  const mockFetch = async (url, init) => {
    fetchCalls.push({ url, headers: init?.headers })
    return {
      ok: true,
      status: 200,
      async json() {
        return { data: [{ id: 'qwen2.5-7b' }, { id: 'llama3.2' }] }
      },
    }
  }

  const server = await startBridgeServer({ port: 0, ...deps, fetchFn: mockFetch })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    // 1. Valid local + unconfigured colab
    const res1 = await fetch(`${baseUrl}/api/proxy/status`)
    assert.equal(res1.status, 200)
    const json1 = await res1.json()
    assert.equal(json1.ok, true)
    assert.equal(json1.routeMode, 'local-first')
    assert.deepEqual(json1.local, {
      configured: true,
      reachable: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: ['qwen2.5-7b', 'llama3.2'],
      error: null,
    })
    assert.deepEqual(json1.colab, {
      configured: false,
      reachable: false,
      baseUrl: '',
      models: [],
      error: null,
    })
    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, 'http://127.0.0.1:11434/v1/models')
    assert.equal(fetchCalls[0].headers?.Authorization, 'Bearer local-secret')

    // 2. Persisted invalid URL must not invoke fetchFn
    fetchCalls.length = 0
    currentCfg = {
      ...currentCfg,
      translationRouteMode: 'colab-only',
      localBaseUrl: 'http://169.254.169.254/v1',
      colabBaseUrl: 'http://192.168.0.10:8000/v1',
    }
    const res2 = await fetch(`${baseUrl}/api/proxy/status`)
    assert.equal(res2.status, 200)
    const json2 = await res2.json()
    assert.equal(json2.ok, true)
    assert.equal(json2.routeMode, 'colab-only')
    assert.equal(json2.local.configured, true)
    assert.equal(json2.local.reachable, false)
    assert.equal(json2.local.baseUrl, 'http://169.254.169.254/v1')
    assert.deepEqual(json2.local.models, [])
    assert.ok(json2.local.error)
    assert.equal(json2.colab.configured, true)
    assert.equal(json2.colab.reachable, false)
    assert.deepEqual(json2.colab.models, [])
    assert.ok(json2.colab.error)
    assert.equal(fetchCalls.length, 0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('GET /api/proxy/status supports query overrides, blocks SSRF, prevents API key leak on cross-origin overrides, and falls back to Ollama /api/tags', async () => {
  const { deps } = createMockDeps()
  const currentCfg = {
    port: 0,
    translationRouteMode: 'local-first',
    localBaseUrl: 'http://127.0.0.1:11434/v1',
    localApiKey: 'persisted-local-key',
    colabBaseUrl: 'https://saved.trycloudflare.com/v1',
    colabApiKey: 'persisted-colab-key',
  }
  deps.loadBridgeConfig = async () => ({ ...currentCfg })

  const fetchCalls = []
  const mockFetch = async (url, init) => {
    fetchCalls.push({ url, headers: { ...(init?.headers ?? {}) } })
    if (url === 'http://127.0.0.1:1234/v1/models') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: [{ id: 'lmstudio-model' }] }
        },
      }
    }
    if (url === 'https://other.trycloudflare.com/v1/models') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: [{ id: 'other-colab-model' }] }
        },
      }
    }
    if (url === 'http://127.0.0.1:11434/v1/models') {
      return { ok: false, status: 404, async json() { return {} } }
    }
    if (url === 'http://127.0.0.1:11434/api/tags') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { models: [{ name: 'gemma4:e4b' }, { name: 'qwen2.5:7b' }] }
        },
      }
    }
    if (url === 'https://saved.trycloudflare.com/v1/models') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: [{ id: 'saved-colab-model' }] }
        },
      }
    }
    return { ok: false, status: 404, async json() { return {} } }
  }

  const server = await startBridgeServer({ port: 0, ...deps, fetchFn: mockFetch })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    // 1. Different-origin query overrides must NOT receive persisted API keys
    const overrideRes = await fetch(
      `${baseUrl}/api/proxy/status?localBaseUrl=${encodeURIComponent('http://127.0.0.1:1234/v1')}&colabBaseUrl=${encodeURIComponent('https://other.trycloudflare.com/v1')}`,
    )
    assert.equal(overrideRes.status, 200)
    const overrideJson = await overrideRes.json()
    assert.equal(overrideJson.local.reachable, true)
    assert.deepEqual(overrideJson.local.models, ['lmstudio-model'])
    assert.equal(overrideJson.colab.reachable, true)
    assert.deepEqual(overrideJson.colab.models, ['other-colab-model'])
    const localCall = fetchCalls.find((c) => c.url === 'http://127.0.0.1:1234/v1/models')
    const colabCall = fetchCalls.find((c) => c.url === 'https://other.trycloudflare.com/v1/models')
    assert.equal(localCall.headers.Authorization, undefined)
    assert.equal(colabCall.headers.Authorization, undefined)

    // 2. Same-origin override DOES forward persisted API key, and Ollama /api/tags fallback works
    fetchCalls.length = 0
    const sameOriginRes = await fetch(
      `${baseUrl}/api/proxy/status?localBaseUrl=${encodeURIComponent('http://127.0.0.1:11434/v1/')}&colabBaseUrl=${encodeURIComponent('https://saved.trycloudflare.com/v1/')}`,
    )
    assert.equal(sameOriginRes.status, 200)
    const sameOriginJson = await sameOriginRes.json()
    assert.equal(sameOriginJson.local.reachable, true)
    assert.deepEqual(sameOriginJson.local.models, ['gemma4:e4b', 'qwen2.5:7b'])
    assert.equal(sameOriginJson.colab.reachable, true)
    assert.deepEqual(sameOriginJson.colab.models, ['saved-colab-model'])
    const tagsCall = fetchCalls.find((c) => c.url === 'http://127.0.0.1:11434/api/tags')
    assert.ok(tagsCall)
    assert.equal(tagsCall.headers.Authorization, 'Bearer persisted-local-key')
    const savedColabCall = fetchCalls.find((c) => c.url === 'https://saved.trycloudflare.com/v1/models')
    assert.equal(savedColabCall.headers.Authorization, 'Bearer persisted-colab-key')

    // 3. SSRF query overrides (RFC1918 and IPv4-mapped IPv6) are rejected without calling fetchFn
    fetchCalls.length = 0
    const ssrfRes = await fetch(
      `${baseUrl}/api/proxy/status?localBaseUrl=${encodeURIComponent('https://[::ffff:169.254.169.254]/v1')}&colabBaseUrl=${encodeURIComponent('https://10.0.0.1/v1')}`,
    )
    assert.equal(ssrfRes.status, 200)
    const ssrfJson = await ssrfRes.json()
    assert.equal(ssrfJson.local.reachable, false)
    assert.ok(ssrfJson.local.error)
    assert.equal(ssrfJson.colab.reachable, false)
    assert.ok(ssrfJson.colab.error)
    assert.equal(fetchCalls.length, 0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('POST /api/shutdown handles multi-byte UTF-8 token length mismatch with 403 instead of 500', async () => {
  const { deps } = createMockDeps()
  // 'secret-ก' has UTF-16 length 8, UTF-8 byte length 10; 'secret-a' has UTF-16 length 8, UTF-8 byte length 8
  const server = await startBridgeServer({
    port: 0,
    shutdownToken: 'secret-ก',
    exitOnShutdown: false,
    ...deps,
  })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`
    const res = await fetch(`${baseUrl}/api/shutdown`, {
      method: 'POST',
      headers: { 'x-koharu-shutdown-token': 'secret-a' },
    })
    assert.equal(res.status, 403)
  } finally {
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve))
    }
  }
})

test('POST /api/config rejects non-object bodies and non-string endpoint URLs with 400, and proxy status passes redirect: error', async () => {
  const { deps } = createMockDeps()
  const fetchCalls = []
  const mockFetch = async (url, init) => {
    fetchCalls.push({ url, redirect: init?.redirect })
    if (url.endsWith('/models')) {
      return { ok: false, status: 404, async json() { return {} } }
    }
    if (url.endsWith('/api/tags')) {
      return { ok: true, status: 200, async json() { return { models: [{ name: 'gemma4:e4b' }] } } }
    }
    return { ok: false, status: 404, async json() { return {} } }
  }

  const server = await startBridgeServer({ port: 0, ...deps, fetchFn: mockFetch })
  try {
    const addr = server.address()
    const baseUrl = `http://127.0.0.1:${addr.port}`

    const nullBodyRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    })
    assert.equal(nullBodyRes.status, 400)
    const nullBodyJson = await nullBodyRes.json()
    assert.equal(nullBodyJson.ok, false)
    assert.equal(nullBodyJson.error, 'invalid_config_body')

    const arrayBodyRes = await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '[]',
    })
    assert.equal(arrayBodyRes.status, 400)
    assert.equal((await arrayBodyRes.json()).error, 'invalid_config_body')

    const nonStringLocalRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ localBaseUrl: 123 }),
    })
    assert.equal(nonStringLocalRes.status, 400)
    assert.equal((await nonStringLocalRes.json()).error, 'invalid_local_base_url')

    const nonStringColabRes = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colabBaseUrl: 456 }),
    })
    assert.equal(nonStringColabRes.status, 400)
    assert.equal((await nonStringColabRes.json()).error, 'invalid_colab_base_url')

    const statusRes = await fetch(
      `${baseUrl}/api/proxy/status?localBaseUrl=${encodeURIComponent('http://127.0.0.1:11434/v1')}&colabBaseUrl=`,
    )
    assert.equal(statusRes.status, 200)
    assert.equal(fetchCalls.length, 2)
    assert.equal(fetchCalls[0].url, 'http://127.0.0.1:11434/v1/models')
    assert.equal(fetchCalls[0].redirect, 'error')
    assert.equal(fetchCalls[1].url, 'http://127.0.0.1:11434/api/tags')
    assert.equal(fetchCalls[1].redirect, 'error')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
