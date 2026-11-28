import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render as testingRender, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, type ReactNode } from 'react'
import { vi } from 'vitest'

import { KoharuApp } from '@/components/app/KoharuApp'
import {
  fontsKey,
  glossaryKey,
  pageKey,
  pagesKey,
  projectKey,
  queryClient,
} from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import {
  commands,
  type AgentStatus,
  type FontFamily,
  type GlossaryView,
  type Layer,
  type Page,
  type PageSummary,
  type Preferences,
  type ProjectInfo,
  type ProjectSummary,
} from '@koharu/bridge/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

export function createCanvasMockObject() {
  return {
    resize: vi.fn(),
    setView: vi.fn(),
    stageManifest: vi.fn(),
    installResource: vi.fn(),
    activateFrame: vi.fn(),
    activatePage: vi.fn(),
    clear: vi.fn(),
    previewOpacity: vi.fn(),
    beginTransform: vi.fn(),
    updateTransform: vi.fn(),
    finishTransform: vi.fn(),
    cancelTransform: vi.fn(),
    beginStroke: vi.fn(),
    extendStroke: vi.fn(),
    finishStroke: vi.fn(),
    cancelStroke: vi.fn(),
    sampleColor: vi.fn(),
    dispose: vi.fn(),
  }
}

export function createCanvasStateMock(canvas = createCanvasMockObject()) {
  return {
    canvas,
    error: null as Error | null,
    generation: 1 as number | null,
    hasFrame: true,
    retry: vi.fn(),
    status: 'ready' as 'loading' | 'switching' | 'ready' | 'recovering' | 'error',
  }
}

export function createValidPngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ])
}

export function createValidJpegBytes(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
    0xff, 0xd9,
  ])
}

export function createValidWebpBytes(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
    0x10, 0x88, 0x88, 0x08, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
  ])
}

export function createCorruptImageBytes(): Uint8Array {
  return new TextEncoder().encode('NOT_A_VALID_IMAGE_PAYLOAD')
}

export const defaultSampleFonts: FontFamily[] = [
  {
    name: 'Wild Words',
    metadata: {
      primary_script: 'latn',
      scripts: ['latn'],
      languages: ['en'],
      category: 'comic',
      classifications: ['dialogue'],
      use_cases: ['dialogue'],
    },
    sources: ['bundled'],
    faces: [],
  },
]

export function createEmptyGlossary(revision = 1): GlossaryView {
  return {
    revision,
    enabled: true,
    stale: false,
    sourceLanguage: 'ja',
    targetLanguage: 'en',
    savedSourceFingerprint: null,
    currentSourceFingerprint: 'fp-0',
    entries: [],
  }
}

export function createSampleTextLayer(
  pageId: string,
  layerId = `${pageId}_text_1`,
  sourceText = 'こんにちは',
): Extract<Layer, { type: 'text' }> {
  return {
    type: 'text',
    id: layerId,
    parent: pageId,
    angle_degrees: 0,
    geometry: {
      points: [
        { x: 40, y: 40 },
        { x: 240, y: 40 },
        { x: 240, y: 120 },
        { x: 40, y: 120 },
      ],
    },
    visibility: { visible: true, opacity: 1 },
    content: {
      id: `${layerId}_content`,
      source: { text: sourceText, language: 'ja' },
      translation: null,
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: 'Wild Words',
      font_weight: 400,
      font_style: 'normal',
      size: 20,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 2,
      alignment: 'Center',
      writing_mode: null,
    },
    layout: 'paragraph',
    automatic_region: null,
    speaker: null,
    balloon_shape: 'normal_speech',
  }
}

export interface KoharuIpcHarnessState {
  project: ProjectInfo | null
  projects: ProjectSummary[]
  pages: PageSummary[]
  pageDetails: Record<string, Page>
  glossary: GlossaryView
  fonts: FontFamily[]
  closedExplicitly: boolean
  processCalls: Array<{ scope: unknown; operation: unknown }>
  translationCalls: Array<{ layer: string; text: string | null }>
  createdProjects: string[]
  openedProjects: string[]
  setPageChapterCalls: Array<{ page: string; chapter: string | null }>
}

