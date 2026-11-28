import {
  applyGlossaryReplacements,
  loadGlossarySettings,
  restoreGlossaryTokens,
  substituteGlossaryTokens,
  type GlossarySettings,
} from '@/lib/glossary'
import { isTextLayer } from '@/lib/document'
import { layerFrame } from '@/lib/geometry'
import type {
  CharacterProfile,
  EntityId,
  GlossaryKind,
  LanguageChoice,
  Model,
  ModelSelection,
  Page,
  Provider,
  ProviderPreference,
} from '@koharu/bridge/protocol'

export function providerName(entries: ProviderPreference[], provider: Provider): string {
  return entries.find((entry) => entry.config.provider === provider)?.name ?? provider
}

export function modelKey(model: Model | ModelSelection): string {
  return `${model.provider}:${model.model ?? ''}`
}

export function modelSelection(model: Model, quantization: string | null): ModelSelection {
  return {
    provider: model.provider,
    model: model.model,
    quantization,
    vision: model.vision,
    reasoning: model.reasoning,
  }
}

export function orderedLanguageChoices(
  languages: readonly LanguageChoice[],
): Array<{ tag: string; name: string }> {
  return languages
    .map((language) => ({ tag: language.tag, name: language.name }))
    .sort((left, right) =>
      left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }),
    )
}

export type TranslationProvider = 'google' | 'local' | 'openai' | 'claude' | 'gemini' | 'deepl' | 'openrouter'

export interface TranslationSettings {
  provider: TranslationProvider
  apiKey: string
  model: string
  customEndpoint: string
  targetLanguage: string
  systemPrompt: string
  visionEnabled?: boolean
  tmEnabled?: boolean
  tmSfxAutoReuse?: boolean
}

const STORAGE_KEY = 'koharu_translation_provider_settings_v1'
const VALID_PROVIDERS: ReadonlySet<TranslationProvider> = new Set([
  'google',
  'local',
  'openai',
  'claude',
  'gemini',
  'deepl',
  'openrouter',
])

// Session-only secret cache (SEC-04): API keys must not persist to localStorage.
let sessionApiKey = ''

export const DEFAULT_TRANSLATION_SETTINGS: TranslationSettings = {
  provider: 'google',
  apiKey: '',
  model: '',
  customEndpoint: '',
  targetLanguage: 'en',
  systemPrompt:
    'You are a professional manga and comic translator. Translate the text accurately and naturally, preserving character voices, emotional tone, and sound effects. Output ONLY the translated text without notes or formatting.',
}

export function loadTranslationSettings(): TranslationSettings {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_TRANSLATION_SETTINGS, apiKey: sessionApiKey }
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        const provider =
          typeof record.provider === 'string' &&
          VALID_PROVIDERS.has(record.provider as TranslationProvider)
            ? (record.provider as TranslationProvider)
            : DEFAULT_TRANSLATION_SETTINGS.provider
        const scrubbed: TranslationSettings = {
          provider,
          apiKey: '',
          model: typeof record.model === 'string' ? record.model : DEFAULT_TRANSLATION_SETTINGS.model,
          customEndpoint:
            typeof record.customEndpoint === 'string'
              ? record.customEndpoint
              : DEFAULT_TRANSLATION_SETTINGS.customEndpoint,
          targetLanguage:
            typeof record.targetLanguage === 'string' && record.targetLanguage.trim()
              ? record.targetLanguage
              : DEFAULT_TRANSLATION_SETTINGS.targetLanguage,
          systemPrompt:
            typeof record.systemPrompt === 'string'
              ? record.systemPrompt
              : DEFAULT_TRANSLATION_SETTINGS.systemPrompt,
          ...(typeof record.visionEnabled === 'boolean'
            ? { visionEnabled: record.visionEnabled }
            : {}),
          ...(typeof record.tmEnabled === 'boolean' ? { tmEnabled: record.tmEnabled } : {}),
          ...(typeof record.tmSfxAutoReuse === 'boolean'
            ? { tmSfxAutoReuse: record.tmSfxAutoReuse }
            : {}),
        }
        if (typeof record.apiKey === 'string' && record.apiKey.length > 0) {
          // Scrub legacy plaintext keys previously persisted in localStorage
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(scrubbed))
        }
        return { ...scrubbed, apiKey: sessionApiKey }
      }
    }
  } catch {}
  return { ...DEFAULT_TRANSLATION_SETTINGS, apiKey: sessionApiKey }
}

