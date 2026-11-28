'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useColorSampling } from '@/components/controls/ColorSampling'
import { ActivityCenter } from '@/components/editor/ActivityCenter'
import {
  AdjacentPagePreviewOverlay,
  computeAdjacentPageFrames,
  type AdjacentOverlapPreviewItem,
  type AdjacentPageFrame,
} from '@/components/editor/AdjacentPagePreviewOverlay'
import { CanvasCommandBar } from '@/components/editor/CanvasCommandBar'
import { CanvasOverlay } from '@/components/editor/CanvasOverlay'
import { StatusBar } from '@/components/editor/StatusBar'
import { ToolBar } from '@/components/editor/ToolBar'
import { useCanvas } from '@/components/editor/useCanvas'
import { call, reportError } from '@/lib/backend'
import {
  findAdjacentDropTarget,
  mapFrameToAdjacentPage,
  transferTextLayersToPage,
  type AdjacentDropTarget,
} from '@/lib/cross-page-transfer'
import { expandLayerSelection, isTextLayer } from '@/lib/document'
import {
  controlFrame,
  cssFrame,
  draftFrame,
  hitTestLayers,
  pagePoint,
  physicalPoint,
  selectableLayer,
  translateFrames,
} from '@/lib/geometry'
import {
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
  refresh,
  usePage,
  usePages,
} from '@/lib/queries'
import { detectImageMimeType, localProjectBackend } from '@/lib/sources'
import {
  isBrushTool,
  maxBrushDiameter,
  MIN_BRUSH_DIAMETER,
  receiveError,
  useKoharuStore,
  type CanvasTool,
} from '@/lib/store'
import {
  prefetchCanvasPages,
  previewCanvasOpacity,
  showCanvasPage,
  workspaceColor,
  type CanvasColor,
} from '@koharu/bridge/canvas'
import {
  commands,
  type CanvasPagePreparation,
  type EntityId,
  type Frame,
  type Page,
  type Point,
  type ProjectInfo,
  type TransformFrame,
  type Typography,
} from '@koharu/bridge/protocol'
import { Button } from '@koharu/ui/components/button'
import { cn } from '@koharu/ui/lib/utils'

const BRUSH_DIAMETER_STEP = 4

const fallbackTypography: Typography = {
  preferred_font: null,
  font_weight: 400,
  font_style: 'normal',
  size: null,
  auto_fit: true,
  color: [0, 0, 0, 255],
  stroke_color: [255, 255, 255, 255],
  stroke_width: 0,
  alignment: null,
  writing_mode: null,
}

const canvasCursors = {
  select: undefined,
  text: 'text',
  draw: 'none',
  eraser: 'none',
  color_picker: 'crosshair',
  remove: 'none',
  pan: 'grab',
  detect_text: 'crosshair',
} as const satisfies Record<CanvasTool, string | undefined>

type Gesture =
  | { kind: 'pan'; pointer: number; start: Point; translation: [number, number] }
  | { kind: 'move'; pointer: number; start: Point; originals: TransformFrame[] }
  | { kind: 'text'; pointer: number; start: Point; frame: Frame }
  | { kind: 'detect_text'; pointer: number; start: Point; frame: Frame }
  | StrokeGesture

interface StrokeGesture {
  kind: 'paint' | 'erase' | 'inpaint'
  pointer: number
  revision: number
  layer: string | null
  points: Point[]
  diameter: number
  color?: CanvasColor
}

interface CanvasView {
  zoom: number
  translation: [number, number]
}

interface StrokeUpdate {
  kind: 'paint' | 'erase' | 'inpaint'
  points: Point[]
}

