import { QueryClientProvider } from '@tanstack/react-query'
import { render as testingRender, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { AgentPanel } from '@/components/editor/AgentPanel'
import { Inspector } from '@/components/editor/Inspector'
import { PageRail } from '@/components/editor/PageRail'
import { DEFAULT_AGY_BRIDGE_ORIGIN } from '@/lib/agy-host-relay'
import { glossaryKey, pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type Layer, type Page, type PageSummary, type ProjectInfo } from '@koharu/bridge/protocol'
import { TooltipProvider } from '@koharu/ui/components/tooltip'

const sampleProject: ProjectInfo = {
  name: 'Director Book',
  revision: 4,
  active_page: 'page-1',
  can_undo: false,
  can_redo: false,
}

const sampleTextLayer: Extract<Layer, { type: 'text' }> = {
  type: 'text',
  id: 'layer-1',
  parent: 'page-1',
  angle_degrees: 0,
  geometry: {
    points: [
      { x: 20, y: 30 },
      { x: 180, y: 30 },
      { x: 180, y: 120 },
      { x: 20, y: 120 },
    ],
  },
  visibility: { visible: true, opacity: 1 },
  content: {
    id: 'content-1',
    source: { text: '待って！', language: 'ja' },
    translation: { text: 'Wait!', language: 'en' },
    role: null,
    source_region: null,
  },
  typography: {
    preferred_font: 'Noto Sans',
    font_weight: 400,
    font_style: 'normal',
    size: 18,
    auto_fit: true,
    color: [0, 0, 0, 255],
    stroke_color: [255, 255, 255, 255],
    stroke_width: 0,
    alignment: 'Center',
    writing_mode: 'Horizontal',
  },
  layout: 'paragraph',
  automatic_region: null,
  speaker: null,
  balloon_shape: null,
}

const samplePage: Page = {
  id: 'page-1',
  label: 'Page 1',
  size: { width: 1000, height: 1500 },
  layers: [sampleTextLayer],
  regions: [],
}

const samplePageSummary: PageSummary = {
  id: 'page-1',
  label: 'Page 1',
  size: { width: 1000, height: 1500 },
  source_asset: null,
  layer_count: 1,
  chapter: 'Chapter 01',
}

function render(ui: ReactNode) {
  return testingRender(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{ui}</TooltipProvider>
    </QueryClientProvider>,
  )
}

function seedProject() {
  const glossary = {
    revision: 4,
    enabled: true,
    stale: false,
    sourceLanguage: 'ja',
    targetLanguage: 'th',
    savedSourceFingerprint: null,
    currentSourceFingerprint: 'fp',
    entries: [],
  }
  queryClient.setQueryData(projectKey, sampleProject)
  queryClient.setQueryData(pagesKey, [samplePageSummary])
  queryClient.setQueryData(pageKey, samplePage)
  queryClient.setQueryData(glossaryKey(sampleProject.name), glossary)
  vi.spyOn(commands, 'getProject').mockResolvedValue(sampleProject)
  vi.spyOn(commands, 'getPages').mockResolvedValue([samplePageSummary])
  vi.spyOn(commands, 'getPage').mockResolvedValue(samplePage)
  vi.spyOn(commands, 'getGlossary').mockResolvedValue(glossary)
  useKoharuStore.setState({ selectedPages: ['page-1'], selectedLayers: ['layer-1'] })
}

describe('AGY Director editor integration', () => {
  it('embeds the shared AGY Director iframe when Bridge /health returns ok and allows switching to Codex', async () => {
    const user = userEvent.setup()
    seedProject()
    vi.spyOn(commands, 'getAgentStatus').mockResolvedValue({
      account: null,
      models: [],
      config: { model: null, reasoning: 'medium' },
      running: null,
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === `${DEFAULT_AGY_BRIDGE_ORIGIN}/health`) {
        return new Response(JSON.stringify({ ok: true, version: '1.0.0' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    render(<AgentPanel />)

    const iframe = await screen.findByTitle('AGY Director')
    expect(iframe).toHaveAttribute('src', `${DEFAULT_AGY_BRIDGE_ORIGIN}/panel`)

    await user.click(screen.getByTestId('agent-mode-codex'))
    expect(await screen.findByRole('heading', { name: 'Connect Codex' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in with Codex' })).toBeInTheDocument()
  })

  it('shows clean offline instructions when Bridge is unreachable and preserves Codex sign-in & chat', async () => {
    const user = userEvent.setup()
    vi.spyOn(commands, 'getAgentStatus').mockResolvedValue({
      account: { id: 'acct-1', email: 'translator@example.com', plan: 'Pro' },
      models: [{ id: 'gpt-5', name: 'GPT-5', reasoning: ['low', 'medium', 'high'] }],
      config: { model: 'gpt-5', reasoning: 'medium' },
      running: null,
    })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

    render(<AgentPanel />)

    expect(await screen.findByText('AGY Bridge offline')).toBeInTheDocument()
    expect(screen.getByText(/127\.0\.0\.1:17420/)).toBeInTheDocument()

    await user.click(screen.getByTestId('agent-switch-codex'))
    expect(await screen.findByText('translator@example.com')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message Koharu Agent' })).toBeInTheDocument()
  })

  it('triggers AGY Prepare Page from Inspector Auto-detect when Bridge is online and falls back to guessPageSpeakers when offline', async () => {
    const user = userEvent.setup()
    seedProject()
    const guessSpy = vi.spyOn(commands, 'guessPageSpeakers').mockResolvedValue(null)
    const setSpeakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    const setShapeSpy = vi.spyOn(commands, 'setBalloonShape').mockResolvedValue(null)
    const setSourceSpy = vi.spyOn(commands, 'setSourceText').mockResolvedValue(null)
    const setTypographySpy = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === `${DEFAULT_AGY_BRIDGE_ORIGIN}/health`) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/agy/prepare-page`) {
        return new Response(
          JSON.stringify({
            ok: true,
            response: {
              reply: 'Prepared',
              newCharacters: [],
              mergeSuggestions: [],
              actions: [
                {
                  type: 'set_speaker',
                  layerId: 'layer-1',
                  speakerId: 'char-aoi',
                },
                {
                  type: 'set_balloon_shape',
                  layerId: 'layer-1',
                  balloonShape: 'shout',
                },
                {
                  type: 'fix_source_text',
                  layerId: 'layer-1',
                  sourceText: '待って!',
                },
                {
                  type: 'set_typography',
                  layerId: 'layer-1',
                  preferredFont: 'Sarabun',
                  fontWeight: 700,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const { unmount } = render(<Inspector />)

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${DEFAULT_AGY_BRIDGE_ORIGIN}/health`,
        expect.anything(),
      ),
    )

    await user.click(screen.getByRole('button', { name: 'Auto-detect' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/agy/prepare-page`,
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    const prepareCall = fetchMock.mock.calls.find(
      ([u]) => String(u) === `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/agy/prepare-page`,
    )
    const prepareBody = JSON.parse(String((prepareCall?.[1] as RequestInit | undefined)?.body ?? '{}'))
    expect(prepareBody).not.toHaveProperty('image')
    expect(prepareBody.pageId).toBe('page-1')
    await waitFor(() => expect(setSpeakerSpy).toHaveBeenCalledWith(4, 'layer-1', 'char-aoi'))
    expect(setShapeSpy).toHaveBeenCalledWith(4, 'layer-1', 'shout')
    expect(setSourceSpy).toHaveBeenCalledWith('layer-1', '待って!')
    expect(setTypographySpy).toHaveBeenCalledWith([
      expect.objectContaining({
        layer: 'layer-1',
        typography: expect.objectContaining({ preferred_font: 'Sarabun', font_weight: 700 }),
      }),
    ])
    expect(guessSpy).not.toHaveBeenCalled()

    unmount()
    fetchMock.mockRejectedValue(new TypeError('Offline'))
    render(<Inspector />)

    await user.click(screen.getByRole('button', { name: 'Auto-detect' }))
    await waitFor(() => expect(guessSpy).toHaveBeenCalledWith(4, 'page-1'))
  })

  it('triggers AGY Prepare Chapter from PageRail chapter dropdown when online and falls back cleanly when offline', async () => {
    const user = userEvent.setup()
    seedProject()
    const guessSpy = vi.spyOn(commands, 'guessPageSpeakers').mockResolvedValue(null)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === `${DEFAULT_AGY_BRIDGE_ORIGIN}/health`) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/agy/prepare-page`) {
        return new Response(
          JSON.stringify({
            ok: true,
            response: { reply: 'Prepared page', newCharacters: [], mergeSuggestions: [], actions: [] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const { unmount } = render(<PageRail />)

    await user.click(await screen.findByRole('button', { name: 'Folder actions' }))
    await user.click(await screen.findByRole('menuitem', { name: /AGY Prepare Chapter/i }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/agy/prepare-page`,
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    expect(guessSpy).not.toHaveBeenCalled()

    unmount()
    fetchMock.mockRejectedValue(new TypeError('Offline'))
    render(<PageRail />)

    await user.click(await screen.findByRole('button', { name: 'Folder actions' }))
    await user.click(await screen.findByRole('menuitem', { name: /AGY Prepare Chapter/i }))

    await waitFor(() => expect(guessSpy).toHaveBeenCalledWith(4, 'page-1'))
  })
})
