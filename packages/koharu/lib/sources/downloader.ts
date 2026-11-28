import { waitWithSignal } from './security'
import {
  SourceError,
  isSourceError,
  type DownloadChaptersOptions,
  type DownloadedChapter,
  type DownloadedPage,
  type SourceChapter,
  type SourcePage,
  type SupportedImageMimeType,
} from './types'

const DEFAULT_CONCURRENCY = 3
const MAX_CONCURRENCY = 6
const DEFAULT_MAX_RETRIES = 2

export function detectImageMimeType(bytes: Uint8Array): SupportedImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }

  return null
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  )
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  )
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null
  // IHDR chunk marker at offset 12
  if (
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null
  }
  const width = readUint32BE(bytes, 16)
  const height = readUint32BE(bytes, 20)
  return width > 0 && height > 0 ? { width, height } : null
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  )
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4) return null
  let offset = 2
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.length) break
    const marker = bytes[offset]!
    offset += 1
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue
    }
    if (offset + 2 > bytes.length) break
    const segmentLength = readUint16BE(bytes, offset)
    if (segmentLength < 2) break
    if (isJpegSofMarker(marker)) {
      if (offset + 7 > bytes.length) return null
      const height = readUint16BE(bytes, offset + 3)
      const width = readUint16BE(bytes, offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }
    offset += segmentLength
  }
  return null
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 16) return null
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
  if (chunk === 'VP8 ') {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null
    }
    const width = readUint16LE(bytes, 26) & 0x3fff
    const height = readUint16LE(bytes, 28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null
    const bits = readUint32LE(bytes, 21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8X') {
    if (bytes.length < 30) return null
    const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1
    const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

export function parseImageDimensions(
  bytes: Uint8Array,
  mimeType?: SupportedImageMimeType | null,
): { width: number; height: number } | null {
  const detected = mimeType ?? detectImageMimeType(bytes)
  if (!detected) return null
  switch (detected) {
    case 'image/png':
      return parsePngDimensions(bytes)
    case 'image/jpeg':
      return parseJpegDimensions(bytes)
    case 'image/webp':
      return parseWebpDimensions(bytes)
  }
}

function extensionForMimeType(mimeType: SupportedImageMimeType): string {
  switch (mimeType) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
  }
}

function isTransientError(error: unknown): boolean {
  if (!isSourceError(error)) return false
  if (
    error.code === 'RATE_LIMITED' ||
    error.code === 'TIMEOUT' ||
    error.code === 'SOURCE_UNREACHABLE'
  ) {
    return true
  }
  return error.code === 'HTTP_ERROR' && error.status !== undefined && error.status >= 500
}

function assertNotAborted(signal?: AbortSignal, sourceId?: string): void {
  if (signal?.aborted) {
    throw new SourceError('CANCELLED', 'Download was cancelled.', { sourceId })
  }
}

async function fetchPageWithRetry(
  fetchBytesFn: (page: SourcePage, signal?: AbortSignal) => Promise<Uint8Array>,
  page: SourcePage,
  maxRetries: number,
  sourceId: string,
  signal?: AbortSignal,
): Promise<DownloadedPage> {
  let attempt = 0
  while (true) {
    assertNotAborted(signal, sourceId)
    try {
      const bytes = await fetchBytesFn(page, signal)
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new SourceError('INVALID_IMAGE', `Page ${page.index + 1} returned empty bytes.`, {
          sourceId,
        })
      }
      const mimeType = detectImageMimeType(bytes)
      if (!mimeType) {
        throw new SourceError(
          'INVALID_IMAGE',
          `Page ${page.index + 1} payload is not a valid PNG, JPEG, or WebP image.`,
          { sourceId },
        )
      }
      const ext = extensionForMimeType(mimeType)
      const filename = `${String(page.index + 1).padStart(3, '0')}.${ext}`
      return {
        index: page.index,
        filename,
        mimeType,
        bytes,
      }
    } catch (error) {
      if (isSourceError(error) && error.code === 'CANCELLED') {
        throw error
      }
      if (signal?.aborted) {
        throw new SourceError('CANCELLED', 'Download was cancelled.', { sourceId, cause: error })
      }
      if (attempt < maxRetries && isTransientError(error)) {
        attempt += 1
        const delayMs =
          isSourceError(error) && error.retryAfterMs !== undefined
            ? Math.min(5000, Math.max(0, error.retryAfterMs))
            : Math.min(1000, 150 * attempt)
        await waitWithSignal(delayMs, signal)
        continue
      }
      if (isSourceError(error)) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new SourceError('SOURCE_UNREACHABLE', detail, { sourceId, cause: error })
    }
  }
}

