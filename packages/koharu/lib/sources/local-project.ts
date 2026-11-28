import {
  commands,
  type BalloonShape,
  type CharacterProfile,
  type EntityId,
  type Frame,
  type GeometryUpdate,
  type GlossaryEntryDraft,
  type GlossaryEntryId,
  type GlossaryEntryPatch,
  type GlossaryEntryView,
  type GlossaryImportPreview,
  type GlossaryImportStrategy,
  type GlossaryLintIssue,
  type GlossaryScanReport,
  type GlossaryView,
  type LanguageMismatch,
  type Layer,
  type LayerCommit,
  type Page,
  type PageSelection,
  type PageSummary,
  type Point,
  type ProjectInfo,
  type ProjectSummary,
  type TrashItem,
  type TypographyUpdate,
} from '@koharu/bridge/protocol'

import { detectImageMimeType, parseImageDimensions } from './downloader'
import {
  SourceError,
  type DownloadedChapter,
  type ImportProgress,
  type SourceManga,
  type SupportedImageMimeType,
} from './types'

export interface LocalPageRecord {
  id: string
  label: string
  width: number
  height: number
  sourceAsset: string
  chapter: string | null
  mimeType: SupportedImageMimeType
  bytes: Uint8Array
  layers: Layer[]
  isSeededPlaceholder?: boolean
}

export interface LocalGlossaryState {
  enabled: boolean
  sourceLanguage: string | null
  targetLanguage: string | null
  savedSourceFingerprint: string | null
  entries: GlossaryEntryView[]
}

export interface LocalProjectRecord {
  name: string
  path: string
  revision: number
  activePageId: string | null
  pages: LocalPageRecord[]
  glossary?: LocalGlossaryState
}

interface LocalProjectSnapshot {
  revision: number
  activePageId: string | null
  pages: LocalPageRecord[]
}

interface SerializedLocalPage {
  id: string
  label: string
  width: number
  height: number
  sourceAsset: string
  chapter: string | null
  mimeType: SupportedImageMimeType
  bytes: ArrayBuffer
  layers: Layer[]
  isSeededPlaceholder?: boolean
}

interface SerializedLocalProject {
  name: string
  path: string
  revision: number
  activePageId: string | null
  pages: SerializedLocalPage[]
  glossary?: LocalGlossaryState
}

export interface LocalHydrationPayload {
  project: ProjectInfo
  pages: PageSummary[]
  activePage: Page | null
  thumbnails: ReadonlyArray<{ asset: string; bytes: Uint8Array }>
  projectPath?: string
  importedPageIds?: string[]
}

function hasTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  )
}

function createEmptyGlossaryState(): LocalGlossaryState {
  return {
    enabled: true,
    sourceLanguage: null,
    targetLanguage: null,
    savedSourceFingerprint: null,
    entries: [],
  }
}

function cloneGlossaryState(glossary?: LocalGlossaryState): LocalGlossaryState {
  if (!glossary) return createEmptyGlossaryState()
  return {
    enabled: glossary.enabled,
    sourceLanguage: glossary.sourceLanguage,
    targetLanguage: glossary.targetLanguage,
    savedSourceFingerprint: glossary.savedSourceFingerprint,
    entries: glossary.entries.map((entry) => structuredClone(entry)),
  }
}

const IDB_NAME = 'koharu_local_projects_v1'
const IDB_STORE = 'projects'
const IDB_VERSION = 1

function slugifyProjectPath(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `local://${slug || 'project'}`
}

export function formatChapterLabel(chapter: DownloadedChapter['chapter']): string {
  const base = `Ch. ${chapter.chapterNumber}`
  return chapter.title?.trim() ? `${base} — ${chapter.title.trim()}` : base
}

function cloneLayers(layers: readonly Layer[]): Layer[] {
  return layers.map((layer) => structuredClone(layer))
}

function clonePageRecord(page: LocalPageRecord): LocalPageRecord {
  return {
    ...page,
    layers: cloneLayers(page.layers),
  }
}

function toPageSummary(page: LocalPageRecord): PageSummary {
  return {
    id: page.id,
    label: page.label,
    size: { width: page.width, height: page.height },
    source_asset: page.sourceAsset,
    layer_count: page.layers.length,
    chapter: page.chapter,
  }
}

function toPage(page: LocalPageRecord): Page {
  return {
    id: page.id,
    label: page.label,
    size: { width: page.width, height: page.height },
    layers: cloneLayers(page.layers),
    regions: [],
  }
}

function createArtworkLayer(
  pageId: string,
  width: number,
  height: number,
  sourceAsset: string,
): Layer {
  return {
    type: 'artwork',
    id: `${pageId}:artwork`,
    parent: null,
    geometry: {
      points: [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ],
    },
    visibility: { visible: true, opacity: 1 },
    image: sourceAsset,
  }
}

function createDefaultTextLayer(
  id: string,
  layout: 'point' | 'paragraph',
  points: Point[],
): Extract<Layer, { type: 'text' }> {
  return {
    type: 'text',
    id,
    parent: null,
    geometry: { points },
    angle_degrees: 0,
    visibility: { visible: true, opacity: 1 },
    content: {
      id: `${id}:content`,
      source: null,
      translation: null,
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: null,
      font_weight: 400,
      font_style: 'normal',
      size: 20,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: 'Vertical',
    },
    layout,
    automatic_region: null,
    speaker: null,
    balloon_shape: null,
  }
}

function openProjectsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'path' })
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbPutProject(project: LocalProjectRecord): Promise<void> {
  const db = await openProjectsDb()
  if (!db) return
  try {
    const serialized: SerializedLocalProject = {
      name: project.name,
      path: project.path,
      revision: project.revision,
      activePageId: project.activePageId,
      glossary: project.glossary ? cloneGlossaryState(project.glossary) : undefined,
      pages: project.pages.map((p) => {
        const copy = new Uint8Array(p.bytes.byteLength)
        copy.set(p.bytes)
        return {
          id: p.id,
          label: p.label,
          width: p.width,
          height: p.height,
          sourceAsset: p.sourceAsset,
          chapter: p.chapter,
          mimeType: p.mimeType,
          bytes: copy.buffer,
          layers: cloneLayers(p.layers),
          isSeededPlaceholder: p.isSeededPlaceholder,
        }
      }),
    }
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(serialized)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch {
    // Fallback silently to in-memory storage
  } finally {
    db.close()
  }
}

async function idbDeleteProject(path: string): Promise<void> {
  const db = await openProjectsDb()
  if (!db) return
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).delete(path)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  } catch {
    // Ignore IDB errors
  } finally {
    db.close()
  }
}

async function idbLoadAllProjects(): Promise<LocalProjectRecord[]> {
  const db = await openProjectsDb()
  if (!db) return []
  try {
    return await new Promise<LocalProjectRecord[]>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).getAll()
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as SerializedLocalProject[]) : []
        resolve(
          rows.map((row) => ({
            name: row.name,
            path: row.path,
            revision: row.revision,
            activePageId: row.activePageId,
            glossary: row.glossary ? cloneGlossaryState(row.glossary) : createEmptyGlossaryState(),
            pages: row.pages.map((p) => ({
              id: p.id,
              label: p.label,
              width: p.width,
              height: p.height,
              sourceAsset: p.sourceAsset,
              chapter: p.chapter,
              mimeType: p.mimeType,
              bytes: new Uint8Array(p.bytes),
              layers: p.layers,
              isSeededPlaceholder: p.isSeededPlaceholder,
            })),
          })),
        )
      }
      req.onerror = () => resolve([])
    })
  } catch {
    return []
  } finally {
    db.close()
  }
}

export class LocalProjectBackend {
  private readonly projects = new Map<string, LocalProjectRecord>()
  private activeProjectPath: string | null = null
  private undoStack: LocalProjectSnapshot[] = []
  private redoStack: LocalProjectSnapshot[] = []
  private idCounter = 0
  private hydratePromise: Promise<void> | null = null
  private readonly stateListeners = new Set<(hydration: LocalHydrationPayload | null) => void>()

  isActive(): boolean {
    return this.activeProjectPath !== null && this.projects.has(this.activeProjectPath)
  }

  getActiveProjectPath(): string | null {
    return this.isActive() ? this.activeProjectPath : null
  }

  clearActiveProject(): void {
    this.activeProjectPath = null
    this.undoStack = []
    this.redoStack = []
  }

