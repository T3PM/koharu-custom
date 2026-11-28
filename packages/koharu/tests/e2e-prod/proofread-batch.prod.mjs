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
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xb6, 0x0d,
    0x24, 0x00, 0x00, 0x00, 0x12, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
    0x1f, 0x04, 0x10, 0x00, 0x00, 0x05, 0x00, 0x01,
    0x5e, 0xaa, 0x89, 0x6b, 0x00, 0x00, 0x00, 0x00,
    0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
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
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

async function startMockLlmServer() {
  const requests = []
  const server = http.createServer(async (req, res) => {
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

    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'POST' && reqUrl.pathname === '/v1/chat/completions') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const bodyText = Buffer.concat(chunks).toString('utf8')
      const payload = JSON.parse(bodyText)
      requests.push(payload)

      const userMsg = payload.messages?.find((m) => m.role === 'user')
      let textPart = ''
      let hasVisionImage = false
      if (Array.isArray(userMsg?.content)) {
        for (const item of userMsg.content) {
          if (item?.type === 'text') textPart = item.text ?? ''
          if (item?.type === 'image_url') hasVisionImage = Boolean(item.image_url?.url)
        }
      } else if (typeof userMsg?.content === 'string') {
        textPart = userMsg.content
      }

      const parsedUser = JSON.parse(textPart)
      const bubbles = Array.isArray(parsedUser.bubbles) ? parsedUser.bubbles : []
      const translations = bubbles.map((bubble) => ({
        id: bubble.id,
        translation: hasVisionImage ? 'BOOM! (Vision Batch)' : 'BOOM! (Text Batch)',
      }))

      res.writeHead(200, {
        ...corsHeaders,
        'Content-Type': 'application/json; charset=utf-8',
      })
      res.end(
        JSON.stringify({
          id: 'mock-chatcmpl-1',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({ translations }),
              },
            },
          ],
        }),
      )
      return
    }

    res.writeHead(404, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'Not Found' }))
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object', 'Failed to bind mock LLM server')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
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
  return ({ initProject, initPages, initPageDetails, thumbBytes, llmEndpoint }) => {
    window.localStorage.setItem(
      'koharu_translation_provider_settings_v1',
      JSON.stringify({
        provider: 'openai',
        apiKey: '',
        model: 'mock-gpt-4o',
        customEndpoint: llmEndpoint,
        targetLanguage: 'en',
        visionEnabled: true,
        tmEnabled: true,
        tmSfxAutoReuse: true,
      }),
    )

    const callbacks = new Map()
    const channelSeq = new Map()
    let nextId = 100
    let onProjectChannelId = null

    const state = {
      project: initProject,
      projects: initProject ? [{ name: initProject.name, path: `/workspaces/${initProject.name}.khrproj` }] : [],
      pages: initPages,
      pageDetails: initPageDetails,
      translationCalls: [],
      speakerCalls: [],
      shapeCalls: [],
      typographyCalls: [],
      selectPageCalls: [],
      lintCalls: [],
    }

    const defaultStartupState = {
      preferences: {
        pipeline: {
          detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
          ocr: { model: 'paddleocr-vl-1.6' },
          translation: {
            model: { provider: 'openai', model: 'mock-gpt-4o', quantization: null, vision: true, reasoning: false },
            generation: { vision: true, reasoning: false },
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
        typesetting: {
          font_families: ['Noto Sans', 'Wild Words', 'Anime Ace'],
          dialogue_font: 'Noto Sans',
          shout_font: 'Wild Words',
          thought_font: 'Anime Ace',
          whisper_font: 'Anime Ace',
          narration_font: 'Noto Sans',
          font_size: 20,
          font_weight: 400,
        },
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

    function updateLayer(layerId, updater) {
      for (const page of Object.values(state.pageDetails)) {
        const idx = page.layers.findIndex((l) => l.id === layerId)
        if (idx >= 0) {
          page.layers[idx] = updater(page.layers[idx])
          break
        }
      }
    }

    window.__KOHARU_PROOFREAD_HARNESS__ = state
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
          case 'get_pages':
            return state.pages
          case 'get_page': {
            const activeId = state.project?.active_page ?? state.pages[0]?.id
            return activeId ? (state.pageDetails[activeId] ?? null) : null
          }
          case 'prepare_canvas_page': {
            const detail = state.pageDetails[args.page]
            return detail ? { revision: state.project?.revision ?? 1, page: detail } : null
          }
          case 'select_page': {
            const pageId = args.page
            state.selectPageCalls.push(pageId)
            if (state.project) state.project.active_page = pageId
            return { project: state.project, page: state.pageDetails[pageId] ?? null }
          }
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
              currentSourceFingerprint: 'fp-1',
              entries: [
                {
                  id: 'char-1',
                  source: '春香',
                  translation: 'Haruka',
                  kind: 'person',
                  enabled: true,
                  notes: null,
                  character: null,
                },
              ],
            }
          case 'set_translation': {
            state.translationCalls.push(args)
            updateLayer(args.layer, (layer) => ({
              ...layer,
              content: {
                ...layer.content,
                translation: args.translation
                  ? { text: args.translation, language: null }
                  : null,
              },
            }))
            return null
          }
          case 'set_bubble_speaker': {
            state.speakerCalls.push(args)
            if (state.project) state.project.revision += 1
            updateLayer(args.layer, (layer) => ({ ...layer, speaker: args.speaker ?? null }))
            return null
          }
          case 'set_balloon_shape': {
            state.shapeCalls.push(args)
            if (state.project) state.project.revision += 1
            updateLayer(args.layer, (layer) => ({ ...layer, balloon_shape: args.shape ?? null }))
            return null
          }
          case 'set_typography': {
            state.typographyCalls.push(args)
            return null
          }
          case 'lint_glossary': {
            state.lintCalls.push(args.chapter ?? null)
            return [
              {
                kind: 'missing_term',
                severity: 'warning',
                pageId: 'p2',
                pageLabel: 'Page 2',
                layerId: 'l3',
                sourceText: '春香さん、すごいね！',
                translationText: 'Amazing!',
                message: 'Missing glossary term "Haruka"',
              },
            ]
          }
          case 'get_fonts':
          case 'get_font_preview':
            return []
          case 'get_agent_status':
            return { account: null, models: [], config: { model: null, reasoning: 'medium' }, running: null }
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
    void channelSeq
    void onProjectChannelId
  }
}

function makeLayer({ id, parent, source, translation, speaker = null, balloonShape = 'normal_speech', y = 40 }) {
  return {
    type: 'text',
    id,
    angle_degrees: 0,
    parent,
    geometry: {
      points: [
        { x: 40, y },
        { x: 260, y },
        { x: 260, y: y + 80 },
        { x: 40, y: y + 80 },
      ],
    },
    visibility: { visible: true, opacity: 1 },
    content: {
      id: `${id}-content`,
      source: { text: source, language: 'ja' },
      translation: translation ? { text: translation, language: null } : null,
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: 'Noto Sans',
      font_weight: 400,
      font_style: 'normal',
      size: 18,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: null,
    },
    layout: 'paragraph',
    automatic_region: null,
    speaker,
    balloon_shape: balloonShape,
  }
}

async function main() {
  const staticSrv = await startStaticOutServer()
  const mockLlm = await startMockLlmServer()
  const browser = await launchBrowser()

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const consoleErrors = []
    const pageErrors = []
    const staticHttpErrors = []

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
    page.on('response', (res) => {
      if (res.url().startsWith(staticSrv.baseUrl) && res.status() >= 400) {
        staticHttpErrors.push(`${res.status()} ${res.url()}`)
      }
    })

    const initProject = {
      name: 'Proofread Prod Manga',
      revision: 1,
      active_page: 'p1',
      can_undo: false,
      can_redo: false,
    }
    const initPages = [
      {
        id: 'p1',
        label: 'Page 1',
        size: { width: 1000, height: 1400 },
        source_asset: 'a1',
        layer_count: 2,
        chapter: 'Chapter 1',
      },
      {
        id: 'p2',
        label: 'Page 2',
        size: { width: 1000, height: 1400 },
        source_asset: 'a2',
        layer_count: 1,
        chapter: 'Chapter 1',
      },
    ]
    const initPageDetails = {
      p1: {
        id: 'p1',
        label: 'Page 1',
        size: { width: 1000, height: 1400 },
        layers: [
          makeLayer({
            id: 'l1',
            parent: 'p1',
            source: 'おはよう',
            translation: 'Good morning',
            speaker: 'char-1',
            balloonShape: 'normal_speech',
            y: 40,
          }),
          makeLayer({
            id: 'l2',
            parent: 'p1',
            source: 'ドンッ',
            translation: '',
            speaker: null,
            balloonShape: 'shout',
            y: 220,
          }),
        ],
        regions: [],
      },
      p2: {
        id: 'p2',
        label: 'Page 2',
        size: { width: 1000, height: 1400 },
        layers: [
          makeLayer({
            id: 'l3',
            parent: 'p2',
            source: '春香さん、すごいね！',
            translation: 'Amazing!',
            speaker: 'char-1',
            balloonShape: 'normal_speech',
            y: 60,
          }),
        ],
        regions: [],
      },
    }

    await page.addInitScript(buildTauriInitScript(), {
      initProject,
      initPages,
      initPageDetails,
      thumbBytes: Array.from(createValidPngBuffer()),
      llmEndpoint: `${mockLlm.baseUrl}/v1/chat/completions`,
    })

    await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' })
    const proofreadBtn = page.getByRole('button', { name: 'Proofread', exact: true })
    await proofreadBtn.waitFor({ state: 'visible', timeout: 15000 })

    // 1. Toggle Canvas -> Proofread and verify CanvasWorkspace remains mounted in DOM (hidden)
    const canvasBtn = page.getByRole('button', { name: 'Canvas', exact: true })
    assert.equal(await canvasBtn.getAttribute('aria-pressed'), 'true')

    await proofreadBtn.click()
    await page.getByTestId('proofread-row-l1').waitFor({ state: 'visible', timeout: 10000 })
    await page.getByTestId('proofread-row-l3').waitFor({ state: 'visible', timeout: 10000 })

    const canvasMountCheck = await page.evaluate(() => {
      const canvasEl = document.querySelector('canvas')
      const hiddenParent = canvasEl?.closest('.hidden')
      return {
        canvasCount: document.querySelectorAll('canvas').length,
        hasHiddenClass: Boolean(hiddenParent?.classList.contains('hidden')),
      }
    })
    assert.equal(canvasMountCheck.canvasCount, 1, 'CanvasWorkspace <canvas> must stay mounted in DOM')
    assert.equal(canvasMountCheck.hasHiddenClass, true, 'CanvasWorkspace wrapper must be CSS hidden in Proofread mode')

    // 2. Edit translation inline and verify commit + Approved badge
    const l1Textarea = page.getByTestId('proofread-row-l1').getByLabel('Translation for bubble 1')
    await l1Textarea.fill('Morning, Haruka!')
    await l1Textarea.blur()

    await page.getByTestId('proofread-row-l1').getByText('Approved').waitFor({ state: 'visible', timeout: 10000 })

    // 3. Approve to TM on row l3
    const row3 = page.getByTestId('proofread-row-l3')
    await row3.getByRole('button', { name: 'Approve to TM' }).click()
    await row3.getByText('Approved').waitFor({ state: 'visible', timeout: 10000 })

    // 4. Single-row Re-translate on row l2 against local mock LLM structured JSON + Vision
    const row2 = page.getByTestId('proofread-row-l2')
    await row2.getByRole('button', { name: 'Re-translate' }).click()
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="proofread-row-l2"] [aria-label="Translation for bubble 2"]')
        return el && el.value === 'BOOM! (Vision Batch)'
      },
      null,
      { timeout: 10000 },
    )
    assert(mockLlm.requests.length >= 1, 'Expected mock LLM HTTP server to receive at least 1 request')

    // 5. Verify QA
    await page.getByRole('button', { name: 'Verify QA' }).click()
    await page.locator('[data-testid="proofread-qa-badge"]:visible').waitFor({ state: 'visible', timeout: 10000 })
    await row3.getByText('Missing glossary term "Haruka"').waitFor({ state: 'visible', timeout: 10000 })

    // Optional screenshot output for visual verification
    const screenshotPath = process.env.PROOFREAD_SCREENSHOT_PATH
    if (screenshotPath) {
      await page.screenshot({ path: screenshotPath, fullPage: false })
    }

    // 6. Jump to Canvas on row l3 (Page 2)
    await row3.getByRole('button', { name: 'Jump to Page 2 #1 on Canvas' }).click()
    await page.waitForFunction(
      () => {
        const btn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Canvas',
        )
        return btn?.getAttribute('aria-pressed') === 'true'
      },
      null,
      { timeout: 10000 },
    )
    const afterJump = await page.evaluate(() => ({
      canvasVisible: !document.querySelector('canvas')?.closest('.hidden'),
      selectPageCalls: window.__KOHARU_PROOFREAD_HARNESS__.selectPageCalls,
      translationCalls: window.__KOHARU_PROOFREAD_HARNESS__.translationCalls.length,
      lintCalls: window.__KOHARU_PROOFREAD_HARNESS__.lintCalls.length,
    }))
    assert.equal(afterJump.canvasVisible, true, 'CanvasWorkspace must become visible after Jump to Canvas')
    assert(afterJump.selectPageCalls.includes('p2'), 'Expected select_page("p2") on Jump to Canvas')

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`)
    assert.deepEqual(staticHttpErrors, [], `Static HTTP errors: ${staticHttpErrors.join('; ')}`)

    console.log(
      JSON.stringify({
        status: 'PASS',
        mode: 'proofread-batch-e2e',
        llmRequests: mockLlm.requests.length,
        translationCalls: afterJump.translationCalls,
        lintCalls: afterJump.lintCalls,
        selectPageCalls: afterJump.selectPageCalls,
        screenshotSaved: Boolean(screenshotPath),
      }),
    )
    await context.close()
  } finally {
    await browser.close()
    await Promise.all([staticSrv.close(), mockLlm.close()])
  }
}

await main()
