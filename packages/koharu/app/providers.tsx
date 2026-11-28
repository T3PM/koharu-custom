'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { Channel } from '@tauri-apps/api/core'
import { useEffect, useRef, type ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'

import { GlassSynchronizer } from '@/components/app/GlassSynchronizer'
import { StartupView } from '@/components/app/StartupView'
import { Updater } from '@/components/app/Updater'
import ClientOnly from '@/components/ClientOnly'
import { defaultStartupState, isTauriRuntime, refreshTranslationModels } from '@/lib/backend'
import i18n from '@/lib/i18n'
import { clearProofreadAnchorPageId } from '@/lib/proofread-commits'
import { pageKey, pagesKey, projectKey, queryClient, refresh } from '@/lib/queries'
import { localProjectBackend } from '@/lib/sources/local-project'
import {
  receiveCanvas,
  receiveDownload,
  receiveStartupState,
  receiveJob,
  receiveResources,
  useKoharuStore,
} from '@/lib/store'
import {
  commands,
  type CanvasState,
  type Download,
  type Job,
  type ModelResources,
  type ProjectInfo,
} from '@koharu/bridge/protocol'
import { Toaster } from '@koharu/ui/components/toast'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

export interface DebouncedJobRefresher {
  notify: (job: Pick<Job, 'state' | 'completed'>, previousCompleted: number) => void
  cancel: () => void
}

export function createDebouncedJobRefresher(
  refreshFn: () => Promise<unknown> | void,
  delayMs = 250,
): DebouncedJobRefresher {
  let timer: ReturnType<typeof setTimeout> | null = null

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  return {
    notify(job, previousCompleted) {
      if (job.state !== 'running') {
        clear()
        void refreshFn()
        return
      }
      if (job.completed > previousCompleted && timer === null) {
        timer = setTimeout(() => {
          timer = null
          void refreshFn()
        }, delayMs)
      }
    },
    cancel: clear,
  }
}

export function Providers({ children }: { children: ReactNode }) {
  const runtime = useRef<{
    active: boolean
    bound: boolean
    jobRefresher: DebouncedJobRefresher | null
  }>({ active: false, bound: false, jobRefresher: null })

  useEffect(() => {
    const lifecycle = runtime.current
    lifecycle.active = true
    if (!lifecycle.bound) {
      lifecycle.bound = true
      const jobRefresher = createDebouncedJobRefresher(
        () => refresh(projectKey, pagesKey, pageKey).catch(() => undefined),
        250,
      )
      lifecycle.jobRefresher = jobRefresher
      const completed = new Map<string, number>()
      const channel = <T,>(receive: (value: T) => void) =>
        new Channel<T>((value) => {
          if (lifecycle.active) receive(value)
        })

      const startBrowserFallback = () => {
        void localProjectBackend
          .hydrateFromStorage()
          .catch(() => undefined)
          .finally(() => {
            if (lifecycle.active) receiveStartupState(defaultStartupState())
          })
      }

      if (isTauriRuntime()) {
        void localProjectBackend.hydrateFromStorage().catch(() => undefined)
        void refreshTranslationModels().catch(() => undefined)
      }

      try {
        const subscribePromise = commands.subscribe(
          channel<CanvasState>(receiveCanvas),
          channel<Job>((job) => {
            const previous = completed.get(job.id) ?? 0
            if (job.state === 'running') {
              completed.set(job.id, job.completed)
            } else {
              completed.delete(job.id)
            }
            receiveJob(job)
            jobRefresher.notify(job, previous)
          }),
          channel<Download>(receiveDownload),
          channel<ModelResources>(receiveResources),
          channel<ProjectInfo | null>((project) => {
            const previous = queryClient.getQueryData<ProjectInfo | null>(projectKey)
            queryClient.setQueryData(projectKey, project)
            if (previous?.name !== project?.name || (previous != null && project === null)) {
              queryClient.removeQueries({ queryKey: ['prepared-page'] })
              queryClient.removeQueries({ queryKey: ['adjacent-page-image'] })
              queryClient.removeQueries({ queryKey: ['adjacent-page-manifest'] })
              const store = useKoharuStore.getState()
              store.selectPages(project?.active_page ? [project.active_page] : [])
              store.selectLayers([])
              store.loadApprovedLayersForProject(project?.name)
              store.clearTmReusedLayers()
              store.setWorkspaceMode('canvas')
              clearProofreadAnchorPageId()
              store.clearChapterQaIssues()
              store.setManualQaIssues(null)
            }
            if (project) {
              if (previous?.name !== project.name || previous?.revision !== project.revision) {
                void queryClient.invalidateQueries({ queryKey: ['prepared-page'] })
              }
              void refresh(pagesKey, pageKey).catch(() => undefined)
            } else {
              queryClient.removeQueries({ queryKey: ['prepared-page'] })
              queryClient.removeQueries({ queryKey: ['adjacent-page-image'] })
              queryClient.removeQueries({ queryKey: ['adjacent-page-manifest'] })
              queryClient.setQueryData(pagesKey, [])
              queryClient.setQueryData(pageKey, null)
            }
          }),
        )

        if (!isTauriRuntime()) {
          void refreshTranslationModels().catch(() => undefined)
        }

        void subscribePromise
          .then(async (state) => {
            await localProjectBackend.hydrateFromStorage().catch(() => undefined)
            if (lifecycle.active) receiveStartupState(state)
          })
          .catch(() => {
            if (!isTauriRuntime()) {
              startBrowserFallback()
            }
          })
      } catch {
        if (!isTauriRuntime()) {
          startBrowserFallback()
        }
      }
    }

    return () => {
      lifecycle.active = false
      lifecycle.jobRefresher?.cancel()
    }
  }, [])

  useEffect(() => {
    const setLanguage = (language: string) => {
      document.documentElement.lang = language
    }
    setLanguage(i18n.language)
    i18n.on('languageChanged', setLanguage)
    return () => i18n.off('languageChanged', setLanguage)
  }, [])

  useEffect(() => {
    // Prevent the host webview from applying browser zoom; keep Ctrl+wheel for app handlers.
    const preventViewportScaling = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault()
    }

    window.addEventListener('wheel', preventViewportScaling, { capture: true, passive: false })
    return () => window.removeEventListener('wheel', preventViewportScaling, { capture: true })
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <TooltipProvider delay={0}>
          <GlassSynchronizer />
          <ClientOnly>
            <StartupBoundary>{children}</StartupBoundary>
            <Toaster />
          </ClientOnly>
        </TooltipProvider>
      </I18nextProvider>
    </QueryClientProvider>
  )
}

function StartupBoundary({ children }: { children: ReactNode }) {
  const initialized = useKoharuStore((state) => state.initialized)
  return initialized ? (
    <>
      {children}
      <Updater />
    </>
  ) : (
    <StartupView />
  )
}

export default Providers
