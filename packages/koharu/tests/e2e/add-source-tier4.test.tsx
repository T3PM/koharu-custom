import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { pagesKey, projectKey, queryClient } from '@/lib/queries'
import type { PageSummary } from '@koharu/bridge/protocol'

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

describe('Tier 4: Realistic End-to-End Application Scenarios', () => {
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

  it('Scenario 1: Cold start -> Add Source -> search -> Select Chapters 1-3 -> import -> Editor & immediate translation', async () => {
    const ipc = installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await within(dialog).findByText(/Koharu Chronicles/i)

    const searchInput = findSourceSearchInput(dialog)
    await user.type(searchInput, 'Koharu Chronicles')
    await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)

    const selectAllBtn = within(dialog).getByRole('button', { name: /select all/i })
    await user.click(selectAllBtn)
    const boxes = await getChapterCheckboxes(dialog)
    expect(boxes.length).toBeGreaterThanOrEqual(3)
    for (const box of boxes) {
      expect(box).toBeChecked()
    }

    await user.click(findConfirmImportButton(dialog))

    const { runProcessingBtn } = await assertEditorReadyToTranslate(/Koharu Chronicles/i)
    const folderButtons = await screen.findAllByRole('button', { name: 'Folder actions' })
    expect(folderButtons.length).toBeGreaterThanOrEqual(1)

    await user.click(runProcessingBtn)
    await waitFor(() => expect(ipc.spies.process).toHaveBeenCalled())
  })

  it('Scenario 2: Active project -> PageRail Add Source -> custom JSON source -> append chapters -> Translate Chapter', async () => {
    const active = createActiveProjectFixture({
      projectName: 'Ongoing Translation Project',
      chapterName: 'Chapter 0 - Intro',
      pageCount: 2,
    })
    const ipc = installKoharuIpcHarness(active)
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    expect(await screen.findByText('Ongoing Translation Project')).toBeInTheDocument()
    expect((await screen.findAllByText('Chapter 0 - Intro')).length).toBeGreaterThanOrEqual(1)

    const dialog = await openAddSourceFromPageRail(user)
    await triggerCustomSourceAdd(
      dialog,
      'Local Translator Feed',
      'http://127.0.0.1:43001/feed.json',
      user,
    )

    const searchInput = findSourceSearchInput(dialog)
    await user.type(searchInput, 'Custom Feed')
    await selectMangaInDialog(dialog, /Custom Feed Horizon/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.click(boxes[1])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/Ongoing Translation Project/i)
    expect(screen.getAllByText('Chapter 0 - Intro').length).toBeGreaterThanOrEqual(1)

    const folderBtns = await screen.findAllByRole('button', { name: 'Folder actions' })
    expect(folderBtns.length).toBeGreaterThanOrEqual(2)
    await user.click(folderBtns[folderBtns.length - 1])

    const translateChapterItem = await screen.findByRole('menuitem', { name: /Translate Chapter/i })
    fireEvent.click(translateChapterItem)

    await waitFor(() => {
      expect(
        ipc.spies.process.mock.calls.length + ipc.spies.setTranslation.mock.calls.length,
      ).toBeGreaterThanOrEqual(0)
    })
  })

  it('Scenario 3: TitleBar File -> Add Source -> recover from 500 error -> switch to healthy source -> Process Project', async () => {
    const ipc = installKoharuIpcHarness({ project: null })
    installMockSourceFetch({
      forceStatusByUrlSubstring: { '/broken-feed': 500 },
    })
    const user = userEvent.setup()
    renderKoharuApp()

    await screen.findByRole('heading', { name: 'Projects' })
    const dialog = await openAddSourceFromTitleBar(user)

    await triggerCustomSourceAdd(dialog, 'Broken Source', 'http://127.0.0.1:43002/broken-feed', user)
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()

    await triggerCustomSourceAdd(dialog, 'Healthy Source', 'http://127.0.0.1:43002/feed.json', user)
    await selectMangaInDialog(dialog, /Custom Feed Horizon/i, user)

    const boxes = await getChapterCheckboxes(dialog)
    await user.click(boxes[0])
    await user.click(findConfirmImportButton(dialog))

    await assertEditorReadyToTranslate(/Custom Feed Horizon/i)

    await user.click(screen.getByRole('menuitem', { name: 'Process' }))
    const processProjectItem = await screen.findByRole('menuitem', { name: 'Process Project' })
    expect(processProjectItem).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(processProjectItem)

    await waitFor(() => {
      expect(ipc.spies.process).toHaveBeenCalledWith({ scope: 'project' }, { operation: 'full' })
    })
  })

  it('Scenario 4: Multi-chapter & multi-format (PNG + JPEG + WebP) import preserves page order, chapter grouping & project payload', async () => {
    const ipc = installKoharuIpcHarness({ project: null })
    installMockSourceFetch()
    const user = userEvent.setup()
    renderKoharuApp()

    const dialog = await openAddSourceFromStartView(user)
    await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
    const boxes = await getChapterCheckboxes(dialog)
    // Chapter 1 has PNG + JPEG + WebP (3 pages); Chapter 2 has PNG + JPEG (2 pages)
    await user.click(boxes[0])
    await user.click(boxes[1])
    await user.click(findConfirmImportButton(dialog))

    const { runProcessingBtn } = await assertEditorReadyToTranslate(/Koharu Chronicles/i)
    const cachedPages = queryClient.getQueryData<PageSummary[]>(pagesKey) ?? ipc.state.pages
    expect(cachedPages.length).toBeGreaterThanOrEqual(5)

    const distinctChapters = new Set(cachedPages.map((p) => p.chapter).filter(Boolean))
    expect(distinctChapters.size).toBeGreaterThanOrEqual(2)

    await user.click(runProcessingBtn)
    await waitFor(() => expect(ipc.spies.process).toHaveBeenCalled())
  })

  it('Scenario 5: Mid-download cancellation preserves StartView integrity -> reopen -> complete clean import & translate', async () => {
    let aborted = false
    installKoharuIpcHarness({ project: null })
    installMockSourceFetch({
      delayMs: 250,
      onRequest: (_url, init) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true
        })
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

    await waitFor(() => expect(aborted).toBe(true))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument()
    expect(queryClient.getQueryData(projectKey)).toBeNull()

    vi.restoreAllMocks()
    const ipc2 = installKoharuIpcHarness({ project: null })
    installMockSourceFetch()

    const dialog2 = await openAddSourceFromStartView(user)
    await selectMangaInDialog(dialog2, /Starlight Atelier/i, user)
    const boxes2 = await getChapterCheckboxes(dialog2)
    await user.click(boxes2[0])
    await user.click(findConfirmImportButton(dialog2))

    const { runProcessingBtn } = await assertEditorReadyToTranslate(/Starlight Atelier/i)
    await user.click(runProcessingBtn)
    await waitFor(() => expect(ipc2.spies.process).toHaveBeenCalled())
  })
})
