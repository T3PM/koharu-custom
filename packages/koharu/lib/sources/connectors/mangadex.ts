import {
  fetchBytes,
  fetchJson,
  isLoopbackUrl,
  resolveAndValidateUrl,
  validateSourceUrl,
  waitWithSignal,
} from '../security'
import {
  SourceError,
  isSourceError,
  type SourceCapabilities,
  type SourceChapter,
  type SourceConnector,
  type SourceManga,
  type SourcePage,
} from '../types'

export const MANGADEX_SOURCE_ID = 'mangadex'
export const MANGADEX_BASE_URL = 'https://api.mangadex.org'
export const MANGADEX_UPLOADS_URL = 'https://uploads.mangadex.org'

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_CHAPTER_PAGES = 25
const CHAPTER_PAGE_LIMIT = 100
const MAX_AUTO_RETRY_DELAY_MS = 5_000

export interface MangaDexConnectorOptions {
  baseUrl?: string
  uploadsBaseUrl?: string
  allowLocalhost?: boolean
  timeoutMs?: number
}

interface MangaDexRelationship {
  id?: unknown
  type?: unknown
  attributes?: Record<string, unknown>
}

interface MangaDexMangaDto {
  id?: unknown
  attributes?: {
    title?: Record<string, unknown>
    altTitles?: Array<Record<string, unknown>>
    description?: Record<string, unknown>
    availableTranslatedLanguages?: unknown[]
  }
  relationships?: MangaDexRelationship[]
}

interface MangaDexCollectionResponse<T> {
  result?: unknown
  data?: T[]
  total?: unknown
}

interface MangaDexChapterDto {
  id?: unknown
  attributes?: {
    chapter?: unknown
    volume?: unknown
    title?: unknown
    translatedLanguage?: unknown
    pages?: unknown
    publishAt?: unknown
    externalUrl?: unknown
  }
}

