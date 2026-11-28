import type {
  BalloonShape,
  CanvasPagePreparation,
  EntityId,
  Layer,
  Page,
  ProjectInfo,
  Typography,
  TypographyUpdate,
} from '@koharu/bridge/protocol'
import { commands } from '@koharu/bridge/protocol'

import { call, isTauriRuntime } from '@/lib/backend'
import { isTextLayer } from '@/lib/document'
import { computeChapterAutoFitUpdates } from '@/lib/pipeline/orchestrator'
import { pageKey, preparedPageKey, projectKey, queryClient } from '@/lib/queries'
import { localProjectBackend } from '@/lib/sources/local-project'
import { useKoharuStore } from '@/lib/store'

let proofreadAnchorPageId: EntityId | null = null
let internalPageSwitchDepth = 0
let lastInternalSwitchedPageId: EntityId | null = null

export function getProofreadAnchorPageId(): EntityId | null {
  return proofreadAnchorPageId
}

export function setProofreadAnchorPageId(pageId: EntityId | null): void {
  proofreadAnchorPageId = pageId
}

export function clearProofreadAnchorPageId(): void {
  proofreadAnchorPageId = null
}

export function isInternalProofreadPageSwitch(): boolean {
  return internalPageSwitchDepth > 0
}

export function getLastInternalSwitchedPageId(): EntityId | null {
  return lastInternalSwitchedPageId
}

export function clearLastInternalSwitchedPageId(): void {
  lastInternalSwitchedPageId = null
}

function isTauriDesktopMode(): boolean {
  return isTauriRuntime() && !localProjectBackend.isActive()
}

/**
 * Fetch fresh project data from the backend and sync `projectKey` in queryClient.
 * Returns the fresh project (or null on error) so callers can pass its revision
 * to `updatePreparedPageCache`.
 */
async function syncProjectKey(): Promise<ProjectInfo | null> {
  const freshProject = await call(commands.getProject).catch(() => null)
  if (freshProject) {
    queryClient.setQueryData(projectKey, freshProject)
  }
  return freshProject
}

export function getCachedPreparedPage(pageId: EntityId): Page | null {
  const prep = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(pageId))
  const prepState = queryClient.getQueryState(preparedPageKey(pageId))
  const activePage = queryClient.getQueryData<Page | null>(pageKey)
  const project = queryClient.getQueryData<ProjectInfo | null>(projectKey)

  // If the activePage matches and its revision is fresher than the prepared cache
  // (or the prepared cache was invalidated), prefer activePage so edits made in
  // CanvasWorkspace/Inspector are not masked.
  if (activePage && activePage.id === pageId) {
    if (!prep || prepState?.isInvalidated || (project?.revision ?? 0) > prep.revision) {
      return activePage
    }
  }

  if (prepState?.isInvalidated) return null
  if (prep?.page) return prep.page
  if (activePage && activePage.id === pageId) return activePage
  return null
}

export function updatePreparedPageCache(
  pageId: EntityId,
  updater: (page: Page) => Page,
  fallbackPage?: Page | null,
  freshRevision?: number,
): Page | null {
  const prep = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(pageId))
  const activePage = queryClient.getQueryData<Page | null>(pageKey)
  const basePage = prep?.page ?? (activePage?.id === pageId ? activePage : fallbackPage ?? null)
  if (!basePage) return null

  const updatedPage = updater(basePage)
  const project = queryClient.getQueryData<ProjectInfo | null>(projectKey)
  const revision = freshRevision ?? prep?.revision ?? project?.revision ?? 0

  queryClient.setQueryData<CanvasPagePreparation>(preparedPageKey(pageId), {
    revision,
    page: updatedPage,
  })
  if (activePage?.id === pageId || project?.active_page === pageId) {
    queryClient.setQueryData(pageKey, updatedPage)
  }
  return updatedPage
}

function applyTranslationToPage(page: Page, layerId: EntityId, text: string | null): Page {
  return {
    ...page,
    layers: page.layers.map((layer) => {
      if (layer.id !== layerId || !isTextLayer(layer)) return layer
      return {
        ...layer,
        content: {
          ...layer.content,
          translation: text
            ? { text, language: layer.content.translation?.language ?? null }
            : null,
        },
      }
    }),
  }
}

