'use client'

import { ChevronDown, Eye, Rows3 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { usePage } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { Button } from '@koharu/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@koharu/ui/components/popover'
import { Slider } from '@koharu/ui/components/slider'
import { Switch } from '@koharu/ui/components/switch'

interface StatusBarProps {
  onZoomChange: (zoom: number) => void
}

export function StatusBar({ onZoomChange }: StatusBarProps) {
  const { t } = useTranslation()
  const page = usePage().data
  const camera = useKoharuStore((state) => state.camera)
  const adjacentPreview = useKoharuStore((state) => state.adjacentPreview)
  const setAdjacentPreview = useKoharuStore((state) => state.setAdjacentPreview)
  const compareOriginal = useKoharuStore((state) => state.compareOriginal)
  const setCompareOriginal = useKoharuStore((state) => state.setCompareOriginal)
  const zoom = Math.round(camera.zoom * 100)

  return (
    <footer className='glass-surface flex h-7 shrink-0 items-center gap-3 border-t border-border/80 bg-[var(--surface-toolbar)] px-2.5 text-[10px] text-muted-foreground'>
      <div className='flex shrink-0 items-center gap-2'>
        <div className='w-24 shrink-0'>
          <Slider
            aria-label={t('status.zoom')}
            min={10}
            max={800}
            step={5}
            value={Math.min(800, Math.max(10, zoom))}
            className='shrink-0 [&_[data-slot=slider-thumb]]:size-2'
            onValueChange={(value) => onZoomChange(value / 100)}
          />
        </div>
        <span className='min-w-9 shrink-0 text-right whitespace-nowrap text-foreground tabular-nums'>
          {zoom}%
        </span>
      </div>

      <div className='flex items-center gap-1'>
        <div className='flex items-center rounded-md border border-border/60 bg-background/40'>
          <Button
            type='button'
            size='xs'
            variant={adjacentPreview.enabled ? 'secondary' : 'ghost'}
            data-testid='toggle-adjacent-preview'
            aria-pressed={adjacentPreview.enabled}
            disabled={!page}
            className='h-5 gap-1 rounded-r-none px-1.5 text-[10px]'
            onClick={() => setAdjacentPreview((prev) => ({ enabled: !prev.enabled }))}
          >
            <Rows3 className='size-3' />
            <span>{t('status.adjacentPreview', 'Strip Preview')}</span>
          </Button>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type='button'
                  size='icon-xs'
                  variant='ghost'
                  data-testid='adjacent-preview-settings-trigger'
                  aria-label={t('status.adjacentPreviewSettings', 'Adjacent preview options')}
                  disabled={!page}
                  className='h-5 w-4 rounded-l-none border-l border-border/60 px-0'
                />
              }
            >
              <ChevronDown className='size-2.5' />
            </PopoverTrigger>
            <PopoverContent side='top' align='start' className='w-64 space-y-3 p-3 text-xs'>
              <div className='space-y-1'>
                <span className='block text-[10px] font-medium text-muted-foreground uppercase'>
                  {t('status.adjacentGapMode', 'Page Seam Mode')}
                </span>
                <div className='grid grid-cols-2 gap-1'>
                  <Button
                    type='button'
                    size='xs'
                    variant={adjacentPreview.gapMode === 'seamless' ? 'default' : 'outline'}
                    data-testid='adjacent-gap-seamless'
                    className='h-7 text-[10px]'
                    onClick={() => setAdjacentPreview({ gapMode: 'seamless' })}
                  >
                    {t('status.gapSeamless', 'Seamless (0px)')}
                  </Button>
                  <Button
                    type='button'
                    size='xs'
                    variant={adjacentPreview.gapMode === 'spaced' ? 'default' : 'outline'}
                    data-testid='adjacent-gap-spaced'
                    className='h-7 text-[10px]'
                    onClick={() => setAdjacentPreview({ gapMode: 'spaced' })}
                  >
                    {t('status.gapSpaced', 'Spaced (Manga)')}
                  </Button>
                </div>
              </div>

              <label className='flex items-center justify-between gap-2 text-[11px]'>
                <span>{t('status.showTextOverlay', 'Show translated text on preview')}</span>
                <Switch
                  size='sm'
                  data-testid='adjacent-show-text'
                  checked={adjacentPreview.showTextOverlay}
                  onCheckedChange={(checked) => setAdjacentPreview({ showTextOverlay: checked })}
                />
              </label>

              <div className='space-y-1'>
                <div className='flex items-center justify-between text-[11px]'>
                  <span>{t('status.previewOpacity', 'Preview opacity')}</span>
                  <span className='text-muted-foreground tabular-nums'>
                    {Math.round(adjacentPreview.opacity * 100)}%
                  </span>
                </div>
                <Slider
                  aria-label={t('status.previewOpacity', 'Preview opacity')}
                  min={20}
                  max={100}
                  step={5}
                  value={Math.round(adjacentPreview.opacity * 100)}
                  onValueChange={(value) => setAdjacentPreview({ opacity: value / 100 })}
                />
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <Button
          type='button'
          size='xs'
          variant={compareOriginal ? 'secondary' : 'ghost'}
          data-testid='toggle-compare-original'
          aria-pressed={compareOriginal}
          disabled={!page}
          title={t('status.compareOriginalTooltip', 'Hold ` (Backquote) or toggle to view raw original')}
          className='h-5 gap-1 px-1.5 text-[10px]'
          onClick={() => setCompareOriginal(!compareOriginal)}
        >
          <Eye className='size-3' />
          <span>{t('status.compareOriginal', 'Original')}</span>
        </Button>
      </div>

      <div className='flex-1' />
      {page && (
        <span className='tabular-nums'>
          {page.size.width} × {page.size.height} px
        </span>
      )}
    </footer>
  )
}
