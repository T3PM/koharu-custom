'use client'

import { Folder, FolderDown, FolderPlus, Globe, Plus, RefreshCw, Settings, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { call, reportError } from '@/lib/backend'
import { pageKey, pagesKey, projectKey, refresh } from '@/lib/queries'
import {
  checkWatchlistUpdates,
  getDefaultWatchlistStore,
  type WatchlistEntry,
} from '@/lib/sources'
import { useKoharuStore } from '@/lib/store'
import { commands, type ProjectSummary } from '@koharu/bridge/protocol'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '@koharu/ui/components/alert-dialog'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import { toast } from '@koharu/ui/components/toast'
import { Tooltip, TooltipContent, TooltipTrigger } from '@koharu/ui/components/tooltip'

export function StartView() {
  const { t } = useTranslation()
  const setSettingsOpen = useKoharuStore((state) => state.setSettingsOpen)
  const setAddSourceOpen = useKoharuStore((state) => state.setAddSourceOpen)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>('list')
  const [projectToDelete, setProjectToDelete] = useState<ProjectSummary | null>(null)
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>(() =>
    getDefaultWatchlistStore().list(),
  )
  const [checkingUpdates, setCheckingUpdates] = useState(false)

  useEffect(() => {
    const store = getDefaultWatchlistStore()
    setWatchlist(store.list())
    return store.subscribe(() => setWatchlist(store.list()))
  }, [])

  const handleCheckUpdates = async () => {
    if (checkingUpdates || watchlist.length === 0) return
    setCheckingUpdates(true)
    try {
      let hadError = false
      const updated = await checkWatchlistUpdates(watchlist, {
        onError: (_entry, err) => {
          hadError = true
          reportError(err)
        },
      })
      const pendingCount = updated.reduce((sum, entry) => sum + entry.pendingNewChapterIds.length, 0)
      if (!hadError) {
        toast.add({
          title:
            pendingCount > 0
              ? t('start.updatesFound', {
                  count: pendingCount,
                  defaultValue: `${pendingCount} new chapter(s) available`,
                })
              : t('start.noUpdatesFound', 'All tracked sources are up to date'),
        })
      }
    } catch (error) {
      reportError(error)
    } finally {
      setCheckingUpdates(false)
    }
  }

  const reload = useCallback(async () => {
    setBusy('list')
    try {
      setProjects(await call(commands.listProjects))
    } finally {
      setBusy(null)
    }
  }, [])

  useEffect(() => {
    void reload().catch(() => undefined)
  }, [reload])

  const importFolderAsProject = async () => {
    if (busy) return
    setBusy('import_folder')
    try {
      await call(commands.importFolderAsProject, null)
      await refresh(projectKey, pagesKey, pageKey)
    } catch {
      // Error already reported via call().
    } finally {
      setBusy(null)
    }
  }

  const createProject = async (event: FormEvent) => {
    event.preventDefault()
    const projectName = name.trim()
    if (!projectName || busy) return
    setBusy('create')
    try {
      await call(commands.createProject, projectName)
      await refresh(projectKey, pagesKey, pageKey)
      setName('')
    } catch {
      // Error already reported via call().
    } finally {
      setBusy(null)
    }
  }

  const openProject = async (project: ProjectSummary) => {
    if (busy) return
    setBusy(project.name)
    try {
      await call(commands.openProject, project.path)
      await refresh(projectKey, pagesKey, pageKey)
    } finally {
      setBusy(null)
    }
  }

  const deleteProject = async () => {
    const target = projectToDelete
    if (busy || !target) return
    setBusy(target.name)
    try {
      await call(commands.deleteProject, target.path)
      await reload()
      setProjectToDelete(null)
    } finally {
      setBusy(null)
    }
  }

  return (
    <AlertDialog
      open={projectToDelete !== null}
      onOpenChange={(open) => {
        if (!open && busy === null) setProjectToDelete(null)
      }}
    >
      <main className='koharu-aurora-canvas min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]'>
        <ScrollArea className='size-full'>
          <section
            className='mx-auto flex min-h-full w-full max-w-[960px] flex-col px-6 py-10 sm:px-10 sm:py-14'
            aria-labelledby='start-title'
          >
            <header className='flex items-center justify-between gap-6'>
              <div>
                <h1 id='start-title' className='text-[24px] font-semibold tracking-[-0.03em]'>
                  {t('start.title')}
                </h1>
                <p className='mt-1 text-[12px] leading-5 text-muted-foreground'>
                  {t('start.description')}
                </p>
              </div>
              <div className='flex shrink-0 items-center gap-2'>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type='button'
                        variant='ghost'
                        size='icon-sm'
                        className='size-8 shrink-0 rounded-xl text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
                        aria-label={t('menu.settings')}
                        onClick={() => setSettingsOpen(true)}
                      />
                    }
                  >
                    <Settings className='size-4' />
                  </TooltipTrigger>
                  <TooltipContent side='bottom'>{t('menu.settings')}</TooltipContent>
                </Tooltip>
              </div>
            </header>

            <div className='mt-7 grid min-h-[390px] overflow-hidden rounded-[20px] border border-border/80 bg-[var(--surface-panel)] md:grid-cols-[300px_minmax(0,1fr)]'>
              <aside className='flex flex-col border-b border-border/80 bg-[var(--surface-titlebar)]/55 p-6 md:border-r md:border-b-0'>
                <span className='grid size-10 place-items-center rounded-xl bg-accent text-accent-foreground'>
                  <FolderPlus className='size-[18px]' />
                </span>
                <h2 className='mt-5 text-[15px] font-semibold tracking-[-0.02em]'>
                  {t('start.newProject')}
                </h2>
                <p className='mt-1 max-w-[30ch] text-[11px] leading-[1.6] text-muted-foreground'>
                  {t('start.newDescription')}
                </p>

                <form className='mt-6 grid gap-2.5' onSubmit={createProject}>
                  <label htmlFor='project-name' className='text-[10px] font-medium text-foreground'>
                    {t('start.projectName')}
                  </label>
                  <Input
                    id='project-name'
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t('start.projectNamePlaceholder')}
                    aria-label={t('start.projectName')}
                    autoComplete='off'
                    disabled={busy !== null}
                    className='h-9 bg-background text-[11px]'
                  />
                  <Button
                    type='submit'
                    size='sm'
                    className='h-9 justify-center gap-1.5 text-[11px]'
                    disabled={!name.trim() || busy !== null}
                  >
                    <Plus className='size-3.5' />
                    {t('start.create')}
                  </Button>
                </form>

                <div className='mt-3 flex flex-col gap-2'>
                  <div className='flex items-center gap-2.5 py-0.5'>
                    <div className='h-px flex-1 bg-border/60' />
                    <span className='text-[10px] font-medium tracking-wider text-muted-foreground uppercase'>
                      {t('common.or', 'or')}
                    </span>
                    <div className='h-px flex-1 bg-border/60' />
                  </div>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    className='h-9 justify-center gap-1.5 text-[11px]'
                    disabled={busy !== null}
                    onClick={importFolderAsProject}
                  >
                    <FolderDown className='size-3.5' />
                    {t('start.importFolderProject', 'Import Folder as Project')}
                  </Button>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    className='h-9 justify-center gap-1.5 text-[11px]'
                    disabled={busy !== null && busy !== 'list'}
                    onClick={() => setAddSourceOpen(true)}
                  >
                    <Globe className='size-3.5 text-primary' />
                    {t('start.addSource', 'Add Source')}
                  </Button>
                </div>

                <p className='mt-auto pt-8 text-[10px] leading-4 text-muted-foreground'>
                  {t('start.storageHint')}
                </p>
              </aside>

              <section
                className='flex min-h-[320px] min-w-0 flex-col'
                aria-labelledby='project-list-title'
              >
                <header className='flex h-14 shrink-0 items-center justify-between border-b border-border/70 px-5'>
                  <div className='flex items-center'>
                    <h2 id='project-list-title' className='text-[12px] font-semibold'>
                      {t('start.yourProjects')}
                    </h2>
                    <span className='ml-2 rounded-full bg-muted px-2 py-0.5 text-[9px] text-muted-foreground tabular-nums'>
                      {projects.length}
                    </span>
                  </div>
                  {watchlist.length > 0 ? (
                    <Button
                      type='button'
                      size='xs'
                      variant='ghost'
                      className='h-7 gap-1 px-2 text-[10px]'
                      disabled={checkingUpdates}
                      onClick={() => void handleCheckUpdates()}
                    >
                      <RefreshCw
                        className={`size-3 ${checkingUpdates ? 'animate-spin' : ''}`}
                      />
                      {t('start.checkUpdates', 'Check Updates')}
                    </Button>
                  ) : null}
                </header>

                <ScrollArea
                  className='min-h-0 flex-1'
                  viewportClassName='p-2'
                  aria-busy={busy === 'list'}
                >
                  {busy === 'list' && projects.length === 0 ? (
                    <p className='grid min-h-full place-items-center text-[11px] text-muted-foreground'>
                      {t('start.loadingProjects')}
                    </p>
                  ) : projects.length === 0 ? (
                    <div
                      className='grid min-h-full place-items-center px-6 text-center'
                      role='status'
                    >
                      <div>
                        <span className='mx-auto grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground'>
                          <Folder className='size-[18px]' />
                        </span>
                        <p className='mt-3 text-[12px] font-medium'>{t('start.emptyTitle')}</p>
                        <p className='mt-1 text-[10px] leading-4 text-muted-foreground'>
                          {t('start.emptyDescription')}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <ul className='grid gap-0.5' aria-label={t('start.projectList')}>
                      {projects.map((project) => (
                        <li
                          key={project.path}
                          className='group flex min-w-0 items-center rounded-lg hover:bg-foreground/[0.045]'
                        >
                          <button
                            type='button'
                            className='flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'
                            onClick={() => void openProject(project).catch(() => undefined)}
                            disabled={busy !== null}
                          >
                            <span className='grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground'>
                              <Folder className='size-4' />
                            </span>
                            <span className='min-w-0 flex-1'>
                              <span className='flex items-center gap-2'>
                                <span className='truncate text-[11px] font-medium'>
                                  {project.name}
                                </span>
                                {(() => {
                                  const matchingEntries = watchlist.filter(
                                    (w) =>
                                      w.linkedProjectPath === project.path ||
                                      w.linkedProjectName === project.name,
                                  )
                                  const uniqueChapterIds = new Set(
                                    matchingEntries.flatMap((w) => w.pendingNewChapterIds),
                                  )
                                  const count = uniqueChapterIds.size
                                  if (count <= 0) return null
                                  return (
                                    <span className='shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[9px] font-medium text-primary tabular-nums'>
                                      {t('start.newChaptersBadge', {
                                        count,
                                        defaultValue: `${count} New`,
                                      })}
                                    </span>
                                  )
                                })()}
                              </span>
                              <span className='mt-0.5 block truncate text-[9px] text-muted-foreground' title={project.path}>
                                {project.path}
                              </span>
                            </span>
                          </button>
                          <Button
                            type='button'
                            size='icon-sm'
                            variant='ghost'
                            className='mr-2 size-7 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100'
                            aria-label={t('start.deleteLabel', { name: project.name })}
                            onClick={() => setProjectToDelete(project)}
                            disabled={busy !== null}
                          >
                            <Trash2 className='size-3.5' />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </ScrollArea>
              </section>
            </div>
          </section>
        </ScrollArea>
      </main>

      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogMedia className='bg-destructive/10 text-destructive'>
            <Trash2 className='size-5' />
          </AlertDialogMedia>
          <AlertDialogTitle>{t('start.deleteTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('start.deleteDescription', { name: projectToDelete?.name })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy !== null}>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant='destructive'
            disabled={busy !== null}
            aria-busy={busy !== null}
            onClick={() => void deleteProject().catch(() => undefined)}
          >
            {busy !== null ? t('start.deleting') : t('start.deleteAction')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
