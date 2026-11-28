'use client'

import { type QueryKey } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { call, savePreferences } from '@/lib/backend'
import {
  fontsKey,
  glossaryKey,
  pageKey,
  pagesKey,
  preparedPageKey,
  projectKey,
  queryClient,
  refresh,
} from '@/lib/queries'
import { receivePreferences, useKoharuStore } from '@/lib/store'
import { prepareVisionAnnotatedPageImage } from '@/lib/translation-vision'
import {
  commands,
  type BalloonShape,
  type CanvasPagePreparation,
  type CharacterGender,
  type EntityId,
  type FontFamily,
  type Frame,
  type GlossaryEntryDraft,
  type GlossaryEntryPatch,
  type GlossaryView,
  type Layer,
  type Operation,
  type Page,
  type PageSummary,
  type PipelineConfig,
  type Point,
  type ProjectInfo,
  type ProviderPreferences,
  type Scope,
  type TypographyUpdate,
  type TypesettingConfig,
} from '@koharu/bridge/protocol'

export const DEFAULT_AGY_BRIDGE_ORIGIN = 'http://127.0.0.1:17420'

export interface AgyBridgeHealth {
  ok: boolean
  version?: string
  [key: string]: unknown
}

export interface AgyRpcRequest {
  type: 'koharu-agy:rpc'
  id: string | number
  method: string
  params?: Record<string, unknown> | unknown[]
  args?: Record<string, unknown> | unknown[]
}

export interface AgyRpcResponse {
  type: 'koharu-agy:rpc-response'
  id: string | number
  ok: boolean
  result?: unknown
  error?: string
}

export interface ActiveProjectContextSnapshot {
  projectName: string | null
  activePageId: EntityId | null
  project: {
    name: string
    revision: number
    active_page: EntityId | null
    activePageId: EntityId | null
  } | null
  activePage: Page | null
  pages: Array<PageSummary & { layers?: Layer[] }>
  selectedLayerIds: EntityId[]
  glossary: GlossaryView | null
  targetLanguage: string | null
  updatedAt: string
}

export interface AgyTriggerResult {
  ok: boolean
  via: 'iframe' | 'http' | 'offline'
  visionFallback?: boolean
  reply?: string
  error?: string
}

let registeredPanelWindow: Window | null = null
let registeredPanelOrigin = DEFAULT_AGY_BRIDGE_ORIGIN

export function registerAgyPanelWindow(
  win: Window | null,
  origin = DEFAULT_AGY_BRIDGE_ORIGIN,
): void {
  registeredPanelWindow = win
  registeredPanelOrigin = origin
}

export function resetAgyHostRelayForTest(): void {
  registeredPanelWindow = null
  registeredPanelOrigin = DEFAULT_AGY_BRIDGE_ORIGIN
}

export function isAllowedAgyOrigin(
  origin: string,
  allowedOrigin = DEFAULT_AGY_BRIDGE_ORIGIN,
): boolean {
  return origin === allowedOrigin
}

export async function checkAgyBridgeHealth(
  origin = DEFAULT_AGY_BRIDGE_ORIGIN,
  options?: { timeoutMs?: number },
): Promise<AgyBridgeHealth> {
  const timeoutMs = options?.timeoutMs ?? 1200
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetch(`${origin}/health`, {
      method: 'GET',
      signal: controller?.signal,
    })
    if (!response.ok) return { ok: false }
    const data = (await response.json()) as Record<string, unknown>
    if (data && typeof data === 'object' && data.ok === true) {
      return { ...data, ok: true }
    }
    return { ok: false }
  } catch {
    return { ok: false }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

export function useAgyBridgeOnline(origin = DEFAULT_AGY_BRIDGE_ORIGIN): boolean {
  const [online, setOnline] = useState(false)

  useEffect(() => {
    let active = true
    void checkAgyBridgeHealth(origin).then((health) => {
      if (active) setOnline(health.ok)
    })
    return () => {
      active = false
    }
  }, [origin])

  return online
}

async function resolveProjectName(): Promise<string | undefined> {
  const cached = queryClient.getQueryData<ProjectInfo | null>(projectKey)?.name
  if (cached) return cached
  const fetched = await call(commands.getProject).catch(() => null)
  return fetched?.name
}

async function invalidateProjectAndGlossary(includeGlossary: boolean): Promise<void> {
  const keys: QueryKey[] = [projectKey, pagesKey, pageKey]
  if (includeGlossary) {
    const projectName = await resolveProjectName()
    if (projectName) {
      keys.push(glossaryKey(projectName))
    }
  }
  await refresh(...keys)
}

export function readArg<T>(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  ...keys: string[]
): T {
  if (Array.isArray(args)) {
    return args[index] as T
  }
  if (args && typeof args === 'object') {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(args, key)) {
        return args[key] as T
      }
    }
  }
  return undefined as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireNonEmptyStringArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): string {
  const value = readArg<unknown>(args, index, ...keys)
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a non-empty string`)
  }
  return value
}

function requireStringArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): string {
  const value = readArg<unknown>(args, index, ...keys)
  if (typeof value !== 'string') {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a string`)
  }
  return value
}

function requireNullableNonEmptyStringArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): EntityId {
  const value = readArg<unknown>(args, index, ...keys)
  if (value === null) {
    return null as unknown as EntityId
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a non-empty string or null`)
  }
  return value
}

function optionalNullableStringArg<T extends string = string>(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): T | null {
  const value = readArg<unknown>(args, index, ...keys)
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'string') {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a string or null`)
  }
  return value as T
}

function requireFiniteNumberArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): number {
  const value = readArg<unknown>(args, index, ...keys)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a finite number`)
  }
  return value
}

function optionalNullableFiniteNumberArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): number | null {
  const value = readArg<unknown>(args, index, ...keys)
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a finite number or null`)
  }
  return value
}

function optionalNullableBooleanArg(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): boolean | null {
  const value = readArg<unknown>(args, index, ...keys)
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a boolean or null`)
  }
  return value
}

function requireArrayArg<T>(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): T[] {
  const value = readArg<unknown>(args, index, ...keys)
  if (!Array.isArray(value)) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be an array`)
  }
  return value as T[]
}

function requirePlainObjectArg<T extends Record<string, unknown>>(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): T {
  const value = readArg<unknown>(args, index, ...keys)
  if (!isPlainObject(value)) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a plain object`)
  }
  return value as T
}

function requireNullablePlainObjectArg<T extends Record<string, unknown>>(
  args: Record<string, unknown> | unknown[] | undefined,
  index: number,
  label: string,
  ...keys: string[]
): T | null {
  const value = readArg<unknown>(args, index, ...keys)
  if (value === null) {
    return null
  }
  if (!isPlainObject(value)) {
    throw new Error(`Invalid AGY RPC argument: ${label} must be a plain object or null`)
  }
  return value as T
}

async function dispatchAllowlistedRpc(
  method: string,
  args: Record<string, unknown> | unknown[] | undefined,
): Promise<unknown> {
  switch (method) {
    case 'get_project':
      return await call(commands.getProject)
    case 'get_pages':
      return await call(commands.getPages)
    case 'get_page':
      return await call(commands.getPage)
    case 'select_page': {
      const page = requireNonEmptyStringArg(args, 0, 'page', 'page', 'pageId')
      const selection = await call(commands.selectPage, page)
      if (selection?.project && selection?.page) {
        queryClient.setQueryData(projectKey, selection.project)
        queryClient.setQueryData(pageKey, selection.page)
        useKoharuStore.getState().selectPages([selection.page.id])
        useKoharuStore.getState().selectLayers([])
      }
      return selection
    }
    case 'prepare_canvas_page': {
      const page = requireNonEmptyStringArg(args, 0, 'page', 'page', 'pageId')
      return await call(commands.prepareCanvasPage, page)
    }
    case 'get_thumbnail': {
      const page = requireNonEmptyStringArg(args, 0, 'page', 'page', 'pageId')
      return await call(commands.getThumbnail, page)
    }
    case 'get_fonts':
      return await call(commands.getFonts)
    case 'get_glossary':
      return await call(commands.getGlossary)
    case 'add_glossary_entry': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const draft = requirePlainObjectArg<GlossaryEntryDraft>(args, 1, 'draft', 'draft')
      const view = await call(commands.addGlossaryEntry, expectedRevision, draft)
      await invalidateProjectAndGlossary(true)
      return view
    }
    case 'update_glossary_entry': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const id = requireNonEmptyStringArg(args, 1, 'id', 'id')
      const patch = requirePlainObjectArg<GlossaryEntryPatch>(args, 2, 'patch', 'patch')
      const view = await call(commands.updateGlossaryEntry, expectedRevision, id, patch)
      await invalidateProjectAndGlossary(true)
      return view
    }
    case 'update_character_profile': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const entryId = requireNonEmptyStringArg(args, 1, 'entryId', 'entryId', 'id')
      const profile = requireNullablePlainObjectArg<
        NonNullable<Parameters<typeof commands.updateCharacterProfile>[2]>
      >(args, 2, 'profile', 'profile')
      const view = await call(commands.updateCharacterProfile, expectedRevision, entryId, profile)
      await invalidateProjectAndGlossary(true)
      return view
    }
    case 'delete_glossary_entries': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const ids = requireArrayArg<string>(args, 1, 'ids', 'ids')
      const view = await call(commands.deleteGlossaryEntries, expectedRevision, ids)
      await invalidateProjectAndGlossary(true)
      return view
    }
    case 'set_bubble_speaker': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const layer = requireNonEmptyStringArg(args, 1, 'layer', 'layer', 'layerId')
      const speaker = optionalNullableStringArg(args, 2, 'speaker', 'speaker', 'speakerId')
      const result = await call(commands.setBubbleSpeaker, expectedRevision, layer, speaker)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_balloon_shape': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const layer = requireNonEmptyStringArg(args, 1, 'layer', 'layer', 'layerId')
      const shape = optionalNullableStringArg<BalloonShape>(
        args,
        2,
        'shape',
        'shape',
        'balloonShape',
      )
      const result = await call(commands.setBalloonShape, expectedRevision, layer, shape)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'guess_page_speakers': {
      const expectedRevision = requireFiniteNumberArg(
        args,
        0,
        'expectedRevision',
        'expectedRevision',
        'revision',
      )
      const page = requireNonEmptyStringArg(args, 1, 'page', 'page', 'pageId')
      const result = await call(commands.guessPageSpeakers, expectedRevision, page)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_typography': {
      const updates = requireArrayArg<TypographyUpdate>(args, 0, 'updates', 'updates')
      const result = await call(commands.setTypography, updates)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_source_text': {
      const layer = requireNonEmptyStringArg(args, 0, 'layer', 'layer', 'layerId')
      const text = requireStringArg(args, 1, 'text', 'text')
      const result = await call(commands.setSourceText, layer, text)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_translation': {
      const layer = requireNonEmptyStringArg(args, 0, 'layer', 'layer', 'layerId')
      const text = optionalNullableStringArg(args, 1, 'text', 'text')
      const result = await call(commands.setTranslation, layer, text)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_visibility': {
      const layers = requireArrayArg<EntityId>(args, 0, 'layers', 'layers', 'layerIds')
      const visible = optionalNullableBooleanArg(args, 1, 'visible', 'visible')
      const opacity = optionalNullableFiniteNumberArg(args, 2, 'opacity', 'opacity')
      const result = await call(commands.setVisibility, layers, visible, opacity)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'set_geometry': {
      const updates = requireArrayArg<{ layer: EntityId; points: Point[] | null }>(
        args,
        0,
        'updates',
        'updates',
      )
      const result = await call(commands.setGeometry, updates)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'move_layer': {
      const layer = requireNonEmptyStringArg(args, 0, 'layer', 'layer', 'layerId')
      const parent = requireNullableNonEmptyStringArg(args, 1, 'parent', 'parent')
      const index = requireFiniteNumberArg(args, 2, 'index', 'index')
      const result = await call(commands.moveLayer, layer, parent, index)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'add_text_box': {
      const frame = requirePlainObjectArg<Frame>(args, 0, 'frame', 'frame')
      const result = await call(commands.addTextBox, frame)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'delete_layers': {
      const layers = requireArrayArg<EntityId>(args, 0, 'layers', 'layers', 'layerIds')
      const result = await call(commands.deleteLayers, layers)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'get_preferences':
      return await call(commands.getPreferences)
    case 'get_translation_models':
      return await call(commands.getTranslationModels)
    case 'save_preferences': {
      const pipeline = requirePlainObjectArg<PipelineConfig>(args, 0, 'pipeline', 'pipeline')
      const providers = requirePlainObjectArg<ProviderPreferences>(args, 1, 'providers', 'providers')
      const typesetting = requirePlainObjectArg<TypesettingConfig>(
        args,
        2,
        'typesetting',
        'typesetting',
      )
      const saved = await savePreferences(pipeline, providers, typesetting)
      receivePreferences(saved)
      return saved
    }
    case 'process': {
      const scope = requirePlainObjectArg<Scope>(args, 0, 'scope', 'scope')
      const operation = requirePlainObjectArg<Operation>(args, 1, 'operation', 'operation')
      const jobId = await call(commands.process, scope, operation)
      await invalidateProjectAndGlossary(false)
      return jobId
    }
    case 'undo': {
      const result = await call(commands.undo)
      await invalidateProjectAndGlossary(false)
      return result
    }
    case 'refresh_ui': {
      await invalidateProjectAndGlossary(true)
      return { ok: true }
    }
    default:
      throw new Error(`Unsupported AGY RPC method: ${method}`)
  }
}

export function createKoharuHostRelayHandler(options?: {
  allowedOrigin?: string
  onRefresh?: () => void | Promise<void>
  getTargetWindow?: () => Window | null
}): (event: MessageEvent) => Promise<void> {
  const allowedOrigin = options?.allowedOrigin ?? DEFAULT_AGY_BRIDGE_ORIGIN

  return async (event: MessageEvent): Promise<void> => {
    if (!isAllowedAgyOrigin(event.origin, allowedOrigin)) return
    if (!isPlainObject(event.data) || event.data.type !== 'koharu-agy:rpc') return

    const id = event.data.id as string | number
    const method = typeof event.data.method === 'string' ? event.data.method : ''
    const args = (event.data.params ?? event.data.args) as
      | Record<string, unknown>
      | unknown[]
      | undefined
    const target =
      event.source && typeof (event.source as Window).postMessage === 'function'
        ? (event.source as Window)
        : (options?.getTargetWindow?.() ?? null)

    const reply = (payload: AgyRpcResponse) => {
      target?.postMessage(payload, allowedOrigin)
    }

    try {
      const result = await dispatchAllowlistedRpc(method, args)
      if (
        options?.onRefresh &&
        method !== 'get_project' &&
        method !== 'get_pages' &&
        method !== 'get_page' &&
        method !== 'prepare_canvas_page' &&
        method !== 'get_thumbnail' &&
        method !== 'get_fonts' &&
        method !== 'get_glossary' &&
        method !== 'get_preferences' &&
        method !== 'get_translation_models'
      ) {
        await options.onRefresh()
      }
      reply({ type: 'koharu-agy:rpc-response', id, ok: true, result })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      reply({ type: 'koharu-agy:rpc-response', id, ok: false, error: message })
    }
  }
}

export function buildActiveProjectContextSnapshot(): ActiveProjectContextSnapshot {
  const project = queryClient.getQueryData<ProjectInfo | null>(projectKey) ?? null
  const pageSummaries = queryClient.getQueryData<PageSummary[]>(pagesKey) ?? []
  const activePage = queryClient.getQueryData<Page | null>(pageKey) ?? null
  const glossary = project?.name
    ? (queryClient.getQueryData<GlossaryView | null>(glossaryKey(project.name)) ?? null)
    : null
  const store = useKoharuStore.getState()

  const pages = pageSummaries.map((summary) => {
    if (activePage && activePage.id === summary.id) {
      return { ...summary, layers: activePage.layers }
    }
    const prepared = queryClient.getQueryData<CanvasPagePreparation>(preparedPageKey(summary.id))
    if (prepared?.page) {
      return { ...summary, layers: prepared.page.layers }
    }
    return summary
  })

  return {
    projectName: project?.name ?? null,
    activePageId: project?.active_page ?? activePage?.id ?? null,
    project: project
      ? {
          name: project.name,
          revision: project.revision,
          active_page: project.active_page,
          activePageId: project.active_page,
        }
      : null,
    activePage,
    pages,
    selectedLayerIds: store.selectedLayers,
    glossary,
    targetLanguage: store.preferences?.pipeline?.translation?.target_language ?? null,
    updatedAt: new Date().toISOString(),
  }
}

export async function publishActiveProjectContext(
  origin = DEFAULT_AGY_BRIDGE_ORIGIN,
): Promise<boolean> {
  try {
    const snapshot = buildActiveProjectContextSnapshot()
    const response = await fetch(`${origin}/api/context/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(snapshot),
    })
    return response.ok
  } catch {
    return false
  }
}

