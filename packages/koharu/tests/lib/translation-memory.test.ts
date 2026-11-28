import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SERIES_MEMORY_PACKS_STORAGE_KEY, saveSeriesMemoryPack } from '@/lib/series-memory'
import {
  TM_DB_NAME,
  TM_LOCAL_STORAGE_KEY,
  TM_MAX_ENTRIES_PER_SCOPE,
  classifyTmKind,
  clearTranslationMemoryCacheForTest,
  findTranslationMemoryHints,
  hydrateTranslationMemory,
  isEligibleAutoReuseSfx,
  lookupTranslationMemory,
  normalizeTmSource,
  recordApprovedTranslation,
  resolveSeriesScopeKey,
  type TranslationMemoryEntry,
} from '@/lib/translation-memory'

function createMockIndexedDb() {
  const stores = new Map<string, Map<string, TranslationMemoryEntry>>()
  const indexes = new Map<string, Set<string>>()

  function ensureStore(name: string) {
    if (!stores.has(name)) stores.set(name, new Map())
    if (!indexes.has(name)) indexes.set(name, new Set())
    return stores.get(name)!
  }

  function makeRequest<T>(getValue: () => T) {
    const req: {
      result?: T
      error?: unknown
      onsuccess: ((ev: Event) => void) | null
      onerror: ((ev: Event) => void) | null
    } = {
      onsuccess: null,
      onerror: null,
    }
    queueMicrotask(() => {
      try {
        req.result = getValue()
        req.onsuccess?.(new Event('success'))
      } catch (err) {
        req.error = err
        req.onerror?.(new Event('error'))
      }
    })
    return req
  }

  const factory = {
    open(name: string, _version?: number) {
      expect(name).toBe(TM_DB_NAME)
      const openReq: {
        result?: IDBDatabase
        onsuccess: ((ev: Event) => void) | null
        onerror: ((ev: Event) => void) | null
        onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null
      } = {
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
      }

      const db = {
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName),
        },
        createObjectStore: (storeName: string) => {
          ensureStore(storeName)
          return {
            createIndex: (indexName: string) => {
              indexes.get(storeName)?.add(indexName)
            },
          }
        },
        transaction: (storeName: string) => {
          const storeMap = ensureStore(storeName)
          const tx: {
            oncomplete: ((ev: Event) => void) | null
            onerror: ((ev: Event) => void) | null
            objectStore: (name: string) => unknown
          } = {
            oncomplete: null,
            onerror: null,
            objectStore: () => ({
              put: (value: TranslationMemoryEntry) => {
                storeMap.set(value.id, structuredClone(value))
                queueMicrotask(() => tx.oncomplete?.(new Event('complete')))
              },
              delete: (id: string) => {
                storeMap.delete(id)
                queueMicrotask(() => tx.oncomplete?.(new Event('complete')))
              },
              index: (indexName: string) => {
                expect(indexName).toBe('seriesScope')
                return {
                  getAll: (scope: string) =>
                    makeRequest(() =>
                      Array.from(storeMap.values())
                        .filter((entry) => entry.seriesScope === scope)
                        .map((entry) => structuredClone(entry)),
                    ),
                }
              },
            }),
          }
          return tx
        },
        close: vi.fn(),
      } as unknown as IDBDatabase

      queueMicrotask(() => {
        openReq.result = db
        if (!stores.has('entries')) {
          openReq.onupgradeneeded?.({} as IDBVersionChangeEvent)
        }
        openReq.onsuccess?.(new Event('success'))
      })

      return openReq
    },
    _dump(storeName = 'entries') {
      return Array.from(stores.get(storeName)?.values() ?? [])
    },
    _hasIndex(storeName: string, indexName: string) {
      return indexes.get(storeName)?.has(indexName) ?? false
    },
  }

  return factory
}

