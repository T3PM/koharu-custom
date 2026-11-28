import { commands, type PageSummary, type ProjectInfo, type TrashItem } from '@koharu/bridge/protocol'

import { call, isTauriRuntime } from '@/lib/backend'
import { pipelineOrchestrator } from '@/lib/pipeline/orchestrator'
import { pagesKey, projectKey, queryClient } from '@/lib/queries'
import type { AutomationPresetId } from '@/lib/store'

import { downloadChapters } from './downloader'
import { importChaptersIntoKoharu } from './importer'
import { formatChapterLabel, localProjectBackend } from './local-project'
import { getDefaultSourceRegistry, type SourceRegistry } from './registry'
import { waitWithSignal } from './security'
import {
  SourceError,
  isSourceError,
  type ImportChaptersOptions,
  type SourceChapter,
  type SourceManga,
} from './types'

export const WATCHLIST_STORAGE_KEY = 'koharu_watchlist_v1'

export type WatchlistSyncPolicy = 'manual' | 'on-startup' | 'interval'

export interface WatchlistEntry {
  id: string
  sourceId: string
  mangaId: string
  title: string
  coverUrl?: string
  linkedProjectName: string
  linkedProjectPath: string
  knownChapterIds: string[]
  knownChapterLabels: Record<string, string>
  pendingNewChapterIds: string[]
  lastCheckedAt: string | null
  latestPublishedAt: string | null
  syncPolicy: WatchlistSyncPolicy
  autoProcessPresetId?: AutomationPresetId | null
}

function isValidWatchlistEntry(candidate: unknown): candidate is WatchlistEntry {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    record.id.trim().length > 0 &&
    typeof record.sourceId === 'string' &&
    typeof record.mangaId === 'string' &&
    typeof record.title === 'string' &&
    typeof record.linkedProjectName === 'string' &&
    typeof record.linkedProjectPath === 'string' &&
    Array.isArray(record.knownChapterIds) &&
    typeof record.knownChapterLabels === 'object' &&
    record.knownChapterLabels !== null &&
    Array.isArray(record.pendingNewChapterIds)
  )
}

export function computeChapterDelta(
  remoteChapters: readonly SourceChapter[],
  entry: Pick<WatchlistEntry, 'knownChapterIds' | 'knownChapterLabels'>,
  existingPageChapters: readonly (string | null | undefined)[],
  trashItems: readonly TrashItem[] = [],
): SourceChapter[] {
  const knownIdSet = new Set(entry.knownChapterIds)
  const knownLabelSet = new Set(
    [
      ...Object.values(entry.knownChapterLabels),
      ...existingPageChapters.filter((c): c is string => typeof c === 'string' && c.trim().length > 0),
    ].map((label) => label.trim().toLowerCase()),
  )
  const trashedLabelSet = new Set<string>()
  for (const item of trashItems) {
    if (item.chapter?.trim()) {
      trashedLabelSet.add(item.chapter.trim().toLowerCase())
    }
    if ((item.kind === 'folder' || item.kind === 'folder_with_pages') && item.name.trim()) {
      trashedLabelSet.add(item.name.trim().toLowerCase())
    }
  }

  return remoteChapters
    .filter((chapter) => {
      if (knownIdSet.has(chapter.id)) return false
      const label = formatChapterLabel(chapter).trim().toLowerCase()
      if (knownLabelSet.has(label)) return false
      if (trashedLabelSet.has(label)) return false
      return true
    })
    .sort((a, b) => {
      const numA = Number.parseFloat(a.chapterNumber)
      const numB = Number.parseFloat(b.chapterNumber)
      if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
        return numA - numB
      }
      return a.chapterNumber.localeCompare(b.chapterNumber, undefined, { numeric: true })
    })
}

export class WatchlistStore {
  private entries: WatchlistEntry[] = []
  private listeners = new Set<() => void>()

  constructor() {
    this.entries = this.readFromStorage()
  }

  private readFromStorage(): WatchlistEntry[] {
    if (typeof window === 'undefined') return []
    try {
      const raw = window.localStorage.getItem(WATCHLIST_STORAGE_KEY)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed.filter(isValidWatchlistEntry)
    } catch {
      return []
    }
  }

