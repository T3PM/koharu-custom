'use client'

import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CanvasCommandBar } from '@/components/editor/CanvasCommandBar'
import { call, invoke, reportError } from '@/lib/backend'
import { isTextLayer } from '@/lib/document'
import { loadGlossarySettings } from '@/lib/glossary'
import { computeChapterAutoFitUpdates } from '@/lib/pipeline/orchestrator'
import {
  clearLastInternalSwitchedPageId,
  clearProofreadAnchorPageId,
  getCachedPreparedPage,
  getLastInternalSwitchedPageId,
  isInternalProofreadPageSwitch,
  proofreadCommitQueue,
} from '@/lib/proofread-commits'
import {
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
  refresh,
  useGlossary,
  usePage,
  usePages,
  useProject,
} from '@/lib/queries'
import { getPreviousChapterDigest, saveChapterDigest } from '@/lib/series-memory'
import { selectActiveQaIssues, useKoharuStore } from '@/lib/store'
import { replaceTextOccurrences, scanPagesTextMatches } from '@/lib/text-search'
import {
  buildChapterMemoryDigest,
  loadTranslationSettings,
  resolveSpeakerName,
  sortTextLayersInReadingOrder,
} from '@/lib/translation'
import { translatePageWithEngine } from '@/lib/translation-batch'
import {
  hydrateTranslationMemory,
  lookupTranslationMemory,
  recordApprovedTranslation,
  resolveSeriesScopeKey,
} from '@/lib/translation-memory'
import {
  commands,
  type BalloonShape,
  type CanvasPagePreparation,
  type EntityId,
  type GlossaryLintIssue,
  type Layer,
  type Page,
  type PageSummary,
  type ProjectInfo,
} from '@koharu/bridge/protocol'
import { Badge } from '@koharu/ui/components/badge'
import { Button } from '@koharu/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@koharu/ui/components/dropdown-menu'
import { Input } from '@koharu/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@koharu/ui/components/select'
import { Switch } from '@koharu/ui/components/switch'
import { Textarea } from '@koharu/ui/components/textarea'
import { toast } from '@koharu/ui/components/toast'
import { cn } from '@koharu/ui/lib/utils'

type TextLayer = Extract<Layer, { type: 'text' }>
type ScopeFilter = 'page' | 'chapter'
type StatusFilter = 'all' | 'untranslated' | 'qa' | 'tm'

interface ProofreadRow {
  pageId: EntityId
  pageLabel: string
  index: number
  layerId: EntityId
  source: string
  translation: string
  speaker: string | null
  speakerName: string | null
  balloonShape: BalloonShape | null
  page: Page
  layer: TextLayer
}

const BALLOON_SHAPE_OPTIONS: ReadonlyArray<{
  value: BalloonShape | 'none'
  labelKey: string
  fallback: string
}> = [
  { value: 'normal_speech', labelKey: 'inspector.shapes.normalSpeech', fallback: 'Normal Speech' },
  { value: 'shout', labelKey: 'inspector.shapes.shout', fallback: 'Shout / Jagged' },
  { value: 'thought', labelKey: 'inspector.shapes.thought', fallback: 'Thought / Cloud' },
  { value: 'whisper', labelKey: 'inspector.shapes.whisper', fallback: 'Whisper' },
  { value: 'narration', labelKey: 'inspector.shapes.narration', fallback: 'Narration Box' },
  { value: 'none', labelKey: 'proofread.shapeNone', fallback: 'None' },
]

function resolveChapterSummaryForScope(
  pages: readonly PageSummary[],
  scopePageId: EntityId | null,
  fallbackPageId: EntityId | null,
): PageSummary | null {
  if (scopePageId) {
    const found = pages.find((p) => p.id === scopePageId)
    if (found) return found
  }
  if (fallbackPageId) {
    return pages.find((p) => p.id === fallbackPageId) ?? null
  }
  return pages[0] ?? null
}

function TranslationDraftCell({
  value,
  ariaLabel,
  placeholder,
  disabled,
  onCommit,
}: {
  value: string
  ariaLabel: string
  placeholder: string
  disabled?: boolean
  onCommit: (nextValue: string) => void
}) {
  const [draft, setDraft] = useState(value)
  // Track last committed value synchronously to prevent double-commit
  // when Ctrl+Enter fires onBlur immediately after.
  const lastCommittedRef = useRef(value)

  useEffect(() => {
    setDraft(value)
    lastCommittedRef.current = value
  }, [value])

  const commitIfChanged = (currentDraft: string) => {
    if (currentDraft !== lastCommittedRef.current) {
      lastCommittedRef.current = currentDraft
      onCommit(currentDraft)
    }
  }

  return (
    <Textarea
      aria-label={ariaLabel}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      rows={2}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => commitIfChanged(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault()
          commitIfChanged(draft)
        }
      }}
      className='min-h-11 w-full resize-y bg-background/80 px-2 py-1 text-xs leading-relaxed'
    />
  )
}

