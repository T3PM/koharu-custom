import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { computeAdjacentPageFrames } from '@/components/editor/AdjacentPagePreviewOverlay'
import {
  findAdjacentDropTarget,
  mapFrameToAdjacentPage,
  transferTextLayersToPage,
} from '@/lib/cross-page-transfer'
import { pageKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type Frame, type Layer, type Page, type PageSummary } from '@koharu/bridge/protocol'

function makeTextLayer(overrides: Partial<Extract<Layer, { type: 'text' }>> = {}): Extract<Layer, { type: 'text' }> {
  return {
    type: 'text',
    id: 'text-1',
    parent: 'page-2',
    geometry: {
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 200 },
        { x: 100, y: 200 },
      ],
    },
    angle_degrees: 0,
    visibility: { visible: true, opacity: 0.85 },
    content: {
      id: 'content-1',
      source: { text: 'Original Japanese', language: 'ja' },
      translation: { text: 'Translated English', language: 'en' },
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: 'WildWords',
      font_weight: 700,
      font_style: 'normal',
      size: 24,
      auto_fit: false,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 2,
      alignment: 'Center',
      writing_mode: 'Horizontal',
    },
    layout: 'paragraph',
    automatic_region: null,
    speaker: 'char-aoi',
    balloon_shape: 'shout',
    ...overrides,
  }
}

const prevSummary: PageSummary = {
  id: 'page-1',
  label: 'Page 1',
  size: { width: 800, height: 1200 },
  source_asset: null,
  layer_count: 1,
  chapter: null,
}

const activeSummary: PageSummary = {
  id: 'page-2',
  label: 'Page 2',
  size: { width: 1280, height: 1800 },
  source_asset: null,
  layer_count: 1,
  chapter: null,
}

const nextSummary: PageSummary = {
  id: 'page-3',
  label: 'Page 3',
  size: { width: 800, height: 1200 },
  source_asset: null,
  layer_count: 0,
  chapter: null,
}

const activePage: Page = {
  id: 'page-2',
  label: 'Page 2',
  size: { width: 1280, height: 1800 },
  layers: [makeTextLayer()],
  regions: [],
}

