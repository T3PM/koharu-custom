import { commands, type GlossaryImportStrategy, type GlossaryView } from '@koharu/bridge/protocol'

import { call } from '@/lib/backend'
import { parseGlossaryDocument } from '@/lib/glossary'
import type { ChapterMemoryDigest } from '@/lib/translation'

export const SERIES_MEMORY_PACKS_STORAGE_KEY = 'koharu_series_memory_packs_v1'
export const CHAPTER_DIGESTS_STORAGE_KEY = 'koharu_chapter_digests_v1'

export interface SeriesMemoryPack {
  id: string
  name: string
  slug: string
  glossaryDocument: string
  linkedProjects: string[]
  entryCount: number
  updatedAt: string
}

export interface SaveSeriesMemoryPackInput {
  id?: string
  name: string
  glossaryDocument: string
  linkedProjects?: readonly string[]
  entryCount?: number
}

function slugifySeriesName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || `series-${Date.now()}`
}

function countGlossaryEntries(document: string): number {
  try {
    const parsed = JSON.parse(document) as { entries?: unknown }
    if (Array.isArray(parsed?.entries)) return parsed.entries.length
  } catch {}
  return 0
}

function isValidSeriesMemoryPack(candidate: unknown): candidate is SeriesMemoryPack {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    record.id.trim().length > 0 &&
    typeof record.name === 'string' &&
    record.name.trim().length > 0 &&
    typeof record.slug === 'string' &&
    typeof record.glossaryDocument === 'string' &&
    Array.isArray(record.linkedProjects) &&
    typeof record.entryCount === 'number' &&
    typeof record.updatedAt === 'string'
  )
}

function readPacksStorage(): SeriesMemoryPack[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(SERIES_MEMORY_PACKS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidSeriesMemoryPack)
  } catch {
    return []
  }
}

function writePacksStorage(packs: readonly SeriesMemoryPack[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SERIES_MEMORY_PACKS_STORAGE_KEY, JSON.stringify(packs))
  } catch {}
}

