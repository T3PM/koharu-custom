import type {
  GlossaryEntryPatch,
  GlossaryEntryView,
  GlossaryKind,
  GlossaryView,
} from '@koharu/bridge/protocol'

export const glossaryKinds: readonly GlossaryKind[] = [
  'person',
  'place',
  'organization',
  'item',
  'ability',
  'term',
  'other',
]

export type GlossaryStateFilter = 'all' | 'translated' | 'untranslated' | 'disabled' | 'not-present'

export interface GlossaryFilters {
  query: string
  kind: GlossaryKind | 'all'
  state: GlossaryStateFilter
}

export function normalizeGlossaryTranslation(value: string): string | null {
  return value.trim() || null
}

export interface GlossarySettings {
  enabled: boolean
  preSubstitute: boolean
  postReplace: boolean
  caseSensitive: boolean
  wholeWord: boolean
  enablePersonas: boolean
  enableSpeakerTagging: boolean
  autoGuessSpeakers: boolean
}

export const DEFAULT_GLOSSARY_SETTINGS: GlossarySettings = {
  enabled: true,
  preSubstitute: true,
  postReplace: true,
  caseSensitive: false,
  wholeWord: false,
  enablePersonas: true,
  enableSpeakerTagging: true,
  autoGuessSpeakers: true,
}

const STORAGE_KEY = 'koharu_glossary_settings_v1'

export function loadGlossarySettings(): GlossarySettings {
  if (typeof window === 'undefined') return DEFAULT_GLOSSARY_SETTINGS
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        return {
          enabled:
            typeof record.enabled === 'boolean'
              ? record.enabled
              : DEFAULT_GLOSSARY_SETTINGS.enabled,
          preSubstitute:
            typeof record.preSubstitute === 'boolean'
              ? record.preSubstitute
              : DEFAULT_GLOSSARY_SETTINGS.preSubstitute,
          postReplace:
            typeof record.postReplace === 'boolean'
              ? record.postReplace
              : DEFAULT_GLOSSARY_SETTINGS.postReplace,
          caseSensitive:
            typeof record.caseSensitive === 'boolean'
              ? record.caseSensitive
              : DEFAULT_GLOSSARY_SETTINGS.caseSensitive,
          wholeWord:
            typeof record.wholeWord === 'boolean'
              ? record.wholeWord
              : DEFAULT_GLOSSARY_SETTINGS.wholeWord,
          enablePersonas:
            typeof record.enablePersonas === 'boolean'
              ? record.enablePersonas
              : DEFAULT_GLOSSARY_SETTINGS.enablePersonas,
          enableSpeakerTagging:
            typeof record.enableSpeakerTagging === 'boolean'
              ? record.enableSpeakerTagging
              : DEFAULT_GLOSSARY_SETTINGS.enableSpeakerTagging,
          autoGuessSpeakers:
            typeof record.autoGuessSpeakers === 'boolean'
              ? record.autoGuessSpeakers
              : DEFAULT_GLOSSARY_SETTINGS.autoGuessSpeakers,
        }
      }
    }
  } catch {}
  return DEFAULT_GLOSSARY_SETTINGS
}

export function saveGlossarySettings(settings: GlossarySettings): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {}
}

export interface GlossarySubstitutionResult {
  text: string
  tokenMap: Map<number, string>
}

const NON_SPACED_SCRIPT_CLASS =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}'
const NON_SPACED_SCRIPT_RE = new RegExp(`[${NON_SPACED_SCRIPT_CLASS}]`, 'u')

export function buildGlossaryRegex(
  source: string,
  options: { caseSensitive: boolean; wholeWord: boolean },
): RegExp {
  const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const isNonSpaced = NON_SPACED_SCRIPT_RE.test(source)
  const useBoundary =
    options.wholeWord &&
    !isNonSpaced &&
    /^[\p{L}\p{N}_]/u.test(source) &&
    /[\p{L}\p{N}_]$/u.test(source)
  const boundaryChar = `(?![${NON_SPACED_SCRIPT_CLASS}])[\\p{L}\\p{N}_]`
  const pattern = useBoundary ? `(?<!${boundaryChar})${escaped}(?!${boundaryChar})` : escaped
  return new RegExp(pattern, options.caseSensitive ? 'gu' : 'giu')
}

