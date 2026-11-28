import { act, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createDebouncedJobRefresher, Providers } from '@/app/providers'
import { pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type ProjectInfo } from '@koharu/bridge/protocol'

describe('createDebouncedJobRefresher (PERF-03)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('batches rapid running job ticks into one refresh per window and flushes immediately on completion', () => {
    vi.useFakeTimers()
    const refreshFn = vi.fn()
    const refresher = createDebouncedJobRefresher(refreshFn, 250)

    refresher.notify({ state: 'running', completed: 1 }, 0)
    refresher.notify({ state: 'running', completed: 2 }, 1)
    refresher.notify({ state: 'running', completed: 3 }, 2)
    expect(refreshFn).not.toHaveBeenCalled()

    vi.advanceTimersByTime(250)
    expect(refreshFn).toHaveBeenCalledTimes(1)

    refresher.notify({ state: 'running', completed: 4 }, 3)
    refresher.notify({ state: 'finished', completed: 4 }, 4)
    expect(refreshFn).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(250)
    expect(refreshFn).toHaveBeenCalledTimes(2)
  })

  it('removes adjacent-page-image queries on project close and ignores initial undefined -> null transition', async () => {
    const origTauri = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      transformCallback: vi.fn(() => 1),
      invoke: vi.fn(),
    }
    let projectChannel: { onmessage?: (project: ProjectInfo | null) => void } | null = null
    vi.spyOn(commands, 'subscribe').mockImplementation((async (
      _canvas: unknown,
      _job: unknown,
      _download: unknown,
      _resources: unknown,
      project: { onmessage?: (value: ProjectInfo | null) => void },
    ) => {
      projectChannel = project
      return {
        initialized: true,
        preferences: useKoharuStore.getState().preferences,
      }
    }) as any)

    queryClient.removeQueries({ queryKey: projectKey })
    useKoharuStore.setState({ workspaceMode: 'proofread' })

    const { unmount } = render(
      createElement(Providers, null, createElement('div', null, 'child')),
    )

    try {
      expect(projectChannel).not.toBeNull()

      // Initial undefined -> null should NOT reset workspaceMode
      projectChannel!.onmessage?.(null)
      expect(useKoharuStore.getState().workspaceMode).toBe('proofread')

      // Populate project + cached adjacent-page-image & manifest blobs
      const sampleProject: ProjectInfo = {
        name: 'Book',
        revision: 1,
        active_page: 'page-1',
        can_undo: false,
        can_redo: false,
      }
      queryClient.setQueryData(projectKey, sampleProject)
      queryClient.setQueryData(['prepared-page', 'page-1'], { revision: 1 })
      queryClient.setQueryData(['adjacent-page-image', 'page-1'], {
        blob: new Blob(['png'], { type: 'image/png' }),
        source: 'highres',
        hasCleanup: true,
      })
      queryClient.setQueryData(['adjacent-page-manifest', 'page-1', 1], {
        bytes: new Uint8Array([1, 2, 3]),
        fingerprint: 'fp-1',
      })

      // Close project (ProjectInfo -> null)
      projectChannel!.onmessage?.(null)

      expect(queryClient.getQueryData(['prepared-page', 'page-1'])).toBeUndefined()
      expect(queryClient.getQueryData(['adjacent-page-image', 'page-1'])).toBeUndefined()
      expect(queryClient.getQueryData(['adjacent-page-manifest', 'page-1', 1])).toBeUndefined()
      expect(queryClient.getQueryData(pagesKey)).toEqual([])
      expect(queryClient.getQueryData(pageKey)).toBeNull()
      expect(useKoharuStore.getState().workspaceMode).toBe('canvas')
    } finally {
      unmount()
      if (origTauri === undefined) {
        delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
      } else {
        ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = origTauri
      }
    }
  })

  it('removes prepared-page, adjacent-page-image, and adjacent-page-manifest queries on direct Project A -> Project B switch', async () => {
    const origTauri = (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      transformCallback: vi.fn(() => 1),
      invoke: vi.fn(),
    }
    let projectChannel: { onmessage?: (project: ProjectInfo | null) => void } | null = null
    vi.spyOn(commands, 'subscribe').mockImplementation((async (
      _canvas: unknown,
      _job: unknown,
      _download: unknown,
      _resources: unknown,
      project: { onmessage?: (value: ProjectInfo | null) => void },
    ) => {
      projectChannel = project
      return {
        initialized: true,
        preferences: useKoharuStore.getState().preferences,
      }
    }) as any)
    vi.spyOn(commands, 'getPages').mockResolvedValue([])
    vi.spyOn(commands, 'getPage').mockResolvedValue(null)

    queryClient.removeQueries({ queryKey: projectKey })

    const { unmount } = render(
      createElement(Providers, null, createElement('div', null, 'child')),
    )

    try {
      expect(projectChannel).not.toBeNull()

      const projectA: ProjectInfo = {
        name: 'ProjectA',
        revision: 1,
        active_page: 'page-1',
        can_undo: false,
        can_redo: false,
      }
      act(() => {
        projectChannel!.onmessage?.(projectA)
      })

      queryClient.setQueryData(['prepared-page', 'page-1'], { revision: 1 })
      queryClient.setQueryData(['adjacent-page-image', 'page-1'], {
        blob: new Blob(['png'], { type: 'image/png' }),
        source: 'highres',
        hasCleanup: true,
      })
      queryClient.setQueryData(['adjacent-page-manifest', 'page-1', 1], {
        bytes: new Uint8Array([1, 2, 3]),
        fingerprint: 'fp-a',
      })

      const projectB: ProjectInfo = {
        name: 'ProjectB',
        revision: 1,
        active_page: 'page-2',
        can_undo: false,
        can_redo: false,
      }
      act(() => {
        projectChannel!.onmessage?.(projectB)
      })

      expect(queryClient.getQueryData(['prepared-page', 'page-1'])).toBeUndefined()
      expect(queryClient.getQueryData(['adjacent-page-image', 'page-1'])).toBeUndefined()
      expect(queryClient.getQueryData(['adjacent-page-manifest', 'page-1', 1])).toBeUndefined()
      expect(useKoharuStore.getState().selectedPages).toEqual(['page-2'])
    } finally {
      unmount()
      if (origTauri === undefined) {
        delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
      } else {
        ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = origTauri
      }
    }
  })
})
