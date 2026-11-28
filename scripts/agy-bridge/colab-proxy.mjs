import { DEFAULT_LOCAL_REQUEST_TIMEOUT_MS, validateEndpointUrl } from './config.mjs'
import { buildBudgetedSeriesContext } from './token-budget.mjs'

export const PLACEHOLDER_PROXY_API_KEY = 'koharu-agy-bridge'
const LOCAL_PROBE_TTL_MS = 10_000
const LOCAL_PROBE_TIMEOUT_MS = 1500

function normalizeAliasBase(value) {
  return String(value ?? '').trim().toLowerCase().replace(/:latest$/, '')
}

export function isColabAliasModel(model, colabModelAlias = 'koharu-translator') {
  const normalizedModel = normalizeAliasBase(model)
  const normalizedAlias = normalizeAliasBase(colabModelAlias || 'koharu-translator')
  return Boolean(normalizedModel && normalizedAlias && normalizedModel === normalizedAlias)
}

export function resolveOutgoingAuthorization(incomingAuth, candidateApiKey) {
  const key = typeof candidateApiKey === 'string' ? candidateApiKey.trim() : ''
  if (key) {
    return `Bearer ${key}`
  }
  const rawIncoming = typeof incomingAuth === 'string' ? incomingAuth.trim() : ''
  if (!rawIncoming) return undefined
  const bearerMatch = rawIncoming.match(/^bearer\s+(.+)$/i)
  if (bearerMatch && bearerMatch[1].trim() === PLACEHOLDER_PROXY_API_KEY) {
    return undefined
  }
  return rawIncoming
}

export function buildUpstreamCandidates(config, payloadModel, discoveredLocalModels = []) {
  const routeMode = config?.translationRouteMode || 'local-first'
  const hasLocal = typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== ''
  const hasColab = typeof config?.colabBaseUrl === 'string' && config.colabBaseUrl.trim() !== ''
  const colabAlias =
    (typeof config?.colabModelAlias === 'string' && config.colabModelAlias.trim()) ||
    'koharu-translator'
  const localAlias = typeof config?.localModelAlias === 'string' ? config.localModelAlias.trim() : ''
  const trimmedPayloadModel = typeof payloadModel === 'string' ? payloadModel.trim() : ''
  const discovered = Array.isArray(discoveredLocalModels)
    ? discoveredLocalModels
        .map((m) => (typeof m === 'string' ? m.trim() : ''))
        .filter(Boolean)
    : []

  const localCandidate = hasLocal
    ? {
        kind: 'local',
        baseUrl: config.localBaseUrl.trim(),
        apiKey: typeof config?.localApiKey === 'string' ? config.localApiKey.trim() : '',
        model:
          localAlias ||
          discovered[0] ||
          (trimmedPayloadModel && !isColabAliasModel(trimmedPayloadModel, colabAlias)
            ? trimmedPayloadModel
            : ''),
      }
    : null

  const colabCandidate = hasColab
    ? {
        kind: 'colab',
        baseUrl: config.colabBaseUrl.trim(),
        apiKey: typeof config?.colabApiKey === 'string' ? config.colabApiKey.trim() : '',
        model: isColabAliasModel(trimmedPayloadModel, colabAlias)
          ? colabAlias
          : trimmedPayloadModel &&
              trimmedPayloadModel !== localAlias &&
              !discovered.includes(trimmedPayloadModel)
            ? trimmedPayloadModel
            : colabAlias,
      }
    : null

  if (routeMode === 'local-only') {
    return localCandidate ? [localCandidate] : []
  }
  if (routeMode === 'colab-only') {
    return colabCandidate ? [colabCandidate] : []
  }
  return [localCandidate, colabCandidate].filter(Boolean)
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    ...extraHeaders,
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
  })
  res.end(body)
}

function openAiError(message, type = 'invalid_request_error', code = null) {
  return { error: { message, type, code } }
}

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function extractMessageText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
  }
  return ''
}

