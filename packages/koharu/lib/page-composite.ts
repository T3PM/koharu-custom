'use client'

import { call } from '@/lib/backend'
import { effectiveLayerVisibility, isTextLayer } from '@/lib/document'
import { layerFrame } from '@/lib/geometry'
import { detectImageMimeType } from '@/lib/sources'
import {
  commands,
  type CanvasPagePreparation,
  type EntityId,
  type Frame,
  type Page,
} from '@koharu/bridge/protocol'

export type DecodedPageImage =
  | { kind: 'encoded'; bytes: Uint8Array; mimeType: string }
  | { kind: 'rgba'; width: number; height: number; pixels: Uint8Array }

export interface VisualLayerSpec {
  id: string
  type: 'artwork' | 'raster' | 'image'
  imageId: string | null
  opacity: number
  frame: Frame
}

export interface CompositeTextOverlay {
  text: string
  frame: Frame
  opacity: number
  color?: [number, number, number, number]
  fontWeight?: number
  fontStyle?: string
  alignment?: string | null
  writingMode?: string | null
  isTranslated?: boolean
}

export function toUint8Array(
  raw: number[] | ArrayBuffer | Uint8Array | null | undefined,
): Uint8Array | null {
  if (!raw) return null
  if (raw instanceof Uint8Array) return raw.length > 0 ? raw : null
  if (raw instanceof ArrayBuffer) {
    const view = new Uint8Array(raw)
    return view.length > 0 ? view : null
  }
  if (Array.isArray(raw)) return raw.length > 0 ? new Uint8Array(raw) : null
  return null
}

function readPostcardVarint(
  bytes: Uint8Array,
  startOffset: number,
  options?: { canonical?: boolean },
): { value: number; nextOffset: number } | null {
  const requireCanonical = Boolean(options?.canonical)
  let value = 0
  let shift = 0
  let offset = startOffset
  while (offset < bytes.length && shift <= 49) {
    const b = bytes[offset]!
    if (requireCanonical && b === 0 && shift > 0) return null
    offset += 1
    value += (b & 0x7f) * 2 ** shift
    if ((b & 0x80) === 0) {
      return Number.isSafeInteger(value) ? { value, nextOffset: offset } : null
    }
    shift += 7
  }
  return null
}

function hasMagicPrefix(bytes: Uint8Array, ascii: string): boolean {
  if (bytes.length < ascii.length) return false
  for (let i = 0; i < ascii.length; i += 1) {
    if (bytes[i] !== ascii.charCodeAt(i)) return false
  }
  return true
}

function readU32LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  )
}

function readU64LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 8 > bytes.length) return null
  const lo = readU32LE(bytes, offset)
  const hi = readU32LE(bytes, offset + 4)
  if (lo === null || hi === null) return null
  const val = lo + hi * 4294967296
  return Number.isSafeInteger(val) ? val : null
}

function isHexByte(b: number): boolean {
  return (b >= 0x30 && b <= 0x39) || (b >= 0x61 && b <= 0x66) || (b >= 0x41 && b <= 0x46)
}

function bytesToHex64(bytes: Uint8Array, offset: number): string | null {
  if (offset < 0 || offset + 32 > bytes.length) return null
  let hex = ''
  for (let i = 0; i < 32; i += 1) {
    const b = bytes[offset + i]!
    hex += (b < 16 ? '0' : '') + b.toString(16)
  }
  return hex
}

type ManifestResourceEntry = {
  id: string
  kind: number
  width: number
  height: number
  area: number
  byteSize: number
}

export type ResourceDimensionsHint = {
  manifest?: { width: number; height: number } | null
  frame?: { width: number; height: number } | null
  pageSize?: { width: number; height: number } | null
}