  private persist(): void {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(this.entries))
    } catch {}
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  list(): WatchlistEntry[] {
    return [...this.entries]
  }

  get(id: string): WatchlistEntry | null {
    return this.entries.find((e) => e.id === id) ?? null
  }

  findByProject(projectName: string, projectPath?: string): WatchlistEntry | null {
    return this.findAllByProject(projectName, projectPath)[0] ?? null
  }

  findAllByProject(projectName: string, projectPath?: string): WatchlistEntry[] {
    const byPath = projectPath
      ? this.entries.filter((e) => e.linkedProjectPath === projectPath)
      : []
    if (byPath.length > 0) return byPath
    return this.entries.filter((e) => e.linkedProjectName === projectName)
  }

  upsert(entry: WatchlistEntry): WatchlistEntry {
    const idx = this.entries.findIndex((e) => e.id === entry.id)
    if (idx >= 0) {
      this.entries[idx] = entry
    } else {
      this.entries.push(entry)
    }
    this.persist()
    this.emit()
    return entry
  }

  remove(id: string): boolean {
    const next = this.entries.filter((e) => e.id !== id)
    if (next.length === this.entries.length) return false
    this.entries = next
    this.persist()
    this.emit()
    return true
  }
}

let defaultWatchlistStore: WatchlistStore | null = null

export function getDefaultWatchlistStore(): WatchlistStore {
  if (!defaultWatchlistStore) {
    defaultWatchlistStore = new WatchlistStore()
  }
  return defaultWatchlistStore
}

export function resetDefaultWatchlistStore(): void {
  defaultWatchlistStore = null
}

function isRateLimitError(error: unknown): boolean {
  if (isSourceError(error) && error.code === 'RATE_LIMITED') return true
  if (typeof error === 'string') return /\b429\b|rate.?limit/i.test(error)
  if (!error || typeof error !== 'object') return false
  const message = error instanceof Error ? error.message : String(error)
  return /\b429\b|rate.?limit/i.test(message)
}

function pickLatestPublishedAt(
  candidates: readonly (string | null | undefined)[],
  fallback: string | null,
): string | null {
  let best: string | null = fallback
  let bestTime = fallback ? Date.parse(fallback) : Number.NEGATIVE_INFINITY
  if (!Number.isFinite(bestTime)) {
    bestTime = Number.NEGATIVE_INFINITY
  }

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) {
      if (parsed > bestTime) {
        bestTime = parsed
        best = trimmed
      }
    } else if (!best || (bestTime === Number.NEGATIVE_INFINITY && trimmed > best)) {
      best = trimmed
    }
  }
  return best
}

async function listChaptersWithBackoff(
  sourceId: string,
  mangaId: string,
  registry: SourceRegistry,
  maxRetries = 2,
  baseDelayMs = 200,
  signal?: AbortSignal,
): Promise<SourceChapter[]> {
  if (signal?.aborted) {
    throw new SourceError('CANCELLED', 'Watchlist check cancelled.', { sourceId })
  }
  const connector = registry.getConnector(sourceId)
  let attempt = 0
  while (true) {
    try {
      return await connector.listChapters(mangaId, signal)
    } catch (error) {
      if (signal?.aborted || (isSourceError(error) && error.code === 'CANCELLED')) {
        throw error
      }
      if (attempt >= maxRetries || !isRateLimitError(error)) {
        throw error
      }
      const jitter = Math.floor(Math.random() * 50)
      const retryAfter = isSourceError(error) ? error.retryAfterMs : undefined
      const delay =
        retryAfter !== undefined
          ? Math.min(5_000, Math.max(0, retryAfter))
          : baseDelayMs * 2 ** attempt + jitter
      attempt += 1
      await waitWithSignal(delay, signal)
    }
  }
}

export interface CheckWatchlistOptions {
  registry?: SourceRegistry
  store?: WatchlistStore
  baseDelayMs?: number
  signal?: AbortSignal
  existingPageChapters?: readonly (string | null | undefined)[]
  trashItems?: readonly TrashItem[]
  existingPageChaptersByEntry?: Readonly<Record<string, readonly (string | null | undefined)[]>>
  trashItemsByEntry?: Readonly<Record<string, readonly TrashItem[]>>
  onError?: (entry: WatchlistEntry, error: unknown) => void
}

