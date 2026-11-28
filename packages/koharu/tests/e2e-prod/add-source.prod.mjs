import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const KOHARU_DIR = path.resolve(__dirname, '..', '..')
const OUT_DIR = path.join(KOHARU_DIR, 'out')

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
}

function createValidPngBuffer() {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ])
}

function createValidJpegBuffer() {
  return Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIgDwFH/2Q==',
    'base64',
  )
}

function createValidWebpBuffer() {
  return Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
    0x10, 0x88, 0x88, 0x08, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
  ])
}

async function startStaticOutServer() {
  const outRoot = path.resolve(OUT_DIR)
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const rawPath = decodeURIComponent(reqUrl.pathname)
      if (rawPath.includes('\0')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      const relative = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '')
      let candidate = path.resolve(outRoot, relative)
      if (candidate !== outRoot && !candidate.startsWith(outRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      let stat
      try {
        stat = await fs.stat(candidate)
        if (stat.isDirectory()) {
          candidate = path.join(candidate, 'index.html')
          stat = await fs.stat(candidate)
        }
      } catch {
        if (!path.extname(candidate)) {
          const htmlFallback = `${candidate}.html`
          try {
            stat = await fs.stat(htmlFallback)
            candidate = htmlFallback
          } catch {
            stat = null
          }
        } else {
          stat = null
        }
      }

      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      const ext = path.extname(candidate).toLowerCase()
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream'
      const body = await fs.readFile(candidate)
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-store',
      })
      res.end(body)
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(error instanceof Error ? error.message : 'Static server error')
    }
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object', 'Failed to bind static server')
  return {
    server,
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function startMockSourceServer() {
  const pngBuf = createValidPngBuffer()
  const jpgBuf = createValidJpegBuffer()
  const webpBuf = createValidWebpBuffer()

  const buildCatalog = (baseUrl) => [
    {
      id: 'manga-alpha',
      title: 'Koharu Prod Chronicles',
      altTitles: ['小春プロダクション'],
      author: 'A. Sato',
      description: 'Production build fixture manga series.',
      languages: ['ja', 'en'],
      chapters: [
        {
          id: 'ch-alpha-1',
          chapterNumber: '1',
          volume: '1',
          title: 'First Bloom',
          language: 'ja',
          publishedAt: '2026-01-01T00:00:00Z',
          pages: [
            { index: 0, url: `${baseUrl}/images/page-1.png`, mimeTypeHint: 'image/png' },
            { index: 1, url: `${baseUrl}/images/page-2.jpg`, mimeTypeHint: 'image/jpeg' },
            { index: 2, url: `${baseUrl}/images/page-3.webp`, mimeTypeHint: 'image/webp' },
          ],
        },
        {
          id: 'ch-alpha-2',
          chapterNumber: '2',
          volume: '1',
          title: 'Lantern Street',
          language: 'en',
          publishedAt: '2026-01-05T00:00:00Z',
          pages: [
            { index: 0, url: `${baseUrl}/images/page-1.png`, mimeTypeHint: 'image/png' },
            { index: 1, url: `${baseUrl}/images/page-2.jpg`, mimeTypeHint: 'image/jpeg' },
          ],
        },
      ],
    },
    {
      id: 'manga-beta',
      title: 'Atelier Midnight',
      altTitles: ['深夜のアトリエ'],
      author: 'M. Takahashi',
      description: 'Second fixture manga for search filtering.',
      languages: ['ja'],
      chapters: [
        {
          id: 'ch-beta-1',
          chapterNumber: '1',
          title: 'Moonlit Canvas',
          language: 'ja',
          publishedAt: '2026-02-01T00:00:00Z',
          pages: [{ index: 0, url: `${baseUrl}/images/page-3.webp`, mimeTypeHint: 'image/webp' }],
        },
      ],
    },
  ]

  let baseUrl = ''
  const server = http.createServer((req, res) => {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*',
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders)
      res.end()
      return
    }

    const parsed = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1')
    const pathname = parsed.pathname
    const catalog = buildCatalog(baseUrl)

    const sendJson = (status, data) => {
      const payload = JSON.stringify(data)
      res.writeHead(status, {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
      })
      res.end(payload)
    }

    if (pathname === '/error/404') {
      sendJson(404, { error: 'Fixture Not Found' })
      return
    }
    if (pathname === '/error/500') {
      sendJson(500, { error: 'Fixture Internal Server Error' })
      return
    }
    if (pathname === '/error/malformed.json') {
      res.writeHead(200, {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
      })
      res.end('{bad json')
      return
    }
    if (pathname === '/error/corrupt-image.png') {
      res.writeHead(200, {
        ...corsHeaders,
        'Content-Type': 'image/png',
      })
      res.end('NOT_A_VALID_PNG_IMAGE')
      return
    }

    if (pathname.startsWith('/images/') || pathname.startsWith('/data/')) {
      if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'image/jpeg' })
        res.end(jpgBuf)
        return
      }
      if (pathname.endsWith('.webp')) {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'image/webp' })
        res.end(webpBuf)
        return
      }
      res.writeHead(200, { ...corsHeaders, 'Content-Type': 'image/png' })
      res.end(pngBuf)
      return
    }

    if (pathname === '/feed.json' || pathname === '/') {
      sendJson(200, {
        id: 'local-mock-feed',
        name: 'Local Mock Manga Feed',
        manga: catalog,
      })
      return
    }

    if (pathname === '/popular' || pathname === '/search') {
      const q = (parsed.searchParams.get('q') ?? parsed.searchParams.get('query') ?? '')
        .trim()
        .toLowerCase()
      const filtered = q
        ? catalog.filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              m.altTitles.some((a) => a.toLowerCase().includes(q)),
          )
        : catalog
      sendJson(200, { manga: filtered })
      return
    }

    const restChaptersMatch = pathname.match(/^\/manga\/([^/]+)\/chapters$/)
    if (restChaptersMatch) {
      const mangaId = decodeURIComponent(restChaptersMatch[1])
      const manga = catalog.find((m) => m.id === mangaId)
      sendJson(200, { chapters: manga ? manga.chapters : [] })
      return
    }

    const restPagesMatch = pathname.match(/^\/chapter\/([^/]+)\/pages$/)
    if (restPagesMatch) {
      const chId = decodeURIComponent(restPagesMatch[1])
      const ch = catalog.flatMap((m) => m.chapters).find((c) => c.id === chId)
      sendJson(200, { pages: ch ? ch.pages : [] })
      return
    }

    if (pathname === '/manga') {
      const q = (parsed.searchParams.get('title') ?? '').trim().toLowerCase()
      const filtered = q
        ? catalog.filter((m) => m.title.toLowerCase().includes(q))
        : catalog
      sendJson(200, {
        result: 'ok',
        response: 'collection',
        data: filtered.map((m) => ({
          id: m.id,
          type: 'manga',
          attributes: {
            title: { en: m.title },
            altTitles: m.altTitles.map((t) => ({ ja: t })),
            description: { en: m.description },
            availableTranslatedLanguages: m.languages,
          },
          relationships: [{ id: `author-${m.id}`, type: 'author', attributes: { name: m.author } }],
        })),
        limit: 25,
        offset: 0,
        total: filtered.length,
      })
      return
    }

    const mdFeedMatch = pathname.match(/^\/manga\/([^/]+)\/feed$/)
    if (mdFeedMatch) {
      const mangaId = decodeURIComponent(mdFeedMatch[1])
      const manga = catalog.find((m) => m.id === mangaId)
      const data = (manga?.chapters ?? []).map((ch) => ({
        id: ch.id,
        type: 'chapter',
        attributes: {
          volume: ch.volume ?? null,
          chapter: ch.chapterNumber,
          title: ch.title ?? null,
          translatedLanguage: ch.language,
          pages: ch.pages.length,
          publishAt: ch.publishedAt,
        },
      }))
      sendJson(200, { result: 'ok', response: 'collection', data, limit: 100, offset: 0, total: data.length })
      return
    }

    const mdAtHomeMatch = pathname.match(/^\/at-home\/server\/([^/]+)$/)
    if (mdAtHomeMatch) {
      const chId = decodeURIComponent(mdAtHomeMatch[1])
      const ch = catalog.flatMap((m) => m.chapters).find((c) => c.id === chId)
      if (!ch) {
        sendJson(404, { result: 'error', errors: [{ status: 404, detail: 'Not found' }] })
        return
      }
      sendJson(200, {
        result: 'ok',
        baseUrl,
        chapter: {
          hash: chId,
          data: ch.pages.map((_p, idx) => `page-${idx + 1}.png`),
          dataSaver: ch.pages.map((_p, idx) => `page-${idx + 1}.png`),
        },
      })
      return
    }

    sendJson(404, { error: `Unknown mock route: ${pathname}` })
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object', 'Failed to bind mock source server')
  baseUrl = `http://127.0.0.1:${address.port}`
  return {
    server,
    port: address.port,
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function launchBrowser() {
  const channels = process.env.PLAYWRIGHT_CHANNEL
    ? [process.env.PLAYWRIGHT_CHANNEL]
    : ['msedge', 'chrome']

  let lastError
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, headless: true })
    } catch (error) {
      lastError = error
    }
  }
  try {
    return await chromium.launch({ headless: true })
  } catch (error) {
    throw lastError ?? error
  }
}

