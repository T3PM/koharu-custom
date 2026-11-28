'use client'

import {
  QueryClient,
  type QueryKey,
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
} from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

import { commands } from '@koharu/bridge/protocol'
import type {
  BalloonShape,
  CharacterProfile,
  EntityId,
  FontFamily,
  GlossaryEntryDraft,
  GlossaryEntryPatch,
  GlossaryImportStrategy,
  GlossaryView,
  Page,
  Preferences,
  ProjectInfo,
} from '@koharu/bridge/protocol'

import { call, invoke, reportError } from './backend'
import { createGlossaryEntryUpdateQueue, type GlossaryEntryUpdateQueue } from './glossary'
import { clearProofreadAnchorPageId } from './proofread-commits'
import { localProjectBackend, type LocalHydrationPayload } from './sources/local-project'
import { hydrateLocalCanvasState, useKoharuStore } from './store'

export const projectKey = ['project'] as const
export const pagesKey = ['pages'] as const
export const pageKey = ['page'] as const
export const glossaryKey = (projectName: string | undefined) => ['glossary', projectName] as const
export const preparedPageKey = (page: string) => ['prepared-page', page] as const
export const fontsKey = ['fonts'] as const

const projectQuery = queryOptions({
  queryKey: projectKey,
  queryFn: () => call(commands.getProject),
})

const pagesQuery = queryOptions({
  queryKey: pagesKey,
  queryFn: () => call(commands.getPages),
})

const pageQuery = queryOptions({
  queryKey: pageKey,
  queryFn: () => call(commands.getPage),
})

const fontsQuery = queryOptions({
  queryKey: fontsKey,
  queryFn: () => call(commands.getFonts),
})

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    },
  },
})

export function useProject(enabled = true) {
  return useQuery({ ...projectQuery, enabled })
}

export function usePages(enabled = true) {
  return useQuery({ ...pagesQuery, enabled })
}

export function usePage(enabled = true) {
  return useQuery({ ...pageQuery, enabled })
}

export function useGlossary(projectName: string | undefined) {
  return useQuery({
    queryKey: glossaryKey(projectName),
    queryFn: () => call(commands.getGlossary),
    enabled: projectName !== undefined,
  })
}

export function useFonts(enabled = true) {
  return useQuery({ ...fontsQuery, enabled })
}

export function useFontPreview(font: FontFamily | undefined, enabled = true) {
  return useQuery({
    queryKey: ['font-preview', font?.name],
    queryFn: async () => {
      if (!font) return null
      try {
        return new Uint8Array(await invoke(commands.getFontPreview, font.name))
      } catch {
        return null
      }
    },
    enabled: enabled && font !== undefined,
    gcTime: 5 * 60 * 1000,
  })
}

export function useCommand<Args extends unknown[], Result>(
  key: QueryKey,
  command: (...args: Args) => Promise<Result>,
  label: string,
  onSuccess?: () => Promise<void>,
) {
  const busy = useIsMutating({ mutationKey: key }) > 0
  const mutation = useMutation({
    mutationKey: key,
    mutationFn: (args: Args) => call(command, ...args),
    meta: { activity: label },
    onSuccess,
  })
  return { run: (...args: Args) => mutation.mutate(args), busy }
}

export function useImportPages() {
  const { run, busy } = useCommand(
    ['import-pages'],
    (source: Parameters<typeof commands.import>[0], chapter: string | null = null) =>
      invoke(commands.import, source, chapter),
    'navigator.importing',
    () => refresh(projectKey, pagesKey, pageKey),
  )
  return { importPages: run, importing: busy }
}

interface GlossaryScope {
  projectName: string | undefined
  generation: number
}

function useGlossaryScope(projectName: string | undefined) {
  const scope = useRef<GlossaryScope>({ projectName, generation: 0 })
  if (scope.current.projectName !== projectName) {
    scope.current = { projectName, generation: scope.current.generation + 1 }
  }
  return scope
}

function captureGlossaryScope(scope: { current: GlossaryScope }): GlossaryScope {
  return { ...scope.current }
}

function currentProjectName(): string | undefined {
  return queryClient.getQueryData<ProjectInfo | null>(projectKey)?.name
}

function glossaryScopeIsCurrent(
  scope: { current: GlossaryScope },
  captured: GlossaryScope | undefined,
): captured is GlossaryScope & { projectName: string } {
  return (
    captured !== undefined &&
    captured.projectName !== undefined &&
    captured.projectName === scope.current.projectName &&
    captured.generation === scope.current.generation &&
    captured.projectName === currentProjectName()
  )
}

