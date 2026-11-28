'use client'

import {
  BookOpenText,
  CheckSquare2,
  Download,
  FileUp,
  Languages,
  MoreHorizontal,
  Plus,
  Replace,
  ScanSearch,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { GlossaryEntryRow } from '@/components/editor/GlossaryEntryRow'
import { GlossaryImportDialog } from '@/components/editor/GlossaryImportDialog'
import { GlossarySettingsPopover } from '@/components/editor/GlossarySettingsPopover'
import { call, invoke, reportError } from '@/lib/backend'
import {
  findSeriesMemoryPackForProject,
  listSeriesMemoryPacks,
  pullSeriesPackToProject,
  syncProjectToSeriesPack,
  type SeriesMemoryPack,
} from '@/lib/series-memory'
import {
  replaceTextOccurrences,
  scanPagesTextMatches,
  type ProjectTextMatch,
} from '@/lib/text-search'
import {
  eligibleGlossaryTranslationIds,
  filterGlossaryEntries,
  glossaryKinds,
  glossaryStatus,
  normalizeGlossaryTranslation,
  parseGlossaryDocument,
  type GlossaryStateFilter,
} from '@/lib/glossary'
import {
  focusPageEntity,
  glossaryKey,
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
  refresh,
  useAddGlossaryEntry,
  useApplyGlossaryImport,
  useDeleteGlossaryEntries,
  useExportGlossary,
  useGlossary,
  usePreviewGlossaryImport,
  useProject,
  useScanGlossary,
  useSetGlossaryEnabled,
  useClassifyGlossaryEntries,
  useTranslateGlossaryEntries,
  useUpdateGlossaryEntry,
} from '@/lib/queries'
import { selectActiveQaIssues, useKoharuStore } from '@/lib/store'
import {
  commands,
  type CanvasPagePreparation,
  type EntityId,
  type GlossaryEntryDraft,
  type GlossaryImportPreview,
  type GlossaryImportStrategy,
  type GlossaryKind,
  type GlossaryScanReport,
  type Job,
  type Page,
  type PageSummary,
} from '@koharu/bridge/protocol'
import { Badge } from '@koharu/ui/components/badge'
import { Button } from '@koharu/ui/components/button'
import { Checkbox } from '@koharu/ui/components/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
import { toast } from '@koharu/ui/components/toast'

export function GlossaryPanel() {
  const { t } = useTranslation()
  const project = useProject().data
  const projectName = project?.name
  const glossaryQuery = useGlossary(projectName)
  const glossary = glossaryQuery.data
  const jobs = useKoharuStore((state) => state.jobs)
  const canvasPage = useKoharuStore((state) => state.canvasPage)
  const chapterQaIssues = useKoharuStore((state) => state.chapterQaIssues)
  const qaIssues = useKoharuStore((state) => state.manualQaIssues)
  const qaLastUpdatedSource = useKoharuStore((state) => state.qaLastUpdatedSource)
  const setQaIssues = useKoharuStore((state) => state.setManualQaIssues)
  const [qaKindFilter, setQaKindFilter] = useState<string>('all')
  const [seriesPacks, setSeriesPacks] = useState<SeriesMemoryPack[]>(() => listSeriesMemoryPacks())
  const [selectedPackId, setSelectedPackId] = useState<string>(() => {
    const linked = projectName ? findSeriesMemoryPackForProject(projectName) : null
    return linked?.id ?? listSeriesMemoryPacks()[0]?.id ?? ''
  })
  const [seriesPackBusy, setSeriesPackBusy] = useState(false)

  const activeChapter = useMemo(() => {
    const cachedPages = queryClient.getQueryData<PageSummary[]>(pagesKey)
    const activePageId =
      canvasPage ??
      project?.active_page ??
      queryClient.getQueryData<Page | null>(pageKey)?.id ??
      null
    if (!activePageId || !cachedPages) return null
    return cachedPages.find((p) => p.id === activePageId)?.chapter ?? null
  }, [canvasPage, project?.active_page])

  const combinedQaIssues = useMemo(() => {
    const resolved = selectActiveQaIssues(
      { chapterQaIssues, manualQaIssues: qaIssues, qaLastUpdatedSource },
      activeChapter,
    )
    if (resolved !== null) return resolved
    const chapterLists = Object.values(chapterQaIssues)
    if (qaLastUpdatedSource === 'chapter' && chapterLists.length > 0) {
      return chapterLists.flat()
    }
    return null
  }, [qaIssues, chapterQaIssues, qaLastUpdatedSource, activeChapter])

  const filteredQaIssues = useMemo(() => {
    if (!combinedQaIssues) return null
    if (qaKindFilter === 'all') return combinedQaIssues
    return combinedQaIssues.filter((issue) => issue.kind === qaKindFilter)
  }, [combinedQaIssues, qaKindFilter])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<GlossaryKind | 'all'>('all')
  const [state, setState] = useState<GlossaryStateFilter>('all')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [adding, setAdding] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [importState, setImportState] = useState<{
    projectName: string
    generation: number
    document: string
    preview: GlossaryImportPreview
  } | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [qaPending, setQaPending] = useState(false)
  const [scanResult, setScanResult] = useState<{
    projectName: string | undefined
    generation: number
    summary: GlossaryScanReport['summary']
  } | null>(null)
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [frMatches, setFrMatches] = useState<ProjectTextMatch[]>([])
  const [frSearching, setFrSearching] = useState(false)
  const [frReplacing, setFrReplacing] = useState(false)
  const [frStatusMessage, setFrStatusMessage] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const projectGeneration = useRef({ projectName, generation: 0 })
  const importGeneration = useRef({ projectName, generation: 0 })
  if (projectGeneration.current.projectName !== projectName) {
    projectGeneration.current = {
      projectName,
      generation: projectGeneration.current.generation + 1,
    }
  }
  if (importGeneration.current.projectName !== projectName) {
    importGeneration.current = {
      projectName,
      generation: importGeneration.current.generation + 1,
    }
  }

  const scan = useScanGlossary(projectName)
  const toggle = useSetGlossaryEnabled(projectName)
  const add = useAddGlossaryEntry(projectName)
  const update = useUpdateGlossaryEntry(glossary?.revision ?? 0, projectName)
  const remove = useDeleteGlossaryEntries(projectName)
  const translate = useTranslateGlossaryEntries(projectName)
  const classify = useClassifyGlossaryEntries(projectName)
  const previewImport = usePreviewGlossaryImport(projectName)
  const applyImport = useApplyGlossaryImport(projectName)
  const exportGlossary = useExportGlossary(projectName)

  const activeJob = Object.values(jobs).find((job) => job.state === 'running')
  const activeGlossaryJob = Object.values(jobs).find(
    (job) =>
      job.state === 'running' &&
      (job.stage === 'translation' ||
        (job as { kind?: string }).kind === 'glossary_scan' ||
        (job as { kind?: string }).kind === 'glossary_translation'),
  )
  const mutationPending =
    scan.isPending ||
    toggle.isPending ||
    add.isPending ||
    update.isPending ||
    remove.isPending ||
    translate.isPending ||
    classify.isPending ||
    previewImport.isPending ||
    applyImport.isPending ||
    exportGlossary.isPending
  const processing = Boolean(activeJob) || mutationPending || glossaryQuery.isFetching

  const activeImport =
    importState &&
    importState.projectName === projectName &&
    importState.generation === importGeneration.current.generation
      ? importState
      : null
  const activeScanSummary =
    scanResult &&
    scanResult.projectName === projectGeneration.current.projectName &&
    scanResult.generation === projectGeneration.current.generation
      ? scanResult.summary
      : null

  const prevProjectNameRef = useRef<string | undefined>(projectName)

  useEffect(() => {
    const projectChanged = prevProjectNameRef.current !== projectName
    prevProjectNameRef.current = projectName
    setSelected(new Set())
    setAdding(false)
    setImportError(null)
    setImportState(null)
    setImportOpen(false)
    if (projectChanged) {
      useKoharuStore.getState().setManualQaIssues(null)
    }
    setQaPending(false)
    setScanResult(null)
    setFindReplaceOpen(false)
    setFindText('')
    setReplaceText('')
    setCaseSensitive(false)
    setFrMatches([])
    setFrSearching(false)
    setFrReplacing(false)
    setFrStatusMessage(null)
    const nextPacks = listSeriesMemoryPacks()
    setSeriesPacks(nextPacks)
    const linked = projectName ? findSeriesMemoryPackForProject(projectName) : null
    setSelectedPackId(linked?.id ?? nextPacks[0]?.id ?? '')
    if (fileInput.current) fileInput.current.value = ''
  }, [projectName])

  useEffect(() => {
    if (!glossary) return
    const ids = new Set(glossary.entries.map((entry) => entry.id))
    setSelected((current) => new Set([...current].filter((id) => ids.has(id))))
  }, [glossary])

  const filtered = useMemo(
    () =>
      filterGlossaryEntries(glossary?.entries ?? [], {
        query,
        kind,
        state,
      }),
    [glossary?.entries, kind, query, state],
  )
  const selectedEligible = glossary
    ? eligibleGlossaryTranslationIds(glossary.entries, selected)
    : []
  const allEligible = glossary ? eligibleGlossaryTranslationIds(glossary.entries) : []
  const untranslatedIds = useMemo(
    () =>
      glossary?.entries
        .filter((entry) => !entry.translation || !entry.translation.trim())
        .map((entry) => entry.id) ?? [],
    [glossary?.entries],
  )

  if (!project) {
    return <Unavailable />
  }
  if (glossaryQuery.isError) {
    return (
      <div role='alert' className='p-4 text-xs text-destructive'>
        {t('glossary.loadError')}
      </div>
    )
  }
  if (glossaryQuery.isLoading || !glossary) {
    return (
      <div
        role='status'
        className='flex h-full items-center justify-center text-xs text-muted-foreground'
      >
        {t('common.loading')}
      </div>
    )
  }

  const status = glossaryStatus(glossary)
  const statusLabel = t(`glossary.status.${status}`)
  const scanLabel = status === 'unscanned' ? t('glossary.scan') : t('glossary.rescan')

  const projectActionIsCurrent = (captured: {
    projectName: string | undefined
    generation: number
  }) =>
    captured.projectName === projectGeneration.current.projectName &&
    captured.generation === projectGeneration.current.generation

  const deleteSelected = async () => {
    const ids = [...selected]
    if (processing || ids.length === 0) return
    const captured = { ...projectGeneration.current }
    try {
      await remove.mutateAsync({ revision: glossary.revision, ids })
      if (projectActionIsCurrent(captured)) setSelected(new Set())
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const runScan = async () => {
    const captured = { ...projectGeneration.current }
    setScanResult(null)
    try {
      const report = await scan.mutateAsync()
      if (projectActionIsCurrent(captured)) {
        setScanResult({ ...captured, summary: report.summary })
      }
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const deleteUntranslated = async () => {
    if (processing || !glossary || untranslatedIds.length === 0) return
    const captured = { ...projectGeneration.current }
    try {
      await remove.mutateAsync({ revision: glossary.revision, ids: untranslatedIds })
      if (projectActionIsCurrent(captured)) setSelected(new Set())
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const clearAllEntries = async () => {
    if (processing || !glossary || glossary.entries.length === 0) return
    const captured = { ...projectGeneration.current }
    try {
      await remove.mutateAsync({
        revision: glossary.revision,
        ids: glossary.entries.map((entry) => entry.id),
      })
      if (projectActionIsCurrent(captured)) setSelected(new Set())
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const saveEntry = async (draft: GlossaryEntryDraft) => {
    if (processing) return
    const captured = { ...projectGeneration.current }
    try {
      await add.mutateAsync({ revision: glossary.revision, draft })
      if (projectActionIsCurrent(captured)) setAdding(false)
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const translateIds = (ids: string[]) => {
    if (processing || ids.length === 0) return
    translate.mutate({ revision: glossary.revision, ids })
  }

  const handleSyncSeriesPack = async () => {
    if (!projectName || seriesPackBusy) return
    const captured = { ...projectGeneration.current }
    setSeriesPackBusy(true)
    try {
      const targetPack =
        selectedPackId && selectedPackId !== '__new__' ? selectedPackId : projectName
      const saved = await syncProjectToSeriesPack(targetPack, projectName)
      if (!projectActionIsCurrent(captured)) return
      setSeriesPacks(listSeriesMemoryPacks())
      setSelectedPackId(saved.id)
      toast.add({
        title: t('glossary.seriesPackSaved', {
          name: saved.name,
          defaultValue: 'Saved series memory pack "{{name}}"',
        }),
      })
    } catch (error) {
      if (projectActionIsCurrent(captured)) {
        reportError(error)
      }
    } finally {
      if (projectActionIsCurrent(captured)) {
        setSeriesPackBusy(false)
      }
    }
  }

  const handleMergeSeriesPack = async (packId: string) => {
    if (!glossary || !projectName || !packId || packId === '__new__' || seriesPackBusy) return
    const captured = { ...projectGeneration.current }
    setSeriesPackBusy(true)
    try {
      const merged = await pullSeriesPackToProject(packId, glossary.revision)
      if (!projectActionIsCurrent(captured)) return
      queryClient.setQueryData(glossaryKey(projectName), merged)
      await refresh(projectKey, pagesKey, pageKey)
      if (!projectActionIsCurrent(captured)) return
      const packs = listSeriesMemoryPacks()
      setSeriesPacks(packs)
      const mergedPack = packs.find((pack) => pack.id === packId)
      toast.add({
        title: t('glossary.seriesPackMerged', {
          name: mergedPack?.name ?? packId,
          defaultValue: 'Merged series memory pack "{{name}}"',
        }),
      })
    } catch (error) {
      if (projectActionIsCurrent(captured)) {
        reportError(error)
      }
    } finally {
      if (projectActionIsCurrent(captured)) {
        setSeriesPackBusy(false)
      }
    }
  }

  const runVerifyQa = async () => {
    if (processing || qaPending) return
    const captured = { ...projectGeneration.current }
    setQaPending(true)
    try {
      const issues = await call(commands.lintGlossary, null)
      if (projectActionIsCurrent(captured)) {
        setQaIssues(issues)
      }
    } catch {
      // Errors reported via call().
    } finally {
      if (projectActionIsCurrent(captured)) {
        setQaPending(false)
      }
    }
  }

  const scanProjectMatches = async (
    needleValue: string,
    isCaseSensitive: boolean,
  ): Promise<ProjectTextMatch[]> => {
    const cachedActivePage = queryClient.getQueryData<Page | null>(pageKey) ?? null
    let cachedPages = queryClient.getQueryData<PageSummary[]>(pagesKey)
    if (!cachedPages) {
      try {
        cachedPages = await invoke(commands.getPages)
        queryClient.setQueryData(pagesKey, cachedPages)
      } catch {
        cachedPages = undefined
      }
    }

    const targetPages: PageSummary[] =
      cachedPages && cachedPages.length > 0
        ? cachedPages
        : cachedActivePage
          ? [
              {
                id: cachedActivePage.id,
                label: cachedActivePage.label,
                size: cachedActivePage.size,
                source_asset: null,
                layer_count: cachedActivePage.layers.length,
                chapter: null,
              },
            ]
          : []

    return scanPagesTextMatches({
      pages: targetPages,
      findText: needleValue,
      caseSensitive: isCaseSensitive,
      loadPage: async (pageId) => {
        if (cachedActivePage?.id === pageId) {
          return cachedActivePage
        }
        const cachedPrepared =
          queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(pageId))?.page ?? null
        if (cachedPrepared) return cachedPrepared
        try {
          const prep = await invoke(commands.prepareCanvasPage, pageId)
          if (prep) {
            queryClient.setQueryData(preparedPageKey(pageId), prep)
            return prep.page
          }
        } catch {
          return null
        }
        return null
      },
    })
  }

  const handleFindMatches = async () => {
    if (findText.length === 0 || frSearching || frReplacing) return
    const captured = { ...projectGeneration.current }
    setFrSearching(true)
    setFrStatusMessage(null)
    try {
      const found = await scanProjectMatches(findText, caseSensitive)
      if (projectActionIsCurrent(captured)) {
        setFrMatches(found)
        setFrStatusMessage(
          found.length === 0
            ? t('glossary.findReplaceNoMatches', 'No matches found across project.')
            : t('glossary.findReplaceFoundCount', 'Found {{count}} matching layer(s).', {
                count: found.length,
              }),
        )
      }
    } catch (error) {
      if (projectActionIsCurrent(captured)) {
        reportError(error)
      }
    } finally {
      if (projectActionIsCurrent(captured)) {
        setFrSearching(false)
      }
    }
  }

  const handleReplaceAll = async () => {
    if (findText.length === 0 || frSearching || frReplacing) return
    const captured = { ...projectGeneration.current }
    setFrReplacing(true)
    setFrStatusMessage(null)
    const cachedActivePage = queryClient.getQueryData<Page | null>(pageKey)
    const initialActive = project.active_page ?? cachedActivePage?.id ?? null
    let currentActive = initialActive
    let replacedCount = 0
    let failed = false

    try {
      const matchesToReplace = await scanProjectMatches(findText, caseSensitive)
      if (!projectActionIsCurrent(captured)) return
      if (matchesToReplace.length === 0) {
        setFrMatches([])
        setFrStatusMessage(t('glossary.findReplaceNoMatches', 'No matches found across project.'))
        return
      }

      const matchesByPage = new Map<EntityId, ProjectTextMatch[]>()
      for (const match of matchesToReplace) {
        const list = matchesByPage.get(match.pageId) ?? []
        list.push(match)
        matchesByPage.set(match.pageId, list)
      }

      for (const [targetPageId, pageMatches] of matchesByPage.entries()) {
        if (currentActive !== targetPageId) {
          await call(commands.selectPage, targetPageId)
          currentActive = targetPageId
        }
        let updatedOnPage = 0
        for (const match of pageMatches) {
          const nextText = replaceTextOccurrences(
            match.translationText,
            findText,
            replaceText,
            caseSensitive,
          )
          if (nextText !== match.translationText) {
            await call(commands.setTranslation, match.layerId, nextText)
            replacedCount += 1
            updatedOnPage += 1
          }
        }
        if (updatedOnPage > 0) {
          try {
            const updatedPrep = await invoke(commands.prepareCanvasPage, targetPageId)
            if (updatedPrep) {
              queryClient.setQueryData(preparedPageKey(targetPageId), updatedPrep)
            }
          } catch {
            // Best-effort cache update for background pages.
          }
        }
      }
    } catch {
      failed = true
    } finally {
      if (initialActive && currentActive !== initialActive) {
        try {
          await call(commands.selectPage, initialActive)
        } catch {
          // Ignore restore failure after cleanup.
        }
      }
      await refresh(projectKey, pagesKey, pageKey)
      if (projectActionIsCurrent(captured)) {
        setFrReplacing(false)
        if (failed) {
          setFrStatusMessage(t('glossary.findReplaceFailed', 'Find and replace failed.'))
        } else {
          setFrMatches([])
          setFrStatusMessage(
            t('glossary.findReplaceDone', 'Replaced {{count}} layer(s).', {
              count: replacedCount,
            }),
          )
        }
      }
    }
  }

  const handleAddFindReplaceToGlossary = async () => {
    const source = findText.trim()
    const translation = normalizeGlossaryTranslation(replaceText)
    if (!source || !translation || processing) return
    const captured = { ...projectGeneration.current }
    try {
      await add.mutateAsync({
        revision: glossary.revision,
        draft: {
          source,
          translation,
          kind: 'term',
          enabled: true,
          character: null,
        },
      })
      if (projectActionIsCurrent(captured)) {
        setFrStatusMessage(t('glossary.addedToGlossary', 'Added term to glossary.'))
      }
    } catch {
      // The scoped mutation reports current-project failures.
    }
  }

  const readImport = async (file: File | undefined) => {
    if (!file || !projectName) return
    const request = {
      projectName,
      generation: importGeneration.current.generation + 1,
    }
    importGeneration.current = request
    setImportError(null)
    setImportState(null)
    setImportOpen(false)
    const requestIsCurrent = () =>
      request.projectName === importGeneration.current.projectName &&
      request.generation === importGeneration.current.generation
    let document: string
    try {
      document = parseGlossaryDocument(await file.text())
    } catch {
      if (requestIsCurrent()) setImportError(t('glossary.importMalformed'))
      if (requestIsCurrent() && fileInput.current) fileInput.current.value = ''
      return
    }
    if (!requestIsCurrent()) return
    try {
      const preview = await previewImport.mutateAsync(document)
      if (!requestIsCurrent()) return
      setImportState({ ...request, document, preview })
      setImportOpen(true)
    } catch (error) {
      if (!requestIsCurrent()) return
      reportError(error)
      setImportError(t('glossary.importFailed'))
    } finally {
      if (requestIsCurrent() && fileInput.current) fileInput.current.value = ''
    }
  }

  const apply = async (strategy: GlossaryImportStrategy, confirmLanguageMismatch: boolean) => {
    if (!activeImport || processing) return
    const capturedProject = { ...projectGeneration.current }
    const capturedImport = {
      projectName: activeImport.projectName,
      generation: activeImport.generation,
    }
    try {
      await applyImport.mutateAsync({
        revision: glossary.revision,
        document: activeImport.document,
        strategy,
        confirmLanguageMismatch,
      })
    } catch {
      return
    }
    if (
      projectActionIsCurrent(capturedProject) &&
      capturedImport.projectName === importGeneration.current.projectName &&
      capturedImport.generation === importGeneration.current.generation
    ) {
      setImportOpen(false)
      setImportState(null)
    }
  }

  return (
    <section className='flex h-full min-h-0 flex-col' aria-label={t('glossary.title')}>
      <header className='shrink-0 border-b border-border/70 p-2.5'>
        <div className='flex flex-wrap items-center gap-1.5'>
          <Switch
            size='sm'
            aria-label={t('glossary.enable')}
            checked={glossary.enabled}
            disabled={processing}
            onCheckedChange={(enabled) => toggle.mutate({ revision: glossary.revision, enabled })}
          />
          <div className='min-w-max shrink-0 flex-1'>
            <p className='whitespace-nowrap text-[11px] font-semibold'>{t('glossary.title')}</p>
            <p
              className={`text-[9px] ${status === 'stale' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}
            >
              {statusLabel}
            </p>
          </div>
          <Button
            size='sm'
            variant={status === 'stale' ? 'secondary' : 'outline'}
            className='h-7 px-2 text-[10px]'
            disabled={processing}
            aria-label={scanLabel}
            onClick={() => void runScan()}
          >
            <ScanSearch className='size-3' />
            {scanLabel}
          </Button>
          <Button
            size='sm'
            variant='outline'
            className='h-7 px-2 text-[10px]'
            disabled={processing || qaPending}
            aria-label={t('glossary.verifyQa', 'Verify QA')}
            onClick={() => void runVerifyQa()}
          >
            <ShieldCheck className='size-3' />
            {t('glossary.verifyQa', 'Verify QA')}
          </Button>
          <Button
            size='sm'
            variant={findReplaceOpen ? 'secondary' : 'outline'}
            className='h-7 px-2 text-[10px]'
            aria-label={t('glossary.findReplace', 'Find & Replace')}
            aria-pressed={findReplaceOpen}
            data-testid='toggle-find-replace'
            onClick={() => setFindReplaceOpen((prev) => !prev)}
          >
            <Replace className='size-3' />
          </Button>
          <GlossarySettingsPopover compact />
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size='icon-sm'
                  variant='ghost'
                  aria-label={t('glossary.actions')}
                  disabled={processing}
                />
              }
            >
              <MoreHorizontal className='size-3.5' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-52'>
              <DropdownMenuItem onClick={() => setAdding(true)}>
                <Plus /> {t('glossary.add')}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={allEligible.length === 0}
                onClick={() => translateIds(allEligible)}
              >
                <Languages /> {t('glossary.translateUntranslated')}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={glossary.entries.length === 0 || processing}
                onClick={() => classify.mutate({ revision: glossary.revision, ids: null })}
              >
                <Sparkles /> {t('glossary.classifyNames', 'Classify Names (AI)')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => fileInput.current?.click()}>
                <FileUp /> {t('glossary.import')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportGlossary.mutate()}>
                <Download /> {t('glossary.export')}
              </DropdownMenuItem>
              {untranslatedIds.length > 0 || glossary.entries.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  {untranslatedIds.length > 0 ? (
                    <DropdownMenuItem
                      className='text-destructive focus:text-destructive'
                      disabled={processing}
                      onClick={() => void deleteUntranslated()}
                    >
                      <Trash2 /> {t('glossary.deleteUntranslated')} ({untranslatedIds.length})
                    </DropdownMenuItem>
                  ) : null}
                  {glossary.entries.length > 0 ? (
                    <DropdownMenuItem
                      className='text-destructive focus:text-destructive'
                      disabled={processing}
                      onClick={() => void clearAllEntries()}
                    >
                      <Trash2 /> {t('glossary.clearAll')} ({glossary.entries.length})
                    </DropdownMenuItem>
                  ) : null}
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={fileInput}
            hidden
            type='file'
            accept='application/json,.json'
            onChange={(event) => void readImport(event.currentTarget.files?.[0])}
          />
        </div>
        <WorkflowStatus job={activeGlossaryJob} scanned={status === 'available'} />
        {activeScanSummary ? (
          <p
            role='status'
            aria-live='polite'
            className='mt-2 rounded-md bg-muted/35 px-2 py-1.5 text-[10px] text-muted-foreground'
          >
            {activeScanSummary.status === 'no_source_text'
              ? t('glossary.scanNoSourceText')
              : activeScanSummary.status === 'no_terms_found'
                ? t('glossary.scanNoTermsFound', {
                    sourceTextCount: activeScanSummary.sourceTextCount,
                  })
                : t('glossary.scanUpdated', {
                    sourceTextCount: activeScanSummary.sourceTextCount,
                    candidateOccurrenceCount: activeScanSummary.candidateOccurrenceCount,
                    distinctTermCount: activeScanSummary.distinctTermCount,
                    addedEntryCount: activeScanSummary.addedEntryCount,
                    matchedEntryCount: activeScanSummary.matchedEntryCount,
                  })}
          </p>
        ) : null}
        {combinedQaIssues !== null ? (
          <details
            open
            className='mt-2 rounded-md border border-border/70 bg-muted/20 p-2 text-[10px]'
          >
            <summary className='flex cursor-pointer items-center justify-between font-medium select-none'>
              <span>
                {combinedQaIssues.length === 0
                  ? t('glossary.qaPassed', 'QA passed (0 issues)')
                  : t('glossary.qaIssuesCount', {
                      count: combinedQaIssues.length,
                      defaultValue: '{{count}} QA issues',
                    })}
              </span>
              <Badge
                variant={combinedQaIssues.length === 0 ? 'secondary' : 'destructive'}
                className='h-4 px-1.5 text-[9px]'
              >
                {combinedQaIssues.length}
              </Badge>
            </summary>
            {combinedQaIssues.length > 0 ? (
              <>
                <div className='mt-1.5 flex flex-wrap gap-1'>
                  {(
                    [
                      ['all', t('glossary.qaFilter.all', 'All')],
                      ['cross_chapter_speaker_drift', t('glossary.qaFilter.speakerDrift', 'Speaker Drift')],
                      ['speaker_first_person_mismatch', t('glossary.qaFilter.firstPerson', '1st Person')],
                      ['speaker_honorific_conflict', t('glossary.qaFilter.honorifics', 'Honorifics')],
                      ['forbidden_variant_used', t('glossary.qaFilter.forbidden', 'Forbidden')],
                      ['missing_glossary_term', t('glossary.qaFilter.missingTerm', 'Missing Term')],
                      ['untranslated_source_leak', t('glossary.qaFilter.untranslatedLeak', 'Untranslated')],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type='button'
                      onClick={() => setQaKindFilter(value)}
                      className={`rounded px-1.5 py-0.5 text-[9px] font-medium transition-colors ${
                        qaKindFilter === value
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {(filteredQaIssues ?? []).length === 0 ? (
                  <p className='mt-2 text-[10px] text-muted-foreground'>
                    {t('glossary.qaFilterEmpty', 'No QA issues match this filter.')}
                  </p>
                ) : (
                  <ul className='mt-2 max-h-40 space-y-1 overflow-y-auto'>
                    {(filteredQaIssues ?? []).map((issue, idx) => (
                      <li key={`${issue.layerId}-${issue.kind}-${idx}`}>
                        <button
                          type='button'
                          className='flex w-full items-start gap-1.5 rounded px-1.5 py-1 text-left hover:bg-muted/60'
                          onClick={() => {
                            void focusPageEntity(issue.pageId, issue.layerId).catch(reportError)
                          }}
                        >
                          <Badge
                            variant={issue.severity === 'error' ? 'destructive' : 'secondary'}
                            className='mt-0.5 h-3.5 shrink-0 px-1 text-[8px] uppercase'
                          >
                            {issue.severity}
                          </Badge>
                          <span className='min-w-0 flex-1'>
                            <span className='block truncate font-medium text-foreground'>
                              {issue.message}
                            </span>
                            <span className='block truncate text-[9px] text-muted-foreground'>
                              {issue.chapter ? `${issue.chapter} · ` : ''}
                              {issue.pageLabel}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : null}
          </details>
        ) : null}
        {projectName ? (
          <div className='mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[10px]'>
            <span className='font-medium text-muted-foreground'>
              {t('glossary.seriesMemoryPack', 'Series Memory')}
            </span>
            <div className='flex items-center gap-1'>
              <Button
                type='button'
                size='xs'
                variant='outline'
                className='h-6 px-2 text-[9px]'
                disabled={seriesPackBusy || processing}
                onClick={() => void handleSyncSeriesPack()}
              >
                {t('glossary.syncSeriesPack', 'Save Pack')}
              </Button>
              {seriesPacks.length > 0 ? (
                <>
                  <select
                    aria-label={t('glossary.seriesMemoryPack', 'Series Memory')}
                    value={selectedPackId || seriesPacks[0]!.id}
                    disabled={seriesPackBusy || processing}
                    onChange={(event) => setSelectedPackId(event.currentTarget.value)}
                    className='h-6 max-w-28 rounded border border-input bg-background px-1 text-[9px] text-foreground'
                  >
                    {!findSeriesMemoryPackForProject(projectName) ? (
                      <option value='__new__'>
                        {t('glossary.createProjectPack', {
                          name: projectName,
                          defaultValue: '+ New ({{name}})',
                        })}
                      </option>
                    ) : null}
                    {seriesPacks.map((pack) => (
                      <option key={pack.id} value={pack.id}>
                        {pack.name} ({pack.entryCount})
                      </option>
                    ))}
                  </select>
                  <Button
                    type='button'
                    size='xs'
                    variant='ghost'
                    className='h-6 px-2 text-[9px]'
                    disabled={
                      seriesPackBusy ||
                      processing ||
                      selectedPackId === '__new__' ||
                      !(selectedPackId || seriesPacks[0]?.id)
                    }
                    onClick={() =>
                      void handleMergeSeriesPack(selectedPackId || seriesPacks[0]!.id)
                    }
                  >
                    {t('glossary.mergeSeriesPack', 'Merge Latest')}
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
        {importError ? (
          <div role='alert' className='mt-2 flex items-start gap-1.5 text-[10px] text-destructive'>
            <span className='min-w-0 flex-1'>{importError}</span>
            <Button
              size='icon-xs'
              variant='ghost'
              aria-label={t('glossary.dismissImportError')}
              onClick={() => setImportError(null)}
            >
              <X className='size-3' />
            </Button>
          </div>
        ) : null}
        {findReplaceOpen ? (
          <div
            className='mt-2 space-y-1.5 rounded-md border border-border/80 bg-muted/30 p-2'
            data-testid='project-find-replace-panel'
          >
            <div className='grid grid-cols-2 gap-1.5'>
              <Input
                value={findText}
                placeholder={t('glossary.findPlaceholder', 'Find in translations...')}
                aria-label={t('glossary.findPlaceholder', 'Find in translations...')}
                data-testid='find-replace-search'
                disabled={frSearching || frReplacing}
                className='h-7 text-[11px]'
                onChange={(event) => {
                  setFindText(event.currentTarget.value)
                  setFrMatches([])
                  setFrStatusMessage(null)
                }}
              />
              <Input
                value={replaceText}
                placeholder={t('glossary.replacePlaceholder', 'Replace with...')}
                aria-label={t('glossary.replacePlaceholder', 'Replace with...')}
                data-testid='find-replace-target'
                disabled={frSearching || frReplacing}
                className='h-7 text-[11px]'
                onChange={(event) => setReplaceText(event.currentTarget.value)}
              />
            </div>
            <div className='flex flex-wrap items-center gap-1.5'>
              <label className='mr-auto flex cursor-pointer items-center gap-1 text-[10px] text-muted-foreground select-none'>
                <input
                  type='checkbox'
                  checked={caseSensitive}
                  disabled={frSearching || frReplacing}
                  data-testid='find-replace-case'
                  className='size-3 accent-primary'
                  onChange={(event) => {
                    setCaseSensitive(event.currentTarget.checked)
                    setFrMatches([])
                    setFrStatusMessage(null)
                  }}
                />
                {t('glossary.caseSensitive', 'Case sensitive')}
              </label>
              <Button
                size='sm'
                variant='outline'
                className='h-6 px-2 text-[10px]'
                disabled={findText.length === 0 || frSearching || frReplacing}
                data-testid='find-replace-find'
                onClick={() => void handleFindMatches()}
              >
                {t('glossary.find', 'Find')}
              </Button>
              <Button
                size='sm'
                variant='default'
                className='h-6 px-2 text-[10px]'
                disabled={findText.length === 0 || frSearching || frReplacing}
                data-testid='find-replace-apply'
                onClick={() => void handleReplaceAll()}
              >
                {t('glossary.replaceAll', 'Replace All')}
              </Button>
              <Button
                size='sm'
                variant='outline'
                className='h-6 px-2 text-[10px]'
                disabled={!findText.trim() || !replaceText.trim() || processing}
                data-testid='find-replace-add-glossary'
                onClick={() => void handleAddFindReplaceToGlossary()}
              >
                {t('glossary.addToGlossaryShort', '+ Glossary')}
              </Button>
            </div>
            {frStatusMessage ? (
              <p className='text-[10px] text-muted-foreground' role='status'>
                {frStatusMessage}
              </p>
            ) : null}
            {frMatches.length > 0 ? (
              <ul
                className='max-h-32 space-y-1 overflow-y-auto border-t border-border/60 pt-1.5'
                data-testid='find-replace-matches'
              >
                {frMatches.map((match) => (
                  <li key={`${match.pageId}:${match.layerId}`}>
                    <button
                      type='button'
                      className='flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left text-[10px] hover:bg-accent'
                      onClick={() => void focusPageEntity(match.pageId, match.layerId)}
                    >
                      <span className='truncate font-medium'>{match.translationText}</span>
                      <span className='shrink-0 text-muted-foreground'>{match.pageLabel}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className='shrink-0 space-y-2 border-b border-border/70 p-2.5'>
        <div className='relative'>
          <Search className='pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground' />
          <Input
            type='search'
            aria-label={t('glossary.search')}
            placeholder={t('glossary.searchPlaceholder')}
            value={query}
            className='h-7 pr-2 pl-7 text-[11px]'
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <Select
            value={kind}
            items={{
              all: t('glossary.allCategories'),
              ...Object.fromEntries(
                glossaryKinds.map((item) => [item, t(`glossary.kinds.${item}`)]),
              ),
            }}
            onValueChange={(value) => value && setKind(value as GlossaryKind | 'all')}
          >
            <SelectTrigger size='sm' className='w-full' aria-label={t('glossary.categoryFilter')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>{t('glossary.allCategories')}</SelectItem>
              {glossaryKinds.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`glossary.kinds.${item}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={state}
            items={Object.fromEntries(
              ['all', 'translated', 'untranslated', 'disabled', 'not-present'].map((item) => [
                item,
                t(`glossary.filters.${item}`),
              ]),
            )}
            onValueChange={(value) => value && setState(value as GlossaryStateFilter)}
          >
            <SelectTrigger size='sm' className='w-full' aria-label={t('glossary.stateFilter')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(['all', 'translated', 'untranslated', 'disabled', 'not-present'] as const).map(
                (item) => (
                  <SelectItem key={item} value={item}>
                    {t(`glossary.filters.${item}`)}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        </div>
      </div>

      {selected.size > 0 ? (
        <div className='flex shrink-0 items-center gap-1.5 border-b bg-muted/30 px-2.5 py-1.5'>
          <span className='min-w-0 flex-1 text-[10px] text-muted-foreground'>
            {t('glossary.selectedCount', { count: selected.size })}
          </span>
          <Button
            size='sm'
            variant='ghost'
            className='h-6 px-1.5 text-[9px]'
            disabled={processing || selectedEligible.length === 0}
            onClick={() => translateIds(selectedEligible)}
          >
            <Languages className='size-3' /> {t('glossary.translateSelected')}
          </Button>
          <Button
            size='sm'
            variant='ghost'
            className='h-6 px-1.5 text-[9px]'
            disabled={processing}
            onClick={() =>
              classify.mutate({
                revision: glossary.revision,
                ids: Array.from(selected),
              })
            }
          >
            <Sparkles className='size-3' /> {t('glossary.classifySelected', 'Classify Names')}
          </Button>
          <Button
            size='sm'
            variant='ghost'
            className='h-6 px-1.5 text-[9px] text-destructive'
            disabled={processing}
            aria-label={t('glossary.deleteSelected', { count: selected.size })}
            onClick={deleteSelected}
          >
            <Trash2 className='size-3' />
          </Button>
        </div>
      ) : null}

      <div className='min-h-0 flex-1 overflow-y-auto p-2.5'>
        {adding ? (
          <ManualEntryForm
            disabled={processing}
            onCancel={() => setAdding(false)}
            onSave={(draft) => void saveEntry(draft)}
          />
        ) : null}
        {glossary.entries.length > 0 ? (
          <label className='mb-2 flex items-center gap-2 px-0.5 text-[10px] text-muted-foreground'>
            <Checkbox
              checked={filtered.length > 0 && filtered.every((entry) => selected.has(entry.id))}
              disabled={processing || filtered.length === 0}
              onCheckedChange={(checked) => {
                setSelected((current) => {
                  const next = new Set(current)
                  for (const entry of filtered) {
                    if (checked === true) next.add(entry.id)
                    else next.delete(entry.id)
                  }
                  return next
                })
              }}
            />
            <CheckSquare2 className='size-3' /> {t('glossary.selectVisible')}
          </label>
        ) : null}
        <div className='space-y-2'>
          {filtered.map((entry) => (
            <GlossaryEntryRow
              key={entry.id}
              entry={entry}
              selected={selected.has(entry.id)}
              disabled={processing}
              onSelect={(checked) =>
                setSelected((current) => {
                  const next = new Set(current)
                  if (checked) next.add(entry.id)
                  else next.delete(entry.id)
                  return next
                })
              }
              onUpdate={(patch) => update.mutate({ id: entry.id, patch })}
              onDelete={() => remove.mutate({ revision: glossary.revision, ids: [entry.id] })}
            />
          ))}
        </div>
        {filtered.length === 0 && !adding ? (
          <div className='flex min-h-40 flex-col items-center justify-center gap-2 px-4 text-center'>
            <BookOpenText className='size-5 text-muted-foreground' />
            <p className='text-[11px] font-medium'>
              {glossary.entries.length === 0 ? t('glossary.empty') : t('glossary.noResults')}
            </p>
            <p className='text-[10px] text-muted-foreground'>
              {glossary.entries.length === 0
                ? t('glossary.emptyDescription')
                : t('glossary.noResultsDescription')}
            </p>
          </div>
        ) : null}
      </div>

      <GlossaryImportDialog
        open={importOpen && activeImport !== null}
        preview={activeImport?.preview ?? null}
        pending={applyImport.isPending}
        onOpenChange={setImportOpen}
        onApply={(strategy, confirm) => void apply(strategy, confirm)}
      />
    </section>
  )
}

function WorkflowStatus({ job, scanned }: { job: Job | undefined; scanned: boolean }) {
  const { t } = useTranslation()
  if (!job) {
    return scanned ? (
      <p className='mt-2 text-[10px] text-muted-foreground'>{t('glossary.waitingConfirmation')}</p>
    ) : null
  }
  const phase =
    job.stage === 'translation' || (job as { kind?: string }).kind === 'glossary_translation'
      ? t('glossary.phase.translating')
      : (job as { phase?: { kind?: string } }).phase?.kind === 'preparing_ocr'
        ? t('glossary.phase.preparingOcr')
        : t('glossary.phase.extractingTerms')
  const percent =
    job.total > 0 ? Math.min(100, Math.round((job.completed / job.total) * 100)) : null
  return (
    <div role='status' className='mt-2 space-y-1'>
      <div className='flex items-center justify-between text-[10px]'>
        <span>{phase}</span>
        <span className='text-muted-foreground tabular-nums'>
          {percent === null ? null : `${percent}%`}
        </span>
      </div>
      <div
        role='progressbar'
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className='h-1 overflow-hidden rounded-full bg-muted'
      >
        <div
          className={`h-full bg-primary ${percent === null ? 'w-1/2' : ''}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  )
}

function ManualEntryForm({
  disabled,
  onCancel,
  onSave,
}: {
  disabled: boolean
  onCancel: () => void
  onSave: (draft: GlossaryEntryDraft) => void
}) {
  const { t } = useTranslation()
  const [source, setSource] = useState('')
  const [translation, setTranslation] = useState('')
  const [kind, setKind] = useState<GlossaryKind>('term')
  const sourceInput = useRef<HTMLInputElement>(null)
  useEffect(() => sourceInput.current?.focus(), [])

  return (
    <form
      className='mb-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5'
      onSubmit={(event) => {
        event.preventDefault()
        if (!source.trim()) return
        onSave({
          source: source.trim(),
          translation: normalizeGlossaryTranslation(translation),
          kind,
          enabled: true,
          character: null,
        })
      }}
    >
      <div className='grid grid-cols-2 gap-1.5'>
        <Input
          ref={sourceInput}
          aria-label={t('glossary.newSource')}
          value={source}
          disabled={disabled}
          className='h-7 text-[11px]'
          onChange={(event) => setSource(event.currentTarget.value)}
        />
        <Input
          aria-label={t('glossary.newTranslation')}
          value={translation}
          disabled={disabled}
          className='h-7 text-[11px]'
          onChange={(event) => setTranslation(event.currentTarget.value)}
        />
      </div>
      <div className='mt-2 flex items-center gap-1.5'>
        <Select
          value={kind}
          items={Object.fromEntries(
            glossaryKinds.map((item) => [item, t(`glossary.kinds.${item}`)]),
          )}
          onValueChange={(value) => value && setKind(value as GlossaryKind)}
        >
          <SelectTrigger size='sm' className='mr-auto' aria-label={t('glossary.newCategory')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {glossaryKinds.map((item) => (
              <SelectItem key={item} value={item}>
                {t(`glossary.kinds.${item}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type='button'
          size='sm'
          variant='ghost'
          className='h-6 text-[10px]'
          onClick={onCancel}
        >
          {t('common.cancel')}
        </Button>
        <Button
          type='submit'
          size='sm'
          className='h-6 text-[10px]'
          disabled={disabled || !source.trim()}
        >
          {t('glossary.saveTerm')}
        </Button>
      </div>
    </form>
  )
}

function Unavailable() {
  const { t } = useTranslation()
  return (
    <div className='flex h-full flex-col items-center justify-center gap-2 p-6 text-center'>
      <BookOpenText className='size-5 text-muted-foreground' />
      <p className='text-xs font-medium'>{t('glossary.unavailable')}</p>
      <p className='text-[10px] text-muted-foreground'>{t('glossary.unavailableDescription')}</p>
    </div>
  )
}
