import {
  applyGlossaryReplacements,
  loadGlossarySettings,
  restoreGlossaryTokens,
  substituteGlossaryTokens,
  type GlossarySettings,
} from '@/lib/glossary'
import { layerFrame } from '@/lib/geometry'
import {
  buildActiveGlossaryLines,
  buildChapterDigestPromptSection,
  buildPageTranslationContext,
  buildSurroundingContextPromptSection,
  DEFAULT_TRANSLATION_SETTINGS,
  executeTranslation,
  formatCharacterPersonaParts,
  invokeLlmProvider,
  isLlmTranslationProvider,
  resolveLlmTargetLanguage,
  resolveSpeakerName,
  sortTextLayersInReadingOrder,
  TranslationError,
  validateCustomEndpoint,
  type ChapterMemoryDigest,
  type TranslationContextLine,
  type TranslationGlossaryEntry,
  type TranslationSettings,
} from '@/lib/translation'
import {
  findTranslationMemoryHints,
  hydrateTranslationMemory,
  isEligibleAutoReuseSfx,
  lookupTranslationMemory,
  resolveSeriesScopeKey,
  type TranslationMemoryEntry,
} from '@/lib/translation-memory'
import {
  prepareVisionAnnotatedPageImage,
  type VisionBubbleBox,
  type VisionImagePayload,
} from '@/lib/translation-vision'
import type { EntityId, Layer, Page } from '@koharu/bridge/protocol'

export interface PageTranslationOptions {
  page: Page
  settings: TranslationSettings
  targetLanguage: string
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null
  glossarySettings?: GlossarySettings
  prevPages?: readonly Page[]
  chapterDigest?: ChapterMemoryDigest | null
  projectName?: string
  targetLayerIds?: readonly EntityId[]
  bypassTmAutoReuse?: boolean
  visionEnabled?: boolean
  signal?: AbortSignal
}

export interface PageTranslationResult {
  translations: Record<EntityId, string>
  tmReusedLayerIds: EntityId[]
  failedLayers: Array<{ layerId: EntityId; error: string }>
  visionUsed: boolean
  visionFallbackWarning?: string
}

type TextLayer = Extract<Layer, { type: 'text' }>

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Translation aborted.', 'AbortError')
  }
  const err = new Error('Translation aborted.')
  err.name = 'AbortError'
  return err
}

function getPageDimensions(page: Page): { width: number; height: number } {
  const legacyPage = page as Page & { width?: number; height?: number }
  const width = page.size?.width ?? legacyPage.width ?? 0
  const height = page.size?.height ?? legacyPage.height ?? 0
  return { width, height }
}

function stripSpeakerTag(text: string): string {
  return text.replace(/^\[Speaker:\s*[^\]]+\]\s*/i, '').trim()
}

function substitutePageScopedGlossary(
  layers: readonly TextLayer[],
  glossaryEntries: readonly TranslationGlossaryEntry[] | null | undefined,
  glossarySettings: GlossarySettings,
  usePreSubstitute: boolean,
): { substitutedById: Map<EntityId, string>; pageTokenMap: Map<number, string> } {
  const substitutedById = new Map<EntityId, string>()
  const pageTokenMap = new Map<number, string>()
  const valueToPageIndex = new Map<string, number>()

  for (const layer of layers) {
    const sourceText = (layer.content.source?.text ?? '').trim()
    if (!usePreSubstitute) {
      substitutedById.set(layer.id, sourceText)
      continue
    }

    const sub = substituteGlossaryTokens(sourceText, glossaryEntries, glossarySettings)
    if (sub.tokenMap.size === 0) {
      substitutedById.set(layer.id, sub.text)
      continue
    }

    const localToPageIndex = new Map<number, number>()
    for (const [localIdx, targetValue] of sub.tokenMap.entries()) {
      let pageIdx = valueToPageIndex.get(targetValue)
      if (pageIdx === undefined) {
        pageIdx = pageTokenMap.size
        pageTokenMap.set(pageIdx, targetValue)
        valueToPageIndex.set(targetValue, pageIdx)
      }
      localToPageIndex.set(localIdx, pageIdx)
    }

    const remappedText = sub.text.replace(/__\s*GLOSS_(\d+)\s*__/gi, (match, digits) => {
      const localIdx = Number.parseInt(digits, 10)
      const mappedIdx = localToPageIndex.get(localIdx)
      return mappedIdx !== undefined ? `__GLOSS_${mappedIdx}__` : match
    })
    substitutedById.set(layer.id, remappedText)
  }

  return { substitutedById, pageTokenMap }
}

