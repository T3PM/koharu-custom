import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { call } from '@/lib/backend'
import { pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import {
  downloadChapters,
  importChaptersIntoKoharu,
  localProjectBackend,
  type DownloadedChapter,
  type ImportProgress,
  type SourceManga,
} from '@/lib/sources'
import {
  createFixtureConnector,
  createFixturePngBytes,
} from '@/lib/sources/connectors/fixture'
import { useKoharuStore } from '@/lib/store'
import { commands, type Page, type PageSummary, type ProjectInfo } from '@koharu/bridge/protocol'

describe('sources direct Koharu importer', () => {
  beforeEach(() => {
    localProjectBackend.reset()
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  })

  afterEach(() => {
    localProjectBackend.reset()
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  })

  it('rejects invalid inputs without mutating queryClient or store', async () => {
    const manga: SourceManga = {
      id: 'm1',
      sourceId: 'fixture',
      title: 'Test Manga',
      languages: ['ja'],
    }

    await expect(
      importChaptersIntoKoharu({
        manga,
        chapters: [],
        mode: 'new-project',
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_SELECTION' })

    const corrupted: DownloadedChapter = {
      chapter: {
        id: 'c1',
        mangaId: 'm1',
        sourceId: 'fixture',
        chapterNumber: '1',
        language: 'ja',
      },
      pages: [
        {
          index: 0,
          filename: '001.png',
          mimeType: 'image/png',
          bytes: new TextEncoder().encode('corrupted-not-image'),
        },
      ],
    }

    await expect(
      importChaptersIntoKoharu({
        manga,
        chapters: [corrupted],
        mode: 'new-project',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IMAGE' })

    expect(queryClient.getQueryData(projectKey)).toBeUndefined()
    expect(localProjectBackend.isActive()).toBe(false)
    expect(useKoharuStore.getState().selectedPages).toEqual([])
  })

  it('hydrates a complete, editable Koharu project in browser/non-Tauri mode without Tauri IPC errors', async () => {
    const fixture = createFixtureConnector()
    const [manga] = await fixture.listPopular()
    const chapters = await fixture.listChapters(manga!.id)
    const downloaded = await downloadChapters({ connector: fixture, chapters })

    const progressEvents: ImportProgress[] = []
    const result = await importChaptersIntoKoharu({
      manga: manga!,
      chapters: downloaded,
      mode: 'new-project',
      onProgress: (p) => progressEvents.push(p),
    })

    expect(result).toMatchObject({
      projectName: 'Koharu Chronicles',
      revision: 1,
      importedPageCount: 4,
      chapterCount: 2,
      runtime: 'browser',
    })
    expect(result.activePageId).toBeTruthy()
    expect(localProjectBackend.isActive()).toBe(true)

    const project = queryClient.getQueryData<ProjectInfo>(projectKey)
    const pages = queryClient.getQueryData<PageSummary[]>(pagesKey)
    const activePage = queryClient.getQueryData<Page>(pageKey)

    expect(project).toMatchObject({
      name: 'Koharu Chronicles',
      revision: 1,
      active_page: result.activePageId,
    })
    expect(pages).toHaveLength(4)
    expect(pages![0]).toMatchObject({
      id: result.activePageId,
      size: { width: 4, height: 6 },
      layer_count: 1,
      chapter: 'Ch. 1 — First Light',
    })
    expect(pages![2]!.chapter).toBe('Ch. 2 — Paper Lanterns')
    expect(activePage?.layers[0]?.type).toBe('artwork')
    expect(queryClient.getQueryData(['thumbnail', pages![0]!.source_asset])).toBeInstanceOf(
      Uint8Array,
    )
    expect(useKoharuStore.getState()).toMatchObject({
      initialized: true,
      selectedPages: [result.activePageId],
      canvasPage: result.activePageId,
      canvasSize: [4, 6],
    })
    expect(progressEvents.at(-1)?.phase).toBe('complete')

    // Verify full Editor/Backend command parity through call(commands.*)
    const fetchedPages = await call(commands.getPages)
    expect(fetchedPages).toHaveLength(4)

    const secondPageId = fetchedPages[1]!.id
    const selection = await call(commands.selectPage, secondPageId)
    expect(selection.page.id).toBe(secondPageId)
    expect(queryClient.getQueryData<Page>(pageKey)?.id).toBe(secondPageId)

    const thumb = await call(commands.getThumbnail, secondPageId)
    expect(thumb.length).toBeGreaterThan(10)

    const commit = await call(commands.addTextBox, {
      x: 1,
      y: 1,
      width: 2,
      height: 2,
      angle_degrees: 0,
    })
    await call(commands.setSourceText, commit.layer, 'おはよう')
    await call(commands.setTranslation, commit.layer, 'Good morning')

    const updatedPage = await call(commands.getPage)
    const textLayer = updatedPage?.layers.find((l) => l.id === commit.layer)
    expect(textLayer?.type).toBe('text')
    if (textLayer?.type === 'text') {
      expect(textLayer.content.source?.text).toBe('おはよう')
      expect(textLayer.content.translation?.text).toBe('Good morning')
    }

    await call(commands.undo)
    const undonePage = await call(commands.getPage)
    const undoneText = undonePage?.layers.find((l) => l.id === commit.layer)
    if (undoneText?.type === 'text') {
      expect(undoneText.content.translation).toBeNull()
    }
    await call(commands.redo)
    const redonePage = await call(commands.getPage)
    const redoneText = redonePage?.layers.find((l) => l.id === commit.layer)
    if (redoneText?.type === 'text') {
      expect(redoneText.content.translation?.text).toBe('Good morning')
    }

    await call(commands.closeProject)
    expect(localProjectBackend.isActive()).toBe(false)
    expect(queryClient.getQueryData(projectKey)).toBeNull()
  })

  it('appends chapters in active-project mode and rejects when no active project is open', async () => {
    const fixture = createFixtureConnector()
    const [firstManga, secondManga] = await fixture.listPopular()
    const [ch1] = await fixture.listChapters(firstManga!.id)
    const [ch2] = await fixture.listChapters(secondManga!.id)
    const d1 = await downloadChapters({ connector: fixture, chapters: [ch1!] })
    const d2 = await downloadChapters({ connector: fixture, chapters: [ch2!] })

    await expect(
      importChaptersIntoKoharu({
        manga: secondManga!,
        chapters: d2,
        mode: 'active-project',
      }),
    ).rejects.toMatchObject({ code: 'IMPORT_FAILED' })

    await importChaptersIntoKoharu({
      manga: firstManga!,
      chapters: d1,
      mode: 'new-project',
    })

    const appendResult = await importChaptersIntoKoharu({
      manga: secondManga!,
      chapters: d2,
      mode: 'active-project',
    })

    expect(appendResult.importedPageCount).toBe(1)
    expect(queryClient.getQueryData<PageSummary[]>(pagesKey)).toHaveLength(3)
  })

  it('supports native stageFolder + Tauri IPC commands without breaking command spies', async () => {
    ;(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: vi.fn(),
    }

    const stagedProject: ProjectInfo = {
      name: 'Staged Manga',
      revision: 1,
      active_page: null,
      can_undo: false,
      can_redo: false,
    }
    const stagedPages: PageSummary[] = [
      {
        id: 'disk-p1',
        label: '001.png',
        size: { width: 800, height: 1200 },
        source_asset: 'asset-1',
        layer_count: 1,
        chapter: null,
      },
    ]
    const activePageObj: Page = {
      id: 'disk-p1',
      label: '001.png',
      size: { width: 800, height: 1200 },
      layers: [],
      regions: [],
    }

    const importFolderSpy = vi.spyOn(commands, 'importFolderAsProject').mockResolvedValue(null)
    const getPagesSpy = vi.spyOn(commands, 'getPages').mockResolvedValue(stagedPages)
    const setChapterSpy = vi.spyOn(commands, 'setPageChapter').mockResolvedValue(null)
    const getProjectSpy = vi.spyOn(commands, 'getProject').mockResolvedValue(stagedProject)
    const selectPageSpy = vi.spyOn(commands, 'selectPage').mockResolvedValue({
      project: { ...stagedProject, active_page: 'disk-p1' },
      page: activePageObj,
    })

    const downloaded: DownloadedChapter[] = [
      {
        chapter: {
          id: 'ch-1',
          mangaId: 'm1',
          sourceId: 'fixture',
          chapterNumber: '1',
          title: 'Arrival',
          language: 'ja',
        },
        pages: [
          {
            index: 0,
            filename: '001.png',
            mimeType: 'image/png',
            bytes: createFixturePngBytes(8, 8),
          },
        ],
      },
    ]

    const result = await importChaptersIntoKoharu({
      manga: {
        id: 'm1',
        sourceId: 'fixture',
        title: 'Staged Manga',
        languages: ['ja'],
      },
      chapters: downloaded,
      mode: 'new-project',
      stageFolder: async () => 'C:\\Temp\\staged-manga',
    })

    expect(result).toMatchObject({
      projectName: 'Staged Manga',
      importedPageCount: 1,
      chapterCount: 1,
      activePageId: 'disk-p1',
      runtime: 'tauri',
    })
    expect(importFolderSpy).toHaveBeenCalledWith('C:\\Temp\\staged-manga')
    expect(getPagesSpy).toHaveBeenCalled()
    expect(setChapterSpy).toHaveBeenCalledWith('disk-p1', 'Ch. 1 — Arrival')
    expect(getProjectSpy).toHaveBeenCalled()
    expect(selectPageSpy).toHaveBeenCalledWith('disk-p1')
    expect(localProjectBackend.isActive()).toBe(false)
  })

  it('preserves existing commands.* Vitest spies when localProjectBackend is inactive', async () => {
    const spy = vi.spyOn(commands, 'listProjects').mockResolvedValue([
      { name: 'Existing Native Project', path: '/workspace/Native.khrproj' },
    ])

    const projects = await call(commands.listProjects)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(projects).toEqual([
      { name: 'Existing Native Project', path: '/workspace/Native.khrproj' },
    ])
  })
})
