import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { projectKey, queryClient } from '@/lib/queries'

import {
  createCanvasMockObject,
  DEFAULT_MOCK_MANGA_CATALOG,
  findConfirmImportButton,
  findSourceSearchInput,
  getChapterCheckboxes,
  installKoharuIpcHarness,
  installMockSourceFetch,
  openAddSourceFromPageRail,
  openAddSourceFromStartView,
  renderKoharuApp,
  selectMangaInDialog,
  triggerCustomSourceAdd,
  type MockSourceCatalogItem,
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

describe('Tier 2: Add Source & Chapter Import Boundary & Error Cases', () => {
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

  describe('F3: Dialog Lifecycle & Empty-Project Boundaries', () => {
    it('closes on Escape key without altering StartView state', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      await openAddSourceFromStartView(user)
      await user.keyboard('{Escape}')

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })

    it('clears prior error alerts when closing and reopening the dialog', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        forceStatusByUrlSubstring: { '/at-home/server/': 500 },
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog1 = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog1, /Koharu Chronicles/i, user)
      const boxes = await getChapterCheckboxes(dialog1)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog1))

      expect(await within(dialog1).findByRole('alert')).toBeInTheDocument()

      await user.click(within(dialog1).getByRole('button', { name: /cancel|close/i }))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

      const dialog2 = await openAddSourceFromStartView(user)
      expect(within(dialog2).queryByRole('alert')).not.toBeInTheDocument()
    })

    it('opens Add Source from empty PageRail when an open project has zero pages', async () => {
      installKoharuIpcHarness({
        project: {
          name: 'Empty Project',
          revision: 1,
          active_page: null,
          can_undo: false,
          can_redo: false,
        },
        pages: [],
      })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      expect(await screen.findByText('Empty Project')).toBeInTheDocument()
      const dialog = await openAddSourceFromPageRail(user)
      expect(dialog).toBeInTheDocument()
      expect(findSourceSearchInput(dialog)).toBeInTheDocument()
    })

    it('prevents duplicate concurrent import submissions while downloading', async () => {
      const ipc = installKoharuIpcHarness({ project: null })
      installMockSourceFetch({ delayMs: 80 })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Starlight Atelier/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])

      const confirmBtn = findConfirmImportButton(dialog)
      await user.click(confirmBtn)
      expect(confirmBtn).toBeDisabled()

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(ipc.state.createdProjects.length).toBeLessThanOrEqual(1)
    })

    it('aborts in-flight download cleanly when user cancels mid-download', async () => {
      let abortedCount = 0
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        delayMs: 300,
        onRequest: (_url, init) => {
          init?.signal?.addEventListener('abort', () => {
            abortedCount += 1
          })
        },
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog))

      const cancelBtn = within(dialog).getByRole('button', { name: /cancel|abort|stop/i })
      await user.click(cancelBtn)

      await waitFor(() => expect(abortedCount).toBeGreaterThanOrEqual(1))
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })
  })

  describe('F4: Custom Source URL & Registry Validation Boundaries', () => {
    it('rejects empty custom source URL with an accessible validation error', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'Empty Url Feed', '   ', user)

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })

    it('rejects javascript: scheme custom source URLs', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'XSS Feed', 'javascript:alert(1)', user)

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })

    it('rejects non-HTTP ftp:// custom source URLs', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'FTP Feed', 'ftp://mirror.example.com/feed.json', user)

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })

    it('rejects syntactically malformed custom source URLs', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'Broken Url', 'not a valid url :::', user)

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })

    it('blocks cloud metadata SSRF endpoint 169.254.169.254', async () => {
      const fetchMock = installMockSourceFetch()
      installKoharuIpcHarness({ project: null })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(
        dialog,
        'Cloud Metadata',
        'http://169.254.169.254/latest/meta-data/feed.json',
        user,
      )

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(fetchMock.requests.some((r) => r.includes('169.254.169.254'))).toBe(false)
    })

    it('rejects duplicate custom source URLs cleanly', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'Mirror A', 'http://127.0.0.1:41240/feed.json', user)
      expect(await within(dialog).findByText(/Custom Feed Horizon/i)).toBeInTheDocument()

      await triggerCustomSourceAdd(dialog, 'Mirror A Duplicate', 'http://127.0.0.1:41240/feed.json', user)
      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })
  })

  describe('F5: Search & Query Filtering Corner Cases', () => {
    it('treats whitespace-only query as unfiltered list without crashing', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, '     ')

      expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
      expect(within(dialog).getByText(/Starlight Atelier/i)).toBeInTheDocument()
    })

    it('matches queries case-insensitively', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, 'kOhArU cHrOnIcLeS')

      await waitFor(() => {
        expect(within(dialog).getByText(/Koharu Chronicles/i)).toBeInTheDocument()
        expect(within(dialog).queryByText(/Starlight Atelier/i)).not.toBeInTheDocument()
      })
    })

    it('handles regex metacharacters and special symbols safely in search query', async () => {
      const specialCatalog: MockSourceCatalogItem[] = [
        ...DEFAULT_MOCK_MANGA_CATALOG,
        {
          id: 'manga-special',
          title: '[Special] (Vol. 2) + Stars.*',
          languages: ['en'],
          chapters: [
            {
              id: 'ch-spec-1',
              chapterNumber: '1',
              title: 'MetaChars',
              language: 'en',
              pages: [{ index: 0, url: 'https://mock.koharu.test/images/spec.png', format: 'png' }],
            },
          ],
        },
      ]
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({ catalog: specialCatalog })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/\[Special\]/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, '[Special] (Vol. 2)')

      await waitFor(() => {
        expect(within(dialog).getByText(/\[Special\]/i)).toBeInTheDocument()
        expect(within(dialog).queryByText(/Koharu Chronicles/i)).not.toBeInTheDocument()
      })
    })

    it('shows a clear empty-results message when search matches nothing', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.type(searchInput, 'NonExistentMangaTitle999')

      await waitFor(() => {
        expect(within(dialog).queryByText(/Koharu Chronicles/i)).not.toBeInTheDocument()
        expect(within(dialog).getByText(/no results|no manga|not found|no matches/i)).toBeInTheDocument()
      })
    })

    it('handles extremely long search strings without throwing', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup({ delay: null })
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await within(dialog).findByText(/Koharu Chronicles/i)
      const searchInput = findSourceSearchInput(dialog)

      await user.click(searchInput)
      await user.paste('x'.repeat(240))

      await waitFor(() => {
        expect(within(dialog).getByText(/no results|no manga|not found|no matches/i)).toBeInTheDocument()
      })
    })

    it('surfaces MangaDex proxy recovery controls on 403 and loads catalog once proxy is configured', async () => {
      installKoharuIpcHarness({ project: null })
      let proxyUsed = false
      const originalFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.startsWith('https://api.mangadex.org/')) {
          return new Response(JSON.stringify({ errors: [{ status: 403, detail: 'Forbidden' }] }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (url.startsWith('http://127.0.0.1:8787/mangadex/')) {
          proxyUsed = true
          return new Response(
            JSON.stringify({
              result: 'ok',
              data: [
                {
                  id: 'md-proxied-1',
                  attributes: {
                    title: { en: 'Proxied Manga Title' },
                    description: { en: 'Loaded through loopback CORS proxy' },
                    availableTranslatedLanguages: ['en'],
                  },
                  relationships: [],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return originalFetch(input, init)
      }) as typeof fetch

      try {
        const user = userEvent.setup()
        renderKoharuApp()

        const dialog = await openAddSourceFromStartView(user)
        const alert = await within(dialog).findByRole('alert')
        expect(alert.textContent).toMatch(/403|forbidden/i)

        await user.click(within(dialog).getByRole('button', { name: /Configure Proxy/i }))
        const proxyInput = within(dialog).getByLabelText(/MangaDex Proxy URL/i)
        await user.clear(proxyInput)
        await user.type(proxyInput, 'http://127.0.0.1:8787/mangadex')
        await user.click(within(dialog).getByRole('button', { name: /Save Proxy/i }))

        expect(await within(dialog).findByText('Proxied Manga Title')).toBeInTheDocument()
        expect(proxyUsed).toBe(true)
      } finally {
        globalThis.fetch = originalFetch
        const { resetDefaultSourceRegistry, saveMangaDexProxyUrl } = await import('@/lib/sources')
        saveMangaDexProxyUrl(null)
        resetDefaultSourceRegistry()
        window.localStorage.removeItem('koharu_last_source_id_v1')
      }
    })
  })

  describe('F6: Chapter Selection Boundaries', () => {
    it('disables confirm import when zero chapters are selected', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      await getChapterCheckboxes(dialog)

      const confirmBtn = findConfirmImportButton(dialog)
      expect(confirmBtn).toBeDisabled()
    })

    it('handles Select All safely when a manga has zero chapters', async () => {
      const emptyChapterCatalog: MockSourceCatalogItem[] = [
        {
          id: 'manga-no-chapters',
          title: 'Zero Chapter Series',
          languages: ['ja'],
          chapters: [],
        },
      ]
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({ catalog: emptyChapterCatalog })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Zero Chapter Series/i, user)

      const selectAllBtn = within(dialog).queryByRole('button', { name: /select all/i })
      if (selectAllBtn && !selectAllBtn.hasAttribute('disabled')) {
        await user.click(selectAllBtn)
      }
      expect(findConfirmImportButton(dialog)).toBeDisabled()
    })

    it('handles Clear safely when no chapters are currently selected', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const boxes = await getChapterCheckboxes(dialog)

      const clearBtn = within(dialog).queryByRole('button', { name: /^clear/i })
      if (clearBtn && !clearBtn.hasAttribute('disabled')) {
        await user.click(clearBtn)
      }
      for (const box of boxes) {
        expect(box).not.toBeChecked()
      }
      expect(findConfirmImportButton(dialog)).toBeDisabled()
    })

    it('handles a single-chapter manga cleanly across Select All and Clear', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch()
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Cyber Samurai Zero/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      expect(boxes).toHaveLength(1)

      await user.click(within(dialog).getByRole('button', { name: /select all/i }))
      expect(boxes[0]).toBeChecked()
      expect(findConfirmImportButton(dialog)).toBeEnabled()

      await user.click(within(dialog).getByRole('button', { name: /^clear/i }))
      expect(boxes[0]).not.toBeChecked()
      expect(findConfirmImportButton(dialog)).toBeDisabled()
    })

    it('renders and selects a chapter with an exceptionally long title', async () => {
      const longTitle = `Long Chapter ${'A'.repeat(200)}`
      const longTitleCatalog: MockSourceCatalogItem[] = [
        {
          id: 'manga-long-ch',
          title: 'Long Title Anthology',
          languages: ['en'],
          chapters: [
            {
              id: 'ch-long-1',
              chapterNumber: '1',
              title: longTitle,
              language: 'en',
              pages: [{ index: 0, url: 'https://mock.koharu.test/images/long.png', format: 'png' }],
            },
          ],
        },
      ]
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({ catalog: longTitleCatalog })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Long Title Anthology/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      expect(boxes[0]).toBeChecked()
      expect(findConfirmImportButton(dialog)).toBeEnabled()
    })
  })

  describe('F7: Network, HTTP, Payload & Image Validation Error Boundaries', () => {
    it('displays error alert when source network is unreachable', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        networkErrorSubstrings: ['/manga'],
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })

    it('displays error alert when chapter page fetch returns HTTP 404', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        forceStatusByUrlSubstring: { '/at-home/server/': 404 },
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog))

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })

    it('displays error alert when source returns HTTP 500 without corrupting project state', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        forceStatusByUrlSubstring: { '/at-home/server/': 500 },
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Starlight Atelier/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog))

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })

    it('displays error alert when custom JSON feed returns malformed JSON or missing fields', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        malformedJsonSubstrings: ['malformed.json'],
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await triggerCustomSourceAdd(dialog, 'Bad JSON', 'http://127.0.0.1:41250/malformed.json', user)

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    })

    it('rejects corrupted non-image and 0-byte image payloads during chapter download', async () => {
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({
        corruptImageSubstrings: ['/data/'],
      })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Koharu Chronicles/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog))

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })

    it('rejects a chapter containing zero downloadable pages cleanly', async () => {
      const zeroPageCatalog: MockSourceCatalogItem[] = [
        {
          id: 'manga-zero-pages',
          title: 'Zero Page Manga',
          languages: ['en'],
          chapters: [
            {
              id: 'ch-zero-pages',
              chapterNumber: '1',
              title: 'Empty Chapter',
              language: 'en',
              pages: [],
            },
          ],
        },
      ]
      installKoharuIpcHarness({ project: null })
      installMockSourceFetch({ catalog: zeroPageCatalog })
      const user = userEvent.setup()
      renderKoharuApp()

      const dialog = await openAddSourceFromStartView(user)
      await selectMangaInDialog(dialog, /Zero Page Manga/i, user)
      const boxes = await getChapterCheckboxes(dialog)
      await user.click(boxes[0])
      await user.click(findConfirmImportButton(dialog))

      expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
      expect(queryClient.getQueryData(projectKey)).toBeNull()
    })
  })
})
