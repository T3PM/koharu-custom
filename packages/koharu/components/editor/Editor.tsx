'use client'

import { ColorSamplingProvider } from '@/components/controls/ColorSampling'
import { CanvasWorkspace } from '@/components/editor/CanvasWorkspace'
import { PageRail } from '@/components/editor/PageRail'
import { ProofreadTable } from '@/components/editor/ProofreadTable'
import { RightSidebar } from '@/components/editor/RightSidebar'
import { useKoharuStore } from '@/lib/store'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@koharu/ui/components/resizable'

export function Editor() {
  const workspaceMode = useKoharuStore((state) => state.workspaceMode)

  return (
    <ColorSamplingProvider>
      <div className='relative min-h-0 flex-1 bg-transparent'>
        <ResizablePanelGroup id='editor' orientation='horizontal' className='h-full min-h-0'>
          <ResizablePanel
            id='pages'
            defaultSize='18%'
            minSize='14%'
            maxSize='22%'
            collapsible
            collapsedSize='4%'
            className='min-h-0 overflow-hidden'
          >
            <PageRail />
          </ResizablePanel>
          <ResizableHandle className='w-0 bg-transparent' />
          <ResizablePanel
            id='canvas'
            defaultSize='58%'
            minSize='50%'
            className='workspace-corner-mask relative z-10 min-h-0 rounded-tl-2xl bg-transparent shadow-[var(--shadow-content)]'
          >
            <div
              aria-hidden={workspaceMode !== 'canvas'}
              className={workspaceMode === 'canvas' ? 'h-full' : 'hidden'}
            >
              <CanvasWorkspace />
            </div>
            {workspaceMode === 'proofread' && <ProofreadTable />}
          </ResizablePanel>
          <ResizableHandle className='w-0 bg-transparent' />
          <ResizablePanel
            id='inspector'
            defaultSize='24%'
            minSize='20%'
            maxSize='27%'
            collapsible
            collapsedSize='4%'
            className='min-h-0 overflow-hidden border-l border-border/40 bg-transparent'
          >
            <RightSidebar />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </ColorSamplingProvider>
  )
}