export function ProofreadTable() {
  const { t } = useTranslation()
  const project = useProject().data
  const projectName = project?.name
  const projectActivePage = project?.active_page
  const activePage = usePage().data
  const activePageId = activePage?.id
  const rawPages = usePages().data
  const pages = useMemo(() => rawPages ?? [], [rawPages])
  const glossary = useGlossary(projectName).data
  const rawGlossaryEntries = glossary?.entries
  const glossaryEntries = useMemo(() => rawGlossaryEntries ?? [], [rawGlossaryEntries])
  const preferences = useKoharuStore((state) => state.preferences)
  const typesettingConfig = preferences?.typesetting
  const visionPref = preferences?.pipeline?.translation?.generation?.vision
  const contextWindowPref = preferences?.pipeline?.translation?.context_window_pages
  const proofreadAutoFitOnEdit = useKoharuStore((state) => state.proofreadAutoFitOnEdit)
  const setProofreadAutoFitOnEdit = useKoharuStore((state) => state.setProofreadAutoFitOnEdit)
  const tmReusedLayers = useKoharuStore((state) => state.tmReusedLayers)
  const approvedTranslationLayers = useKoharuStore((state) => state.approvedTranslationLayers)
  const chapterQaIssues = useKoharuStore((state) => state.chapterQaIssues)
  const manualQaIssues = useKoharuStore((state) => state.manualQaIssues)
  const qaLastUpdatedSource = useKoharuStore((state) => state.qaLastUpdatedSource)
  const markLayersApproved = useKoharuStore((state) => state.markLayersApproved)
  const clearLayerApproved = useKoharuStore((state) => state.clearLayerApproved)
  const markTmReusedLayers = useKoharuStore((state) => state.markTmReusedLayers)
  const clearTmReusedLayers = useKoharuStore((state) => state.clearTmReusedLayers)
  const setChapterQaIssues = useKoharuStore((state) => state.setChapterQaIssues)
  const setManualQaIssues = useKoharuStore((state) => state.setManualQaIssues)
  const setWorkspaceMode = useKoharuStore((state) => state.setWorkspaceMode)
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const canvasPage = useKoharuStore((state) => state.canvasPage)
  const selectPages = useKoharuStore((state) => state.selectPages)
  const selectLayers = useKoharuStore((state) => state.selectLayers)

  // Decoupled from background Tauri `selectPage` churn so `This Page` stays anchored during off-page edits,
  // while still following explicit external page switches (e.g. from PageRail).
  const [proofreadScopePageId, setProofreadScopePageId] = useState<EntityId | null>(
    () => projectActivePage ?? activePageId ?? selectedPages[0] ?? null,
  )
  const scopeProjectRef = useRef<string | undefined>(projectName)
  const selectedPagesKey = selectedPages.join('|')
  const prevSelectedPagesKeyRef = useRef<string>(selectedPagesKey)
  const prevExternalPageRef = useRef<EntityId | null>(
    projectActivePage ?? activePageId ?? canvasPage ?? null,
  )

  useEffect(() => {
    clearLastInternalSwitchedPageId()
    return () => {
      clearLastInternalSwitchedPageId()
    }
  }, [])

  useEffect(() => {
    const projectChanged = scopeProjectRef.current !== projectName
    scopeProjectRef.current = projectName
    if (projectChanged) {
      clearLastInternalSwitchedPageId()
      const nextId = projectActivePage ?? activePageId ?? selectedPages[0] ?? null
      prevSelectedPagesKeyRef.current = selectedPagesKey
      prevExternalPageRef.current = nextId
      setProofreadScopePageId(nextId)
      return
    }

    if (selectedPagesKey !== prevSelectedPagesKeyRef.current) {
      prevSelectedPagesKeyRef.current = selectedPagesKey
      if (selectedPages.length > 0 && !isInternalProofreadPageSwitch()) {
        clearLastInternalSwitchedPageId()
        const picked = selectedPages[0]!
        prevExternalPageRef.current = picked
        setProofreadScopePageId(picked)
        return
      }
    }

    const externalCandidate = projectActivePage ?? activePageId ?? canvasPage ?? null
    if (externalCandidate && externalCandidate !== prevExternalPageRef.current) {
      prevExternalPageRef.current = externalCandidate
      if (
        !isInternalProofreadPageSwitch() &&
        externalCandidate !== getLastInternalSwitchedPageId()
      ) {
        setProofreadScopePageId(externalCandidate)
        return
      }
    }

    if (!proofreadScopePageId) {
      const candidate = projectActivePage ?? activePageId ?? selectedPages[0] ?? null
      if (candidate) setProofreadScopePageId(candidate)
      return
    }
    if (pages.length > 0 && !pages.some((p) => p.id === proofreadScopePageId)) {
      setProofreadScopePageId(projectActivePage ?? activePageId ?? pages[0]?.id ?? null)
    }
  }, [
    activePageId,
    canvasPage,
    pages,
    projectActivePage,
    projectName,
    proofreadScopePageId,
    selectedPages,
    selectedPagesKey,
  ])

  const scopeSummary = useMemo(
    () =>
      resolveChapterSummaryForScope(
        pages,
        proofreadScopePageId,
        activePageId ?? projectActivePage ?? null,
      ),
    [activePageId, pages, projectActivePage, proofreadScopePageId],
  )
  const activeChapter = scopeSummary?.chapter ?? null
  const chapterPages = useMemo(
    () => pages.filter((p) => (p.chapter ?? null) === activeChapter),
    [activeChapter, pages],
  )

  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>(() =>
    chapterPages.length > 1 ? 'chapter' : 'page',
  )
  const userToggledScopeRef = useRef(false)

  useEffect(() => {
    if (!userToggledScopeRef.current) {
      setScopeFilter(chapterPages.length > 1 ? 'chapter' : 'page')
    }
  }, [chapterPages.length, activeChapter, projectName])

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)

  const [loadedPages, setLoadedPages] = useState<Record<EntityId, Page>>({})
  const [loadingPages, setLoadingPages] = useState(false)
  const [busyChapterAction, setBusyChapterAction] = useState<string | null>(null)
  const [busyRows, setBusyRows] = useState<Record<EntityId, boolean>>({})
  const [tmVersion, setTmVersion] = useState(0)
  const qaDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const translationSettings = loadTranslationSettings()
  const targetLanguage =
    translationSettings.targetLanguage ||
    preferences?.pipeline?.translation?.target_language ||
    'en'
  const seriesScope = useMemo(
    () => resolveSeriesScopeKey(projectName, targetLanguage),
    [projectName, targetLanguage],
  )

  useEffect(() => {
    let cancelled = false
    void hydrateTranslationMemory(seriesScope).then(() => {
      if (!cancelled) setTmVersion((v) => v + 1)
    })
    return () => {
      cancelled = true
    }
  }, [seriesScope])

  useEffect(() => {
    return () => {
      if (qaDebounceRef.current) {
        clearTimeout(qaDebounceRef.current)
        qaDebounceRef.current = null
      }
    }
  }, [])

  const syncLoadedPage = useCallback((updatedPage: Page | null | undefined) => {
    if (!updatedPage) return
    setLoadedPages((prev) => ({ ...prev, [updatedPage.id]: updatedPage }))
  }, [])

  useEffect(() => {
    let cancelled = false
    if (chapterPages.length === 0) {
      setLoadedPages({})
      setLoadingPages(false)
      return
    }

    const loadAll = async () => {
      const initial: Record<EntityId, Page> = {}
      const missing: PageSummary[] = []
      for (const summary of chapterPages) {
        const cached = getCachedPreparedPage(summary.id)
        if (cached) {
          initial[summary.id] = cached
        } else {
          missing.push(summary)
        }
      }
      if (!cancelled && Object.keys(initial).length > 0) {
        setLoadedPages((prev) => ({ ...prev, ...initial }))
      }
      if (missing.length === 0) {
        setLoadingPages(false)
        return
      }

      setLoadingPages(true)
      try {
        for (const summary of missing) {
          if (cancelled) return
          try {
            const prep = await invoke(commands.prepareCanvasPage, summary.id)
            if (cancelled) return
            if (prep?.page) {
              queryClient.setQueryData<CanvasPagePreparation>(preparedPageKey(summary.id), prep)
              setLoadedPages((prev) => ({ ...prev, [summary.id]: prep.page }))
            }
          } catch {
            // Skip unreadable page without interrupting the rest of the chapter
          }
        }
      } finally {
        if (!cancelled) setLoadingPages(false)
      }
    }

    void loadAll()
    return () => {
      cancelled = true
    }
  }, [chapterPages, projectName])

  const loadPageForSearch = useCallback(async (pageId: EntityId): Promise<Page | null> => {
    const cached = getCachedPreparedPage(pageId)
    if (cached) return cached
    try {
      const prep = await invoke(commands.prepareCanvasPage, pageId)
      if (prep?.page) {
        queryClient.setQueryData<CanvasPagePreparation>(preparedPageKey(pageId), prep)
        syncLoadedPage(prep.page)
        return prep.page
      }
    } catch {
      return null
    }
    return null
  }, [syncLoadedPage])

  const activeQaIssues = useMemo(
    () =>
      selectActiveQaIssues(
        { chapterQaIssues, manualQaIssues, qaLastUpdatedSource },
        activeChapter,
      ) ?? [],
    [activeChapter, chapterQaIssues, manualQaIssues, qaLastUpdatedSource],
  )

  const qaIssuesByLayer = useMemo(() => {
    const map = new Map<EntityId, GlossaryLintIssue[]>()
    for (const issue of activeQaIssues) {
      const existing = map.get(issue.layerId)
      if (existing) existing.push(issue)
      else map.set(issue.layerId, [issue])
    }
    return map
  }, [activeQaIssues])

  const personEntries = useMemo(
    () => glossaryEntries.filter((entry) => entry.kind === 'person'),
    [glossaryEntries],
  )

  const runQaLint = useCallback(async () => {
    const chapterArg = activeChapter?.trim() ? activeChapter : null
    const issues = await call(commands.lintGlossary, chapterArg)
    if (chapterArg) {
      setChapterQaIssues(chapterArg, issues)
    } else {
      setManualQaIssues(issues)
    }
    return issues
  }, [activeChapter, setChapterQaIssues, setManualQaIssues])

  const scheduleSpeakerQaLint = useCallback(() => {
    if (qaDebounceRef.current) {
      clearTimeout(qaDebounceRef.current)
    }
    qaDebounceRef.current = setTimeout(() => {
      qaDebounceRef.current = null
      void runQaLint().catch(() => undefined)
    }, 800)
  }, [runQaLint])

  const allRows = useMemo<ProofreadRow[]>(() => {
    const rows: ProofreadRow[] = []
    for (const summary of chapterPages) {
      const page = loadedPages[summary.id] ?? getCachedPreparedPage(summary.id)
      if (!page) continue
      const ordered = sortTextLayersInReadingOrder(page)
      ordered.forEach((layer, idx) => {
        const source = (layer.content.source?.text ?? '').trim()
        const translation = layer.content.translation?.text ?? ''
        rows.push({
          pageId: summary.id,
          pageLabel: summary.label || page.label,
          index: idx + 1,
          layerId: layer.id,
          source,
          translation,
          speaker: layer.speaker,
          speakerName: resolveSpeakerName(layer.speaker, glossaryEntries),
          balloonShape: layer.balloon_shape,
          page,
          layer,
        })
      })
    }
    return rows
  }, [chapterPages, glossaryEntries, loadedPages])

  const filteredRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return allRows.filter((row) => {
      if (scopeFilter === 'page' && proofreadScopePageId && row.pageId !== proofreadScopePageId) {
        return false
      }
      if (statusFilter === 'untranslated' && row.translation.trim().length > 0) {
        return false
      }
      if (statusFilter === 'qa' && !qaIssuesByLayer.has(row.layerId)) {
        return false
      }
      if (statusFilter === 'tm' && !tmReusedLayers[row.layerId]) {
        return false
      }
      if (query) {
        const matchesSource = row.source.toLowerCase().includes(query)
        const matchesTranslation = row.translation.toLowerCase().includes(query)
        const matchesSpeaker = (row.speakerName ?? '').toLowerCase().includes(query)
        if (!matchesSource && !matchesTranslation && !matchesSpeaker) {
          return false
        }
      }
      return true
    })
  }, [
    allRows,
    proofreadScopePageId,
    qaIssuesByLayer,
    scopeFilter,
    searchQuery,
    statusFilter,
    tmReusedLayers,
  ])

  const setRowBusy = useCallback((layerId: EntityId, busy: boolean) => {
    setBusyRows((prev) => {
      if (busy) return { ...prev, [layerId]: true }
      if (!prev[layerId]) return prev
      const next = { ...prev }
      delete next[layerId]
      return next
    })
  }, [])

  const handleCommitTranslation = useCallback(
    (row: ProofreadRow, nextText: string) => {
      const trimmed = nextText.trim()
      void proofreadCommitQueue
        .commitTranslation({
          pageId: row.pageId,
          layerId: row.layerId,
          text: nextText,
          autoFit: proofreadAutoFitOnEdit,
          fallbackPage: row.page,
        })
        .then(async (updatedPage) => {
          syncLoadedPage(updatedPage)
          clearTmReusedLayers([row.layerId])
          if (trimmed.length > 0) {
            markLayersApproved([row.layerId], projectName)
            if (row.source) {
              await recordApprovedTranslation({
                seriesScope,
                source: row.source,
                translation: nextText,
                balloonShape: row.balloonShape,
              })
              setTmVersion((v) => v + 1)
            }
          } else {
            clearLayerApproved(row.layerId, projectName)
          }
        })
        .catch(reportError)
    },
    [
      clearLayerApproved,
      clearTmReusedLayers,
      markLayersApproved,
      projectName,
      proofreadAutoFitOnEdit,
      seriesScope,
      syncLoadedPage,
    ],
  )

  const handleCommitSpeaker = useCallback(
    (row: ProofreadRow, speakerId: string | null) => {
      void proofreadCommitQueue
        .commitSpeaker({
          pageId: row.pageId,
          layerId: row.layerId,
          speakerId,
          fallbackPage: row.page,
        })
        .then((updatedPage) => {
          syncLoadedPage(updatedPage)
          scheduleSpeakerQaLint()
        })
        .catch(reportError)
    },
    [scheduleSpeakerQaLint, syncLoadedPage],
  )

  const handleCommitBalloonShape = useCallback(
    (row: ProofreadRow, shape: BalloonShape | null) => {
      void proofreadCommitQueue
        .commitBalloonShape({
          pageId: row.pageId,
          layerId: row.layerId,
          shape,
          autoFit: proofreadAutoFitOnEdit,
          fallbackPage: row.page,
        })
        .then((updatedPage) => {
          syncLoadedPage(updatedPage)
        })
        .catch(reportError)
    },
    [proofreadAutoFitOnEdit, syncLoadedPage],
  )

  const handleApproveToTm = useCallback(
    async (row: ProofreadRow) => {
      if (!row.source.trim()) return
      // Flush any in-flight commit so we read the latest cached translation
      await proofreadCommitQueue.flush()
      const cachedPage = getCachedPreparedPage(row.pageId)
      const cachedLayer = cachedPage?.layers.find(
        (l): l is TextLayer => l.id === row.layerId && isTextLayer(l),
      )
      const latestTranslation = (
        cachedLayer ? (cachedLayer.content.translation?.text ?? '') : row.translation
      ).trim()
      if (!latestTranslation) return
      await recordApprovedTranslation({
        seriesScope,
        source: row.source,
        translation: latestTranslation,
        balloonShape: row.balloonShape,
      })
      markLayersApproved([row.layerId], projectName)
      clearTmReusedLayers([row.layerId])
      setTmVersion((v) => v + 1)
    },
    [clearTmReusedLayers, markLayersApproved, projectName, seriesScope],
  )

  const resolveChapterContext = useCallback(() => {
    const orderedChapters = Array.from(
      new Set(
        pages
          .map((p) => p.chapter)
          .filter((c): c is string => typeof c === 'string' && c.trim().length > 0),
      ),
    ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    const previousDigest =
      projectName && activeChapter
        ? getPreviousChapterDigest(projectName, orderedChapters, activeChapter)
        : null
    return { orderedChapters, previousDigest }
  }, [activeChapter, pages, projectName])

  const handleRowRetranslate = useCallback(
    async (row: ProofreadRow) => {
      const settings = loadTranslationSettings()
      if (settings.provider === 'local') {
        reportError(
          new Error('Single-row re-translation in Proofread requires an API translation provider.'),
        )
        return
      }
      setRowBusy(row.layerId, true)
      try {
        const glossarySettings = loadGlossarySettings()
        const activeGlossary = glossary?.enabled ? glossary.entries : []
        const { previousDigest } = resolveChapterContext()
        const pageIndex = chapterPages.findIndex((p) => p.id === row.pageId)
        const prevPages: Page[] = []
        for (let i = Math.max(0, pageIndex - 3); i < pageIndex; i += 1) {
          const prevPage =
            loadedPages[chapterPages[i]!.id] ?? getCachedPreparedPage(chapterPages[i]!.id)
          if (prevPage) prevPages.push(prevPage)
        }
        const visionEnabled = settings.visionEnabled ?? visionPref ?? false

        const { page: updatedPage, text } = await proofreadCommitQueue.commitRowRetranslate({
          pageId: row.pageId,
          layerId: row.layerId,
          autoFit: proofreadAutoFitOnEdit,
          fallbackPage: row.page,
          translate: async () => {
            const currentPage = loadedPages[row.pageId] ?? getCachedPreparedPage(row.pageId) ?? row.page
            const result = await translatePageWithEngine({
              page: currentPage,
              settings,
              targetLanguage,
              glossaryEntries: activeGlossary,
              glossarySettings,
              prevPages,
              chapterDigest: previousDigest,
              projectName,
              targetLayerIds: [row.layerId],
              bypassTmAutoReuse: true,
              visionEnabled,
            })
            if (result.visionFallbackWarning) {
              toast.add({
                type: 'warning',
                title: t('translation.visionFallbackTitle', 'Vision fallback'),
                description: result.visionFallbackWarning,
              })
            }
            if (result.failedLayers.length > 0) {
              throw new Error(result.failedLayers[0]!.error)
            }
            return result.translations[row.layerId] ?? null
          },
        })

        if (text) {
          clearTmReusedLayers([row.layerId])
          clearLayerApproved(row.layerId, projectName)
        }
        syncLoadedPage(updatedPage)
      } catch (error) {
        reportError(error)
      } finally {
        setRowBusy(row.layerId, false)
      }
    },
    [
      chapterPages,
      clearLayerApproved,
      clearTmReusedLayers,
      glossary,
      loadedPages,
      projectName,
      proofreadAutoFitOnEdit,
      resolveChapterContext,
      setRowBusy,
      syncLoadedPage,
      t,
      targetLanguage,
      visionPref,
    ],
  )

  const handleRowAutoFit = useCallback(
    async (row: ProofreadRow) => {
      const currentPage = loadedPages[row.pageId] ?? getCachedPreparedPage(row.pageId) ?? row.page
      const targetLayer = currentPage.layers.find(
        (l): l is TextLayer => l.id === row.layerId && isTextLayer(l),
      )
      if (!targetLayer) return
      const frames =
        currentPage.id === useKoharuStore.getState().canvasPage
          ? useKoharuStore.getState().layerFrames
          : {}
      const updates = computeChapterAutoFitUpdates(
        [{ ...currentPage, layers: [targetLayer] }],
        frames,
        typesettingConfig,
        { forceRoleFont: false },
      )
      if (updates.length === 0) return

      setRowBusy(row.layerId, true)
      try {
        const updatedPage = await proofreadCommitQueue.commitTypography({
          pageId: row.pageId,
          updates,
          fallbackPage: currentPage,
        })
        syncLoadedPage(updatedPage)
      } catch (error) {
        reportError(error)
      } finally {
        setRowBusy(row.layerId, false)
      }
    },
    [loadedPages, setRowBusy, syncLoadedPage, typesettingConfig],
  )

  const handleJumpToCanvas = useCallback(
    async (row: ProofreadRow) => {
      clearProofreadAnchorPageId()
      const currentActive =
        queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page ??
        projectActivePage ??
        null
      if (row.pageId !== currentActive) {
        try {
          const selection = await call(commands.selectPage, row.pageId)
          if (selection?.project) {
            queryClient.setQueryData(projectKey, selection.project)
          }
          if (selection?.page) {
            queryClient.setQueryData(pageKey, selection.page)
          }
        } catch {
          return
        }
      }
      selectPages([row.pageId])
      selectLayers([row.layerId])
      setWorkspaceMode('canvas')
    },
    [projectActivePage, selectLayers, selectPages, setWorkspaceMode],
  )

  const handleRetranslateChapter = useCallback(
    async (mode: 'unapproved' | 'all') => {
      if (busyChapterAction || chapterPages.length === 0) return
      const settings = loadTranslationSettings()
      if (settings.provider === 'local') {
        reportError(
          new Error('Chapter re-translation in Proofread requires an API translation provider.'),
        )
        return
      }

      setBusyChapterAction(mode === 'all' ? 'retranslate-all' : 'retranslate-unapproved')
      try {
        const glossarySettings = loadGlossarySettings()
        const activeGlossary = glossary?.enabled ? glossary.entries : []
        const { previousDigest } = resolveChapterContext()
        const contextWindowPages = Math.max(0, contextWindowPref ?? 3)
        const visionEnabled = settings.visionEnabled ?? visionPref ?? false

        const contextPages: Page[] = []
        const processedPages: Page[] = []
        let failedCount = 0
        let warnedVisionFallback = false

        for (const summary of chapterPages) {
          const currentPage =
            loadedPages[summary.id] ?? (await loadPageForSearch(summary.id))
          if (!currentPage) continue

          const approvedMap = useKoharuStore.getState().approvedTranslationLayers
          const targetLayerIds = sortTextLayersInReadingOrder(currentPage)
            .filter((layer) => {
              if (mode === 'all') return true
              const hasTranslation = (layer.content.translation?.text ?? '').trim().length > 0
              return !hasTranslation || !approvedMap[layer.id]
            })
            .map((layer) => layer.id)

          if (targetLayerIds.length === 0) {
            contextPages.push(currentPage)
            if (contextWindowPages > 0 && contextPages.length > contextWindowPages) {
              contextPages.splice(0, contextPages.length - contextWindowPages)
            }
            processedPages.push(currentPage)
            continue
          }

          const result = await translatePageWithEngine({
            page: currentPage,
            settings,
            targetLanguage,
            glossaryEntries: activeGlossary,
            glossarySettings,
            prevPages: contextPages,
            chapterDigest: previousDigest,
            projectName,
            targetLayerIds,
            bypassTmAutoReuse: mode === 'all',
            visionEnabled,
          })

          if (result.visionFallbackWarning && !warnedVisionFallback) {
            warnedVisionFallback = true
            toast.add({
              type: 'warning',
              title: t('translation.visionFallbackTitle', 'Vision fallback'),
              description: result.visionFallbackWarning,
            })
          }

          let latestPage: Page = currentPage
          if (result.tmReusedLayerIds.length > 0) {
            markTmReusedLayers(result.tmReusedLayerIds)
          }
          const reusedSet = new Set(result.tmReusedLayerIds)

          for (const [layerId, translated] of Object.entries(result.translations)) {
            if (!translated) continue
            const updated = await proofreadCommitQueue.commitTranslation({
              pageId: currentPage.id,
              layerId,
              text: translated,
              autoFit: false,
              fallbackPage: latestPage,
            })
            if (updated) latestPage = updated
            if (!reusedSet.has(layerId)) {
              clearTmReusedLayers([layerId])
            }
            if (mode === 'all') {
              clearLayerApproved(layerId, projectName)
            }
          }

          if (result.failedLayers.length > 0) {
            failedCount += result.failedLayers.length
          }

          syncLoadedPage(latestPage)
          contextPages.push(latestPage)
          if (contextWindowPages > 0 && contextPages.length > contextWindowPages) {
            contextPages.splice(0, contextPages.length - contextWindowPages)
          }
          processedPages.push(latestPage)
        }

        if (projectName && activeChapter && processedPages.length > 0) {
          saveChapterDigest(
            projectName,
            buildChapterMemoryDigest(activeChapter, processedPages, activeGlossary),
          )
        }

        await runQaLint().catch(() => undefined)
        if (failedCount > 0) {
          reportError(new Error(`${failedCount} bubble(s) failed to translate.`))
        }
      } catch (error) {
        reportError(error)
      } finally {
        setBusyChapterAction(null)
      }
    },
    [
      activeChapter,
      busyChapterAction,
      chapterPages,
      clearLayerApproved,
      clearTmReusedLayers,
      contextWindowPref,
      glossary,
      loadPageForSearch,
      loadedPages,
      markTmReusedLayers,
      projectName,
      resolveChapterContext,
      runQaLint,
      syncLoadedPage,
      t,
      targetLanguage,
      visionPref,
    ],
  )

  const handleAutoFitChapter = useCallback(async () => {
    if (busyChapterAction || chapterPages.length === 0) return
    setBusyChapterAction('autofit-chapter')
    try {
      const storeFrames = useKoharuStore.getState().layerFrames
      const activeCanvasPage = useKoharuStore.getState().canvasPage
      for (const summary of chapterPages) {
        const page = loadedPages[summary.id] ?? (await loadPageForSearch(summary.id))
        if (!page) continue
        const updates = computeChapterAutoFitUpdates(
          [page],
          page.id === activeCanvasPage ? storeFrames : {},
          typesettingConfig,
          { forceRoleFont: false },
        )
        if (updates.length > 0) {
          const updated = await proofreadCommitQueue.commitTypography({
            pageId: page.id,
            updates,
            fallbackPage: page,
          })
          syncLoadedPage(updated)
        }
      }
    } catch (error) {
      reportError(error)
    } finally {
      setBusyChapterAction(null)
    }
  }, [
    busyChapterAction,
    chapterPages,
    loadPageForSearch,
    loadedPages,
    syncLoadedPage,
    typesettingConfig,
  ])

  const handleVerifyQa = useCallback(async () => {
    if (busyChapterAction) return
    setBusyChapterAction('verify-qa')
    try {
      await runQaLint()
    } catch (error) {
      reportError(error)
    } finally {
      setBusyChapterAction(null)
    }
  }, [busyChapterAction, runQaLint])

  const handleChapterReplaceAll = useCallback(async () => {
    if (!findText || busyChapterAction || chapterPages.length === 0) return
    setBusyChapterAction('find-replace')
    try {
      const matches = await scanPagesTextMatches({
        pages: chapterPages,
        findText,
        caseSensitive,
        loadPage: loadPageForSearch,
      })

      let replacedCount = 0
      const approvedIds: EntityId[] = []
      for (const match of matches) {
        const nextText = replaceTextOccurrences(
          match.translationText,
          findText,
          replaceText,
          caseSensitive,
        )
        if (nextText === match.translationText) continue

        const currentPage = loadedPages[match.pageId] ?? getCachedPreparedPage(match.pageId)
        const targetLayer = currentPage?.layers.find(
          (l): l is TextLayer => l.id === match.layerId && isTextLayer(l),
        )
        const updated = await proofreadCommitQueue.commitTranslation({
          pageId: match.pageId,
          layerId: match.layerId,
          text: nextText,
          autoFit: proofreadAutoFitOnEdit,
          fallbackPage: currentPage,
        })
        syncLoadedPage(updated)
        clearTmReusedLayers([match.layerId])

        if (nextText.trim().length > 0) {
          approvedIds.push(match.layerId)
          if (match.sourceText.trim().length > 0) {
            await recordApprovedTranslation({
              seriesScope,
              source: match.sourceText,
              translation: nextText,
              balloonShape: targetLayer?.balloon_shape ?? null,
            })
          }
        } else {
          clearLayerApproved(match.layerId, projectName)
        }
        replacedCount += 1
      }

      if (approvedIds.length > 0) {
        markLayersApproved(approvedIds, projectName)
        setTmVersion((v) => v + 1)
      }
      await runQaLint().catch(() => undefined)
      await refresh(projectKey, pagesKey, pageKey).catch(() => undefined)
      toast.add({
        type: 'success',
        title: t('proofread.replaceComplete', 'Replace complete'),
        description: t('proofread.replacedCount', 'Updated {{count}} layer(s).', {
          count: replacedCount,
        }),
      })
    } catch (error) {
      reportError(error)
    } finally {
      setBusyChapterAction(null)
    }
  }, [
    busyChapterAction,
    caseSensitive,
    chapterPages,
    clearLayerApproved,
    clearTmReusedLayers,
    findText,
    loadPageForSearch,
    loadedPages,
    markLayersApproved,
    projectName,
    proofreadAutoFitOnEdit,
    replaceText,
    runQaLint,
    seriesScope,
    syncLoadedPage,
    t,
  ])

  const tmHintByLayerId = useMemo(() => {
    void tmVersion
    const hints = new Map<EntityId, string>()
    for (const row of allRows) {
      if (!row.source) continue
      const entry = lookupTranslationMemory(seriesScope, row.source)
      if (entry && entry.translation.trim() !== row.translation.trim()) {
        hints.set(row.layerId, entry.translation)
      }
    }
    return hints
  }, [allRows, seriesScope, tmVersion])

  return (
    <main className='relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-tl-2xl bg-[var(--surface-canvas)]'>
      <CanvasCommandBar />
      <div className='flex flex-col gap-2 border-b border-border/70 bg-background/60 px-3 py-2'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='flex flex-wrap items-center gap-1.5'>
            <div
              role='group'
              aria-label={t('proofread.scopeFilter', 'Scope')}
              className='inline-flex items-center rounded-md border border-border/70 bg-background/80 p-0.5'
            >
              <button
                type='button'
                aria-pressed={scopeFilter === 'page'}
                onClick={() => {
                  userToggledScopeRef.current = true
                  setScopeFilter('page')
                }}
                className={cn(
                  'h-6 rounded px-2 text-[11px] font-medium transition-colors',
                  scopeFilter === 'page'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('proofread.scopePage', 'This Page')}
              </button>
              <button
                type='button'
                aria-pressed={scopeFilter === 'chapter'}
                onClick={() => {
                  userToggledScopeRef.current = true
                  setScopeFilter('chapter')
                }}
                className={cn(
                  'h-6 rounded px-2 text-[11px] font-medium transition-colors',
                  scopeFilter === 'chapter'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('proofread.scopeChapter', 'Full Chapter')}
              </button>
            </div>

            <div
              role='group'
              aria-label={t('proofread.statusFilter', 'Status')}
              className='inline-flex items-center rounded-md border border-border/70 bg-background/80 p-0.5'
            >
              {(
                [
                  ['all', t('proofread.filterAll', 'All')],
                  ['untranslated', t('proofread.filterUntranslated', 'Untranslated')],
                  ['qa', t('proofread.filterQaIssues', 'QA Issues')],
                  ['tm', t('proofread.filterTmReused', 'TM Auto-Reused')],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type='button'
                  aria-pressed={statusFilter === value}
                  onClick={() => setStatusFilter(value)}
                  className={cn(
                    'h-6 rounded px-2 text-[11px] font-medium transition-colors',
                    statusFilter === value
                      ? 'bg-secondary text-secondary-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className='relative min-w-44'>
              <Search className='pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground' />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('proofread.searchPlaceholder', 'Search source, translation, speaker...')}
                aria-label={t('proofread.search', 'Search rows')}
                className='h-7 pl-7 text-xs'
              />
            </div>

            <Button
              type='button'
              size='xs'
              variant={findReplaceOpen ? 'secondary' : 'outline'}
              onClick={() => setFindReplaceOpen((open) => !open)}
              className='h-7 text-[11px]'
            >
              {t('glossary.findReplace', 'Find & Replace')}
            </Button>
          </div>

          <div className='flex flex-wrap items-center gap-2'>
            <label className='flex items-center gap-1.5 text-[11px] text-muted-foreground select-none'>
              <Switch
                size='sm'
                checked={proofreadAutoFitOnEdit}
                onCheckedChange={(checked) => setProofreadAutoFitOnEdit(Boolean(checked))}
                aria-label={t('proofread.autoFitOnEdit', 'Auto-Fit on edit')}
              />
              <span>{t('proofread.autoFitOnEdit', 'Auto-Fit on edit')}</span>
            </label>

            <div className='inline-flex items-center'>
              <Button
                type='button'
                size='xs'
                variant='outline'
                disabled={Boolean(busyChapterAction) || chapterPages.length === 0}
                onClick={() => void handleRetranslateChapter('unapproved')}
                className='h-7 rounded-r-none border-r-0 text-[11px]'
              >
                {busyChapterAction?.startsWith('retranslate') ? (
                  <Loader2 className='mr-1 size-3 animate-spin' />
                ) : (
                  <RefreshCw className='mr-1 size-3' />
                )}
                {t('proofread.retranslateUnapproved', 'Re-translate Unapproved')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      type='button'
                      size='xs'
                      variant='outline'
                      disabled={Boolean(busyChapterAction) || chapterPages.length === 0}
                      aria-label={t('proofread.retranslateOptions', 'Re-translate options')}
                      className='h-7 rounded-l-none px-1.5'
                    >
                      <ChevronDown className='size-3' />
                    </Button>
                  }
                />
                <DropdownMenuContent align='end'>
                  <DropdownMenuItem onClick={() => void handleRetranslateChapter('unapproved')}>
                    {t('proofread.retranslateUnapproved', 'Re-translate Unapproved')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => void handleRetranslateChapter('all')}>
                    {t('proofread.forceRetranslateAll', 'Force Re-translate All')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <Button
              type='button'
              size='xs'
              variant='outline'
              disabled={Boolean(busyChapterAction) || chapterPages.length === 0}
              onClick={() => void handleAutoFitChapter()}
              className='h-7 text-[11px]'
            >
              <Wand2 className='mr-1 size-3' />
              {t('proofread.autoFitChapter', 'Auto-Fit Chapter')}
            </Button>

            <Button
              type='button'
              size='xs'
              variant='outline'
              disabled={Boolean(busyChapterAction)}
              onClick={() => void handleVerifyQa()}
              className='h-7 text-[11px]'
            >
              <ShieldCheck className='mr-1 size-3' />
              {t('proofread.verifyQa', 'Verify QA')}
            </Button>
          </div>
        </div>

        {findReplaceOpen && (
          <div className='flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/30 p-2'>
            <Input
              value={findText}
              onChange={(event) => setFindText(event.target.value)}
              placeholder={t('proofread.findInChapter', 'Find in chapter...')}
              className='h-7 w-44 text-xs'
            />
            <Input
              value={replaceText}
              onChange={(event) => setReplaceText(event.target.value)}
              placeholder={t('glossary.replacePlaceholder', 'Replace with...')}
              className='h-7 w-44 text-xs'
            />
            <label className='flex items-center gap-1.5 text-[11px] text-muted-foreground select-none'>
              <input
                type='checkbox'
                checked={caseSensitive}
                onChange={(event) => setCaseSensitive(event.target.checked)}
                className='size-3.5 rounded border-border accent-primary'
              />
              <span>{t('glossary.caseSensitive', 'Case sensitive')}</span>
            </label>
            <Button
              type='button'
              size='xs'
              disabled={!findText || Boolean(busyChapterAction)}
              onClick={() => void handleChapterReplaceAll()}
              className='h-7 text-[11px]'
            >
              {t('glossary.replaceAll', 'Replace All')}
            </Button>
          </div>
        )}
      </div>

      <div className='min-h-0 flex-1 overflow-auto'>
        {loadingPages && allRows.length === 0 ? (
          <div className='flex h-full items-center justify-center gap-2 text-xs text-muted-foreground'>
            <Loader2 className='size-4 animate-spin' />
            <span>{t('common.loading', 'Loading…')}</span>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className='flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-muted-foreground'>
            <p className='font-medium text-foreground'>
              {t('proofread.emptyTitle', 'No text bubbles match')}
            </p>
            <p>{t('proofread.emptyDescription', 'Try switching scope, clearing filters, or running OCR.')}</p>
          </div>
        ) : (
          <table className='w-full table-fixed border-collapse text-left text-xs'>
            <thead className='sticky top-0 z-10 border-b border-border/80 bg-[var(--surface-toolbar)] text-[10px] font-medium tracking-wider text-muted-foreground uppercase'>
              <tr>
                <th className='w-[11%] px-2 py-2'>{t('proofread.colPage', 'Page / #')}</th>
                <th className='w-[22%] px-2 py-2'>{t('proofread.colSource', 'Source & Status')}</th>
                <th className='w-[29%] px-2 py-2'>{t('proofread.colTranslation', 'Translation')}</th>
                <th className='w-[13%] px-2 py-2'>{t('inspector.speaker', 'Speaker')}</th>
                <th className='w-[13%] px-2 py-2'>{t('inspector.balloonShape', 'Balloon Shape')}</th>
                <th className='w-[12%] px-2 py-2 text-right'>{t('proofread.colActions', 'Actions')}</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-border/60'>
              {filteredRows.map((row) => {
                const rowQaIssues = qaIssuesByLayer.get(row.layerId) ?? []
                const isTmReused = Boolean(tmReusedLayers[row.layerId])
                const isApproved = Boolean(approvedTranslationLayers[row.layerId])
                const tmHint = tmHintByLayerId.get(row.layerId)
                const isRowBusy = Boolean(busyRows[row.layerId])

                const speakerItems: Record<string, string> = {
                  none: t('inspector.noSpeaker', 'None / Unassigned'),
                  ...Object.fromEntries(
                    personEntries.map((p) => [
                      p.id,
                      p.translation ? `${p.source} (${p.translation})` : p.source,
                    ]),
                  ),
                }
                if (row.speaker && !speakerItems[row.speaker]) {
                  speakerItems[row.speaker] = row.speaker
                }

                const shapeItems = Object.fromEntries(
                  BALLOON_SHAPE_OPTIONS.map((opt) => [opt.value, t(opt.labelKey, opt.fallback)]),
                )

                return (
                  <tr
                    key={`${row.pageId}:${row.layerId}`}
                    data-testid={`proofread-row-${row.layerId}`}
                    className='align-top hover:bg-muted/20'
                  >
                    <td className='min-w-0 px-2 py-2'>
                      <div className='flex min-w-0 flex-col gap-1'>
                        <span className='truncate font-medium text-foreground'>
                          {row.pageLabel} #{row.index}
                        </span>
                        <Button
                          type='button'
                          size='xs'
                          variant='ghost'
                          aria-label={t('proofread.jumpToRow', 'Jump to {{page}} #{{index}}', {
                            page: row.pageLabel,
                            index: row.index,
                          })}
                          title={t('proofread.jumpToRow', 'Jump to {{page}} #{{index}}', {
                            page: row.pageLabel,
                            index: row.index,
                          })}
                          onClick={() => void handleJumpToCanvas(row)}
                          className='h-6 w-fit max-w-full justify-start px-1 text-[10px] text-muted-foreground hover:text-foreground'
                        >
                          <ArrowUpRight className='mr-0.5 size-3 shrink-0' />
                          <span className='truncate'>{t('proofread.jumpCanvasShort', 'Canvas')}</span>
                        </Button>
                      </div>
                    </td>

                    <td className='min-w-0 px-2 py-2'>
                      <div className='flex min-w-0 flex-col gap-1.5'>
                        <p className='whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground'>
                          {row.source || '—'}
                        </p>
                        <div className='flex flex-wrap items-center gap-1'>
                          {isTmReused && (
                            <Badge variant='secondary' className='h-4 px-1.5 text-[10px]'>
                              TM
                            </Badge>
                          )}
                          {isApproved && (
                            <Badge
                              variant='outline'
                              className='h-4 border-emerald-500/40 px-1.5 text-[10px] text-emerald-600 dark:text-emerald-400'
                            >
                              <Check className='mr-0.5 size-2.5' />
                              {t('proofread.approvedBadge', 'Approved')}
                            </Badge>
                          )}
                          {rowQaIssues.map((issue, issueIdx) => (
                            <Badge
                              key={`${issue.kind}-${issueIdx}`}
                              variant={issue.severity === 'error' ? 'destructive' : 'secondary'}
                              title={issue.message}
                              className='h-4 max-w-full px-1.5 text-[10px]'
                            >
                              <AlertTriangle className='mr-0.5 size-2.5 shrink-0' />
                              <span className='truncate'>{issue.message}</span>
                            </Badge>
                          ))}
                          {tmHint && (
                            <button
                              type='button'
                              onClick={() => handleCommitTranslation(row, tmHint)}
                              className='inline-flex max-w-full items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20'
                            >
                              <Sparkles className='size-2.5 shrink-0' />
                              <span className='truncate'>TM: {tmHint}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </td>

                    <td className='min-w-0 px-2 py-2'>
                      <TranslationDraftCell
                        value={row.translation}
                        ariaLabel={t(
                          'proofread.translationInputLabel',
                          'Translation for {{page}} #{{index}}',
                          { page: row.pageLabel, index: row.index },
                        )}
                        placeholder={t('proofread.translationPlaceholder', 'Enter translation...')}
                        disabled={isRowBusy}
                        onCommit={(nextText) => handleCommitTranslation(row, nextText)}
                      />
                    </td>

                    <td className='min-w-0 px-2 py-2'>
                      <Select
                        value={row.speaker ?? 'none'}
                        disabled={!project || isRowBusy}
                        items={speakerItems}
                        onValueChange={(val) => {
                          if (!val) return
                          handleCommitSpeaker(row, val === 'none' ? null : val)
                        }}
                      >
                        <SelectTrigger
                          size='sm'
                          aria-label={t('proofread.speakerInputLabel', 'Speaker for {{page}} #{{index}}', {
                            page: row.pageLabel,
                            index: row.index,
                          })}
                          className='h-7 w-full min-w-0 truncate text-[11px]'
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value='none'>
                            {t('inspector.noSpeaker', 'None / Unassigned')}
                          </SelectItem>
                          {personEntries.map((person) => (
                            <SelectItem key={person.id} value={person.id}>
                              {person.source} {person.translation ? `(${person.translation})` : ''}
                            </SelectItem>
                          ))}
                          {row.speaker && !personEntries.some((p) => p.id === row.speaker) && (
                            <SelectItem value={row.speaker}>{row.speaker}</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </td>

                    <td className='min-w-0 px-2 py-2'>
                      <Select
                        value={row.balloonShape ?? 'none'}
                        disabled={!project || isRowBusy}
                        items={shapeItems}
                        onValueChange={(val) => {
                          if (!val) return
                          const nextShape: BalloonShape | null =
                            val === 'none' ? null : (val as BalloonShape)
                          handleCommitBalloonShape(row, nextShape)
                        }}
                      >
                        <SelectTrigger
                          size='sm'
                          aria-label={t(
                            'proofread.shapeInputLabel',
                            'Balloon shape for {{page}} #{{index}}',
                            { page: row.pageLabel, index: row.index },
                          )}
                          className='h-7 w-full min-w-0 truncate text-[11px]'
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {BALLOON_SHAPE_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {t(opt.labelKey, opt.fallback)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>

                    <td className='min-w-0 px-2 py-2 text-right'>
                      <div className='flex flex-col items-end gap-0.5'>
                        <Button
                          type='button'
                          size='xs'
                          variant='ghost'
                          disabled={isRowBusy || !row.source.trim() || !row.translation.trim()}
                          onClick={() => void handleApproveToTm(row)}
                          className='h-6 max-w-full px-1 text-[10px]'
                        >
                          <CheckCircle2 className='mr-0.5 size-3 shrink-0' />
                          <span className='truncate'>{t('proofread.approveToTm', 'Approve to TM')}</span>
                        </Button>
                        <Button
                          type='button'
                          size='xs'
                          variant='ghost'
                          disabled={isRowBusy || !row.source.trim()}
                          onClick={() => void handleRowRetranslate(row)}
                          className='h-6 max-w-full px-1 text-[10px]'
                        >
                          <RefreshCw
                            className={cn('mr-0.5 size-3 shrink-0', isRowBusy && 'animate-spin')}
                          />
                          <span className='truncate'>{t('proofread.retranslateRow', 'Re-translate')}</span>
                        </Button>
                        <Button
                          type='button'
                          size='xs'
                          variant='ghost'
                          disabled={isRowBusy || (!row.source.trim() && !row.translation.trim())}
                          onClick={() => void handleRowAutoFit(row)}
                          className='h-6 max-w-full px-1 text-[10px]'
                        >
                          <Wand2 className='mr-0.5 size-3 shrink-0' />
                          <span className='truncate'>{t('proofread.autoFitRow', 'Auto-Fit')}</span>
                        </Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}
