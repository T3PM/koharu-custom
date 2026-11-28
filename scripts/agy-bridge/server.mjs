import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ALLOWED_ROUTE_MODES, validateEndpointUrl } from './config.mjs'

const MAX_BODY_BYTES = 32 * 1024 * 1024

function jsonResponse(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

async function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function resolveDependencies(options = {}) {
  const configMod =
    options.loadBridgeConfig && options.saveBridgeConfig && options.isAllowedLoopbackOrigin && options.validateColabBaseUrl
      ? null
      : await import('./config.mjs')

  const loadBridgeConfig =
    options.loadBridgeConfig ??
    (() => configMod.loadBridgeConfig(options.configPath))
  const saveBridgeConfig =
    options.saveBridgeConfig ??
    ((patch) => configMod.saveBridgeConfig(patch, options.configPath))
  const isAllowedLoopbackOrigin =
    options.isAllowedLoopbackOrigin ?? configMod.isAllowedLoopbackOrigin
  const validateColabBaseUrl =
    options.validateColabBaseUrl ?? configMod.validateColabBaseUrl

  let seriesStore = options.seriesStore
  if (!seriesStore) {
    const storeMod = await import('./series-store.mjs')
    seriesStore = storeMod.createSeriesStore(options.seriesMemoryDir)
  }

  let prompts = options.prompts
  if (!prompts) {
    prompts = await import('./prompts.mjs')
  }

  let seamRepair = options.seamRepair
  if (!seamRepair) {
    seamRepair = await import('./seam-repair.mjs').catch(() => null)
  }

  const initialConfig = await loadBridgeConfig()

  let acpClient = options.acpClient
  if (!acpClient) {
    const acpMod = await import('./acp-client.mjs')
    acpClient = acpMod.createAcpClient({
      acpHomeDir: options.acpHomeDir ?? configMod?.resolveAcpHomeDir?.(),
      maxTurnsPerSession: initialConfig.acpMaxTurnsPerSession ?? 4,
    })
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch

  let colabProxy = options.colabProxy
  if (!colabProxy) {
    const proxyMod = await import('./colab-proxy.mjs')
    colabProxy = proxyMod.createColabProxy({
      getConfig: loadBridgeConfig,
      seriesStore,
      fetchFn,
    })
  }

  let mangaDownloader = options.mangaDownloader ?? null
  async function getMangaDownloader() {
    if (!mangaDownloader) {
      mangaDownloader = await import('./manga-downloader.mjs')
    }
    return mangaDownloader
  }

  return {
    initialConfig,
    loadBridgeConfig,
    saveBridgeConfig,
    isAllowedLoopbackOrigin,
    validateColabBaseUrl,
    fetchFn,
    seriesStore,
    prompts,
    seamRepair,
    acpClient,
    colabProxy,
    getMangaDownloader,
  }
}

function buildCorsHeaders(origin) {
  if (!origin) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
  }
}

const PANEL_CSP =
  "frame-ancestors 'self' http://localhost:* http://127.0.0.1:* http://tauri.localhost tauri://localhost"

async function serveStaticFile(res, filePath, contentType, corsHeaders, extraHeaders = {}) {
  try {
    const data = await fs.readFile(filePath, 'utf8')
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      ...corsHeaders,
      ...extraHeaders,
    })
    res.end(data)
  } catch {
    jsonResponse(res, 404, { error: `Asset not found: ${path.basename(filePath)}` }, corsHeaders)
  }
}

class BadJsonError extends Error {}

function isBadSourceRequestError(err) {
  if (!err) return false
  if (err.statusCode === 400 || err.status === 400 || err.code === 'ERR_INVALID_URL') return true
  const msg = String(err.message || '')
  return /\b(invalid|blocked|disallowed|forbidden|unsafe|ssrf|loopback|private|link-local|metadata|credentials|unsupported url protocol|url hostname is missing|url must)\b/i.test(msg)
}

