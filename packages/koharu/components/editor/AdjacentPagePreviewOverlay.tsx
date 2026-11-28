'use client'

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { call } from '@/lib/backend'
import { effectiveLayerVisibility, isTextLayer } from '@/lib/document'
import { cssFrame, layerFrame, type Camera } from '@/lib/geometry'
import {
  buildVisualLayerSignature,
  collectVisualLayerSpecs,
  extractManifestResourceMetadata,
  hasVisibleCleanupOrPaint,
  loadPreparedPageComposite,
  toUint8Array,
} from '@/lib/page-composite'
import { preparedPageKey, useProject } from '@/lib/queries'
import { detectImageMimeType } from '@/lib/sources'
import type { AdjacentPreviewSettings } from '@/lib/store'
import {
  commands,
  type CanvasPagePreparation,
  type EntityId,
  type Frame,
  type Page,
  type PageSummary,
} from '@koharu/bridge/protocol'

export interface AdjacentPageFrame {
  summary: PageSummary
  frame: Frame
  scale: number
}

export interface AdjacentPageFramesResult {
  prev: AdjacentPageFrame | null
  next: AdjacentPageFrame | null
  extraTopAllowance: number
  extraBottomAllowance: number
}

export interface AdjacentOverlapPreviewItem {
  id: string
  text: string
  direction: 'prev' | 'next'
  frame: Frame
}

export interface AdjacentPagePreviewOverlayProps {
  page: Page
  pages: PageSummary[]
  camera: Camera
  settings: AdjacentPreviewSettings
  dropTargetDirection?: 'prev' | 'next' | null
  overlapPreviews?: AdjacentOverlapPreviewItem[]
  onSwitchPage: (targetPageId: EntityId, pageSpaceYOffset: number) => void
}

const SPACED_PAGE_GAP = 28

/**
 * Computes camera-space frames for the immediately preceding and following pages
 * above (`y < 0`) and below (`y > page.size.height`) the active page, along with
 * extra vertical panning allowances for camera clamping.
 */
export function computeAdjacentPageFrames(
  activePage: Page,
  pages: PageSummary[],
  settings: AdjacentPreviewSettings,
): AdjacentPageFramesResult {
  const activeIndex = pages.findIndex((candidate) => candidate.id === activePage.id)
  if (
    !settings.enabled ||
    activeIndex < 0 ||
    activePage.size.width <= 0 ||
    activePage.size.height <= 0
  ) {
    return { prev: null, next: null, extraTopAllowance: 0, extraBottomAllowance: 0 }
  }

  const gap = settings.gapMode === 'seamless' ? 0 : SPACED_PAGE_GAP
  const prevSummary = pages[activeIndex - 1]
  const nextSummary = pages[activeIndex + 1]

  let prev: AdjacentPageFrame | null = null
  if (prevSummary && prevSummary.size.width > 0 && prevSummary.size.height > 0) {
    const scale = activePage.size.width / prevSummary.size.width
    const width = activePage.size.width
    const height = Math.max(1, Math.round(prevSummary.size.height * scale))
    const y = -gap - height
    if (y + height <= -gap) {
      prev = {
        summary: prevSummary,
        frame: { x: 0, y, width, height, angle_degrees: 0 },
        scale,
      }
    }
  }

  let next: AdjacentPageFrame | null = null
  if (nextSummary && nextSummary.size.width > 0 && nextSummary.size.height > 0) {
    const scale = activePage.size.width / nextSummary.size.width
    const width = activePage.size.width
    const height = Math.max(1, Math.round(nextSummary.size.height * scale))
    const y = activePage.size.height + gap
    if (y >= activePage.size.height + gap) {
      next = {
        summary: nextSummary,
        frame: { x: 0, y, width, height, angle_degrees: 0 },
        scale,
      }
    }
  }

  const extraTopAllowance = prev ? prev.frame.height + gap : 0
  const extraBottomAllowance = next ? next.frame.height + gap : 0

  return {
    prev,
    next,
    extraTopAllowance,
    extraBottomAllowance,
  }
}

