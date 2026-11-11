import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TitleBar } from '@/components/app/TitleBar'
import { CanvasWorkspace } from '@/components/editor/CanvasWorkspace'
import { Editor } from '@/components/editor/Editor'
import { Inspector } from '@/components/editor/Inspector'
import { PageRail } from '@/components/editor/PageRail'
import { RightSidebar } from '@/components/editor/RightSidebar'
import { StatusBar } from '@/components/editor/StatusBar'
import { ToolBar } from '@/components/editor/ToolBar'
import { pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'
import { type Layer } from '@koharu/bridge/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

// Mocks for canvas and tauri APIs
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

const canvasStateMock = vi.hoisted(() => ({
  canvas: canvasMock,
  error: null as Error | null,
  generation: 1 as number | null,
  hasFrame: true,
  retry: vi.fn(),
  status: 'ready' as 'loading' | 'switching' | 'ready' | 'recovering' | 'error',
}))

const prefetchCanvasPagesMock = vi.hoisted(() => vi.fn(async () => []))

vi.mock('@/components/editor/useCanvas', () => ({
  useCanvas: () => canvasStateMock,
}))

vi.mock('@koharu/bridge/canvas', () => ({
  prefetchCanvasPages: prefetchCanvasPagesMock,
  workspaceColor: () => [255, 255, 255],
  showCanvasPage: vi.fn(() => true),
}))

const nativeWindow = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  isMaximized: vi.fn(async () => false),
  minimize: vi.fn(async () => undefined),
  onResized: vi.fn(async () => () => undefined),
  startResizeDragging: vi.fn(async () => undefined),
  toggleMaximize: vi.fn(async () => undefined),
}))

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => nativeWindow }))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '0.62.0') }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => undefined) }))

const dummyLayer: Layer = {
  type: 'image',
  id: 'element',
  parent: 'page',
  geometry: {
    points: [
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 70 },
      { x: 10, y: 70 },
    ],
  },
  visibility: { visible: true, opacity: 1 },
  image: 'image',
}

function setupMockProject() {
  const page = {
    id: 'page',
    label: 'Page 1',
    size: { width: 1000, height: 1000 },
    layers: [dummyLayer],
    regions: [],
  }
  queryClient.setQueryData(projectKey, {
    name: 'Book',
    revision: 1,
    active_page: 'page',
    can_undo: false,
    can_redo: false,
  })
  queryClient.setQueryData(pagesKey, [{ id: 'page', label: 'Page 1', size: { width: 1000, height: 1000 }, chapter: null }])
  queryClient.setQueryData(pageKey, page)
  useKoharuStore.setState({
    selectedPages: ['page'],
    selectedLayers: [],
    tool: 'select',
    canvasPage: 'page',
    canvasRevision: 1,
    canvasGeneration: 1,
    canvasSize: [1000, 1000],
    glassSettings: { ...DEFAULT_GLASS_SETTINGS },
  })
}