export function createActiveProjectFixture(options?: {
  projectName?: string
  chapterName?: string
  pageCount?: number
}): {
  project: ProjectInfo
  pages: PageSummary[]
  pageDetails: Record<string, Page>
} {
  const projectName = options?.projectName ?? 'Existing Manga'
  const chapterName = options?.chapterName ?? 'Chapter 0'
  const pageCount = options?.pageCount ?? 2
  const pages: PageSummary[] = []
  const pageDetails: Record<string, Page> = {}

  for (let i = 0; i < pageCount; i += 1) {
    const id = `existing_page_${i + 1}`
    const label = `Page ${i + 1}`
    pages.push({
      id,
      label,
      size: { width: 1200, height: 1800 },
      source_asset: `asset_${id}`,
      layer_count: 1,
      chapter: chapterName,
    })
    pageDetails[id] = {
      id,
      label,
      size: { width: 1200, height: 1800 },
      layers: [createSampleTextLayer(id, `${id}_layer_1`, 'おはよう')],
      regions: [],
    }
  }

  return {
    project: {
      name: projectName,
      revision: 1,
      active_page: pages[0]?.id ?? null,
      can_undo: false,
      can_redo: false,
    },
    pages,
    pageDetails,
  }
}

export function installKoharuIpcHarness(initial?: {
  project?: ProjectInfo | null
  projects?: ProjectSummary[]
  pages?: PageSummary[]
  pageDetails?: Record<string, Page>
  glossary?: GlossaryView
  fonts?: FontFamily[]
}) {
  const state: KoharuIpcHarnessState = {
    project: initial?.project ?? null,
    projects: initial?.projects ? [...initial.projects] : [],
    pages: initial?.pages ? [...initial.pages] : [],
    pageDetails: initial?.pageDetails ? { ...initial.pageDetails } : {},
    glossary: initial?.glossary ?? createEmptyGlossary(),
    fonts: initial?.fonts ?? defaultSampleFonts,
    closedExplicitly: false,
    processCalls: [],
    translationCalls: [],
    createdProjects: [],
    openedProjects: [],
    setPageChapterCalls: [],
  }

  const getActivePageDetail = (): Page | null => {
    if (state.closedExplicitly) return null
    const cachedPage = queryClient.getQueryData<Page | null>(pageKey)
    const activeId = state.project?.active_page ?? cachedPage?.id ?? state.pages[0]?.id
    if (activeId && state.pageDetails[activeId]) {
      return state.pageDetails[activeId]
    }
    return cachedPage ?? null
  }

  const getProjectSpy = vi.spyOn(commands, 'getProject').mockImplementation(async () => {
    if (state.closedExplicitly) return null
    if (state.project) return state.project
    return queryClient.getQueryData<ProjectInfo | null>(projectKey) ?? null
  })

  const listProjectsSpy = vi.spyOn(commands, 'listProjects').mockImplementation(async () => {
    return [...state.projects]
  })

  const createProjectSpy = vi.spyOn(commands, 'createProject').mockImplementation(async (name) => {
    state.closedExplicitly = false
    state.createdProjects.push(name)
    state.project = {
      name,
      revision: 1,
      active_page: state.pages[0]?.id ?? null,
      can_undo: false,
      can_redo: false,
    }
    if (!state.projects.some((p) => p.name === name)) {
      state.projects.push({ name, path: `/workspaces/${name}.khrproj` })
    }
    return null
  })

  const openProjectSpy = vi.spyOn(commands, 'openProject').mockImplementation(async (projectPath) => {
    state.closedExplicitly = false
    state.openedProjects.push(projectPath)
    const match = state.projects.find((p) => p.path === projectPath)
    const name = match?.name ?? (projectPath.split(/[\\/]/).pop()?.replace(/\.khrproj$/, '') || 'Opened Project')
    state.project = {
      name,
      revision: 1,
      active_page: state.pages[0]?.id ?? null,
      can_undo: false,
      can_redo: false,
    }
    return null
  })

  const closeProjectSpy = vi.spyOn(commands, 'closeProject').mockImplementation(async () => {
    state.closedExplicitly = true
    state.project = null
    state.pages = []
    state.pageDetails = {}
    return null
  })

  const deleteProjectSpy = vi.spyOn(commands, 'deleteProject').mockImplementation(async (projectPath) => {
    state.projects = state.projects.filter((p) => p.path !== projectPath)
    return null
  })

  const importSpy = vi.spyOn(commands, 'import').mockImplementation(async () => null)
  const importFolderSpy = vi.spyOn(commands, 'importFolderAsProject').mockImplementation(async () => null)

  const setPageChapterSpy = vi
    .spyOn(commands, 'setPageChapter')
    .mockImplementation(async (pageId, chapter) => {
      state.setPageChapterCalls.push({ page: pageId, chapter })
      state.pages = state.pages.map((p) => (p.id === pageId ? { ...p, chapter } : p))
      return null
    })

  const getPagesSpy = vi.spyOn(commands, 'getPages').mockImplementation(async () => {
    if (state.closedExplicitly) return []
    if (state.pages.length > 0) return state.pages
    return queryClient.getQueryData<PageSummary[]>(pagesKey) ?? []
  })

  const getPageSpy = vi.spyOn(commands, 'getPage').mockImplementation(async () => {
    return getActivePageDetail()
  })

  const selectPageSpy = vi.spyOn(commands, 'selectPage').mockImplementation(async (pageId) => {
    const project: ProjectInfo = state.project ?? {
      name: 'Imported Project',
      revision: 1,
      active_page: pageId,
      can_undo: false,
      can_redo: false,
    }
    project.active_page = pageId
    state.project = project
    const pages =
      state.pages.length > 0 ? state.pages : (queryClient.getQueryData<PageSummary[]>(pagesKey) ?? [])
    const summary = pages.find((p) => p.id === pageId)
    const detail: Page = state.pageDetails[pageId] ?? {
      id: pageId,
      label: summary?.label ?? pageId,
      size: summary?.size ?? { width: 1200, height: 1800 },
      layers: [createSampleTextLayer(pageId)],
      regions: [],
    }
    state.pageDetails[pageId] = detail
    return { project, page: detail }
  })

  const getGlossarySpy = vi.spyOn(commands, 'getGlossary').mockImplementation(async () => {
    return state.glossary
  })

  const getFontsSpy = vi.spyOn(commands, 'getFonts').mockImplementation(async () => {
    return state.fonts
  })

  const getThumbnailSpy = vi.spyOn(commands, 'getThumbnail').mockImplementation(async () => {
    return Array.from(createValidWebpBytes())
  })

  const processSpy = vi.spyOn(commands, 'process').mockImplementation(async (scope, operation) => {
    state.processCalls.push({ scope, operation })
    return `job_${state.processCalls.length}`
  })

  const setTranslationSpy = vi
    .spyOn(commands, 'setTranslation')
    .mockImplementation(async (layer, text) => {
      state.translationCalls.push({ layer, text })
      return null
    })

  const getAgentStatusSpy = vi.spyOn(commands, 'getAgentStatus').mockImplementation(
    async (): Promise<AgentStatus> => ({
      account: null,
      models: [],
      config: { model: null, reasoning: 'medium' },
      running: null,
    }),
  )

  const getPreferencesSpy = vi.spyOn(commands, 'getPreferences').mockImplementation(async () => {
    return {} as Preferences
  })

  const getTranslationModelsSpy = vi
    .spyOn(commands, 'getTranslationModels')
    .mockImplementation(async () => [])

  const renamePageSpy = vi.spyOn(commands, 'renamePage').mockImplementation(async (pageId, label) => {
    state.pages = state.pages.map((p) => (p.id === pageId ? { ...p, label } : p))
    if (state.pageDetails[pageId]) {
      state.pageDetails[pageId] = { ...state.pageDetails[pageId], label }
    }
    return null
  })

  const deletePagesSpy = vi.spyOn(commands, 'deletePages').mockImplementation(async (ids) => {
    const idSet = new Set(ids)
    state.pages = state.pages.filter((p) => !idSet.has(p.id))
    return null
  })

  if (state.project) {
    queryClient.setQueryData(projectKey, state.project)
    queryClient.setQueryData(pagesKey, state.pages)
    const active = getActivePageDetail()
    if (active) {
      queryClient.setQueryData(pageKey, active)
    }
    queryClient.setQueryData(glossaryKey(state.project.name), state.glossary)
    queryClient.setQueryData(fontsKey, state.fonts)
  }

  return {
    state,
    spies: {
      getProject: getProjectSpy,
      listProjects: listProjectsSpy,
      createProject: createProjectSpy,
      openProject: openProjectSpy,
      closeProject: closeProjectSpy,
      deleteProject: deleteProjectSpy,
      import: importSpy,
      importFolderAsProject: importFolderSpy,
      setPageChapter: setPageChapterSpy,
      getPages: getPagesSpy,
      getPage: getPageSpy,
      selectPage: selectPageSpy,
      getGlossary: getGlossarySpy,
      getFonts: getFontsSpy,
      getThumbnail: getThumbnailSpy,
      process: processSpy,
      setTranslation: setTranslationSpy,
      getAgentStatus: getAgentStatusSpy,
      getPreferences: getPreferencesSpy,
      getTranslationModels: getTranslationModelsSpy,
      renamePage: renamePageSpy,
      deletePages: deletePagesSpy,
    },
  }
}