function extractPageBubbles(page) {
  if (Array.isArray(page?.bubbles)) return page.bubbles
  if (Array.isArray(page?.layers)) {
    return page.layers
      .filter((l) => l && l.type === 'text')
      .map((l) => ({
        id: l.id,
        sourceText: l.content?.source?.text ?? l.sourceText ?? '',
        speaker: l.speaker ?? null,
        balloonShape: l.balloon_shape ?? l.balloonShape ?? null,
      }))
  }
  return []
}

function matchBubblesFromContext(userText, activeContext) {
  if (!activeContext || !Array.isArray(activeContext.pages) || !userText) {
    return { matchedBubbles: [], matchedPage: null }
  }
  const normalizedUser = normalizeText(userText)
  if (!normalizedUser) return { matchedBubbles: [], matchedPage: null }

  const pagesOrdered = [...activeContext.pages].sort((a, b) => {
    if (a.id === activeContext.activePageId) return -1
    if (b.id === activeContext.activePageId) return 1
    return 0
  })

  for (const page of pagesOrdered) {
    const bubbles = extractPageBubbles(page)
    const hits = []
    for (const bubble of bubbles) {
      const src = normalizeText(bubble?.sourceText ?? bubble?.source ?? '')
      if (!src) continue
      if (normalizedUser === src || normalizedUser.includes(src)) {
        hits.push({
          ...bubble,
          sourceText: bubble.sourceText ?? bubble.source,
          normalizedSource: src,
          pageLabel: page.label ?? page.id ?? '',
        })
      }
    }
    if (hits.length > 0) {
      // Exact match takes precedence over substring matches if multiple hit.
      const exact = hits.filter((h) => h.normalizedSource === normalizedUser)
      return {
        matchedBubbles: exact.length > 0 ? exact : hits,
        matchedPage: page,
      }
    }
  }

  return { matchedBubbles: [], matchedPage: null }
}

function resolveCharacter(ref, cast = [], glossary = []) {
  if (!ref) return null
  const needle = String(ref).trim().toLowerCase()
  const fromCast = cast.find(
    (c) =>
      String(c.id).toLowerCase() === needle ||
      String(c.displayName ?? '').trim().toLowerCase() === needle ||
      (Array.isArray(c.sourceNames) &&
        c.sourceNames.some((s) => String(s).trim().toLowerCase() === needle)),
  )
  if (fromCast) return fromCast

  const fromGlossary = glossary.find(
    (g) =>
      String(g.id).toLowerCase() === needle ||
      String(g.source ?? '').trim().toLowerCase() === needle ||
      String(g.translation ?? '').trim().toLowerCase() === needle,
  )
  if (!fromGlossary) return null
  return {
    id: fromGlossary.id,
    sourceNames: fromGlossary.source ? [fromGlossary.source] : [],
    displayName: fromGlossary.translation || fromGlossary.source || fromGlossary.id,
    gender: fromGlossary.character?.gender ?? 'unspecified',
    firstPerson: fromGlossary.character?.firstPerson ?? null,
    secondPerson: fromGlossary.character?.secondPerson ?? null,
    tone: fromGlossary.character?.tone ?? null,
    honorificPolicy: fromGlossary.character?.honorificPolicy ?? null,
  }
}

function resolveAddressee(matchedBubbles, matchedPage, cast, glossary) {
  const pageBubbles = extractPageBubbles(matchedPage)
  if (!matchedPage || pageBubbles.length === 0 || matchedBubbles.length === 0) {
    return { addresseeName: null, addresseeGender: null }
  }
  const speakerIds = new Set(matchedBubbles.map((b) => b.speaker).filter(Boolean))
  for (const bubble of pageBubbles) {
    if (!bubble?.speaker || speakerIds.has(bubble.speaker)) continue
    const other = resolveCharacter(bubble.speaker, cast, glossary)
    if (other?.displayName) {
      return {
        addresseeName: other.displayName,
        addresseeGender: other.gender ?? null,
      }
    }
  }
  return { addresseeName: null, addresseeGender: null }
}

