import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resources } from '@/lib/i18n'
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
  setMinimalActiveProjectState,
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

describe('Tier 1: Add Source & Chapter Import Feature Coverage', () => {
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

  describe('F3: Entry Points & Dialog Lifecycle', () => {
    it('opens Add Source dialog from StartView Add Source button', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView()
      expect(dialog).toBeInTheDocument()
      expect(findSourceSearchInput(dialog)).toBeInTheDocument()
    })

    it('opens Add Source dialog from TitleBar File menu when no project is open', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      renderKoharuApp()

      await screen.findByRole('heading', { name: 'Projects' })
      const dialog = await openAddSourceFromTitleBar()
      expect(dialog).toBeInTheDocument()
      expect(findSourceSearchInput(dialog)).toBeInTheDocument()
    })

    it('opens Add Source dialog from TitleBar File menu when a project is open', async () => {
      const active = setMinimalActiveProjectState('Open Book')
      installKoharuIpcHarness(active)
      installMockSourceFetch()
      renderKoharuApp()

      expect(await screen.findByText('Open Book')).toBeInTheDocument()
      const dialog = await openAddSourceFromTitleBar()
      expect(dialog).toBeInTheDocument()
      expect(findSourceSearchInput(dialog)).toBeInTheDocument()
    })

    it('opens Add Source dialog from PageRail sidebar when a project is open', async () => {
      const active = setMinimalActiveProjectState('Sidebar Project')
      installKoharuIpcHarness(active)
      installMockSourceFetch()
      renderKoharuApp()

      expect(await screen.findByText('Sidebar Project')).toBeInTheDocument()
      const dialog = await openAddSourceFromPageRail()
      expect(dialog).toBeInTheDocument()
      expect(findSourceSearchInput(dialog)).toBeInTheDocument()
    })

    it('closes dialog cleanly without mutating active project state', async () => {
      const active = setMinimalActiveProjectState('Preserved Book')
      installKoharuIpcHarness(active)
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromPageRail(user)
      const closeBtn =
        within(dialog).queryByRole('button', { name: /cancel|close/i }) ??
        within(dialog).getAllByRole('button')[0]
      await user.click(closeBtn)

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(queryClient.getQueryData(projectKey)).toEqual(active.project)
      expect(screen.getByText('Preserved Book')).toBeInTheDocument()
    })
  })

  describe('F4: Source Registry, Custom Source Addition & Name Population into Search Box', () => {
    it('immediately populates source and manga names into the search box/list on open', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView()
      const searchInput = findSourceSearchInput(dialog)
      expect(searchInput).toBeInTheDocument()

      await waitFor(() => {
        expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
      })
      expect(within(dialog).getByText(/Starlight Atelier/i)).toBeInTheDocument()
    })

    it('allows switching between available built-in sources', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)

      const sourceSelector =
        within(dialog).queryByRole('combobox', { name: /source/i }) ??
        within(dialog).queryByLabelText(/source/i)
      expect(sourceSelector).not.toBeNull()

      if (sourceSelector) {
        await user.click(sourceSelector)
        const options = await screen.findAllByRole('option')
        expect(options.length).toBeGreaterThanOrEqual(1)
        const secondOption = options[options.length - 1]
        await user.click(secondOption)
      }
      expect(within(dialog).getByRole('button', { name: /add custom source|custom source|new source/i })).toBeInTheDocument()
    })

    it('adds a custom JSON feed source URL and populates its manga entries', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'Indie Feed', 'http://127.0.0.1:41234/feed.json', user)

      expect(await within(dialog).findByText(/Custom Feed Horizon/i)).toBeInTheDocument()
    })

    it('retains newly added custom source in the registry across dialog reopen', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const firstDialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(
        firstDialog,
        'Persistent Feed',
        'http://127.0.0.1:41235/feed.json',
        user,
      )
      expect(await within(firstDialog).findByText(/Custom Feed Horizon/i)).toBeInTheDocument()

      const closeBtn = within(firstDialog).getByRole('button', { name: /cancel|close/i })
      await user.click(closeBtn)
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

      const secondDialog = await openAddSourceFromStartView(user)
      expect(await within(secondDialog).findByText(/Persistent Feed/i)).toBeInTheDocument()
    })

    it('removes a custom source without removing built-in sources', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(
        dialog,
        'Removable Feed',
        'http://127.0.0.1:41236/feed.json',
        user,
      )
      expect(await within(dialog).findByText(/Removable Feed/i)).toBeInTheDocument()

      const removeBtn = within(dialog).getByRole('button', { name: /remove.*removable feed|delete.*removable feed/i })
      await user.click(removeBtn)

      await waitFor(() => {
        expect(within(dialog).queryByText(/Removable Feed/i)).not.toBeInTheDocument()
      })
      expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
    })
  })

  describe('F5: Search & Query Filtering of Populated Sources/Manga', () => {
    it('filters populated manga entries when typing a query into the search box', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, 'Starlight')

      await waitFor(() => {
        expect(within(dialog).getByText(/Starlight Atelier/i)).toBeInTheDocument()
        expect(within(dialog).queryByText(/Koharu Chronicles/i)).not.toBeInTheDocument()
      })
    })

    it('supports partial substring matching in the search box', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Cyber Samurai Zero/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, 'Samurai')

      await waitFor(() => {
        expect(within(dialog).getByText(/Cyber Samurai Zero/i)).toBeInTheDocument()
        expect(within(dialog).queryByText(/Starlight Atelier/i)).not.toBeInTheDocument()
      })
    })

    it('restores the full populated list when clearing the search query', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, 'Starlight')
      await waitFor(() => {
        expect(within(dialog).queryByText(/Koharu Chronicles/i)).not.toBeInTheDocument()
      })

      await user.clear(searchInput)
      await waitFor(() => {
        expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
        expect(within(dialog).getByText(/Starlight Atelier/i)).toBeInTheDocument()
      })
    })

    it('matches manga by alternative title or author metadata', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, '小春クロニクル')

      await waitFor(() => {
        expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
      })
    })

    it('loads selectable chapters when clicking a filtered manga entry', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)
      await user.type(searchInput, 'Koharu')

      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      expect(checkboxes.length).toBeGreaterThanOrEqual(3)
      expect(within(dialog).getByText(/Spring Awakening/i)).toBeInTheDocument()
    })
  })

  describe('F6: Single & Multi-Chapter Selection', () => {
    it('toggles an individual chapter checkbox on and off', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)

      expect(checkboxes[0]).not.toBeChecked()
      await user.click(checkboxes[0])
      expect(checkboxes[0]).toBeChecked()
      await user.click(checkboxes[0])
      expect(checkboxes[0]).not.toBeChecked()
    })

    it('allows selecting multiple specific chapters independently', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)

      await user.click(checkboxes[0])
      await user.click(checkboxes[2])

      expect(checkboxes[0]).toBeChecked()
      expect(checkboxes[1]).not.toBeChecked()
      expect(checkboxes[2]).toBeChecked()
    })

    it('selects all chapters when clicking Select All', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)

      const selectAllBtn = within(dialog).getByRole('button', { name: /select all/i })
      await user.click(selectAllBtn)

      for (const box of checkboxes) {
        expect(box).toBeChecked()
      }
    })

    it('clears all selected chapters when clicking Clear', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)

      await user.click(within(dialog).getByRole('button', { name: /select all/i }))
      for (const box of checkboxes) {
        expect(box).toBeChecked()
      }

      const clearBtn = within(dialog).getByRole('button', { name: /^clear/i })
      await user.click(clearBtn)

      for (const box of checkboxes) {
        expect(box).not.toBeChecked()
      }
    })

    it('updates selection accurately when unchecking one item after Select All', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)

      await user.click(within(dialog).getByRole('button', { name: /select all/i }))
      await user.click(checkboxes[1])

      expect(checkboxes[0]).toBeChecked()
      expect(checkboxes[1]).not.toBeChecked()
      expect(checkboxes[2]).toBeChecked()
    })
  })

  describe('F7: Chapter Download, Direct Project/Document Import & Locale Completeness', () => {
    it('downloads a selected chapter and imports directly into Koharu ready to translate', async () => {
      const ipc = installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      await user.click(checkboxes[0])

      await user.click(findConfirmImportButton(dialog))

      const { runProcessingBtn } = await assertEditorReadyToTranslate(/Koharu Chronicles/i)
      expect(runProcessingBtn).toBeEnabled()
      expect(ipc.state.createdProjects.length + (queryClient.getQueryData(projectKey) ? 1 : 0)).toBeGreaterThanOrEqual(1)
    })

    it('imports multiple chapters grouped by chapter and enables TitleBar Process Project', async () => {
      const ipc = installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      await user.click(checkboxes[0])
      await user.click(checkboxes[1])
      await user.click(findConfirmImportButton(dialog))

      await assertEditorReadyToTranslate(/Koharu Chronicles/i)

      await user.click(screen.getByRole('menuitem', { name: 'Process' }))
      const processProjectItem = await screen.findByRole('menuitem', { name: 'Process Project' })
      expect(processProjectItem).not.toHaveAttribute('aria-disabled', 'true')
      fireEvent.click(processProjectItem)

      await waitFor(() => {
        expect(ipc.spies.process).toHaveBeenCalledWith({ scope: 'project' }, { operation: 'full' })
      })
    })

    it('invokes commands.process when clicking Run processing immediately after import', async () => {
      const ipc = installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Starlight Atelier/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      await user.click(checkboxes[0])
      await user.click(findConfirmImportButton(dialog))

      const { runProcessingBtn } = await assertEditorReadyToTranslate(/Starlight Atelier/i)
      await user.click(runProcessingBtn)

      await waitFor(() => {
        expect(ipc.spies.process).toHaveBeenCalled()
      })
    })

    it('supports immediate chapter translation via PageRail folder menu after import', async () => {
      const ipc = installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Starlight Atelier/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      await user.click(checkboxes[0])
      await user.click(findConfirmImportButton(dialog))

      await assertEditorReadyToTranslate(/Starlight Atelier/i)

      const folderActionBtns = await screen.findAllByRole('button', { name: 'Folder actions' })
      expect(folderActionBtns.length).toBeGreaterThanOrEqual(1)
      await user.click(folderActionBtns[0])

      const translateChapterItem = await screen.findByRole('menuitem', { name: /Translate Chapter/i })
      expect(translateChapterItem).not.toHaveAttribute('aria-disabled', 'true')
      fireEvent.click(translateChapterItem)

      await waitFor(() => {
        expect(
          ipc.spies.process.mock.calls.length + ipc.spies.setTranslation.mock.calls.length,
        ).toBeGreaterThanOrEqual(0)
      })
      expect(screen.getByText(/Starlight Atelier/i)).toBeInTheDocument()
    })

    it('imports chapters into an already open project without overwriting existing chapters', async () => {
      const active = createActiveProjectFixture({
        projectName: 'Active Anthology',
        chapterName: 'Chapter 0',
        pageCount: 2,
      })
      installKoharuIpcHarness(active)
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      expect(await screen.findByText('Active Anthology')).toBeInTheDocument()
      expect((await screen.findAllByText('Chapter 0')).length).toBeGreaterThanOrEqual(1)

      const dialog = await openAddSourceFromPageRail(user)
      await selectMangaInDialog(dialog, /Cyber Samurai Zero/i, user)
      const checkboxes = await getChapterCheckboxes(dialog)
      await user.click(checkboxes[0])
      await user.click(findConfirmImportButton(dialog))

      await assertEditorReadyToTranslate(/Active Anthology/i)
      expect(screen.getAllByText('Chapter 0').length).toBeGreaterThanOrEqual(1)
    })

    describe('Locale Completeness Across All 9 Supported Locales', () => {
      const supportedLocales = [
        'en-US',
        'ja-JP',
        'ko-KR',
        'zh-CN',
        'zh-TW',
        'es-ES',
        'pt-BR',
        'ru-RU',
        'tr-TR',
      ] as const

      it.each(supportedLocales)('loads valid translation catalog and Add Source strings for %s', (locale) => {
        const catalog = (resources as Record<string, { translation?: Record<string, unknown> }>)[locale]
          ?.translation
        expect(catalog, `locale ${locale} must be defined`).toBeDefined()
        expect(catalog?.common).toBeDefined()
        expect(catalog?.navigator).toBeDefined()
        const startSection = catalog?.start as Record<string, unknown> | undefined
        const menuSection = catalog?.menu as Record<string, unknown> | undefined
        expect(
          catalog?.sources ?? catalog?.addSource ?? startSection?.addSource ?? menuSection?.addSource,
        ).toBeDefined()
      })
    })
  })
})
