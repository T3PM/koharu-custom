'use client'

import {
  AlertCircle,
  BookOpen,
  CheckSquare,
  Globe,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { pagesKey, queryClient, useProject } from '@/lib/queries'
import { pipelineOrchestrator } from '@/lib/pipeline/orchestrator'
import {
  downloadChapters,
  formatChapterLabel,
  getDefaultSourceRegistry,
  getDefaultWatchlistStore,
  importChaptersIntoKoharu,
  isLoopbackUrl,
  isSourceError,
  loadMangaDexProxyUrl,
  type DownloadProgress,
  type ImportProgress,
  type SourceChapter,
  type SourceDescriptor,
  type SourceManga,
} from '@/lib/sources'
import { useKoharuStore, type AutomationPresetId } from '@/lib/store'
import type { PageSummary } from '@koharu/bridge/protocol'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'
import { cn } from '@koharu/ui/lib/utils'

const LAST_SOURCE_STORAGE_KEY = 'koharu_last_source_id_v1'
const SEARCH_DEBOUNCE_MS = 250

function loadLastSelectedSourceId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(LAST_SOURCE_STORAGE_KEY)
  } catch {
    return null
  }
}

function saveLastSelectedSourceId(sourceId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(LAST_SOURCE_STORAGE_KEY, sourceId)
  } catch {
    // Best-effort storage write
  }
}

function isCorsOrBlockedSourceError(sourceId: string, error: unknown): boolean {
  if (sourceId !== 'mangadex') return false
  if (isSourceError(error)) {
    if (error.status === 403 || error.status === 429) return true
    if (error.code === 'SOURCE_UNREACHABLE' || error.code === 'HTTP_ERROR') return true
  }
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return (
    msg.includes('403') ||
    msg.includes('cors') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('forbidden') ||
    msg.includes('blocked')
  )
}

function matchesSearchQuery(manga: SourceManga, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  if (manga.title.toLowerCase().includes(q)) return true
  if (manga.author && manga.author.toLowerCase().includes(q)) return true
  if (manga.altTitles?.some((alt) => alt.toLowerCase().includes(q))) return true
  if (manga.description && manga.description.toLowerCase().includes(q)) return true
  return false
}

