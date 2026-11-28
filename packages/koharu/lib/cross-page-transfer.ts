import type {
  AdjacentPageFrame,
  AdjacentPageFramesResult,
} from '@/components/editor/AdjacentPagePreviewOverlay'
import { call } from '@/lib/backend'
import { pageKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import {
  commands,
  type EntityId,
  type Frame,
  type Layer,
  type PageSize,
  type TransformFrame,
} from '@koharu/bridge/protocol'

export interface AdjacentDropTarget {
  direction: 'prev' | 'next'
  target: AdjacentPageFrame
}

export interface TransferTextLayerItem {
  layer: Extract<Layer, { type: 'text' }>
  targetFrame: Frame
}

export interface TransferTextLayersInput {
  sourcePageId: EntityId
  targetPageId: EntityId
  items: ReadonlyArray<TransferTextLayerItem>
}

const MIN_TRANSFERRED_SIZE = 24

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function selectionCenter(frames: readonly TransformFrame[]): { x: number; y: number } {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const { frame } of frames) {
    minX = Math.min(minX, frame.x)
    minY = Math.min(minY, frame.y)
    maxX = Math.max(maxX, frame.x + frame.width)
    maxY = Math.max(maxY, frame.y + frame.height)
  }

  return {
    x: (minX + maxX) * 0.5,
    y: (minY + maxY) * 0.5,
  }
}

export function findAdjacentDropTarget(
  frames: readonly TransformFrame[],
  adjacent: AdjacentPageFramesResult | null,
): AdjacentDropTarget | null {
  if (!frames.length || !adjacent) return null
  const center = selectionCenter(frames)

  if (adjacent.prev) {
    const f = adjacent.prev.frame
    const bottom = f.y + f.height
    const insideY = bottom < 0 ? center.y <= bottom : center.y < bottom
    if (center.x >= f.x && center.x <= f.x + f.width && center.y >= f.y && insideY) {
      return { direction: 'prev', target: adjacent.prev }
    }
  }

  if (adjacent.next) {
    const f = adjacent.next.frame
    if (
      center.x >= f.x &&
      center.x <= f.x + f.width &&
      center.y > f.y &&
      center.y <= f.y + f.height
    ) {
      return { direction: 'next', target: adjacent.next }
    }
  }

  return null
}

export function mapFrameToAdjacentPage(
  frame: Frame,
  adjacentTarget: AdjacentPageFrame,
  targetPageSize: PageSize,
): Frame {
  const scale =
    adjacentTarget.scale > 0 && Number.isFinite(adjacentTarget.scale) ? adjacentTarget.scale : 1
  const pageWidth = Math.max(1, targetPageSize.width)
  const pageHeight = Math.max(1, targetPageSize.height)
  const minWidth = Math.min(MIN_TRANSFERRED_SIZE, pageWidth)
  const minHeight = Math.min(MIN_TRANSFERRED_SIZE, pageHeight)

  const width = clamp(frame.width / scale, minWidth, pageWidth)
  const height = clamp(frame.height / scale, minHeight, pageHeight)
  const x = clamp((frame.x - adjacentTarget.frame.x) / scale, 0, Math.max(0, pageWidth - width))
  const y = clamp((frame.y - adjacentTarget.frame.y) / scale, 0, Math.max(0, pageHeight - height))

  return {
    x,
    y,
    width,
    height,
    angle_degrees: frame.angle_degrees,
  }
}

/**
 * Transfers text layers to an adjacent page by creating and fully populating all
 * target layers first, deleting source layers only after every target succeeds.
 */
export async function transferTextLayersToPage(
  input: TransferTextLayersInput,
): Promise<{ createdLayerIds: EntityId[] }> {
  const { sourcePageId, targetPageId, items } = input
  if (items.length === 0 || sourcePageId === targetPageId) {
    return { createdLayerIds: [] }
  }

  await call(commands.selectPage, targetPageId)

  const createdLayerIds: EntityId[] = []
  try {
    for (const { layer, targetFrame } of items) {
      const created = await call(commands.addTextBox, targetFrame)
      const newLayerId = created.layer
      createdLayerIds.push(newLayerId)

      const sourceText = layer.content.source?.text
      if (typeof sourceText === 'string' && sourceText.length > 0) {
        await call(commands.setSourceText, newLayerId, sourceText)
      }

      const translationText = layer.content.translation?.text
      if (typeof translationText === 'string' && translationText.length > 0) {
        await call(commands.setTranslation, newLayerId, translationText)
      }

      if (layer.typography) {
        await call(commands.setTypography, [
          { layer: newLayerId, typography: { ...layer.typography } },
        ])
      }

      if (layer.speaker !== null && layer.speaker !== undefined) {
        const project = await call(commands.getProject)
        await call(
          commands.setBubbleSpeaker,
          project?.revision ?? created.revision,
          newLayerId,
          layer.speaker,
        )
      }

      if (layer.balloon_shape !== null && layer.balloon_shape !== undefined) {
        const project = await call(commands.getProject)
        await call(
          commands.setBalloonShape,
          project?.revision ?? created.revision,
          newLayerId,
          layer.balloon_shape,
        )
      }

      await call(
        commands.setVisibility,
        [newLayerId],
        layer.visibility.visible,
        layer.visibility.opacity,
      )
    }
  } catch (error) {
    if (createdLayerIds.length > 0) {
      await call(commands.deleteLayers, createdLayerIds).catch(() => undefined)
    }
    await call(commands.selectPage, sourcePageId).catch(() => undefined)
    throw error
  }

  await call(commands.selectPage, sourcePageId)
  await call(
    commands.deleteLayers,
    items.map(({ layer }) => layer.id),
  )

  const finalSelection = await call(commands.selectPage, targetPageId)
  if (finalSelection?.project) {
    queryClient.setQueryData(projectKey, finalSelection.project)
  }
  if (finalSelection?.page) {
    queryClient.setQueryData(pageKey, finalSelection.page)
  }

  useKoharuStore.getState().selectPages([targetPageId])
  useKoharuStore.getState().selectLayers(createdLayerIds)

  return { createdLayerIds }
}