function buildTauriInitScript() {
  return ({ initProject, initPages, initPageDetail, thumbBytes }) => {
    const callbacks = new Map()
    const channelSeq = new Map()
    let nextId = 100
    let onProjectChannelId = null

    const state = {
      project: initProject,
      projects: initProject ? [{ name: initProject.name, path: `/workspaces/${initProject.name}.khrproj` }] : [],
      pages: initPages,
      pageDetails: initPageDetail ? { [initPageDetail.id]: initPageDetail } : {},
      invoked: [],
      processCalls: [],
      translationCalls: [],
    }

    const defaultStartupState = {
      preferences: {
        pipeline: {
          detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
          ocr: { model: 'paddleocr-vl-1.6' },
          translation: {
            model: { provider: 'local', model: null },
            generation: {},
            target_language: 'en',
            instructions: null,
          },
          inpainting: { model: 'lama' },
          processor: {},
          ocr_options: {},
          export_options: {},
          hardware_options: {},
        },
        providers: { entries: [] },
        typesetting: { font_families: ['Wild Words'], font_size: 20, font_weight: 400 },
        languages: [{ tag: 'en', name: 'English' }, { tag: 'ja', name: 'Japanese' }],
      },
      jobs: [],
      canvas: {
        page: null,
        revision: null,
        generation: 0,
        size: [0, 0],
        element_frames: [],
      },
    }

    function parseChannelId(val) {
      if (typeof val === 'string' && val.startsWith('__CHANNEL__:')) {
        return Number(val.slice('__CHANNEL__:'.length))
      }
      if (val && typeof val === 'object' && typeof val.id === 'number') {
        return val.id
      }
      return null
    }

    function emitChannel(channelId, message) {
      if (channelId == null) return
      const fn = callbacks.get(channelId)
      if (!fn) return
      const idx = channelSeq.get(channelId) ?? 0
      channelSeq.set(channelId, idx + 1)
      fn({ index: idx, message })
    }

    window.__KOHARU_TEST_HARNESS__ = state

    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(_event, id) {
        callbacks.delete(id)
      },
    }

    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' },
      },
      convertFileSrc(filePath, protocol = 'asset') {
        return `http://${protocol}.localhost/${encodeURIComponent(filePath)}`
      },
      transformCallback(callback, once = false) {
        const id = ++nextId
        callbacks.set(id, (data) => {
          if (once) callbacks.delete(id)
          return callback(data)
        })
        return id
      },
      unregisterCallback(id) {
        callbacks.delete(id)
      },
      runCallback(id, data) {
        const fn = callbacks.get(id)
        if (fn) fn(data)
      },
      async invoke(cmd, args = {}) {
        state.invoked.push({ cmd, args })
        switch (cmd) {
          case 'subscribe':
            onProjectChannelId = parseChannelId(args.onProject)
            return defaultStartupState
          case 'get_translation_models':
            return []
          case 'get_preferences':
            return defaultStartupState.preferences
          case 'get_project':
            return state.project
          case 'list_projects':
            return state.projects
          case 'create_project': {
            const name = args.name || 'New Project'
            state.project = {
              name,
              revision: 1,
              active_page: state.pages[0]?.id ?? null,
              can_undo: false,
              can_redo: false,
            }
            if (!state.projects.some((p) => p.name === name)) {
              state.projects.push({ name, path: `/workspaces/${name}.khrproj` })
            }
            emitChannel(onProjectChannelId, state.project)
            return null
          }
          case 'open_project': {
            const pPath = args.path || ''
            const found = state.projects.find((p) => p.path === pPath)
            state.project = {
              name: found?.name ?? 'Opened Project',
              revision: 1,
              active_page: state.pages[0]?.id ?? null,
              can_undo: false,
              can_redo: false,
            }
            emitChannel(onProjectChannelId, state.project)
            return null
          }
          case 'close_project':
            state.project = null
            state.pages = []
            emitChannel(onProjectChannelId, null)
            return null
          case 'delete_project':
            state.projects = state.projects.filter((p) => p.path !== args.path)
            return null
          case 'get_pages':
            return state.pages
          case 'get_page': {
            const activeId = state.project?.active_page ?? state.pages[0]?.id
            return activeId ? (state.pageDetails[activeId] ?? null) : null
          }
          case 'select_page': {
            const pageId = args.page
            if (state.project) state.project.active_page = pageId
            const detail = state.pageDetails[pageId] ?? {
              id: pageId,
              label: pageId,
              size: { width: 1000, height: 1400 },
              layers: [],
              regions: [],
            }
            return { project: state.project, page: detail }
          }
          case 'set_page_chapter':
            state.pages = state.pages.map((p) =>
              p.id === args.page ? { ...p, chapter: args.chapter ?? null } : p,
            )
            return null
          case 'get_thumbnail':
            return thumbBytes
          case 'get_glossary':
            return {
              revision: 1,
              enabled: true,
              stale: false,
              sourceLanguage: 'ja',
              targetLanguage: 'en',
              savedSourceFingerprint: null,
              currentSourceFingerprint: 'fp-0',
              entries: [],
            }
          case 'get_fonts':
            return []
          case 'get_font_preview':
            return []
          case 'get_agent_status':
            return { account: null, models: [], config: { model: null, reasoning: 'medium' }, running: null }
          case 'prepare_canvas_page':
            return null
          case 'process':
            state.processCalls.push(args)
            return `job_${state.processCalls.length}`
          case 'set_translation':
            state.translationCalls.push(args)
            return null
          case 'plugin:window|is_maximized':
            return false
          case 'plugin:window|minimize':
          case 'plugin:window|toggle_maximize':
          case 'plugin:window|close':
          case 'plugin:window|start_resize_dragging':
          case 'plugin:event|unlisten':
          case 'plugin:updater|check':
          case 'plugin:opener|open_url':
          case 'plugin:process|restart':
            return null
          case 'plugin:event|listen':
            return args.handler ?? 1
          case 'plugin:app|version':
            return '0.83.5'
          default:
            return null
        }
      },
    }
  }
}