export function CanvasWorkspace() {
  const { t } = useTranslation()
  const surface = useRef<HTMLDivElement>(null)
  const [canvasElement, setCanvasElement] = useState<HTMLCanvasElement | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const previousPageIndex = useRef<number | null>(null)
  const spaceHeld = useRef(false)
  const transformActive = useRef(false)
  const transformRevision = useRef<number | null>(null)
  const transformFinal = useRef<TransformFrame[]>([])
  const commitPending = useRef(false)
  const commandQueue = useRef<Promise<void>>(Promise.resolve())
  const [previews, setPreviews] = useState<Record<string, Frame>>({})
  const [draft, setDraft] = useState<Frame | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [cursor, setCursor] = useState<Point | null>(null)
  const [adjacentDropTarget, setAdjacentDropTarget] = useState<'prev' | 'next' | null>(null)
  const adjacentDropTargetRef = useRef<AdjacentDropTarget | null>(null)
  const adjacentClickCandidate = useRef<{
    pointer: number
    startClient: Point
    targetPageId: EntityId
    pageSpaceYOffset: number
    moved: boolean
  } | null>(null)
  const colorSampling = useColorSampling()

  const page = usePage().data
  const pages = usePages().data
  const camera = useKoharuStore((state) => state.camera)
  const canvasPage = useKoharuStore((state) => state.canvasPage)
  const canvasRevision = useKoharuStore((state) => state.canvasRevision)
  const canvasGeneration = useKoharuStore((state) => state.canvasGeneration)
  const canvasSize = useKoharuStore((state) => state.canvasSize)
  const fitCanvasRequest = useKoharuStore((state) => state.fitCanvasRequest)
  const layerFrames = useKoharuStore((state) => state.layerFrames)
  const tool = useKoharuStore((state) => state.tool)
  const brush = useKoharuStore((state) => state.brush)
  const selected = useKoharuStore((state) => state.selectedLayers)
  const workspaceMode = useKoharuStore((state) => state.workspaceMode)
  const adjacentPreview = useKoharuStore((state) => state.adjacentPreview)
  const glassEnabled = useKoharuStore((state) => state.glassSettings.enabled)
  const glassPasteboardTone = useKoharuStore((state) => state.glassSettings.pasteboardTone)
  const compareOriginal = useKoharuStore((state) => state.compareOriginal)
  const selectPages = useKoharuStore((state) => state.selectPages)
  const selectLayers = useKoharuStore((state) => state.selectLayers)
  const setTool = useKoharuStore((state) => state.setTool)
  const setBrush = useKoharuStore((state) => state.setBrush)
  const setCompareOriginal = useKoharuStore((state) => state.setCompareOriginal)
  const requestCanvasFit = useKoharuStore((state) => state.requestCanvasFit)
  const preserveCameraForPage = useRef<EntityId | null>(null)
  const lastFitRequest = useRef(fitCanvasRequest)
  const canvasState = useCanvas(canvasElement, canvasRevision, canvasGeneration)
  const canvas = canvasState.canvas
  const pageId = page?.id
  const pageWidth = canvasSize[0] || page?.size.width
  const pageHeight = canvasSize[1] || page?.size.height
  const localBackendActive = localProjectBackend.isActive()
  const [localPageImageUrl, setLocalPageImageUrl] = useState<string | null>(null)
  const localPageImageUrlRef = useRef<string | null>(null)
  const lastPrefetchedRef = useRef<{
    pageId: EntityId
    generation: number
    adjacent: EntityId
  } | null>(null)

  useEffect(() => {
    if (!pageId || !localBackendActive || canvasState.hasFrame) {
      const prevUrl = localPageImageUrlRef.current
      localPageImageUrlRef.current = null
      setLocalPageImageUrl(null)
      if (prevUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prevUrl)
      }
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const raw: unknown = await Promise.resolve(localProjectBackend.getPageImageBytes(pageId))
        if (cancelled) return
        let bytes: Uint8Array | null = null
        let mimeType: string | null = null
        if (raw instanceof Uint8Array) {
          bytes = raw
        } else if (
          raw &&
          typeof raw === 'object' &&
          'bytes' in raw &&
          (raw as { bytes?: unknown }).bytes instanceof Uint8Array
        ) {
          const entry = raw as { bytes: Uint8Array; mimeType?: string | null }
          bytes = entry.bytes
          mimeType = entry.mimeType ?? null
        }
        if (!bytes?.length) {
          const fallback = localProjectBackend.getPageAsset(pageId)
          if (fallback?.bytes?.length) {
            bytes = fallback.bytes
            mimeType = fallback.mimeType
          }
        }
        if (cancelled) return
        if (
          !bytes?.length ||
          typeof URL === 'undefined' ||
          typeof URL.createObjectURL !== 'function'
        ) {
          const prevUrl = localPageImageUrlRef.current
          localPageImageUrlRef.current = null
          setLocalPageImageUrl(null)
          if (prevUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(prevUrl)
          }
          return
        }
        const resolvedMime = mimeType ?? detectImageMimeType(bytes) ?? 'image/png'
        const createdUrl = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: resolvedMime }),
        )
        const prevUrl = localPageImageUrlRef.current
        localPageImageUrlRef.current = createdUrl
        setLocalPageImageUrl(createdUrl)
        if (prevUrl && prevUrl !== createdUrl && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(prevUrl)
        }
      } catch {
        if (!cancelled) {
          const prevUrl = localPageImageUrlRef.current
          localPageImageUrlRef.current = null
          setLocalPageImageUrl(null)
          if (prevUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(prevUrl)
          }
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pageId, localBackendActive, canvasState.hasFrame, canvasRevision])

  useEffect(() => {
    return () => {
      if (
        localPageImageUrlRef.current &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(localPageImageUrlRef.current)
      }
      localPageImageUrlRef.current = null
    }
  }, [])

  const effectiveCanvasReady = canvasState.status === 'ready' || Boolean(localPageImageUrl)
  const localPageFrame = useMemo(
    () =>
      localPageImageUrl && page
        ? cssFrame(
            { x: 0, y: 0, width: page.size.width, height: page.size.height, angle_degrees: 0 },
            camera,
          )
        : null,
    [camera, localPageImageUrl, page],
  )
  const adjacentFrames = useMemo(
    () => (page && pages ? computeAdjacentPageFrames(page, pages, adjacentPreview) : null),
    [page, pages, adjacentPreview],
  )
  const adjacentOverlapPreviews = useMemo<AdjacentOverlapPreviewItem[]>(() => {
    if (!page || !adjacentFrames || !adjacentDropTarget) return []
    const targetFrame = adjacentDropTarget === 'prev' ? adjacentFrames.prev : adjacentFrames.next
    if (!targetFrame) return []
    const items: AdjacentOverlapPreviewItem[] = []
    for (const [layerId, frame] of Object.entries(previews)) {
      const layer = page.layers.find((candidate) => candidate.id === layerId)
      if (!layer || !isTextLayer(layer)) continue
      const text =
        layer.content.translation?.text?.trim() || layer.content.source?.text?.trim() || ''
      if (!text) continue
      items.push({
        id: layer.id,
        text,
        direction: adjacentDropTarget,
        frame: mapFrameToAdjacentPage(frame, targetFrame, targetFrame.summary.size),
      })
    }
    return items
  }, [adjacentDropTarget, adjacentFrames, page, previews])
  const activeRaster =
    selected.length === 1
      ? page?.layers.find((layer) => layer.id === selected[0] && layer.type === 'raster')
      : undefined

  const handleSwitchAdjacentPage = useCallback(
    (targetPageId: EntityId, pageSpaceYOffset: number) => {
      const currentCamera = useKoharuStore.getState().camera
      const previousCamera = currentCamera
      const matchedAdjacent =
        adjacentFrames?.prev?.summary.id === targetPageId
          ? adjacentFrames.prev
          : adjacentFrames?.next?.summary.id === targetPageId
            ? adjacentFrames.next
            : null
      const scale = matchedAdjacent && matchedAdjacent.scale > 0 ? matchedAdjacent.scale : 1
      preserveCameraForPage.current = targetPageId
      useKoharuStore.setState({
        camera: {
          zoom: currentCamera.zoom * scale,
          translation: [
            currentCamera.translation[0],
            currentCamera.translation[1] + pageSpaceYOffset * currentCamera.zoom,
          ],
          fitted: false,
        },
      })
      const previousProject = queryClient.getQueryData<ProjectInfo | null>(projectKey)
      const previousPage = queryClient.getQueryData<Page | null>(pageKey)
      const prepared = queryClient.getQueryData<CanvasPagePreparation>(
        preparedPageKey(targetPageId),
      )
      const activated =
        typeof showCanvasPage === 'function'
          ? showCanvasPage(targetPageId, previousProject?.revision ?? null)
          : false
      if (activated && previousProject && prepared?.revision === previousProject.revision) {
        queryClient.setQueryData(projectKey, { ...previousProject, active_page: targetPageId })
        queryClient.setQueryData(pageKey, prepared.page)
      }
      selectPages([targetPageId])
      selectLayers([])
      void call(commands.selectPage, targetPageId)
        .then((selection) => {
          queryClient.setQueryData(projectKey, selection.project)
          queryClient.setQueryData(pageKey, selection.page)
        })
        .catch(() => {
          preserveCameraForPage.current = null
          useKoharuStore.setState({ camera: previousCamera })
          if (previousProject?.active_page) {
            selectPages([previousProject.active_page])
          }
          if (queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page === targetPageId) {
            queryClient.setQueryData(projectKey, previousProject)
            queryClient.setQueryData(pageKey, previousPage)
          }
        })
    },
    [adjacentFrames, selectLayers, selectPages],
  )

  const enqueue = useCallback(<Result,>(operation: () => Promise<Result>): Promise<Result> => {
    const pending = commandQueue.current.then(operation)
    commandQueue.current = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }, [])

  const transformUpdates = useFrameCommand((elements: TransformFrame[]) =>
    canvas?.updateTransform(elements),
  )
  const strokeUpdates = useFrameCommand(
    ({ points }: StrokeUpdate) => canvas?.extendStroke(points),
    mergeStrokeUpdates,
  )

  const beginTransform = useCallback(
    (elements: TransformFrame[]) => {
      if (
        !canvas ||
        canvasRevision === null ||
        !elements.length ||
        transformActive.current ||
        commitPending.current
      )
        return
      transformUpdates.clear()
      transformActive.current = true
      transformRevision.current = canvasRevision
      transformFinal.current = elements
      setPreviews(Object.fromEntries(elements.map(({ element, frame }) => [element, frame])))
      try {
        canvas.beginTransform(elements)
      } catch (error) {
        transformActive.current = false
        receiveError(errorMessage(error))
      }
    },
    [canvas, canvasRevision, transformUpdates],
  )

  const updateTransform = useCallback(
    (elements: TransformFrame[]) => {
      if (!transformActive.current) return
      transformFinal.current = elements
      setPreviews(Object.fromEntries(elements.map(({ element, frame }) => [element, frame])))
      transformUpdates.schedule(elements)
    },
    [transformUpdates],
  )

  const finishTransform = useCallback(() => {
    if (!transformActive.current) return
    const dropTarget = adjacentDropTargetRef.current
    adjacentDropTargetRef.current = null
    setAdjacentDropTarget(null)

    const revision = transformRevision.current
    const elements = transformFinal.current
    transformRevision.current = null

    if (dropTarget && page) {
      const items = elements.flatMap(({ element, frame }) => {
        const layer = page.layers.find((candidate) => candidate.id === element)
        if (!layer || !isTextLayer(layer)) return []
        return [
          {
            layer,
            targetFrame: mapFrameToAdjacentPage(frame, dropTarget.target, dropTarget.target.summary.size),
          },
        ]
      })
      if (items.length === elements.length && items.length > 0) {
        transformUpdates.clear()
        transformActive.current = false
        canvas?.cancelTransform()
        setPreviews({})
        commitPending.current = true
        const targetPageId = dropTarget.target.summary.id
        const sourcePageId = page.id
        void enqueue(() =>
          transferTextLayersToPage({
            sourcePageId,
            targetPageId,
            items,
          }),
        )
          .then(() =>
            refresh(
              projectKey,
              pagesKey,
              pageKey,
              preparedPageKey(sourcePageId),
              preparedPageKey(targetPageId),
            ),
          )
          .catch((error) => {
            reportError(error)
            return refresh(projectKey, pagesKey, pageKey)
          })
          .finally(() => {
            commitPending.current = false
            setPreviews({})
          })
        return
      }
    }

    transformUpdates.commit()
    transformActive.current = false
    try {
      canvas?.finishTransform()
    } catch (error) {
      receiveError(errorMessage(error))
      setPreviews({})
      return
    }
    if (revision === null) {
      canvas?.cancelTransform()
      setPreviews({})
      return
    }
    commitPending.current = true
    void enqueue(() => call(commands.commitTransform, revision, elements))
      .then((revision) => {
        if (revision === null) {
          canvas?.cancelTransform()
        }
        return refresh(projectKey, pagesKey, pageKey)
      })
      .catch((error) => {
        canvas?.cancelTransform()
        reportError(error)
        return refresh(projectKey, pagesKey, pageKey)
      })
      .finally(() => {
        commitPending.current = false
        setPreviews({})
      })
  }, [canvas, enqueue, page, transformUpdates])

  const cancelGesture = useCallback(() => {
    const current = gesture.current
    gesture.current = null
    adjacentClickCandidate.current = null
    adjacentDropTargetRef.current = null
    setAdjacentDropTarget(null)
    if (current?.kind === 'paint' || current?.kind === 'erase' || current?.kind === 'inpaint') {
      strokeUpdates.clear()
      canvas?.cancelStroke()
    }
    if (transformActive.current) {
      transformUpdates.clear()
      transformActive.current = false
      transformRevision.current = null
      canvas?.cancelTransform()
    }
    setDraft(null)
    setPreviews({})
  }, [canvas, strokeUpdates, transformUpdates])

  const fitCanvas = useCallback(() => {
    const element = surface.current
    if (!element || !pageId || pageWidth === undefined || pageHeight === undefined) return
    const bounds = element.getBoundingClientRect()
    const dpr = window.devicePixelRatio
    const next = containCamera(bounds.width * dpr, bounds.height * dpr, pageWidth, pageHeight)
    useKoharuStore.setState({ camera: { ...next, fitted: true } })
  }, [pageHeight, pageId, pageWidth])

  const report = useCallback(() => {
    const element = surface.current
    if (!element || !canvas) return
    const bounds = element.getBoundingClientRect()
    canvas.resize(bounds.width, bounds.height, window.devicePixelRatio, workspaceColor())
    if (useKoharuStore.getState().camera.fitted) fitCanvas()
  }, [canvas, fitCanvas])

  const setZoom = useCallback((zoom: number) => {
    const element = surface.current
    if (!element) return
    const bounds = element.getBoundingClientRect()
    const dpr = window.devicePixelRatio
    const current = useKoharuStore.getState().camera
    const center = { x: bounds.width * dpr * 0.5, y: bounds.height * dpr * 0.5 }
    const pageX = (center.x - current.translation[0]) / current.zoom
    const pageY = (center.y - current.translation[1]) / current.zoom
    useKoharuStore.setState({
      camera: {
        zoom,
        translation: [center.x - pageX * zoom, center.y - pageY * zoom],
        fitted: false,
      },
    })
  }, [])

  useEffect(() => {
    const element = surface.current
    if (!element) return
    report()
    const resize = new ResizeObserver(report)
    const theme = new MutationObserver(report)
    resize.observe(element)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-glass'] })
    window.addEventListener('resize', report)
    window.visualViewport?.addEventListener('resize', report)
    return () => {
      resize.disconnect()
      theme.disconnect()
      window.removeEventListener('resize', report)
      window.visualViewport?.removeEventListener('resize', report)
    }
  }, [report])

  useEffect(() => {
    canvas?.setView(camera.zoom, camera.translation)
  }, [canvas, camera])

  useEffect(() => {
    report()
  }, [glassEnabled, glassPasteboardTone, report])

  useEffect(() => {
    if (
      !pageId ||
      canvasPage !== pageId ||
      canvasState.generation !== canvasGeneration ||
      canvasState.status !== 'ready' ||
      !pages?.length
    )
      return
    const index = pages.findIndex((candidate) => candidate.id === pageId)
    if (index < 0) return
    const previous = previousPageIndex.current
    previousPageIndex.current = index
    const direction = previous !== null && index < previous ? -1 : 1
    const adjacent = pages[index + direction]?.id ?? pages[index - direction]?.id
    if (adjacent) {
      const last = lastPrefetchedRef.current
      if (
        last &&
        last.pageId === pageId &&
        last.generation === canvasGeneration &&
        last.adjacent === adjacent
      ) {
        return
      }
      lastPrefetchedRef.current = { pageId, generation: canvasGeneration, adjacent }
      void prefetchCanvasPages([adjacent])
        .then((prepared) => {
          for (const page of prepared) {
            queryClient.setQueryData(preparedPageKey(page.page.id), page)
          }
        })
        .catch(() => {
          if (
            lastPrefetchedRef.current?.pageId === pageId &&
            lastPrefetchedRef.current?.generation === canvasGeneration &&
            lastPrefetchedRef.current?.adjacent === adjacent
          ) {
            lastPrefetchedRef.current = null
          }
        })
    }
  }, [canvasGeneration, canvasPage, canvasState.generation, canvasState.status, pageId, pages])

  useEffect(() => {
    const requested = lastFitRequest.current !== fitCanvasRequest
    lastFitRequest.current = fitCanvasRequest
    if (!requested && preserveCameraForPage.current && pageId === preserveCameraForPage.current) {
      return
    }
    if (requested || pageId !== preserveCameraForPage.current) {
      preserveCameraForPage.current = null
    }
    fitCanvas()
  }, [fitCanvas, fitCanvasRequest, pageId])

  useEffect(() => {
    if (!compareOriginal || !page || canvasState.status !== 'ready') return
    for (const layer of page.layers) {
      if (layer.type !== 'artwork') {
        previewCanvasOpacity?.(layer.id, 0)
      }
    }
    return () => {
      for (const layer of page.layers) {
        if (layer.type !== 'artwork') {
          previewCanvasOpacity?.(layer.id, null)
        }
      }
    }
  }, [canvasState.status, compareOriginal, page])

  useEffect(() => cancelGesture, [cancelGesture, canvasGeneration, canvasRevision, page?.id, tool])

  useEffect(() => {
    if (workspaceMode !== 'canvas') {
      spaceHeld.current = false
      setCompareOriginal(false)
      cancelGesture()
    }
  }, [cancelGesture, setCompareOriginal, workspaceMode])

  useEffect(() => {
    const editable = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)

    const down = (event: KeyboardEvent) => {
      if (useKoharuStore.getState().workspaceMode !== 'canvas') return
      if (event.key === 'Alt') {
        event.preventDefault()
        return
      }
      if (editable(event.target)) return
      const state = useKoharuStore.getState()
      if (event.code === 'Space') {
        spaceHeld.current = true
        event.preventDefault()
        return
      }
      if (event.code === 'Backquote' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        if (!event.repeat) setCompareOriginal(true)
        return
      }
      const command = event.ctrlKey || event.metaKey
      if (command && event.altKey && page) {
        const lowerKey = event.key.toLowerCase()
        if (lowerKey === 'c') {
          const expanded = expandLayerSelection(page.layers, state.selectedLayers)
          const firstText = page.layers.find((l) => isTextLayer(l) && expanded.includes(l.id))
          if (firstText && isTextLayer(firstText)) {
            event.preventDefault()
            state.setCopiedTypography({ ...(firstText.typography ?? fallbackTypography) })
            return
          }
        } else if (lowerKey === 'v' && state.copiedTypography) {
          const expanded = expandLayerSelection(page.layers, state.selectedLayers)
          const targetTextLayers = page.layers.filter((l) => isTextLayer(l) && expanded.includes(l.id))
          if (targetTextLayers.length > 0) {
            event.preventDefault()
            const copied = state.copiedTypography
            void call(
              commands.setTypography,
              targetTextLayers.map((l) => ({ layer: l.id, typography: { ...copied } })),
            )
              .then(() => refresh(projectKey, pagesKey, pageKey))
              .catch(() => undefined)
            return
          }
        }
      }
      if (command && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        void call(event.shiftKey ? commands.redo : commands.undo)
          .then(() => refresh(projectKey, pagesKey, pageKey))
          .catch(() => undefined)
        return
      }
      if (command && event.key.toLowerCase() === 'a' && page) {
        event.preventDefault()
        selectLayers(page.layers.filter(selectableLayer).map((layer) => layer.id))
        return
      }
      if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        state.selectedLayers.length > 0
      ) {
        event.preventDefault()
        void call(commands.deleteLayers, state.selectedLayers)
          .then(() => {
            selectLayers([])
            return refresh(projectKey, pagesKey, pageKey)
          })
          .catch(() => undefined)
        return
      }
      if (event.key.toLowerCase() === state.shortcuts.fit) {
        requestCanvasFit()
        return
      }
      if (event.key === 'Escape') {
        cancelGesture()
        colorSampling?.cancel()
        selectLayers([])
        return
      }
      const next = (
        ['select', 'text', 'detect_text', 'draw', 'eraser', 'color_picker', 'remove', 'pan'] as const
      ).find((action) => state.shortcuts[action] === event.key.toLowerCase())
      if (next) setTool(next)
    }

    const up = (event: KeyboardEvent) => {
      if (useKoharuStore.getState().workspaceMode !== 'canvas') return
      if (event.key === 'Alt') event.preventDefault()
      if (event.code === 'Space') spaceHeld.current = false
      if (event.code === 'Backquote') setCompareOriginal(false)
    }
    const blur = () => {
      if (useKoharuStore.getState().workspaceMode !== 'canvas') return
      spaceHeld.current = false
      setCompareOriginal(false)
      cancelGesture()
    }

    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [
    cancelGesture,
    colorSampling,
    page,
    requestCanvasFit,
    selectLayers,
    setCompareOriginal,
    setTool,
  ])

  const clientPagePoint = (clientX: number, clientY: number) =>
    pagePoint(
      clientX,
      clientY,
      surface.current!.getBoundingClientRect(),
      useKoharuStore.getState().camera,
    )

  const clientPhysicalPoint = (clientX: number, clientY: number) =>
    physicalPoint(clientX, clientY, surface.current!.getBoundingClientRect())

  const framesFor = (layers: string[]): TransformFrame[] =>
    expandLayerSelection(page?.layers ?? [], layers).flatMap((id) => {
      const layer = page?.layers.find((candidate) => candidate.id === id)
      const frame = layer && selectableLayer(layer) ? controlFrame(layer, layerFrames) : null
      return frame ? [{ element: id, frame }] : []
    })

  const moveGesture = (
    pointer: number,
    samples: ReadonlyArray<{ clientX: number; clientY: number }>,
  ) => {
    const current = gesture.current
    const sample = samples.at(-1)
    if (!page || !sample) return
    const clickCandidate = adjacentClickCandidate.current
    if (clickCandidate && clickCandidate.pointer === pointer && !clickCandidate.moved) {
      const distance = Math.hypot(
        sample.clientX - clickCandidate.startClient.x,
        sample.clientY - clickCandidate.startClient.y,
      )
      if (distance >= 5) {
        clickCandidate.moved = true
      }
    }
    const physical = clientPhysicalPoint(sample.clientX, sample.clientY)
    setCursor(physical)
    if (!current || current.pointer !== pointer) {
      if (tool === 'select') {
        setHovered(
          hitTestLayers(page.layers, clientPagePoint(sample.clientX, sample.clientY), layerFrames)
            ?.id ?? null,
        )
      }
      return
    }

    if (current.kind === 'pan') {
      const bounds = surface.current!.getBoundingClientRect()
      const dpr = window.devicePixelRatio
      let translation: [number, number] = [
        current.translation[0] + physical.x - current.start.x,
        current.translation[1] + physical.y - current.start.y,
      ]
      translation = clampCameraTranslation(
        translation,
        camera.zoom,
        pageWidth ?? page.size.width,
        pageHeight ?? page.size.height,
        bounds.width * dpr,
        bounds.height * dpr,
        dpr,
        adjacentFrames?.extraTopAllowance ?? 0,
        adjacentFrames?.extraBottomAllowance ?? 0,
      )
      useKoharuStore.setState({ camera: { zoom: camera.zoom, translation, fitted: false } })
      return
    }

    const points = samples.map((value) => clientPagePoint(value.clientX, value.clientY))
    const point = points.at(-1)!
    if (current.kind === 'move') {
      const nextFrames = translateFrames(current.originals, {
        x: point.x - current.start.x,
        y: point.y - current.start.y,
      })
      updateTransform(nextFrames)
      const allText =
        nextFrames.length > 0 &&
        nextFrames.every(({ element }) => {
          const candidate = page.layers.find((item) => item.id === element)
          return Boolean(candidate && isTextLayer(candidate))
        })
      const nextDrop =
        adjacentPreview.enabled && adjacentFrames && allText
          ? findAdjacentDropTarget(nextFrames, adjacentFrames)
          : null
      adjacentDropTargetRef.current = nextDrop
      const nextDir = nextDrop?.direction ?? null
      setAdjacentDropTarget((prev) => (prev === nextDir ? prev : nextDir))
    } else if (current.kind === 'text' || current.kind === 'detect_text') {
      current.frame = draftFrame(current.start, point)
      setDraft(current.frame)
    } else if (current.kind === 'paint' || current.kind === 'erase' || current.kind === 'inpaint') {
      current.points.push(...points)
      strokeUpdates.schedule({ kind: current.kind, points })
    }
  }

  const finishGesture = () => {
    const current = gesture.current
    gesture.current = null
    if (!current || !page) return
    if (current.kind === 'move') {
      finishTransform()
    } else if (current.kind === 'text') {
      const pointText =
        current.frame.width < 4 / camera.zoom && current.frame.height < 4 / camera.zoom
      setDraft(null)
      void (
        pointText
          ? call(commands.addPointText, current.start)
          : call(commands.addTextBox, current.frame)
      )
        .then((result) => {
          selectLayers([result.layer])
          return refresh(projectKey, pagesKey, pageKey)
        })
        .catch(() => undefined)
    } else if (current.kind === 'detect_text') {
      setDraft(null)
      if (current.frame.width > 2 && current.frame.height > 2) {
        void call(commands.detectTextBox, current.frame)
          .then((result) => {
            if (result?.layer) {
              selectLayers([result.layer])
            }
            return refresh(projectKey, pagesKey, pageKey)
          })
          .catch((err) => receiveError(errorMessage(err)))
      }
    } else if (current.kind === 'paint' || current.kind === 'erase' || current.kind === 'inpaint') {
      strokeUpdates.commit()
      try {
        canvas?.finishStroke()
      } catch (error) {
        receiveError(errorMessage(error))
        return
      }
      const operation =
        current.kind === 'paint'
          ? enqueue(() =>
              call(commands.commitPaint, current.revision, current.layer, current.points, {
                diameter: current.diameter,
                color: current.color!,
              }),
            ).then((result) => {
              selectLayers([result.layer])
              return refresh(projectKey, pagesKey, pageKey)
            })
          : current.kind === 'erase'
            ? enqueue(() =>
                call(
                  commands.commitErase,
                  current.revision,
                  current.layer!,
                  current.points,
                  current.diameter,
                ),
              ).then((result) => {
                selectLayers([result.layer])
                return refresh(projectKey, pagesKey, pageKey)
              })
            : enqueue(() =>
                call(commands.commitInpaint, current.revision, current.points, current.diameter),
              ).then(() => refresh(projectKey, pagesKey, pageKey))
      commitPending.current = true
      void operation
        .catch(() => canvas?.cancelStroke())
        .finally(() => (commitPending.current = false))
    }
  }

  return (
    <main
      className={cn(
        'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-tl-2xl bg-[var(--surface-canvas)]',
        !page && 'koharu-aurora-canvas',
      )}
    >
      <CanvasCommandBar />
      <div className='relative flex min-h-0 min-w-0 flex-1'>
        <ToolBar />
        <ActivityCenter />
        <div
          ref={surface}
          tabIndex={0}
          aria-label={t('canvas.surface')}
          aria-busy={page ? !effectiveCanvasReady : undefined}
          className='relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden bg-[var(--surface-canvas)] outline-none'
          style={{
            cursor: page && effectiveCanvasReady ? canvasCursors[tool] : undefined,
          }}
          onContextMenu={(event) => event.preventDefault()}
          onDoubleClick={(event) => {
            if (!adjacentPreview.enabled || !page || !adjacentFrames || (tool !== 'select' && tool !== 'pan')) return
            if (event.target instanceof Element && event.target.closest('[data-canvas-control]'))
              return
            const point = clientPagePoint(event.clientX, event.clientY)
            const containsPoint = (f: { x: number; y: number; width: number; height: number }) =>
              point.x >= f.x &&
              point.x <= f.x + f.width &&
              point.y >= f.y &&
              point.y <= f.y + f.height
            if (adjacentFrames.prev && containsPoint(adjacentFrames.prev.frame)) {
              handleSwitchAdjacentPage(adjacentFrames.prev.summary.id, adjacentFrames.prev.frame.y)
            } else if (adjacentFrames.next && containsPoint(adjacentFrames.next.frame)) {
              handleSwitchAdjacentPage(adjacentFrames.next.summary.id, adjacentFrames.next.frame.y)
            }
          }}
          onPointerDown={(event) => {
            if (
              !page ||
              !canvas ||
              canvasState.status !== 'ready' ||
              canvasRevision === null ||
              commitPending.current ||
              event.button > 1
            )
              return
            if (event.target instanceof Element && event.target.closest('[data-canvas-control]'))
              return
            event.currentTarget.focus()
            event.currentTarget.setPointerCapture(event.pointerId)
            const physical = clientPhysicalPoint(event.clientX, event.clientY)
            const point = clientPagePoint(event.clientX, event.clientY)
            setCursor(physical)

            if (event.button === 1 || tool === 'pan' || spaceHeld.current) {
              gesture.current = {
                kind: 'pan',
                pointer: event.pointerId,
                start: physical,
                translation: camera.translation,
              }
            } else if (tool === 'select') {
              const target = hitTestLayers(page.layers, point, layerFrames)
              const additive = event.shiftKey || event.ctrlKey || event.metaKey
              if (!target) {
                if (!additive) selectLayers([])
                if (!additive && event.button === 0 && adjacentPreview.enabled && adjacentFrames) {
                  const matched = findAdjacentFrameAtPoint(adjacentFrames, point)
                  if (matched) {
                    adjacentClickCandidate.current = {
                      pointer: event.pointerId,
                      startClient: { x: event.clientX, y: event.clientY },
                      targetPageId: matched.summary.id,
                      pageSpaceYOffset: matched.frame.y,
                      moved: false,
                    }
                  }
                }
                return
              }
              const next = additive
                ? selected.includes(target.id)
                  ? selected.filter((id) => id !== target.id)
                  : [...selected, target.id]
                : selected.includes(target.id)
                  ? selected
                  : [target.id]
              selectLayers(next)
              if (!next.includes(target.id)) return
              const originals = framesFor(next)
              if (!originals.length) return
              gesture.current = { kind: 'move', pointer: event.pointerId, start: point, originals }
              beginTransform(originals)
            } else if (tool === 'text') {
              const frame = draftFrame(point, point)
              gesture.current = { kind: 'text', pointer: event.pointerId, start: point, frame }
              setDraft(frame)
            } else if (tool === 'detect_text') {
              const frame = draftFrame(point, point)
              gesture.current = {
                kind: 'detect_text',
                pointer: event.pointerId,
                start: point,
                frame,
              }
              setDraft(frame)
            } else if (tool === 'draw') {
              strokeUpdates.clear()
              const color = hexToRgba(brush.color)
              gesture.current = {
                kind: 'paint',
                pointer: event.pointerId,
                revision: canvasRevision,
                layer: activeRaster?.id ?? null,
                points: [point],
                diameter: brush.diameter,
                color,
              }
              try {
                canvas.beginStroke({
                  kind: 'paint',
                  layer: activeRaster?.id ?? null,
                  point,
                  diameter: brush.diameter,
                  color,
                })
              } catch (error) {
                gesture.current = null
                receiveError(errorMessage(error))
              }
            } else if (tool === 'eraser') {
              if (!activeRaster) {
                receiveError('Select a paint or cleanup layer before using the Eraser.')
                return
              }
              strokeUpdates.clear()
              gesture.current = {
                kind: 'erase',
                pointer: event.pointerId,
                revision: canvasRevision,
                layer: activeRaster.id,
                points: [point],
                diameter: brush.diameter,
              }
              try {
                canvas.beginStroke({
                  kind: 'erase',
                  layer: activeRaster.id,
                  point,
                  diameter: brush.diameter,
                })
              } catch (error) {
                gesture.current = null
                receiveError(errorMessage(error))
              }
            } else if (tool === 'remove') {
              strokeUpdates.clear()
              gesture.current = {
                kind: 'inpaint',
                pointer: event.pointerId,
                revision: canvasRevision,
                layer: null,
                points: [point],
                diameter: brush.diameter,
              }
              try {
                canvas.beginStroke({
                  kind: 'inpaint',
                  layer: null,
                  point,
                  diameter: brush.diameter,
                })
              } catch (error) {
                gesture.current = null
                receiveError(errorMessage(error))
              }
            } else if (tool === 'color_picker') {
              void canvas
                .sampleColor(physical)
                .then((color) => {
                  const hex = rgbaToHex(color)
                  if (!colorSampling?.complete(hex)) setBrush({ ...brush, color: hex })
                })
                .catch((error: unknown) => receiveError(errorMessage(error)))
            }
            event.preventDefault()
          }}
          onPointerMove={(event) => {
            if (!page) return
            const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent]
            moveGesture(event.pointerId, coalesced.length ? coalesced : [event.nativeEvent])
          }}
          onPointerUp={(event) => {
            moveGesture(event.pointerId, [event.nativeEvent])
            const clickCandidate = adjacentClickCandidate.current
            if (clickCandidate && clickCandidate.pointer === event.pointerId) {
              adjacentClickCandidate.current = null
              const distance = Math.hypot(
                event.clientX - clickCandidate.startClient.x,
                event.clientY - clickCandidate.startClient.y,
              )
              if (!clickCandidate.moved && distance < 5 && !gesture.current) {
                handleSwitchAdjacentPage(
                  clickCandidate.targetPageId,
                  clickCandidate.pageSpaceYOffset,
                )
              }
            }
            finishGesture()
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
          }}
          onPointerCancel={() => cancelGesture()}
          onPointerLeave={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
              setHovered(null)
              setCursor(null)
            }
          }}
          onWheel={(event) => {
            if (!page) return
            event.preventDefault()
            if (event.altKey && isBrushTool(tool)) {
              if (event.deltaY !== 0) {
                const currentBrush = useKoharuStore.getState().brush
                const delta = event.deltaY < 0 ? BRUSH_DIAMETER_STEP : -BRUSH_DIAMETER_STEP
                const nextDiameter = clamp(
                  currentBrush.diameter + delta,
                  MIN_BRUSH_DIAMETER,
                  maxBrushDiameter(page.size),
                )
                if (nextDiameter !== currentBrush.diameter) {
                  setBrush({ ...currentBrush, diameter: nextDiameter })
                }
              }
              return
            }
            const point = clientPhysicalPoint(event.clientX, event.clientY)
            const current = useKoharuStore.getState().camera
            let zoom = current.zoom
            let translation = current.translation
            if (event.ctrlKey) {
              zoom = clamp(current.zoom * Math.exp(-event.deltaY * 0.0015), 0.02, 16)
              const pageX = (point.x - current.translation[0]) / current.zoom
              const pageY = (point.y - current.translation[1]) / current.zoom
              translation = [point.x - pageX * zoom, point.y - pageY * zoom]
            } else {
              const dpr = window.devicePixelRatio
              let deltaX = event.deltaX
              let deltaY = event.deltaY
              if (event.shiftKey && deltaX === 0) {
                deltaX = deltaY
                deltaY = 0
              }
              translation = [
                current.translation[0] - deltaX * dpr,
                current.translation[1] - deltaY * dpr,
              ]
            }
            const bounds = event.currentTarget.getBoundingClientRect()
            const dpr = window.devicePixelRatio
            translation = clampCameraTranslation(
              translation,
              zoom,
              pageWidth ?? page.size.width,
              pageHeight ?? page.size.height,
              bounds.width * dpr,
              bounds.height * dpr,
              dpr,
              adjacentFrames?.extraTopAllowance ?? 0,
              adjacentFrames?.extraBottomAllowance ?? 0,
            )
            useKoharuStore.setState({ camera: { zoom, translation, fitted: false } })
          }}
        >
          {page && localPageImageUrl && localPageFrame && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              data-testid='local-page-image'
              src={localPageImageUrl}
              alt={page.label}
              draggable={false}
              className='pointer-events-none absolute block select-none'
              style={{
                left: localPageFrame.left,
                top: localPageFrame.top,
                width: localPageFrame.width,
                height: localPageFrame.height,
              }}
            />
          )}
          <canvas
            ref={setCanvasElement}
            data-testid='webgpu-canvas'
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-0 block size-full',
              page && !localPageImageUrl ? 'opacity-100' : 'opacity-0',
            )}
          />
          {glassEnabled && (
            <div
              data-testid='canvas-glass-vignette'
              aria-hidden='true'
              className='pointer-events-none absolute inset-0 z-[5]'
              style={{
                boxShadow:
                  'inset 0 1px 0 0 rgba(255, 255, 255, 0.14), inset 0 0 0 1px rgba(255, 255, 255, 0.04)',
              }}
            />
          )}
          {page && pages && workspaceMode === 'canvas' && adjacentPreview.enabled && (
            <AdjacentPagePreviewOverlay
              page={page}
              pages={pages}
              camera={camera}
              settings={adjacentPreview}
              dropTargetDirection={adjacentDropTarget}
              overlapPreviews={adjacentOverlapPreviews}
              onSwitchPage={handleSwitchAdjacentPage}
            />
          )}
          {page && effectiveCanvasReady && (
            <CanvasOverlay
              page={page}
              camera={camera}
              selected={selected}
              hovered={hovered}
              frames={layerFrames}
              previews={previews}
              draft={draft}
              cursor={cursor}
              brushSize={brush.diameter}
              showBrushCursor={isBrushTool(tool)}
              onTransformStart={beginTransform}
              onTransformFrame={updateTransform}
              onTransformEnd={finishTransform}
            />
          )}
          {page && compareOriginal && canvasState.status === 'ready' && (
            <div
              data-testid='compare-original-badge'
              className='pointer-events-none absolute top-3 left-3 z-20 rounded-full border border-border/80 bg-popover/90 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-sm backdrop-blur-sm'
            >
              {t('canvas.viewingOriginal', 'Viewing Original (Raw)')}
            </div>
          )}
          {page && canvasState.status === 'error' && !localPageImageUrl && (
            <div
              role='alert'
              className={
                canvasState.hasFrame
                  ? 'absolute inset-x-0 top-3 z-20 flex justify-center px-3'
                  : 'absolute inset-0 z-20 grid place-items-center bg-[var(--surface-canvas)]/90 p-6'
              }
            >
              <div
                className={
                  canvasState.hasFrame
                    ? 'flex max-w-sm flex-col items-center gap-2 rounded-md border border-border bg-popover/95 p-3 text-center shadow-sm'
                    : 'flex max-w-sm flex-col items-center gap-2 text-center'
                }
              >
                <p className='text-sm font-medium text-foreground'>{t('canvas.unavailable')}</p>
                {canvasState.error && (
                  <p className='text-xs leading-relaxed text-muted-foreground'>
                    {canvasState.error.message}
                  </p>
                )}
                <Button
                  data-canvas-control
                  size='sm'
                  variant='outline'
                  className='mt-1'
                  onClick={canvasState.retry}
                >
                  {t('errors.tryAgain')}
                </Button>
              </div>
            </div>
          )}
          {!page && (
            <div className='pointer-events-none absolute inset-0 grid place-items-center'>
              <p className='text-[12px] text-muted-foreground'>{t('canvas.empty')}</p>
            </div>
          )}
        </div>
      </div>
      <StatusBar onZoomChange={setZoom} />
    </main>
  )
}