export interface MockSourceCatalogItem {
  id: string
  title: string
  altTitles?: string[]
  author?: string
  description?: string
  languages?: string[]
  chapters: Array<{
    id: string
    chapterNumber: string
    volume?: string
    title?: string
    language: string
    publishedAt?: string
    pages: Array<{
      index: number
      url: string
      format?: 'png' | 'jpeg' | 'webp'
      corrupt?: boolean
      empty?: boolean
      status?: number
    }>
  }>
}

export const DEFAULT_MOCK_MANGA_CATALOG: MockSourceCatalogItem[] = [
  {
    id: 'manga-alpha',
    title: 'Koharu Chronicles',
    altTitles: ['小春クロニクル'],
    author: 'A. Sato',
    description: 'Slice of life comic series for testing.',
    languages: ['ja', 'en'],
    chapters: [
      {
        id: 'ch-alpha-1',
        chapterNumber: '1',
        volume: '1',
        title: 'Spring Awakening',
        language: 'ja',
        publishedAt: '2026-01-01T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/alpha-ch1-p1.png', format: 'png' },
          { index: 1, url: 'https://mock.koharu.test/images/alpha-ch1-p2.jpg', format: 'jpeg' },
          { index: 2, url: 'https://mock.koharu.test/images/alpha-ch1-p3.webp', format: 'webp' },
        ],
      },
      {
        id: 'ch-alpha-2',
        chapterNumber: '2',
        volume: '1',
        title: 'Cherry Blossom Path',
        language: 'ja',
        publishedAt: '2026-01-08T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/alpha-ch2-p1.png', format: 'png' },
          { index: 1, url: 'https://mock.koharu.test/images/alpha-ch2-p2.jpg', format: 'jpeg' },
        ],
      },
      {
        id: 'ch-alpha-3',
        chapterNumber: '3',
        volume: '1',
        title: 'Summer Festival',
        language: 'en',
        publishedAt: '2026-01-15T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/alpha-ch3-p1.webp', format: 'webp' },
        ],
      },
    ],
  },
  {
    id: 'manga-beta',
    title: 'Starlight Atelier',
    altTitles: ['星明りのアトリエ'],
    author: 'M. Takahashi',
    description: 'Workshop adventures in a fantasy town.',
    languages: ['ja'],
    chapters: [
      {
        id: 'ch-beta-1',
        chapterNumber: '1',
        title: 'First Brushstroke',
        language: 'ja',
        publishedAt: '2026-02-01T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/beta-ch1-p1.png', format: 'png' },
        ],
      },
      {
        id: 'ch-beta-2',
        chapterNumber: '2',
        title: 'Night Market',
        language: 'ja',
        publishedAt: '2026-02-05T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/beta-ch2-p1.png', format: 'png' },
          { index: 1, url: 'https://mock.koharu.test/images/beta-ch2-p2.png', format: 'png' },
        ],
      },
    ],
  },
  {
    id: 'manga-gamma',
    title: 'Cyber Samurai Zero',
    author: 'K. Tanaka',
    description: 'Neon skyline action manga.',
    languages: ['en', 'ja'],
    chapters: [
      {
        id: 'ch-gamma-1',
        chapterNumber: '10',
        title: 'Electric Rain',
        language: 'en',
        publishedAt: '2026-03-01T00:00:00Z',
        pages: [
          { index: 0, url: 'https://mock.koharu.test/images/gamma-ch10-p1.jpg', format: 'jpeg' },
        ],
      },
    ],
  },
]

