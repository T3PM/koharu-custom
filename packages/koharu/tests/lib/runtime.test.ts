import { act, render, screen, waitFor } from '@testing-library/react'
import { createElement, StrictMode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import Providers from '@/app/providers'
import { call, defaultStartupState, invoke } from '@/lib/backend'
import {
  clearProofreadAnchorPageId,
  getProofreadAnchorPageId,
  setProofreadAnchorPageId,
} from '@/lib/proofread-commits'
import { glossaryKey, queryClient, useProject } from '@/lib/queries'
import { localProjectBackend } from '@/lib/sources/local-project'
import { APPROVED_LAYERS_STORAGE_KEY, useKoharuStore } from '@/lib/store'
import {
  commands,
  type GlossaryLintIssue,
  type GlossaryView,
  type Preferences,
  type ProjectInfo,
  type StartupState,
} from '@koharu/bridge/protocol'

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class<T> {
    onmessage: (payload: T) => void

    constructor(handler: (payload: T) => void) {
      this.onmessage = handler
    }
  },
  invoke: vi.fn(),
}))

const preferences: Preferences = {
  pipeline: {
    detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
    ocr: { model: 'paddleocr-vl-1.6' },
    translation: {
      model: {
        provider: 'local',
        model: 'lfm2.5-1.2b-instruct',
        quantization: null,
        vision: false,
        reasoning: false,
      },
      generation: { vision: true, reasoning: true },
      target_language: 'en-US',
      instructions: null,
    },
    inpainting: { model: 'lama' },
    processor: {},
    ocr_options: {},
    export_options: {},
    hardware_options: {},
  },
  providers: {
    entries: [],
  },
  typesetting: {
    font_families: ['CCWildWords', 'Adobe 黑体 Std'],
  },
  languages: [],
}

const project: ProjectInfo = {
  name: 'Book',
  revision: 3,
  active_page: null,
  can_undo: true,
  can_redo: false,
}

beforeEach(() => {
  vi.spyOn(commands, 'getTranslationModels').mockResolvedValue([])
})

const startupState = (): StartupState => ({
  preferences,
  jobs: [],
  canvas: {
    page: null,
    revision: null,
    generation: 0,
    size: [0, 0],
    element_frames: [],
  },
})

async function start() {
  const pending = deferred<StartupState>()
  const binding = vi.spyOn(commands, 'subscribe').mockReturnValue(pending.promise)
  const view = render(createElement(Providers, null, createElement('div')))
  pending.resolve(startupState())
  await waitFor(() => expect(useKoharuStore.getState().preferences).toBe(preferences))
  return { binding, dispose: view.unmount }
}

function ProjectProbe() {
  const project = useProject().data
  return createElement(
    'span',
    null,
    project === undefined ? 'Loading' : (project?.name ?? 'Closed'),
  )
}