export function saveTranslationSettings(settings: TranslationSettings): void {
  sessionApiKey = typeof settings.apiKey === 'string' ? settings.apiKey : ''
  if (typeof window === 'undefined') return
  try {
    const persisted: TranslationSettings = {
      ...settings,
      apiKey: '',
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted))
  } catch {}
}

function normalizeEndpointHostname(rawHostname: string): string {
  return rawHostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
}

function isLoopbackHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '::ffff:127.0.0.1' ||
    hostname === '::ffff:7f00:1'
  )
}

export function validateCustomEndpoint(endpoint: string): void {
  const trimmed = endpoint.trim()
  if (!trimmed) return
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid custom endpoint URL: ${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid custom endpoint protocol: ${parsed.protocol}. Only http and https are allowed.`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('Custom endpoint URL must not contain embedded credentials.')
  }
  const hostname = normalizeEndpointHostname(parsed.hostname)
  if (
    hostname === '0.0.0.0' ||
    hostname === '::' ||
    hostname === '169.254.169.254' ||
    hostname.startsWith('169.254.') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog' ||
    hostname === 'fd00:ec2::254' ||
    hostname.startsWith('::ffff:169.254.') ||
    hostname.startsWith('::ffff:a9fe:') ||
    hostname === '::ffff:0.0.0.0' ||
    hostname === '::ffff:0:0'
  ) {
    throw new Error(`Custom endpoint points to forbidden cloud metadata service: ${hostname}`)
  }
  if (parsed.protocol === 'http:' && !isLoopbackHostname(hostname)) {
    throw new Error(
      `Insecure custom endpoint protocol: http:// is only allowed for loopback hosts; use https:// for ${hostname}.`,
    )
  }
}

