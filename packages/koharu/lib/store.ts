'use client'

import { create } from 'zustand'

import type {
  CanvasState,
  Download,
  EntityId,
  GlossaryLintIssue,
  Job,
  Model,
  Frame,
  Preferences,
  Stage,
  StartupState,
  ModelResources,
  PageSize,
  Typography,
} from '@koharu/bridge/protocol'
import { toast } from '@koharu/ui/components/toast'

export type CanvasTool =
  | 'select'
  | 'text'
  | 'detect_text'
  | 'draw'
  | 'eraser'
  | 'color_picker'
  | 'remove'
  | 'pan'
export const MIN_BRUSH_DIAMETER = 1
export function maxBrushDiameter(size: PageSize): number {
  // Assume that for all sizes below 2048 width, 128 is sufficient.
  // For anything above, scale by percentage greater than 2048 width.
  return Math.round(Math.max(size.width / 2048, 1.0) * 128)
}

export function isBrushTool(tool: CanvasTool): boolean {
  return tool === 'draw' || tool === 'eraser' || tool === 'remove'
}

export interface CanvasBrush {
  diameter: number
  color: string
}
export type GlassPasteboardTone = 'aurora-slate' | 'midnight-indigo' | 'neutral-graphite'

export interface GlassSettings {
  enabled: boolean
  blur: number
  opacity: number
  animatedAurora: boolean
  auroraSpeed: number
  auroraIntensity: number
  pasteboardTone?: GlassPasteboardTone
}

export function isGlassPasteboardTone(value: unknown): value is GlassPasteboardTone {
  return value === 'aurora-slate' || value === 'midnight-indigo' || value === 'neutral-graphite'
}

export const GLASS_SETTINGS_STORAGE_KEY = 'koharu_glass_settings'

export const DEFAULT_GLASS_SETTINGS: GlassSettings = {
  enabled: true,
  blur: 20,
  opacity: 0.78,
  animatedAurora: true,
  auroraSpeed: 1,
  auroraIntensity: 0.85,
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function loadGlassSettings(): GlassSettings {
  if (typeof window === 'undefined') return DEFAULT_GLASS_SETTINGS
  try {
    const raw = window.localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const result: GlassSettings = {
          enabled:
            typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_GLASS_SETTINGS.enabled,
          blur: clampNumber(parsed.blur, 8, 32, DEFAULT_GLASS_SETTINGS.blur),
          opacity: clampNumber(parsed.opacity, 0.4, 0.95, DEFAULT_GLASS_SETTINGS.opacity),
          animatedAurora:
            typeof parsed.animatedAurora === 'boolean'
              ? parsed.animatedAurora
              : DEFAULT_GLASS_SETTINGS.animatedAurora,
          auroraSpeed: clampNumber(
            parsed.auroraSpeed,
            0.5,
            2.0,
            DEFAULT_GLASS_SETTINGS.auroraSpeed,
          ),
          auroraIntensity: clampNumber(
            parsed.auroraIntensity,
            0.3,
            1.0,
            DEFAULT_GLASS_SETTINGS.auroraIntensity,
          ),
        }
        if (isGlassPasteboardTone(parsed.pasteboardTone)) {
          result.pasteboardTone = parsed.pasteboardTone
        }
        return result
      }
    }
  } catch {}
  return DEFAULT_GLASS_SETTINGS
}

export function saveGlassSettings(settings: GlassSettings): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {}
}

export type AdjacentPreviewGapMode = 'seamless' | 'spaced'

export interface AdjacentPreviewSettings {
  enabled: boolean
  gapMode: AdjacentPreviewGapMode
  showTextOverlay: boolean
  opacity: number
}

export const ADJACENT_PREVIEW_STORAGE_KEY = 'koharu_adjacent_preview_settings'

export const DEFAULT_ADJACENT_PREVIEW_SETTINGS: AdjacentPreviewSettings = {
  enabled: true,
  gapMode: 'spaced',
  showTextOverlay: true,
  opacity: 0.78,
}

