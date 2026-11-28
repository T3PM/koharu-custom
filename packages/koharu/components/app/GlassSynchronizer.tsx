'use client'

import { useEffect } from 'react'

import { DEFAULT_GLASS_SETTINGS, type GlassPasteboardTone, useKoharuStore } from '@/lib/store'

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

export function resolveGlassWorkspaceRgb(
  isDark: boolean,
  tone: GlassPasteboardTone = 'aurora-slate',
): string {
  if (!isDark) {
    return '236 232 246'
  }
  switch (tone) {
    case 'midnight-indigo':
      return '20 17 36'
    case 'neutral-graphite':
      return '32 32 38'
    case 'aurora-slate':
    default:
      return '28 24 46'
  }
}

function syncWorkspaceBackground(
  root: HTMLElement,
  enabled: boolean,
  tone?: GlassPasteboardTone,
): void {
  if (enabled) {
    const isDark =
      root.classList.contains('dark') || (document.body?.classList.contains('dark') ?? false)
    root.style.setProperty('--workspace-background-rgb', resolveGlassWorkspaceRgb(isDark, tone))
  } else {
    root.style.removeProperty('--workspace-background-rgb')
  }
}

export function GlassSynchronizer() {
  const glassSettings = useKoharuStore((state) => state.glassSettings)

  useEffect(() => {
    if (typeof document === 'undefined') return

    const root = document.documentElement
    const raw = glassSettings ?? DEFAULT_GLASS_SETTINGS
    const enabled = Boolean(raw.enabled ?? DEFAULT_GLASS_SETTINGS.enabled)
    const blur = clampFinite(raw.blur ?? DEFAULT_GLASS_SETTINGS.blur, 8, 32, DEFAULT_GLASS_SETTINGS.blur)
    const opacity = clampFinite(
      raw.opacity ?? DEFAULT_GLASS_SETTINGS.opacity,
      0.4,
      0.95,
      DEFAULT_GLASS_SETTINGS.opacity,
    )
    const animatedAurora = Boolean(raw.animatedAurora ?? DEFAULT_GLASS_SETTINGS.animatedAurora)
    const auroraSpeed = clampFinite(
      raw.auroraSpeed ?? DEFAULT_GLASS_SETTINGS.auroraSpeed,
      0.5,
      2,
      DEFAULT_GLASS_SETTINGS.auroraSpeed,
    )
    const auroraIntensity = clampFinite(
      raw.auroraIntensity ?? DEFAULT_GLASS_SETTINGS.auroraIntensity,
      0.3,
      1,
      DEFAULT_GLASS_SETTINGS.auroraIntensity,
    )
    const pasteboardTone = raw.pasteboardTone

    syncWorkspaceBackground(root, enabled, pasteboardTone)
    root.setAttribute('data-glass', enabled ? 'true' : 'false')
    root.setAttribute('data-aurora', enabled && animatedAurora ? 'true' : 'false')
    root.style.setProperty('--glass-blur', `${blur}px`)
    root.style.setProperty('--glass-opacity', String(opacity))
    root.style.setProperty('--aurora-speed', String(auroraSpeed))
    root.style.setProperty('--aurora-intensity', String(auroraIntensity))

    if (!enabled) return

    const themeObserver = new MutationObserver(() => {
      syncWorkspaceBackground(root, true, pasteboardTone)
    })
    themeObserver.observe(root, { attributes: true, attributeFilter: ['class'] })
    if (document.body) {
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    }
    return () => themeObserver.disconnect()
  }, [glassSettings])

  useEffect(() => {
    return () => {
      if (typeof document === 'undefined') return
      const root = document.documentElement
      root.removeAttribute('data-glass')
      root.removeAttribute('data-aurora')
      root.style.removeProperty('--glass-blur')
      root.style.removeProperty('--glass-opacity')
      root.style.removeProperty('--aurora-speed')
      root.style.removeProperty('--aurora-intensity')
      root.style.removeProperty('--workspace-background-rgb')
    }
  }, [])

  return null
}

export default GlassSynchronizer
