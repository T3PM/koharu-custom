import {
  commands,
  type EntityId,
  type Frame,
  type Layer,
  type Operation,
  type Page,
  type PageSummary,
  type Scope,
  type TypesettingConfig,
  type TypographyUpdate,
} from '@koharu/bridge/protocol'

import { call, invoke, reportError } from '@/lib/backend'
import { isTextLayer } from '@/lib/document'
import { loadGlossarySettings } from '@/lib/glossary'
import { pageKey, pagesKey, projectKey, queryClient, refresh } from '@/lib/queries'
import { getPreviousChapterDigest, saveChapterDigest } from '@/lib/series-memory'
import { localProjectBackend } from '@/lib/sources/local-project'
import {
  useKoharuStore,
  type AutomationPresetId,
  type AutomationQueueItem,
} from '@/lib/store'
import { estimateOptimalFontSize, getTargetBubbleBox } from '@/lib/text-metrics'
import {
  buildChapterMemoryDigest,
  loadTranslationSettings,
} from '@/lib/translation'
import { translatePageWithEngine } from '@/lib/translation-batch'

export type BalloonShape = Extract<Layer, { type: 'text' }>['balloon_shape']

export function selectFontForBalloonShape(
  shape: BalloonShape,
  typesetting?: TypesettingConfig | null,
): string | null {
  if (!typesetting) return null
  switch (shape) {
    case 'shout':
      return typesetting.shout_font ?? typesetting.dialogue_font ?? null
    case 'thought':
      return typesetting.thought_font ?? typesetting.dialogue_font ?? null
    case 'whisper':
      return typesetting.whisper_font ?? typesetting.dialogue_font ?? null
    case 'narration':
      return typesetting.narration_font ?? typesetting.dialogue_font ?? null
    case 'normal_speech':
    default:
      return typesetting.dialogue_font ?? null
  }
}

export function computeChapterAutoFitUpdates(
  pages: readonly Page[],
  frames: Readonly<Record<EntityId, Frame>>,
  typesetting?: TypesettingConfig | null,
  options?: { forceRoleFont?: boolean },
): TypographyUpdate[] {
  const updates: TypographyUpdate[] = []

  for (const page of pages) {
    for (const layer of page.layers) {
      if (!isTextLayer(layer)) continue
      const text = (layer.content.translation?.text || layer.content.source?.text || '').trim()
      if (!text) continue

      const targetBox = getTargetBubbleBox(layer, page, frames)
      if (!targetBox) continue

      const size = estimateOptimalFontSize(
        text,
        targetBox.width,
        targetBox.height,
        layer.typography?.writing_mode,
      )
      const preferredFont = options?.forceRoleFont
        ? (selectFontForBalloonShape(layer.balloon_shape, typesetting) ??
            layer.typography?.preferred_font ??
            null)
        : (layer.typography?.preferred_font ??
            selectFontForBalloonShape(layer.balloon_shape, typesetting))

      updates.push({
        layer: layer.id,
        typography: {
          preferred_font: preferredFont,
          font_weight: layer.typography?.font_weight ?? typesetting?.font_weight ?? 400,
          font_style: layer.typography?.font_style ?? 'normal',
          size,
          auto_fit: true,
          color: layer.typography?.color ?? [0, 0, 0, 255],
          stroke_color: layer.typography?.stroke_color ?? [255, 255, 255, 255],
          stroke_width: layer.typography?.stroke_width ?? 0,
          alignment: layer.typography?.alignment ?? 'Center',
          writing_mode: layer.typography?.writing_mode ?? null,
        },
      })
    }
  }

  return updates
}

export interface EnqueueChapterInput {
  chapterName: string
  pageIds: EntityId[]
  preset: AutomationPresetId
}

export class PipelineOrchestrator {
  private running = false
  private abortControllers = new Map<string, AbortController>()