export function loadAdjacentPreviewSettings(): AdjacentPreviewSettings {
  if (typeof window === 'undefined') return DEFAULT_ADJACENT_PREVIEW_SETTINGS
  try {
    const raw = window.localStorage.getItem(ADJACENT_PREVIEW_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        return {
          enabled:
            typeof record.enabled === 'boolean'
              ? record.enabled
              : DEFAULT_ADJACENT_PREVIEW_SETTINGS.enabled,
          gapMode:
            record.gapMode === 'seamless' || record.gapMode === 'spaced'
              ? record.gapMode
              : DEFAULT_ADJACENT_PREVIEW_SETTINGS.gapMode,
          showTextOverlay:
            typeof record.showTextOverlay === 'boolean'
              ? record.showTextOverlay
              : DEFAULT_ADJACENT_PREVIEW_SETTINGS.showTextOverlay,
          opacity: clampNumber(
            record.opacity,
            0.2,
            1.0,
            DEFAULT_ADJACENT_PREVIEW_SETTINGS.opacity,
          ),
        }
      }
    }
  } catch {}
  return DEFAULT_ADJACENT_PREVIEW_SETTINGS
}

export function saveAdjacentPreviewSettings(settings: AdjacentPreviewSettings): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ADJACENT_PREVIEW_STORAGE_KEY, JSON.stringify(settings))
  } catch {}
}

export interface TypographyPreset {
  id: string
  name: string
  typography: Typography
  builtIn?: boolean
}

export const TYPOGRAPHY_PRESETS_STORAGE_KEY = 'koharu_typography_presets_v1'

export const DEFAULT_TYPOGRAPHY_PRESETS: TypographyPreset[] = [
  {
    id: 'builtin-dialogue',
    name: 'Dialogue (Standard)',
    builtIn: true,
    typography: {
      preferred_font: null,
      font_weight: 400,
      font_style: 'normal',
      size: null,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: null,
    },
  },
  {
    id: 'builtin-thought',
    name: 'Thought / Internal',
    builtIn: true,
    typography: {
      preferred_font: null,
      font_weight: 400,
      font_style: 'italic',
      size: null,
      auto_fit: true,
      color: [55, 65, 81, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: null,
    },
  },
  {
    id: 'builtin-shout',
    name: 'Shout / Bold Stroke',
    builtIn: true,
    typography: {
      preferred_font: null,
      font_weight: 700,
      font_style: 'normal',
      size: null,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 3,
      alignment: 'Center',
      writing_mode: null,
    },
  },
  {
    id: 'builtin-sfx',
    name: 'SFX / Outlined',
    builtIn: true,
    typography: {
      preferred_font: null,
      font_weight: 700,
      font_style: 'normal',
      size: 32,
      auto_fit: false,
      color: [220, 38, 38, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 4,
      alignment: 'Center',
      writing_mode: null,
    },
  },
]

function isValidTypographyPreset(candidate: unknown): candidate is TypographyPreset {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    typeof record.name === 'string' &&
    record.name.trim().length > 0 &&
    Boolean(record.typography) &&
    typeof record.typography === 'object' &&
    !Array.isArray(record.typography)
  )
}

export function loadTypographyPresets(): TypographyPreset[] {
  if (typeof window === 'undefined') return [...DEFAULT_TYPOGRAPHY_PRESETS]
  try {
    const raw = window.localStorage.getItem(TYPOGRAPHY_PRESETS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const custom = parsed
          .filter(isValidTypographyPreset)
          .filter((preset) => !preset.builtIn && !preset.id.startsWith('builtin-'))
          .map((preset) => ({ ...preset, builtIn: false }))
        return [...DEFAULT_TYPOGRAPHY_PRESETS, ...custom]
      }
    }
  } catch {}
  return [...DEFAULT_TYPOGRAPHY_PRESETS]
}

export function saveTypographyPresets(presets: TypographyPreset[]): void {
  if (typeof window === 'undefined') return
  try {
    const custom = presets.filter((preset) => !preset.builtIn && !preset.id.startsWith('builtin-'))
    window.localStorage.setItem(TYPOGRAPHY_PRESETS_STORAGE_KEY, JSON.stringify(custom))
  } catch {}
}

export type InspectorSection = 'copy' | 'type' | 'layers'
export type WorkspaceMode = 'canvas' | 'proofread'
export type QaUpdateSource = 'none' | 'chapter' | 'manual'
export type ShortcutAction = CanvasTool | 'fit'
export type Shortcuts = Record<ShortcutAction, string>
export type PipelineScope = 'page' | 'chapter' | 'selected-pages' | 'project'
export const pipelineStages: readonly Stage[] = ['detection', 'ocr', 'translation', 'inpainting']

