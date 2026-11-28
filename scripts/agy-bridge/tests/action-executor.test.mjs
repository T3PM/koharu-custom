import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computePaddedPortraitRect,
  shouldSkipAutoPreparePage,
  validateTypographyUpdate,
  executeAgyResponse,
  prepareAndTranslateViaHost,
  mergeCharacterViaHost,
  moveSelectedTextToAdjacentPageViaHost,
  syncTranslationTargetViaHost,
  checkProxyRouteReachable,
} from '../action-executor.mjs'

function createMockHostRpc(state) {
  const calls = []
  return {
    calls,
    async invoke(cmd, args = {}) {
      calls.push({ cmd, args: structuredClone(args) })
      switch (cmd) {
        case 'get_project':
          return structuredClone(state.project)
        case 'get_pages':
          return structuredClone(state.pages.map((p) => ({ id: p.id, label: p.label, size: p.size, source_asset: null, layer_count: p.layers.length, chapter: p.chapter ?? null })))
        case 'get_page': {
          const p = state.pages.find((item) => item.id === state.project.active_page)
          return p ? structuredClone(p) : null
        }
        case 'select_page': {
          state.project.active_page = args.page
          const p = state.pages.find((item) => item.id === args.page)
          return { project: structuredClone(state.project), page: structuredClone(p) }
        }
        case 'get_fonts':
          return structuredClone(state.fonts)
        case 'get_glossary':
          return structuredClone(state.glossary)
        case 'add_glossary_entry': {
          if (args.expectedRevision !== state.glossary.revision) {
            throw new Error(`Stale glossary revision: got ${args.expectedRevision}, expected ${state.glossary.revision}`)
          }
          if (args.draft.character != null && !String(args.draft.character.id || '').trim()) {
            throw new Error('invalid args `draft` for command `add_glossary_entry`: UUID parsing failed: invalid length: found 0')
          }
          state.glossary.revision += 1
          const newId = `g_${state.glossary.entries.length + 1}`
          state.glossary.entries.push({
            revision: state.glossary.revision,
            id: newId,
            source: args.draft.source,
            translation: args.draft.translation,
            kind: args.draft.kind ?? 'person',
            enabled: args.draft.enabled ?? true,
            confidence: null,
            occurrenceCount: 0,
            examples: [],
            sourceOrigin: 'user',
            translationOrigin: 'user',
            presentInLastScan: true,
            character: args.draft.character ?? null,
          })
          return structuredClone(state.glossary)
        }
        case 'update_character_profile': {
          if (args.expectedRevision !== state.glossary.revision) {
            throw new Error(`Stale glossary revision: got ${args.expectedRevision}, expected ${state.glossary.revision}`)
          }
          if (args.profile != null && !String(args.profile.id || '').trim()) {
            throw new Error('invalid args `profile` for command `update_character_profile`: UUID parsing failed: invalid length: found 0')
          }
          state.glossary.revision += 1
          const target = state.glossary.entries.find((e) => e.id === args.entryId)
          if (target) {
            target.revision = state.glossary.revision
            target.character = structuredClone(args.profile)
          }
          return structuredClone(state.glossary)
        }
        case 'delete_glossary_entries': {
          if (args.expectedRevision !== state.glossary.revision) {
            throw new Error('Stale glossary revision')
          }
          state.glossary.revision += 1
          const delSet = new Set(args.ids)
          state.glossary.entries = state.glossary.entries.filter((e) => !delSet.has(e.id))
          return structuredClone(state.glossary)
        }
        case 'set_bubble_speaker': {
          if (args.expectedRevision !== state.project.revision) {
            throw new Error(`Stale project revision: got ${args.expectedRevision}, expected ${state.project.revision}`)
          }
          state.project.revision += 1
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const layer = page?.layers.find((l) => l.id === args.layer)
          if (layer) layer.speaker = args.speaker
          return null
        }
        case 'set_balloon_shape': {
          if (args.expectedRevision !== state.project.revision) {
            throw new Error(`Stale project revision: got ${args.expectedRevision}, expected ${state.project.revision}`)
          }
          state.project.revision += 1
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const layer = page?.layers.find((l) => l.id === args.layer)
          if (layer) layer.balloon_shape = args.shape
          return null
        }
        case 'set_typography': {
          const page = state.pages.find((p) => p.id === state.project.active_page)
          for (const upd of args.updates) {
            const layer = page?.layers.find((l) => l.id === upd.layer)
            if (layer) layer.typography = upd.typography
          }
          return null
        }
        case 'set_source_text': {
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const layer = page?.layers.find((l) => l.id === args.layer)
          if (layer) layer.content.source = { text: args.text, language: 'ja' }
          return null
        }
        case 'set_translation': {
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const layer = page?.layers.find((l) => l.id === args.layer)
          if (layer) layer.content.translation = args.text == null ? null : { text: args.text, language: 'th' }
          return null
        }
        case 'set_visibility': {
          const page = state.pages.find((p) => p.id === state.project.active_page)
          for (const id of args.layers) {
            const layer = page?.layers.find((l) => l.id === id)
            if (layer) {
              layer.visibility = {
                visible: args.visible ?? layer.visibility?.visible ?? true,
                opacity: args.opacity ?? layer.visibility?.opacity ?? 1,
              }
            }
          }
          return null
        }
        case 'add_text_box': {
          if (state.failAddTextBox) throw new Error('Simulated add_text_box failure')
          state.project.revision += 1
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const id = `new_layer_${++state.nextLayerSeq}`
          page.layers.push({
            type: 'text',
            id,
            parent: null,
            geometry: {
              points: [
                { x: args.frame.x, y: args.frame.y },
                { x: args.frame.x + args.frame.width, y: args.frame.y },
                { x: args.frame.x + args.frame.width, y: args.frame.y + args.frame.height },
                { x: args.frame.x, y: args.frame.y + args.frame.height },
              ],
            },
            angle_degrees: args.frame.angle_degrees ?? 0,
            visibility: { visible: true, opacity: 1 },
            content: { id, source: null, translation: null, role: 'dialogue', source_region: null },
            typography: null,
            layout: 'paragraph',
            automatic_region: null,
            speaker: null,
            balloon_shape: null,
          })
          return { revision: state.project.revision, layer: id }
        }
        case 'delete_layers': {
          const page = state.pages.find((p) => p.id === state.project.active_page)
          const delSet = new Set(args.layers)
          page.layers = page.layers.filter((l) => !delSet.has(l.id))
          return null
        }
        case 'process':
          return 'job_123'
        case 'get_preferences':
          return structuredClone(state.preferences)
        case 'save_preferences':
          state.preferences = {
            pipeline: structuredClone(args.pipeline),
            providers: structuredClone(args.providers),
            typesetting: structuredClone(args.typesetting),
          }
          return structuredClone(state.preferences)
        case 'get_translation_models':
          return structuredClone(state.translationModels ?? [])
        case 'refresh_ui':
          return null
        default:
          return null
      }
    },
  }
}