async function updateGlossaryCaches(
  scope: { current: GlossaryScope },
  captured: GlossaryScope | undefined,
  view?: GlossaryView,
  options: { invalidateGlossary?: boolean } = {},
): Promise<void> {
  if (!glossaryScopeIsCurrent(scope, captured)) return
  const key = glossaryKey(captured.projectName)
  if (view) {
    const project = queryClient.getQueryData<ProjectInfo | null>(projectKey)
    if (!project || view.revision >= project.revision) queryClient.setQueryData(key, view)
  }
  const invalidations = [queryClient.invalidateQueries({ queryKey: projectKey, exact: true })]
  if (options.invalidateGlossary !== false) {
    invalidations.push(queryClient.invalidateQueries({ queryKey: key, exact: true }))
  }
  await Promise.all(invalidations)
}

async function recoverGlossaryMutation(
  scope: { current: GlossaryScope },
  captured: GlossaryScope | undefined,
  error: unknown,
): Promise<void> {
  if (!glossaryScopeIsCurrent(scope, captured)) return
  reportError(error)
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: projectKey, exact: true }),
    queryClient.invalidateQueries({ queryKey: glossaryKey(captured.projectName), exact: true }),
  ])
}

export function useScanGlossary(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'scan'],
    mutationFn: () => invoke(commands.scanGlossary),
    meta: { activity: 'glossary.scanning' },
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (result, _, captured) =>
      updateGlossaryCaches(scope, captured, result.glossary, { invalidateGlossary: false }),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useSetGlossaryEnabled(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'toggle'],
    mutationFn: ({ revision, enabled }: { revision: number; enabled: boolean }) =>
      invoke(commands.setGlossaryEnabled, revision, enabled),
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (view, _, captured) => updateGlossaryCaches(scope, captured, view),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useAddGlossaryEntry(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'add'],
    mutationFn: ({ revision, draft }: { revision: number; draft: GlossaryEntryDraft }) =>
      invoke(commands.addGlossaryEntry, revision, draft),
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (view, _, captured) => updateGlossaryCaches(scope, captured, view),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useUpdateGlossaryEntry(revision: number, projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  const owner = useRef<{
    scope: GlossaryScope
    queue: GlossaryEntryUpdateQueue
  } | null>(null)
  const revisionRef = useRef(revision)
  revisionRef.current = revision

  useEffect(() => {
    const ownerScope = captureGlossaryScope(scope)
    let nextOwner!: { scope: GlossaryScope; queue: GlossaryEntryUpdateQueue }
    nextOwner = {
      scope: ownerScope,
      queue: createGlossaryEntryUpdateQueue({
        initialRevision: revisionRef.current,
        owner: ownerScope,
        isOwnerCurrent: (captured) =>
          owner.current === nextOwner && glossaryScopeIsCurrent(scope, captured),
        execute: (expectedRevision, id, patch) =>
          invoke(commands.updateGlossaryEntry, expectedRevision, id, patch),
        onResponse: async (view, current) => {
          if (current) await updateGlossaryCaches(scope, ownerScope, view)
        },
      }),
    }
    owner.current = nextOwner
    return () => {
      nextOwner.queue.cancel()
      if (owner.current === nextOwner) {
        owner.current = null
      }
    }
  }, [projectName, scope])

  useEffect(() => {
    owner.current?.queue.setRevision(revision)
  }, [revision, projectName])

  return useMutation({
    mutationKey: ['glossary', projectName, 'update'],
    mutationFn: async ({ id, patch }: { id: string; patch: GlossaryEntryPatch }) => {
      const mutationOwner = owner.current
      if (!mutationOwner) return undefined
      try {
        return await mutationOwner.queue.enqueue(id, patch)
      } catch (error) {
        if (owner.current === mutationOwner) {
          await recoverGlossaryMutation(scope, mutationOwner.scope, error)
        }
        throw error
      }
    },
  })
}