describe('translation-memory', () => {
  const originalIndexedDb = globalThis.indexedDB

  beforeEach(() => {
    clearTranslationMemoryCacheForTest()
    window.localStorage.removeItem(TM_LOCAL_STORAGE_KEY)
    window.localStorage.removeItem(SERIES_MEMORY_PACKS_STORAGE_KEY)
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    clearTranslationMemoryCacheForTest()
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIndexedDb,
      configurable: true,
      writable: true,
    })
  })

  it('normalizes whitespace and full-width spaces in source text', () => {
    expect(normalizeTmSource('  ドンッ \u3000\n  バン！  ')).toBe('ドンッ バン！')
    expect(normalizeTmSource('\t\u3000  ')).toBe('')
  })

  it('classifies strict <= 8-char SFX vs dialogue and narration', () => {
    expect(classifyTmKind('ドンッ', null)).toBe('sfx')
    expect(classifyTmKind('ゴゴゴゴ', 'normal_speech')).toBe('sfx')
    expect(classifyTmKind('バン！', 'shout')).toBe('sfx')
    expect(classifyTmKind('ざわざわ', null)).toBe('sfx')
    expect(classifyTmKind('しーん', null)).toBe('sfx')
    expect(classifyTmKind('BOOM!', null)).toBe('sfx')
    expect(classifyTmKind('!?', null)).toBe('sfx')

    expect(classifyTmKind('どうしたの？', null)).toBe('dialogue')
    expect(classifyTmKind('わかりました', null)).toBe('dialogue')
    expect(classifyTmKind('123456789', null)).toBe('dialogue')
    expect(classifyTmKind('ドンッドンッドンッ', null)).toBe('dialogue')
    expect(classifyTmKind('ドンッ', 'narration')).toBe('dialogue')
    expect(classifyTmKind('Hello!', null)).toBe('dialogue')
    expect(classifyTmKind('大丈夫', null)).toBe('dialogue')
  })

  it('enforces approved: true and strict <= 8-char SFX eligibility for auto-reuse', () => {
    const sfxEntry: TranslationMemoryEntry = {
      id: 'scope::ドンッ',
      seriesScope: 'scope',
      source: 'ドンッ',
      normalizedSource: 'ドンッ',
      translation: 'THUD',
      kind: 'sfx',
      approved: true,
      useCount: 1,
      updatedAt: 1000,
    }
    expect(isEligibleAutoReuseSfx('ドンッ', null, sfxEntry)).toBe(true)
    expect(isEligibleAutoReuseSfx('ドンッ', 'narration', sfxEntry)).toBe(false)
    expect(
      isEligibleAutoReuseSfx('ドンッ', null, {
        ...sfxEntry,
        approved: false as unknown as true,
      }),
    ).toBe(false)
    expect(
      isEligibleAutoReuseSfx('ドンッドンッドンッ', null, {
        ...sfxEntry,
        source: 'ドンッドンッドンッ',
        normalizedSource: 'ドンッドンッドンッ',
      }),
    ).toBe(false)

    const dialogueEntry: TranslationMemoryEntry = {
      id: 'scope::わかりました',
      seriesScope: 'scope',
      source: 'わかりました',
      normalizedSource: 'わかりました',
      translation: 'Understood.',
      kind: 'dialogue',
      approved: true,
      useCount: 1,
      updatedAt: 1000,
    }
    expect(isEligibleAutoReuseSfx('わかりました', null, dialogueEntry)).toBe(false)
  })

  it('resolves seriesScope using linked series memory pack or normalized project name', () => {
    expect(resolveSeriesScopeKey(undefined, 'en')).toBe('default::en')
    expect(resolveSeriesScopeKey('  My Manga Vol 1 ', 'EN-US')).toBe('my manga vol 1::en-us')

    const pack = saveSeriesMemoryPack({
      name: 'Koharu Chronicles',
      glossaryDocument: JSON.stringify({ format: 'koharu-glossary', version: 1, entries: [] }),
      linkedProjects: ['Vol 1', 'Vol 2'],
    })

    expect(resolveSeriesScopeKey('Vol 1', 'en')).toBe(`${pack.id}::en`)
    expect(resolveSeriesScopeKey('Vol 2', 'en')).toBe(`${pack.id}::en`)
  })

  it('persists only approved: true entries via localStorage fallback and rehydrates across cache clears', async () => {
    const scope = resolveSeriesScopeKey('Project One', 'en')

    const rejected = await (
      recordApprovedTranslation as (input: Record<string, unknown>) => Promise<TranslationMemoryEntry | null>
    )({
      seriesScope: scope,
      source: 'ドンッ',
      translation: 'THUD',
      approved: false,
    })
    expect(rejected).toBeNull()
    expect(lookupTranslationMemory(scope, 'ドンッ')).toBeNull()

    const emptyRejected = await recordApprovedTranslation({
      seriesScope: scope,
      source: '   ',
      translation: 'Empty',
    })
    expect(emptyRejected).toBeNull()

    const saved = await recordApprovedTranslation({
      seriesScope: scope,
      source: '  ドンッ  ',
      translation: 'THUD',
      balloonShape: 'shout',
    })
    expect(saved).not.toBeNull()
    expect(saved?.approved).toBe(true)
    expect(saved?.kind).toBe('sfx')
    expect(saved?.useCount).toBe(1)

    const updated = await recordApprovedTranslation({
      seriesScope: scope,
      source: 'ドンッ',
      translation: 'BOOM',
      balloonShape: 'shout',
    })
    expect(updated?.translation).toBe('BOOM')
    expect(updated?.useCount).toBe(2)

    clearTranslationMemoryCacheForTest()
    expect(lookupTranslationMemory(scope, 'ドンッ')).toBeNull()

    await hydrateTranslationMemory(scope)
    const hydrated = lookupTranslationMemory(scope, ' ドンッ\u3000')
    expect(hydrated?.translation).toBe('BOOM')
    expect(hydrated?.useCount).toBe(2)
  })

  it('persists and hydrates entries in IndexedDB koharu_translation_memory_v1 when available', async () => {
    const mockIdb = createMockIndexedDb()
    Object.defineProperty(globalThis, 'indexedDB', {
      value: mockIdb,
      configurable: true,
      writable: true,
    })

    const scope = 'series-a::en'
    const saved = await recordApprovedTranslation({
      seriesScope: scope,
      source: 'どうしたの？',
      translation: "What's wrong?",
      balloonShape: 'normal_speech',
    })
    expect(saved?.kind).toBe('dialogue')
    expect(mockIdb._hasIndex('entries', 'seriesScope')).toBe(true)
    expect(mockIdb._dump()).toHaveLength(1)

    clearTranslationMemoryCacheForTest()
    await hydrateTranslationMemory(scope)

    const found = lookupTranslationMemory(scope, 'どうしたの？')
    expect(found).toEqual(saved)
  })

  it('finds up to 8 matching approved hints for LLM prompt injection', async () => {
    const scope = 'series-hints::en'
    await recordApprovedTranslation({
      seriesScope: scope,
      source: '春香さん',
      translation: 'Haruka-san',
    })
    const substringHints = findTranslationMemoryHints(scope, ['春香さん、こっち来て！'])
    expect(substringHints).toHaveLength(1)
    expect(substringHints[0]?.normalizedSource).toBe('春香さん')

    for (let i = 0; i < 12; i += 1) {
      await recordApprovedTranslation({
        seriesScope: scope,
        source: `台詞パターン${i}`,
        translation: `Line pattern ${i}`,
      })
    }

    const sources = Array.from({ length: 12 }, (_, i) => `台詞パターン${i}`)
    const hints = findTranslationMemoryHints(scope, sources)
    expect(hints).toHaveLength(8)
    expect(findTranslationMemoryHints(scope, sources, 3)).toHaveLength(3)
  })

  it('caps entries at 2000 per seriesScope using LRU + useCount eviction without affecting other scopes', async () => {
    const scopeA = 'series-lru::en'
    const scopeB = 'series-other::en'

    await recordApprovedTranslation({
      seriesScope: scopeB,
      source: '別作品',
      translation: 'Other work',
    })

    for (let i = 0; i < TM_MAX_ENTRIES_PER_SCOPE; i += 1) {
      await recordApprovedTranslation({
        seriesScope: scopeA,
        source: `台詞-${i}`,
        translation: `Line-${i}`,
      })
    }

    // Touch 台詞-0 via lookup so it becomes more recently used than 台詞-1
    expect(lookupTranslationMemory(scopeA, '台詞-0')?.translation).toBe('Line-0')

    // Boost 台詞-2 useCount so lowest-useCount entries are evicted first
    await recordApprovedTranslation({
      seriesScope: scopeA,
      source: '台詞-2',
      translation: 'Line-2-updated',
    })

    // Add 5 new entries past the 2000 limit
    for (let i = TM_MAX_ENTRIES_PER_SCOPE; i < TM_MAX_ENTRIES_PER_SCOPE + 5; i += 1) {
      await recordApprovedTranslation({
        seriesScope: scopeA,
        source: `台詞-${i}`,
        translation: `Line-${i}`,
      })
    }

    expect(lookupTranslationMemory(scopeA, '台詞-0')?.translation).toBe('Line-0')
    expect(lookupTranslationMemory(scopeA, '台詞-1')).toBeNull()
    expect(lookupTranslationMemory(scopeA, '台詞-2')?.translation).toBe('Line-2-updated')
    expect(lookupTranslationMemory(scopeA, `台詞-${TM_MAX_ENTRIES_PER_SCOPE + 4}`)?.translation).toBe(
      `Line-${TM_MAX_ENTRIES_PER_SCOPE + 4}`,
    )
    expect(lookupTranslationMemory(scopeB, '別作品')?.translation).toBe('Other work')
  })

  it('batches localStorage writes under TM_LOCAL_STORAGE_KEY without re-parsing on every record', async () => {
    const parseSpy = vi.spyOn(JSON, 'parse')
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    try {
      const scope = 'series-batched::en'
      for (let i = 0; i < 50; i += 1) {
        await recordApprovedTranslation({
          seriesScope: scope,
          source: `バッチ台詞-${i}`,
          translation: `Batch line ${i}`,
        })
      }

      // Flush scheduled macrotask write and inspect TM_LOCAL_STORAGE_KEY directly.
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(parseSpy).not.toHaveBeenCalled()
      expect(stringifySpy).toHaveBeenCalledTimes(1)

      const raw = window.localStorage.getItem(TM_LOCAL_STORAGE_KEY)
      expect(raw).not.toBeNull()
      const parsed = JSON.parse(raw!) as Record<string, TranslationMemoryEntry[]>
      expect(parsed[scope]).toHaveLength(50)
    } finally {
      parseSpy.mockRestore()
      stringifySpy.mockRestore()
    }
  })

  it('refreshes LRU recency on lookupTranslationMemory so older-updatedAt looked-up entries survive 2000-entry eviction', async () => {
    let now = 1_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10
      return now
    })
    try {
      const scope = 'series-lru-recency::en'
      for (let i = 0; i < TM_MAX_ENTRIES_PER_SCOPE; i += 1) {
        await recordApprovedTranslation({
          seriesScope: scope,
          source: `セリフ-${i}`,
          translation: `Line-${i}`,
        })
      }

      // セリフ-0 has a strictly older updatedAt than セリフ-1, but lookup refreshes its Map position.
      const hit = lookupTranslationMemory(scope, 'セリフ-0')
      expect(hit?.translation).toBe('Line-0')

      // Adding one new entry forces eviction of a single entry at the 2000-entry cap.
      await recordApprovedTranslation({
        seriesScope: scope,
        source: `セリフ-${TM_MAX_ENTRIES_PER_SCOPE}`,
        translation: `Line-${TM_MAX_ENTRIES_PER_SCOPE}`,
      })

      expect(lookupTranslationMemory(scope, 'セリフ-0')?.translation).toBe('Line-0')
      expect(lookupTranslationMemory(scope, 'セリフ-1')).toBeNull()
      expect(lookupTranslationMemory(scope, `セリフ-${TM_MAX_ENTRIES_PER_SCOPE}`)?.translation).toBe(
        `Line-${TM_MAX_ENTRIES_PER_SCOPE}`,
      )
    } finally {
      nowSpy.mockRestore()
    }
  })
})
