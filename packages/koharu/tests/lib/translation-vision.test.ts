import { afterEach, describe, expect, it, vi } from 'vitest'
import { commands, type Frame, type PageSize } from '@koharu/bridge/protocol'

import {
  createFixtureJpegBytes,
  createFixturePngBytes,
  createFixtureWebpBytes,
} from '@/lib/sources/connectors/fixture'
import { localProjectBackend } from '@/lib/sources/local-project'
import {
  fetchPageImageBytes,
  prepareVisionAnnotatedPageImage,
  uint8ArrayToBase64,
  type VisionBubbleBox,
} from '@/lib/translation-vision'

function makeFrame(x: number, y: number, width: number, height: number): Frame {
  return { x, y, width, height, angle_degrees: 0 }
}

interface MockCanvasContext {
  drawImage: ReturnType<typeof vi.fn>
  strokeRect: ReturnType<typeof vi.fn>
  fillRect: ReturnType<typeof vi.fn>
  fillText: ReturnType<typeof vi.fn>
  measureText: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  restore: ReturnType<typeof vi.fn>
  strokeStyle: string
  fillStyle: string
  lineWidth: number
  font: string
  textBaseline: string
}

function createMockContext(): MockCanvasContext {
  return {
    drawImage: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 9 })),
    save: vi.fn(),
    restore: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: 'alphabetic',
  }
}

