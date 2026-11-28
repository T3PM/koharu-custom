import { describe, expect, it } from 'vitest'

import { computeAdjacentPageFrames } from '@/components/editor/AdjacentPagePreviewOverlay'
import { DEFAULT_ADJACENT_PREVIEW_SETTINGS } from '@/lib/store'
import {
  detectTextOverflow,
  estimateOptimalFontSize,
  getTargetBubbleBox,
} from '@/lib/text-metrics'
import type { Frame, Layer, Page, PageSummary } from '@koharu/bridge/protocol'

type TextLayer = Extract<Layer, { type: 'text' }>

function makeTextLayer(overrides: Partial<TextLayer> = {}): TextLayer {
  return {
    id: 'layer-1',
    type: 'text',
    frame: { x: 100, y: 100, width: 120, height: 100, angle_degrees: 0 },
    content: {
      source: { text: 'こんにちは' },
      translation: { text: 'Hello' },
    },
    typography: {
      size: 20,
      writing_mode: 'Horizontal',
    },
    visible: true,
    opacity: 1,
    locked: false,
    parent: null,
    speaker: null,
    automatic_region: null,
    ...overrides,
  } as TextLayer
}

function makePage(layers: Layer[] = [], regions: Page['regions'] = []): Page {
  return {
    id: 'page-2',
    label: 'Page 2',
    size: { width: 1000, height: 1500 },
    layers,
    regions,
  } as Page
}

function makeSummary(id: string, label: string, width = 1000, height = 1500): PageSummary {
  return {
    id,
    label,
    size: { width, height },
  } as PageSummary
}

describe('text metrics and overflow detection', () => {
  it('estimates smaller font size for long text in narrow bubbles than short text', () => {
    const shortSize = estimateOptimalFontSize('Hi!', 220, 180, 'Horizontal')
    const longSize = estimateOptimalFontSize(
      'This is a significantly longer translated monologue that needs to fit cleanly inside the bubble without spilling past the edges.',
      120,
      140,
      'Horizontal',
    )
    expect(shortSize).toBeGreaterThan(longSize)
    expect(longSize).toBeGreaterThanOrEqual(10)
    expect(shortSize).toBeLessThanOrEqual(72)
  })

  it('supports vertical writing mode and empty text fallback', () => {
    expect(estimateOptimalFontSize('   ', 100, 100)).toBe(20)
    const vertical = estimateOptimalFontSize('縦書きテストテキストです', 90, 260, 'Vertical')
    expect(vertical).toBeGreaterThanOrEqual(10)
    expect(vertical).toBeLessThanOrEqual(72)
  })

  it('prefers automatic_region bounding box over current layer frame', () => {
    const layer = makeTextLayer({ automatic_region: 'region-1' })
    const page = makePage(
      [layer],
      [
        {
          id: 'region-1',
          geometry: {
            points: [
              { x: 10, y: 20 },
              { x: 90, y: 20 },
              { x: 90, y: 120 },
              { x: 10, y: 120 },
            ],
          },
        } as Page['regions'][number],
      ],
    )
    const frames: Record<string, Frame> = {
      'layer-1': { x: 0, y: 0, width: 300, height: 300, angle_degrees: 0 },
    }
    expect(getTargetBubbleBox(layer, page, frames)).toEqual({ width: 80, height: 100 })
  })

  it('detects oversized font overflow and resolves after applying recommendedSize', () => {
    const longTranslation =
      'Wait right there! I have something really urgent to tell everyone before the bell rings!'
    const layer = makeTextLayer({
      content: {
        source: { text: '待って！' },
        translation: { text: longTranslation },
      },
      typography: { size: 42, writing_mode: 'Horizontal' },
    })
    const page = makePage([layer])
    const frames: Record<string, Frame> = {
      'layer-1': { x: 100, y: 100, width: 120, height: 100, angle_degrees: 0 },
    }

    const overflow = detectTextOverflow(layer, page, frames)
    expect(overflow.isOverflowing).toBe(true)
    expect(overflow.recommendedSize).toBeLessThan(42)

    const fittedLayer: TextLayer = {
      ...layer,
      typography: {
        ...layer.typography,
        size: overflow.recommendedSize,
      },
    }
    const fitted = detectTextOverflow(fittedLayer, page, frames)
    expect(fitted.isOverflowing).toBe(false)
  })
})

describe('computeAdjacentPageFrames', () => {
  const activePage = makePage()
  const pages: PageSummary[] = [
    makeSummary('page-1', 'Page 1', 500, 1000),
    makeSummary('page-2', 'Page 2', 1000, 1500),
    makeSummary('page-3', 'Page 3', 1000, 1200),
  ]

  it('returns null frames and zero allowances when disabled', () => {
    const result = computeAdjacentPageFrames(activePage, pages, {
      ...DEFAULT_ADJACENT_PREVIEW_SETTINGS,
      enabled: false,
    })
    expect(result).toEqual({
      prev: null,
      next: null,
      extraTopAllowance: 0,
      extraBottomAllowance: 0,
    })
  })

  it('positions seamless adjacent pages flush at 0px gap scaled to active page width', () => {
    const result = computeAdjacentPageFrames(activePage, pages, {
      ...DEFAULT_ADJACENT_PREVIEW_SETTINGS,
      enabled: true,
      gapMode: 'seamless',
    })
    expect(result.prev).not.toBeNull()
    expect(result.next).not.toBeNull()
    // page-1 is 500x1000, scaled 2x to match active width 1000 -> height 2000, y = -2000
    expect(result.prev?.scale).toBe(2)
    expect(result.prev?.frame).toEqual({
      x: 0,
      y: -2000,
      width: 1000,
      height: 2000,
      angle_degrees: 0,
    })
    expect(result.next?.frame).toEqual({
      x: 0,
      y: 1500,
      width: 1000,
      height: 1200,
      angle_degrees: 0,
    })
    expect(result.extraTopAllowance).toBe(2000)
    expect(result.extraBottomAllowance).toBe(1200)
  })

  it('adds 28px gap when gapMode is spaced', () => {
    const result = computeAdjacentPageFrames(activePage, pages, {
      ...DEFAULT_ADJACENT_PREVIEW_SETTINGS,
      enabled: true,
      gapMode: 'spaced',
    })
    expect(result.prev?.frame.y).toBe(-2028)
    expect(result.next?.frame.y).toBe(1528)
    expect(result.extraTopAllowance).toBe(2028)
    expect(result.extraBottomAllowance).toBe(1228)
  })
})