function extractTranslatedPairs(matchedBubbles, assistantText, cast, glossary) {
  if (!matchedBubbles.length || !assistantText || !assistantText.trim()) return []
  const trimmed = assistantText.trim()

  const resolveSpeakerName = (speakerRef) => {
    if (!speakerRef) return null
    return resolveCharacter(speakerRef, cast, glossary)?.displayName ?? String(speakerRef)
  }

  if (matchedBubbles.length === 1) {
    const b = matchedBubbles[0]
    let translation = trimmed
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed) && typeof parsed[0] === 'string') translation = parsed[0]
      else if (parsed && typeof parsed === 'object') {
        const vals = Object.values(parsed).filter((v) => typeof v === 'string')
        if (vals.length === 1) translation = vals[0]
      }
    } catch {}
    translation = translation.replace(/^\[1\]\s*/, '').trim()
    if (!translation) return []
    return [
      {
        source: b.sourceText,
        translation,
        speakerName: resolveSpeakerName(b.speaker),
        pageLabel: b.pageLabel ?? null,
      },
    ]
  }

  // Multi-bubble unambiguous pairing when counts match JSON array/object or numbered lines.
  try {
    const parsed = JSON.parse(trimmed)
    const values = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? Object.values(parsed)
        : null
    if (Array.isArray(values) && values.length === matchedBubbles.length) {
      return matchedBubbles
        .map((b, i) => ({
          source: b.sourceText,
          translation: typeof values[i] === 'string' ? values[i].trim() : '',
          speakerName: resolveSpeakerName(b.speaker),
          pageLabel: b.pageLabel ?? null,
        }))
        .filter((p) => p.translation)
    }
  } catch {}

  const numberedLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.match(/^(?:\[\d+\]|\d+[.):])\s*(.+)$/))
    .filter(Boolean)
    .map((m) => m[1].trim())
  if (numberedLines.length === matchedBubbles.length) {
    return matchedBubbles
      .map((b, i) => ({
        source: b.sourceText,
        translation: numberedLines[i],
        speakerName: resolveSpeakerName(b.speaker),
        pageLabel: b.pageLabel ?? null,
      }))
      .filter((p) => p.translation)
  }

  return []
}

function injectSystemModifications(messages, { colabSystemDirective, seriesContext }) {
  const nextMessages = messages.map((m) => ({ ...m }))
  const sysIdx = nextMessages.findIndex((m) => m?.role === 'system')
  const directive = typeof colabSystemDirective === 'string' ? colabSystemDirective.trim() : ''

  if (sysIdx >= 0) {
    let content = extractMessageText(nextMessages[sysIdx].content)
    if (directive && !content.includes(directive)) {
      content = content ? `${directive}\n\n${content}` : directive
    }
    if (seriesContext) {
      content = content ? `${content}\n\n${seriesContext}` : seriesContext
    }
    nextMessages[sysIdx].content = content
  } else if (directive || seriesContext) {
    const content = [directive, seriesContext].filter(Boolean).join('\n\n')
    nextMessages.unshift({ role: 'system', content })
  }
  return nextMessages
}