export interface MockSourceFetchOptions {
  catalog?: MockSourceCatalogItem[]
  customCatalog?: MockSourceCatalogItem[]
  forceStatusByUrlSubstring?: Record<string, number>
  networkErrorSubstrings?: string[]
  malformedJsonSubstrings?: string[]
  missingFieldsSubstrings?: string[]
  corruptImageSubstrings?: string[]
  emptyImageSubstrings?: string[]
  delayMs?: number
  onRequest?: (url: string, init?: RequestInit) => void
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function binaryResponse(bytes: Uint8Array, contentType: string, status = 200): Response {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Response(copy.buffer, {
    status,
    headers: { 'Content-Type': contentType },
  })
}

async function waitWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function installMockSourceFetch(options?: MockSourceFetchOptions) {
  const catalog = options?.catalog ?? DEFAULT_MOCK_MANGA_CATALOG
  const customCatalog = options?.customCatalog ?? [
    {
      id: 'custom-manga-1',
      title: 'Custom Feed Horizon',
      author: 'Indie Creator',
      description: 'Delivered from a custom JSON feed.',
      languages: ['ja', 'en'],
      chapters: [
        {
          id: 'custom-ch-1',
          chapterNumber: '1',
          title: 'Custom Dawn',
          language: 'ja',
          publishedAt: '2026-04-01T00:00:00Z',
          pages: [
            { index: 0, url: 'https://mock.koharu.test/images/custom-p1.png', format: 'png' },
            { index: 1, url: 'https://mock.koharu.test/images/custom-p2.webp', format: 'webp' },
          ],
        },
        {
          id: 'custom-ch-2',
          chapterNumber: '2',
          title: 'Custom Dusk',
          language: 'en',
          publishedAt: '2026-04-02T00:00:00Z',
          pages: [
            { index: 0, url: 'https://mock.koharu.test/images/custom-p3.jpg', format: 'jpeg' },
          ],
        },
      ],
    },
  ]
  const allCatalog = [...catalog, ...customCatalog]
  const requests: string[] = []

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    requests.push(url)
    options?.onRequest?.(url, init)

    await waitWithAbort(options?.delayMs ?? 0, init?.signal)

    if (url.includes('translate.googleapis.com/translate_a/single')) {
      return jsonResponse([[['Translated line', '原文', null, null, 1]], null, 'ja'])
    }

    for (const needle of options?.networkErrorSubstrings ?? []) {
      if (url.includes(needle)) {
        throw new TypeError(`Network failure for ${url}`)
      }
    }

    for (const [needle, status] of Object.entries(options?.forceStatusByUrlSubstring ?? {})) {
      if (url.includes(needle)) {
        return jsonResponse({ error: `Simulated HTTP ${status}` }, status)
      }
    }

    for (const needle of options?.malformedJsonSubstrings ?? []) {
      if (url.includes(needle)) {
        return new Response('{broken-json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
    }

    for (const needle of options?.missingFieldsSubstrings ?? []) {
      if (url.includes(needle)) {
        return jsonResponse({ unexpected: true, ok: true }, 200)
      }
    }

    for (const needle of options?.corruptImageSubstrings ?? []) {
      if (url.includes(needle)) {
        return binaryResponse(createCorruptImageBytes(), 'image/png', 200)
      }
    }

    for (const needle of options?.emptyImageSubstrings ?? []) {
      if (url.includes(needle)) {
        return binaryResponse(new Uint8Array(0), 'image/png', 200)
      }
    }

    const parsed = new URL(url, 'http://127.0.0.1')
    const pathname = parsed.pathname

    // Explicit error routes
    if (pathname.includes('/error/404')) {
      return jsonResponse({ error: 'Not Found' }, 404)
    }
    if (pathname.includes('/error/500')) {
      return jsonResponse({ error: 'Internal Server Error' }, 500)
    }
    if (pathname.includes('/error/malformed')) {
      return new Response('{not json', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (pathname.includes('/error/corrupt-image')) {
      return binaryResponse(createCorruptImageBytes(), 'image/png', 200)
    }

    // Image endpoints (generic + MangaDex data)
    for (const manga of allCatalog) {
      for (const ch of manga.chapters) {
        for (const page of ch.pages) {
          if (url === page.url || pathname.endsWith(new URL(page.url).pathname)) {
            if (page.status && page.status >= 400) {
              return jsonResponse({ error: `Image HTTP ${page.status}` }, page.status)
            }
            if (page.corrupt) {
              return binaryResponse(createCorruptImageBytes(), 'image/png', 200)
            }
            if (page.empty) {
              return binaryResponse(new Uint8Array(0), 'image/png', 200)
            }
            if (page.format === 'jpeg' || page.url.endsWith('.jpg') || page.url.endsWith('.jpeg')) {
              return binaryResponse(createValidJpegBytes(), 'image/jpeg', 200)
            }
            if (page.format === 'webp' || page.url.endsWith('.webp')) {
              return binaryResponse(createValidWebpBytes(), 'image/webp', 200)
            }
            return binaryResponse(createValidPngBytes(), 'image/png', 200)
          }
        }
      }
    }

    if (pathname.startsWith('/data/') || pathname.startsWith('/data-saver/') || pathname.startsWith('/images/')) {
      if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) {
        return binaryResponse(createValidJpegBytes(), 'image/jpeg', 200)
      }
      if (pathname.endsWith('.webp')) {
        return binaryResponse(createValidWebpBytes(), 'image/webp', 200)
      }
      return binaryResponse(createValidPngBytes(), 'image/png', 200)
    }

    // MangaDex v5: /at-home/server/:chapterId
    const atHomeMatch = pathname.match(/^\/at-home\/server\/([^/]+)$/)
    if (atHomeMatch) {
      const chapterId = decodeURIComponent(atHomeMatch[1])
      const chapter = allCatalog.flatMap((m) => m.chapters).find((c) => c.id === chapterId)
      if (!chapter) {
        return jsonResponse({ result: 'error', errors: [{ status: 404, detail: 'Chapter not found' }] }, 404)
      }
      const files = chapter.pages.map((p, idx) => {
        const ext = p.format === 'jpeg' ? 'jpg' : p.format === 'webp' ? 'webp' : 'png'
        return `p${idx + 1}.${ext}`
      })
      return jsonResponse({
        result: 'ok',
        baseUrl: 'https://uploads.mangadex.org',
        chapter: {
          hash: chapterId,
          data: files,
          dataSaver: files,
        },
      })
    }

    // MangaDex v5: /manga/:id/feed
    const mdFeedMatch = pathname.match(/^\/manga\/([^/]+)\/feed$/)
    if (mdFeedMatch) {
      const mangaId = decodeURIComponent(mdFeedMatch[1])
      const manga = allCatalog.find((m) => m.id === mangaId)
      if (!manga) {
        return jsonResponse({ result: 'ok', response: 'collection', data: [], total: 0 })
      }
      const data = manga.chapters.map((ch) => ({
        id: ch.id,
        type: 'chapter',
        attributes: {
          volume: ch.volume ?? null,
          chapter: ch.chapterNumber,
          title: ch.title ?? null,
          translatedLanguage: ch.language,
          pages: ch.pages.length,
          publishAt: ch.publishedAt ?? '2026-01-01T00:00:00Z',
        },
      }))
      return jsonResponse({ result: 'ok', response: 'collection', data, limit: 100, offset: 0, total: data.length })
    }

    // MangaDex v5: /manga (popular or title search)
    if (pathname === '/manga' || pathname === '/manga/') {
      const q = (parsed.searchParams.get('title') ?? '').trim().toLowerCase()
      const filtered = q
        ? catalog.filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              (m.altTitles ?? []).some((a) => a.toLowerCase().includes(q)),
          )
        : catalog
      const data = filtered.map((m) => ({
        id: m.id,
        type: 'manga',
        attributes: {
          title: { en: m.title },
          altTitles: (m.altTitles ?? []).map((t) => ({ ja: t })),
          description: { en: m.description ?? '' },
          availableTranslatedLanguages: m.languages ?? ['ja', 'en'],
        },
        relationships: m.author
          ? [{ id: `author-${m.id}`, type: 'author', attributes: { name: m.author } }]
          : [],
      }))
      return jsonResponse({ result: 'ok', response: 'collection', data, limit: 25, offset: 0, total: data.length })
    }

    // Generic JSON feed: single-document feed.json or custom JSON URL
    const useCustom =
      parsed.hostname.includes('custom') ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      pathname.includes('custom') ||
      pathname.endsWith('.json')

    const activeSet = useCustom ? customCatalog : catalog

    if (pathname.endsWith('.json') || pathname === '/' || pathname === '/feed') {
      return jsonResponse({
        id: 'custom-json-feed',
        name: 'Custom JSON Feed',
        manga: activeSet.map((m) => ({
          id: m.id,
          title: m.title,
          altTitles: m.altTitles ?? [],
          author: m.author,
          description: m.description,
          languages: m.languages ?? ['ja', 'en'],
          chapters: m.chapters.map((c) => ({
            id: c.id,
            chapterNumber: c.chapterNumber,
            volume: c.volume,
            title: c.title,
            language: c.language,
            pageCount: c.pages.length,
            publishedAt: c.publishedAt,
            pages: c.pages.map((p) => ({
              index: p.index,
              url: p.url,
              mimeTypeHint:
                p.format === 'jpeg' ? 'image/jpeg' : p.format === 'webp' ? 'image/webp' : 'image/png',
            })),
          })),
        })),
      })
    }

    if (pathname === '/popular' || pathname === '/search') {
      const q = (parsed.searchParams.get('q') ?? parsed.searchParams.get('query') ?? '')
        .trim()
        .toLowerCase()
      const items = q
        ? activeSet.filter(
            (m) =>
              m.title.toLowerCase().includes(q) ||
              (m.altTitles ?? []).some((a) => a.toLowerCase().includes(q)),
          )
        : activeSet
      return jsonResponse({
        manga: items.map((m) => ({
          id: m.id,
          title: m.title,
          altTitles: m.altTitles ?? [],
          author: m.author,
          description: m.description,
          languages: m.languages ?? ['ja', 'en'],
        })),
      })
    }

    const restChaptersMatch = pathname.match(/^\/manga\/([^/]+)\/chapters$/)
    if (restChaptersMatch) {
      const mangaId = decodeURIComponent(restChaptersMatch[1])
      const manga = allCatalog.find((m) => m.id === mangaId)
      return jsonResponse({
        chapters: (manga?.chapters ?? []).map((c) => ({
          id: c.id,
          mangaId,
          chapterNumber: c.chapterNumber,
          volume: c.volume,
          title: c.title,
          language: c.language,
          pageCount: c.pages.length,
          publishedAt: c.publishedAt,
        })),
      })
    }

    const restPagesMatch = pathname.match(/^\/chapter\/([^/]+)\/pages$/)
    if (restPagesMatch) {
      const chapterId = decodeURIComponent(restPagesMatch[1])
      const chapter = allCatalog.flatMap((m) => m.chapters).find((c) => c.id === chapterId)
      return jsonResponse({
        pages: (chapter?.pages ?? []).map((p) => ({
          index: p.index,
          url: p.url,
          mimeTypeHint:
            p.format === 'jpeg' ? 'image/jpeg' : p.format === 'webp' ? 'image/webp' : 'image/png',
        })),
      })
    }

    return jsonResponse({ error: `Unhandled mock route: ${url}` }, 404)
  })

  return { spy, requests, allCatalog }
}

export function renderWithProviders(ui: ReactNode) {
  return testingRender(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TooltipProvider, { delay: 0 }, ui),
    ),
  )
}