test('computePaddedPortraitRect pads +15% and clamps >= 64px min and <= 256px max', () => {
  const tiny = computePaddedPortraitRect([500, 500, 20, 20], 1000, 1000)
  assert.ok(tiny.sx < 500 && tiny.sy < 500, 'adds +15% padding around box')
  assert.ok(tiny.sw > 20 && tiny.sh > 20, 'padded source box expands beyond 20px')
  assert.ok(tiny.width >= 64 && tiny.height >= 64, 'upscales tiny portrait to >= 64px')
  assert.ok(tiny.width <= 256 && tiny.height <= 256)

  const edge = computePaddedPortraitRect([0, 0, 500, 500], 1000, 1000)
  assert.equal(edge.sx, 0)
  assert.equal(edge.sy, 0)
  assert.ok(edge.width <= 256 && edge.height <= 256, 'downscales oversized portrait to <= 256px')
})

test('validateTypographyUpdate snaps unknown fonts to fallback and snaps font_weight to closest face', () => {
  const availableFonts = [
    {
      name: 'Noto Sans Thai',
      metadata: { primary_script: 'Thai', scripts: ['Thai'], languages: ['th'], category: 'sans-serif', classifications: [], use_cases: [] },
      sources: ['bundled'],
      faces: [
        { postscript_name: 'NotoSansThai-Regular', weight: 400, weight_range: null, style: 'normal' },
        { postscript_name: 'NotoSansThai-Bold', weight: 700, weight_range: null, style: 'normal' },
      ],
    },
    {
      name: 'FC Minimal',
      metadata: { primary_script: 'Thai', scripts: ['Thai'], languages: ['th'], category: 'sans-serif', classifications: [], use_cases: [] },
      sources: ['system'],
      faces: [
        { postscript_name: 'FCMinimal-Regular', weight: 400, weight_range: null, style: 'normal' },
      ],
    },
  ]

  const result = validateTypographyUpdate(
    { preferred_font: 'Invented Nonexistent Font', font_weight: 750, size: 22, alignment: 'Center' },
    availableFonts,
    { preferred_font: 'Noto Sans Thai', font_weight: 400, font_style: 'normal', size: 16, auto_fit: true, color: null, stroke_color: null, stroke_width: null, alignment: 'Center', writing_mode: 'Horizontal' },
  )
  assert.equal(result.preferred_font, 'Noto Sans Thai')
  assert.equal(result.font_weight, 700)
  assert.equal(result.size, 22)

  const unknownWithNoCurrent = validateTypographyUpdate(
    { preferred_font: 'FakeFont', font_weight: 900 },
    availableFonts,
    null,
  )
  assert.equal(unknownWithNoCurrent.preferred_font, 'Noto Sans Thai')
  assert.equal(unknownWithNoCurrent.font_weight, 700)
})

