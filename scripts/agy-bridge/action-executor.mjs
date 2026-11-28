const VALID_BALLOON_SHAPES = new Set([
  'normal_speech',
  'shout',
  'thought',
  'whisper',
  'narration',
])
const VALID_ALIGNMENTS = new Set(['Start', 'Center', 'End', 'Justify'])
const VALID_WRITING_MODES = new Set(['Horizontal', 'Vertical'])
const VALID_FONT_STYLES = new Set(['normal', 'italic', 'oblique'])

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

/**
 * Expands a normalized [x, y, w, h] (0..1000) portrait box by +15% per side,
 * clamps to image bounds, and enforces >= 64px min / <= 256px max output edge.
 */
export function computePaddedPortraitRect(normalizedBox, imgWidth, imgHeight) {
  const safeW = Math.max(1, Number(imgWidth) || 1)
  const safeH = Math.max(1, Number(imgHeight) || 1)
  const [nx, ny, nw, nh] = Array.isArray(normalizedBox)
    ? normalizedBox
    : [normalizedBox?.x ?? 0, normalizedBox?.y ?? 0, normalizedBox?.w ?? 100, normalizedBox?.h ?? 100]

  const px = (clampNumber(Number(nx) || 0, 0, 1000) / 1000) * safeW
  const py = (clampNumber(Number(ny) || 0, 0, 1000) / 1000) * safeH
  const pw = Math.max(1, (clampNumber(Number(nw) || 1, 1, 1000) / 1000) * safeW)
  const ph = Math.max(1, (clampNumber(Number(nh) || 1, 1, 1000) / 1000) * safeH)

  const padX = pw * 0.15
  const padY = ph * 0.15

  const sx = Math.max(0, Math.floor(px - padX))
  const sy = Math.max(0, Math.floor(py - padY))
  const right = Math.min(safeW, Math.ceil(px + pw + padX))
  const bottom = Math.min(safeH, Math.ceil(py + ph + padY))
  const sw = Math.max(1, right - sx)
  const sh = Math.max(1, bottom - sy)

  const minEdge = Math.min(sw, sh)
  const maxEdge = Math.max(sw, sh)
  let scale = 1
  if (minEdge < 64) {
    scale = 64 / minEdge
  } else if (maxEdge > 256) {
    scale = 256 / maxEdge
  }

  const width = clampNumber(Math.round(sw * scale), 64, 256)
  const height = clampNumber(Math.round(sh * scale), 64, 256)
  return { sx, sy, sw, sh, width, height }
}

/**
 * Returns true if the page has 0 non-empty text layers or if every non-SFX
 * text layer already has both speaker and balloon_shape assigned.
 */
export function shouldSkipAutoPreparePage(page) {
  const layers = Array.isArray(page?.layers) ? page.layers : []
  const nonEmptyTextLayers = layers.filter(
    (layer) =>
      layer?.type === 'text' &&
      typeof layer?.content?.source?.text === 'string' &&
      layer.content.source.text.trim().length > 0,
  )
  if (nonEmptyTextLayers.length === 0) return true

  const nonSfxLayers = nonEmptyTextLayers.filter(
    (layer) => String(layer?.content?.role ?? '').toLowerCase() !== 'sfx',
  )
  return nonSfxLayers.every(
    (layer) =>
      layer.speaker !== null &&
      layer.speaker !== undefined &&
      layer.balloon_shape !== null &&
      layer.balloon_shape !== undefined,
  )
}

function pickFallbackFont(availableFonts, currentFontName) {
  if (!Array.isArray(availableFonts) || availableFonts.length === 0) {
    return { name: currentFontName ?? null, family: null }
  }
  if (currentFontName) {
    const existing = availableFonts.find(
      (f) => f.name.toLowerCase() === String(currentFontName).toLowerCase(),
    )
    if (existing) return { name: existing.name, family: existing }
  }
  const thaiOrBundled =
    availableFonts.find((f) => f.metadata?.primary_script === 'Thai') ??
    availableFonts.find((f) => Array.isArray(f.sources) && f.sources.includes('bundled')) ??
    availableFonts[0]
  return { name: thaiOrBundled.name, family: thaiOrBundled }
}

function snapFontWeight(requestedWeight, family) {
  const numeric = Number.isFinite(Number(requestedWeight))
    ? Math.round(Number(requestedWeight))
    : 400
  const faces = Array.isArray(family?.faces) ? family.faces : []
  if (faces.length === 0) return clampNumber(numeric, 100, 900)

  for (const face of faces) {
    if (
      face.weight_range &&
      numeric >= face.weight_range.minimum &&
      numeric <= face.weight_range.maximum
    ) {
      return numeric
    }
  }

  let bestWeight = faces[0].weight ?? 400
  let bestDist = Math.abs(bestWeight - numeric)
  for (const face of faces) {
    const w = Number(face.weight ?? 400)
    const dist = Math.abs(w - numeric)
    if (dist < bestDist) {
      bestDist = dist
      bestWeight = w
    }
  }
  return bestWeight
}

