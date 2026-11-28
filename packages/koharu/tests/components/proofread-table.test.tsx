import { QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render as testingRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CanvasCommandBar } from '@/components/editor/CanvasCommandBar'
import { Editor } from '@/components/editor/Editor'
import { ProofreadTable } from '@/components/editor/ProofreadTable'
import { getCachedPreparedPage } from '@/lib/proofread-commits'
import {
  glossaryKey,
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
} from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import {
  clearTranslationMemoryCacheForTest,
  hydrateTranslationMemory,
  lookupTranslationMemory,
  recordApprovedTranslation,
  resolveSeriesScopeKey,
} from '@/lib/translation-memory'
import { saveTranslationSettings } from '@/lib/translation'
import {
  commands,
  type CanvasPagePreparation,
  type GlossaryView,
  type Layer,
  type Page,
  type PageSummary,
  type Preferences,
  type ProjectInfo,
} from '@koharu/bridge/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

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

const nativeWindow = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  isMaximized: vi.fn(async () => false),
  minimize: vi.fn(async () => undefined),
  onResized: vi.fn(async () => () => undefined),
  startResizeDragging: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
}))

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => nativeWindow }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '0.62.0') }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => undefined) }))

function makeTextLayer(overrides: Partial<Extract<Layer, { type: 'text' }>> & { id: string }): Extract<Layer, { type: 'text' }> {
  return {
    type: 'text',
    angle_degrees: 0,
    parent: 'page-1',
    geometry: {
      points: [
        { x: 20, y: 20 },
        { x: 180, y: 20 },
        { x: 180, y: 90 },
        { x: 20, y: 90 },
      ],
    },
    visibility: { visible: true, opacity: 1 },
    content: {
      id: `${overrides.id}-content`,
      source: { text: 'こんにちは', language: 'ja' },
      translation: { text: 'Hello', language: null },
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: 'Noto Sans',
      font_weight: 400,
      font_style: 'normal',
      size: 16,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: null,
    },
    layout: 'paragraph',
    automatic_region: null,
    speaker: null,
    balloon_shape: 'normal_speech',
    ...overrides,
  }
}

const basePreferences: Preferences = {
  pipeline: {
    detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
    ocr: { model: 'paddleocr-vl-1.6' },
    translation: {
      model: { provider: 'local', model: 'gemma4-e2b-it', quantization: null, vision: true, reasoning: false },
      generation: { vision: false, reasoning: false },
      target_language: 'en-US',
      instructions: null,
    },
    inpainting: { model: 'lama' },
    processor: {},
    ocr_options: {},
    export_options: {},
    hardware_options: {},
  },
  providers: { entries: [] },
  typesetting: {
    font_families: ['Noto Sans', 'Anime Ace', 'Wild Words'],
    dialogue_font: 'Noto Sans',
    shout_font: 'Wild Words',
    thought_font: 'Anime Ace',
    whisper_font: 'Anime Ace',
    narration_font: 'Noto Sans',
    font_size: 16,
    font_weight: 400,
  },
  languages: [
    { tag: 'en-US', name: 'English' },
    { tag: 'ja-JP', name: 'Japanese' },
  ],
}

