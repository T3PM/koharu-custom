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
    document.documentElement.style.removeProperty('--glass-blur')
    document.documentElement.style.removeProperty('--glass-opacity')
  })

  it('renders null without mounting DOM elements', () => {
    const { container } = render(<GlassSynchronizer />)
    expect(container.firstChild).toBeNull()
  })

  it('synchronizes store state to document.documentElement attributes and CSS variables', () => {
    render(<GlassSynchronizer />)

    expect(document.documentElement.getAttribute('data-glass')).toBe('false')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('16px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.8')

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        enabled: true,
        blur: 28,
        opacity: 0.9,
      })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('28px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.9')

    act(() => {
      useKoharuStore.getState().setGlassSettings({ enabled: false })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('false')
  })

  it('cleans up root attributes and style properties when unmounted', () => {
    const { unmount } = render(<GlassSynchronizer />)

    act(() => {
      useKoharuStore.getState().setGlassSettings({ enabled: true, blur: 20, opacity: 0.75 })
    })

    expect(document.documentElement.getAttribute('data-glass')).toBe('true')
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('20px')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('0.75')

    unmount()

    expect(document.documentElement.getAttribute('data-glass')).toBeNull()
    expect(document.documentElement.style.getPropertyValue('--glass-blur')).toBe('')
    expect(document.documentElement.style.getPropertyValue('--glass-opacity')).toBe('')
  })
})
