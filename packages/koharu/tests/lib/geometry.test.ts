import { describe, expect, it } from 'vitest'

import { layerFrame, resizeFrame, rotateFrame, selectableLayer, selectableTextLayer } from '@/lib/geometry'
import { effectiveLayerVisibility, expandLayerSelection } from '@/lib/document'
import type { Frame, Layer } from '@koharu/bridge/protocol'

const frame: Frame = { x: 10, y: 20, width: 100, height: 50, angle_degrees: 0 }

describe('selection control geometry', () => {
  it('resizes from a handle while keeping the opposite edge fixed', () => {
    expect(resizeFrame(frame, 'e', { x: 140, y: 45 }, 1)).toEqual({
      ...frame,
      width: 130,
    })
    expect(resizeFrame(frame, 'nw', { x: 0, y: 10 }, 1)).toEqual({
      ...frame,
      x: 0,
      y: 10,
      width: 110,
      height: 60,
    })
  })

  it('clamps width and height to 1e-6 when resizing past opposing edge or with zero/negative minimumSize', () => {
    const invertedX = resizeFrame(frame, 'e', { x: -100, y: 45 }, -10)
    expect(invertedX.width).toBeGreaterThanOrEqual(1e-6)

    const invertedY = resizeFrame(frame, 's', { x: 50, y: -100 }, 0)
    expect(invertedY.height).toBeGreaterThanOrEqual(1e-6)
  })

  it('resizes in the frame local axes when it is rotated', () => {
    const result = resizeFrame({ ...frame, angle_degrees: 90 }, 'e', { x: 60, y: 125 }, 1)
    expect(result.x).toBeCloseTo(-5)
    expect(result.y).toBeCloseTo(35)
    expect(result.width).toBeCloseTo(130)
    expect(result.height).toBe(50)
  })

  it('rotates around the frame center', () => {
    expect(rotateFrame(frame, { x: 60, y: -5 }, { x: 110, y: 45 })).toEqual({
      ...frame,
      angle_degrees: 90,
    })
  })
})

describe('layer selection helpers and frame calculation', () => {
  it('identifies selectable layers and distinguishes text layers for bulk selection', () => {
    const textLayer = { id: 'text-1', type: 'text' } as any
    const imageLayer = { id: 'img-1', type: 'image' } as any
    const artworkLayer = { id: 'art-1', type: 'artwork' } as any

    expect(selectableLayer(textLayer)).toBe(true)
    expect(selectableLayer(imageLayer)).toBe(true)
    expect(selectableLayer(artworkLayer)).toBe(false)

    expect(selectableTextLayer(textLayer)).toBe(true)
    expect(selectableTextLayer(imageLayer)).toBe(false)
    expect(selectableTextLayer(artworkLayer)).toBe(false)
  })

  it('computes layer frame when angle_degrees is undefined or finite', () => {
    const points = [
      { x: 10, y: 10 },
      { x: 110, y: 10 },
      { x: 110, y: 60 },
      { x: 10, y: 60 },
    ]
    const layerWithUndefinedAngle = {
      type: 'text',
      id: 'text-undefined-angle',
      parent: null,
      geometry: { points },
      angle_degrees: undefined as unknown as null,
      visibility: { visible: true, opacity: 1 },
    } as unknown as Layer

    const frameResult = layerFrame(layerWithUndefinedAngle)
    expect(frameResult).not.toBeNull()
    expect(frameResult?.width).toBeCloseTo(100)
    expect(frameResult?.height).toBeCloseTo(50)
  })
})

describe('document layer tree traversal safety', () => {
  it('prevents infinite loops on circular parent references in effectiveLayerVisibility', () => {
    const groupA: Layer = {
      type: 'group',
      id: 'g-a',
      parent: 'g-b',
      visibility: { visible: true, opacity: 0.8 },
      name: 'Group A',
      role: null,
    }
    const groupB: Layer = {
      type: 'group',
      id: 'g-b',
      parent: 'g-a',
      visibility: { visible: true, opacity: 0.9 },
      name: 'Group B',
      role: null,
    }
    const childLayer: Layer = {
      type: 'text',
      id: 'child-1',
      parent: 'g-a',
      visibility: { visible: true, opacity: 1.0 },
    } as any

    const layers = [groupA, groupB, childLayer]
    const visibility = effectiveLayerVisibility(layers, childLayer)
    expect(visibility.visible).toBe(true)
    expect(visibility.opacity).toBeCloseTo(0.72)
  })

  it('prevents stack overflow on circular group references in expandLayerSelection', () => {
    const group1: Layer = {
      type: 'group',
      id: 'g-1',
      parent: 'g-2',
      visibility: { visible: true, opacity: 1 },
      name: 'G1',
      role: null,
    }
    const group2: Layer = {
      type: 'group',
      id: 'g-2',
      parent: 'g-1',
      visibility: { visible: true, opacity: 1 },
      name: 'G2',
      role: null,
    }
    const leaf: Layer = {
      type: 'text',
      id: 'text-leaf',
      parent: 'g-1',
      visibility: { visible: true, opacity: 1 },
    } as any

    const layers = [group1, group2, leaf]
    expect(expandLayerSelection(layers, ['g-1'])).toEqual(['text-leaf'])
  })
})