export function useDeleteGlossaryEntries(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'delete'],
    mutationFn: ({ revision, ids }: { revision: number; ids: string[] }) =>
      invoke(commands.deleteGlossaryEntries, revision, ids),
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (view, _, captured) => updateGlossaryCaches(scope, captured, view),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useTranslateGlossaryEntries(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'translate'],
    mutationFn: ({ revision, ids }: { revision: number; ids: string[] | null }) =>
      invoke(commands.translateGlossaryEntries, revision, ids),
    meta: { activity: 'glossary.translating' },
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (_, __, captured) => updateGlossaryCaches(scope, captured),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useClassifyGlossaryEntries(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'classify'],
    mutationFn: ({ revision, ids }: { revision: number; ids: string[] | null }) =>
      invoke(commands.classifyGlossaryEntries, revision, ids),
    meta: { activity: 'glossary.classifying' },
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (_, __, captured) => updateGlossaryCaches(scope, captured),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function usePreviewGlossaryImport(projectName: string | undefined) {
  return useMutation({
    mutationKey: ['glossary', projectName, 'import-preview'],
    mutationFn: (document: string) => invoke(commands.previewGlossaryImport, document),
  })
}

export function useApplyGlossaryImport(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'import-apply'],
    mutationFn: ({
      revision,
      document,
      strategy,
      confirmLanguageMismatch,
    }: {
      revision: number
      document: string
      strategy: GlossaryImportStrategy
      confirmLanguageMismatch: boolean
    }) =>
      invoke(
        commands.applyGlossaryImport,
        revision,
        document,
        strategy,
        confirmLanguageMismatch,
      ),
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (view, _, captured) => updateGlossaryCaches(scope, captured, view),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useExportGlossary(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'export'],
    mutationFn: () => invoke(commands.exportGlossary),
    meta: { activity: 'glossary.exporting' },
    onMutate: () => captureGlossaryScope(scope),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useUpdateCharacterProfile(projectName: string | undefined) {
  const scope = useGlossaryScope(projectName)
  return useMutation({
    mutationKey: ['glossary', projectName, 'character-profile'],
    mutationFn: ({
      revision,
      entryId,
      profile,
    }: {
      revision: number
      entryId: string
      profile: CharacterProfile | null
    }) => invoke(commands.updateCharacterProfile, revision, entryId, profile),
    onMutate: () => captureGlossaryScope(scope),
    onSuccess: (view, _, captured) => updateGlossaryCaches(scope, captured, view),
    onError: (error, _, captured) => recoverGlossaryMutation(scope, captured, error),
  })
}

export function useSetBubbleSpeaker() {
  return useMutation({
    mutationFn: ({
      revision,
      layer,
      speaker,
    }: {
      revision: number
      layer: string
      speaker: string | null
    }) => invoke(commands.setBubbleSpeaker, revision, layer, speaker),
    onSuccess: async () => {
      await refresh(projectKey, pageKey)
    },
    onError: async (error) => {
      reportError(error)
      await refresh(projectKey, pageKey)
    },
  })
}

export function useSetBalloonShape() {
  return useMutation({
    mutationFn: ({
      revision,
      layer,
      shape,
    }: {
      revision: number
      layer: string
      shape: BalloonShape
    }) => invoke(commands.setBalloonShape, revision, layer, shape),
    onSuccess: async () => {
      await refresh(projectKey, pageKey)
    },
    onError: async (error) => {
      reportError(error)
      await refresh(projectKey, pageKey)
    },
  })
}

export function useGuessPageSpeakers() {
  return useMutation({
    mutationFn: ({ revision, page }: { revision: number; page: string }) =>
      invoke(commands.guessPageSpeakers, revision, page),
    onSuccess: async () => {
      await refresh(projectKey, pageKey)
    },
    onError: async (error) => {
      reportError(error)
      await refresh(projectKey, pageKey)
    },
  })
}

function matchesQueryKey(key: QueryKey, target: readonly unknown[]): boolean {
  return (
    Array.isArray(key) &&
    key.length === target.length &&
    target.every((value, index) => key[index] === value)
  )
}