function applySpeakerToPage(page: Page, layerId: EntityId, speaker: string | null): Page {
  return {
    ...page,
    layers: page.layers.map((layer) =>
      layer.id === layerId && isTextLayer(layer) ? { ...layer, speaker } : layer,
    ),
  }
}

function applyBalloonShapeToPage(
  page: Page,
  layerId: EntityId,
  shape: BalloonShape | null,
): Page {
  return {
    ...page,
    layers: page.layers.map((layer) =>
      layer.id === layerId && isTextLayer(layer) ? { ...layer, balloon_shape: shape } : layer,
    ),
  }
}

function applyTypographyUpdatesToPage(page: Page, updates: readonly TypographyUpdate[]): Page {
  if (updates.length === 0) return page
  const byId = new Map<EntityId, Typography>()
  for (const update of updates) {
    byId.set(update.layer, update.typography)
  }
  return {
    ...page,
    layers: page.layers.map((layer) => {
      if (!isTextLayer(layer)) return layer
      const nextTypography = byId.get(layer.id)
      return nextTypography ? { ...layer, typography: nextTypography } : layer
    }),
  }
}

function computeSingleLayerAutoFit(
  page: Page,
  layerId: EntityId,
  forceRoleFont: boolean,
): TypographyUpdate[] {
  const targetLayer = page.layers.find(
    (layer): layer is Extract<Layer, { type: 'text' }> =>
      layer.id === layerId && isTextLayer(layer),
  )
  if (!targetLayer) return []

  const storeState = useKoharuStore.getState()
  const frames = page.id === storeState.canvasPage ? storeState.layerFrames : {}
  const singleLayerPage: Page = { ...page, layers: [targetLayer] }
  return computeChapterAutoFitUpdates(
    [singleLayerPage],
    frames,
    storeState.preferences?.typesetting,
    { forceRoleFont },
  )
}