test('shouldSkipAutoPreparePage skips empty pages and fully tagged non-SFX pages', () => {
  assert.equal(shouldSkipAutoPreparePage({ id: 'p1', layers: [] }), true)
  assert.equal(
    shouldSkipAutoPreparePage({
      id: 'p1',
      layers: [
        { type: 'text', id: 't1', content: { source: { text: '   ' }, role: 'dialogue' }, speaker: null, balloon_shape: null },
      ],
    }),
    true,
  )
  assert.equal(
    shouldSkipAutoPreparePage({
      id: 'p1',
      layers: [
        { type: 'text', id: 't1', content: { source: { text: 'hello' }, role: 'dialogue' }, speaker: 'g_1', balloon_shape: 'normal_speech' },
        { type: 'text', id: 't2', content: { source: { text: 'BAM!' }, role: 'sfx' }, speaker: null, balloon_shape: null },
      ],
    }),
    true,
  )
  assert.equal(
    shouldSkipAutoPreparePage({
      id: 'p1',
      layers: [
        { type: 'text', id: 't1', content: { source: { text: 'hello' }, role: 'dialogue' }, speaker: null, balloon_shape: null },
      ],
    }),
    false,
  )
})

test('executeAgyResponse creates newCharacters, maps $new_1, reads fresh revisions, restores anchor, and gates delete_layers', async () => {
  const state = {
    project: { name: 'Manga1', revision: 10, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: { revision: 5, enabled: true, stale: false, sourceLanguage: 'ja', targetLanguage: 'th', savedSourceFingerprint: null, currentSourceFingerprint: 'fp', entries: [] },
    fonts: [
      {
        name: 'Noto Sans Thai',
        metadata: { primary_script: 'Thai', scripts: ['Thai'], languages: ['th'], category: 'sans-serif', classifications: [], use_cases: [] },
        sources: ['bundled'],
        faces: [
          { postscript_name: 'NotoSansThai-Regular', weight: 400, weight_range: null, style: 'normal' },
          { postscript_name: 'NotoSansThai-Bold', weight: 700, weight_range: null, style: 'normal' },
        ],
      },
    ],
    pages: [
      { id: 'page-1', label: '001', size: { width: 1000, height: 1500 }, layers: [] },
      {
        id: 'page-2',
        label: '002',
        size: { width: 1000, height: 1500 },
        layers: [
          {
            type: 'text',
            id: 'l1',
            geometry: { points: [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 80 }, { x: 10, y: 80 }] },
            visibility: { visible: true, opacity: 1 },
            content: { id: 'l1', source: { text: 'やあ', language: 'ja' }, translation: null, role: 'dialogue', source_region: null },
            typography: null,
            layout: 'paragraph',
            speaker: null,
            balloon_shape: null,
          },
          {
            type: 'text',
            id: 'l2',
            geometry: { points: [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 20, y: 60 }] },
            visibility: { visible: true, opacity: 1 },
            content: { id: 'l2', source: { text: '/', language: 'ja' }, translation: null, role: 'dialogue', source_region: null },
            typography: null,
            layout: 'paragraph',
            speaker: null,
            balloon_shape: null,
          },
        ],
      },
    ],
    nextLayerSeq: 0,
  }
  const hostRpc = createMockHostRpc(state)
  let confirmCalledWith = null

  const summary = await executeAgyResponse({
    hostRpc,
    pageId: 'page-2',
    availableFonts: state.fonts,
    response: {
      reply: 'Prepared page 2',
      newCharacters: [
        {
          tempId: '$new_1',
          sourceNames: ['アオイ'],
          displayName: 'อาโออิ',
          gender: 'female',
          firstPerson: 'ฉัน',
          tone: 'ร่าเริง',
        },
      ],
      actions: [
        { type: 'set_speaker', layerId: 'l1', speaker: '$new_1' },
        { type: 'set_balloon_shape', layerId: 'l1', shape: 'shout' },
        { type: 'set_typography', layerId: 'l1', preferred_font: 'Fake', font_weight: 750, size: 24 },
        { type: 'delete_layers', layerIds: ['l2'], reason: 'stray OCR slash' },
      ],
    },
    onRequireDeleteConfirmation: async (pending) => {
      confirmCalledWith = pending
      return false
    },
  })

  assert.equal(summary.createdCharacterMap['$new_1'], 'g_1')
  assert.equal(state.glossary.entries[0].character.id, 'g_1')
  assert.equal(state.glossary.entries[0].character.gender, 'female')
  assert.equal(state.glossary.entries[0].character.firstPerson, 'ฉัน')
  assert.equal(state.glossary.entries[0].character.tone, 'ร่าเริง')
  const addCall = hostRpc.calls.find((c) => c.cmd === 'add_glossary_entry')
  assert.equal(addCall.args.draft.character, null)
  assert.equal(state.pages[1].layers[0].speaker, 'g_1')
  assert.equal(state.pages[1].layers[0].balloon_shape, 'shout')
  assert.equal(state.pages[1].layers[0].typography.preferred_font, 'Noto Sans Thai')
  assert.equal(state.pages[1].layers[0].typography.font_weight, 700)
  // delete_layers was denied -> l2 must remain!
  assert.equal(state.pages[1].layers.length, 2)
  assert.equal(confirmCalledWith.length, 1)
  // Anchor page-1 restored!
  assert.equal(state.project.active_page, 'page-1')
  assert.equal(hostRpc.calls.some((c) => c.cmd === 'delete_layers'), false)
})

