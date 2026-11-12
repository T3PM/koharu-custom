import { fireEvent, render, screen } from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { SettingsPage } from '@/components/preferences/SettingsPage'
import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'

describe('SettingsPage - Appearance Glass Controls', () => {
  beforeEach(() => {
    localStorage.clear()
    useKoharuStore.setState({
      settingsOpen: true,
      glassSettings: { ...DEFAULT_GLASS_SETTINGS },
    })
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('renders the Acrylic Glass and Aurora controls with default values and active indicators', () => {
    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    expect(screen.getByText('Acrylic Glass')).toBeInTheDocument()

    const toggle = screen.getByRole('switch', { name: 'Acrylic Glass Theme' })
    expect(toggle).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    const blurGroup = screen.getByRole('group', { name: 'Blur Radius' })
    expect(blurGroup).toBeInTheDocument()
    const blurInput = blurGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(blurInput).toBeInTheDocument()
    expect(blurInput.min).toBe('8')
    expect(blurInput.max).toBe('32')
    expect(blurInput.value).toBe('20')
    expect(blurInput.disabled).toBe(false)
    expect(screen.getByText('20px')).toBeInTheDocument()

    const opacityGroup = screen.getByRole('group', { name: 'Surface Opacity' })
    expect(opacityGroup).toBeInTheDocument()
    const opacityInput = opacityGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(opacityInput).toBeInTheDocument()
    expect(opacityInput.min).toBe('40')
    expect(opacityInput.max).toBe('95')
    expect(opacityInput.value).toBe('78')
    expect(opacityInput.disabled).toBe(false)
    expect(screen.getByText('78%')).toBeInTheDocument()

    const auroraToggle = screen.getByRole('switch', { name: 'Animated Aurora Background' })
    expect(auroraToggle).toBeInTheDocument()
    expect(auroraToggle).toHaveAttribute('aria-checked', 'true')
    expect(auroraToggle).not.toHaveAttribute('aria-disabled', 'true')

    const speedGroup = screen.getByRole('group', { name: 'Animation Speed' })
    expect(speedGroup).toBeInTheDocument()
    const speedInput = speedGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(speedInput).toBeInTheDocument()
    expect(speedInput.min).toBe('0.5')
    expect(speedInput.max).toBe('2')
    expect(speedInput.step).toBe('0.1')
    expect(speedInput.value).toBe('1')
    expect(speedInput.disabled).toBe(false)
    expect(screen.getByText('1.0x')).toBeInTheDocument()

    const intensityGroup = screen.getByRole('group', { name: 'Glow Intensity' })
    expect(intensityGroup).toBeInTheDocument()
    const intensityInput = intensityGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(intensityInput).toBeInTheDocument()
    expect(intensityInput.min).toBe('30')
    expect(intensityInput.max).toBe('100')
    expect(intensityInput.value).toBe('85')
    expect(intensityInput.disabled).toBe(false)
    expect(screen.getByText('85%')).toBeInTheDocument()

    expect(screen.getByText('Active Glass')).toBeInTheDocument()
    expect(screen.getByText('20px blur • 78% opacity • Aurora 1.0x (85%)')).toBeInTheDocument()
  })

  it('toggles acrylic glass theme on and off reactively and disables dependent controls', () => {
    useKoharuStore.setState({
      settingsOpen: true,
      glassSettings: { ...DEFAULT_GLASS_SETTINGS, enabled: false },
    })

    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const toggle = screen.getByRole('switch', { name: 'Acrylic Glass Theme' })
    const blurInput = screen
      .getByRole('group', { name: 'Blur Radius' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    const opacityInput = screen
      .getByRole('group', { name: 'Surface Opacity' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    const auroraToggle = screen.getByRole('switch', { name: 'Animated Aurora Background' })
    const speedInput = screen
      .getByRole('group', { name: 'Animation Speed' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    const intensityInput = screen
      .getByRole('group', { name: 'Glow Intensity' })
      .querySelector<HTMLInputElement>('input[type="range"]')!

    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(blurInput.disabled).toBe(true)
    expect(opacityInput.disabled).toBe(true)
    expect(auroraToggle).toHaveAttribute('aria-disabled', 'true')
    expect(speedInput.disabled).toBe(true)
    expect(intensityInput.disabled).toBe(true)
    expect(screen.getByText('Disabled')).toBeInTheDocument()

    fireEvent.click(toggle)

    expect(useKoharuStore.getState().glassSettings.enabled).toBe(true)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(blurInput.disabled).toBe(false)
    expect(opacityInput.disabled).toBe(false)
    expect(auroraToggle).not.toHaveAttribute('aria-disabled', 'true')
    expect(speedInput.disabled).toBe(false)
    expect(intensityInput.disabled).toBe(false)
    expect(screen.getByText('Active Glass')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(useKoharuStore.getState().glassSettings.enabled).toBe(false)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(blurInput.disabled).toBe(true)
    expect(opacityInput.disabled).toBe(true)
    expect(auroraToggle).toHaveAttribute('aria-disabled', 'true')
    expect(speedInput.disabled).toBe(true)
    expect(intensityInput.disabled).toBe(true)
  })

  it('toggles animated aurora independently while keeping glass blur/opacity enabled', () => {
    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const auroraToggle = screen.getByRole('switch', { name: 'Animated Aurora Background' })
    const blurInput = screen
      .getByRole('group', { name: 'Blur Radius' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    const speedInput = screen
      .getByRole('group', { name: 'Animation Speed' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    const intensityInput = screen
      .getByRole('group', { name: 'Glow Intensity' })
      .querySelector<HTMLInputElement>('input[type="range"]')!

    expect(auroraToggle).toHaveAttribute('aria-checked', 'true')
    expect(speedInput.disabled).toBe(false)
    expect(intensityInput.disabled).toBe(false)

    fireEvent.click(auroraToggle)

    expect(useKoharuStore.getState().glassSettings.animatedAurora).toBe(false)
    expect(auroraToggle).toHaveAttribute('aria-checked', 'false')
    expect(blurInput.disabled).toBe(false)
    expect(speedInput.disabled).toBe(true)
    expect(intensityInput.disabled).toBe(true)
    expect(screen.getByText('20px blur • 78% opacity • Static Glass')).toBeInTheDocument()

    fireEvent.click(auroraToggle)

    expect(useKoharuStore.getState().glassSettings.animatedAurora).toBe(true)
    expect(auroraToggle).toHaveAttribute('aria-checked', 'true')
    expect(speedInput.disabled).toBe(false)
    expect(intensityInput.disabled).toBe(false)
  })

  it('updates blur, opacity, auroraSpeed, and auroraIntensity settings reactively when sliders change', () => {
    useKoharuStore.setState({
      settingsOpen: true,
      glassSettings: {
        enabled: true,
        blur: 16,
        opacity: 0.8,
        animatedAurora: true,
        auroraSpeed: 1,
        auroraIntensity: 0.85,
      },
    })

    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const blurInput = screen
      .getByRole('group', { name: 'Blur Radius' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(blurInput, { target: { value: '24' } })

    expect(useKoharuStore.getState().glassSettings.blur).toBe(24)
    expect(screen.getByText('24px')).toBeInTheDocument()

    const opacityInput = screen
      .getByRole('group', { name: 'Surface Opacity' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(opacityInput, { target: { value: '65' } })

    expect(useKoharuStore.getState().glassSettings.opacity).toBe(0.65)
    expect(screen.getByText('65%')).toBeInTheDocument()

    const speedInput = screen
      .getByRole('group', { name: 'Animation Speed' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(speedInput, { target: { value: '1.6' } })

    expect(useKoharuStore.getState().glassSettings.auroraSpeed).toBe(1.6)
    expect(screen.getByText('1.6x')).toBeInTheDocument()

    const intensityInput = screen
      .getByRole('group', { name: 'Glow Intensity' })
      .querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(intensityInput, { target: { value: '45' } })

    expect(useKoharuStore.getState().glassSettings.auroraIntensity).toBe(0.45)
    expect(screen.getByText('45%')).toBeInTheDocument()

    expect(screen.getByText('24px blur • 65% opacity • Aurora 1.6x (45%)')).toBeInTheDocument()
  })

  it('renders SettingsPage aurora canvas shell and updates all 4 GlassPreviewCard aurora orbs & mini-canvas frost reactively', () => {
    const { container } = render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const section = container.querySelector<HTMLElement>('section.settings-page')
    const nav = container.querySelector<HTMLElement>('section.settings-page > nav')
    const main = container.querySelector<HTMLElement>('section.settings-page > main')
    expect(section).toHaveClass('bg-transparent')
    expect(nav).toHaveClass('glass-surface')
    expect(main).toHaveClass('koharu-aurora-canvas')

    // All 4 aurora drift animations run inside GlassPreviewCard at default 1.0x speed
    const previewRoot = container.querySelector<HTMLElement>('.bg-\\[\\#f3effa\\]')
    expect(previewRoot).not.toBeNull()
    const animatedOrbs = Array.from(previewRoot!.querySelectorAll<HTMLElement>('[style*="animation"]'))
    expect(animatedOrbs).toHaveLength(4)
    expect(animatedOrbs[0]!.style.animation).toContain('koharu-aurora-drift-1 18s')
    expect(animatedOrbs[1]!.style.animation).toContain('koharu-aurora-drift-2 22s')
    expect(animatedOrbs[2]!.style.animation).toContain('koharu-aurora-drift-3 26s')
    expect(animatedOrbs[3]!.style.animation).toContain('koharu-aurora-drift-4 24s')

    // Mini TitleBar uses scaled frosted panel blur & opacity; mini canvas stage uses 0.7x blur
    const miniTitleBar = previewRoot!.querySelector<HTMLElement>('[style*="saturate(170%)"]')
    expect(miniTitleBar).not.toBeNull()
    expect(miniTitleBar!.style.backdropFilter).toBe('blur(20px) saturate(170%)')
    const miniCanvas = previewRoot!.querySelector<HTMLElement>('[style*="saturate(165%)"]')
    expect(miniCanvas).not.toBeNull()
    expect(miniCanvas!.style.backdropFilter).toBe('blur(14px) saturate(165%)')

    // Toggling animatedAurora off stops orb drift while preserving frosted panels
    fireEvent.click(screen.getByRole('switch', { name: 'Animated Aurora Background' }))
    for (const orb of animatedOrbs) {
      expect(orb.style.animation).toBe('none')
    }
    expect(miniTitleBar!.style.backdropFilter).toBe('blur(20px) saturate(170%)')
    expect(miniCanvas!.style.backdropFilter).toBe('blur(14px) saturate(165%)')

    // Toggling Acrylic Glass off switches shell back to opaque surface-sidebar and clears frost
    fireEvent.click(screen.getByRole('switch', { name: 'Acrylic Glass Theme' }))
    expect(section).toHaveClass('bg-[var(--surface-sidebar)]')
    expect(miniTitleBar!.style.backdropFilter).toBe('none')
    expect(previewRoot!.querySelector('[style*="saturate(165%)"]')).toBeNull()
  })
})