export function AddSourceDialog() {
  const { t } = useTranslation()
  const open = useKoharuStore((state) => state.addSourceOpen)
  const setOpen = useKoharuStore((state) => state.setAddSourceOpen)
  const activeProject = useProject().data

  const [sources, setSources] = useState<SourceDescriptor[]>([])
  const [selectedSourceId, setSelectedSourceId] = useState<string>('mangadex')
  const [sourceDropdownOpen, setSourceDropdownOpen] = useState(false)

  const [customFormOpen, setCustomFormOpen] = useState(false)
  const [customName, setCustomName] = useState('')
  const [customUrl, setCustomUrl] = useState('')
  const [addingCustomSource, setAddingCustomSource] = useState(false)

  const [proxyFormOpen, setProxyFormOpen] = useState(false)
  const [proxyInput, setProxyInput] = useState(() => loadMangaDexProxyUrl() ?? '')
  const [savingProxy, setSavingProxy] = useState(false)

  const [mangaCatalog, setMangaCatalog] = useState<SourceManga[]>([])
  const [loadingManga, setLoadingManga] = useState(false)
  const [searchingRemote, setSearchingRemote] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedMangaState, setSelectedMangaState] = useState<SourceManga | null>(null)
  const selectedMangaId = selectedMangaState?.id ?? null

  const [chapters, setChapters] = useState<SourceChapter[]>([])
  const [loadingChapters, setLoadingChapters] = useState(false)
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<string>>(new Set())

  const [importing, setImporting] = useState(false)
  const [autoProcessAfterImport, setAutoProcessAfterImport] = useState(false)
  const [autoProcessPreset, setAutoProcessPreset] =
    useState<AutomationPresetId>('full-translate-autofit')
  const [trackInWatchlist, setTrackInWatchlist] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null)
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorIsCorsOrBlocked, setErrorIsCorsOrBlocked] = useState(false)

  const importAbortRef = useRef<AbortController | null>(null)
  const catalogAbortRef = useRef<AbortController | null>(null)
  const searchAbortRef = useRef<AbortController | null>(null)
  const chapterAbortRef = useRef<AbortController | null>(null)
  const customAddAbortRef = useRef<AbortController | null>(null)
  const popularCatalogBySourceRef = useRef<Map<string, SourceManga[]>>(new Map())
  const sourceDropdownRef = useRef<HTMLDivElement | null>(null)
  const customUrlInputRef = useRef<HTMLInputElement | null>(null)
  const failedPhaseRef = useRef<'catalog' | 'chapters' | null>(null)

  const syncSourcesFromRegistry = useCallback(() => {
    const registry = getDefaultSourceRegistry()
    const list = registry.listDescriptors()
    setSources(list)
    setSelectedSourceId((current) => {
      if (list.some((s) => s.id === current)) return current
      return list[0]?.id ?? 'mangadex'
    })
  }, [])

  const loadSourceCatalog = useCallback(
    async (sourceId: string, preloadedCatalog?: SourceManga[]) => {
      catalogAbortRef.current?.abort()
      searchAbortRef.current?.abort()
      chapterAbortRef.current?.abort()
      const controller = new AbortController()
      catalogAbortRef.current = controller

      setErrorMessage(null)
      setErrorIsCorsOrBlocked(false)
      failedPhaseRef.current = null
      setSearchingRemote(false)
      setLoadingChapters(false)
      setSelectedMangaState(null)
      setChapters([])
      setSelectedChapterIds(new Set())

      if (preloadedCatalog) {
        popularCatalogBySourceRef.current.set(sourceId, preloadedCatalog)
        setMangaCatalog(preloadedCatalog)
        setLoadingManga(false)
        saveLastSelectedSourceId(sourceId)
        return
      }

      setLoadingManga(true)
      setMangaCatalog([])

      try {
        const registry = getDefaultSourceRegistry()
        const connector = registry.findConnector(sourceId)
        if (!connector) {
          if (catalogAbortRef.current === controller) {
            setLoadingManga(false)
          }
          return
        }
        const list = await connector.listPopular(controller.signal)
        if (controller.signal.aborted) return
        popularCatalogBySourceRef.current.set(sourceId, list)
        setMangaCatalog(list)
        saveLastSelectedSourceId(sourceId)
      } catch (error) {
        if (controller.signal.aborted) return
        if (isSourceError(error) && error.code === 'CANCELLED') return
        failedPhaseRef.current = 'catalog'
        setErrorIsCorsOrBlocked(isCorsOrBlockedSourceError(sourceId, error))
        setErrorMessage(
          error instanceof Error ? error.message : t('sources.loadFailed', 'Failed to load source catalog.'),
        )
      } finally {
        if (catalogAbortRef.current === controller) {
          catalogAbortRef.current = null
          setLoadingManga(false)
        }
      }
    },
    [t],
  )

  const loadChaptersForManga = useCallback(async (sourceId: string, mangaId: string) => {
    chapterAbortRef.current?.abort()
    const controller = new AbortController()
    chapterAbortRef.current = controller

    setLoadingChapters(true)
    setErrorMessage(null)
    setErrorIsCorsOrBlocked(false)
    failedPhaseRef.current = null
    setChapters([])
    setSelectedChapterIds(new Set())

    try {
      const registry = getDefaultSourceRegistry()
      const connector = registry.getConnector(sourceId)
      const list = await connector.listChapters(mangaId, controller.signal)
      if (controller.signal.aborted) return
      setChapters(list)
    } catch (error) {
      if (controller.signal.aborted) return
      if (isSourceError(error) && error.code === 'CANCELLED') return
      failedPhaseRef.current = 'chapters'
      setErrorIsCorsOrBlocked(isCorsOrBlockedSourceError(sourceId, error))
      setErrorMessage(
        error instanceof Error ? error.message : t('sources.chaptersFailed', 'Failed to load chapters.'),
      )
    } finally {
      if (chapterAbortRef.current === controller) {
        chapterAbortRef.current = null
        setLoadingChapters(false)
      }
    }
  }, [t])

  useEffect(() => {
    if (!open) {
      importAbortRef.current?.abort()
      importAbortRef.current = null
      catalogAbortRef.current?.abort()
      catalogAbortRef.current = null
      searchAbortRef.current?.abort()
      searchAbortRef.current = null
      chapterAbortRef.current?.abort()
      chapterAbortRef.current = null
      customAddAbortRef.current?.abort()
      customAddAbortRef.current = null
      popularCatalogBySourceRef.current.clear()
      failedPhaseRef.current = null
      setErrorMessage(null)
      setErrorIsCorsOrBlocked(false)
      setImporting(false)
      setLoadingManga(false)
      setSearchingRemote(false)
      setLoadingChapters(false)
      setAddingCustomSource(false)
      setDownloadProgress(null)
      setImportProgress(null)
      setSearchQuery('')
      setSelectedMangaState(null)
      setChapters([])
      setSelectedChapterIds(new Set())
      setCustomFormOpen(false)
      setCustomName('')
      setCustomUrl('')
      setProxyFormOpen(false)
      setSourceDropdownOpen(false)
      return
    }

    const registry = getDefaultSourceRegistry()
    const list = registry.listDescriptors()
    setSources(list)
    setProxyInput(loadMangaDexProxyUrl() ?? '')
    const savedSourceId = loadLastSelectedSourceId()
    const initialSourceId =
      savedSourceId && list.some((src) => src.id === savedSourceId)
        ? savedSourceId
        : (list[0]?.id ?? 'mangadex')
    setSelectedSourceId(initialSourceId)
    void loadSourceCatalog(initialSourceId)

    const unsubscribe = registry.subscribe(syncSourcesFromRegistry)
    return () => {
      unsubscribe()
    }
  }, [open, loadSourceCatalog, syncSourcesFromRegistry])

  useEffect(() => {
    if (!sourceDropdownOpen) return
    const handleMouseDown = (event: MouseEvent) => {
      if (
        sourceDropdownRef.current &&
        !sourceDropdownRef.current.contains(event.target as Node)
      ) {
        setSourceDropdownOpen(false)
      }
    }
    window.addEventListener('mousedown', handleMouseDown)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown)
    }
  }, [sourceDropdownOpen])

  useEffect(() => {
    if (!open) return
    const trimmed = searchQuery.trim()
    const cachedPopular = popularCatalogBySourceRef.current.get(selectedSourceId)

    if (!trimmed) {
      searchAbortRef.current?.abort()
      searchAbortRef.current = null
      setSearchingRemote(false)
      if (cachedPopular) {
        setMangaCatalog(cachedPopular)
      }
      return
    }

    const registry = getDefaultSourceRegistry()
    const connector = registry.findConnector(selectedSourceId)
    if (!connector || !connector.capabilities.supportsSearch) {
      return
    }

    const controller = new AbortController()
    searchAbortRef.current?.abort()
    searchAbortRef.current = controller

    const timer = window.setTimeout(() => {
      setSearchingRemote(true)
      void connector
        .searchManga(trimmed, controller.signal)
        .then((remoteResults) => {
          if (controller.signal.aborted) return
          const seen = new Set<string>()
          const merged: SourceManga[] = []
          for (const item of remoteResults) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              merged.push(item)
            }
          }
          for (const item of popularCatalogBySourceRef.current.get(selectedSourceId) ?? []) {
            if (!seen.has(item.id)) {
              seen.add(item.id)
              merged.push(item)
            }
          }
          setMangaCatalog(merged)
        })
        .catch((error) => {
          if (controller.signal.aborted) return
          if (isSourceError(error) && error.code === 'CANCELLED') return
          const popular = popularCatalogBySourceRef.current.get(selectedSourceId) ?? []
          if (popular.length === 0) {
            failedPhaseRef.current = 'catalog'
            setErrorIsCorsOrBlocked(isCorsOrBlockedSourceError(selectedSourceId, error))
            setErrorMessage(
              error instanceof Error
                ? error.message
                : t('sources.loadFailed', 'Failed to load source catalog.'),
            )
          }
        })
        .finally(() => {
          if (searchAbortRef.current === controller) {
            searchAbortRef.current = null
            setSearchingRemote(false)
          }
        })
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, searchQuery, selectedSourceId, t])

  const handleSelectSource = (sourceId: string) => {
    setSourceDropdownOpen(false)
    if (sourceId === selectedSourceId && !errorMessage && mangaCatalog.length > 0) return
    setSearchQuery('')
    setSelectedSourceId(sourceId)
    void loadSourceCatalog(sourceId)
  }

  const handleSelectManga = (manga: SourceManga) => {
    setSelectedMangaState(manga)
    void loadChaptersForManga(selectedSourceId, manga.id)
  }

  const filteredManga = useMemo(() => {
    return mangaCatalog.filter((manga) => matchesSearchQuery(manga, searchQuery))
  }, [mangaCatalog, searchQuery])

  const selectedManga = selectedMangaState

  const handleSaveMangaDexProxy = async (event?: FormEvent) => {
    event?.preventDefault()
    if (savingProxy || importing) return
    setSavingProxy(true)
    setErrorMessage(null)
    try {
      const registry = getDefaultSourceRegistry()
      const trimmed = proxyInput.trim()
      registry.setMangaDexProxyUrl(trimmed || null)
      setProxyFormOpen(false)
      setSelectedSourceId('mangadex')
      await loadSourceCatalog('mangadex')
    } catch (error) {
      setErrorIsCorsOrBlocked(isCorsOrBlockedSourceError('mangadex', error))
      setErrorMessage(
        error instanceof Error ? error.message : t('sources.invalidSource', 'Invalid proxy URL.'),
      )
    } finally {
      setSavingProxy(false)
    }
  }

  const handleAddCustomSource = async (event: FormEvent) => {
    event.preventDefault()
    if (addingCustomSource) return

    setErrorMessage(null)
    setErrorIsCorsOrBlocked(false)
    const trimmedUrl = customUrl.trim()
    const trimmedName = customName.trim() || 'Custom Source'

    customAddAbortRef.current?.abort()
    const controller = new AbortController()
    customAddAbortRef.current = controller

    setAddingCustomSource(true)
    try {
      const registry = getDefaultSourceRegistry()
      const allowLocalhost = isLoopbackUrl(trimmedUrl)
      let preloadedCatalog: SourceManga[] | undefined
      const connector = await registry.addCustomSource({
        name: trimmedName,
        baseUrl: trimmedUrl,
        allowLocalhost,
        verifyReachable: true,
        signal: controller.signal,
        onCatalogLoaded: (catalog) => {
          preloadedCatalog = catalog
        },
      })
      if (controller.signal.aborted) return
      syncSourcesFromRegistry()
      setCustomName('')
      setCustomUrl('')
      setCustomFormOpen(false)
      setSearchQuery('')
      setSelectedSourceId(connector.id)
      await loadSourceCatalog(connector.id, preloadedCatalog)
    } catch (error) {
      if (controller.signal.aborted) return
      if (isSourceError(error) && error.code === 'CANCELLED') return
      setErrorMessage(
        error instanceof Error ? error.message : t('sources.invalidSource', 'Could not add custom source.'),
      )
    } finally {
      if (customAddAbortRef.current === controller) {
        customAddAbortRef.current = null
        setAddingCustomSource(false)
      }
    }
  }

  const handleRemoveCustomSource = (source: SourceDescriptor) => {
    if (source.builtIn) return
    const registry = getDefaultSourceRegistry()
    const removed = registry.removeCustomSource(source.id)
    if (!removed) return
    popularCatalogBySourceRef.current.delete(source.id)
    const nextList = registry.listDescriptors()
    setSources(nextList)
    if (selectedSourceId === source.id) {
      setSearchQuery('')
      const fallbackId = nextList[0]?.id ?? 'mangadex'
      setSelectedSourceId(fallbackId)
      if (loadLastSelectedSourceId() === source.id) {
        saveLastSelectedSourceId(fallbackId)
      }
      void loadSourceCatalog(fallbackId)
    }
  }

  const handleRetryFailed = () => {
    if (failedPhaseRef.current === 'chapters' && selectedMangaId) {
      void loadChaptersForManga(selectedSourceId, selectedMangaId)
      return
    }
    void loadSourceCatalog(selectedSourceId)
  }

  const toggleChapter = (chapterId: string) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev)
      if (next.has(chapterId)) {
        next.delete(chapterId)
      } else {
        next.add(chapterId)
      }
      return next
    })
  }

  const handleSelectAllChapters = () => {
    if (chapters.length === 0) return
    setSelectedChapterIds(new Set(chapters.map((c) => c.id)))
  }

  const handleClearChapters = () => {
    if (selectedChapterIds.size === 0) return
    setSelectedChapterIds(new Set())
  }

  const handleConfirmImport = async () => {
    if (importing || !selectedManga || selectedChapterIds.size === 0) return

    const chosenChapters = chapters.filter((ch) => selectedChapterIds.has(ch.id))
    if (chosenChapters.length === 0) return

    const controller = new AbortController()
    importAbortRef.current = controller

    setImporting(true)
    setErrorMessage(null)
    setErrorIsCorsOrBlocked(false)
    setDownloadProgress(null)
    setImportProgress(null)

    try {
      const registry = getDefaultSourceRegistry()
      const connector = registry.getConnector(selectedSourceId)

      const downloaded = await downloadChapters({
        connector,
        chapters: chosenChapters,
        onProgress: (p) => {
          if (!controller.signal.aborted && importAbortRef.current === controller) {
            setDownloadProgress(p)
          }
        },
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      const mode = activeProject ? 'active-project' : 'new-project'
      const importResult = await importChaptersIntoKoharu({
        manga: selectedManga,
        chapters: downloaded,
        targetProjectName: activeProject?.name ?? selectedManga.title,
        mode,
        onProgress: (p) => {
          if (!controller.signal.aborted && importAbortRef.current === controller) {
            setImportProgress(p)
          }
        },
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      if (trackInWatchlist) {
        const store = getDefaultWatchlistStore()
        const entryId = `${selectedSourceId}:${selectedManga.id}`
        const existing = store.get(entryId)
        const knownLabels: Record<string, string> = { ...existing?.knownChapterLabels }
        for (const entry of downloaded) {
          knownLabels[entry.chapter.id] = formatChapterLabel(entry.chapter)
        }
        const latestPublishedAt =
          [
            existing?.latestPublishedAt,
            ...downloaded.map((d) => d.chapter.publishedAt),
          ]
            .filter((d): d is string => typeof d === 'string' && d.length > 0 && !Number.isNaN(Date.parse(d)))
            .sort((a, b) => Date.parse(a) - Date.parse(b))
            .at(-1) ??
          existing?.latestPublishedAt ??
          null
        store.upsert({
          id: entryId,
          sourceId: selectedSourceId,
          mangaId: selectedManga.id,
          title: selectedManga.title,
          coverUrl: selectedManga.coverUrl ?? existing?.coverUrl,
          linkedProjectName: importResult.projectName,
          linkedProjectPath: importResult.projectPath,
          knownChapterIds: Array.from(
            new Set([
              ...(existing?.knownChapterIds ?? []),
              ...downloaded.map((d) => d.chapter.id),
            ]),
          ),
          knownChapterLabels: knownLabels,
          pendingNewChapterIds: (existing?.pendingNewChapterIds ?? []).filter(
            (id) => !downloaded.some((d) => d.chapter.id === id),
          ),
          lastCheckedAt: new Date().toISOString(),
          latestPublishedAt,
          syncPolicy: existing?.syncPolicy ?? 'manual',
          autoProcessPresetId: autoProcessAfterImport
            ? autoProcessPreset
            : (existing?.autoProcessPresetId ?? null),
        })
      }

      if (autoProcessAfterImport) {
        const importedPages = queryClient.getQueryData<PageSummary[]>(pagesKey) ?? []
        const importedIdSet = new Set(importResult.importedPageIds ?? [])
        let sliceOffset = 0
        const queueInputs = downloaded.map((entry) => {
          const label = formatChapterLabel(entry.chapter)
          const pageCount = entry.pages.length
          const positionalIds = (importResult.importedPageIds ?? []).slice(
            sliceOffset,
            sliceOffset + pageCount,
          )
          sliceOffset += pageCount
          let pageIds: string[]
          if (importedIdSet.size > 0) {
            const matched = importedPages
              .filter((p) => importedIdSet.has(p.id) && p.chapter === label)
              .map((p) => p.id)
            pageIds = matched.length > 0 ? matched : positionalIds
          } else {
            pageIds = importedPages.filter((p) => p.chapter === label).map((p) => p.id)
          }
          return {
            chapterName: label,
            pageIds,
            preset: autoProcessPreset,
          }
        })
        pipelineOrchestrator.enqueue(queueInputs)
      }

      setOpen(false)
    } catch (error) {
      if (controller.signal.aborted || (isSourceError(error) && error.code === 'CANCELLED')) {
        return
      }
      setErrorIsCorsOrBlocked(isCorsOrBlockedSourceError(selectedSourceId, error))
      setErrorMessage(
        error instanceof Error ? error.message : t('sources.importFailed', 'Chapter import failed.'),
      )
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null
        setImporting(false)
        setDownloadProgress(null)
        setImportProgress(null)
      }
    }
  }

  const handleCancelOrClose = useCallback(() => {
    if (importing && importAbortRef.current) {
      importAbortRef.current.abort()
      importAbortRef.current = null
      setImporting(false)
      setDownloadProgress(null)
      setImportProgress(null)
    }
    setOpen(false)
  }, [importing, setOpen])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleCancelOrClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, handleCancelOrClose])

  if (!open) return null

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs'>
      <div
        role='dialog'
        aria-modal='true'
        aria-labelledby='add-source-dialog-title'
        className='flex max-h-[85vh] w-full max-w-3xl flex-col gap-4 overflow-hidden rounded-xl bg-popover p-5 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none'
      >
        <div className='flex flex-col gap-1'>
          <div className='flex items-center justify-between gap-2'>
            <h2 id='add-source-dialog-title' className='flex items-center gap-2 text-base font-semibold'>
              <Globe className='size-4 text-primary' />
              {t('sources.title', 'Add Source & Import Chapters')}
            </h2>
          </div>
          <p className='text-xs text-muted-foreground'>
            {t(
              'sources.description',
              'Browse self-contained manga sources, search titles, and import selected chapters directly into Koharu.',
            )}
          </p>
        </div>

        {errorMessage && (
          <div
            role='alert'
            className='flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive'
          >
            <div className='flex items-start justify-between gap-2'>
              <div className='flex min-w-0 flex-1 items-start gap-2'>
                <AlertCircle className='mt-0.5 size-4 shrink-0' />
                <span className='min-w-0 flex-1 break-words'>{errorMessage}</span>
              </div>
              <div className='flex shrink-0 flex-wrap items-center gap-1'>
                <Button
                  type='button'
                  variant='outline'
                  size='xs'
                  disabled={loadingManga || loadingChapters || importing}
                  className='h-6 gap-1 border-destructive/40 bg-background/80 px-2 text-[11px] text-foreground'
                  onClick={handleRetryFailed}
                >
                  <RefreshCw className='size-3' />
                  {t('sources.retry', 'Retry')}
                </Button>
                <Button
                  type='button'
                  variant='outline'
                  size='xs'
                  disabled={importing}
                  className='h-6 gap-1 border-destructive/40 bg-background/80 px-2 text-[11px] text-foreground'
                  onClick={() => {
                    setProxyFormOpen(false)
                    setCustomFormOpen(true)
                    window.setTimeout(() => customUrlInputRef.current?.focus(), 0)
                  }}
                >
                  <Plus className='size-3' />
                  {t('sources.addCustomFeed', 'Add Custom Feed')}
                </Button>
                {selectedSourceId === 'mangadex' && errorIsCorsOrBlocked && (
                  <Button
                    type='button'
                    variant='outline'
                    size='xs'
                    disabled={importing}
                    className='h-6 border-destructive/40 bg-background/80 px-2 text-[11px] text-foreground'
                    onClick={() => setProxyFormOpen((prev) => !prev)}
                  >
                    {t('sources.configureProxy', 'Configure Proxy')}
                  </Button>
                )}
              </div>
            </div>
            {proxyFormOpen && (
              <form
                onSubmit={(e) => void handleSaveMangaDexProxy(e)}
                className='flex flex-wrap items-center gap-1.5 border-t border-destructive/20 pt-2 text-foreground'
              >
                <Input
                  value={proxyInput}
                  onChange={(e) => setProxyInput(e.target.value)}
                  placeholder='http://127.0.0.1:8787/mangadex'
                  aria-label={t('sources.mangadexProxyLabel', 'MangaDex Proxy URL')}
                  disabled={savingProxy || importing}
                  className='h-7 min-w-52 flex-1 bg-background text-xs'
                />
                <Button
                  type='submit'
                  size='xs'
                  disabled={savingProxy || importing}
                  className='h-7 px-2.5 text-[11px]'
                >
                  {savingProxy && <LoaderCircle className='mr-1 size-3 animate-spin' />}
                  {t('sources.saveProxy', 'Save Proxy')}
                </Button>
              </form>
            )}
          </div>
        )}

        <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3'>
          <div className='flex flex-wrap items-center gap-2'>
            <div ref={sourceDropdownRef} className='relative'>
              <Button
                type='button'
                variant='outline'
                size='sm'
                role='combobox'
                aria-label={t('sources.selectSource', 'Source')}
                aria-expanded={sourceDropdownOpen}
                disabled={importing}
                className='h-8 gap-1.5 text-xs'
                onClick={() => setSourceDropdownOpen((prev) => !prev)}
              >
                <Globe className='size-3.5 text-primary' />
                <span>{t('sources.selectSource', 'Source')}</span>
              </Button>
              {sourceDropdownOpen && (
                <div
                  role='listbox'
                  aria-label={t('sources.availableSources', 'Available sources')}
                  className='absolute top-9 left-0 z-50 min-w-48 rounded-lg border border-border bg-popover p-1 shadow-md'
                >
                  {sources.map((src) => (
                    <button
                      key={src.id}
                      type='button'
                      role='option'
                      aria-selected={src.id === selectedSourceId}
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent',
                        src.id === selectedSourceId && 'bg-accent/60 font-medium',
                      )}
                      onClick={() => handleSelectSource(src.id)}
                    >
                      <span className='truncate'>{src.name}</span>
                      <span className='ml-2 text-[10px] text-muted-foreground'>
                        {src.builtIn ? t('sources.builtIn', 'Built-in') : t('sources.custom', 'Custom')}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className='flex flex-wrap items-center gap-1'>
              {sources.map((src) => (
                <div
                  key={src.id}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]',
                    src.id === selectedSourceId
                      ? 'border-primary/40 bg-primary/10 text-foreground'
                      : 'border-border/60 bg-muted/40 text-muted-foreground',
                  )}
                >
                  <button
                    type='button'
                    disabled={importing}
                    className='truncate font-medium hover:underline'
                    onClick={() => handleSelectSource(src.id)}
                  >
                    {src.name}
                  </button>
                  {!src.builtIn && (
                    <button
                      type='button'
                      disabled={importing}
                      aria-label={`Remove ${src.name}`}
                      title={`Remove ${src.name}`}
                      className='ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive'
                      onClick={() => handleRemoveCustomSource(src)}
                    >
                      <Trash2 className='size-3' />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={importing || customFormOpen}
            className='h-8 gap-1.5 text-xs'
            onClick={() => setCustomFormOpen(true)}
          >
            <Plus className='size-3.5' />
            {t('sources.addCustomSource', 'Add Custom Source')}
          </Button>
        </div>

        {customFormOpen && (
          <form
            onSubmit={handleAddCustomSource}
            className='grid gap-2.5 rounded-xl border border-border/70 bg-muted/25 p-3 sm:grid-cols-[1fr_1.6fr_auto]'
          >
            <div>
              <label htmlFor='custom-source-name' className='mb-1 block text-[10px] font-medium'>
                {t('sources.customNameLabel', 'Source Name')}
              </label>
              <Input
                id='custom-source-name'
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder={t('sources.customNamePlaceholder', 'Custom source name')}
                aria-label={t('sources.customNameLabel', 'Source Name')}
                disabled={addingCustomSource || importing}
                className='h-8 text-xs'
              />
            </div>
            <div>
              <label htmlFor='custom-source-url' className='mb-1 block text-[10px] font-medium'>
                {t('sources.customUrlLabel', 'Feed URL')}
              </label>
              <Input
                ref={customUrlInputRef}
                id='custom-source-url'
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder='https://example.com/feed.json'
                aria-label={t('sources.customUrlLabel', 'Feed URL')}
                disabled={addingCustomSource || importing}
                className='h-8 text-xs'
              />
            </div>
            <div className='flex items-end gap-1.5'>
              <Button
                type='submit'
                size='sm'
                disabled={addingCustomSource || importing}
                className='h-8 text-xs'
              >
                {addingCustomSource ? (
                  <LoaderCircle className='size-3.5 animate-spin' />
                ) : (
                  <Plus className='size-3.5' />
                )}
                {t('sources.saveSource', 'Save Source')}
              </Button>
            </div>
          </form>
        )}

        <div className='relative flex items-center'>
          <Search className='pointer-events-none absolute left-3 size-3.5 text-muted-foreground' />
          <Input
            type='search'
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('sources.searchPlaceholder', 'Search manga title, alt title, or author…')}
            aria-label={t('sources.searchLabel', 'Search manga')}
            disabled={importing}
            className='h-9 pr-8 pl-9 text-xs'
          />
          {searchQuery && (
            <button
              type='button'
              aria-label={t('common.clearSearch', 'Clear search')}
              className='absolute right-2.5 rounded p-0.5 text-muted-foreground hover:text-foreground'
              onClick={() => setSearchQuery('')}
            >
              <X className='size-3.5' />
            </button>
          )}
        </div>

        <div className='grid min-h-[280px] flex-1 gap-3 overflow-hidden md:grid-cols-2'>
          <section className='flex min-h-[240px] flex-col overflow-hidden rounded-xl border border-border/70 bg-background/60'>
            <header className='flex h-8 shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-3 text-[11px] font-semibold'>
              <span className='flex items-center gap-1.5'>
                <BookOpen className='size-3.5 text-primary' />
                {t('sources.mangaCatalog', 'Manga Titles')}
              </span>
              <span className='inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums'>
                {searchingRemote && <LoaderCircle className='size-2.5 animate-spin text-primary' />}
                {filteredManga.length}
              </span>
            </header>

            <div className='min-h-0 flex-1 overflow-y-auto p-1.5'>
              {loadingManga ? (
                <div className='flex h-44 items-center justify-center gap-2 text-xs text-muted-foreground'>
                  <LoaderCircle className='size-4 animate-spin text-primary' />
                  <span>{t('common.loading', 'Loading…')}</span>
                </div>
              ) : filteredManga.length === 0 ? (
                <div className='flex h-44 flex-col items-center justify-center px-4 text-center text-xs text-muted-foreground'>
                  <p>{t('sources.noResults', 'No manga matches found.')}</p>
                </div>
              ) : (
                <div role='listbox' aria-label={t('sources.mangaList', 'Manga results')} className='space-y-1'>
                  {filteredManga.map((manga) => {
                    const isSelected = manga.id === selectedMangaId
                    return (
                      <button
                        key={manga.id}
                        type='button'
                        role='option'
                        aria-selected={isSelected}
                        disabled={importing}
                        onClick={() => handleSelectManga(manga)}
                        className={cn(
                          'flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors',
                          isSelected
                            ? 'border-primary/50 bg-primary/10 text-foreground'
                            : 'border-transparent hover:bg-muted/60',
                        )}
                      >
                        <div className='flex items-center justify-between gap-2'>
                          <span className='truncate text-xs font-semibold'>{manga.title}</span>
                          {manga.author && (
                            <span className='shrink-0 text-[10px] text-muted-foreground'>
                              {manga.author}
                            </span>
                          )}
                        </div>
                        {manga.altTitles && manga.altTitles.length > 0 && (
                          <span className='truncate text-[10px] text-muted-foreground'>
                            {manga.altTitles.join(' · ')}
                          </span>
                        )}
                        {manga.description && (
                          <span className='line-clamp-1 text-[10px] text-muted-foreground/80'>
                            {manga.description}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </section>

          <section className='flex min-h-[240px] flex-col overflow-hidden rounded-xl border border-border/70 bg-background/60'>
            <header className='flex h-8 shrink-0 items-center justify-between border-b border-border/60 bg-muted/30 px-3 text-[11px] font-semibold'>
              <span className='truncate'>
                {selectedManga
                  ? `${t('sources.chapters', 'Chapters')} (${chapters.length})`
                  : t('sources.chapters', 'Chapters')}
              </span>
              <div className='flex items-center gap-1'>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  disabled={!selectedManga || chapters.length === 0 || importing}
                  className='h-6 px-2 text-[10px]'
                  onClick={handleSelectAllChapters}
                >
                  <CheckSquare className='mr-1 size-3' />
                  {t('sources.selectAll', 'Select All')}
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  disabled={!selectedManga || selectedChapterIds.size === 0 || importing}
                  className='h-6 px-2 text-[10px]'
                  onClick={handleClearChapters}
                >
                  <Square className='mr-1 size-3' />
                  {t('sources.clearSelection', 'Clear')}
                </Button>
              </div>
            </header>

            <div className='min-h-0 flex-1 overflow-y-auto p-1.5'>
              {!selectedManga ? (
                <div className='flex h-44 items-center justify-center px-4 text-center text-xs text-muted-foreground'>
                  {t('sources.selectMangaPrompt', 'Select a manga title to inspect its chapters.')}
                </div>
              ) : loadingChapters ? (
                <div className='flex h-44 items-center justify-center gap-2 text-xs text-muted-foreground'>
                  <LoaderCircle className='size-4 animate-spin text-primary' />
                  <span>{t('common.loading', 'Loading…')}</span>
                </div>
              ) : chapters.length === 0 ? (
                <div className='flex h-44 items-center justify-center px-4 text-center text-xs text-muted-foreground'>
                  {t('sources.noChapters', 'No chapters available for this title.')}
                </div>
              ) : (
                <div className='space-y-1'>
                  {chapters.map((chapter) => {
                    const checked = selectedChapterIds.has(chapter.id)
                    const label = formatChapterLabel(chapter)
                    return (
                      <label
                        key={chapter.id}
                        className={cn(
                          'flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors',
                          checked
                            ? 'border-primary/40 bg-primary/10'
                            : 'border-transparent hover:bg-muted/50',
                        )}
                      >
                        <input
                          type='checkbox'
                          checked={checked}
                          disabled={importing}
                          onChange={() => toggleChapter(chapter.id)}
                          aria-label={label}
                          className='size-3.5 rounded border-input accent-primary'
                        />
                        <div className='min-w-0 flex-1'>
                          <div className='truncate font-medium'>{label}</div>
                          <div className='flex items-center gap-2 text-[10px] text-muted-foreground'>
                            <span className='uppercase'>{chapter.language}</span>
                            {chapter.pageCount !== undefined && (
                              <span>{chapter.pageCount} pages</span>
                            )}
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>
          </section>
        </div>

        {(downloadProgress || importProgress) && (
          <div
            role='status'
            aria-live='polite'
            className='flex items-center justify-between rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs'
          >
            <div className='flex items-center gap-2'>
              <LoaderCircle className='size-3.5 animate-spin text-primary' />
              <span>
                {importProgress
                  ? `${t('sources.importingPhase', 'Importing pages')}: ${importProgress.completedPages}/${importProgress.totalPages}`
                  : downloadProgress
                    ? `${t('sources.downloadingPhase', 'Downloading pages')}: ${downloadProgress.completedPages}/${downloadProgress.totalPages}`
                    : t('common.loading', 'Loading…')}
              </span>
            </div>
          </div>
        )}

        <div className='flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3'>
          <div className='flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground'>
            <span>
              {selectedChapterIds.size > 0
                ? t('sources.selectedChaptersCount', {
                    count: selectedChapterIds.size,
                    defaultValue: `${selectedChapterIds.size} chapter(s) selected`,
                  })
                : t('sources.noChaptersSelected', 'Select one or more chapters to import')}
            </span>
            <button
              type='button'
              role='switch'
              aria-checked={trackInWatchlist}
              disabled={importing}
              onClick={() => setTrackInWatchlist((prev) => !prev)}
              className='flex cursor-pointer items-center gap-1.5 text-foreground disabled:opacity-50'
            >
              <span
                className={cn(
                  'inline-flex size-3.5 items-center justify-center rounded border border-border',
                  trackInWatchlist ? 'bg-primary text-primary-foreground' : 'bg-background',
                )}
              >
                {trackInWatchlist ? '✓' : ''}
              </span>
              <span>{t('sources.trackInWatchlist', 'Track in Watchlist')}</span>
            </button>
            <button
              type='button'
              role='switch'
              aria-checked={autoProcessAfterImport}
              disabled={importing}
              onClick={() => setAutoProcessAfterImport((prev) => !prev)}
              className='flex cursor-pointer items-center gap-1.5 text-foreground disabled:opacity-50'
            >
              <span
                className={cn(
                  'inline-flex size-3.5 items-center justify-center rounded border border-border',
                  autoProcessAfterImport ? 'bg-primary text-primary-foreground' : 'bg-background',
                )}
              >
                {autoProcessAfterImport ? '✓' : ''}
              </span>
              <span>{t('sources.autoProcessAfterImport', 'Auto-process after import')}</span>
            </button>
            {autoProcessAfterImport ? (
              <select
                aria-label={t('sources.autoProcessPreset', 'Auto-process preset')}
                value={autoProcessPreset}
                disabled={importing}
                onChange={(e) =>
                  setAutoProcessPreset(e.currentTarget.value as AutomationPresetId)
                }
                className='h-6 rounded border border-input bg-background px-1.5 text-[10px] text-foreground'
              >
                <option value='full-translate-autofit'>
                  {t('sources.presetFullTranslateAutofit', 'Full Translate + Auto-Fit')}
                </option>
                <option value='ocr-inpaint'>
                  {t('sources.presetOcrInpaint', 'OCR + Inpaint Only')}
                </option>
              </select>
            ) : null}
          </div>
          <div className='flex items-center gap-2'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              onClick={handleCancelOrClose}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              disabled={importing || !selectedManga || selectedChapterIds.size === 0}
              onClick={() => void handleConfirmImport()}
            >
              {importing && <LoaderCircle className='mr-1.5 size-3.5 animate-spin' />}
              {t('sources.importSelected', 'Import Selected Chapters')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
