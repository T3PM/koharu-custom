import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { GlassSynchronizer } from '@/components/app/GlassSynchronizer'
import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'

describe('GlassSynchronizer', () => {
  beforeEach(() => {
    localStorage.clear()
    useKoharuStore.setState({ glassSettings: { ...DEFAULT_GLASS_SETTINGS } })
  })

  afterEach(() => {
    document.documentElement.removeAttribute('data-glass')
    document.documentElement.removeAttribute('data-aurora')
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
    document.documentElement.style.removeProperty('--aurora-speed')
    document.documentElement.style.removeProperty('--aurora-intensity')
  })

  it('renders null without mounting DOM elements', () => {
    const { container } = render(<GlassSynchronizer />)
    expect(container.firstChild).toBeNull()
  })

  it('synchronizes store state to document.documentElement attributes and CSS variables', () => {
    render(<GlassSynchronizer />)

    expect(document.documentElement.getAttribute('data-glass')).toBe('true')
    expect(document.documentElement.getAttribute('data-aurora')).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('20px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.78')
    expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1')
    expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.85')

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        enabled: true,
        blur: 28,
        opacity: 0.9,
        animatedAurora: false,
        auroraSpeed: 1.8,
        auroraIntensity: 0.5,
      })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('true')
    expect(document.documentElement.getAttribute('data-aurora')).toBe('false')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('28px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.9')
    expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1.8')
    expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.5')

    act(() => {
      useKoharuStore.getState().setGlassSettings({ enabled: false, animatedAurora: true })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('false')
    expect(document.documentElement.getAttribute('data-aurora')).toBe('false')
  })

  it('cleans up root attributes and style properties when unmounted', () => {
    const { unmount } = render(<GlassSynchronizer />)

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        enabled: true,
        blur: 20,
        opacity: 0.75,
        animatedAurora: true,
        auroraSpeed: 1.4,
        auroraIntensity: 0.7,
      })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('true')
    expect(document.documentElement.getAttribute('data-aurora')).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('20px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.75')
    expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('1.4')
    expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('0.7')

    unmount()

    expect(document.documentElement.getAttribute('data-glass')).toBeNull()
    expect(document.documentElement.getAttribute('data-aurora')).toBeNull()
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--aurora-speed')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--aurora-intensity')).toBe('')
  })
})