function readManifestResourceVectorAt(
  bytes: Uint8Array,
  startOffset: number,
): ManifestResourceEntry[] | null {
  const countVar = readPostcardVarint(bytes, startOffset, { canonical: true })
  if (!countVar || countVar.value < 1 || countVar.value > 256) return null
  let pos = countVar.nextOffset
  if (pos + countVar.value * 34 > bytes.length) return null
  const entries: ManifestResourceEntry[] = []
  for (let i = 0; i < countVar.value; i += 1) {
    if (pos + 34 > bytes.length) return null
    const id = bytesToHex64(bytes, pos)
    if (!id) return null
    pos += 32
    const kind = bytes[pos]!
    pos += 1
    if (kind === 1) {
      const w = readPostcardVarint(bytes, pos, { canonical: true })
      if (!w || w.value < 1 || w.value > 65536) return null
      const h = readPostcardVarint(bytes, w.nextOffset, { canonical: true })
      if (!h || h.value < 1 || h.value > 65536) return null
      const sz = readPostcardVarint(bytes, h.nextOffset, { canonical: true })
      if (!sz || sz.value < 1) return null
      pos = sz.nextOffset
      entries.push({
        id,
        kind: 1,
        width: w.value,
        height: h.value,
        area: w.value * h.value,
        byteSize: sz.value,
      })
    } else if (kind === 0) {
      const sz = readPostcardVarint(bytes, pos, { canonical: true })
      if (!sz || sz.value < 1) return null
      pos = sz.nextOffset
      entries.push({ id, kind: 0, width: 0, height: 0, area: 0, byteSize: sz.value })
    } else {
      return null
    }
  }
  return pos === bytes.length ? entries : null
}

function findManifestResourceSearchBounds(bytes: Uint8Array): {
  exactOffset: number | null
  minOffset: number
} {
  if (!hasMagicPrefix(bytes, 'KHRMANF\0') || bytes.length < 79) {
    return { exactOffset: null, minOffset: 8 }
  }
  const ver = readPostcardVarint(bytes, 8, { canonical: true })
  if (!ver || ver.value !== 4) {
    return { exactOffset: null, minOffset: 8 }
  }
  const rev = readPostcardVarint(bytes, ver.nextOffset, { canonical: true })
  if (!rev) return { exactOffset: null, minOffset: 8 }
  let p = rev.nextOffset + 16
  for (let k = 0; k < 4; k += 1) {
    const v = readPostcardVarint(bytes, p, { canonical: true })
    if (!v) return { exactOffset: null, minOffset: 8 }
    p = v.nextOffset
  }
  p += 48
  const layersVar = readPostcardVarint(bytes, p, { canonical: true })
  if (!layersVar || layersVar.nextOffset > bytes.length) {
    return { exactOffset: null, minOffset: 8 }
  }
  if (layersVar.value === 0) {
    return { exactOffset: layersVar.nextOffset, minOffset: layersVar.nextOffset }
  }
  return {
    exactOffset: null,
    minOffset: Math.min(bytes.length, layersVar.nextOffset + layersVar.value * 40),
  }
}

export function extractManifestResourceMetadata(
  manifestBytes: Uint8Array,
  expectedIds?: Iterable<string>,
): {
  ids: string[]
  orderedRasterIds: string[]
  dimensionsById: Map<string, { width: number; height: number }>
  fingerprint: string
} {
  const dimensionsById = new Map<string, { width: number; height: number }>()
  if (manifestBytes.length < 34) {
    return { ids: [], orderedRasterIds: [], dimensionsById, fingerprint: '' }
  }
  const out: string[] = []
  const orderedRasterIds: string[] = []
  const seen = new Set<string>()
  let fingerprint = ''
  const addId = (id: string) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    out.push(id)
  }

  if (hasMagicPrefix(manifestBytes, 'KHRMANF\0')) {
    const bounds = findManifestResourceSearchBounds(manifestBytes)
    let parsed =
      bounds.exactOffset !== null
        ? readManifestResourceVectorAt(manifestBytes, bounds.exactOffset)
        : null
    if (!parsed && bounds.exactOffset === null) {
      const expectedSet = expectedIds ? new Set(expectedIds) : null
      const candidates: ManifestResourceEntry[][] = []
      const minOff = Math.max(8, bounds.minOffset)
      for (let pos = minOff; pos <= manifestBytes.length - 34; pos += 1) {
        const hit = readManifestResourceVectorAt(manifestBytes, pos)
        if (hit) candidates.push(hit)
      }
      if (candidates.length === 0 && minOff > 8) {
        for (let pos = 8; pos < minOff && pos <= manifestBytes.length - 34; pos += 1) {
          const hit = readManifestResourceVectorAt(manifestBytes, pos)
          if (hit) candidates.push(hit)
        }
      }
      if (candidates.length > 0) {
        if (expectedSet && expectedSet.size > 0 && candidates.length > 1) {
          let best = candidates[0]!
          let bestScore = -1
          for (const cand of candidates) {
            let score = 0
            for (const entry of cand) {
              if (expectedSet.has(entry.id)) score += 1
            }
            if (score > bestScore) {
              bestScore = score
              best = cand
            }
          }
          parsed = best
        } else {
          parsed = candidates[0]!
        }
      }
    }
    if (parsed && parsed.length > 0) {
      fingerprint = parsed
        .map((entry) => `${entry.id}:${entry.kind}:${entry.width}:${entry.height}:${entry.byteSize}`)
        .join('|')
      for (const entry of parsed) {
        if (entry.kind === 1 && entry.width > 0 && entry.height > 0 && !dimensionsById.has(entry.id)) {
          dimensionsById.set(entry.id, { width: entry.width, height: entry.height })
        }
      }
      const rasters = parsed.filter((e) => e.kind === 1)
      for (const entry of rasters) {
        if (!orderedRasterIds.includes(entry.id)) {
          orderedRasterIds.push(entry.id)
        }
      }
      rasters.sort((a, b) => b.area - a.area)
      for (const entry of rasters) {
        addId(entry.id)
      }
      if (rasters.length === 0) {
        for (const entry of parsed) {
          addId(entry.id)
        }
      }
    }
  }

  if (manifestBytes.length >= 64) {
    for (let i = 0; i <= manifestBytes.length - 64; i += 1) {
      if (i > 0 && isHexByte(manifestBytes[i - 1]!)) continue
      if (i + 64 < manifestBytes.length && isHexByte(manifestBytes[i + 64]!)) continue
      let ok = true
      let id = ''
      for (let j = 0; j < 64; j += 1) {
        const b = manifestBytes[i + j]!
        if (!isHexByte(b)) {
          ok = false
          break
        }
        id += String.fromCharCode(b)
      }
      if (ok) {
        addId(id.toLowerCase())
        i += 63
      }
    }
  }
  return {
    ids: out,
    orderedRasterIds: orderedRasterIds.length > 0 ? orderedRasterIds : [...out],
    dimensionsById,
    fingerprint: fingerprint || out.join(','),
  }
}