interface MatchedGlossarySpan {
  start: number
  end: number
  target: string
  entryIndex: number
}

function collectNonOverlappingGlossarySpans(
  text: string,
  entries?: readonly (GlossaryEntryView | { source: string; translation: string | null; enabled: boolean })[] | null,
  options?: Partial<GlossarySettings>,
): MatchedGlossarySpan[] {
  if (!text || !entries || entries.length === 0) return []

  const sorted = [...entries]
    .filter((e) => e.enabled && e.translation && e.translation.trim().length > 0 && e.source.trim().length > 0)
    .sort((a, b) => b.source.trim().length - a.source.trim().length)

  if (sorted.length === 0) return []

  const caseSensitive = options?.caseSensitive ?? false
  const wholeWord = options?.wholeWord ?? false
  const occupied: Array<{ start: number; end: number }> = []
  const spans: MatchedGlossarySpan[] = []

  for (let entryIndex = 0; entryIndex < sorted.length; entryIndex += 1) {
    const entry = sorted[entryIndex]!
    const source = entry.source.trim()
    const target = entry.translation!.trim()
    if (!source || !target) continue

    const regex = buildGlossaryRegex(source, { caseSensitive, wholeWord })
    for (const match of text.matchAll(regex)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      if (end <= start) continue
      const overlaps = occupied.some((existing) => existing.start < end && start < existing.end)
      if (overlaps) continue
      occupied.push({ start, end })
      spans.push({ start, end, target, entryIndex })
    }
  }

  return spans
}

function applySpans(
  text: string,
  spans: readonly MatchedGlossarySpan[],
  renderReplacement: (span: MatchedGlossarySpan) => string,
): string {
  if (spans.length === 0) return text
  const ordered = [...spans].sort((a, b) => a.start - b.start)
  let result = ''
  let cursor = 0
  for (const span of ordered) {
    result += text.slice(cursor, span.start)
    result += renderReplacement(span)
    cursor = span.end
  }
  result += text.slice(cursor)
  return result
}

export function substituteGlossaryTokens(
  sourceText: string,
  entries?: readonly (GlossaryEntryView | { source: string; translation: string | null; enabled: boolean })[] | null,
  options?: Partial<GlossarySettings>,
): GlossarySubstitutionResult {
  const spans = collectNonOverlappingGlossarySpans(sourceText, entries, options)
  if (spans.length === 0) {
    return { text: sourceText, tokenMap: new Map() }
  }

  const tokenMap = new Map<number, string>()
  const entryToToken = new Map<number, number>()
  for (const span of spans) {
    if (!entryToToken.has(span.entryIndex)) {
      const idx = tokenMap.size
      entryToToken.set(span.entryIndex, idx)
      tokenMap.set(idx, span.target)
    }
  }

  const text = applySpans(
    sourceText,
    spans,
    (span) => `__GLOSS_${entryToToken.get(span.entryIndex)!}__`,
  )
  return { text, tokenMap }
}

export function restoreGlossaryTokens(
  text: string,
  tokenMap: Map<number, string>,
): string {
  if (!text || tokenMap.size === 0) return text

  return text.replace(/__\s*GLOSS_(\d+)\s*__/gi, (match, digits) => {
    const idx = Number.parseInt(digits, 10)
    const replacement = tokenMap.get(idx)
    return replacement !== undefined ? replacement : match
  })
}

export function applyGlossaryReplacements(
  text: string,
  entries?: readonly (GlossaryEntryView | { source: string; translation: string | null; enabled: boolean })[] | null,
  options?: Partial<GlossarySettings>,
): string {
  const spans = collectNonOverlappingGlossarySpans(text, entries, options)
  return applySpans(text, spans, (span) => span.target)
}

