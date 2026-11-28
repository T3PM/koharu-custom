import { extractJsonObject } from './prompts.mjs'

function extractBoxYBounds(item) {
  if (!item || typeof item !== 'object') return null
  if (item.frame && typeof item.frame === 'object') {
    const y = Number(item.frame.y ?? 0)
    const h = Number(item.frame.height ?? 0)
    return { minY: y, maxY: y + h }
  }
  if (item.bounds && typeof item.bounds === 'object') {
    const y = Number(item.bounds.y ?? 0)
    const h = Number(item.bounds.height ?? 0)
    return { minY: y, maxY: y + h }
  }
  const points = item.geometry?.points
  if (Array.isArray(points) && points.length > 0) {
    let minY = Infinity
    let maxY = -Infinity
    for (const pt of points) {
      const y = Number(pt?.y)
      if (!Number.isFinite(y)) continue
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    if (Number.isFinite(minY) && Number.isFinite(maxY)) {
      return { minY, maxY }
    }
  }
  return null
}

function isVisibleLayer(layer) {
  return layer?.visibility?.visible !== false
}

export function detectSeamSplitCandidates(prevPage, currPage, edgeThresholdRatio = 0.05) {
  const ratio = Number.isFinite(edgeThresholdRatio)
    ? Math.max(0.01, Math.min(0.4, edgeThresholdRatio))
    : 0.05

  const prevHeight = Number(prevPage?.size?.height ?? 0)
  const currHeight = Number(currPage?.size?.height ?? 0)

  const prevLayers = Array.isArray(prevPage?.layers) ? prevPage.layers : []
  const currLayers = Array.isArray(currPage?.layers) ? currPage.layers : []
  const prevRegions = Array.isArray(prevPage?.regions) ? prevPage.regions : []
  const currRegions = Array.isArray(currPage?.regions) ? currPage.regions : []

  const prevEdgeLayers = prevHeight > 0
    ? prevLayers.filter((layer) => {
        if (layer?.type && layer.type !== 'text') return false
        if (!isVisibleLayer(layer)) return false
        const bounds = extractBoxYBounds(layer)
        return bounds !== null && bounds.maxY >= prevHeight * (1 - ratio)
      })
    : []

  const currEdgeLayers = currHeight > 0
    ? currLayers.filter((layer) => {
        if (layer?.type && layer.type !== 'text') return false
        if (!isVisibleLayer(layer)) return false
        const bounds = extractBoxYBounds(layer)
        return bounds !== null && bounds.minY <= currHeight * ratio
      })
    : []

  const prevEdgeRegions = prevHeight > 0
    ? prevRegions.filter((region) => {
        const bounds = extractBoxYBounds(region)
        return bounds !== null && bounds.maxY >= prevHeight * (1 - ratio)
      })
    : []

  const currEdgeRegions = currHeight > 0
    ? currRegions.filter((region) => {
        const bounds = extractBoxYBounds(region)
        return bounds !== null && bounds.minY <= currHeight * ratio
      })
    : []

  const hasCandidate =
    prevEdgeLayers.length > 0 ||
    currEdgeLayers.length > 0 ||
    prevEdgeRegions.length > 0 ||
    currEdgeRegions.length > 0

  return {
    hasCandidate,
    prevEdgeLayers,
    currEdgeLayers,
    prevEdgeRegions,
    currEdgeRegions,
  }
}

export function buildSeamRepairPrompt(input = {}) {
  const {
    prevPageLabel = 'prev',
    currPageLabel = 'curr',
    prevEdgeBubbles = [],
    currEdgeBubbles = [],
    targetLanguage = 'th',
  } = input

  const systemInstruction = [
    'You are Koharu AGY Seam OCR Repair.',
    'Do NOT call any tools. Return ONLY a single valid JSON object.',
    'The attached image stitches the bottom 25% of the previous page directly above the top 25% of the current page with zero gap, marked by a dashed horizontal seam line.',
    'Inspect speech bubbles cut across the horizontal seam, reconstruct the complete merged source text (in original language), decide which page should keep the bubble ("prev" or "curr"), specify targetLayerId (or null with targetFrameNormalized [x,y,w,h] in 0..1000 within the winning page if OCR missed the bubble), and list broken leftover fragment layer IDs in removeLayerIds.',
    '',
    'Output JSON schema:',
    '{',
    '  "reply": "short summary",',
    '  "repairs": [',
    '    {',
    '      "mergedSourceText": "...",',
    '      "keepOnPage": "prev" | "curr",',
    '      "targetLayerId": "layer-id" | null,',
    '      "targetFrameNormalized": [x, y, w, h] | null,',
    '      "removeLayerIds": [{ "page": "prev" | "curr", "layerId": "..." }],',
    '      "reason": "..."',
    '    }',
    '  ]',
    '}',
  ].join('\n')

  const prevLines = Array.isArray(prevEdgeBubbles) && prevEdgeBubbles.length > 0
    ? prevEdgeBubbles
        .map((b, i) => `  [P${i + 1}] layerId=${b.id} ocr=${JSON.stringify(b.sourceText ?? '')}`)
        .join('\n')
    : '  (none detected near bottom edge)'

  const currLines = Array.isArray(currEdgeBubbles) && currEdgeBubbles.length > 0
    ? currEdgeBubbles
        .map((b, i) => `  [C${i + 1}] layerId=${b.id} ocr=${JSON.stringify(b.sourceText ?? '')}`)
        .join('\n')
    : '  (none detected near top edge)'

  const userText = [
    `Inspect the seam between page "${prevPageLabel}" (top half) and page "${currPageLabel}" (bottom half) for targetLanguage=${targetLanguage}.`,
    'If no split bubble crosses the seam, return {"reply":"No split bubbles across seam.","repairs":[]}.',
    '',
    `Bottom edge bubbles on ${prevPageLabel}:`,
    prevLines,
    '',
    `Top edge bubbles on ${currPageLabel}:`,
    currLines,
  ].join('\n')

  return { systemInstruction, userText }
}

export function parseSeamRepairResponse(rawText) {
  const obj = extractJsonObject(rawText)
  const rawRepairs = Array.isArray(obj.repairs) ? obj.repairs : []
  const repairs = rawRepairs
    .filter((item) => item && typeof item === 'object' && typeof item.mergedSourceText === 'string' && item.mergedSourceText.trim())
    .map((item) => {
      const keepOnPage = item.keepOnPage === 'prev' ? 'prev' : 'curr'
      const targetLayerId =
        typeof item.targetLayerId === 'string' && item.targetLayerId.trim()
          ? item.targetLayerId.trim()
          : null
      const norm =
        Array.isArray(item.targetFrameNormalized) &&
        item.targetFrameNormalized.length === 4 &&
        item.targetFrameNormalized.every((n) => Number.isFinite(Number(n)))
          ? item.targetFrameNormalized.map((n) => Number(n))
          : null
      const removeLayerIds = Array.isArray(item.removeLayerIds)
        ? item.removeLayerIds
            .filter(
              (r) =>
                r &&
                (r.page === 'prev' || r.page === 'curr') &&
                typeof r.layerId === 'string' &&
                r.layerId.trim(),
            )
            .map((r) => ({ page: r.page, layerId: r.layerId.trim() }))
        : []

      return {
        mergedSourceText: item.mergedSourceText.trim(),
        keepOnPage,
        targetLayerId,
        targetFrameNormalized: norm,
        removeLayerIds,
        reason: typeof item.reason === 'string' ? item.reason : '',
      }
    })

  return {
    reply: typeof obj.reply === 'string' ? obj.reply : '',
    repairs,
  }
}

function normalizedBoxToFrame(normBox, pageSize, keepOnPage) {
  const pageW = Math.max(64, Number(pageSize?.width ?? 1000))
  const pageH = Math.max(64, Number(pageSize?.height ?? 1000))

  const [nx, ny, nw, nh] = Array.isArray(normBox) && normBox.length === 4
    ? normBox
    : [350, keepOnPage === 'prev' ? 880 : 20, 220, 90]

  const width = Math.max(24, Math.min(pageW, Math.round((nw / 1000) * pageW)))
  const height = Math.max(24, Math.min(pageH, Math.round((nh / 1000) * pageH)))
  const x = Math.max(0, Math.min(pageW - width, Math.round((nx / 1000) * pageW)))
  const y = Math.max(0, Math.min(pageH - height, Math.round((ny / 1000) * pageH)))

  return { x, y, width, height, angle_degrees: 0 }
}

export async function applySeamRepairViaHost({
  hostRpc,
  prevPageId,
  currPageId,
  prevPageSize,
  currPageSize,
  repairs = [],
  onRequireDeleteConfirmation,
}) {
  const project = await hostRpc.invoke('get_project')
  const anchorPageId = project?.active_page ?? null

  const updatedLayerIds = []
  const createdLayerIds = []
  const deletedLayerIds = []
  const pendingDeleteItems = []

  const pageIdFor = (side) => (side === 'prev' ? prevPageId : currPageId)
  const pageSizeFor = (side) => (side === 'prev' ? prevPageSize : currPageSize)

  try {
    for (const repair of repairs) {
      if (!repair?.mergedSourceText) continue
      const targetPageId = pageIdFor(repair.keepOnPage)
      await hostRpc.invoke('select_page', { page: targetPageId })

      if (repair.targetLayerId) {
        await hostRpc.invoke('set_source_text', {
          layer: repair.targetLayerId,
          text: repair.mergedSourceText,
        })
        updatedLayerIds.push(repair.targetLayerId)
      } else {
        const frame = normalizedBoxToFrame(
          repair.targetFrameNormalized,
          pageSizeFor(repair.keepOnPage),
          repair.keepOnPage,
        )
        const commit = await hostRpc.invoke('add_text_box', { frame })
        const newLayerId = commit?.layer
        if (newLayerId) {
          await hostRpc.invoke('set_source_text', {
            layer: newLayerId,
            text: repair.mergedSourceText,
          })
          createdLayerIds.push(newLayerId)
        }
      }

      for (const rem of repair.removeLayerIds ?? []) {
        if (!rem?.layerId) continue
        pendingDeleteItems.push({
          page: rem.page,
          pageId: pageIdFor(rem.page),
          layerId: rem.layerId,
          reason: repair.reason || 'Broken seam fragment',
        })
      }
    }

    if (pendingDeleteItems.length > 0 && typeof onRequireDeleteConfirmation === 'function') {
      const confirmed = await onRequireDeleteConfirmation(pendingDeleteItems)
      if (confirmed === true) {
        const byPage = new Map()
        for (const item of pendingDeleteItems) {
          if (!byPage.has(item.pageId)) byPage.set(item.pageId, [])
          byPage.get(item.pageId).push(item.layerId)
        }
        for (const [pageId, layerIds] of byPage) {
          const uniqueIds = Array.from(new Set(layerIds))
          await hostRpc.invoke('select_page', { page: pageId })
          await hostRpc.invoke('delete_layers', { layers: uniqueIds })
          deletedLayerIds.push(...uniqueIds)
        }
        pendingDeleteItems.length = 0
      }
    }
  } finally {
    if (anchorPageId) {
      await hostRpc.invoke('select_page', { page: anchorPageId }).catch(() => {})
    }
  }

  return {
    updatedLayerIds,
    createdLayerIds,
    deletedLayerIds,
    pendingDeleteLayerIds: pendingDeleteItems,
  }
}

export async function repairSeam({
  acpClient,
  sessionScopeKey = 'seam',
  model = 'gemini-3.8-flash',
  thoughtLevel = 'low',
  prevPageLabel,
  currPageLabel,
  prevEdgeBubbles = [],
  currEdgeBubbles = [],
  targetLanguage = 'th',
  imageBase64,
  mimeType = 'image/webp',
}) {
  const { systemInstruction, userText } = buildSeamRepairPrompt({
    prevPageLabel,
    currPageLabel,
    prevEdgeBubbles,
    currEdgeBubbles,
    targetLanguage,
  })

  const images = imageBase64 ? [{ mimeType, base64: imageBase64 }] : []
  const acpRes = await acpClient.runPrompt({
    sessionScopeKey,
    model,
    thoughtLevel,
    systemInstruction,
    text: userText,
    images,
  })

  const parsed = parseSeamRepairResponse(acpRes.text)
  return {
    reply: parsed.reply,
    repairs: parsed.repairs,
    visionFallback: Boolean(acpRes.visionFallback),
    sessionId: acpRes.sessionId,
  }
}