test('prepareAndTranslateViaHost skips already-tagged pages and invokes typed process translation', async () => {
  const state = {
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: { revision: 1, enabled: true, stale: false, sourceLanguage: 'ja', targetLanguage: 'th', savedSourceFingerprint: null, currentSourceFingerprint: 'fp', entries: [] },
    fonts: [{ name: 'Noto Sans Thai', metadata: { primary_script: 'Thai', scripts: [], languages: [], category: null, classifications: [], use_cases: [] }, sources: ['bundled'], faces: [{ postscript_name: 'R', weight: 400, weight_range: null, style: 'normal' }] }],
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [
          { type: 'text', id: 'a1', content: { id: 'a1', source: { text: 'already' }, role: 'dialogue' }, speaker: 'g_0', balloon_shape: 'normal_speech' },
        ],
      },
      {
        id: 'page-2',
        label: '002',
        size: { width: 1000, height: 1500 },
        layers: [
          { type: 'text', id: 'b1', content: { id: 'b1', source: { text: 'untagged' }, role: 'dialogue' }, speaker: null, balloon_shape: null },
        ],
      },
    ],
    nextLayerSeq: 0,
  }
  const hostRpc = createMockHostRpc(state)
  const bridgeRequests = []
  const bridgeFetch = async (url, init) => {
    bridgeRequests.push({ url, body: JSON.parse(init.body) })
    return {
      ok: true,
      async json() {
        return {
          response: {
            reply: 'ok',
            newCharacters: [],
            actions: [{ type: 'set_balloon_shape', layerId: 'b1', shape: 'thought' }],
          },
          visionFallback: false,
        }
      },
    }
  }

  const res = await prepareAndTranslateViaHost({
    hostRpc,
    bridgeFetch,
    pageIds: ['page-1', 'page-2'],
    model: 'gemini-3.8-flash',
    thoughtLevel: 'low',
  })

  assert.deepEqual(res.skippedPageIds, ['page-1'])
  assert.deepEqual(res.preparedPageIds, ['page-2'])
  assert.equal(bridgeRequests.length, 1)
  assert.equal(bridgeRequests[0].url, '/api/agy/prepare-page')
  assert.equal(state.pages[1].layers[0].balloon_shape, 'thought')
  const processCall = hostRpc.calls.find((c) => c.cmd === 'process')
  assert.ok(processCall)
  assert.deepEqual(processCall.args.operation, { operation: 'only', stage: 'translation' })
})

test('moveSelectedTextToAdjacentPageViaHost transfers layer atomically and preserves source if target creation fails', async () => {
  const makeState = (failAddTextBox = false) => ({
    failAddTextBox,
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: { revision: 1, enabled: true, stale: false, sourceLanguage: 'ja', targetLanguage: 'th', savedSourceFingerprint: null, currentSourceFingerprint: 'fp', entries: [] },
    fonts: [],
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [
          {
            type: 'text',
            id: 't1',
            geometry: { points: [{ x: 100, y: 1400 }, { x: 300, y: 1400 }, { x: 300, y: 1490 }, { x: 100, y: 1490 }] },
            angle_degrees: 0,
            visibility: { visible: true, opacity: 1 },
            content: { id: 't1', source: { text: 'split text', language: 'ja' }, translation: { text: 'ข้อความ', language: 'th' }, role: 'dialogue', source_region: null },
            typography: { preferred_font: 'Noto Sans Thai', font_weight: 400, font_style: 'normal', size: 20, auto_fit: true, color: null, stroke_color: null, stroke_width: null, alignment: 'Center', writing_mode: 'Horizontal' },
            layout: 'paragraph',
            speaker: 'g_1',
            balloon_shape: 'normal_speech',
          },
        ],
      },
      { id: 'page-2', label: '002', size: { width: 800, height: 1200 }, layers: [] },
    ],
    nextLayerSeq: 0,
  })

  // Empty selection guard: must reject without touching target or source page
  const emptyState = makeState(false)
  const emptyRpc = createMockHostRpc(emptyState)
  await assert.rejects(() =>
    moveSelectedTextToAdjacentPageViaHost({ hostRpc: emptyRpc, direction: 'next', selectedLayerIds: [] }),
  )
  assert.equal(emptyState.pages[0].layers.length, 1)
  assert.equal(emptyState.pages[1].layers.length, 0)

  // Failure path: source layer must remain intact
  const failState = makeState(true)
  const failRpc = createMockHostRpc(failState)
  await assert.rejects(() =>
    moveSelectedTextToAdjacentPageViaHost({ hostRpc: failRpc, direction: 'next', selectedLayerIds: ['t1'] }),
  )
  assert.equal(failState.pages[0].layers.length, 1)
  assert.equal(failRpc.calls.some((c) => c.cmd === 'delete_layers'), false)

  // Success path: layer moved to page-2 and deleted from page-1
  const okState = makeState(false)
  const okRpc = createMockHostRpc(okState)
  const moved = await moveSelectedTextToAdjacentPageViaHost({
    hostRpc: okRpc,
    direction: 'next',
    selectedLayerIds: ['t1'],
  })
  assert.equal(moved.targetPageId, 'page-2')
  assert.equal(moved.createdLayerIds.length, 1)
  assert.equal(okState.pages[0].layers.length, 0)
  assert.equal(okState.pages[1].layers.length, 1)
  assert.equal(okState.pages[1].layers[0].content.source.text, 'split text')
  assert.equal(okState.pages[1].layers[0].content.translation.text, 'ข้อความ')
  assert.equal(okState.pages[1].layers[0].speaker, 'g_1')
  assert.equal(okState.pages[1].layers[0].balloon_shape, 'normal_speech')
})