function buildBatchContextLines(
  orderedLayers: readonly TextLayer[],
  remainingLayerIds: ReadonlySet<EntityId>,
  resolvedTranslations: Readonly<Record<EntityId, string>>,
  prevPages: readonly Page[] | undefined,
  glossaryEntries: readonly TranslationGlossaryEntry[] | null | undefined,
): TranslationContextLine[] {
  const contextLines: TranslationContextLine[] = []
  const selectedPrevPages = (prevPages ?? []).slice(-3)
  const prevLines: TranslationContextLine[] = []
  for (const prevPage of selectedPrevPages) {
    const prevOrdered = sortTextLayersInReadingOrder(prevPage).slice(-3)
    for (const layer of prevOrdered) {
      const text = layer.content.source?.text?.trim() ?? ''
      if (!text) continue
      prevLines.push({
        id: layer.id,
        text,
        translation: layer.content.translation?.text ?? null,
        speakerName: resolveSpeakerName(layer.speaker, glossaryEntries),
        isPreviousPage: true,
      })
    }
  }
  contextLines.push(...prevLines.slice(-9))

  for (const layer of orderedLayers) {
    if (remainingLayerIds.has(layer.id)) continue
    const text = layer.content.source?.text?.trim() ?? ''
    if (!text) continue
    contextLines.push({
      id: layer.id,
      text,
      translation: resolvedTranslations[layer.id] ?? layer.content.translation?.text ?? null,
      speakerName: resolveSpeakerName(layer.speaker, glossaryEntries),
      isPreviousPage: false,
    })
  }

  return contextLines
}

function buildBatchSystemPrompt(input: {
  settings: TranslationSettings
  targetLanguage: string
  remainingLayers: readonly TextLayer[]
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null
  glossarySettings: GlossarySettings
  useGlossary: boolean
  chapterDigest?: ChapterMemoryDigest | null
  contextLines: readonly TranslationContextLine[]
  tmHints: readonly TranslationMemoryEntry[]
  hasVisionImage: boolean
}): string {
  let prompt = input.settings.systemPrompt || DEFAULT_TRANSLATION_SETTINGS.systemPrompt

  if (input.useGlossary && input.glossaryEntries) {
    const activeGlossary = buildActiveGlossaryLines(input.glossaryEntries, input.glossarySettings)
    if (activeGlossary.length > 0) {
      prompt += `\n\nGlossary / Character names reference (strictly adhere to these translations):\n${activeGlossary.join('\n')}`
    }

    if (input.glossarySettings.enablePersonas) {
      const seenSpeakers = new Set<string>()
      const personaLines: string[] = []
      for (const layer of input.remainingLayers) {
        if (!layer.speaker || seenSpeakers.has(layer.speaker)) continue
        seenSpeakers.add(layer.speaker)
        const entry = input.glossaryEntries.find(
          (candidate) => candidate.enabled && candidate.id === layer.speaker,
        )
        if (!entry?.character) continue
        const speakerName = entry.translation?.trim() || entry.source.trim()
        const parts = formatCharacterPersonaParts(entry.character)
        if (speakerName && parts.length > 0) {
          personaLines.push(`- ${speakerName}: ${parts.join('; ')}`)
        }
      }
      if (personaLines.length > 0) {
        prompt += `\n\nActive speaker personas:\n${personaLines.join('\n')}`
      }
    }
  }

  prompt += buildChapterDigestPromptSection(input.chapterDigest)
  prompt += buildSurroundingContextPromptSection(input.contextLines, {
    maxLines: 18,
    instruction:
      'Surrounding dialogue context (for reference only — use this to maintain continuity, pronouns, and tone across bubbles/pages, do not include these lines unless they are in the requested bubbles list):',
  })

  if (input.tmHints.length > 0) {
    const hintLines = input.tmHints.map(
      (hint) => `- "${hint.source}" -> "${hint.translation}"`,
    )
    prompt += `\n\nApproved translation memory hints (prefer consistent phrasing when appropriate):\n${hintLines.join('\n')}`
  }

  if (input.hasVisionImage) {
    prompt +=
      '\n\nAn annotated page image with numbered red bounding boxes [1]..[N] matching the bubble "index" values is attached for visual context (reading order, expressions, layout, and SFX).'
  }

  prompt += `\n\nOutput format requirements:\nTranslate all requested bubbles into ${input.targetLanguage}.\nReturn ONLY a valid JSON object with this exact shape:\n{"translations":[{"id":"<bubble id>","translation":"<translated text>"}]}\nPreserve every requested bubble "id" exactly. Do not add commentary, markdown notes, [Speaker: ...] tags, or [index] prefixes inside "translation".`

  return prompt
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim()
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return fenceMatch ? fenceMatch[1]!.trim() : trimmed
}

