import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createGenericJsonConnector,
  createMangaDexConnector,
} from '@/lib/sources'
import {
  createFixtureConnector,
  createFixturePngBytes,
} from '@/lib/sources/connectors/fixture'

function jsonResponse(data: unknown, init?: { status?: number; url?: string; headers?: Record<string, string> }) {
  const status = init?.status ?? 200
  return {
    ok: status >= 200 && status < 300,
    status,
    url: init?.url ?? 'https://api.mangadex.org/',
    headers: new Headers(init?.headers),
    json: async () => data,
    text: async () => JSON.stringify(data),
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response
}

describe('source connectors', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe('MangaDexConnector', () => {
    it('maps popular and searched manga including author, altTitles, and coverUrl', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          result: 'ok',
          data: [
            {
              id: 'manga-1',
              attributes: {
                title: { en: 'Frieren', ja: '葬送のフリーレン' },
                altTitles: [{ ja: '葬送のフリーレン' }],
                description: { en: 'Elven mage journey.' },
                availableTranslatedLanguages: ['en', 'ja'],
              },
              relationships: [
                { type: 'author', attributes: { name: 'Kanehito Yamada' } },
                { type: 'cover_art', attributes: { fileName: 'cover-abc.jpg' } },
              ],
            },
          ],
        }),
      )
      globalThis.fetch = fetchMock

      const md = createMangaDexConnector()
      const popular = await md.listPopular()
      expect(popular).toEqual([
        {
          id: 'manga-1',
          sourceId: 'mangadex',
          title: 'Frieren',
          altTitles: ['葬送のフリーレン'],
          author: 'Kanehito Yamada',
          coverUrl: 'https://uploads.mangadex.org/covers/manga-1/cover-abc.jpg.512.jpg',
          description: 'Elven mage journey.',
          languages: ['en', 'ja'],
        },
      ])

      await md.searchManga('  frieren  ')
      expect(fetchMock.mock.calls[1]![0]).toContain('title=frieren')
    })

    it('paginates chapter feeds and skips unreadable external-only chapters', async () => {
      const page1Items = Array.from({ length: 100 }, (_, i) => ({
        id: `ch-${i + 1}`,
        attributes: {
          chapter: String(i + 1),
          translatedLanguage: 'en',
          pages: 12,
        },
      }))
      const page2Items = [
        {
          id: 'ch-external',
          attributes: {
            chapter: '101',
            translatedLanguage: 'en',
            pages: 0,
            externalUrl: 'https://external.example.com/101',
          },
        },
        {
          id: 'ch-102',
          attributes: {
            chapter: '102',
            volume: '11',
            title: 'Finale',
            translatedLanguage: 'ja',
            pages: 20,
            publishAt: '2026-01-01T00:00:00Z',
          },
        },
      ]

      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ result: 'ok', data: page1Items, total: 102 }))
        .mockResolvedValueOnce(jsonResponse({ result: 'ok', data: page2Items, total: 102 }))

      const md = createMangaDexConnector()
      const chapters = await md.listChapters('manga-1')
      expect(chapters).toHaveLength(101)
      expect(chapters.find((c) => c.id === 'ch-external')).toBeUndefined()
      expect(chapters[100]).toMatchObject({
        id: 'ch-102',
        chapterNumber: '102',
        volume: '11',
        title: 'Finale',
        language: 'ja',
      })
    })

    it('resolves at-home pages, rejects SSRF baseUrl, and handles empty page lists', async () => {
      const md = createMangaDexConnector()

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({
          result: 'ok',
          baseUrl: 'https://uploads-node.mangadex.org',
          chapter: {
            hash: 'hash123',
            data: ['01.png', '02.jpg'],
            dataSaver: [],
          },
        }),
      )

      const pages = await md.fetchChapterPages('ch-1')
      expect(pages).toEqual([
        { index: 0, url: 'https://uploads-node.mangadex.org/data/hash123/01.png' },
        { index: 1, url: 'https://uploads-node.mangadex.org/data/hash123/02.jpg' },
      ])

      // SSRF baseUrl returned by compromised at-home payload
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({
          result: 'ok',
          baseUrl: 'http://169.254.169.254',
          chapter: { hash: 'h', data: ['1.png'] },
        }),
      )
      await expect(md.fetchChapterPages('ch-ssrf')).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

      // Empty pages
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({
          result: 'ok',
          baseUrl: 'https://uploads-node.mangadex.org',
          chapter: { hash: 'h', data: [], dataSaver: [] },
        }),
      )
      await expect(md.fetchChapterPages('ch-empty')).rejects.toMatchObject({
        code: 'EMPTY_RESPONSE',
      })
    })

    it('retries polite 429 and surfaces HTTP 5xx, malformed JSON, and AbortSignal cancellation', async () => {
      const md = createMangaDexConnector()

      // 429 with 0s retry-after succeeds on retry
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({}, { status: 429, headers: { 'Retry-After': '0' } }),
        )
        .mockResolvedValueOnce(jsonResponse({ result: 'ok', data: [] }))

      await expect(md.listPopular()).resolves.toEqual([])

      // 500 error
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({ error: 'internal failure' }, { status: 500 }),
      )
      await expect(md.listPopular()).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 500 })

      // Malformed JSON body
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: 'https://api.mangadex.org/manga',
        headers: new Headers(),
        json: async () => {
          throw new SyntaxError('Unexpected token')
        },
      } as unknown as Response)
      await expect(md.listPopular()).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })

      // Pre-aborted signal
      const controller = new AbortController()
      controller.abort()
      await expect(md.listPopular(controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' })
    })
  })

  describe('GenericJsonConnector', () => {
    it('reads static .json catalog, filters search locally, and resolves inline chapters/pages', async () => {
      const pngBytes = createFixturePngBytes(4, 4)
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === 'https://catalog.example.com/catalog.json') {
          return jsonResponse(
            {
              manga: [
                {
                  id: 'alpha',
                  title: 'Alpha Quest',
                  author: 'Mina',
                  coverUrl: './covers/alpha.png',
                  chapters: [
                    {
                      id: 'alpha-1',
                      chapterNumber: '1',
                      pages: ['./pages/1.png'],
                    },
                  ],
                },
                {
                  id: 'beta',
                  title: 'Beta Horizon',
                  altTitles: ['ベータ'],
                },
              ],
            },
            { url },
          )
        }
        return {
          ok: true,
          status: 200,
          url,
          headers: new Headers(),
          arrayBuffer: async () => pngBytes.slice().buffer,
        } as unknown as Response
      })

      const connector = createGenericJsonConnector({
        id: 'custom-static',
        name: 'Static Catalog',
        baseUrl: 'https://catalog.example.com/catalog.json',
      })

      const matches = await connector.searchManga('alpha')
      expect(matches).toHaveLength(1)
      expect(matches[0]).toMatchObject({
        id: 'alpha',
        coverUrl: 'https://catalog.example.com/covers/alpha.png',
      })

      const chapters = await connector.listChapters('alpha')
      expect(chapters).toHaveLength(1)
      const pages = await connector.fetchChapterPages('alpha-1')
      expect(pages[0]!.url).toBe('https://catalog.example.com/pages/1.png')

      const bytes = await connector.fetchImageBytes(pages[0]!)
      expect(bytes).toEqual(pngBytes)
    })

    it('rejects malformed catalog payloads and SSRF URLs inside catalog entries', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse({ items: [] }, { url: 'https://bad.example.com/catalog.json' }),
      )
      const connector = createGenericJsonConnector({
        id: 'bad',
        name: 'Bad',
        baseUrl: 'https://bad.example.com/catalog.json',
      })
      await expect(connector.listPopular()).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        jsonResponse(
          {
            manga: [
              {
                id: 'ssrf',
                title: 'SSRF',
                coverUrl: 'http://127.0.0.1:8080/secret.png',
              },
            ],
          },
          { url: 'https://bad.example.com/catalog.json' },
        ),
      )
      await expect(connector.listPopular()).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
    })
  })

  describe('FixtureConnector', () => {
    it('supports offline search/chapters/pages and simulates configurable failure modes', async () => {
      const ok = createFixtureConnector()
      const results = await ok.searchManga('koharu')
      expect(results).toHaveLength(1)
      const chapters = await ok.listChapters(results[0]!.id)
      expect(chapters).toHaveLength(2)
      const pages = await ok.fetchChapterPages(chapters[0]!.id)
      expect(pages).toHaveLength(2)
      const bytes = await ok.fetchImageBytes(pages[0]!)
      expect(bytes.length).toBeGreaterThan(20)

      await expect(
        createFixtureConnector({ failMode: 'http-500' }).listPopular(),
      ).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 500 })

      await expect(
        createFixtureConnector({ failMode: 'network' }).listPopular(),
      ).rejects.toMatchObject({ code: 'SOURCE_UNREACHABLE' })

      await expect(
        createFixtureConnector({ failMode: 'rate-limit' }).listPopular(),
      ).rejects.toMatchObject({ code: 'RATE_LIMITED' })

      await expect(
        createFixtureConnector({ failMode: 'malformed-json' }).listPopular(),
      ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })
    })
  })
})
