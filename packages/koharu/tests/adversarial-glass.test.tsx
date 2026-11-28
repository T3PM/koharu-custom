import { act, render } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlassSynchronizer } from '@/components/app/GlassSynchronizer'
import { ToolBar } from '@/components/editor/ToolBar'
import { queryClient } from '@/lib/queries'
import {
  DEFAULT_GLASS_SETTINGS,
  GLASS_SETTINGS_STORAGE_KEY,
  loadGlassSettings,
  saveGlassSettings,
  useKoharuStore,
  type GlassSettings,
} from '@/lib/store'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

describe('Empirical Challenger: Glass State, Persistence & DOM Sync Stress Suite', () => {
  beforeEach(() => {
    localStorage.clear()
    useKoharuStore.setState({ glassSettings: { ...DEFAULT_GLASS_SETTINGS } })
  })

  afterEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.removeAttribute('data-aurora')
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
    document.documentElement.style.removeProperty('--aurora-speed')
    document.documentElement.style.removeProperty('--aurora-intensity')
    vi.restoreAllMocks()
  })

  describe('1. localStorage Parsing & Boundary Edge Cases (loadGlassSettings)', () => {
    const corruptedPayloads = [
      '{',
      '{"enabled": true,',
      '{enabled: true}',
      'undefined',
      '',
      '   ',
      '<<<not json>>>',
      'NaN',
      'Infinity',
    ]

    it.each(corruptedPayloads)('handles corrupted payload "%s" without throwing', (raw) => {
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, raw)
      expect(() => loadGlassSettings()).not.toThrow()
      expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)
    })

    const nonObjectPayloads = [
      ['null', DEFAULT_GLASS_SETTINGS],
      ['true', DEFAULT_GLASS_SETTINGS],
      ['false', DEFAULT_GLASS_SETTINGS],
      ['123', DEFAULT_GLASS_SETTINGS],
      ['"a string"', DEFAULT_GLASS_SETTINGS],
      ['[]', DEFAULT_GLASS_SETTINGS],
      ['[1, 2, 3]', DEFAULT_GLASS_SETTINGS],
    ] as const

    it.each(nonObjectPayloads)(
      'handles non-object JSON payload %s safely',
      (raw, expected) => {
        localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, raw)
        expect(() => loadGlassSettings()).not.toThrow()
        expect(loadGlassSettings()).toEqual(expected)
      },
    )

    it('handles partial objects with missing keys by falling back per-field', () => {
      // Only enabled provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ enabled: false }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        enabled: false,
      })

      // Only blur provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ blur: 24 }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        blur: 24,
      })

      // Only opacity provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ opacity: 0.6 }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        opacity: 0.6,
      })

      // Only animatedAurora provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ animatedAurora: false }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        animatedAurora: false,
      })

      // Only auroraSpeed provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ auroraSpeed: 1.5 }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        auroraSpeed: 1.5,
      })

      // Only auroraIntensity provided
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ auroraIntensity: 0.5 }))
      expect(loadGlassSettings()).toEqual({
        ...DEFAULT_GLASS_SETTINGS,
        auroraIntensity: 0.5,
      })

      // Empty object
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, '{}')
      expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)
    })

    it('defensively clamps extreme blur values (min: 8, max: 32)', () => {
      const cases = [
        { input: -1000, expected: 8 },
        { input: -1, expected: 8 },
        { input: 0, expected: 8 },
        { input: 7.99, expected: 8 },
        { input: 8, expected: 8 },
        { input: 16, expected: 16 },
        { input: 32, expected: 32 },
        { input: 32.01, expected: 32 },
        { input: 100, expected: 32 },
        { input: 999999, expected: 32 },
      ]

      for (const { input, expected } of cases) {
        localStorage.setItem(
          GLASS_SETTINGS_STORAGE_KEY,
          JSON.stringify({ enabled: true, blur: input, opacity: 0.8 }),
        )
        const loaded = loadGlassSettings()
        expect(loaded.blur).toBe(expected)
      }
    })

    it('defensively clamps extreme opacity values (min: 0.4, max: 0.95)', () => {
      const cases = [
        { input: -5, expected: 0.4 },
        { input: 0, expected: 0.4 },
        { input: 0.39, expected: 0.4 },
        { input: 0.4, expected: 0.4 },
        { input: 0.8, expected: 0.8 },
        { input: 0.95, expected: 0.95 },
        { input: 0.96, expected: 0.95 },
        { input: 1.0, expected: 0.95 },
        { input: 100, expected: 0.95 },
      ]

      for (const { input, expected } of cases) {
        localStorage.setItem(
          GLASS_SETTINGS_STORAGE_KEY,
          JSON.stringify({ enabled: true, blur: 16, opacity: input }),
        )
        const loaded = loadGlassSettings()
        expect(loaded.opacity).toBeCloseTo(expected, 4)
      }
    })

    it('defensively clamps extreme auroraSpeed values (min: 0.5, max: 2.0)', () => {
      const cases = [
        { input: -10, expected: 0.5 },
        { input: 0, expected: 0.5 },
        { input: 0.49, expected: 0.5 },
        { input: 0.5, expected: 0.5 },
        { input: 1.2, expected: 1.2 },
        { input: 2.0, expected: 2.0 },
        { input: 2.01, expected: 2.0 },
        { input: 50, expected: 2.0 },
      ]

      for (const { input, expected } of cases) {
        localStorage.setItem(
          GLASS_SETTINGS_STORAGE_KEY,
          JSON.stringify({ ...DEFAULT_GLASS_SETTINGS, auroraSpeed: input }),
        )
        const loaded = loadGlassSettings()
        expect(loaded.auroraSpeed).toBeCloseTo(expected, 4)
      }
    })

    it('defensively clamps extreme auroraIntensity values (min: 0.3, max: 1.0)', () => {
      const cases = [
        { input: -5, expected: 0.3 },
        { input: 0, expected: 0.3 },
        { input: 0.29, expected: 0.3 },
        { input: 0.3, expected: 0.3 },
        { input: 0.75, expected: 0.75 },
        { input: 1.0, expected: 1.0 },
        { input: 1.01, expected: 1.0 },
        { input: 100, expected: 1.0 },
      ]

      for (const { input, expected } of cases) {
        localStorage.setItem(
          GLASS_SETTINGS_STORAGE_KEY,
          JSON.stringify({ ...DEFAULT_GLASS_SETTINGS, auroraIntensity: input }),
        )
        const loaded = loadGlassSettings()
        expect(loaded.auroraIntensity).toBeCloseTo(expected, 4)
      }
    })

    it('rejects invalid types (NaN, string, null, boolean) for numeric and boolean fields and uses defaults', () => {
      const invalidCombinations = [
        {
          enabled: 'true',
          blur: null,
          opacity: null,
          animatedAurora: 'false',
          auroraSpeed: null,
          auroraIntensity: null,
        },
        {
          enabled: 1,
          blur: '24',
          opacity: '0.85',
          animatedAurora: 0,
          auroraSpeed: '1.5',
          auroraIntensity: '0.9',
        },
        {
          enabled: null,
          blur: true,
          opacity: false,
          animatedAurora: null,
          auroraSpeed: true,
          auroraIntensity: false,
        },
        {
          enabled: {},
          blur: {},
          opacity: [],
          animatedAurora: [],
          auroraSpeed: {},
          auroraIntensity: [],
        },
        {
          blur: undefined,
          opacity: undefined,
          auroraSpeed: undefined,
          auroraIntensity: undefined,
        },
      ]

      for (const inv of invalidCombinations) {
        localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify(inv))
        const loaded = loadGlassSettings()
        expect(loaded).toEqual(DEFAULT_GLASS_SETTINGS)
      }
    })

    it('handles localStorage throwing exceptions (e.g. QuotaExceeded or SecurityError) gracefully', () => {
      const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('SecurityError: The operation is insecure.', 'SecurityError')
      })

      expect(() => loadGlassSettings()).not.toThrow()
      expect(loadGlassSettings()).toEqual(DEFAULT_GLASS_SETTINGS)

      getItemSpy.mockRestore()

      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      })

      expect(() =>
        saveGlassSettings({
          enabled: true,
          blur: 20,
          opacity: 0.7,
          animatedAurora: true,
          auroraSpeed: 1,
          auroraIntensity: 0.85,
        }),
      ).not.toThrow()

      setItemSpy.mockRestore()
    })
  })

  describe('2. State Transitions & Rapid Updates', () => {
    it('survives rapid toggling of enabled status (1000 iterations) without state drift', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      for (let i = 0; i < 1000; i++) {
        setGlassSettings((prev) => ({ enabled: !prev.enabled }))
      }

      // 1000 toggles starting from default (true) should end on true
      expect(useKoharuStore.getState().glassSettings.enabled).toBe(DEFAULT_GLASS_SETTINGS.enabled)
      const persisted = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
      expect(persisted.enabled).toBe(DEFAULT_GLASS_SETTINGS.enabled)
    })

    it('survives rapid interleaved updates of blur, opacity, and aurora values (500 iterations)', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      for (let i = 1; i <= 500; i++) {
        const blur = 8 + (i % 25) // ranges 8 to 32
        const opacity = 0.4 + ((i % 55) / 100) // ranges 0.40 to 0.94
        const auroraSpeed = Number((0.5 + ((i % 15) / 10)).toFixed(1)) // ranges 0.5 to 1.9
        const auroraIntensity = Number((0.3 + ((i % 70) / 100)).toFixed(2)) // ranges 0.30 to 0.99
        setGlassSettings({ blur, opacity, auroraSpeed, auroraIntensity })
      }

      const finalState = useKoharuStore.getState().glassSettings
      const expectedBlur = 8 + (500 % 25)
      const expectedOpacity = 0.4 + ((500 % 55) / 100)
      const expectedSpeed = Number((0.5 + ((500 % 15) / 10)).toFixed(1))
      const expectedIntensity = Number((0.3 + ((500 % 70) / 100)).toFixed(2))

      expect(finalState.blur).toBe(expectedBlur)
      expect(finalState.opacity).toBeCloseTo(expectedOpacity, 5)
      expect(finalState.auroraSpeed).toBeCloseTo(expectedSpeed, 5)
      expect(finalState.auroraIntensity).toBeCloseTo(expectedIntensity, 5)

      const persisted = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
      expect(persisted.blur).toBe(expectedBlur)
      expect(persisted.opacity).toBeCloseTo(expectedOpacity, 5)
      expect(persisted.auroraSpeed).toBeCloseTo(expectedSpeed, 5)
      expect(persisted.auroraIntensity).toBeCloseTo(expectedIntensity, 5)
    })

    it('synchronously maintains state identity across functional and object updates', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({
        enabled: true,
        blur: 18,
        opacity: 0.65,
        animatedAurora: false,
        auroraSpeed: 1.2,
        auroraIntensity: 0.7,
      })
      setGlassSettings((prev) => ({ blur: prev.blur + 2, animatedAurora: !prev.animatedAurora }))
      setGlassSettings({ opacity: 0.75, auroraIntensity: 0.9 })

      const expected: GlassSettings = {
        enabled: true,
        blur: 20,
        opacity: 0.75,
        animatedAurora: true,
        auroraSpeed: 1.2,
        auroraIntensity: 0.9,
      }
      expect(useKoharuStore.getState().glassSettings).toEqual(expected)
      expect(JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)).toEqual(expected)
    })
  })

  describe('3. DOM Synchronization Integrity (GlassSynchronizer)', () => {
    it('reflects initial enabled: false state accurately on document.documentElement', () => {
      useKoharuStore.setState({
        glassSettings: {
          enabled: false,
          blur: 16,
          opacity: 0.8,
          animatedAurora: true,
          auroraSpeed: 1.2,
          auroraIntensity: 0.6,
        },
      })

      render(<GlassSynchronizer />)

      expect(document.documentElement.getAttribute('data-glass')).toBe('false')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('false')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('16px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.8')
      expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1.2')
      expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.6')
    })

    it('accurately updates DOM attributes and properties across rapid state changes in React act()', () => {
      render(<GlassSynchronizer />)

      const testSequence: GlassSettings[] = [
        {
          enabled: true,
          blur: 8,
          opacity: 0.4,
          animatedAurora: true,
          auroraSpeed: 0.5,
          auroraIntensity: 0.3,
        },
        {
          enabled: true,
          blur: 32,
          opacity: 0.95,
          animatedAurora: false,
          auroraSpeed: 2.0,
          auroraIntensity: 1.0,
        },
        {
          enabled: false,
          blur: 32,
          opacity: 0.95,
          animatedAurora: true,
          auroraSpeed: 1.5,
          auroraIntensity: 0.8,
        },
        {
          enabled: true,
          blur: 20,
          opacity: 0.7,
          animatedAurora: true,
          auroraSpeed: 1.1,
          auroraIntensity: 0.75,
        },
        {
          enabled: false,
          blur: 16,
          opacity: 0.8,
          animatedAurora: false,
          auroraSpeed: 1.0,
          auroraIntensity: 0.85,
        },
      ]

      for (const step of testSequence) {
        act(() => {
          useKoharuStore.getState().setGlassSettings(step)
        })

        expect(document.documentElement.getAttribute('data-glass')).toBe(
          step.enabled ? 'true' : 'false',
        )
        expect(document.documentElement.getAttribute('data-aurora')).toBe(
          step.enabled && step.animatedAurora ? 'true' : 'false',
        )
        expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe(
          `${step.blur}px`,
        )
        expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe(
          String(step.opacity),
        )
        expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe(
          String(step.auroraSpeed),
        )
        expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe(
          String(step.auroraIntensity),
        )
      }
    })

    it('cleans up all document.documentElement styles and attributes when unmounted', () => {
      const { unmount } = render(<GlassSynchronizer />)

      act(() => {
        useKoharuStore.getState().setGlassSettings({
          enabled: true,
          blur: 25,
          opacity: 0.88,
          animatedAurora: true,
          auroraSpeed: 1.6,
          auroraIntensity: 0.9,
        })
      })

      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('true')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('25px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.88')
      expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1.6')
      expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.9')

      unmount()

      expect(document.documentElement.getAttribute('data-glass')).toBeNull()
      expect(document.documentElement.getAttribute('data-aurora')).toBeNull()
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('')
      expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('')
      expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('')
    })

    it('re-mounts cleanly without stale attribute or variable leakage', () => {
      const { unmount } = render(<GlassSynchronizer />)

      act(() => {
        useKoharuStore.getState().setGlassSettings({
          enabled: true,
          blur: 30,
          opacity: 0.92,
          animatedAurora: false,
          auroraSpeed: 1.3,
          auroraIntensity: 0.45,
        })
      })
      unmount()

      // After unmount, attributes are removed
      expect(document.documentElement.getAttribute('data-glass')).toBeNull()
      expect(document.documentElement.getAttribute('data-aurora')).toBeNull()

      // Second mount
      render(<GlassSynchronizer />)
      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('false')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('30px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.92')
      expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1.3')
      expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.45')
    })

    it('ensures data-glass="false" and data-aurora="false" are explicitly set when disabled (allowing opaque fallback)', () => {
      render(<GlassSynchronizer />)

      act(() => {
        useKoharuStore.getState().setGlassSettings({ enabled: true, animatedAurora: true })
      })
      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('true')

      act(() => {
        useKoharuStore.getState().setGlassSettings({ enabled: true, animatedAurora: false })
      })
      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('false')

      act(() => {
        useKoharuStore.getState().setGlassSettings({ enabled: false, animatedAurora: true })
      })
      // Must be explicitly "false", not missing or "true", so [data-glass='true'] / [data-aurora='true'] selectors deactivate
      expect(document.documentElement.getAttribute('data-glass')).toBe('false')
      expect(document.documentElement.getAttribute('data-aurora')).toBe('false')
    })
  })

  describe('4. setGlassSettings with Out-of-Range or Malformed Inputs', () => {
    it('saves extreme values to localStorage and loads clamped on next loadGlassSettings', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      // Extreme high values
      setGlassSettings({ blur: 500, opacity: 5.0, auroraSpeed: 10.0, auroraIntensity: 5.0 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 32,
        opacity: 0.95,
        animatedAurora: DEFAULT_GLASS_SETTINGS.animatedAurora,
        auroraSpeed: 2.0,
        auroraIntensity: 1.0,
      })

      // Negative values
      setGlassSettings({ blur: -99, opacity: -2.5, auroraSpeed: -3.0, auroraIntensity: -1.0 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 8,
        opacity: 0.4,
        animatedAurora: DEFAULT_GLASS_SETTINGS.animatedAurora,
        auroraSpeed: 0.5,
        auroraIntensity: 0.3,
      })

      // Zero values
      setGlassSettings({ blur: 0, opacity: 0, auroraSpeed: 0, auroraIntensity: 0 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 8,
        opacity: 0.4,
        animatedAurora: DEFAULT_GLASS_SETTINGS.animatedAurora,
        auroraSpeed: 0.5,
        auroraIntensity: 0.3,
      })
    })

    it('handles NaN and undefined inputs in setGlassSettings safely', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({
        blur: NaN,
        opacity: NaN,
        auroraSpeed: NaN,
        auroraIntensity: NaN,
      })
      // JSON.stringify converts NaN to null in localStorage
      const loaded = loadGlassSettings()
      expect(loaded.blur).toBe(DEFAULT_GLASS_SETTINGS.blur)
      expect(loaded.opacity).toBe(DEFAULT_GLASS_SETTINGS.opacity)
      expect(loaded.auroraSpeed).toBe(DEFAULT_GLASS_SETTINGS.auroraSpeed)
      expect(loaded.auroraIntensity).toBe(DEFAULT_GLASS_SETTINGS.auroraIntensity)
    })

    it('handles string values coerced or injected into setGlassSettings gracefully on reload', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({
        blur: 'huge' as unknown as number,
        opacity: 'very-opaque' as unknown as number,
        auroraSpeed: 'fast' as unknown as number,
        auroraIntensity: 'bright' as unknown as number,
      })
      const loaded = loadGlassSettings()
      expect(loaded.blur).toBe(DEFAULT_GLASS_SETTINGS.blur)
      expect(loaded.opacity).toBe(DEFAULT_GLASS_SETTINGS.opacity)
      expect(loaded.auroraSpeed).toBe(DEFAULT_GLASS_SETTINGS.auroraSpeed)
      expect(loaded.auroraIntensity).toBe(DEFAULT_GLASS_SETTINGS.auroraIntensity)
    })
  })

  describe('5. High Frequency Concurrent-like State & DOM Updates', () => {
    it('maintains strict consistency between store, DOM, and localStorage under high-frequency interleaving', () => {
      render(<GlassSynchronizer />)

      const iterations = 200
      for (let i = 0; i < iterations; i++) {
        const enabled = i % 2 === 0
        const blur = 8 + (i % 25)
        const opacity = Number((0.4 + (i % 50) / 100).toFixed(2))
        const animatedAurora = i % 3 !== 0
        const auroraSpeed = Number((0.5 + (i % 15) / 10).toFixed(1))
        const auroraIntensity = Number((0.3 + (i % 70) / 100).toFixed(2))

        act(() => {
          useKoharuStore.getState().setGlassSettings({
            enabled,
            blur,
            opacity,
            animatedAurora,
            auroraSpeed,
            auroraIntensity,
          })
        })

        // Verify synchronous DOM sync
        expect(document.documentElement.getAttribute('data-glass')).toBe(enabled ? 'true' : 'false')
        expect(document.documentElement.getAttribute('data-aurora')).toBe(
          enabled && animatedAurora ? 'true' : 'false',
        )
        expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe(`${blur}px`)
        expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe(String(opacity))
        expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe(
          String(auroraSpeed),
        )
        expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe(
          String(auroraIntensity),
        )

        // Verify storage
        const stored = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
        expect(stored.enabled).toBe(enabled)
        expect(stored.blur).toBe(blur)
        expect(stored.opacity).toBe(opacity)
        expect(stored.animatedAurora).toBe(animatedAurora)
        expect(stored.auroraSpeed).toBe(auroraSpeed)
        expect(stored.auroraIntensity).toBe(auroraIntensity)
      }
    })
  })

  describe('6. Additive Spicetify Frosted-Aurora CSS & De-Stacking Rules', () => {
    const cssPath = path.resolve(__dirname, '../app/globals.css')
    const cssContent = fs.readFileSync(cssPath, 'utf-8')

    it('defines higher-specificity light and dark frosted-aurora token overrides without touching --surface-canvas', () => {
      const lightMatch = cssContent.match(/html\[data-glass=['"]true['"]\]:not\(\.dark\)\s*\{([^}]*)\}/s)
      expect(lightMatch).not.toBeNull()
      const lightBlock = lightMatch![1]
      expect(lightBlock).toContain(
        '--surface-titlebar: color-mix(in srgb, rgb(255 250 255) calc(var(--glass-opacity) * 68%), transparent);',
      )
      expect(lightBlock).toContain(
        '--surface-panel: color-mix(in srgb, rgb(255 253 255) calc(var(--glass-opacity) * 72%), transparent);',
      )
      expect(lightBlock).not.toContain('--surface-canvas')
      expect(lightBlock).toContain(
        '--glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35);',
      )
      expect(lightBlock).toContain(
        '--shadow-toolrail: 0 6px 20px -4px rgba(18, 12, 38, 0.14), 0 2px 6px rgba(18, 12, 38, 0.08);',
      )

      const darkMatch = cssContent.match(/html\.dark:root\[data-glass=['"]true['"]\]\s*\{([^}]*)\}/s)
      expect(darkMatch).not.toBeNull()
      const darkBlock = darkMatch![1]
      expect(darkBlock).toContain(
        '--surface-titlebar: color-mix(in srgb, rgb(22 19 36) calc(var(--glass-opacity) * 46%), transparent);',
      )
      expect(darkBlock).toContain(
        '--surface-toolbar: color-mix(in srgb, rgb(18 16 30) calc(var(--glass-opacity) * 44%), transparent);',
      )
      expect(darkBlock).toContain(
        '--surface-panel: color-mix(in srgb, rgb(20 18 32) calc(var(--glass-opacity) * 50%), transparent);',
      )
      expect(darkBlock).toContain(
        '--surface-floating: color-mix(in srgb, rgb(26 23 42) calc(var(--glass-opacity) * 56%), transparent);',
      )
      expect(darkBlock).toContain('--muted-foreground: #c0bdd4;')
      expect(darkBlock).not.toContain('--surface-canvas')
      expect(darkBlock).toContain(
        '--glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.05), inset 0 0 0 1px rgba(255, 255, 255, 0.14);',
      )
      expect(darkBlock).toContain(
        '--shadow-toolrail: 0 6px 20px -4px rgba(18, 12, 38, 0.14), 0 2px 6px rgba(18, 12, 38, 0.08);',
      )
    })

    it('applies saturate(200%) high-vibrancy frost and dual-edge specular rim to CanvasCommandBar and prevents nested glass/aside alpha compounding', () => {
      const commandBarMatch = cssContent.match(
        /\[data-glass=['"]true['"]\]\s+:is\(\.glass-surface,\s*main\s*>\s*header\[class\*=['"]surface-toolbar['"]\]\)\s*\{([^}]*)\}/s,
      )
      expect(commandBarMatch).not.toBeNull()
      expect(commandBarMatch![1]).toContain(
        'backdrop-filter: blur(var(--glass-blur)) saturate(200%) contrast(102%);',
      )
      expect(commandBarMatch![1]).toContain(
        '-webkit-backdrop-filter: blur(var(--glass-blur)) saturate(200%) contrast(102%);',
      )
      expect(commandBarMatch![1]).toContain('var(--glass-rim')
      expect(commandBarMatch![1]).toContain('inset 0 1px 1px 0 rgba(255, 255, 255, 0.75)')
      expect(commandBarMatch![1]).toContain('inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15)')

      const nestedAsideMatch = cssContent.match(/\[data-glass=['"]true['"]\]\s+aside\s+aside\s*\{([^}]*)\}/s)
      expect(nestedAsideMatch).not.toBeNull()
      expect(nestedAsideMatch![1]).toContain('backdrop-filter: none;')
      expect(nestedAsideMatch![1]).toContain('box-shadow: none;')

      const nestedGlassMatch = cssContent.match(
        /\[data-glass=['"]true['"]\]\s+\.glass-surface\s+\.glass-surface\s*\{([^}]*)\}/s,
      )
      expect(nestedGlassMatch).not.toBeNull()
      expect(nestedGlassMatch![1]).toContain('backdrop-filter: none;')
      expect(nestedGlassMatch![1]).toContain('box-shadow: none;')
    })

    it('keeps empty .koharu-aurora-canvas sheer while keeping loaded WebGPU main container transparent without blurring artwork', () => {
      const lightCanvasMatch = cssContent.match(/\[data-glass=['"]true['"]\]\s+\.koharu-aurora-canvas\s*\{([^}]*)\}/s)
      expect(lightCanvasMatch).not.toBeNull()
      expect(lightCanvasMatch![1]).toContain(
        'background-color: color-mix(in srgb, rgb(255 253 255) calc(var(--glass-opacity) * 52%), transparent);',
      )

      const darkCanvasMatch = cssContent.match(/\.dark\[data-glass=['"]true['"]\]\s+\.koharu-aurora-canvas\s*\{([^}]*)\}/s)
      expect(darkCanvasMatch).not.toBeNull()
      expect(darkCanvasMatch![1]).toContain(
        'background-color: color-mix(in srgb, rgb(18 16 30) calc(var(--glass-opacity) * 28%), transparent);',
      )
      expect(darkCanvasMatch![1]).toContain(
        'backdrop-filter: blur(calc(var(--glass-blur) * 0.7)) saturate(165%);',
      )

      const loadedCanvasMainMatch = cssContent.match(
        /\[data-glass=['"]true['"]\]\s+main:has\(\[data-testid=['"]webgpu-canvas['"]\]\):not\(\.koharu-aurora-canvas\)\s*\{([^}]*)\}/s,
      )
      expect(loadedCanvasMainMatch).not.toBeNull()
      expect(loadedCanvasMainMatch![1]).toContain('background-color: transparent;')
    })

    it('defines koharu-aurora-orb-4 animation, pause under [data-aurora="false"], and reduced-motion override for all 4 orbs', () => {
      expect(cssContent).toMatch(/\.koharu-aurora-orb-4\s*\{[^}]*koharu-aurora-drift-4/s)
      expect(cssContent).toMatch(/@keyframes\s+koharu-aurora-drift-4\s*\{/s)

      const pausedOrbsMatch = cssContent.match(
        /\[data-aurora=['"]false['"]\]\s+\.koharu-aurora-orb-1[\s\S]*?\.koharu-aurora-orb-4\s*\{([^}]*)\}/,
      )
      expect(pausedOrbsMatch).not.toBeNull()
      expect(pausedOrbsMatch![1]).toContain('animation-play-state: paused;')

      const reducedMotionMatch = cssContent.match(
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.koharu-aurora-orb-1[\s\S]*?\.koharu-aurora-orb-4\s*\{([^}]*)\}/,
      )
      expect(reducedMotionMatch).not.toBeNull()
      expect(reducedMotionMatch![1]).toContain('animation: none !important;')
    })

    it('renders ToolBar with Apple iOS Control Center capsule styling, specular rim, and active indicator', () => {
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ToolBar />
          </TooltipProvider>
        </QueryClientProvider>,
      )

      const aside = container.querySelector('aside')
      expect(aside).not.toBeNull()
      expect(aside).toHaveClass('glass-surface')
      expect(aside).toHaveClass('rounded-2xl')
      expect(aside).toHaveClass('border-white/20')
      expect(aside).toHaveClass('shadow-[var(--shadow-toolrail)]')
      expect(aside).toHaveClass('ring-1')
      expect(aside).toHaveClass('ring-white/10')

      // Separator has Apple hairline styling
      const separator = aside!.querySelector('span.h-px')
      expect(separator).not.toBeNull()
      expect(separator).toHaveClass('bg-white/15')

      // Active tool button styling and active tool indicator
      const activeIndicator = aside!.querySelector('[data-testid="active-tool-indicator"]')
      expect(activeIndicator).not.toBeNull()
      expect(activeIndicator).toHaveClass('bg-primary')
      expect(activeIndicator).toHaveClass('rounded-full')
    })

    it('prevents destructive canvas hiding selectors and preserves opaque WebGPU swapchain presentation', () => {
      const patchScriptPath = path.resolve(__dirname, '../../../scripts/create_patched_exe.js')
      const patchScript = fs.readFileSync(patchScriptPath, 'utf8')

      // Must never re-introduce destructive :has(> div.pointer-events-none) or beginRenderPass hooks
      expect(cssContent).not.toContain(':has(> div.pointer-events-none)')
      expect(patchScript).not.toContain(':has(> div.pointer-events-none)')
      expect(patchScript).not.toContain(':has(p:not(:empty))')
      expect(patchScript).not.toContain('beginRenderPass')

      // WebGPU context hook must force alphaMode = 'opaque' with frozen descriptor fallback
      expect(patchScript).toContain("descriptor.alphaMode = 'opaque'")
      expect(patchScript).toContain("Object.assign({}, descriptor, { alphaMode: 'opaque' })")

      // Explicit opacity-100 / opacity-0 transitions preserve artwork when a page is loaded
      expect(cssContent).toContain("canvas[data-testid='webgpu-canvas'].opacity-100")
      expect(patchScript).toContain('canvas[data-testid="webgpu-canvas"].opacity-100')
    })

    it('enforces Apple Vision floating island rounded geometry and pill scrollbar parity in globals.css and create_patched_exe.js', () => {
      const patchScriptPath = path.resolve(__dirname, '../../../scripts/create_patched_exe.js')
      const patchScript = fs.readFileSync(patchScriptPath, 'utf8')

      for (const source of [cssContent, patchScript]) {
        expect(source).toContain('margin: 10px 14px 6px 14px')
        expect(source).toContain('padding: 6px 14px 14px 14px')
        expect(source).toContain('border-radius: 20px')
        expect(source).toContain('border-radius: 9999px')
        expect(source).toContain('::-webkit-scrollbar-thumb')
      }
    })
  })
})