export function extractManifestResourceIds(manifestBytes: Uint8Array): string[] {
  return extractManifestResourceMetadata(manifestBytes).ids
}

export function decodeCanvasResourcePacket(
  bytes: Uint8Array,
  dimensionsHint?: ResourceDimensionsHint | null,
): DecodedPageImage | null {
  const directMime = detectImageMimeType(bytes)
  if (directMime) {
    return { kind: 'encoded', bytes, mimeType: directMime }
  }
  if (!hasMagicPrefix(bytes, 'KHRRSRC\0')) return null

  const ver = readPostcardVarint(bytes, 8, { canonical: true })
  if (ver && ver.value >= 1 && ver.value <= 8 && ver.nextOffset < bytes.length) {
    const variant = bytes[ver.nextOffset]!
    if (variant === 1 && ver.nextOffset + 33 < bytes.length) {
      const metaStart = ver.nextOffset + 33
      const w = readPostcardVarint(bytes, metaStart, { canonical: true })
      const h =
        w && w.value >= 1 && w.value <= 65536
          ? readPostcardVarint(bytes, w.nextOffset, { canonical: true })
          : null
      const mLen =
        h && h.value >= 1 && h.value <= 65536
          ? readPostcardVarint(bytes, h.nextOffset, { canonical: true })
          : null
      if (
        mLen &&
        mLen.value >= 5 &&
        mLen.value <= 64 &&
        mLen.nextOffset + mLen.value < bytes.length
      ) {
        let mime = ''
        let validAscii = true
        for (let k = 0; k < mLen.value; k += 1) {
          const ch = bytes[mLen.nextOffset + k]!
          if (ch < 0x2d || ch > 0x7a) {
            validAscii = false
            break
          }
          mime += String.fromCharCode(ch)
        }
        if (validAscii && mime.startsWith('image/')) {
          const dataLen = readPostcardVarint(bytes, mLen.nextOffset + mLen.value, {
            canonical: true,
          })
          if (dataLen && dataLen.value > 0 && dataLen.nextOffset + dataLen.value <= bytes.length) {
            const payload = bytes.subarray(dataLen.nextOffset, dataLen.nextOffset + dataLen.value)
            const detected = detectImageMimeType(payload)
            return {
              kind: 'encoded',
              bytes: payload,
              mimeType: detected ?? mime,
            }
          }
        }
      }
    } else if (variant === 0 && ver.nextOffset + 33 < bytes.length) {
      const pixelLen = readPostcardVarint(bytes, ver.nextOffset + 33, { canonical: true })
      if (
        pixelLen &&
        pixelLen.value > 0 &&
        pixelLen.nextOffset + pixelLen.value === bytes.length
      ) {
        const payload = bytes.subarray(pixelLen.nextOffset, pixelLen.nextOffset + pixelLen.value)
        const detected = detectImageMimeType(payload)
        if (detected) {
          return {
            kind: 'encoded',
            bytes: payload,
            mimeType: detected,
          }
        }
        if (pixelLen.value % 4 === 0) {
          const expectedPixels = pixelLen.value / 4
          const candidates = [
            dimensionsHint?.manifest,
            dimensionsHint?.frame,
            dimensionsHint?.pageSize,
          ]
          for (const cand of candidates) {
            if (!cand) continue
            const w = cand.width
            const h = cand.height
            if (
              Number.isInteger(w) &&
              Number.isInteger(h) &&
              w >= 1 &&
              h >= 1 &&
              w * h === expectedPixels
            ) {
              return {
                kind: 'rgba',
                width: w,
                height: h,
                pixels: payload,
              }
            }
          }
        }
      }
    }
  }

  const scanLimit = Math.min(bytes.length - 8, 512)
  for (let i = 8; i < scanLimit; i += 1) {
    const mLen = bytes[i]!
    if (mLen < 8 || mLen > 24 || i + 1 + mLen >= bytes.length) continue
    if (
      bytes[i + 1] === 0x69 &&
      bytes[i + 2] === 0x6d &&
      bytes[i + 3] === 0x61 &&
      bytes[i + 4] === 0x67 &&
      bytes[i + 5] === 0x65 &&
      bytes[i + 6] === 0x2f
    ) {
      let mime = ''
      let validAscii = true
      for (let k = 0; k < mLen; k += 1) {
        const ch = bytes[i + 1 + k]!
        if (ch < 0x2d || ch > 0x7a) {
          validAscii = false
          break
        }
        mime += String.fromCharCode(ch)
      }
      if (validAscii) {
        const lenStart = i + 1 + mLen
        const candidates: { offset: number; len: number }[] = []
        const dataLenVar = readPostcardVarint(bytes, lenStart)
        if (
          dataLenVar &&
          dataLenVar.value > 0 &&
          dataLenVar.nextOffset + dataLenVar.value <= bytes.length
        ) {
          candidates.push({ offset: dataLenVar.nextOffset, len: dataLenVar.value })
        }
        const dataLen32 = readU32LE(bytes, lenStart)
        if (dataLen32 && dataLen32 > 0 && lenStart + 4 + dataLen32 <= bytes.length) {
          candidates.push({ offset: lenStart + 4, len: dataLen32 })
        }
        const dataLen64 = readU64LE(bytes, lenStart)
        if (dataLen64 && dataLen64 > 0 && lenStart + 8 + dataLen64 <= bytes.length) {
          candidates.push({ offset: lenStart + 8, len: dataLen64 })
        }
        for (const cand of candidates) {
          const payload = bytes.subarray(cand.offset, cand.offset + cand.len)
          const detected = detectImageMimeType(payload)
          if (detected || candidates.length === 1) {
            return {
              kind: 'encoded',
              bytes: payload,
              mimeType: detected ?? mime,
            }
          }
        }
      }
    }
  }

  for (let i = 8; i < scanLimit; i += 1) {
    const slice = bytes.subarray(i)
    const detected = detectImageMimeType(slice)
    if (detected) {
      let payload = slice
      if (detected === 'image/webp') {
        const riffSize = readU32LE(bytes, i + 4)
        if (riffSize && riffSize >= 4 && i + 8 + riffSize <= bytes.length) {
          payload = bytes.subarray(i, i + 8 + riffSize)
        }
      }
      return {
        kind: 'encoded',
        bytes: payload,
        mimeType: detected,
      }
    }
  }

  const rgbaScanLimit = Math.min(bytes.length - 12, 256)
  for (let i = 8; i <= rgbaScanLimit; i += 1) {
    const w32 = readU32LE(bytes, i)
    const h32 = readU32LE(bytes, i + 4)
    if (w32 && h32 && w32 >= 1 && w32 <= 32768 && h32 >= 1 && h32 <= 32768) {
      const expectedLen = w32 * h32 * 4
      const len32 = readU32LE(bytes, i + 8)
      if (len32 === expectedLen && i + 12 + expectedLen === bytes.length) {
        return {
          kind: 'rgba',
          width: w32,
          height: h32,
          pixels: bytes.subarray(i + 12, i + 12 + expectedLen),
        }
      }
      if (i + 8 + expectedLen === bytes.length) {
        return {
          kind: 'rgba',
          width: w32,
          height: h32,
          pixels: bytes.subarray(i + 8, i + 8 + expectedLen),
        }
      }
    }

    const wVar = readPostcardVarint(bytes, i)
    if (wVar && wVar.value >= 1 && wVar.value <= 32768) {
      const hVar = readPostcardVarint(bytes, wVar.nextOffset)
      if (hVar && hVar.value >= 1 && hVar.value <= 32768) {
        const lenVar = readPostcardVarint(bytes, hVar.nextOffset)
        const expectedLen = wVar.value * hVar.value * 4
        if (
          lenVar &&
          lenVar.value === expectedLen &&
          lenVar.nextOffset + expectedLen === bytes.length
        ) {
          return {
            kind: 'rgba',
            width: wVar.value,
            height: hVar.value,
            pixels: bytes.subarray(lenVar.nextOffset, lenVar.nextOffset + expectedLen),
          }
        }
      }
    }
  }

  return null
}