export const PROOFREAD_AUTOFIT_STORAGE_KEY = 'koharu_proofread_autofit_v1'
export const APPROVED_LAYERS_STORAGE_KEY = 'koharu_approved_layers_v1'
const MAX_APPROVED_LAYER_PROJECTS = 20

export function loadProofreadAutoFitOnEdit(): boolean {
  if (typeof window === 'undefined') return true
  try {
    const raw = window.localStorage.getItem(PROOFREAD_AUTOFIT_STORAGE_KEY)
    if (raw === 'false') return false
    if (raw === 'true') return true
  } catch {}
  return true
}

function saveProofreadAutoFitOnEdit(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PROOFREAD_AUTOFIT_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {}
}

interface ApprovedLayersBucket {
  layerIds: EntityId[]
  updatedAt: number
}

function readApprovedLayersStorage(): Record<string, ApprovedLayersBucket> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(APPROVED_LAYERS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, ApprovedLayersBucket> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const bucket = value as Record<string, unknown>
      if (!Array.isArray(bucket.layerIds)) continue
      const layerIds = bucket.layerIds.filter((id): id is EntityId => typeof id === 'string')
      const updatedAt =
        typeof bucket.updatedAt === 'number' && Number.isFinite(bucket.updatedAt)
          ? bucket.updatedAt
          : 0
      result[key] = { layerIds, updatedAt }
    }
    return result
  } catch {
    return {}
  }
}

function writeApprovedLayersForProject(
  projectName: string,
  approved: Readonly<Record<EntityId, true>>,
): void {
  const trimmed = projectName.trim()
  if (!trimmed || typeof window === 'undefined') return
  try {
    const store = readApprovedLayersStorage()
    const layerIds = Object.keys(approved)
    if (layerIds.length === 0) {
      delete store[trimmed]
    } else {
      store[trimmed] = { layerIds, updatedAt: Date.now() }
      const entries = Object.entries(store)
      if (entries.length > MAX_APPROVED_LAYER_PROJECTS) {
        entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
        const trimmedStore = Object.fromEntries(entries.slice(0, MAX_APPROVED_LAYER_PROJECTS))
        window.localStorage.setItem(APPROVED_LAYERS_STORAGE_KEY, JSON.stringify(trimmedStore))
        return
      }
    }
    window.localStorage.setItem(APPROVED_LAYERS_STORAGE_KEY, JSON.stringify(store))
  } catch {}
}

let activeApprovedLayersProject: string | null = null

export type AutomationPresetId = 'ocr-inpaint' | 'full-translate-autofit'
export type AutomationStage =
  | 'queued'
  | 'detect-ocr-inpaint'
  | 'speakers'
  | 'translate'
  | 'autofit'
  | 'qa-lint'
  | 'completed'
  | 'paused'
  | 'skipped'
  | 'failed'
  | 'cancelled'

export interface AutomationQueueItem {
  id: string
  chapterName: string
  pageIds: EntityId[]
  preset: AutomationPresetId
  status: AutomationStage
  progress: { current: number; total: number }
  qaIssueCount: number | null
  activeJobId: string | null
  error: string | null
  createdAt: string
}