describe('Challenger 2 Empirical Verification: Acrylic Blur Glass Theme', () => {
  beforeEach(() => {
    setupMockProject()
  })

  afterEach(() => {
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
  })

  describe('1. Comic Canvas Workspace Isolation', () => {
    it('ensures CanvasWorkspace root main element has NO glass-surface and retains opaque surface-canvas bg', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <CanvasWorkspace />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const main = container.querySelector('main')
      expect(main).not.toBeNull()
      expect(main?.classList.contains('glass-surface')).toBe(false)
      expect(main?.classList.contains('bg-[var(--surface-canvas)]')).toBe(true)
      expect(main?.style.backdropFilter).toBeFalsy()
    })

    it('ensures the inner interactive surface element has NO glass-surface and retains opaque surface-canvas bg', () => {
      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <CanvasWorkspace />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const surface = screen.getByLabelText('Koharu canvas')
      expect(surface).not.toBeNull()
      expect(surface.classList.contains('glass-surface')).toBe(false)
      expect(surface.classList.contains('bg-[var(--surface-canvas)]')).toBe(true)
      expect(surface.style.backdropFilter).toBeFalsy()
    })

    it('ensures the WebGPU <canvas> element has NO glass-surface and NO backdrop-filter', () => {
      render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <CanvasWorkspace />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const canvasEl = screen.getByTestId('webgpu-canvas')
      expect(canvasEl).not.toBeNull()
      expect(canvasEl.classList.contains('glass-surface')).toBe(false)
      expect(canvasEl.style.backdropFilter).toBeFalsy()
    })
  })

  describe('2. Chrome Components Glass Surface Integration', () => {
    it('TitleBar applies glass-surface to header', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <TitleBar />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const header = container.querySelector('header')
      expect(header).not.toBeNull()
      expect(header?.classList.contains('glass-surface')).toBe(true)
      expect(header?.classList.contains('bg-[var(--surface-titlebar)]')).toBe(true)
    })

    it('PageRail applies glass-surface to aside', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <PageRail />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const aside = container.querySelector('aside')
      expect(aside).not.toBeNull()
      expect(aside?.classList.contains('glass-surface')).toBe(true)
      expect(aside?.classList.contains('bg-[var(--surface-sidebar)]')).toBe(true)
    })

    it('RightSidebar applies glass-surface to aside', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <RightSidebar />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const aside = container.querySelector('aside')
      expect(aside).not.toBeNull()
      expect(aside?.classList.contains('glass-surface')).toBe(true)
      expect(aside?.classList.contains('bg-[var(--surface-panel)]')).toBe(true)
    })

    it('ToolBar applies glass-surface to floating aside', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ToolBar />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const aside = container.querySelector('aside')
      expect(aside).not.toBeNull()
      expect(aside?.classList.contains('glass-surface')).toBe(true)
      expect(aside?.classList.contains('bg-[var(--surface-floating)]')).toBe(true)
    })

    it('StatusBar applies glass-surface to footer', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <StatusBar onZoomChange={() => {}} />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const footer = container.querySelector('footer')
      expect(footer).not.toBeNull()
      expect(footer?.classList.contains('glass-surface')).toBe(true)
      expect(footer?.classList.contains('bg-[var(--surface-toolbar)]')).toBe(true)
    })
  })

  describe('3. RightSidebar & Inspector Alpha Compounding Prevention', () => {
    it('Editor sets bg-transparent on inspector ResizablePanel', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Editor />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      // RightSidebar renders <aside className="glass-surface ... bg-[var(--surface-panel)]">
      // Its immediate parent is the ResizablePanel id="inspector"
      const rightSidebarAside = container.querySelector('aside.glass-surface[class*="surface-panel"]')
      expect(rightSidebarAside).not.toBeNull()

      const inspectorPanel = rightSidebarAside?.parentElement
      expect(inspectorPanel).not.toBeNull()
      expect(inspectorPanel?.classList.contains('bg-transparent')).toBe(true)
      expect(inspectorPanel?.classList.contains('bg-[var(--surface-panel)]')).toBe(false)
      expect(inspectorPanel?.classList.contains('border-l')).toBe(true)
    })

    it('Inspector sets bg-transparent on aside root element', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Inspector />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const aside = container.querySelector('aside')
      expect(aside).not.toBeNull()
      expect(aside?.classList.contains('bg-transparent')).toBe(true)
      expect(aside?.classList.contains('bg-[var(--surface-panel)]')).toBe(false)
      expect(aside?.classList.contains('glass-surface')).toBe(false)
    })
  })

  describe('4. CSS Tokens & Variable Overrides under [data-glass="true"]', () => {
    const cssPath = path.resolve(__dirname, '../../app/globals.css')
    const cssContent = fs.readFileSync(cssPath, 'utf-8')

    it('globals.css defines solid opaque --surface-canvas under :root and .dark', () => {
      expect(cssContent).toMatch(/:root\s*\{[^}]*--surface-canvas:\s*#ffffff;/s)
      expect(cssContent).toMatch(/\.dark\s*\{[^}]*--surface-canvas:\s*#000000;/s)
    })

    it('globals.css defines translucent glass tokens under :root[data-glass=\'true\'] WITHOUT overriding --surface-canvas', () => {
      const rootGlassMatch = cssContent.match(/:root\[data-glass=['"]true['"]\]\s*\{([^}]*)\}/s)
      expect(rootGlassMatch).not.toBeNull()
      const rootGlassBlock = rootGlassMatch![1]

      expect(rootGlassBlock).toContain('--glass-blur: 16px;')
      expect(rootGlassBlock).toContain('--glass-opacity: 0.8;')
      expect(rootGlassBlock).toContain('--surface-titlebar: color-mix(in srgb, #fff6f7 calc(var(--glass-opacity) * 100%), transparent);')
      expect(rootGlassBlock).toContain('--surface-toolbar: color-mix(in srgb, #ffffff calc(var(--glass-opacity) * 100%), transparent);')
      expect(rootGlassBlock).toContain('--surface-panel: color-mix(in srgb, #ffffff calc(var(--glass-opacity) * 100%), transparent);')
      expect(rootGlassBlock).toContain('--surface-floating: color-mix(in srgb, #ffffff calc(var(--glass-opacity) * 100%), transparent);')

      // CRITICAL: --surface-canvas MUST NOT be in rootGlassBlock
      expect(rootGlassBlock).not.toContain('--surface-canvas')
    })

    it('globals.css defines dark translucent glass tokens under .dark[data-glass=\'true\'] WITHOUT overriding --surface-canvas', () => {
      const darkGlassMatch = cssContent.match(/\.dark\[data-glass=['"]true['"]\]\s*\{([^}]*)\}/s)
      expect(darkGlassMatch).not.toBeNull()
      const darkGlassBlock = darkGlassMatch![1]

      expect(darkGlassBlock).toContain('--surface-titlebar: color-mix(in srgb, #100c0e calc(var(--glass-opacity) * 100%), transparent);')
      expect(darkGlassBlock).toContain('--surface-toolbar: color-mix(in srgb, #000000 calc(var(--glass-opacity) * 100%), transparent);')
      expect(darkGlassBlock).toContain('--surface-panel: color-mix(in srgb, #0b0b0b calc(var(--glass-opacity) * 100%), transparent);')
      expect(darkGlassBlock).toContain('--surface-floating: color-mix(in srgb, #111111 calc(var(--glass-opacity) * 100%), transparent);')

      // CRITICAL: --surface-canvas MUST NOT be in darkGlassBlock
      expect(darkGlassBlock).not.toContain('--surface-canvas')
    })

    it('globals.css defines .glass-surface utility scoped strictly to [data-glass=\'true\']', () => {
      const utilityMatch = cssContent.match(/\[data-glass=['"]true['"]\]\s+\.glass-surface\s*\{([^}]*)\}/s)
      expect(utilityMatch).not.toBeNull()
      const utilityBlock = utilityMatch![1]

      expect(utilityBlock).toContain('backdrop-filter: blur(var(--glass-blur)) saturate(160%);')
      expect(utilityBlock).toContain('-webkit-backdrop-filter: blur(var(--glass-blur)) saturate(160%);')
    })
  })
})