async function verifyInfra(staticSrv, mockSrv) {
  // 1. Verify static server routes, wasm MIME, and path traversal guard
  const indexRes = await fetch(`${staticSrv.baseUrl}/`)
  assert.equal(indexRes.status, 200)
  const indexHtml = await indexRes.text()
  assert(indexHtml.includes('Koharu') || indexHtml.includes('__next'), 'index.html should be Koharu export')

  const traversalRes = await fetch(`${staticSrv.baseUrl}/../package.json`)
  assert(traversalRes.status === 403 || traversalRes.status === 404, 'Path traversal must be blocked')

  const mediaDir = path.join(OUT_DIR, '_next', 'static', 'media')
  const mediaFiles = await fs.readdir(mediaDir)
  const wasmFile = mediaFiles.find((f) => f.endsWith('.wasm'))
  assert(wasmFile, 'Expected compiled wasm asset in out/_next/static/media')
  const wasmRes = await fetch(`${staticSrv.baseUrl}/_next/static/media/${wasmFile}`)
  assert.equal(wasmRes.status, 200)
  assert.equal(wasmRes.headers.get('content-type'), 'application/wasm')

  // 2. Verify mock manga-source server CORS, JSON feeds, magic-byte images, and error routes
  const preflightRes = await fetch(`${mockSrv.baseUrl}/feed.json`, { method: 'OPTIONS' })
  assert.equal(preflightRes.status, 204)
  assert.equal(preflightRes.headers.get('access-control-allow-origin'), '*')

  const feedRes = await fetch(`${mockSrv.baseUrl}/feed.json`)
  assert.equal(feedRes.status, 200)
  assert.equal(feedRes.headers.get('access-control-allow-origin'), '*')
  const feedData = await feedRes.json()
  assert(Array.isArray(feedData.manga) && feedData.manga.length >= 2)

  const mdMangaRes = await fetch(`${mockSrv.baseUrl}/manga?title=Koharu`)
  assert.equal(mdMangaRes.status, 200)
  const mdMangaData = await mdMangaRes.json()
  assert.equal(mdMangaData.result, 'ok')
  assert(mdMangaData.data.length >= 1)

  const pngBytes = new Uint8Array(await (await fetch(`${mockSrv.baseUrl}/images/page-1.png`)).arrayBuffer())
  assert.deepEqual(Array.from(pngBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47])

  const jpgBytes = new Uint8Array(await (await fetch(`${mockSrv.baseUrl}/images/page-2.jpg`)).arrayBuffer())
  assert.deepEqual(Array.from(jpgBytes.slice(0, 3)), [0xff, 0xd8, 0xff])

  const webpBytes = new Uint8Array(await (await fetch(`${mockSrv.baseUrl}/images/page-3.webp`)).arrayBuffer())
  assert.equal(Buffer.from(webpBytes.slice(0, 4)).toString('ascii'), 'RIFF')
  assert.equal(Buffer.from(webpBytes.slice(8, 12)).toString('ascii'), 'WEBP')

  assert.equal((await fetch(`${mockSrv.baseUrl}/error/404`)).status, 404)
  assert.equal((await fetch(`${mockSrv.baseUrl}/error/500`)).status, 500)
  const corruptText = await (await fetch(`${mockSrv.baseUrl}/error/corrupt-image.png`)).text()
  assert.equal(corruptText, 'NOT_A_VALID_PNG_IMAGE')

  // 3. Boot StartView and Editor in headless browser with zero console/page/HTTP errors
  const browser = await launchBrowser()
  try {
    // StartView boot
    {
      const context = await browser.newContext()
      const page = await context.newPage()
      const consoleErrors = []
      const pageErrors = []
      const httpErrors = []

      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      page.on('pageerror', (err) => pageErrors.push(err.message))
      page.on('response', (res) => {
        if (res.url().startsWith(staticSrv.baseUrl) && res.status() >= 400) {
          httpErrors.push(`${res.status()} ${res.url()}`)
        }
      })

      await page.addInitScript(buildTauriInitScript(), {
        initProject: null,
        initPages: [],
        initPageDetail: null,
        thumbBytes: Array.from(createValidWebpBuffer()),
      })

      await page.route('https://api.mangadex.org/**', async (route) => {
        const reqUrl = new URL(route.request().url())
        const proxied = await fetch(`${mockSrv.baseUrl}${reqUrl.pathname}${reqUrl.search}`)
        const body = Buffer.from(await proxied.arrayBuffer())
        await route.fulfill({
          status: proxied.status,
          contentType: proxied.headers.get('content-type') ?? 'application/json; charset=utf-8',
          body,
        })
      })

      await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' })
      await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor({ state: 'visible', timeout: 15000 })

      assert.deepEqual(consoleErrors, [], `StartView console errors: ${consoleErrors.join('; ')}`)
      assert.deepEqual(pageErrors, [], `StartView page errors: ${pageErrors.join('; ')}`)
      assert.deepEqual(httpErrors, [], `StartView HTTP errors: ${httpErrors.join('; ')}`)
      await context.close()
    }

    // Editor boot
    {
      const context = await browser.newContext()
      const page = await context.newPage()
      const consoleErrors = []
      const pageErrors = []
      const httpErrors = []

      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      page.on('pageerror', (err) => pageErrors.push(err.message))
      page.on('response', (res) => {
        if (res.url().startsWith(staticSrv.baseUrl) && res.status() >= 400) {
          httpErrors.push(`${res.status()} ${res.url()}`)
        }
      })

      await page.addInitScript(buildTauriInitScript(), {
        initProject: {
          name: 'Prod Boot Check',
          revision: 1,
          active_page: 'p1',
          can_undo: false,
          can_redo: false,
        },
        initPages: [
          {
            id: 'p1',
            label: 'Page 1',
            size: { width: 1000, height: 1400 },
            source_asset: 'a1',
            layer_count: 0,
            chapter: 'Chapter 1',
          },
        ],
        initPageDetail: {
          id: 'p1',
          label: 'Page 1',
          size: { width: 1000, height: 1400 },
          layers: [],
          regions: [],
        },
        thumbBytes: Array.from(createValidWebpBuffer()),
      })

      await page.route('https://api.mangadex.org/**', async (route) => {
        const reqUrl = new URL(route.request().url())
        const proxied = await fetch(`${mockSrv.baseUrl}${reqUrl.pathname}${reqUrl.search}`)
        const body = Buffer.from(await proxied.arrayBuffer())
        await route.fulfill({
          status: proxied.status,
          contentType: proxied.headers.get('content-type') ?? 'application/json; charset=utf-8',
          body,
        })
      })

      await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' })
      await page.getByRole('button', { name: 'Run processing' }).waitFor({ state: 'visible', timeout: 15000 })

      assert.deepEqual(consoleErrors, [], `Editor console errors: ${consoleErrors.join('; ')}`)
      assert.deepEqual(pageErrors, [], `Editor page errors: ${pageErrors.join('; ')}`)
      assert.deepEqual(httpErrors, [], `Editor HTTP errors: ${httpErrors.join('; ')}`)
      await context.close()
    }
  } finally {
    await browser.close()
  }

  console.log(
    JSON.stringify({
      status: 'PASS',
      mode: 'verify-infra',
      staticBaseUrl: staticSrv.baseUrl,
      mockSourceUrl: mockSrv.baseUrl,
      checks: ['static-out', 'wasm-mime', 'path-traversal', 'cors-preflight', 'magic-bytes', 'start-view-boot', 'editor-boot'],
    }),
  )
}

