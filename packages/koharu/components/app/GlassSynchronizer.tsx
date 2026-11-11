'use client'

import { useEffect } from 'react'

import { useKoharuStore } from '@/lib/store'

export function GlassSynchronizer() {
  const glassSettings = useKoharuStore((state) => state.glassSettings)

  useEffect(() => {
    if (typeof document === 'undefined') return

    const root = document.documentElement
    const { enabled, blur, opacity } = glassSettings

    root.setAttribute('data-glass', enabled ? 'true' : 'false')
    root.style.setProperty('--glass-blur', `${blur}px`)
    root.style.setProperty('--glass-opacity', String(opacity))
  }, [glassSettings])

  useEffect(() => {
    return () => {
      if (typeof document === 'undefined') return
      const root = document.documentElement
      root.removeAttribute('data-glass')
      root.style.removeProperty('--glass-blur')
      root.style.removeProperty('--glass-opacity')
    }
  }, [])

  return null
}

export default GlassSynchronizer