function parseBatchTranslationsJson(
  rawResponse: string,
  remainingLayers: readonly TextLayer[],
  readingOrderIndexById: ReadonlyMap<EntityId, number>,
): Map<EntityId, string> {
  const result = new Map<EntityId, string>()
  const cleaned = stripJsonCodeFences(rawResponse)
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    return result
  }

  let items: unknown[] | null = null
  if (Array.isArray(parsed)) {
    items = parsed
  } else if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>
    if (Array.isArray(record.translations)) {
      items = record.translations
    }
  }
  if (!items) return result

  const remainingById = new Map<EntityId, TextLayer>()
  const remainingByIndex = new Map<number, TextLayer>()
  for (const layer of remainingLayers) {
    remainingById.set(layer.id, layer)
    const idx = readingOrderIndexById.get(layer.id)
    if (idx !== undefined) {
      remainingByIndex.set(idx, layer)
    }
  }

  const allOmitId =
    items.length === remainingLayers.length &&
    items.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        ((item as Record<string, unknown>).id === undefined ||
          (item as Record<string, unknown>).id === null),
    )

  for (let pos = 0; pos < items.length; pos += 1) {
    const rawItem = items[pos]
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue
    const item = rawItem as Record<string, unknown>
    if (typeof item.translation !== 'string') continue

    let targetId: EntityId | null = null
    if (typeof item.id === 'string' && remainingById.has(item.id)) {
      targetId = item.id
    } else if (allOmitId) {
      if (typeof item.index === 'number' && remainingByIndex.has(item.index)) {
        targetId = remainingByIndex.get(item.index)!.id
      } else {
        targetId = remainingLayers[pos]?.id ?? null
      }
    }

    if (targetId && !result.has(targetId)) {
      result.set(targetId, item.translation)
    }
  }

  return result
}

async function translateSingleLayerFallback(input: {
  layer: TextLayer
  page: Page
  options: PageTranslationOptions
  rawTarget: string
  glossarySettings: GlossarySettings
  resolvedTranslations: Readonly<Record<EntityId, string>>
}): Promise<string> {
  const sourceText = (input.layer.content.source?.text ?? '').trim()
  const contextLines = buildPageTranslationContext(
    input.page,
    input.layer.id,
    input.options.prevPages,
    input.options.glossaryEntries,
    input.resolvedTranslations,
  )
  return executeTranslation(
    sourceText,
    input.options.settings,
    input.rawTarget,
    input.options.glossaryEntries,
    input.glossarySettings,
    {
      speakerId: input.layer.speaker,
      contextLines,
      chapterDigest: input.options.chapterDigest,
      signal: input.options.signal,
    },
  )
}

