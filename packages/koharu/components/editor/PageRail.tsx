'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Languages,
  LoaderCircle,
  MoreHorizontal,
  Play,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ModelPicker } from '@/components/controls/ModelPicker'
import { OutputPicker, type OutputDraft } from '@/components/controls/OutputPicker'
import {
  availableModels,
  SelectorOption,
  SelectorPanel,
  SelectorRow,
} from '@/components/editor/InferenceControl'
import { ResourceMonitor } from '@/components/editor/ResourceMonitor'
import { ProjectTrashDialog } from '@/components/editor/ProjectTrashDialog'
import { triggerAgyPrepareChapter } from '@/lib/agy-host-relay'
import { call, refreshTranslationModels, reportError, savePreferences } from '@/lib/backend'
import {
  buildVisualLayerSignature,
  loadPreparedPageComposite,
  toUint8Array,
} from '@/lib/page-composite'
import {
  buildChapterMemoryDigest,
  loadTranslationSettings,
  modelKey,
} from '@/lib/translation'
import { translatePageWithEngine } from '@/lib/translation-batch'
import { getPreviousChapterDigest, saveChapterDigest } from '@/lib/series-memory'
import { computeChapterAutoFitUpdates, pipelineOrchestrator } from '@/lib/pipeline/orchestrator'
import {
  checkWatchlistUpdates,
  detectImageMimeType,
  getDefaultWatchlistStore,
  syncWatchlistEntry,
  type WatchlistEntry,
} from '@/lib/sources'
import {
  glossaryKey,
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
  refresh,
  useGlossary,
  useImportPages,
  usePage,
  usePages,
  useProject,
} from '@/lib/queries'
import { pipelineStages, receivePreferences, useKoharuStore } from '@/lib/store'
import { prefetchCanvasPages, showCanvasPage } from '@koharu/bridge/canvas'
import {
  commands,
  type CanvasPagePreparation,
  type Layer,
  type ModelSelection,
  type Page,
  type PageImportSource,
  type PageSummary,
  type ProjectInfo,
  type Stage,
} from '@koharu/bridge/protocol'
import { Button } from '@koharu/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@koharu/ui/components/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import { Input } from '@koharu/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@koharu/ui/components/popover'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { toast } from '@koharu/ui/components/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'
import { cn } from '@koharu/ui/lib/utils'

const emptyPages: PageSummary[] = []

interface IntentPrefetchState {
  project: string
  revision: number
  pages: Set<string>
}