export async function rgbaPacketToBlob(
  width: number,
  height: number,
  pixels: Uint8Array,
): Promise<Blob | null> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
  if (!ctx) return null
  let imgData: ImageData | null = null
  if (typeof ImageData === 'function') {
    imgData = new ImageData(new Uint8ClampedArray(pixels), width, height)
  } else if (typeof ctx.createImageData === 'function') {
    imgData = ctx.createImageData(width, height)
    imgData.data.set(pixels)
  }
  if (!imgData || typeof ctx.putImageData !== 'function') return null
  ctx.putImageData(imgData, 0, 0)
  if (typeof canvas.toBlob === 'function') {
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png')
    })
  }
  return null
}

export function hasVisibleCleanupOrPaint(preparedPage: Page | null | undefined): boolean {
  if (!preparedPage?.layers) return false
  for (const layer of preparedPage.layers) {
    if (layer.type !== 'raster') continue
    const visibility = effectiveLayerVisibility(preparedPage.layers, layer)
    if (visibility.visible && visibility.opacity > 0 && Boolean(layer.image?.trim())) {
      return true
    }
  }
  return false
}

export function collectVisualLayerSpecs(preparedPage: Page): VisualLayerSpec[] {
  const fullPageFrame: Frame = {
    x: 0,
    y: 0,
    width: Math.max(1, preparedPage.size.width),
    height: Math.max(1, preparedPage.size.height),
    angle_degrees: 0,
  }
  const specs: VisualLayerSpec[] = []
  for (const layer of preparedPage.layers) {
    if (layer.type !== 'artwork' && layer.type !== 'raster' && layer.type !== 'image') continue
    const visibility = effectiveLayerVisibility(preparedPage.layers, layer)
    if (!visibility.visible || visibility.opacity <= 0) continue
    const imageId = layer.image?.trim() || null
    const frame =
      layer.type === 'raster' ? fullPageFrame : (layerFrame(layer) ?? fullPageFrame)
    specs.push({
      id: layer.id,
      type: layer.type,
      imageId,
      opacity: Math.min(1, Math.max(0, visibility.opacity)),
      frame,
    })
  }
  return specs
}