export function sanitizeErrorMessage(raw: string, maxLength = 200): string {
  let cleaned = raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(?:sk-[A-Za-z0-9\-_]{8,}|AIza[A-Za-z0-9\-_]{20,})/gi, '[REDACTED]')
    .replace(/key=[A-Za-z0-9\-_]+/gi, 'key=[REDACTED]')
    .replace(/[A-Z]:\\[^\s"']+/gi, '[PATH]')
    .replace(/\/(?:home|usr|etc|var|tmp)\/[^\s"']+/gi, '[PATH]')
    .trim()

  if (cleaned.length > maxLength) {
    cleaned = `${cleaned.slice(0, maxLength)}...`
  }
  return cleaned
}

export interface TranslationGlossaryEntry {
  id?: string
  source: string
  translation: string | null
  kind?: GlossaryKind
  enabled: boolean
  character?: CharacterProfile | null
  notes?: string | null
}

export interface TranslationContextLine {
  id?: string
  text: string
  translation?: string | null
  speakerName?: string | null
  isPreviousPage?: boolean
}

export type TranslationErrorCode =
  | 'EMPTY_RESPONSE'
  | 'SAFETY_BLOCKED'
  | 'REFUSAL'
  | 'PROVIDER_ERROR'

export class TranslationError extends Error {
  readonly code: TranslationErrorCode
  readonly provider: TranslationProvider
  readonly finishReason?: string
  readonly status?: number

  constructor(
    code: TranslationErrorCode,
    provider: TranslationProvider,
    message: string,
    finishReason?: string,
    status?: number,
  ) {
    super(message)
    this.name = 'TranslationError'
    this.code = code
    this.provider = provider
    this.finishReason = finishReason
    this.status = status
  }
}

export interface ChapterMemoryDigest {
  chapterName: string
  summaryLines: string[]
  activeSpeakers: string[]
  updatedAt: string
}

export interface TranslationExecutionOptions {
  speakerId?: string | null
  contextLines?: readonly TranslationContextLine[]
  chapterDigest?: ChapterMemoryDigest | null
  maxContextLines?: number
  signal?: AbortSignal
}

export function resolveSpeakerName(
  speakerId: string | null | undefined,
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null,
): string | null {
  if (!speakerId || !glossaryEntries) return null
  const entry = glossaryEntries.find((candidate) => candidate.enabled && candidate.id === speakerId)
  if (!entry) return null
  return entry.translation?.trim() || entry.source.trim() || null
}

export function sortTextLayersInReadingOrder(
  page: Page,
): Array<Extract<Page['layers'][number], { type: 'text' }>> {
  const positioned = page.layers
    .filter(isTextLayer)
    .filter((layer) => (layer.content.source?.text ?? '').trim().length > 0)
    .map((layer, index) => {
      const frame = layerFrame(layer)
      return {
        layer,
        index,
        cx: frame ? frame.x + frame.width * 0.5 : Number.POSITIVE_INFINITY,
        cy: frame ? frame.y + frame.height * 0.5 : Number.POSITIVE_INFINITY,
      }
    })

  positioned.sort((a, b) => a.cy - b.cy || a.index - b.index)

  const rows: Array<typeof positioned> = []
  for (const item of positioned) {
    const lastRow = rows.at(-1)
    if (
      lastRow &&
      Number.isFinite(item.cy) &&
      Number.isFinite(lastRow[0]!.cy) &&
      Math.abs(item.cy - lastRow[0]!.cy) < 60
    ) {
      lastRow.push(item)
    } else {
      rows.push([item])
    }
  }

  const ordered: Array<Extract<Page['layers'][number], { type: 'text' }>> = []
  for (const row of rows) {
    const rtl = row.some((item) => item.layer.typography?.writing_mode === 'Vertical')
    row.sort((a, b) => {
      if (!Number.isFinite(a.cx) || !Number.isFinite(b.cx)) return a.index - b.index
      return rtl ? b.cx - a.cx : a.cx - b.cx
    })
    for (const item of row) ordered.push(item.layer)
  }
  return ordered
}

/**
 * Builds a compact rolling memory digest from a completed chapter's pages
 * for injection into subsequent chapters.
 */
export function buildChapterMemoryDigest(
  chapterName: string,
  pages: readonly Page[],
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null,
): ChapterMemoryDigest {
  const speakerSet = new Set<string>()
  const lines: string[] = []

  for (const page of pages) {
    const ordered = sortTextLayersInReadingOrder(page)
    for (const layer of ordered) {
      const speakerName = resolveSpeakerName(layer.speaker, glossaryEntries)
      if (speakerName) speakerSet.add(speakerName)
      const sourceText = layer.content.source?.text?.trim() ?? ''
      if (!sourceText) continue
      const translationText = layer.content.translation?.text?.trim()
      const speakerPrefix = speakerName ? `${speakerName}: ` : ''
      const line = translationText
        ? `${speakerPrefix}"${sourceText}" -> "${translationText}"`
        : `${speakerPrefix}"${sourceText}"`
      lines.push(line)
    }
  }

  return {
    chapterName,
    summaryLines: lines.slice(-6),
    activeSpeakers: Array.from(speakerSet),
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Extracts surrounding dialogue lines in natural reading order from up to
 * `maxContextPages` preceding pages (up to 3 trailing bubbles per page, capped at 9)
 * and the active page (up to 6 surrounding bubbles excluding `targetLayerId`).
 */
export function buildPageTranslationContext(
  page: Page,
  targetLayerId: EntityId,
  prevPages?: Page | readonly Page[] | null,
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null,
  translatedOverrides?: Readonly<Record<EntityId, string>>,
  maxContextPages = 3,
): TranslationContextLine[] {
  const contextLines: TranslationContextLine[] = []

  const normalizedPrevPages: readonly Page[] = Array.isArray(prevPages)
    ? prevPages
    : prevPages
      ? [prevPages as Page]
      : []

  const windowCount = Math.max(0, maxContextPages)
  const selectedPrevPages =
    windowCount > 0 ? normalizedPrevPages.slice(-windowCount) : []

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

  const currentOrdered = sortTextLayersInReadingOrder(page)
  const targetIndex = currentOrdered.findIndex((layer) => layer.id === targetLayerId)
  let neighbors: Array<Extract<Page['layers'][number], { type: 'text' }>>
  if (targetIndex >= 0) {
    const before = currentOrdered.slice(Math.max(0, targetIndex - 3), targetIndex)
    const after = currentOrdered.slice(targetIndex + 1, targetIndex + 4)
    neighbors = [...before, ...after]
    if (neighbors.length < 6) {
      const remaining = 6 - neighbors.length
      const extraBefore = currentOrdered.slice(
        Math.max(0, targetIndex - 3 - remaining),
        Math.max(0, targetIndex - 3),
      )
      const neededAfter = remaining - extraBefore.length
      const extraAfter =
        neededAfter > 0
          ? currentOrdered.slice(targetIndex + 4, targetIndex + 4 + neededAfter)
          : []
      neighbors = [...extraBefore, ...before, ...after, ...extraAfter]
    }
  } else {
    neighbors = currentOrdered.filter((layer) => layer.id !== targetLayerId).slice(0, 6)
  }

  for (const layer of neighbors) {
    const text = layer.content.source?.text?.trim() ?? ''
    if (!text) continue
    contextLines.push({
      id: layer.id,
      text,
      translation: translatedOverrides?.[layer.id] ?? layer.content.translation?.text ?? null,
      speakerName: resolveSpeakerName(layer.speaker, glossaryEntries),
      isPreviousPage: false,
    })
  }

  return contextLines
}

export function formatCharacterPersonaParts(character: CharacterProfile): string[] {
  const parts: string[] = []
  if (character.gender && character.gender !== 'unspecified') {
    parts.push(`gender: ${character.gender}`)
  }
  if (character.firstPerson?.trim()) {
    parts.push(`1st person: ${character.firstPerson.trim()}`)
  }
  if (character.secondPerson?.trim()) {
    parts.push(`2nd person: ${character.secondPerson.trim()}`)
  }
  if (character.tone?.trim()) {
    parts.push(`tone: ${character.tone.trim()}`)
  }
  if (character.honorificPolicy?.trim()) {
    parts.push(`honorifics: ${character.honorificPolicy.trim()}`)
  }
  if (character.customInstructions?.trim()) {
    parts.push(`notes: ${character.customInstructions.trim()}`)
  }
  return parts
}

function resolveGoogleTargetLanguage(raw: string): string {
  const trimmed = raw.trim() || 'en'
  const lower = trimmed.toLowerCase()
  if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk') return 'zh-TW'
  if (lower === 'zh-cn' || lower === 'zh-hans') return 'zh-CN'
  return trimmed.split('-')[0]?.toLowerCase() || 'en'
}

function resolveDeepLTargetLanguage(raw: string): string {
  const trimmed = raw.trim() || 'en'
  const lower = trimmed.toLowerCase()
  if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk') return 'ZH-HANT'
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh') return 'ZH-HANS'
  if (lower === 'en' || lower === 'en-us') return 'EN-US'
  if (lower === 'en-gb') return 'EN-GB'
  if (lower === 'pt-br') return 'PT-BR'
  if (lower === 'pt' || lower === 'pt-pt') return 'PT-PT'
  return (trimmed.split('-')[0] || 'EN').toUpperCase()
}

export function resolveLlmTargetLanguage(raw: string): string {
  return raw.trim() || 'en'
}

export function isCustomEndpointLoopback(endpoint: string): boolean {
  if (!endpoint) return false
  try {
    return isLoopbackHostname(normalizeEndpointHostname(new URL(endpoint).hostname))
  } catch {
    return false
  }
}

export type LlmTranslationProvider = 'openai' | 'openrouter' | 'gemini' | 'claude'

export function isLlmTranslationProvider(
  provider: TranslationProvider,
): provider is LlmTranslationProvider {
  return (
    provider === 'openai' ||
    provider === 'openrouter' ||
    provider === 'gemini' ||
    provider === 'claude'
  )
}

export function buildActiveGlossaryLines(
  glossaryEntries: readonly TranslationGlossaryEntry[],
  glossarySettings: Pick<GlossarySettings, 'enablePersonas'>,
): string[] {
  return glossaryEntries
    .filter((e) => e.enabled && e.translation?.trim() && e.source?.trim())
    .map((e) => {
      let line = `- ${e.source.trim()}: ${e.translation!.trim()}`
      const extras: string[] = []
      if (glossarySettings.enablePersonas && e.character) {
        extras.push(...formatCharacterPersonaParts(e.character))
      }
      if (e.notes?.trim()) {
        extras.push(e.notes.trim())
      }
      if (extras.length > 0) {
        line += ` (${extras.join('; ')})`
      }
      return line
    })
}

export function buildChapterDigestPromptSection(
  chapterDigest: ChapterMemoryDigest | null | undefined,
): string {
  if (!chapterDigest || chapterDigest.summaryLines.length === 0) return ''
  const speakers =
    chapterDigest.activeSpeakers.length > 0
      ? `\nActive speakers: ${chapterDigest.activeSpeakers.join(', ')}`
      : ''
  return `\n\nPrevious chapter memory (${chapterDigest.chapterName}):${speakers}\n${chapterDigest.summaryLines.map((line) => `- ${line}`).join('\n')}`
}

export function buildSurroundingContextPromptSection(
  contextLines: readonly TranslationContextLine[] | undefined,
  options?: { excludeText?: string; maxLines?: number; instruction?: string },
): string {
  if (!contextLines || contextLines.length === 0) return ''
  const maxLines = Math.max(1, options?.maxLines ?? 12)
  const excludeText = options?.excludeText
  const eligibleContext = contextLines.filter(
    (line) => line.text.trim().length > 0 && (!excludeText || line.text.trim() !== excludeText),
  )
  // Prioritize immediate same-page neighbors over older previous-page lines when capping.
  const samePageLines = eligibleContext.filter((line) => !line.isPreviousPage)
  const prevPageLines = eligibleContext.filter((line) => line.isPreviousPage)
  const keptSamePage = samePageLines.slice(0, maxLines)
  const prevBudget = Math.max(0, maxLines - keptSamePage.length)
  const keptPrevPage = prevBudget > 0 ? prevPageLines.slice(-prevBudget) : []
  const formattedContext = [...keptPrevPage, ...keptSamePage].map((line) => {
    const prefix = line.isPreviousPage ? '[Prev Page]' : '[Same Page]'
    const speaker = line.speakerName ? ` (${line.speakerName})` : ''
    const trans = line.translation?.trim() ? ` -> "${line.translation.trim()}"` : ''
    return `- ${prefix}${speaker}: "${line.text.trim()}"${trans}`
  })
  if (formattedContext.length === 0) return ''
  const header =
    options?.instruction ??
    'Surrounding dialogue context (for reference only — use this to maintain continuity, pronouns, and tone across bubbles/pages, but translate ONLY the target text):'
  return `\n\n${header}\n${formattedContext.join('\n')}`
}

export interface LlmVisionImageInput {
  mimeType: string
  base64: string
}

export interface InvokeLlmProviderOptions {
  settings: TranslationSettings
  systemPrompt: string
  userText: string
  visionImage?: LlmVisionImageInput | null
  maxTokens?: number
  signal?: AbortSignal
}

export async function invokeLlmProvider({
  settings,
  systemPrompt,
  userText,
  visionImage,
  maxTokens = 1024,
  signal,
}: InvokeLlmProviderOptions): Promise<string> {
  const customEndpoint = settings.customEndpoint?.trim() || ''
  if (customEndpoint) {
    validateCustomEndpoint(customEndpoint)
  }

  switch (settings.provider) {
    case 'openai':
    case 'openrouter': {
      const isOR = settings.provider === 'openrouter'
      const apiKey = settings.apiKey.trim()
      const useLoopbackEndpoint = !isOR && isCustomEndpointLoopback(customEndpoint)
      if (!apiKey && !useLoopbackEndpoint) {
        throw new TranslationError(
          'PROVIDER_ERROR',
          settings.provider,
          `API key is required for ${settings.provider}.`,
        )
      }
      const endpoint =
        customEndpoint ||
        (isOR
          ? 'https://openrouter.ai/api/v1/chat/completions'
          : 'https://api.openai.com/v1/chat/completions')
      const model =
        settings.model.trim() || (isOR ? 'meta-llama/llama-3.3-70b-instruct' : 'gpt-4o-mini')
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }

      const userContent = visionImage
        ? [
            { type: 'text', text: userText },
            {
              type: 'image_url',
              image_url: { url: `data:${visionImage.mimeType};base64,${visionImage.base64}` },
            },
          ]
        : userText

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
          temperature: 0.3,
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
        }),
        signal,
      })
      if (!res.ok) {
        const err = sanitizeErrorMessage(await res.text())
        throw new TranslationError(
          'PROVIDER_ERROR',
          settings.provider,
          `LLM Error (${res.status}): ${err}`,
          undefined,
          res.status,
        )
      }
      const data = await res.json()
      const choice = data.choices?.[0]
      const finishReason = choice?.finish_reason as string | undefined
      if (finishReason === 'content_filter' || choice?.message?.refusal) {
        throw new TranslationError(
          'SAFETY_BLOCKED',
          settings.provider,
          `Translation blocked by ${settings.provider} content filter.`,
          finishReason,
        )
      }
      const rawTranslated = choice?.message?.content?.trim() ?? ''
      if (!rawTranslated) {
        throw new TranslationError(
          'EMPTY_RESPONSE',
          settings.provider,
          `${settings.provider} returned an empty translation.`,
          finishReason,
        )
      }
      return rawTranslated
    }

    case 'gemini': {
      const apiKey = settings.apiKey.trim()
      if (!apiKey) {
        throw new TranslationError('PROVIDER_ERROR', 'gemini', 'API key is required for gemini.')
      }
      const model = settings.model.trim() || 'gemini-1.5-flash'
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
      const partsPayload: Array<Record<string, unknown>> = [{ text: userText }]
      if (visionImage) {
        partsPayload.push({
          inline_data: {
            mime_type: visionImage.mimeType,
            data: visionImage.base64,
          },
        })
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ parts: partsPayload }],
          generationConfig: {
            temperature: 0.3,
            ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
          },
        }),
        signal,
      })
      if (!res.ok) {
        const err = sanitizeErrorMessage(await res.text())
        throw new TranslationError(
          'PROVIDER_ERROR',
          'gemini',
          `Gemini Error (${res.status}): ${err}`,
          undefined,
          res.status,
        )
      }
      const data = await res.json()
      const candidate = data.candidates?.[0]
      const finishReason = candidate?.finishReason as string | undefined
      const blockReason = data.promptFeedback?.blockReason as string | undefined
      if (
        blockReason ||
        finishReason === 'SAFETY' ||
        finishReason === 'RECITATION' ||
        finishReason === 'PROHIBITED_CONTENT' ||
        finishReason === 'BLOCKLIST'
      ) {
        throw new TranslationError(
          'SAFETY_BLOCKED',
          'gemini',
          `Translation blocked by Gemini (${blockReason || finishReason}).`,
          blockReason || finishReason,
        )
      }
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
      const rawTranslated = parts
        .filter(
          (part: { text?: unknown; thought?: unknown }) =>
            typeof part?.text === 'string' && !part?.thought,
        )
        .map((part: { text: string }) => part.text)
        .join('')
        .trim()
      if (!rawTranslated) {
        throw new TranslationError(
          'EMPTY_RESPONSE',
          'gemini',
          'Gemini returned an empty translation.',
          finishReason,
        )
      }
      return rawTranslated
    }

    case 'claude': {
      const apiKey = settings.apiKey.trim()
      const useLoopbackEndpoint = isCustomEndpointLoopback(customEndpoint)
      if (!apiKey && !useLoopbackEndpoint) {
        throw new TranslationError('PROVIDER_ERROR', 'claude', 'API key is required for claude.')
      }
      const model = settings.model.trim() || 'claude-3-5-haiku-latest'
      const endpoint = customEndpoint || 'https://api.anthropic.com/v1/messages'
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      }
      if (apiKey) {
        headers['x-api-key'] = apiKey
      }

      const contentPayload = visionImage
        ? [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: visionImage.mimeType,
                data: visionImage.base64,
              },
            },
            { type: 'text', text: userText },
          ]
        : userText

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          system: systemPrompt,
          messages: [{ role: 'user', content: contentPayload }],
          max_tokens: maxTokens,
          temperature: 0.3,
        }),
        signal,
      })
      if (!res.ok) {
        const err = sanitizeErrorMessage(await res.text())
        throw new TranslationError(
          'PROVIDER_ERROR',
          'claude',
          `Claude Error (${res.status}): ${err}`,
          undefined,
          res.status,
        )
      }
      const data = await res.json()
      const stopReason = data.stop_reason as string | undefined
      if (stopReason === 'refusal') {
        throw new TranslationError(
          'REFUSAL',
          'claude',
          'Claude refused to translate the text.',
          stopReason,
        )
      }
      const blocks = Array.isArray(data.content) ? data.content : []
      const rawTranslated = blocks
        .filter(
          (block: { type?: unknown; text?: unknown }) =>
            block?.type !== 'thinking' &&
            (block?.type === undefined || block?.type === 'text') &&
            typeof block?.text === 'string',
        )
        .map((block: { text: string }) => block.text)
        .join('')
        .trim()
      if (!rawTranslated) {
        throw new TranslationError(
          'EMPTY_RESPONSE',
          'claude',
          'Claude returned an empty translation.',
          stopReason,
        )
      }
      return rawTranslated
    }

    default:
      throw new TranslationError(
        'PROVIDER_ERROR',
        settings.provider,
        `Provider ${settings.provider} is not an LLM provider.`,
      )
  }
}

