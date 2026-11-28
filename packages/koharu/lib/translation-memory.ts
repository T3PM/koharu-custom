import type { BalloonShape } from '@koharu/bridge/protocol'

import { findSeriesMemoryPackForProject } from '@/lib/series-memory'

export const TM_DB_NAME = 'koharu_translation_memory_v1'
export const TM_DB_STORE = 'entries'
export const TM_DB_SCOPE_INDEX = 'seriesScope'
export const TM_DB_VERSION = 1
export const TM_LOCAL_STORAGE_KEY = 'koharu_translation_memory_v1'
export const TM_MAX_ENTRIES_PER_SCOPE = 2000
export const TM_SFX_MAX_LENGTH = 8

export type TranslationMemoryKind = 'sfx' | 'dialogue'

export interface TranslationMemoryEntry {
  id: string
  seriesScope: string
  source: string
  normalizedSource: string
  translation: string
  kind: TranslationMemoryKind
  approved: true
  useCount: number
  updatedAt: number
}

export interface RecordApprovedTranslationInput {
  seriesScope: string
  source: string
  translation: string
  balloonShape?: BalloonShape | null
}

const DIALOGUE_CLAUSE_PUNCTUATION = /[。、「」『』、,;:.]|(?:\.\s+\S)/
const QUESTION_MARK_RE = /[？?]/
const KANJI_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/
const LOWERCASE_ASCII_RE = /[a-z]/
const KATAKANA_RE = /[\u30A0-\u30FF\uFF65-\uFF9F]/
const KATAKANA_SFX_RE = /^[\u30A0-\u30FF\uFF65-\uFF9Fー〜っ！!…・\s]+$/
const HIRAGANA_ONLY_RE = /^[\u3041-\u309Fー〜！!…]+$/
const HIRAGANA_ABAB_RE = /^([\u3041-\u3096]{2})\1[！!…]*$/
const HIRAGANA_REPEAT_RE = /^([\u3041-\u3096])\1{2,}[！!…]*$/
const HIRAGANA_SFX_ENDING_RE = /[っー〜][！!…]*$/
const UPPERCASE_ASCII_SFX_RE = /^[A-Z]{3,}[！!…]*$/
const PURE_SFX_MARKS_RE = /^[！!？?…〜ーッっ]+$/

const scopeCache = new Map<string, Map<string, TranslationMemoryEntry>>()
const hydratedScopes = new Set<string>()
const inflightHydrations = new Map<string, Promise<void>>()
const dirtyLocalStorageScopes = new Set<string>()
let localStorageStoreCache: Record<string, TranslationMemoryEntry[]> | null = null
let localStorageRawSnapshot: string | null = null
let localStorageFlushTimer: ReturnType<typeof setTimeout> | null = null

export function normalizeTmSource(text: string): string {
  return text.trim().replace(/[\s\u3000]+/g, ' ')
}

export function classifyTmKind(
  source: string,
  balloonShape: BalloonShape | null,
): TranslationMemoryKind {
  const normalized = normalizeTmSource(source)
  if (!normalized || normalized.length > TM_SFX_MAX_LENGTH) return 'dialogue'
  if (balloonShape === 'narration') return 'dialogue'
  if (DIALOGUE_CLAUSE_PUNCTUATION.test(normalized)) return 'dialogue'

  if (PURE_SFX_MARKS_RE.test(normalized)) return 'sfx'
  if (QUESTION_MARK_RE.test(normalized)) return 'dialogue'
  if (KANJI_RE.test(normalized) || LOWERCASE_ASCII_RE.test(normalized)) return 'dialogue'

  if (KATAKANA_RE.test(normalized) && KATAKANA_SFX_RE.test(normalized)) {
    return 'sfx'
  }

  if (HIRAGANA_ONLY_RE.test(normalized)) {
    if (
      HIRAGANA_ABAB_RE.test(normalized) ||
      HIRAGANA_REPEAT_RE.test(normalized) ||
      HIRAGANA_SFX_ENDING_RE.test(normalized) ||
      normalized.includes('ー')
    ) {
      return 'sfx'
    }
    return 'dialogue'
  }

  if (UPPERCASE_ASCII_SFX_RE.test(normalized)) {
    return 'sfx'
  }

  return 'dialogue'
}

