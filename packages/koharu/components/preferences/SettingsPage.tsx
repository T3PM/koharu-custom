'use client'

import {
  ArrowLeft,
  Cpu,
  KeyRound,
  Keyboard,
  Languages,
  Monitor,
  Moon,
  Palette,
  Sparkles,
  Sun,
  Type,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PipelinePreferences } from '@/components/preferences/PipelinePreferences'
import {
  PreferencePage,
  PreferenceRow,
  PreferenceSection,
} from '@/components/preferences/PreferenceFields'
import { ProviderPreferences } from '@/components/preferences/ProviderPreferences'
import { TranslationPreferences } from '@/components/preferences/TranslationPreferences'
import { TypesettingPreferences } from '@/components/preferences/TypesettingPreferences'
import { refreshPreferences, refreshTranslationModels, savePreferences } from '@/lib/backend'
import { supportedLanguages } from '@/lib/i18n'
import { pageKey, refresh } from '@/lib/queries'
import {
  DEFAULT_GLASS_SETTINGS,
  receivePreferences,
  useKoharuStore,
  type GlassSettings,
  type ShortcutAction,
} from '@/lib/store'
import {
  type PipelineConfig,
  type Preferences,
  type ProviderPreferences as ProviderSettings,
  type TypesettingConfig,
} from '@koharu/bridge/protocol'
import { Button } from '@koharu/ui/components/button'
import { Input } from '@koharu/ui/components/input'
import { ScrollArea } from '@koharu/ui/components/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@koharu/ui/components/select'
import { Slider } from '@koharu/ui/components/slider'
import { Switch } from '@koharu/ui/components/switch'
import { cn } from '@koharu/ui/lib/utils'

const tabs = [
  ['appearance', Palette],
  ['pipeline', Cpu],
  ['providers', KeyRound],
  ['translation', Languages],
  ['typesetting', Type],
  ['shortcuts', Keyboard],
] as const
type Tab = (typeof tabs)[number][0]