export function collectCompositeTextOverlays(preparedPage: Page): CompositeTextOverlay[] {
  const overlays: CompositeTextOverlay[] = []
  for (const layer of preparedPage.layers) {
    if (!isTextLayer(layer)) continue
    const visibility = effectiveLayerVisibility(preparedPage.layers, layer)
    if (!visibility.visible || visibility.opacity <= 0) continue
    const translation = layer.content.translation?.text?.trim()
    const source = layer.content.source?.text?.trim()
    const text = translation || source || ''
    if (!text) continue
    const frame = layerFrame(layer)
    if (!frame || frame.width <= 0 || frame.height <= 0) continue
    overlays.push({
      text,
      frame,
      opacity: Math.min(1, Math.max(0, visibility.opacity)),
      color: layer.typography?.color ?? undefined,
      fontWeight: layer.typography?.font_weight ?? undefined,
      fontStyle: layer.typography?.font_style ?? undefined,
      alignment: layer.typography?.alignment,
      writingMode: layer.typography?.writing_mode,
      isTranslated: Boolean(translation),
    })
  }
  return overlays
}

export function buildVisualLayerSignature(
  preparedPage: Page | null | undefined,
  options?: { includeText?: boolean },
): {
  signature: string
  hasUnkeyedVisualLayer: boolean
} {
  if (!preparedPage) return { signature: 'none', hasUnkeyedVisualLayer: false }
  const specs = collectVisualLayerSpecs(preparedPage)
  const textOverlays = options?.includeText ? collectCompositeTextOverlays(preparedPage) : []
  if (specs.length === 0 && textOverlays.length === 0) {
    return { signature: 'empty', hasUnkeyedVisualLayer: false }
  }
  let hasUnkeyedVisualLayer = false
  const parts = specs.map((spec) => {
    if (!spec.imageId) hasUnkeyedVisualLayer = true
    return `${spec.id}:${spec.type}:${spec.imageId ?? ''}:${spec.opacity}:${spec.frame.x},${spec.frame.y},${spec.frame.width},${spec.frame.height},${spec.frame.angle_degrees}`
  })
  if (options?.includeText && textOverlays.length > 0) {
    for (const overlay of textOverlays) {
      parts.push(
        `text:${overlay.text}:${overlay.opacity}:${overlay.frame.x},${overlay.frame.y},${overlay.frame.width},${overlay.frame.height},${overlay.frame.angle_degrees}`,
      )
    }
  }
  return { signature: parts.join('|'), hasUnkeyedVisualLayer }
}

