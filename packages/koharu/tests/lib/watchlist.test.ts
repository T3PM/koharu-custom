import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  WATCHLIST_STORAGE_KEY,
  WatchlistStore,
  checkWatchlistUpdates,
  computeChapterDelta,
  resetDefaultWatchlistStore,
  syncWatchlistEntry,
  type WatchlistEntry,
} from '@/lib/sources/watchlist'
import { createSourceRegistry } from '@/lib/sources/registry'
import { createFixturePngBytes } from '@/lib/sources/connectors/fixture'
import { localProjectBackend } from '@/lib/sources/local-project'
import { pipelineOrchestrator } from '@/lib/pipeline/orchestrator'
import { useKoharuStore } from '@/lib/store'
import { queryClient, projectKey, pagesKey } from '@/lib/queries'
import type { SourceChapter, SourceConnector } from '@/lib/sources/types'

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

function makeChapter(
  id: string,
  num: string,
  title = '',
  publishedAt = '2026-11-22T00:00:00.000Z',
): SourceChapter {
  return {
    id,
    mangaId: 'manga-1',
    sourceId: 'mock-source',
    chapterNumber: num,
    title,
    language: 'en',
    publishedAt,
  }
}

describe('watchlist', () => {
  beforeEach(() => {
    window.localStorage.removeItem(WATCHLIST_STORAGE_KEY)
    resetDefaultWatchlistStore()
    useKoharuStore.setState({ automationQueue: [], automationPaused: false })
    vi.restoreAllMocks()
  })

  it('computes chapter delta filtering known IDs, existing page chapters, and trashed chapters', () => {
    const remote: SourceChapter[] = [
      makeChapter('ch-4', '4'),
      makeChapter('ch-2', '2'),
      makeChapter('ch-1', '1'),
      makeChapter('ch-3', '3'),
    ]

    const delta = computeChapterDelta(
      remote,
      {
        knownChapterIds: ['ch-1'],
        knownChapterLabels: { 'ch-1': 'Ch. 1' },
      },
      ['Ch. 2'],
      [
        {
          id: 'trash-1',
          kind: 'folder',
          name: 'Ch. 3',
          timestamp: 1,
          chapter: 'Ch. 3',
          pages: [],
        },
      ],
    )

    expect(delta.map((c) => c.id)).toEqual(['ch-4'])
  })

  it('persists WatchlistStore CRUD in localStorage', () => {
    const store = new WatchlistStore()
    const entry: WatchlistEntry = {
      id: 'mock-source:manga-1',
      sourceId: 'mock-source',
      mangaId: 'manga-1',
      title: 'Test Manga',
      linkedProjectName: 'Test Manga',
      linkedProjectPath: 'Test Manga',
      knownChapterIds: ['ch-1'],
      knownChapterLabels: { 'ch-1': 'Chapter 1' },
      pendingNewChapterIds: [],
      lastCheckedAt: null,
      latestPublishedAt: null,
      syncPolicy: 'manual',
    }
    store.upsert(entry)
    expect(store.list()).toHaveLength(1)

    const reloaded = new WatchlistStore()
    expect(reloaded.get(entry.id)?.title).toBe('Test Manga')
    expect(reloaded.findByProject('Test Manga')?.id).toBe(entry.id)

    expect(reloaded.remove(entry.id)).toBe(true)
    expect(reloaded.list()).toHaveLength(0)
  })

  it('retries HTTP 429 with exponential backoff in checkWatchlistUpdates', async () => {
    let attempts = 0
    const connector: SourceConnector = {
      id: 'mock-source',
      name: 'Mock Source',
      baseUrl: 'https://example.com',
      capabilities: { supportsSearch: true, supportsPopular: true },
      listPopular: async () => [],
      searchManga: async () => [],
      listChapters: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('HTTP 429 Too Many Requests')
        }
        return [makeChapter('ch-1', '1'), makeChapter('ch-2', '2')]
      },
      fetchChapterPages: async () => [],
      fetchImageBytes: async () => PNG_1X1,
    }

    const registry = createSourceRegistry({ persist: false })
    vi.spyOn(registry, 'getConnector').mockReturnValue(connector)
    const store = new WatchlistStore()
    const entry: WatchlistEntry = {
      id: 'mock-source:manga-1',
      sourceId: 'mock-source',
      mangaId: 'manga-1',
      title: 'Test Manga',
      linkedProjectName: 'Test Manga',
      linkedProjectPath: 'Test Manga',
      knownChapterIds: ['ch-1'],
      knownChapterLabels: { 'ch-1': 'Chapter 1' },
      pendingNewChapterIds: [],
      lastCheckedAt: null,
      latestPublishedAt: null,
      syncPolicy: 'manual',
    }

    const [updated] = await checkWatchlistUpdates([entry], {
      registry,
      store,
      baseDelayMs: 1,
    })

    expect(attempts).toBe(2)
    expect(updated?.pendingNewChapterIds).toEqual(['ch-2'])
  })

  it('syncs delta chapters incrementally and enqueues autoProcessPresetId', async () => {
    const connector: SourceConnector = {
      id: 'mock-source',
      name: 'Mock Source',
      baseUrl: 'https://example.com',
      capabilities: { supportsSearch: true, supportsPopular: true },
      listPopular: async () => [],
      searchManga: async () => [],
      listChapters: async () => [makeChapter('ch-1', '1'), makeChapter('ch-2', '2')],
      fetchChapterPages: async () => [
        {
          index: 0,
          url: 'https://example.com/1.png',
        },
      ],
      fetchImageBytes: async () => PNG_1X1,
    }

    const registry = createSourceRegistry({ persist: false })
    vi.spyOn(registry, 'getConnector').mockReturnValue(connector)
    const store = new WatchlistStore()
    const enqueueSpy = vi.spyOn(pipelineOrchestrator, 'enqueue').mockReturnValue([])

    queryClient.setQueryData(projectKey, {
      name: 'Test Manga',
      path: 'Test Manga',
      revision: 1,
      active_page: null,
    })
    queryClient.setQueryData(pagesKey, [])

    const entry: WatchlistEntry = {
      id: 'mock-source:manga-1',
      sourceId: 'mock-source',
      mangaId: 'manga-1',
      title: 'Test Manga',
      linkedProjectName: 'Test Manga',
      linkedProjectPath: 'Test Manga',
      knownChapterIds: ['ch-1'],
      knownChapterLabels: { 'ch-1': 'Chapter 1' },
      pendingNewChapterIds: ['ch-2'],
      lastCheckedAt: null,
      latestPublishedAt: null,
      syncPolicy: 'manual',
      autoProcessPresetId: 'ocr-inpaint',
    }

    const { importedChapters, updatedEntry } = await syncWatchlistEntry(entry, {
      registry,
      store,
    })

    expect(importedChapters.map((c) => c.id)).toEqual(['ch-2'])
    expect(updatedEntry.knownChapterIds).toEqual(['ch-1', 'ch-2'])
    expect(updatedEntry.pendingNewChapterIds).toEqual([])
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          chapterName: 'Ch. 2',
          preset: 'ocr-inpaint',
        }),
      ]),
    )
  })

  it('respects retryAfterMs, AbortSignal, and per-entry scoping in checkWatchlistUpdates', async () => {
    let attempts = 0
    const controller = new AbortController()
    const connector: SourceConnector = {
      id: 'mock-source',
      name: 'Mock Source',
      baseUrl: 'https://example.com',
      capabilities: { supportsSearch: true, supportsPopular: true },
      listPopular: async () => [],
      searchManga: async () => [],
      listChapters: async (mangaId) => {
        if (mangaId === 'manga-1') {
          attempts += 1
          if (attempts === 1) {
            const { SourceError } = await import('@/lib/sources/types')
            throw new SourceError('RATE_LIMITED', 'Slow down', {
              status: 429,
              retryAfterMs: 5,
            })
          }
          return [
            makeChapter('ch-1', '1', '', '2026-11-22T00:00:00.000Z'),
            makeChapter('ch-2', '2', '', '2026-11-24T00:00:00.000Z'),
          ]
        }
        return [makeChapter('ch-1', '1', '', '2026-11-23T00:00:00.000Z')]
      },
      fetchChapterPages: async () => [],
      fetchImageBytes: async () => PNG_1X1,
    }
    const registry = createSourceRegistry({ persist: false })
    vi.spyOn(registry, 'getConnector').mockReturnValue(connector)
    const store = new WatchlistStore()
    const entry1: WatchlistEntry = {
      id: 'mock-source:manga-1',
      sourceId: 'mock-source',
      mangaId: 'manga-1',
      title: 'Manga 1',
      linkedProjectName: 'Manga 1',
      linkedProjectPath: 'local://m1',
      knownChapterIds: [],
      knownChapterLabels: {},
      pendingNewChapterIds: [],
      lastCheckedAt: null,
      latestPublishedAt: null,
      syncPolicy: 'manual',
    }
    const entry2: WatchlistEntry = {
      ...entry1,
      id: 'mock-source:manga-2',
      mangaId: 'manga-2',
      title: 'Manga 2',
      linkedProjectName: 'Manga 2',
      linkedProjectPath: 'local://m2',
    }

    const updated = await checkWatchlistUpdates([entry1, entry2], {
      registry,
      store,
      baseDelayMs: 5000,
      signal: controller.signal,
      existingPageChaptersByEntry: {
        [entry1.id]: ['Ch. 1'],
      },
    })

    expect(attempts).toBe(2)
    expect(updated[0]?.pendingNewChapterIds).toEqual(['ch-2'])
    expect(updated[1]?.pendingNewChapterIds).toEqual(['ch-1'])
    expect(updated[0]?.latestPublishedAt).toBe('2026-11-24T00:00:00.000Z')

    controller.abort()
    const abortedResults = await checkWatchlistUpdates([entry1], {
      registry,
      store,
      signal: controller.signal,
    })
    expect(attempts).toBe(2)
    expect(abortedResults).toEqual([entry1])
  })

  it('guards against mismatched active project and syncs inactive local:// projects cleanly', async () => {
    localProjectBackend.reset()
    queryClient.clear()
    const pngBytes = createFixturePngBytes()
    const connector: SourceConnector = {
      id: 'mock-source',
      name: 'Mock Source',
      baseUrl: 'https://example.com',
      capabilities: { supportsSearch: true, supportsPopular: true },
      listPopular: async () => [],
      searchManga: async () => [],
      listChapters: async () => [makeChapter('ch-1', '1'), makeChapter('ch-2', '2')],
      fetchChapterPages: async () => [{ index: 0, url: 'https://example.com/1.png' }],
      fetchImageBytes: async () => pngBytes,
    }
    const registry = createSourceRegistry({ persist: false })
    vi.spyOn(registry, 'getConnector').mockReturnValue(connector)
    const store = new WatchlistStore()
    const enqueueSpy = vi.spyOn(pipelineOrchestrator, 'enqueue').mockReturnValue([])

    // Seed an active DIFFERENT project -> must reject rather than importing into wrong project
    queryClient.setQueryData(projectKey, {
      name: 'Other Project',
      path: 'local://other',
      revision: 1,
      active_page: null,
    })
    const mismatchEntry: WatchlistEntry = {
      id: 'mock-source:manga-1',
      sourceId: 'mock-source',
      mangaId: 'manga-1',
      title: 'Target Book',
      linkedProjectName: 'Target Book',
      linkedProjectPath: 'local://target-book',
      knownChapterIds: ['ch-1'],
      knownChapterLabels: { 'ch-1': 'Ch. 1' },
      pendingNewChapterIds: ['ch-2'],
      lastCheckedAt: null,
      latestPublishedAt: null,
      syncPolicy: 'manual',
      autoProcessPresetId: 'ocr-inpaint',
    }
    await expect(syncWatchlistEntry(mismatchEntry, { registry, store })).rejects.toThrow(/Target Book/i)

    // Create local target project, then clear active project to simulate inactive local:// sync
    queryClient.clear()
    localProjectBackend.createProject('Target Book')
    const createdPath = localProjectBackend.getActiveProjectPath()
    expect(createdPath).toMatch(/^local:\/\//)
    localProjectBackend.clearActiveProject()
    queryClient.setQueryData(projectKey, null)

    const inactiveEntry: WatchlistEntry = {
      ...mismatchEntry,
      linkedProjectPath: createdPath!,
    }
    const result = await syncWatchlistEntry(inactiveEntry, { registry, store })
    expect(result.importedChapters.map((c) => c.id)).toEqual(['ch-2'])
    expect(result.updatedEntry.pendingNewChapterIds).toEqual([])
    expect(enqueueSpy).toHaveBeenCalledTimes(1)
    const enqueued = enqueueSpy.mock.calls[0]?.[0]
    expect(enqueued?.[0]?.chapterName).toBe('Ch. 2')
    expect(enqueued?.[0]?.pageIds).toHaveLength(1)
  })
})