function buildVisionBoxes(page: Page) {
  const boxes: Array<{
    index: number
    id: EntityId
    frame: { x: number; y: number; width: number; height: number; angle_degrees: number }
  }> = []
  let index = 1
  for (const layer of page.layers) {
    if (layer.type !== 'text' || !layer.geometry || layer.geometry.points.length === 0) continue
    const xs = layer.geometry.points.map((point) => point.x)
    const ys = layer.geometry.points.map((point) => point.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    boxes.push({
      index: index++,
      id: layer.id,
      frame: {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
        angle_degrees: layer.angle_degrees ?? 0,
      },
    })
  }
  return boxes
}

async function readFreshRevision(): Promise<number> {
  const cached = queryClient.getQueryData<ProjectInfo | null>(projectKey)
  const fresh = await call(commands.getProject).catch(() => cached ?? null)
  return fresh?.revision ?? cached?.revision ?? 0
}

async function readFreshGlossarySnapshot(
  projectName: string | null,
): Promise<{ revision: number; entries: GlossaryView['entries'] }> {
  const cached = projectName
    ? (queryClient.getQueryData<GlossaryView | null>(glossaryKey(projectName)) ?? null)
    : null
  const fresh = await call(commands.getGlossary).catch(() => cached)
  const revision = fresh?.revision ?? cached?.revision ?? (await readFreshRevision())
  return {
    revision,
    entries: fresh?.entries ?? cached?.entries ?? [],
  }
}

function shouldSkipAutoPreparePageHeadless(page: Page): boolean {
  const textLayers = page.layers.filter(
    (layer): layer is Extract<Layer, { type: 'text' }> =>
      layer.type === 'text' && Boolean(layer.content?.source?.text?.trim()),
  )
  if (textLayers.length === 0) return true
  const dialogueLayers = textLayers.filter((layer) => layer.content?.role !== 'sfx')
  if (dialogueLayers.length === 0) return true
  return dialogueLayers.every(
    (layer) => Boolean(layer.speaker) && Boolean(layer.balloon_shape),
  )
}

function validateHeadlessFontAndWeight(
  requestedFont: string | null | undefined,
  requestedWeight: number | null | undefined,
  currentFont: string | null | undefined,
  availableFonts: FontFamily[],
): { preferredFont: string | null; fontWeight: number } {
  const fallbackWeight = typeof requestedWeight === 'number' && requestedWeight > 0 ? requestedWeight : 400
  if (availableFonts.length === 0) {
    return { preferredFont: requestedFont ?? currentFont ?? null, fontWeight: fallbackWeight }
  }
  const matched =
    (requestedFont
      ? availableFonts.find((f) => f.name.toLowerCase() === requestedFont.toLowerCase())
      : null) ??
    (currentFont
      ? availableFonts.find((f) => f.name.toLowerCase() === currentFont.toLowerCase())
      : null) ??
    availableFonts.find((f) => f.sources.includes('bundled')) ??
    availableFonts[0]
  const faces = matched.faces ?? []
  let bestWeight = fallbackWeight
  if (faces.length > 0) {
    let bestDist = Number.POSITIVE_INFINITY
    for (const face of faces) {
      const dist = Math.abs(face.weight - fallbackWeight)
      if (dist < bestDist) {
        bestDist = dist
        bestWeight = face.weight
      }
    }
  }
  return { preferredFont: matched.name, fontWeight: bestWeight }
}

async function applyPreparedResponseHeadless(
  page: Page,
  response: Record<string, unknown>,
  availableFonts: FontFamily[],
  projectName: string | null,
): Promise<void> {
  const tempToRealId = new Map<string, string>()
  const newCharacters = Array.isArray(response.newCharacters)
    ? (response.newCharacters as Array<Record<string, unknown>>)
    : []

  let glossaryChanged = false
  let knownIds: Set<string> | null = null
  for (const candidate of newCharacters) {
    const sourceNames = Array.isArray(candidate.sourceNames)
      ? candidate.sourceNames.filter((item): item is string => typeof item === 'string')
      : []
    const source =
      (typeof candidate.source === 'string' && candidate.source.trim()) ||
      sourceNames[0] ||
      (typeof candidate.displayName === 'string' && candidate.displayName.trim()) ||
      ''
    if (!source) continue

    const snapshot = await readFreshGlossarySnapshot(projectName)
    if (!knownIds) {
      knownIds = new Set(snapshot.entries.map((entry) => entry.id))
    }
    const rawGender = candidate.gender
    const gender: CharacterGender =
      rawGender === 'male' || rawGender === 'female' || rawGender === 'non_binary'
        ? rawGender
        : 'unspecified'
    const draft: GlossaryEntryDraft = {
      source,
      translation: typeof candidate.displayName === 'string' ? candidate.displayName : null,
      kind: 'person',
      enabled: true,
      character: null,
    }
    const updatedGlossary = await call(commands.addGlossaryEntry, snapshot.revision, draft)
    glossaryChanged = true
    const created =
      updatedGlossary.entries.find((entry) => !knownIds!.has(entry.id)) ??
      updatedGlossary.entries.find((entry) => entry.source === source && entry.kind === 'person') ??
      null
    for (const entry of updatedGlossary.entries) {
      knownIds.add(entry.id)
    }
    if (created) {
      await call(commands.updateCharacterProfile, updatedGlossary.revision, created.id, {
        id: created.id,
        gender,
        firstPerson: typeof candidate.firstPerson === 'string' ? candidate.firstPerson : null,
        secondPerson: typeof candidate.secondPerson === 'string' ? candidate.secondPerson : null,
        tone: typeof candidate.tone === 'string' ? candidate.tone : null,
        customInstructions:
          typeof candidate.customInstructions === 'string' ? candidate.customInstructions : null,
        honorificPolicy:
          typeof candidate.honorificPolicy === 'string' ? candidate.honorificPolicy : null,
      })
    }
    const tempId =
      typeof candidate.tempId === 'string'
        ? candidate.tempId
        : typeof candidate.id === 'string'
          ? candidate.id
          : null
    if (tempId && created) {
      tempToRealId.set(tempId, created.id)
    }
  }

  const actions = Array.isArray(response.actions)
    ? (response.actions as Array<Record<string, unknown>>)
    : []

  for (const action of actions) {
    const actionType = typeof action.type === 'string' ? action.type : ''
    const layerId =
      typeof action.layerId === 'string'
        ? action.layerId
        : typeof action.layer === 'string'
          ? action.layer
          : ''

    if ((actionType === 'set_speaker' || actionType === 'set_bubble_speaker') && layerId) {
      const rawSpeaker =
        typeof action.speakerId === 'string'
          ? action.speakerId
          : typeof action.speaker === 'string'
            ? action.speaker
            : null
      const speakerId = rawSpeaker ? (tempToRealId.get(rawSpeaker) ?? rawSpeaker) : null
      const revision = await readFreshRevision()
      await call(commands.setBubbleSpeaker, revision, layerId, speakerId)
    } else if (actionType === 'set_balloon_shape' && layerId) {
      const shape = (action.balloonShape ?? action.shape ?? null) as BalloonShape | null
      const revision = await readFreshRevision()
      await call(commands.setBalloonShape, revision, layerId, shape)
    } else if ((actionType === 'fix_source_text' || actionType === 'set_source_text') && layerId) {
      const text =
        typeof action.text === 'string'
          ? action.text
          : typeof action.sourceText === 'string'
            ? action.sourceText
            : ''
      await call(commands.setSourceText, layerId, text)
    } else if (actionType === 'set_translation' && layerId) {
      const text =
        typeof action.text === 'string'
          ? action.text
          : typeof action.translation === 'string'
            ? action.translation
            : null
      await call(commands.setTranslation, layerId, text)
    } else if (actionType === 'set_typography') {
      const buildValidatedUpdate = (
        targetLayerId: EntityId,
        patchObj: Record<string, unknown>,
      ): TypographyUpdate => {
        const existingLayer = page.layers.find(
          (candidate): candidate is Extract<Layer, { type: 'text' }> =>
            candidate.type === 'text' && candidate.id === targetLayerId,
        )
        const baseTypography = existingLayer?.typography ?? {
          preferred_font: null,
          font_weight: 400,
          font_style: 'normal' as const,
          size: null,
          auto_fit: true,
          color: [0, 0, 0, 255] as [number, number, number, number],
          stroke_color: [255, 255, 255, 255] as [number, number, number, number],
          stroke_width: 0,
          alignment: 'Center' as const,
          writing_mode: 'Horizontal' as const,
        }
        const rawFont =
          (patchObj.preferred_font as string | null | undefined) ??
          (patchObj.preferredFont as string | null | undefined) ??
          baseTypography.preferred_font
        const rawWeight =
          typeof patchObj.font_weight === 'number'
            ? patchObj.font_weight
            : typeof patchObj.fontWeight === 'number'
              ? patchObj.fontWeight
              : baseTypography.font_weight
        const validated = validateHeadlessFontAndWeight(
          rawFont,
          rawWeight,
          baseTypography.preferred_font,
          availableFonts,
        )
        return {
          layer: targetLayerId,
          typography: {
            ...baseTypography,
            preferred_font: validated.preferredFont,
            font_weight: validated.fontWeight,
            font_style:
              (patchObj.font_style as TypographyUpdate['typography']['font_style'] | undefined) ??
              (patchObj.fontStyle as TypographyUpdate['typography']['font_style'] | undefined) ??
              baseTypography.font_style,
            size:
              typeof patchObj.size === 'number' || patchObj.size === null
                ? (patchObj.size as number | null)
                : baseTypography.size,
            auto_fit:
              typeof patchObj.auto_fit === 'boolean'
                ? patchObj.auto_fit
                : typeof patchObj.autoFit === 'boolean'
                  ? patchObj.autoFit
                  : baseTypography.auto_fit,
            color: Array.isArray(patchObj.color)
              ? (patchObj.color as [number, number, number, number])
              : baseTypography.color,
            stroke_color: Array.isArray(patchObj.stroke_color)
              ? (patchObj.stroke_color as [number, number, number, number])
              : Array.isArray(patchObj.strokeColor)
                ? (patchObj.strokeColor as [number, number, number, number])
                : baseTypography.stroke_color,
            stroke_width:
              typeof patchObj.stroke_width === 'number'
                ? patchObj.stroke_width
                : typeof patchObj.strokeWidth === 'number'
                  ? patchObj.strokeWidth
                  : baseTypography.stroke_width,
            alignment:
              (patchObj.alignment as TypographyUpdate['typography']['alignment'] | undefined) ??
              baseTypography.alignment,
            writing_mode:
              (patchObj.writing_mode as TypographyUpdate['typography']['writing_mode'] | undefined) ??
              (patchObj.writingMode as TypographyUpdate['typography']['writing_mode'] | undefined) ??
              baseTypography.writing_mode,
          },
        }
      }
      const updates: TypographyUpdate[] = Array.isArray(action.updates)
        ? action.updates.flatMap((entry): TypographyUpdate[] => {
            if (!isPlainObject(entry)) return []
            const entryLayerId =
              typeof entry.layer === 'string'
                ? entry.layer
                : typeof entry.layerId === 'string'
                  ? entry.layerId
                  : ''
            if (!entryLayerId) return []
            const entryPatch = isPlainObject(entry.typography) ? entry.typography : entry
            return [buildValidatedUpdate(entryLayerId, entryPatch)]
          })
        : layerId
          ? [buildValidatedUpdate(layerId, isPlainObject(action.typography) ? action.typography : action)]
          : []
      if (updates.length > 0) {
        await call(commands.setTypography, updates)
      }
    } else if (actionType === 'set_visibility') {
      const layers = Array.isArray(action.layerIds)
        ? (action.layerIds as EntityId[])
        : Array.isArray(action.layers)
          ? (action.layers as EntityId[])
          : layerId
            ? [layerId]
            : []
      if (layers.length > 0) {
        const visible = typeof action.visible === 'boolean' ? action.visible : null
        const opacity = typeof action.opacity === 'number' ? action.opacity : null
        await call(commands.setVisibility, layers, visible, opacity)
      }
    } else if (actionType === 'set_geometry' && layerId) {
      const points = Array.isArray(action.points)
        ? (action.points as Point[])
        : isPlainObject(action.frame)
          ? [
              { x: Number(action.frame.x) || 0, y: Number(action.frame.y) || 0 },
              {
                x: (Number(action.frame.x) || 0) + (Number(action.frame.width) || 0),
                y: Number(action.frame.y) || 0,
              },
              {
                x: (Number(action.frame.x) || 0) + (Number(action.frame.width) || 0),
                y: (Number(action.frame.y) || 0) + (Number(action.frame.height) || 0),
              },
              {
                x: Number(action.frame.x) || 0,
                y: (Number(action.frame.y) || 0) + (Number(action.frame.height) || 0),
              },
            ]
          : null
      await call(commands.setGeometry, [{ layer: layerId, points }])
    } else if (actionType === 'move_layer' && layerId) {
      const parent =
        typeof action.parent === 'string'
          ? action.parent
          : typeof action.parentId === 'string'
            ? action.parentId
            : page.id
      const index = typeof action.index === 'number' ? action.index : 0
      await call(commands.moveLayer, layerId, parent, index)
    } else if (actionType === 'add_text_box' && isPlainObject(action.frame)) {
      const created = await call(commands.addTextBox, action.frame as Frame)
      const createdLayerId = created?.layer
      if (createdLayerId && typeof action.sourceText === 'string' && action.sourceText) {
        await call(commands.setSourceText, createdLayerId, action.sourceText)
      }
      if (createdLayerId && typeof action.translation === 'string' && action.translation) {
        await call(commands.setTranslation, createdLayerId, action.translation)
      }
    }
    // Never auto-execute delete_layers in headless fallback without confirmation modal.
  }

  await invalidateProjectAndGlossary(glossaryChanged)
}

async function prepareSinglePageViaBridgeHttp(
  pageId: EntityId,
  origin: string,
  skipIfAlreadyTagged = false,
  onSelectPage?: (selectedPageId: EntityId) => void,
): Promise<AgyTriggerResult> {
  const activePage = queryClient.getQueryData<Page | null>(pageKey)
  let targetPage: Page | null = activePage?.id === pageId ? activePage : null
  if (!targetPage) {
    onSelectPage?.(pageId)
    const selection = await call(commands.selectPage, pageId).catch(() => null)
    targetPage = selection?.page ?? null
  }
  if (!targetPage) {
    return { ok: false, via: 'http', error: `Page ${pageId} unavailable` }
  }
  if (skipIfAlreadyTagged && shouldSkipAutoPreparePageHeadless(targetPage)) {
    return { ok: true, via: 'http', reply: 'Skipped already-prepared page' }
  }

  await publishActiveProjectContext(origin)
  const projectName = await resolveProjectName()
  const glossary = projectName
    ? (queryClient.getQueryData<GlossaryView | null>(glossaryKey(projectName)) ?? null)
    : null
  const availableFonts =
    queryClient.getQueryData<FontFamily[]>(fontsKey) ??
    (await call(commands.getFonts).catch(() => [] as FontFamily[]))
  const targetLanguage =
    useKoharuStore.getState().preferences?.pipeline?.translation?.target_language ?? 'th'
  const pageSummaries = queryClient.getQueryData<PageSummary[]>(pagesKey) ?? []
  const chapter = pageSummaries.find((item) => item.id === targetPage?.id)?.chapter ?? ''
  const visionImage = await prepareVisionAnnotatedPageImage({
    pageId: targetPage.id,
    pageSize: targetPage.size,
    bubbles: buildVisionBoxes(targetPage),
  }).catch(() => null)

  const response = await fetch(`${origin}/api/agy/prepare-page`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectName,
      chapter,
      targetLanguage,
      pageId: targetPage.id,
      page: targetPage,
      glossary,
      availableFonts,
      pageImage: visionImage
        ? { mimeType: visionImage.mimeType, base64: visionImage.base64 }
        : undefined,
    }),
  })
  if (!response.ok) {
    return { ok: false, via: 'http', error: `Bridge returned ${response.status}` }
  }
  const payload = (await response.json()) as Record<string, unknown>
  const agyResponse = isPlainObject(payload.response) ? payload.response : payload
  if (isPlainObject(agyResponse)) {
    await applyPreparedResponseHeadless(
      targetPage,
      agyResponse,
      availableFonts,
      projectName ?? null,
    )
  }
  return {
    ok: true,
    via: 'http',
    visionFallback: Boolean(payload.visionFallback),
    reply: isPlainObject(agyResponse) && typeof agyResponse.reply === 'string'
      ? agyResponse.reply
      : undefined,
  }
}

