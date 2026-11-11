import { describe, expect, it } from 'vitest'

import {
  DEFAULT_GLASS_SETTINGS,
  GLASS_SETTINGS_STORAGE_KEY,
  loadGlassSettings,
  receiveDownload,
  useKoharuStore,
} from '@/lib/store'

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
    localStorage.clear()
    const store = useKoharuStore.getState()
    store.setGlassSettings({ enabled: true, blur: 24, opacity: 0.85 })

    expect(useKoharuStore.getState().glassSettings).toEqual({
      enabled: true,
      blur: 24,
      opacity: 0.85,
    })
    expect(JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY) ?? '{}')).toEqual({
      enabled: true,
      blur: 24,
      opacity: 0.85,
    })
  })

  it('supports functional updater in setGlassSettings', () => {
    const store = useKoharuStore.getState()
    store.setGlassSettings({ enabled: false, blur: 16, opacity: 0.8 })
    store.setGlassSettings((prev) => ({ blur: prev.blur + 4 }))

    expect(useKoharuStore.getState().glassSettings.blur).toBe(20)
  })

  it('defensively clamps blur and opacity when loading from storage', () => {
    localStorage.setItem(
      GLASS_SETTINGS_STORAGE_KEY,
      JSON.stringify({ enabled: true, blur: 100, opacity: 1.5 }),
    )
    const settingsOver = loadGlassSettings()
    expect(settingsOver.blur).toBe(32)
    expect(settingsOver.opacity).toBe(0.95)

    localStorage.setItem(
      GLASS_SETTINGS_STORAGE_KEY,
      JSON.stringify({ enabled: false, blur: 2, opacity: 0.1 }),
    )
    const settingsUnder = loadGlassSettings()
    expect(settingsUnder.blur).toBe(8)
    expect(settingsUnder.opacity).toBe(0.4)
  })

  it('falls back to default glass settings if localStorage is corrupted or empty', () => {
    localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, 'invalid-json{{{')
    expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)

    localStorage.removeItem(GLASS_SETTINGS_STORAGE_KEY)
    expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)
  })
})
