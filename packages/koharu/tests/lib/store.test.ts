import { describe, expect, it } from 'vitest'

import {
  ADJACENT_PREVIEW_STORAGE_KEY,
  APPROVED_LAYERS_STORAGE_KEY,
  DEFAULT_ADJACENT_PREVIEW_SETTINGS,
  DEFAULT_GLASS_SETTINGS,
  DEFAULT_TYPOGRAPHY_PRESETS,
  GLASS_SETTINGS_STORAGE_KEY,
  PROOFREAD_AUTOFIT_STORAGE_KEY,
  SHORTCUTS_STORAGE_KEY,
  TYPOGRAPHY_PRESETS_STORAGE_KEY,
  defaultShortcuts,
  hydrateLocalCanvasState,
  loadAdjacentPreviewSettings,
  loadGlassSettings,
  loadProofreadAutoFitOnEdit,
  loadShortcuts,
  loadTypographyPresets,
  receiveDownload,
  selectActiveQaIssues,
  useKoharuStore,
} from '@/lib/store'
import { localProjectBackend } from '@/lib/sources/local-project'
import { queryClient } from '@/lib/queries'

describe('editor state', () => {
  it('retains failed downloads until they are dismissed', () => {
    useKoharuStore.setState({ downloads: {} })
    receiveDownload({
      state: 'failed',
      id: 9,
      name: 'weights.bin',
      completed: 0,
      total: 0,
      error: 'network unavailable',
    })
    expect(useKoharuStore.getState().downloads[9]).toMatchObject({
      state: 'failed',
      name: 'weights.bin',
    })

    useKoharuStore.getState().dismissDownload(9)
    expect(useKoharuStore.getState().downloads[9]).toBeUndefined()
  })

  it('defaults paint brush color to pure white (#FFFFFF)', () => {
    expect(useKoharuStore.getState().brush.color).toBe('#FFFFFF')
  })
})

describe('glass settings and persistence', () => {
  it('initializes glassSettings with defaults and persists changes to localStorage', () => {
    expect(DEFAULT_GLASS_SETTINGS).toEqual({
      enabled: true,
      blur: 20,
      opacity: 0.78,
      animatedAurora: true,
      auroraSpeed: 1,
      auroraIntensity: 0.85,
    })
    expect(useKoharuStore.getState().glassSettings).toEqual(DEFAULT_GLASS_SETTINGS)

    localStorage.clear()
    const store = useKoharuStore.getState()
    const updated = {
      enabled: false,
      blur: 24,
      opacity: 0.85,
      animatedAurora: false,
      auroraSpeed: 1.5,
      auroraIntensity: 0.65,
    }
    store.setGlassSettings(updated)

    expect(useKoharuStore.getState().glassSettings).toEqual(updated)
    expect(JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY) ?? '{}')).toEqual(updated)
  })

  it('supports functional updater in setGlassSettings', () => {
    const store = useKoharuStore.getState()
    store.setGlassSettings({
      enabled: false,
      blur: 16,
      opacity: 0.8,
      animatedAurora: false,
      auroraSpeed: 1.0,
      auroraIntensity: 0.5,
    })
    store.setGlassSettings((prev) => ({
      blur: prev.blur + 4,
      auroraSpeed: prev.auroraSpeed + 0.5,
    }))

    expect(useKoharuStore.getState().glassSettings.blur).toBe(20)
    expect(useKoharuStore.getState().glassSettings.auroraSpeed).toBe(1.5)
  })

  it('defensively clamps blur, opacity, auroraSpeed, and auroraIntensity when loading from storage', () => {
    localStorage.setItem(
      GLASS_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        enabled: true,
        blur: 100,
        opacity: 1.5,
        animatedAurora: false,
        auroraSpeed: 5.0,
        auroraIntensity: 2.5,
      }),
    )
    const settingsOver = loadGlassSettings()
    expect(settingsOver.blur).toBe(32)
    expect(settingsOver.opacity).toBe(0.95)
    expect(settingsOver.animatedAurora).toBe(false)
    expect(settingsOver.auroraSpeed).toBe(2.0)
    expect(settingsOver.auroraIntensity).toBe(1.0)

    localStorage.setItem(
      GLASS_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        enabled: false,
        blur: 2,
        opacity: 0.1,
        animatedAurora: true,
        auroraSpeed: 0.1,
        auroraIntensity: 0.05,
      }),
    )
    const settingsUnder = loadGlassSettings()
    expect(settingsUnder.blur).toBe(8)
    expect(settingsUnder.opacity).toBe(0.4)
    expect(settingsUnder.animatedAurora).toBe(true)
    expect(settingsUnder.auroraSpeed).toBe(0.5)
    expect(settingsUnder.auroraIntensity).toBe(0.3)
  })

  it('falls back to default glass settings if localStorage is corrupted or empty', () => {
    localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, 'invalid-json{{{')
    expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)

    localStorage.removeItem(GLASS_SETTINGS_STORAGE_KEY)
    expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)
  })
})