export function filterGlossaryEntries(
  entries: readonly GlossaryEntryView[],
  filters: GlossaryFilters,
): GlossaryEntryView[] {
  const query = filters.query.trim().toLocaleLowerCase()
  return entries.filter((entry) => {
    if (filters.kind !== 'all' && entry.kind !== filters.kind) return false
    if (
      query &&
      !`${entry.source}\n${entry.translation ?? ''}`.toLocaleLowerCase().includes(query)
    ) {
      return false
    }
    switch (filters.state) {
      case 'translated':
        return Boolean(entry.translation)
      case 'untranslated':
        return !entry.translation
      case 'disabled':
        return !entry.enabled
      case 'not-present':
        return !entry.presentInLastScan
      default:
        return true
    }
  })
}

export function eligibleGlossaryTranslationIds(
  entries: readonly GlossaryEntryView[],
  selected?: ReadonlySet<string>,
): string[] {
  return entries
    .filter(
      (entry) =>
        entry.enabled && !entry.translation && (selected === undefined || selected.has(entry.id)),
    )
    .map((entry) => entry.id)
}

export function glossaryStatus(view: GlossaryView): 'unscanned' | 'available' | 'stale' {
  if (view.savedSourceFingerprint === null) return 'unscanned'
  return view.stale ? 'stale' : 'available'
}

export function parseGlossaryDocument(text: string): string {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('The glossary file is malformed JSON.')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The glossary file must contain a JSON document.')
  }
  return text
}

function entryPatch(entry: GlossaryEntryPatch): GlossaryEntryPatch {
  return {
    source: entry.source,
    translation: entry.translation,
    kind: entry.kind,
    enabled: entry.enabled,
    character: entry.character,
    ...(entry.forbiddenVariants !== undefined
      ? { forbiddenVariants: entry.forbiddenVariants }
      : {}),
  }
}

interface UpdateQueueOptions<Owner> {
  initialRevision: number
  owner: Owner
  isOwnerCurrent: (owner: Owner) => boolean
  execute: (revision: number, id: string, patch: GlossaryEntryPatch) => Promise<GlossaryView>
  onResponse: (view: GlossaryView, current: boolean) => void | Promise<void>
}

interface PendingUpdate<Owner> {
  id: string
  patch: GlossaryEntryPatch
  owner: Owner
  generation: number
  resolve: (view: GlossaryView | undefined) => void
  reject: (error: unknown) => void
}

export interface GlossaryEntryUpdateQueue {
  enqueue: (id: string, patch: GlossaryEntryPatch) => Promise<GlossaryView | undefined>
  setRevision: (revision: number) => void
  cancel: () => void
}

export function createGlossaryEntryUpdateQueue<Owner>({
  initialRevision,
  owner,
  isOwnerCurrent,
  execute,
  onResponse,
}: UpdateQueueOptions<Owner>): GlossaryEntryUpdateQueue {
  let revision = initialRevision
  let running = false
  let active = true
  let generation = 0
  const pending: PendingUpdate<Owner>[] = []

  const run = async () => {
    if (running) return
    running = true
    while (pending.length > 0) {
      const update = pending.shift()!
      if (!active || !isOwnerCurrent(update.owner)) {
        update.resolve(undefined)
        continue
      }
      try {
        const response = await execute(revision, update.id, update.patch)
        revision = Math.max(revision, response.revision)
        const current = active && isOwnerCurrent(update.owner) && generation === update.generation
        await onResponse(response, current)
        update.resolve(response)
      } catch (error) {
        update.reject(error)
        for (const queued of pending.splice(0)) queued.reject(error)
        break
      }
    }
    running = false
  }

  return {
    enqueue(id, patch) {
      generation += 1
      const promise = new Promise<GlossaryView | undefined>((resolve, reject) => {
        pending.push({ id, patch: entryPatch(patch), owner, generation, resolve, reject })
      })
      void run()
      return promise
    },
    setRevision(nextRevision) {
      revision = Math.max(revision, nextRevision)
    },
    cancel() {
      active = false
      for (const update of pending.splice(0)) update.resolve(undefined)
    },
  }
}