function createTwoPageFixture() {
  const layer1 = makeTextLayer({
    id: 'layer-1',
    parent: 'page-1',
    content: {
      id: 'c1',
      source: { text: 'おはよう', language: 'ja' },
      translation: { text: 'Good morning', language: null },
      role: null,
      source_region: null,
    },
  })
  const layer2 = makeTextLayer({
    id: 'layer-2',
    parent: 'page-1',
    geometry: {
      points: [
        { x: 20, y: 120 },
        { x: 180, y: 120 },
        { x: 180, y: 190 },
        { x: 20, y: 190 },
      ],
    },
    content: {
      id: 'c2',
      source: { text: 'ドンッ', language: 'ja' },
      translation: { text: 'BOOM', language: null },
      role: null,
      source_region: null,
    },
  })
  const layer3 = makeTextLayer({
    id: 'layer-3',
    parent: 'page-2',
    content: {
      id: 'c3',
      source: { text: 'さようなら', language: 'ja' },
      translation: null,
      role: null,
      source_region: null,
    },
  })

  const page1: Page = {
    id: 'page-1',
    label: 'Page 1',
    size: { width: 1000, height: 1500 },
    layers: [layer1, layer2],
    regions: [],
  }
  const page2: Page = {
    id: 'page-2',
    label: 'Page 2',
    size: { width: 1000, height: 1500 },
    layers: [layer3],
    regions: [],
  }
  const pageOtherChapter: Page = {
    id: 'page-3',
    label: 'Page 3',
    size: { width: 1000, height: 1500 },
    layers: [
      makeTextLayer({
        id: 'layer-other',
        parent: 'page-3',
        content: {
          id: 'c4',
          source: { text: '別章', language: 'ja' },
          translation: { text: 'Other chapter', language: null },
          role: null,
          source_region: null,
        },
      }),
    ],
    regions: [],
  }

  const summaries: PageSummary[] = [
    {
      id: 'page-1',
      label: 'Page 1',
      size: { width: 1000, height: 1500 },
      source_asset: 'a1',
      layer_count: 2,
      chapter: 'Ch. 1',
    },
    {
      id: 'page-2',
      label: 'Page 2',
      size: { width: 1000, height: 1500 },
      source_asset: 'a2',
      layer_count: 1,
      chapter: 'Ch. 1',
    },
    {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1500 },
      source_asset: 'a3',
      layer_count: 1,
      chapter: 'Ch. 2',
    },
  ]

  const project: ProjectInfo = {
    name: 'TestManga',
    revision: 1,
    active_page: 'page-1',
    can_undo: false,
    can_redo: false,
  }

  const glossary: GlossaryView = {
    revision: 1,
    enabled: true,
    stale: false,
    sourceLanguage: 'ja',
    targetLanguage: 'en',
    savedSourceFingerprint: null,
    currentSourceFingerprint: 'fp',
    entries: [
      {
        revision: 1,
        id: 'char-hero',
        source: '太郎',
        translation: 'Taro',
        kind: 'person',
        enabled: true,
        confidence: 1,
        occurrenceCount: 2,
        examples: [],
        sourceOrigin: 'user',
        translationOrigin: 'user',
        presentInLastScan: true,
        character: null,
      },
    ],
  }

  return { project, summaries, page1, page2, pageOtherChapter, glossary }
}

function installFixture(fixture = createTwoPageFixture()) {
  const { project, summaries, page1, page2, pageOtherChapter, glossary } = fixture
  const pagesMap = new Map<string, Page>([
    [page1.id, page1],
    [page2.id, page2],
    [pageOtherChapter.id, pageOtherChapter],
  ])
  let currentProject = { ...project }

  queryClient.setQueryData(projectKey, currentProject)
  queryClient.setQueryData(pagesKey, summaries)
  queryClient.setQueryData(pageKey, page1)
  queryClient.setQueryData(glossaryKey(project.name), glossary)
  queryClient.setQueryData<CanvasPagePreparation>(preparedPageKey(page1.id), {
    revision: currentProject.revision,
    page: page1,
  })
  queryClient.setQueryData<CanvasPagePreparation>(preparedPageKey(page2.id), {
    revision: currentProject.revision,
    page: page2,
  })

  useKoharuStore.setState({
    preferences: basePreferences,
    selectedPages: [page1.id],
    selectedLayers: [],
    canvasPage: page1.id,
    canvasRevision: currentProject.revision,
    canvasGeneration: 1,
    canvasSize: [1000, 1500],
  })

  vi.spyOn(commands, 'getProject').mockImplementation(async () => ({ ...currentProject }))
  vi.spyOn(commands, 'getPages').mockImplementation(async () => summaries)
  vi.spyOn(commands, 'getPage').mockImplementation(async () => {
    const active = currentProject.active_page ?? 'page-1'
    return pagesMap.get(active) ?? page1
  })
  vi.spyOn(commands, 'getGlossary').mockImplementation(async () => glossary)
  vi.spyOn(commands, 'getPreferences').mockImplementation(async () => basePreferences)
  vi.spyOn(commands, 'getTranslationModels').mockImplementation(async () => [])
  vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (id) => {
    const p = pagesMap.get(id)
    if (!p) return null
    return { revision: currentProject.revision, page: p }
  })
  vi.spyOn(commands, 'selectPage').mockImplementation(async (id) => {
    const p = pagesMap.get(id) ?? page1
    currentProject = { ...currentProject, active_page: p.id }
    queryClient.setQueryData(projectKey, currentProject)
    queryClient.setQueryData(pageKey, p)
    return { project: { ...currentProject }, page: p }
  })

  return {
    fixture,
    pagesMap,
    getProjectState: () => currentProject,
    bumpRevision: () => {
      currentProject = { ...currentProject, revision: currentProject.revision + 1 }
      queryClient.setQueryData(projectKey, currentProject)
      return currentProject.revision
    },
  }
}