describe('shortcuts persistence', () => {
  it('includes detect_text shortcut and persists customized shortcuts', () => {
    expect(defaultShortcuts.detect_text).toBe('d')

    localStorage.clear()
    useKoharuStore.getState().setShortcut('detect_text', 'k')
    expect(useKoharuStore.getState().shortcuts.detect_text).toBe('k')
    expect(loadShortcuts().detect_text).toBe('k')
    expect(JSON.parse(localStorage.getItem(SHORTCUTS_STORAGE_KEY) ?? '{}')).toMatchObject({
      detect_text: 'k',
    })

    useKoharuStore.getState().resetShortcuts()
    expect(useKoharuStore.getState().shortcuts).toEqual(defaultShortcuts)
    expect(loadShortcuts()).toEqual(defaultShortcuts)
  })
})

describe('adjacent preview, compare original, and typography presets', () => {
  it('updates adjacentPreview state, clamps opacity, and persists to localStorage', () => {
    localStorage.clear()
    expect(loadAdjacentPreviewSettings()).toEqual(DEFAULT_ADJACENT_PREVIEW_SETTINGS)

    useKoharuStore.getState().setAdjacentPreview({
      enabled: true,
      gapMode: 'seamless',
      showTextOverlay: false,
      opacity: 0.05,
    })

    const next = useKoharuStore.getState().adjacentPreview
    expect(next).toEqual({
      enabled: true,
      gapMode: 'seamless',
      showTextOverlay: false,
      opacity: 0.2,
    })
    expect(loadAdjacentPreviewSettings()).toEqual(next)
    expect(JSON.parse(localStorage.getItem(ADJACENT_PREVIEW_STORAGE_KEY) ?? '{}')).toEqual(next)

    useKoharuStore.getState().setAdjacentPreview((prev) => ({ ...prev, opacity: 5 }))
    expect(useKoharuStore.getState().adjacentPreview.opacity).toBe(1.0)
  })

  it('toggles compareOriginal and stores copiedTypography in session state', () => {
    useKoharuStore.getState().setCompareOriginal(true)
    expect(useKoharuStore.getState().compareOriginal).toBe(true)

    useKoharuStore.getState().setCompareOriginal(false)
    expect(useKoharuStore.getState().compareOriginal).toBe(false)

    const sampleTypography = {
      preferred_font: 'Noto Sans',
      font_weight: 700,
      font_style: 'italic',
      size: 28,
      auto_fit: false,
      color: [10, 20, 30, 255] as [number, number, number, number],
      stroke_color: [255, 255, 255, 255] as [number, number, number, number],
      stroke_width: 2,
      alignment: 'Center' as const,
      writing_mode: null,
    }
    useKoharuStore.getState().setCopiedTypography(sampleTypography)
    expect(useKoharuStore.getState().copiedTypography).toEqual(sampleTypography)
  })

  it('adds and removes custom typography presets while protecting built-in presets', () => {
    localStorage.clear()
    expect(useKoharuStore.getState().typographyPresets).toEqual(DEFAULT_TYPOGRAPHY_PRESETS)

    const customTypography = {
      ...DEFAULT_TYPOGRAPHY_PRESETS[0]!.typography,
      preferred_font: 'Comic Neue',
      size: 26,
      auto_fit: false,
    }
    useKoharuStore.getState().addTypographyPreset('Narrator Box', customTypography)

    const afterAdd = useKoharuStore.getState().typographyPresets
    expect(afterAdd.length).toBe(DEFAULT_TYPOGRAPHY_PRESETS.length + 1)
    const created = afterAdd.at(-1)!
    expect(created.name).toBe('Narrator Box')
    expect(created.builtIn).toBe(false)
    expect(created.typography.preferred_font).toBe('Comic Neue')
    expect(loadTypographyPresets().some((preset) => preset.name === 'Narrator Box')).toBe(true)

    // Attempting to remove a built-in preset is ignored
    const builtInId = DEFAULT_TYPOGRAPHY_PRESETS[0]!.id
    useKoharuStore.getState().removeTypographyPreset(builtInId)
    expect(useKoharuStore.getState().typographyPresets.some((p) => p.id === builtInId)).toBe(true)

    // Removing the custom preset succeeds and updates localStorage
    useKoharuStore.getState().removeTypographyPreset(created.id)
    expect(useKoharuStore.getState().typographyPresets).toEqual(DEFAULT_TYPOGRAPHY_PRESETS)
    expect(JSON.parse(localStorage.getItem(TYPOGRAPHY_PRESETS_STORAGE_KEY) ?? '[]')).toEqual([])
  })

  it('clears stale layerFrames, resets canvasGeneration, and clears QA issues on local hydration/close', () => {
    useKoharuStore.setState({
      canvasGeneration: 7,
      layerFrames: { stale: { x: 1, y: 2, width: 3, height: 4, angle_degrees: 0 } },
      chapterQaIssues: { 'Ch. 1': [{ message: 'issue' } as any] },
      manualQaIssues: [{ message: 'manual' } as any],
    })

    hydrateLocalCanvasState('local-page-1', 1, [800, 1200])
    expect(useKoharuStore.getState().canvasGeneration).toBe(0)
    expect(useKoharuStore.getState().layerFrames).toEqual({})

    localProjectBackend.seedActiveProject(
      { name: 'Local One', revision: 1, active_page: 'p1', can_undo: false, can_redo: false },
      [],
    )
    useKoharuStore.getState().setManualQaIssues([{ message: 'manual' } as any])
    localProjectBackend.closeProject()

    expect(useKoharuStore.getState().chapterQaIssues).toEqual({})
    expect(useKoharuStore.getState().manualQaIssues).toBeNull()
    expect(useKoharuStore.getState().layerFrames).toEqual({})
    expect(useKoharuStore.getState().canvasGeneration).toBe(0)
    expect(queryClient.getQueryData(['project'])).toBeNull()
  })
})

