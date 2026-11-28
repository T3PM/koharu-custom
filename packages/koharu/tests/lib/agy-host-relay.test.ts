import { describe, expect, it, vi } from 'vitest'

import {
  checkAgyBridgeHealth,
  createKoharuHostRelayHandler,
  DEFAULT_AGY_BRIDGE_ORIGIN,
  publishActiveProjectContext,
  readArg,
  triggerAgyPrepareChapter,
  triggerAgyPreparePage,
} from '@/lib/agy-host-relay'
import { glossaryKey, pageKey, pagesKey, projectKey, queryClient } from '@/lib/queries'
import { useKoharuStore } from '@/lib/store'
import { commands, type GlossaryView, type Page, type ProjectInfo } from '@koharu/bridge/protocol'

const sampleProject: ProjectInfo = {
  name: 'Test Manga',
  revision: 3,
  active_page: 'page-1',
  can_undo: false,
  can_redo: false,
}

const samplePage: Page = {
  id: 'page-1',
  label: 'Page 1',
  size: { width: 1000, height: 1500 },
  layers: [
    {
      type: 'text',
      id: 'layer-1',
      parent: 'page-1',
      angle_degrees: 0,
      geometry: {
        points: [
          { x: 10, y: 20 },
          { x: 110, y: 20 },
          { x: 110, y: 80 },
          { x: 10, y: 80 },
        ],
      },
      visibility: { visible: true, opacity: 1 },
      content: {
        id: 'content-1',
        source: { text: 'おはよう', language: 'ja' },
        translation: null,
        role: null,
        source_region: null,
      },
      typography: null,
      layout: 'paragraph',
      automatic_region: null,
      speaker: null,
      balloon_shape: null,
    },
  ],
  regions: [],
}

const sampleGlossary: GlossaryView = {
  revision: 3,
  enabled: true,
  stale: false,
  sourceLanguage: 'ja',
  targetLanguage: 'th',
  savedSourceFingerprint: null,
  currentSourceFingerprint: 'fp-1',
  entries: [],
}