export function AdjacentPagePreviewOverlay({
  page,
  pages,
  camera,
  settings,
  dropTargetDirection = null,
  overlapPreviews = [],
  onSwitchPage,
}: AdjacentPagePreviewOverlayProps) {
  const adjacent = useMemo(
    () => computeAdjacentPageFrames(page, pages, settings),
    [page, pages, settings],
  )
  const activeCssRect = useMemo(
    () =>
      cssFrame(
        { x: 0, y: 0, width: page.size.width, height: page.size.height, angle_degrees: 0 },
        camera,
      ),
    [camera, page.size.height, page.size.width],
  )

  const computedOverlaps = useMemo(() => {
    const out: AdjacentOverlapPreviewItem[] = [...overlapPreviews]
    const seen = new Set(out.map((item) => `${item.direction}:${item.id}`))
    const pushBoundary = (direction: 'prev' | 'next', targetSummary: PageSummary | undefined) => {
      if (!targetSummary || targetSummary.size.width <= 0 || targetSummary.size.height <= 0) return
      const scaleX = targetSummary.size.width / page.size.width
      for (const layer of page.layers) {
        if (!isTextLayer(layer)) continue
        const vis = effectiveLayerVisibility(page.layers, layer)
        if (!vis.visible || vis.opacity <= 0) continue
        if (seen.has(`${direction}:${layer.id}`)) continue
        const lf = layerFrame(layer)
        if (!lf || lf.width <= 0 || lf.height <= 0) continue
        const text =
          layer.content.translation?.text?.trim() || layer.content.source?.text?.trim() || ''
        if (!text) continue
        if (direction === 'prev' && lf.y < 0) {
          const w = Math.min(targetSummary.size.width, lf.width * scaleX)
          const h = Math.min(targetSummary.size.height, Math.max(16, -lf.y * scaleX))
          const x = Math.min(Math.max(0, lf.x * scaleX), Math.max(0, targetSummary.size.width - w))
          out.push({
            id: layer.id,
            text,
            direction: 'prev',
            frame: {
              x,
              y: Math.max(0, targetSummary.size.height - h),
              width: w,
              height: h,
              angle_degrees: lf.angle_degrees ?? 0,
            },
          })
        } else if (direction === 'next' && lf.y + lf.height > page.size.height) {
          const w = Math.min(targetSummary.size.width, lf.width * scaleX)
          const overflowH = lf.y < page.size.height ? lf.y + lf.height - page.size.height : lf.height
          const h = Math.min(targetSummary.size.height, Math.max(16, overflowH * scaleX))
          const x = Math.min(Math.max(0, lf.x * scaleX), Math.max(0, targetSummary.size.width - w))
          const y =
            lf.y > page.size.height
              ? Math.min(
                  Math.max(0, (lf.y - page.size.height) * scaleX),
                  Math.max(0, targetSummary.size.height - h),
                )
              : 0
          out.push({
            id: layer.id,
            text,
            direction: 'next',
            frame: { x, y, width: w, height: h, angle_degrees: lf.angle_degrees ?? 0 },
          })
        }
      }
    }
    pushBoundary('prev', adjacent.prev?.summary)
    pushBoundary('next', adjacent.next?.summary)
    return out
  }, [adjacent.next?.summary, adjacent.prev?.summary, overlapPreviews, page.layers, page.size.height, page.size.width])

  if (!settings.enabled || page.size.width <= 0 || page.size.height <= 0) return null

  return (
    <div
      data-testid='adjacent-page-preview-layer'
      className='pointer-events-none absolute inset-0 z-10 overflow-hidden'
    >
      {adjacent.prev && (
        <AdjacentPageCard
          key={adjacent.prev.summary.id}
          direction='prev'
          item={adjacent.prev}
          activeCssTop={activeCssRect.top}
          activeCssBottom={activeCssRect.top + activeCssRect.height}
          camera={camera}
          settings={settings}
          isDropTarget={dropTargetDirection === 'prev'}
          overlapItems={computedOverlaps.filter((item) => item.direction === 'prev')}
          onSwitchPage={onSwitchPage}
        />
      )}
      {adjacent.next && (
        <AdjacentPageCard
          key={adjacent.next.summary.id}
          direction='next'
          item={adjacent.next}
          activeCssTop={activeCssRect.top}
          activeCssBottom={activeCssRect.top + activeCssRect.height}
          camera={camera}
          settings={settings}
          isDropTarget={dropTargetDirection === 'next'}
          overlapItems={computedOverlaps.filter((item) => item.direction === 'next')}
          onSwitchPage={onSwitchPage}
        />
      )}
    </div>
  )
}

