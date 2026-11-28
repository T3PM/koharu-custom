import { commands, type EntityId, type Frame, type PageSize } from '@koharu/bridge/protocol'

import { call } from '@/lib/backend'
import { detectImageMimeType, parseImageDimensions } from '@/lib/sources'
import { localProjectBackend } from '@/lib/sources/local-project'
import type { SupportedImageMimeType } from '@/lib/sources/types'

export interface VisionBubbleBox {
  index: number
  id: EntityId
  frame: Frame
}

export interface VisionImagePayload {
  mimeType: SupportedImageMimeType
  base64: string
  width: number
  height: number
  annotated: boolean
}

export interface PageImageBytesResult {
  bytes: Uint8Array
  mimeType: SupportedImageMimeType
}

const DEFAULT_MAX_EDGE = 1280
const EXPORT_QUALITY = 0.85
const EXPORT_MIME_ORDER: readonly SupportedImageMimeType[] = [
  'image/webp',
  'image/png',
  'image/jpeg',
]

interface Canvas2DContextLike {
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void
  strokeRect(x: number, y: number, w: number, h: number): void
  fillRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  measureText?(text: string): { width: number }
  save?(): void
  restore?(): void
  strokeStyle: string | CanvasGradient | CanvasPattern
  fillStyle: string | CanvasGradient | CanvasPattern
  lineWidth: number
  font: string
  textBaseline: CanvasTextBaseline
}

type AnnotationCanvas =
  | { kind: 'offscreen'; canvas: OffscreenCanvas; ctx: Canvas2DContextLike }
  | { kind: 'html'; canvas: HTMLCanvasElement; ctx: Canvas2DContextLike }

interface DecodedImage {
  source: CanvasImageSource
  width: number
  height: number
  close: () => void
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''
  if (typeof btoa === 'function') {
    const chunkSize = 0x8000
    const chunks: string[] = []
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
    }
    return btoa(chunks.join(''))
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  return ''
}

export async function fetchPageImageBytes(
  pageId: EntityId,
): Promise<PageImageBytesResult | null> {
  if (localProjectBackend.isActive()) {
    const local = localProjectBackend.getPageImageBytes(pageId)
    if (!local || local.bytes.length === 0) return null
    const mimeType = detectImageMimeType(local.bytes)
    if (!mimeType) return null
    return { bytes: local.bytes, mimeType }
  }

  try {
    const raw = await call(commands.getThumbnail, pageId)
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    if (bytes.length === 0) return null
    const mimeType = detectImageMimeType(bytes)
    if (!mimeType) return null
    return { bytes, mimeType }
  } catch {
    return null
  }
}

function createAnnotationCanvas(width: number, height: number): AnnotationCanvas | null {
  if (typeof OffscreenCanvas === 'function') {
    try {
      const canvas = new OffscreenCanvas(width, height)
      const ctx = canvas.getContext('2d') as unknown as Canvas2DContextLike | null
      if (ctx) return { kind: 'offscreen', canvas, ctx }
    } catch {
      // Fall through to HTMLCanvasElement
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d') as unknown as Canvas2DContextLike | null
      if (ctx) return { kind: 'html', canvas, ctx }
    } catch {
      return null
    }
  }

  return null
}

async function decodeImageSource(
  bytes: Uint8Array,
  mimeType: SupportedImageMimeType,
): Promise<DecodedImage | null> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const blob = new Blob([copy.buffer], { type: mimeType })

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => {
        if (typeof bitmap.close === 'function') bitmap.close()
      },
    }
  }

  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null
  }

  const objectUrl = URL.createObjectURL(blob)
  return await new Promise<DecodedImage | null>((resolve) => {
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        close: () => undefined,
      })
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(null)
    }
    img.src = objectUrl
  })
}

function drawBubbleAnnotations(
  ctx: Canvas2DContextLike,
  bubbles: readonly VisionBubbleBox[],
  targetWidth: number,
  targetHeight: number,
  pageSize: PageSize,
  fallbackScale: number,
): void {
  const coordScaleX = pageSize.width > 0 ? targetWidth / pageSize.width : fallbackScale
  const coordScaleY = pageSize.height > 0 ? targetHeight / pageSize.height : fallbackScale
  const fontSize = Math.max(12, Math.min(20, Math.round(targetWidth * 0.018)))
  const strokeWidth = Math.max(2, Math.round(Math.min(targetWidth, targetHeight) * 0.0025))

  for (const bubble of bubbles) {
    const bx = Math.max(0, bubble.frame.x * coordScaleX)
    const by = Math.max(0, bubble.frame.y * coordScaleY)
    const bw = Math.max(4, bubble.frame.width * coordScaleX)
    const bh = Math.max(4, bubble.frame.height * coordScaleY)
    const label = `[${bubble.index}]`

    ctx.save?.()
    ctx.lineWidth = strokeWidth
    ctx.strokeStyle = '#ef4444'
    ctx.strokeRect(bx, by, bw, bh)

    ctx.font = `bold ${fontSize}px sans-serif`
    const measuredWidth = ctx.measureText?.(label)?.width ?? label.length * fontSize * 0.65
    const pillW = Math.ceil(measuredWidth) + 8
    const pillH = fontSize + 6
    const pillX = Math.max(0, Math.min(Math.max(0, targetWidth - pillW), bx))
    const pillY = by >= pillH ? by - pillH : Math.min(Math.max(0, targetHeight - pillH), by)

    ctx.fillStyle = 'rgba(220, 38, 38, 0.92)'
    ctx.fillRect(pillX, pillY, pillW, pillH)
    ctx.fillStyle = '#ffffff'
    ctx.textBaseline = 'top'
    ctx.fillText(label, pillX + 4, pillY + 3)
    ctx.restore?.()
  }
}