export class ProofreadCommitQueue {
  private tail: Promise<void> = Promise.resolve()

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task)
    this.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * Wait for all in-flight commits to settle before returning.
   * Use before reading cached data that depends on the latest committed state
   * (e.g. `handleApproveToTm` reading the latest cached translation).
   */
  flush(): Promise<void> {
    return this.tail
  }

  private async ensurePageSelected(pageId: EntityId): Promise<void> {
    if (!isTauriDesktopMode()) return
    const cachedProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
    const activePageId =
      cachedProject?.active_page ?? (await call(commands.getProject).catch(() => null))?.active_page
    if (activePageId === pageId) return

    internalPageSwitchDepth += 1
    lastInternalSwitchedPageId = pageId
    try {
      const selection = await call(commands.selectPage, pageId)
      if (selection?.project) {
        queryClient.setQueryData(projectKey, selection.project)
      }
      if (selection?.page) {
        queryClient.setQueryData(pageKey, selection.page)
      }
    } finally {
      internalPageSwitchDepth -= 1
    }
  }

  commitTranslation(input: {
    pageId: EntityId
    layerId: EntityId
    text: string | null
    autoFit: boolean
    fallbackPage?: Page | null
  }): Promise<Page | null> {
    return this.enqueue(async () => {
      await this.ensurePageSelected(input.pageId)
      const normalizedText = input.text && input.text.trim().length > 0 ? input.text : null
      await call(commands.setTranslation, input.layerId, normalizedText)
      const freshProject = await syncProjectKey()
      const freshRevision = freshProject?.revision

      let updatedPage = updatePreparedPageCache(
        input.pageId,
        (page) => applyTranslationToPage(page, input.layerId, normalizedText),
        input.fallbackPage,
        freshRevision,
      )

      if (input.autoFit && normalizedText && updatedPage) {
        const updates = computeSingleLayerAutoFit(updatedPage, input.layerId, false)
        if (updates.length > 0) {
          await call(commands.setTypography, updates)
          const freshProject2 = await syncProjectKey()
          updatedPage = updatePreparedPageCache(
            input.pageId,
            (page) => applyTypographyUpdatesToPage(page, updates),
            updatedPage,
            freshProject2?.revision,
          )
        }
      }

      return updatedPage
    })
  }

  commitSpeaker(input: {
    pageId: EntityId
    layerId: EntityId
    speakerId: string | null
    fallbackPage?: Page | null
  }): Promise<Page | null> {
    return this.enqueue(async () => {
      await this.ensurePageSelected(input.pageId)
      const project = await call(commands.getProject)
      if (!project) {
        throw new Error('No active project.')
      }
      await call(commands.setBubbleSpeaker, project.revision, input.layerId, input.speakerId)
      const freshProject = await syncProjectKey()
      return updatePreparedPageCache(
        input.pageId,
        (page) => applySpeakerToPage(page, input.layerId, input.speakerId),
        input.fallbackPage,
        freshProject?.revision,
      )
    })
  }

  commitBalloonShape(input: {
    pageId: EntityId
    layerId: EntityId
    shape: BalloonShape | null
    autoFit: boolean
    fallbackPage?: Page | null
  }): Promise<Page | null> {
    return this.enqueue(async () => {
      await this.ensurePageSelected(input.pageId)
      const project = await call(commands.getProject)
      if (!project) {
        throw new Error('No active project.')
      }
      await call(commands.setBalloonShape, project.revision, input.layerId, input.shape)
      const freshProject = await syncProjectKey()

      let updatedPage = updatePreparedPageCache(
        input.pageId,
        (page) => applyBalloonShapeToPage(page, input.layerId, input.shape),
        input.fallbackPage,
        freshProject?.revision,
      )

      if (input.autoFit && updatedPage) {
        const updates = computeSingleLayerAutoFit(
          updatedPage,
          input.layerId,
          input.shape !== null,
        )
        if (updates.length > 0) {
          await call(commands.setTypography, updates)
          const freshProject2 = await syncProjectKey()
          updatedPage = updatePreparedPageCache(
            input.pageId,
            (page) => applyTypographyUpdatesToPage(page, updates),
            updatedPage,
            freshProject2?.revision,
          )
        }
      }

      return updatedPage
    })
  }

  commitTypography(input: {
    pageId: EntityId
    updates: TypographyUpdate[]
    fallbackPage?: Page | null
  }): Promise<Page | null> {
    return this.enqueue(async () => {
      if (input.updates.length === 0) return getCachedPreparedPage(input.pageId)
      await this.ensurePageSelected(input.pageId)
      await call(commands.setTypography, input.updates)
      const freshProject = await syncProjectKey()
      return updatePreparedPageCache(
        input.pageId,
        (page) => applyTypographyUpdatesToPage(page, input.updates),
        input.fallbackPage,
        freshProject?.revision,
      )
    })
  }

  commitRowRetranslate(input: {
    pageId: EntityId
    layerId: EntityId
    translate: () => Promise<string | null>
    autoFit: boolean
    fallbackPage?: Page | null
  }): Promise<{ page: Page | null; text: string | null }> {
    return this.enqueue(async () => {
      const translated = await input.translate()
      if (!translated || !translated.trim()) {
        return {
          page: getCachedPreparedPage(input.pageId) ?? input.fallbackPage ?? null,
          text: null,
        }
      }

      await this.ensurePageSelected(input.pageId)
      await call(commands.setTranslation, input.layerId, translated)
      const freshProject = await syncProjectKey()
      const freshRevision = freshProject?.revision

      let updatedPage = updatePreparedPageCache(
        input.pageId,
        (page) => applyTranslationToPage(page, input.layerId, translated),
        input.fallbackPage,
        freshRevision,
      )

      if (input.autoFit && updatedPage) {
        const updates = computeSingleLayerAutoFit(updatedPage, input.layerId, false)
        if (updates.length > 0) {
          await call(commands.setTypography, updates)
          const freshProject2 = await syncProjectKey()
          updatedPage = updatePreparedPageCache(
            input.pageId,
            (page) => applyTypographyUpdatesToPage(page, updates),
            updatedPage,
            freshProject2?.revision,
          )
        }
      }

      return { page: updatedPage, text: translated }
    })
  }
}

export const proofreadCommitQueue = new ProofreadCommitQueue()
