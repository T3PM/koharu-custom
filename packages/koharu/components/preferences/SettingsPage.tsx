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
import { receivePreferences, useKoharuStore, type ShortcutAction } from '@/lib/store'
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
    if (!open) return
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
    <section className='settings-page flex min-h-0 flex-1 bg-[var(--surface-sidebar)] text-foreground'>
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
              .then(() => setOpen(false))
              .catch(() => undefined)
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
      <main className='relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden rounded-tl-2xl bg-[var(--surface-canvas)] shadow-[var(--shadow-content)]'>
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
  const glassSettings = useKoharuStore((state) => state.glassSettings) ?? {
    enabled: false,
    blur: 16,
    opacity: 0.8,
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

        <GlassPreviewCard
          enabled={glassSettings.enabled}
          blur={glassSettings.blur}
          opacity={glassSettings.opacity}
        />
      </PreferenceSection>
    </PreferencePage>
  )
}

function GlassPreviewCard({
  enabled,
  blur,
  opacity,
}: {
  enabled: boolean
  blur: number
  opacity: number
}) {
  const { t } = useTranslation()
  const opacityPercent = opacity <= 1 ? Math.round(opacity * 100) : Math.round(opacity)

  return (
    <div className='relative mt-5 overflow-hidden rounded-2xl border border-border/70 p-5 shadow-sm'>
      {/* Background artwork & vibrant shapes to showcase frosted blur */}
      <div className='absolute inset-0 -z-10 overflow-hidden bg-gradient-to-br from-indigo-500/20 via-pink-500/20 to-amber-500/20 dark:from-indigo-950/40 dark:via-pink-950/30 dark:to-amber-950/30'>
        <div className='absolute -top-6 -left-6 size-28 rounded-full bg-primary/40 blur-lg dark:bg-primary/50' />
        <div className='absolute top-1/2 -right-4 size-32 rounded-full bg-blue-500/35 blur-xl dark:bg-blue-600/40' />
        <div className='absolute -bottom-6 left-1/3 size-36 rounded-full bg-purple-500/30 blur-xl dark:bg-purple-600/35' />
        {/* Sample manga typography behind the glass to verify visual blur */}
        <div className='absolute inset-0 flex items-center justify-between px-6 opacity-30 select-none'>
          <span className='font-serif text-4xl font-black text-foreground/40'>コマ</span>
          <span className='font-serif text-5xl font-black text-foreground/30'>セリフ</span>
          <span className='font-serif text-4xl font-black text-foreground/40'>翻訳</span>
        </div>
      </div>

      {/* The Floating Frosted Glass Card */}
      <div
        className={cn(
          'relative rounded-xl border p-4 transition-all duration-200',
          enabled ? 'glass-surface shadow-lg' : 'bg-background/90 border-border/80',
        )}
        style={{
          backdropFilter: enabled ? `blur(${blur}px) saturate(180%)` : 'none',
          WebkitBackdropFilter: enabled ? `blur(${blur}px) saturate(180%)` : 'none',
          backgroundColor: enabled
            ? `color-mix(in srgb, var(--surface-panel) ${opacityPercent}%, transparent)`
            : undefined,
          borderColor: enabled ? 'var(--glass-border)' : undefined,
          boxShadow: enabled
            ? '0 8px 32px 0 rgba(0, 0, 0, 0.12), inset 0 1px 0 0 rgba(255, 255, 255, 0.2)'
            : undefined,
        }}
      >
        <div className='flex items-center justify-between gap-4'>
          <div className='flex items-center gap-3'>
            <div className='flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary'>
              <Sparkles className='size-5' />
            </div>
            <div>
              <p className='text-[13px] font-semibold tracking-[-0.01em] text-foreground'>
                {t('settings.appearance.glassPreviewTitle', 'Frosted Glass Surface')}
              </p>
              <p className='text-[11px] text-muted-foreground'>
                {enabled
                  ? `${blur}px blur • ${opacityPercent}% opacity • Real-time Acrylic Diffusion`
                  : t('settings.appearance.glassPreviewDisabled', 'Enable Acrylic Glass Theme above to activate.')}
              </p>
            </div>
          </div>
          <div className='shrink-0'>
            <span
              className={cn(
                'inline-flex items-center rounded-full px-2.5 py-1 text-[10px] font-medium tracking-wide uppercase',
                enabled
                  ? 'border border-primary/30 bg-primary/20 text-primary'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {enabled ? 'Active Glass' : 'Disabled'}
            </span>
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