export async function refresh(...keys: QueryKey[]): Promise<void> {
  const invalidations: QueryKey[] = [...keys]
  if (keys.some((key) => matchesQueryKey(key, pageKey))) {
    const activePageId =
      queryClient.getQueryData<Page | null>(pageKey)?.id ??
      queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page
    if (activePageId) {
      const prepKey = preparedPageKey(activePageId)
      if (!keys.some((key) => matchesQueryKey(key, prepKey))) {
        invalidations.push(prepKey)
      }
    }
  }
  if (keys.some((key) => matchesQueryKey(key, pagesKey))) {
    const hasRunningJob = Object.values(useKoharuStore.getState().jobs).some(
      (job) => job.state === 'running',
    )
    if (!hasRunningJob && !keys.some((key) => matchesQueryKey(key, ['prepared-page']))) {
      invalidations.push(['prepared-page'])
    }
  }
  await Promise.all(invalidations.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
}

export function hydrateImportedProject(
  hydration: LocalHydrationPayload,
  fallbackPreferences?: Preferences | null,
): void {
  queryClient.setQueryData(projectKey, hydration.project)
  queryClient.setQueryData(pagesKey, hydration.pages)
  queryClient.setQueryData(pageKey, hydration.activePage)
  for (const thumb of hydration.thumbnails) {
    queryClient.setQueryData(['thumbnail', thumb.asset], thumb.bytes)
  }
  const activePageId = hydration.activePage?.id ?? hydration.project.active_page
  const size: [number, number] = hydration.activePage
    ? [hydration.activePage.size.width, hydration.activePage.size.height]
    : [0, 0]
  hydrateLocalCanvasState(activePageId, hydration.project.revision, size, fallbackPreferences)
}

localProjectBackend.subscribeState((hydration) => {
  if (!hydration) {
    queryClient.setQueryData(projectKey, null)
    queryClient.setQueryData(pagesKey, [])
    queryClient.setQueryData(pageKey, null)
    clearProofreadAnchorPageId()
    useKoharuStore.getState().loadApprovedLayersForProject(undefined)
    useKoharuStore.setState({
      selectedPages: [],
      selectedLayers: [],
      canvasPage: null,
      canvasRevision: null,
      canvasGeneration: 0,
      canvasSize: [0, 0],
      layerFrames: {},
      workspaceMode: 'canvas',
      tmReusedLayers: {},
      approvedTranslationLayers: {},
      chapterQaIssues: {},
      manualQaIssues: null,
      qaLastUpdatedSource: 'none',
    })
    return
  }

  const previousProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
  const previousPageId = previousProject?.active_page
  queryClient.setQueryData(projectKey, hydration.project)
  queryClient.setQueryData(pagesKey, hydration.pages)
  queryClient.setQueryData(pageKey, hydration.activePage)
  for (const thumb of hydration.thumbnails) {
    queryClient.setQueryData(['thumbnail', thumb.asset], thumb.bytes)
  }

  const nextPageId = hydration.activePage?.id ?? hydration.project.active_page
  const nextSize: [number, number] = hydration.activePage
    ? [hydration.activePage.size.width, hydration.activePage.size.height]
    : [0, 0]
  const projectChanged = previousProject?.name !== hydration.project.name
  const revisionChanged = previousProject?.revision !== hydration.project.revision
  const pageChanged = previousPageId !== nextPageId || projectChanged
  if (projectChanged || revisionChanged) {
    queryClient.setQueryData(glossaryKey(hydration.project.name), localProjectBackend.getGlossary())
    void queryClient.invalidateQueries({ queryKey: glossaryKey(hydration.project.name), exact: true })
  }
  if (projectChanged) {
    useKoharuStore.getState().loadApprovedLayersForProject(hydration.project.name)
    clearProofreadAnchorPageId()
  }
  useKoharuStore.setState((state) => ({
    initialized: true,
    canvasPage: nextPageId,
    canvasRevision: hydration.project.revision,
    canvasGeneration: 0,
    canvasSize: nextSize,
    layerFrames: pageChanged ? {} : state.layerFrames,
    selectedPages: pageChanged ? (nextPageId ? [nextPageId] : []) : state.selectedPages,
    selectedLayers: pageChanged ? [] : state.selectedLayers,
    ...(projectChanged
      ? {
          workspaceMode: 'canvas' as const,
          tmReusedLayers: {},
          chapterQaIssues: {},
          manualQaIssues: null,
          qaLastUpdatedSource: 'none' as const,
        }
      : {}),
  }))
})

let focusRequestSequence = 0

export async function focusPageEntity(pageId: EntityId, entityId: EntityId): Promise<void> {
  const requestId = ++focusRequestSequence
  const activePage = queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page
  if (pageId === activePage) {
    useKoharuStore.getState().selectPages([pageId])
    useKoharuStore.getState().selectLayers([entityId])
    return
  }

  const selection = await call(commands.selectPage, pageId)
  if (requestId !== focusRequestSequence) return

  if (selection?.project && selection?.page) {
    queryClient.setQueryData(projectKey, selection.project)
    queryClient.setQueryData(pageKey, selection.page)
  } else {
    await refresh(projectKey, pageKey)
    if (requestId !== focusRequestSequence) return
  }

  useKoharuStore.getState().selectPages([pageId])
  useKoharuStore.getState().selectLayers([entityId])
}