export async function checkWatchlistUpdates(
  entries: readonly WatchlistEntry[],
  options?: CheckWatchlistOptions,
): Promise<WatchlistEntry[]> {
  const registry = options?.registry ?? getDefaultSourceRegistry()
  const store = options?.store ?? getDefaultWatchlistStore()
  const baseDelayMs = options?.baseDelayMs ?? 200
  const signal = options?.signal
  const results = Array.from<WatchlistEntry>({ length: entries.length })

  // Group entries by sourceId to enforce <= 2 concurrent checks per source
  const queuesBySource = new Map<string, Array<{ entry: WatchlistEntry; index: number }>>()
  entries.forEach((entry, index) => {
    const bucket = queuesBySource.get(entry.sourceId) ?? []
    bucket.push({ entry, index })
    queuesBySource.set(entry.sourceId, bucket)
  })

  const sourceRunners = Array.from(queuesBySource.values()).map(async (bucket) => {
    const workers = Array.from({ length: Math.min(2, bucket.length) }, async () => {
      while (bucket.length > 0) {
        const next = bucket.shift()!
        if (signal?.aborted) {
          results[next.index] = next.entry
          continue
        }
        try {
          const remoteChapters = await listChaptersWithBackoff(
            next.entry.sourceId,
            next.entry.mangaId,
            registry,
            2,
            baseDelayMs,
            signal,
          )
          const entryChapters =
            options?.existingPageChaptersByEntry?.[next.entry.id] ??
            (entries.length === 1 ? options?.existingPageChapters : undefined) ??
            []
          const entryTrash =
            options?.trashItemsByEntry?.[next.entry.id] ??
            (entries.length === 1 ? options?.trashItems : undefined) ??
            []
          const delta = computeChapterDelta(
            remoteChapters,
            next.entry,
            entryChapters,
            entryTrash,
          )
          const latestPublishedAt = pickLatestPublishedAt(
            remoteChapters.map((c) => c.publishedAt),
            next.entry.latestPublishedAt,
          )
          const updated: WatchlistEntry = {
            ...next.entry,
            pendingNewChapterIds: delta.map((c) => c.id),
            lastCheckedAt: new Date().toISOString(),
            latestPublishedAt,
          }
          store.upsert(updated)
          results[next.index] = updated
        } catch (error) {
          if (!(isSourceError(error) && error.code === 'CANCELLED')) {
            options?.onError?.(next.entry, error)
          }
          results[next.index] = next.entry
        }
      }
    })
    await Promise.all(workers)
  })

  await Promise.all(sourceRunners)
  return results.filter((item): item is WatchlistEntry => Boolean(item))
}

export interface SyncWatchlistOptions {
  registry?: SourceRegistry
  store?: WatchlistStore
  signal?: AbortSignal
  stageFolder?: ImportChaptersOptions['stageFolder']
  existingPageChapters?: readonly (string | null | undefined)[]
  trashItems?: readonly TrashItem[]
}

