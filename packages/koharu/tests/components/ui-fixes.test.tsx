import fs from 'node:fs'
import path from 'node:path'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from 'next-themes'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ActivityCenter } from '@/components/editor/ActivityCenter'
import { WindowControls } from '@/components/app/WindowChrome'
import { CanvasWorkspace } from '@/components/editor/CanvasWorkspace'
import * as tauriWindow from '@tauri-apps/api/window'
import { GlossaryEntryRow } from '@/components/editor/GlossaryEntryRow'
import { Inspector } from '@/components/editor/Inspector'
import { PageRail } from '@/components/editor/PageRail'
import { RightSidebar } from '@/components/editor/RightSidebar'
import { StatusBar } from '@/components/editor/StatusBar'
import { SettingsPage } from '@/components/preferences/SettingsPage'
import { TranslationPreferences } from '@/components/preferences/TranslationPreferences'
import { StartView } from '@/components/start/StartView'
import { pageKey, pagesKey, preparedPageKey, projectKey, queryClient } from '@/lib/queries'
import * as pageComposite from '@/lib/page-composite'
import { getDefaultWatchlistStore, localProjectBackend, resetDefaultWatchlistStore } from '@/lib/sources'
import { useKoharuStore } from '@/lib/store'
import { commands, type GlossaryEntryView, type Preferences } from '@koharu/bridge/protocol'
import { toast } from '@koharu/ui/components/toast'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

vi.mock('@/components/editor/useCanvas', () => ({
  useCanvas: () => ({
    canvas: null,
    error: new Error('WebGPU unavailable'),
    generation: 0,
    hasFrame: false,
    retry: vi.fn(),
    status: 'error',
  }),
}))