export async function downloadChapters(
  options: DownloadChaptersOptions,
): Promise<DownloadedChapter[]> {
  const { connector, chapters, onProgress, signal } = options
  assertNotAborted(signal, connector.id)

  if (chapters.length === 0) {
    throw new SourceError('EMPTY_SELECTION', 'Select at least one chapter to download.', {
      sourceId: connector.id,
    })
  }

  const concurrency = Math.max(
    1,
    Math.min(MAX_CONCURRENCY, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY)),
  )
  const maxRetries = Math.max(0, Math.min(5, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES)))

  const resolvedChapters: Array<{ chapter: SourceChapter; pages: SourcePage[] }> = []
  let totalPages = 0

  for (let i = 0; i < chapters.length; i += 1) {
    assertNotAborted(signal, connector.id)
    const chapter = chapters[i]!
    onProgress?.({
      phase: 'resolving-pages',
      completedChapters: i,
      totalChapters: chapters.length,
      completedPages: 0,
      totalPages,
      currentChapterId: chapter.id,
    })

    const rawPages = await connector.fetchChapterPages(chapter.id, signal)
    if (!Array.isArray(rawPages) || rawPages.length === 0) {
      throw new SourceError(
        'EMPTY_RESPONSE',
        `Chapter ${chapter.chapterNumber} returned no downloadable pages.`,
        { sourceId: connector.id },
      )
    }

    const sortedPages = [...rawPages]
      .sort((a, b) => a.index - b.index)
      .map((page, position) => ({
        ...page,
        index: position,
      }))

    totalPages += sortedPages.length
    resolvedChapters.push({ chapter, pages: sortedPages })
  }

  onProgress?.({
    phase: 'downloading',
    completedChapters: 0,
    totalChapters: chapters.length,
    completedPages: 0,
    totalPages,
  })

  interface PageTask {
    chapterIdx: number
    pageIdx: number
    chapterId: string
    page: SourcePage
  }

  const tasks: PageTask[] = []
  const chapterResults: Array<Array<DownloadedPage | undefined>> = resolvedChapters.map((entry) =>
    Array.from({ length: entry.pages.length }, () => undefined),
  )
  const chapterRemainingCounts = resolvedChapters.map((entry) => entry.pages.length)

  for (let chapterIdx = 0; chapterIdx < resolvedChapters.length; chapterIdx += 1) {
    const entry = resolvedChapters[chapterIdx]!
    for (let pageIdx = 0; pageIdx < entry.pages.length; pageIdx += 1) {
      tasks.push({
        chapterIdx,
        pageIdx,
        chapterId: entry.chapter.id,
        page: entry.pages[pageIdx]!,
      })
    }
  }

  let nextTaskIndex = 0
  let completedPages = 0
  let completedChapters = 0
  let firstError: unknown = null

  const batchController = new AbortController()
  const onExternalAbort = () => batchController.abort()
  if (signal?.aborted) {
    batchController.abort()
  } else if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const workerCount = Math.min(concurrency, tasks.length)
  const runWorker = async () => {
    while (true) {
      if (signal?.aborted) {
        throw new SourceError('CANCELLED', 'Download was cancelled.', { sourceId: connector.id })
      }
      if (batchController.signal.aborted) {
        return
      }
      const currentIndex = nextTaskIndex
      if (currentIndex >= tasks.length) return
      nextTaskIndex += 1

      const task = tasks[currentIndex]!
      try {
        const downloaded = await fetchPageWithRetry(
          (page, reqSignal) => connector.fetchImageBytes(page, reqSignal),
          task.page,
          maxRetries,
          connector.id,
          batchController.signal,
        )

        chapterResults[task.chapterIdx]![task.pageIdx] = downloaded
        completedPages += 1
        chapterRemainingCounts[task.chapterIdx]! -= 1
        if (chapterRemainingCounts[task.chapterIdx] === 0) {
          completedChapters += 1
        }

        if (!batchController.signal.aborted) {
          onProgress?.({
            phase: 'downloading',
            completedChapters,
            totalChapters: chapters.length,
            completedPages,
            totalPages,
            currentChapterId: task.chapterId,
            currentPageIndex: task.pageIdx,
          })
        }
      } catch (error) {
        if (signal?.aborted) {
          if (firstError === null) {
            firstError = new SourceError('CANCELLED', 'Download was cancelled.', {
              sourceId: connector.id,
              cause: error,
            })
          }
          batchController.abort()
          throw firstError
        }
        if (isSourceError(error) && error.code === 'CANCELLED' && firstError !== null) {
          return
        }
        if (firstError === null) {
          firstError = error
        }
        batchController.abort()
        throw error
      }
    }
  }

  try {
    const settled = await Promise.allSettled(
      Array.from({ length: workerCount }, () => runWorker()),
    )
    if (signal?.aborted) {
      throw new SourceError('CANCELLED', 'Download was cancelled.', { sourceId: connector.id })
    }
    if (firstError !== null) {
      throw firstError
    }
    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        throw outcome.reason
      }
    }
  } finally {
    signal?.removeEventListener('abort', onExternalAbort)
  }

  return resolvedChapters.map((entry, chapterIdx) => ({
    chapter: entry.chapter,
    pages: chapterResults[chapterIdx]!.filter((item): item is DownloadedPage => item !== undefined),
  }))
}
