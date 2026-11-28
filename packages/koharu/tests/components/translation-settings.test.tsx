import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { GlossaryPanel } from '@/components/editor/GlossaryPanel'
import { PageRail } from '@/components/editor/PageRail'
import { TranslationSettingsPopover } from '@/components/editor/TranslationSettingsPopover'
import {
  glossaryKey,
  pageKey,
  pagesKey,
  projectKey,
  queryClient,
} from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import {
  DEFAULT_TRANSLATION_SETTINGS,
  loadTranslationSettings,
  saveTranslationSettings,
} from '@/lib/translation'
import * as translationBatch from '@/lib/translation-batch'
import {
  commands,
  type GlossaryLintIssue,
  type GlossaryView,
  type Layer,
  type Page,
  type PageSummary,
  type Preferences,
  type ProjectInfo,
} from '@koharu/bridge/protocol'
import { toast } from '@koharu/ui/components/toast'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

const SETTINGS_STORAGE_KEY = 'koharu_translation_provider_settings_v1'

function renderPopover(onSettingsChange?: ReturnType<typeof vi.fn>) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TranslationSettingsPopover onSettingsChange={onSettingsChange} />
    </QueryClientProvider>,
  )
}

function makePreferences(vision: boolean): Preferences {
  return {
    pipeline: {
      detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
      ocr: { model: 'paddleocr-vl-1.6' },
      translation: {
        model: {
          provider: 'local',
          model: 'gemma4-e2b-it',
          quantization: null,
          vision: true,
          reasoning: true,
        },
        generation: { vision, reasoning: false },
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
    typesetting: { font_families: ['Noto Sans'] },
    languages: [{ tag: 'en-US', name: 'English' }],
  }
}

describe('TranslationSettingsPopover', () => {
  beforeEach(() => {
    window.localStorage.removeItem(SETTINGS_STORAGE_KEY)
    saveTranslationSettings({ ...DEFAULT_TRANSLATION_SETTINGS })
  })

  it('hides cloud LLM vision and TM toggles for non-LLM providers', async () => {
    const user = userEvent.setup()
    renderPopover()

    await user.click(screen.getByRole('button', { name: /Google/i }))

    expect(screen.queryByRole('switch', { name: /Page Vision/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /Translation Memory/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /Auto-Reuse Short SFX/i })).not.toBeInTheDocument()

    const providerSelect = screen.getByRole('combobox')
    await user.selectOptions(providerSelect, 'deepl')

    expect(screen.queryByRole('switch', { name: /Page Vision/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /Translation Memory/i })).not.toBeInTheDocument()
  })

  it('displays vision fallback from preferences when visionEnabled is undefined', async () => {
    const user = userEvent.setup()
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
    })
    useKoharuStore.setState({ preferences: makePreferences(true) })

    renderPopover()
    await user.click(screen.getByRole('button', { name: /openai/i }))

    const visionSwitch = screen.getByRole('switch', { name: /Page Vision/i })
    const tmSwitch = screen.getByRole('switch', { name: /Translation Memory/i })
    const sfxSwitch = screen.getByRole('switch', { name: /Auto-Reuse Short SFX/i })

    expect(visionSwitch).toHaveAttribute('aria-checked', 'true')
    expect(tmSwitch).toHaveAttribute('aria-checked', 'true')
    expect(sfxSwitch).toHaveAttribute('aria-checked', 'true')
    expect(sfxSwitch).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('toggles visionEnabled, tmEnabled, and tmSfxAutoReuse for cloud LLM providers and disables SFX auto-reuse when TM is off', async () => {
    const user = userEvent.setup()
    const onSettingsChange = vi.fn()
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'claude',
    })
    useKoharuStore.setState({ preferences: makePreferences(false) })

    renderPopover(onSettingsChange)
    await user.click(screen.getByRole('button', { name: /claude/i }))

    const visionSwitch = screen.getByRole('switch', { name: /Page Vision/i })
    const tmSwitch = screen.getByRole('switch', { name: /Translation Memory/i })
    const sfxSwitch = screen.getByRole('switch', { name: /Auto-Reuse Short SFX/i })

    expect(visionSwitch).toHaveAttribute('aria-checked', 'false')
    expect(tmSwitch).toHaveAttribute('aria-checked', 'true')
    expect(sfxSwitch).toHaveAttribute('aria-checked', 'true')

    await user.click(visionSwitch)
    await waitFor(() => expect(visionSwitch).toHaveAttribute('aria-checked', 'true'))
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'claude', visionEnabled: true }),
    )

    await user.click(sfxSwitch)
    await waitFor(() => expect(sfxSwitch).toHaveAttribute('aria-checked', 'false'))
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ tmSfxAutoReuse: false }),
    )

    await user.click(tmSwitch)
    await waitFor(() => expect(tmSwitch).toHaveAttribute('aria-checked', 'false'))
    expect(sfxSwitch).toHaveAttribute('aria-disabled', 'true')
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ tmEnabled: false }),
    )

    const persisted = JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')
    expect(persisted.visionEnabled).toBe(true)
    expect(persisted.tmEnabled).toBe(false)
    expect(persisted.tmSfxAutoReuse).toBe(false)
  })

  it('preserves SEC-04 by keeping apiKey in memory only and never persisting it to localStorage', async () => {
    const user = userEvent.setup()
    const onSettingsChange = vi.fn()
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openrouter',
    })

    renderPopover(onSettingsChange)
    await user.click(screen.getByRole('button', { name: /openrouter/i }))

    const apiKeyInput = screen.getByPlaceholderText('Enter API Key')
    fireEvent.change(apiKeyInput, { target: { value: 'sk-or-secret-test-key' } })

    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: 'openrouter',
        apiKey: 'sk-or-secret-test-key',
      }),
    )
    expect(loadTranslationSettings().apiKey).toBe('sk-or-secret-test-key')

    const rawPersisted = window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? ''
    expect(rawPersisted).not.toContain('sk-or-secret-test-key')
    expect(JSON.parse(rawPersisted).apiKey).toBe('')
  })
})