export function isEligibleAutoReuseSfx(
  source: string,
  balloonShape: BalloonShape | null,
  entry: TranslationMemoryEntry,
): boolean {
  if (entry.approved !== true) return false
  if (entry.translation.trim().length === 0) return false
  const normalized = normalizeTmSource(source)
  if (!normalized || normalized.length > TM_SFX_MAX_LENGTH) return false
  if (balloonShape === 'narration') return false
  return classifyTmKind(source, balloonShape) === 'sfx'
}

export function resolveSeriesScopeKey(
  projectName: string | undefined,
  targetLanguage: string,
): string {
  const trimmedProject = (projectName ?? '').trim()
  const pack = trimmedProject ? findSeriesMemoryPackForProject(trimmedProject) : null
  const normalizedProject = trimmedProject.toLowerCase().replace(/\s+/g, ' ') || 'default'
  const seriesKey = pack?.id ?? normalizedProject
  const normalizedLanguage = targetLanguage.trim().toLowerCase() || 'default'
  return `${seriesKey}::${normalizedLanguage}`
}

function buildEntryId(seriesScope: string, normalizedSource: string): string {
  return `${encodeURIComponent(seriesScope)}::${encodeURIComponent(normalizedSource)}`
}

function isValidEntry(candidate: unknown): candidate is TranslationMemoryEntry {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    record.approved === true &&
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    typeof record.seriesScope === 'string' &&
    record.seriesScope.length > 0 &&
    typeof record.source === 'string' &&
    typeof record.normalizedSource === 'string' &&
    record.normalizedSource.length > 0 &&
    typeof record.translation === 'string' &&
    record.translation.trim().length > 0 &&
    (record.kind === 'sfx' || record.kind === 'dialogue') &&
    typeof record.useCount === 'number' &&
    Number.isFinite(record.useCount) &&
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt)
  )
}

function getOrCreateScopeMap(seriesScope: string): Map<string, TranslationMemoryEntry> {
  let scopeMap = scopeCache.get(seriesScope)
  if (!scopeMap) {
    scopeMap = new Map()
    scopeCache.set(seriesScope, scopeMap)
  }
  return scopeMap
}

function evictOverflowEntries(scopeMap: Map<string, TranslationMemoryEntry>): string[] {
  const overflow = scopeMap.size - TM_MAX_ENTRIES_PER_SCOPE
  if (overflow <= 0) return []

  if (overflow === 1) {
    let victimKey: string | null = null
    let victimEntry: TranslationMemoryEntry | null = null
    for (const [key, entry] of scopeMap.entries()) {
      // Rely on Map insertion order (refreshed by lookupTranslationMemory) as the LRU tie-breaker.
      if (!victimEntry || entry.useCount < victimEntry.useCount) {
        victimKey = key
        victimEntry = entry
      }
    }
    if (victimKey !== null && victimEntry !== null) {
      scopeMap.delete(victimKey)
      return [victimEntry.id]
    }
    return []
  }

  const ranked = Array.from(scopeMap.entries()).map(([key, entry], order) => ({
    key,
    entry,
    order,
  }))
  ranked.sort((a, b) => {
    if (a.entry.useCount !== b.entry.useCount) return a.entry.useCount - b.entry.useCount
    return a.order - b.order
  })

  const evictedIds: string[] = []
  for (let i = 0; i < overflow; i += 1) {
    const victim = ranked[i]!
    scopeMap.delete(victim.key)
    evictedIds.push(victim.entry.id)
  }
  return evictedIds
}

function readLocalStorageStore(): Record<string, TranslationMemoryEntry[]> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(TM_LOCAL_STORAGE_KEY)
    if (localStorageStoreCache && raw === localStorageRawSnapshot) {
      return localStorageStoreCache
    }
    if (!raw) {
      localStorageRawSnapshot = null
      localStorageStoreCache = {}
      return localStorageStoreCache
    }
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      localStorageRawSnapshot = raw
      localStorageStoreCache = {}
      return localStorageStoreCache
    }
    localStorageRawSnapshot = raw
    localStorageStoreCache = parsed as Record<string, TranslationMemoryEntry[]>
    return localStorageStoreCache
  } catch {
    localStorageRawSnapshot = null
    localStorageStoreCache = {}
    return localStorageStoreCache
  }
}