describe('proofread mode, TM reused layers, approved layers, and QA precedence', () => {
  it('switches workspaceMode and persists proofreadAutoFitOnEdit', () => {
    expect(useKoharuStore.getState().workspaceMode).toBe('canvas')
    useKoharuStore.getState().setWorkspaceMode('proofread')
    expect(useKoharuStore.getState().workspaceMode).toBe('proofread')

    expect(useKoharuStore.getState().proofreadAutoFitOnEdit).toBe(true)
    expect(loadProofreadAutoFitOnEdit()).toBe(true)

    useKoharuStore.getState().setProofreadAutoFitOnEdit(false)
    expect(useKoharuStore.getState().proofreadAutoFitOnEdit).toBe(false)
    expect(loadProofreadAutoFitOnEdit()).toBe(false)
    expect(localStorage.getItem(PROOFREAD_AUTOFIT_STORAGE_KEY)).toBe('false')
  })

  it('tracks tmReusedLayers and per-project approvedTranslationLayers persistence', () => {
    localStorage.clear()
    useKoharuStore.getState().markTmReusedLayers(['l1', 'l2'])
    expect(useKoharuStore.getState().tmReusedLayers).toEqual({ l1: true, l2: true })
    useKoharuStore.getState().clearTmReusedLayers(['l1'])
    expect(useKoharuStore.getState().tmReusedLayers).toEqual({ l2: true })
    useKoharuStore.getState().clearTmReusedLayers()
    expect(useKoharuStore.getState().tmReusedLayers).toEqual({})

    useKoharuStore.getState().loadApprovedLayersForProject('Series Alpha')
    useKoharuStore.getState().markLayersApproved(['l1', 'l3'])
    expect(useKoharuStore.getState().approvedTranslationLayers).toEqual({ l1: true, l3: true })

    useKoharuStore.getState().clearLayerApproved('l1')
    expect(useKoharuStore.getState().approvedTranslationLayers).toEqual({ l3: true })

    // Reloading from localStorage restores approved layers for that project
    useKoharuStore.setState({ approvedTranslationLayers: {} })
    useKoharuStore.getState().loadApprovedLayersForProject('Series Alpha')
    expect(useKoharuStore.getState().approvedTranslationLayers).toEqual({ l3: true })

    const raw = JSON.parse(localStorage.getItem(APPROVED_LAYERS_STORAGE_KEY) ?? '{}')
    expect(raw['Series Alpha']).toBeTruthy()
  })

  it('tracks qaLastUpdatedSource and resolves selectActiveQaIssues precedence', () => {
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('none')
    expect(selectActiveQaIssues(useKoharuStore.getState(), 'Chapter 1')).toBeNull()

    const chapterIssue = { message: 'chapter issue' } as any
    const manualIssue = { message: 'manual issue' } as any

    useKoharuStore.getState().setChapterQaIssues('Chapter 1', [chapterIssue])
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('chapter')
    expect(selectActiveQaIssues(useKoharuStore.getState(), 'Chapter 1')).toEqual([chapterIssue])

    useKoharuStore.getState().setManualQaIssues([manualIssue])
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('manual')
    expect(selectActiveQaIssues(useKoharuStore.getState(), 'Chapter 1')).toEqual([manualIssue])

    useKoharuStore.getState().setChapterQaIssues('Chapter 1', [])
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('chapter')
    expect(selectActiveQaIssues(useKoharuStore.getState(), 'Chapter 1')).toEqual([])

    useKoharuStore.getState().clearChapterQaIssues()
    useKoharuStore.getState().setManualQaIssues(null)
    expect(useKoharuStore.getState().qaLastUpdatedSource).toBe('none')
    expect(selectActiveQaIssues(useKoharuStore.getState(), 'Chapter 1')).toBeNull()
  })
})
