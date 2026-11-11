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

  it('renders the Acrylic Glass section with switch, sliders, and value indicators', () => {
    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    expect(screen.getByText('Acrylic Glass')).toBeInTheDocument()

    const toggle = screen.getByRole('switch', { name: 'Acrylic Glass Theme' })
    expect(toggle).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    const blurGroup = screen.getByRole('group', { name: 'Blur Radius' })
    expect(blurGroup).toBeInTheDocument()
    const blurInput = blurGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(blurInput).toBeInTheDocument()
    expect(blurInput.min).toBe('8')
    expect(blurInput.max).toBe('32')
    expect(blurInput.value).toBe('16')
    expect(blurInput.disabled).toBe(true)
    expect(screen.getByText('16px')).toBeInTheDocument()

    const opacityGroup = screen.getByRole('group', { name: 'Surface Opacity' })
    expect(opacityGroup).toBeInTheDocument()
    const opacityInput = opacityGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(opacityInput).toBeInTheDocument()
    expect(opacityInput.min).toBe('40')
    expect(opacityInput.max).toBe('95')
    expect(opacityInput.value).toBe('80')
    expect(opacityInput.disabled).toBe(true)
    expect(screen.getByText('80%')).toBeInTheDocument()
  })

  it('toggles acrylic glass theme on and off reactively', () => {
    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const toggle = screen.getByRole('switch', { name: 'Acrylic Glass Theme' })
    const blurGroup = screen.getByRole('group', { name: 'Blur Radius' })
    const blurInput = blurGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    expect(blurInput.disabled).toBe(true)

    fireEvent.click(toggle)

    expect(useKoharuStore.getState().glassSettings.enabled).toBe(true)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(blurInput.disabled).toBe(false)

    fireEvent.click(toggle)
    expect(useKoharuStore.getState().glassSettings.enabled).toBe(false)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(blurInput.disabled).toBe(true)
  })

  it('updates blur and opacity settings reactively when sliders change', () => {
    useKoharuStore.setState({
      glassSettings: { enabled: true, blur: 16, opacity: 0.8 },
    })

    render(
      <ThemeProvider attribute='class'>
        <SettingsPage />
      </ThemeProvider>,
    )

    const blurGroup = screen.getByRole('group', { name: 'Blur Radius' })
    const blurInput = blurGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(blurInput, { target: { value: '24' } })

    expect(useKoharuStore.getState().glassSettings.blur).toBe(24)
    expect(screen.getByText('24px')).toBeInTheDocument()

    const opacityGroup = screen.getByRole('group', { name: 'Surface Opacity' })
    const opacityInput = opacityGroup.querySelector<HTMLInputElement>('input[type="range"]')!
    fireEvent.change(opacityInput, { target: { value: '65' } })

    expect(useKoharuStore.getState().glassSettings.opacity).toBe(0.65)
    expect(screen.getByText('65%')).toBeInTheDocument()
  })
})