describe('PageRail & GlossaryPanel consumer wiring', () => {
  beforeEach(() => {
    window.localStorage.removeItem(SETTINGS_STORAGE_KEY)
    saveTranslationSettings({ ...DEFAULT_TRANSLATION_SETTINGS })
  })

  it('routes PageRail handleTranslateChapter through translatePageWithEngine, updates TM markers, surfaces visionFallbackWarning toast, and reports failedLayers', async () => {
    const user = userEvent.setup()
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'sk-test-key',
      visionEnabled: true,
    })

    const project: ProjectInfo = {
      name: 'Series One',
      revision: 3,
      active_page: 'p1',
      can_undo: false,
      can_redo: false,
    }
    const textLayer = (id: string, sourceText: string): Extract<Layer, { type: 'text' }> => ({
      type: 'text',
      angle_degrees: 0,
      id,
      parent: 'p1',
      geometry: {
        points: [
          { x: 10, y: 10 },
          { x: 100, y: 10 },
          { x: 100, y: 50 },
          { x: 10, y: 50 },
        ],
      },
      visibility: { visible: true, opacity: 1 },
      content: {
        id: `c-${id}`,
        source: { text: sourceText, language: 'ja' },
        translation: null,
        role: null,
        source_region: null,
      },
      typography: null,
      layout: 'paragraph',
      automatic_region: null,
      speaker: null,
      balloon_shape: null,
    })
    const page1: Page = {
      id: 'p1',
      label: 'Page 1',
      size: { width: 1000, height: 1400 },
      layers: [textLayer('l-sfx', 'ドンッ'), textLayer('l-dlg', '行くぞ'), textLayer('l-fail', '待て')],
      regions: [],
    }
    const summaries: PageSummary[] = [
      {
        id: 'p1',
        label: 'Page 1',
        size: page1.size,
        source_asset: null,
        layer_count: 3,
        chapter: 'Chapter 1',
      },
    ]

    queryClient.setQueryData(projectKey, project)
    queryClient.setQueryData(pagesKey, summaries)
    queryClient.setQueryData(pageKey, page1)
    useKoharuStore.setState({
      preferences: makePreferences(false),
      tmReusedLayers: { 'l-dlg': true },
    })

    vi.spyOn(commands, 'getProject').mockResolvedValue(project)
    vi.spyOn(commands, 'getPages').mockResolvedValue(summaries)
    vi.spyOn(commands, 'getPage').mockResolvedValue(page1)
    vi.spyOn(commands, 'selectPage').mockResolvedValue({ project, page: page1 })
    vi.spyOn(commands, 'prepareCanvasPage').mockResolvedValue({ revision: 3, page: page1 } as any)
    vi.spyOn(commands, 'lintGlossary').mockResolvedValue([])
    const setTranslationSpy = vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    const toastSpy = vi.spyOn(toast, 'add')
    const engineSpy = vi.spyOn(translationBatch, 'translatePageWithEngine').mockResolvedValue({
      translations: {
        'l-sfx': 'BOOM',
        'l-dlg': 'Let us go',
      },
      tmReusedLayerIds: ['l-sfx'],
      failedLayers: [{ layerId: 'l-fail', error: 'Timed out' }],
      visionUsed: false,
      visionFallbackWarning: 'Vision image unsupported; retried text-only.',
    })

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PageRail />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const folderActions = await screen.findByRole('button', { name: 'Folder actions' })
    await user.click(folderActions)
    await user.click(await screen.findByRole('menuitem', { name: /Translate Chapter/i }))

    await waitFor(() => expect(engineSpy).toHaveBeenCalledOnce())
    expect(engineSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        page: page1,
        projectName: 'Series One',
        visionEnabled: true,
        prevPages: [],
        chapterDigest: null,
      }),
    )

    await waitFor(() => expect(setTranslationSpy).toHaveBeenCalledWith('l-sfx', 'BOOM'))
    expect(setTranslationSpy).toHaveBeenCalledWith('l-dlg', 'Let us go')
    expect(useKoharuStore.getState().tmReusedLayers).toEqual({ 'l-sfx': true })
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'warning',
        title: 'Vision image unsupported; retried text-only.',
      }),
    )
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        description: expect.stringContaining('1 text bubble(s) in Chapter 1 failed'),
      }),
    )
  })

  it('uses shared qaLastUpdatedSource and selectActiveQaIssues precedence in GlossaryPanel', async () => {
    const user = userEvent.setup()
    const project: ProjectInfo = {
      name: 'QA Book',
      revision: 2,
      active_page: 'p1',
      can_undo: false,
      can_redo: false,
    }
    const emptyGlossary: GlossaryView = {
      revision: 2,
      enabled: true,
      stale: false,
      sourceLanguage: 'ja',
      targetLanguage: 'en',
      savedSourceFingerprint: 'fp',
      currentSourceFingerprint: 'fp',
      entries: [],
    }
    const summaries: PageSummary[] = [
      {
        id: 'p1',
        label: 'Page 1',
        size: { width: 1000, height: 1400 },
        source_asset: null,
        layer_count: 1,
        chapter: 'Chapter 1',
      },
    ]
    const chapterIssue: GlossaryLintIssue = {
      kind: 'missing_glossary_term',
      severity: 'warning',
      pageId: 'p1',
      pageIndex: 0,
      pageLabel: 'Page 1',
      chapter: 'Chapter 1',
      layerId: 'l1',
      entryId: 'e1',
      speakerId: null,
      expected: 'Haruka',
      actual: 'Hal',
      message: 'Chapter QA issue on Page 1',
    }
    const manualIssue: GlossaryLintIssue = {
      ...chapterIssue,
      message: 'Manual Verify QA issue',
    }

    queryClient.setQueryData(projectKey, project)
    queryClient.setQueryData(pagesKey, summaries)
    queryClient.setQueryData(glossaryKey(project.name), emptyGlossary)
    vi.spyOn(commands, 'getProject').mockResolvedValue(project)
    vi.spyOn(commands, 'getGlossary').mockResolvedValue(emptyGlossary)
    vi.spyOn(commands, 'lintGlossary').mockResolvedValue([manualIssue])

    useKoharuStore.setState({ canvasPage: 'p1' })
    useKoharuStore.getState().setChapterQaIssues('Chapter 1', [chapterIssue])

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <GlossaryPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Chapter QA issue on Page 1')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Verify QA' }))
    expect(await screen.findByText('Manual Verify QA issue')).toBeInTheDocument()
    expect(screen.queryByText('Chapter QA issue on Page 1')).not.toBeInTheDocument()
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('manual')
  })
})
