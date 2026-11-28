import type { EntityId, Frame, Layer, Page, WritingMode } from '@koharu/bridge/protocol'

import { controlFrame } from '@/lib/geometry'

export interface TextBoxDimensions {
  width: number
  height: number
}

export interface TextOverflowResult {
  isOverflowing: boolean
  recommendedSize: number
  reason: string | null
}

/**
 * Computes the target bounding dimensions for a text layer, preferring its
 * linked `automatic_region` (the segmented bubble polygon) and falling back
 * to the current text layer frame.
 */
export function getTargetBubbleBox(
  layer: Extract<Layer, { type: 'text' }>,
  page: Page,
  frames: Readonly<Record<EntityId, Frame>>,
): TextBoxDimensions | null {
  if (layer.automatic_region) {
    const region = page.regions.find((candidate) => candidate.id === layer.automatic_region)
    const points = region?.geometry.points
    if (points && points.length > 0) {
      let minX = Number.POSITIVE_INFINITY
      let minY = Number.POSITIVE_INFINITY
      let maxX = Number.NEGATIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      for (const point of points) {
        if (point.x < minX) minX = point.x
        if (point.y < minY) minY = point.y
        if (point.x > maxX) maxX = point.x
        if (point.y > maxY) maxY = point.y
      }
      const width = maxX - minX
      const height = maxY - minY
      if (width > 4 && height > 4) {
        return { width, height }
      }
    }
  }

  const frame = controlFrame(layer, frames)
  if (!frame || frame.width <= 4 || frame.height <= 4) return null
  return { width: frame.width, height: frame.height }
}

/**
 * Estimates an appropriate font size in pixels for `text` inside a box of size
 * `boxWidth × boxHeight`, accounting for CJK vs Thai/Latin glyph density and
 * explicit line breaks.
 */
export function estimateOptimalFontSize(
  text: string,
  boxWidth: number,
  boxHeight: number,
  writingMode?: WritingMode | null,
): number {
  const clean = text.trim()
  if (!clean) return 20

  const chars = Array.from(clean.replace(/\r?\n/g, ''))
  const charCount = Math.max(1, chars.length)
  const lines = clean.split(/\r?\n/)

  const isCjk = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(clean)
  const charWidthFactor = isCjk ? 1.0 : 0.62
  const lineHeightFactor = isCjk ? 1.15 : 1.35
  const areaPerChar = isCjk ? charWidthFactor * lineHeightFactor : 0.78

  const usableArea = Math.max(100, boxWidth * boxHeight * 0.68)
  const areaBasedSize = Math.sqrt(usableArea / Math.max(1, charCount * areaPerChar))

  const primaryAxis = writingMode === 'Vertical' ? boxHeight : boxWidth
  const secondaryAxis = writingMode === 'Vertical' ? boxWidth : boxHeight
  const maxLineConstraint = primaryAxis / Math.max(2.5, Math.sqrt(charCount) * 0.85)
  const maxTokenLength = isCjk
    ? 1
    : Math.max(1, ...clean.split(/\s+/).map((token) => Array.from(token).length))
  const tokenWidthConstraint =
    writingMode === 'Vertical'
      ? Number.POSITIVE_INFINITY
      : (boxWidth * 0.88) / Math.max(1, maxTokenLength * charWidthFactor)
  const explicitLinesConstraint =
    lines.length > 1
      ? secondaryAxis / Math.max(1, lines.length * lineHeightFactor * 0.95)
      : Number.POSITIVE_INFINITY

  const rawSize = Math.min(
    areaBasedSize,
    maxLineConstraint,
    tokenWidthConstraint,
    explicitLinesConstraint,
  )
  const clamped = Math.min(72, Math.max(10, rawSize))
  return Math.round(clamped * 2) / 2
}

/**
 * Checks whether a text layer is likely overflowing its bubble region or target frame,
 * returning a recommended font size when an overflow condition is detected.
 */
export function detectTextOverflow(
  layer: Layer,
  page: Page,
  frames: Readonly<Record<EntityId, Frame>>,
): TextOverflowResult {
  if (layer.type !== 'text') {
    return { isOverflowing: false, recommendedSize: 20, reason: null }
  }

  const text = (layer.content.translation?.text || layer.content.source?.text || '').trim()
  if (!text) {
    return { isOverflowing: false, recommendedSize: 20, reason: null }
  }

  const targetBox = getTargetBubbleBox(layer, page, frames)
  if (!targetBox) {
    return { isOverflowing: false, recommendedSize: 20, reason: null }
  }

  const recommendedSize = estimateOptimalFontSize(
    text,
    targetBox.width,
    targetBox.height,
    layer.typography?.writing_mode,
  )

  const currentFrame = controlFrame(layer, frames)
  const frameExceedsRegion = Boolean(
    layer.automatic_region &&
      currentFrame &&
      (currentFrame.width > targetBox.width * 1.18 ||
        currentFrame.height > targetBox.height * 1.18),
  )

  const explicitSize = layer.typography?.size
  const isTinyBox = targetBox.width < 60 || targetBox.height < 60
  const fontTooLarge = Boolean(
    explicitSize !== null &&
      explicitSize !== undefined &&
      (explicitSize >= 14 || isTinyBox) &&
      explicitSize > recommendedSize * 1.28,
  )

  const isOverflowing = frameExceedsRegion || fontTooLarge
  const reason = frameExceedsRegion
    ? 'Frame exceeds bubble region'
    : fontTooLarge
      ? 'Font size too large for box'
      : null

  return {
    isOverflowing,
    recommendedSize,
    reason,
  }
}