export async function triggerAgyPreparePage(
  pageId: EntityId,
  options?: { origin?: string },
): Promise<AgyTriggerResult> {
  const origin = options?.origin ?? DEFAULT_AGY_BRIDGE_ORIGIN
  if (registeredPanelWindow && !registeredPanelWindow.closed) {
    registeredPanelWindow.postMessage(
      { type: 'koharu-agy:trigger', action: 'prepare-page', pageId },
      registeredPanelOrigin,
    )
    return { ok: true, via: 'iframe' }
  }

  const health = await checkAgyBridgeHealth(origin)
  if (!health.ok) {
    return { ok: false, via: 'offline' }
  }

  try {
    return await prepareSinglePageViaBridgeHttp(pageId, origin)
  } catch (error) {
    return {
      ok: false,
      via: 'http',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function triggerAgyPrepareChapter(
  chapterName: string,
  pageIds: readonly EntityId[],
  options?: { origin?: string },
): Promise<AgyTriggerResult> {
  const origin = options?.origin ?? DEFAULT_AGY_BRIDGE_ORIGIN
  if (registeredPanelWindow && !registeredPanelWindow.closed) {
    registeredPanelWindow.postMessage(
      { type: 'koharu-agy:trigger', action: 'prepare-chapter', chapter: chapterName, pageIds },
      registeredPanelOrigin,
    )
    return { ok: true, via: 'iframe' }
  }

  const health = await checkAgyBridgeHealth(origin)
  if (!health.ok) {
    return { ok: false, via: 'offline' }
  }

  const anchorPageId = queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page ?? null
  let didSwitchFromAnchor = false
  try {
    for (const id of pageIds) {
      const result = await prepareSinglePageViaBridgeHttp(
        id,
        origin,
        pageIds.length > 1,
        (selectedPageId) => {
          if (selectedPageId !== anchorPageId) {
            didSwitchFromAnchor = true
          }
        },
      )
      if (!result.ok) return result
    }
    return { ok: true, via: 'http' }
  } catch (error) {
    return {
      ok: false,
      via: 'http',
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (anchorPageId) {
      const currentActive =
        queryClient.getQueryData<ProjectInfo | null>(projectKey)?.active_page ?? null
      if (didSwitchFromAnchor || currentActive !== anchorPageId) {
        await call(commands.selectPage, anchorPageId)
          .then((selection) => {
            if (selection?.project && selection?.page) {
              queryClient.setQueryData(projectKey, selection.project)
              queryClient.setQueryData(pageKey, selection.page)
            }
          })
          .catch(() => undefined)
      }
    }
  }
}