  enqueue(inputs: readonly EnqueueChapterInput[]): AutomationQueueItem[] {
    const store = useKoharuStore.getState()
    const created: AutomationQueueItem[] = []

    for (const input of inputs) {
      if (!input.chapterName.trim() || input.pageIds.length === 0) continue
      const item: AutomationQueueItem = {
        id: `auto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        chapterName: input.chapterName,
        pageIds: [...input.pageIds],
        preset: input.preset,
        status: 'queued',
        progress: { current: 0, total: input.pageIds.length },
        qaIssueCount: null,
        activeJobId: null,
        error: null,
        createdAt: new Date().toISOString(),
      }
      store.upsertAutomationItem(item)
      created.push(item)
    }

    if (created.length > 0 && !store.automationPaused) {
      void this.drain()
    }
    return created
  }

  pause(): void {
    useKoharuStore.getState().setAutomationPaused(true)
  }

  resume(): void {
    useKoharuStore.getState().setAutomationPaused(false)
    void this.drain()
  }

  skip(id: string): void {
    const item = useKoharuStore.getState().automationQueue.find((candidate) => candidate.id === id)
    if (
      !item ||
      item.status === 'completed' ||
      item.status === 'skipped' ||
      item.status === 'failed' ||
      item.status === 'cancelled'
    ) {
      return
    }
    const controller = this.abortControllers.get(id)
    if (controller) {
      controller.abort('skipped')
    }
    if (item.activeJobId) {
      void invoke(commands.stopJob, item.activeJobId).catch(() => undefined)
    }
    useKoharuStore.getState().updateAutomationItem(id, {
      status: 'skipped',
      activeJobId: null,
    })
  }

  retry(id: string): void {
    const item = useKoharuStore.getState().automationQueue.find((candidate) => candidate.id === id)
    if (!item) return
    if (
      item.status !== 'failed' &&
      item.status !== 'cancelled' &&
      item.status !== 'skipped' &&
      item.status !== 'completed'
    ) {
      return
    }
    useKoharuStore.getState().updateAutomationItem(id, {
      status: 'queued',
      progress: { current: 0, total: item.pageIds.length },
      error: null,
      qaIssueCount: null,
      activeJobId: null,
    })
    if (!useKoharuStore.getState().automationPaused) {
      void this.drain()
    }
  }

  async cancel(id: string): Promise<void> {
    const item = useKoharuStore.getState().automationQueue.find((candidate) => candidate.id === id)
    if (
      !item ||
      item.status === 'completed' ||
      item.status === 'skipped' ||
      item.status === 'failed' ||
      item.status === 'cancelled'
    ) {
      return
    }
    const activeJobId = item.activeJobId
    const controller = this.abortControllers.get(id)
    if (controller) {
      controller.abort('cancelled')
    }
    if (activeJobId) {
      try {
        await invoke(commands.stopJob, activeJobId)
      } catch {
        // Best-effort stop if job already finished
      }
      await this.waitForJobToSettle(activeJobId)
    }
    useKoharuStore.getState().updateAutomationItem(id, {
      status: 'cancelled',
      activeJobId: null,
    })
  }

  clearFinished(): void {
    useKoharuStore.getState().clearFinishedAutomationItems()
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (true) {
        const state = useKoharuStore.getState()
        if (state.automationPaused) break
        const nextItem = state.automationQueue.find((item) => item.status === 'queued')
        if (!nextItem) break
        await this.runItem(nextItem)
      }
    } finally {
      this.running = false
    }
  }

  private waitForJobToSettle(jobId: string, timeoutMs = 5000): Promise<void> {
    const existing = useKoharuStore.getState().jobs[jobId]
    if (!existing || existing.state !== 'running') {
      return Promise.resolve()
    }

    return new Promise<void>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      let unsubscribe: () => void = () => undefined

      const finish = () => {
        if (settled) return
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        unsubscribe()
        resolve()
      }

      const check = () => {
        const current = useKoharuStore.getState().jobs[jobId]
        if (!current || current.state !== 'running') {
          finish()
        }
      }

      timer = setTimeout(finish, timeoutMs)
      unsubscribe = useKoharuStore.subscribe(check)
      check()
    })
  }

  private async waitForJob(jobId: string, signal: AbortSignal): Promise<void> {
    const existing = useKoharuStore.getState().jobs[jobId]
    if (existing) {
      if (existing.state === 'finished') return
      if (existing.state === 'failed') {
        throw new Error(existing.error || 'Processing job failed.')
      }
      if (existing.state === 'stopped') {
        throw new Error('Processing job was stopped.')
      }
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let unsubscribe: () => void = () => undefined

      const cleanup = () => {
        unsubscribe()
        signal.removeEventListener('abort', check)
      }

      const check = () => {
        if (settled) return
        if (signal.aborted) {
          settled = true
          cleanup()
          reject(new Error('Automation item aborted.'))
          return
        }
        const current = useKoharuStore.getState().jobs[jobId]
        if (!current) return
        if (current.state === 'finished') {
          settled = true
          cleanup()
          resolve()
          return
        }
        if (current.state === 'failed') {
          settled = true
          cleanup()
          reject(new Error(current.error || 'Processing job failed.'))
          return
        }
        if (current.state === 'stopped') {
          settled = true
          cleanup()
          reject(new Error('Processing job was stopped.'))
        }
      }

      unsubscribe = useKoharuStore.subscribe(check)
      signal.addEventListener('abort', check, { once: true })
      check()
    })
  }

  private async runItem(item: AutomationQueueItem): Promise<void> {
    const controller = new AbortController()
    this.abortControllers.set(item.id, controller)
    const { signal } = controller
    const store = useKoharuStore.getState()
    let currentJobId: string | null = null
    let initialActivePageId: EntityId | null = null
    let lastSelectedPageId: EntityId | null = null

    const runProcessAndWait = async (scope: Scope, operation: Operation): Promise<boolean> => {
      const jobId = await invoke(commands.process, scope, operation)
      if (signal.aborted) {
        try {
          await invoke(commands.stopJob, jobId)
        } catch {
          // Best-effort stop if job already finished
        }
        await this.waitForJobToSettle(jobId)
        return false
      }
      currentJobId = jobId
      useKoharuStore.getState().updateAutomationItem(item.id, { activeJobId: jobId })
      try {
        await this.waitForJob(jobId, signal)
      } finally {
        if (currentJobId === jobId) {
          currentJobId = null
        }
        if (!signal.aborted) {
          useKoharuStore.getState().updateAutomationItem(item.id, { activeJobId: null })
        }
      }
      return !signal.aborted
    }

    try {
      const translationSettings = loadTranslationSettings()
      const isLocalProject = localProjectBackend.isActive()

      if (isLocalProject) {
        if (item.preset === 'ocr-inpaint') {
          throw new Error(
            'OCR and inpainting require a native desktop project (.khrproj). Local projects support JS translation and Auto-Fit only.',
          )
        }
        if (translationSettings.provider === 'local') {
          throw new Error(
            'Local GGUF translation requires a native desktop project (.khrproj). Select an API translation provider in Translation Settings.',
          )
        }
      }

      const initialProject = await call(commands.getProject).catch(() => null)
      initialActivePageId = initialProject?.active_page ?? null

      if (!isLocalProject) {
        store.updateAutomationItem(item.id, {
          status: 'detect-ocr-inpaint',
          error: null,
        })

        const completedNative = await runProcessAndWait(
          { scope: 'pages', value: item.pageIds },
          { operation: 'stages', stages: ['detection', 'ocr', 'inpainting'] },
        )
        if (!completedNative || signal.aborted) return
      }

      if (item.preset === 'full-translate-autofit') {
        const preferences = useKoharuStore.getState().preferences
        const glossarySettings = loadGlossarySettings()
        const autoGuessSpeakers =
          preferences?.pipeline?.translation?.auto_guess_speakers ??
          glossarySettings.autoGuessSpeakers ??
          true

        if (!isLocalProject && autoGuessSpeakers) {
          useKoharuStore.getState().updateAutomationItem(item.id, { status: 'speakers' })
          for (const pageId of item.pageIds) {
            if (signal.aborted) return
            const project = await call(commands.getProject)
            if (signal.aborted) return
            if (project) {
              await invoke(commands.guessPageSpeakers, project.revision, pageId)
            }
          }
        }

        if (signal.aborted) return
        useKoharuStore.getState().updateAutomationItem(item.id, { status: 'translate', error: null })
        const targetLang =
          translationSettings.targetLanguage ||
          preferences?.pipeline?.translation?.target_language ||
          'en'
        const glossary = await invoke(commands.getGlossary).catch(() => null)
        const glossaryEntries = glossary?.enabled ? glossary.entries : []
        const contextWindowPages = Math.max(
          0,
          preferences?.pipeline?.translation?.context_window_pages ?? 3,
        )

        const project = await call(commands.getProject).catch(() => null)
        const cachedPages = queryClient.getQueryData<PageSummary[]>(pagesKey)
        const allPages =
          cachedPages && cachedPages.length > 0
            ? cachedPages
            : await call(commands.getPages).catch(() => [])
        const orderedChapterNames = Array.from(
          new Set(
            allPages
              .map((p) => p.chapter)
              .filter((c): c is string => typeof c === 'string' && c.trim().length > 0),
          ),
        ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        if (!orderedChapterNames.includes(item.chapterName)) {
          orderedChapterNames.push(item.chapterName)
        }

        const previousDigest = project?.name
          ? getPreviousChapterDigest(project.name, orderedChapterNames, item.chapterName)
          : null

        const contextPages: Page[] = []
        const currentChapterIdx = orderedChapterNames.indexOf(item.chapterName)
        if (currentChapterIdx > 0 && contextWindowPages > 0) {
          const prevChapterName = orderedChapterNames[currentChapterIdx - 1]!
          const prevSummaries = allPages
            .filter((p) => p.chapter === prevChapterName)
            .slice(-contextWindowPages)
          for (const summary of prevSummaries) {
            if (signal.aborted) return
            try {
              const prepared = await invoke(commands.prepareCanvasPage, summary.id)
              if (prepared?.page) {
                contextPages.push(prepared.page)
              }
            } catch {
              // Ignore unreadable trailing pages from previous chapter
            }
          }
        }
        const processedPages: Page[] = []
        let failedLayerCount = 0
        let lastLayerError: string | null = null

        for (let i = 0; i < item.pageIds.length; i += 1) {
          if (signal.aborted) return
          const pageId = item.pageIds[i]!
          useKoharuStore.getState().updateAutomationItem(item.id, {
            progress: { current: i + 1, total: item.pageIds.length },
          })

          const selection = await call(commands.selectPage, pageId)
          lastSelectedPageId = pageId
          if (signal.aborted) return
          const pageDetail = selection.page
          const textLayers = pageDetail.layers.filter(isTextLayer)
          const translatedOnPage: Record<string, string> = {}

          if (translationSettings.provider === 'local') {
            const translatableIds = textLayers
              .filter((l) => (l.content.source?.text ?? '').trim().length > 0)
              .map((l) => l.id)
            if (translatableIds.length > 0) {
              for (const id of translatableIds) {
                if (signal.aborted) return
                await call(commands.setTranslation, id, null)
              }
              if (signal.aborted) return
              const completedTrans = await runProcessAndWait(
                { scope: 'entities', value: translatableIds },
                { operation: 'only', stage: 'translation' },
              )
              if (!completedTrans || signal.aborted) return
            }
          } else {
            const visionEnabled =
              translationSettings.visionEnabled ??
              preferences?.pipeline?.translation?.generation?.vision ??
              false
            const result = await translatePageWithEngine({
              page: pageDetail,
              settings: translationSettings,
              targetLanguage: targetLang,
              glossaryEntries,
              glossarySettings,
              prevPages: contextPages,
              chapterDigest: previousDigest,
              projectName: project?.name,
              visionEnabled,
              signal,
            })
            if (signal.aborted) return

            const storeApi = useKoharuStore.getState()
            if (result.tmReusedLayerIds.length > 0) {
              storeApi.markTmReusedLayers(result.tmReusedLayerIds)
            }
            const reusedSet = new Set(result.tmReusedLayerIds)
            const clearedIds = Object.keys(result.translations).filter((id) => !reusedSet.has(id))
            if (clearedIds.length > 0) {
              storeApi.clearTmReusedLayers(clearedIds)
            }

            for (const [layerId, translated] of Object.entries(result.translations)) {
              if (signal.aborted) return
              if (translated) {
                await call(commands.setTranslation, layerId, translated)
                translatedOnPage[layerId] = translated
              }
            }
            if (result.failedLayers.length > 0) {
              failedLayerCount += result.failedLayers.length
              lastLayerError = result.failedLayers.at(-1)?.error ?? lastLayerError
            }
          }

          if (signal.aborted) return
          const prepared = await invoke(commands.prepareCanvasPage, pageId).catch(() => null)
          let updatedPage = prepared?.page ?? pageDetail
          if (Object.keys(translatedOnPage).length > 0 && !prepared?.page) {
            updatedPage = {
              ...pageDetail,
              layers: pageDetail.layers.map((l) =>
                l.type === 'text' && translatedOnPage[l.id]
                  ? {
                      ...l,
                      content: {
                        ...l.content,
                        translation: { text: translatedOnPage[l.id]!, language: null },
                      },
                    }
                  : l,
              ),
            }
          }
          contextPages.push(updatedPage)
          if (contextWindowPages > 0 && contextPages.length > contextWindowPages) {
            contextPages.splice(0, contextPages.length - contextWindowPages)
          }
          processedPages.push(updatedPage)
        }

        if (signal.aborted) return
        if (project?.name && processedPages.length > 0) {
          saveChapterDigest(
            project.name,
            buildChapterMemoryDigest(item.chapterName, processedPages, glossaryEntries),
          )
        }

        if (signal.aborted) return
        useKoharuStore.getState().updateAutomationItem(item.id, { status: 'autofit' })
        const currentStore = useKoharuStore.getState()
        const updates = processedPages.flatMap((processedPage) =>
          computeChapterAutoFitUpdates(
            [processedPage],
            processedPage.id === currentStore.canvasPage ? currentStore.layerFrames : {},
            preferences?.typesetting,
          ),
        )
        if (updates.length > 0) {
          await call(commands.setTypography, updates)
        }

        if (signal.aborted) return
        useKoharuStore.getState().updateAutomationItem(item.id, { status: 'qa-lint' })
        const issues = await invoke(commands.lintGlossary, item.chapterName).catch(() => [])
        if (signal.aborted) return
        useKoharuStore.getState().setChapterQaIssues(item.chapterName, issues)
        useKoharuStore.getState().updateAutomationItem(item.id, { qaIssueCount: issues.length })

        if (failedLayerCount > 0 && !signal.aborted) {
          const partialSummary = `${failedLayerCount} text bubble(s) in ${item.chapterName} failed to translate${lastLayerError ? `: ${lastLayerError}` : '.'}`
          reportError(new Error(partialSummary))
          useKoharuStore.getState().updateAutomationItem(item.id, { error: partialSummary })
        }
      }

      if (!signal.aborted) {
        await refresh(projectKey, pagesKey, pageKey).catch(() => undefined)
        await queryClient.invalidateQueries({ queryKey: ['prepared-page'] }).catch(() => undefined)
        useKoharuStore.getState().updateAutomationItem(item.id, {
          status: 'completed',
          progress: { current: item.pageIds.length, total: item.pageIds.length },
          activeJobId: null,
        })
      }
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      useKoharuStore.getState().updateAutomationItem(item.id, {
        status: 'failed',
        error: message,
        activeJobId: null,
      })
    } finally {
      if (currentJobId) {
        const orphanedJobId = currentJobId
        currentJobId = null
        try {
          await invoke(commands.stopJob, orphanedJobId)
        } catch {
          // Best-effort stop
        }
        await this.waitForJobToSettle(orphanedJobId)
      }
      if (initialActivePageId && lastSelectedPageId && lastSelectedPageId !== initialActivePageId) {
        await call(commands.selectPage, initialActivePageId).catch(() => undefined)
      }
      this.abortControllers.delete(item.id)
    }
  }
}

export const pipelineOrchestrator = new PipelineOrchestrator()
