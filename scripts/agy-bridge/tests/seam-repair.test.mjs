import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applySeamRepairViaHost,
  buildSeamRepairPrompt,
  detectSeamSplitCandidates,
  parseSeamRepairResponse,
  repairSeam,
} from '../seam-repair.mjs'

function makeRectLayer(id, x, y, width, height, sourceText = 'テスト') {
  return {
    type: 'text',
    id,
    parent: null,
    visibility: { visible: true, opacity: 1 },
    geometry: {
      points: [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
    },
    content: {
      id: `txt-${id}`,
      source: { text: sourceText, language: 'ja' },
      translation: null,
      role: null,
      source_region: null,
    },
    speaker: null,
    balloon_shape: null,
  }
}

test('detectSeamSplitCandidates flags edge-touching bubbles within 5% and ignores centered bubbles', () => {
  const prevPage = {
    id: 'p1',
    label: '001',
    size: { width: 1280, height: 1804 },
    layers: [
      makeRectLayer('prev-center', 200, 700, 180, 120, '真ん中'),
      makeRectLayer('prev-edge', 400, 1660, 160, 100, 'お前…'), // bottom = 1760 >= 1804 * 0.95 = 1713.8
    ],
    regions: [],
  }
  const currPage = {
    id: 'p2',
    label: '002',
    size: { width: 1280, height: 1804 },
    layers: [
      makeRectLayer('curr-edge', 405, 12, 160, 110, '…だろ'), // top = 12 <= 1804 * 0.05 = 90.2
      makeRectLayer('curr-center', 300, 600, 200, 140, '普通'),
    ],
    regions: [],
  }

  const detected = detectSeamSplitCandidates(prevPage, currPage, 0.05)
  assert.equal(detected.hasCandidate, true)
  assert.deepEqual(detected.prevEdgeLayers.map((l) => l.id), ['prev-edge'])
  assert.deepEqual(detected.currEdgeLayers.map((l) => l.id), ['curr-edge'])

  const centeredPrev = { ...prevPage, layers: [prevPage.layers[0]] }
  const centeredCurr = { ...currPage, layers: [currPage.layers[1]] }
  const none = detectSeamSplitCandidates(centeredPrev, centeredCurr, 0.05)
  assert.equal(none.hasCandidate, false)
  assert.equal(none.prevEdgeLayers.length, 0)
  assert.equal(none.currEdgeLayers.length, 0)
})

test('parseSeamRepairResponse handles both existing targetLayerId updates and missed-OCR targetLayerId: null', () => {
  const raw = [
    '```json',
    JSON.stringify({
      reply: 'Merged 2 split bubbles across seam',
      repairs: [
        {
          mergedSourceText: 'お前なんだろ！',
          keepOnPage: 'prev',
          targetLayerId: 'prev-edge',
          removeLayerIds: [{ page: 'curr', layerId: 'curr-edge' }],
          reason: 'Split dialogue across seam',
        },
        {
          mergedSourceText: '嘘だ…',
          keepOnPage: 'curr',
          targetLayerId: null,
          targetFrameNormalized: [300, 10, 180, 90],
          removeLayerIds: [],
          reason: 'OCR missed split top fragment',
        },
      ],
    }),
    '```',
  ].join('\n')

  const parsed = parseSeamRepairResponse(raw)
  assert.equal(parsed.reply, 'Merged 2 split bubbles across seam')
  assert.equal(parsed.repairs.length, 2)
  assert.equal(parsed.repairs[0].targetLayerId, 'prev-edge')
  assert.equal(parsed.repairs[1].targetLayerId, null)
  assert.deepEqual(parsed.repairs[1].targetFrameNormalized, [300, 10, 180, 90])
})

test('applySeamRepairViaHost updates/creates winning layers and gates delete_layers behind confirmation', async () => {
  const calls = []
  let activePage = 'page-prev'
  const hostRpc = {
    invoke: async (cmd, args = {}) => {
      calls.push({ cmd, args })
      if (cmd === 'get_project') {
        return { name: 'Demo', revision: 7, active_page: activePage }
      }
      if (cmd === 'select_page') {
        activePage = args.page
        return { project: { revision: 7 }, page: { id: activePage } }
      }
      if (cmd === 'add_text_box') {
        return { revision: 8, layer: 'new-curr-layer' }
      }
      return null
    },
  }

  const repairs = [
    {
      mergedSourceText: 'お前なんだろ！',
      keepOnPage: 'prev',
      targetLayerId: 'prev-edge',
      removeLayerIds: [{ page: 'curr', layerId: 'curr-edge' }],
      reason: 'Split bubble',
    },
    {
      mergedSourceText: '嘘だ…',
      keepOnPage: 'curr',
      targetLayerId: null,
      targetFrameNormalized: [250, 20, 200, 100],
      removeLayerIds: [],
      reason: 'Missed OCR',
    },
  ]

  // 1. Confirmation declined -> delete_layers MUST NOT be called
  const summaryDeclined = await applySeamRepairViaHost({
    hostRpc,
    prevPageId: 'page-prev',
    currPageId: 'page-curr',
    prevPageSize: { width: 1280, height: 1804 },
    currPageSize: { width: 1280, height: 1804 },
    repairs,
    onRequireDeleteConfirmation: async () => false,
  })

  assert.deepEqual(summaryDeclined.updatedLayerIds, ['prev-edge'])
  assert.deepEqual(summaryDeclined.createdLayerIds, ['new-curr-layer'])
  assert.deepEqual(summaryDeclined.deletedLayerIds, [])
  assert.equal(summaryDeclined.pendingDeleteLayerIds.length, 1)
  assert.equal(calls.some((c) => c.cmd === 'delete_layers'), false)
  assert.equal(
    calls.some((c) => c.cmd === 'add_text_box' && c.args.frame.x === 320 && c.args.frame.width === 256),
    true,
  )
  assert.equal(
    calls.some((c) => c.cmd === 'set_source_text' && c.args.layer === 'new-curr-layer' && c.args.text === '嘘だ…'),
    true,
  )
  assert.equal(activePage, 'page-prev')

  // 2. Confirmation accepted -> delete_layers runs on curr page and restores anchor
  calls.length = 0
  const summaryAccepted = await applySeamRepairViaHost({
    hostRpc,
    prevPageId: 'page-prev',
    currPageId: 'page-curr',
    prevPageSize: { width: 1280, height: 1804 },
    currPageSize: { width: 1280, height: 1804 },
    repairs,
    onRequireDeleteConfirmation: async () => true,
  })

  assert.deepEqual(summaryAccepted.deletedLayerIds, ['curr-edge'])
  assert.equal(
    calls.some((c) => c.cmd === 'delete_layers' && c.args.layers[0] === 'curr-edge'),
    true,
  )
})

test('repairSeam routes stitched seam image through acpClient.runPrompt and returns parsed repairs', async () => {
  const promptCalls = []
  const acpClient = {
    runPrompt: async (arg) => {
      promptCalls.push(arg)
      return {
        text: JSON.stringify({
          reply: 'Found 1 split bubble',
          repairs: [
            {
              mergedSourceText: '大丈夫か？',
              keepOnPage: 'curr',
              targetLayerId: 'curr-1',
              removeLayerIds: [{ page: 'prev', layerId: 'prev-1' }],
              reason: 'Joined across page break',
            },
          ],
        }),
        visionFallback: false,
        sessionId: 'sess-seam-1',
      }
    },
  }

  const prompt = buildSeamRepairPrompt({
    prevPageLabel: 'p1',
    currPageLabel: 'p2',
    prevEdgeBubbles: [{ id: 'prev-1', sourceText: '大丈' }],
    currEdgeBubbles: [{ id: 'curr-1', sourceText: '夫か？' }],
    targetLanguage: 'th',
  })
  assert.ok(prompt.userText.includes('[P1]'))
  assert.ok(prompt.userText.includes('[C1]'))

  const result = await repairSeam({
    acpClient,
    sessionScopeKey: 'demo:seam',
    model: 'gemini-3.8-flash',
    thoughtLevel: 'low',
    prevPageLabel: 'p1',
    currPageLabel: 'p2',
    prevEdgeBubbles: [{ id: 'prev-1', sourceText: '大丈' }],
    currEdgeBubbles: [{ id: 'curr-1', sourceText: '夫か？' }],
    targetLanguage: 'th',
    imageBase64: 'UklGRg==',
    mimeType: 'image/webp',
  })

  assert.equal(promptCalls.length, 1)
  assert.equal(promptCalls[0].images.length, 1)
  assert.equal(promptCalls[0].images[0].data, undefined)
  assert.equal(promptCalls[0].images[0].base64, 'UklGRg==')
  assert.equal(result.repairs.length, 1)
  assert.equal(result.repairs[0].mergedSourceText, '大丈夫か？')
  assert.equal(result.visionFallback, false)
})