test('mergeCharacterViaHost merges via bridge and rewrites speaker across pages', async () => {
  const state = {
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: {
      revision: 2,
      enabled: true,
      stale: false,
      sourceLanguage: 'ja',
      targetLanguage: 'th',
      savedSourceFingerprint: null,
      currentSourceFingerprint: 'fp',
      entries: [
        { revision: 1, id: 'g_temp', source: '[Visual #1]', translation: 'Visual Cast #1', kind: 'person', enabled: true, character: null },
        { revision: 2, id: 'g_aoi', source: 'アオイ', translation: 'อาโออิ', kind: 'person', enabled: true, character: null },
      ],
    },
    fonts: [],
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [{ type: 'text', id: 'l1', content: { source: { text: 'hi' } }, speaker: 'g_temp', balloon_shape: null }],
      },
    ],
    nextLayerSeq: 0,
  }
  const hostRpc = createMockHostRpc(state)
  const bridgeFetch = async () => ({
    ok: true,
    async json() {
      return { merged: { id: 'g_aoi', displayName: 'อาโออิ' }, removedId: 'g_temp' }
    },
  })

  await mergeCharacterViaHost({
    hostRpc,
    bridgeFetch,
    seriesSlug: 'manga1',
    pages: state.pages,
    fromCharacterId: 'g_temp',
    intoCharacterId: 'g_aoi',
  })

  assert.equal(state.pages[0].layers[0].speaker, 'g_aoi')
  assert.equal(state.glossary.entries.some((e) => e.id === 'g_temp'), false)
})

test('executeAgyResponse supports prompts.mjs camelCase action schema aliases end-to-end', async () => {
  const state = {
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: {
      revision: 1,
      enabled: true,
      stale: false,
      sourceLanguage: 'ja',
      targetLanguage: 'th',
      savedSourceFingerprint: null,
      currentSourceFingerprint: 'fp',
      entries: [{ revision: 1, id: 'g_ren', source: 'レン', translation: 'เร็น', kind: 'person', enabled: true, character: null }],
    },
    fonts: [
      {
        name: 'Noto Sans Thai',
        metadata: { primary_script: 'Thai', scripts: ['Thai'], languages: ['th'], category: 'sans-serif', classifications: [], use_cases: [] },
        sources: ['bundled'],
        faces: [
          { postscript_name: 'NotoSansThai-Regular', weight: 400, weight_range: null, style: 'normal' },
          { postscript_name: 'NotoSansThai-Bold', weight: 700, weight_range: null, style: 'normal' },
        ],
      },
    ],
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [
          {
            type: 'text',
            id: 'l1',
            geometry: { points: [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 70 }, { x: 10, y: 70 }] },
            visibility: { visible: true, opacity: 1 },
            content: { id: 'l1', source: { text: 'やあ/', language: 'ja' }, translation: null, role: 'dialogue', source_region: null },
            typography: null,
            layout: 'paragraph',
            speaker: null,
            balloon_shape: null,
          },
        ],
      },
    ],
    nextLayerSeq: 0,
  }
  const hostRpc = createMockHostRpc(state)

  await executeAgyResponse({
    hostRpc,
    pageId: 'page-1',
    availableFonts: state.fonts,
    response: {
      reply: 'Updated with prompts.mjs schema',
      newCharacters: [],
      actions: [
        { type: 'set_speaker', layerId: 'l1', speakerId: 'g_ren' },
        { type: 'set_balloon_shape', layerId: 'l1', balloonShape: 'narration' },
        { type: 'set_typography', layerId: 'l1', preferredFont: 'Noto Sans Thai', fontWeight: 750, fontStyle: 'italic', autoFit: false, strokeWidth: 2, writingMode: 'Horizontal' },
        { type: 'fix_source_text', layerId: 'l1', sourceText: 'やあ' },
        { type: 'set_translation', layerId: 'l1', translation: 'หวัดดี' },
        { type: 'set_visibility', layerIds: ['l1'], visible: false, opacity: 0.5 },
        { type: 'set_geometry', layerId: 'l1', frame: { x: 20, y: 30, width: 140, height: 80 } },
        { type: 'move_layer', layerId: 'l1', parentId: 'grp_1', index: 2 },
        { type: 'add_text_box', frame: { x: 50, y: 50, width: 100, height: 40, angle_degrees: 0 }, sourceText: 'おい', translation: 'เฮ้' },
      ],
    },
  })

  const layer = state.pages[0].layers[0]
  assert.equal(layer.speaker, 'g_ren')
  assert.equal(layer.balloon_shape, 'narration')
  assert.equal(layer.typography.preferred_font, 'Noto Sans Thai')
  assert.equal(layer.typography.font_weight, 700)
  assert.equal(layer.typography.auto_fit, false)
  assert.equal(layer.typography.stroke_width, 2)
  assert.equal(layer.content.source.text, 'やあ')
  assert.equal(layer.content.translation.text, 'หวัดดี')
  assert.equal(layer.visibility.visible, false)
  assert.equal(layer.visibility.opacity, 0.5)
  const setGeomCall = hostRpc.calls.find((c) => c.cmd === 'set_geometry')
  assert.equal(setGeomCall.args.updates[0].points.length, 4)
  assert.equal(setGeomCall.args.updates[0].points[2].x, 160)
  const moveCall = hostRpc.calls.find((c) => c.cmd === 'move_layer')
  assert.equal(moveCall.args.parent, 'grp_1')
  assert.equal(moveCall.args.index, 2)
  assert.equal(state.pages[0].layers.length, 2)
  assert.equal(state.pages[0].layers[1].content.source.text, 'おい')
  assert.equal(state.pages[0].layers[1].content.translation.text, 'เฮ้')
})

