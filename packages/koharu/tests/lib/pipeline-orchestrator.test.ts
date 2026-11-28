import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PipelineOrchestrator, computeChapterAutoFitUpdates, selectFontForBalloonShape } from '@/lib/pipeline/orchestrator'
import { localProjectBackend } from '@/lib/sources/local-project'
import { receiveJob, useKoharuStore } from '@/lib/store'
import { saveTranslationSettings, DEFAULT_TRANSLATION_SETTINGS } from '@/lib/translation'
import { commands, type Page } from '@koharu/bridge/protocol'

function makeSamplePage(id: string, chapter = 'Chapter 1'): Page {
  return {
    id,
    label: `${id}.png`,
    width: 1000,
    height: 1500,
    chapter,
    layers: [
      {
        type: 'text',
        angle_degrees: 0,
        id: `${id}-layer-1`,
        parent: id,
        geometry: {
          points: [
            { x: 100, y: 100 },
            { x: 300, y: 100 },
            { x: 300, y: 260 },
            { x: 100, y: 260 },
          ],
        },
        visibility: { visible: true, opacity: 1 },
        content: {
          id: `c-${id}`,
          source: { text: 'こんにちは', language: 'ja' },
          translation: null,
          role: null,
          source_region: null,
        },
        typography: {
          preferred_font: null,
          font_weight: 400,
          font_style: 'normal',
          size: null,
          auto_fit: true,
          color: [0, 0, 0, 255],
          stroke_color: [255, 255, 255, 255],
          stroke_width: 0,
          alignment: 'Center',
          writing_mode: 'Vertical',
        },
        layout: 'paragraph',
        speaker: null,
        automatic_region: null,
        balloon_shape: 'shout',
      },
    ],
    regions: [],
  }
}