export function SettingsPage() {
  const { t } = useTranslation()
  const open = useKoharuStore((state) => state.settingsOpen)
  const setOpen = useKoharuStore((state) => state.setSettingsOpen)
  const preferences = useKoharuStore((state) => state.preferences)
  const translationModels = useKoharuStore((state) => state.translationModels)
  const glassEnabled = useKoharuStore((state) => state.glassSettings?.enabled ?? false)
  const [tab, setTab] = useState<Tab>('appearance')
  const [pipeline, setPipeline] = useState<PipelineConfig | null>(preferences?.pipeline ?? null)
  const [providers, setProviders] = useState<ProviderSettings | null>(
    preferences?.providers ?? null,
  )
  const [typesetting, setTypesetting] = useState<TypesettingConfig | null>(
    preferences?.typesetting ?? null,
  )
  const translation = pipeline?.translation ?? null
  const lastSaved = useRef<string | null>(null)
  const lastSavedProviders = useRef<string | null>(null)
  const lastSavedTypesetting = useRef<string | null>(null)
  const initializedForOpen = useRef(false)
  const saveGeneration = useRef(0)
  const saveQueue = useRef<Promise<void>>(Promise.resolve())
  const lastPending = useRef<{ serialized: string; promise: Promise<Preferences> } | null>(null)
  const currentDraft = useRef<string | null>(null)
  currentDraft.current =
    pipeline && providers && typesetting ? JSON.stringify([pipeline, providers, typesetting]) : null

  const saveDraft = useCallback(
    async (
      pipeline: PipelineConfig,
      providers: ProviderSettings,
      typesetting: TypesettingConfig,
    ) => {
      const serialized = JSON.stringify([pipeline, providers, typesetting])
      if (serialized === lastSaved.current) {
        const pending = lastPending.current
        if (pending?.serialized === serialized) await pending.promise
        return
      }
      lastSaved.current = serialized
      const serializedProviders = JSON.stringify(providers)
      const providersChanged = serializedProviders !== lastSavedProviders.current
      const generation = ++saveGeneration.current
      const pending = saveQueue.current
        .catch(() => undefined)
        .then(() => savePreferences(pipeline, providers, typesetting))
      lastPending.current = { serialized, promise: pending }
      saveQueue.current = pending.then(
        () => undefined,
        () => undefined,
      )
      let saved: Preferences
      try {
        saved = await pending
      } catch (error) {
        if (lastSaved.current === serialized) lastSaved.current = null
        throw error
      }
      if (generation !== saveGeneration.current || currentDraft.current !== serialized) return
      receivePreferences(saved)
      const serializedTypesetting = JSON.stringify(typesetting)
      if (serializedTypesetting !== lastSavedTypesetting.current) {
        lastSavedTypesetting.current = serializedTypesetting
        void refresh(pageKey).catch(() => undefined)
      }
      if (providersChanged) {
        lastSavedProviders.current = serializedProviders
        void refreshTranslationModels(true).catch(() => undefined)
      }
    },
    [],
  )

  useEffect(() => {
    if (!open) return
    void refreshPreferences().catch(() => undefined)
    void refreshTranslationModels().catch(() => undefined)
  }, [open])

  useEffect(() => {
    if (!open) {
      initializedForOpen.current = false
      return
    }
    const isDirty =
      initializedForOpen.current &&
      currentDraft.current !== null &&
      lastSaved.current !== null &&
      currentDraft.current !== lastSaved.current
    if (isDirty) return

    initializedForOpen.current = true
    setPipeline(preferences?.pipeline ?? null)
    setProviders(preferences?.providers ?? null)
    setTypesetting(preferences?.typesetting ?? null)
    if (preferences) {
      lastSaved.current = JSON.stringify([
        preferences.pipeline,
        preferences.providers,
        preferences.typesetting,
      ])
      lastSavedProviders.current = JSON.stringify(preferences.providers)
      lastSavedTypesetting.current = JSON.stringify(preferences.typesetting)
    }
  }, [open, preferences])

  useEffect(() => {
    if (!open || !pipeline || !providers || !typesetting) return
    const serialized = JSON.stringify([pipeline, providers, typesetting])
    if (serialized === lastSaved.current) return
    const timeout = window.setTimeout(() => {
      void saveDraft(pipeline, providers, typesetting).catch(() => undefined)
    }, 260)
    return () => window.clearTimeout(timeout)
  }, [open, pipeline, providers, saveDraft, typesetting])

  if (!open) return null

  return (
    <section
      className={cn(
        'settings-page flex min-h-0 flex-1 text-foreground',
        glassEnabled ? 'bg-transparent' : 'bg-[var(--surface-sidebar)]',
      )}
    >
      <nav className='glass-surface flex w-64 shrink-0 flex-col bg-[var(--surface-sidebar)] px-3 py-4'>
        <Button
          type='button'
          variant='ghost'
          className='mb-5 h-9 justify-start gap-2 rounded-lg px-2 text-[12px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'
          onClick={() => {
            if (!pipeline || !providers || !typesetting) {
              setOpen(false)
              return
            }
            void saveDraft(pipeline, providers, typesetting)
              .catch(() => undefined)
              .finally(() => setOpen(false))
          }}
        >
          <ArrowLeft className='size-4' /> {t('settings.backToEditor')}
        </Button>
        <p className='mb-2 px-2 text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase'>
          {t('settings.title')}
        </p>
        <div className='grid gap-1'>
          {tabs.map(([id, Icon]) => (
            <Button
              key={id}
              type='button'
              variant='ghost'
              size='sm'
              data-active={tab === id}
              className='h-10 w-full justify-start gap-3 rounded-lg px-3 text-left text-[12px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground data-[active=true]:bg-accent data-[active=true]:text-accent-foreground'
              onClick={() => setTab(id)}
            >
              <Icon className='size-4' /> {t(`settings.tabs.${id}`)}
            </Button>
          ))}
        </div>
      </nav>
      <main className='koharu-aurora-canvas relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden rounded-tl-2xl bg-[var(--surface-canvas)] shadow-[var(--shadow-content)]'>
        <header className='flex h-14 shrink-0 items-center border-b border-border/80 px-8'>
          <h1 className='text-[13px] font-semibold tracking-[-0.02em]'>{t('settings.title')}</h1>
        </header>
        <ScrollArea className='min-h-0 flex-1'>
          <div className='mx-auto w-full max-w-4xl px-10 py-10'>
            {tab === 'appearance' && <AppearancePreferences />}
            {tab === 'pipeline' &&
              (pipeline ? (
                <PipelinePreferences value={pipeline} onChange={setPipeline} />
              ) : (
                <LoadingPreferences />
              ))}
            {tab === 'providers' &&
              (providers ? (
                <ProviderPreferences value={providers} onChange={setProviders} />
              ) : (
                <LoadingPreferences />
              ))}
            {tab === 'translation' &&
              (translation ? (
                <TranslationPreferences
                  value={translation}
                  modelChoices={translationModels}
                  providers={providers?.entries ?? []}
                  languages={preferences?.languages ?? []}
                  onChange={(translation) =>
                    setPipeline((current) => (current ? { ...current, translation } : current))
                  }
                />
              ) : (
                <LoadingPreferences />
              ))}
            {tab === 'typesetting' &&
              (typesetting ? (
                <TypesettingPreferences value={typesetting} onChange={setTypesetting} />
              ) : (
                <LoadingPreferences />
              ))}
            {tab === 'shortcuts' && <ShortcutPreferences />}
          </div>
        </ScrollArea>
      </main>
    </section>
  )
}

