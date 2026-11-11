import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlassSynchronizer } from '@/components/app/GlassSynchronizer'
import {
  DEFAULT_GLASS_SETTINGS,
  GLASS_SETTINGS_STORAGE_KEY,
  loadGlassSettings,
  saveGlassSettings,
  useKoharuStore,
  type GlassSettings,
} from '@/lib/store'

describe('Empirical Challenger: Glass State, Persistence & DOM Sync Stress Suite', () => {
  beforeEach(() => {
    localStorage.clear()
    useKoharuStore.setState({ glassSettings: { ...DEFAULT_GLASS_SETTINGS } })
  })

  afterEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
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
      // Missing blur and opacity
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ enabled: true }))
      expect(loadGlassSettings()).toEqual({
        enabled: true,
        blur: DEFAULT_GLASS_SETTINGS.blur,
        opacity: DEFAULT_GLASS_SETTINGS.opacity,
      })

      // Missing enabled and opacity
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ blur: 24 }))
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 24,
        opacity: DEFAULT_GLASS_SETTINGS.opacity,
      })

      // Missing enabled and blur
      localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ opacity: 0.6 }))
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: DEFAULT_GLASS_SETTINGS.blur,
        opacity: 0.6,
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

    it('rejects invalid types (NaN, string, null, boolean) for blur and opacity and uses defaults', () => {
      const invalidCombinations = [
        { blur: null, opacity: null },
        { blur: '24', opacity: '0.85' },
        { blur: true, opacity: false },
        { blur: {}, opacity: [] },
        { blur: undefined, opacity: undefined },
      ]

      for (const inv of invalidCombinations) {
        localStorage.setItem(GLASS_SETTINGS_STORAGE_KEY, JSON.stringify({ enabled: true, ...inv }))
        const loaded = loadGlassSettings()
        expect(loaded.blur).toBe(DEFAULT_GLASS_SETTINGS.blur)
        expect(loaded.opacity).toBe(DEFAULT_GLASS_SETTINGS.opacity)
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
        saveGlassSettings({ enabled: true, blur: 20, opacity: 0.7 }),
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

      // 1000 toggles starting from false should end on false
      expect(useKoharuStore.getState().glassSettings.enabled).toBe(false)
      const persisted = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
      expect(persisted.enabled).toBe(false)
    })

    it('survives rapid interleaved updates of blur and opacity (500 iterations)', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      for (let i = 1; i <= 500; i++) {
        const blur = 8 + (i % 25) // ranges 8 to 32
        const opacity = 0.4 + ((i % 55) / 100) // ranges 0.40 to 0.94
        setGlassSettings({ blur, opacity })
      }

      const finalState = useKoharuStore.getState().glassSettings
      const expectedBlur = 8 + (500 % 25)
      const expectedOpacity = 0.4 + ((500 % 55) / 100)

      expect(finalState.blur).toBe(expectedBlur)
      expect(finalState.opacity).toBeCloseTo(expectedOpacity, 5)

      const persisted = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
      expect(persisted.blur).toBe(expectedBlur)
      expect(persisted.opacity).toBeCloseTo(expectedOpacity, 5)
    })

    it('synchronously maintains state identity across functional and object updates', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({ enabled: true, blur: 18, opacity: 0.65 })
      setGlassSettings((prev) => ({ blur: prev.blur + 2 }))
      setGlassSettings({ opacity: 0.75 })

      const current = useKoharuStore.getState().glassSettings
      expect(current).toEqual({
        enabled: true,
        blur: 20,
        opacity: 0.75,
      })
      expect(JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)).toEqual({
        enabled: true,
        blur: 20,
        opacity: 0.75,
      })
    })
  })

  describe('3. DOM Synchronization Integrity (GlassSynchronizer)', () => {
    it('reflects initial enabled: false state accurately on document.documentElement', () => {
      useKoharuStore.setState({
        glassSettings: { enabled: false, blur: 16, opacity: 0.8 },
      })

      render(<GlassSynchronizer />)

      expect(document.documentElement.getAttribute('data-glass')).toBe('false')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('16px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.8')
    })

    it('accurately updates DOM attributes and properties across rapid state changes in React act()', () => {
      render(<GlassSynchronizer />)

      const testSequence: GlassSettings[] = [
        { enabled: true, blur: 8, opacity: 0.4 },
        { enabled: true, blur: 32, opacity: 0.95 },
        { enabled: false, blur: 32, opacity: 0.95 },
        { enabled: true, blur: 20, opacity: 0.7 },
        { enabled: false, blur: 16, opacity: 0.8 },
      ]

      for (const step of testSequence) {
        act(() => {
          useKoharuStore.getState().setGlassSettings(step)
        })

        expect(document.documentElement.getAttribute('data-glass')).toBe(
          step.enabled ? 'true' : 'false',
        )
        expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe(
          `${step.blur}px`,
        )
        expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe(
          String(step.opacity),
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
        })
      })

      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('25px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.88')

      unmount()

      expect(document.documentElement.getAttribute('data-glass')).toBeNull()
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('')
    })

    it('re-mounts cleanly without stale attribute or variable leakage', () => {
      const { unmount } = render(<GlassSynchronizer />)

      act(() => {
        useKoharuStore.getState().setGlassSettings({
          enabled: true,
          blur: 30,
          opacity: 0.92,
        })
      })
      unmount()

      // After unmount, attributes are removed
      expect(document.documentElement.getAttribute('data-glass')).toBeNull()

      // Second mount
      render(<GlassSynchronizer />)
      expect(document.documentElement.getAttribute('data-glass')).toBe('true')
      expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('30px')
      expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.92')
    })

    it('ensures data-glass="false" is explicitly set when disabled (allowing opaque fallback)', () => {
      render(<GlassSynchronizer />)

      act(() => {
        useKoharuStore.getState().setGlassSettings({ enabled: true })
      })
      expect(document.documentElement.getAttribute('data-glass')).toBe('true')

      act(() => {
        useKoharuStore.getState().setGlassSettings({ enabled: false })
      })
      // Must be explicitly "false", not missing or "true", so [data-glass='true'] selectors deactivate
      expect(document.documentElement.getAttribute('data-glass')).toBe('false')
    })
  })

  describe('4. setGlassSettings with Out-of-Range or Malformed Inputs', () => {
    it('saves extreme values to localStorage and loads clamped on next loadGlassSettings', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      // Extreme blur (>100) and extreme opacity (>1)
      setGlassSettings({ blur: 500, opacity: 5.0 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 32,
        opacity: 0.95,
      })

      // Negative blur and negative opacity
      setGlassSettings({ blur: -99, opacity: -2.5 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 8,
        opacity: 0.4,
      })

      // Blur 0 and opacity 0
      setGlassSettings({ blur: 0, opacity: 0 })
      expect(loadGlassSettings()).toEqual({
        enabled: DEFAULT_GLASS_SETTINGS.enabled,
        blur: 8,
        opacity: 0.4,
      })
    })

    it('handles NaN and undefined inputs in setGlassSettings safely', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({ blur: NaN, opacity: NaN })
      // JSON.stringify converts NaN to null in localStorage
      const loaded = loadGlassSettings()
      expect(loaded.blur).toBe(DEFAULT_GLASS_SETTINGS.blur)
      expect(loaded.opacity).toBe(DEFAULT_GLASS_SETTINGS.opacity)
    })

    it('handles string values coerced or injected into setGlassSettings gracefully on reload', () => {
      const { setGlassSettings } = useKoharuStore.getState()

      setGlassSettings({ blur: 'huge' as unknown as number, opacity: 'very-opaque' as unknown as number })
      const loaded = loadGlassSettings()
      expect(loaded.blur).toBe(DEFAULT_GLASS_SETTINGS.blur)
      expect(loaded.opacity).toBe(DEFAULT_GLASS_SETTINGS.opacity)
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

        act(() => {
          useKoharuStore.getState().setGlassSettings({ enabled, blur, opacity })
        })

        // Verify synchronous DOM sync
        expect(document.documentElement.getAttribute('data-glass')).toBe(enabled ? 'true' : 'false')
        expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe(`${blur}px`)
        expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe(String(opacity))

        // Verify storage
        const stored = JSON.parse(localStorage.getItem(GLASS_SETTINGS_STORAGE_KEY)!)
        expect(stored.enabled).toBe(enabled)
        expect(stored.blur).toBe(blur)
        expect(stored.opacity).toBe(opacity)
      }
    })
  })
})

