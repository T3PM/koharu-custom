'use client'

import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { AnimatedAuroraBackground } from '@/components/app/AnimatedAuroraBackground'
import { TitleBar } from '@/components/app/TitleBar'
import { Editor } from '@/components/editor/Editor'
import { SettingsPage } from '@/components/preferences/SettingsPage'
import { AddSourceDialog } from '@/components/sources/AddSourceDialog'
import { StartView } from '@/components/start/StartView'
import { useProject } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { cn } from '@koharu/ui/lib/utils'

export function KoharuApp() {
  const { t } = useTranslation()
  const project = useProject().data
  const selectedPages = useKoharuStore((state) => state.selectedPages)
  const selectPages = useKoharuStore((state) => state.selectPages)
  const selectLayers = useKoharuStore((state) => state.selectLayers)
  const glassEnabled = useKoharuStore((state) => state.glassSettings?.enabled ?? false)
  const projectLoaded = project !== undefined
  const settingsOpen = useKoharuStore((state) => state.settingsOpen)
  const activePage = project?.active_page
  const editorOpen = project !== undefined && project !== null && !settingsOpen

  useEffect(() => {
    if (!projectLoaded || selectedPages.length > 0 || !activePage) return
    selectPages([activePage])
    selectLayers([])
  }, [activePage, projectLoaded, selectLayers, selectPages, selectedPages.length])

  return (
    <div
      className={cn(
        'relative flex h-screen w-screen flex-col overflow-hidden text-foreground',
        editorOpen || glassEnabled ? 'bg-transparent' : 'bg-[var(--surface-titlebar)]',
      )}
    >
      <AnimatedAuroraBackground />
      <div className='relative z-10 flex min-h-0 flex-1 flex-col'>
        <TitleBar />
        {settingsOpen ? (
          <SettingsPage />
        ) : project === undefined ? (
          <main className='koharu-aurora-canvas grid min-h-0 flex-1 place-items-center bg-[var(--surface-canvas)]'>
            <div className='flex items-center gap-3 text-[12px] text-muted-foreground'>
              <span className='size-2 rounded-full bg-primary' />
              {t('startup.opening')}
            </div>
          </main>
        ) : project === null ? (
          <StartView />
        ) : (
          <Editor />
        )}
        <AddSourceDialog />
      </div>
    </div>
  )
}