/**
 * Validates and snaps typography fields strictly against Koharu's available FontFamily list.
 */
export function validateTypographyUpdate(action, availableFonts = [], currentTypography = null) {
  const patch = action?.typography && typeof action.typography === 'object' ? action.typography : action ?? {}
  const base = {
    preferred_font: currentTypography?.preferred_font ?? null,
    font_weight: currentTypography?.font_weight ?? 400,
    font_style: currentTypography?.font_style ?? 'normal',
    size: currentTypography?.size ?? null,
    auto_fit: currentTypography?.auto_fit ?? true,
    color: currentTypography?.color ?? [0, 0, 0, 255],
    stroke_color: currentTypography?.stroke_color ?? [255, 255, 255, 255],
    stroke_width: currentTypography?.stroke_width ?? 0,
    alignment: currentTypography?.alignment ?? 'Center',
    writing_mode: currentTypography?.writing_mode ?? 'Horizontal',
  }

  const requestedFont = patch.preferred_font ?? patch.preferredFont ?? base.preferred_font
  const fonts = Array.isArray(availableFonts) ? availableFonts : []
  let matchedFamily = requestedFont
    ? fonts.find((f) => f.name.toLowerCase() === String(requestedFont).toLowerCase()) ?? null
    : null
  let resolvedFontName = matchedFamily ? matchedFamily.name : requestedFont

  if (fonts.length > 0 && !matchedFamily) {
    const fallback = pickFallbackFont(fonts, base.preferred_font)
    resolvedFontName = fallback.name
    matchedFamily = fallback.family
  }

  const requestedWeight = patch.font_weight ?? patch.fontWeight ?? base.font_weight
  const resolvedWeight = snapFontWeight(requestedWeight, matchedFamily)

  let resolvedStyle = patch.font_style ?? patch.fontStyle ?? base.font_style ?? 'normal'
  if (!VALID_FONT_STYLES.has(resolvedStyle)) resolvedStyle = 'normal'
  if (matchedFamily?.faces?.length) {
    const hasStyle = matchedFamily.faces.some((f) => f.style === resolvedStyle)
    if (!hasStyle) {
      resolvedStyle = VALID_FONT_STYLES.has(matchedFamily.faces[0].style)
        ? matchedFamily.faces[0].style
        : 'normal'
    }
  }

  const rawSize = patch.size !== undefined ? patch.size : base.size
  const resolvedSize =
    rawSize === null || rawSize === undefined
      ? null
      : Number.isFinite(Number(rawSize)) && Number(rawSize) > 0
        ? Number(rawSize)
        : base.size

  const rawAlignment = patch.alignment ?? base.alignment
  const resolvedAlignment = VALID_ALIGNMENTS.has(rawAlignment) ? rawAlignment : 'Center'

  const rawWriting = patch.writing_mode ?? patch.writingMode ?? base.writing_mode
  const resolvedWriting = VALID_WRITING_MODES.has(rawWriting) ? rawWriting : 'Horizontal'

  const rawAutoFit = patch.auto_fit !== undefined ? patch.auto_fit : patch.autoFit
  const rawStrokeColor = patch.stroke_color !== undefined ? patch.stroke_color : patch.strokeColor
  const rawStrokeWidth = patch.stroke_width !== undefined ? patch.stroke_width : patch.strokeWidth
  const resolvedStrokeWidth =
    rawStrokeWidth !== undefined
      ? rawStrokeWidth === null
        ? null
        : Math.max(0, Number(rawStrokeWidth) || 0)
      : base.stroke_width

  return {
    preferred_font: resolvedFontName,
    font_weight: resolvedWeight,
    font_style: resolvedStyle,
    size: resolvedSize,
    auto_fit: typeof rawAutoFit === 'boolean' ? rawAutoFit : Boolean(base.auto_fit),
    color: Array.isArray(patch.color) ? patch.color : base.color,
    stroke_color: Array.isArray(rawStrokeColor) ? rawStrokeColor : base.stroke_color,
    stroke_width: resolvedStrokeWidth,
    alignment: resolvedAlignment,
    writing_mode: resolvedWriting,
  }
}

function buildTempCharacterLookup(glossaryEntries, newCharacters) {
  const map = new Map()
  const byName = new Map()
  for (const entry of glossaryEntries ?? []) {
    if (entry.source) byName.set(entry.source.trim().toLowerCase(), entry.id)
    if (entry.translation) byName.set(entry.translation.trim().toLowerCase(), entry.id)
  }
  for (const ch of newCharacters ?? []) {
    const tempId = ch.tempId ?? ch.id
    if (!tempId) continue
    const candidates = [ch.displayName, ...(ch.sourceNames ?? [])].filter(Boolean)
    for (const c of candidates) {
      const hit = byName.get(String(c).trim().toLowerCase())
      if (hit) {
        map.set(tempId, hit)
        break
      }
    }
  }
  return map
}

function resolveSpeakerValue(rawSpeaker, createdCharacterMap) {
  if (rawSpeaker === null || rawSpeaker === undefined) return null
  const str = String(rawSpeaker)
  if (createdCharacterMap.has(str)) return createdCharacterMap.get(str)
  return str
}