function createPreferencesFixture(overrides = {}) {
  return {
    pipeline: {
      instructions: 'Keep honorifics',
      target_language: 'th',
      generation: { temperature: 0.3 },
      translation: {
        model: {
          provider: 'openai-compatible',
          model: 'old-model',
          quantization: null,
          vision: false,
          reasoning: false,
        },
      },
      ...overrides.pipeline,
    },
    providers: {
      entries: [
        {
          name: 'Gemini',
          config: {
            provider: 'gemini',
            settings: { base_url: 'https://generativelanguage.googleapis.com' },
          },
          credential: { configured: true, value: 'secret', clear: false },
        },
        {
          name: 'OpenAI-compatible',
          config: {
            provider: 'openai-compatible',
            settings: { base_url: 'http://localhost:8000/v1' },
          },
          credential: { configured: false, value: '', clear: false },
        },
      ],
      ...overrides.providers,
    },
    typesetting: {
      default_font: 'Noto Sans Thai',
      ...overrides.typesetting,
    },
  }
}

test('syncTranslationTargetViaHost selects downloaded local GGUF model and handles missing models safely', async () => {
  const state = {
    preferences: createPreferencesFixture(),
    translationModels: [
      {
        provider: 'local',
        model: 'not-downloaded',
        name: 'Not Downloaded',
        vision: false,
        reasoning: false,
        quantizations: [{ id: 'Q4_K_M', downloaded: false }],
      },
      {
        provider: 'local',
        model: 'gemma4-e4b-it',
        name: 'Gemma 4 E4B IT',
        vision: true,
        reasoning: true,
        quantizations: [
          { id: 'Q4_K_M', downloaded: false },
          { id: 'Q5_K_M', downloaded: true },
          { id: 'Q8_0', downloaded: true },
        ],
      },
    ],
  }
  const hostRpc = createMockHostRpc(state)

  await syncTranslationTargetViaHost({
    hostRpc,
    config: {
      translationRouteMode: 'koharu-local',
      koharuLocalModel: 'gemma4-e4b-it',
      koharuLocalQuantization: 'Q8_0',
    },
  })

  assert.deepEqual(state.preferences.pipeline.translation.model, {
    provider: 'local',
    model: 'gemma4-e4b-it',
    quantization: 'Q8_0',
    vision: true,
    reasoning: true,
  })
  assert.equal(state.preferences.pipeline.instructions, 'Keep honorifics')
  assert.equal(state.preferences.pipeline.target_language, 'th')
  assert.deepEqual(state.preferences.pipeline.generation, { temperature: 0.3 })
  assert.deepEqual(state.preferences.typesetting, { default_font: 'Noto Sans Thai' })
  assert.equal(state.preferences.providers.entries[0].credential.value, 'secret')

  // No downloaded local models + non-local existing provider -> throws and never calls save_preferences
  const nonLocalFailState = {
    preferences: createPreferencesFixture(),
    translationModels: [
      {
        provider: 'local',
        model: 'gemma4-e4b-it',
        name: 'Gemma 4 E4B IT',
        quantizations: [{ id: 'Q4_K_M', downloaded: false }],
      },
    ],
  }
  const nonLocalRpc = createMockHostRpc(nonLocalFailState)
  await assert.rejects(
    () =>
      syncTranslationTargetViaHost({
        hostRpc: nonLocalRpc,
        config: { translationRouteMode: 'koharu-local' },
      }),
    /No downloaded Koharu local GGUF translation model found\. Download a model in Koharu Settings first\./,
  )
  assert.equal(nonLocalRpc.calls.some((c) => c.cmd === 'save_preferences'), false)

  // No downloaded local models + existing provider === 'local' -> preserves existing model without crashing
  const existingLocalState = {
    preferences: createPreferencesFixture({
      pipeline: {
        instructions: 'Keep honorifics',
        target_language: 'th',
        generation: { temperature: 0.3 },
        translation: {
          model: {
            provider: 'local',
            model: 'custom-gguf',
            quantization: 'Q4_K_M',
            vision: false,
            reasoning: false,
          },
        },
      },
    }),
    translationModels: [],
  }
  const existingLocalRpc = createMockHostRpc(existingLocalState)
  await syncTranslationTargetViaHost({
    hostRpc: existingLocalRpc,
    config: { translationRouteMode: 'koharu-local' },
  })
  assert.deepEqual(existingLocalState.preferences.pipeline.translation.model, {
    provider: 'local',
    model: 'custom-gguf',
    quantization: 'Q4_K_M',
    vision: false,
    reasoning: false,
  })
})