function AppearancePreferences() {
  const { theme, setTheme } = useTheme()
  const { t, i18n } = useTranslation()
  const rawGlassSettings = useKoharuStore((state) => state.glassSettings) as
    | Partial<GlassSettings>
    | undefined
  const glassSettings = {
    enabled:
      typeof rawGlassSettings?.enabled === 'boolean'
        ? rawGlassSettings.enabled
        : DEFAULT_GLASS_SETTINGS.enabled,
    blur:
      typeof rawGlassSettings?.blur === 'number' && Number.isFinite(rawGlassSettings.blur)
        ? rawGlassSettings.blur
        : DEFAULT_GLASS_SETTINGS.blur,
    opacity:
      typeof rawGlassSettings?.opacity === 'number' && Number.isFinite(rawGlassSettings.opacity)
        ? rawGlassSettings.opacity
        : DEFAULT_GLASS_SETTINGS.opacity,
    animatedAurora:
      typeof rawGlassSettings?.animatedAurora === 'boolean'
        ? rawGlassSettings.animatedAurora
        : DEFAULT_GLASS_SETTINGS.animatedAurora,
    auroraSpeed:
      typeof rawGlassSettings?.auroraSpeed === 'number' &&
      Number.isFinite(rawGlassSettings.auroraSpeed)
        ? Math.min(2.0, Math.max(0.5, rawGlassSettings.auroraSpeed))
        : DEFAULT_GLASS_SETTINGS.auroraSpeed,
    auroraIntensity:
      typeof rawGlassSettings?.auroraIntensity === 'number' &&
      Number.isFinite(rawGlassSettings.auroraIntensity)
        ? Math.min(1.0, Math.max(0.3, rawGlassSettings.auroraIntensity))
        : DEFAULT_GLASS_SETTINGS.auroraIntensity,
  }
  const setGlassSettings = useKoharuStore((state) => state.setGlassSettings)
  const themes = [
    ['light', Sun],
    ['dark', Moon],
    ['system', Monitor],
  ] as const

  const opacityPercent =
    glassSettings.opacity <= 1
      ? Math.round(glassSettings.opacity * 100)
      : Math.round(glassSettings.opacity)
  const intensityPercent =
    glassSettings.auroraIntensity <= 1
      ? Math.round(glassSettings.auroraIntensity * 100)
      : Math.round(glassSettings.auroraIntensity)

  return (
    <PreferencePage
      title={t('settings.appearance.title')}
      description={t('settings.appearance.description')}
    >
      <PreferenceSection title={t('settings.appearance.interface')}>
        <PreferenceRow
          title={t('settings.appearance.theme')}
          description={t('settings.appearance.themeDescription')}
        >
          <div className='grid grid-cols-3 rounded-xl border border-input bg-background p-0.5'>
            {themes.map(([value, Icon]) => (
              <Button
                key={value}
                type='button'
                variant='ghost'
                size='sm'
                data-active={theme === value}
                className='h-9 gap-1.5 text-[10px] text-muted-foreground hover:text-foreground data-[active=true]:bg-primary data-[active=true]:text-primary-foreground data-[active=true]:hover:bg-primary/90 data-[active=true]:hover:text-primary-foreground'
                onClick={() => setTheme(value)}
              >
                <Icon className='size-3.5' /> {t(`settings.appearance.themes.${value}`)}
              </Button>
            ))}
          </div>
        </PreferenceRow>
        <PreferenceRow title={t('settings.appearance.language')}>
          <Select
            value={i18n.language}
            items={Object.fromEntries(
              supportedLanguages.map((language) => [language, t(`languages.${language}`)]),
            )}
            onValueChange={(language) => language && i18n.changeLanguage(language)}
          >
            <SelectTrigger className='h-8 w-full text-[11px]'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {supportedLanguages.map((language) => (
                <SelectItem key={language} value={language}>
                  {t(`languages.${language}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PreferenceRow>
      </PreferenceSection>

      <PreferenceSection
        title={t('settings.appearance.glassTitle', 'Acrylic Glass')}
        description={t(
          'settings.appearance.glassDescription',
          'Translucent frosted glass surfaces with real-time backdrop blur.',
        )}
      >
        <PreferenceRow
          title={t('settings.appearance.glassTheme', 'Acrylic Glass Theme')}
          description={t(
            'settings.appearance.glassThemeDescription',
            'Enable translucent frosted glass styling across toolbars and sidebars.',
          )}
        >
          <div className='flex h-8 items-center justify-end'>
            <Switch
              aria-label={t('settings.appearance.glassTheme', 'Acrylic Glass Theme')}
              checked={glassSettings.enabled}
              onCheckedChange={(checked) => setGlassSettings({ enabled: checked })}
            />
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.blur', 'Blur Radius')}
          description={t(
            'settings.appearance.blurDescription',
            'Adjust backdrop blur radius (8px - 32px).',
          )}
        >
          <div className='flex items-center justify-end gap-3'>
            <Slider
              aria-label={t('settings.appearance.blur', 'Blur Radius')}
              min={8}
              max={32}
              step={1}
              value={glassSettings.blur}
              disabled={!glassSettings.enabled}
              className='w-44'
              onValueChange={(val) => {
                const blur = typeof val === 'number' ? val : val[0]
                setGlassSettings({ blur })
              }}
            />
            <span className='w-12 text-right text-[11px] font-mono text-muted-foreground tabular-nums'>
              {glassSettings.blur}px
            </span>
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.opacity', 'Surface Opacity')}
          description={t(
            'settings.appearance.opacityDescription',
            'Control background translucency level (40% - 95%).',
          )}
        >
          <div className='flex items-center justify-end gap-3'>
            <Slider
              aria-label={t('settings.appearance.opacity', 'Surface Opacity')}
              min={40}
              max={95}
              step={1}
              value={opacityPercent}
              disabled={!glassSettings.enabled}
              className='w-44'
              onValueChange={(val) => {
                const percent = typeof val === 'number' ? val : val[0]
                setGlassSettings({ opacity: percent / 100 })
              }}
            />
            <span className='w-12 text-right text-[11px] font-mono text-muted-foreground tabular-nums'>
              {opacityPercent}%
            </span>
          </div>
        </PreferenceRow>

        <PreferenceRow
          title={t('settings.appearance.animatedAurora', 'Animated Aurora Background')}
          description={t(
            'settings.appearance.animatedAuroraDescription',
            'Render smoothly drifting ambient gradient lights behind frosted glass surfaces.',
          )}
        >
          <div className='flex h-8 items-center justify-end'>
            <Switch
              aria-label={t('settings.appearance.animatedAurora', 'Animated Aurora Background')}
              checked={glassSettings.animatedAurora}
              disabled={!glassSettings.enabled}
              onCheckedChange={(checked) => setGlassSettings({ animatedAurora: checked })}
            />
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.auroraSpeed', 'Animation Speed')}
          description={t(
            'settings.appearance.auroraSpeedDescription',
            'Adjust ambient aurora motion speed (0.5x - 2.0x).',
          )}
        >
          <div className='flex items-center justify-end gap-3'>
            <Slider
              aria-label={t('settings.appearance.auroraSpeed', 'Animation Speed')}
              min={0.5}
              max={2.0}
              step={0.1}
              value={glassSettings.auroraSpeed}
              disabled={!glassSettings.enabled || !glassSettings.animatedAurora}
              className='w-44'
              onValueChange={(val) => {
                const rawSpeed = typeof val === 'number' ? val : (val[0] ?? 1)
                const auroraSpeed = Math.min(2.0, Math.max(0.5, Math.round(rawSpeed * 10) / 10))
                setGlassSettings({ auroraSpeed })
              }}
            />
            <span className='w-12 text-right font-mono text-[11px] text-muted-foreground tabular-nums'>
              {glassSettings.auroraSpeed.toFixed(1)}x
            </span>
          </div>
        </PreferenceRow>
        <PreferenceRow
          title={t('settings.appearance.auroraIntensity', 'Glow Intensity')}
          description={t(
            'settings.appearance.auroraIntensityDescription',
            'Control ambient glow vibrancy behind frosted panels (30% - 100%).',
          )}
        >
          <div className='flex items-center justify-end gap-3'>
            <Slider
              aria-label={t('settings.appearance.auroraIntensity', 'Glow Intensity')}
              min={30}
              max={100}
              step={1}
              value={intensityPercent}
              disabled={!glassSettings.enabled || !glassSettings.animatedAurora}
              className='w-44'
              onValueChange={(val) => {
                const percent = typeof val === 'number' ? val : (val[0] ?? 85)
                setGlassSettings({ auroraIntensity: Math.round(percent) / 100 })
              }}
            />
            <span className='w-12 text-right font-mono text-[11px] text-muted-foreground tabular-nums'>
              {intensityPercent}%
            </span>
          </div>
        </PreferenceRow>

        <GlassPreviewCard
          enabled={glassSettings.enabled}
          blur={glassSettings.blur}
          opacity={glassSettings.opacity}
          animatedAurora={glassSettings.animatedAurora}
          auroraSpeed={glassSettings.auroraSpeed}
          auroraIntensity={glassSettings.auroraIntensity}
        />
      </PreferenceSection>
    </PreferencePage>
  )
}

function GlassPreviewCard({
  enabled,
  blur,
  opacity,
  animatedAurora,
  auroraSpeed,
  auroraIntensity,
}: {
  enabled: boolean
  blur: number
  opacity: number
  animatedAurora: boolean
  auroraSpeed: number
  auroraIntensity: number
}) {
  const { t } = useTranslation()
  const opacityPercent = opacity <= 1 ? Math.round(opacity * 100) : Math.round(opacity)
  const intensityPercent =
    auroraIntensity <= 1 ? Math.round(auroraIntensity * 100) : Math.round(auroraIntensity)
  const safeSpeed = Math.max(0.25, auroraSpeed)
  const auroraActive = enabled && animatedAurora
  const previewPanelPercent = Math.round(opacityPercent * 0.56)
  const frostedStyle = {
    backdropFilter: enabled ? `blur(${blur}px) saturate(200%) contrast(102%)` : 'none',
    WebkitBackdropFilter: enabled ? `blur(${blur}px) saturate(200%) contrast(102%)` : 'none',
    backgroundColor: enabled
      ? `color-mix(in srgb, var(--card) ${previewPanelPercent}%, transparent)`
      : 'var(--card)',
  }

  return (
    <div className='py-4'>
      <div
        className={cn(
          'relative overflow-hidden rounded-2xl border border-border/70 p-4 shadow-sm',
          enabled ? 'bg-[#f3effa] dark:bg-[#0c0918]' : 'bg-muted/40 dark:bg-zinc-950/70',
        )}
      >
        {/* Ambient multi-point aurora & frosted orbs to showcase real-time Spicetify blur */}
        <div aria-hidden='true' className='pointer-events-none absolute inset-0 overflow-hidden'>
          {enabled && (
            <div className='absolute inset-0 bg-[radial-gradient(62%_56%_at_12%_16%,rgba(192,132,252,0.34),transparent_72%),radial-gradient(54%_50%_at_52%_14%,rgba(99,102,241,0.24),transparent_70%),radial-gradient(58%_54%_at_88%_78%,rgba(251,146,60,0.24),transparent_72%),radial-gradient(52%_48%_at_16%_86%,rgba(56,189,248,0.24),transparent_70%)] dark:bg-[radial-gradient(64%_58%_at_12%_16%,rgba(168,85,247,0.42),transparent_72%),radial-gradient(56%_52%_at_52%_12%,rgba(79,70,229,0.36),transparent_70%),radial-gradient(60%_56%_at_88%_80%,rgba(244,63,94,0.32),transparent_72%),radial-gradient(54%_50%_at_16%_86%,rgba(20,184,166,0.28),transparent_70%)]' />
          )}
          <div
            className='absolute inset-0 transition-opacity duration-300'
            style={{ opacity: enabled ? auroraIntensity : 0.14 }}
          >
            <div
              className='absolute -top-10 -left-8 size-48 rounded-full bg-fuchsia-500/45 blur-2xl dark:bg-fuchsia-500/50'
              style={{
                animation: auroraActive
                  ? `koharu-aurora-drift-1 ${18 / safeSpeed}s ease-in-out infinite`
                  : 'none',
                willChange: auroraActive ? 'transform' : 'auto',
              }}
            />
            <div
              className='absolute -top-6 right-10 size-44 rounded-full bg-indigo-400/40 blur-2xl dark:bg-indigo-500/46'
              style={{
                animation: auroraActive
                  ? `koharu-aurora-drift-2 ${22 / safeSpeed}s ease-in-out infinite`
                  : 'none',
                willChange: auroraActive ? 'transform' : 'auto',
              }}
            />
            <div
              className='absolute -right-6 -bottom-10 size-48 rounded-full bg-rose-400/40 blur-2xl dark:bg-amber-500/36'
              style={{
                animation: auroraActive
                  ? `koharu-aurora-drift-3 ${26 / safeSpeed}s ease-in-out infinite`
                  : 'none',
                willChange: auroraActive ? 'transform' : 'auto',
              }}
            />
            <div
              className='absolute -bottom-10 left-8 size-44 rounded-full bg-cyan-400/38 blur-2xl dark:bg-teal-400/34'
              style={{
                animation: auroraActive
                  ? `koharu-aurora-drift-4 ${24 / safeSpeed}s ease-in-out infinite`
                  : 'none',
                willChange: auroraActive ? 'transform' : 'auto',
              }}
            />
          </div>
          {/* Sample manga typography behind the mini-workspace to show blur radius changes */}
          <div className='absolute inset-0 flex items-center justify-between px-6 opacity-25 select-none'>
            <span className='font-serif text-4xl font-black text-foreground/45'>コマ</span>
            <span className='font-serif text-5xl font-black text-foreground/35'>セリフ</span>
            <span className='font-serif text-4xl font-black text-foreground/45'>翻訳</span>
          </div>
        </div>

        {/* Apple iOS HIG Glass Capsule Preview */}
        <div
          className='relative overflow-hidden rounded-2xl border transition-all duration-300'
          style={{
            borderColor: enabled ? 'var(--glass-border)' : 'var(--border)',
            boxShadow: enabled
              ? '0 16px 36px -6px rgba(0, 0, 0, 0.28), 0 4px 12px 0 rgba(0, 0, 0, 0.12), var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35))'
              : undefined,
          }}
        >
          {/* Mini TitleBar */}
          <div
            aria-hidden='true'
            className='flex h-6 items-center justify-between border-b border-white/15 px-3 dark:border-white/10'
            style={frostedStyle}
          >
            <div className='flex items-center gap-1.5'>
              <span className='size-2 rounded-full bg-rose-400/80' />
              <span className='size-2 rounded-full bg-amber-400/80' />
              <span className='size-2 rounded-full bg-emerald-400/80' />
              <span className='ml-1.5 text-[9px] font-semibold tracking-tight text-foreground/75'>
                Koharu
              </span>
            </div>
            <div className='h-2 w-14 rounded-full bg-foreground/10' />
          </div>

          {/* Mini 3-Pane Workspace Body */}
          <div aria-hidden='true' className='flex h-24'>
            {/* Left Mini PageRail */}
            <div
              className='flex w-14 shrink-0 flex-col gap-1.5 border-r border-white/15 p-1.5 dark:border-white/10'
              style={frostedStyle}
            >
              <div className='h-8 rounded-lg border border-primary/40 bg-primary/15 p-1'>
                <div className='h-full w-full rounded-[3px] bg-background/70 shadow-xs' />
              </div>
              <div className='h-8 rounded-lg border border-border/60 bg-foreground/5 p-1'>
                <div className='h-full w-full rounded-[3px] bg-background/50' />
              </div>
            </div>

            {/* Center Mini Canvas Stage */}
            <div
              className={cn(
                'relative flex flex-1 items-center justify-center p-2',
                enabled ? 'bg-white/25 dark:bg-[#12101e]/25' : 'bg-[var(--surface-canvas)]',
              )}
              style={
                enabled
                  ? {
                      backdropFilter: `blur(${Math.round(blur * 0.7)}px) saturate(200%) contrast(102%)`,
                      WebkitBackdropFilter: `blur(${Math.round(blur * 0.7)}px) saturate(200%) contrast(102%)`,
                    }
                  : undefined
              }
            >
              {/* Floating Mini ToolBar Capsule */}
              <div
                className='absolute top-2 left-2 flex flex-col gap-1 rounded-xl border border-white/20 p-1 shadow-md dark:border-white/10'
                style={{
                  ...frostedStyle,
                  boxShadow: enabled
                    ? '0 8px 20px -4px rgba(0, 0, 0, 0.25), var(--glass-rim, inset 0 1px 1px 0 rgba(255, 255, 255, 0.75), inset 0 -1px 1px 0 rgba(255, 255, 255, 0.15), inset 0 0 0 1px rgba(255, 255, 255, 0.35))'
                    : undefined,
                }}
              >
                <span className='size-2 rounded-xs bg-primary shadow-xs' />
                <span className='size-2 rounded-xs bg-foreground/25' />
                <span className='size-2 rounded-xs bg-foreground/25' />
              </div>

              {/* Crisp Mini Comic Page */}
              <div className='flex h-18 w-14 flex-col gap-1 rounded-lg border border-border/80 bg-white p-1.5 shadow-sm dark:bg-zinc-900'>
                <div className='flex h-7 items-center justify-end rounded-[3px] border border-zinc-300 bg-zinc-100 p-1 dark:border-zinc-700 dark:bg-zinc-800'>
                  <span className='h-3 w-4 rounded-full border border-zinc-400 bg-white dark:border-zinc-500 dark:bg-zinc-900' />
                </div>
                <div className='grid flex-1 grid-cols-2 gap-1'>
                  <div className='rounded-[3px] border border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800' />
                  <div className='rounded-[3px] border border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800' />
                </div>
              </div>
            </div>

            {/* Right Mini Inspector with Control Center Mini-Switches */}
            <div
              className='flex w-22 shrink-0 flex-col justify-between border-l border-white/15 p-2 dark:border-white/10'
              style={frostedStyle}
            >
              <div className='flex flex-col gap-1.5'>
                <div className='h-2 w-10 rounded-full bg-foreground/20' />
                {/* Control Center Mini-Switch Active */}
                <div className='flex items-center justify-between gap-1'>
                  <div className='h-1.5 w-7 rounded-full bg-foreground/20' />
                  <div className='flex h-3 w-5.5 items-center justify-end rounded-full bg-primary p-0.5 shadow-xs'>
                    <div className='size-2 rounded-full bg-white shadow-xs' />
                  </div>
                </div>
                {/* Control Center Mini-Switch Inactive */}
                <div className='flex items-center justify-between gap-1'>
                  <div className='h-1.5 w-6 rounded-full bg-foreground/15' />
                  <div className='flex h-3 w-5.5 items-center justify-start rounded-full bg-foreground/20 p-0.5'>
                    <div className='size-2 rounded-full bg-white/90 shadow-xs' />
                  </div>
                </div>
              </div>
              {/* Secondary Mini-Switch */}
              <div className='flex items-center justify-between gap-1'>
                <div className='h-1.5 w-5 rounded-full bg-primary/40' />
                <div className='flex h-3 w-5.5 items-center justify-end rounded-full bg-primary/75 p-0.5 shadow-xs'>
                  <div className='size-2 rounded-full bg-white shadow-xs' />
                </div>
              </div>
            </div>
          </div>

          {/* Live Status Footer */}
          <div
            className='flex items-center justify-between gap-4 border-t border-white/15 px-3.5 py-2.5 dark:border-white/10'
            style={frostedStyle}
          >
            <div className='flex items-center gap-2.5'>
              <div className='flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary shadow-xs'>
                <Sparkles className='size-4' />
              </div>
              <div>
                <p className='text-[12px] font-semibold tracking-[-0.01em] text-foreground'>
                  {t('settings.appearance.glassPreviewTitle', 'Frosted Glass Surface')}
                </p>
                <p className='text-[10.5px] text-muted-foreground'>
                  {enabled
                    ? animatedAurora
                      ? t('settings.appearance.glassSummaryAnimated', {
                          blur,
                          opacity: opacityPercent,
                          speed: auroraSpeed.toFixed(1),
                          intensity: intensityPercent,
                          defaultValue:
                            '{{blur}}px blur • {{opacity}}% opacity • Aurora {{speed}}x ({{intensity}}%)',
                        })
                      : t('settings.appearance.glassSummaryStatic', {
                          blur,
                          opacity: opacityPercent,
                          defaultValue: '{{blur}}px blur • {{opacity}}% opacity • Static Glass',
                        })
                    : t(
                        'settings.appearance.glassPreviewDisabled',
                        'Enable Acrylic Glass Theme above to activate.',
                      )}
                </p>
              </div>
            </div>
            <div className='shrink-0'>
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-2.5 py-1 text-[10px] font-medium tracking-wide uppercase',
                  enabled
                    ? 'border border-primary/30 bg-primary/20 text-primary shadow-xs'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                {enabled
                  ? t('settings.appearance.glassStatusActive', 'Active Glass')
                  : t('settings.appearance.glassStatusDisabled', 'Disabled')}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function ShortcutPreferences() {
  const { t } = useTranslation()
  const shortcuts = useKoharuStore((state) => state.shortcuts)
  const setShortcut = useKoharuStore((state) => state.setShortcut)
  const actions: ShortcutAction[] = [
    'select',
    'text',
    'detect_text',
    'draw',
    'eraser',
    'color_picker',
    'remove',
    'pan',
    'fit',
  ]
  return (
    <PreferencePage
      title={t('settings.shortcuts.title')}
      description={t('settings.shortcuts.description')}
    >
      <PreferenceSection title={t('settings.shortcuts.tools')}>
        {actions.map((action) => (
          <PreferenceRow key={action} title={t(shortcutKeys[action])}>
            <Input
              aria-label={t('settings.shortcuts.inputLabel', { action: t(shortcutKeys[action]) })}
              maxLength={1}
              value={shortcuts[action]}
              className='ml-auto h-8 w-14 text-center text-[12px] uppercase'
              onChange={(event) => setShortcut(action, event.currentTarget.value)}
            />
          </PreferenceRow>
        ))}
      </PreferenceSection>
    </PreferencePage>
  )
}

function LoadingPreferences() {
  const { t } = useTranslation()
  return <p className='py-10 text-[12px] text-muted-foreground'>{t('settings.loading')}</p>
}

const shortcutKeys: Record<ShortcutAction, string> = {
  select: 'tools.select',
  text: 'tools.text',
  detect_text: 'tools.detect_text',
  draw: 'tools.draw',
  eraser: 'tools.eraser',
  color_picker: 'tools.color_picker',
  remove: 'tools.remove',
  pan: 'tools.pan',
  fit: 'canvas.fit',
}