async function runFullProdE2E(staticSrv, mockSrv) {
  const browser = await launchBrowser()
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    const consoleErrors = []
    const pageErrors = []
    const staticHttpErrors = []

    let allowExpectedMockHttpError = false
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (allowExpectedMockHttpError && text.includes('Failed to load resource')) {
          return
        }
        consoleErrors.push(text)
      }
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('response', (res) => {
      if (res.url().startsWith(staticSrv.baseUrl) && res.status() >= 400) {
        staticHttpErrors.push(`${res.status()} ${res.url()}`)
      }
    })

    await page.addInitScript(buildTauriInitScript(), {
      initProject: null,
      initPages: [],
      initPageDetail: null,
      thumbBytes: Array.from(createValidWebpBuffer()),
    })

    await page.route('https://api.mangadex.org/**', async (route) => {
      const reqUrl = new URL(route.request().url())
      const proxied = await fetch(`${mockSrv.baseUrl}${reqUrl.pathname}${reqUrl.search}`)
      const body = Buffer.from(await proxied.arrayBuffer())
      await route.fulfill({
        status: proxied.status,
        contentType: proxied.headers.get('content-type') ?? 'application/json; charset=utf-8',
        body,
      })
    })

    await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' })
    await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor({ state: 'visible', timeout: 15000 })

    // 1. Open Add Source from StartView
    const addSourceBtn = page.getByRole('button', { name: /add source/i })
    await addSourceBtn.click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor({ state: 'visible', timeout: 10000 })

    // 2. Verify error handling on failing 500 source endpoint, then recover with healthy feed
    const customBtn = dialog.getByRole('button', { name: /add custom source|custom source|new source/i })
    if (await customBtn.count()) {
      await customBtn.first().click()
    }
    const urlInput = dialog.getByPlaceholder(/https?:\/\/|url|feed/i).first()
    const nameInput = dialog.getByPlaceholder(/source name|name/i)
    const saveSourceBtn = dialog.getByRole('button', { name: /add source|save source|add feed|connect|save/i }).first()

    allowExpectedMockHttpError = true
    await urlInput.fill(`${mockSrv.baseUrl}/error/500`)
    if (await nameInput.count()) {
      await nameInput.first().fill('Broken Mock Source')
    }
    await saveSourceBtn.click()
    await dialog.getByRole('alert').waitFor({ state: 'visible', timeout: 10000 })
    allowExpectedMockHttpError = false

    await urlInput.fill(`${mockSrv.baseUrl}/feed.json`)
    if (await nameInput.count()) {
      await nameInput.first().fill('Prod Mock Source')
    }
    await saveSourceBtn.click()

    // 3. Search populated manga list, select manga, select chapters, and import
    await dialog.getByText(/Koharu Prod Chronicles/i).waitFor({ state: 'visible', timeout: 10000 })
    const searchInput = dialog.locator('input[type="search"], input[role="combobox"], input').first()
    await searchInput.fill('Koharu Prod')
    await dialog.getByText(/Koharu Prod Chronicles/i).click()

    const checkboxes = dialog.getByRole('checkbox')
    await checkboxes.first().waitFor({ state: 'visible', timeout: 10000 })
    const count = await checkboxes.count()
    assert(count >= 2, `Expected >=2 chapters, found ${count}`)
    await checkboxes.nth(0).click()
    await checkboxes.nth(1).click()

    const importBtn = dialog.getByRole('button', { name: /import|download selected|confirm/i }).first()
    await importBtn.click()

    // 4. Verify Editor opens ready to translate immediately
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    const runBtn = page.getByRole('button', { name: 'Run processing' })
    await runBtn.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal(await runBtn.isEnabled(), true, 'Run processing must be enabled immediately after import')
    await runBtn.click()

    const processCalls = await page.evaluate(() => window.__KOHARU_TEST_HARNESS__.processCalls.length)
    assert(processCalls >= 1, 'Expected commands.process to be invoked from Editor')

    const decodedDims = await page.evaluate(async (imgUrl) => {
      const res = await fetch(imgUrl)
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      try {
        const img = new Image()
        img.src = objectUrl
        await img.decode()
        return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    }, `${mockSrv.baseUrl}/images/page-2.jpg`)
    assert.deepEqual(
      decodedDims,
      { naturalWidth: 2, naturalHeight: 2 },
      `Expected valid JPEG to decode cleanly in Chromium, got ${JSON.stringify(decodedDims)}`,
    )

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(staticHttpErrors, [], `Static HTTP errors: ${staticHttpErrors.join('; ')}`)

    console.log(
      JSON.stringify({
        status: 'PASS',
        mode: 'full-e2e',
        processCalls,
      }),
    )
  } finally {
    await browser.close()
  }
}

async function main() {
  const verifyOnly = process.argv.includes('--verify-infra')
  const staticSrv = await startStaticOutServer()
  const mockSrv = await startMockSourceServer()
  try {
    if (verifyOnly) {
      await verifyInfra(staticSrv, mockSrv)
    } else {
      await runFullProdE2E(staticSrv, mockSrv)
    }
  } finally {
    await Promise.all([staticSrv.close(), mockSrv.close()])
  }
}

await main()
