import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlassSynchronizer, resolveGlassWorkspaceRgb } from '@/components/app/GlassSynchronizer'
import { CanvasWorkspace } from '@/components/editor/CanvasWorkspace'
import { pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import { DEFAULT_GLASS_SETTINGS, loadGlassSettings, useKoharuStore } from '@/lib/store'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

const canvasMock = vi.hoisted(() => ({
  resize: vi.fn(),
  setView: vi.fn(),
  stageManifest: vi.fn(),
  installResource: vi.fn(),
  activateFrame: vi.fn(),
  activatePage: vi.fn(),
  clear: vi.fn(),
  previewOpacity: vi.fn(),
  beginTransform: vi.fn(),
  updateTransform: vi.fn(),
  finishTransform: vi.fn(),
  cancelTransform: vi.fn(),
  beginStroke: vi.fn(),
  extendStroke: vi.fn(),
  finishStroke: vi.fn(),
  cancelStroke: vi.fn(),
  sampleColor: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('@/components/editor/useCanvas', () => ({
  useCanvas: () => ({
    canvas: canvasMock,
    error: null,
    generation: 1,
    hasFrame: true,
    retry: vi.fn(),
    status: 'ready',
  }),
}))

vi.mock('@koharu/bridge/canvas', () => ({
  prefetchCanvasPages: vi.fn(async () => []),
  workspaceColor: () => [28, 24, 46],
  showCanvasPage: vi.fn(() => true),
}))

describe('Canvas Pasteboard & Acrylic Glass Harmony', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.classList.remove('dark')
    useKoharuStore.setState({
      glassSettings: { ...DEFAULT_GLASS_SETTINGS },
      canvasPage: 'page-1',
      canvasRevision: 1,
      canvasGeneration: 1,
      canvasSize: [1000, 1000],
    })
    queryClient.setQueryData(projectKey, {
      name: 'Book',
      revision: 1,
      active_page: 'page-1',
      can_undo: false,
      can_redo: false,
    })
    queryClient.setQueryData(pagesKey, [
      { id: 'page-1', label: 'Page 1', size: { width: 1000, height: 1000 }, source_asset: null, layer_count: 0, chapter: null },
    ])
    queryClient.setQueryData(pageKey, {
      id: 'page-1',
      label: 'Page 1',
      size: { width: 1000, height: 1000 },
      layers: [],
      regions: [],
    })
  })

  afterEach(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.removeAttribute('data-aurora')
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
    document.documentElement.style.removeProperty('--aurora-speed')
    document.documentElement.style.removeProperty('--aurora-intensity')
    document.documentElement.style.removeProperty('--workspace-background-rgb')
  })

  it('resolves harmonized workspace RGB values for light mode and dark pasteboardTone presets', () => {
    expect(resolveGlassWorkspaceRgb(false)).toBe('236 232 246')
    expect(resolveGlassWorkspaceRgb(false, 'midnight-indigo')).toBe('236 232 246')
    expect(resolveGlassWorkspaceRgb(true)).toBe('28 24 46')
    expect(resolveGlassWorkspaceRgb(true, 'aurora-slate')).toBe('28 24 46')
    expect(resolveGlassWorkspaceRgb(true, 'midnight-indigo')).toBe('20 17 36')
    expect(resolveGlassWorkspaceRgb(true, 'neutral-graphite')).toBe('32 32 38')
  })

  it('syncs --workspace-background-rgb in GlassSynchronizer and updates when pasteboardTone changes', () => {
    render(<GlassSynchronizer />)
    expect(document.documentElement.style.getPropertyValue('--workspace-background-rgb')).toBe('236 232 246')

    act(() => {
      document.documentElement.classList.add('dark')
    })
    // Wait for MutationObserver or re-sync via store update
    act(() => {
      useKoharuStore.getState().setGlassSettings({ pasteboardTone: 'aurora-slate' })
    })
    expect(document.documentElement.style.getPropertyValue('--workspace-background-rgb')).toBe('28 24 46')
    expect(loadGlassSettings().pasteboardTone).toBe('aurora-slate')

    act(() => {
      useKoharuStore.getState().setGlassSettings({ pasteboardTone: 'midnight-indigo' })
    })
    expect(document.documentElement.style.getPropertyValue('--workspace-background-rgb')).toBe('20 17 36')

    act(() => {
      useKoharuStore.getState().setGlassSettings({ pasteboardTone: 'neutral-graphite' })
    })
    expect(document.documentElement.style.getPropertyValue('--workspace-background-rgb')).toBe('32 32 38')
  })

  it('renders non-occluding canvas-glass-vignette inside CanvasWorkspace without glass-surface or backdropFilter on main/surface', () => {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CanvasWorkspace />
        </TooltipProvider>
      </QueryClientProvider>,
    )

    const vignette = screen.getByTestId('canvas-glass-vignette')
    expect(vignette).toHaveClass('pointer-events-none')

    const main = container.querySelector('main')
    const surface = screen.getByLabelText('Koharu canvas')
    expect(main).not.toHaveClass('glass-surface')
    expect(main?.style.backdropFilter).toBeFalsy()
    expect(surface).not.toHaveClass('glass-surface')
    expect(surface.style.backdropFilter).toBeFalsy()
  })

  it('keeps opaque WebGPU alphaMode, zero beginRenderPass, harmonized 28 24 46 pasteboard, and silent #koharu-agy-loader in create_patched_exe.js', () => {
    const patchScriptPath = path.resolve(__dirname, '../../../../scripts/create_patched_exe.js')
    const patchScript = fs.readFileSync(patchScriptPath, 'utf8')

    expect(patchScript).toContain('id="koharu-acrylic-runtime"')
    expect(patchScript).toContain("descriptor.alphaMode = 'opaque'")
    expect(patchScript).not.toContain('beginRenderPass')

    expect(patchScript).toContain('28 24 46')
    expect(patchScript).toContain('236 232 246')
    expect(patchScript).toContain('Pasteboard Tone')

    expect(patchScript).toContain('id="koharu-agy-loader"')
    expect(patchScript).toContain('http://127.0.0.1:17420/koharu-overlay.js')
    expect(patchScript).toContain('onerror')
  })
})