describe('UI Fixes Regressions', () => {
  afterEach(() => {
    resetDefaultWatchlistStore()
    localProjectBackend.clearActiveProject()
    vi.restoreAllMocks()
  })

  it('renders a 2D local page image and overlay when localProjectBackend is active without WebGPU frames', async () => {
    const page = {
      id: 'local-page-1',
      label: '01.png',
      size: { width: 800, height: 1200 },
      layers: [],
      regions: [],
    }
    queryClient.setQueryData(projectKey, {
      name: 'Local Manga',
      revision: 1,
      active_page: 'local-page-1',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pagesKey, [
      { id: 'local-page-1', label: '01.png', size: { width: 800, height: 1200 }, source_asset: null, layer_count: 0 },
    ])
    queryClient.setQueryData(pageKey, page)

    vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
    vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mimeType: 'image/png',
    })

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CanvasWorkspace />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const img = await screen.findByTestId('local-page-image')
    expect(img).toBeInTheDocument()
    expect(screen.getByTestId('canvas-overlay')).toBeInTheDocument()
  })

  it('saves persona edits via single onUpdate patch without duplicate updateCharacterProfile mutation', async () => {
    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 3,
      active_page: null,
      can_undo: false,
      can_redo: false,
    })
    const updateCharSpy = vi.spyOn(commands, 'updateCharacterProfile').mockResolvedValue({} as never)
    const onUpdate = vi.fn()
    const entry: GlossaryEntryView = {
      revision: 3,
      id: 'p1',
      source: 'ハルカ',
      translation: 'Haruka',
      kind: 'person',
      enabled: true,
      confidence: 1,
      occurrenceCount: 2,
      examples: [],
      sourceOrigin: 'user',
      translationOrigin: 'user',
      presentInLastScan: true,
      character: {
        id: 'p1',
        gender: 'female',
        firstPerson: '私',
        secondPerson: 'あなた',
        tone: 'bright',
        customInstructions: null,
      },
    }

    render(
      <QueryClientProvider client={queryClient}>
        <GlossaryEntryRow entry={entry} disabled={false} onUpdate={onUpdate} onDelete={vi.fn()} />
      </QueryClientProvider>,
    )

    await userEvent.click(screen.getByText('Character Persona'))
    const toneInput = screen.getByDisplayValue('bright')
    fireEvent.change(toneInput, { target: { value: 'calm' } })
    fireEvent.blur(toneInput)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        character: expect.objectContaining({ tone: 'calm' }),
      }),
    )
    expect(updateCharSpy).not.toHaveBeenCalled()
  })

  it('allows clearing context window pages input and clamps on blur', () => {
    const onChange = vi.fn()
    render(
      <TranslationPreferences
        value={{
          target_language: 'en-US',
          source_language: 'ja-JP',
          model: { provider: 'local', model: null, quantization: null, vision: false, reasoning: false },
          generation: {
            temperature: null,
            top_k: null,
            top_p: null,
            min_p: null,
            max_tokens: null,
            repeat_penalty: null,
            frequency_penalty: null,
            presence_penalty: null,
            reasoning: null,
          },
          instructions: null,
          context_window_pages: 4,
        }}
        languages={[{ tag: 'en-US', name: 'English' }]}
        modelChoices={[]}
        providers={[]}
        onChange={onChange}
      />,
    )

    const input = screen.getByLabelText('Context Window (Pages)') as HTMLInputElement
    fireEvent.change(input, { target: { value: '' } })
    expect(input.value).toBe('')
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: '25' } })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ context_window_pages: 10 }))

    fireEvent.blur(input)
    expect(input.value).toBe('10')
  })

  it('disables StatusBar preview/compare toggles without a page and formats large zoom cleanly', () => {
    queryClient.setQueryData(pageKey, null)
    useKoharuStore.setState({ camera: { zoom: 663, translation: [0, 0], fitted: false } })
    render(
      <QueryClientProvider client={queryClient}>
        <StatusBar onZoomChange={vi.fn()} />
      </QueryClientProvider>,
    )

    const zoomText = screen.getByText('66300%')
    expect(zoomText).toHaveClass('whitespace-nowrap')
    expect(screen.getByTestId('toggle-adjacent-preview')).toBeDisabled()
    expect(screen.getByTestId('toggle-compare-original')).toBeDisabled()
  })

  it('closes SettingsPage on Back even if savePreferences rejects', async () => {
    const prefs: Preferences = {
      pipeline: {
        detection: { model: 'm' },
        ocr: { model: 'o' },
        translation: {
          model: { provider: 'local', model: null, quantization: null, vision: false, reasoning: false },
          generation: {
            temperature: null,
            top_k: null,
            top_p: null,
            min_p: null,
            max_tokens: null,
            repeat_penalty: null,
            frequency_penalty: null,
            presence_penalty: null,
            reasoning: null,
          },
          instructions: null,
          target_language: 'en-US',
          source_language: 'ja-JP',
          context_window_pages: 3,
        },
        inpainting: { model: 'i' },
        rendering: { model: 'r' },
      },
      providers: { providers: [] },
      typesetting: {
        font_families: [],
        dialogue_font: null,
        shout_font: null,
        thought_font: null,
        whisper_font: null,
        narration_font: null,
        font_size: null,
        font_weight: null,
      },
    } as Preferences

    useKoharuStore.setState({ settingsOpen: true, preferences: prefs })
    vi.spyOn(commands, 'getPreferences').mockResolvedValue(prefs)
    vi.spyOn(commands, 'getTranslationModels').mockResolvedValue([])
    vi.spyOn(commands, 'savePreferences').mockRejectedValue(new Error('disk full'))

    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Translation' }))
    const ctxInput = screen.getByLabelText('Context Window (Pages)')
    fireEvent.change(ctxInput, { target: { value: '7' } })

    fireEvent.click(screen.getByRole('button', { name: 'Back to editor' }))
    await waitFor(() => expect(useKoharuStore.getState().settingsOpen).toBe(false))
  })

  it('aggregates StartView watchlist badges and reports Check Updates errors', async () => {
    vi.spyOn(commands, 'listProjects').mockResolvedValue([
      { name: 'Shared Series', path: '/projects/Shared Series.khrproj' },
    ])
    resetDefaultWatchlistStore()
    const store = getDefaultWatchlistStore()
    store.upsert({
      id: 'w1',
      sourceId: 's1',
      mangaId: 'm1',
      mangaTitle: 'Series',
      linkedProjectName: 'Shared Series',
      linkedProjectPath: '/projects/Shared Series.khrproj',
      lastKnownChapterIds: ['c1'],
      pendingNewChapterIds: ['c2'],
      lastCheckedAt: new Date().toISOString(),
    })
    store.upsert({
      id: 'w2',
      sourceId: 's2',
      mangaId: 'm2',
      mangaTitle: 'Series',
      linkedProjectName: 'Shared Series',
      linkedProjectPath: '/projects/Shared Series.khrproj',
      lastKnownChapterIds: ['c1'],
      pendingNewChapterIds: ['c3', 'c4'],
      lastCheckedAt: new Date().toISOString(),
    })

    const toastSpy = vi.spyOn(toast, 'add')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network down'))

    render(
      <QueryClientProvider client={queryClient}>
        <StartView />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('3 New')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check Updates' }))
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })),
    )
  })

  it('shows Paused indicator and localized stage labels in ActivityCenter', () => {
    act(() => {
      useKoharuStore.setState({
        automationPaused: true,
        automationQueue: [
          {
            id: 'q1',
            chapterName: 'Chapter 05',
            pageIds: ['p1'],
            preset: 'full-translate-autofit',
            status: 'translate',
            progress: { current: 1, total: 2 },
            qaIssueCount: null,
            activeJobId: null,
            error: null,
            createdAt: new Date().toISOString(),
          },
        ],
      })
    })

    render(
      <QueryClientProvider client={queryClient}>
        <ActivityCenter />
      </QueryClientProvider>,
    )

    expect(screen.getByText('Paused')).toBeInTheDocument()
    expect(screen.getByText('Translating')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled()
  })

  it('hides WindowControls cleanly when getCurrentWindow throws in pure browser mode', () => {
    vi.spyOn(tauriWindow, 'getCurrentWindow').mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'metadata')")
    })
    const { container } = render(<WindowControls />)
    expect(container.firstChild).toBeNull()
  })

  it('gives PageRail list proper bottom clearance and footer separation without overlapping cards', () => {
    const pages = Array.from({ length: 15 }, (_, index) => ({
      id: `p-${index + 1}`,
      label: `${index + 1}.webp`,
      size: { width: 1280, height: 1804 },
      source_asset: null,
      layer_count: 3,
      chapter: null,
    }))
    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 1,
      active_page: 'p-1',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pagesKey, pages)
    queryClient.setQueryData(pageKey, {
      id: 'p-1',
      label: '1.webp',
      size: { width: 1280, height: 1804 },
      layers: [],
      regions: [],
    })

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PageRail />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const scrollRoot = container.querySelector('[data-slot="scroll-area"]')
    const viewport = container.querySelector('[data-slot="scroll-area-viewport"]')
    const footer = screen.getByTestId('page-rail-footer')
    const virtualRows = container.querySelectorAll('[data-index]')

    expect(scrollRoot).toHaveClass('overflow-hidden')
    expect(viewport).toHaveClass('pb-3')
    expect(footer).toHaveClass('border-t', 'py-2.5')
    expect(virtualRows.length).toBeGreaterThan(1)
    expect(virtualRows[0]).toHaveClass('flow-root')

    const starts = Array.from(virtualRows).map((row) => {
      const match = (row as HTMLElement).style.transform.match(/translateY\(([\d.]+)px\)/)
      return match ? Number(match[1]) : -1
    })
    expect(starts[0]).toBe(0)
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(86)
  })

  it('gives chapter-grouped PageRail list pb-4 bottom clearance and overflow-hidden viewport', () => {
    const pages = [
      {
        id: 'p-1',
        label: '1.webp',
        size: { width: 1280, height: 1804 },
        source_asset: null,
        layer_count: 2,
        chapter: 'Chapter 01',
      },
      {
        id: 'p-2',
        label: '2.webp',
        size: { width: 1280, height: 1804 },
        source_asset: null,
        layer_count: 2,
        chapter: 'Chapter 01',
      },
    ]
    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 1,
      active_page: 'p-1',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pagesKey, pages)
    queryClient.setQueryData(pageKey, {
      id: 'p-1',
      label: '1.webp',
      size: { width: 1280, height: 1804 },
      layers: [],
      regions: [],
    })

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PageRail />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    expect(container.querySelector('[data-slot="scroll-area"]')).toHaveClass('overflow-hidden')
    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).toHaveClass('pb-4')
  })

  it('renders Inspector flat-divided inside RightSidebar and avoids double-bordered NumberField/wrapped controls in glass CSS', () => {
    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 1,
      active_page: 'p-1',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pageKey, {
      id: 'p-1',
      label: '1.webp',
      size: { width: 1280, height: 1804 },
      layers: [],
      regions: [],
    })

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <RightSidebar />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const sections = container.querySelectorAll('section')
    expect(sections.length).toBe(2)
    for (const section of sections) {
      expect(section).not.toHaveClass('rounded-xl')
    }

    const typeSizeInput = screen.getByTestId('type-size')
    expect(typeSizeInput.closest('[data-slot="number-field-group"]')).not.toBeNull()
    expect(typeSizeInput).toHaveAttribute('data-slot', 'number-field-input')

    const cssPath = path.resolve(__dirname, '../../app/globals.css')
    const css = fs.readFileSync(cssPath, 'utf-8')
    expect(css).not.toMatch(/#inspector\s+\.rounded-xl/)
    expect(css).toContain('margin-inline: 4px;')
    expect(css).toContain(":not([data-slot='number-field-input'])")
    expect(css).toContain(":not([type='checkbox']):not([type='radio'])")
    expect(css).toContain(":not(.border-0):not(#agent-message)")
    expect(css).toContain("[data-slot='number-field-group']")
    expect(css).toContain(":is([data-active], [data-state='active'])")
  })

  it('invalidates preparedPageKey when reordering layers in Inspector', async () => {
    const updatedPage = {
      id: 'p-reorder',
      label: '1.webp',
      size: { width: 800, height: 1200 },
      layers: [
        {
          type: 'text' as const,
          angle_degrees: 0,
          id: 'l-2',
          parent: 'p-reorder',
          geometry: null,
          visibility: { visible: true, opacity: 1 },
          content: {
            id: 'c-2',
            source: { text: 'Two', language: 'ja' },
            translation: null,
            role: null,
            source_region: null,
          },
          typography: null,
          layout: 'paragraph' as const,
          automatic_region: null,
          speaker: null,
          balloon_shape: null,
        },
        {
          type: 'text' as const,
          angle_degrees: 0,
          id: 'l-1',
          parent: 'p-reorder',
          geometry: null,
          visibility: { visible: true, opacity: 1 },
          content: {
            id: 'c-1',
            source: { text: 'One', language: 'ja' },
            translation: null,
            role: null,
            source_region: null,
          },
          typography: null,
          layout: 'paragraph' as const,
          automatic_region: null,
          speaker: null,
          balloon_shape: null,
        },
      ],
      regions: [],
    }
    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 1,
      active_page: 'p-reorder',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pageKey, {
      ...updatedPage,
      layers: [updatedPage.layers[1]!, updatedPage.layers[0]!],
    })
    const moveSpy = vi.spyOn(commands, 'moveLayer').mockResolvedValue(updatedPage)
    vi.spyOn(commands, 'getProject').mockResolvedValue({
      name: 'Manga',
      revision: 2,
      active_page: 'p-reorder',
      can_undo: true,
      can_redo: false,
    })
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Inspector />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Move One up' }))
    await waitFor(() => expect(moveSpy).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: preparedPageKey('p-reorder'),
      }),
    )
  })

  it('updates PageThumbnail when Cleanup + Text layers change and does not flicker on unrelated revision ticks', async () => {
    const basePage = {
      id: 'p-thumb',
      label: '7.webp',
      size: { width: 800, height: 1200 },
      layers: [
        {
          type: 'artwork' as const,
          id: 'art-1',
          parent: 'p-thumb',
          geometry: null,
          visibility: { visible: true, opacity: 1 },
          image: 'res-art',
        },
      ],
      regions: [],
    }
    const editedPage = {
      ...basePage,
      layers: [
        ...basePage.layers,
        {
          type: 'raster' as const,
          id: 'cleanup-1',
          parent: 'p-thumb',
          visibility: { visible: true, opacity: 1 },
          image: 'res-cleanup',
          name: 'Cleanup',
          kind: 'inpainting' as const,
        },
        {
          type: 'text' as const,
          angle_degrees: 0,
          id: 'txt-1',
          parent: 'p-thumb',
          geometry: {
            points: [
              { x: 10, y: 10 },
              { x: 110, y: 10 },
              { x: 110, y: 50 },
              { x: 10, y: 50 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          content: {
            id: 'c-1',
            source: { text: '元の文', language: 'ja' },
            translation: { text: 'Edited text', language: null },
            role: null,
            source_region: null,
          },
          typography: null,
          layout: 'paragraph' as const,
          automatic_region: null,
          speaker: null,
          balloon_shape: null,
        },
      ],
    }

    queryClient.setQueryData(projectKey, {
      name: 'Manga',
      revision: 1,
      active_page: 'p-thumb',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pagesKey, [
      {
        id: 'p-thumb',
        label: '7.webp',
        size: { width: 800, height: 1200 },
        source_asset: 'asset-7',
        layer_count: 1,
        chapter: null,
      },
    ])
    queryClient.setQueryData(pageKey, basePage)
    queryClient.setQueryData(preparedPageKey('p-thumb'), { revision: 1, page: basePage })

    let blobSeq = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:thumb-${++blobSeq}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const compositeSpy = vi
      .spyOn(pageComposite, 'loadPreparedPageComposite')
      .mockImplementation(async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0x89, 0x50, 0x4e, 0x47])

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PageRail />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const img = (await screen.findByAltText('7.webp')) as HTMLImageElement
    expect(img.src).toBe('blob:thumb-1')
    expect(compositeSpy).toHaveBeenCalledTimes(1)

    // Unrelated project revision bump with identical layers must NOT re-composite or flicker
    act(() => {
      queryClient.setQueryData(projectKey, {
        name: 'Manga',
        revision: 2,
        active_page: 'p-thumb',
        can_undo: false,
        can_redo: false,
      })
      queryClient.setQueryData(preparedPageKey('p-thumb'), { revision: 2, page: basePage })
    })
    await Promise.resolve()
    expect(compositeSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByAltText('7.webp')).toBe(img)
    expect(img.src).toBe('blob:thumb-1')

    // Adding Cleanup + Text layers updates the composite thumbnail
    act(() => {
      queryClient.setQueryData(projectKey, {
        name: 'Manga',
        revision: 3,
        active_page: 'p-thumb',
        can_undo: true,
        can_redo: false,
      })
      queryClient.setQueryData(pageKey, editedPage)
      queryClient.setQueryData(preparedPageKey('p-thumb'), { revision: 3, page: editedPage })
    })
    await waitFor(() => expect(compositeSpy).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(img.src).toBe('blob:thumb-2'))
    expect(screen.getByAltText('7.webp')).toBe(img)
  })
})
