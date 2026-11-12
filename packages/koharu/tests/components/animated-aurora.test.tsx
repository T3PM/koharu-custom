import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AnimatedAuroraBackground } from '@/components/app/AnimatedAuroraBackground'
import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'

describe('AnimatedAuroraBackground', () => {
  const originalHiddenDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
  let mockHidden = false

  function setDocumentHidden(value: boolean) {
    mockHidden = value
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => mockHidden,
    })
  }

  beforeEach(() => {
    localStorage.clear()
    setDocumentHidden(false)
    useKoharuStore.setState({ glassSettings: { ...DEFAULT_GLASS_SETTINGS } })
  })

  afterEach(() => {
    if (originalHiddenDescriptor) {
      Object.defineProperty(document, 'hidden', originalHiddenDescriptor)
    } else {
      delete (document as unknown as { hidden?: boolean }).hidden
    }
    vi.restoreAllMocks()
  })

  it('renders ambient base layer and 4 GPU-composited aurora orbs when enabled and animatedAurora are true', () => {
    render(<AnimatedAuroraBackground />)

    const bg = screen.getByTestId('animated-aurora-background')
    expect(bg).toBeInTheDocument()
    expect(bg).toHaveAttribute('aria-hidden', 'true')
    expect(bg).toHaveClass(
      'fixed',
      'inset-0',
      'pointer-events-none',
      'z-0',
      'overflow-hidden',
      'bg-[#f3effa]',
      'dark:bg-[#0c0918]',
    )
    expect(bg.firstElementChild).toBeInTheDocument()

    const orbsContainer = screen.getByTestId('animated-aurora-orbs')
    expect(orbsContainer).toBeInTheDocument()
    expect(orbsContainer.style.opacity).toBe('0.85')

    const orb1 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-1')!
    const orb2 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-2')!
    const orb3 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-3')!
    const orb4 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-4')!
    expect(orb1).toBeInTheDocument()
    expect(orb2).toBeInTheDocument()
    expect(orb3).toBeInTheDocument()
    expect(orb4).toBeInTheDocument()

    expect(orb1.style.animationDuration).toBe('22s')
    expect(orb2.style.animationDuration).toBe('28s')
    expect(orb3.style.animationDuration).toBe('34s')
    expect(orb4.style.animationDuration).toBe('30s')
    expect(orb1.style.animationPlayState).toBe('running')
    expect(orb2.style.animationPlayState).toBe('running')
    expect(orb3.style.animationPlayState).toBe('running')
    expect(orb4.style.animationPlayState).toBe('running')

    const noiseOverlay = orbsContainer.lastElementChild as HTMLElement | null
    expect(noiseOverlay).not.toBeNull()
    expect(noiseOverlay?.style.backgroundImage).toContain('data:image/svg+xml')
  })

  it('scales orb animation speed and intensity reactively from store settings', () => {
    render(<AnimatedAuroraBackground />)

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        auroraSpeed: 2.0,
        auroraIntensity: 0.45,
      })
    })

    const bg = screen.getByTestId('animated-aurora-background')
    const orbsContainer = screen.getByTestId('animated-aurora-orbs')
    expect(orbsContainer.style.opacity).toBe('0.45')

    const orb1 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-1')!
    const orb2 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-2')!
    const orb3 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-3')!
    const orb4 = bg.querySelector<HTMLElement>('.koharu-aurora-orb-4')!
    expect(orb1.style.animationDuration).toBe('11s')
    expect(orb2.style.animationDuration).toBe('14s')
    expect(orb3.style.animationDuration).toBe('17s')
    expect(orb4.style.animationDuration).toBe('15s')

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        auroraSpeed: 1.5,
        auroraIntensity: 0.3,
      })
    })

    expect(orbsContainer.style.opacity).toBe('0.3')
    expect(orb1.style.animationDuration).toBe('14.67s')
    expect(orb2.style.animationDuration).toBe('18.67s')
    expect(orb3.style.animationDuration).toBe('22.67s')
    expect(orb4.style.animationDuration).toBe('20s')

    act(() => {
      useKoharuStore.getState().setGlassSettings({
        auroraSpeed: 0.1,
        auroraIntensity: 1.5,
      })
    })

    expect(orbsContainer.style.opacity).toBe('1')
    expect(orb1.style.animationDuration).toBe('88s')
    expect(orb2.style.animationDuration).toBe('112s')
    expect(orb3.style.animationDuration).toBe('136s')
    expect(orb4.style.animationDuration).toBe('120s')
  })

  it('returns null when glassSettings.enabled is false', () => {
    useKoharuStore.setState({
      glassSettings: { ...DEFAULT_GLASS_SETTINGS, enabled: false },
    })

    const { container } = render(<AnimatedAuroraBackground />)
    expect(container.firstChild).toBeNull()
    expect(screen.queryByTestId('animated-aurora-background')).not.toBeInTheDocument()
  })

  it('renders only the static ambient base layer without drifting orbs when animatedAurora is false', () => {
    useKoharuStore.setState({
      glassSettings: { ...DEFAULT_GLASS_SETTINGS, enabled: true, animatedAurora: false },
    })

    render(<AnimatedAuroraBackground />)

    const bg = screen.getByTestId('animated-aurora-background')
    expect(bg).toBeInTheDocument()
    expect(bg.children).toHaveLength(1)
    expect(screen.queryByTestId('animated-aurora-orbs')).not.toBeInTheDocument()

    act(() => {
      useKoharuStore.getState().setGlassSettings({ animatedAurora: true })
    })
    expect(screen.getByTestId('animated-aurora-orbs')).toBeInTheDocument()
    expect(bg.querySelector('.koharu-aurora-orb-4')).toBeInTheDocument()

    act(() => {
      useKoharuStore.getState().setGlassSettings({ enabled: false })
    })
    expect(screen.queryByTestId('animated-aurora-background')).not.toBeInTheDocument()
  })

  it('pauses animations on document visibilitychange and resumes when visible again', () => {
    render(<AnimatedAuroraBackground />)

    const bg = screen.getByTestId('animated-aurora-background')
    const orbs = [
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-1')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-2')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-3')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-4')!,
    ]

    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('running')
    }

    act(() => {
      setDocumentHidden(true)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('paused')
    }

    act(() => {
      setDocumentHidden(false)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('running')
    }
  })

  it('pauses animations on window blur and resumes on window focus when visible', () => {
    render(<AnimatedAuroraBackground />)

    const bg = screen.getByTestId('animated-aurora-background')
    const orbs = [
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-1')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-2')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-3')!,
      bg.querySelector<HTMLElement>('.koharu-aurora-orb-4')!,
    ]

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('paused')
    }

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('running')
    }

    // Remains paused on focus if document is still hidden
    act(() => {
      setDocumentHidden(true)
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })
    for (const orb of orbs) {
      expect(orb.style.animationPlayState).toBe('paused')
    }
  })

  it('starts paused if document is already hidden on mount and cleans up event listeners on unmount', () => {
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')

    setDocumentHidden(true)
    const { unmount } = render(<AnimatedAuroraBackground />)

    const bg = screen.getByTestId('animated-aurora-background')
    for (const selector of [
      '.koharu-aurora-orb-1',
      '.koharu-aurora-orb-2',
      '.koharu-aurora-orb-3',
      '.koharu-aurora-orb-4',
    ]) {
      expect(bg.querySelector<HTMLElement>(selector)!.style.animationPlayState).toBe('paused')
    }

    unmount()
    expect(docRemoveSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(winRemoveSpy).toHaveBeenCalledWith('blur', expect.any(Function))
    expect(winRemoveSpy).toHaveBeenCalledWith('focus', expect.any(Function))
  })
})
