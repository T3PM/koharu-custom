import { commands, type ProjectInfo } from '@koharu/bridge/protocol'

import { call, defaultStartupState, isTauriRuntime } from '../backend'
import { hydrateImportedProject, pageKey, pagesKey, projectKey, queryClient, refresh } from '../queries'
import { useKoharuStore } from '../store'

import { detectImageMimeType } from './downloader'
import { formatChapterLabel, localProjectBackend } from './local-project'
import {
  SourceError,
  isSourceError,
  type DownloadedChapter,
  type ImportChaptersOptions,
  type ImportResult,
} from './types'

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new SourceError('CANCELLED', 'Chapter import was cancelled.')
  }
}

function validateDownloadedChapters(chapters: readonly DownloadedChapter[]): number {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new SourceError('EMPTY_SELECTION', 'Select at least one chapter to import.')
  }

  let totalPages = 0
  for (const entry of chapters) {
    if (!entry.pages || entry.pages.length === 0) {
      throw new SourceError(
        'EMPTY_RESPONSE',
        `Chapter ${entry.chapter.chapterNumber} contains no pages to import.`,
      )
    }
    for (const page of entry.pages) {
      if (!(page.bytes instanceof Uint8Array) || page.bytes.byteLength === 0) {
        throw new SourceError(
          'INVALID_IMAGE',
          `Page "${page.filename}" in chapter ${entry.chapter.chapterNumber} is empty.`,
        )
      }
      if (!detectImageMimeType(page.bytes)) {
        throw new SourceError(
          'INVALID_IMAGE',
          `Page "${page.filename}" in chapter ${entry.chapter.chapterNumber} is corrupted or not a supported image.`,
        )
      }
      totalPages += 1
    }
  }
  return totalPages
}

export async function importChaptersIntoKoharu(
  options: ImportChaptersOptions,
): Promise<ImportResult> {
  const { manga, chapters, targetProjectName, mode, onProgress, signal, stageFolder } = options
  assertNotAborted(signal)

  if (!manga || typeof manga.title !== 'string' || !manga.title.trim()) {
    throw new SourceError('IMPORT_FAILED', 'A valid manga title is required for import.')
  }

  const totalPages = validateDownloadedChapters(chapters)
  const runtime: 'tauri' | 'browser' = isTauriRuntime() ? 'tauri' : 'browser'

  onProgress?.({
    phase: 'preparing',
    completedPages: 0,
    totalPages,
  })

  if (stageFolder) {
    assertNotAborted(signal)
    if (mode === 'active-project') {
      const existing = queryClient.getQueryData<ProjectInfo | null>(projectKey)
      if (!existing) {
        throw new SourceError('IMPORT_FAILED', 'No active project is open to import chapters into.')
      }
    }

    let stagedPath: string
    try {
      stagedPath = await stageFolder(manga, chapters, signal)
    } catch (error) {
      if (isSourceError(error)) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new SourceError('IMPORT_FAILED', `Failed to stage chapters for import: ${detail}`, {
        cause: error,
      })
    }

    assertNotAborted(signal)
    onProgress?.({
      phase: 'creating-project',
      completedPages: 0,
      totalPages,
    })

    try {
      const prePages =
        mode === 'active-project'
          ? await call(commands.getPages).catch(() => [])
          : []
      const prePageIds = new Set(prePages.map((p) => p.id))

      await call(commands.importFolderAsProject, stagedPath)
      assertNotAborted(signal)

      const pages = await call(commands.getPages)
      assertNotAborted(signal)

      const diffPages =
        mode === 'active-project' && prePageIds.size > 0
          ? pages.filter((p) => !prePageIds.has(p.id))
          : []
      const targetPages =
        diffPages.length > 0 ? diffPages : pages.slice(Math.max(0, pages.length - totalPages))

      let assignedCount = 0
      const expectedChapters = chapters.map((ch) => ({
        label: formatChapterLabel(ch.chapter),
        count: ch.pages.length,
      }))

      let pageCursor = 0
      const importedPageIds: string[] = []
      for (const ch of expectedChapters) {
        for (let i = 0; i < ch.count && pageCursor < targetPages.length; i += 1) {
          assertNotAborted(signal)
          const targetPage = targetPages[pageCursor]!
          pageCursor += 1
          importedPageIds.push(targetPage.id)
          if (targetPage.chapter !== ch.label) {
            await call(commands.setPageChapter, targetPage.id, ch.label)
          }
          assignedCount += 1
          onProgress?.({
            phase: 'importing-pages',
            completedPages: assignedCount,
            totalPages,
            currentChapterTitle: ch.label,
          })
        }
      }

      assertNotAborted(signal)
      onProgress?.({
        phase: 'opening',
        completedPages: totalPages,
        totalPages,
      })

      await refresh(projectKey, pagesKey, pageKey)
      assertNotAborted(signal)
      let project = queryClient.getQueryData<ProjectInfo | null>(projectKey)
      if (!project) {
        project = await call(commands.getProject)
        queryClient.setQueryData(projectKey, project)
      }

      const firstImportedId = importedPageIds[0] ?? targetPages[0]?.id ?? null
      if (project && !project.active_page && firstImportedId) {
        const selection = await call(commands.selectPage, firstImportedId)
        queryClient.setQueryData(projectKey, selection.project)
        queryClient.setQueryData(pageKey, selection.page)
        project = selection.project
      }

      if (project?.active_page) {
        useKoharuStore.getState().selectPages([project.active_page])
        useKoharuStore.getState().selectLayers([])
      }

      onProgress?.({
        phase: 'complete',
        completedPages: totalPages,
        totalPages,
      })

      const resolvedProjectName =
        project?.name ?? (targetProjectName?.trim() || manga.title.trim())

      return {
        projectName: resolvedProjectName,
        projectPath: resolvedProjectName,
        revision: project?.revision ?? 0,
        importedPageCount: totalPages,
        importedPageIds,
        chapterCount: chapters.length,
        activePageId: project?.active_page ?? firstImportedId,
        runtime,
      }
    } catch (error) {
      if (isSourceError(error)) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new SourceError('IMPORT_FAILED', `Failed to import chapters into Koharu: ${detail}`, {
        cause: error,
      })
    }
  }

  if (mode === 'active-project' && !localProjectBackend.isActive()) {
    const cachedProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
    if (cachedProject) {
      const existingPages = queryClient.getQueryData<import('@koharu/bridge/protocol').PageSummary[]>(pagesKey) ?? []
      localProjectBackend.seedActiveProject(cachedProject, existingPages)
    } else {
      throw new SourceError('IMPORT_FAILED', 'No active project is open to import chapters into.')
    }
  }

  assertNotAborted(signal)

  const hydration = localProjectBackend.importChapters({
    manga,
    chapters,
    targetProjectName,
    mode,
    onProgress,
  })

  hydrateImportedProject(hydration, defaultStartupState().preferences)

  onProgress?.({
    phase: 'complete',
    completedPages: totalPages,
    totalPages,
  })

  return {
    projectName: hydration.project.name,
    projectPath: hydration.projectPath ?? hydration.project.name,
    revision: hydration.project.revision,
    importedPageCount: totalPages,
    importedPageIds:
      hydration.importedPageIds ?? hydration.pages.slice(-totalPages).map((p) => p.id),
    chapterCount: chapters.length,
    activePageId: hydration.project.active_page,
    runtime,
  }
}
