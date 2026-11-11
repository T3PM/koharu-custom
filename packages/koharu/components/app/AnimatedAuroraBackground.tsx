'use client'

import { useEffect, useState } from 'react'

import { DEFAULT_GLASS_SETTINGS, useKoharuStore } from '@/lib/store'

const NOISE_OVERLAY_URI =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")"

export function AnimatedAuroraBackground() {
  const glassSettings = useKoharuStore((state) => state.glassSettings)
  const enabled = glassSettings?.enabled ?? DEFAULT_GLASS_SETTINGS.enabled
  const animatedAurora = glassSettings?.animatedAurora ?? DEFAULT_GLASS_SETTINGS.animatedAurora
  const auroraSpeed = glassSettings?.auroraSpeed ?? DEFAULT_GLASS_SETTINGS.auroraSpeed
  const auroraIntensity = glassSettings?.auroraIntensity ?? DEFAULT_GLASS_SETTINGS.auroraIntensity

  const [isHidden, setIsHidden] = useState(false)
  const [isBlurred, setIsBlurred] = useState(false)

  useEffect(() => {
    if (!enabled || !animatedAurora) {
      setIsHidden(false)
      setIsBlurred(false)
      return
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') return

    const handleVisibilityChange = () => {
      setIsHidden(document.hidden)
    }
    const handleBlur = () => {
      setIsBlurred(true)
    }
    const handleFocus = () => {
      setIsBlurred(false)
      setIsHidden(document.hidden)
    }

    setIsHidden(document.hidden)
    setIsBlurred(false)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('blur', handleBlur)
    window.addEventListener('focus', handleFocus)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('blur', handleBlur)
      window.removeEventListener('focus', handleFocus)
    }
  }, [enabled, animatedAurora])

  if (!enabled) return null

  const speed = Math.max(0.25, auroraSpeed)
  const intensity = Math.min(1, Math.max(0, auroraIntensity))
  const paused = isHidden || isBlurred
  const playState = paused ? 'paused' : 'running'

  return (
    <div
      data-testid='animated-aurora-background'
      aria-hidden='true'
      className='pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#f4f1f8] select-none dark:bg-[#07050f]'
    >
      {/* Coherent ambient base wash so frosted surfaces never bleed OS transparency */}
      <div className='absolute inset-0 bg-[radial-gradient(circle_at_15%_15%,rgba(168,85,247,0.12),transparent_50%),radial-gradient(circle_at_85%_85%,rgba(56,189,248,0.1),transparent_50%)] dark:bg-[radial-gradient(circle_at_15%_15%,rgba(147,51,234,0.18),transparent_50%),radial-gradient(circle_at_85%_85%,rgba(34,211,238,0.14),transparent_50%)]' />

      {animatedAurora && (
        <div
          data-testid='animated-aurora-orbs'
          className='absolute inset-0'
          style={{ opacity: intensity }}
        >
          {/* Violet / Magenta orb */}
          <div
            className='koharu-aurora-orb-1 absolute -top-[24%] -left-[14%] h-[68vmax] w-[68vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(168,85,247,0.36)_0%,rgba(217,70,239,0.2)_42%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(147,51,234,0.52)_0%,rgba(219,39,119,0.28)_42%,transparent_70%)]'
            style={{
              animationDuration: `${(22 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Electric Cyan / Indigo orb */}
          <div
            className='koharu-aurora-orb-2 absolute -right-[16%] -bottom-[24%] h-[66vmax] w-[66vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(56,189,248,0.32)_0%,rgba(99,102,241,0.2)_42%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(34,211,238,0.38)_0%,rgba(79,70,229,0.3)_42%,transparent_70%)]'
            style={{
              animationDuration: `${(28 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Rose / Amber highlight orb */}
          <div
            className='koharu-aurora-orb-3 absolute top-[18%] left-[26%] h-[54vmax] w-[54vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(244,63,94,0.28)_0%,rgba(251,146,60,0.18)_42%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(244,63,94,0.4)_0%,rgba(245,158,11,0.22)_42%,transparent_70%)]'
            style={{
              animationDuration: `${(34 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Subtle anti-banding SVG turbulence noise overlay */}
          <div
            className='absolute inset-0 opacity-[0.03]'
            style={{ backgroundImage: NOISE_OVERLAY_URI }}
          />
        </div>
      )}
    </div>
  )
}
