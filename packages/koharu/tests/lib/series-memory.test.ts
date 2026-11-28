import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CHAPTER_DIGESTS_STORAGE_KEY,
  SERIES_MEMORY_PACKS_STORAGE_KEY,
  deleteSeriesMemoryPack,
  findSeriesMemoryPackForProject,
  getChapterDigest,
  getPreviousChapterDigest,
  getSeriesMemoryPack,
  listSeriesMemoryPacks,
  pullSeriesPackToProject,
  saveChapterDigest,
  saveSeriesMemoryPack,
  syncProjectToSeriesPack,
} from '@/lib/series-memory'
import { commands } from '@koharu/bridge/protocol'

describe('series-memory', () => {
  beforeEach(() => {
    window.localStorage.removeItem(SERIES_MEMORY_PACKS_STORAGE_KEY)
    window.localStorage.removeItem(CHAPTER_DIGESTS_STORAGE_KEY)
    vi.restoreAllMocks()
  })

  it('saves, lists, finds by project, and deletes series memory packs', () => {
    const doc = JSON.stringify({
      format: 'koharu-glossary',
      version: 1,
      entries: [{ source: '春香', translation: 'Haruka' }],
    })
    const saved = saveSeriesMemoryPack({
      name: 'My Manga Series',
      glossaryDocument: doc,
      linkedProjects: ['Vol 1'],
    })

    expect(saved.entryCount).toBe(1)
    expect(saved.linkedProjects).toEqual(['Vol 1'])
    expect(listSeriesMemoryPacks()).toHaveLength(1)
    expect(getSeriesMemoryPack(saved.id)?.name).toBe('My Manga Series')
    expect(findSeriesMemoryPackForProject('Vol 1')?.id).toBe(saved.id)

    expect(deleteSeriesMemoryPack(saved.id)).toBe(true)
    expect(listSeriesMemoryPacks()).toHaveLength(0)
  })

  it('syncs active project glossary to a pack and pulls it back via commands', async () => {
    const doc = JSON.stringify({ format: 'koharu-glossary', version: 1, entries: [{ source: 'A', translation: 'B' }] })
    vi.spyOn(commands, 'exportGlossary').mockResolvedValueOnce(doc)
    vi.spyOn(commands, 'previewGlossaryImport').mockResolvedValueOnce({
      totalEntries: 1,
      matchedEntries: 0,
      newEntries: 1,
      conflicts: 0,
      languageMismatch: false,
      sourceLanguage: 'ja',
      targetLanguage: 'en',
      projectSourceLanguage: 'ja',
      projectTargetLanguage: 'en',
    })
    vi.spyOn(commands, 'applyGlossaryImport').mockResolvedValueOnce({
      revision: 5,
      enabled: true,
      stale: false,
      sourceLanguage: 'ja',
      targetLanguage: 'en',
      savedSourceFingerprint: null,
      currentSourceFingerprint: null,
      entries: [],
    })

    const pack = await syncProjectToSeriesPack('Shared Pack', 'Vol 2')
    expect(pack.entryCount).toBe(1)

    const merged = await pullSeriesPackToProject(pack.id, 4)
    expect(merged.revision).toBe(5)
    expect(commands.applyGlossaryImport).toHaveBeenCalledWith(4, doc, 'keep_existing', false)
  })

  it('stores chapter digests and resolves the preceding chapter digest', () => {
    saveChapterDigest('Project A', {
      chapterName: 'Chapter 1',
      summaryLines: ['Ren: "Hi" -> "Hi"'],
      activeSpeakers: ['Ren'],
      updatedAt: '2026-11-22T00:00:00.000Z',
    })

    expect(getChapterDigest('Project A', 'Chapter 1')?.activeSpeakers).toEqual(['Ren'])
    expect(
      getPreviousChapterDigest('Project A', ['Chapter 1', 'Chapter 2', 'Chapter 3'], 'Chapter 3')
        ?.chapterName,
    ).toBe('Chapter 1')
    expect(
      getPreviousChapterDigest('Project A', ['Chapter 1', 'Chapter 2'], 'Chapter 1'),
    ).toBeNull()
  })

  it('merges cross-volume glossary entries without clobbering, avoids slug collisions, and enforces language mismatch checks', async () => {
    saveSeriesMemoryPack({
      name: 'Re:Zero',
      glossaryDocument: JSON.stringify({
        format: 'koharu-glossary',
        version: 1,
        entries: [{ source: 'スバル', translation: 'Subaru' }],
      }),
      linkedProjects: ['Vol 1'],
    })
    saveSeriesMemoryPack({
      name: 'Re Zero',
      glossaryDocument: JSON.stringify({
        format: 'koharu-glossary',
        version: 1,
        entries: [{ source: 'レム', translation: 'Rem' }],
      }),
      linkedProjects: ['Vol 2'],
    })
    const packs = listSeriesMemoryPacks()
    expect(packs).toHaveLength(2)

    vi.spyOn(commands, 'exportGlossary').mockResolvedValueOnce(
      JSON.stringify({
        format: 'koharu-glossary',
        version: 1,
        entries: [
          { source: 'スバル', translation: null },
          { source: 'エミリア', translation: 'Emilia' },
        ],
      }),
    )
    const rezero = packs.find((p) => p.name === 'Re:Zero')!
    const updated = await syncProjectToSeriesPack(rezero.id, 'Vol 3')
    expect(updated.entryCount).toBe(2)
    expect(updated.linkedProjects).toEqual(['Vol 1', 'Vol 3'])
    const mergedEntries = JSON.parse(updated.glossaryDocument).entries
    expect(mergedEntries.find((e: any) => e.source === 'スバル')?.translation).toBe('Subaru')
    expect(mergedEntries.find((e: any) => e.source === 'エミリア')?.translation).toBe('Emilia')

    vi.spyOn(commands, 'previewGlossaryImport').mockResolvedValueOnce({
      added: 1,
      conflicting: 0,
      identical: 0,
      languageMismatches: [{ field: 'source', current: 'ko', imported: 'ja' }],
    })
    await expect(pullSeriesPackToProject(rezero.id, 3)).rejects.toThrow(/language mismatch/i)
  })
})