describe('Tauri runtime', () => {
  it('keeps the project unresolved until its backend query returns', async () => {
    const projectPending = deferred<ProjectInfo | null>()
    vi.spyOn(commands, 'getProject').mockReturnValue(projectPending.promise)
    vi.spyOn(commands, 'subscribe').mockResolvedValue(startupState())
    const view = render(createElement(Providers, null, createElement(ProjectProbe)))

    expect(await screen.findByText('Loading')).toBeInTheDocument()
    projectPending.resolve(null)
    expect(await screen.findByText('Closed')).toBeInTheDocument()
    view.unmount()
  })

  it('keeps one live job channel through Strict Mode effect replay', async () => {
    const binding = vi.spyOn(commands, 'subscribe').mockResolvedValue(startupState())
    const view = render(
      createElement(StrictMode, null, createElement(Providers, null, createElement('div'))),
    )

    await waitFor(() => expect(binding).toHaveBeenCalledTimes(1))
    const [, jobChannel] = binding.mock.calls[0]
    act(() => {
      jobChannel.onmessage({
        id: 'job',
        state: 'running',
        completed: 0,
        total: 4,
        page: 'page',
        stage: 'detection',
        model: 'model',
        error: null,
      })
    })

    expect(useKoharuStore.getState().jobs.job).toMatchObject({ state: 'running', total: 4 })
    view.unmount()
  })

  it('passes only domain arguments to mutation commands', async () => {
    const rename = vi.spyOn(commands, 'renamePage').mockResolvedValue(null)

    await expect(call(commands.renamePage, 'page', 'Chapter 1')).resolves.toBeNull()
    expect(rename).toHaveBeenCalledWith('page', 'Chapter 1')
  })

  it('passes the managed project path to open', async () => {
    const open = vi.spyOn(commands, 'openProject').mockResolvedValue(null)
    await expect(call(commands.openProject, '/workspace/Volume 1.khrproj')).resolves.toBeNull()
    expect(open).toHaveBeenCalledWith('/workspace/Volume 1.khrproj')
  })

  it('applies independent channel updates directly to the store', async () => {
    useKoharuStore.setState({ downloads: {}, resources: null })
    const { binding, dispose } = await start()
    const [, , downloadChannel, resourcesChannel] = binding.mock.calls[0]

    downloadChannel.onmessage({
      id: 7,
      state: 'running',
      name: 'model.bin',
      completed: 25,
      total: 100,
      error: null,
    })
    resourcesChannel.onmessage({
      process_memory: 1024,
      system_memory: 8192,
      process_cpu: 5,
      devices: [
        { name: 'GPU', selected: true, memory_budget: 8192, memory_used: 4096, utilization: 40 },
      ],
    })
    expect(useKoharuStore.getState().downloads[7]).toMatchObject({ completed: 25, total: 100 })
    expect(useKoharuStore.getState().resources).toMatchObject({
      process_cpu: 5,
      devices: [{ memory_used: 4096 }],
    })
    dispose()
  })

  it('refreshes project queries when an autonomous job commits work', async () => {
    vi.spyOn(commands, 'getProject').mockResolvedValueOnce(null).mockResolvedValue(project)
    const binding = vi.spyOn(commands, 'subscribe').mockResolvedValue(startupState())
    const view = render(createElement(Providers, null, createElement(ProjectProbe)))
    expect(await screen.findByText('Closed')).toBeInTheDocument()

    const [, jobChannel] = binding.mock.calls[0]
    jobChannel.onmessage({
      id: 'job',
      state: 'running',
      completed: 1,
      total: 2,
      page: 'page',
      stage: 'ocr',
      model: 'model',
      error: null,
    })

    expect(await screen.findByText('Book')).toBeInTheDocument()
    view.unmount()
  })

  it('boots cleanly into defaultStartupState when subscribe rejects in browser mode', async () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    vi.spyOn(commands, 'subscribe').mockRejectedValue(
      new TypeError("Cannot read properties of undefined (reading 'invoke')"),
    )
    const hydrateSpy = vi.spyOn(localProjectBackend, 'hydrateFromStorage').mockResolvedValue()

    const view = render(createElement(Providers, null, createElement('span', null, 'Ready')))
    await waitFor(() => expect(useKoharuStore.getState().initialized).toBe(true))
    expect(hydrateSpy).toHaveBeenCalled()
    expect(useKoharuStore.getState().preferences?.pipeline.translation.context_window_pages).toBe(3)
    expect(screen.getByText('Ready')).toBeInTheDocument()
    view.unmount()
  })

  it('merges local and native projects and serves browser fallbacks without throwing', async () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
    localProjectBackend.seedActiveProject(
      { name: 'Local Manga', revision: 1, active_page: null, can_undo: false, can_redo: false },
      [],
    )
    vi.spyOn(commands, 'listProjects').mockResolvedValue([
      { name: 'Native Manga', path: '/workspaces/Native.khrproj' },
    ])

    const merged = await call(commands.listProjects)
    expect(merged.map((p) => p.name)).toEqual(['Native Manga', 'Local Manga'])

    const openSpy = vi.spyOn(commands, 'openProject').mockResolvedValue(null)
    await call(commands.openProject, '/workspaces/Native.khrproj')
    expect(openSpy).toHaveBeenCalledWith('/workspaces/Native.khrproj')
    expect(localProjectBackend.isActive()).toBe(false)

    vi.restoreAllMocks()
    const defaults = defaultStartupState().preferences
    const saved = await invoke(
      commands.savePreferences,
      defaults.pipeline,
      defaults.providers,
      defaults.typesetting,
    )
    expect(saved.pipeline.translation.target_language).toBe(
      defaults.pipeline.translation.target_language,
    )
    await expect(invoke(commands.lintGlossary, null)).resolves.toEqual([])
    await expect(invoke(commands.getTrashItems)).resolves.toEqual([])
  })

  it('awaits localProjectBackend.hydrateFromStorage before listing projects and completing startup', async () => {
    const hydrationGate = deferred<void>()
    const hydrateSpy = vi
      .spyOn(localProjectBackend, 'hydrateFromStorage')
      .mockReturnValue(hydrationGate.promise)
    const listSpy = vi.spyOn(commands, 'listProjects').mockResolvedValue([])
    const subscribeSpy = vi.spyOn(commands, 'subscribe').mockResolvedValue(startupState())
    useKoharuStore.setState({ initialized: false })

    const view = render(createElement(Providers, null, createElement('span', null, 'Booting')))
    const listPromise = invoke(commands.listProjects)

    await waitFor(() => expect(subscribeSpy).toHaveBeenCalledTimes(1))
    expect(hydrateSpy).toHaveBeenCalled()
    expect(listSpy).not.toHaveBeenCalled()
    expect(useKoharuStore.getState().initialized).toBe(false)

    await act(async () => {
      hydrationGate.resolve()
    })
    await expect(listPromise).resolves.toEqual([])
    expect(listSpy).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(useKoharuStore.getState().initialized).toBe(true))

    view.unmount()
    hydrateSpy.mockRestore()
    listSpy.mockRestore()
  })

  it('updates glossaryKey cache revision when localProjectBackend advances project revision', () => {
    localProjectBackend.seedActiveProject(
      { name: 'Sync Book', revision: 1, active_page: 'p-sync', can_undo: false, can_redo: false },
      [
        {
          id: 'p-sync',
          label: '001.png',
          size: { width: 800, height: 1200 },
          source_asset: 'local-asset://p-sync/page.png',
          layers: [],
        },
      ],
    )
    queryClient.setQueryData(glossaryKey('Sync Book'), localProjectBackend.getGlossary())
    expect(queryClient.getQueryData<GlossaryView>(glossaryKey('Sync Book'))?.revision).toBe(1)

    localProjectBackend.renamePage('p-sync', '001-renamed.png')

    const synced = queryClient.getQueryData<GlossaryView>(glossaryKey('Sync Book'))
    expect(synced?.revision).toBe(2)

    const saved = localProjectBackend.addGlossaryEntry(synced!.revision, {
      source: '先輩',
      translation: 'Senpai',
      kind: 'term',
      enabled: true,
      character: null,
    })
    expect(saved.revision).toBe(3)
    expect(saved.entries).toEqual([
      expect.objectContaining({ source: '先輩', translation: 'Senpai' }),
    ])

    localProjectBackend.clearActiveProject()
    queryClient.removeQueries({ queryKey: glossaryKey('Sync Book'), exact: true })
  })

  it('hydrates approved layers and resets proofread/TM/QA state on Tauri project open, switch, and close', async () => {
    localStorage.setItem(
      APPROVED_LAYERS_STORAGE_KEY,
      JSON.stringify({
        'Project A': { layerIds: ['layer-a'], updatedAt: 1000 },
        'Project B': { layerIds: ['layer-b1', 'layer-b2'], updatedAt: 2000 },
      }),
    )

    const { binding, dispose } = await start()
    const [, , , , projectChannel] = binding.mock.calls[0]

    dirtyLifecycleStore('anchor-page')
    act(() => {
      projectChannel.onmessage({
        name: 'Project A',
        revision: 1,
        active_page: 'p1',
        can_undo: false,
        can_redo: false,
      })
    })
    expectLifecycleReset({ 'layer-a': true })

    dirtyLifecycleStore('anchor-page')
    act(() => {
      projectChannel.onmessage({
        name: 'Project B',
        revision: 2,
        active_page: 'p2',
        can_undo: false,
        can_redo: false,
      })
    })
    expectLifecycleReset({ 'layer-b1': true, 'layer-b2': true })

    dirtyLifecycleStore('anchor-page')
    act(() => {
      projectChannel.onmessage(null)
    })
    expectLifecycleReset({})

    clearProofreadAnchorPageId()
    dispose()
  })

  it('hydrates approved layers and resets proofread/TM/QA state on localProjectBackend open, switch, and close', () => {
    localStorage.setItem(
      APPROVED_LAYERS_STORAGE_KEY,
      JSON.stringify({
        'Local Alpha': { layerIds: ['la-1'], updatedAt: 1000 },
        'Local Beta': { layerIds: ['lb-1'], updatedAt: 2000 },
      }),
    )

    dirtyLifecycleStore('local-anchor')
    localProjectBackend.createProject('Local Alpha')
    const alphaPath = localProjectBackend
      .listProjects()
      .find((entry) => entry.name === 'Local Alpha')!.path
    expectLifecycleReset({ 'la-1': true })

    dirtyLifecycleStore('local-anchor')
    localProjectBackend.createProject('Local Beta')
    expectLifecycleReset({ 'lb-1': true })

    dirtyLifecycleStore('local-anchor')
    localProjectBackend.openProject(alphaPath)
    expectLifecycleReset({ 'la-1': true })

    dirtyLifecycleStore('local-anchor')
    localProjectBackend.closeProject()
    expectLifecycleReset({})

    // Ensure closing cleared activeApprovedLayersProject so subsequent approvals do not mutate Alpha
    useKoharuStore.getState().markLayersApproved(['should-not-persist'])
    const stored = JSON.parse(localStorage.getItem(APPROVED_LAYERS_STORAGE_KEY) ?? '{}')
    expect(stored['Local Alpha'].layerIds).toEqual(['la-1'])
  })
})

function dirtyLifecycleStore(anchorPageId: string) {
  const sampleIssue: GlossaryLintIssue = {
    id: 'issue-1',
    severity: 'warning',
    kind: 'missing_glossary',
    page_id: 'p1',
    page_label: '001.png',
    layer_id: 'layer-a',
    source_term: '先輩',
    expected_translation: 'Senpai',
    actual_translation: 'Senior',
    message: 'Mismatch',
  }
  const store = useKoharuStore.getState()
  store.setWorkspaceMode('proofread')
  store.markTmReusedLayers(['tm-1'])
  store.setChapterQaIssues('Ch1', [sampleIssue])
  store.setManualQaIssues([sampleIssue])
  setProofreadAnchorPageId(anchorPageId)
}

function expectLifecycleReset(expectedApproved: Record<string, true>) {
  const state = useKoharuStore.getState()
  expect(state.approvedTranslationLayers).toEqual(expectedApproved)
  expect(state.tmReusedLayers).toEqual({})
  expect(state.workspaceMode).toBe('canvas')
  expect(state.chapterQaIssues).toEqual({})
  expect(state.manualQaIssues).toBeNull()
  expect(state.qaLastUpdatedSource).toBe('none')
  expect(getProofreadAnchorPageId()).toBeNull()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
