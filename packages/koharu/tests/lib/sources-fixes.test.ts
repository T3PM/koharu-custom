import { createRequire } from 'node:module'
import path from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import {
  MANGADEX_PROXY_STORAGE_KEY,
  SourceError,
  createGenericJsonConnector,
  createMangaDexConnector,
  createSourceRegistry,
  importChaptersIntoKoharu,
  isLoopbackUrl,
  loadMangaDexProxyUrl,
  localProjectBackend,
  saveMangaDexProxyUrl,
} from '@/lib/sources'
import { createFixturePngBytes } from '@/lib/sources/connectors/fixture'
import { commands } from '@koharu/bridge/protocol'
import { pagesKey, projectKey, queryClient } from '@/lib/queries'

const require = createRequire(import.meta.url)

describe('sources & local project targeted fixes', () => {
  beforeEach(() => {
    localProjectBackend.reset()
    queryClient.clear()
    saveMangaDexProxyUrl(null)
  })

  it('redacts &key= query params on SourceError messages', () => {
    const err = new SourceError(
      'HTTP_ERROR',
      'GET https://example.com/feed.json?foo=1&key=supersecret&bar=2 failed',
    )
    expect(err.message).not.toContain('supersecret')
    expect(err.message).toContain('key=[REDACTED]')
  })

  it('recognizes loopback URLs via isLoopbackUrl including IPv6 and 127.0.0.2', () => {
    expect(isLoopbackUrl('http://127.0.0.1:8787/proxy')).toBe(true)
    expect(isLoopbackUrl('http://127.0.0.2:8080/')).toBe(true)
    expect(isLoopbackUrl('http://localhost:3000/feed.json')).toBe(true)
    expect(isLoopbackUrl('http://api.localhost/feed.json')).toBe(true)
    expect(isLoopbackUrl('http://[::1]:8787/')).toBe(true)
    expect(isLoopbackUrl('https://api.mangadex.org')).toBe(false)
    expect(isLoopbackUrl('not-a-url')).toBe(false)
  })

  it('handles .json URLs with query strings and refreshes inline chapters without stale cache', async () => {
    let fetchCount = 0
    const origFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      fetchCount += 1
      return new Response(
        JSON.stringify({
          manga: [
            {
              id: 'm1',
              title: 'Feed Title',
              chapters:
                fetchCount === 1
                  ? [{ id: 'c1', chapterNumber: '1', language: 'en', pages: ['https://cdn.example.com/1.png'] }]
                  : [
                      { id: 'c1', chapterNumber: '1', language: 'en', pages: ['https://cdn.example.com/1.png'] },
                      { id: 'c2', chapterNumber: '2', language: 'en', pages: ['https://cdn.example.com/2.png'] },
                    ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const connector = createGenericJsonConnector({
        id: 'signed-feed',
        name: 'Signed Feed',
        baseUrl: 'https://feeds.example.com/catalog.json?token=abc',
      })
      const popular = await connector.listPopular()
      expect(popular).toHaveLength(1)

      const chapters = await connector.listChapters('m1')
      expect(chapters.map((c) => c.id)).toEqual(['c1', 'c2'])
      expect(fetchCount).toBe(2)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('supports MangaDex custom proxy URL with allowLocalhost and persists proxy setting', async () => {
    const registry = createSourceRegistry({ persist: true })
    expect(registry.getConnector('mangadex').capabilities.supportsCustomBaseUrl).toBe(true)

    registry.setMangaDexProxyUrl('http://127.0.0.1:8787/mangadex')
    expect(loadMangaDexProxyUrl()).toBe('http://127.0.0.1:8787/mangadex')
    expect(window.localStorage.getItem(MANGADEX_PROXY_STORAGE_KEY)).toBe(
      'http://127.0.0.1:8787/mangadex',
    )

    const connector = createMangaDexConnector({
      baseUrl: 'http://127.0.0.1:8787/mangadex',
      allowLocalhost: true,
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/at-home/server/')) {
        return new Response(
          JSON.stringify({
            result: 'ok',
            baseUrl: 'http://127.0.0.1:8787/img',
            chapter: { hash: 'h1', data: ['001.png'], dataSaver: ['001.png'] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch

    try {
      const pages = await connector.fetchChapterPages('ch-1')
      expect(pages[0]?.url).toBe('http://127.0.0.1:8787/img/data/h1/001.png')
    } finally {
      globalThis.fetch = origFetch
    }

    registry.setMangaDexProxyUrl(null)
    expect(loadMangaDexProxyUrl()).toBeNull()
  })

  it('auto-suffixes CJK / duplicate-name custom sources with distinct URLs', async () => {
    const registry = createSourceRegistry({ persist: false })
    const a = await registry.addCustomSource({
      name: '日本語ソース',
      baseUrl: 'https://a.example.org/feed.json',
      verifyReachable: false,
    })
    const b = await registry.addCustomSource({
      name: '日本語ソース',
      baseUrl: 'https://b.example.org/feed.json',
      verifyReachable: false,
    })
    expect(a.id).not.toBe(b.id)
    expect(b.id).toMatch(/-2$/)
  })

  it('localProjectBackend isolates non-local commands, distinguishes seeded placeholders, and returns importedPageIds', async () => {
    expect(localProjectBackend.handlesCommand(commands.listProjects)).toBe(false)
    expect(localProjectBackend.handlesCommand(commands.openProject, ['/native/book.khrproj'])).toBe(false)
    expect(localProjectBackend.handlesCommand(commands.deleteProject, ['/native/book.khrproj'])).toBe(false)

    // Seeded placeholder returns null for getPageImageBytes
    localProjectBackend.seedActiveProject(
      { name: 'Seeded', path: 'local://seeded', revision: 1, active_page: 'p-seed' },
      [
        {
          id: 'p-seed',
          label: '001.png',
          size: { width: 100, height: 100 },
          source_asset: 'local-asset://p-seed/page.png',
          chapter: 'Ch. 1',
        },
      ],
    )
    expect(await localProjectBackend.getPageImageBytes('p-seed')).toBeNull()

    localProjectBackend.clearActiveProject()
    expect(localProjectBackend.getActiveProjectPath()).toBeNull()

    const pngBytes = createFixturePngBytes()
    const importResult = await importChaptersIntoKoharu({
      manga: { id: 'm1', sourceId: 'mock', title: 'Imported Book', languages: ['en'] },
      chapters: [
        {
          chapter: {
            id: 'c1',
            mangaId: 'm1',
            sourceId: 'mock',
            chapterNumber: '1',
            language: 'en',
          },
          pages: [{ index: 0, filename: '001.png', mimeType: 'image/png', bytes: pngBytes }],
        },
      ],
      targetProjectName: 'Imported Book',
      mode: 'new-project',
    })

    expect(importResult.projectPath).toMatch(/^local:\/\//)
    expect(importResult.importedPageIds).toHaveLength(1)
    expect(localProjectBackend.getPageImageBytes(importResult.importedPageIds[0])).toEqual({
      bytes: pngBytes,
      mimeType: 'image/png',
    })
    expect(localProjectBackend.handlesCommand(commands.openProject, [importResult.projectPath])).toBe(
      true,
    )

    // Local glossary command roundtrip
    expect(localProjectBackend.handlesCommand(commands.getGlossary, [])).toBe(true)
    const rev = localProjectBackend.getProject()!.revision
    const view = await localProjectBackend.invokeCommand<{
      entries: Array<{ source: string; translation: string | null }>
    }>(commands.addGlossaryEntry, [
      rev,
      {
        source: '小春',
        translation: 'Koharu',
        kind: 'character',
        enabled: true,
        character: null,
      },
    ])
    expect(view.entries[0]?.source).toBe('小春')
    expect(view.entries[0]?.translation).toBe('Koharu')
    expect((queryClient.getQueryData(projectKey) as { name?: string } | undefined)?.name).toBe(
      'Imported Book',
    )
    expect((queryClient.getQueryData(pagesKey) as Array<{ id: string }> | undefined)?.[0]?.id).toBe(
      importResult.importedPageIds[0],
    )
  })

  it('builds deterministic GUIDs per custom install name without running side effects on require', () => {
    const scriptPath = path.resolve(import.meta.dirname, '../../../../scripts/build_installers.js')
    const mod = require(scriptPath) as {
      deterministicGuid: (seed: string) => string
      buildInstaller: unknown
      buildPortable: unknown
    }
    expect(typeof mod.buildInstaller).toBe('function')
    expect(typeof mod.buildPortable).toBe('function')
    const g1 = mod.deterministicGuid('koharu-test:desktop')
    const g2 = mod.deterministicGuid('koharu-test:desktop')
    const g3 = mod.deterministicGuid('koharu-other:desktop')
    expect(g1).toBe(g2)
    expect(g1).not.toBe(g3)
    expect(g1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  })
})