function renderWithProviders(ui: ReactNode) {
  return testingRender(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('ProofreadTable & workspace mode integration', () => {
  beforeEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  })

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    vi.useRealTimers()
  })

  it('toggles Canvas <-> Proofread while keeping CanvasWorkspace mounted in DOM and displays QA badge', async () => {
    const user = userEvent.setup()
    installFixture()
    useKoharuStore.getState().setChapterQaIssues('Ch. 1', [
      {
        kind: 'missing_glossary_term',
        severity: 'error',
        pageId: 'page-1',
        pageIndex: 0,
        pageLabel: 'Page 1',
        chapter: 'Ch. 1',
        layerId: 'layer-1',
        entryId: 'char-hero',
        speakerId: null,
        expected: 'Taro',
        actual: '',
        message: 'Missing glossary term Taro',
      },
    ])

    renderWithProviders(<Editor />)

    expect(screen.getByTestId('webgpu-canvas')).toBeInTheDocument()
    const proofreadBtn = screen.getByRole('button', { name: /Proofread/i })
    expect(proofreadBtn).toBeEnabled()
    expect(screen.getByTestId('proofread-qa-badge')).toHaveTextContent('1')

    await user.click(proofreadBtn)

    expect(useKoharuStore.getState().workspaceMode).toBe('proofread')
    const canvasEl = screen.getByTestId('webgpu-canvas')
    expect(canvasEl).toBeInTheDocument()
    expect(canvasEl.closest('.hidden')).not.toBeNull()
    expect(await screen.findByText('おはよう')).toBeInTheDocument()
    expect(screen.getByText('さようなら')).toBeInTheDocument()
    expect(screen.queryByText('別章')).not.toBeInTheDocument()
  })

  it('disables Canvas | Proofread toggle when no page is active', () => {
    queryClient.setQueryData(projectKey, null)
    queryClient.setQueryData(pagesKey, [])
    queryClient.setQueryData(pageKey, null)
    renderWithProviders(<CanvasCommandBar />)

    expect(screen.getByRole('button', { name: /^Canvas$/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Proofread/i })).toBeDisabled()
  })

  it('restores proofreadAnchorPageId when exiting via top Canvas switch, and skips restore on Jump to Canvas', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    const env = installFixture()
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)

    renderWithProviders(<Editor />)

    // Enter Proofread while page-1 is active (anchor = page-1)
    await user.click(screen.getByRole('button', { name: /Proofread/i }))
    expect(await screen.findByText('さようなら')).toBeInTheDocument()

    // Edit off-page row (layer-3 on page-2) -> switches Tauri active page to page-2
    const page2Textarea = within(screen.getByTestId('proofread-row-layer-3')).getByLabelText(
      /Translation for Page 2 #1/i,
    )
    await user.type(page2Textarea, 'Goodbye')
    fireEvent.blur(page2Textarea)

    await waitFor(() => expect(commands.selectPage).toHaveBeenCalledWith('page-2'))
    expect(env.getProjectState().active_page).toBe('page-2')

    // Exit via top Canvas button -> restores anchor page-1
    await user.click(screen.getByRole('button', { name: /^Canvas$/i }))
    await waitFor(() => expect(commands.selectPage).toHaveBeenLastCalledWith('page-1'))
    expect(useKoharuStore.getState().workspaceMode).toBe('canvas')

    // Re-enter Proofread, then click Jump to Canvas on Page 2 row -> stays on page-2 and selects layer-3
    await user.click(screen.getByRole('button', { name: /Proofread/i }))
    const jumpBtn = await screen.findByRole('button', { name: /Jump to Page 2 #1/i })
    await user.click(jumpBtn)

    await waitFor(() => expect(useKoharuStore.getState().workspaceMode).toBe('canvas'))
    expect(env.getProjectState().active_page).toBe('page-2')
    expect(useKoharuStore.getState().selectedLayers).toEqual(['layer-3'])
  })

  it('filters by Scope (This Page vs Full Chapter) and Status (Untranslated, QA Issues, TM Auto-Reused) while keeping This Page anchored during off-page edits', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    installFixture()
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)

    useKoharuStore.getState().markTmReusedLayers(['layer-2'])
    useKoharuStore.getState().setChapterQaIssues('Ch. 1', [
      {
        kind: 'missing_glossary_term',
        severity: 'warning',
        pageId: 'page-1',
        pageIndex: 0,
        pageLabel: 'Page 1',
        chapter: 'Ch. 1',
        layerId: 'layer-1',
        entryId: 'char-hero',
        speakerId: null,
        expected: 'Taro',
        actual: '',
        message: 'Missing Taro',
      },
    ])
    useKoharuStore.setState({ workspaceMode: 'proofread' })

    renderWithProviders(<ProofreadTable />)

    // Default scope is Full Chapter because Ch. 1 has 2 pages
    expect(await screen.findByText('おはよう')).toBeInTheDocument()
    expect(screen.getByText('さようなら')).toBeInTheDocument()

    // Status: Untranslated -> only layer-3
    await user.click(screen.getByRole('button', { name: 'Untranslated' }))
    expect(screen.queryByText('おはよう')).not.toBeInTheDocument()
    expect(screen.getByText('さようなら')).toBeInTheDocument()

    // Edit layer-3 (on page-2) while proofreadScopePageId is page-1
    const page2Textarea = within(screen.getByTestId('proofread-row-layer-3')).getByLabelText(
      /Translation for Page 2 #1/i,
    )
    await user.type(page2Textarea, 'Bye')
    fireEvent.blur(page2Textarea)
    await waitFor(() => expect(commands.selectPage).toHaveBeenCalledWith('page-2'))

    // Switch to Status: All, Scope: This Page -> must still show Page 1 (anchored!), not Page 2
    await user.click(screen.getByRole('button', { name: 'All' }))
    await user.click(screen.getByRole('button', { name: 'This Page' }))
    expect(screen.getByText('おはよう')).toBeInTheDocument()
    expect(screen.queryByText('さようなら')).not.toBeInTheDocument()

    // Switch back to Full Chapter and test QA Issues & TM Auto-Reused filters
    await user.click(screen.getByRole('button', { name: 'Full Chapter' }))
    await user.click(screen.getByRole('button', { name: 'QA Issues' }))
    expect(screen.getByText('おはよう')).toBeInTheDocument()
    expect(screen.queryByText('ドンッ')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'TM Auto-Reused' }))
    expect(screen.getByText('ドンッ')).toBeInTheDocument()
    expect(screen.queryByText('おはよう')).not.toBeInTheDocument()
  })

  it('commits inline translation edit to TM (approved: true), updates approvedTranslationLayers, clears tmReusedLayers, and triggers Auto-Fit', async () => {
    const user = userEvent.setup()
    installFixture()
    useKoharuStore.getState().markTmReusedLayers(['layer-2'])
    const setTranslation = vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    const setTypography = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: true })

    renderWithProviders(<ProofreadTable />)

    const row2 = await screen.findByTestId('proofread-row-layer-2')
    const textarea = within(row2).getByLabelText(/Translation for Page 1 #2/i)
    await user.clear(textarea)
    await user.type(textarea, 'KA-BOOM')
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-2', 'KA-BOOM'))
    await waitFor(() =>
      expect(setTypography).toHaveBeenCalledWith([
        expect.objectContaining({
          layer: 'layer-2',
          typography: expect.objectContaining({ auto_fit: true }),
        }),
      ]),
    )

    expect(useKoharuStore.getState().tmReusedLayers['layer-2']).toBeUndefined()
    expect(useKoharuStore.getState().approvedTranslationLayers['layer-2']).toBe(true)

    const scope = resolveSeriesScopeKey('TestManga', 'en')
    await hydrateTranslationMemory(scope)
    const tmEntry = lookupTranslationMemory(scope, 'ドンッ')
    expect(tmEntry?.approved).toBe(true)
    expect(tmEntry?.translation).toBe('KA-BOOM')

    const cachedPrep = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey('page-1'))
    const updatedLayer = cachedPrep?.page.layers.find((l) => l.id === 'layer-2')
    expect(updatedLayer?.type === 'text' && updatedLayer.content.translation?.text).toBe('KA-BOOM')
  })

  it('serializes Speaker and Balloon Shape edits with fresh revisions and applies forceRoleFont only for non-null shapes', async () => {
    const user = userEvent.setup()
    const env = installFixture()

    const callOrder: string[] = []
    let releaseSpeaker!: () => void
    const setSpeaker = vi.spyOn(commands, 'setBubbleSpeaker').mockImplementation(
      (rev, layer, speaker) =>
        new Promise((resolve) => {
          callOrder.push(`speaker:${rev}:${layer}:${speaker}`)
          releaseSpeaker = () => {
            env.bumpRevision()
            resolve(null)
          }
        }),
    )
    const setShape = vi.spyOn(commands, 'setBalloonShape').mockImplementation(async (rev, layer, shape) => {
      callOrder.push(`shape:${rev}:${layer}:${shape}`)
      env.bumpRevision()
      return null
    })
    const setTypography = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    const lintGlossary = vi.spyOn(commands, 'lintGlossary').mockResolvedValue([])

    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: true })
    renderWithProviders(<ProofreadTable />)

    // Trigger speaker change on layer-1
    const row1 = await screen.findByTestId('proofread-row-layer-1')
    const speakerTrigger = within(row1).getByRole('combobox', { name: /Speaker for Page 1 #1/i })
    await user.click(speakerTrigger)
    await user.click(await screen.findByRole('option', { name: /太郎/i }))

    // Immediately trigger balloon shape change to 'shout' on layer-1 while speaker call is in-flight
    const shapeTrigger = within(row1).getByRole('combobox', { name: /Balloon shape for Page 1 #1/i })
    await user.click(shapeTrigger)
    await user.click(await screen.findByRole('option', { name: /Shout/i }))

    // Speaker must run first with revision 1; shape must NOT run until speaker finishes
    await waitFor(() => expect(setSpeaker).toHaveBeenCalledWith(1, 'layer-1', 'char-hero'))
    expect(setShape).not.toHaveBeenCalled()

    await act(async () => {
      releaseSpeaker()
    })

    // After speaker bumps revision to 2, shape reads fresh revision 2 and runs
    await waitFor(() => expect(setShape).toHaveBeenCalledWith(2, 'layer-1', 'shout'))
    expect(callOrder).toEqual([
      'speaker:1:layer-1:char-hero',
      'shape:2:layer-1:shout',
    ])

    // Shout shape with Auto-Fit ON must switch preferred_font to Wild Words
    await waitFor(() =>
      expect(setTypography).toHaveBeenCalledWith([
        expect.objectContaining({
          layer: 'layer-1',
          typography: expect.objectContaining({ preferred_font: 'Wild Words' }),
        }),
      ]),
    )

    // Now switch Balloon Shape to None -> preserves existing preferred_font ('Wild Words')
    setTypography.mockClear()
    await user.click(within(row1).getByRole('combobox', { name: /Balloon shape for Page 1 #1/i }))
    await user.click(await screen.findByRole('option', { name: /^None$/i }))

    await waitFor(() => expect(setShape).toHaveBeenCalledWith(3, 'layer-1', null))
    await waitFor(() =>
      expect(setTypography).toHaveBeenCalledWith([
        expect.objectContaining({
          layer: 'layer-1',
          typography: expect.objectContaining({ preferred_font: 'Wild Words' }),
        }),
      ]),
    )

    // Debounced QA lint fires after speaker edit (~800ms)
    await waitFor(() => expect(lintGlossary).toHaveBeenCalledWith('Ch. 1'), { timeout: 2500 })
  })

  it('supports Approve to TM, clickable TM Hint chip, single-row Re-translate, Re-translate Unapproved vs Force Re-translate All, Find & Replace, and Verify QA', async () => {
    const user = userEvent.setup()
    installFixture()
    saveTranslationSettings({
      provider: 'openai',
      apiKey: 'sk-test-secret',
      model: 'gpt-4o',
      customEndpoint: '',
      targetLanguage: 'en',
      systemPrompt: 'Translate manga.',
      visionEnabled: false,
      tmEnabled: true,
      tmSfxAutoReuse: true,
    })

    const scope = resolveSeriesScopeKey('TestManga', 'en')
    await recordApprovedTranslation({
      seriesScope: scope,
      source: 'おはよう',
      translation: 'Mornin!',
      balloonShape: 'normal_speech',
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>
      }
      const userContent = body.messages?.find((m) => m.role === 'user')?.content ?? '{}'
      const parsedUser = JSON.parse(userContent) as {
        bubbles?: Array<{ id: string; source: string }>
      }
      const translations = (parsedUser.bubbles ?? []).map((b) => ({
        id: b.id,
        translation: `AI:${b.source}`,
      }))
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ translations }) } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const setTranslation = vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    const lintGlossary = vi.spyOn(commands, 'lintGlossary').mockResolvedValue([
      {
        kind: 'forbidden_variant_used',
        severity: 'warning',
        pageId: 'page-1',
        pageIndex: 0,
        pageLabel: 'Page 1',
        chapter: 'Ch. 1',
        layerId: 'layer-1',
        entryId: null,
        speakerId: null,
        expected: 'Mornin!',
        actual: 'Good morning',
        message: 'Check greeting',
      },
    ])

    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: false })
    renderWithProviders(<ProofreadTable />)

    // Clickable TM Hint chip on layer-1 applies 'Mornin!' and marks layer approved
    const tmHintBtn = await screen.findByRole('button', { name: /TM:\s*Mornin!/i })
    await user.click(tmHintBtn)
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-1', 'Mornin!'))
    expect(useKoharuStore.getState().approvedTranslationLayers['layer-1']).toBe(true)

    // Approve to TM button on layer-2 saves 'BOOM' to TM and marks layer-2 approved
    const row2 = screen.getByTestId('proofread-row-layer-2')
    await user.click(within(row2).getByRole('button', { name: /Approve to TM/i }))
    await waitFor(() => expect(useKoharuStore.getState().approvedTranslationLayers['layer-2']).toBe(true))

    // Re-translate Unapproved should translate ONLY layer-3 (skipping approved layer-1 and layer-2)
    setTranslation.mockClear()
    fetchSpy.mockClear()
    await user.click(screen.getByRole('button', { name: /Re-translate Unapproved/i }))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-3', 'AI:さようなら'))
    expect(setTranslation).not.toHaveBeenCalledWith('layer-1', expect.anything())
    expect(setTranslation).not.toHaveBeenCalledWith('layer-2', expect.anything())
    expect(lintGlossary).toHaveBeenCalledWith('Ch. 1')

    // Single-row Re-translate on layer-1 bypasses TM SFX auto-reuse and updates layer-1
    setTranslation.mockClear()
    const row1 = screen.getByTestId('proofread-row-layer-1')
    await user.click(within(row1).getByRole('button', { name: /Re-translate/i }))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-1', 'AI:おはよう'))
    expect(useKoharuStore.getState().approvedTranslationLayers['layer-1']).toBeUndefined()

    // Force Re-translate All overwrites all 3 rows in chapter
    setTranslation.mockClear()
    await user.click(screen.getByRole('button', { name: /Re-translate options/i }))
    await user.click(await screen.findByRole('menuitem', { name: /Force Re-translate All/i }))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-1', 'AI:おはよう'))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-2', 'AI:ドンッ'))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-3', 'AI:さようなら'))

    // Scoped Find & Replace replaces 'AI:' with 'Rev:' across Ch. 1 and records to TM
    setTranslation.mockClear()
    await user.click(screen.getByRole('button', { name: /Find & Replace/i }))
    await user.type(screen.getByPlaceholderText(/Find in chapter/i), 'AI:')
    await user.type(screen.getByPlaceholderText(/Replace with/i), 'Rev:')
    await user.click(screen.getByRole('button', { name: /Replace All/i }))
    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-1', 'Rev:おはよう'))
    expect(useKoharuStore.getState().approvedTranslationLayers['layer-1']).toBe(true)

    // Verify QA updates chapterQaIssues & qaLastUpdatedSource
    useKoharuStore.setState({ qaLastUpdatedSource: 'manual', manualQaIssues: [] })
    await user.click(screen.getByRole('button', { name: /Verify QA/i }))
    await waitFor(() => expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('chapter'))
    expect(useKoharuStore.getState().chapterQaIssues['Ch. 1']).toHaveLength(1)
  })

  it('syncs proofreadScopePageId on external PageRail page selection while staying pinned during internal off-page commits', async () => {
    const user = userEvent.setup()
    ;(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    installFixture()
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)

    useKoharuStore.setState({ workspaceMode: 'proofread' })
    renderWithProviders(<ProofreadTable />)

    expect(await screen.findByText('おはよう')).toBeInTheDocument()
    expect(screen.getByText('さようなら')).toBeInTheDocument()

    // Internal off-page commit on page-2 switches Tauri active_page, but This Page stays pinned on page-1
    const page2Textarea = within(screen.getByTestId('proofread-row-layer-3')).getByLabelText(
      /Translation for Page 2 #1/i,
    )
    await user.type(page2Textarea, 'See ya')
    fireEvent.blur(page2Textarea)
    await waitFor(() => expect(commands.selectPage).toHaveBeenCalledWith('page-2'))

    await user.click(screen.getByRole('button', { name: 'This Page' }))
    expect(screen.getByText('おはよう')).toBeInTheDocument()
    expect(screen.queryByText('さようなら')).not.toBeInTheDocument()

    // External PageRail selection (selectPages + selectPage to page-2) updates proofreadScopePageId to page-2
    act(() => {
      useKoharuStore.getState().selectPages(['page-2'])
    })
    await waitFor(() => expect(screen.getByText('さようなら')).toBeInTheDocument())
    expect(screen.queryByText('おはよう')).not.toBeInTheDocument()
  })

  it('allows returning from Proofread to Canvas even when active page becomes null', async () => {
    const user = userEvent.setup()
    queryClient.setQueryData(projectKey, null)
    queryClient.setQueryData(pagesKey, [])
    queryClient.setQueryData(pageKey, null)
    useKoharuStore.setState({ workspaceMode: 'proofread' })

    renderWithProviders(<CanvasCommandBar />)

    const canvasBtn = screen.getByRole('button', { name: /^Canvas$/i })
    expect(canvasBtn).toBeEnabled()
    await user.click(canvasBtn)
    expect(useKoharuStore.getState().workspaceMode).toBe('canvas')
  })

  it('syncs projectKey and preparedPageKey revisions bidirectionally between Proofread and Canvas', async () => {
    const user = userEvent.setup()
    const env = installFixture()

    let backendRevision = 1
    vi.spyOn(commands, 'getProject').mockImplementation(async () => ({
      ...env.fixture.project,
      revision: backendRevision,
    }))
    vi.spyOn(commands, 'setTranslation').mockImplementation(async () => {
      backendRevision += 1
      return null
    })
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)

    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: false })
    renderWithProviders(<ProofreadTable />)

    // Proofread commit bumps backend revision -> projectKey and preparedPageKey both sync to revision 2
    const row2 = await screen.findByTestId('proofread-row-layer-2')
    const textarea = within(row2).getByLabelText(/Translation for Page 1 #2/i)
    await user.clear(textarea)
    await user.type(textarea, 'Proofread Edit')
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })

    await waitFor(() => expect(queryClient.getQueryData<ProjectInfo>(projectKey)?.revision).toBe(2))
    expect(
      queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey('page-1'))?.revision,
    ).toBe(2)

    // Canvas/Inspector updates pageKey at revision 3 while preparedPageKey('page-1') is still at revision 2
    const canvasEditedPage: Page = {
      ...env.fixture.page1,
      layers: env.fixture.page1.layers.map((layer) =>
        layer.id === 'layer-1' && layer.type === 'text'
          ? {
              ...layer,
              content: {
                ...layer.content,
                translation: { text: 'Canvas Edit', language: null },
              },
            }
          : layer,
      ),
    }
    backendRevision = 3
    queryClient.setQueryData(projectKey, { ...env.fixture.project, revision: 3 })
    queryClient.setQueryData(pageKey, canvasEditedPage)

    // getCachedPreparedPage must prefer fresher pageKey over older preparedPageKey
    expect(
      getCachedPreparedPage('page-1')?.layers.find((l) => l.id === 'layer-1'),
    ).toMatchObject({
      content: { translation: { text: 'Canvas Edit' } },
    })

    // Switching back to Proofread via CanvasCommandBar invalidates preparedPageKey and shows Canvas Edit
    useKoharuStore.setState({ workspaceMode: 'canvas' })
    renderWithProviders(<Editor />)
    await user.click(screen.getAllByRole('button', { name: /Proofread/i })[1]!)
    expect(await screen.findByDisplayValue('Canvas Edit')).toBeInTheDocument()
  })

  it('commits only once when Ctrl+Enter is immediately followed by blur', async () => {
    const user = userEvent.setup()
    installFixture()
    const setTranslation = vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: false })

    renderWithProviders(<ProofreadTable />)

    const row2 = await screen.findByTestId('proofread-row-layer-2')
    const textarea = within(row2).getByLabelText(/Translation for Page 1 #2/i)
    await user.clear(textarea)
    await user.type(textarea, 'Single Commit')

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    fireEvent.blur(textarea)

    await waitFor(() => expect(setTranslation).toHaveBeenCalledWith('layer-2', 'Single Commit'))
    expect(setTranslation).toHaveBeenCalledTimes(1)
  })

  it('flushes pending translation commit before Approve to TM saves to TM', async () => {
    window.localStorage.clear()
    clearTranslationMemoryCacheForTest()
    const user = userEvent.setup()
    installFixture()

    let resolveSetTranslation: (() => void) | null = null
    const setTranslation = vi.spyOn(commands, 'setTranslation').mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveSetTranslation = () => resolve(null)
        }),
    )
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: false })

    renderWithProviders(<ProofreadTable />)

    try {
      const row1 = await screen.findByTestId('proofread-row-layer-1')
      const textarea = within(row1).getByLabelText(/Translation for Page 1 #1/i)
      await user.clear(textarea)
      await user.type(textarea, 'Brand New Approved')
      fireEvent.blur(textarea)

      await waitFor(() =>
        expect(setTranslation).toHaveBeenCalledWith('layer-1', 'Brand New Approved'),
      )

      // Click Approve to TM while setTranslation is still in-flight
      await user.click(within(row1).getByRole('button', { name: /Approve to TM/i }))

      const scope = resolveSeriesScopeKey('TestManga', 'en')
      expect(lookupTranslationMemory(scope, 'おはよう')).toBeNull()

      await act(async () => {
        resolveSetTranslation?.()
        resolveSetTranslation = null
      })

      await waitFor(() =>
        expect(useKoharuStore.getState().approvedTranslationLayers['layer-1']).toBe(true),
      )
      await hydrateTranslationMemory(scope)
      expect(lookupTranslationMemory(scope, 'おはよう')?.translation).toBe('Brand New Approved')
    } finally {
      resolveSetTranslation?.()
    }
  })

  it('scopes manual QA badge count in CanvasCommandBar to the active chapter', () => {
    const env = installFixture()
    useKoharuStore.getState().setManualQaIssues([
      {
        kind: 'missing_glossary_term',
        severity: 'error',
        pageId: 'page-1',
        pageIndex: 0,
        pageLabel: 'Page 1',
        chapter: 'Ch. 1',
        layerId: 'layer-1',
        entryId: 'char-hero',
        speakerId: null,
        expected: 'Taro',
        actual: '',
        message: 'Ch 1 issue',
      },
      {
        kind: 'missing_glossary_term',
        severity: 'error',
        pageId: 'page-3',
        pageIndex: 2,
        pageLabel: 'Page 3',
        chapter: 'Ch. 2',
        layerId: 'layer-other',
        entryId: 'char-hero',
        speakerId: null,
        expected: 'Taro',
        actual: '',
        message: 'Ch 2 issue',
      },
      {
        kind: 'missing_glossary_term',
        severity: 'warning',
        pageId: 'page-9',
        pageIndex: 9,
        pageLabel: 'Page 9',
        chapter: null,
        layerId: 'layer-null',
        entryId: null,
        speakerId: null,
        expected: 'Taro',
        actual: '',
        message: 'Unchaptered issue',
      },
    ])

    const { rerender } = renderWithProviders(<CanvasCommandBar />)
    expect(screen.getByTestId('proofread-qa-badge')).toHaveTextContent('1')

    // Switch active page to Ch. 2 -> badge still shows only Ch. 2's 1 issue
    act(() => {
      queryClient.setQueryData(projectKey, { ...env.fixture.project, active_page: 'page-3' })
      queryClient.setQueryData(pageKey, env.fixture.pageOtherChapter)
    })
    rerender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CanvasCommandBar />
        </TooltipProvider>
      </QueryClientProvider>,
    )
    expect(screen.getByTestId('proofread-qa-badge')).toHaveTextContent('1')

    // Clear Ch. 2 issues from manual list while keeping Ch. 1 issue -> badge disappears on Ch. 2
    act(() => {
      useKoharuStore.getState().setManualQaIssues([
        {
          kind: 'missing_glossary_term',
          severity: 'error',
          pageId: 'page-1',
          pageIndex: 0,
          pageLabel: 'Page 1',
          chapter: 'Ch. 1',
          layerId: 'layer-1',
          entryId: 'char-hero',
          speakerId: null,
          expected: 'Taro',
          actual: '',
          message: 'Ch 1 issue',
        },
      ])
    })
    expect(screen.queryByTestId('proofread-qa-badge')).not.toBeInTheDocument()
  })

  it('clears approvedTranslationLayers when Find & Replace clears a translation to empty', async () => {
    const user = userEvent.setup()
    installFixture()
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    vi.spyOn(commands, 'lintGlossary').mockResolvedValue([])

    useKoharuStore.getState().markLayersApproved(['layer-2'], 'TestManga')
    useKoharuStore.setState({ workspaceMode: 'proofread', proofreadAutoFitOnEdit: false })

    renderWithProviders(<ProofreadTable />)
    expect(await screen.findByText('ドンッ')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Find & Replace/i }))
    await user.type(screen.getByPlaceholderText(/Find in chapter/i), 'BOOM')
    await user.click(screen.getByRole('button', { name: /Replace All/i }))

    await waitFor(() => expect(commands.setTranslation).toHaveBeenCalledWith('layer-2', null))
    expect(useKoharuStore.getState().approvedTranslationLayers['layer-2']).toBeUndefined()
  })
})