export async function executeTranslation(
  sourceText: string,
  settings: TranslationSettings,
  targetLanguage?: string,
  glossaryEntries?: readonly TranslationGlossaryEntry[] | null,
  glossarySettings?: GlossarySettings,
  options?: TranslationExecutionOptions,
): Promise<string> {
  const text = sourceText.trim()
  if (!text) return ''

  const customEndpoint = settings.customEndpoint?.trim() || ''
  if (customEndpoint) {
    validateCustomEndpoint(customEndpoint)
  }

  const gSettings = glossarySettings || loadGlossarySettings()
  const useGlossary = Boolean(gSettings.enabled && glossaryEntries && glossaryEntries.length > 0)

  let textToTranslate = text
  let tokenMap = new Map<number, string>()

  if (useGlossary && gSettings.preSubstitute) {
    const sub = substituteGlossaryTokens(text, glossaryEntries, gSettings)
    textToTranslate = sub.text
    tokenMap = sub.tokenMap
  }

  const rawTarget = targetLanguage || settings.targetLanguage || 'en'
  const googleTarget = resolveGoogleTargetLanguage(rawTarget)
  const deeplTarget = resolveDeepLTargetLanguage(rawTarget)
  const llmTarget = resolveLlmTargetLanguage(rawTarget)
  let prompt = settings.systemPrompt || DEFAULT_TRANSLATION_SETTINGS.systemPrompt

  const speakerEntry =
    useGlossary && options?.speakerId
      ? glossaryEntries!.find((e) => e.enabled && e.id === options.speakerId)
      : undefined
  const speakerName = speakerEntry
    ? speakerEntry.translation?.trim() || speakerEntry.source.trim()
    : null
  const useSpeakerTag = Boolean(useGlossary && gSettings.enableSpeakerTagging && speakerName)

  if (useGlossary) {
    const activeGlossary = buildActiveGlossaryLines(glossaryEntries!, gSettings)

    if (activeGlossary.length > 0) {
      prompt += `\n\nGlossary / Character names reference (strictly adhere to these translations):\n${activeGlossary.join('\n')}`
    }

    if (gSettings.enablePersonas && speakerEntry?.character) {
      const personaParts = formatCharacterPersonaParts(speakerEntry.character)
      if (personaParts.length > 0) {
        prompt += `\n\nCurrent speaker persona (${speakerName}):\n${personaParts.map((part) => `- ${part}`).join('\n')}`
      }
    }

    if (useSpeakerTag) {
      prompt +=
        '\n\nNote: The input may begin with a [Speaker: Name] attribution tag. Use it to match that character’s voice and do NOT include the [Speaker: ...] tag in your translated output.'
    }
  }

  const isLlmProvider = isLlmTranslationProvider(settings.provider)
  if (isLlmProvider) {
    prompt += buildChapterDigestPromptSection(options?.chapterDigest)
    prompt += buildSurroundingContextPromptSection(options?.contextLines, {
      excludeText: text,
      maxLines: options?.maxContextLines,
    })
  }

  const llmUserText = useSpeakerTag ? `[Speaker: ${speakerName}] ${textToTranslate}` : textToTranslate
  const llmUserContent = `Translate the following text into ${llmTarget}:\n${llmUserText}`

  let rawTranslated = ''

  if (isLlmProvider) {
    rawTranslated = await invokeLlmProvider({
      settings,
      systemPrompt: prompt,
      userText: llmUserContent,
      signal: options?.signal,
    })
  } else {
    switch (settings.provider) {
      case 'google': {
        const endpoint = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(googleTarget)}&dt=t&q=${encodeURIComponent(textToTranslate)}`
        const res = options?.signal
          ? await fetch(endpoint, { signal: options.signal })
          : await fetch(endpoint)
        if (!res.ok) throw new Error(`Google Translate error (${res.status}): ${res.statusText}`)
        const data = await res.json()
        if (Array.isArray(data) && Array.isArray(data[0])) {
          rawTranslated = data[0].map((s: any) => s[0] || '').join('').trim()
        }
        if (!rawTranslated) {
          throw new TranslationError(
            'EMPTY_RESPONSE',
            'google',
            'Google Translate returned an empty translation.',
          )
        }
        break
      }

      case 'deepl': {
        const key = settings.apiKey.trim()
        if (!key) {
          throw new TranslationError('PROVIDER_ERROR', 'deepl', 'API key is required for deepl.')
        }
        const endpoint = key.endsWith(':fx')
          ? 'https://api-free.deepl.com/v2/translate'
          : 'https://api.deepl.com/v2/translate'
        const body = new URLSearchParams()
        body.append('text', textToTranslate)
        body.append('target_lang', deeplTarget)

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `DeepL-Auth-Key ${key}`,
          },
          body: body.toString(),
          signal: options?.signal,
        })
        if (!res.ok) {
          const err = sanitizeErrorMessage(await res.text())
          throw new TranslationError(
            'PROVIDER_ERROR',
            'deepl',
            `DeepL Error (${res.status}): ${err}`,
            undefined,
            res.status,
          )
        }
        const data = await res.json()
        rawTranslated = data.translations?.[0]?.text?.trim() ?? ''
        if (!rawTranslated) {
          throw new TranslationError(
            'EMPTY_RESPONSE',
            'deepl',
            'DeepL returned an empty translation.',
          )
        }
        break
      }

      case 'local': {
        throw new Error('Local translation is processed through Koharu local engine.')
      }
    }
  }

  let finalResult = rawTranslated

  if (useSpeakerTag) {
    finalResult = finalResult.replace(/^\[Speaker:\s*[^\]]+\]\s*/i, '').trim()
    if (!finalResult) {
      throw new TranslationError(
        'EMPTY_RESPONSE',
        settings.provider,
        `${settings.provider} returned only a speaker tag without translated text.`,
      )
    }
  }

  if (tokenMap.size > 0) {
    finalResult = restoreGlossaryTokens(finalResult, tokenMap)
  }

  if (useGlossary && gSettings.postReplace) {
    finalResult = applyGlossaryReplacements(finalResult, glossaryEntries, gSettings)
  }

  return finalResult
}