function findAdjacentFrameAtPoint(
  adjacent: { prev: AdjacentPageFrame | null; next: AdjacentPageFrame | null },
  point: Point,
): AdjacentPageFrame | null {
  const contains = (frame: Frame) =>
    point.x >= frame.x &&
    point.x <= frame.x + frame.width &&
    point.y >= frame.y &&
    point.y <= frame.y + frame.height

  if (adjacent.prev && contains(adjacent.prev.frame)) return adjacent.prev
  if (adjacent.next && contains(adjacent.next.frame)) return adjacent.next
  return null
}

function hexToRgba(hex: string): [number, number, number, number] {
  const value = hex.replace('#', '')
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
    255,
  ]
}

function rgbaToHex(color: [number, number, number, number]): string {
  return `#${color
    .slice(0, 3)
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase()
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function containCamera(
  viewportWidth: number,
  viewportHeight: number,
  pageWidth: number,
  pageHeight: number,
): CanvasView {
  if (viewportWidth <= 0 || viewportHeight <= 0 || pageWidth <= 0 || pageHeight <= 0) {
    return { zoom: 1, translation: [0, 0] }
  }
  const zoom = Math.max(
    Number.EPSILON,
    Math.min(viewportWidth / pageWidth, viewportHeight / pageHeight),
  )
  return {
    zoom,
    translation: [
      (viewportWidth - pageWidth * zoom) * 0.5,
      (viewportHeight - pageHeight * zoom) * 0.5,
    ],
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : 'The WebGPU canvas returned an unknown error.'
}

function clampCameraTranslation(
  translation: [number, number],
  zoom: number,
  pageWidth: number,
  pageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  dpr: number,
  extraTopAllowance = 0,
  extraBottomAllowance = 0,
): [number, number] {
  const minOverlap = 100 * dpr
  const minX = minOverlap - pageWidth * zoom
  const minY = minOverlap - (pageHeight + extraBottomAllowance) * zoom
  const maxX = viewportWidth - minOverlap
  const maxY = viewportHeight - minOverlap + extraTopAllowance * zoom

  const x =
    minX <= maxX ? clamp(translation[0], minX, maxX) : (viewportWidth - pageWidth * zoom) * 0.5
  const y =
    minY <= maxY ? clamp(translation[1], minY, maxY) : (viewportHeight - pageHeight * zoom) * 0.5
  return [x, y]
}

function mergeStrokeUpdates(current: StrokeUpdate, next: StrokeUpdate): StrokeUpdate {
  if (current.kind !== next.kind) return next
  current.points.push(...next.points)
  return current
}

function useFrameCommand<Value>(
  execute: (value: Value) => void | Promise<unknown>,
  merge?: (current: Value, next: Value) => Value,
): FrameCommand<Value> {
  const executeRef = useRef(execute)
  executeRef.current = execute
  const command = useRef<FrameCommand<Value> | null>(null)
  command.current ??= new FrameCommand((value) => executeRef.current(value), merge)

  useEffect(() => () => command.current?.clear(), [])
  return command.current
}

class FrameCommand<Value> {
  private pending: Value | undefined
  private frame: number | null = null

  constructor(
    private readonly execute: (value: Value) => void | Promise<unknown>,
    private readonly merge: (current: Value, next: Value) => Value = (_current, next) => next,
  ) {}

  schedule(value: Value): void {
    this.pending = this.pending === undefined ? value : this.merge(this.pending, value)
    if (this.frame !== null) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      this.executePending()
    })
  }

  commit(): void {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame)
      this.frame = null
    }
    this.executePending()
  }

  clear(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    this.pending = undefined
  }

  private executePending(): void {
    const value = this.pending
    if (value === undefined) return
    this.pending = undefined
    try {
      void Promise.resolve(this.execute(value)).catch((error: unknown) =>
        receiveError(errorMessage(error)),
      )
    } catch (error) {
      receiveError(errorMessage(error))
    }
  }
}