test('syncTranslationTargetViaHost configures openai-compatible proxy provider and model for proxy route modes', async () => {
  const state = {
    preferences: createPreferencesFixture(),
  }
  const hostRpc = createMockHostRpc(state)

  await syncTranslationTargetViaHost({
    hostRpc,
    bridgeOrigin: 'http://127.0.0.1:17420/',
    config: {
      translationRouteMode: 'local-first',
      localModelAlias: 'qwen2.5:14b',
      colabModelAlias: 'koharu-translator',
    },
  })

  const openaiEntry = state.preferences.providers.entries.find(
    (e) => e.config?.provider === 'openai-compatible',
  )
  assert.ok(openaiEntry)
  assert.equal(openaiEntry.name, 'OpenAI-compatible')
  assert.equal(openaiEntry.config.provider, 'openai-compatible')
  assert.equal(openaiEntry.config.settings.base_url, 'http://127.0.0.1:17420/v1')
  assert.equal('id' in openaiEntry, false)
  assert.deepEqual(openaiEntry.credential, {
    configured: false,
    value: 'koharu-agy-bridge',
    clear: false,
  })
  assert.deepEqual(state.preferences.pipeline.translation.model, {
    provider: 'openai-compatible',
    model: 'qwen2.5:14b',
    quantization: null,
    vision: false,
    reasoning: false,
  })
  assert.equal(state.preferences.pipeline.instructions, 'Keep honorifics')
  assert.equal(state.preferences.providers.entries[0].config.provider, 'gemini')

  // colab-only uses colabModelAlias and preserves existing configured credential
  openaiEntry.credential = { configured: true, value: 'user-key', clear: false }
  await syncTranslationTargetViaHost({
    hostRpc,
    bridgeOrigin: 'http://127.0.0.1:17420',
    config: {
      translationRouteMode: 'colab-only',
      localModelAlias: 'qwen2.5:14b',
      colabModelAlias: 'colab-gem',
    },
  })
  assert.equal(state.preferences.pipeline.translation.model.model, 'colab-gem')
  assert.deepEqual(
    state.preferences.providers.entries.find((e) => e.config?.provider === 'openai-compatible')
      .credential,
    { configured: true, value: 'user-key', clear: false },
  )
})

test('checkProxyRouteReachable enforces upstream reachability per routeMode', async () => {
  let fetchCount = 0
  const localOnlyNoModels = await checkProxyRouteReachable({
    bridgeFetch: async () => {
      fetchCount += 1
      return { ok: true, async json() { return {} } }
    },
    routeMode: 'koharu-local',
  })
  assert.deepEqual(localOnlyNoModels, { ok: true, mode: 'koharu-local' })
  assert.equal(fetchCount, 0)

  const makeFetch = (statusPayload) => async (url) => {
    assert.equal(url, '/api/proxy/status')
    return {
      ok: true,
      async json() {
        return statusPayload
      },
    }
  }

  // local-only fails when local is reachable but has no models and no localModelAlias
  await assert.rejects(
    () =>
      checkProxyRouteReachable({
        bridgeFetch: makeFetch({ local: { reachable: true, models: [] }, colab: { reachable: true } }),
        routeMode: 'local-only',
        localModelAlias: '',
      }),
    (err) => err.code === 'NO_REACHABLE_UPSTREAM',
  )

  // local-only passes when localModelAlias is set and local is reachable
  await checkProxyRouteReachable({
    bridgeFetch: makeFetch({ local: { reachable: true, models: [] }, colab: { reachable: false } }),
    routeMode: 'local-only',
    localModelAlias: 'qwen2.5',
  })

  // local-first passes when colab is reachable even if local is down
  await checkProxyRouteReachable({
    bridgeFetch: makeFetch({ local: { reachable: false, models: [] }, colab: { reachable: true } }),
    routeMode: 'local-first',
  })

  // colab-only fails when colab is unreachable
  await assert.rejects(
    () =>
      checkProxyRouteReachable({
        bridgeFetch: makeFetch({ local: { reachable: true, models: ['m1'] }, colab: { reachable: false } }),
        routeMode: 'colab-only',
      }),
    (err) => err.code === 'NO_REACHABLE_UPSTREAM',
  )
})