interface KoharuStore {
  initialized: boolean
  preferences: Preferences | null
  translationModels: Model[]
  resources: ModelResources | null
  jobs: Record<string, Job>
  downloads: Record<string, Download>
  camera: { zoom: number; translation: [number, number]; fitted: boolean }
  canvasPage: EntityId | null
  canvasRevision: number | null
  canvasGeneration: number
  canvasSize: [number, number]
  fitCanvasRequest: number
  layerFrames: Record<EntityId, Frame>
  selectedLayers: EntityId[]
  selectedPages: EntityId[]
  tool: CanvasTool
  brush: CanvasBrush
  inspector: InspectorSection
  processingScope: PipelineScope
  processingStages: Stage[]
  settingsOpen: boolean
  addSourceOpen: boolean
  shortcuts: Shortcuts
  glassSettings: GlassSettings
  adjacentPreview: AdjacentPreviewSettings
  compareOriginal: boolean
  copiedTypography: Typography | null
  typographyPresets: TypographyPreset[]
  workspaceMode: WorkspaceMode
  proofreadAutoFitOnEdit: boolean
  tmReusedLayers: Record<EntityId, true>
  approvedTranslationLayers: Record<EntityId, true>
  chapterQaIssues: Record<string, GlossaryLintIssue[]>
  manualQaIssues: GlossaryLintIssue[] | null
  qaLastUpdatedSource: QaUpdateSource
  automationQueue: AutomationQueueItem[]
  automationPaused: boolean
  selectPages: (pages: EntityId[]) => void
  showInspector: (section: InspectorSection) => void
  setWorkspaceMode: (mode: WorkspaceMode) => void
  setProofreadAutoFitOnEdit: (enabled: boolean) => void
  setTmReusedLayers: (layers: Record<EntityId, true>) => void
  markTmReusedLayers: (layerIds: readonly EntityId[]) => void
  clearTmReusedLayers: (layerIds?: readonly EntityId[]) => void
  loadApprovedLayersForProject: (projectName: string | undefined) => void
  markLayersApproved: (layerIds: readonly EntityId[], projectName?: string) => void
  clearLayerApproved: (layerId: EntityId, projectName?: string) => void
  setProcessingScope: (scope: PipelineScope) => void
  setProcessingStages: (stages: Stage[]) => void
  setSettingsOpen: (open: boolean) => void
  setAddSourceOpen: (open: boolean) => void
  selectLayers: (layers: EntityId[]) => void
  setTool: (tool: CanvasTool) => void
  setBrush: (brush: CanvasBrush) => void
  setShortcut: (action: ShortcutAction, key: string) => void
  resetShortcuts: () => void
  setGlassSettings: (
    settings: Partial<GlassSettings> | ((prev: GlassSettings) => Partial<GlassSettings>),
  ) => void
  setAdjacentPreview: (
    patch:
      | Partial<AdjacentPreviewSettings>
      | ((prev: AdjacentPreviewSettings) => Partial<AdjacentPreviewSettings>),
  ) => void
  setCompareOriginal: (compareOriginal: boolean) => void
  setCopiedTypography: (typography: Typography | null) => void
  addTypographyPreset: (name: string, typography: Typography) => void
  removeTypographyPreset: (id: string) => void
  requestCanvasFit: () => void
  dismissJob: (id: string) => void
  dismissDownload: (id: number) => void
  setChapterQaIssues: (chapterName: string, issues: GlossaryLintIssue[]) => void
  clearChapterQaIssues: (chapterName?: string) => void
  setManualQaIssues: (issues: GlossaryLintIssue[] | null) => void
  upsertAutomationItem: (item: AutomationQueueItem) => void
  updateAutomationItem: (id: string, patch: Partial<AutomationQueueItem>) => void
  removeAutomationItem: (id: string) => void
  clearFinishedAutomationItems: () => void
  setAutomationPaused: (paused: boolean) => void
}

export const SHORTCUTS_STORAGE_KEY = 'koharu_shortcuts'

export const defaultShortcuts: Shortcuts = {
  select: 'v',
  text: 't',
  detect_text: 'd',
  draw: 'b',
  eraser: 'e',
  color_picker: 'i',
  remove: 'j',
  pan: 'h',
  fit: '0',
}

export function loadShortcuts(): Shortcuts {
  if (typeof window === 'undefined') return { ...defaultShortcuts }
  try {
    const raw = window.localStorage.getItem(SHORTCUTS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const result: Shortcuts = { ...defaultShortcuts }
        for (const action of Object.keys(defaultShortcuts) as ShortcutAction[]) {
          const val = (parsed as Record<string, unknown>)[action]
          if (typeof val === 'string') {
            result[action] = val.toLowerCase().slice(0, 1)
          }
        }
        return result
      }
    }
  } catch {}
  return { ...defaultShortcuts }
}

export function saveShortcuts(shortcuts: Shortcuts): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(shortcuts))
  } catch {}
}

