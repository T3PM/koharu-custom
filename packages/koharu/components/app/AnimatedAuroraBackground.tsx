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
      className='pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#f3effa] select-none dark:bg-[#0c0918]'
    >
      {/* Coherent multi-point ambient wash so Static Glass and edges glow seamlessly */}
      <div
        className='absolute inset-0 bg-[radial-gradient(62%_56%_at_12%_16%,rgba(192,132,252,0.34),transparent_72%),radial-gradient(54%_50%_at_52%_14%,rgba(99,102,241,0.24),transparent_70%),radial-gradient(58%_54%_at_88%_78%,rgba(251,146,60,0.24),transparent_72%),radial-gradient(52%_48%_at_16%_86%,rgba(56,189,248,0.24),transparent_70%)] dark:bg-[radial-gradient(64%_58%_at_12%_16%,rgba(168,85,247,0.42),transparent_72%),radial-gradient(56%_52%_at_52%_12%,rgba(79,70,229,0.36),transparent_70%),radial-gradient(60%_56%_at_88%_80%,rgba(244,63,94,0.32),transparent_72%),radial-gradient(54%_50%_at_16%_86%,rgba(20,184,166,0.28),transparent_70%)]'
      />

      {animatedAurora && (
        <div
          data-testid='animated-aurora-orbs'
          className='absolute inset-0'
          style={{ opacity: intensity }}
        >
          {/* Top-left Magenta / Violet orb */}
          <div
            className='koharu-aurora-orb-1 absolute -top-[22%] -left-[16%] h-[78vmax] w-[78vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(192,38,211,0.34)_0%,rgba(147,51,234,0.22)_38%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(192,38,211,0.62)_0%,rgba(147,51,234,0.38)_38%,transparent_72%)]'
            style={{
              animationDuration: `${(22 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Upper-center / right Electric Indigo & Sapphire orb */}
          <div
            className='koharu-aurora-orb-2 absolute -top-[18%] right-[4%] h-[74vmax] w-[74vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(99,102,241,0.3)_0%,rgba(59,130,246,0.2)_40%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(79,70,229,0.54)_0%,rgba(37,99,235,0.32)_40%,transparent_72%)]'
            style={{
              animationDuration: `${(28 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Lower-right Rose-Gold / Amber highlight orb */}
          <div
            className='koharu-aurora-orb-3 absolute -right-[14%] -bottom-[20%] h-[72vmax] w-[72vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(244,63,94,0.28)_0%,rgba(251,146,60,0.2)_42%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(236,72,153,0.48)_0%,rgba(245,158,11,0.28)_42%,transparent_72%)]'
            style={{
              animationDuration: `${(34 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Lower-left Cyan / Teal counterbalance orb */}
          <div
            className='koharu-aurora-orb-4 absolute -bottom-[22%] -left-[12%] h-[68vmax] w-[68vmax] rounded-full bg-[radial-gradient(circle_at_center,rgba(56,189,248,0.28)_0%,rgba(20,184,166,0.18)_42%,transparent_70%)] dark:bg-[radial-gradient(circle_at_center,rgba(34,211,238,0.38)_0%,rgba(16,185,129,0.22)_42%,transparent_72%)]'
            style={{
              animationDuration: `${(30 / speed).toFixed(2)}s`,
              animationPlayState: playState,
            }}
          />

          {/* Subtle anti-banding SVG turbulence noise overlay */}
          <div
            className='absolute inset-0 opacity-[0.035]'
            style={{ backgroundImage: NOISE_OVERLAY_URI }}
          />
        </div>
      )}
    </div>
  )
}