export async function translatePageWithEngine(
  options: PageTranslationOptions,
): Promise<PageTranslationResult> {
  if (options.signal?.aborted) {
    throw createAbortError()
  }

  const { page, settings } = options
  if (settings.provider === 'local') {
    throw new Error('Local translation is processed through Koharu local engine.')
  }

  const customEndpoint = settings.customEndpoint?.trim() || ''
  if (customEndpoint) {
    validateCustomEndpoint(customEndpoint)
  }

  const orderedLayers = sortTextLayersInReadingOrder(page)
  if (orderedLayers.length === 0) {
    return {
      translations: {},
      tmReusedLayerIds: [],
      failedLayers: [],
      visionUsed: false,
    }
  }

  const readingOrderIndexById = new Map<EntityId, number>()
  orderedLayers.forEach((layer, idx) => {
    readingOrderIndexById.set(layer.id, idx + 1)
  })

  const targetSet = options.targetLayerIds ? new Set(options.targetLayerIds) : null
  const targetLayers = targetSet
    ? orderedLayers.filter((layer) => targetSet.has(layer.id))
    : orderedLayers

  if (targetLayers.length === 0) {
    return {
      translations: {},
      tmReusedLayerIds: [],
      failedLayers: [],
      visionUsed: false,
    }
  }

  const gSettings = options.glossarySettings ?? loadGlossarySettings()
  const useGlossary = Boolean(
    gSettings.enabled && options.glossaryEntries && options.glossaryEntries.length > 0,
  )
  const rawTarget = options.targetLanguage || settings.targetLanguage || 'en'
  const llmTarget = resolveLlmTargetLanguage(rawTarget)

  const translations: Record<EntityId, string> = {}
  const tmReusedLayerIds: EntityId[] = []
  const failedLayers: Array<{ layerId: EntityId; error: string }> = []
  let tmHints: TranslationMemoryEntry[] = []

  const tmEnabled = settings.tmEnabled !== false
  const tmSfxAutoReuse = settings.tmSfxAutoReuse !== false

  if (tmEnabled) {
    const seriesScope = resolveSeriesScopeKey(options.projectName, rawTarget)
    await hydrateTranslationMemory(seriesScope)
    if (options.signal?.aborted) {
      throw createAbortError()
    }

    if (!options.bypassTmAutoReuse && tmSfxAutoReuse) {
      for (const layer of targetLayers) {
        const sourceText = (layer.content.source?.text ?? '').trim()
        const entry = lookupTranslationMemory(seriesScope, sourceText)
        if (entry && isEligibleAutoReuseSfx(sourceText, layer.balloon_shape, entry)) {
          let reusedText = entry.translation
          if (useGlossary && gSettings.postReplace) {
            reusedText = applyGlossaryReplacements(reusedText, options.glossaryEntries, gSettings)
          }
          translations[layer.id] = reusedText
          tmReusedLayerIds.push(layer.id)
        }
      }
    }

    const remainingForHints = targetLayers.filter((layer) => translations[layer.id] === undefined)
    if (remainingForHints.length > 0) {
      tmHints = findTranslationMemoryHints(
        seriesScope,
        remainingForHints.map((layer) => layer.content.source?.text ?? ''),
        8,
      )
    }
  }

  const remainingLayers = targetLayers.filter((layer) => translations[layer.id] === undefined)
  if (remainingLayers.length === 0) {
    return {
      translations,
      tmReusedLayerIds,
      failedLayers,
      visionUsed: false,
    }
  }

  if (!isLlmTranslationProvider(settings.provider)) {
    for (const layer of remainingLayers) {
      if (options.signal?.aborted) {
        throw createAbortError()
      }
      try {
        const translated = await translateSingleLayerFallback({
          layer,
          page,
          options,
          rawTarget,
          glossarySettings: gSettings,
          resolvedTranslations: translations,
        })
        if (translated) {
          translations[layer.id] = translated
        }
      } catch (err) {
        if (options.signal?.aborted) throw err
        failedLayers.push({
          layerId: layer.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return {
      translations,
      tmReusedLayerIds,
      failedLayers,
      visionUsed: false,
    }
  }

  const { substitutedById, pageTokenMap } = substitutePageScopedGlossary(
    remainingLayers,
    options.glossaryEntries,
    gSettings,
    useGlossary && gSettings.preSubstitute,
  )

  const { width: pageWidth, height: pageHeight } = getPageDimensions(page)
  const useVision = options.visionEnabled ?? settings.visionEnabled ?? false
  let visionImage: VisionImagePayload | null = null

  if (useVision) {
    const visionBoxes: VisionBubbleBox[] = orderedLayers
      .map((layer, idx) => {
        const frame = layerFrame(layer)
        return frame ? { index: idx + 1, id: layer.id, frame } : null
      })
      .filter((box): box is VisionBubbleBox => box !== null)

    try {
      visionImage = await prepareVisionAnnotatedPageImage({
        pageId: page.id,
        pageSize: { width: pageWidth, height: pageHeight },
        bubbles: visionBoxes,
      })
    } catch {
      visionImage = null
    }
    if (options.signal?.aborted) {
      throw createAbortError()
    }
  }

  const remainingSet = new Set(remainingLayers.map((layer) => layer.id))
  const batchContextLines = buildBatchContextLines(
    orderedLayers,
    remainingSet,
    translations,
    options.prevPages,
    options.glossaryEntries,
  )

  const userText = JSON.stringify({
    targetLanguage: llmTarget,
    bubbles: remainingLayers.map((layer) => {
      const index = readingOrderIndexById.get(layer.id)!
      const frame = layerFrame(layer)
      const boundingBox =
        frame && pageWidth > 0 && pageHeight > 0
          ? [
              Math.round((frame.x / pageWidth) * 1000),
              Math.round((frame.y / pageHeight) * 1000),
              Math.round((frame.width / pageWidth) * 1000),
              Math.round((frame.height / pageHeight) * 1000),
            ]
          : null
      return {
        index,
        id: layer.id,
        source: substitutedById.get(layer.id) ?? '',
        speaker: resolveSpeakerName(layer.speaker, options.glossaryEntries),
        balloonShape: layer.balloon_shape,
        boundingBox,
      }
    }),
  })

  const buildPrompt = (hasVision: boolean) =>
    buildBatchSystemPrompt({
      settings,
      targetLanguage: llmTarget,
      remainingLayers,
      glossaryEntries: options.glossaryEntries,
      glossarySettings: gSettings,
      useGlossary,
      chapterDigest: options.chapterDigest,
      contextLines: batchContextLines,
      tmHints,
      hasVisionImage: hasVision,
    })

  let rawResponse: string
  let visionUsed = Boolean(visionImage)
  let visionFallbackWarning: string | undefined

  try {
    rawResponse = await invokeLlmProvider({
      settings,
      systemPrompt: buildPrompt(visionUsed),
      userText,
      visionImage,
      maxTokens: 4096,
      signal: options.signal,
    })
  } catch (err) {
    if (
      visionImage &&
      err instanceof TranslationError &&
      (err.status === 400 || err.status === 422)
    ) {
      visionImage = null
      visionUsed = false
      visionFallbackWarning =
        'Vision image attachment was rejected by the provider; retried as text-only batch.'
      rawResponse = await invokeLlmProvider({
        settings,
        systemPrompt: buildPrompt(false),
        userText,
        visionImage: null,
        maxTokens: 4096,
        signal: options.signal,
      })
    } else {
      throw err
    }
  }

  const parsedMap = parseBatchTranslationsJson(rawResponse, remainingLayers, readingOrderIndexById)

  for (const layer of remainingLayers) {
    const rawBubble = parsedMap.get(layer.id)
    if (typeof rawBubble !== 'string') continue
    let finalBubble = stripSpeakerTag(rawBubble)
    if (!finalBubble) continue

    if (pageTokenMap.size > 0) {
      finalBubble = restoreGlossaryTokens(finalBubble, pageTokenMap)
    }
    if (useGlossary && gSettings.postReplace) {
      finalBubble = applyGlossaryReplacements(finalBubble, options.glossaryEntries, gSettings)
    }
    if (finalBubble.trim()) {
      translations[layer.id] = finalBubble
    }
  }

  const missingLayers = remainingLayers.filter((layer) => !translations[layer.id]?.trim())
  for (const layer of missingLayers) {
    if (options.signal?.aborted) {
      throw createAbortError()
    }
    try {
      const translated = await translateSingleLayerFallback({
        layer,
        page,
        options,
        rawTarget,
        glossarySettings: gSettings,
        resolvedTranslations: translations,
      })
      if (translated) {
        translations[layer.id] = translated
      }
    } catch (err) {
      if (options.signal?.aborted) throw err
      failedLayers.push({
        layerId: layer.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    translations,
    tmReusedLayerIds,
    failedLayers,
    visionUsed,
    ...(visionFallbackWarning ? { visionFallbackWarning } : {}),
  }
}