interface MangaDexAtHomeResponse {
  result?: unknown
  baseUrl?: unknown
  chapter?: {
    hash?: unknown
    data?: unknown
    dataSaver?: unknown
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function pickLocalizedString(record: unknown): string | undefined {
  if (!isRecord(record)) return undefined
  const english = record.en
  if (typeof english === 'string' && english.trim()) return english.trim()
  for (const val of Object.values(record)) {
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function extractAltTitles(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    for (const value of Object.values(item)) {
      if (typeof value === 'string' && value.trim()) {
        seen.add(value.trim())
      }
    }
  }
  return seen.size > 0 ? Array.from(seen) : undefined
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function mapMangaDto(
  dto: MangaDexMangaDto,
  uploadsBaseUrl: string,
): SourceManga | null {
  if (!isRecord(dto) || typeof dto.id !== 'string' || !dto.id.trim()) return null
  const id = dto.id.trim()
  const attrs = isRecord(dto.attributes) ? dto.attributes : {}
  const title = pickLocalizedString(attrs.title) ?? id
  const altTitles = extractAltTitles(attrs.altTitles)
  const description = pickLocalizedString(attrs.description)
  const languages = extractStringArray(attrs.availableTranslatedLanguages)

  let author: string | undefined
  let coverUrl: string | undefined
  const relationships = Array.isArray(dto.relationships) ? dto.relationships : []

  for (const rel of relationships) {
    if (!isRecord(rel)) continue
    const relType = rel.type
    const relAttrs = isRecord(rel.attributes) ? rel.attributes : undefined
    if ((relType === 'author' || relType === 'artist') && !author && relAttrs) {
      if (typeof relAttrs.name === 'string' && relAttrs.name.trim()) {
        author = relAttrs.name.trim()
      }
    } else if (relType === 'cover_art' && !coverUrl && relAttrs) {
      const fileName = typeof relAttrs.fileName === 'string' ? relAttrs.fileName.trim() : ''
      if (fileName && !fileName.includes('/') && !fileName.includes('\\') && !fileName.includes('..')) {
        coverUrl = resolveAndValidateUrl(
          uploadsBaseUrl,
          `/covers/${encodeURIComponent(id)}/${encodeURIComponent(fileName)}.512.jpg`,
          { allowLocalhost: false, sourceId: MANGADEX_SOURCE_ID },
        )
      }
    }
  }

  return {
    id,
    sourceId: MANGADEX_SOURCE_ID,
    title,
    altTitles,
    author,
    coverUrl,
    description,
    languages,
  }
}

export function createMangaDexConnector(options?: MangaDexConnectorOptions): SourceConnector {
  const rawBaseUrl = options?.baseUrl ?? MANGADEX_BASE_URL
  const allowBaseLocalhost =
    options?.allowLocalhost === true && isLoopbackUrl(rawBaseUrl)

  const parsedBaseUrl = validateSourceUrl(rawBaseUrl, {
    allowLocalhost: allowBaseLocalhost,
    sourceId: MANGADEX_SOURCE_ID,
  })
  const baseUrl = parsedBaseUrl.toString().replace(/\/+$/, '')

  const rawUploadsBase = options?.uploadsBaseUrl ?? MANGADEX_UPLOADS_URL
  const allowUploadsLocalhost =
    options?.allowLocalhost === true && isLoopbackUrl(rawUploadsBase)
  const uploadsBaseUrl = validateSourceUrl(rawUploadsBase, {
    allowLocalhost: allowUploadsLocalhost,
    sourceId: MANGADEX_SOURCE_ID,
  })
    .toString()
    .replace(/\/+$/, '')

  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const capabilities: SourceCapabilities = {
    supportsSearch: true,
    supportsPopular: true,
    supportsCustomBaseUrl: true,
  }

  function isPermittedLocalUrl(targetUrl: string): boolean {
    if (!allowBaseLocalhost) return false
    try {
      const targetOrigin = new URL(targetUrl).origin
      return targetOrigin === parsedBaseUrl.origin
    } catch {
      return false
    }
  }

  async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    try {
      return await fetchJson<T>(url, {
        signal,
        timeoutMs,
        allowLocalhost: allowBaseLocalhost,
        sourceId: MANGADEX_SOURCE_ID,
      })
    } catch (error) {
      if (
        isSourceError(error) &&
        error.code === 'RATE_LIMITED' &&
        (error.retryAfterMs === undefined || error.retryAfterMs <= MAX_AUTO_RETRY_DELAY_MS)
      ) {
        await waitWithSignal(error.retryAfterMs ?? 1000, signal)
        return fetchJson<T>(url, {
          signal,
          timeoutMs,
          allowLocalhost: allowBaseLocalhost,
          sourceId: MANGADEX_SOURCE_ID,
        })
      }
      throw error
    }
  }

  function parseCollection<T>(payload: unknown): { items: T[]; total?: number } {
    if (!isRecord(payload) || payload.result !== 'ok' || !Array.isArray(payload.data)) {
      throw new SourceError('MALFORMED_RESPONSE', 'Unexpected MangaDex API response payload.', {
        sourceId: MANGADEX_SOURCE_ID,
      })
    }
    return {
      items: payload.data as T[],
      total: typeof payload.total === 'number' ? payload.total : undefined,
    }
  }

  async function listPopular(signal?: AbortSignal): Promise<SourceManga[]> {
    const url =
      `${baseUrl}/manga?limit=20&order[followedCount]=desc` +
      '&includes[]=cover_art&includes[]=author' +
      '&contentRating[]=safe&contentRating[]=suggestive&hasAvailableChapters=true'
    const payload = await requestJson<MangaDexCollectionResponse<MangaDexMangaDto>>(url, signal)
    const { items } = parseCollection<MangaDexMangaDto>(payload)
    const mapped: SourceManga[] = []
    for (const item of items) {
      const entry = mapMangaDto(item, uploadsBaseUrl)
      if (entry) mapped.push(entry)
    }
    return mapped
  }

  async function searchManga(query: string, signal?: AbortSignal): Promise<SourceManga[]> {
    const trimmed = query.trim()
    if (!trimmed) {
      return listPopular(signal)
    }
    const url =
      `${baseUrl}/manga?title=${encodeURIComponent(trimmed)}&limit=20&order[relevance]=desc` +
      '&includes[]=cover_art&includes[]=author' +
      '&contentRating[]=safe&contentRating[]=suggestive'
    const payload = await requestJson<MangaDexCollectionResponse<MangaDexMangaDto>>(url, signal)
    const { items } = parseCollection<MangaDexMangaDto>(payload)
    const mapped: SourceManga[] = []
    for (const item of items) {
      const entry = mapMangaDto(item, uploadsBaseUrl)
      if (entry) mapped.push(entry)
    }
    return mapped
  }

  async function listChapters(mangaId: string, signal?: AbortSignal): Promise<SourceChapter[]> {
    const trimmedId = mangaId.trim()
    if (!trimmedId) {
      throw new SourceError('MALFORMED_RESPONSE', 'Manga ID is required.', {
        sourceId: MANGADEX_SOURCE_ID,
      })
    }

    const chapters: SourceChapter[] = []
    for (let pageIndex = 0; pageIndex < MAX_CHAPTER_PAGES; pageIndex += 1) {
      const offset = pageIndex * CHAPTER_PAGE_LIMIT
      const url =
        `${baseUrl}/manga/${encodeURIComponent(trimmedId)}/feed` +
        `?limit=${CHAPTER_PAGE_LIMIT}&offset=${offset}` +
        '&order[volume]=asc&order[chapter]=asc' +
        '&contentRating[]=safe&contentRating[]=suggestive'

      const payload = await requestJson<MangaDexCollectionResponse<MangaDexChapterDto>>(url, signal)
      const { items, total } = parseCollection<MangaDexChapterDto>(payload)

      for (const item of items) {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) continue
        const attrs = isRecord(item.attributes) ? item.attributes : {}
        const pages = typeof attrs.pages === 'number' ? attrs.pages : undefined
        const externalUrl =
          typeof attrs.externalUrl === 'string' && attrs.externalUrl.trim().length > 0
            ? attrs.externalUrl
            : null

        if (pages === 0 && externalUrl) {
          continue
        }

        const chapterNumber =
          typeof attrs.chapter === 'string' && attrs.chapter.trim()
            ? attrs.chapter.trim()
            : '0'
        const volume =
          typeof attrs.volume === 'string' && attrs.volume.trim() ? attrs.volume.trim() : undefined
        const title =
          typeof attrs.title === 'string' && attrs.title.trim() ? attrs.title.trim() : undefined
        const language =
          typeof attrs.translatedLanguage === 'string' && attrs.translatedLanguage.trim()
            ? attrs.translatedLanguage.trim()
            : 'unknown'
        const publishedAt =
          typeof attrs.publishAt === 'string' && attrs.publishAt.trim()
            ? attrs.publishAt.trim()
            : undefined

        chapters.push({
          id: item.id.trim(),
          mangaId: trimmedId,
          sourceId: MANGADEX_SOURCE_ID,
          chapterNumber,
          volume,
          title,
          language,
          pageCount: pages,
          publishedAt,
        })
      }

      if (items.length < CHAPTER_PAGE_LIMIT) break
      if (total !== undefined && offset + items.length >= total) break
    }

    return chapters
  }

  async function fetchChapterPages(chapterId: string, signal?: AbortSignal): Promise<SourcePage[]> {
    const trimmedId = chapterId.trim()
    if (!trimmedId) {
      throw new SourceError('MALFORMED_RESPONSE', 'Chapter ID is required.', {
        sourceId: MANGADEX_SOURCE_ID,
      })
    }

    const url = `${baseUrl}/at-home/server/${encodeURIComponent(trimmedId)}`
    const payload = await requestJson<MangaDexAtHomeResponse>(url, signal)

    if (
      !isRecord(payload) ||
      payload.result !== 'ok' ||
      typeof payload.baseUrl !== 'string' ||
      !isRecord(payload.chapter) ||
      typeof payload.chapter.hash !== 'string' ||
      !payload.chapter.hash.trim()
    ) {
      throw new SourceError('MALFORMED_RESPONSE', 'Malformed MangaDex at-home server response.', {
        sourceId: MANGADEX_SOURCE_ID,
      })
    }

    const allowAtHomeLocalhost = isPermittedLocalUrl(payload.baseUrl)
    const atHomeBaseUrl = validateSourceUrl(payload.baseUrl, {
      allowLocalhost: allowAtHomeLocalhost,
      sourceId: MANGADEX_SOURCE_ID,
    })
      .toString()
      .replace(/\/+$/, '')

    const hash = payload.chapter.hash.trim()
    const dataFiles = extractStringArray(payload.chapter.data)
    const saverFiles = extractStringArray(payload.chapter.dataSaver)
    const useSaver = dataFiles.length === 0 && saverFiles.length > 0
    const files = useSaver ? saverFiles : dataFiles
    const mode = useSaver ? 'data-saver' : 'data'

    if (files.length === 0) {
      throw new SourceError('EMPTY_RESPONSE', 'MangaDex chapter has no downloadable pages.', {
        sourceId: MANGADEX_SOURCE_ID,
      })
    }

    return files.map((file, index) => {
      const pageUrl = resolveAndValidateUrl(
        `${atHomeBaseUrl}/`,
        `${mode}/${encodeURIComponent(hash)}/${encodeURIComponent(file)}`,
        { allowLocalhost: allowAtHomeLocalhost, sourceId: MANGADEX_SOURCE_ID },
      )
      return {
        index,
        url: pageUrl,
      }
    })
  }

  async function fetchImageBytes(page: SourcePage, signal?: AbortSignal): Promise<Uint8Array> {
    const allowImageLocalhost = isPermittedLocalUrl(page.url) || allowUploadsLocalhost
    const validatedUrl = validateSourceUrl(page.url, {
      allowLocalhost: allowImageLocalhost,
      sourceId: MANGADEX_SOURCE_ID,
    }).toString()

    return fetchBytes(validatedUrl, {
      signal,
      timeoutMs,
      headers: page.headers,
      allowLocalhost: allowImageLocalhost,
      sourceId: MANGADEX_SOURCE_ID,
    })
  }

  return {
    id: MANGADEX_SOURCE_ID,
    name: 'MangaDex',
    baseUrl,
    capabilities,
    listPopular,
    searchManga,
    listChapters,
    fetchChapterPages,
    fetchImageBytes,
  }
}