describe('translation-vision', () => {
  const originalOffscreenCanvas = globalThis.OffscreenCanvas
  const originalCreateImageBitmap = globalThis.createImageBitmap

  afterEach(() => {
    vi.restoreAllMocks()
    Object.defineProperty(globalThis, 'OffscreenCanvas', {
      value: originalOffscreenCanvas,
      writable: true,
      configurable: true,
    })
    Object.defineProperty(globalThis, 'createImageBitmap', {
      value: originalCreateImageBitmap,
      writable: true,
      configurable: true,
    })
  })

  describe('fetchPageImageBytes', () => {
    it('uses localProjectBackend.getPageImageBytes when active without calling getThumbnail', async () => {
      const pngBytes = createFixturePngBytes(400, 600)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      const localSpy = vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: pngBytes,
        mimeType: 'image/png',
      })
      const thumbSpy = vi.spyOn(commands, 'getThumbnail')

      const result = await fetchPageImageBytes('page-1')

      expect(localSpy).toHaveBeenCalledWith('page-1')
      expect(thumbSpy).not.toHaveBeenCalled()
      expect(result).toEqual({ bytes: pngBytes, mimeType: 'image/png' })
    })

    it('falls back to commands.getThumbnail when localProjectBackend is inactive and detects mime type', async () => {
      const jpegBytes = createFixtureJpegBytes(320, 480)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(false)
      const thumbSpy = vi
        .spyOn(commands, 'getThumbnail')
        .mockResolvedValue(Array.from(jpegBytes))

      const result = await fetchPageImageBytes('page-2')

      expect(thumbSpy).toHaveBeenCalledWith('page-2')
      expect(result?.mimeType).toBe('image/jpeg')
      expect(result?.bytes).toEqual(jpegBytes)
    })

    it('returns null for empty, corrupt, or failing thumbnail fetches', async () => {
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(false)
      vi.spyOn(commands, 'getThumbnail').mockResolvedValueOnce([])
      await expect(fetchPageImageBytes('empty')).resolves.toBeNull()

      vi.spyOn(commands, 'getThumbnail').mockResolvedValueOnce(
        Array.from(new TextEncoder().encode('not-an-image')),
      )
      await expect(fetchPageImageBytes('corrupt')).resolves.toBeNull()

      vi.spyOn(commands, 'getThumbnail').mockRejectedValueOnce(new Error('IPC failure'))
      await expect(fetchPageImageBytes('broken')).resolves.toBeNull()
    })
  })

  describe('prepareVisionAnnotatedPageImage', () => {
    const bubbles: VisionBubbleBox[] = [
      { index: 1, id: 'layer-1', frame: makeFrame(100, 200, 300, 180) },
      { index: 2, id: 'layer-2', frame: makeFrame(1200, 1400, 400, 240) },
    ]
    const pageSize: PageSize = { width: 2560, height: 1920 }

    it('scales large pages proportionally to <= 1280px, draws [1]..[N] boxes, and exports webp base64', async () => {
      const pngBytes = createFixturePngBytes(2560, 1920)
      const webpOut = createFixtureWebpBytes(1280, 960)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: pngBytes,
        mimeType: 'image/png',
      })

      const bitmapClose = vi.fn()
      const mockBitmap = { width: 2560, height: 1920, close: bitmapClose }
      const createBitmapMock = vi.fn().mockResolvedValue(mockBitmap)
      Object.defineProperty(globalThis, 'createImageBitmap', {
        value: createBitmapMock,
        writable: true,
        configurable: true,
      })

      const ctx = createMockContext()
      const convertToBlob = vi.fn(async (options?: { type?: string }) => {
        expect(options?.type).toBe('image/webp')
        return new Blob([webpOut], { type: 'image/webp' })
      })
      const createdCanvases: Array<{ width: number; height: number }> = []
      class MockOffscreenCanvas {
        width: number
        height: number
        constructor(width: number, height: number) {
          this.width = width
          this.height = height
          createdCanvases.push({ width, height })
        }
        getContext(type: string) {
          return type === '2d' ? ctx : null
        }
        convertToBlob = convertToBlob
      }
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        value: MockOffscreenCanvas,
        writable: true,
        configurable: true,
      })

      const payload = await prepareVisionAnnotatedPageImage({
        pageId: 'page-1',
        pageSize,
        bubbles,
      })

      expect(createdCanvases).toEqual([{ width: 1280, height: 960 }])
      expect(ctx.drawImage).toHaveBeenCalledWith(mockBitmap, 0, 0, 1280, 960)
      expect(ctx.strokeRect).toHaveBeenCalledTimes(2)
      expect(ctx.strokeRect).toHaveBeenNthCalledWith(1, 50, 100, 150, 90)
      expect(ctx.strokeRect).toHaveBeenNthCalledWith(2, 600, 700, 200, 120)
      expect(ctx.fillText).toHaveBeenCalledWith('[1]', expect.any(Number), expect.any(Number))
      expect(ctx.fillText).toHaveBeenCalledWith('[2]', expect.any(Number), expect.any(Number))
      expect(bitmapClose).toHaveBeenCalled()
      expect(payload).toEqual({
        mimeType: 'image/webp',
        base64: uint8ArrayToBase64(webpOut),
        width: 1280,
        height: 960,
        annotated: true,
      })
    })

    it('falls back to image/png when OffscreenCanvas webp encoding is unsupported', async () => {
      const jpegBytes = createFixtureJpegBytes(800, 1000)
      const pngOut = createFixturePngBytes(800, 1000)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: jpegBytes,
        mimeType: 'image/jpeg',
      })

      Object.defineProperty(globalThis, 'createImageBitmap', {
        value: vi.fn().mockResolvedValue({ width: 800, height: 1000, close: vi.fn() }),
        writable: true,
        configurable: true,
      })

      const ctx = createMockContext()
      const convertToBlob = vi.fn(async (options?: { type?: string }) => {
        if (options?.type === 'image/webp') {
          throw new Error('webp unsupported')
        }
        return new Blob([pngOut], { type: 'image/png' })
      })
      class MockOffscreenCanvas {
        width: number
        height: number
        constructor(width: number, height: number) {
          this.width = width
          this.height = height
        }
        getContext() {
          return ctx
        }
        convertToBlob = convertToBlob
      }
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        value: MockOffscreenCanvas,
        writable: true,
        configurable: true,
      })

      const payload = await prepareVisionAnnotatedPageImage({
        pageId: 'page-small',
        pageSize: { width: 800, height: 1000 },
        bubbles: [bubbles[0]!],
      })

      expect(payload).toEqual({
        mimeType: 'image/png',
        base64: uint8ArrayToBase64(pngOut),
        width: 800,
        height: 1000,
        annotated: true,
      })
    })

    it('uses HTMLCanvasElement when OffscreenCanvas is unavailable', async () => {
      const webpBytes = createFixtureWebpBytes(640, 960)
      const pngOut = createFixturePngBytes(640, 960)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: webpBytes,
        mimeType: 'image/webp',
      })

      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        value: undefined,
        writable: true,
        configurable: true,
      })
      Object.defineProperty(globalThis, 'createImageBitmap', {
        value: vi.fn().mockResolvedValue({ width: 640, height: 960, close: vi.fn() }),
        writable: true,
        configurable: true,
      })

      const ctx = createMockContext()
      const origCreateElement = document.createElement.bind(document)
      vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
        if (tagName === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ctx,
            toBlob: (cb: (blob: Blob | null) => void, type?: string) => {
              cb(type === 'image/png' ? new Blob([pngOut], { type: 'image/png' }) : null)
            },
          } as unknown as HTMLCanvasElement
        }
        return origCreateElement(tagName)
      })

      const payload = await prepareVisionAnnotatedPageImage({
        pageId: 'page-html-canvas',
        pageSize: { width: 640, height: 960 },
        bubbles: [bubbles[0]!],
      })

      expect(payload).toEqual({
        mimeType: 'image/png',
        base64: uint8ArrayToBase64(pngOut),
        width: 640,
        height: 960,
        annotated: true,
      })
    })

    it('falls back cleanly to unannotated image when canvas/decode is unavailable in jsdom', async () => {
      const pngBytes = createFixturePngBytes(640, 960)
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: pngBytes,
        mimeType: 'image/png',
      })

      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        value: undefined,
        writable: true,
        configurable: true,
      })
      Object.defineProperty(globalThis, 'createImageBitmap', {
        value: undefined,
        writable: true,
        configurable: true,
      })

      const payload = await prepareVisionAnnotatedPageImage({
        pageId: 'page-jsdom',
        pageSize: { width: 640, height: 960 },
        bubbles,
      })

      expect(payload).toEqual({
        mimeType: 'image/png',
        base64: uint8ArrayToBase64(pngBytes),
        width: 640,
        height: 960,
        annotated: false,
      })
    })

    it('returns null when image bytes are missing or corrupt', async () => {
      vi.spyOn(localProjectBackend, 'isActive').mockReturnValue(true)
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue(null)
      await expect(
        prepareVisionAnnotatedPageImage({
          pageId: 'missing',
          pageSize,
          bubbles,
        }),
      ).resolves.toBeNull()

      // Magic PNG header followed by corrupt IHDR bytes + failed decode
      const corruptPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
      vi.spyOn(localProjectBackend, 'getPageImageBytes').mockReturnValue({
        bytes: corruptPng,
        mimeType: 'image/png',
      })
      Object.defineProperty(globalThis, 'createImageBitmap', {
        value: vi.fn().mockRejectedValue(new Error('Invalid image')),
        writable: true,
        configurable: true,
      })
      await expect(
        prepareVisionAnnotatedPageImage({
          pageId: 'corrupt-ihdr',
          pageSize,
          bubbles,
        }),
      ).resolves.toBeNull()
    })
  })
})
