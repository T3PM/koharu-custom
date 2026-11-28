'use client'

import { useTranslation } from 'react-i18next'

import { InferenceControl } from '@/components/editor/InferenceControl'
import { call } from '@/lib/backend'
import {
  clearProofreadAnchorPageId,
  getProofreadAnchorPageId,
  setProofreadAnchorPageId,
} from '@/lib/proofread-commits'
import {
  pageKey,
  preparedPageKey,
  projectKey,
  queryClient,
  usePage,
  usePages,
  useProject,
} from '@/lib/queries'
import {
  pipelineStages,
  selectActiveQaIssues,
  useKoharuStore,
  type PipelineScope,
} from '@/lib/store'
import { commands, type ProjectInfo, type Scope, type Stage } from '@koharu/bridge/protocol'
import { cn } from '@koharu/ui/lib/utils'

export function CanvasCommandBar() {
  const { t } = useTranslation()
  const project = useProject().data
  const page = usePage().data
  const pages = usePages().data
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const jobs = useKoharuStore((state) => state.jobs)
  const workspaceMode = useKoharuStore((state) => state.workspaceMode)
  const setWorkspaceMode = useKoharuStore((state) => state.setWorkspaceMode)
  const chapterQaIssues = useKoharuStore((state) => state.chapterQaIssues)
  const manualQaIssues = useKoharuStore((state) => state.manualQaIssues)
  const qaLastUpdatedSource = useKoharuStore((state) => state.qaLastUpdatedSource)
  const running = Object.values(jobs).find((job) => job.state === 'running')

  const activePageSummary = (pages ?? []).find((p) => p.id === (page?.id ?? project?.active_page))
  const activeChapter = activePageSummary?.chapter ?? null
  const rawActiveQaIssues = selectActiveQaIssues(
    { chapterQaIssues, manualQaIssues, qaLastUpdatedSource },
    activeChapter,
  )
  const activeQaIssues =
    qaLastUpdatedSource === 'manual' && activeChapter !== null && rawActiveQaIssues
      ? rawActiveQaIssues.filter((issue) => (issue.chapter ?? null) === activeChapter)
      : rawActiveQaIssues
  const qaIssueCount = activeQaIssues?.length ?? 0

  const switchToCanvas = () => {
    if (workspaceMode === 'canvas') return
    const anchorPageId = getProofreadAnchorPageId()
    clearProofreadAnchorPageId()
    setWorkspaceMode('canvas')

    const currentActivePageId =
      queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page ??
      project?.active_page ??
      null
    if (anchorPageId && anchorPageId !== currentActivePageId) {
      void call(commands.selectPage, anchorPageId)
        .then((selection) => {
          if (selection?.project) {
            queryClient.setQueryData(projectKey, selection.project)
          }
          if (selection?.page) {
            queryClient.setQueryData(pageKey, selection.page)
          }
          useKoharuStore.getState().selectPages([anchorPageId])
        })
        .catch(() => undefined)
    }
  }

  const switchToProofread = () => {
    if (!page || workspaceMode === 'proofread') return
    const activePageId =
      queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page ??
      project?.active_page ??
      page.id
    if (activePageId) {
      void queryClient.invalidateQueries({ queryKey: preparedPageKey(activePageId) })
    }
    setProofreadAnchorPageId(activePageId)
    setWorkspaceMode('proofread')
  }

  const run = (selection: PipelineScope, stages: Stage[]) => {
    if (!page) return
    const scopeSummary = (pages ?? []).find((p) => p.id === page.id)
    const chapter = scopeSummary?.chapter ?? null
    const scope: Scope =
      selection === 'project'
        ? { scope: 'project' }
        : selection === 'selected-pages'
          ? { scope: 'pages', value: selectedPages }
          : selection === 'chapter'
            ? {
                scope: 'pages',
                value: (pages ?? [])
                  .filter((p) => (p.chapter ?? null) === chapter)
                  .map((p) => p.id),
              }
            : { scope: 'pages', value: [page.id] }
    const operation =
      stages.length === pipelineStages.length
        ? ({ operation: 'full' } as const)
        : stages.length === 1
          ? ({ operation: 'only', stage: stages[0]! } as const)
          : ({ operation: 'stages', stages } as const)
    void call(commands.process, scope, operation).catch(() => undefined)
  }

  return (
    <header className='flex h-10 shrink-0 items-center gap-2 border-b border-border/80 bg-[var(--surface-toolbar)] px-2.5'>
      <div
        role='group'
        aria-label={t('canvas.workspaceMode', 'Workspace mode')}
        className='inline-flex items-center rounded-md border border-border/70 bg-background/60 p-0.5'
      >
        <button
          type='button'
          disabled={!page && workspaceMode === 'canvas'}
          aria-pressed={workspaceMode === 'canvas'}
          onClick={switchToCanvas}
          className={cn(
            'inline-flex h-6 items-center rounded px-2 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
            workspaceMode === 'canvas'
              ? 'bg-primary text-primary-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t('canvas.canvasMode', 'Canvas')}
        </button>
        <button
          type='button'
          disabled={!page}
          aria-pressed={workspaceMode === 'proofread'}
          onClick={switchToProofread}
          className={cn(
            'inline-flex h-6 items-center gap-1.5 rounded px-2 text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
            workspaceMode === 'proofread'
              ? 'bg-primary text-primary-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <span>{t('canvas.proofreadMode', 'Proofread')}</span>
          {qaIssueCount > 0 && (
            <span
              data-testid='proofread-qa-badge'
              className={cn(
                'inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-4 font-semibold',
                workspaceMode === 'proofread'
                  ? 'bg-primary-foreground/20 text-primary-foreground'
                  : 'bg-destructive/15 text-destructive',
              )}
            >
              {qaIssueCount}
            </span>
          )}
        </button>
      </div>
      <div className='min-w-0 flex-1' />
      <InferenceControl disabled={!page || Boolean(running)} onRun={run} />
    </header>
  )
}
