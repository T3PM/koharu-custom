import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CanvasWorkspace } from '@/components/editor/CanvasWorkspace'
import { pageKey, pagesKey, preparedPageKey, projectKey, queryClient, refresh } from '@/lib/queries'
import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'
import { commands, type Layer, type Page, type PageSummary } from '@koharu/bridge/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

const canvas = vi.hoisted(() => ({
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

const canvasState = vi.hoisted(() => ({
  canvas,
  error: null as Error | null,
  generation: 1 as number | null,
  hasFrame: true,
  retry: vi.fn(),
  status: 'ready' as 'loading' | 'switching' | 'ready' | 'recovering' | 'error',
}))

vi.mock('@/components/editor/useCanvas', () => ({
  useCanvas: () => canvasState,
}))

vi.mock('@koharu/bridge/canvas', () => ({
  prefetchCanvasPages: vi.fn(async () => []),
  workspaceColor: () => [28, 24, 46],
  showCanvasPage: vi.fn(() => true),
}))

const textLayer: Extract<Layer, { type: 'text' }> = {
  type: 'text',
  id: 'text-1',
  parent: 'page-2',
  geometry: {
    points: [
      { x: 200, y: 400 },
      { x: 400, y: 400 },
      { x: 400, y: 500 },
      { x: 200, y: 500 },
    ],
  },
  angle_degrees: 0,
  visibility: { visible: true, opacity: 1 },
  content: {
    id: 'content-1',
    source: { text: 'Hello', language: 'ja' },
    translation: { text: 'Hello!', language: 'en' },
    role: null,
    source_region: null,
  },
  typography: {
    preferred_font: null,
    font_weight: 400,
    font_style: 'normal',
    size: 24,
    auto_fit: true,
    color: [0, 0, 0, 255],
    stroke_color: [255, 255, 255, 255],
    stroke_width: 0,
    alignment: 'Center',
    writing_mode: null,
  },
  layout: 'paragraph',
  automatic_region: null,
  speaker: 'char-1',
  balloon_shape: 'normal_speech',
}

const imageLayer: Extract<Layer, { type: 'image' }> = {
  type: 'image',
  id: 'image-1',
  parent: 'page-2',
  geometry: {
    points: [
      { x: 500, y: 400 },
      { x: 700, y: 400 },
      { x: 700, y: 500 },
      { x: 500, y: 500 },
    ],
  },
  visibility: { visible: true, opacity: 1 },
  image: 'img-asset',
}

const summaries: PageSummary[] = [
  {
    id: 'page-1',
    label: 'Page 1',
    size: { width: 1000, height: 1000 },
    source_asset: null,
    layer_count: 0,
    chapter: null,
  },
  {
    id: 'page-2',
    label: 'Page 2',
    size: { width: 1000, height: 1000 },
    source_asset: null,
    layer_count: 2,
    chapter: null,
  },
  {
    id: 'page-3',
    label: 'Page 3',
    size: { width: 1000, height: 1000 },
    source_asset: null,
    layer_count: 0,
    chapter: null,
  },
]

function installProject(layers: Layer[] = [textLayer, imageLayer]) {
  const activePage: Page = {
    id: 'page-2',
    label: 'Page 2',
    size: { width: 1000, height: 1000 },
    layers,
    regions: [],
  }
  const project = {
    name: 'Book',
    revision: 1,
    active_page: 'page-2',
    can_undo: false,
    can_redo: false,
  }
  vi.spyOn(commands, 'getProject').mockResolvedValue(project)
  vi.spyOn(commands, 'getPages').mockResolvedValue(summaries)
  vi.spyOn(commands, 'getPage').mockResolvedValue(activePage)
  vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
  vi.spyOn(commands, 'prepareCanvasPage').mockResolvedValue(null)
  queryClient.setQueryData(projectKey, project)
  queryClient.setQueryData(pagesKey, summaries)
  queryClient.setQueryData(pageKey, activePage)

  useKoharuStore.setState({
    selectedPages: ['page-2'],
    selectedLayers: [],
    tool: 'select',
    canvasPage: 'page-2',
    canvasRevision: 1,
    canvasGeneration: 1,
    canvasSize: [1000, 1000],
    glassSettings: { ...DEFAULT_GLASS_SETTINGS },
    adjacentPreview: {
      enabled: true,
      gapMode: 'spaced',
      showTextOverlay: false,
      opacity: 0.78,
    },
  })
}

function renderWorkspace() {
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <CanvasWorkspace />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  const surface = screen.getByLabelText('Koharu canvas')
  Object.defineProperty(surface, 'getBoundingClientRect', {
    value: () => ({ x: 10, y: 20, width: 800, height: 600 }),
  })
  // Set deterministic camera: page (x, y) -> client (10 + 200 + 0.25*x, 20 + 100 + 0.25*y)
  act(() => {
    useKoharuStore.setState({
      camera: { zoom: 0.25, translation: [200, 100], fitted: false },
    })
  })
  return surface
}

describe('adjacent page single-click switch and drag-text transfer', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    Object.values(canvas).forEach((fn) => fn.mockReset())
    canvasState.error = null
    canvasState.generation = 1
    canvasState.hasFrame = true
    canvasState.status = 'ready'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('single-clicks adjacent.next (< 5px travel) to switch pages, while >= 10px drag does not switch', async () => {
    installProject()
    const selectPageSpy = vi.spyOn(commands, 'selectPage').mockResolvedValue({
      project: { name: 'Book', revision: 2, active_page: 'page-3', can_undo: false, can_redo: false },
      page: { id: 'page-3', label: 'Page 3', size: { width: 1000, height: 1000 }, layers: [], regions: [] },
    })
    const surface = renderWorkspace()

    // adjacent.next is at page y = [1028, 2028], x = [0, 1000].
    // Page point (500, 1200) -> client (335, 420)
    // First test >= 10px drag does NOT switch
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: 335, clientY: 420 })
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 350, clientY: 420 })
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 350, clientY: 420 })
    expect(selectPageSpy).not.toHaveBeenCalled()

    // Now test single-click (< 5px movement) switches to page-3
    fireEvent.pointerDown(surface, { button: 0, pointerId: 2, clientX: 335, clientY: 420 })
    fireEvent.pointerUp(surface, { pointerId: 2, clientX: 337, clientY: 421 })

    await waitFor(() => expect(selectPageSpy).toHaveBeenCalledWith('page-3'))
  })

  it('highlights adjacent.next when dragging text-only selection and transfers layer on drop', async () => {
    installProject()
    const selectPageSpy = vi.spyOn(commands, 'selectPage').mockImplementation(async (pageId) => ({
      project: { name: 'Book', revision: 2, active_page: pageId, can_undo: true, can_redo: false },
      page: { id: pageId, label: pageId, size: { width: 1000, height: 1000 }, layers: [], regions: [] },
    }))
    const addTextBoxSpy = vi
      .spyOn(commands, 'addTextBox')
      .mockResolvedValue({ revision: 3, layer: 'new-text-1' })
    vi.spyOn(commands, 'setSourceText').mockResolvedValue(null)
    vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
    vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    vi.spyOn(commands, 'setBalloonShape').mockResolvedValue(null)
    vi.spyOn(commands, 'setVisibility').mockResolvedValue(null)
    const deleteLayersSpy = vi.spyOn(commands, 'deleteLayers').mockResolvedValue(null)
    const commitTransformSpy = vi.spyOn(commands, 'commitTransform').mockResolvedValue(2)

    const surface = renderWorkspace()

    // textLayer center is page (300, 450) -> client (285, 232.5)
    fireEvent.pointerDown(surface, { button: 0, pointerId: 3, clientX: 285, clientY: 232.5 })
    // Drag down to page (300, 1200) inside adjacent.next -> client (285, 420)
    fireEvent.pointerMove(surface, { pointerId: 3, clientX: 285, clientY: 420 })

    expect(screen.getByTestId('adjacent-page-next')).toHaveAttribute('data-drop-target', 'true')

    fireEvent.pointerUp(surface, { pointerId: 3, clientX: 285, clientY: 420 })

    await waitFor(() => expect(addTextBoxSpy).toHaveBeenCalledOnce())
    expect(commitTransformSpy).not.toHaveBeenCalled()
    expect(canvas.cancelTransform).toHaveBeenCalled()
    expect(selectPageSpy).toHaveBeenCalledWith('page-3')
    expect(deleteLayersSpy).toHaveBeenCalledWith(['text-1'])
  })

  it('does NOT highlight or transfer when dragging a non-text image layer onto adjacent.next', async () => {
    installProject()
    const addTextBoxSpy = vi.spyOn(commands, 'addTextBox')
    const commitTransformSpy = vi.spyOn(commands, 'commitTransform').mockResolvedValue(2)

    const surface = renderWorkspace()

    // imageLayer center is page (600, 450) -> client (360, 232.5)
    fireEvent.pointerDown(surface, { button: 0, pointerId: 4, clientX: 360, clientY: 232.5 })
    fireEvent.pointerMove(surface, { pointerId: 4, clientX: 360, clientY: 420 })

    expect(screen.getByTestId('adjacent-page-next')).not.toHaveAttribute('data-drop-target', 'true')

    fireEvent.pointerUp(surface, { pointerId: 4, clientX: 360, clientY: 420 })

    await waitFor(() => expect(commitTransformSpy).toHaveBeenCalledOnce())
    expect(addTextBoxSpy).not.toHaveBeenCalled()
  })

  it('renders sharp 0px corners, decodes high-res KHRRSRC artwork with thumbnail fallback, and prevents overlap', async () => {
    installProject()
    const resId = 'b'.repeat(64)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const thumbBytes = [0xff, 0xd8, 0xff, 0xe0]
    const manifestBytes = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x40,
      ...Buffer.from(resId, 'ascii'),
    ])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const resourceBytes = Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x01,
      mimeBuf.length,
      ...mimeBuf,
      pngBytes.length,
      ...pngBytes,
    ])

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId === 'page-1') {
        return {
          revision: 1,
          page: {
            id: 'page-1',
            label: 'Page 1',
            size: { width: 1000, height: 1000 },
            layers: [
              {
                type: 'artwork',
                id: 'art-1',
                parent: 'page-1',
                geometry: {
                  points: [
                    { x: 0, y: 0 },
                    { x: 1000, y: 0 },
                    { x: 1000, y: 1000 },
                    { x: 0, y: 1000 },
                  ],
                },
                visibility: { visible: true, opacity: 1 },
                image: resId,
              },
            ],
            regions: [],
          },
        }
      }
      return null
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(Array.from(manifestBytes))
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockResolvedValue(Array.from(resourceBytes))
    const thumbSpy = vi.spyOn(commands, 'getThumbnail').mockResolvedValue(thumbBytes)

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => 'blob:mock-highres')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      expect(resourceSpy).toHaveBeenCalledWith('page-1', 1, resId)
      expect(thumbSpy).toHaveBeenCalledWith('page-3')
      expect(createObjectUrlSpy).toHaveBeenCalled()
    })

    const prevCard = screen.getByTestId('adjacent-page-prev')
    const nextCard = screen.getByTestId('adjacent-page-next')
    expect(prevCard).toHaveClass('rounded-none')
    expect(nextCard).toHaveClass('rounded-none')
    expect(prevCard.style.borderRadius).toBe('0px')
    expect(nextCard.style.borderRadius).toBe('0px')

    // Non-overlapping invariant against active page [top=100, bottom=350] at zoom=0.25, translation=[200,100]
    const prevTop = parseFloat(prevCard.style.top)
    const prevHeight = parseFloat(prevCard.style.height)
    const nextTop = parseFloat(nextCard.style.top)
    expect(prevTop + prevHeight).toBeLessThanOrEqual(100 - 28 * 0.25 + 0.01)
    expect(nextTop).toBeGreaterThanOrEqual(350 + 28 * 0.25 - 0.01)
  })

  it('decodes LE32 + content_id KHRMANF/KHRRSRC packets with data-preview-source and renders cross-page overlap preview', async () => {
    const edgeTextLayer: Extract<Layer, { type: 'text' }> = {
      ...textLayer,
      id: 'edge-text-1',
      geometry: {
        points: [
          { x: 200, y: 940 },
          { x: 420, y: 940 },
          { x: 420, y: 1040 },
          { x: 200, y: 1040 },
        ],
      },
      content: {
        ...textLayer.content,
        translation: { text: 'Edge Overlap!', language: 'en' },
      },
    }
    installProject([edgeTextLayer, imageLayer])

    const resId = 'e'.repeat(64)
    const contentId = 'f'.repeat(64)
    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    ])
    const thumbBytes = [0xff, 0xd8, 0xff, 0xe0]
    const manifestLe32 = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04, 0x00, 0x00, 0x00,
      0x40, 0x00, 0x00, 0x00,
      ...Buffer.from(resId, 'ascii'),
    ])
    const resourceWithContentId = Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x00, 0x00,
      0x40, 0x00, 0x00, 0x00,
      ...Buffer.from(contentId, 'ascii'),
      0x0a, 0x00, 0x00, 0x00,
      ...Buffer.from('image/webp', 'ascii'),
      webpBytes.length, 0x00, 0x00, 0x00,
      ...webpBytes,
    ])

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId === 'page-1') {
        return {
          revision: 1,
          page: {
            id: 'page-1',
            label: 'Page 1',
            size: { width: 1000, height: 1000 },
            layers: [
              {
                type: 'artwork',
                id: 'art-1',
                parent: 'page-1',
                geometry: {
                  points: [
                    { x: 0, y: 0 },
                    { x: 1000, y: 0 },
                    { x: 1000, y: 1000 },
                    { x: 0, y: 1000 },
                  ],
                },
                visibility: { visible: true, opacity: 1 },
                image: resId,
              },
            ],
            regions: [],
          },
        }
      }
      return null
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(Array.from(manifestLe32))
    vi.spyOn(commands, 'getCanvasPageResource').mockResolvedValue(Array.from(resourceWithContentId))
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue(thumbBytes)
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock-webp')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const prevImg = screen.getByTestId('adjacent-page-prev').querySelector('img')
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(prevImg).toHaveAttribute('data-preview-source', 'highres')
      expect(nextImg).toHaveAttribute('data-preview-source', 'thumbnail')
    })

    const nextCard = screen.getByTestId('adjacent-page-next')
    const overlap = nextCard.querySelector('[data-overlap-preview]')
    expect(overlap).not.toBeNull()
    expect(overlap).toHaveTextContent('Edge Overlap!')
  })

  it('decodes compiled KHRMANF v4 (raw 32-byte resource hashes) and KHRRSRC v3 (tag=1 raster) with largest-area priority', async () => {
    installProject()
    const encodeVarint = (n: number): number[] => {
      const out: number[] = []
      let v = n
      do {
        let b = v & 0x7f
        v = Math.floor(v / 128)
        if (v > 0) b |= 0x80
        out.push(b)
      } while (v > 0)
      return out
    }

    const fontHash = '11'.repeat(32)
    const smallHash = '22'.repeat(32)
    const mainHash = '33'.repeat(32)

    const manifestV4 = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      ...encodeVarint(4),
      ...encodeVarint(9),
      ...Array.from({ length: 16 }, () => 0x2a),
      ...encodeVarint(1280),
      ...encodeVarint(1804),
      0,
      0,
      ...Array.from({ length: 48 }, () => 0),
      ...encodeVarint(0),
      ...encodeVarint(3),
      ...Buffer.from(fontHash, 'hex'),
      0,
      ...encodeVarint(2048),
      ...Buffer.from(smallHash, 'hex'),
      1,
      ...encodeVarint(64),
      ...encodeVarint(64),
      ...encodeVarint(400),
      ...Buffer.from(mainHash, 'hex'),
      1,
      ...encodeVarint(1280),
      ...encodeVarint(1804),
      ...encodeVarint(95000),
    ])

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const resourceV3 = Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      ...encodeVarint(3),
      1,
      ...Buffer.from(mainHash, 'hex'),
      ...encodeVarint(1280),
      ...encodeVarint(1804),
      ...encodeVarint(mimeBuf.length),
      ...mimeBuf,
      ...encodeVarint(pngBytes.length),
      ...pngBytes,
    ])
    const thumbBytes = Array.from(
      Buffer.from([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]),
    )

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId === 'page-3') {
        return {
          revision: 9,
          page: {
            id: 'page-3',
            label: 'Page 3',
            size: { width: 1280, height: 1804 },
            layers: [
              {
                type: 'artwork',
                id: 'art-3',
                parent: 'page-3',
                geometry: {
                  points: [
                    { x: 0, y: 0 },
                    { x: 1280, y: 0 },
                    { x: 1280, y: 1804 },
                    { x: 0, y: 1804 },
                  ],
                },
                visibility: { visible: true, opacity: 1 },
              },
            ],
            regions: [],
          },
        }
      }
      return null
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? Array.from(manifestV4) : [],
    )
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (pageId, _rev, resId) =>
        pageId === 'page-3' && resId === mainHash ? Array.from(resourceV3) : [],
      )
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue(thumbBytes)
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:mock-v4-highres')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
      expect(nextImg).toHaveAttribute('src', 'blob:mock-v4-highres')
    })
    expect(resourceSpy).toHaveBeenCalledWith('page-3', 9, mainHash)
  })

  it('does not flicker or re-fetch adjacent artwork during unrelated OCR/job revision ticks', async () => {
    installProject()
    const artHash = '44'.repeat(32)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const manifestBytes = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x40,
      ...Buffer.from(artHash, 'ascii'),
    ])
    const resourceBytes = Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x01,
      mimeBuf.length,
      ...mimeBuf,
      pngBytes.length,
      ...pngBytes,
    ])

    let prepRevision = 1
    const page3Base: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1000 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          geometry: {
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 0 },
              { x: 1000, y: 1000 },
              { x: 0, y: 1000 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
      ],
      regions: [],
    }

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: prepRevision, page: page3Base } : null,
    )
    const manifestSpy = vi
      .spyOn(commands, 'getCanvasPageManifest')
      .mockResolvedValue(Array.from(manifestBytes))
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockResolvedValue(Array.from(resourceBytes))
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:stable-art')
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:stable-art')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })

    const initialResourceCalls = resourceSpy.mock.calls.length
    const initialCreateCalls = createUrlSpy.mock.calls.length

    for (let rev = 2; rev <= 4; rev += 1) {
      prepRevision = rev
      act(() => {
        queryClient.setQueryData(preparedPageKey('page-3'), {
          revision: rev,
          page: page3Base,
        })
        queryClient.setQueryData(pagesKey, [...summaries])
      })
      await Promise.resolve()
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toBeInTheDocument()
      expect(nextImg).toHaveAttribute('src', 'blob:stable-art')
    }

    // Manifest may be inspected for fingerprint changes, but unchanged fingerprint must not re-fetch resources or flicker
    expect(manifestSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(resourceSpy.mock.calls.length).toBe(initialResourceCalls)
    expect(createUrlSpy.mock.calls.length).toBe(initialCreateCalls)
    expect(revokeUrlSpy).not.toHaveBeenCalled()
  })

  it('composites Cleanup raster layer over Original artwork and refreshes stale prepared cache after edits', async () => {
    installProject()
    useKoharuStore.setState({
      adjacentPreview: {
        enabled: true,
        gapMode: 'spaced',
        showTextOverlay: true,
        opacity: 0.78,
      },
    })

    const artHash = '55'.repeat(32)
    const cleanupHash = '66'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
    const pngBytes = artBytes
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const makeResource = (payload: Uint8Array) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRRSRC\0', 'ascii'),
          0x03,
          0x01,
          mimeBuf.length,
          ...mimeBuf,
          payload.length,
          ...payload,
        ]),
      )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    const drawOrder: number[] = []
    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({
        tag: blob.size,
        close: vi.fn(),
      })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          drawImage: vi.fn((source: { tag?: number }) => {
            drawOrder.push(source?.tag ?? -1)
          }),
        }
        Object.defineProperty(el, 'getContext', {
          value: () => fakeCtx,
        })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([pngBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    const page3Edited: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1000 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          geometry: {
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 0 },
              { x: 1000, y: 1000 },
              { x: 0, y: 1000 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
        {
          type: 'group',
          id: 'hidden-group-3',
          parent: 'page-3',
          visibility: { visible: false, opacity: 1 },
          name: 'Hidden Group',
          role: null,
        },
        {
          ...textLayer,
          id: 'hidden-dialogue-1',
          parent: 'hidden-group-3',
          content: {
            ...textLayer.content,
            translation: { text: 'Should stay hidden', language: 'en' },
          },
        },
        {
          ...textLayer,
          id: 'new-dialogue-1',
          parent: 'page-3',
          content: {
            ...textLayer.content,
            source: { text: 'こんばんは', language: 'ja' },
            translation: { text: 'Good evening!', language: 'en' },
          },
        },
      ],
      regions: [],
    }

    queryClient.setQueryData(preparedPageKey('page-2'), {
      revision: 1,
      page: queryClient.getQueryData<Page>(pageKey)!,
    })
    await refresh(pageKey)
    expect(queryClient.getQueryState(preparedPageKey('page-2'))?.isInvalidated).toBe(true)

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: 5, page: page3Edited } : null,
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (_p, _r, resId) => {
        if (resId === artHash) return makeResource(artBytes)
        if (resId === cleanupHash) return makeResource(cleanupBytes)
        return []
      })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:composited-cleanup')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextCard = screen.getByTestId('adjacent-page-next')
      const nextImg = nextCard.querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:composited-cleanup')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })

    expect(resourceSpy).toHaveBeenCalledWith('page-3', 5, artHash)
    expect(resourceSpy).toHaveBeenCalledWith('page-3', 5, cleanupHash)
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length])
    expect(screen.getByTestId('adjacent-text-new-dialogue-1')).toHaveTextContent('Good evening!')
    expect(screen.queryByTestId('adjacent-text-hidden-dialogue-1')).toBeNull()
  })

  it('falls back to manifest base artwork when artwork layer resource is unkeyed or missing while Cleanup resolves', async () => {
    installProject()

    const fallbackArtHash = '77'.repeat(32)
    const cleanupHash = '88'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const makeResource = (payload: Uint8Array) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRRSRC\0', 'ascii'),
          0x03,
          0x01,
          mimeBuf.length,
          ...mimeBuf,
          payload.length,
          ...payload,
        ]),
      )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(fallbackArtHash, 'ascii'),
      ]),
    )

    const drawOrder: number[] = []
    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({
        tag: blob.size,
        close: vi.fn(),
      })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          drawImage: vi.fn((source: { tag?: number }) => {
            drawOrder.push(source?.tag ?? -1)
          }),
        }
        Object.defineProperty(el, 'getContext', {
          value: () => fakeCtx,
        })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    const page3Partial: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1000 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          geometry: {
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 0 },
              { x: 1000, y: 1000 },
              { x: 0, y: 1000 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          image: 'missing-art-id',
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
      ],
      regions: [],
    }

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: 6, page: page3Partial } : null,
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (_p, _r, resId) => {
        if (resId === fallbackArtHash) return makeResource(artBytes)
        if (resId === cleanupHash) return makeResource(cleanupBytes)
        return []
      })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:partial-fallback')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:partial-fallback')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })

    expect(resourceSpy).toHaveBeenCalledWith('page-3', 6, fallbackArtHash)
    expect(resourceSpy).toHaveBeenCalledWith('page-3', 6, cleanupHash)
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length])
  })

  it('composites compiled KHRMANF v4 (<90B/layer) + KHRRSRC v3 variant=0 Cleanup RGBA on adjacent preview', async () => {
    installProject()

    const artHash = '99'.repeat(32)
    const cleanupHash = 'aa'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const artPacket = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        artBytes.length,
        ...artBytes,
      ]),
    )
    const rgbaBytes = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i += 1) {
      rgbaBytes[i * 4] = 0
      rgbaBytes[i * 4 + 1] = 220
      rgbaBytes[i * 4 + 2] = 90
      rgbaBytes[i * 4 + 3] = 255
    }
    const cleanupPacket = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x00,
        ...Buffer.from(cleanupHash, 'hex'),
        64,
        ...rgbaBytes,
      ]),
    )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x02,
        ...Array.from({ length: 100 }, () => 0x11),
        0x02,
        ...Buffer.from(artHash, 'hex'),
        0x01,
        0x04,
        0x04,
        artBytes.length,
        ...Buffer.from(cleanupHash, 'hex'),
        0x01,
        0x04,
        0x04,
        64,
      ]),
    )

    const drawOrder: Array<number | string> = []
    const putImageCalls: Array<{ width: number; height: number; firstPixel: number[] }> = []
    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({
        tag: blob.size,
        close: vi.fn(),
      })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          createImageData: vi.fn((w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          })),
          putImageData: vi.fn((imgData: ImageData) => {
            putImageCalls.push({
              width: imgData.width,
              height: imgData.height,
              firstPixel: Array.from(imgData.data.slice(0, 4)),
            })
          }),
          drawImage: vi.fn((source: { tag?: number }) => {
            drawOrder.push(typeof source?.tag === 'number' ? source.tag : 'canvas')
          }),
        }
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    const page3Variant0: Page = {
      id: 'page-3',
      label: 'page-3.webp',
      size: { width: 4, height: 4 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          geometry: {
            points: [
              { x: 0, y: 0 },
              { x: 4, y: 0 },
              { x: 4, y: 4 },
              { x: 0, y: 4 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
      ],
      regions: [],
    }

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: 7, page: page3Variant0 } : null,
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artPacket
      if (resId === cleanupHash) return cleanupPacket
      return []
    })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:variant0-composite')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:variant0-composite')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })

    expect(putImageCalls).toEqual([{ width: 4, height: 4, firstPixel: [0, 220, 90, 255] }])
    expect(drawOrder).toEqual([artBytes.length, 'canvas'])
  })

  it('never falls back to raw getThumbnail when a cleaned page fails to composite, and refreshes on project revision', async () => {
    installProject()
    const artHash = '11'.repeat(32)
    const cleanupHash = '22'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const makeResource = (payload: Uint8Array) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRRSRC\0', 'ascii'),
          0x03,
          0x01,
          mimeBuf.length,
          ...mimeBuf,
          payload.length,
          ...payload,
        ]),
      )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({ tag: blob.size, close: vi.fn() })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          drawImage: vi.fn(),
        }
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    let cleanupAvailable = false
    let prepRev = 1
    const page3Cleaned: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1000 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
      ],
      regions: [],
    }

    const prepareSpy = vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: prepRev, page: page3Cleaned } : null,
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return makeResource(artBytes)
      if (resId === cleanupHash && cleanupAvailable) return makeResource(cleanupBytes)
      return []
    })
    const thumbSpy = vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0xff, 0xd8, 0xff, 0xe0])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:cleaned-highres')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      expect(prepareSpy).toHaveBeenCalledWith('page-3')
    })
    // Give React Query a tick to settle; raw thumbnail must NEVER be fetched for page-3
    await new Promise((r) => setTimeout(r, 30))
    expect(thumbSpy).not.toHaveBeenCalledWith('page-3')
    const nextCard = screen.getByTestId('adjacent-page-next')
    expect(nextCard.querySelector('img')).toBeNull()

    // Now advance project.revision without changing summary.layer_count, and make Cleanup available
    cleanupAvailable = true
    prepRev = 2
    act(() => {
      queryClient.setQueryData(projectKey, {
        name: 'Book',
        revision: 2,
        active_page: 'page-2',
        can_undo: true,
        can_redo: false,
      })
    })

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:cleaned-highres')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })
  })

  it('clears stale raw thumbnail when a page transitions to Cleanup and compositing errors', async () => {
    installProject()
    const artHash = '11'.repeat(32)
    const cleanupHash = '22'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const artResource = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        artBytes.length,
        ...artBytes,
      ]),
    )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    let hasCleanupNow = false
    let prepRev = 1
    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId !== 'page-3') return null
      if (!hasCleanupNow) return null
      return {
        revision: prepRev,
        page: {
          id: 'page-3',
          label: 'Page 3',
          size: { width: 1000, height: 1000 },
          layers: [
            {
              type: 'artwork',
              id: 'art-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: artHash,
            },
            {
              type: 'raster',
              id: 'cleanup-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: cleanupHash,
              name: 'Cleanup',
              kind: 'inpainting',
            },
          ],
          regions: [],
        },
      }
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artResource
      return []
    })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0xff, 0xd8, 0xff, 0xe0])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:raw-thumb')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderWorkspace()

      await waitFor(() => {
        const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
        expect(nextImg).toHaveAttribute('src', 'blob:raw-thumb')
        expect(nextImg).toHaveAttribute('data-preview-source', 'thumbnail')
      })

      // Transition page-3 to a cleaned page whose Cleanup resource is missing
      hasCleanupNow = true
      prepRev = 2
      act(() => {
        queryClient.setQueryData(projectKey, {
          name: 'Book',
          revision: 2,
          active_page: 'page-2',
          can_undo: true,
          can_redo: false,
        })
      })

      // Advance past React Query's 3x 1500ms retries for hasCleanup
      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1600)
        })
      }

      await waitFor(() => {
        expect(screen.getByTestId('adjacent-page-next').querySelector('img')).toBeNull()
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears stale uncleaned highres artwork when a page gains Cleanup and compositing errors', async () => {
    installProject()
    const artHash = 'a'.repeat(64)
    const cleanupHash = 'c'.repeat(64)
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const artResource = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        pngBytes.length,
        ...pngBytes,
      ]),
    )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    let hasCleanupNow = false
    let prepRev = 1
    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId !== 'page-3') return null
      const layers: Page['layers'] = [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          geometry: {
            points: [
              { x: 0, y: 0 },
              { x: 1000, y: 0 },
              { x: 1000, y: 1500 },
              { x: 0, y: 1500 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
      ]
      if (hasCleanupNow) {
        layers.push({
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'cleanup',
        })
      }
      return {
        revision: prepRev,
        page: {
          id: 'page-3',
          label: 'Page 3',
          size: { width: 1000, height: 1500 },
          layers,
          regions: [],
        },
      }
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artResource
      return []
    })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0xff, 0xd8, 0xff, 0xe0])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:uncleaned-highres')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderWorkspace()

      await waitFor(() => {
        const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
        expect(nextImg).toHaveAttribute('src', 'blob:uncleaned-highres')
        expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
      })

      hasCleanupNow = true
      prepRev = 2
      act(() => {
        queryClient.setQueryData(projectKey, {
          name: 'Book',
          revision: 2,
          active_page: 'page-2',
          can_undo: true,
          can_redo: false,
        })
      })

      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1600)
        })
      }

      await waitFor(() => {
        expect(screen.getByTestId('adjacent-page-next').querySelector('img')).toBeNull()
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears stale uncleaned thumbnail immediately on first composite error without waiting for retry backoff', async () => {
    installProject()
    const artHash = '11'.repeat(32)
    const cleanupHash = '22'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const artResource = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        artBytes.length,
        ...artBytes,
      ]),
    )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    let hasCleanupNow = false
    let prepRev = 1
    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId !== 'page-3') return null
      if (!hasCleanupNow) return null
      return {
        revision: prepRev,
        page: {
          id: 'page-3',
          label: 'Page 3',
          size: { width: 1000, height: 1000 },
          layers: [
            {
              type: 'artwork',
              id: 'art-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: artHash,
            },
            {
              type: 'raster',
              id: 'cleanup-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: cleanupHash,
              name: 'Cleanup',
              kind: 'inpainting',
            },
          ],
          regions: [],
        },
      }
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artResource
      return []
    })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0xff, 0xd8, 0xff, 0xe0])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:raw-thumb-immediate')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:raw-thumb-immediate')
      expect(nextImg).toHaveAttribute('data-preview-source', 'thumbnail')
    })

    // Transition page-3 to cleaned with missing Cleanup resource; must clear IMMEDIATELY without waiting 4.5s
    hasCleanupNow = true
    prepRev = 2
    act(() => {
      queryClient.setQueryData(projectKey, {
        name: 'Book',
        revision: 2,
        active_page: 'page-2',
        can_undo: true,
        can_redo: false,
      })
    })

    await waitFor(
      () => {
        expect(screen.getByTestId('adjacent-page-next').querySelector('img')).toBeNull()
      },
      { timeout: 500 },
    )
  })

  it('never degrades a cleaned page to raw getThumbnail when prepareCanvasPage transiently throws', async () => {
    installProject()
    const artHash = '55'.repeat(32)
    const cleanupHash = '66'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const makeResource = (payload: Uint8Array) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRRSRC\0', 'ascii'),
          0x03,
          0x01,
          mimeBuf.length,
          ...mimeBuf,
          payload.length,
          ...payload,
        ]),
      )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({ tag: blob.size, close: vi.fn() })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          drawImage: vi.fn(),
        }
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    let shouldThrowPrepare = false
    const page3Cleaned: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 1000, height: 1000 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
      ],
      regions: [],
    }

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId !== 'page-3') return null
      if (shouldThrowPrepare) throw new Error('Transient backend error')
      return { revision: 1, page: page3Cleaned }
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return makeResource(artBytes)
      if (resId === cleanupHash) return makeResource(cleanupBytes)
      return []
    })
    const thumbSpy = vi.spyOn(commands, 'getThumbnail').mockResolvedValue([0xff, 0xd8, 0xff, 0xe0])
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:cleaned-ok')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:cleaned-ok')
      expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
    })

    shouldThrowPrepare = true
    act(() => {
      queryClient.setQueryData(projectKey, {
        name: 'Book',
        revision: 2,
        active_page: 'page-2',
        can_undo: true,
        can_redo: false,
      })
    })

    await new Promise((r) => setTimeout(r, 40))
    expect(thumbSpy).not.toHaveBeenCalledWith('page-3')
    const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
    expect(nextImg).toHaveAttribute('src', 'blob:cleaned-ok')
    expect(nextImg).toHaveAttribute('data-preview-source', 'highres')
  })

  it('uses manifest fingerprint to detect changes on non-cleanup pages and avoid over-invalidating cleaned pages', async () => {
    installProject()
    const artHash = '12'.repeat(32)
    const cleanupHash = '34'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const makeResource = (payload: Uint8Array) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRRSRC\0', 'ascii'),
          0x03,
          0x01,
          mimeBuf.length,
          ...mimeBuf,
          payload.length,
          ...payload,
        ]),
      )
    const makeCompiledManifest = (byteSize: number) =>
      Array.from(
        Uint8Array.from([
          ...Buffer.from('KHRMANF\0', 'ascii'),
          0x04,
          0x02,
          ...Array.from({ length: 100 }, () => 0x11),
          0x02,
          ...Buffer.from(artHash, 'hex'),
          0x01,
          0x04,
          0x04,
          byteSize,
          ...Buffer.from(cleanupHash, 'hex'),
          0x01,
          0x04,
          0x04,
          cleanupBytes.length,
        ]),
      )

    const origCreateElement = document.createElement.bind(document)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({ tag: blob.size, close: vi.fn() })),
    )
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCtx = {
          save: vi.fn(),
          restore: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          globalAlpha: 1,
          drawImage: vi.fn(),
        }
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    const page3Cleaned: Page = {
      id: 'page-3',
      label: 'Page 3',
      size: { width: 4, height: 4 },
      layers: [
        {
          type: 'artwork',
          id: 'art-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: artHash,
        },
        {
          type: 'raster',
          id: 'cleanup-3',
          parent: 'page-3',
          visibility: { visible: true, opacity: 1 },
          image: cleanupHash,
          name: 'Cleanup',
          kind: 'inpainting',
        },
      ],
      regions: [],
    }

    let prepRev = 1
    let manifestSize = 10
    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? { revision: prepRev, page: page3Cleaned } : null,
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockImplementation(async (pageId) =>
      pageId === 'page-3' ? makeCompiledManifest(manifestSize) : [],
    )
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (_p, _r, resId) => {
        if (resId === artHash) return makeResource(artBytes)
        if (resId === cleanupHash) return makeResource(cleanupBytes)
        return []
      })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])
    let urlCounter = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:fp-${++urlCounter}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    renderWorkspace()

    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:fp-1')
    })
    const resourceCallsAfterInit = resourceSpy.mock.calls.length

    // Bump revision with IDENTICAL manifest fingerprint -> cleaned page must NOT re-fetch resources
    prepRev = 2
    act(() => {
      queryClient.setQueryData(preparedPageKey('page-3'), { revision: 2, page: page3Cleaned })
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(resourceSpy.mock.calls.length).toBe(resourceCallsAfterInit)

    // Now change manifest byteSize -> fingerprint changes -> must re-fetch and update image
    manifestSize = 20
    prepRev = 3
    act(() => {
      queryClient.setQueryData(preparedPageKey('page-3'), { revision: 3, page: page3Cleaned })
    })
    await waitFor(() => {
      const nextImg = screen.getByTestId('adjacent-page-next').querySelector('img')
      expect(nextImg).toHaveAttribute('src', 'blob:fp-2')
    })
    expect(resourceSpy.mock.calls.length).toBeGreaterThan(resourceCallsAfterInit)
  })

  it('stops retrying permanent Cleanup composite failure after 3 attempts without 1.5s interval polling', async () => {
    queryClient.clear()
    installProject()
    const artHash = '77'.repeat(32)
    const cleanupHash = '88'.repeat(32)
    const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
    const mimeBuf = Buffer.from('image/png', 'ascii')
    const artResource = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRRSRC\0', 'ascii'),
        0x03,
        0x01,
        mimeBuf.length,
        ...mimeBuf,
        artBytes.length,
        ...artBytes,
      ]),
    )
    const manifestBytes = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x40,
        ...Buffer.from(artHash, 'ascii'),
      ]),
    )

    vi.spyOn(commands, 'prepareCanvasPage').mockImplementation(async (pageId) => {
      if (pageId !== 'page-3') return null
      return {
        revision: 1,
        page: {
          id: 'page-3',
          label: 'Page 3',
          size: { width: 1000, height: 1000 },
          layers: [
            {
              type: 'artwork',
              id: 'art-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: artHash,
            },
            {
              type: 'raster',
              id: 'cleanup-3',
              parent: 'page-3',
              visibility: { visible: true, opacity: 1 },
              image: cleanupHash,
              name: 'Cleanup',
              kind: 'inpainting',
            },
          ],
          regions: [],
        },
      }
    })
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(manifestBytes)
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (_p, _r, resId) => {
        if (resId === artHash) return artResource
        return []
      })
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue([])

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderWorkspace()

      // Let initial attempt + 3 bounded retries (3 * 1500ms) settle
      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1600)
        })
      }

      const cleanupCallsAfterRetries = resourceSpy.mock.calls.filter(
        ([pageId, , resId]) => pageId === 'page-3' && resId === cleanupHash,
      ).length
      expect(cleanupCallsAfterRetries).toBe(4)

      // Advance well past several 1.5s intervals: must NOT keep polling
      for (let i = 0; i < 4; i += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1600)
        })
      }

      const cleanupCallsAfterWait = resourceSpy.mock.calls.filter(
        ([pageId, , resId]) => pageId === 'page-3' && resId === cleanupHash,
      ).length
      expect(cleanupCallsAfterWait).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })
})
