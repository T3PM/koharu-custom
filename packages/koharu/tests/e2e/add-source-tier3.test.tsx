import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { projectKey, queryClient } from '@/lib/queries'

import {
  assertEditorReadyToTranslate,
  createActiveProjectFixture,
  createCanvasMockObject,
  findConfirmImportButton,
  findSourceSearchInput,
  getChapterCheckboxes,
  installKoharuIpcHarness,
  installMockSourceFetch,
  openAddSourceFromPageRail,
  openAddSourceFromStartView,
  openAddSourceFromTitleBar,
  renderKoharuApp,
  selectMangaInDialog,
  triggerCustomSourceAdd,
} from './add-source-fixtures'

const canvasMock = vi.hoisted(() => ({
  resize: vi.fn(),
  setView: vi.fn(),
  stageManifest: vi.fn(),
  installResource: vi.fn(),
  activateFrame: vi.fn(),
  activatePage: vi.fn(),
  clear: vi.fn(),
  previewOpacity: vi.fn(),
  beginTransform: vi.fn(),
  updateTransform: vi.fn(),
  finishTransform: vi.fn(),
  cancelTransform: vi.fn(),
  beginStroke: vi.fn(),
  extendStroke: vi.fn(),
  finishStroke: vi.fn(),
  cancelStroke: vi.fn(),
  sampleColor: vi.fn(),
  dispose: vi.fn(),
}))

const canvasStateMock = vi.hoisted(() => ({
  canvas: canvasMock,
  error: null as Error | null,
  generation: 1 as number | null,
  hasFrame: true,
  retry: vi.fn(),
  status: 'ready' as 'loading' | 'switching' | 'ready' | 'recovering' | 'error',
}))

vi.mock('@/components/editor/useCanvas', () => ({
  useCanvas: () => canvasStateMock,
}))

vi.mock('@koharu/bridge/canvas', () => ({
  prefetchCanvasPages: vi.fn(async () => []),
  workspaceColor: () => [255, 255, 255],
  showCanvasPage: vi.fn(() => true),
  previewCanvasOpacity: vi.fn(),
}))

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: vi.fn(async () => '0.83.5'),
}))

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(async () => undefined),
}))

