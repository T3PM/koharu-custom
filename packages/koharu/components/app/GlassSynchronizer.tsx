'use client'

import { useEffect } from 'react'

import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'

export function GlassSynchronizer() {
  const glassSettings = useKoharuStore((state) => state.glassSettings)

  useEffect(() => {
    if (typeof document === 'undefined') return

    const root = document.documentElement
    const {
      enabled = DEFAULT_GLASS_SETTINGS.enabled,
      blur = DEFAULT_GLASS_SETTINGS.blur,
      opacity = DEFAULT_GLASS_SETTINGS.opacity,
      animatedAurora = DEFAULT_GLASS_SETTINGS.animatedAurora,
      auroraSpeed = DEFAULT_GLASS_SETTINGS.auroraSpeed,
      auroraIntensity = DEFAULT_GLASS_SETTINGS.auroraIntensity,
    } = glassSettings ?? DEFAULT_GLASS_SETTINGS

    root.setAttribute('data-glass', enabled ? 'true' : 'false')
    root.setAttribute('data-aurora', enabled && animatedAurora ? 'true' : 'false')
    root.style.setProperty('--glass-blur', `${blur}px`)
    root.style.setProperty('--glass-opacity', String(opacity))
    root.style.setProperty('--aurora-speed', String(auroraSpeed))
    root.style.setProperty('--aurora-intensity', String(auroraIntensity))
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
    }
  }, [])

  return null
}

export default GlassSynchronizer