export async function fetchDecodedResource(
  pageId: EntityId,
  revision: number,
  resourceId: string,
  dimensionsHint?: ResourceDimensionsHint | null,
): Promise<DecodedPageImage | null> {
  const resRaw = await call(commands.getCanvasPageResource, pageId, revision, resourceId).catch(
    () => null,
  )
  const resBytes = toUint8Array(resRaw as number[] | ArrayBuffer | null | undefined)
  return resBytes ? decodeCanvasResourcePacket(resBytes, dimensionsHint) : null
}

async function decodeToCanvasSource(
  decoded: DecodedPageImage,
): Promise<{ source: CanvasImageSource; cleanup: () => void } | null> {
  if (decoded.kind === 'rgba') {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
    const temp = document.createElement('canvas')
    temp.width = decoded.width
    temp.height = decoded.height
    const tempCtx = typeof temp.getContext === 'function' ? temp.getContext('2d') : null
    if (!tempCtx) return null
    let imgData: ImageData | null = null
    if (typeof ImageData === 'function') {
      imgData = new ImageData(new Uint8ClampedArray(decoded.pixels), decoded.width, decoded.height)
    } else if (typeof tempCtx.createImageData === 'function') {
      imgData = tempCtx.createImageData(decoded.width, decoded.height)
      imgData.data.set(decoded.pixels)
    }
    if (!imgData || typeof tempCtx.putImageData !== 'function') return null
    tempCtx.putImageData(imgData, 0, 0)
    return { source: temp, cleanup: () => {} }
  }

  const blob = new Blob([new Uint8Array(decoded.bytes)], { type: decoded.mimeType })
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    return { source: bitmap, cleanup: () => bitmap.close() }
  }
  if (
    typeof Image !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const objectUrl = URL.createObjectURL(blob)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(new Error('Failed to decode layer image'))
        el.src = objectUrl
      })
      return {
        source: img,
        cleanup: () => {
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl)
        },
      }
    } catch {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl)
      return null
    }
  }
  return null
}