  subscribeState(listener: (hydration: LocalHydrationPayload | null) => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  private emitStateChange(): void {
    const payload = this.getHydrationPayload()
    for (const listener of this.stateListeners) {
      listener(payload)
    }
  }

  private nextId(prefix: string): string {
    this.idCounter += 1
    return `${prefix}-${Date.now().toString(36)}-${this.idCounter}`
  }

  private getActiveProject(): LocalProjectRecord | null {
    if (!this.activeProjectPath) return null
    return this.projects.get(this.activeProjectPath) ?? null
  }

  private requireActiveProject(): LocalProjectRecord {
    const project = this.getActiveProject()
    if (!project) {
      throw new SourceError('IMPORT_FAILED', 'No active local project is open.')
    }
    return project
  }

  private pushUndo(project: LocalProjectRecord): void {
    this.undoStack.push({
      revision: project.revision,
      activePageId: project.activePageId,
      pages: project.pages.map(clonePageRecord),
    })
    if (this.undoStack.length > 50) {
      this.undoStack.shift()
    }
    this.redoStack = []
  }

  private buildProjectInfo(project: LocalProjectRecord): ProjectInfo {
    return {
      name: project.name,
      revision: project.revision,
      active_page: project.activePageId,
      can_undo: this.undoStack.length > 0,
      can_redo: this.redoStack.length > 0,
    }
  }

  getHydrationPayload(): LocalHydrationPayload | null {
    const project = this.getActiveProject()
    if (!project) return null
    const activeRecord =
      (project.activePageId
        ? project.pages.find((p) => p.id === project.activePageId)
        : undefined) ??
      project.pages[0] ??
      null
    return {
      project: this.buildProjectInfo(project),
      pages: project.pages.map(toPageSummary),
      activePage: activeRecord ? toPage(activeRecord) : null,
      thumbnails: project.pages
        .filter((p) => !p.isSeededPlaceholder)
        .map((p) => ({ asset: p.sourceAsset, bytes: p.bytes })),
      projectPath: project.path,
    }
  }

  getPageAsset(pageIdOrAsset: string): { bytes: Uint8Array; mimeType: SupportedImageMimeType } | null {
    const project = this.getActiveProject()
    if (!project) return null
    const page = project.pages.find(
      (p) => p.id === pageIdOrAsset || p.sourceAsset === pageIdOrAsset,
    )
    if (!page || page.isSeededPlaceholder) return null
    return { bytes: page.bytes, mimeType: page.mimeType }
  }

  getPageImageBytes(pageId: string): { bytes: Uint8Array; mimeType: SupportedImageMimeType } | null {
    const project = this.getActiveProject()
    if (!project) return null
    const page = project.pages.find((p) => p.id === pageId)
    if (!page || page.isSeededPlaceholder) return null
    return { bytes: page.bytes, mimeType: page.mimeType }
  }

  async hydrateFromStorage(): Promise<void> {
    if (!this.hydratePromise) {
      this.hydratePromise = idbLoadAllProjects()
        .then((stored) => {
          for (const item of stored) {
            if (!this.projects.has(item.path)) {
              this.projects.set(item.path, item)
            }
          }
        })
        .catch(() => undefined)
    }
    await this.hydratePromise
  }

  reset(): void {
    this.projects.clear()
    this.activeProjectPath = null
    this.undoStack = []
    this.redoStack = []
    this.idCounter = 0
    this.hydratePromise = null
  }

  seedActiveProject(projectInfo: ProjectInfo, pages: readonly PageSummary[]): void {
    const name = projectInfo.name
    const path = slugifyProjectPath(name)
    const fallbackPng = new Uint8Array([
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
    const records: LocalPageRecord[] = pages.map((p) => ({
      id: p.id,
      label: p.label,
      width: p.size.width,
      height: p.size.height,
      sourceAsset: p.source_asset || `local-asset://${p.id}/page.png`,
      chapter: p.chapter ?? null,
      mimeType: 'image/png',
      bytes: fallbackPng,
      layers: [createArtworkLayer(p.id, p.size.width, p.size.height, p.source_asset || `local-asset://${p.id}/page.png`)],
      isSeededPlaceholder: true,
    }))
    this.projects.set(path, {
      name,
      path,
      revision: projectInfo.revision,
      activePageId: projectInfo.active_page ?? records[0]?.id ?? null,
      pages: records,
      glossary: createEmptyGlossaryState(),
    })
    this.activeProjectPath = path
  }

  importChapters(options: {
    manga: SourceManga
    chapters: DownloadedChapter[]
    targetProjectName?: string
    mode: 'new-project' | 'active-project'
    onProgress?: (progress: ImportProgress) => void
  }): LocalHydrationPayload {
    const { manga, chapters, targetProjectName, mode, onProgress } = options
    const totalPages = chapters.reduce((sum, ch) => sum + ch.pages.length, 0)

    if (chapters.length === 0 || totalPages === 0) {
      throw new SourceError('EMPTY_SELECTION', 'No downloaded pages were provided for import.')
    }

    let project: LocalProjectRecord
    if (mode === 'active-project') {
      project = this.requireActiveProject()
      this.pushUndo(project)
    } else {
      const name = (targetProjectName?.trim() || manga.title.trim() || 'Imported Manga').trim()
      const basePath = slugifyProjectPath(name)
      let uniquePath = basePath
      let suffix = 2
      while (this.projects.has(uniquePath)) {
        uniquePath = `${basePath}-${suffix}`
        suffix += 1
      }
      project = {
        name,
        path: uniquePath,
        revision: 0,
        activePageId: null,
        pages: [],
        glossary: createEmptyGlossaryState(),
      }
      this.undoStack = []
      this.redoStack = []
    }

    onProgress?.({
      phase: 'creating-project',
      completedPages: 0,
      totalPages,
    })

    const newPageRecords: LocalPageRecord[] = []
    let importedSoFar = 0

    for (const entry of chapters) {
      const chapterLabel = formatChapterLabel(entry.chapter)
      for (const page of entry.pages) {
        const detectedMime = detectImageMimeType(page.bytes)
        if (!detectedMime) {
          throw new SourceError(
            'INVALID_IMAGE',
            `Page "${page.filename}" does not contain valid PNG, JPEG, or WebP data.`,
          )
        }
        const dims = parseImageDimensions(page.bytes, detectedMime) ?? { width: 800, height: 1200 }
        const pageId = this.nextId('page')
        const sourceAsset = `local-asset://${pageId}/${page.filename}`
        const label = `Ch.${entry.chapter.chapterNumber} - ${page.filename}`
        const bytesCopy = new Uint8Array(page.bytes.byteLength)
        bytesCopy.set(page.bytes)

        newPageRecords.push({
          id: pageId,
          label,
          width: dims.width,
          height: dims.height,
          sourceAsset,
          chapter: chapterLabel,
          mimeType: detectedMime,
          bytes: bytesCopy,
          layers: [createArtworkLayer(pageId, dims.width, dims.height, sourceAsset)],
        })

        importedSoFar += 1
        onProgress?.({
          phase: 'importing-pages',
          completedPages: importedSoFar,
          totalPages,
          currentChapterTitle: chapterLabel,
        })
      }
    }

    project.pages.push(...newPageRecords)
    project.revision += 1
    if (!project.activePageId || mode === 'new-project') {
      project.activePageId = newPageRecords[0]!.id
    }

    this.projects.set(project.path, project)
    this.activeProjectPath = project.path
    void idbPutProject(project)

    onProgress?.({
      phase: 'opening',
      completedPages: totalPages,
      totalPages,
    })

    const payload: LocalHydrationPayload = {
      ...this.getHydrationPayload()!,
      projectPath: project.path,
      importedPageIds: newPageRecords.map((p) => p.id),
    }
    this.emitStateChange()
    return payload
  }

  createProject(name: string): null {
    const trimmed = name.trim() || 'Untitled Project'
    const basePath = slugifyProjectPath(trimmed)
    let uniquePath = basePath
    let suffix = 2
    while (this.projects.has(uniquePath)) {
      uniquePath = `${basePath}-${suffix}`
      suffix += 1
    }
    const project: LocalProjectRecord = {
      name: trimmed,
      path: uniquePath,
      revision: 1,
      activePageId: null,
      pages: [],
      glossary: createEmptyGlossaryState(),
    }
    this.undoStack = []
    this.redoStack = []
    this.projects.set(uniquePath, project)
    this.activeProjectPath = uniquePath
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  listProjects(): ProjectSummary[] {
    return Array.from(this.projects.values(), (p) => ({ name: p.name, path: p.path }))
  }

  getProject(): ProjectInfo | null {
    const project = this.getActiveProject()
    return project ? this.buildProjectInfo(project) : null
  }

  getPages(): PageSummary[] {
    const project = this.getActiveProject()
    return project ? project.pages.map(toPageSummary) : []
  }

  getPage(): Page | null {
    const project = this.getActiveProject()
    if (!project || !project.activePageId) return null
    const record = project.pages.find((p) => p.id === project.activePageId)
    return record ? toPage(record) : null
  }

  selectPage(pageId: EntityId): PageSelection {
    const project = this.requireActiveProject()
    const record = project.pages.find((p) => p.id === pageId)
    if (!record) {
      throw new Error(`Page "${pageId}" does not exist in project "${project.name}".`)
    }
    project.activePageId = record.id
    void idbPutProject(project)
    this.emitStateChange()
    return {
      project: this.buildProjectInfo(project),
      page: toPage(record),
    }
  }

  getThumbnail(pageId: EntityId): number[] {
    const project = this.requireActiveProject()
    const record = project.pages.find((p) => p.id === pageId)
    if (!record) return []
    return Array.from(record.bytes)
  }

  prepareCanvasPage(pageId: EntityId): { revision: number; page: Page } | null {
    const project = this.getActiveProject()
    if (!project) return null
    const record = project.pages.find((p) => p.id === pageId)
    if (!record) return null
    return { revision: project.revision, page: toPage(record) }
  }

  openProject(path: string): null {
    const target = this.projects.get(path)
    if (!target) {
      throw new Error(`Local project "${path}" was not found.`)
    }
    this.activeProjectPath = path
    this.undoStack = []
    this.redoStack = []
    this.emitStateChange()
    return null
  }

  deleteProject(path: string): null {
    this.projects.delete(path)
    if (this.activeProjectPath === path) {
      this.activeProjectPath = null
      this.undoStack = []
      this.redoStack = []
      this.emitStateChange()
    }
    void idbDeleteProject(path)
    return null
  }

  closeProject(): null {
    this.activeProjectPath = null
    this.undoStack = []
    this.redoStack = []
    this.emitStateChange()
    return null
  }

  renamePage(pageId: EntityId, label: string): null {
    const project = this.requireActiveProject()
    const record = project.pages.find((p) => p.id === pageId)
    if (!record) return null
    this.pushUndo(project)
    record.label = label
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  deletePages(pageIds: EntityId[]): null {
    const project = this.requireActiveProject()
    const removeSet = new Set(pageIds)
    this.pushUndo(project)
    project.pages = project.pages.filter((p) => !removeSet.has(p.id))
    if (project.activePageId && removeSet.has(project.activePageId)) {
      project.activePageId = project.pages[0]?.id ?? null
    }
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  movePage(pageId: EntityId, index: number): null {
    const project = this.requireActiveProject()
    const currentIndex = project.pages.findIndex((p) => p.id === pageId)
    if (currentIndex < 0) return null
    this.pushUndo(project)
    const [moved] = project.pages.splice(currentIndex, 1)
    const clampedIndex = Math.max(0, Math.min(project.pages.length, index))
    project.pages.splice(clampedIndex, 0, moved!)
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  setPageChapter(pageId: EntityId, chapter: string | null): null {
    const project = this.requireActiveProject()
    const record = project.pages.find((p) => p.id === pageId)
    if (!record) return null
    this.pushUndo(project)
    record.chapter = chapter
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  private requireActivePageRecord(): { project: LocalProjectRecord; page: LocalPageRecord } {
    const project = this.requireActiveProject()
    const page = project.pages.find((p) => p.id === project.activePageId)
    if (!page) {
      throw new Error('No active page is selected.')
    }
    return { project, page }
  }

  addPointText(point: Point): LayerCommit {
    const { project, page } = this.requireActivePageRecord()
    this.pushUndo(project)
    const id = this.nextId('text')
    const layer = createDefaultTextLayer(id, 'point', [
      { x: point.x, y: point.y },
      { x: point.x + 120, y: point.y },
      { x: point.x + 120, y: point.y + 40 },
      { x: point.x, y: point.y + 40 },
    ])
    page.layers.push(layer)
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return { revision: project.revision, layer: id }
  }

  addTextBox(frame: Frame): LayerCommit {
    const { project, page } = this.requireActivePageRecord()
    this.pushUndo(project)
    const id = this.nextId('text')
    const layer = createDefaultTextLayer(id, 'paragraph', [
      { x: frame.x, y: frame.y },
      { x: frame.x + frame.width, y: frame.y },
      { x: frame.x + frame.width, y: frame.y + frame.height },
      { x: frame.x, y: frame.y + frame.height },
    ])
    layer.angle_degrees = frame.angle_degrees
    page.layers.push(layer)
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return { revision: project.revision, layer: id }
  }

  setSourceText(layerId: EntityId, text: string): null {
    const project = this.requireActiveProject()
    for (const page of project.pages) {
      const layer = page.layers.find((candidate) => candidate.id === layerId)
      if (layer && layer.type === 'text') {
        this.pushUndo(project)
        layer.content = {
          ...layer.content,
          source: text.length > 0 ? { text, language: null } : null,
        }
        project.revision += 1
        void idbPutProject(project)
        this.emitStateChange()
        return null
      }
    }
    return null
  }

  setTranslation(layerId: EntityId, text: string | null): null {
    const project = this.requireActiveProject()
    for (const page of project.pages) {
      const layer = page.layers.find((candidate) => candidate.id === layerId)
      if (layer && layer.type === 'text') {
        this.pushUndo(project)
        layer.content = {
          ...layer.content,
          translation: text && text.length > 0 ? { text, language: null } : null,
        }
        project.revision += 1
        void idbPutProject(project)
        this.emitStateChange()
        return null
      }
    }
    return null
  }

  setTypography(updates: TypographyUpdate[]): null {
    const project = this.requireActiveProject()
    this.pushUndo(project)
    const byId = new Map(updates.map((u) => [u.layer, u.typography]))
    for (const page of project.pages) {
      for (const layer of page.layers) {
        if (layer.type === 'text') {
          const next = byId.get(layer.id)
          if (next) layer.typography = { ...next }
        }
      }
    }
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  setGeometry(updates: GeometryUpdate[]): null {
    const project = this.requireActiveProject()
    this.pushUndo(project)
    const byId = new Map(updates.map((u) => [u.layer, u.points]))
    for (const page of project.pages) {
      for (const layer of page.layers) {
        if (layer.type === 'text' || layer.type === 'image' || layer.type === 'artwork') {
          const points = byId.get(layer.id)
          if (points !== undefined) {
            if (layer.type === 'text') {
              layer.geometry = points ? { points } : null
            } else if (points) {
              layer.geometry = { points }
            }
          }
        }
      }
    }
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  setVisibility(layerIds: EntityId[], visible: boolean | null, opacity: number | null): null {
    const project = this.requireActiveProject()
    this.pushUndo(project)
    const idSet = new Set(layerIds)
    for (const page of project.pages) {
      for (const layer of page.layers) {
        if (idSet.has(layer.id)) {
          layer.visibility = {
            visible: visible ?? layer.visibility.visible,
            opacity: opacity ?? layer.visibility.opacity,
          }
        }
      }
    }
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  deleteLayers(layerIds: EntityId[]): null {
    const project = this.requireActiveProject()
    const removeSet = new Set(layerIds)
    this.pushUndo(project)
    for (const page of project.pages) {
      page.layers = page.layers.filter(
        (layer) => layer.type === 'artwork' || !removeSet.has(layer.id),
      )
    }
    project.revision += 1
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  moveLayer(layerId: EntityId, parent: EntityId, index: number): Page {
    const { project, page } = this.requireActivePageRecord()
    const currentIndex = page.layers.findIndex((layer) => layer.id === layerId)
    if (currentIndex >= 0) {
      this.pushUndo(project)
      const [layer] = page.layers.splice(currentIndex, 1)
      if (layer) {
        layer.parent = parent === page.id ? null : parent
        const clamped = Math.max(0, Math.min(page.layers.length, index))
        page.layers.splice(clamped, 0, layer)
        project.revision += 1
        void idbPutProject(project)
        this.emitStateChange()
      }
    }
    return toPage(page)
  }

  undo(): null {
    const project = this.requireActiveProject()
    const previous = this.undoStack.pop()
    if (!previous) return null
    this.redoStack.push({
      revision: project.revision,
      activePageId: project.activePageId,
      pages: project.pages.map(clonePageRecord),
    })
    project.revision = previous.revision + 1
    project.activePageId = previous.activePageId
    project.pages = previous.pages.map(clonePageRecord)
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  redo(): null {
    const project = this.requireActiveProject()
    const next = this.redoStack.pop()
    if (!next) return null
    this.undoStack.push({
      revision: project.revision,
      activePageId: project.activePageId,
      pages: project.pages.map(clonePageRecord),
    })
    project.revision = next.revision + 1
    project.activePageId = next.activePageId
    project.pages = next.pages.map(clonePageRecord)
    void idbPutProject(project)
    this.emitStateChange()
    return null
  }

  private ensureGlossary(project: LocalProjectRecord): LocalGlossaryState {
    if (!project.glossary) {
      project.glossary = createEmptyGlossaryState()
    }
    return project.glossary
  }

  private buildGlossaryView(project: LocalProjectRecord): GlossaryView {
    const glossary = this.ensureGlossary(project)
    return {
      revision: project.revision,
      enabled: glossary.enabled,
      stale: false,
      sourceLanguage: glossary.sourceLanguage,
      targetLanguage: glossary.targetLanguage,
      savedSourceFingerprint: glossary.savedSourceFingerprint,
      currentSourceFingerprint: `local-${project.revision}`,
      entries: glossary.entries.map((entry) => structuredClone(entry)),
    }
  }

  getGlossary(): GlossaryView {
    const project = this.getActiveProject()
    if (!project) {
      return {
        revision: 0,
        enabled: true,
        stale: false,
        sourceLanguage: null,
        targetLanguage: null,
        savedSourceFingerprint: null,
        currentSourceFingerprint: '',
        entries: [],
      }
    }
    return this.buildGlossaryView(project)
  }

  setGlossaryEnabled(expectedRevision: number, enabled: boolean): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    glossary.enabled = enabled
    project.revision += 1
    void idbPutProject(project)
    return this.buildGlossaryView(project)
  }

  addGlossaryEntry(expectedRevision: number, draft: GlossaryEntryDraft): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    project.revision += 1
    glossary.entries.push({
      revision: project.revision,
      id: this.nextId('glossary'),
      source: draft.source.trim(),
      translation: draft.translation?.trim() || null,
      kind: draft.kind,
      enabled: draft.enabled,
      confidence: null,
      occurrenceCount: 0,
      examples: [],
      sourceOrigin: 'user',
      translationOrigin: draft.translation?.trim() ? 'user' : null,
      presentInLastScan: false,
      character: draft.character ? structuredClone(draft.character) : null,
      forbiddenVariants: draft.forbiddenVariants ? [...draft.forbiddenVariants] : undefined,
    })
    void idbPutProject(project)
    return this.buildGlossaryView(project)
  }

  updateGlossaryEntry(
    expectedRevision: number,
    id: GlossaryEntryId,
    patch: GlossaryEntryPatch,
  ): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    const entry = glossary.entries.find((item) => item.id === id)
    if (entry) {
      project.revision += 1
      entry.revision = project.revision
      entry.source = patch.source.trim()
      entry.translation = patch.translation?.trim() || null
      entry.kind = patch.kind
      entry.enabled = patch.enabled
      entry.character = patch.character ? structuredClone(patch.character) : null
      entry.forbiddenVariants = patch.forbiddenVariants ? [...patch.forbiddenVariants] : undefined
      if (entry.translation) {
        entry.translationOrigin = 'user'
      }
      void idbPutProject(project)
    }
    return this.buildGlossaryView(project)
  }

  updateCharacterProfile(
    expectedRevision: number,
    entryId: GlossaryEntryId,
    profile: CharacterProfile | null,
  ): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    const entry = glossary.entries.find((item) => item.id === entryId)
    if (entry) {
      project.revision += 1
      entry.revision = project.revision
      entry.character = profile ? structuredClone(profile) : null
      void idbPutProject(project)
    }
    return this.buildGlossaryView(project)
  }

  deleteGlossaryEntries(expectedRevision: number, ids: GlossaryEntryId[]): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    const removeSet = new Set(ids)
    glossary.entries = glossary.entries.filter((entry) => !removeSet.has(entry.id))
    project.revision += 1
    void idbPutProject(project)
    return this.buildGlossaryView(project)
  }

  private parseImportedGlossaryDoc(documentText: string): {
    sourceLanguage: string | null
    targetLanguage: string | null
    entries: Array<{
      source: string
      translation: string | null
      kind: GlossaryEntryDraft['kind']
      enabled: boolean
      character: CharacterProfile | null
      forbiddenVariants?: string[]
    }>
  } {
    let parsed: unknown
    try {
      parsed = JSON.parse(documentText)
    } catch {
      throw new Error('The glossary file is malformed JSON.')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('The glossary file must contain a JSON document.')
    }
    const record = parsed as Record<string, unknown>
    const rawEntries = Array.isArray(record.entries) ? record.entries : []
    const validKinds = new Set<GlossaryEntryDraft['kind']>([
      'person',
      'place',
      'organization',
      'item',
      'ability',
      'term',
      'other',
    ])
    const entries = rawEntries
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => {
        const source = typeof item.source === 'string' ? item.source.trim() : ''
        const translation =
          typeof item.translation === 'string' && item.translation.trim()
            ? item.translation.trim()
            : null
        const rawKind = typeof item.kind === 'string' ? item.kind : 'term'
        const kind = validKinds.has(rawKind as GlossaryEntryDraft['kind'])
          ? (rawKind as GlossaryEntryDraft['kind'])
          : 'term'
        const enabled = typeof item.enabled === 'boolean' ? item.enabled : true
        const character =
          item.character && typeof item.character === 'object' && !Array.isArray(item.character)
            ? (structuredClone(item.character) as CharacterProfile)
            : null
        const forbiddenVariants = Array.isArray(item.forbiddenVariants)
          ? item.forbiddenVariants.filter((v): v is string => typeof v === 'string')
          : undefined
        return { source, translation, kind, enabled, character, forbiddenVariants }
      })
      .filter((item) => item.source.length > 0)

    return {
      sourceLanguage: typeof record.sourceLanguage === 'string' ? record.sourceLanguage : null,
      targetLanguage: typeof record.targetLanguage === 'string' ? record.targetLanguage : null,
      entries,
    }
  }

  previewGlossaryImport(documentText: string): GlossaryImportPreview {
    const project = this.requireActiveProject()
    const glossary = this.ensureGlossary(project)
    const parsed = this.parseImportedGlossaryDoc(documentText)
    const bySource = new Map(
      glossary.entries.map((entry) => [entry.source.trim().toLowerCase(), entry]),
    )
    let added = 0
    let conflicting = 0
    let identical = 0
    for (const entry of parsed.entries) {
      const existing = bySource.get(entry.source.toLowerCase())
      if (!existing) {
        added += 1
      } else if ((existing.translation ?? '') === (entry.translation ?? '')) {
        identical += 1
      } else {
        conflicting += 1
      }
    }
    const languageMismatches: LanguageMismatch[] = []
    if (
      glossary.sourceLanguage &&
      parsed.sourceLanguage &&
      glossary.sourceLanguage !== parsed.sourceLanguage
    ) {
      languageMismatches.push({
        field: 'source',
        current: glossary.sourceLanguage,
        imported: parsed.sourceLanguage,
      })
    }
    if (
      glossary.targetLanguage &&
      parsed.targetLanguage &&
      glossary.targetLanguage !== parsed.targetLanguage
    ) {
      languageMismatches.push({
        field: 'target',
        current: glossary.targetLanguage,
        imported: parsed.targetLanguage,
      })
    }
    return { added, conflicting, identical, languageMismatches }
  }

  applyGlossaryImport(
    expectedRevision: number,
    documentText: string,
    strategy: GlossaryImportStrategy,
    _confirmLanguageMismatch: boolean,
  ): GlossaryView {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    const glossary = this.ensureGlossary(project)
    const parsed = this.parseImportedGlossaryDoc(documentText)
    project.revision += 1

    const existingBySource = new Map(
      glossary.entries.map((entry) => [entry.source.trim().toLowerCase(), entry]),
    )
    for (const incoming of parsed.entries) {
      const key = incoming.source.toLowerCase()
      const existing = existingBySource.get(key)
      if (!existing) {
        const created: GlossaryEntryView = {
          revision: project.revision,
          id: this.nextId('glossary'),
          source: incoming.source,
          translation: incoming.translation,
          kind: incoming.kind,
          enabled: incoming.enabled,
          confidence: null,
          occurrenceCount: 0,
          examples: [],
          sourceOrigin: 'imported',
          translationOrigin: incoming.translation ? 'imported' : null,
          presentInLastScan: false,
          character: incoming.character,
          forbiddenVariants: incoming.forbiddenVariants,
        }
        glossary.entries.push(created)
        existingBySource.set(key, created)
      } else if (strategy === 'replace_existing') {
        existing.revision = project.revision
        existing.translation = incoming.translation
        existing.kind = incoming.kind
        existing.enabled = incoming.enabled
        existing.character = incoming.character
        existing.forbiddenVariants = incoming.forbiddenVariants
        existing.translationOrigin = incoming.translation ? 'imported' : null
      }
    }
    if (!glossary.sourceLanguage && parsed.sourceLanguage) {
      glossary.sourceLanguage = parsed.sourceLanguage
    }
    if (!glossary.targetLanguage && parsed.targetLanguage) {
      glossary.targetLanguage = parsed.targetLanguage
    }
    void idbPutProject(project)
    return this.buildGlossaryView(project)
  }

  exportGlossary(): string {
    const project = this.getActiveProject()
    const glossary = project ? this.ensureGlossary(project) : createEmptyGlossaryState()
    return JSON.stringify(
      {
        format: 'koharu-glossary',
        version: 1,
        sourceLanguage: glossary.sourceLanguage,
        targetLanguage: glossary.targetLanguage,
        entries: glossary.entries.map((entry) => ({
          source: entry.source,
          translation: entry.translation,
          kind: entry.kind,
          enabled: entry.enabled,
          character: entry.character,
          forbiddenVariants: entry.forbiddenVariants,
        })),
      },
      null,
      2,
    )
  }

  scanGlossary(): GlossaryScanReport {
    const project = this.requireActiveProject()
    const glossaryView = this.buildGlossaryView(project)
    return {
      glossary: glossaryView,
      summary: { status: 'no_source_text' },
    }
  }

  lintGlossary(): GlossaryLintIssue[] {
    return []
  }

  getTrashItems(): TrashItem[] {
    return []
  }

  setBubbleSpeaker(expectedRevision: number, layerId: EntityId, speaker: string | null): null {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    for (const page of project.pages) {
      const layer = page.layers.find((candidate) => candidate.id === layerId)
      if (layer && layer.type === 'text') {
        this.pushUndo(project)
        layer.speaker = speaker
        project.revision += 1
        void idbPutProject(project)
        this.emitStateChange()
        return null
      }
    }
    return null
  }

  setBalloonShape(
    expectedRevision: number,
    layerId: EntityId,
    shape: BalloonShape | null,
  ): null {
    const project = this.requireActiveProject()
    if (expectedRevision !== project.revision) {
      throw new Error(`Revision mismatch: expected ${expectedRevision}, got ${project.revision}.`)
    }
    for (const page of project.pages) {
      const layer = page.layers.find((candidate) => candidate.id === layerId)
      if (layer && layer.type === 'text') {
        this.pushUndo(project)
        layer.balloon_shape = shape
        project.revision += 1
        void idbPutProject(project)
        this.emitStateChange()
        return null
      }
    }
    return null
  }

  handlesCommand(command: unknown, args: readonly unknown[]): boolean {
    if (
      (command === commands.openProject || command === commands.deleteProject) &&
      typeof args[0] === 'string' &&
      args[0].startsWith('local://')
    ) {
      return true
    }

    if (command === commands.createProject && !hasTauriRuntime()) {
      return true
    }

    if (!this.isActive()) return false

    return (
      command === commands.getProject ||
      command === commands.getPages ||
      command === commands.getPage ||
      command === commands.selectPage ||
      command === commands.getThumbnail ||
      command === commands.prepareCanvasPage ||
      command === commands.closeProject ||
      command === commands.renamePage ||
      command === commands.deletePages ||
      command === commands.movePage ||
      command === commands.setPageChapter ||
      command === commands.addPointText ||
      command === commands.addTextBox ||
      command === commands.setSourceText ||
      command === commands.setTranslation ||
      command === commands.setTypography ||
      command === commands.setGeometry ||
      command === commands.setVisibility ||
      command === commands.deleteLayers ||
      command === commands.moveLayer ||
      command === commands.undo ||
      command === commands.redo ||
      command === commands.getGlossary ||
      command === commands.setGlossaryEnabled ||
      command === commands.addGlossaryEntry ||
      command === commands.updateGlossaryEntry ||
      command === commands.updateCharacterProfile ||
      command === commands.deleteGlossaryEntries ||
      command === commands.previewGlossaryImport ||
      command === commands.applyGlossaryImport ||
      command === commands.exportGlossary ||
      command === commands.scanGlossary ||
      command === commands.lintGlossary ||
      command === commands.getTrashItems ||
      command === commands.setBubbleSpeaker ||
      command === commands.setBalloonShape
    )
  }

  async invokeCommand<Result>(
    command: unknown,
    args: readonly unknown[],
  ): Promise<Result> {
    if (command === commands.openProject) {
      await this.hydrateFromStorage()
      return this.openProject(args[0] as string) as Result
    }
    if (command === commands.deleteProject) {
      await this.hydrateFromStorage()
      return this.deleteProject(args[0] as string) as Result
    }
    if (command === commands.createProject) {
      await this.hydrateFromStorage()
      return this.createProject(args[0] as string) as Result
    }
    if (command === commands.getProject) return this.getProject() as Result
    if (command === commands.getPages) return this.getPages() as Result
    if (command === commands.getPage) return this.getPage() as Result
    if (command === commands.selectPage) return this.selectPage(args[0] as EntityId) as Result
    if (command === commands.getThumbnail) return this.getThumbnail(args[0] as EntityId) as Result
    if (command === commands.prepareCanvasPage) {
      return this.prepareCanvasPage(args[0] as EntityId) as Result
    }
    if (command === commands.closeProject) return this.closeProject() as Result
    if (command === commands.listProjects) return this.listProjects() as Result
    if (command === commands.renamePage) {
      return this.renamePage(args[0] as EntityId, args[1] as string) as Result
    }
    if (command === commands.deletePages) return this.deletePages(args[0] as EntityId[]) as Result
    if (command === commands.movePage) {
      return this.movePage(args[0] as EntityId, args[1] as number) as Result
    }
    if (command === commands.setPageChapter) {
      return this.setPageChapter(args[0] as EntityId, args[1] as string | null) as Result
    }
    if (command === commands.addPointText) return this.addPointText(args[0] as Point) as Result
    if (command === commands.addTextBox) return this.addTextBox(args[0] as Frame) as Result
    if (command === commands.setSourceText) {
      return this.setSourceText(args[0] as EntityId, args[1] as string) as Result
    }
    if (command === commands.setTranslation) {
      return this.setTranslation(args[0] as EntityId, args[1] as string | null) as Result
    }
    if (command === commands.setTypography) {
      return this.setTypography(args[0] as TypographyUpdate[]) as Result
    }
    if (command === commands.setGeometry) {
      return this.setGeometry(args[0] as GeometryUpdate[]) as Result
    }
    if (command === commands.setVisibility) {
      return this.setVisibility(
        args[0] as EntityId[],
        args[1] as boolean | null,
        args[2] as number | null,
      ) as Result
    }
    if (command === commands.deleteLayers) return this.deleteLayers(args[0] as EntityId[]) as Result
    if (command === commands.moveLayer) {
      return this.moveLayer(args[0] as EntityId, args[1] as EntityId, args[2] as number) as Result
    }
    if (command === commands.undo) return this.undo() as Result
    if (command === commands.redo) return this.redo() as Result
    if (command === commands.getGlossary) return this.getGlossary() as Result
    if (command === commands.setGlossaryEnabled) {
      return this.setGlossaryEnabled(args[0] as number, args[1] as boolean) as Result
    }
    if (command === commands.addGlossaryEntry) {
      return this.addGlossaryEntry(args[0] as number, args[1] as GlossaryEntryDraft) as Result
    }
    if (command === commands.updateGlossaryEntry) {
      return this.updateGlossaryEntry(
        args[0] as number,
        args[1] as GlossaryEntryId,
        args[2] as GlossaryEntryPatch,
      ) as Result
    }
    if (command === commands.updateCharacterProfile) {
      return this.updateCharacterProfile(
        args[0] as number,
        args[1] as GlossaryEntryId,
        args[2] as CharacterProfile | null,
      ) as Result
    }
    if (command === commands.deleteGlossaryEntries) {
      return this.deleteGlossaryEntries(args[0] as number, args[1] as GlossaryEntryId[]) as Result
    }
    if (command === commands.previewGlossaryImport) {
      return this.previewGlossaryImport(args[0] as string) as Result
    }
    if (command === commands.applyGlossaryImport) {
      return this.applyGlossaryImport(
        args[0] as number,
        args[1] as string,
        args[2] as GlossaryImportStrategy,
        args[3] as boolean,
      ) as Result
    }
    if (command === commands.exportGlossary) return this.exportGlossary() as Result
    if (command === commands.scanGlossary) return this.scanGlossary() as Result
    if (command === commands.lintGlossary) return this.lintGlossary() as Result
    if (command === commands.getTrashItems) return this.getTrashItems() as Result
    if (command === commands.setBubbleSpeaker) {
      return this.setBubbleSpeaker(
        args[0] as number,
        args[1] as EntityId,
        args[2] as string | null,
      ) as Result
    }
    if (command === commands.setBalloonShape) {
      return this.setBalloonShape(
        args[0] as number,
        args[1] as EntityId,
        args[2] as BalloonShape | null,
      ) as Result
    }

    throw new SourceError('IMPORT_FAILED', 'Unsupported local project command.')
  }
}

export const localProjectBackend = new LocalProjectBackend()