async function ensureActivePage(hostRpc, state, targetPageId) {
  if (!targetPageId || state.currentPageId === targetPageId) return
  const sel = await hostRpc.invoke('select_page', { page: targetPageId })
  state.currentPageId = targetPageId
  state.currentPage = sel?.page ?? (await hostRpc.invoke('get_page'))
}

/**
 * Executes a structured AgyResponse against Koharu via the HostRpcClient,
 * enforcing fresh revision reads, font snapping, anchor page restoration,
 * and delete_layers confirmation gating.
 */
export async function executeAgyResponse({
  hostRpc,
  pageId,
  response,
  availableFonts = null,
  cropPortraitFn = null,
  bridgeFetch = null,
  seriesSlug = null,
  page = null,
  onRequireDeleteConfirmation = null,
}) {
  const anchorProject = await hostRpc.invoke('get_project')
  const anchorPageId = anchorProject?.active_page ?? null
  const state = {
    currentPageId: anchorPageId,
    currentPage: page ?? null,
  }

  if (pageId && state.currentPageId !== pageId) {
    await ensureActivePage(hostRpc, state, pageId)
  } else if (!state.currentPage) {
    state.currentPage = await hostRpc.invoke('get_page')
  }

  const fonts = availableFonts ?? (await hostRpc.invoke('get_fonts')) ?? []
  let glossary = await hostRpc.invoke('get_glossary')
  const createdCharacterMap = buildTempCharacterLookup(glossary?.entries, response?.newCharacters)

  for (const ch of response?.newCharacters ?? []) {
    const tempId = ch.tempId ?? ch.id
    let realId = tempId ? createdCharacterMap.get(tempId) : null
    if (!realId) {
      glossary = await hostRpc.invoke('get_glossary')
      const sourceText = ch.sourceNames?.[0] || ch.displayName || tempId || 'Character'
      const beforeIds = new Set((glossary?.entries ?? []).map((e) => e.id))
      const updatedGlossary = await hostRpc.invoke('add_glossary_entry', {
        expectedRevision: glossary.revision,
        draft: {
          source: sourceText,
          translation: ch.displayName || sourceText,
          kind: 'person',
          enabled: true,
          character: null,
        },
      })
      const created =
        (updatedGlossary?.entries ?? []).find((e) => !beforeIds.has(e.id)) ??
        (updatedGlossary?.entries ?? []).find((e) => e.source === sourceText) ??
        null
      realId = created?.id ?? null
      if (realId) {
        const hasProfile =
          Boolean(ch.gender && ch.gender !== 'unspecified') ||
          ch.firstPerson != null ||
          ch.secondPerson != null ||
          ch.tone != null ||
          ch.customInstructions != null ||
          ch.honorificPolicy != null
        if (hasProfile || created?.character == null) {
          const profileRevision = updatedGlossary?.revision ?? glossary.revision + 1
          await hostRpc.invoke('update_character_profile', {
            expectedRevision: profileRevision,
            entryId: realId,
            profile: {
              id: realId,
              gender: ch.gender || 'unspecified',
              firstPerson: ch.firstPerson ?? null,
              secondPerson: ch.secondPerson ?? null,
              tone: ch.tone ?? null,
              customInstructions: ch.customInstructions ?? null,
              honorificPolicy: ch.honorificPolicy ?? null,
            },
          })
        }
      }
      if (tempId && realId) createdCharacterMap.set(tempId, realId)
    }

    if (realId && bridgeFetch && seriesSlug) {
      await bridgeFetch(`/api/series/${encodeURIComponent(seriesSlug)}/characters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: realId,
          sourceNames: ch.sourceNames ?? [ch.displayName].filter(Boolean),
          displayName: ch.displayName || ch.sourceNames?.[0] || realId,
          isUnnamedPlaceholder: Boolean(ch.isUnnamedPlaceholder),
          gender: ch.gender || 'unspecified',
          firstPerson: ch.firstPerson ?? null,
          secondPerson: ch.secondPerson ?? null,
          tone: ch.tone ?? null,
          honorificPolicy: ch.honorificPolicy ?? null,
          customInstructions: ch.customInstructions ?? null,
          visualTraits: ch.visualTraits ?? '',
        }),
      }).catch(() => undefined)
    }

    if (realId && ch.portraitBoxNormalized && typeof cropPortraitFn === 'function') {
      const targetCropPageId = pageId ?? state.currentPageId
      const crop = await cropPortraitFn(ch.portraitBoxNormalized, ch, realId, targetCropPageId).catch(() => null)
      if (crop?.base64 && bridgeFetch && seriesSlug) {
        await bridgeFetch(
          `/api/series/${encodeURIComponent(seriesSlug)}/characters/${encodeURIComponent(realId)}/portrait`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              base64: crop.base64,
              mimeType: crop.mimeType || 'image/webp',
              source: 'auto-crop',
            }),
          },
        ).catch(() => undefined)
      }
    }
  }

  const actions = Array.isArray(response?.actions) ? response.actions : []
  const deleteActions = []
  const appliedActions = []

  for (const action of actions) {
    if (!action || typeof action !== 'object') continue
    if (action.type === 'delete_layers') {
      deleteActions.push(action)
      continue
    }

    const targetPageId = action.pageId ?? pageId ?? state.currentPageId
    await ensureActivePage(hostRpc, state, targetPageId)

    switch (action.type) {
      case 'set_speaker':
      case 'set_bubble_speaker': {
        const freshProj = await hostRpc.invoke('get_project')
        const rawSpeaker = action.speakerId !== undefined ? action.speakerId : action.speaker
        const speakerId = resolveSpeakerValue(rawSpeaker ?? null, createdCharacterMap)
        await hostRpc.invoke('set_bubble_speaker', {
          expectedRevision: freshProj.revision,
          layer: action.layerId,
          speaker: speakerId,
        })
        appliedActions.push(action)
        break
      }
      case 'set_balloon_shape': {
        const rawShape = action.balloonShape !== undefined ? action.balloonShape : action.shape
        const shape = VALID_BALLOON_SHAPES.has(rawShape) ? rawShape : null
        const freshProj = await hostRpc.invoke('get_project')
        await hostRpc.invoke('set_balloon_shape', {
          expectedRevision: freshProj.revision,
          layer: action.layerId,
          shape,
        })
        appliedActions.push(action)
        break
      }
      case 'set_typography': {
        const existingLayer = state.currentPage?.layers?.find((l) => l.id === action.layerId)
        const validated = validateTypographyUpdate(action, fonts, existingLayer?.typography ?? null)
        await hostRpc.invoke('set_typography', {
          updates: [{ layer: action.layerId, typography: validated }],
        })
        appliedActions.push(action)
        break
      }
      case 'fix_source_text':
      case 'set_source_text': {
        const srcText = action.sourceText !== undefined ? action.sourceText : action.text
        await hostRpc.invoke('set_source_text', {
          layer: action.layerId,
          text: String(srcText ?? ''),
        })
        appliedActions.push(action)
        break
      }
      case 'set_translation': {
        const transText = action.translation !== undefined ? action.translation : action.text
        await hostRpc.invoke('set_translation', {
          layer: action.layerId,
          text: transText == null ? null : String(transText),
        })
        appliedActions.push(action)
        break
      }
      case 'set_visibility': {
        const layerIds = Array.isArray(action.layerIds)
          ? action.layerIds
          : Array.isArray(action.layers)
            ? action.layers
            : action.layerId
              ? [action.layerId]
              : []
        if (layerIds.length > 0) {
          await hostRpc.invoke('set_visibility', {
            layers: layerIds,
            visible: action.visible ?? null,
            opacity: action.opacity ?? null,
          })
          appliedActions.push(action)
        }
        break
      }
      case 'set_geometry': {
        let points = action.points ?? null
        if (!points && action.frame && typeof action.frame === 'object') {
          const fx = Number(action.frame.x ?? 0)
          const fy = Number(action.frame.y ?? 0)
          const fw = Math.max(1, Number(action.frame.width ?? 24))
          const fh = Math.max(1, Number(action.frame.height ?? 24))
          points = [
            { x: fx, y: fy },
            { x: fx + fw, y: fy },
            { x: fx + fw, y: fy + fh },
            { x: fx, y: fy + fh },
          ]
        }
        await hostRpc.invoke('set_geometry', {
          updates: [{ layer: action.layerId, points }],
        })
        appliedActions.push(action)
        break
      }
      case 'move_layer': {
        await hostRpc.invoke('move_layer', {
          layer: action.layerId,
          parent: action.parentId !== undefined ? action.parentId : (action.parent ?? null),
          index: Number(action.index ?? 0),
        })
        appliedActions.push(action)
        break
      }
      case 'add_text_box': {
        if (action.frame) {
          const created = await hostRpc.invoke('add_text_box', { frame: action.frame })
          const newLayerId = created?.layer
          const srcText = action.sourceText !== undefined ? action.sourceText : action.text
          if (newLayerId && srcText != null && String(srcText).length > 0) {
            await hostRpc.invoke('set_source_text', {
              layer: newLayerId,
              text: String(srcText),
            })
          }
          const transText = action.translation
          if (newLayerId && transText !== undefined) {
            await hostRpc.invoke('set_translation', {
              layer: newLayerId,
              text: transText == null ? null : String(transText),
            })
          }
          appliedActions.push(action)
        }
        break
      }
      default:
        break
    }
  }

  let skippedDeleteActions = []
  if (deleteActions.length > 0) {
    const confirmed =
      typeof onRequireDeleteConfirmation === 'function'
        ? await onRequireDeleteConfirmation(deleteActions)
        : false
    if (confirmed === true) {
      for (const del of deleteActions) {
        const targetPageId = del.pageId ?? pageId ?? state.currentPageId
        await ensureActivePage(hostRpc, state, targetPageId)
        const ids = Array.isArray(del.layerIds)
          ? del.layerIds
          : Array.isArray(del.layers)
            ? del.layers
            : del.layerId
              ? [del.layerId]
              : []
        if (ids.length > 0) {
          await hostRpc.invoke('delete_layers', { layers: ids })
          appliedActions.push(del)
        }
      }
    } else {
      skippedDeleteActions = deleteActions
    }
  }

  if (anchorPageId && state.currentPageId !== anchorPageId) {
    await ensureActivePage(hostRpc, state, anchorPageId)
  }
  await hostRpc.invoke('refresh_ui').catch(() => undefined)

  return {
    appliedActions,
    skippedDeleteActions,
    createdCharacterMap: Object.fromEntries(createdCharacterMap),
  }
}

/**
 * Checks whether the configured proxy upstream(s) are reachable before running expensive Vision/translation steps.
 */
export async function checkProxyRouteReachable({
  bridgeFetch,
  routeMode,
  localModelAlias = '',
  hostRpc = null,
  invokeHost = null,
}) {
  if (routeMode === 'koharu-local') {
    const invoke =
      typeof invokeHost === 'function'
        ? invokeHost
        : typeof hostRpc?.invoke === 'function'
          ? (cmd, args) => hostRpc.invoke(cmd, args)
          : null
    if (invoke) {
      const rawModels = await invoke('get_translation_models').catch(() => [])
      const hasDownloadedLocal = (Array.isArray(rawModels) ? rawModels : []).some(
        (m) =>
          m?.provider === 'local' &&
          Array.isArray(m.quantizations) &&
          m.quantizations.some((q) => q?.downloaded === true),
      )
      if (!hasDownloadedLocal) {
        const prefs = await invoke('get_preferences').catch(() => null)
        const existingModel = prefs?.pipeline?.translation?.model ?? null
        if (!(existingModel?.provider === 'local' && existingModel?.model)) {
          const err = new Error(
            'No downloaded Koharu local GGUF translation model found. Download a model in Koharu Settings first.',
          )
          err.code = 'NO_REACHABLE_UPSTREAM'
          throw err
        }
      }
    }
    return { ok: true, mode: 'koharu-local' }
  }
  const res = await bridgeFetch('/api/proxy/status')
  if (!res?.ok) {
    const err = new Error(`Unable to verify proxy upstream status (HTTP ${res?.status ?? 'unknown'}) for route "${routeMode}".`)
    err.code = 'NO_REACHABLE_UPSTREAM'
    throw err
  }
  const status = await res.json()
  const localUsable =
    Boolean(status?.local?.reachable) &&
    (Boolean(localModelAlias?.trim()) ||
      (Array.isArray(status?.local?.models) && status.local.models.length > 0))
  const colabUsable = Boolean(status?.colab?.reachable)

  let usable = false
  if (routeMode === 'local-first') {
    usable = localUsable || colabUsable
  } else if (routeMode === 'local-only') {
    usable = localUsable
  } else if (routeMode === 'colab-only') {
    usable = colabUsable
  }

  if (!usable) {
    const err = new Error(
      `No reachable translation upstream for route "${routeMode}". Check your local LLM server or Colab proxy configuration.`,
    )
    err.code = 'NO_REACHABLE_UPSTREAM'
    throw err
  }

  return { ok: true, mode: routeMode, localUsable, colabUsable }
}

/**
 * Synchronizes Koharu's active translation model and openai-compatible provider settings
 * to match the bridge's translation route configuration.
 */
export async function syncTranslationTargetViaHost({
  hostRpc,
  config,
  bridgeOrigin = 'http://127.0.0.1:17420',
}) {
  const prefs = (await hostRpc.invoke('get_preferences')) ?? {}
  const routeMode = config?.translationRouteMode || 'local-first'
  const existingPipeline = prefs?.pipeline ?? {}
  const existingTranslation = existingPipeline?.translation ?? {}
  const existingModel = existingTranslation?.model ?? null
  const existingProviders = prefs?.providers ?? {}
  const existingTypesetting = prefs?.typesetting ?? {}

  if (routeMode === 'koharu-local') {
    const rawModels = await hostRpc.invoke('get_translation_models').catch(() => [])
    const downloadedLocalModels = (Array.isArray(rawModels) ? rawModels : [])
      .filter((m) => m?.provider === 'local' && Array.isArray(m.quantizations))
      .map((m) => ({
        ...m,
        quantizations: m.quantizations.filter((q) => q?.downloaded === true),
      }))
      .filter((m) => m.quantizations.length > 0)

    if (downloadedLocalModels.length === 0) {
      if (existingModel?.provider === 'local' && existingModel?.model) {
        return prefs
      }
      throw new Error(
        'No downloaded Koharu local GGUF translation model found. Download a model in Koharu Settings first.',
      )
    }

    const getModelId = (m) => String(m?.model || m?.id || '').trim()
    const requestedModelId = config?.koharuLocalModel?.trim()
    const existingLocalId =
      existingModel?.provider === 'local' ? existingModel?.model : null
    const chosenModel =
      (requestedModelId
        ? downloadedLocalModels.find((m) => getModelId(m) === requestedModelId)
        : null) ??
      (existingLocalId
        ? downloadedLocalModels.find((m) => getModelId(m) === existingLocalId)
        : null) ??
      downloadedLocalModels[0]

    const downloadedQuantIds = new Set(
      chosenModel.quantizations.map((q) => q?.id).filter(Boolean),
    )
    const requestedQuant = config?.koharuLocalQuantization?.trim()
    const existingQuant = existingModel?.quantization
    const chosenQuant =
      (requestedQuant && downloadedQuantIds.has(requestedQuant)
        ? requestedQuant
        : null) ??
      (existingQuant && downloadedQuantIds.has(existingQuant)
        ? existingQuant
        : null) ??
      chosenModel.quantizations[0]?.id ??
      null

    const nextModel = {
      provider: 'local',
      model: getModelId(chosenModel),
      quantization: chosenQuant,
      vision: Boolean(chosenModel.vision),
      reasoning: Boolean(chosenModel.reasoning),
    }

    return await hostRpc.invoke('save_preferences', {
      pipeline: {
        ...existingPipeline,
        translation: {
          ...existingTranslation,
          model: nextModel,
        },
      },
      providers: existingProviders,
      typesetting: existingTypesetting,
    })
  }

  if (
    routeMode === 'local-first' ||
    routeMode === 'local-only' ||
    routeMode === 'colab-only'
  ) {
    const normalizedOrigin = String(bridgeOrigin || 'http://127.0.0.1:17420').replace(/\/+$/, '')
    const entries = Array.isArray(existingProviders?.entries)
      ? existingProviders.entries.map((e) => ({ ...e }))
      : []

    const openaiIndex = entries.findIndex(
      (e) => e?.config?.provider === 'openai-compatible' || e?.id === 'openai-compatible',
    )
    const existingEntry = openaiIndex >= 0 ? entries[openaiIndex] : null
    const existingCred = existingEntry?.credential
    const nextCred =
      !existingCred?.configured && !existingCred?.value
        ? { configured: false, value: 'koharu-agy-bridge', clear: false }
        : existingCred

    const updatedOpenAiEntry = {
      name: existingEntry?.name || 'OpenAI-compatible',
      ...(existingEntry ?? {}),
      config: {
        ...(existingEntry?.config ?? {}),
        provider: 'openai-compatible',
        settings: {
          ...(existingEntry?.config?.settings ?? existingEntry?.settings ?? {}),
          base_url: `${normalizedOrigin}/v1`,
        },
      },
      credential: nextCred,
    }

    if (openaiIndex >= 0) {
      entries[openaiIndex] = updatedOpenAiEntry
    } else {
      entries.push(updatedOpenAiEntry)
    }

    const activeProxyModel =
      (routeMode === 'local-first' || routeMode === 'local-only') &&
      config?.localModelAlias?.trim()
        ? config.localModelAlias.trim()
        : config?.colabModelAlias?.trim() || 'koharu-translator'

    const nextModel = {
      provider: 'openai-compatible',
      model: activeProxyModel,
      quantization: null,
      vision: Boolean(existingModel?.vision ?? false),
      reasoning: Boolean(existingModel?.reasoning ?? false),
    }

    return await hostRpc.invoke('save_preferences', {
      pipeline: {
        ...existingPipeline,
        translation: {
          ...existingTranslation,
          model: nextModel,
        },
      },
      providers: {
        ...existingProviders,
        entries,
      },
      typesetting: existingTypesetting,
    })
  }

  return prefs
}

/**
 * Prepares only non-skipped pages via AGY Bridge, then invokes typed Koharu translation.
 */
export async function prepareAndTranslateViaHost({
  hostRpc,
  bridgeFetch,
  scope = null,
  pageIds = null,
  model = 'gemini-3.8-flash',
  thoughtLevel = 'low',
  seriesSlug = null,
  bridgeConfig = null,
  bridgeOrigin = 'http://127.0.0.1:17420',
  getPageImagePayload = null,
  cropPortraitFn = null,
  onProgress = null,
  onRequireDeleteConfirmation = null,
}) {
  if (bridgeConfig) {
    await checkProxyRouteReachable({
      bridgeFetch,
      routeMode: bridgeConfig.translationRouteMode,
      localModelAlias: bridgeConfig.localModelAlias,
      hostRpc,
    })
  }

  const anchorProject = await hostRpc.invoke('get_project')
  const anchorPageId = anchorProject?.active_page ?? null

  let targetPageIds = Array.isArray(pageIds) ? [...pageIds] : null
  if (!targetPageIds) {
    if (scope?.scope === 'pages' && Array.isArray(scope.value)) {
      targetPageIds = [...scope.value]
    } else if (scope?.scope === 'project') {
      const pages = await hostRpc.invoke('get_pages')
      targetPageIds = (pages ?? []).map((p) => p.id)
    } else if (anchorPageId) {
      targetPageIds = [anchorPageId]
    } else {
      targetPageIds = []
    }
  }

  const availableFonts = (await hostRpc.invoke('get_fonts')) ?? []
  let glossary = await hostRpc.invoke('get_glossary')
  const preparedPageIds = []
  const skippedPageIds = []

  for (const pid of targetPageIds) {
    const selection = await hostRpc.invoke('select_page', { page: pid })
    const page = selection?.page ?? (await hostRpc.invoke('get_page'))
    if (!page || shouldSkipAutoPreparePage(page)) {
      skippedPageIds.push(pid)
      onProgress?.({ pageId: pid, status: 'skipped' })
      continue
    }

    const pageImage =
      typeof getPageImagePayload === 'function' ? await getPageImagePayload(pid, page) : null
    glossary = await hostRpc.invoke('get_glossary')

    const res = await bridgeFetch('/api/agy/prepare-page', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectName: anchorProject?.name ?? '',
        seriesSlug,
        page,
        pageImage,
        glossary,
        availableFonts,
        model,
        thoughtLevel,
      }),
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`)
      throw new Error(`AGY prepare-page failed for ${pid}: ${errText}`)
    }
    const payload = await res.json()
    await executeAgyResponse({
      hostRpc,
      pageId: pid,
      response: payload.response,
      availableFonts,
      cropPortraitFn,
      bridgeFetch,
      seriesSlug: payload.seriesSlug ?? seriesSlug,
      page,
      onRequireDeleteConfirmation,
    })
    preparedPageIds.push(pid)
    onProgress?.({
      pageId: pid,
      status: 'prepared',
      visionFallback: Boolean(payload.visionFallback),
    })
  }

  if (anchorPageId) {
    await hostRpc.invoke('select_page', { page: anchorPageId }).catch(() => undefined)
  }

  if (bridgeConfig) {
    await syncTranslationTargetViaHost({
      hostRpc,
      config: bridgeConfig,
      bridgeOrigin,
    })
  }

  const processScope =
    scope ?? (targetPageIds.length === 1 ? { scope: 'pages', value: targetPageIds } : { scope: 'project' })
  const jobId = await hostRpc.invoke('process', {
    scope: processScope,
    operation: { operation: 'only', stage: 'translation' },
  })
  await hostRpc.invoke('refresh_ui').catch(() => undefined)

  return { preparedPageIds, skippedPageIds, jobId }
}