export function listSeriesMemoryPacks(): SeriesMemoryPack[] {
  return readPacksStorage().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getSeriesMemoryPack(id: string): SeriesMemoryPack | null {
  return readPacksStorage().find((pack) => pack.id === id) ?? null
}

export function findSeriesMemoryPackForProject(projectName: string): SeriesMemoryPack | null {
  const trimmed = projectName.trim()
  if (!trimmed) return null
  return readPacksStorage().find((pack) => pack.linkedProjects.includes(trimmed)) ?? null
}

function mergeGlossaryDocuments(existingDocument: string, incomingDocument: string): string {
  try {
    const existingParsed = JSON.parse(existingDocument) as Record<string, unknown>
    const incomingParsed = JSON.parse(incomingDocument) as Record<string, unknown>
    const existingEntries = Array.isArray(existingParsed?.entries) ? existingParsed.entries : []
    const incomingEntries = Array.isArray(incomingParsed?.entries) ? incomingParsed.entries : []
    const mergedBySource = new Map<string, Record<string, unknown>>()

    for (const rawEntry of existingEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue
      const entry = rawEntry as Record<string, unknown>
      const source = typeof entry.source === 'string' ? entry.source.trim() : ''
      if (!source) continue
      mergedBySource.set(source, entry)
    }

    for (const rawEntry of incomingEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue
      const entry = rawEntry as Record<string, unknown>
      const source = typeof entry.source === 'string' ? entry.source.trim() : ''
      if (!source) continue
      const previous = mergedBySource.get(source)
      if (!previous) {
        mergedBySource.set(source, entry)
        continue
      }
      const incomingTranslation =
        typeof entry.translation === 'string' && entry.translation.trim().length > 0
          ? entry.translation
          : null
      const previousTranslation =
        typeof previous.translation === 'string' && previous.translation.trim().length > 0
          ? previous.translation
          : null
      mergedBySource.set(source, {
        ...previous,
        ...entry,
        translation: incomingTranslation ?? previousTranslation,
      })
    }

    return JSON.stringify({
      ...existingParsed,
      ...incomingParsed,
      entries: Array.from(mergedBySource.values()),
    })
  } catch {
    return incomingDocument
  }
}

function allocateUniqueSlug(baseSlug: string, packs: readonly SeriesMemoryPack[]): string {
  const takenSlugs = new Set(packs.map((pack) => pack.slug))
  const takenIds = new Set(packs.map((pack) => pack.id))
  if (!takenSlugs.has(baseSlug) && !takenIds.has(`pack-${baseSlug}`)) return baseSlug
  let suffix = 2
  while (takenSlugs.has(`${baseSlug}-${suffix}`) || takenIds.has(`pack-${baseSlug}-${suffix}`)) {
    suffix += 1
  }
  return `${baseSlug}-${suffix}`
}

export function saveSeriesMemoryPack(input: SaveSeriesMemoryPackInput): SeriesMemoryPack {
  const name = input.name.trim()
  if (!name) {
    throw new Error('Series memory pack name is required.')
  }
  const glossaryDocument = parseGlossaryDocument(input.glossaryDocument)
  const baseSlug = slugifySeriesName(name)
  const packs = readPacksStorage()
  const normalizedName = name.toLowerCase()
  const existingIndex = input.id
    ? packs.findIndex((pack) => pack.id === input.id)
    : packs.findIndex((pack) => pack.name.trim().toLowerCase() === normalizedName)

  const existing = existingIndex >= 0 ? packs[existingIndex]! : null
  const mergedProjects = Array.from(
    new Set([...(existing?.linkedProjects ?? []), ...(input.linkedProjects ?? [])].map((p) => p.trim()).filter(Boolean)),
  )

  const otherPacks = existingIndex >= 0 ? packs.filter((_, idx) => idx !== existingIndex) : packs
  const slug =
    existing && existing.name.trim().toLowerCase() === normalizedName
      ? existing.slug
      : allocateUniqueSlug(baseSlug, otherPacks)

  const nextPack: SeriesMemoryPack = {
    id: existing?.id ?? input.id ?? `pack-${slug}`,
    name,
    slug,
    glossaryDocument,
    linkedProjects: mergedProjects,
    entryCount: input.entryCount ?? countGlossaryEntries(glossaryDocument),
    updatedAt: new Date().toISOString(),
  }

  if (existingIndex >= 0) {
    packs[existingIndex] = nextPack
  } else {
    packs.push(nextPack)
  }
  writePacksStorage(packs)
  return nextPack
}

export function deleteSeriesMemoryPack(id: string): boolean {
  const packs = readPacksStorage()
  const filtered = packs.filter((pack) => pack.id !== id)
  if (filtered.length === packs.length) return false
  writePacksStorage(filtered)
  return true
}

export async function syncProjectToSeriesPack(
  packNameOrId: string,
  projectName: string,
): Promise<SeriesMemoryPack> {
  const trimmedTarget = packNameOrId.trim()
  const existing =
    getSeriesMemoryPack(trimmedTarget) ??
    readPacksStorage().find((pack) => pack.name.trim().toLowerCase() === trimmedTarget.toLowerCase()) ??
    null
  const exportedDocument = await call(commands.exportGlossary)
  const glossaryDocument = existing
    ? mergeGlossaryDocuments(existing.glossaryDocument, exportedDocument)
    : exportedDocument
  return saveSeriesMemoryPack({
    id: existing?.id,
    name: existing?.name ?? packNameOrId,
    glossaryDocument,
    linkedProjects: projectName.trim() ? [projectName.trim()] : [],
  })
}

export async function pullSeriesPackToProject(
  packId: string,
  expectedRevision: number,
  options?: { strategy?: GlossaryImportStrategy; confirmLanguageMismatch?: boolean },
): Promise<GlossaryView> {
  const pack = getSeriesMemoryPack(packId)
  if (!pack) {
    throw new Error(`Series memory pack "${packId}" was not found.`)
  }
  const preview = await call(commands.previewGlossaryImport, pack.glossaryDocument)
  const mismatches = Array.isArray(preview?.languageMismatches) ? preview.languageMismatches : []
  const hardMismatches = mismatches.filter(
    (mismatch) =>
      mismatch.current !== null &&
      mismatch.imported !== null &&
      mismatch.current !== mismatch.imported,
  )
  if (hardMismatches.length > 0 && !options?.confirmLanguageMismatch) {
    const details = hardMismatches
      .map((m) => `${m.field}: project "${m.current}" vs pack "${m.imported}"`)
      .join('; ')
    throw new Error(`Series memory pack language mismatch (${details}).`)
  }
  const confirmMismatch = Boolean(options?.confirmLanguageMismatch || mismatches.length > 0)
  return call(
    commands.applyGlossaryImport,
    expectedRevision,
    pack.glossaryDocument,
    options?.strategy ?? 'keep_existing',
    confirmMismatch,
  )
}

type ChapterDigestStoreMap = Record<string, Record<string, ChapterMemoryDigest>>

function isValidChapterDigest(candidate: unknown): candidate is ChapterMemoryDigest {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record.chapterName === 'string' &&
    Array.isArray(record.summaryLines) &&
    Array.isArray(record.activeSpeakers) &&
    typeof record.updatedAt === 'string'
  )
}

function readDigestsStorage(): ChapterDigestStoreMap {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(CHAPTER_DIGESTS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as ChapterDigestStoreMap
  } catch {
    return {}
  }
}

function writeDigestsStorage(map: ChapterDigestStoreMap): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CHAPTER_DIGESTS_STORAGE_KEY, JSON.stringify(map))
  } catch {}
}

export function saveChapterDigest(projectName: string, digest: ChapterMemoryDigest): void {
  const key = projectName.trim()
  if (!key || !digest.chapterName.trim()) return
  const map = readDigestsStorage()
  const projectDigests = { ...map[key] }
  projectDigests[digest.chapterName] = digest
  const entries = Object.entries(projectDigests)
  if (entries.length > 20) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? '').localeCompare(a[1]?.updatedAt ?? ''))
    map[key] = Object.fromEntries(entries.slice(0, 20))
  } else {
    map[key] = projectDigests
  }
  writeDigestsStorage(map)
}

export function getChapterDigest(
  projectName: string,
  chapterName: string,
): ChapterMemoryDigest | null {
  const key = projectName.trim()
  if (!key || !chapterName.trim()) return null
  const map = readDigestsStorage()
  const candidate = map[key]?.[chapterName]
  return isValidChapterDigest(candidate) ? candidate : null
}

export function getPreviousChapterDigest(
  projectName: string,
  orderedChapterNames: readonly string[],
  currentChapterName: string,
): ChapterMemoryDigest | null {
  const idx = orderedChapterNames.indexOf(currentChapterName)
  if (idx <= 0) return null
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prevName = orderedChapterNames[i]!
    const digest = getChapterDigest(projectName, prevName)
    if (digest) return digest
  }
  return null
}