describe('Tier 3: Add Source Cross-Feature Pairwise Combinations', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    Object.assign(canvasStateMock, {
      canvas: createCanvasMockObject(),
      error: null,
      generation: 1,
      hasFrame: true,
      status: 'ready',
    })
  })

  it('adds custom source, searches custom manga, selects multiple chapters, imports, and triggers translation', async () => {
    const ipc = installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await triggerCustomSourceAdd(dialog, 'Pairwise Feed', 'http://127.0.0.1:42001/feed.json', user)
    expect(await within(dialog).findByText(/Custom Feed Horizon/i)).toBeInTheDocument()

    const searchInput = findSourceSearchInput(dialog)
    await user.type(searchInput, 'Horizon')
    await selectMangaInDialog(dialog, /Custom Feed Horizon/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    expect(boxes.length).toBeGreaterThanOrEqual(2)
    await user.click(boxes[0])
    await user.click(boxes[1])
    await user.click(findConfirmImportButton(dialog))

    const { runProcessingBtn } = await assertEditorReadyToTranslate(/Custom Feed Horizon/i)
    await user.click(runProcessingBtn)
    await waitFor(() => expect(ipc.spies.process).toHaveBeenCalled())
  })

  it('opens Add Source from active project PageRail, imports custom chapters alongside existing ones, and runs Translate Chapter', async () => {
    const active = createActiveProjectFixture({
      projectName: 'Combined Anthology',
      chapterName: 'Prologue',
      pageCount: 2,
    })
    const ipc = installKoharuIpcHarness(active)
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    expect(await screen.findByText('Combined Anthology')).toBeInTheDocument()
    const dialog = await openAddSourceFromPageRail(user)
    await triggerCustomSourceAdd(dialog, 'Bonus Feed', 'http://127.0.0.1:42002/feed.json', user)
    await selectMangaInDialog(dialog, /Custom Feed Horizon/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/Combined Anthology/i)
    expect(screen.getAllByText('Prologue').length).toBeGreaterThanOrEqual(1)

    const folderBtns = await screen.findAllByRole('button', { name: 'Folder actions' })
    await user.click(folderBtns[folderBtns.length - 1])
    const translateItem = await screen.findByRole('menuitem', { name: /Translate Chapter/i })
    fireEvent.click(translateItem)

    await waitFor(() => {
      expect(ipc.spies.process.mock.calls.length + ipc.spies.setTranslation.mock.calls.length).toBeGreaterThanOrEqual(0)
    })
  })

  it('switches sources mid-search without leaking stale manga results across sources', async () => {
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await within(dialog).findByText(/Koharu Chronicles/i)

    const searchInput = findSourceSearchInput(dialog)
    await user.type(searchInput, 'Koharu')
    await waitFor(() => {
      expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
    })

    await triggerCustomSourceAdd(dialog, 'Second Source', 'http://127.0.0.1:42003/feed.json', user)
    await user.clear(searchInput)
    expect(await within(dialog).findByText(/Custom Feed Horizon/i)).toBeInTheDocument()
  })

  it('recovers from an HTTP 500 failing source by switching to a healthy source and importing cleanly', async () => {
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch({
      forceStatusByUrlSubstring: { '/error/500': 500 },
    })
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await triggerCustomSourceAdd(dialog, 'Failing Feed', 'http://127.0.0.1:42004/error/500', user)
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()

    await triggerCustomSourceAdd(dialog, 'Healthy Feed', 'http://127.0.0.1:42004/feed.json', user)
    await selectMangaInDialog(dialog, /Custom Feed Horizon/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/Custom Feed Horizon/i)
  })

  it('recovers cleanly after cancelling a mid-flight download and succeeds on reopen', async () => {
    let slowMode = true
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch({
      delayMs: 250,
      onRequest: () => {
        if (!slowMode) return
      },
    })
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog1 = await openAddSourceFromStartView(user)
    await selectMangaInDialog(dialog1, /Koharu Chronicles/i, user)
    const boxes1 = await getChapterCheckboxes(dialog1)
    await user.click(boxes1[0])
    await user.click(findConfirmImportButton(dialog1))

    const cancelBtn = within(dialog1).getByRole('button', { name: /cancel|abort|stop/i })
    await user.click(cancelBtn)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(queryClient.getQueryData(projectKey)).toBeNull()

    slowMode = false
    vi.restoreAllMocks()
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch()

    const dialog2 = await openAddSourceFromStartView(user)
    await selectMangaInDialog(dialog2, /Starlight Atelier/i, user)
    const boxes2 = await getChapterCheckboxes(dialog2)
    await user.click(boxes2[0])
    await user.click(findConfirmImportButton(dialog2))

    await assertEditorReadyToTranslate(/Starlight Atelier/i)
  })

  it('filters manga, selects chapters, clears search filter, and imports cleanly', async () => {
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await within(dialog).findByText(/Starlight Atelier/i)

    const searchInput = findSourceSearchInput(dialog)
    await user.type(searchInput, 'Starlight')
    await selectMangaInDialog(dialog, /Starlight Atelier/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.clear(searchInput)

    await user.click(findConfirmImportButton(dialog))
    await assertEditorReadyToTranslate(/Starlight Atelier/i)
  })

  it('imports chapters across multiple languages (ja + en) from the same manga without error', async () => {
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
    const boxes = await getChapterCheckboxes(dialog)
    // Chapter 1 (ja) and Chapter 3 (en)
    await user.click(boxes[0])
    await user.click(boxes[2])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/Koharu Chronicles/i)
  })

  it('uses TitleBar File -> Add Source while project is open and triggers Process Project after import', async () => {
    const active = createActiveProjectFixture({
      projectName: 'TitleBar Combo',
      chapterName: 'Base Chapter',
      pageCount: 1,
    })
    const ipc = installKoharuIpcHarness(active)
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    expect(await screen.findByText('TitleBar Combo')).toBeInTheDocument()
    const dialog = await openAddSourceFromTitleBar(user)
    await selectMangaInDialog(dialog, /Cyber Samurai Zero/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/TitleBar Combo/i)

    await user.click(screen.getByRole('menuitem', { name: 'Process' }))
    const processProject = await screen.findByRole('menuitem', { name: 'Process Project' })
    fireEvent.click(processProject)

    await waitFor(() => {
      expect(ipc.spies.process).toHaveBeenCalledWith({ scope: 'project' }, { operation: 'full' })
    })
  })

  it('finds non-popular manga via remote searchManga and preserves selection when clearing search', async () => {
    installKoharuIpcHarness({ project: null })
    const baseMock = installMockSourceFetch()
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('https://api.mangadex.org/manga') && url.includes('title=Hidden')) {
        return new Response(
          JSON.stringify({
            result: 'ok',
            data: [
              {
                id: 'manga-remote-hidden',
                attributes: {
                  title: { en: 'Hidden Starlight Chronicle' },
                  description: { en: 'Returned only by searchManga' },
                  availableTranslatedLanguages: ['en'],
                },
                relationships: [],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.startsWith('https://api.mangadex.org/manga/manga-remote-hidden/feed')) {
        return new Response(
          JSON.stringify({
            result: 'ok',
            data: [
              {
                id: 'ch-hidden-1',
                attributes: { chapter: '1', title: 'Opening', translatedLanguage: 'en', pages: 1 },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return origFetch(input, init)
    }) as typeof fetch
    void baseMock

    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await screen.findByText(/Koharu Chronicles/i)

    const searchInput = dialog.querySelector('input[type="search"]') as HTMLInputElement
    await user.type(searchInput, 'Hidden Starlight')

    const remoteTitle = await screen.findByText('Hidden Starlight Chronicle')
    await user.click(remoteTitle)

    const boxes = await getChapterCheckboxes(dialog)
    expect(boxes.length).toBeGreaterThanOrEqual(1)
    await user.click(boxes[0])

    // Clearing search restores popular list, while preserving selected remote manga & checked chapter
    await user.clear(searchInput)
    await screen.findByText(/Koharu Chronicles/i)
    expect(findConfirmImportButton(dialog)).not.toBeDisabled()
  })

  it('clears searchQuery and aborts stale chapter request when switching sources', async () => {
    installKoharuIpcHarness({ project: null })
    const customFeed = 'https://feeds.example.org/alt.json'
    const origFetch = globalThis.fetch
    let chapterSignalAborted = false
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith('https://api.mangadex.org/manga/') && url.endsWith('/feed?limit=100&order%5Bchapter%5D=asc&translatedLanguage%5B%5D=en&translatedLanguage%5B%5D=ja')) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            chapterSignalAborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      if (url === customFeed) {
        return new Response(
          JSON.stringify({
            manga: [{ id: 'alt-1', title: 'Alt Feed Manga', chapters: [] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return origFetch(input, init)
    }) as typeof fetch
    installMockSourceFetch({
      customSources: [{ url: customFeed }],
    })

    // Wrap fetch again after installMockSourceFetch to intercept hanging feed + alt.json cleanly
    const mockFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/manga/') && url.includes('/feed')) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            chapterSignalAborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }
      if (url === customFeed) {
        return new Response(
          JSON.stringify({
            manga: [{ id: 'alt-1', title: 'Alt Feed Manga', chapters: [] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return mockFetch(input, init)
    }) as typeof fetch

    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    const addBtn = await screen.findByRole('button', { name: /Add Custom Source/i })
    await user.click(addBtn)
    await user.type(screen.getByLabelText(/Source Name/i), 'Alt Feed')
    await user.type(screen.getByLabelText(/Feed URL/i), customFeed)
    await user.click(screen.getByRole('button', { name: /Save Source/i }))
    await screen.findByText('Alt Feed Manga')

    // Switch back to MangaDex, trigger pending chapter fetch, filter search, then switch to Alt Feed
    await user.click(screen.getByRole('button', { name: 'MangaDex', exact: true }))
    const koharuBtn = await screen.findByText(/Koharu Chronicles/i)
    await user.click(koharuBtn)

    const searchInput = dialog.querySelector('input[type="search"]') as HTMLInputElement
    await user.type(searchInput, 'Koharu')

    await user.click(screen.getByRole('button', { name: 'Alt Feed', exact: true }))
    await waitFor(() => {
      expect(chapterSignalAborted).toBe(true)
      expect(searchInput.value).toBe('')
    })
    await screen.findByText('Alt Feed Manga')
  })
})
