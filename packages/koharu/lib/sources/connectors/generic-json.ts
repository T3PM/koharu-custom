import { fetchBytes, fetchJson, resolveAndValidateUrl, validateSourceUrl } from '../security'
import {
  SourceError,
  isSourceError,
  type SourceCapabilities,
  type SourceChapter,
  type SourceConnector,
  type SourceManga,
  type SourcePage,
} from '../types'

export interface GenericJsonConnectorOptions {
  id: string
  name: string
  baseUrl: string
  allowLocalhost?: boolean
  timeoutMs?: number
}

interface CachedMangaMeta {
  chapters?: SourceChapter[]
  chaptersUrl?: string
  inlineSourceUrl?: string
}

interface CachedChapterMeta {
  pages?: SourcePage[]
  pagesUrl?: string
}

const DEFAULT_TIMEOUT_MS = 20_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
  return items.length > 0 ? items : undefined
}

export function createGenericJsonConnector(options: GenericJsonConnectorOptions): SourceConnector {
  const sourceId = options.id.trim()
  const name = options.name.trim()
  if (!sourceId) {
    throw new SourceError('INVALID_URL', 'Custom source ID must not be empty.')
  }
  if (!name) {
    throw new SourceError('INVALID_URL', 'Custom source name must not be empty.', { sourceId })
  }

  const allowLocalhost = options.allowLocalhost === true
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const parsedBase = validateSourceUrl(options.baseUrl, { allowLocalhost, sourceId })
  const validatedBase = parsedBase.toString()
  const isStaticJsonFile = parsedBase.pathname.toLowerCase().endsWith('.json')
  const normalizedBase = validatedBase.replace(/\/+$/, '')

  const mangaMetaCache = new Map<string, CachedMangaMeta>()
  const chapterMetaCache = new Map<string, CachedChapterMeta>()
  let lastCatalogUrl: string | null = null

  const capabilities: SourceCapabilities = {
    supportsSearch: true,
    supportsPopular: true,
    supportsCustomBaseUrl: true,
  }

  function validateCandidateUrl(candidate: string): string {
    return resolveAndValidateUrl(validatedBase, candidate, { allowLocalhost, sourceId })
  }

  function parseChaptersArray(rawChapters: unknown, fallbackMangaId: string): SourceChapter[] {
    if (!Array.isArray(rawChapters)) {
      throw new SourceError('MALFORMED_RESPONSE', 'Catalog response is missing a chapters array.', {
        sourceId,
      })
    }

    const parsed: SourceChapter[] = []
    for (const raw of rawChapters) {
      if (!isRecord(raw)) {
        throw new SourceError('MALFORMED_RESPONSE', 'Chapter entry must be an object.', {
          sourceId,
        })
      }
      const id = asNonEmptyString(raw.id)
      const chapterNumber =
        asNonEmptyString(raw.chapterNumber) ?? asNonEmptyString(raw.chapter)
      if (!id || !chapterNumber) {
        throw new SourceError(
          'MALFORMED_RESPONSE',
          'Chapter entry requires non-empty id and chapterNumber.',
          { sourceId },
        )
      }

      const mangaId = asNonEmptyString(raw.mangaId) ?? fallbackMangaId
      const rawPagesUrl = asNonEmptyString(raw.pagesUrl)
      const pagesUrl = rawPagesUrl ? validateCandidateUrl(rawPagesUrl) : undefined
      const inlinePages = Array.isArray(raw.pages) ? parsePagesArray(raw.pages) : undefined

      chapterMetaCache.set(id, {
        pages: inlinePages,
        pagesUrl,
      })

      parsed.push({
        id,
        mangaId,
        sourceId,
        chapterNumber,
        volume: asNonEmptyString(raw.volume),
        title: asNonEmptyString(raw.title),
        language: asNonEmptyString(raw.language) ?? 'en',
        pageCount:
          typeof raw.pageCount === 'number'
            ? raw.pageCount
            : inlinePages
              ? inlinePages.length
              : undefined,
        publishedAt: asNonEmptyString(raw.publishedAt),
      })
    }

    return parsed
  }

  function parsePagesArray(rawPages: unknown): SourcePage[] {
    if (!Array.isArray(rawPages)) {
      throw new SourceError('MALFORMED_RESPONSE', 'Chapter response is missing a pages array.', {
        sourceId,
      })
    }

    const pages: SourcePage[] = []
    for (let index = 0; index < rawPages.length; index += 1) {
      const entry = rawPages[index]
      if (typeof entry === 'string') {
        pages.push({
          index,
          url: validateCandidateUrl(entry),
        })
        continue
      }
      if (!isRecord(entry)) {
        throw new SourceError('MALFORMED_RESPONSE', 'Page entry must be a string or object.', {
          sourceId,
        })
      }
      const rawUrl = asNonEmptyString(entry.url)
      if (!rawUrl) {
        throw new SourceError('MALFORMED_RESPONSE', 'Page entry requires a non-empty url.', {
          sourceId,
        })
      }
      const pageIndex = typeof entry.index === 'number' && Number.isInteger(entry.index) ? entry.index : index
      let headers: Record<string, string> | undefined
      if (isRecord(entry.headers)) {
        headers = {}
        for (const [k, v] of Object.entries(entry.headers)) {
          if (typeof v === 'string') headers[k] = v
        }
      }
      pages.push({
        index: pageIndex,
        url: validateCandidateUrl(rawUrl),
        mimeTypeHint: asNonEmptyString(entry.mimeTypeHint),
        headers,
      })
    }

    return pages
  }

  function parseCatalogPayload(payload: unknown, sourceUrl?: string): SourceManga[] {
    if (!isRecord(payload) || !Array.isArray(payload.manga)) {
      throw new SourceError('MALFORMED_RESPONSE', 'Catalog JSON must contain a "manga" array.', {
        sourceId,
      })
    }

    if (sourceUrl) {
      lastCatalogUrl = sourceUrl
    }

    const list: SourceManga[] = []
    for (const raw of payload.manga) {
      if (!isRecord(raw)) {
        throw new SourceError('MALFORMED_RESPONSE', 'Manga entry must be an object.', { sourceId })
      }
      const id = asNonEmptyString(raw.id)
      const title = asNonEmptyString(raw.title)
      if (!id || !title) {
        throw new SourceError(
          'MALFORMED_RESPONSE',
          'Manga entry requires non-empty id and title.',
          { sourceId },
        )
      }

      const rawCoverUrl = asNonEmptyString(raw.coverUrl)
      const coverUrl = rawCoverUrl ? validateCandidateUrl(rawCoverUrl) : undefined
      const rawChaptersUrl = asNonEmptyString(raw.chaptersUrl)
      const chaptersUrl = rawChaptersUrl ? validateCandidateUrl(rawChaptersUrl) : undefined
      const inlineChapters = Array.isArray(raw.chapters)
        ? parseChaptersArray(raw.chapters, id)
        : undefined

      mangaMetaCache.set(id, {
        chapters: inlineChapters,
        chaptersUrl,
        inlineSourceUrl: inlineChapters ? (sourceUrl ?? validatedBase) : undefined,
      })

      list.push({
        id,
        sourceId,
        title,
        altTitles: asStringArray(raw.altTitles),
        author: asNonEmptyString(raw.author),
        coverUrl,
        description: asNonEmptyString(raw.description),
        languages: asStringArray(raw.languages) ?? ['en'],
      })
    }

    return list
  }

  async function fetchJsonChecked(url: string, signal?: AbortSignal): Promise<unknown> {
    return fetchJson<unknown>(url, {
      signal,
      timeoutMs,
      allowLocalhost,
      sourceId,
    })
  }

  async function listPopular(signal?: AbortSignal): Promise<SourceManga[]> {
    if (isStaticJsonFile) {
      const payload = await fetchJsonChecked(validatedBase, signal)
      return parseCatalogPayload(payload, validatedBase)
    }

    try {
      const catalogUrl = `${normalizedBase}/catalog.json`
      const payload = await fetchJsonChecked(catalogUrl, signal)
      return parseCatalogPayload(payload, catalogUrl)
    } catch (error) {
      if (isSourceError(error) && error.code === 'HTTP_ERROR' && error.status === 404) {
        try {
          const popularUrl = `${normalizedBase}/popular`
          const fallbackPayload = await fetchJsonChecked(popularUrl, signal)
          return parseCatalogPayload(fallbackPayload, popularUrl)
        } catch (fallbackError) {
          if (
            isSourceError(fallbackError) &&
            fallbackError.code === 'HTTP_ERROR' &&
            fallbackError.status === 404
          ) {
            const directPayload = await fetchJsonChecked(validatedBase, signal)
            return parseCatalogPayload(directPayload, validatedBase)
          }
          throw fallbackError
        }
      }
      throw error
    }
  }

  function filterMangaLocally(mangaList: SourceManga[], query: string): SourceManga[] {
    const q = query.trim().toLowerCase()
    if (!q) return mangaList
    return mangaList.filter((item) => {
      if (item.title.toLowerCase().includes(q)) return true
      if (item.author && item.author.toLowerCase().includes(q)) return true
      if (item.altTitles?.some((alt) => alt.toLowerCase().includes(q))) return true
      return false
    })
  }

  async function searchManga(query: string, signal?: AbortSignal): Promise<SourceManga[]> {
    const trimmed = query.trim()
    if (!trimmed) {
      return listPopular(signal)
    }

    if (isStaticJsonFile) {
      const all = await listPopular(signal)
      return filterMangaLocally(all, trimmed)
    }

    try {
      const payload = await fetchJsonChecked(
        `${normalizedBase}/search?q=${encodeURIComponent(trimmed)}`,
        signal,
      )
      return parseCatalogPayload(payload)
    } catch (error) {
      if (isSourceError(error) && error.code === 'HTTP_ERROR' && error.status === 404) {
        const all = await listPopular(signal)
        return filterMangaLocally(all, trimmed)
      }
      throw error
    }
  }

  async function listChapters(mangaId: string, signal?: AbortSignal): Promise<SourceChapter[]> {
    const trimmedId = mangaId.trim()
    if (!trimmedId) {
      throw new SourceError('MALFORMED_RESPONSE', 'Manga ID is required.', { sourceId })
    }

    let meta = mangaMetaCache.get(trimmedId)
    if (isStaticJsonFile) {
      // Always refresh static JSON feeds so Watchlist update checks detect newly published chapters
      await listPopular(signal)
      meta = mangaMetaCache.get(trimmedId)
      if (meta?.chapters) {
        return meta.chapters
      }
    } else if (meta?.inlineSourceUrl) {
      const payload = await fetchJsonChecked(meta.inlineSourceUrl, signal)
      parseCatalogPayload(payload, meta.inlineSourceUrl)
      meta = mangaMetaCache.get(trimmedId)
      if (meta?.chapters) {
        return meta.chapters
      }
    } else if (!meta && lastCatalogUrl) {
      const payload = await fetchJsonChecked(lastCatalogUrl, signal)
      parseCatalogPayload(payload, lastCatalogUrl)
      meta = mangaMetaCache.get(trimmedId)
      if (meta?.chapters) {
        return meta.chapters
      }
    }

    const url = meta?.chaptersUrl ?? `${normalizedBase}/manga/${encodeURIComponent(trimmedId)}/chapters`
    try {
      const payload = await fetchJsonChecked(url, signal)
      if (!isRecord(payload) || !Array.isArray(payload.chapters)) {
        throw new SourceError('MALFORMED_RESPONSE', 'Chapters JSON must contain a "chapters" array.', {
          sourceId,
        })
      }
      return parseChaptersArray(payload.chapters, trimmedId)
    } catch (error) {
      if (
        !isStaticJsonFile &&
        !meta &&
        isSourceError(error) &&
        error.code === 'HTTP_ERROR' &&
        error.status === 404
      ) {
        // Fallback when connector restarted directly on a Watchlist check for an inline-chapter /catalog.json
        await listPopular(signal)
        const refreshed = mangaMetaCache.get(trimmedId)
        if (refreshed?.chapters) {
          return refreshed.chapters
        }
      }
      throw error
    }
  }

  async function fetchChapterPages(chapterId: string, signal?: AbortSignal): Promise<SourcePage[]> {
    const trimmedId = chapterId.trim()
    if (!trimmedId) {
      throw new SourceError('MALFORMED_RESPONSE', 'Chapter ID is required.', { sourceId })
    }

    let meta = chapterMetaCache.get(trimmedId)
    if (!meta && isStaticJsonFile) {
      await listPopular(signal)
      meta = chapterMetaCache.get(trimmedId)
    }
    if (meta?.pages) {
      if (meta.pages.length === 0) {
        throw new SourceError('EMPTY_RESPONSE', 'Chapter contains no pages.', { sourceId })
      }
      return meta.pages
    }

    const url = meta?.pagesUrl ?? `${normalizedBase}/chapters/${encodeURIComponent(trimmedId)}/pages`
    const payload = await fetchJsonChecked(url, signal)
    if (!isRecord(payload) || !Array.isArray(payload.pages)) {
      throw new SourceError('MALFORMED_RESPONSE', 'Pages JSON must contain a "pages" array.', {
        sourceId,
      })
    }
    const pages = parsePagesArray(payload.pages)
    if (pages.length === 0) {
      throw new SourceError('EMPTY_RESPONSE', 'Chapter contains no pages.', { sourceId })
    }
    return pages
  }

  async function fetchImageBytes(page: SourcePage, signal?: AbortSignal): Promise<Uint8Array> {
    const validatedUrl = validateCandidateUrl(page.url)
    return fetchBytes(validatedUrl, {
      signal,
      timeoutMs,
      headers: page.headers,
      allowLocalhost,
      sourceId,
    })
  }

  return {
    id: sourceId,
    name,
    baseUrl: normalizedBase,
    capabilities,
    listPopular,
    searchManga,
    listChapters,
    fetchChapterPages,
    fetchImageBytes,
  }
}