describe('cross-page-transfer', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    queryClient.clear()
    useKoharuStore.setState({ selectedPages: ['page-2'], selectedLayers: ['text-1'] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('findAdjacentDropTarget', () => {
    const adjacent = computeAdjacentPageFrames(
      activePage,
      [prevSummary, activeSummary, nextSummary],
      { enabled: true, gapMode: 'spaced', showTextOverlay: true, opacity: 0.78 },
    )

    it('returns next when dragged text center enters adjacent.next.frame below active page', () => {
      const result = findAdjacentDropTarget(
        [
          {
            element: 'text-1',
            frame: { x: 200, y: 1860, width: 200, height: 120, angle_degrees: 0 },
          },
        ],
        adjacent,
      )
      expect(result?.direction).toBe('next')
      expect(result?.target.summary.id).toBe('page-3')
    })

    it('returns prev when dragged text center enters adjacent.prev.frame above active page', () => {
      const result = findAdjacentDropTarget(
        [
          {
            element: 'text-1',
            frame: { x: 200, y: -300, width: 200, height: 120, angle_degrees: 0 },
          },
        ],
        adjacent,
      )
      expect(result?.direction).toBe('prev')
      expect(result?.target.summary.id).toBe('page-1')
    })

    it('returns null when selection center stays inside the active page or outside horizontal bounds', () => {
      expect(
        findAdjacentDropTarget(
          [
            {
              element: 'text-1',
              frame: { x: 200, y: 500, width: 200, height: 120, angle_degrees: 0 },
            },
          ],
          adjacent,
        ),
      ).toBeNull()

      expect(
        findAdjacentDropTarget(
          [
            {
              element: 'text-1',
              frame: { x: 1500, y: 1900, width: 200, height: 120, angle_degrees: 0 },
            },
          ],
          adjacent,
        ),
      ).toBeNull()

      expect(findAdjacentDropTarget([], adjacent)).toBeNull()
      expect(
        findAdjacentDropTarget(
          [{ element: 'text-1', frame: { x: 200, y: 1900, width: 200, height: 120, angle_degrees: 0 } }],
          null,
        ),
      ).toBeNull()
    })
  })

  describe('mapFrameToAdjacentPage', () => {
    const adjacent = computeAdjacentPageFrames(
      activePage,
      [prevSummary, activeSummary, nextSummary],
      { enabled: true, gapMode: 'spaced', showTextOverlay: true, opacity: 0.78 },
    )

    it('scales coordinates by adjacentTarget.scale (1.6) and maps relative y cleanly', () => {
      const target = adjacent.next!
      expect(target.scale).toBeCloseTo(1.6, 4)

      const frame: Frame = {
        x: 160,
        y: target.frame.y + 320,
        width: 320,
        height: 160,
        angle_degrees: 12,
      }

      const mapped = mapFrameToAdjacentPage(frame, target, target.summary.size)
      expect(mapped.x).toBeCloseTo(100, 4)
      expect(mapped.y).toBeCloseTo(200, 4)
      expect(mapped.width).toBeCloseTo(200, 4)
      expect(mapped.height).toBeCloseTo(100, 4)
      expect(mapped.angle_degrees).toBe(12)
    })

    it('clamps coordinates within target page bounds and enforces >= 24x24 minimum size', () => {
      const target = adjacent.next!
      const tinyOffBounds: Frame = {
        x: -100,
        y: target.frame.y + target.frame.height + 50,
        width: 10,
        height: 8,
        angle_degrees: 0,
      }

      const mapped = mapFrameToAdjacentPage(tinyOffBounds, target, target.summary.size)
      expect(mapped.width).toBeGreaterThanOrEqual(24)
      expect(mapped.height).toBeGreaterThanOrEqual(24)
      expect(mapped.x).toBe(0)
      expect(mapped.y).toBe(target.summary.size.height - mapped.height)
    })
  })

  describe('transferTextLayersToPage', () => {
    it('creates and populates target layer with fresh revisions before deleting source layer', async () => {
      const layer = makeTextLayer()
      const callOrder: string[] = []
      let revision = 10

      vi.spyOn(commands, 'selectPage').mockImplementation(async (pageId) => {
        callOrder.push(`selectPage:${pageId}`)
        revision += 1
        return {
          project: {
            name: 'Series',
            revision,
            active_page: pageId,
            can_undo: true,
            can_redo: false,
          },
          page: {
            id: pageId,
            label: pageId,
            size: { width: 800, height: 1200 },
            layers: [],
            regions: [],
          },
        }
      })
      const addTextBoxSpy = vi.spyOn(commands, 'addTextBox').mockImplementation(async () => {
        callOrder.push('addTextBox')
        revision += 1
        return { revision, layer: 'new-text-1' }
      })
      const setSourceTextSpy = vi.spyOn(commands, 'setSourceText').mockImplementation(async () => {
        callOrder.push('setSourceText')
        return null
      })
      const setTranslationSpy = vi.spyOn(commands, 'setTranslation').mockImplementation(async () => {
        callOrder.push('setTranslation')
        return null
      })
      const setTypographySpy = vi.spyOn(commands, 'setTypography').mockImplementation(async () => {
        callOrder.push('setTypography')
        return null
      })
      const getProjectSpy = vi.spyOn(commands, 'getProject').mockImplementation(async () => {
        revision += 1
        callOrder.push(`getProject:${revision}`)
        return {
          name: 'Series',
          revision,
          active_page: 'page-3',
          can_undo: true,
          can_redo: false,
        }
      })
      const setSpeakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockImplementation(async () => {
        callOrder.push('setBubbleSpeaker')
        return null
      })
      const setShapeSpy = vi.spyOn(commands, 'setBalloonShape').mockImplementation(async () => {
        callOrder.push('setBalloonShape')
        return null
      })
      const setVisibilitySpy = vi.spyOn(commands, 'setVisibility').mockImplementation(async () => {
        callOrder.push('setVisibility')
        return null
      })
      const deleteLayersSpy = vi.spyOn(commands, 'deleteLayers').mockImplementation(async () => {
        callOrder.push('deleteLayers')
        return null
      })

      const targetFrame: Frame = { x: 50, y: 80, width: 150, height: 75, angle_degrees: 0 }
      const result = await transferTextLayersToPage({
        sourcePageId: 'page-2',
        targetPageId: 'page-3',
        items: [{ layer, targetFrame }],
      })

      expect(result).toEqual({ createdLayerIds: ['new-text-1'] })
      expect(addTextBoxSpy).toHaveBeenCalledWith(targetFrame)
      expect(setSourceTextSpy).toHaveBeenCalledWith('new-text-1', 'Original Japanese')
      expect(setTranslationSpy).toHaveBeenCalledWith('new-text-1', 'Translated English')
      expect(setTypographySpy).toHaveBeenCalledWith([
        { layer: 'new-text-1', typography: layer.typography },
      ])
      expect(getProjectSpy).toHaveBeenCalledTimes(2)
      expect(setSpeakerSpy).toHaveBeenCalledWith(13, 'new-text-1', 'char-aoi')
      expect(setShapeSpy).toHaveBeenCalledWith(14, 'new-text-1', 'shout')
      expect(setVisibilitySpy).toHaveBeenCalledWith(['new-text-1'], true, 0.85)
      expect(deleteLayersSpy).toHaveBeenCalledWith(['text-1'])

      // Source deletion must happen only AFTER target creation + property writes
      const deleteIndex = callOrder.indexOf('deleteLayers')
      expect(callOrder.indexOf('addTextBox')).toBeLessThan(deleteIndex)
      expect(callOrder.indexOf('setVisibility')).toBeLessThan(deleteIndex)
      expect(callOrder[deleteIndex - 1]).toBe('selectPage:page-2')
      expect(callOrder[callOrder.length - 1]).toBe('selectPage:page-3')

      expect(useKoharuStore.getState().selectedPages).toEqual(['page-3'])
      expect(useKoharuStore.getState().selectedLayers).toEqual(['new-text-1'])
      expect(queryClient.getQueryData<{ active_page: string }>(projectKey)?.active_page).toBe('page-3')
      expect(queryClient.getQueryData<Page>(pageKey)?.id).toBe('page-3')
    })

    it('never calls deleteLayers on sourcePageId if addTextBox or setTypography throws', async () => {
      const layer = makeTextLayer()
      vi.spyOn(commands, 'selectPage').mockResolvedValue({
        project: {
          name: 'Series',
          revision: 1,
          active_page: 'page-3',
          can_undo: false,
          can_redo: false,
        },
        page: {
          id: 'page-3',
          label: 'Page 3',
          size: { width: 800, height: 1200 },
          layers: [],
          regions: [],
        },
      })
      const deleteLayersSpy = vi.spyOn(commands, 'deleteLayers').mockResolvedValue(null)

      // Fail during addTextBox
      vi.spyOn(commands, 'addTextBox').mockRejectedValueOnce(new Error('addTextBox failed'))
      await expect(
        transferTextLayersToPage({
          sourcePageId: 'page-2',
          targetPageId: 'page-3',
          items: [{ layer, targetFrame: { x: 10, y: 10, width: 100, height: 50, angle_degrees: 0 } }],
        }),
      ).rejects.toThrow('addTextBox failed')
      expect(deleteLayersSpy).not.toHaveBeenCalled()

      // Succeed addTextBox, fail during setTypography
      vi.spyOn(commands, 'addTextBox').mockResolvedValue({ revision: 2, layer: 'new-text-1' })
      vi.spyOn(commands, 'setSourceText').mockResolvedValue(null)
      vi.spyOn(commands, 'setTranslation').mockResolvedValue(null)
      vi.spyOn(commands, 'setTypography').mockRejectedValueOnce(new Error('setTypography failed'))

      await expect(
        transferTextLayersToPage({
          sourcePageId: 'page-2',
          targetPageId: 'page-3',
          items: [{ layer, targetFrame: { x: 10, y: 10, width: 100, height: 50, angle_degrees: 0 } }],
        }),
      ).rejects.toThrow('setTypography failed')
      expect(deleteLayersSpy).toHaveBeenCalledTimes(1)
      expect(deleteLayersSpy).toHaveBeenCalledWith(['new-text-1'])
      expect(deleteLayersSpy).not.toHaveBeenCalledWith([layer.id])
      expect(commands.selectPage).toHaveBeenLastCalledWith('page-2')
    })
  })
})
