import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createFixturePngBytes, registerFixtureSources } from '@/lib/sources/connectors/fixture'
import {
  CUSTOM_SOURCES_STORAGE_KEY,
  SourceError,
  createSourceRegistry,
  resolveAndValidateUrl,
  validateSourceUrl,
} from '@/lib/sources'

describe('sources security and registry', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    window.localStorage.clear()
  })

  describe('SSRF and URL validation', () => {
    it('accepts valid https and http public URLs', () => {
      expect(validateSourceUrl('https://api.mangadex.org/manga').hostname).toBe('api.mangadex.org')
      expect(validateSourceUrl('http://cdn.example.com/catalog.json').hostname).toBe(
        'cdn.example.com',
      )
    })

    it('rejects empty, malformed, non-http protocols, and embedded credentials', () => {
      expect(() => validateSourceUrl('')).toThrow(SourceError)
      expect(() => validateSourceUrl('not a url')).toThrow(/Invalid source URL/)
      expect(() => validateSourceUrl('javascript:alert(1)')).toThrow(/Unsupported URL protocol/)
      expect(() => validateSourceUrl('file:///etc/passwd')).toThrow(/Unsupported URL protocol/)
      expect(() => validateSourceUrl('ftp://example.com/file')).toThrow(/Unsupported URL protocol/)
      expect(() => validateSourceUrl('https://user:pass@example.com/catalog.json')).toThrow(
        /embedded credentials/,
      )
    })

    it('blocks cloud metadata, private RFC1918, CGNAT, and internal hosts unconditionally', () => {
      const blocked = [
        'http://169.254.169.254/latest/meta-data/',
        'http://169.254.170.2/v2/metadata',
        'https://metadata.google.internal/computeMetadata/v1/',
        'http://[fd00:ec2::254]/latest/meta-data/',
        'http://10.0.0.1/catalog.json',
        'http://172.16.5.4/catalog.json',
        'http://192.168.1.1/catalog.json',
        'http://100.64.0.1/catalog.json',
        'http://0.0.0.0/catalog.json',
        'http://nas.local/catalog.json',
        'http://service.internal/catalog.json',
        'http://[fc00::1]/catalog.json',
        'http://[fe80::1]/catalog.json',
      ]

      for (const url of blocked) {
        try {
          validateSourceUrl(url, { allowLocalhost: true })
          throw new Error(`Expected ${url} to be blocked`)
        } catch (error) {
          expect(error).toBeInstanceOf(SourceError)
          expect((error as SourceError).code).toBe('SSRF_BLOCKED')
        }
      }
    })

    it('blocks loopback by default and permits localhost only when allowLocalhost is true', () => {
      const loopbacks = [
        'http://localhost:4123/catalog.json',
        'http://127.0.0.1:4123/catalog.json',
        'http://[::1]:4123/catalog.json',
        'http://2130706433/catalog.json',
        'http://0x7f000001/catalog.json',
      ]

      for (const url of loopbacks) {
        expect(() => validateSourceUrl(url)).toThrow(SourceError)
        expect(() => validateSourceUrl(url, { allowLocalhost: false })).toThrow(/SSRF|loopback/i)
      }

      expect(validateSourceUrl('http://localhost:4123/catalog.json', { allowLocalhost: true }).port).toBe(
        '4123',
      )
      expect(validateSourceUrl('http://127.0.0.1:4123/catalog.json', { allowLocalhost: true }).hostname).toBe(
        '127.0.0.1',
      )
      expect(validateSourceUrl('http://[::1]:4123/catalog.json', { allowLocalhost: true }).hostname).toBe(
        '[::1]',
      )
    })

    it('resolves relative URLs against baseUrl while enforcing SSRF rules', () => {
      expect(
        resolveAndValidateUrl('https://cdn.example.com/manga/catalog.json', '../pages/001.png'),
      ).toBe('https://cdn.example.com/pages/001.png')

      expect(() =>
        resolveAndValidateUrl(
          'https://cdn.example.com/catalog.json',
          'http://169.254.169.254/secret',
        ),
      ).toThrow(SourceError)
    })

    it('sanitizes tokens, URL credentials, query secrets, and OS paths in SourceError', () => {
      const err = new SourceError(
        'HTTP_ERROR',
        'Failed https://alice:s3cr3t@api.example.com/feed?token=secret123 Bearer abc.def.ghi at C:\\Users\\test\\file.ts',
      )
      expect(err.message).not.toContain('s3cr3t')
      expect(err.message).not.toContain('secret123')
      expect(err.message).not.toContain('abc.def.ghi')
      expect(err.message).not.toContain('C:\\Users\\test')
      expect(err.message).toContain('[REDACTED]')
      expect(err.message).toContain('[PATH]')
    })
  })

  describe('SourceRegistry', () => {
    it('registers built-in MangaDex only and never auto-registers fixture sources', () => {
      const registry = createSourceRegistry({ persist: false })
      const descriptors = registry.listDescriptors()

      expect(descriptors).toHaveLength(1)
      expect(descriptors[0]).toMatchObject({
        id: 'mangadex',
        name: 'MangaDex',
        builtIn: true,
        kind: 'mangadex',
      })
      expect(registry.findConnector('fixture')).toBeUndefined()
      expect(() => registry.getConnector('missing')).toThrow(SourceError)
    })

    it('allows explicit test fixture registration via registerFixtureSources', async () => {
      const registry = createSourceRegistry({ persist: false })
      const fixture = registerFixtureSources(registry)
      expect(registry.getConnector('fixture')).toBe(fixture)
      const popular = await fixture.listPopular()
      expect(popular.length).toBeGreaterThan(0)
      expect(createFixturePngBytes().slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    })

    it('adds, persists, notifies, and removes custom Generic JSON sources while protecting built-ins', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        url: 'https://source.example.com/catalog.json',
        json: async () => ({
          manga: [{ id: 'm1', title: 'Test Manga' }],
        }),
      } as unknown as Response)

      const registry = createSourceRegistry({ persist: true })
      const listener = vi.fn()
      const unsubscribe = registry.subscribe(listener)

      const added = await registry.addCustomSource({
        name: 'My Catalog',
        baseUrl: 'https://source.example.com/catalog.json',
      })

      expect(added.id).toBe('my-catalog')
      expect(listener).toHaveBeenCalledTimes(1)
      expect(window.localStorage.getItem(CUSTOM_SOURCES_STORAGE_KEY)).toContain('my-catalog')

      // Reload in a fresh registry instance
      const reloaded = createSourceRegistry({ persist: true })
      expect(reloaded.findConnector('my-catalog')).toBeDefined()

      // Duplicate ID or normalized baseUrl is rejected
      await expect(
        registry.addCustomSource({
          id: 'my-catalog',
          name: 'Duplicate ID',
          baseUrl: 'https://other.example.com/catalog.json',
          verifyReachable: false,
        }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_SOURCE' })

      await expect(
        registry.addCustomSource({
          name: 'Duplicate URL',
          baseUrl: 'https://source.example.com/catalog.json/',
          verifyReachable: false,
        }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_SOURCE' })

      // Built-in sources cannot be removed
      expect(registry.removeCustomSource('mangadex')).toBe(false)
      expect(registry.findConnector('mangadex')).toBeDefined()

      // Custom sources can be removed and update persistence
      expect(registry.removeCustomSource('my-catalog')).toBe(true)
      expect(registry.findConnector('my-catalog')).toBeUndefined()
      expect(listener).toHaveBeenCalledTimes(2)
      expect(JSON.parse(window.localStorage.getItem(CUSTOM_SOURCES_STORAGE_KEY) ?? '[]')).toEqual([])

      unsubscribe()
    })

    it('does not mutate registry or localStorage when reachability probe fails', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))

      const registry = createSourceRegistry({ persist: true })
      await expect(
        registry.addCustomSource({
          name: 'Unreachable Source',
          baseUrl: 'https://unreachable.example.com/catalog.json',
        }),
      ).rejects.toMatchObject({ code: 'SOURCE_UNREACHABLE' })

      expect(registry.findConnector('unreachable-source')).toBeUndefined()
      expect(window.localStorage.getItem(CUSTOM_SOURCES_STORAGE_KEY)).toBeNull()
    })

    it('silently discards corrupted or SSRF-unsafe persisted custom sources from localStorage', () => {
      window.localStorage.setItem(
        CUSTOM_SOURCES_STORAGE_KEY,
        JSON.stringify([
          {
            id: 'unsafe-metadata',
            name: 'Evil',
            baseUrl: 'http://169.254.169.254/latest',
            kind: 'generic-json',
            createdAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 'valid-source',
            name: 'Valid',
            baseUrl: 'https://valid.example.com/catalog.json',
            kind: 'generic-json',
            createdAt: '2026-01-01T00:00:00Z',
          },
          'corrupted-item',
        ]),
      )

      const registry = createSourceRegistry({ persist: true })
      expect(registry.findConnector('unsafe-metadata')).toBeUndefined()
      expect(registry.findConnector('valid-source')).toBeDefined()
    })
  })
})