function drawCompositeTextOverlays(
  ctx: CanvasRenderingContext2D,
  textOverlays: readonly CompositeTextOverlay[],
  scale: number,
): void {
  for (const item of textOverlays) {
    const dx = item.frame.x * scale
    const dy = item.frame.y * scale
    const dw = item.frame.width * scale
    const dh = item.frame.height * scale
    if (dw <= 0 || dh <= 0) continue

    ctx.save()
    ctx.globalAlpha = item.opacity
    if (item.frame.angle_degrees) {
      ctx.translate(dx + dw * 0.5, dy + dh * 0.5)
      ctx.rotate((item.frame.angle_degrees * Math.PI) / 180)
      ctx.translate(-(dx + dw * 0.5), -(dy + dh * 0.5))
    }

    if (item.isTranslated) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)'
      ctx.fillRect(dx, dy, dw, dh)
    }

    const color = item.color
    ctx.fillStyle = color
      ? `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3] / 255})`
      : '#111111'
    const fontSize = Math.max(8, Math.min(24, Math.round(Math.min(dw, dh) * 0.28)))
    ctx.font = `${item.fontStyle === 'italic' ? 'italic ' : ''}${item.fontWeight ?? 500} ${fontSize}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    if (typeof ctx.fillText === 'function') {
      ctx.fillText(item.text, dx + dw * 0.5, dy + dh * 0.5, Math.max(4, dw - 4))
    }
    ctx.restore()
  }
}

export async function compositeDecodedLayersToBlob(
  layers: ReadonlyArray<{ decoded: DecodedPageImage; opacity: number; frame: Frame }>,
  pageSize: { width: number; height: number },
  options?: {
    maxDimension?: number
    textOverlays?: ReadonlyArray<CompositeTextOverlay>
  },
): Promise<Blob | null> {
  if (layers.length === 0) return null
  const textOverlays = options?.textOverlays ?? []
  const maxDimension = options?.maxDimension ?? 2048

  if (layers.length === 1 && textOverlays.length === 0) {
    const only = layers[0]!
    const isFullUnrotated =
      only.opacity >= 0.999 &&
      Math.abs(only.frame.angle_degrees || 0) < 1e-4 &&
      Math.abs(only.frame.x) < 1e-4 &&
      Math.abs(only.frame.y) < 1e-4 &&
      Math.abs(only.frame.width - pageSize.width) <= 1 &&
      Math.abs(only.frame.height - pageSize.height) <= 1
    if (isFullUnrotated) {
      if (only.decoded.kind === 'encoded') {
        return new Blob([new Uint8Array(only.decoded.bytes)], { type: only.decoded.mimeType })
      }
      return await rgbaPacketToBlob(only.decoded.width, only.decoded.height, only.decoded.pixels)
    }
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const baseW = Math.max(1, pageSize.width)
    const baseH = Math.max(1, pageSize.height)
    const scale = Math.min(1, maxDimension / Math.max(baseW, baseH))
    const outW = Math.max(1, Math.round(baseW * scale))
    const outH = Math.max(1, Math.round(baseH * scale))
    const canvas = document.createElement('canvas')
    canvas.width = outW
    canvas.height = outH
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
    if (ctx && typeof ctx.drawImage === 'function') {
      const cleanups: (() => void)[] = []
      try {
        let drewAny = false
        for (const layer of layers) {
          const drawable = await decodeToCanvasSource(layer.decoded)
          if (!drawable) {
            if (layers.length > 1) return null
            continue
          }
          cleanups.push(drawable.cleanup)
          ctx.save()
          ctx.globalAlpha = layer.opacity
          const dx = layer.frame.x * scale
          const dy = layer.frame.y * scale
          const dw = layer.frame.width * scale
          const dh = layer.frame.height * scale
          if (layer.frame.angle_degrees) {
            const cx = dx + dw * 0.5
            const cy = dy + dh * 0.5
            ctx.translate(cx, cy)
            ctx.rotate((layer.frame.angle_degrees * Math.PI) / 180)
            ctx.drawImage(drawable.source, -dw * 0.5, -dh * 0.5, dw, dh)
          } else {
            ctx.drawImage(drawable.source, dx, dy, dw, dh)
          }
          ctx.restore()
          drewAny = true
        }
        if (drewAny && textOverlays.length > 0) {
          drawCompositeTextOverlays(ctx, textOverlays, scale)
        }
        if (drewAny && typeof canvas.toBlob === 'function') {
          const composited = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob((blob) => resolve(blob), 'image/png')
          })
          if (composited) return composited
        }
      } finally {
        for (const cleanup of cleanups) {
          try {
            cleanup()
          } catch {
            // ignore cleanup errors
          }
        }
      }
    }
  }

  if (layers.length > 1) return null

  const fallback = layers[0]!
  if (fallback.decoded.kind === 'encoded') {
    return new Blob([new Uint8Array(fallback.decoded.bytes)], { type: fallback.decoded.mimeType })
  }
  return await rgbaPacketToBlob(
    fallback.decoded.width,
    fallback.decoded.height,
    fallback.decoded.pixels,
  )
}

export async function loadPreparedPageComposite(
  prepared: CanvasPagePreparation,
  options?: {
    maxDimension?: number
    includeText?: boolean
    manifestBytes?: Uint8Array | null
  },
): Promise<Blob | null> {
  if (!prepared.page || prepared.revision == null) return null
  const pageId = prepared.page.id
  let manifestBytes = options?.manifestBytes ?? null
  if (!manifestBytes) {
    const manifestRaw = await call(commands.getCanvasPageManifest, pageId, prepared.revision)
    manifestBytes = toUint8Array(manifestRaw as number[] | ArrayBuffer | null | undefined)
  }
  if (!manifestBytes) return null

  const specs = collectVisualLayerSpecs(prepared.page)
  const rasterBackedSpecs = specs.filter(
    (spec) => Boolean(spec.imageId) || spec.type === 'artwork',
  )
  const keyedSpecs = specs.filter((spec) => Boolean(spec.imageId))
  const expectedIds = keyedSpecs
    .map((spec) => spec.imageId)
    .filter((id): id is string => Boolean(id))
  const manifestMeta = extractManifestResourceMetadata(manifestBytes, expectedIds)
  const decodedBySpecIndex: Array<{ decoded: DecodedPageImage; opacity: number; frame: Frame } | undefined> =
    Array.from({ length: specs.length })
  const resolvedResourceIds = new Set<string>()
  const manifestIdSet = new Set(manifestMeta.ids)
  const orderedRasterIds = manifestMeta.orderedRasterIds
  const canPositionalFallback = orderedRasterIds.length >= rasterBackedSpecs.length
  let hasBaseArtwork = false
  let hadMissingNonArtworkLayer = false

  // Pass 1: resolve specs whose imageId exists directly in manifestIdSet
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!
    if (!spec.imageId || !manifestIdSet.has(spec.imageId)) continue
    const targetId = spec.imageId
    const decoded = await fetchDecodedResource(pageId, prepared.revision, targetId, {
      manifest: manifestMeta.dimensionsById.get(targetId) ?? null,
      frame: spec.frame,
      pageSize: prepared.page.size,
    })
    if (!decoded) {
      if (spec.type !== 'artwork') hadMissingNonArtworkLayer = true
      continue
    }
    resolvedResourceIds.add(targetId)
    if (spec.type === 'artwork') hasBaseArtwork = true
    decodedBySpecIndex[i] = { decoded, opacity: spec.opacity, frame: spec.frame }
  }

  // Pass 2: resolve remaining keyed specs whose imageId is not in manifestIdSet
  let rasterBackedIndex = 0
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!
    const isRasterBacked = Boolean(spec.imageId) || spec.type === 'artwork'
    const myRasterIdx = rasterBackedIndex
    if (isRasterBacked) rasterBackedIndex += 1
    if (!spec.imageId || manifestIdSet.has(spec.imageId)) continue

    let targetId = spec.imageId
    let decoded = await fetchDecodedResource(pageId, prepared.revision, targetId, {
      manifest: manifestMeta.dimensionsById.get(targetId) ?? null,
      frame: spec.frame,
      pageSize: prepared.page.size,
    })
    if (!decoded && canPositionalFallback) {
      const fallbackId = orderedRasterIds[myRasterIdx]
      if (fallbackId && !resolvedResourceIds.has(fallbackId)) {
        const fallbackDecoded = await fetchDecodedResource(pageId, prepared.revision, fallbackId, {
          manifest: manifestMeta.dimensionsById.get(fallbackId) ?? null,
          frame: spec.frame,
          pageSize: prepared.page.size,
        })
        if (fallbackDecoded) {
          decoded = fallbackDecoded
          targetId = fallbackId
        }
      }
    }
    if (!decoded) {
      if (spec.type !== 'artwork') hadMissingNonArtworkLayer = true
      continue
    }
    resolvedResourceIds.add(targetId)
    if (spec.type === 'artwork') hasBaseArtwork = true
    decodedBySpecIndex[i] = { decoded, opacity: spec.opacity, frame: spec.frame }
  }

  const decodedLayers = decodedBySpecIndex.filter(
    (entry): entry is { decoded: DecodedPageImage; opacity: number; frame: Frame } => Boolean(entry),
  )

  if (hadMissingNonArtworkLayer) {
    throw new Error('Incomplete composite: missing visual layer resource')
  }

  const hasVisibleArtworkSpec = specs.some((spec) => spec.type === 'artwork')
  if ((hasVisibleArtworkSpec || decodedLayers.length === 0) && !hasBaseArtwork) {
    const fullPageFrame: Frame = {
      x: 0,
      y: 0,
      width: Math.max(1, prepared.page.size.width),
      height: Math.max(1, prepared.page.size.height),
      angle_degrees: 0,
    }
    for (const resourceId of manifestMeta.ids) {
      if (resolvedResourceIds.has(resourceId)) continue
      const decoded = await fetchDecodedResource(pageId, prepared.revision, resourceId, {
        manifest: manifestMeta.dimensionsById.get(resourceId) ?? null,
        frame: fullPageFrame,
        pageSize: prepared.page.size,
      })
      if (!decoded) continue
      decodedLayers.unshift({ decoded, opacity: 1, frame: fullPageFrame })
      break
    }
  }

  if (decodedLayers.length === 0) return null
  const textOverlays = options?.includeText ? collectCompositeTextOverlays(prepared.page) : []
  return await compositeDecodedLayersToBlob(decodedLayers, prepared.page.size, {
    maxDimension: options?.maxDimension,
    textOverlays,
  })
}