export function createColabProxy({ getConfig, seriesStore, fetchFn = fetch }) {
  let activeContext = null
  const localModelsCache = new Map()

  function setActiveContext(snapshot) {
    activeContext = snapshot && typeof snapshot === 'object' ? snapshot : null
  }

  function getActiveContext() {
    return activeContext
  }

  async function fetchWithHeaderTimeout(url, init, timeoutMs) {
    if (!(timeoutMs > 0)) {
      return fetchFn(url, init)
    }
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(new Error(`Upstream header timeout after ${timeoutMs}ms`)),
      timeoutMs,
    )
    try {
      return await fetchFn(url, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  async function probeLocalModelsCached(localBaseUrl, apiKey, incomingAuth) {
    const cacheKey = `${localBaseUrl}|${typeof apiKey === 'string' ? apiKey.trim() : ''}`
    const cached = localModelsCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, models: cached.models }
    }

    const headers = {}
    const auth = resolveOutgoingAuthorization(incomingAuth, apiKey)
    if (auth) headers.authorization = auth

    try {
      const parseModelsList = (payload) => {
        const rawList = Array.isArray(payload?.data)
          ? payload.data
          : Array.isArray(payload?.models)
            ? payload.models
            : []
        return rawList
          .map((m) =>
            typeof m === 'string'
              ? m.trim()
              : typeof m?.id === 'string'
                ? m.id.trim()
                : typeof m?.name === 'string'
                  ? m.name.trim()
                  : '',
          )
          .filter(Boolean)
      }

      const upstreamRes = await fetchWithHeaderTimeout(
        `${localBaseUrl}/models`,
        { method: 'GET', headers, redirect: 'error' },
        LOCAL_PROBE_TIMEOUT_MS,
      )
      let models = []
      if (upstreamRes.ok) {
        const data = await upstreamRes.json().catch(() => null)
        models = parseModelsList(data)
      }

      if (models.length === 0 && /\/v1$/i.test(localBaseUrl)) {
        const tagsUrl = `${localBaseUrl.replace(/\/v1$/i, '')}/api/tags`
        try {
          const tagsRes = await fetchWithHeaderTimeout(
            tagsUrl,
            { method: 'GET', headers, redirect: 'error' },
            LOCAL_PROBE_TIMEOUT_MS,
          )
          if (tagsRes.ok) {
            const tagsData = await tagsRes.json().catch(() => null)
            const tagModels = parseModelsList(tagsData)
            if (tagModels.length > 0) {
              localModelsCache.set(cacheKey, { ok: true, models: tagModels, expiresAt: Date.now() + LOCAL_PROBE_TTL_MS })
              return { ok: true, models: tagModels }
            }
          }
        } catch {
          // Ignore secondary /api/tags failure and report primary /models outcome below
        }
      }

      if (!upstreamRes.ok) {
        return { ok: false, models: [], error: `HTTP ${upstreamRes.status}` }
      }
      if (models.length > 0) {
        localModelsCache.set(cacheKey, { ok: true, models, expiresAt: Date.now() + LOCAL_PROBE_TTL_MS })
      }
      return { ok: true, models }
    } catch (err) {
      return { ok: false, models: [], error: err?.message || String(err) }
    }
  }

  async function handleModelsRequest(req, res) {
    const config = await getConfig()
    const routeMode = config?.translationRouteMode || 'local-first'
    const includeLocal = routeMode !== 'colab-only'
    const includeColab = routeMode !== 'local-only'
    const colabAlias =
      (typeof config?.colabModelAlias === 'string' && config.colabModelAlias.trim()) ||
      'koharu-translator'
    const localAlias = typeof config?.localModelAlias === 'string' ? config.localModelAlias.trim() : ''
    const incomingAuth = req?.headers?.authorization

    const merged = new Map()
    const addModel = (entry) => {
      const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
      if (!id || merged.has(id)) return
      merged.set(id, { ...entry, id })
    }

    if (includeLocal && typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== '') {
      try {
        const localBaseUrl = validateEndpointUrl(config.localBaseUrl, 'Local URL')
        const probe = await probeLocalModelsCached(localBaseUrl, config?.localApiKey, incomingAuth)
        if (probe.ok) {
          for (const id of probe.models) {
            addModel({ id, object: 'model', owned_by: 'local' })
          }
        }
      } catch {}
      if (localAlias) {
        addModel({ id: localAlias, object: 'model', owned_by: 'koharu-agy-bridge' })
      }
    }

    if (includeColab) {
      if (typeof config?.colabBaseUrl === 'string' && config.colabBaseUrl.trim() !== '') {
        try {
          const colabBaseUrl = validateEndpointUrl(config.colabBaseUrl, 'Colab URL')
          const headers = {}
          const auth = resolveOutgoingAuthorization(incomingAuth, config?.colabApiKey)
          if (auth) headers.authorization = auth
          const upstreamRes = await fetchWithHeaderTimeout(
            `${colabBaseUrl}/models`,
            { method: 'GET', headers, redirect: 'error' },
            3000,
          )
          if (upstreamRes.ok) {
            const data = await upstreamRes.json()
            const list = Array.isArray(data?.data) ? data.data : []
            for (const item of list) {
              if (item && typeof item === 'object') addModel(item)
            }
          }
        } catch {}
      }
      addModel({ id: colabAlias, object: 'model', owned_by: 'koharu-agy-bridge' })
    }

    sendJson(res, 200, { object: 'list', data: [...merged.values()] })
  }

  async function handleChatCompletions(req, res, bodyText) {
    let payload
    try {
      payload = JSON.parse(bodyText)
    } catch {
      sendJson(res, 400, openAiError('Invalid JSON request body.', 'invalid_request_error', 'invalid_json'))
      return
    }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.messages)) {
      sendJson(res, 400, openAiError('Request body must include a messages array.', 'invalid_request_error', 'invalid_messages'))
      return
    }

    const config = await getConfig()
    const routeMode = config?.translationRouteMode || 'local-first'
    const hasRawLocal = typeof config?.localBaseUrl === 'string' && config.localBaseUrl.trim() !== ''
    const hasRawColab = typeof config?.colabBaseUrl === 'string' && config.colabBaseUrl.trim() !== ''

    let validatedLocalUrl = ''
    let validatedColabUrl = ''

    if (routeMode === 'local-only') {
      try {
        validatedLocalUrl = validateEndpointUrl(config?.localBaseUrl ?? '', 'Local URL')
      } catch (err) {
        sendJson(res, 400, openAiError(err.message, 'invalid_request_error', 'invalid_local_base_url'))
        return
      }
    } else if (routeMode === 'colab-only') {
      try {
        validatedColabUrl = validateEndpointUrl(config?.colabBaseUrl ?? '', 'Colab URL')
      } catch (err) {
        sendJson(res, 400, openAiError(err.message, 'invalid_request_error', 'invalid_colab_base_url'))
        return
      }
    } else {
      if (hasRawLocal) {
        try {
          validatedLocalUrl = validateEndpointUrl(config.localBaseUrl, 'Local URL')
        } catch (err) {
          sendJson(res, 400, openAiError(err.message, 'invalid_request_error', 'invalid_local_base_url'))
          return
        }
      }
      if (hasRawColab) {
        try {
          validatedColabUrl = validateEndpointUrl(config.colabBaseUrl, 'Colab URL')
        } catch (err) {
          sendJson(res, 400, openAiError(err.message, 'invalid_request_error', 'invalid_colab_base_url'))
          return
        }
      }
      if (!validatedLocalUrl && !validatedColabUrl) {
        sendJson(
          res,
          400,
          openAiError('No upstream URL configured for translation.', 'invalid_request_error', 'no_upstream_configured'),
        )
        return
      }
    }

    const validatedConfig = {
      ...config,
      localBaseUrl: validatedLocalUrl,
      colabBaseUrl: validatedColabUrl,
    }

    const incomingAuth = req?.headers?.authorization
    const failures = []
    let discoveredLocalModels = []
    let localProbeFailed = false
    const hasExplicitLocalModel =
      typeof config?.localModelAlias === 'string' && config.localModelAlias.trim() !== ''

    if (routeMode !== 'colab-only' && validatedLocalUrl && !hasExplicitLocalModel) {
      const probe = await probeLocalModelsCached(validatedLocalUrl, config?.localApiKey, incomingAuth)
      if (!probe.ok) {
        localProbeFailed = true
        failures.push({ kind: 'local', detail: probe.error || 'probe failed' })
        if (routeMode === 'local-only' || !validatedColabUrl) {
          sendJson(
            res,
            502,
            openAiError(
              `Upstream failed (local: ${probe.error || 'probe failed'})`,
              'upstream_error',
              'local_unreachable',
            ),
          )
          return
        }
      } else {
        discoveredLocalModels = probe.models
      }
    }

    let candidates = buildUpstreamCandidates(validatedConfig, payload.model, discoveredLocalModels)
    if (localProbeFailed) {
      candidates = candidates.filter((c) => c.kind !== 'local')
    }

    const localCandidate = candidates.find((c) => c.kind === 'local')
    if (localCandidate && !localCandidate.model) {
      if (routeMode === 'local-only') {
        sendJson(
          res,
          400,
          openAiError(
            'No local model configured or discovered for local-only route.',
            'invalid_request_error',
            'no_local_model_configured',
          ),
        )
        return
      }
      failures.push({ kind: 'local', detail: 'no local model configured or discovered' })
      candidates = candidates.filter((c) => c.kind !== 'local')
      if (candidates.length === 0) {
        sendJson(
          res,
          400,
          openAiError(
            'No local model configured and no fallback upstream available.',
            'invalid_request_error',
            'no_local_model_configured',
          ),
        )
        return
      }
    }

    if (candidates.length === 0) {
      sendJson(
        res,
        400,
        openAiError('No upstream URL configured for translation.', 'invalid_request_error', 'no_upstream_configured'),
      )
      return
    }

    const existingSystemText = payload.messages
      .filter((m) => m?.role === 'system')
      .map((m) => extractMessageText(m.content))
      .join('\n')

    const userText = payload.messages
      .filter((m) => m?.role === 'user')
      .map((m) => extractMessageText(m.content))
      .join('\n')

    let seriesBundle = null
    if (activeContext?.seriesSlug && seriesStore) {
      try {
        seriesBundle = await seriesStore.getSeries(activeContext.seriesSlug)
      } catch {}
    }
    if (!seriesBundle && activeContext?.projectName && seriesStore) {
      seriesBundle = await seriesStore.ensureSeriesForProject(
        activeContext.projectName,
        activeContext.targetLanguage || 'th',
      )
    }

    const cast = seriesBundle?.cast ?? []
    const glossary = Array.isArray(activeContext?.glossary)
      ? activeContext.glossary
      : Array.isArray(activeContext?.glossary?.entries)
        ? activeContext.glossary.entries
        : []
    const { matchedBubbles, matchedPage } = matchBubblesFromContext(userText, activeContext)

    const activeSpeakers = []
    const seenSpeakerKeys = new Set()
    for (const b of matchedBubbles) {
      if (!b.speaker) continue
      const resolved = resolveCharacter(b.speaker, cast, glossary)
      if (resolved && !seenSpeakerKeys.has(resolved.id)) {
        seenSpeakerKeys.add(resolved.id)
        activeSpeakers.push(resolved)
      }
    }

    const { addresseeName, addresseeGender } = resolveAddressee(matchedBubbles, matchedPage, cast, glossary)
    const primaryBalloonShape = matchedBubbles.find((b) => b.balloonShape)?.balloonShape ?? null

    const seriesContext = seriesBundle
      ? buildBudgetedSeriesContext({
          existingSystemText,
          activeSpeakers,
          addresseeName,
          addresseeGender,
          balloonShape: primaryBalloonShape,
          storyState: seriesBundle.story,
          maxTokens: config?.colabContextBudgetTokens ?? 380,
        })
      : ''

    const updatedMessages = injectSystemModifications(payload.messages, {
      colabSystemDirective: config?.colabSystemDirective ?? '',
      seriesContext,
    })

    const localTimeoutMs =
      Number.isFinite(Number(config?.localRequestTimeoutMs)) && Number(config.localRequestTimeoutMs) > 0
        ? Number(config.localRequestTimeoutMs)
        : DEFAULT_LOCAL_REQUEST_TIMEOUT_MS

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]
      const hasNext = i < candidates.length - 1
      const outgoingBody = {
        ...payload,
        model: candidate.model,
        messages: updatedMessages,
      }

      const outgoingHeaders = { 'content-type': 'application/json' }
      const auth = resolveOutgoingAuthorization(incomingAuth, candidate.apiKey)
      if (auth) {
        outgoingHeaders.authorization = auth
      }

      let upstreamRes
      try {
        upstreamRes = await fetchWithHeaderTimeout(
          `${candidate.baseUrl}/chat/completions`,
          {
            method: 'POST',
            headers: outgoingHeaders,
            body: JSON.stringify(outgoingBody),
            redirect: 'error',
          },
          candidate.kind === 'local' ? localTimeoutMs : 0,
        )
      } catch (err) {
        failures.push({ kind: candidate.kind, detail: err?.message || String(err) })
        continue
      }

      if (upstreamRes.status >= 500) {
        if (hasNext) {
          await upstreamRes.body?.cancel?.().catch(() => {})
          failures.push({ kind: candidate.kind, detail: `HTTP ${upstreamRes.status}` })
        } else {
          const errSnippet = await upstreamRes.text().catch(() => '')
          failures.push({
            kind: candidate.kind,
            detail: `HTTP ${upstreamRes.status}${errSnippet ? `: ${errSnippet.slice(0, 200)}` : ''}`,
          })
        }
        continue
      }

      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text().catch(() => '')
        const errHeaders = { 'x-koharu-upstream-kind': candidate.kind }
        try {
          sendJson(res, upstreamRes.status, JSON.parse(errText), errHeaders)
        } catch {
          sendJson(
            res,
            upstreamRes.status,
            openAiError(errText || `Upstream HTTP ${upstreamRes.status}`, 'upstream_error'),
            errHeaders,
          )
        }
        return
      }

      const upstreamHeaders = {
        'x-koharu-upstream-kind': candidate.kind,
        ...(failures.length > 0
          ? { 'x-koharu-upstream-fallback': failures.map((f) => f.kind).join(',') }
          : {}),
      }

      const contentType = upstreamRes.headers.get('content-type') || ''
      const isStream = Boolean(payload.stream) || contentType.includes('text/event-stream')
      const seriesSlug = seriesBundle?.manifest?.slug ?? null

      if (isStream && upstreamRes.body) {
        res.writeHead(200, {
          ...upstreamHeaders,
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })
        const reader = upstreamRes.body.getReader()
        const decoder = new TextDecoder()
        let sseBuffer = ''
        const assembledChunks = []

        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const buf = Buffer.isBuffer(value)
              ? value
              : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            res.write(buf)
            sseBuffer += decoder.decode(buf, { stream: true })
            let nlIdx
            while ((nlIdx = sseBuffer.indexOf('\n')) >= 0) {
              const line = sseBuffer.slice(0, nlIdx).trim()
              sseBuffer = sseBuffer.slice(nlIdx + 1)
              if (!line.startsWith('data:')) continue
              const dataPart = line.slice(5).trim()
              if (!dataPart || dataPart === '[DONE]') continue
              try {
                const evt = JSON.parse(dataPart)
                const deltaText =
                  evt?.choices?.[0]?.delta?.content ?? evt?.choices?.[0]?.message?.content ?? ''
                if (typeof deltaText === 'string' && deltaText) {
                  assembledChunks.push(deltaText)
                }
              } catch {}
            }
          }
        } finally {
          const finalText = assembledChunks.join('')
          if (seriesSlug && seriesStore && matchedBubbles.length > 0 && finalText) {
            const pairs = extractTranslatedPairs(matchedBubbles, finalText, cast, glossary)
            if (pairs.length > 0) {
              await seriesStore.appendTranslatedLines(seriesSlug, pairs).catch(() => {})
            }
          }
          res.end()
        }
        return
      }

      const rawResponseText = await upstreamRes.text()
      try {
        const json = JSON.parse(rawResponseText)
        const assistantText = json?.choices?.[0]?.message?.content ?? ''
        if (seriesSlug && seriesStore && matchedBubbles.length > 0 && typeof assistantText === 'string') {
          const pairs = extractTranslatedPairs(matchedBubbles, assistantText, cast, glossary)
          if (pairs.length > 0) {
            await seriesStore.appendTranslatedLines(seriesSlug, pairs).catch(() => {})
          }
        }
        sendJson(res, 200, json, upstreamHeaders)
      } catch {
        res.writeHead(200, {
          ...upstreamHeaders,
          'content-type': contentType || 'application/json; charset=utf-8',
        })
        res.end(rawResponseText)
      }
      return
    }

    const summary = failures.map((f) => `${f.kind}: ${f.detail}`).join('; ')
    sendJson(
      res,
      502,
      openAiError(`Upstream failed (${summary})`, 'upstream_error', 'upstream_failed'),
    )
  }

  return {
    setActiveContext,
    getActiveContext,
    handleModelsRequest,
    handleChatCompletions,
  }
}