/**
 * Merges a placeholder character in Series Memory and updates speakers/glossary in Koharu.
 */
export async function mergeCharacterViaHost({
  hostRpc,
  bridgeFetch,
  seriesSlug,
  pages = null,
  fromCharacterId,
  intoCharacterId,
  resolvedSourceName = null,
  resolvedDisplayName = null,
}) {
  const res = await bridgeFetch(
    `/api/series/${encodeURIComponent(seriesSlug)}/characters/merge`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromCharacterId,
        intoCharacterId,
        resolvedSourceName,
        resolvedDisplayName,
      }),
    },
  )
  if (!res.ok) {
    throw new Error(`Character merge failed (${res.status})`)
  }
  const mergeResult = await res.json()
  const targetId = intoCharacterId || mergeResult?.merged?.id || fromCharacterId

  const anchorProject = await hostRpc.invoke('get_project')
  const anchorPageId = anchorProject?.active_page ?? null
  const pageList = Array.isArray(pages) ? pages : (await hostRpc.invoke('get_pages')) ?? []

  for (const summary of pageList) {
    let fullPage = Array.isArray(summary?.layers) ? summary : null
    if (!fullPage) {
      const sel = await hostRpc.invoke('select_page', { page: summary.id })
      fullPage = sel?.page ?? (await hostRpc.invoke('get_page'))
    }
    const matchingLayers = (fullPage?.layers ?? []).filter(
      (l) => l.type === 'text' && l.speaker === fromCharacterId,
    )
    if (matchingLayers.length === 0) continue

    await hostRpc.invoke('select_page', { page: fullPage.id })
    for (const layer of matchingLayers) {
      const freshProj = await hostRpc.invoke('get_project')
      await hostRpc.invoke('set_bubble_speaker', {
        expectedRevision: freshProj.revision,
        layer: layer.id,
        speaker: targetId,
      })
    }
  }

  if (anchorPageId) {
    await hostRpc.invoke('select_page', { page: anchorPageId }).catch(() => undefined)
  }

  if (fromCharacterId && fromCharacterId !== targetId) {
    const glossary = await hostRpc.invoke('get_glossary')
    if (glossary?.entries?.some((e) => e.id === fromCharacterId)) {
      await hostRpc.invoke('delete_glossary_entries', {
        expectedRevision: glossary.revision,
        ids: [fromCharacterId],
      })
    }
  }

  await hostRpc.invoke('refresh_ui').catch(() => undefined)
  return mergeResult
}