export async function syncWatchlistEntry(
  entry: WatchlistEntry,
  options?: SyncWatchlistOptions,
): Promise<{ importedChapters: SourceChapter[]; updatedEntry: WatchlistEntry }> {
  const registry = options?.registry ?? getDefaultSourceRegistry()
  const store = options?.store ?? getDefaultWatchlistStore()
  const signal = options?.signal
  const connector = registry.getConnector(entry.sourceId)

  let activeProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
  if (activeProject) {
    const activeLocalPath = localProjectBackend.getActiveProjectPath()
    const matchesPath =
      Boolean(activeLocalPath) && entry.linkedProjectPath === activeLocalPath
    const matchesName = activeProject.name === entry.linkedProjectName
    if (!matchesPath && !matchesName) {
      throw new SourceError(
        'IMPORT_FAILED',
        `Cannot sync "${entry.title}" into "${activeProject.name}" because it belongs to "${entry.linkedProjectName}".`,
        { sourceId: entry.sourceId },
      )
    }
  } else if (entry.linkedProjectPath.startsWith('local://')) {
    await localProjectBackend.hydrateFromStorage()
    const exists = localProjectBackend
      .listProjects()
      .some((p) => p.path === entry.linkedProjectPath)
    if (!exists) {
      throw new SourceError(
        'IMPORT_FAILED',
        `Linked local project "${entry.linkedProjectName}" was not found.`,
        { sourceId: entry.sourceId },
      )
    }
    localProjectBackend.openProject(entry.linkedProjectPath)
    activeProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
  } else if (
    isTauriRuntime() &&
    entry.linkedProjectPath &&
    entry.linkedProjectPath !== entry.linkedProjectName
  ) {
    await call(commands.openProject, entry.linkedProjectPath)
    activeProject = await call(commands.getProject)
    if (activeProject) {
      queryClient.setQueryData(projectKey, activeProject)
    }
  } else {
    throw new SourceError(
      'IMPORT_FAILED',
      `Open "${entry.linkedProjectName}" before syncing new chapters.`,
      { sourceId: entry.sourceId },
    )
  }

  const remoteChapters = await listChaptersWithBackoff(
    entry.sourceId,
    entry.mangaId,
    registry,
    2,
    200,
    signal,
  )
  const delta = computeChapterDelta(
    remoteChapters,
    entry,
    options?.existingPageChapters ?? [],
    options?.trashItems ?? [],
  )

  if (delta.length === 0) {
    const updatedEntry: WatchlistEntry = {
      ...entry,
      pendingNewChapterIds: [],
      lastCheckedAt: new Date().toISOString(),
    }
    store.upsert(updatedEntry)
    return { importedChapters: [], updatedEntry }
  }

  const downloaded = await downloadChapters({ connector, chapters: delta, signal })
  const manga: SourceManga = {
    id: entry.mangaId,
    sourceId: entry.sourceId,
    title: entry.title,
    coverUrl: entry.coverUrl,
    languages: [],
  }

  const importResult = await importChaptersIntoKoharu({
    manga,
    chapters: downloaded,
    targetProjectName: entry.linkedProjectName,
    mode: 'active-project',
    signal,
    stageFolder: options?.stageFolder,
  })

  const nextKnownLabels = { ...entry.knownChapterLabels }
  for (const ch of delta) {
    nextKnownLabels[ch.id] = formatChapterLabel(ch)
  }

  const updatedEntry: WatchlistEntry = {
    ...entry,
    knownChapterIds: Array.from(new Set([...entry.knownChapterIds, ...delta.map((c) => c.id)])),
    knownChapterLabels: nextKnownLabels,
    pendingNewChapterIds: [],
    lastCheckedAt: new Date().toISOString(),
    latestPublishedAt: pickLatestPublishedAt(
      delta.map((c) => c.publishedAt),
      entry.latestPublishedAt,
    ),
  }
  store.upsert(updatedEntry)

  if (entry.autoProcessPresetId) {
    const pages = queryClient.getQueryData<PageSummary[]>(pagesKey) ?? []
    const importedIdSet = new Set(importResult.importedPageIds)
    const groupedIds = new Map<string, string[]>()

    let cursor = 0
    for (const downloadedChapter of downloaded) {
      const label = formatChapterLabel(downloadedChapter.chapter)
      const count = downloadedChapter.pages.length
      const sliceIds = importResult.importedPageIds.slice(cursor, cursor + count)
      cursor += count

      const resolvedIds =
        sliceIds.length > 0
          ? sliceIds
          : pages
              .filter(
                (p) =>
                  p.chapter === label &&
                  (importedIdSet.size === 0 || importedIdSet.has(p.id)),
              )
              .map((p) => p.id)

      const existing = groupedIds.get(label) ?? []
      existing.push(...resolvedIds)
      groupedIds.set(label, Array.from(new Set(existing)))
    }

    const queueInputs = Array.from(groupedIds.entries()).map(([chapterName, pageIds]) => ({
      chapterName,
      pageIds,
      preset: entry.autoProcessPresetId!,
    }))
    pipelineOrchestrator.enqueue(queueInputs)
  }

  return { importedChapters: delta, updatedEntry }
}
