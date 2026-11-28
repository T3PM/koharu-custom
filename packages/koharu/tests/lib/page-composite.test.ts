import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildVisualLayerSignature,
  compositeDecodedLayersToBlob,
  decodeCanvasResourcePacket,
  extractManifestResourceMetadata,
  hasVisibleCleanupOrPaint,
  loadPreparedPageComposite,
} from '@/lib/page-composite'
import { commands, type CanvasPagePreparation, type Layer } from '@koharu/bridge/protocol'

const artHash = '11'.repeat(32)
const cleanupHash = '22'.repeat(32)
const artBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
const cleanupBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02, 0x03])
const mimeBuf = Buffer.from('image/png', 'ascii')

function makeResource(payload: Uint8Array): number[] {
  return Array.from(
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
}

function makeManifest(idHex: string): number[] {
  return Array.from(
    Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x40,
      ...Buffer.from(idHex, 'ascii'),
    ]),
  )
}

describe('page-composite', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('includes text changes in buildVisualLayerSignature only when includeText is true', () => {
    const baseLayers: Layer[] = [
      {
        type: 'artwork',
        id: 'art-1',
        parent: 'p1',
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
      {
        type: 'text',
        id: 'txt-1',
        parent: 'p1',
        geometry: {
          points: [
            { x: 100, y: 100 },
            { x: 300, y: 100 },
            { x: 300, y: 200 },
            { x: 100, y: 200 },
          ],
        },
        angle_degrees: 0,
        visibility: { visible: true, opacity: 1 },
        content: {
          id: 'c1',
          source: { text: 'Original', language: 'ja' },
          translation: { text: 'Before', language: 'en' },
          role: null,
          source_region: null,
        },
        typography: null,
        layout: 'paragraph',
        automatic_region: null,
        speaker: null,
        balloon_shape: null,
      },
    ]

    const pageBefore = {
      id: 'p1',
      label: '1.webp',
      size: { width: 1000, height: 1500 },
      layers: baseLayers,
      regions: [],
    }
    const pageAfter = {
      ...pageBefore,
      layers: [
        baseLayers[0]!,
        {
          ...(baseLayers[1] as Extract<Layer, { type: 'text' }>),
          content: {
            ...(baseLayers[1] as Extract<Layer, { type: 'text' }>).content,
            translation: { text: 'After', language: 'en' },
          },
        },
      ],
    }

    expect(buildVisualLayerSignature(pageBefore).signature).toBe(
      buildVisualLayerSignature(pageAfter).signature,
    )
    expect(buildVisualLayerSignature(pageBefore, { includeText: true }).signature).not.toBe(
      buildVisualLayerSignature(pageAfter, { includeText: true }).signature,
    )
  })

  it('composites Cleanup and text overlays scaled to maxDimension when includeText is enabled', async () => {
    const drawOrder: number[] = []
    const fillTexts: string[] = []
    let canvasWidth = 0
    let canvasHeight = 0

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
          fillRect: vi.fn(),
          fillText: vi.fn((text: string) => {
            fillTexts.push(text)
          }),
          globalAlpha: 1,
          fillStyle: '',
          font: '',
          textAlign: 'center',
          textBaseline: 'middle',
          drawImage: vi.fn((source: { tag?: number }) => {
            canvasWidth = (el as HTMLCanvasElement).width
            canvasHeight = (el as HTMLCanvasElement).height
            drawOrder.push(source?.tag ?? -1)
          }),
        }
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(makeManifest(artHash))
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return makeResource(artBytes)
      if (resId === cleanupHash) return makeResource(cleanupBytes)
      return []
    })

    const prepared: CanvasPagePreparation = {
      revision: 3,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 1000, height: 2000 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            geometry: {
              points: [
                { x: 0, y: 0 },
                { x: 1000, y: 0 },
                { x: 1000, y: 2000 },
                { x: 0, y: 2000 },
              ],
            },
            visibility: { visible: true, opacity: 1 },
            image: artHash,
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: cleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
          {
            type: 'text',
            id: 'txt-1',
            parent: 'p1',
            geometry: {
              points: [
                { x: 100, y: 100 },
                { x: 400, y: 100 },
                { x: 400, y: 300 },
                { x: 100, y: 300 },
              ],
            },
            angle_degrees: 0,
            visibility: { visible: true, opacity: 1 },
            content: {
              id: 'c1',
              source: { text: 'こんばんは', language: 'ja' },
              translation: { text: 'Good evening!', language: 'en' },
              role: null,
              source_region: null,
            },
            typography: null,
            layout: 'paragraph',
            automatic_region: null,
            speaker: null,
            balloon_shape: null,
          },
        ],
        regions: [],
      },
    }

    const blob = await loadPreparedPageComposite(prepared, {
      maxDimension: 256,
      includeText: true,
    })

    expect(blob).not.toBeNull()
    expect(canvasWidth).toBe(128)
    expect(canvasHeight).toBe(256)
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length])
    expect(fillTexts).toEqual(['Good evening!'])
  })

  it('decodes compiled KHRMANF v4 (<90B/layer) + KHRRSRC v3 variant=0 Cleanup RGBA using manifest dimensions', async () => {
    const artHash = '11'.repeat(32)
    const cleanupHash = '22'.repeat(32)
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
    const compiledManifest = Array.from(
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

    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(compiledManifest)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artPacket
      if (resId === cleanupHash) return cleanupPacket
      return []
    })

    const prepared: CanvasPagePreparation = {
      revision: 4,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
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
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: cleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      },
    }

    const blob = await loadPreparedPageComposite(prepared, {
      maxDimension: 256,
      includeText: false,
    })

    expect(blob).not.toBeNull()
    expect(putImageCalls).toEqual([{ width: 4, height: 4, firstPixel: [0, 220, 90, 255] }])
    expect(drawOrder).toEqual([artBytes.length, 'canvas'])
  })

  it('rejects with Incomplete composite when a visible raster layer fails to decode after artwork succeeds', async () => {
    const artHash = '33'.repeat(32)
    const cleanupHash = '44'.repeat(32)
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

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (blob: Blob) => ({
        tag: blob.size,
        close: vi.fn(),
      })),
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(makeManifest(artHash))
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return artPacket
      return []
    })

    const prepared: CanvasPagePreparation = {
      revision: 5,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: artHash,
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: cleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      },
    }

    await expect(
      loadPreparedPageComposite(prepared, { maxDimension: 256, includeText: false }),
    ).rejects.toThrow(/Incomplete composite/)
  })

  it('detects visible Cleanup/Paint raster layers via hasVisibleCleanupOrPaint', () => {
    expect(hasVisibleCleanupOrPaint(null)).toBe(false)
    expect(
      hasVisibleCleanupOrPaint({
        id: 'p1',
        label: '1.webp',
        size: { width: 100, height: 100 },
        layers: [
          {
            type: 'raster',
            id: 'r1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: 'hash-1',
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      }),
    ).toBe(true)
    expect(
      hasVisibleCleanupOrPaint({
        id: 'p1',
        label: '1.webp',
        size: { width: 100, height: 100 },
        layers: [
          {
            type: 'group',
            id: 'g1',
            parent: 'p1',
            visibility: { visible: false, opacity: 1 },
            name: 'Hidden',
            role: null,
          },
          {
            type: 'raster',
            id: 'r1',
            parent: 'g1',
            visibility: { visible: true, opacity: 1 },
            image: 'hash-1',
            name: 'Cleanup',
            kind: 'inpainting',
          },
          {
            type: 'raster',
            id: 'r2',
            parent: 'p1',
            visibility: { visible: true, opacity: 0 },
            image: 'hash-2',
            name: 'Paint',
            kind: 'paint',
          },
          {
            type: 'raster',
            id: 'r3',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: '   ',
            name: 'Empty',
            kind: 'paint',
          },
        ],
        regions: [],
      }),
    ).toBe(false)
  })

  it('includes manifest fingerprint in extractManifestResourceMetadata and decodes non-4B-aligned encoded variant=0', () => {
    const manifestA = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...Array.from({ length: 100 }, () => 0x11),
      0x01,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      10,
    ])
    const manifestB = Uint8Array.from([
      ...Buffer.from('KHRMANF\0', 'ascii'),
      0x04,
      0x02,
      ...Array.from({ length: 100 }, () => 0x11),
      0x01,
      ...Buffer.from(artHash, 'hex'),
      0x01,
      0x04,
      0x04,
      12,
    ])
    const metaA = extractManifestResourceMetadata(manifestA)
    const metaB = extractManifestResourceMetadata(manifestB)
    expect(metaA.fingerprint).toBeTruthy()
    expect(metaA.fingerprint).not.toBe(metaB.fingerprint)

    // Non-4-byte-aligned 9-byte PNG inside variant=0 KHRRSRC
    const packet = Uint8Array.from([
      ...Buffer.from('KHRRSRC\0', 'ascii'),
      0x03,
      0x00,
      ...Buffer.from(artHash, 'hex'),
      artBytes.length,
      ...artBytes,
    ])
    const decoded = decodeCanvasResourcePacket(packet, { pageSize: { width: 4, height: 4 } })
    expect(decoded).toEqual({
      kind: 'encoded',
      bytes: artBytes,
      mimeType: 'image/png',
    })
  })

  it('fails closed when artwork is unkeyed and Cleanup is missing, and when multi-layer composite fails', async () => {
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(makeManifest(artHash))
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return makeResource(artBytes)
      return []
    })

    const unkeyedWithMissingCleanup: CanvasPagePreparation = {
      revision: 6,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: cleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      },
    }

    await expect(
      loadPreparedPageComposite(unkeyedWithMissingCleanup, { maxDimension: 256, includeText: false }),
    ).rejects.toThrow(/Incomplete composite/)

    // Fail closed in compositeDecodedLayersToBlob when layers.length > 1 and second layer fails to decode
    let callIdx = 0
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        callIdx += 1
        if (callIdx === 2) return null
        return { tag: 1, close: vi.fn() }
      }),
    )
    const result = await compositeDecodedLayersToBlob(
      [
        {
          decoded: { kind: 'encoded', bytes: artBytes, mimeType: 'image/png' },
          opacity: 1,
          frame: { x: 0, y: 0, width: 4, height: 4, angle_degrees: 0 },
        },
        {
          decoded: { kind: 'encoded', bytes: cleanupBytes, mimeType: 'image/png' },
          opacity: 1,
          frame: { x: 0, y: 0, width: 4, height: 4, angle_degrees: 0 },
        },
      ],
      { width: 4, height: 4 },
    )
    expect(result).toBeNull()
  })

  it('resolves PreparedResource::encoded_raster hash mismatch via orderedRasterIds positional fallback even with empty raster specs', async () => {
    const encodedCleanupHash = 'cc'.repeat(32)
    const rawCleanupHash = 'dd'.repeat(32)
    const compiledManifest = Array.from(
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
        ...Buffer.from(encodedCleanupHash, 'hex'),
        0x01,
        0x04,
        0x04,
        cleanupBytes.length,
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
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(compiledManifest)
    const resourceSpy = vi
      .spyOn(commands, 'getCanvasPageResource')
      .mockImplementation(async (_p, _r, resId) => {
        if (resId === artHash) return makeResource(artBytes)
        if (resId === encodedCleanupHash) return makeResource(cleanupBytes)
        return []
      })

    const prepared: CanvasPagePreparation = {
      revision: 8,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          // Empty raster layer with null imageId should not shift positional fallback indices
          {
            type: 'raster',
            id: 'empty-paint-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: '',
            name: 'Paint',
            kind: 'paint',
          },
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: artHash,
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: rawCleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      },
    }

    const blob = await loadPreparedPageComposite(prepared, {
      maxDimension: 256,
      includeText: false,
    })

    expect(blob).not.toBeNull()
    expect(resourceSpy).toHaveBeenCalledWith('p1', 8, rawCleanupHash)
    expect(resourceSpy).toHaveBeenCalledWith('p1', 8, encodedCleanupHash)
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length])
  })

  it('uses two-pass manifest resolution: preserves direct matches and handles [Artwork(null), Cleanup(staleHash)] for both 2-id and 1-id manifests', async () => {
    const encodedCleanupHash = 'ee'.repeat(32)
    const rawCleanupHash = 'ff'.repeat(32)
    const paintHash = '12'.repeat(32)
    const paintBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x04, 0x05, 0x06])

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
        Object.defineProperty(el, 'getContext', { value: () => fakeCtx })
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (blob: Blob | null) => void) => cb(new Blob([artBytes], { type: 'image/png' })),
        })
      }
      return el
    }) as typeof document.createElement)

    // Case 1: [Artwork(null), Cleanup(staleHash)] with 2-id manifest [artHash, encodedCleanupHash]
    const twoIdManifest = Array.from(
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
        ...Buffer.from(encodedCleanupHash, 'hex'),
        0x01,
        0x04,
        0x04,
        cleanupBytes.length,
      ]),
    )

    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(twoIdManifest)
    vi.spyOn(commands, 'getCanvasPageResource').mockImplementation(async (_p, _r, resId) => {
      if (resId === artHash) return makeResource(artBytes)
      if (resId === encodedCleanupHash) return makeResource(cleanupBytes)
      if (resId === paintHash) return makeResource(paintBytes)
      return []
    })

    const unkeyedArtWithStaleCleanup: CanvasPagePreparation = {
      revision: 9,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: '',
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: rawCleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
        ],
        regions: [],
      },
    }

    drawOrder.length = 0
    const blob2 = await loadPreparedPageComposite(unkeyedArtWithStaleCleanup, {
      maxDimension: 256,
      includeText: false,
    })
    expect(blob2).not.toBeNull()
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length])

    // Case 2: [Artwork(null), Cleanup(staleHash)] with 1-id manifest fails closed (does not guess Cleanup from 1 resource)
    const oneIdManifest = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x02,
        ...Array.from({ length: 100 }, () => 0x11),
        0x01,
        ...Buffer.from(encodedCleanupHash, 'hex'),
        0x01,
        0x04,
        0x04,
        cleanupBytes.length,
      ]),
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(oneIdManifest)
    await expect(
      loadPreparedPageComposite(unkeyedArtWithStaleCleanup, {
        maxDimension: 256,
        includeText: false,
      }),
    ).rejects.toThrow(/Incomplete composite/)

    // Case 3: Pass 1 direct match preservation (Cleanup has staleHash, Paint has direct paintHash in manifest)
    const threeIdManifest = Array.from(
      Uint8Array.from([
        ...Buffer.from('KHRMANF\0', 'ascii'),
        0x04,
        0x02,
        ...Array.from({ length: 100 }, () => 0x11),
        0x03,
        ...Buffer.from(artHash, 'hex'),
        0x01,
        0x04,
        0x04,
        artBytes.length,
        ...Buffer.from(encodedCleanupHash, 'hex'),
        0x01,
        0x04,
        0x04,
        cleanupBytes.length,
        ...Buffer.from(paintHash, 'hex'),
        0x01,
        0x04,
        0x04,
        paintBytes.length,
      ]),
    )
    vi.spyOn(commands, 'getCanvasPageManifest').mockResolvedValue(threeIdManifest)
    const directPreservePrep: CanvasPagePreparation = {
      revision: 10,
      page: {
        id: 'p1',
        label: '1.webp',
        size: { width: 4, height: 4 },
        layers: [
          {
            type: 'artwork',
            id: 'art-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: artHash,
          },
          {
            type: 'raster',
            id: 'cleanup-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: rawCleanupHash,
            name: 'Cleanup',
            kind: 'inpainting',
          },
          {
            type: 'raster',
            id: 'paint-1',
            parent: 'p1',
            visibility: { visible: true, opacity: 1 },
            image: paintHash,
            name: 'Paint',
            kind: 'paint',
          },
        ],
        regions: [],
      },
    }
    drawOrder.length = 0
    const blob3 = await loadPreparedPageComposite(directPreservePrep, {
      maxDimension: 256,
      includeText: false,
    })
    expect(blob3).not.toBeNull()
    expect(drawOrder).toEqual([artBytes.length, cleanupBytes.length, paintBytes.length])
  })
})
