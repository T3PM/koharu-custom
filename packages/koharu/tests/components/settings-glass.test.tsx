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
    useKoharuStore.setState({ settingsOpen: false })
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

    // Apple HIG Glass Capsule preview card container with dual-edge specular rim
    const previewCard = previewRoot!.querySelector<HTMLElement>('.rounded-2xl.border')
    expect(previewCard).not.toBeNull()
    expect(previewCard!.style.boxShadow).toContain('--glass-rim')

    // Mini TitleBar uses scaled frosted panel with high vibrancy saturate(200%) contrast(102%)
    const miniTitleBar = previewRoot!.querySelector<HTMLElement>('.h-6.border-b')
    expect(miniTitleBar).not.toBeNull()
    expect(miniTitleBar!.style.backdropFilter).toBe('blur(20px) saturate(200%) contrast(102%)')

    // Mini Canvas uses 0.7x blur with high vibrancy saturate(200%) contrast(102%)
    const miniCanvas = previewRoot!.querySelector<HTMLElement>('[style*="blur(14px)"]')
    expect(miniCanvas).not.toBeNull()
    expect(miniCanvas!.style.backdropFilter).toBe('blur(14px) saturate(200%) contrast(102%)')

    // Mini ToolBar capsule styling
    const miniToolBar = previewRoot!.querySelector<HTMLElement>('.rounded-xl.border-white\\/20')
    expect(miniToolBar).not.toBeNull()
    expect(miniToolBar!.style.boxShadow).toContain('--glass-rim')
    expect(miniToolBar!.style.backdropFilter).toBe('blur(20px) saturate(200%) contrast(102%)')

    // Toggling animatedAurora off stops orb drift while preserving frosted panels
    fireEvent.click(screen.getByRole('switch', { name: 'Animated Aurora Background' }))
    for (const orb of animatedOrbs) {
      expect(orb.style.animation).toBe('none')
    }
    expect(miniTitleBar!.style.backdropFilter).toBe('blur(20px) saturate(200%) contrast(102%)')
    expect(miniCanvas!.style.backdropFilter).toBe('blur(14px) saturate(200%) contrast(102%)')

    // Toggling Acrylic Glass off switches shell back to opaque surface-sidebar and clears frost
    fireEvent.click(screen.getByRole('switch', { name: 'Acrylic Glass Theme' }))
    expect(section).toHaveClass('bg-[var(--surface-sidebar)]')
    expect(miniTitleBar!.style.backdropFilter).toBe('none')
    expect(previewRoot!.querySelector('[style*="saturate(200%)"]')).toBeNull()
  })

  it('renders GlassPreviewCard with Apple iOS Control Center capsule styling, dual-edge specular highlights, and mini-switches', () => {
    const { container } = render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const previewRoot = container.querySelector<HTMLElement>('.bg-\\[\\#f3effa\\]')
    expect(previewRoot).not.toBeNull()

    // Apple iOS HIG Glass Capsule Preview
    const capsuleCard = previewRoot!.querySelector<HTMLElement>('.rounded-2xl.border')
    expect(capsuleCard).not.toBeNull()
    expect(capsuleCard!.style.boxShadow).toContain('0 16px 36px -6px rgba(0, 0, 0, 0.28)')
    expect(capsuleCard!.style.boxShadow).toContain('--glass-rim')

    // Floating Mini ToolBar Capsule
    const miniToolBar = previewRoot!.querySelector<HTMLElement>('.rounded-xl.border-white\\/20')
    expect(miniToolBar).not.toBeNull()
    expect(miniToolBar!.style.boxShadow).toContain('0 8px 20px -4px rgba(0, 0, 0, 0.25)')
    expect(miniToolBar!.style.boxShadow).toContain('--glass-rim')

    // Control Center mini switches in Right Mini Inspector
    const miniSwitches = previewRoot!.querySelectorAll('.rounded-full.bg-primary')
    expect(miniSwitches.length).toBeGreaterThan(0)
  })
})