describe('pipeline-orchestrator', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useKoharuStore.setState({
      automationQueue: [],
      automationPaused: false,
      chapterQaIssues: {},
      jobs: {},
      preferences: {
        pipeline: {
          translation: {
            model: { provider: 'local', model: null, quantization: null, vision: false, reasoning: false },
            generation: {
              temperature: 0.3,
              top_p: null,
              min_p: null,
              repeat_penalty: null,
              frequency_penalty: null,
              presence_penalty: null,
            },
            target_language: 'en',
            instructions: null,
            auto_guess_speakers: true,
            context_window_pages: 3,
          },
          processor: {
            'koharu-layout-rfdetr-seg-2xl': null,
          },
          hardware_options: {
            vram_budget_gb: null,
          },
        } as any,
        providers: [],
        typesetting: {
          dialogue_font: 'Anime Ace',
          shout_font: 'Wild Words Bold',
        },
      } as any,
      layerFrames: {
        'p1-layer-1': { x: 100, y: 100, width: 200, height: 160 },
      },
    })
  })

  it('maps balloon shapes to configured typesetting fonts and computes auto-fit updates', () => {
    const typesetting = {
      dialogue_font: 'Anime Ace',
      shout_font: 'Wild Words Bold',
      thought_font: 'CC Astro City',
    }
    expect(selectFontForBalloonShape('shout', typesetting)).toBe('Wild Words Bold')
    expect(selectFontForBalloonShape('thought', typesetting)).toBe('CC Astro City')
    expect(selectFontForBalloonShape('whisper', typesetting)).toBe('Anime Ace')

    const page = makeSamplePage('p1')
    const updates = computeChapterAutoFitUpdates(
      [page],
      { 'p1-layer-1': { x: 100, y: 100, width: 200, height: 160 } },
      typesetting,
    )
    expect(updates).toHaveLength(1)
    expect(updates[0]?.layer).toBe('p1-layer-1')
    expect(updates[0]?.typography.preferred_font).toBe('Wild Words Bold')
    expect(updates[0]?.typography.size).toBeGreaterThanOrEqual(10)

    const existingFontPage = makeSamplePage('p-font')
    const layer = existingFontPage.layers[0]!
    if (layer.type === 'text') {
      layer.typography = { ...layer.typography!, preferred_font: 'Custom Font' }
      layer.balloon_shape = 'shout'
    }
    const preservedUpdates = computeChapterAutoFitUpdates(
      [existingFontPage],
      { 'p-font-layer-1': { x: 100, y: 100, width: 200, height: 160 } },
      typesetting,
      { forceRoleFont: false },
    )
    expect(preservedUpdates[0]?.typography.preferred_font).toBe('Custom Font')

    const forcedUpdates = computeChapterAutoFitUpdates(
      [existingFontPage],
      { 'p-font-layer-1': { x: 100, y: 100, width: 200, height: 160 } },
      typesetting,
      { forceRoleFont: true },
    )
    expect(forcedUpdates[0]?.typography.preferred_font).toBe('Wild Words Bold')
  })

  it('executes full-translate-autofit pipeline sequentially and records QA issues', async () => {
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'google',
      targetLanguage: 'en',
    })

    const page = makeSamplePage('p1')
    vi.spyOn(commands, 'process').mockImplementation(async () => {
      receiveJob({
        id: 'job-1',
        state: 'running',
        stage: 'detection',
        completed: 0,
        total: 1,
        page: 'p1',
        model: null,
        error: null,
      })
      setTimeout(() => {
        receiveJob({
          id: 'job-1',
          state: 'finished',
          stage: 'inpainting',
          completed: 1,
          total: 1,
          page: null,
          model: null,
          error: null,
        })
      }, 5)
      return 'job-1'
    })
    vi.spyOn(commands, 'getProject').mockResolvedValue({
      name: 'Test Project',
      path: '/tmp/test',
      revision: 7,
      active_page: 'p1',
    } as any)
    vi.spyOn(commands, 'guessPageSpeakers').mockResolvedValue(null)
    vi.spyOn(commands, 'getGlossary').mockResolvedValue({
      revision: 1,
      enabled: true,
      stale: false,
      sourceLanguage: 'ja',
      targetLanguage: 'en',
      savedSourceFingerprint: null,
      currentSourceFingerprint: null,
      entries: [],
    })
    vi.spyOn(commands, 'selectPage').mockResolvedValue({
      project: { name: 'Test Project', revision: 7 } as any,
      page,
    })
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'prepareCanvasPage').mockResolvedValue({
      revision: 8,
      page: {
        ...page,
        layers: page.layers.map((l) =>
          l.type === 'text'
            ? { ...l, content: { ...l.content, translation: { text: 'Hello', language: 'en' } } }
            : l,
        ),
      },
    })
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    vi.spyOn(commands, 'lintGlossary').mockResolvedValue([
      {
        kind: 'cross_chapter_speaker_drift',
        severity: 'warning',
        message: 'Speaker drift detected',
        pageId: 'p1',
        pageLabel: 'p1.png',
        chapter: 'Chapter 1',
        layerId: 'p1-layer-1',
      } as any,
    ])

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [[['Hello']]],
    } as any)

    const orchestrator = new PipelineOrchestrator()
    const [item] = orchestrator.enqueue([
      { chapterName: 'Chapter 1', pageIds: ['p1'], preset: 'full-translate-autofit' },
    ])

    await vi.waitFor(() => {
      const updated = useKoharuStore
        .getState()
        .automationQueue.find((candidate) => candidate.id === item!.id)
      expect(updated?.status).toBe('completed')
    })

    expect(commands.process).toHaveBeenCalledWith(
      { scope: 'pages', value: ['p1'] },
      { operation: 'stages', stages: ['detection', 'ocr', 'inpainting'] },
    )
    expect(commands.guessPageSpeakers).toHaveBeenCalledWith(7, 'p1')
    expect(commands.setTranslation).toHaveBeenCalledWith('p1-layer-1', 'Hello')
    expect(commands.setTypography).toHaveBeenCalled()
    expect(commands.lintGlossary).toHaveBeenCalledWith('Chapter 1')
    expect(useKoharuStore.getState().chapterQaIssues['Chapter 1']).toHaveLength(1)
  })

  it('supports cancel() calling commands.stopJob on an active job', async () => {
    vi.spyOn(commands, 'stopJob').mockResolvedValue(null)
    const orchestrator = new PipelineOrchestrator()
    orchestrator.pause()
    const [item] = orchestrator.enqueue([
      { chapterName: 'Chapter 2', pageIds: ['p2'], preset: 'ocr-inpaint' },
    ])
    useKoharuStore.getState().updateAutomationItem(item!.id, {
      status: 'detect-ocr-inpaint',
      activeJobId: 'job-99',
    })

    await orchestrator.cancel(item!.id)

    expect(commands.stopJob).toHaveBeenCalledWith('job-99')
    const updated = useKoharuStore
      .getState()
      .automationQueue.find((candidate) => candidate.id === item!.id)
    expect(updated?.status).toBe('cancelled')
  })

  it('marks item failed when job transitions to stopped and skip() stops active job', async () => {
    vi.spyOn(commands, 'stopJob').mockResolvedValue(null)
    vi.spyOn(commands, 'process').mockImplementation(async () => {
      receiveJob({
        id: 'job-stop',
        state: 'running',
        stage: 'ocr',
        completed: 0,
        total: 1,
        page: 'p1',
        model: null,
        error: null,
      })
      setTimeout(() => {
        receiveJob({
          id: 'job-stop',
          state: 'stopped',
          stage: 'ocr',
          completed: 0,
          total: 1,
          page: 'p1',
          model: null,
          error: null,
        })
      }, 5)
      return 'job-stop'
    })

    const orchestrator = new PipelineOrchestrator()
    const [stoppedItem] = orchestrator.enqueue([
      { chapterName: 'Chapter 3', pageIds: ['p3'], preset: 'ocr-inpaint' },
    ])

    await vi.waitFor(() => {
      const updated = useKoharuStore
        .getState()
        .automationQueue.find((candidate) => candidate.id === stoppedItem!.id)
      expect(updated?.status).toBe('failed')
    })

    orchestrator.pause()
    const [skipItem] = orchestrator.enqueue([
      { chapterName: 'Chapter 4', pageIds: ['p4'], preset: 'ocr-inpaint' },
    ])
    useKoharuStore.getState().updateAutomationItem(skipItem!.id, {
      status: 'detect-ocr-inpaint',
      activeJobId: 'job-skip',
    })
    orchestrator.skip(skipItem!.id)
    expect(commands.stopJob).toHaveBeenCalledWith('job-skip')
    expect(
      useKoharuStore.getState().automationQueue.find((c) => c.id === skipItem!.id)?.status,
    ).toBe('skipped')
  })

  it('handles skip while commands.process is in-flight without attaching activeJobId or leaking orphaned job', async () => {
    const processResolver = Promise.withResolvers<string>()
    vi.spyOn(commands, 'process').mockReturnValueOnce(processResolver.promise)
    const stopSpy = vi.spyOn(commands, 'stopJob').mockResolvedValue(null)

    const orchestrator = new PipelineOrchestrator()
    const [item] = orchestrator.enqueue([
      { chapterName: 'Chapter 5', pageIds: ['p5'], preset: 'ocr-inpaint' },
    ])

    await vi.waitFor(() => expect(commands.process).toHaveBeenCalledTimes(1))
    orchestrator.skip(item!.id)

    processResolver.resolve('job-inflight')
    await vi.waitFor(() => expect(stopSpy).toHaveBeenCalledWith('job-inflight'))

    const finalItem = useKoharuStore
      .getState()
      .automationQueue.find((c) => c.id === item!.id)
    expect(finalItem?.status).toBe('skipped')
    expect(finalItem?.activeJobId).toBeNull()
  })

  it('guards localProjectBackend against Rust commands.process while supporting JS full-translate-autofit', async () => {
    localProjectBackend.seedActiveProject(
      {
        name: 'Local Web Project',
        revision: 1,
        active_page: 'local-p1',
        can_undo: false,
        can_redo: false,
      },
      [
        {
          id: 'local-p1',
          label: '001.png',
          size: { width: 800, height: 1200 },
          source_asset: 'local-asset://local-p1/001.png',
          layer_count: 1,
          chapter: 'Chapter 1',
        },
      ],
    )
    const commit = localProjectBackend.addTextBox({
      x: 50,
      y: 50,
      width: 200,
      height: 120,
      angle_degrees: 0,
    })
    localProjectBackend.setSourceText(commit.layer, 'おはよう')

    const processSpy = vi.spyOn(commands, 'process')
    const orchestrator = new PipelineOrchestrator()

    const [ocrOnly] = orchestrator.enqueue([
      { chapterName: 'Chapter 1', pageIds: ['local-p1'], preset: 'ocr-inpaint' },
    ])
    await vi.waitFor(() => {
      const updated = useKoharuStore.getState().automationQueue.find((c) => c.id === ocrOnly!.id)
      expect(updated?.status).toBe('failed')
    })
    expect(processSpy).not.toHaveBeenCalled()

    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'google',
      targetLanguage: 'en',
    })
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [[['Good morning']]],
    } as any)

    const [jsFull] = orchestrator.enqueue([
      { chapterName: 'Chapter 1', pageIds: ['local-p1'], preset: 'full-translate-autofit' },
    ])
    await vi.waitFor(() => {
      const updated = useKoharuStore.getState().automationQueue.find((c) => c.id === jsFull!.id)
      expect(updated?.status).toBe('completed')
    })
    expect(processSpy).not.toHaveBeenCalled()
    const updatedPage = localProjectBackend.getPage()
    const textLayer = updatedPage?.layers.find((l) => l.id === commit.layer)
    expect(textLayer?.type === 'text' ? textLayer.content.translation?.text : null).toBe(
      'Good morning',
    )
  })
})