function deriveLayerFrame(layer) {
  const pts = layer?.geometry?.points
  if (!Array.isArray(pts) || pts.length === 0) {
    return { x: 40, y: 40, width: 180, height: 60, angle_degrees: 0 }
  }
  const xs = pts.map((p) => Number(p.x) || 0)
  const ys = pts.map((p) => Number(p.y) || 0)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return {
    x,
    y,
    width: Math.max(24, Math.max(...xs) - x),
    height: Math.max(24, Math.max(...ys) - y),
    angle_degrees: Number(layer.angle_degrees ?? 0),
  }
}

function clampFrameToPage(frame, pageSize, direction) {
  const maxW = Math.max(24, Number(pageSize?.width) || 1000)
  const maxH = Math.max(24, Number(pageSize?.height) || 1500)
  const width = clampNumber(Math.round(frame.width), 24, maxW)
  const height = clampNumber(Math.round(frame.height), 24, maxH)
  const x = clampNumber(Math.round(frame.x), 0, Math.max(0, maxW - width))
  // Place near bottom when moving to prev page, near top when moving to next page, or clamp
  const preferredY =
    direction === 'prev'
      ? maxH - height - 24
      : direction === 'next'
        ? 24
        : Math.round(frame.y)
  const y = clampNumber(preferredY, 0, Math.max(0, maxH - height))
  return { x, y, width, height, angle_degrees: frame.angle_degrees ?? 0 }
}