describe('agy-host-relay', () => {
  it('ignores postMessage RPCs from untrusted origins', async () => {
    const setSpeakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    await handler(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-evil',
          method: 'set_bubble_speaker',
          args: { expectedRevision: 3, layer: 'layer-1', speaker: 'person-1' },
        },
      }),
    )

    expect(setSpeakerSpy).not.toHaveBeenCalled()
    expect(replyTarget.postMessage).not.toHaveBeenCalled()
  })

  it('forwards allowed RPCs from http://127.0.0.1:17420 and replies with koharu-agy:rpc-response', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    const setSpeakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    const setTypographySpy = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    const processSpy = vi.spyOn(commands, 'process').mockResolvedValue('job-1')
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-1',
          method: 'set_bubble_speaker',
          args: { expectedRevision: 3, layer: 'layer-1', speaker: 'person-1' },
        },
      }),
    )

    expect(setSpeakerSpy).toHaveBeenCalledWith(3, 'layer-1', 'person-1')
    expect(replyTarget.postMessage).toHaveBeenCalledWith(
      { type: 'koharu-agy:rpc-response', id: 'req-1', ok: true, result: null },
      DEFAULT_AGY_BRIDGE_ORIGIN,
    )

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-2',
          method: 'set_typography',
          args: {
            updates: [
              {
                layer: 'layer-1',
                typography: {
                  preferred_font: 'Sarabun',
                  font_weight: 700,
                  font_style: 'normal',
                  size: 20,
                  auto_fit: true,
                  color: [0, 0, 0, 255],
                  stroke_color: [255, 255, 255, 255],
                  stroke_width: 0,
                  alignment: 'Center',
                  writing_mode: 'Horizontal',
                },
              },
            ],
          },
        },
      }),
    )

    expect(setTypographySpy).toHaveBeenCalledTimes(1)

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-3',
          method: 'process',
          params: {
            scope: { scope: 'pages', value: ['page-1'] },
            operation: { operation: 'only', stage: 'translation' },
          },
        },
      }),
    )

    expect(processSpy).toHaveBeenCalledWith(
      { scope: 'pages', value: ['page-1'] },
      { operation: 'only', stage: 'translation' },
    )
  })

  it('rejects unknown RPC methods without calling backend commands', async () => {
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-unknown',
          method: 'delete_project',
          args: { path: 'C:/secret' },
        },
      }),
    )

    expect(replyTarget.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'koharu-agy:rpc-response',
        id: 'req-unknown',
        ok: false,
        error: expect.stringMatching(/unsupported/i),
      }),
      DEFAULT_AGY_BRIDGE_ORIGIN,
    )
  })

  it('explicitly invalidates glossaryKey(projectName), projectKey, pagesKey, and pageKey on glossary and character mutations', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    queryClient.setQueryData(glossaryKey(sampleProject.name), sampleGlossary)

    const addGlossarySpy = vi.spyOn(commands, 'addGlossaryEntry').mockResolvedValue(sampleGlossary)
    const updateProfileSpy = vi
      .spyOn(commands, 'updateCharacterProfile')
      .mockResolvedValue(sampleGlossary)
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-add',
          method: 'add_glossary_entry',
          args: {
            expectedRevision: 3,
            draft: {
              source: 'อาโออิ',
              translation: 'Aoi',
              kind: 'person',
              enabled: true,
              character: null,
            },
          },
        },
      }),
    )

    expect(addGlossarySpy).toHaveBeenCalledTimes(1)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pagesKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pageKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: glossaryKey(sampleProject.name) })

    invalidateSpy.mockClear()

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-profile',
          method: 'update_character_profile',
          args: {
            expectedRevision: 3,
            entryId: 'person-1',
            profile: {
              id: 'person-1',
              gender: 'female',
              firstPerson: 'ฉัน',
              secondPerson: 'นาย',
              tone: 'playful',
              customInstructions: null,
              honorificPolicy: null,
            },
          },
        },
      }),
    )

    expect(updateProfileSpy).toHaveBeenCalledTimes(1)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: projectKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pagesKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: pageKey })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: glossaryKey(sampleProject.name) })
  })

  it('publishes active project context snapshot to POST /api/context/active', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    queryClient.setQueryData(pagesKey, [
      {
        id: 'page-1',
        label: 'Page 1',
        size: { width: 1000, height: 1500 },
        source_asset: 'src-1',
        layer_count: 1,
        chapter: 'Chapter 01',
      },
    ])
    queryClient.setQueryData(pageKey, samplePage)
    queryClient.setQueryData(glossaryKey(sampleProject.name), sampleGlossary)
    useKoharuStore.setState({ selectedLayers: ['layer-1'] })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    await publishActiveProjectContext(DEFAULT_AGY_BRIDGE_ORIGIN)

    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_AGY_BRIDGE_ORIGIN}/api/context/active`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    const requestInit = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined
    const body = JSON.parse(String(requestInit?.body ?? '{}'))
    expect(body.projectName).toBe('Test Manga')
    expect(body.project.name).toBe('Test Manga')
    expect(body.activePage.id).toBe('page-1')
    expect(body.pages[0].layers).toHaveLength(1)
    expect(body.selectedLayerIds).toEqual(['layer-1'])
  })

  it('checks AGY Bridge health cleanly and degrades to { ok: false } when offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, version: '1.0.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    await expect(checkAgyBridgeHealth()).resolves.toEqual({ ok: true, version: '1.0.0' })

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(checkAgyBridgeHealth()).resolves.toEqual({ ok: false })
  })

  it('creates multiple newCharacters sequentially with distinct UUID profiles without stale beforeIds', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    queryClient.setQueryData(pageKey, samplePage)
    queryClient.setQueryData(pagesKey, [
      {
        id: 'page-1',
        label: 'Page 1',
        size: { width: 1000, height: 1500 },
        source_asset: 'src-1',
        layer_count: 1,
        chapter: 'Chapter 01',
      },
    ])
    // Intentionally leave glossaryKey uncached initially to verify live getGlossary snapshot is used
    queryClient.removeQueries({ queryKey: glossaryKey(sampleProject.name) })

    const entries: GlossaryView['entries'] = [
      {
        revision: 3,
        id: 'uuid-existing',
        source: 'ミカ',
        translation: 'มิกะ',
        kind: 'person',
        enabled: true,
        confidence: null,
        occurrenceCount: 1,
        examples: [],
        sourceOrigin: 'user',
        translationOrigin: 'user',
        presentInLastScan: true,
        character: null,
      },
    ]
    let rev = 3

    vi.spyOn(commands, 'getFonts').mockResolvedValue([])
    vi.spyOn(commands, 'getGlossary').mockImplementation(async () => ({
      ...sampleGlossary,
      revision: rev,
      entries: structuredClone(entries),
    }))
    const addSpy = vi.spyOn(commands, 'addGlossaryEntry').mockImplementation(async (_rev, draft) => {
      expect(draft.character).toBeNull()
      rev += 1
      const id = entries.length === 1 ? 'uuid-char-1' : 'uuid-char-2'
      entries.push({
        revision: rev,
        id,
        source: draft.source,
        translation: draft.translation,
        kind: draft.kind,
        enabled: draft.enabled,
        confidence: null,
        occurrenceCount: 0,
        examples: [],
        sourceOrigin: 'user',
        translationOrigin: 'user',
        presentInLastScan: false,
        character: null,
      })
      return { ...sampleGlossary, revision: rev, entries: structuredClone(entries) }
    })
    const profileSpy = vi
      .spyOn(commands, 'updateCharacterProfile')
      .mockImplementation(async (_rev, entryId, profile) => {
        rev += 1
        const target = entries.find((e) => e.id === entryId)
        if (target) target.character = profile
        return { ...sampleGlossary, revision: rev, entries: structuredClone(entries) }
      })
    const speakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    vi.spyOn(commands, 'getProject').mockResolvedValue(sampleProject)

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health') || url.endsWith('/api/context/active')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          response: {
            reply: 'Prepared two characters',
            newCharacters: [
              { tempId: '$new_1', sourceNames: ['アオイ'], displayName: 'อาโออิ', gender: 'female', tone: 'bright' },
              { tempId: '$new_2', sourceNames: ['レン'], displayName: 'เร็น', gender: 'male', tone: 'calm' },
            ],
            actions: [{ type: 'set_speaker', layerId: 'layer-1', speaker: '$new_2' }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const out = await triggerAgyPreparePage('page-1')
    expect(out.ok).toBe(true)
    expect(addSpy).toHaveBeenCalledTimes(2)
    expect(profileSpy).toHaveBeenNthCalledWith(
      1,
      4,
      'uuid-char-1',
      expect.objectContaining({ id: 'uuid-char-1', gender: 'female', tone: 'bright' }),
    )
    expect(profileSpy).toHaveBeenNthCalledWith(
      2,
      6,
      'uuid-char-2',
      expect.objectContaining({ id: 'uuid-char-2', gender: 'male', tone: 'calm' }),
    )
    expect(speakerSpy).toHaveBeenCalledWith(sampleProject.revision, 'layer-1', 'uuid-char-2')
  })

  it('dispatches get_translation_models RPC without triggering onRefresh', async () => {
    const models = [
      {
        provider: 'local',
        id: 'sakura-1.5b',
        vision: false,
        reasoning: false,
        quantizations: [{ id: 'Q4_K_M', downloaded: true }],
      },
    ]
    const getModelsSpy = vi.spyOn(commands, 'getTranslationModels').mockResolvedValue(models as any)
    const onRefresh = vi.fn()
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({
      allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN,
      onRefresh,
    })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-models',
          method: 'get_translation_models',
        },
      }),
    )

    expect(getModelsSpy).toHaveBeenCalledTimes(1)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(replyTarget.postMessage).toHaveBeenCalledWith(
      { type: 'koharu-agy:rpc-response', id: 'req-models', ok: true, result: models },
      DEFAULT_AGY_BRIDGE_ORIGIN,
    )
  })

  it('dispatches prepare_canvas_page RPC without triggering onRefresh', async () => {
    const prepResult = { revision: 3, page: samplePage }
    const prepareSpy = vi.spyOn(commands, 'prepareCanvasPage').mockResolvedValue(prepResult)
    const onRefresh = vi.fn()
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({
      allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN,
      onRefresh,
    })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'req-prep',
          method: 'prepare_canvas_page',
          args: { page: 'page-1' },
        },
      }),
    )

    expect(prepareSpy).toHaveBeenCalledWith('page-1')
    expect(onRefresh).not.toHaveBeenCalled()
    expect(replyTarget.postMessage).toHaveBeenCalledWith(
      { type: 'koharu-agy:rpc-response', id: 'req-prep', ok: true, result: prepResult },
      DEFAULT_AGY_BRIDGE_ORIGIN,
    )
  })

  it('restores anchorPageId in triggerAgyPrepareChapter finally block even on skip or bridge error', async () => {
    const page2AlreadyTagged: Page = {
      ...samplePage,
      id: 'page-2',
      label: 'Page 2',
      layers: [
        {
          ...(samplePage.layers[0] as Extract<Page['layers'][number], { type: 'text' }>),
          id: 'layer-2',
          parent: 'page-2',
          speaker: 'char-1',
          balloon_shape: 'normal_speech',
        },
      ],
    }

    queryClient.setQueryData(projectKey, sampleProject)
    queryClient.setQueryData(pageKey, samplePage)
    queryClient.setQueryData(pagesKey, [
      {
        id: 'page-1',
        label: 'Page 1',
        size: { width: 1000, height: 1500 },
        source_asset: 'src-1',
        layer_count: 1,
        chapter: 'Chapter 01',
      },
      {
        id: 'page-2',
        label: 'Page 2',
        size: { width: 1000, height: 1500 },
        source_asset: 'src-2',
        layer_count: 1,
        chapter: 'Chapter 01',
      },
    ])

    const selectPageSpy = vi.spyOn(commands, 'selectPage').mockImplementation(async (pageId) => ({
      project: { ...sampleProject, active_page: pageId },
      page: pageId === 'page-2' ? page2AlreadyTagged : samplePage,
    }))
    vi.spyOn(commands, 'getFonts').mockResolvedValue([])
    vi.spyOn(commands, 'getProject').mockResolvedValue(sampleProject)

    // Scenario A: page-2 is skipped (already tagged), projectKey still holds anchorPageId='page-1'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health') || url.endsWith('/api/context/active')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ response: { reply: 'ok', actions: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const skipOut = await triggerAgyPrepareChapter('Chapter 01', ['page-1', 'page-2'])
    expect(skipOut.ok).toBe(true)
    expect(selectPageSpy).toHaveBeenCalledWith('page-2')
    expect(selectPageSpy).toHaveBeenLastCalledWith('page-1')

    // Scenario B: page-2 fails with HTTP 500
    selectPageSpy.mockClear()
    const page2Untagged: Page = { ...samplePage, id: 'page-2', label: 'Page 2' }
    selectPageSpy.mockImplementation(async (pageId) => ({
      project: { ...sampleProject, active_page: pageId },
      page: pageId === 'page-2' ? page2Untagged : samplePage,
    }))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health') || url.endsWith('/api/context/active')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('Internal Server Error', { status: 500 })
    })

    const errOut = await triggerAgyPrepareChapter('Chapter 01', ['page-2'])
    expect(errOut.ok).toBe(false)
    expect(selectPageSpy).toHaveBeenCalledWith('page-2')
    expect(selectPageSpy).toHaveBeenLastCalledWith('page-1')
  })

  it('validates action.updates font and weight through validateHeadlessFontAndWeight in applyPreparedResponseHeadless', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    queryClient.setQueryData(pageKey, samplePage)
    queryClient.setQueryData(pagesKey, [
      {
        id: 'page-1',
        label: 'Page 1',
        size: { width: 1000, height: 1500 },
        source_asset: 'src-1',
        layer_count: 1,
        chapter: 'Chapter 01',
      },
    ])

    vi.spyOn(commands, 'getFonts').mockResolvedValue([
      {
        name: 'Sarabun',
        sources: ['bundled'],
        faces: [
          { weight: 400, style: 'normal', postscript: 'Sarabun-Regular' },
          { weight: 700, style: 'normal', postscript: 'Sarabun-Bold' },
        ],
      } as any,
    ])
    const setTypographySpy = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    vi.spyOn(commands, 'getProject').mockResolvedValue(sampleProject)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/health') || url.endsWith('/api/context/active')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(
        JSON.stringify({
          response: {
            reply: 'Styled',
            actions: [
              {
                type: 'set_typography',
                updates: [
                  {
                    layer: 'layer-1',
                    typography: {
                      preferred_font: 'NonExistentFont',
                      font_weight: 650,
                    },
                  },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const out = await triggerAgyPreparePage('page-1')
    expect(out.ok).toBe(true)
    expect(setTypographySpy).toHaveBeenCalledWith([
      expect.objectContaining({
        layer: 'layer-1',
        typography: expect.objectContaining({
          preferred_font: 'Sarabun',
          font_weight: 700,
        }),
      }),
    ])
  })

  it('ignores prototype-chain keys in readArg', () => {
    expect(readArg({}, 0, 'toString', 'constructor')).toBeUndefined()
    const inherited = Object.create({ page: 'page-1' }) as Record<string, unknown>
    expect(readArg(inherited, 0, 'page')).toBeUndefined()
    expect(readArg({ page: 'page-2' }, 0, 'page')).toBe('page-2')
  })

  it('rejects missing or malformed RPC arguments with Invalid AGY RPC argument without calling commands', async () => {
    const selectPageSpy = vi.spyOn(commands, 'selectPage').mockResolvedValue(null as any)
    const savePrefsSpy = vi.spyOn(commands, 'savePreferences').mockResolvedValue(null as any)
    const deleteLayersSpy = vi.spyOn(commands, 'deleteLayers').mockResolvedValue(null)
    const setTypographySpy = vi.spyOn(commands, 'setTypography').mockResolvedValue(null)
    const moveLayerSpy = vi.spyOn(commands, 'moveLayer').mockResolvedValue(null)

    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    const invalidCases = [
      { id: 'bad-select-missing', method: 'select_page', args: {} },
      { id: 'bad-select-proto', method: 'select_page', args: Object.create({ page: 'page-1' }) },
      { id: 'bad-select-empty', method: 'select_page', args: { page: '   ' } },
      { id: 'bad-save-prefs', method: 'save_preferences', args: { pipeline: {}, providers: null, typesetting: {} } },
      { id: 'bad-delete-layers', method: 'delete_layers', args: { layers: 'layer-1' } },
      { id: 'bad-set-typography', method: 'set_typography', args: { updates: 'not-an-array' } },
      { id: 'bad-move-layer-index', method: 'move_layer', args: { layer: 'layer-1', parent: null, index: '0' } },
      { id: 'bad-move-layer-parent', method: 'move_layer', args: { layer: 'layer-1', parent: 123, index: 0 } },
    ]

    for (const testCase of invalidCases) {
      await handler(
        new MessageEvent('message', {
          origin: DEFAULT_AGY_BRIDGE_ORIGIN,
          source: replyTarget,
          data: {
            type: 'koharu-agy:rpc',
            id: testCase.id,
            method: testCase.method,
            args: testCase.args,
          },
        }),
      )

      expect(replyTarget.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: 'koharu-agy:rpc-response',
          id: testCase.id,
          ok: false,
          error: expect.stringContaining('Invalid AGY RPC argument'),
        }),
        DEFAULT_AGY_BRIDGE_ORIGIN,
      )
    }

    expect(selectPageSpy).not.toHaveBeenCalled()
    expect(savePrefsSpy).not.toHaveBeenCalled()
    expect(deleteLayersSpy).not.toHaveBeenCalled()
    expect(setTypographySpy).not.toHaveBeenCalled()
    expect(moveLayerSpy).not.toHaveBeenCalled()
  })

  it('allows valid nullable RPC arguments such as move_layer parent=null, set_bubble_speaker speaker=null, and update_character_profile profile=null', async () => {
    queryClient.setQueryData(projectKey, sampleProject)
    const moveLayerSpy = vi.spyOn(commands, 'moveLayer').mockResolvedValue(null)
    const setSpeakerSpy = vi.spyOn(commands, 'setBubbleSpeaker').mockResolvedValue(null)
    const updateProfileSpy = vi
      .spyOn(commands, 'updateCharacterProfile')
      .mockResolvedValue(sampleGlossary)
    const replyTarget = { postMessage: vi.fn() } as unknown as Window
    const handler = createKoharuHostRelayHandler({ allowedOrigin: DEFAULT_AGY_BRIDGE_ORIGIN })

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'ok-move-null-parent',
          method: 'move_layer',
          args: { layer: 'layer-1', parent: null, index: 0 },
        },
      }),
    )
    expect(moveLayerSpy).toHaveBeenCalledWith('layer-1', null, 0)

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'ok-speaker-null',
          method: 'set_bubble_speaker',
          args: { expectedRevision: 3, layer: 'layer-1', speaker: null },
        },
      }),
    )
    expect(setSpeakerSpy).toHaveBeenCalledWith(3, 'layer-1', null)

    await handler(
      new MessageEvent('message', {
        origin: DEFAULT_AGY_BRIDGE_ORIGIN,
        source: replyTarget,
        data: {
          type: 'koharu-agy:rpc',
          id: 'ok-profile-null',
          method: 'update_character_profile',
          args: { expectedRevision: 3, entryId: 'person-1', profile: null },
        },
      }),
    )
    expect(updateProfileSpy).toHaveBeenCalledWith(3, 'person-1', null)
  })
})