test('prepareAndTranslateViaHost checks proxy reachability before prepare-page and syncs translation target before process', async () => {
  const makeState = () => ({
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: { revision: 1, enabled: true, stale: false, sourceLanguage: 'ja', targetLanguage: 'th', savedSourceFingerprint: null, currentSourceFingerprint: 'fp', entries: [] },
    fonts: [{ name: 'Noto Sans Thai', metadata: { primary_script: 'Thai', scripts: [], languages: [], category: null, classifications: [], use_cases: [] }, sources: ['bundled'], faces: [{ postscript_name: 'R', weight: 400, weight_range: null, style: 'normal' }] }],
    preferences: createPreferencesFixture(),
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [
          { type: 'text', id: 'b1', content: { id: 'b1', source: { text: 'untagged' }, role: 'dialogue' }, speaker: null, balloon_shape: null },
        ],
      },
    ],
    nextLayerSeq: 0,
  })

  // 1. Offline proxy fails fast BEFORE /api/agy/prepare-page
  const offlineCalls = []
  const offlineRpc = createMockHostRpc(makeState())
  await assert.rejects(
    () =>
      prepareAndTranslateViaHost({
        hostRpc: offlineRpc,
        bridgeFetch: async (url) => {
          offlineCalls.push(url)
          if (url === '/api/proxy/status') {
            return {
              ok: true,
              async json() {
                return { local: { reachable: false, models: [] }, colab: { reachable: false } }
              },
            }
          }
          throw new Error(`Unexpected call to ${url}`)
        },
        pageIds: ['page-1'],
        bridgeConfig: {
          translationRouteMode: 'local-first',
          localModelAlias: 'qwen2.5',
          colabModelAlias: 'koharu-translator',
        },
      }),
    (err) => err.code === 'NO_REACHABLE_UPSTREAM',
  )
  assert.deepEqual(offlineCalls, ['/api/proxy/status'])
  assert.equal(offlineRpc.calls.some((c) => c.cmd === 'process'), false)

  // 2. Reachable proxy -> prepares page, syncs preferences, then calls process
  const okState = makeState()
  const okRpc = createMockHostRpc(okState)
  const okRes = await prepareAndTranslateViaHost({
    hostRpc: okRpc,
    bridgeFetch: async (url) => {
      if (url === '/api/proxy/status') {
        return {
          ok: true,
          async json() {
            return { local: { reachable: true, models: ['qwen2.5'] }, colab: { reachable: false } }
          },
        }
      }
      return {
        ok: true,
        async json() {
          return {
            response: {
              reply: 'ok',
              newCharacters: [],
              actions: [{ type: 'set_balloon_shape', layerId: 'b1', shape: 'thought' }],
            },
            visionFallback: false,
          }
        },
      }
    },
    pageIds: ['page-1'],
    bridgeConfig: {
      translationRouteMode: 'local-only',
      localModelAlias: 'qwen2.5',
      colabModelAlias: 'koharu-translator',
    },
    bridgeOrigin: 'http://127.0.0.1:17420',
  })

  assert.equal(okRes.jobId, 'job_123')
  const saveIdx = okRpc.calls.findIndex((c) => c.cmd === 'save_preferences')
  const processIdx = okRpc.calls.findIndex((c) => c.cmd === 'process')
  assert.ok(saveIdx >= 0 && processIdx > saveIdx, 'save_preferences runs before process')
  assert.equal(okState.preferences.pipeline.translation.model.provider, 'openai-compatible')
  assert.equal(okState.preferences.pipeline.translation.model.model, 'qwen2.5')
})

test('prepareAndTranslateViaHost fails fast in koharu-local mode before Gemini Vision when no downloaded local GGUF exists', async () => {
  const state = {
    project: { name: 'Manga1', revision: 1, active_page: 'page-1', can_undo: true, can_redo: false },
    glossary: { revision: 1, enabled: true, stale: false, sourceLanguage: 'ja', targetLanguage: 'th', savedSourceFingerprint: null, currentSourceFingerprint: 'fp', entries: [] },
    fonts: [{ name: 'Noto Sans Thai', metadata: { primary_script: 'Thai', scripts: [], languages: [], category: null, classifications: [], use_cases: [] }, sources: ['bundled'], faces: [{ postscript_name: 'R', weight: 400, weight_range: null, style: 'normal' }] }],
    preferences: createPreferencesFixture(),
    translationModels: [
      {
        provider: 'local',
        model: 'gemma4-e4b-it',
        name: 'Gemma 4 E4B IT',
        quantizations: [{ id: 'Q4_K_M', downloaded: false }],
      },
    ],
    pages: [
      {
        id: 'page-1',
        label: '001',
        size: { width: 1000, height: 1500 },
        layers: [
          { type: 'text', id: 'b1', content: { id: 'b1', source: { text: 'untagged' }, role: 'dialogue' }, speaker: null, balloon_shape: null },
        ],
      },
    ],
    nextLayerSeq: 0,
  }

  const hostRpc = createMockHostRpc(state)
  const bridgeCalls = []
  await assert.rejects(
    () =>
      prepareAndTranslateViaHost({
        hostRpc,
        bridgeFetch: async (url) => {
          bridgeCalls.push(url)
          throw new Error(`Unexpected bridgeFetch call: ${url}`)
        },
        pageIds: ['page-1'],
        bridgeConfig: {
          translationRouteMode: 'koharu-local',
          koharuLocalModel: '',
          koharuLocalQuantization: '',
        },
      }),
    (err) => err.code === 'NO_REACHABLE_UPSTREAM' && /No downloaded Koharu local GGUF/i.test(err.message),
  )

  assert.deepEqual(bridgeCalls, [])
  assert.equal(hostRpc.calls.some((c) => c.cmd === 'get_translation_models'), true)
  assert.equal(hostRpc.calls.some((c) => c.cmd === 'process'), false)
})