function parseJsonSafe(raw) {
  if (!raw || !raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch (err) {
    throw new BadJsonError(err?.message || 'Malformed JSON body')
  }
}

function mergeActiveContextSnapshot(prev, next) {
  if (!next || typeof next !== 'object') return prev ?? null
  if (!prev || prev.projectName !== next.projectName) {
    return {
      ...next,
      activePageId: next.activePageId ?? next.project?.activePageId ?? next.project?.active_page ?? null,
    }
  }
  const byId = new Map()
  for (const p of Array.isArray(prev.pages) ? prev.pages : []) {
    if (p?.id) byId.set(p.id, p)
  }
  for (const p of Array.isArray(next.pages) ? next.pages : []) {
    if (!p?.id) continue
    const prior = byId.get(p.id)
    byId.set(p.id, {
      ...prior,
      ...p,
      layers: Array.isArray(p.layers) ? p.layers : prior?.layers,
    })
  }
  return {
    ...prev,
    ...next,
    activePageId:
      next.activePageId ??
      next.project?.activePageId ??
      next.project?.active_page ??
      prev.activePageId ??
      null,
    targetLanguage: next.targetLanguage ?? prev.targetLanguage ?? null,
    glossary: next.glossary ?? prev.glossary ?? null,
    pages: Array.from(byId.values()),
  }
}

function resolveProbeApiKey(overrideUrl, persistedUrl, persistedApiKey) {
  if (overrideUrl === null) return persistedApiKey
  if (!persistedApiKey || !persistedUrl) return ''
  try {
    const overrideOrigin = new URL(String(overrideUrl).trim()).origin
    const persistedOrigin = new URL(String(persistedUrl).trim()).origin
    return overrideOrigin === persistedOrigin ? persistedApiKey : ''
  } catch {
    return ''
  }
}

async function probeUpstreamModels(rawBaseUrl, apiKey, fetchFn, timeoutMs = 1500, fieldName = 'URL') {
  const baseUrl = typeof rawBaseUrl === 'string' ? rawBaseUrl.trim() : ''
  if (!baseUrl) {
    return { configured: false, reachable: false, baseUrl: '', models: [], error: null }
  }

  let normalizedUrl
  try {
    normalizedUrl = validateEndpointUrl(baseUrl, fieldName)
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      baseUrl,
      models: [],
      error: err?.message || `Invalid ${fieldName}`,
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const headers = {}
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`
  }

  try {
    const parseModelsList = (payload) => {
      const rawList = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : []
      return rawList
        .map((item) => (typeof item === 'string' ? item : item?.id ?? item?.name ?? ''))
        .filter(Boolean)
    }

    const res = await fetchFn(`${normalizedUrl}/models`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: controller.signal,
    })
    let models = []
    if (res.ok) {
      const payload = await res.json().catch(() => null)
      models = parseModelsList(payload)
    }

    // Fallback to Ollama native /api/tags when /v1/models returned empty or non-OK on a /v1 endpoint
    if (models.length === 0 && /\/v1$/i.test(normalizedUrl)) {
      const tagsUrl = `${normalizedUrl.replace(/\/v1$/i, '')}/api/tags`
      try {
        const tagsRes = await fetchFn(tagsUrl, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: controller.signal,
        })
        if (tagsRes.ok) {
          const tagsPayload = await tagsRes.json().catch(() => null)
          const tagModels = parseModelsList(tagsPayload)
          if (tagModels.length > 0) {
            return {
              configured: true,
              reachable: true,
              baseUrl: normalizedUrl,
              models: tagModels,
              error: null,
            }
          }
        }
      } catch {
        // Ignore secondary /api/tags failure and report primary /models outcome below
      }
    }

    if (!res.ok) {
      return {
        configured: true,
        reachable: false,
        baseUrl: normalizedUrl,
        models: [],
        error: `HTTP ${res.status}`,
      }
    }
    return {
      configured: true,
      reachable: true,
      baseUrl: normalizedUrl,
      models,
      error: null,
    }
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      baseUrl: normalizedUrl,
      models: [],
      error: err?.name === 'AbortError' ? `Timed out after ${timeoutMs}ms` : err?.message || 'Upstream probe failed',
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Starts the loopback-only AGY Bridge HTTP server.
 * Accepts optional mocked dependencies for isolated unit/integration testing.
 */
export async function startBridgeServer(options = {}) {
  const deps = await resolveDependencies(options)
  const assetsDir = options.assetsDir ?? import.meta.dirname
  const listenPort = options.port ?? deps.initialConfig.port ?? 17420

  let server = null
  let shuttingDown = false
  let watchdogTimer = null

  async function shutdownGracefully() {
    if (shuttingDown) return
    shuttingDown = true
    if (watchdogTimer) {
      clearInterval(watchdogTimer)
      watchdogTimer = null
    }
    try {
      await Promise.race([
        Promise.resolve(deps.acpClient.dispose?.()),
        new Promise((resolve) => setTimeout(resolve, 400)),
      ])
    } catch {}
    if (server) {
      server.close(() => {
        if (options.exitOnShutdown !== false && isEntrypoint) {
          process.exit(0)
        }
      })
      server.closeAllConnections?.()
    }
    if (options.exitOnShutdown !== false && isEntrypoint) {
      setTimeout(() => process.exit(0), 100).unref()
    }
  }

  server = http.createServer(async (req, res) => {
    const origin = req.headers.origin
    if (origin && !deps.isAllowedLoopbackOrigin(origin)) {
      jsonResponse(res, 403, { error: 'Forbidden origin' })
      return
    }
    const corsHeaders = buildCorsHeaders(origin)

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders)
      res.end()
      return
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    try {
      // Static shared panel & host overlay assets
      if (req.method === 'GET' && (pathname === '/panel' || pathname === '/panel.html')) {
        await serveStaticFile(res, path.join(assetsDir, 'panel.html'), 'text/html; charset=utf-8', corsHeaders, {
          'Content-Security-Policy': PANEL_CSP,
        })
        return
      }
      if (req.method === 'GET' && pathname === '/panel.js') {
        await serveStaticFile(res, path.join(assetsDir, 'panel.js'), 'application/javascript; charset=utf-8', corsHeaders)
        return
      }
      if (req.method === 'GET' && pathname === '/action-executor.mjs') {
        await serveStaticFile(res, path.join(assetsDir, 'action-executor.mjs'), 'application/javascript; charset=utf-8', corsHeaders)
        return
      }
      if (req.method === 'GET' && pathname === '/seam-repair.mjs') {
        await serveStaticFile(res, path.join(assetsDir, 'seam-repair.mjs'), 'application/javascript; charset=utf-8', corsHeaders)
        return
      }
      if (req.method === 'GET' && pathname === '/prompts.mjs') {
        await serveStaticFile(res, path.join(assetsDir, 'prompts.mjs'), 'application/javascript; charset=utf-8', corsHeaders)
        return
      }
      if (req.method === 'GET' && pathname === '/koharu-overlay.js') {
        await serveStaticFile(res, path.join(assetsDir, 'koharu-overlay.js'), 'application/javascript; charset=utf-8', corsHeaders)
        return
      }

      // Health & Config
      if (req.method === 'GET' && pathname === '/health') {
        const addr = server.address()
        jsonResponse(res, 200, {
          ok: true,
          version: '1.0.0',
          port: typeof addr === 'object' && addr ? addr.port : listenPort,
          pid: process.pid,
          assetsDir,
        }, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/shutdown') {
        const expectedToken = String(options.shutdownToken ?? process.env.KOHARU_BRIDGE_SHUTDOWN_TOKEN ?? '')
        const providedToken = String(req.headers['x-koharu-shutdown-token'] ?? '')
        const expectedBuf = Buffer.from(expectedToken, 'utf8')
        const providedBuf = Buffer.from(providedToken, 'utf8')
        const matches =
          expectedBuf.length > 0 &&
          providedBuf.length === expectedBuf.length &&
          crypto.timingSafeEqual(providedBuf, expectedBuf)
        if (!matches) {
          jsonResponse(res, 403, { error: 'Forbidden shutdown token' }, corsHeaders)
          return
        }
        jsonResponse(res, 200, { ok: true }, corsHeaders)
        setImmediate(() => {
          void shutdownGracefully()
        })
        return
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        const cfg = await deps.loadBridgeConfig()
        jsonResponse(res, 200, cfg, corsHeaders)
        return
      }

      if ((req.method === 'POST' || req.method === 'PUT') && pathname === '/api/config') {
        const body = parseJsonSafe(await readRequestBody(req))
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          jsonResponse(
            res,
            400,
            { ok: false, error: 'invalid_config_body', message: 'Config body must be a JSON object' },
            corsHeaders,
          )
          return
        }
        if (body.colabBaseUrl !== undefined) {
          if (typeof body.colabBaseUrl !== 'string') {
            jsonResponse(
              res,
              400,
              { ok: false, error: 'invalid_colab_base_url', message: 'colabBaseUrl must be a string' },
              corsHeaders,
            )
            return
          }
          if (body.colabBaseUrl.trim() !== '') {
            try {
              body.colabBaseUrl = deps.validateColabBaseUrl(body.colabBaseUrl)
            } catch (err) {
              jsonResponse(
                res,
                400,
                { ok: false, error: 'invalid_colab_base_url', message: err?.message || 'Invalid colabBaseUrl' },
                corsHeaders,
              )
              return
            }
          }
        }
        if (body.localBaseUrl !== undefined) {
          if (typeof body.localBaseUrl !== 'string') {
            jsonResponse(
              res,
              400,
              { ok: false, error: 'invalid_local_base_url', message: 'localBaseUrl must be a string' },
              corsHeaders,
            )
            return
          }
          if (body.localBaseUrl.trim() !== '') {
            try {
              body.localBaseUrl = validateEndpointUrl(body.localBaseUrl, 'Local URL')
            } catch (err) {
              jsonResponse(
                res,
                400,
                { ok: false, error: 'invalid_local_base_url', message: err?.message || 'Invalid localBaseUrl' },
                corsHeaders,
              )
              return
            }
          }
        }
        if (body.translationRouteMode !== undefined) {
          if (typeof body.translationRouteMode !== 'string' || !ALLOWED_ROUTE_MODES.includes(body.translationRouteMode)) {
            jsonResponse(
              res,
              400,
              { ok: false, error: 'invalid_translation_route_mode', message: 'Invalid translationRouteMode' },
              corsHeaders,
            )
            return
          }
        }
        const updated = await deps.saveBridgeConfig(body)
        jsonResponse(res, 200, updated, corsHeaders)
        return
      }

      if (req.method === 'GET' && pathname === '/api/proxy/status') {
        const cfg = await deps.loadBridgeConfig()
        const localOverride = url.searchParams.get('localBaseUrl')
        const colabOverride = url.searchParams.get('colabBaseUrl')
        const effectiveLocalUrl = localOverride !== null ? localOverride : cfg.localBaseUrl
        const effectiveColabUrl = colabOverride !== null ? colabOverride : cfg.colabBaseUrl
        const effectiveLocalKey = resolveProbeApiKey(localOverride, cfg.localBaseUrl, cfg.localApiKey)
        const effectiveColabKey = resolveProbeApiKey(colabOverride, cfg.colabBaseUrl, cfg.colabApiKey)
        const [local, colab] = await Promise.all([
          probeUpstreamModels(effectiveLocalUrl, effectiveLocalKey, deps.fetchFn, 1500, 'Local URL'),
          probeUpstreamModels(effectiveColabUrl, effectiveColabKey, deps.fetchFn, 1500, 'Colab URL'),
        ])
        jsonResponse(
          res,
          200,
          {
            ok: true,
            routeMode: cfg.translationRouteMode || 'local-first',
            local,
            colab,
          },
          corsHeaders,
        )
        return
      }

      // Active context sync
      if (req.method === 'GET' && pathname === '/api/context/active') {
        jsonResponse(res, 200, deps.colabProxy.getActiveContext() ?? null, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/context/active') {
        const body = parseJsonSafe(await readRequestBody(req))
        const prev = deps.colabProxy.getActiveContext()
        const merged = mergeActiveContextSnapshot(prev, body)
        deps.colabProxy.setActiveContext(merged)
        let bundle = null
        if (merged?.projectName) {
          bundle = await deps.seriesStore.ensureSeriesForProject(
            merged.projectName,
            merged.targetLanguage || 'th',
          )
        }
        jsonResponse(res, 200, { ok: true, seriesSlug: bundle?.series?.slug ?? null }, corsHeaders)
        return
      }

      // AGY ACP endpoints
      if (req.method === 'GET' && pathname === '/api/agy/models') {
        const models = await deps.acpClient.getModels()
        jsonResponse(res, 200, models, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/agy/prepare-page') {
        const body = parseJsonSafe(await readRequestBody(req))
        const cfg = await deps.loadBridgeConfig()
        const bundle = body.projectName
          ? await deps.seriesStore.ensureSeriesForProject(body.projectName, body.targetLanguage || 'th')
          : body.seriesSlug
            ? await deps.seriesStore.getSeries(body.seriesSlug)
            : null

        const prompt = deps.prompts.buildPreparePagePrompt({
          ...body,
          series: bundle,
          cast: bundle?.cast ?? [],
          story: bundle?.story ?? null,
        })
        const images = body.pageImage?.base64
          ? [{ mimeType: body.pageImage.mimeType || 'image/webp', base64: body.pageImage.base64 }]
          : []
        const result = await deps.acpClient.runPrompt({
          sessionScopeKey: body.sessionScopeKey || `series:${bundle?.series?.slug || body.projectName || 'default'}`,
          model: body.model || cfg.agyDefaultModel,
          thoughtLevel: body.thoughtLevel || cfg.agyDefaultThoughtLevel,
          systemInstruction: prompt.systemInstruction,
          text: prompt.userText,
          images,
        })
        const parsed = deps.prompts.parseAgyResponse(result.text)
        if (bundle?.series?.slug && parsed?.storyBeat?.summary) {
          await deps.seriesStore.appendStoryBeat(bundle.series.slug, {
            chapter: body.chapter || '',
            pageLabel: body.page?.label || body.page?.id || '',
            summary: parsed.storyBeat.summary,
            activeCharacterIds: parsed.storyBeat.activeCharacterIds ?? [],
            relationshipNotes: parsed.storyBeat.relationshipNotes,
          })
        }
        jsonResponse(res, 200, {
          response: parsed,
          visionFallback: Boolean(result.visionFallback),
          sessionId: result.sessionId,
          usage: result.usage ?? null,
          seriesSlug: bundle?.series?.slug ?? body.seriesSlug ?? null,
        }, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/agy/command') {
        const body = parseJsonSafe(await readRequestBody(req))
        const cfg = await deps.loadBridgeConfig()
        const bundle = body.projectName
          ? await deps.seriesStore.ensureSeriesForProject(body.projectName, body.targetLanguage || 'th')
          : body.seriesSlug
            ? await deps.seriesStore.getSeries(body.seriesSlug)
            : null

        const prompt = deps.prompts.buildCommandChatPrompt({
          ...body,
          series: bundle,
          cast: bundle?.cast ?? [],
          story: bundle?.story ?? null,
        })
        const images = body.pageImage?.base64
          ? [{ mimeType: body.pageImage.mimeType || 'image/webp', base64: body.pageImage.base64 }]
          : []
        const result = await deps.acpClient.runPrompt({
          sessionScopeKey: body.sessionScopeKey || `cmd:${bundle?.series?.slug || body.projectName || 'default'}`,
          model: body.model || cfg.agyDefaultModel,
          thoughtLevel: body.thoughtLevel || cfg.agyDefaultThoughtLevel,
          systemInstruction: prompt.systemInstruction,
          text: prompt.userText,
          images,
        })
        const parsed = deps.prompts.parseAgyResponse(result.text)
        jsonResponse(res, 200, {
          response: parsed,
          visionFallback: Boolean(result.visionFallback),
          sessionId: result.sessionId,
          usage: result.usage ?? null,
          seriesSlug: bundle?.series?.slug ?? body.seriesSlug ?? null,
        }, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/agy/repair-seam') {
        if (!deps.seamRepair) {
          jsonResponse(res, 501, { error: 'Seam repair module unavailable' }, corsHeaders)
          return
        }
        const body = parseJsonSafe(await readRequestBody(req))
        const cfg = await deps.loadBridgeConfig()
        const prompt = deps.seamRepair.buildSeamRepairPrompt({
          prevPageLabel: body.prevPageLabel || 'prev',
          currPageLabel: body.currPageLabel || 'curr',
          prevEdgeBubbles: body.prevEdgeBubbles ?? [],
          currEdgeBubbles: body.currEdgeBubbles ?? [],
          targetLanguage: body.targetLanguage || 'th',
        })
        const images = body.imageBase64
          ? [{ mimeType: body.mimeType || 'image/webp', base64: body.imageBase64 }]
          : []
        const result = await deps.acpClient.runPrompt({
          sessionScopeKey: body.sessionScopeKey || `seam:${body.prevPageLabel || 'p'}-${body.currPageLabel || 'c'}`,
          model: body.model || cfg.agyDefaultModel,
          thoughtLevel: body.thoughtLevel || cfg.agyDefaultThoughtLevel,
          systemInstruction: prompt.systemInstruction,
          text: prompt.userText,
          images,
        })
        const parsed = deps.seamRepair.parseSeamRepairResponse(result.text)
        jsonResponse(res, 200, {
          reply: parsed.reply ?? '',
          repairs: parsed.repairs ?? [],
          visionFallback: Boolean(result.visionFallback),
          sessionId: result.sessionId,
        }, corsHeaders)
        return
      }

      // Series Memory endpoints
      if (req.method === 'GET' && pathname === '/api/series') {
        const list = await deps.seriesStore.listSeries()
        jsonResponse(res, 200, { series: list }, corsHeaders)
        return
      }

      const seriesMatch = pathname.match(/^\/api\/series\/([^/]+)(?:\/(.*))?$/)
      if (seriesMatch) {
        const slug = decodeURIComponent(seriesMatch[1])
        const sub = seriesMatch[2] || ''

        if (req.method === 'GET' && sub === '') {
          const bundle = await deps.seriesStore.getSeries(slug)
          if (!bundle) {
            jsonResponse(res, 404, { error: 'Series not found' }, corsHeaders)
            return
          }
          jsonResponse(res, 200, bundle, corsHeaders)
          return
        }

        if (req.method === 'POST' && sub === 'characters') {
          const body = parseJsonSafe(await readRequestBody(req))
          const ch = await deps.seriesStore.upsertCharacter(slug, body)
          jsonResponse(res, 200, { character: ch }, corsHeaders)
          return
        }

        if (req.method === 'POST' && sub === 'characters/merge') {
          const body = parseJsonSafe(await readRequestBody(req))
          const merged = await deps.seriesStore.mergeCharacters(slug, body)
          jsonResponse(res, 200, merged, corsHeaders)
          return
        }

        const portraitMatch = sub.match(/^characters\/([^/]+)\/portrait$/)
        if (portraitMatch) {
          const charId = decodeURIComponent(portraitMatch[1])
          if (req.method === 'GET') {
            const portrait = await deps.seriesStore.readPortraitBase64(slug, charId)
            if (!portrait) {
              jsonResponse(res, 404, { error: 'Portrait not found' }, corsHeaders)
              return
            }
            const buf = Buffer.from(portrait.base64, 'base64')
            res.writeHead(200, {
              'Content-Type': portrait.mimeType || 'image/webp',
              'Cache-Control': 'no-store',
              ...corsHeaders,
            })
            res.end(buf)
            return
          }
          if (req.method === 'POST') {
            const body = parseJsonSafe(await readRequestBody(req))
            const result = await deps.seriesStore.savePortraitBase64(slug, charId, body.base64, {
              mimeType: body.mimeType || 'image/webp',
              source: body.source || 'manual',
            })
            jsonResponse(res, 200, result, corsHeaders)
            return
          }
        }

        if ((req.method === 'POST' || req.method === 'PATCH') && sub === 'story') {
          const body = parseJsonSafe(await readRequestBody(req))
          const story = await deps.seriesStore.updateStoryState(slug, body)
          jsonResponse(res, 200, { story }, corsHeaders)
          return
        }
      }

      // Manga/Webtoon source search, inspect & staging download
      if (req.method === 'GET' && pathname === '/api/sources/search') {
        const query = (url.searchParams.get('q') ?? '').trim()
        if (!query) {
          jsonResponse(res, 400, { error: 'Query parameter q is required' }, corsHeaders)
          return
        }
        const rawLang = (url.searchParams.get('lang') ?? '').trim()
        const lang = rawLang && rawLang !== 'all' ? rawLang : undefined
        const downloader = await deps.getMangaDownloader()
        const results = await downloader.searchMangaDex({ query, lang })
        jsonResponse(res, 200, { ok: true, results }, corsHeaders)
        return
      }

      if (req.method === 'POST' && pathname === '/api/sources/inspect') {
        const body = parseJsonSafe(await readRequestBody(req))
        const rawUrl = body && typeof body === 'object' && typeof body.url === 'string' ? body.url.trim() : ''
        if (!rawUrl) {
          jsonResponse(res, 400, { error: 'URL is required' }, corsHeaders)
          return
        }
        const rawLang = typeof body.lang === 'string' ? body.lang.trim() : ''
        const lang = rawLang && rawLang !== 'all' ? rawLang : undefined
        const downloader = await deps.getMangaDownloader()
        if (typeof downloader.validateRemoteUrl === 'function') {
          try {
            await downloader.validateRemoteUrl(rawUrl)
          } catch (err) {
            jsonResponse(res, 400, { error: err?.message || 'Invalid or blocked URL' }, corsHeaders)
            return
          }
        }
        try {
          const result = await downloader.inspectSourceUrl({ url: rawUrl, lang })
          jsonResponse(res, 200, { ok: true, ...result }, corsHeaders)
        } catch (err) {
          if (isBadSourceRequestError(err)) {
            jsonResponse(res, 400, { error: err?.message || 'Invalid or blocked URL' }, corsHeaders)
            return
          }
          throw err
        }
        return
      }

      if (req.method === 'POST' && pathname === '/api/sources/download') {
        const body = parseJsonSafe(await readRequestBody(req))
        const title = body && typeof body === 'object' && typeof body.title === 'string' ? body.title.trim() : ''
        const chapters = body && typeof body === 'object' ? body.chapters : null
        if (!title || !Array.isArray(chapters) || chapters.length === 0) {
          jsonResponse(res, 400, { error: 'title and non-empty chapters array are required' }, corsHeaders)
          return
        }
        const downloader = await deps.getMangaDownloader()
        try {
          const result = await downloader.downloadChaptersToStaging({ title, chapters })
          jsonResponse(res, 200, { ok: true, ...result }, corsHeaders)
        } catch (err) {
          if (isBadSourceRequestError(err)) {
            jsonResponse(res, 400, { error: err?.message || 'Invalid download request' }, corsHeaders)
            return
          }
          throw err
        }
        return
      }

      // OpenAI-compatible Colab Proxy
      if (req.method === 'GET' && pathname === '/v1/models') {
        Object.entries(corsHeaders).forEach(([k, v]) => res.setHeader(k, v))
        await deps.colabProxy.handleModelsRequest(req, res)
        return
      }
      if (req.method === 'POST' && pathname === '/v1/chat/completions') {
        Object.entries(corsHeaders).forEach(([k, v]) => res.setHeader(k, v))
        const bodyText = await readRequestBody(req)
        await deps.colabProxy.handleChatCompletions(req, res, bodyText)
        return
      }

      jsonResponse(res, 404, { error: `Not found: ${pathname}` }, corsHeaders)
    } catch (err) {
      if (!res.headersSent) {
        const status = err instanceof BadJsonError ? 400 : 500
        jsonResponse(res, status, { error: err?.message || 'Internal bridge error' }, corsHeaders)
      } else {
        res.end()
      }
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(listenPort, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const rawHostPid = options.hostAppPid ?? process.env.KOHARU_HOST_APP_PID
  const hostPid = Number.parseInt(String(rawHostPid ?? ''), 10)
  if (Number.isInteger(hostPid) && hostPid > 0) {
    watchdogTimer = setInterval(() => {
      try {
        process.kill(hostPid, 0)
      } catch (err) {
        if (err && err.code === 'EPERM') return
        void shutdownGracefully()
      }
    }, 1500)
    watchdogTimer.unref()
    server.once('close', () => {
      if (watchdogTimer) {
        clearInterval(watchdogTimer)
        watchdogTimer = null
      }
    })
  }

  return server
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntrypoint) {
  startBridgeServer()
    .then((server) => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 17420
      console.log(`[koharu-agy-bridge] listening on http://127.0.0.1:${port}`)
    })
    .catch((err) => {
      console.error('[koharu-agy-bridge] failed to start:', err)
      process.exitCode = 1
    })
}