export const useKoharuStore = create<KoharuStore>()((set) => ({
  initialized: false,
  preferences: null,
  translationModels: [],
  resources: null,
  jobs: {},
  downloads: {},
  camera: { zoom: 1, translation: [0, 0], fitted: true },
  canvasPage: null,
  canvasRevision: null,
  canvasGeneration: 0,
  canvasSize: [0, 0],
  fitCanvasRequest: 0,
  layerFrames: {},
  selectedLayers: [],
  selectedPages: [],
  tool: 'select',
  brush: { diameter: 48, color: '#FFFFFF' },
  inspector: 'copy',
  processingScope: 'selected-pages',
  processingStages: [...pipelineStages],
  settingsOpen: false,
  addSourceOpen: false,
  shortcuts: loadShortcuts(),
  glassSettings: loadGlassSettings(),
  adjacentPreview: loadAdjacentPreviewSettings(),
  compareOriginal: false,
  copiedTypography: null,
  typographyPresets: loadTypographyPresets(),
  workspaceMode: 'canvas',
  proofreadAutoFitOnEdit: loadProofreadAutoFitOnEdit(),
  tmReusedLayers: {},
  approvedTranslationLayers: {},
  chapterQaIssues: {},
  manualQaIssues: null,
  qaLastUpdatedSource: 'none',
  automationQueue: [],
  automationPaused: false,
  selectPages: (selectedPages) => set({ selectedPages: [...new Set(selectedPages)] }),
  showInspector: (inspector) => set({ inspector }),
  setWorkspaceMode: (workspaceMode) => set({ workspaceMode }),
  setProofreadAutoFitOnEdit: (proofreadAutoFitOnEdit) => {
    saveProofreadAutoFitOnEdit(proofreadAutoFitOnEdit)
    set({ proofreadAutoFitOnEdit })
  },
  setTmReusedLayers: (tmReusedLayers) => set({ tmReusedLayers }),
  markTmReusedLayers: (layerIds) =>
    set((state) => {
      if (layerIds.length === 0) return state
      const next = { ...state.tmReusedLayers }
      for (const id of layerIds) {
        next[id] = true
      }
      return { tmReusedLayers: next }
    }),
  clearTmReusedLayers: (layerIds) =>
    set((state) => {
      if (!layerIds) {
        return Object.keys(state.tmReusedLayers).length === 0 ? state : { tmReusedLayers: {} }
      }
      if (layerIds.length === 0) return state
      const next = { ...state.tmReusedLayers }
      let changed = false
      for (const id of layerIds) {
        if (next[id]) {
          delete next[id]
          changed = true
        }
      }
      return changed ? { tmReusedLayers: next } : state
    }),
  loadApprovedLayersForProject: (projectName) =>
    set(() => {
      const trimmed = projectName?.trim() || null
      activeApprovedLayersProject = trimmed
      if (!trimmed) {
        return { approvedTranslationLayers: {} }
      }
      const bucket = readApprovedLayersStorage()[trimmed]
      const next: Record<EntityId, true> = {}
      if (bucket) {
        for (const id of bucket.layerIds) {
          next[id] = true
        }
      }
      return { approvedTranslationLayers: next }
    }),
  markLayersApproved: (layerIds, projectName) =>
    set((state) => {
      if (layerIds.length === 0) return state
      const next = { ...state.approvedTranslationLayers }
      for (const id of layerIds) {
        next[id] = true
      }
      const targetProject = projectName?.trim() || activeApprovedLayersProject
      if (targetProject) {
        activeApprovedLayersProject = targetProject
        writeApprovedLayersForProject(targetProject, next)
      }
      return { approvedTranslationLayers: next }
    }),
  clearLayerApproved: (layerId, projectName) =>
    set((state) => {
      if (!state.approvedTranslationLayers[layerId]) return state
      const next = { ...state.approvedTranslationLayers }
      delete next[layerId]
      const targetProject = projectName?.trim() || activeApprovedLayersProject
      if (targetProject) {
        activeApprovedLayersProject = targetProject
        writeApprovedLayersForProject(targetProject, next)
      }
      return { approvedTranslationLayers: next }
    }),
  setProcessingScope: (processingScope) => set({ processingScope }),
  setProcessingStages: (processingStages) => set({ processingStages }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setAddSourceOpen: (addSourceOpen) => set({ addSourceOpen }),
  selectLayers: (selectedLayers) => set({ selectedLayers: [...new Set(selectedLayers)] }),
  setTool: (tool) => set({ tool }),
  setBrush: (brush) => set({ brush }),
  setShortcut: (action, key) =>
    set((state) => {
      const nextShortcuts = { ...state.shortcuts, [action]: key.toLowerCase().slice(0, 1) }
      saveShortcuts(nextShortcuts)
      return { shortcuts: nextShortcuts }
    }),
  resetShortcuts: () =>
    set(() => {
      const nextShortcuts = { ...defaultShortcuts }
      saveShortcuts(nextShortcuts)
      return { shortcuts: nextShortcuts }
    }),
  setGlassSettings: (patch) =>
    set((state) => {
      const currentSettings: GlassSettings = { ...DEFAULT_GLASS_SETTINGS, ...state.glassSettings }
      const nextPatch = typeof patch === 'function' ? patch(currentSettings) : patch
      const nextSettings: GlassSettings = { ...currentSettings, ...nextPatch }
      if (!isGlassPasteboardTone(nextSettings.pasteboardTone)) {
        delete nextSettings.pasteboardTone
      }
      saveGlassSettings(nextSettings)
      return { glassSettings: nextSettings }
    }),
  setAdjacentPreview: (patch) =>
    set((state) => {
      const currentSettings: AdjacentPreviewSettings = {
        ...DEFAULT_ADJACENT_PREVIEW_SETTINGS,
        ...state.adjacentPreview,
      }
      const nextPatch = typeof patch === 'function' ? patch(currentSettings) : patch
      const nextSettings: AdjacentPreviewSettings = {
        ...currentSettings,
        ...nextPatch,
        opacity: clampNumber(
          nextPatch.opacity ?? currentSettings.opacity,
          0.2,
          1.0,
          DEFAULT_ADJACENT_PREVIEW_SETTINGS.opacity,
        ),
        gapMode:
          nextPatch.gapMode === 'seamless' || nextPatch.gapMode === 'spaced'
            ? nextPatch.gapMode
            : currentSettings.gapMode,
      }
      saveAdjacentPreviewSettings(nextSettings)
      return { adjacentPreview: nextSettings }
    }),
  setCompareOriginal: (compareOriginal) => set({ compareOriginal }),
  setCopiedTypography: (copiedTypography) => set({ copiedTypography }),
  addTypographyPreset: (name, typography) =>
    set((state) => {
      const trimmed = name.trim()
      if (!trimmed) return state
      const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const nextPresets: TypographyPreset[] = [
        ...state.typographyPresets,
        { id, name: trimmed, typography: { ...typography }, builtIn: false },
      ]
      saveTypographyPresets(nextPresets)
      return { typographyPresets: nextPresets }
    }),
  removeTypographyPreset: (id) =>
    set((state) => {
      const target = state.typographyPresets.find((preset) => preset.id === id)
      if (!target || target.builtIn || id.startsWith('builtin-')) return state
      const nextPresets = state.typographyPresets.filter((preset) => preset.id !== id)
      saveTypographyPresets(nextPresets)
      return { typographyPresets: nextPresets }
    }),
  requestCanvasFit: () => set((state) => ({ fitCanvasRequest: state.fitCanvasRequest + 1 })),
  dismissJob: (id) =>
    set((state) => {
      const jobs = { ...state.jobs }
      delete jobs[id]
      return { jobs }
    }),
  dismissDownload: (id) =>
    set((state) => {
      const downloads = { ...state.downloads }
      delete downloads[String(id)]
      return { downloads }
    }),
  setChapterQaIssues: (chapterName, issues) =>
    set((state) => ({
      chapterQaIssues: {
        ...state.chapterQaIssues,
        [chapterName]: issues,
      },
      qaLastUpdatedSource: 'chapter',
    })),
  clearChapterQaIssues: (chapterName) =>
    set((state) => {
      if (!chapterName) {
        return {
          chapterQaIssues: {},
          qaLastUpdatedSource:
            state.qaLastUpdatedSource === 'manual' && state.manualQaIssues !== null
              ? 'manual'
              : 'none',
        }
      }
      const next = { ...state.chapterQaIssues }
      delete next[chapterName]
      const hasChapters = Object.keys(next).length > 0
      const qaLastUpdatedSource: QaUpdateSource =
        state.qaLastUpdatedSource === 'chapter'
          ? hasChapters
            ? 'chapter'
            : state.manualQaIssues !== null
              ? 'manual'
              : 'none'
          : state.qaLastUpdatedSource
      return { chapterQaIssues: next, qaLastUpdatedSource }
    }),
  setManualQaIssues: (manualQaIssues) =>
    set((state) => ({
      manualQaIssues,
      qaLastUpdatedSource:
        manualQaIssues !== null
          ? 'manual'
          : state.qaLastUpdatedSource === 'manual'
            ? 'none'
            : state.qaLastUpdatedSource,
    })),
  upsertAutomationItem: (item) =>
    set((state) => {
      const idx = state.automationQueue.findIndex((existing) => existing.id === item.id)
      if (idx >= 0) {
        const next = [...state.automationQueue]
        next[idx] = item
        return { automationQueue: next }
      }
      return { automationQueue: [...state.automationQueue, item] }
    }),
  updateAutomationItem: (id, patch) =>
    set((state) => ({
      automationQueue: state.automationQueue.map((item) =>
        item.id === id ? { ...item, ...patch } : item,
      ),
    })),
  removeAutomationItem: (id) =>
    set((state) => ({
      automationQueue: state.automationQueue.filter((item) => item.id !== id),
    })),
  clearFinishedAutomationItems: () =>
    set((state) => ({
      automationQueue: state.automationQueue.filter(
        (item) =>
          item.status !== 'completed' &&
          item.status !== 'skipped' &&
          item.status !== 'failed' &&
          item.status !== 'cancelled',
      ),
    })),
  setAutomationPaused: (automationPaused) => set({ automationPaused }),
}))

export function receiveStartupState(state: StartupState): void {
  useKoharuStore.setState({
    initialized: true,
    preferences: state.preferences,
    jobs: byId(state.jobs),
    ...canvasSnapshot(state.canvas),
  })
}

export function receiveCanvas(canvas: CanvasState): void {
  useKoharuStore.setState(canvasSnapshot(canvas))
}

export function receiveJob(job: Job): void {
  useKoharuStore.setState((state) => ({ jobs: { ...state.jobs, [job.id]: job } }))
}

export function receiveDownload(download: Download): void {
  useKoharuStore.setState((state) => {
    const downloads = { ...state.downloads }
    if (download.state === 'finished') delete downloads[String(download.id)]
    else downloads[String(download.id)] = download
    return { downloads }
  })
}

export function receivePreferences(preferences: Preferences): void {
  useKoharuStore.setState({ preferences })
}

export function receiveTranslationModels(translationModels: Model[]): void {
  useKoharuStore.setState({ translationModels })
}

export function receiveResources(resources: ModelResources): void {
  useKoharuStore.setState({ resources })
}

export function receiveError(message: string): void {
  toast.add({ type: 'error', title: 'Could not complete that action', description: message })
}

export function hydrateLocalCanvasState(
  pageId: EntityId | null,
  revision: number | null,
  size: [number, number],
  fallbackPreferences?: Preferences | null,
): void {
  useKoharuStore.setState((state) => ({
    initialized: true,
    preferences: state.preferences ?? fallbackPreferences ?? null,
    selectedPages: pageId ? [pageId] : [],
    selectedLayers: [],
    canvasPage: pageId,
    canvasRevision: revision,
    canvasGeneration: 0,
    canvasSize: size,
    layerFrames: {},
  }))
}

function canvasSnapshot(canvas: CanvasState) {
  return {
    canvasPage: canvas.page,
    canvasRevision: canvas.revision,
    canvasGeneration: canvas.generation,
    canvasSize: canvas.size,
    layerFrames: Object.fromEntries(
      canvas.element_frames.map(({ element, frame }) => [element, frame]),
    ),
  }
}

export function selectActiveQaIssues(
  state: Pick<KoharuStore, 'chapterQaIssues' | 'manualQaIssues' | 'qaLastUpdatedSource'>,
  activeChapter?: string | null,
): GlossaryLintIssue[] | null {
  if (state.qaLastUpdatedSource === 'manual' && state.manualQaIssues !== null) {
    return state.manualQaIssues
  }
  const trimmedChapter = activeChapter?.trim()
  if (trimmedChapter && state.chapterQaIssues[trimmedChapter] !== undefined) {
    return state.chapterQaIssues[trimmedChapter]!
  }
  return state.manualQaIssues
}

function byId<T extends { id: string | number }>(items: T[]): Record<string, T> {
  return Object.fromEntries(items.map((item) => [String(item.id), item]))
}