/**
 * Atomically copies selected text layer(s) to the adjacent (prev/next) page,
 * deleting the original layer(s) only after all target writes succeed.
 */
export async function moveSelectedTextToAdjacentPageViaHost({
  hostRpc,
  direction,
  selectedLayerIds = [],
}) {
  if (direction !== 'prev' && direction !== 'next') {
    throw new Error(`Invalid direction: ${direction}`)
  }
  const pages = (await hostRpc.invoke('get_pages')) ?? []
  const sourcePage = await hostRpc.invoke('get_page')
  if (!sourcePage) throw new Error('No active page')

  const sourceIndex = pages.findIndex((p) => p.id === sourcePage.id)
  if (sourceIndex < 0) throw new Error('Active page not found in project pages')
  const targetSummary = direction === 'prev' ? pages[sourceIndex - 1] : pages[sourceIndex + 1]
  if (!targetSummary) throw new Error(`No ${direction} adjacent page`)

  const idSet = new Set(Array.isArray(selectedLayerIds) ? selectedLayerIds : [])
  if (idSet.size === 0) {
    throw new Error('Select at least one text layer to move')
  }
  const textLayers = (sourcePage.layers ?? []).filter(
    (l) => l.type === 'text' && idSet.has(l.id),
  )
  if (textLayers.length === 0) {
    throw new Error('No matching selected text layers found on source page')
  }

  // Step 1: Switch to target page and create + populate every layer FIRST
  await hostRpc.invoke('select_page', { page: targetSummary.id })
  const createdLayerIds = []
  const movedSourceIds = []

  try {
    for (const layer of textLayers) {
      const rawFrame = deriveLayerFrame(layer)
      const targetFrame = clampFrameToPage(rawFrame, targetSummary.size, direction)
      const created = await hostRpc.invoke('add_text_box', { frame: targetFrame })
      const newLayerId = created?.layer
      if (!newLayerId) throw new Error('add_text_box did not return a layer id')
      createdLayerIds.push(newLayerId)
      movedSourceIds.push(layer.id)

      const sourceText = layer.content?.source?.text ?? ''
      if (sourceText) {
        await hostRpc.invoke('set_source_text', { layer: newLayerId, text: sourceText })
      }
      if (layer.content?.translation?.text != null) {
        await hostRpc.invoke('set_translation', {
          layer: newLayerId,
          text: layer.content.translation.text,
        })
      }
      if (layer.typography) {
        await hostRpc.invoke('set_typography', {
          updates: [{ layer: newLayerId, typography: layer.typography }],
        })
      }
      if (layer.speaker != null) {
        const freshProj = await hostRpc.invoke('get_project')
        await hostRpc.invoke('set_bubble_speaker', {
          expectedRevision: freshProj.revision,
          layer: newLayerId,
          speaker: layer.speaker,
        })
      }
      if (layer.balloon_shape != null) {
        const freshProj = await hostRpc.invoke('get_project')
        await hostRpc.invoke('set_balloon_shape', {
          expectedRevision: freshProj.revision,
          layer: newLayerId,
          shape: layer.balloon_shape,
        })
      }
      if (layer.visibility) {
        await hostRpc.invoke('set_visibility', {
          layers: [newLayerId],
          visible: layer.visibility.visible ?? true,
          opacity: layer.visibility.opacity ?? 1,
        })
      }
    }
  } catch (err) {
    if (createdLayerIds.length > 0) {
      await hostRpc.invoke('delete_layers', { layers: createdLayerIds }).catch(() => undefined)
    }
    await hostRpc.invoke('select_page', { page: sourcePage.id }).catch(() => undefined)
    throw err
  }

  // Step 2: Only delete source layers after all target creates/writes succeeded
  await hostRpc.invoke('select_page', { page: sourcePage.id })
  await hostRpc.invoke('delete_layers', { layers: movedSourceIds })

  // Step 3: Focus target page and refresh host UI
  await hostRpc.invoke('select_page', { page: targetSummary.id })
  await hostRpc.invoke('refresh_ui').catch(() => undefined)

  return { targetPageId: targetSummary.id, createdLayerIds }
}
