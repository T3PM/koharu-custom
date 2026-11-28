import { describe, expect, it, vi } from 'vitest'

import {
  SourceError,
  detectImageMimeType,
  downloadChapters,
  parseImageDimensions,
  type DownloadProgress,
  type SourceChapter,
  type SourceConnector,
  type SourcePage,
} from '@/lib/sources'
import {
  createFixtureConnector,
  createFixtureJpegBytes,
  createFixturePngBytes,
  createFixtureWebpBytes,
} from '@/lib/sources/connectors/fixture'

describe('sources downloader and image validation', () => {
  it('detects PNG, JPEG, and WebP magic bytes and parses exact image dimensions', () => {
    const png = createFixturePngBytes(120, 180)
    const jpeg = createFixtureJpegBytes(320, 480)
    const webp = createFixtureWebpBytes(640, 960)

    expect(detectImageMimeType(png)).toBe('image/png')
    expect(parseImageDimensions(png)).toEqual({ width: 120, height: 180 })

    expect(detectImageMimeType(jpeg)).toBe('image/jpeg')
    expect(parseImageDimensions(jpeg)).toEqual({ width: 320, height: 480 })

    expect(detectImageMimeType(webp)).toBe('image/webp')
    expect(parseImageDimensions(webp)).toEqual({ width: 640, height: 960 })

    expect(detectImageMimeType(new Uint8Array())).toBeNull()
    expect(detectImageMimeType(new TextEncoder().encode('<html>Not an image</html>'))).toBeNull()
  })

  it('rejects empty chapter selection and chapters with zero pages', async () => {
    const connector = createFixtureConnector()
    await expect(
      downloadChapters({ connector, chapters: [] }),
    ).rejects.toMatchObject({ code: 'EMPTY_SELECTION' })

    const emptyPagesConnector = createFixtureConnector({ failMode: 'empty-pages' })
    const chapters = await emptyPagesConnector.listChapters('fixture-koharu-chronicles')
    await expect(
      downloadChapters({ connector: emptyPagesConnector, chapters: [chapters[0]!] }),
    ).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
  })

  it('enforces bounded concurrency, deterministic ordering, and progress callbacks', async () => {
    const png = createFixturePngBytes(10, 10)
    const jpeg = createFixtureJpegBytes(10, 10)
    const webp = createFixtureWebpBytes(10, 10)

    const deferredByUrl = new Map<string, PromiseWithResolvers<Uint8Array>>()
    let activeFetches = 0
    let peakConcurrency = 0

    const chapters: SourceChapter[] = [
      { id: 'c1', mangaId: 'm1', sourceId: 'mock', chapterNumber: '1', language: 'en' },
      { id: 'c2', mangaId: 'm1', sourceId: 'mock', chapterNumber: '2', language: 'en' },
    ]

    const connector: SourceConnector = {
      id: 'mock',
      name: 'Mock',
      baseUrl: 'https://mock.example.com',
      capabilities: { supportsSearch: true, supportsPopular: true },
      listPopular: async () => [],
      searchManga: async () => [],
      listChapters: async () => chapters,
      fetchChapterPages: async (chapterId) => {
        if (chapterId === 'c1') {
          return [
            { index: 1, url: 'https://mock.example.com/c1/2.jpg' },
            { index: 0, url: 'https://mock.example.com/c1/1.png' },
            { index: 2, url: 'https://mock.example.com/c1/3.webp' },
          ]
        }
        return [
          { index: 0, url: 'https://mock.example.com/c2/1.png' },
          { index: 1, url: 'https://mock.example.com/c2/2.jpg' },
        ]
      },
      fetchImageBytes: async (page: SourcePage) => {
        activeFetches += 1
        peakConcurrency = Math.max(peakConcurrency, activeFetches)
        const d = Promise.withResolvers<Uint8Array>()
        deferredByUrl.set(page.url, d)
        try {
          return await d.promise
        } finally {
          activeFetches -= 1
        }
      },
    }

    const progressEvents: DownloadProgress[] = []
    const downloadPromise = downloadChapters({
      connector,
      chapters,
      concurrency: 2,
      onProgress: (p) => progressEvents.push(p),
    })

    // Wait for first batch (concurrency = 2)
    await vi.waitFor(() => expect(deferredByUrl.size).toBe(2))
    expect(peakConcurrency).toBe(2)

    // Resolve out-of-order: page 2 before page 1
    deferredByUrl.get('https://mock.example.com/c1/2.jpg')!.resolve(jpeg)
    await vi.waitFor(() => expect(deferredByUrl.size).toBe(3))
    deferredByUrl.get('https://mock.example.com/c1/3.webp')!.resolve(webp)
    await vi.waitFor(() => expect(deferredByUrl.size).toBe(4))
    deferredByUrl.get('https://mock.example.com/c1/1.png')!.resolve(png)
    await vi.waitFor(() => expect(deferredByUrl.size).toBe(5))
    deferredByUrl.get('https://mock.example.com/c2/2.jpg')!.resolve(jpeg)
    deferredByUrl.get('https://mock.example.com/c2/1.png')!.resolve(png)

    const result = await downloadPromise
    expect(peakConcurrency).toBeLessThanOrEqual(2)
    expect(result).toHaveLength(2)
    expect(result[0]!.pages.map((p) => p.filename)).toEqual(['001.png', '002.jpg', '003.webp'])
    expect(result[1]!.pages.map((p) => p.filename)).toEqual(['001.png', '002.jpg'])

    const finalProgress = progressEvents.at(-1)!
    expect(finalProgress).toMatchObject({
      phase: 'downloading',
      completedChapters: 2,
      totalChapters: 2,
      completedPages: 5,
      totalPages: 5,
    })
  })

  it('rejects corrupted non-image payloads without retrying and retries transient 5xx failures', async () => {
    const corruptedConnector = createFixtureConnector({ failMode: 'corrupted-image' })
    const chapters = await corruptedConnector.listChapters('fixture-koharu-chronicles')
    await expect(
      downloadChapters({ connector: corruptedConnector, chapters: [chapters[0]!], maxRetries: 2 }),
    ).rejects.toMatchObject({ code: 'INVALID_IMAGE' })

    const png = createFixturePngBytes(4, 4)
    let attempts = 0
    const flakyConnector: SourceConnector = {
      ...createFixtureConnector(),
      fetchImageBytes: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new SourceError('HTTP_ERROR', 'Temporary 503', { status: 503 })
        }
        return png
      },
    }

    const downloaded = await downloadChapters({
      connector: flakyConnector,
      chapters: [chapters[0]!],
      concurrency: 1,
      maxRetries: 2,
    })
    expect(attempts).toBe(3) // 1 failed + 1 retry on page 0 + 1 on page 1
    expect(downloaded[0]!.pages).toHaveLength(2)
  })

  it('aborts cleanly before start and mid-flight when AbortSignal fires', async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    const fixture = createFixtureConnector()
    const chapters = await fixture.listChapters('fixture-koharu-chronicles')

    await expect(
      downloadChapters({ connector: fixture, chapters: [chapters[0]!], signal: preAborted.signal }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })

    const midController = new AbortController()
    const slowConnector: SourceConnector = {
      ...fixture,
      fetchImageBytes: (_page, signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new SourceError('CANCELLED', 'Aborted')),
            { once: true },
          )
          midController.abort()
        }),
    }

    await expect(
      downloadChapters({
        connector: slowConnector,
        chapters: [chapters[0]!],
        signal: midController.signal,
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })
})