function isSupportedMimeType(value: string): value is SupportedImageMimeType {
  return value === 'image/webp' || value === 'image/png' || value === 'image/jpeg'
}

async function encodeCanvasPayload(
  target: AnnotationCanvas,
  width: number,
  height: number,
): Promise<VisionImagePayload | null> {
  if (target.kind === 'offscreen' && typeof target.canvas.convertToBlob === 'function') {
    for (const mimeType of EXPORT_MIME_ORDER) {
      try {
        const blob = await target.canvas.convertToBlob({
          type: mimeType,
          quality: mimeType === 'image/png' ? undefined : EXPORT_QUALITY,
        })
        if (!blob || blob.size === 0) continue
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (bytes.length === 0) continue
        const resolvedMime =
          (isSupportedMimeType(blob.type) ? blob.type : null) ??
          detectImageMimeType(bytes) ??
          mimeType
        return {
          mimeType: resolvedMime,
          base64: uint8ArrayToBase64(bytes),
          width,
          height,
          annotated: true,
        }
      } catch {
        continue
      }
    }
    return null
  }

  if (target.kind === 'html') {
    for (const mimeType of EXPORT_MIME_ORDER) {
      const quality = mimeType === 'image/png' ? undefined : EXPORT_QUALITY
      if (typeof target.canvas.toBlob === 'function') {
        const blob = await new Promise<Blob | null>((resolve) => {
          try {
            target.canvas.toBlob((result) => resolve(result), mimeType, quality)
          } catch {
            resolve(null)
          }
        })
        if (blob && blob.size > 0) {
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (bytes.length > 0) {
            const resolvedMime =
              (isSupportedMimeType(blob.type) ? blob.type : null) ??
              detectImageMimeType(bytes) ??
              mimeType
            return {
              mimeType: resolvedMime,
              base64: uint8ArrayToBase64(bytes),
              width,
              height,
              annotated: true,
            }
          }
        }
      }

      if (typeof target.canvas.toDataURL === 'function') {
        try {
          const dataUrl = target.canvas.toDataURL(mimeType, quality)
          const match = /^data:(image\/(?:webp|png|jpeg));base64,(.+)$/.exec(dataUrl)
          if (match && isSupportedMimeType(match[1]!) && match[2]) {
            return {
              mimeType: match[1]!,
              base64: match[2],
              width,
              height,
              annotated: true,
            }
          }
        } catch {
          continue
        }
      }
    }
  }

  return null
}

export async function prepareVisionAnnotatedPageImage(input: {
  pageId: EntityId
  pageSize: PageSize
  bubbles: readonly VisionBubbleBox[]
  maxEdge?: number
}): Promise<VisionImagePayload | null> {
  const fetched = await fetchPageImageBytes(input.pageId)
  if (!fetched || fetched.bytes.length === 0) return null

  const parsedDims = parseImageDimensions(fetched.bytes)
  const fallbackWidth =
    parsedDims?.width ?? (input.pageSize.width > 0 ? Math.round(input.pageSize.width) : 0)
  const fallbackHeight =
    parsedDims?.height ?? (input.pageSize.height > 0 ? Math.round(input.pageSize.height) : 0)

  const buildUnannotatedFallback = (): VisionImagePayload => ({
    mimeType: fetched.mimeType,
    base64: uint8ArrayToBase64(fetched.bytes),
    width: fallbackWidth,
    height: fallbackHeight,
    annotated: false,
  })

  // When createImageBitmap is absent, probe canvas 2D support before Image() decoding so jsdom avoids hanging on unmocked Image loads.
  if (typeof createImageBitmap !== 'function' && !createAnnotationCanvas(1, 1)) {
    return parsedDims ? buildUnannotatedFallback() : null
  }

  let decoded: DecodedImage | null = null
  try {
    decoded = await decodeImageSource(fetched.bytes, fetched.mimeType)
  } catch {
    decoded = null
  }

  if (!decoded) {
    return parsedDims ? buildUnannotatedFallback() : null
  }

  try {
    const srcWidth = decoded.width > 0 ? decoded.width : fallbackWidth
    const srcHeight = decoded.height > 0 ? decoded.height : fallbackHeight
    if (srcWidth <= 0 || srcHeight <= 0) {
      return parsedDims ? buildUnannotatedFallback() : null
    }

    const maxEdge = input.maxEdge && input.maxEdge > 0 ? input.maxEdge : DEFAULT_MAX_EDGE
    const longestEdge = Math.max(srcWidth, srcHeight)
    const scale = longestEdge > maxEdge ? maxEdge / longestEdge : 1
    const targetWidth = Math.max(1, Math.round(srcWidth * scale))
    const targetHeight = Math.max(1, Math.round(srcHeight * scale))

    const canvasTarget = createAnnotationCanvas(targetWidth, targetHeight)
    if (!canvasTarget) {
      return buildUnannotatedFallback()
    }

    canvasTarget.ctx.drawImage(decoded.source, 0, 0, targetWidth, targetHeight)
    drawBubbleAnnotations(
      canvasTarget.ctx,
      input.bubbles,
      targetWidth,
      targetHeight,
      input.pageSize,
      scale,
    )

    const encoded = await encodeCanvasPayload(canvasTarget, targetWidth, targetHeight)
    return encoded ?? buildUnannotatedFallback()
  } finally {
    decoded.close()
  }
}