export function renderKoharuApp() {
  return renderWithProviders(createElement(KoharuApp))
}

export async function openAddSourceFromStartView(user = userEvent.setup()): Promise<HTMLElement> {
  await screen.findByRole('heading', { name: 'Projects' })
  const addSourceBtn = await screen.findByRole('button', { name: /add source/i })
  await waitFor(() => expect(addSourceBtn).toBeEnabled())
  await user.click(addSourceBtn)
  return screen.findByRole('dialog')
}

export async function openAddSourceFromTitleBar(user = userEvent.setup()): Promise<HTMLElement> {
  const fileMenu = screen.getByRole('menuitem', { name: 'File' })
  await user.click(fileMenu)
  const addSourceItem = await screen.findByRole('menuitem', { name: /add source/i })
  expect(addSourceItem).not.toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(addSourceItem)
  return screen.findByRole('dialog')
}

export async function openAddSourceFromPageRail(user = userEvent.setup()): Promise<HTMLElement> {
  const addSourceBtn = await screen.findByRole('button', { name: /add source/i })
  await waitFor(() => expect(addSourceBtn).toBeEnabled())
  await user.click(addSourceBtn)
  return screen.findByRole('dialog')
}

export function findSourceSearchInput(dialog: HTMLElement): HTMLElement {
  const scope = within(dialog)
  const combobox = scope.queryByRole('combobox')
  if (combobox && (combobox.tagName === 'INPUT' || combobox.tagName === 'TEXTAREA')) {
    return combobox
  }
  const searchbox = scope.queryByRole('searchbox')
  if (searchbox) return searchbox
  const byPlaceholder = scope.queryByPlaceholderText(/search|source|manga|title/i)
  if (byPlaceholder) return byPlaceholder
  const byLabel = scope.queryByLabelText(/search|source|manga|query/i)
  if (byLabel) return byLabel
  const textboxes = scope.queryAllByRole('textbox')
  if (textboxes.length > 0) return textboxes[0]
  throw new Error('Could not locate Add Source search input/combobox inside dialog')
}