function AdjacentPageCard({
  direction,
  item,
  activeCssTop,
  activeCssBottom,
  camera,
  settings,
  isDropTarget,
  overlapItems,
  onSwitchPage,
}: {
  direction: 'prev' | 'next'
  item: AdjacentPageFrame
  activeCssTop: number
  activeCssBottom: number
  camera: Camera
  settings: AdjacentPreviewSettings
  isDropTarget: boolean
  overlapItems: AdjacentOverlapPreviewItem[]
  onSwitchPage: (targetPageId: EntityId, pageSpaceYOffset: number) => void
}) {
  const { t } = useTranslation()
  const { summary, frame } = item
  const queryClient = useQueryClient()
  const { data: project } = useProject()
  const projectRevision = project?.revision ?? null
  const currentUrlRef = useRef<string | null>(null)
  const [imageInfo, setImageInfo] = useState<{
    url: string
    source: 'highres' | 'thumbnail'
    hasCleanup: boolean
  } | null>(null)

  const prevSummaryStateRef = useRef<{
    id: EntityId
    layerCount: number
    sourceAsset: string | null
    projectRevision: number | null
  } | null>(null)
  useEffect(() => {
    const prev = prevSummaryStateRef.current
    const nextSourceAsset = summary.source_asset ?? null
    prevSummaryStateRef.current = {
      id: summary.id,
      layerCount: summary.layer_count,
      sourceAsset: nextSourceAsset,
      projectRevision,
    }
    if (
      prev &&
      prev.id === summary.id &&
      (prev.layerCount !== summary.layer_count ||
        prev.sourceAsset !== nextSourceAsset ||
        prev.projectRevision !== projectRevision)
    ) {
      void queryClient.invalidateQueries({ queryKey: preparedPageKey(summary.id) })
    }
  }, [projectRevision, queryClient, summary.id, summary.layer_count, summary.source_asset])

  const preparedQuery = useQuery<CanvasPagePreparation | null>({
    queryKey: preparedPageKey(summary.id),
    queryFn: async () => await call(commands.prepareCanvasPage, summary.id),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: (failureCount) => failureCount < 3,
    retryDelay: 1500,
  })
  const prepared = preparedQuery.data

  const preparedRevision = prepared?.revision ?? null
  const { signature: visualSignature, hasUnkeyedVisualLayer } = useMemo(
    () => buildVisualLayerSignature(prepared?.page),
    [prepared?.page],
  )
  const [knownCleanup, setKnownCleanup] = useState<{ pageId: EntityId; hasCleanup: boolean }>({
    pageId: summary.id,
    hasCleanup: false,
  })
  const hasCleanupFromPrepared = hasVisibleCleanupOrPaint(prepared?.page)
  useEffect(() => {
    if (!preparedQuery.isError && prepared !== undefined) {
      setKnownCleanup((prev) =>
        prev.pageId === summary.id && prev.hasCleanup === hasCleanupFromPrepared
          ? prev
          : { pageId: summary.id, hasCleanup: hasCleanupFromPrepared },
      )
    }
  }, [hasCleanupFromPrepared, prepared, preparedQuery.isError, summary.id])
  const rememberedCleanup = knownCleanup.pageId === summary.id ? knownCleanup.hasCleanup : false
  const hasCleanup = hasCleanupFromPrepared || rememberedCleanup
  const hasPreparedPage = Boolean(prepared?.page && preparedRevision != null)

  const manifestQuery = useQuery<{ bytes: Uint8Array; fingerprint: string } | null>({
    queryKey: ['adjacent-page-manifest', summary.id, preparedRevision],
    enabled: hasPreparedPage && !preparedQuery.isError,
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
    retry: (failureCount) => hasCleanup && failureCount < 3,
    retryDelay: 1500,
    queryFn: async () => {
      if (!prepared?.page || preparedRevision == null) return null
      const manifestRaw = await call(commands.getCanvasPageManifest, summary.id, preparedRevision)
      const manifestBytes = toUint8Array(manifestRaw as number[] | ArrayBuffer | null | undefined)
      if (!manifestBytes) {
        if (hasCleanup) {
          throw new Error('Manifest unavailable for cleaned page')
        }
        return null
      }
      const specs = collectVisualLayerSpecs(prepared.page)
      const expectedIds = specs
        .map((spec) => spec.imageId)
        .filter((id): id is string => Boolean(id))
      const meta = extractManifestResourceMetadata(manifestBytes, expectedIds)
      return { bytes: manifestBytes, fingerprint: meta.fingerprint }
    },
  })
  const manifestFingerprint = hasPreparedPage ? (manifestQuery.data?.fingerprint ?? null) : null
  const imageRevisionKey = hasUnkeyedVisualLayer ? preparedRevision : null
  const manifestReady =
    !hasPreparedPage ||
    manifestQuery.isError ||
    (manifestQuery.status !== 'pending' && !manifestQuery.isPlaceholderData)

  const artworkQueryKey = useMemo(
    () =>
      [
        'adjacent-page-image',
        summary.id,
        summary.source_asset ?? null,
        visualSignature,
        manifestFingerprint,
        imageRevisionKey,
      ] as const,
    [summary.id, summary.source_asset, visualSignature, manifestFingerprint, imageRevisionKey],
  )

  const artworkQuery = useQuery<{
    blob: Blob
    source: 'highres' | 'thumbnail'
    hasCleanup: boolean
  } | null>({
    queryKey: artworkQueryKey,
    enabled:
      preparedQuery.status === 'success' && !preparedQuery.isPlaceholderData && manifestReady,
    placeholderData: (previousData) => {
      if (hasCleanup && !(previousData?.source === 'highres' && previousData?.hasCleanup)) {
        return undefined
      }
      return previousData
    },
    retry: (failureCount) => hasCleanup && failureCount < 3,
    retryDelay: 1500,
    queryFn: async () => {
      if (preparedQuery.isError) {
        throw new Error('Prepared page request failed')
      }
      if (prepared?.page && prepared.revision != null) {
        if (manifestQuery.isError) {
          if (hasCleanup) {
            throw new Error('Manifest unavailable for cleaned page')
          }
        } else {
          try {
            const blob = await loadPreparedPageComposite(prepared, {
              manifestBytes: manifestQuery.data?.bytes ?? null,
            })
            if (blob) return { blob, source: 'highres', hasCleanup }
            if (hasCleanup) {
              throw new Error('Incomplete composite for cleaned page')
            }
          } catch (err) {
            if (hasCleanup) throw err
            // Fall back to thumbnail below
          }
        }
      }

      if (hasCleanup) {
        throw new Error('Prepared page unavailable for cleaned page')
      }

      try {
        const raw = await call(commands.getThumbnail, summary.id)
        const bytes = toUint8Array(raw as number[] | ArrayBuffer | null | undefined)
        if (!bytes) return null
        const mimeType = detectImageMimeType(bytes) ?? 'image/webp'
        return {
          blob: new Blob([new Uint8Array(bytes)], { type: mimeType }),
          source: 'thumbnail',
          hasCleanup: false,
        }
      } catch {
        return null
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  })
  const artworkResult = artworkQuery.data
  const prevErrorRevisionRef = useRef<number | null>(preparedRevision)
  useEffect(() => {
    if (!manifestReady) return
    const prevRev = prevErrorRevisionRef.current
    prevErrorRevisionRef.current = preparedRevision
    if (
      prevRev !== null &&
      prevRev !== preparedRevision &&
      hasCleanup &&
      (artworkQuery.isError || artworkQuery.failureCount > 0 || !artworkQuery.data)
    ) {
      void queryClient.resetQueries({ queryKey: artworkQueryKey })
    }
  }, [
    artworkQuery.data,
    artworkQuery.failureCount,
    artworkQuery.isError,
    artworkQueryKey,
    hasCleanup,
    manifestReady,
    preparedRevision,
    queryClient,
  ])

  const hasCompositeFailure =
    artworkQuery.isError ||
    artworkQuery.failureCount > 0 ||
    manifestQuery.isError ||
    manifestQuery.failureCount > 0 ||
    preparedQuery.isError ||
    preparedQuery.failureCount > 0

  useEffect(() => {
    if (
      hasCleanup &&
      hasCompositeFailure &&
      imageInfo &&
      !(imageInfo.source === 'highres' && imageInfo.hasCleanup)
    ) {
      currentUrlRef.current = null
      setImageInfo(null)
    }
  }, [hasCleanup, hasCompositeFailure, imageInfo])

  useEffect(() => {
    if (artworkResult === undefined) return
    if (
      artworkResult === null ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      currentUrlRef.current = null
      setImageInfo(null)
      return
    }

    let cancelled = false
    const nextUrl = URL.createObjectURL(artworkResult.blob)
    const nextSource = artworkResult.source
    const nextHasCleanup = artworkResult.hasCleanup

    const commit = () => {
      if (cancelled) {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(nextUrl)
        }
        return
      }
      currentUrlRef.current = nextUrl
      setImageInfo({ url: nextUrl, source: nextSource, hasCleanup: nextHasCleanup })
    }

    if (
      currentUrlRef.current &&
      typeof Image !== 'undefined' &&
      typeof HTMLImageElement !== 'undefined' &&
      typeof HTMLImageElement.prototype.decode === 'function'
    ) {
      const probe = new Image()
      probe.src = nextUrl
      void probe.decode().then(commit, commit)
    } else {
      commit()
    }

    return () => {
      cancelled = true
    }
  }, [artworkResult])

  const committedUrlRef = useRef<string | null>(null)
  useEffect(() => {
    const prevUrl = committedUrlRef.current
    const nextUrl = imageInfo?.url ?? null
    committedUrlRef.current = nextUrl
    if (prevUrl && prevUrl !== nextUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(prevUrl)
    }
  }, [imageInfo?.url])

  useEffect(() => {
    return () => {
      const urlToRevoke = committedUrlRef.current ?? currentUrlRef.current
      if (urlToRevoke && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(urlToRevoke)
      }
      committedUrlRef.current = null
      currentUrlRef.current = null
    }
  }, [])

  const pos = cssFrame(frame, camera)
  const textOverlays = useMemo(() => {
    if (!settings.showTextOverlay || !prepared?.page) return []
    const pageData = prepared.page
    return pageData.layers.flatMap((layer) => {
      if (!isTextLayer(layer)) return []
      const visibility = effectiveLayerVisibility(pageData.layers, layer)
      if (!visibility.visible || visibility.opacity <= 0) return []
      const translation = layer.content.translation?.text?.trim()
      const source = layer.content.source?.text?.trim()
      const text = translation || source || ''
      if (!text) return []
      const lFrame = layerFrame(layer)
      if (!lFrame || summary.size.width <= 0 || summary.size.height <= 0) return []
      return [
        {
          id: layer.id,
          text,
          isTranslated: Boolean(translation),
          frame: lFrame,
        },
      ]
    })
  }, [prepared?.page, settings.showTextOverlay, summary.size.height, summary.size.width])

  if (pos.width <= 0 || pos.height <= 0) return null
  if (direction === 'prev' && pos.top + pos.height > activeCssTop + 0.5) return null
  if (direction === 'next' && pos.top < activeCssBottom - 0.5) return null

  const seamless = settings.gapMode === 'seamless'

  return (
    <div
      data-testid={`adjacent-page-${direction}`}
      data-drop-target={isDropTarget ? 'true' : undefined}
      className={
        isDropTarget
          ? 'pointer-events-none absolute overflow-hidden rounded-none bg-primary/10 ring-2 ring-primary ring-offset-1 shadow-lg transition-shadow select-none'
          : seamless
            ? 'pointer-events-none absolute overflow-hidden rounded-none bg-muted/20 select-none'
            : 'pointer-events-none absolute overflow-hidden rounded-none bg-muted/25 ring-1 ring-border/70 shadow-sm select-none'
      }
      style={{
        left: pos.left,
        top: pos.top,
        width: pos.width,
        height: pos.height,
        borderRadius: 0,
      }}
    >
      <div className='pointer-events-none absolute inset-0' style={{ opacity: settings.opacity }}>
        {imageInfo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageInfo.url}
            alt={summary.label}
            draggable={false}
            data-preview-source={imageInfo.source}
            className='pointer-events-none size-full object-fill'
          />
        )}

        {textOverlays.map((itemLayer) => (
          <div
            key={itemLayer.id}
            data-testid={`adjacent-text-${itemLayer.id}`}
            className={
              itemLayer.isTranslated
                ? 'pointer-events-none absolute flex items-center justify-center overflow-hidden rounded-sm bg-white/90 px-1 py-0.5 text-center text-[10px] leading-tight text-black shadow-xs dark:bg-zinc-900/90 dark:text-white'
                : 'pointer-events-none absolute flex items-center justify-center overflow-hidden rounded-sm border border-dashed border-amber-500/70 bg-white/80 px-1 py-0.5 text-center text-[10px] leading-tight text-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-200'
            }
            style={{
              left: `${(itemLayer.frame.x / summary.size.width) * 100}%`,
              top: `${(itemLayer.frame.y / summary.size.height) * 100}%`,
              width: `${(itemLayer.frame.width / summary.size.width) * 100}%`,
              height: `${(itemLayer.frame.height / summary.size.height) * 100}%`,
              transform: itemLayer.frame.angle_degrees
                ? `rotate(${itemLayer.frame.angle_degrees}deg)`
                : undefined,
              transformOrigin: '50% 50%',
            }}
          >
            <span className='line-clamp-4 break-words'>{itemLayer.text}</span>
          </div>
        ))}

        {overlapItems.map((overlap) => (
          <div
            key={`overlap-${overlap.id}`}
            data-overlap-preview={overlap.id}
            className='pointer-events-none absolute flex items-center justify-center overflow-hidden rounded-sm border border-dashed border-primary bg-primary/20 px-1 py-0.5 text-center text-[10px] leading-tight font-medium text-foreground shadow-xs'
            style={{
              left: `${(overlap.frame.x / summary.size.width) * 100}%`,
              top: `${(overlap.frame.y / summary.size.height) * 100}%`,
              width: `${(overlap.frame.width / summary.size.width) * 100}%`,
              height: `${(overlap.frame.height / summary.size.height) * 100}%`,
              transform: overlap.frame.angle_degrees
                ? `rotate(${overlap.frame.angle_degrees}deg)`
                : undefined,
              transformOrigin: '50% 50%',
            }}
          >
            <span className='line-clamp-4 break-words'>{overlap.text}</span>
          </div>
        ))}
      </div>

      {isDropTarget && (
        <div
          data-testid={`adjacent-drop-badge-${direction}`}
          className='pointer-events-none absolute inset-x-0 top-1/2 z-30 flex -translate-y-1/2 justify-center px-2'
        >
          <span className='rounded-md border border-primary/70 bg-primary px-3 py-1 text-[11px] font-semibold text-primary-foreground shadow-md'>
            {t('canvas.dropToMoveToPage', {
              label: summary.label,
              defaultValue: 'Drop to move to {{label}}',
            })}
          </span>
        </div>
      )}

      <button
        type='button'
        data-canvas-control
        data-testid={`switch-adjacent-${direction}`}
        title={t('canvas.switchToPage', {
          label: summary.label,
          defaultValue: 'Switch to {{label}}',
        })}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onSwitchPage(summary.id, frame.y)
        }}
        className={`pointer-events-auto absolute left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-md border border-border/80 bg-popover/90 px-2.5 py-0.5 text-[10px] font-medium text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-accent ${direction === 'prev' ? 'bottom-2' : 'top-2'}`}
      >
        {direction === 'prev' ? (
          <ArrowUp className='size-3 text-primary' />
        ) : (
          <ArrowDown className='size-3 text-primary' />
        )}
        <span className='max-w-36 truncate'>{summary.label}</span>
      </button>
    </div>
  )
}