function flushLocalStorageSync(): void {
  if (localStorageFlushTimer !== null) {
    clearTimeout(localStorageFlushTimer)
    localStorageFlushTimer = null
  }
  if (dirtyLocalStorageScopes.size === 0 || typeof window === 'undefined') return
  try {
    const store = readLocalStorageStore()
    for (const scope of dirtyLocalStorageScopes) {
      const scopeMap = scopeCache.get(scope)
      if (scopeMap) {
        store[scope] = Array.from(scopeMap.values())
      }
    }
    dirtyLocalStorageScopes.clear()
    const serialized = JSON.stringify(store)
    window.localStorage.setItem(TM_LOCAL_STORAGE_KEY, serialized)
    localStorageRawSnapshot = serialized
    localStorageStoreCache = store
  } catch {
    dirtyLocalStorageScopes.clear()
  }
}

function scheduleLocalStorageScopeWrite(seriesScope: string): void {
  if (typeof window === 'undefined') return
  dirtyLocalStorageScopes.add(seriesScope)
  if (localStorageFlushTimer === null) {
    localStorageFlushTimer = setTimeout(() => {
      localStorageFlushTimer = null
      flushLocalStorageSync()
    }, 0)
  }
}

function openTmDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(TM_DB_NAME, TM_DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        const store = db.objectStoreNames.contains(TM_DB_STORE)
          ? request.transaction?.objectStore(TM_DB_STORE)
          : db.createObjectStore(TM_DB_STORE, { keyPath: 'id' })
        if (store && !store.indexNames?.contains?.(TM_DB_SCOPE_INDEX)) {
          store.createIndex(TM_DB_SCOPE_INDEX, TM_DB_SCOPE_INDEX, { unique: false })
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbLoadScope(seriesScope: string): Promise<TranslationMemoryEntry[] | null> {
  const db = await openTmDb()
  if (!db) return null
  try {
    return await new Promise<TranslationMemoryEntry[] | null>((resolve) => {
      try {
        const tx = db.transaction(TM_DB_STORE, 'readonly')
        const req = tx.objectStore(TM_DB_STORE).index(TM_DB_SCOPE_INDEX).getAll(seriesScope)
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result.filter(isValidEntry) : []
          resolve(rows)
        }
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  } finally {
    db.close()
  }
}

async function idbPersistScopeMutation(
  entry: TranslationMemoryEntry,
  evictedIds: readonly string[],
): Promise<boolean> {
  const db = await openTmDb()
  if (!db) return false
  try {
    return await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(TM_DB_STORE, 'readwrite')
        const store = tx.objectStore(TM_DB_STORE)
        store.put(entry)
        for (const evictedId of evictedIds) {
          store.delete(evictedId)
        }
        tx.oncomplete = () => resolve(true)
        tx.onerror = () => resolve(false)
        tx.onabort = () => resolve(false)
      } catch {
        resolve(false)
      }
    })
  } finally {
    db.close()
  }
}

export async function hydrateTranslationMemory(seriesScope: string): Promise<void> {
  const trimmedScope = seriesScope.trim()
  if (!trimmedScope || hydratedScopes.has(trimmedScope)) return

  const existingInflight = inflightHydrations.get(trimmedScope)
  if (existingInflight) {
    await existingInflight
    return
  }

  const task = (async () => {
    const idbEntries = await idbLoadScope(trimmedScope)
    const entries =
      idbEntries ??
      (readLocalStorageStore()[trimmedScope] ?? []).filter(
        (candidate) => isValidEntry(candidate) && candidate.seriesScope === trimmedScope,
      )

    const scopeMap = getOrCreateScopeMap(trimmedScope)
    for (const entry of entries) {
      const current = scopeMap.get(entry.normalizedSource)
      // Preserve newer in-memory entries written concurrently before hydration completed.
      if (!current || entry.updatedAt > current.updatedAt) {
        scopeMap.set(entry.normalizedSource, entry)
      }
    }
    evictOverflowEntries(scopeMap)
    hydratedScopes.add(trimmedScope)
  })()

  inflightHydrations.set(trimmedScope, task)
  try {
    await task
  } finally {
    inflightHydrations.delete(trimmedScope)
  }
}

export async function recordApprovedTranslation(
  input: RecordApprovedTranslationInput,
): Promise<TranslationMemoryEntry | null> {
  if ((input as { approved?: boolean }).approved === false) return null
  const seriesScope = input.seriesScope.trim()
  const normalizedSource = normalizeTmSource(input.source)
  const translation = input.translation.trim()
  if (!seriesScope || !normalizedSource || !translation) return null

  await hydrateTranslationMemory(seriesScope)

  const scopeMap = getOrCreateScopeMap(seriesScope)
  const existing = scopeMap.get(normalizedSource)
  const entry: TranslationMemoryEntry = {
    id: existing?.id ?? buildEntryId(seriesScope, normalizedSource),
    seriesScope,
    source: input.source.trim(),
    normalizedSource,
    translation,
    kind: classifyTmKind(input.source, input.balloonShape ?? null),
    approved: true,
    useCount: existing ? existing.useCount + 1 : 1,
    updatedAt: Date.now(),
  }

  scopeMap.delete(normalizedSource)
  scopeMap.set(normalizedSource, entry)
  const evictedIds = evictOverflowEntries(scopeMap)

  const persistedInIdb = await idbPersistScopeMutation(entry, evictedIds)
  if (!persistedInIdb) {
    scheduleLocalStorageScopeWrite(seriesScope)
  }

  return entry
}

export function lookupTranslationMemory(
  seriesScope: string,
  source: string,
): TranslationMemoryEntry | null {
  const normalizedSource = normalizeTmSource(source)
  if (!normalizedSource) return null
  const scopeMap = scopeCache.get(seriesScope.trim())
  if (!scopeMap) return null
  const entry = scopeMap.get(normalizedSource)
  if (!entry || entry.approved !== true) return null

  // Refresh insertion position for LRU without mutating entry fields.
  scopeMap.delete(normalizedSource)
  scopeMap.set(normalizedSource, entry)
  return entry
}

export function findTranslationMemoryHints(
  seriesScope: string,
  sources: readonly string[],
  limit = 8,
): TranslationMemoryEntry[] {
  if (limit <= 0) return []
  const scopeMap = scopeCache.get(seriesScope.trim())
  if (!scopeMap || scopeMap.size === 0) return []

  const normalizedSources = sources.map(normalizeTmSource).filter(Boolean)
  if (normalizedSources.length === 0) return []

  const matched: Array<{ entry: TranslationMemoryEntry; exact: boolean }> = []
  for (const entry of scopeMap.values()) {
    if (entry.approved !== true) continue
    let exact = false
    let substring = false
    for (const src of normalizedSources) {
      if (src === entry.normalizedSource) {
        exact = true
        break
      }
      if (
        entry.normalizedSource.length >= 2 &&
        (src.includes(entry.normalizedSource) ||
          (src.length >= 2 && entry.normalizedSource.includes(src)))
      ) {
        substring = true
      }
    }
    if (exact || substring) {
      matched.push({ entry, exact })
    }
  }

  matched.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1
    if (a.entry.useCount !== b.entry.useCount) return b.entry.useCount - a.entry.useCount
    if (a.entry.normalizedSource.length !== b.entry.normalizedSource.length) {
      return b.entry.normalizedSource.length - a.entry.normalizedSource.length
    }
    return b.entry.updatedAt - a.entry.updatedAt
  })

  return matched.slice(0, limit).map((item) => item.entry)
}

export function clearTranslationMemoryCacheForTest(): void {
  flushLocalStorageSync()
  scopeCache.clear()
  hydratedScopes.clear()
  inflightHydrations.clear()
  localStorageStoreCache = null
  localStorageRawSnapshot = null
}
