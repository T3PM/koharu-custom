import { sanitizeErrorMessage } from '@/lib/translation'

export interface SourceCapabilities {
  supportsSearch: boolean
  supportsPopular: boolean
  supportsCustomBaseUrl?: boolean
}

export interface SourceManga {
  id: string
  sourceId: string
  title: string
  altTitles?: string[]
  author?: string
  coverUrl?: string
  description?: string
  languages: string[]
}

export interface SourceChapter {
  id: string
  mangaId: string
  sourceId: string
  chapterNumber: string
  volume?: string
  title?: string
  language: string
  pageCount?: number
  publishedAt?: string
}

export interface SourcePage {
  index: number
  url: string
  mimeTypeHint?: string
  headers?: Record<string, string>
}

export type SupportedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

export interface DownloadedPage {
  index: number
  filename: string
  mimeType: SupportedImageMimeType
  bytes: Uint8Array
}

export interface DownloadedChapter {
  chapter: SourceChapter
  pages: DownloadedPage[]
}

export interface SourceConnector {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly capabilities: SourceCapabilities
  listPopular(signal?: AbortSignal): Promise<SourceManga[]>
  searchManga(query: string, signal?: AbortSignal): Promise<SourceManga[]>
  listChapters(mangaId: string, signal?: AbortSignal): Promise<SourceChapter[]>
  fetchChapterPages(chapterId: string, signal?: AbortSignal): Promise<SourcePage[]>
  fetchImageBytes(page: SourcePage, signal?: AbortSignal): Promise<Uint8Array>
}

export type SourceErrorCode =
  | 'INVALID_URL'
  | 'SSRF_BLOCKED'
  | 'DUPLICATE_SOURCE'
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_UNREACHABLE'
  | 'HTTP_ERROR'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'MALFORMED_RESPONSE'
  | 'EMPTY_RESPONSE'
  | 'INVALID_IMAGE'
  | 'EMPTY_SELECTION'
  | 'IMPORT_FAILED'

export interface SourceErrorOptions {
  status?: number
  sourceId?: string
  retryAfterMs?: number
  cause?: unknown
}

function redactErrorText(raw: string): string {
  const withoutUrlSecrets = raw
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1[REDACTED]@')
    .replace(
      /([?&](?:token|api_key|apikey|secret|password|auth|access_token|key)=)[^&\s#]+/gi,
      '$1[REDACTED]',
    )
  return sanitizeErrorMessage(withoutUrlSecrets, 240)
}

export class SourceError extends Error {
  readonly code: SourceErrorCode
  readonly status?: number
  readonly sourceId?: string
  readonly retryAfterMs?: number

  constructor(code: SourceErrorCode, message: string, options?: SourceErrorOptions) {
    super(
      redactErrorText(message),
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    )
    Object.setPrototypeOf(this, SourceError.prototype)
    this.name = 'SourceError'
    this.code = code
    this.status = options?.status
    this.sourceId = options?.sourceId
    this.retryAfterMs = options?.retryAfterMs
  }
}

export function isSourceError(error: unknown): error is SourceError {
  return error instanceof SourceError
}

export type SourceKind = 'mangadex' | 'generic-json' | 'fixture'

export interface CustomSourceConfig {
  id: string
  name: string
  baseUrl: string
  kind: 'generic-json'
  allowLocalhost?: boolean
  createdAt: string
}

export interface SourceDescriptor {
  id: string
  name: string
  baseUrl: string
  capabilities: SourceCapabilities
  builtIn: boolean
  kind: SourceKind
  allowLocalhost?: boolean
}

export interface AddCustomSourceInput {
  id?: string
  name: string
  baseUrl: string
  allowLocalhost?: boolean
  verifyReachable?: boolean
  signal?: AbortSignal
  onCatalogLoaded?: (manga: SourceManga[]) => void
}

export interface DownloadProgress {
  phase: 'resolving-pages' | 'downloading'
  completedChapters: number
  totalChapters: number
  completedPages: number
  totalPages: number
  currentChapterId?: string
  currentPageIndex?: number
}

export interface DownloadChaptersOptions {
  connector: SourceConnector
  chapters: readonly SourceChapter[]
  concurrency?: number
  maxRetries?: number
  requestTimeoutMs?: number
  onProgress?: (progress: DownloadProgress) => void
  signal?: AbortSignal
}

export type ImportMode = 'new-project' | 'active-project'

export interface ImportProgress {
  phase: 'preparing' | 'creating-project' | 'importing-pages' | 'opening' | 'complete'
  completedPages: number
  totalPages: number
  currentChapterTitle?: string
}

export interface ImportChaptersOptions {
  manga: SourceManga
  chapters: DownloadedChapter[]
  targetProjectName?: string
  mode: ImportMode
  onProgress?: (p: ImportProgress) => void
  signal?: AbortSignal
  stageFolder?: (
    manga: SourceManga,
    chapters: readonly DownloadedChapter[],
    signal?: AbortSignal,
  ) => Promise<string>
}

export interface ImportResult {
  projectName: string
  projectPath: string
  revision: number
  importedPageCount: number
  importedPageIds: string[]
  chapterCount: number
  activePageId: string | null
  runtime: 'tauri' | 'browser'
}