export async function selectMangaInDialog(
  dialog: HTMLElement,
  mangaTitle: string | RegExp,
  user = userEvent.setup(),
): Promise<void> {
  const scope = within(dialog)
  const item = await scope.findByText(mangaTitle)
  const clickable = item.closest('button, [role="option"], [role="listitem"], [role="button"]') ?? item
  await user.click(clickable)
}

export async function getChapterCheckboxes(dialog: HTMLElement): Promise<HTMLElement[]> {
  return within(dialog).findAllByRole('checkbox')
}

export function findConfirmImportButton(dialog: HTMLElement): HTMLElement {
  const buttons = within(dialog).getAllByRole('button')
  const match = buttons.find((btn) => {
    const label = btn.textContent?.trim() ?? btn.getAttribute('aria-label') ?? ''
    return /import|download selected|confirm/i.test(label) && !/cancel|close|clear/i.test(label)
  })
  if (!match) {
    throw new Error('Could not locate confirm/import button inside Add Source dialog')
  }
  return match
}

export async function triggerCustomSourceAdd(
  dialog: HTMLElement,
  sourceName: string,
  sourceUrl: string,
  user = userEvent.setup(),
): Promise<void> {
  const scope = within(dialog)
  const toggleBtn = scope.queryByRole('button', { name: /add custom source|custom source|new source/i })
  if (toggleBtn) {
    await user.click(toggleBtn)
  }

  const urlInput =
    scope.queryByLabelText(/url|endpoint|feed/i) ??
    scope.queryByPlaceholderText(/https?:\/\/|url|feed/i)
  if (!urlInput) {
    throw new Error('Could not locate custom source URL input inside dialog')
  }

  const nameInput =
    scope.queryByLabelText(/source name|name/i) ??
    scope.queryByPlaceholderText(/source name|custom name/i)

  if (nameInput && nameInput !== urlInput) {
    await user.clear(nameInput)
    await user.type(nameInput, sourceName)
  }

  await user.clear(urlInput)
  await user.type(urlInput, sourceUrl)

  const submitBtn = scope
    .getAllByRole('button')
    .find((btn) => /add source|save source|add feed|connect|save/i.test(btn.textContent ?? ''))
  if (!submitBtn) {
    throw new Error('Could not locate submit button for custom source URL')
  }
  await user.click(submitBtn)
}

export async function assertEditorReadyToTranslate(expectedProjectName?: string | RegExp) {
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.queryByRole('heading', { name: 'Projects' })).not.toBeInTheDocument()
  if (expectedProjectName) {
    await waitFor(() => {
      expect(screen.getAllByText(expectedProjectName).length).toBeGreaterThanOrEqual(1)
    })
  }
  const runProcessingBtn = await screen.findByRole('button', { name: 'Run processing' })
  await waitFor(() => expect(runProcessingBtn).toBeEnabled())
  return { runProcessingBtn }
}

export function setMinimalActiveProjectState(projectName = 'Active Manga') {
  const fixture = createActiveProjectFixture({ projectName })
  useKoharuStore.setState({
    selectedPages: [fixture.pages[0].id],
    selectedLayers: [],
  })
  return fixture
}