export function PageRail() {
  const { t } = useTranslation()
  const pages = usePages().data ?? emptyPages
  const active = usePage().data?.id ?? null
  const selected = useKoharuStore((state) => state.selectedPages)
  const selectPages = useKoharuStore((state) => state.selectPages)
  const selectLayers = useKoharuStore((state) => state.selectLayers)
  const setSettingsOpen = useKoharuStore((state) => state.setSettingsOpen)
  const setAddSourceOpen = useKoharuStore((state) => state.setAddSourceOpen)
  const { importPages, importing } = useImportPages()
  const anchor = useRef<number | null>(null)
  const selectionRequest = useRef(0)
  const intentPrefetch = useRef<IntentPrefetchState | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<PageSummary | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [chapterModalPage, setChapterModalPage] = useState<PageSummary | null>(null)
  const [chapterInput, setChapterInput] = useState('')
  const [collapsedChapters, setCollapsedChapters] = useState<Set<string>>(new Set())
  const project = useProject().data
  const foldersStorageKey = project?.name ? `koharu:custom-folders:${project.name}` : null

  const [customFolders, setCustomFolders] = useState<string[]>(() => {
    if (typeof window === 'undefined') return []
    const key = project?.name ? `koharu:custom-folders:${project.name}` : null
    if (!key) return []
    try {
      const stored = window.localStorage.getItem(key)
      return stored ? JSON.parse(stored) : []
    } catch {
      return []
    }
  })

  useEffect(() => {
    if (!foldersStorageKey || typeof window === 'undefined') {
      setCustomFolders([])
      return
    }
    try {
      const stored = window.localStorage.getItem(foldersStorageKey)
      setCustomFolders(stored ? JSON.parse(stored) : [])
    } catch (error) {
      reportError(error)
    }
  }, [foldersStorageKey])

  const persistFolders = (folders: string[]) => {
    setCustomFolders(folders)
    if (foldersStorageKey && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(foldersStorageKey, JSON.stringify(folders))
      } catch (error) {
        reportError(error)
      }
    }
  }

  const [trashOpen, setTrashOpen] = useState(false)
  const [folderToDelete, setFolderToDelete] = useState<string | null>(null)
  const [deletingFolderInProgress, setDeletingFolderInProgress] = useState(false)

  const handleImportToFolder = (chapterName: string, source: PageImportSource = 'files') => {
    importPages(source, chapterName)
  }

  const handleDeleteFolderChoice = async (folder: string, deletePages: boolean) => {
    setDeletingFolderInProgress(true)
    try {
      await call(commands.deleteFolder, folder, deletePages)
      const next = customFolders.filter((f) => f !== folder)
      persistFolders(next)
      setFolderToDelete(null)
      await refresh(projectKey, pagesKey, pageKey)
    } finally {
      setDeletingFolderInProgress(false)
    }
  }

  const railRef = useRef<HTMLElement>(null)

  const handleDeleteSelectedPages = useCallback(async () => {
    if (selected.length === 0) return
    const ids = [...selected]
    await call(commands.deletePages, ids)
    selectPages([])
    await refresh(projectKey, pagesKey, pageKey)
  }, [selectPages, selected])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const activeEl = document.activeElement
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            (activeEl as HTMLElement).isContentEditable)
        ) {
          return
        }
        const { selectedPages: currentSelected, selectedLayers, workspaceMode } = useKoharuStore.getState()
        if (selectedLayers.length > 0) {
          return
        }
        const focusInRail = railRef.current?.contains(activeEl) ?? false
        if (workspaceMode !== 'canvas' && !focusInRail) return
        if (currentSelected.length > 1 || (currentSelected.length === 1 && focusInRail)) {
          e.preventDefault()
          void handleDeleteSelectedPages()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleDeleteSelectedPages])
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const [renameFolderValue, setRenameFolderValue] = useState('')
  const [exportingChapter, setExportingChapter] = useState<string | null>(null)
  const [autoFittingChapter, setAutoFittingChapter] = useState<string | null>(null)
  const [preparingChapterAgy, setPreparingChapterAgy] = useState<string | null>(null)
  const [translatingChapter, setTranslatingChapter] = useState<{
    name: string
    current: number
    total: number
  } | null>(null)
  const automationQueue = useKoharuStore((state) => state.automationQueue)
  const automationPaused = useKoharuStore((state) => state.automationPaused)
  const glossary = useGlossary(project?.name).data
  const preferences = useKoharuStore((state) => state.preferences)
  const normalized = query.trim().toLocaleLowerCase()
  const visiblePages = useMemo(
    () =>
      pages
        .map((page, index) => ({ page, index }))
        .filter(({ page }) => !normalized || page.label.toLocaleLowerCase().includes(normalized)),
    [normalized, pages],
  )
  const pageList = useRef<HTMLDivElement>(null)
  const pageVirtualizer = useVirtualizer({
    count: visiblePages.length,
    getScrollElement: () => pageList.current,
    getItemKey: (index) => visiblePages[index]?.page.id ?? index,
    estimateSize: () => 80,
    measureElement: (element) => element.getBoundingClientRect().height || 80,
    gap: 6,
    paddingEnd: 14,
    overscan: 6,
    initialRect: { width: 240, height: 600 },
    observeElementRect: (instance, callback) =>
      observeElementRect(instance, (rect) =>
        callback({ width: rect.width || 240, height: rect.height || 600 }),
      ),
  })

  useEffect(
    () => () => {
      selectionRequest.current += 1
    },
    [],
  )

  const select = (index: number, additive: boolean, range: boolean) => {
    const page = pages[index]
    if (!page) return
    let next: string[]
    if (range && anchor.current !== null) {
      const start = Math.min(anchor.current, index)
      const end = Math.max(anchor.current, index)
      const rangeIds = pages.slice(start, end + 1).map((item) => item.id)
      next = additive ? [...new Set([...selected, ...rangeIds])] : rangeIds
    } else if (additive) {
      next = selected.includes(page.id)
        ? selected.filter((id) => id !== page.id)
        : [...selected, page.id]
      anchor.current = index
    } else {
      next = [page.id]
      anchor.current = index
    }
    const previousProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
    const previousPage = queryClient.getQueryData<Page | null>(pageKey)
    const prepared = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(page.id))
    const activated = showCanvasPage(page.id, previousProject?.revision ?? null)
    const request = ++selectionRequest.current
    const synchronize = () => {
      if (selectionRequest.current !== request) return
      if (activated && previousProject && prepared?.revision === previousProject.revision) {
        queryClient.setQueryData(projectKey, { ...previousProject, active_page: page.id })
        queryClient.setQueryData(pageKey, prepared.page)
      }
      selectPages(next)
      selectLayers([])
      void call(commands.selectPage, page.id)
        .then((selection) => {
          if (selectionRequest.current !== request) return
          queryClient.setQueryData(projectKey, selection.project)
          queryClient.setQueryData(pageKey, selection.page)
        })
        .catch(() => {
          if (selectionRequest.current !== request) return
          if (queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page === page.id) {
            queryClient.setQueryData(projectKey, previousProject)
            queryClient.setQueryData(pageKey, previousPage)
          }
        })
    }
    if (activated) {
      requestAnimationFrame(() => window.setTimeout(synchronize, 0))
    } else {
      synchronize()
    }
  }

  const prefetchOnIntent = (page: string) => {
    const project = queryClient.getQueryData<ProjectInfo | null>(projectKey)
    if (!project || project.active_page === page) return
    let state = intentPrefetch.current
    if (!state || state.project !== project.name || state.revision !== project.revision) {
      state = { project: project.name, revision: project.revision, pages: new Set() }
      intentPrefetch.current = state
    }
    const prepared = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(page))
    if (prepared?.revision === project.revision || state.pages.has(page)) return
    state.pages.add(page)
    void prefetchCanvasPages([page])
      .then((pages) => {
        const current = queryClient.getQueryData<ProjectInfo | null>(projectKey)
        const preparedPage = pages.find(
          (candidate) => candidate.page.id === page && candidate.revision === project.revision,
        )
        if (
          preparedPage &&
          current?.name === project.name &&
          current.revision === preparedPage.revision
        ) {
          queryClient.setQueryData(preparedPageKey(page), preparedPage)
          return
        }
        if (intentPrefetch.current === state) state.pages.delete(page)
      })
      .catch(() => {
        if (intentPrefetch.current === state) state.pages.delete(page)
      })
  }

  const submitSetChapter = () => {
    const page = chapterModalPage
    if (!page) {
      setChapterModalPage(null)
      return
    }
    const ch = chapterInput.trim() || null
    void call(commands.setPageChapter, page.id, ch)
      .then(() => refresh(projectKey, pagesKey, pageKey))
      .catch(() => undefined)
      .finally(() => {
        setChapterModalPage(null)
        setChapterInput('')
      })
  }

  const deletePage = (page: string) =>
    void call(commands.deletePages, [page])
      .then(() => {
        selectPages(selected.filter((selectedPage) => selectedPage !== page))
        if (active === page) selectLayers([])
        return refresh(projectKey, pagesKey, pageKey)
      })
      .catch(() => undefined)

  const openRename = (page: PageSummary) => {
    setRenaming(page)
    setRenameValue(page.label)
  }

  const chapterNames = useMemo(() => {
    const names = new Set<string>()
    for (const p of pages) {
      if (p.chapter?.trim()) names.add(p.chapter.trim())
    }
    for (const f of customFolders) {
      if (f.trim()) names.add(f.trim())
    }
    return Array.from(names).sort()
  }, [pages, customFolders])

  const { chapterGroups, unassignedPages } = useMemo(() => {
    const map = new Map<string, { page: PageSummary; index: number }[]>()
    for (const folder of customFolders) {
      if (folder.trim()) map.set(folder.trim(), [])
    }
    const unassigned: { page: PageSummary; index: number }[] = []
    for (const item of visiblePages) {
      const ch = item.page.chapter?.trim()
      if (ch) {
        const list = map.get(ch) ?? []
        list.push(item)
        map.set(ch, list)
      } else {
        unassigned.push(item)
      }
    }
    const groups = Array.from(map.entries())
      .map(([name, items]) => ({ name, items }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    return { chapterGroups: groups, unassignedPages: unassigned }
  }, [visiblePages, customFolders])

  const toggleChapterCollapse = (name: string) => {
    setCollapsedChapters((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  const handleExportChapter = (chapterName: string, format: 'png' | 'cbz' | 'psd' = 'png') => {
    setExportingChapter(chapterName)
    void call(commands.exportChapter, chapterName, format)
      .catch((err) => console.error('Failed to export chapter:', err))
      .finally(() => setExportingChapter(null))
  }

  const handleAutoFitChapter = async (chapterName: string) => {
    const normalizedChapter = chapterName.trim()
    const chapterPages = pages.filter((p) => (p.chapter?.trim() ?? '') === normalizedChapter)
    if (chapterPages.length === 0 || autoFittingChapter) return
    setAutoFittingChapter(chapterName)
    try {
      const loadedPages: Page[] = []
      for (const summary of chapterPages) {
        const prepared = await call(commands.prepareCanvasPage, summary.id).catch(() => null)
        if (prepared?.page) loadedPages.push(prepared.page)
      }
      const updates = computeChapterAutoFitUpdates(
        loadedPages,
        useKoharuStore.getState().layerFrames,
        preferences?.typesetting,
      )
      if (updates.length > 0) {
        await call(commands.setTypography, updates)
        await Promise.all(
          chapterPages.map((summary) =>
            queryClient.invalidateQueries({ queryKey: preparedPageKey(summary.id) }),
          ),
        )
        await refresh(
          projectKey,
          pagesKey,
          pageKey,
          ...(project?.name ? [glossaryKey(project.name)] : []),
        )
        toast.add({
          title: t('navigator.autoFitSuccess', {
            count: updates.length,
            defaultValue: `Auto-fitted ${updates.length} text layer(s)`,
          }),
        })
      } else {
        toast.add({
          title: t('navigator.autoFitNoChanges', 'All text layers already fit'),
        })
      }
    } catch (error) {
      reportError(error)
    } finally {
      setAutoFittingChapter(null)
    }
  }

  const handlePrepareChapterAgy = async (chapterName: string) => {
    const normalizedChapter = chapterName.trim()
    const chapterPages = pages.filter((p) => (p.chapter?.trim() ?? '') === normalizedChapter)
    if (chapterPages.length === 0 || preparingChapterAgy !== null) return
    setPreparingChapterAgy(chapterName)
    try {
      const result = await triggerAgyPrepareChapter(
        chapterName,
        chapterPages.map((p) => p.id),
      )
      if (result.via === 'offline') {
        for (const summary of chapterPages) {
          const freshProject = await call(commands.getProject).catch(() => project ?? null)
          const revision = freshProject?.revision ?? project?.revision ?? 0
          await call(commands.guessPageSpeakers, revision, summary.id)
        }
        await refresh(projectKey, pagesKey, pageKey)
        return
      }
      if (!result.ok) {
        toast.add({
          type: 'warning',
          title: result.error ?? t('inspector.agyPrepareFailed', 'AGY page preparation failed'),
        })
      } else if (result.via === 'http') {
        toast.add({
          title: t('navigator.prepareChapterAgySuccess', {
            count: chapterPages.length,
            chapter: chapterName,
            defaultValue: `Prepared ${chapterPages.length} page(s) in ${chapterName}`,
          }),
        })
      }
    } catch (error) {
      reportError(error)
    } finally {
      setPreparingChapterAgy(null)
    }
  }

  const handleAutoProcessChapter = (chapterName: string) => {
    const normalizedChapter = chapterName.trim()
    const chapterPages = pages.filter((p) => (p.chapter?.trim() ?? '') === normalizedChapter)
    if (chapterPages.length === 0 || translatingChapter !== null) return
    const alreadyActive = automationQueue.some(
      (item) =>
        item.chapterName === chapterName &&
        item.status !== 'completed' &&
        item.status !== 'failed' &&
        item.status !== 'skipped' &&
        item.status !== 'cancelled',
    )
    if (alreadyActive) {
      toast.add({
        title: t('navigator.chapterAlreadyQueued', {
          chapter: chapterName,
          defaultValue: `${chapterName} is already queued or running`,
        }),
      })
      return
    }
    pipelineOrchestrator.enqueue([
      {
        chapterName,
        pageIds: chapterPages.map((p) => p.id),
        preset: 'full-translate-autofit',
      },
    ])
    if (automationPaused) {
      toast.add({
        title: t(
          'navigator.queuedWhilePaused',
          'Added to queue (paused — resume in Activity Center)',
        ),
      })
    }
  }

  const [watchlistEntry, setWatchlistEntry] = useState<WatchlistEntry | null>(() =>
    project?.name ? getDefaultWatchlistStore().findByProject(project.name) : null,
  )
  const [watchlistBusy, setWatchlistBusy] = useState(false)

  useEffect(() => {
    const store = getDefaultWatchlistStore()
    const sync = () =>
      setWatchlistEntry(project?.name ? store.findByProject(project.name) : null)
    sync()
    return store.subscribe(sync)
  }, [project?.name])

  const handleWatchlistAction = async () => {
    if (!watchlistEntry || watchlistBusy) return
    setWatchlistBusy(true)
    try {
      if (watchlistEntry.pendingNewChapterIds.length > 0) {
        const trashItems = await call(commands.getTrashItems).catch(() => [])
        const { importedChapters } = await syncWatchlistEntry(watchlistEntry, {
          existingPageChapters: pages.map((p) => p.chapter),
          trashItems,
        })
        await refresh(
          projectKey,
          pagesKey,
          pageKey,
          ...(project?.name ? [glossaryKey(project.name)] : []),
        )
        toast.add({
          title: t('navigator.syncNewSuccess', {
            count: importedChapters.length,
            defaultValue: `Synced ${importedChapters.length} new chapter(s)`,
          }),
        })
      } else {
        const trashItems = await call(commands.getTrashItems).catch(() => [])
        let hadError = false
        const updated = await checkWatchlistUpdates([watchlistEntry], {
          existingPageChapters: pages.map((p) => p.chapter),
          trashItems,
          onError: (_entry, err) => {
            hadError = true
            reportError(err)
          },
        })
        const foundCount = updated[0]?.pendingNewChapterIds.length ?? 0
        if (!hadError) {
          toast.add({
            title:
              foundCount > 0
                ? t('navigator.updatesFound', {
                    count: foundCount,
                    defaultValue: `Found ${foundCount} new chapter(s)`,
                  })
                : t('navigator.noUpdatesFound', 'No new chapters found'),
          })
        }
      }
    } catch (error) {
      reportError(error)
    } finally {
      setWatchlistBusy(false)
    }
  }

  const handleTranslateChapter = async (chapterName: string) => {
    const normalizedChapter = chapterName.trim()
    const chapterPages = pages.filter((p) => (p.chapter?.trim() ?? '') === normalizedChapter)
    if (chapterPages.length === 0 || translatingChapter !== null) return

    setTranslatingChapter({ name: chapterName, current: 0, total: chapterPages.length })
    const initialActive = active
    const initialSettings = loadTranslationSettings()
    const targetLang =
      initialSettings.targetLanguage || preferences?.pipeline?.translation?.target_language || 'en'

    try {
      const contextWindowPages = Math.max(
        0,
        preferences?.pipeline?.translation?.context_window_pages ?? 3,
      )
      const orderedChapterNames = chapterGroups.map((g) => g.name)
      const previousDigest = project?.name
        ? getPreviousChapterDigest(project.name, orderedChapterNames, chapterName)
        : null

      const contextPages: Page[] = []
      const currentChapterIdx = orderedChapterNames.indexOf(chapterName)
      if (currentChapterIdx > 0 && contextWindowPages > 0) {
        const prevGroup = chapterGroups[currentChapterIdx - 1]
        const trailingPrevSummaries = prevGroup ? prevGroup.items.slice(-contextWindowPages) : []
        for (const summary of trailingPrevSummaries) {
          try {
            const prepared = await call(commands.prepareCanvasPage, summary.page.id)
            if (prepared?.page) {
              contextPages.push(prepared.page)
            }
          } catch {
            // Ignore unreadable trailing pages from previous chapter
          }
        }
      }

      const translatedChapterPages: Page[] = []
      let failedLayerCount = 0
      let visionFallbackToastShown = false
      for (let i = 0; i < chapterPages.length; i++) {
        const pageSummary = chapterPages[i]!
        setTranslatingChapter({ name: chapterName, current: i + 1, total: chapterPages.length })

        try {
          const selection = await call(commands.selectPage, pageSummary.id)
          const pageDetail = selection.page
          const textLayers = (pageDetail.layers || []).filter(
            (l): l is Layer & { type: 'text' } => l.type === 'text',
          )

          let pageUpdated = false
          const translatedOnPage: Record<string, string> = {}
          const translationSettings = loadTranslationSettings()
          const glossaryEntries = glossary?.enabled ? glossary.entries : []

          if (translationSettings.provider === 'local') {
            const translatableIds = textLayers
              .filter((l) => (l.content.source?.text ?? '').trim().length > 0)
              .map((l) => l.id)
            if (translatableIds.length > 0) {
              try {
                for (const id of translatableIds) {
                  await call(commands.setTranslation, id, null)
                }
                await call(
                  commands.process,
                  { scope: 'entities', value: translatableIds },
                  { operation: 'only', stage: 'translation' },
                )
                // Clear stale approved badges for all overwritten layers
                const storeApi = useKoharuStore.getState()
                for (const id of translatableIds) {
                  storeApi.clearLayerApproved(id, project?.name)
                }
                pageUpdated = true
              } catch (err) {
                failedLayerCount += translatableIds.length
                reportError(err)
              }
            }
          } else {
            const translatableCount = textLayers.filter(
              (l) => (l.content.source?.text ?? '').trim().length > 0,
            ).length
            if (translatableCount > 0) {
              try {
                const visionEnabled =
                  translationSettings.visionEnabled ??
                  preferences?.pipeline?.translation?.generation?.vision ??
                  false
                const result = await translatePageWithEngine({
                  page: pageDetail,
                  settings: translationSettings,
                  targetLanguage: targetLang,
                  glossaryEntries,
                  prevPages: [...contextPages],
                  chapterDigest: previousDigest,
                  projectName: project?.name,
                  visionEnabled,
                })

                const storeApi = useKoharuStore.getState()
                if (result.tmReusedLayerIds.length > 0) {
                  storeApi.markTmReusedLayers(result.tmReusedLayerIds)
                }
                const reusedSet = new Set(result.tmReusedLayerIds)
                const clearedIds = Object.keys(result.translations).filter(
                  (id) => !reusedSet.has(id),
                )
                if (clearedIds.length > 0) {
                  storeApi.clearTmReusedLayers(clearedIds)
                }

                if (result.visionFallbackWarning && !visionFallbackToastShown) {
                  visionFallbackToastShown = true
                  toast.add({
                    type: 'warning',
                    title: result.visionFallbackWarning,
                  })
                }

                for (const [layerId, translated] of Object.entries(result.translations)) {
                  if (!translated) continue
                  try {
                    await call(commands.setTranslation, layerId, translated)
                    if (!reusedSet.has(layerId)) {
                      storeApi.clearLayerApproved(layerId, project?.name)
                    }
                    translatedOnPage[layerId] = translated
                    pageUpdated = true
                  } catch (err) {
                    failedLayerCount += 1
                    console.error(`Failed to save translation for layer ${layerId}:`, err)
                  }
                }

                if (result.failedLayers.length > 0) {
                  failedLayerCount += result.failedLayers.length
                }
              } catch (err) {
                failedLayerCount += translatableCount
                console.error(`Failed to translate page ${pageSummary.id}:`, err)
              }
            }
          }

          let nextContextPage: Page | null = null
          if (pageUpdated) {
            const prepared = await call(commands.prepareCanvasPage, pageSummary.id)
            nextContextPage = prepared?.page ?? pageDetail
          } else {
            nextContextPage = pageDetail
          }
          if (Object.keys(translatedOnPage).length > 0 && nextContextPage === pageDetail) {
            nextContextPage = {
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
          if (nextContextPage) {
            contextPages.push(nextContextPage)
            if (contextWindowPages > 0 && contextPages.length > contextWindowPages) {
              contextPages.splice(0, contextPages.length - contextWindowPages)
            }
            translatedChapterPages.push(nextContextPage)
          }
        } catch (err) {
          console.error(`Failed to translate page ${pageSummary.id}:`, err)
        }
      }

      if (project?.name && translatedChapterPages.length > 0) {
        const digest = buildChapterMemoryDigest(
          chapterName,
          translatedChapterPages,
          glossary?.enabled ? glossary.entries : [],
        )
        saveChapterDigest(project.name, digest)
      }

      try {
        const issues = await call(commands.lintGlossary, chapterName)
        useKoharuStore.getState().setChapterQaIssues(chapterName, issues)
      } catch {
        // Non-fatal: manual Verify QA remains available
      }
      if (failedLayerCount > 0) {
        reportError(
          new Error(
            `${failedLayerCount} text bubble(s) in ${chapterName} failed or were blocked during translation.`,
          ),
        )
      }
    } finally {
      if (initialActive) {
        try {
          await call(commands.selectPage, initialActive)
        } catch (error) {
          reportError(error)
        }
      }
      await refresh(projectKey, pagesKey, pageKey)
      setTranslatingChapter(null)
    }
  }

  const submitCreateFolder = async () => {
    const name = newFolderName.trim()
    if (!name) return
    const next = Array.from(new Set([...customFolders, name]))
    persistFolders(next)
    if (selected.length > 0) {
      await Promise.all(
        selected.map((id) => call(commands.setPageChapter, id, name).catch(() => undefined)),
      )
      await refresh(projectKey, pagesKey, pageKey)
    }
    setNewFolderOpen(false)
    setNewFolderName('')
  }

  const openRenameFolder = (folder: string) => {
    setRenamingFolder(folder)
    setRenameFolderValue(folder)
  }

  const submitRenameFolder = async () => {
    const oldName = renamingFolder
    const newName = renameFolderValue.trim()
    if (!oldName || !newName || oldName === newName) {
      setRenamingFolder(null)
      return
    }
    const affected = pages.filter((p) => p.chapter === oldName)
    await Promise.all(affected.map((p) => call(commands.setPageChapter, p.id, newName)))
    const next = customFolders.map((f) => (f === oldName ? newName : f))
    persistFolders(next)
    setRenamingFolder(null)
    await refresh(projectKey, pagesKey, pageKey)
  }

  const closeRename = () => {
    setRenaming(null)
    setRenameValue('')
  }

  const submitRename = () => {
    const page = renaming
    const label = renameValue.trim()
    if (!page || !label || label === page.label) {
      closeRename()
      return
    }
    void call(commands.renamePage, page.id, label)
      .then(() => refresh(projectKey, pagesKey, pageKey))
      .catch(() => undefined)
      .finally(closeRename)
  }

  return (
    <>
      <aside
        ref={railRef}
        tabIndex={-1}
        className='glass-surface flex h-full min-h-0 flex-col bg-[var(--surface-sidebar)] focus:outline-none'
      >
        <header className='flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-1.5 px-2.5 py-1'>
          <div className='flex min-w-0 items-center gap-2'>
            <h2 className='text-[11px] font-semibold'>{t('navigator.pages')}</h2>
            <span className='rounded-full bg-primary/[0.07] px-1.5 py-0.5 text-[9px] text-muted-foreground tabular-nums'>
              {pages.length}
            </span>
          </div>
          <div className='flex items-center gap-1.5'>
            {watchlistEntry ? (
              <Button
                type='button'
                variant='ghost'
                size='xs'
                disabled={watchlistBusy}
                onClick={() => void handleWatchlistAction()}
                className='h-6 gap-1 px-1.5 text-[9px] font-medium text-primary'
              >
                {watchlistBusy ? (
                  <LoaderCircle className='size-3 animate-spin motion-reduce:animate-none' />
                ) : null}
                {watchlistEntry.pendingNewChapterIds.length > 0
                  ? t('navigator.syncNewChapters', {
                      count: watchlistEntry.pendingNewChapterIds.length,
                      defaultValue: `Sync ${watchlistEntry.pendingNewChapterIds.length} New`,
                    })
                  : t('navigator.checkUpdates', 'Check Updates')}
              </Button>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    aria-label={t('navigator.addSource', 'Add Source')}
                    title={t('navigator.addSource', 'Add Source')}
                    className='size-7 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                    onClick={() => setAddSourceOpen(true)}
                  >
                    <Globe className='size-3.5 text-primary' />
                  </Button>
                }
              />
              <TooltipContent>{t('navigator.addSource', 'Add Source')}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-xs'
                    aria-label={t('navigator.newFolder', 'New Chapter Folder')}
                    title={t('navigator.newFolder', 'New Chapter Folder')}
                    className='size-7 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                    onClick={() => {
                      setNewFolderName('')
                      setNewFolderOpen(true)
                    }}
                  >
                    <FolderPlus className='size-3.5' />
                  </Button>
                }
              />
              <TooltipContent>{t('navigator.newFolder', 'New Chapter Folder')}</TooltipContent>
            </Tooltip>
            {selected.length > 1 && (
              <div className='flex items-center gap-1.5'>
                <span
                  role='status'
                  aria-live='polite'
                  className='text-[9px] text-muted-foreground tabular-nums'
                >
                  {t('navigator.selected', { count: selected.length })}
                </span>
                <Button
                  type='button'
                  variant='destructive'
                  size='xs'
                  className='h-5 gap-1 px-1.5 text-[9px]'
                  onClick={handleDeleteSelectedPages}
                  title={t('navigator.deleteSelected', {
                    count: selected.length,
                    defaultValue: `Delete ${selected.length} pages`,
                  })}
                >
                  <Trash2 className='size-2.5' />
                  {t('navigator.delete', 'Delete')}
                </Button>
              </div>
            )}
          </div>
        </header>

        {pages.length > 0 && (
          <div className='border-b px-2 py-1.5'>
            <label className='flex h-6 items-center gap-1.5 rounded-md border border-input bg-background/70 px-1.5'>
              <Search className='size-3 text-muted-foreground' />
              <Input
                value={query}
                aria-label={t('navigator.filter')}
                placeholder={t('navigator.filter')}
                className='h-5 min-w-0 border-0 bg-transparent p-0 text-[11px] shadow-none focus-visible:ring-0 md:text-[11px]'
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
          </div>
        )}

        {pages.length === 0 && chapterGroups.length === 0 ? (
          <div className='flex min-h-0 flex-1 flex-col items-center justify-center px-4 text-center'>
            <p className='text-[11px] font-medium'>{t('navigator.emptyTitle')}</p>
            <p className='mt-1 text-[10px] leading-4 text-muted-foreground'>
              {t('navigator.emptyDescription')}
            </p>
            <div className='mt-3'>
              <PageImportMenu importing={importing} onImport={importPages} />
            </div>
          </div>
        ) : (normalized && visiblePages.length === 0) ||
          (visiblePages.length === 0 && chapterGroups.length === 0) ? (
          <div className='grid flex-1 place-items-center px-4 text-center text-[10px] text-muted-foreground'>
            {t('navigator.noResults')}
          </div>
        ) : (
          chapterGroups.length > 0 ? (
            <ScrollArea
              className='min-h-0 flex-1 overflow-hidden'
              viewportClassName='px-1.5 pt-1.5 pb-4'
            >
              <div className='space-y-2'>
                {chapterGroups.map((group) => {
                  const isCollapsed = collapsedChapters.has(group.name)
                  return (
                    <div
                      key={group.name}
                      className='overflow-hidden rounded-xl border border-border/50 bg-background/50 shadow-xs'
                    >
                      <div
                        className='flex h-8 cursor-pointer select-none items-center justify-between bg-muted/40 px-2 py-1 transition-colors hover:bg-muted/70'
                        onClick={() => toggleChapterCollapse(group.name)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault()
                          if (dragged) {
                            void call(commands.setPageChapter, dragged, group.name)
                              .then(() => refresh(projectKey, pagesKey, pageKey))
                          }
                        }}
                      >
                        <div className='flex min-w-0 items-center gap-1.5'>
                          {isCollapsed ? (
                            <ChevronRight className='size-3.5 shrink-0 text-muted-foreground' />
                          ) : (
                            <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
                          )}
                          {isCollapsed ? (
                            <Folder className='size-3.5 shrink-0 text-muted-foreground' />
                          ) : (
                            <FolderOpen className='size-3.5 shrink-0 text-primary' />
                          )}
                          <span className='truncate text-[11px] font-semibold'>{group.name}</span>
                          <span className='rounded-full bg-primary/[0.08] px-1 text-[8px] font-medium text-muted-foreground tabular-nums'>
                            {group.items.length}
                          </span>
                          {translatingChapter?.name === group.name && (
                            <span
                              role='status'
                              aria-live='polite'
                              className='flex items-center gap-1 text-[9px] font-medium text-primary'
                            >
                              <LoaderCircle className='size-3 animate-spin' />
                              <span>
                                {translatingChapter.current}/{translatingChapter.total}
                              </span>
                            </span>
                          )}
                        </div>
                        <div className='flex items-center gap-0.5' onClick={(e) => e.stopPropagation()}>
                          <ChapterProcessPopover
                            chapterName={group.name}
                            pages={group.items.map((i) => i.page)}
                            disabled={translatingChapter?.name === group.name}
                          />
                          <Button
                            type='button'
                            variant='ghost'
                            size='icon-xs'
                            disabled={
                              group.items.length === 0 ||
                              exportingChapter === group.name ||
                              translatingChapter?.name === group.name
                            }
                            aria-label={t('navigator.exportChapter', 'Export PNG')}
                            title={t('navigator.exportChapter', 'Export Folder PNGs')}
                            className='size-6 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground'
                            onClick={() => handleExportChapter(group.name, 'png')}
                          >
                            {exportingChapter === group.name ? (
                              <LoaderCircle className='size-3 animate-spin text-primary' />
                            ) : (
                              <Download className='size-3' />
                            )}
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  variant='ghost'
                                  size='icon-xs'
                                  aria-label={t('navigator.folderActions', 'Folder actions')}
                                  className='size-6 text-muted-foreground hover:bg-foreground/[0.08]'
                                />
                              }
                            >
                              <MoreHorizontal className='size-3' />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align='end'>
                              <DropdownMenuItem
                                disabled={group.items.length === 0 || preparingChapterAgy !== null}
                                onClick={() => void handlePrepareChapterAgy(group.name)}
                              >
                                <Bot className='size-3.5' />{' '}
                                {t('navigator.prepareChapterAgy', 'AGY Prepare Chapter')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={group.items.length === 0 || translatingChapter !== null}
                                onClick={() => handleTranslateChapter(group.name)}
                              >
                                <Languages className='size-3.5' />{' '}
                                {t('navigator.translateChapter', 'Translate Chapter')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={group.items.length === 0 || translatingChapter !== null}
                                onClick={() => handleAutoProcessChapter(group.name)}
                              >
                                <Play className='size-3.5' />{' '}
                                {t('navigator.autoProcessChapter', 'Auto-Process Chapter')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={group.items.length === 0 || autoFittingChapter !== null}
                                onClick={() => void handleAutoFitChapter(group.name)}
                              >
                                <Sparkles className='size-3.5' />{' '}
                                {t('navigator.autoFitAll', 'Auto-Fit All')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleImportToFolder(group.name, 'files')}>
                                <FilePlus2 className='size-3.5' /> {t('navigator.importFilesToFolder', 'Import files to this folder')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleImportToFolder(group.name, 'folder')}>
                                <FolderOpen className='size-3.5' /> {t('navigator.importFolderToFolder', 'Import folder to this chapter')}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onClick={() => handleExportChapter(group.name, 'png')}>
                                <Download /> {t('navigator.exportPng', 'Export as PNG')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleExportChapter(group.name, 'cbz')}>
                                <Download /> {t('navigator.exportCbz', 'Export as CBZ')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleExportChapter(group.name, 'psd')}>
                                <Download /> {t('navigator.exportPsd', 'Export as PSD')}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onClick={() => openRenameFolder(group.name)}>
                                {t('navigator.renameFolder', 'Rename Folder')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                variant='destructive'
                                onClick={() => setFolderToDelete(group.name)}
                              >
                                <Trash2 /> {t('navigator.deleteFolder', 'Delete Folder')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>

                      {!isCollapsed && (
                        <div
                          className='min-h-8 space-y-1 bg-background/20 p-1'
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault()
                            if (dragged) {
                              void call(commands.setPageChapter, dragged, group.name)
                                .then(() => refresh(projectKey, pagesKey, pageKey))
                            }
                          }}
                        >
                          {group.items.length === 0 ? (
                            <div className='flex flex-col items-center justify-center py-3 text-center'>
                              <p className='text-[9px] text-muted-foreground/60 italic'>
                                {t('navigator.emptyFolder', 'Drop pages here or import')}
                              </p>
                              <div className='mt-1 flex items-center justify-center gap-1'>
                                <Button
                                  type='button'
                                  variant='ghost'
                                  size='xs'
                                  className='h-6 text-[10px] text-primary hover:bg-primary/10'
                                  onClick={() => handleImportToFolder(group.name, 'files')}
                                >
                                  <FilePlus2 className='mr-1 size-3' />
                                  {t('navigator.importFiles', 'Import files')}
                                </Button>
                                <Button
                                  type='button'
                                  variant='ghost'
                                  size='xs'
                                  className='h-6 text-[10px] text-primary hover:bg-primary/10'
                                  onClick={() => handleImportToFolder(group.name, 'folder')}
                                >
                                  <FolderOpen className='mr-1 size-3' />
                                  {t('navigator.importFolder', 'Import folder')}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            group.items.map(({ page, index }) => (
                              <PageItem
                                key={page.id}
                                page={page}
                                active={active === page.id}
                                selected={selected.includes(page.id)}
                                dragged={dragged === page.id}
                                chapterNames={chapterNames}
                                onIntent={active === page.id ? undefined : () => prefetchOnIntent(page.id)}
                                onSelect={(additive, range) => select(index, additive, range)}
                                onDragStart={() => setDragged(page.id)}
                                onDragEnd={() => setDragged(null)}
                                onRename={() => openRename(page)}
                                onSetChapter={() => {
                                  setChapterModalPage(page)
                                  setChapterInput(page.chapter ?? '')
                                }}
                                onDelete={() => deletePage(page.id)}
                                onDrop={() => {
                                  if (dragged && dragged !== page.id) {
                                    void call(commands.movePage, dragged, index)
                                      .then(() => refresh(projectKey, pagesKey))
                                      .catch(() => undefined)
                                  }
                                  setDragged(null)
                                }}
                              />
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}

                {pages.length === 0 && (
                  <div className='mt-3 flex flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-muted/20 p-4 text-center'>
                    <p className='text-[10px] text-muted-foreground'>
                      {t('navigator.emptyFolderHint', 'Folders ready. Import pages to begin.')}
                    </p>
                    <div className='mt-2.5'>
                      <PageImportMenu importing={importing} onImport={importPages} />
                    </div>
                  </div>
                )}

                {unassignedPages.length > 0 && (
                  <div className='mt-2'>
                    <div className='px-2 py-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider'>
                      {t('navigator.unassigned', 'Other Pages')} ({unassignedPages.length})
                    </div>
                    <div className='space-y-1 px-0.5'>
                      {unassignedPages.map(({ page, index }) => (
                        <PageItem
                          key={page.id}
                          page={page}
                          active={active === page.id}
                          selected={selected.includes(page.id)}
                          dragged={dragged === page.id}
                          chapterNames={chapterNames}
                          onIntent={active === page.id ? undefined : () => prefetchOnIntent(page.id)}
                          onSelect={(additive, range) => select(index, additive, range)}
                          onDragStart={() => setDragged(page.id)}
                          onDragEnd={() => setDragged(null)}
                          onRename={() => openRename(page)}
                          onSetChapter={() => {
                            setChapterModalPage(page)
                            setChapterInput(page.chapter ?? '')
                          }}
                          onDelete={() => deletePage(page.id)}
                          onDrop={() => {
                            if (dragged && dragged !== page.id) {
                              void call(commands.movePage, dragged, index)
                                .then(() => refresh(projectKey, pagesKey))
                                .catch(() => undefined)
                            }
                            setDragged(null)
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </ScrollArea>
          ) : (
          <ScrollArea
            className='min-h-0 flex-1 overflow-hidden'
            viewportClassName='px-1.5 pt-1.5 pb-3'
            viewportRef={pageList}
          >
            <div className='relative w-full' style={{ height: pageVirtualizer.getTotalSize() }}>
              {pageVirtualizer.getVirtualItems().map((virtualRow) => {
                const item = visiblePages[virtualRow.index]
                if (!item) return null
                const { page, index } = item
                return (
                  <div
                    key={virtualRow.key}
                    ref={pageVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    className='flow-root absolute top-0 left-0 w-full'
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <PageItem
                      page={page}
                      active={active === page.id}
                      selected={selected.includes(page.id)}
                      dragged={dragged === page.id}
                      onIntent={active === page.id ? undefined : () => prefetchOnIntent(page.id)}
                      onSelect={(additive, range) => select(index, additive, range)}
                      onDragStart={() => setDragged(page.id)}
                      onDragEnd={() => setDragged(null)}
                      onRename={() => openRename(page)}
                      onSetChapter={() => {
                        setChapterModalPage(page)
                        setChapterInput((page as any).chapter ?? '')
                      }}
                      onDelete={() => deletePage(page.id)}
                      onDrop={() => {
                        if (dragged && dragged !== page.id) {
                          void call(commands.movePage, dragged, index)
                            .then(() => refresh(projectKey, pagesKey))
                            .catch(() => undefined)
                        }
                        setDragged(null)
                      }}
                    />
                  </div>
                )
              })}
            </div>
          </ScrollArea>
          )
        )}

        <div
          data-testid='page-rail-footer'
          className='mt-auto flex shrink-0 items-center gap-2 border-t border-border/60 px-2.5 py-2.5'
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className='size-8 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                  aria-label={t('trash.title', 'Project Trash & History')}
                  onClick={() => setTrashOpen(true)}
                >
                  <Trash2 className='size-4' />
                </Button>
              }
            />
            <TooltipContent side='right'>{t('trash.title', 'Project Trash & History')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type='button'
                  variant='ghost'
                  size='icon'
                  className='size-8 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                  aria-label={t('menu.settings')}
                  onClick={() => setSettingsOpen(true)}
                />
              }
            >
              <Settings className='size-4' />
            </TooltipTrigger>
            <TooltipContent side='right'>{t('menu.settings')}</TooltipContent>
          </Tooltip>
          <ResourceMonitor />
        </div>
      </aside>

      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) closeRename()
        }}
      >
        <DialogContent className='sm:max-w-md'>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              submitRename()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('navigator.renameTitle')}</DialogTitle>
              <DialogDescription>{t('navigator.renameDescription')}</DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={renameValue}
              aria-label={t('navigator.pageName')}
              className='mt-4'
              onChange={(event) => setRenameValue(event.currentTarget.value)}
            />
            <DialogFooter className='mt-4'>
              <Button type='button' variant='ghost' onClick={closeRename}>
                {t('common.cancel')}
              </Button>
              <Button type='submit' disabled={!renameValue.trim()}>
                {t('navigator.rename')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={folderToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setFolderToDelete(null)
        }}
      >
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='flex items-center gap-2 text-destructive'>
              <Trash2 className='size-5' />
              {t('navigator.deleteFolderTitle', {
                name: folderToDelete,
                defaultValue: `Delete Chapter Folder "${folderToDelete}"`,
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'navigator.deleteFolderDescription',
                'Choose how you want to delete this chapter folder. Both options will be recorded in Project Trash and can be restored.',
              )}
            </DialogDescription>
          </DialogHeader>

          {folderToDelete && (
            <div className='my-2 space-y-2 rounded-lg border border-border/40 bg-muted/20 p-3 text-xs'>
              <p className='font-medium text-foreground'>
                {t('navigator.folderContains', {
                  count: pages.filter((p) => p.chapter === folderToDelete).length,
                  defaultValue: `This chapter contains ${pages.filter((p) => p.chapter === folderToDelete).length} page(s).`,
                })}
              </p>
            </div>
          )}

          <div className='flex flex-col gap-2 pt-2'>
            <Button
              type='button'
              variant='destructive'
              disabled={deletingFolderInProgress}
              className='w-full justify-start gap-2 h-auto py-2.5 px-3 text-left'
              onClick={() => folderToDelete && void handleDeleteFolderChoice(folderToDelete, true)}
            >
              <Trash2 className='size-4 shrink-0' />
              <div>
                <div className='font-semibold text-xs'>
                  {t('navigator.deleteFolderAndPages', 'Delete Folder and All Pages')}
                </div>
                <div className='text-[10px] opacity-80 font-normal'>
                  {t(
                    'navigator.deleteFolderAndPagesDesc',
                    'Removes the folder and moves all pages inside it to Project Trash.',
                  )}
                </div>
              </div>
            </Button>

            <Button
              type='button'
              variant='outline'
              disabled={deletingFolderInProgress}
              className='w-full justify-start gap-2 h-auto py-2.5 px-3 text-left hover:bg-muted/50'
              onClick={() => folderToDelete && void handleDeleteFolderChoice(folderToDelete, false)}
            >
              <Folder className='size-4 shrink-0 text-amber-500' />
              <div>
                <div className='font-semibold text-xs'>
                  {t('navigator.deleteFolderOnly', 'Delete Folder Only')}
                </div>
                <div className='text-[10px] text-muted-foreground font-normal'>
                  {t(
                    'navigator.deleteFolderOnlyDesc',
                    'Pages will remain safely in the project and become unassigned.',
                  )}
                </div>
              </div>
            </Button>
          </div>

          <DialogFooter className='border-t pt-2'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              disabled={deletingFolderInProgress}
              onClick={() => setFolderToDelete(null)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProjectTrashDialog
        open={trashOpen}
        onOpenChange={setTrashOpen}
        onRestoredFolder={(folderName) => {
          if (!customFolders.includes(folderName)) {
            persistFolders([...customFolders, folderName])
          }
        }}
      />

      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className='sm:max-w-md'>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void submitCreateFolder()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('navigator.createFolderTitle', 'Create Chapter Folder')}</DialogTitle>
              <DialogDescription>
                {t(
                  'navigator.createFolderDesc',
                  'Enter a name for the new chapter or episode folder.',
                )}
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={newFolderName}
              placeholder='Chapter 01'
              aria-label={t('navigator.folderName', 'Folder Name')}
              className='mt-4'
              onChange={(event) => setNewFolderName(event.currentTarget.value)}
            />
            {selected.length > 0 && (
              <p className='mt-2 text-[10px] text-muted-foreground'>
                {t('navigator.moveSelectedHint', {
                  count: selected.length,
                  defaultValue: `${selected.length} selected page(s) will be added to this folder.`,
                })}
              </p>
            )}
            <DialogFooter className='mt-4'>
              <Button type='button' variant='ghost' onClick={() => setNewFolderOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type='submit' disabled={!newFolderName.trim()}>
                {t('common.create', 'Create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={renamingFolder !== null} onOpenChange={(open) => !open && setRenamingFolder(null)}>
        <DialogContent className='sm:max-w-md'>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void submitRenameFolder()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('navigator.renameFolderTitle', 'Rename Folder')}</DialogTitle>
              <DialogDescription>
                {t(
                  'navigator.renameFolderDesc',
                  'Enter a new name for this chapter folder. All pages inside will be updated.',
                )}
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={renameFolderValue}
              aria-label={t('navigator.folderName', 'Folder Name')}
              className='mt-4'
              onChange={(event) => setRenameFolderValue(event.currentTarget.value)}
            />
            <DialogFooter className='mt-4'>
              <Button type='button' variant='ghost' onClick={() => setRenamingFolder(null)}>
                {t('common.cancel')}
              </Button>
              <Button type='submit' disabled={!renameFolderValue.trim()}>
                {t('navigator.rename', 'Rename')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={chapterModalPage !== null}
        onOpenChange={(open) => {
          if (!open) {
            setChapterModalPage(null)
            setChapterInput('')
          }
        }}
      >
        <DialogContent className='sm:max-w-md'>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              submitSetChapter()
            }}
          >
            <DialogHeader>
              <DialogTitle>{t('navigator.setChapterTitle', 'Set Page Chapter')}</DialogTitle>
              <DialogDescription>
                {t(
                  'navigator.setChapterDescription',
                  'Organize this page into a chapter folder (leave empty for none).',
                )}
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={chapterInput}
              placeholder={t('navigator.chapterNamePlaceholder', 'Chapter name (e.g. Chapter 01)')}
              aria-label={t('navigator.chapterName', 'Chapter')}
              className='mt-4'
              onChange={(event) => setChapterInput(event.currentTarget.value)}
            />
            <DialogFooter className='mt-4'>
              <Button
                type='button'
                variant='ghost'
                onClick={() => {
                  setChapterModalPage(null)
                  setChapterInput('')
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button type='submit'>{t('common.save', 'Save')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

function PageImportMenu({
  importing,
  onImport,
}: {
  importing: boolean
  onImport: (source: PageImportSource) => void
}) {
  const { t } = useTranslation()
  const icon = importing ? (
    <LoaderCircle className='size-3.5 animate-spin' />
  ) : (
    <FilePlus2 className='size-3.5' />
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size='sm'
            variant='outline'
            disabled={importing}
            aria-busy={importing}
            className='rounded-lg text-[10px]'
          />
        }
      >
        {icon}
        {importing ? t('navigator.importingAction') : t('navigator.importAction')}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        className='w-auto min-w-20 border border-border/50 p-0.5 shadow-sm ring-0'
      >
        <DropdownMenuItem
          disabled={importing}
          className='min-h-7 gap-1 px-1.5 py-0.5 text-[11px] [&_svg:not([class*="size-"])]:size-3.5'
          onClick={() => onImport('files')}
        >
          <FilePlus2 />
          {t('navigator.importFiles')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={importing}
          className='min-h-7 gap-1 px-1.5 py-0.5 text-[11px] [&_svg:not([class*="size-"])]:size-3.5'
          onClick={() => onImport('folder')}
        >
          <FolderOpen />
          {t('navigator.importFolder')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PageItem({
  page,
  active,
  selected,
  dragged,
  chapterNames,
  onIntent,
  onSelect,
  onDragStart,
  onDragEnd,
  onRename,
  onSetChapter,
  onDelete,
  onDrop,
}: {
  page: PageSummary
  active: boolean
  selected: boolean
  dragged: boolean
  chapterNames?: string[]
  onIntent?: () => void
  onSelect: (additive: boolean, range: boolean) => void
  onDragStart: () => void
  onDragEnd: () => void
  onRename: () => void
  onSetChapter: () => void
  onDelete: () => void
  onDrop: () => void
}) {
  const { t } = useTranslation()

  return (
    <article
      draggable
      data-active={active}
      data-selected={selected}
      className={cn(
        'group grid cursor-default grid-cols-[48px_minmax(0,1fr)] gap-2.5 rounded-xl p-1.5 transition-colors select-none',
        active
          ? 'bg-primary/[0.09] hover:bg-primary/[0.09]'
          : selected
            ? 'bg-foreground/[0.06] hover:bg-foreground/[0.08]'
            : 'hover:bg-foreground/[0.045]',
        dragged && 'opacity-50',
      )}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button,[role="menuitem"]')) return
        onSelect(event.ctrlKey || event.metaKey, event.shiftKey)
      }}
      onDoubleClick={onRename}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        onDrop()
      }}
    >
      <div className='grid h-16 w-12 place-items-center overflow-hidden rounded-lg bg-[var(--surface-well)]'>
        {page.source_asset ? (
          <PageThumbnail
            page={page.id}
            asset={page.source_asset}
            label={page.label}
            active={active}
          />
        ) : (
          <span className='text-[9px] text-muted-foreground'>{t('navigator.noImage')}</span>
        )}
      </div>
      <div className='min-w-0 py-0.5'>
        <div className='flex items-start gap-1'>
          <span className='min-w-0 flex-1 truncate text-[10px] font-medium'>{page.label}</span>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant='ghost'
                  size='icon-xs'
                  aria-label={t('navigator.actionsFor', { page: page.label })}
                  className='-mt-1 shrink-0 opacity-0 shadow-none group-hover:opacity-100 aria-expanded:opacity-100'
                />
              }
            >
              <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuItem onClick={onRename}>{t('navigator.rename')}</DropdownMenuItem>
              <DropdownMenuItem onClick={onSetChapter}>
                {t('navigator.setChapter', 'Set Chapter...')}
              </DropdownMenuItem>
              {chapterNames && chapterNames.length > 0 && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {t('navigator.moveToFolder', 'Move to Folder')}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {chapterNames.map((ch) => (
                      <DropdownMenuItem
                        key={ch}
                        onClick={() => {
                          void call(commands.setPageChapter, page.id, ch)
                            .then(() => refresh(projectKey, pagesKey, pageKey))
                        }}
                      >
                        <Folder className='size-3.5' /> {ch}
                      </DropdownMenuItem>
                    ))}
                    {page.chapter && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => {
                            void call(commands.setPageChapter, page.id, null)
                              .then(() => refresh(projectKey, pagesKey, pageKey))
                          }}
                        >
                          {t('navigator.removeFromFolder', 'Remove from Folder')}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant='destructive' onClick={onDelete}>
                <Trash2 /> {t('navigator.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className='mt-1 flex items-center gap-1.5'>
          {(page as any).chapter && (
            <span className='py-0.2 inline-flex items-center rounded bg-primary/10 px-1 text-[8px] font-medium text-primary'>
              {(page as any).chapter}
            </span>
          )}
          <p className='text-[9px] leading-3.5 text-muted-foreground'>
            {t('navigator.layerCount', { count: page.layer_count })}
          </p>
        </div>
        <p className='mt-1 text-[9px] text-muted-foreground tabular-nums'>
          {page.size.width} × {page.size.height}
        </p>
      </div>
    </article>
  )
}

function PageThumbnail({
  page,
  asset,
  label,
  active,
}: {
  page: string
  asset: string
  label: string
  active: boolean
}) {
  const { t } = useTranslation()
  const [source, setSource] = useState<string | null>(null)
  const [settled, setSettled] = useState(false)
  const currentUrlRef = useRef<string | null>(null)
  const committedUrlRef = useRef<string | null>(null)
  const activePageData = usePage().data
  const projectRevision = useProject().data?.revision ?? null

  useEffect(() => {
    setSettled(false)
    const timeout = window.setTimeout(() => setSettled(true), 100)
    return () => window.clearTimeout(timeout)
  }, [page, asset])

  const preparedCached = useQuery<CanvasPagePreparation | null>({
    queryKey: preparedPageKey(page),
    queryFn: async () =>
      queryClient.getQueryData<CanvasPagePreparation | null>(preparedPageKey(page)) ?? null,
    enabled: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  }).data

  const effectivePrepared = useMemo<CanvasPagePreparation | null>(() => {
    if (active && activePageData?.id === page && projectRevision != null) {
      if (preparedCached?.revision === projectRevision) {
        return { ...preparedCached, page: activePageData }
      }
      if (activePageData.layers.some((layer) => layer.type !== 'artwork')) {
        return {
          page: activePageData,
          revision: preparedCached?.revision ?? projectRevision,
        }
      }
    }
    return preparedCached ?? null
  }, [active, activePageData, page, preparedCached, projectRevision])

  const { signature: visualSignature, hasUnkeyedVisualLayer } = useMemo(
    () => buildVisualLayerSignature(effectivePrepared?.page, { includeText: true }),
    [effectivePrepared?.page],
  )
  const imageRevisionKey = hasUnkeyedVisualLayer ? (effectivePrepared?.revision ?? null) : null

  const thumbnailBlob = useQuery<Blob | null>({
    queryKey: ['thumbnail', page, asset, visualSignature, imageRevisionKey],
    queryFn: async () => {
      if (effectivePrepared?.page && effectivePrepared.revision != null) {
        try {
          const composited = await loadPreparedPageComposite(effectivePrepared, {
            maxDimension: 256,
            includeText: true,
          })
          if (composited) return composited
        } catch {
          // Fall back to raw thumbnail below
        }
      }
      const raw = await call(commands.getThumbnail, page)
      const bytes = toUint8Array(raw as number[] | ArrayBuffer | null | undefined)
      if (!bytes) return null
      const mimeType = detectImageMimeType(bytes) ?? 'image/webp'
      return new Blob([new Uint8Array(bytes)], { type: mimeType })
    },
    enabled: settled,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
    notifyOnChangeProps: ['data'],
  }).data

  useEffect(() => {
    if (thumbnailBlob === undefined) return
    if (
      thumbnailBlob === null ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      currentUrlRef.current = null
      setSource(null)
      return
    }

    let cancelled = false
    const nextUrl = URL.createObjectURL(thumbnailBlob)

    const commit = () => {
      if (cancelled) {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(nextUrl)
        }
        return
      }
      currentUrlRef.current = nextUrl
      setSource(nextUrl)
    }

    if (
      currentUrlRef.current &&
      typeof Image !== 'undefined' &&
      typeof HTMLImageElement !== 'undefined' &&
      typeof HTMLImageElement.prototype.decode === 'function'
    ) {
      const probe = new Image()
      probe.src = nextUrl
      void probe.decode().then(commit, commit)
    } else {
      commit()
    }

    return () => {
      cancelled = true
    }
  }, [thumbnailBlob])

  useEffect(() => {
    const prevUrl = committedUrlRef.current
    committedUrlRef.current = source
    if (
      prevUrl &&
      prevUrl !== source &&
      typeof URL !== 'undefined' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      URL.revokeObjectURL(prevUrl)
    }
  }, [source])

  useEffect(() => {
    return () => {
      const urlToRevoke = committedUrlRef.current ?? currentUrlRef.current
      if (urlToRevoke && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(urlToRevoke)
      }
      committedUrlRef.current = null
      currentUrlRef.current = null
    }
  }, [])

  return (
    <div className='grid size-full place-items-center'>
      {source ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={source} alt={label} draggable={false} className='size-full object-contain' />
      ) : (
        <span className='text-[9px] text-muted-foreground'>{t('common.loading')}</span>
      )}
    </div>
  )
}

function ChapterProcessPopover({
  chapterName,
  pages,
  disabled,
}: {
  chapterName: string
  pages: PageSummary[]
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'root' | 'model' | 'stages' | 'output'>('root')
  const [loadingModels, setLoadingModels] = useState(false)
  const [savingModel, setSavingModel] = useState<string | null>(null)
  const [savingOutput, setSavingOutput] = useState(false)
  const [stages, setStages] = useState<Stage[]>(() => [...pipelineStages])

  const preferences = useKoharuStore((state) => state.preferences)
  const translationModels = useKoharuStore((state) => state.translationModels)
  const jobs = useKoharuStore((state) => state.jobs)
  const running = Object.values(jobs).some((job) => job.state === 'running')

  const model = preferences?.pipeline.translation.model ?? null
  const translation = preferences?.pipeline.translation ?? null
  const providers = preferences?.providers.entries ?? []
  const languages = preferences?.languages ?? []
  const choices = availableModels(model, translationModels, providers)
  const modelLabel =
    choices.find((choice) => model && modelKey(choice) === modelKey(model))?.name ??
    (model ? (model.model ?? t('inference.providerDefault')) : t('inference.noModel'))
  const outputLabel =
    languages.find((language) => language.tag === translation?.target_language)?.name ??
    translation?.target_language ??
    t('inference.notSet')

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    setView('root')
    if (!next) return
    setLoadingModels(true)
    void refreshTranslationModels(true)
      .catch(() => undefined)
      .finally(() => setLoadingModels(false))
  }

  const chooseModel = (next: ModelSelection) => {
    if (!preferences || savingModel) return
    if (model && modelKey(model) === modelKey(next) && model.quantization === next.quantization) {
      setView('root')
      return
    }

    const key = modelKey(next)
    setSavingModel(key)
    const pipeline = {
      ...preferences.pipeline,
      translation: {
        ...preferences.pipeline.translation,
        model: next,
      },
    }
    void savePreferences(pipeline, preferences.providers, preferences.typesetting)
      .then((saved) => {
        receivePreferences(saved)
      })
      .catch(() => undefined)
      .finally(() => setSavingModel(null))
  }

  const saveOutput = (draft: OutputDraft) => {
    if (!preferences || !translation || savingOutput) return
    setSavingOutput(true)
    const pipeline = {
      ...preferences.pipeline,
      translation: {
        ...translation,
        target_language: draft.targetLanguage,
        instructions: draft.instructions || null,
      },
    }
    void savePreferences(pipeline, preferences.providers, preferences.typesetting)
      .then((saved) => {
        receivePreferences(saved)
      })
      .catch(() => undefined)
      .finally(() => setSavingOutput(false))
  }

  const toggleStage = (stage: Stage) => {
    if (stages.includes(stage)) {
      if (stages.length > 1) setStages(stages.filter((candidate) => candidate !== stage))
      return
    }
    setStages(pipelineStages.filter((candidate) => candidate === stage || stages.includes(candidate)))
  }

  const runPipeline = () => {
    if (pages.length === 0) return
    const pageIds = pages.map((p) => p.id)
    const operation =
      stages.length === pipelineStages.length
        ? ({ operation: 'full' } as const)
        : stages.length === 1
          ? ({ operation: 'only', stage: stages[0]! } as const)
          : ({ operation: 'stages', stages } as const)
    void call(commands.process, { scope: 'pages', value: pageIds }, operation).catch(() => undefined)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            disabled={disabled || pages.length === 0 || running}
            aria-label={t('navigator.processFolder', { defaultValue: 'Process folder' })}
            title={t('navigator.processFolder', { defaultValue: 'Process all in folder' })}
            className='size-6 text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground'
            onClick={(e) => e.stopPropagation()}
          >
            <Sparkles className='size-3 text-primary' />
          </Button>
        }
      />

      <PopoverContent
        align='start'
        sideOffset={4}
        className='w-64 min-w-0 gap-0 overflow-hidden rounded-xl border border-border/50 p-1 shadow-sm ring-0'
        onClick={(e) => e.stopPropagation()}
      >
        {view === 'root' && (
          <div className='grid gap-1' aria-label={chapterName}>
            <div className='flex items-center justify-between border-b border-border/60 px-2 py-1'>
              <div className='flex min-w-0 items-center gap-1.5'>
                <Folder className='size-3.5 text-primary' />
                <span className='truncate text-[11px] font-semibold'>{chapterName}</span>
              </div>
              <span className='text-[10px] text-muted-foreground tabular-nums'>
                {pages.length} {pages.length === 1 ? 'page' : 'pages'}
              </span>
            </div>

            <div className='grid gap-0.5'>
              <SelectorRow
                label={t('inference.model')}
                value={modelLabel}
                onClick={() => setView('model')}
              />
              <SelectorRow
                label={t('inference.stages')}
                value={
                  stages.length === 1
                    ? t(`phase.${stages[0]}`)
                    : t('inference.stageCount', { count: stages.length })
                }
                onClick={() => setView('stages')}
              />
              <SelectorRow
                label={t('inference.output')}
                value={outputLabel}
                onClick={() => setView('output')}
              />
            </div>

            <div className='mt-1 border-t border-border/70 pt-1'>
              <Button
                type='button'
                size='sm'
                disabled={pages.length === 0 || running}
                className='h-8 w-full justify-center gap-2 rounded-lg bg-primary/80 text-[11px] hover:bg-primary/90'
                onClick={runPipeline}
              >
                <Play className='size-3 fill-current' />
                <span>{t('navigator.runOnChapter', { defaultValue: 'Process Chapter' })}</span>
              </Button>
            </div>
          </div>
        )}

        {view === 'model' && (
          <ModelPicker
            value={model}
            models={choices}
            providers={providers}
            loading={loadingModels}
            disabled={running}
            busyModel={savingModel}
            onBack={() => setView('root')}
            onSelect={chooseModel}
          />
        )}

        {view === 'stages' && (
          <SelectorPanel title={t('inference.pipelineStages')} onBack={() => setView('root')}>
            <SelectorOption
              value='detection'
              label={t('phase.detection')}
              detail={t('phaseDescription.detection')}
              selected={stages.includes('detection')}
              onSelect={toggleStage}
            />
            <SelectorOption
              value='ocr'
              label={t('phase.ocr')}
              detail={t('phaseDescription.ocr')}
              selected={stages.includes('ocr')}
              onSelect={toggleStage}
            />
            <SelectorOption
              value='translation'
              label={t('phase.translation')}
              detail={t('phaseDescription.translation')}
              selected={stages.includes('translation')}
              onSelect={toggleStage}
            />
            <SelectorOption
              value='inpainting'
              label={t('phase.inpainting')}
              detail={t('phaseDescription.inpainting')}
              selected={stages.includes('inpainting')}
              onSelect={toggleStage}
            />
          </SelectorPanel>
        )}

        {view === 'output' && translation && (
          <OutputPicker
            targetLanguage={translation.target_language}
            instructions={translation.instructions}
            languages={languages}
            disabled={running}
            saving={savingOutput}
            onBack={() => setView('root')}
            onChange={saveOutput}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}
