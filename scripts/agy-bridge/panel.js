import {
  computePaddedPortraitRect,
  executeAgyResponse,
  mergeCharacterViaHost,
  moveSelectedTextToAdjacentPageViaHost,
  prepareAndTranslateViaHost,
  shouldSkipAutoPreparePage,
  syncTranslationTargetViaHost,
} from '/action-executor.mjs'

const BRIDGE_ORIGIN = window.location.origin
const ALLOWED_PARENT_ORIGIN_RE =
  /^(https?:\/\/(localhost|127\.0\.0\.1|(?:[\w-]+\.)?tauri\.localhost|(?:[\w-]+\.)?koharu\.localhost)(:\d+)?|(tauri|app|asset):\/\/[^\s/]+)$/i

const invokeTauri = (method, params = {}) => hostRpc.invoke(method, params)

function isTrustedParentOrigin(origin) {
  return typeof origin === 'string' && ALLOWED_PARENT_ORIGIN_RE.test(origin)
}

let trustedParentOrigin = (() => {
  try {
    if (document.referrer) {
      const refOrigin = new URL(document.referrer).origin
      if (isTrustedParentOrigin(refOrigin)) return refOrigin
    }
  } catch {}
  return null
})()

const pendingRpc = new Map()
const waitingForParentQueue = []
let rpcCounter = 0

function flushWaitingParentRpc() {
  if (!trustedParentOrigin) return
  while (waitingForParentQueue.length > 0) {
    const job = waitingForParentQueue.shift()
    job()
  }
}

const hostRpc = {
  invoke(method, params = {}) {
    if (window.parent === window) {
      return Promise.reject(new Error('Panel is not mounted inside a Koharu host'))
    }
    const id = `rpc_${++rpcCounter}_${Date.now()}`
    return new Promise((resolve, reject) => {
      const dispatch = () => {
        if (!trustedParentOrigin) {
          pendingRpc.delete(id)
          reject(new Error(`Untrusted or unknown host origin for RPC: ${method}`))
          return
        }
        window.parent.postMessage(
          { type: 'koharu-agy:rpc', id, method, params },
          trustedParentOrigin,
        )
      }
      const timer = setTimeout(() => {
        pendingRpc.delete(id)
        reject(new Error(`Host RPC timeout: ${method}`))
      }, 30000)
      pendingRpc.set(id, {
        resolve: (val) => {
          clearTimeout(timer)
          resolve(val)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      if (trustedParentOrigin) {
        dispatch()
      } else {
        waitingForParentQueue.push(dispatch)
      }
    })
  },
}

const state = {
  seriesSlug: null,
  seriesBundle: null,
  project: null,
  page: null,
  selectedLayerIds: [],
  pendingSeamRepair: null,
  mergeSourceChar: null,
  sourceInspect: null,
  sourceChapters: [],
  bridgeConfig: null,
}

const el = (id) => document.getElementById(id)

function setStatus(text, isOffline = false) {
  el('bridge-status-text').textContent = text
  el('bridge-dot').classList.toggle('offline', isOffline)
}

function setProgress(text) {
  el('director-progress-text').textContent = text
}

function appendChatMessage(role, text) {
  const box = el('chat-log')
  const msg = document.createElement('div')
  msg.className = `chat-msg ${role === 'user' ? 'user' : 'assistant'}`
  msg.textContent = text
  box.appendChild(msg)
  box.scrollTop = box.scrollHeight
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunk))
  }
  return btoa(bin)
}

async function decodePageBitmap(pageId) {
  const raw = await hostRpc.invoke('get_thumbnail', { page: pageId })
  if (!raw || raw.length === 0) return null
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  const blob = new Blob([bytes])
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob)
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close?.() }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = reject
      i.src = url
    })
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

function layerBox(layer) {
  const pts = layer?.geometry?.points
  if (!Array.isArray(pts) || pts.length === 0) return null
  const xs = pts.map((p) => Number(p.x) || 0)
  const ys = pts.map((p) => Number(p.y) || 0)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, w: Math.max(4, Math.max(...xs) - x), h: Math.max(4, Math.max(...ys) - y) }
}

async function buildAnnotatedPagePayload(pageId, page) {
  const decoded = await decodePageBitmap(pageId).catch(() => null)
  if (!decoded) return null
  try {
    const maxEdge = 1280
    const scale = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height))
    const w = Math.max(64, Math.round(decoded.width * scale))
    const h = Math.max(64, Math.round(decoded.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.drawImage(decoded.source, 0, 0, w, h)

    const sx = page?.size?.width ? w / page.size.width : scale
    const sy = page?.size?.height ? h / page.size.height : scale
    const textLayers = (page?.layers ?? []).filter((l) => l.type === 'text')
    ctx.lineWidth = 2
    ctx.font = 'bold 14px sans-serif'
    textLayers.forEach((layer, idx) => {
      const box = layerBox(layer)
      if (!box) return
      const bx = box.x * sx
      const by = box.y * sy
      const bw = box.w * sx
      const bh = box.h * sy
      ctx.strokeStyle = '#ff2d6f'
      ctx.strokeRect(bx, by, bw, bh)
      const label = `[${idx + 1}]`
      ctx.fillStyle = '#ff2d6f'
      ctx.fillRect(bx, Math.max(0, by - 18), 32, 18)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(label, bx + 3, Math.max(13, by - 4))
    })

    const dataUrl = canvas.toDataURL('image/webp', 0.85)
    const [header, base64] = dataUrl.split(',')
    const mimeType = header?.match(/data:([^;]+)/)?.[1] || 'image/webp'
    return { mimeType, base64 }
  } finally {
    decoded.close?.()
  }
}

async function cropPortraitFromPage(pageId, normalizedBox) {
  const decoded = await decodePageBitmap(pageId).catch(() => null)
  if (!decoded) return null
  try {
    const rect = computePaddedPortraitRect(normalizedBox, decoded.width, decoded.height)
    const canvas = document.createElement('canvas')
    canvas.width = rect.width
    canvas.height = rect.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(decoded.source, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.width, rect.height)
    const dataUrl = canvas.toDataURL('image/webp', 0.85)
    const [header, base64] = dataUrl.split(',')
    const mimeType = header?.match(/data:([^;]+)/)?.[1] || 'image/webp'
    return { base64, mimeType }
  } finally {
    decoded.close?.()
  }
}

async function buildZeroGapSeamImage(prevPage, currPage, prevEdgeLayers, currEdgeLayers) {
  const [prevBmp, currBmp] = await Promise.all([
    decodePageBitmap(prevPage.id).catch(() => null),
    decodePageBitmap(currPage.id).catch(() => null),
  ])
  if (!prevBmp || !currBmp) {
    prevBmp?.close?.()
    currBmp?.close?.()
    return null
  }
  try {
    const targetW = Math.min(1280, Math.max(prevBmp.width, currBmp.width))
    const prevCropY = Math.floor(prevBmp.height * 0.75)
    const prevCropH = Math.max(32, prevBmp.height - prevCropY)
    const currCropH = Math.max(32, Math.floor(currBmp.height * 0.25))

    const prevDrawH = Math.max(32, Math.round((prevCropH / prevBmp.width) * targetW))
    const currDrawH = Math.max(32, Math.round((currCropH / currBmp.width) * targetW))
    const seamY = prevDrawH

    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = prevDrawH + currDrawH
    const ctx = canvas.getContext('2d')
    // Zero-gap flush seam stitch
    ctx.drawImage(prevBmp.source, 0, prevCropY, prevBmp.width, prevCropH, 0, 0, targetW, prevDrawH)
    ctx.drawImage(currBmp.source, 0, 0, currBmp.width, currCropH, 0, seamY, targetW, currDrawH)

    ctx.save()
    ctx.strokeStyle = 'rgba(255, 220, 64, 0.9)'
    ctx.setLineDash([8, 6])
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(0, seamY)
    ctx.lineTo(targetW, seamY)
    ctx.stroke()
    ctx.restore()

    const drawBoxes = (layers, prefix, pageSize, imgH, offsetY, cropStartY) => {
      const sx = targetW / (pageSize?.width || targetW)
      const sy = imgH / (pageSize?.height || imgH)
      layers.forEach((layer, i) => {
        const box = layerBox(layer)
        if (!box) return
        const y = offsetY + (box.y - cropStartY) * sy
        const x = box.x * sx
        const w = box.w * sx
        const h = box.h * sy
        ctx.strokeStyle = prefix === 'P' ? '#38bdf8' : '#f472b6'
        ctx.lineWidth = 2
        ctx.strokeRect(x, y, w, h)
        ctx.fillStyle = ctx.strokeStyle
        ctx.fillRect(x, Math.max(0, y - 16), 34, 16)
        ctx.fillStyle = '#111'
        ctx.font = 'bold 12px sans-serif'
        ctx.fillText(`[${prefix}${i + 1}]`, x + 3, Math.max(12, y - 3))
      })
    }

    const prevFullH = (prevBmp.height / prevBmp.width) * targetW
    const currFullH = (currBmp.height / currBmp.width) * targetW
    drawBoxes(prevEdgeLayers, 'P', prevPage.size, prevFullH, 0, prevBmp.height * 0.75 * ((prevPage.size?.height || prevBmp.height) / prevBmp.height))
    drawBoxes(currEdgeLayers, 'C', currPage.size, currFullH, seamY, 0)

    const dataUrl = canvas.toDataURL('image/webp', 0.85)
    const [header, base64] = dataUrl.split(',')
    const mimeType = header?.match(/data:([^;]+)/)?.[1] || 'image/webp'
    return { dataUrl, base64, mimeType }
  } finally {
    prevBmp.close?.()
    currBmp.close?.()
  }
}

function requestDeleteConfirmation(deleteActions) {
  const modal = el('delete-modal')
  const list = el('delete-modal-list')
  list.textContent = ''
  const items = Array.isArray(deleteActions) ? deleteActions : []
  for (const act of items) {
    const row = document.createElement('div')
    row.className = 'snippet-row'
    const ids = Array.isArray(act.layerIds) ? act.layerIds.join(', ') : act.layerId || ''
    row.textContent = `Layers [${ids}] — ${act.reason || 'Cleanup proposed by AGY'}`
    list.appendChild(row)
  }
  modal.classList.remove('hidden')
  return new Promise((resolve) => {
    const cleanup = (result) => {
      modal.classList.add('hidden')
      el('delete-confirm-btn').onclick = null
      el('delete-cancel-btn').onclick = null
      resolve(result)
    }
    el('delete-confirm-btn').onclick = () => cleanup(true)
    el('delete-cancel-btn').onclick = () => cleanup(false)
  })
}

async function bridgeFetch(path, init = {}) {
  return fetch(`${BRIDGE_ORIGIN}${path}`, init)
}

// Removed old loadConfigAndModels (moved to Translation Target & Proxy Controls block)

function renderCastList() {
  const list = el('cast-list')
  list.textContent = ''
  const cast = state.seriesBundle?.cast ?? []
  if (cast.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'muted'
    empty.textContent = 'No characters in series memory yet. Run Prepare Page to auto-discover cast.'
    list.appendChild(empty)
    return
  }

  for (const ch of cast) {
    const card = document.createElement('div')
    card.className = 'cast-item'

    const pWrap = document.createElement('div')
    pWrap.className = 'portrait-wrap'
    const img = document.createElement('img')
    img.className = 'portrait-img'
    img.alt = ch.displayName || ch.id
    if (ch.portraitPath && state.seriesSlug) {
      img.src = `${BRIDGE_ORIGIN}/api/series/${encodeURIComponent(state.seriesSlug)}/characters/${encodeURIComponent(ch.id)}/portrait?t=${encodeURIComponent(ch.updatedAt || '')}`
    }
    const uploadLabel = document.createElement('label')
    uploadLabel.className = 'btn sm'
    uploadLabel.style.textAlign = 'center'
    uploadLabel.style.cursor = 'pointer'
    uploadLabel.textContent = ch.portraitSource === 'manual' ? 'Manual' : 'Replace'
    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/png,image/webp,image/jpeg'
    fileInput.style.display = 'none'
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0]
      if (!file || !state.seriesSlug) return
      const buf = await file.arrayBuffer()
      const base64 = bytesToBase64(new Uint8Array(buf))
      await bridgeFetch(
        `/api/series/${encodeURIComponent(state.seriesSlug)}/characters/${encodeURIComponent(ch.id)}/portrait`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64, mimeType: file.type || 'image/webp', source: 'manual' }),
        },
      )
      await refreshSeriesBundle()
    })
    uploadLabel.appendChild(fileInput)
    pWrap.appendChild(img)
    pWrap.appendChild(uploadLabel)

    const fields = document.createElement('div')
    fields.className = 'cast-fields'

    const titleRow = document.createElement('div')
    titleRow.className = 'row'
    const nameInput = document.createElement('input')
    nameInput.value = ch.displayName || ''
    nameInput.placeholder = 'Display name'
    const genderSel = document.createElement('select')
    for (const g of ['unspecified', 'female', 'male', 'non_binary']) {
      const o = document.createElement('option')
      o.value = g
      o.textContent = g
      genderSel.appendChild(o)
    }
    genderSel.value = ch.gender || 'unspecified'
    titleRow.appendChild(nameInput)
    titleRow.appendChild(genderSel)

    const metaRow = document.createElement('div')
    metaRow.className = 'row'
    const fpInput = document.createElement('input')
    fpInput.value = ch.firstPerson || ''
    fpInput.placeholder = '1st person (ผม/ฉัน)'
    const spInput = document.createElement('input')
    spInput.value = ch.secondPerson || ''
    spInput.placeholder = '2nd person (คุณ/นาย)'
    const toneInput = document.createElement('input')
    toneInput.value = ch.tone || ''
    toneInput.placeholder = 'Tone / speech style'
    metaRow.appendChild(fpInput)
    metaRow.appendChild(spInput)
    metaRow.appendChild(toneInput)

    const btnRow = document.createElement('div')
    btnRow.className = 'row'
    const saveBtn = document.createElement('button')
    saveBtn.type = 'button'
    saveBtn.className = 'btn sm'
    saveBtn.textContent = 'Save'
    saveBtn.onclick = async () => {
      if (!state.seriesSlug) return
      await bridgeFetch(`/api/series/${encodeURIComponent(state.seriesSlug)}/characters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...ch,
          displayName: nameInput.value.trim() || ch.displayName,
          gender: genderSel.value,
          firstPerson: fpInput.value.trim() || null,
          secondPerson: spInput.value.trim() || null,
          tone: toneInput.value.trim() || null,
        }),
      })
      await refreshSeriesBundle()
    }
    btnRow.appendChild(saveBtn)

    if (ch.isUnnamedPlaceholder || cast.length > 1) {
      const mergeBtn = document.createElement('button')
      mergeBtn.type = 'button'
      mergeBtn.className = 'btn sm'
      mergeBtn.textContent = 'Merge'
      mergeBtn.onclick = () => openMergeModal(ch)
      btnRow.appendChild(mergeBtn)
    }

    fields.appendChild(titleRow)
    fields.appendChild(metaRow)
    fields.appendChild(btnRow)
    card.appendChild(pWrap)
    card.appendChild(fields)
    list.appendChild(card)
  }
}

function renderStoryAndLines() {
  const story = state.seriesBundle?.story
  el('story-synopsis-input').value = story?.rollingSynopsis ?? ''

  const beatsList = el('story-beats-list')
  beatsList.textContent = ''
  for (const b of (story?.recentBeats ?? []).slice().reverse()) {
    const row = document.createElement('div')
    row.className = 'snippet-row'
    row.textContent = `[${b.chapter || '-'} p.${b.pageLabel || '?'}] ${b.summary}`
    beatsList.appendChild(row)
  }

  const linesList = el('recent-lines-list')
  linesList.textContent = ''
  for (const ln of (story?.recentTranslatedLines ?? []).slice().reverse()) {
    const row = document.createElement('div')
    row.className = 'snippet-row'
    const prefix = ln.speakerName ? `${ln.speakerName}: ` : ''
    row.textContent = `${prefix}"${ln.source}" → "${ln.translation}"`
    linesList.appendChild(row)
  }
}

async function refreshSeriesBundle() {
  if (!state.seriesSlug) return
  const res = await bridgeFetch(`/api/series/${encodeURIComponent(state.seriesSlug)}`).catch(() => null)
  if (!res || !res.ok) return
  state.seriesBundle = await res.json()
  renderCastList()
  renderStoryAndLines()
}

// Removed old runPrepareScope (moved to Translation Target & Proxy Controls block)

function updateSelectedLayerBanner(page, selectedId) {
  const banner = el('selected-layer-banner')
  if (!banner) return
  const textLayers = (page?.layers ?? []).filter((l) => l.type === 'text')
  const idx = selectedId ? textLayers.findIndex((l) => l.id === selectedId) : -1
  if (idx >= 0) {
    const layer = textLayers[idx]
    const snippet = (layer.content?.source?.text || layer.content?.translation?.text || '').trim().slice(0, 42)
    banner.textContent = snippet ? `Selected: "${snippet}"` : `Selected: #${idx + 1} (${layer.id})`
    banner.classList.add('has-selection')
  } else {
    banner.textContent = 'No text box selected — click one on the page or pick below'
    banner.classList.remove('has-selection')
  }
}

function refreshMoveLayerSelect(page) {
  const sel = el('move-layer-select')
  if (!sel) return
  const prevValue = sel.value
  sel.textContent = ''
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = '-- Fallback: pick text box --'
  sel.appendChild(placeholder)
  const textLayers = (page?.layers ?? []).filter((l) => l.type === 'text')
  for (let i = 0; i < textLayers.length; i += 1) {
    const layer = textLayers[i]
    const opt = document.createElement('option')
    opt.value = layer.id
    const snippet = (layer.content?.source?.text || layer.content?.translation?.text || '').trim().slice(0, 28)
    opt.textContent = `#${i + 1} ${snippet || layer.id}`
    sel.appendChild(opt)
  }
  const hostSelected = state.selectedLayerIds.find((id) => textLayers.some((l) => l.id === id))
  if (hostSelected) {
    sel.value = hostSelected
  } else if (prevValue && textLayers.some((l) => l.id === prevValue)) {
    sel.value = prevValue
  }
  updateSelectedLayerBanner(page, sel.value || hostSelected || '')
}

async function syncHostSnapshot() {
  if (window.parent === window) return
  try {
    const project = await hostRpc.invoke('get_project')
    const page = await hostRpc.invoke('get_page')
    state.project = project
    state.page = page
    el('project-badge').textContent = project?.name || 'No Project'
    el('page-badge').textContent = page?.label ? `Page ${page.label}` : 'No Page'
    refreshMoveLayerSelect(page)

    if (project?.name) {
      const pages = await hostRpc.invoke('get_pages').catch(() => [])
      const glossary = await hostRpc.invoke('get_glossary').catch(() => null)
      const prefs = await hostRpc.invoke('get_preferences').catch(() => null)
      const res = await bridgeFetch('/api/context/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName: project.name,
          activePageId: page?.id ?? project.active_page ?? null,
          pages: page ? [page] : [],
          pageSummaries: pages,
          glossary,
          targetLanguage: prefs?.pipeline?.translation?.target_language ?? glossary?.targetLanguage ?? null,
        }),
      })
      if (res.ok) {
        const ctxJson = await res.json()
        if (ctxJson.seriesSlug) {
          state.seriesSlug = ctxJson.seriesSlug
          await refreshSeriesBundle()
        }
      }
      return
    }
  } catch {}

  try {
    const ctxRes = await bridgeFetch('/api/context/active')
    if (ctxRes.ok) {
      const ctx = await ctxRes.json()
      if (ctx?.projectName) {
        el('project-badge').textContent = ctx.projectName
        const active = (ctx.pages ?? []).find((p) => p.id === ctx.activePageId) ?? ctx.pages?.[0] ?? null
        if (active) {
          state.page = active
          el('page-badge').textContent = active.label ? `Page ${active.label}` : String(active.id)
          refreshMoveLayerSelect(active)
        }
      }
    }
  } catch {}
}

function openMergeModal(ch) {
  state.mergeSourceChar = ch
  el('merge-source-label').textContent = `From: ${ch.displayName || ch.id}`
  el('merge-display-name-input').value = ch.isUnnamedPlaceholder ? '' : ch.displayName || ''
  el('merge-source-name-input').value = ch.sourceNames?.[0] || ''
  const sel = el('merge-target-select')
  sel.textContent = ''
  const noneOpt = document.createElement('option')
  noneOpt.value = ''
  noneOpt.textContent = '-- Rename / Promote in place --'
  sel.appendChild(noneOpt)
  for (const other of state.seriesBundle?.cast ?? []) {
    if (other.id === ch.id) continue
    const opt = document.createElement('option')
    opt.value = other.id
    opt.textContent = other.displayName || other.id
    sel.appendChild(opt)
  }
  el('merge-modal').classList.remove('hidden')
}

async function runSeamRepair(scanChapter = false) {
  const pages = (await hostRpc.invoke('get_pages')) ?? []
  const curr = await hostRpc.invoke('get_page')
  if (!curr) return
  const idx = pages.findIndex((p) => p.id === curr.id)
  const pairs = []
  if (scanChapter) {
    const chapter = pages[idx]?.chapter ?? null
    const chapterPages = chapter ? pages.filter((p) => p.chapter === chapter) : pages
    for (let i = 1; i < chapterPages.length; i += 1) {
      pairs.push([chapterPages[i - 1], chapterPages[i]])
    }
  } else if (idx > 0) {
    pairs.push([pages[idx - 1], pages[idx]])
  }
  if (pairs.length === 0) {
    setProgress('No previous page to inspect seam')
    return
  }

  setProgress(`Inspecting ${pairs.length} seam(s)...`)
  const collectedRepairs = []
  let lastScannedPreviewUrl = null
  let firstRepairPreviewUrl = null
  const anchorId = curr.id

  for (const [prevSum, currSum] of pairs) {
    const prevSel = await hostRpc.invoke('select_page', { page: prevSum.id })
    const prevPage = prevSel?.page ?? (await hostRpc.invoke('get_page'))
    const currSel = await hostRpc.invoke('select_page', { page: currSum.id })
    const currPage = currSel?.page ?? (await hostRpc.invoke('get_page'))

    const prevEdge = (prevPage.layers ?? []).filter((l) => {
      if (l.type !== 'text') return false
      const b = layerBox(l)
      return b && b.y + b.h >= prevPage.size.height * 0.95
    })
    const currEdge = (currPage.layers ?? []).filter((l) => {
      if (l.type !== 'text') return false
      const b = layerBox(l)
      return b && b.y <= currPage.size.height * 0.05
    })
    if (scanChapter && prevEdge.length === 0 && currEdge.length === 0) continue

    const stitched = await buildZeroGapSeamImage(prevPage, currPage, prevEdge, currEdge)
    if (!stitched) continue
    lastScannedPreviewUrl = stitched.dataUrl

    const res = await bridgeFetch('/api/agy/repair-seam', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prevPageLabel: prevPage.label,
        currPageLabel: currPage.label,
        prevEdgeBubbles: prevEdge.map((l, i) => ({ index: i + 1, id: l.id, sourceText: l.content?.source?.text || '' })),
        currEdgeBubbles: currEdge.map((l, i) => ({ index: i + 1, id: l.id, sourceText: l.content?.source?.text || '' })),
        targetLanguage: 'th',
        imageBase64: stitched.base64,
        mimeType: stitched.mimeType,
        model: el('agy-model-select').value,
        thoughtLevel: el('agy-thought-select').value,
      }),
    })
    if (res.ok) {
      const json = await res.json()
      const repairs = json.repairs ?? []
      if (repairs.length > 0 && !firstRepairPreviewUrl) {
        firstRepairPreviewUrl = stitched.dataUrl
      }
      for (const item of repairs) {
        collectedRepairs.push({
          ...item,
          prevPageId: prevPage.id,
          currPageId: currPage.id,
          prevPageSize: prevPage.size,
          currPageSize: currPage.size,
        })
      }
    }
  }

  await hostRpc.invoke('select_page', { page: anchorId }).catch(() => undefined)
  state.pendingSeamRepair = collectedRepairs

  const card = el('seam-preview-card')
  const list = el('seam-repairs-list')
  list.textContent = ''
  const previewDataUrl = firstRepairPreviewUrl ?? lastScannedPreviewUrl
  if (previewDataUrl) el('seam-preview-img').src = previewDataUrl
  if (collectedRepairs.length === 0) {
    card.classList.add('hidden')
    setProgress('No split seam bubbles detected')
    return
  }
  for (const r of collectedRepairs) {
    const row = document.createElement('div')
    row.className = 'snippet-row'
    row.textContent = `[${r.keepOnPage}] "${r.mergedSourceText}" (${r.reason || 'seam merge'})`
    list.appendChild(row)
  }
  card.classList.remove('hidden')
  setProgress(`Found ${collectedRepairs.length} seam repair(s) ready to apply`)
}

async function applyPendingSeamRepairs() {
  const repairs = state.pendingSeamRepair ?? []
  if (repairs.length === 0) return
  let applyMod = null
  try {
    applyMod = await import('/seam-repair.mjs')
  } catch {}

  const byPair = new Map()
  for (const r of repairs) {
    const key = `${r.prevPageId}:${r.currPageId}`
    if (!byPair.has(key)) byPair.set(key, [])
    byPair.get(key).push(r)
  }

  for (const group of byPair.values()) {
    const first = group[0]
    if (applyMod?.applySeamRepairViaHost) {
      await applyMod.applySeamRepairViaHost({
        hostRpc,
        prevPageId: first.prevPageId,
        currPageId: first.currPageId,
        prevPageSize: first.prevPageSize,
        currPageSize: first.currPageSize,
        repairs: group,
        onRequireDeleteConfirmation: requestDeleteConfirmation,
      })
    } else {
      for (const r of group) {
        const winPageId = r.keepOnPage === 'prev' ? r.prevPageId : r.currPageId
        const winSize = r.keepOnPage === 'prev' ? r.prevPageSize : r.currPageSize
        await hostRpc.invoke('select_page', { page: winPageId })
        if (r.targetLayerId) {
          await hostRpc.invoke('set_source_text', { layer: r.targetLayerId, text: r.mergedSourceText })
        } else if (Array.isArray(r.targetFrameNormalized)) {
          const [nx, ny, nw, nh] = r.targetFrameNormalized
          const created = await hostRpc.invoke('add_text_box', {
            frame: {
              x: (nx / 1000) * winSize.width,
              y: (ny / 1000) * winSize.height,
              width: Math.max(24, (nw / 1000) * winSize.width),
              height: Math.max(24, (nh / 1000) * winSize.height),
              angle_degrees: 0,
            },
          })
          if (created?.layer) {
            await hostRpc.invoke('set_source_text', { layer: created.layer, text: r.mergedSourceText })
          }
        }
      }
      const deleteItems = group.flatMap((g) =>
        (g.removeLayerIds ?? []).map((rem) => ({
          pageId: rem.page === 'prev' ? g.prevPageId : g.currPageId,
          layerIds: [rem.layerId],
          reason: g.reason || 'Leftover split seam fragment',
        })),
      )
      if (deleteItems.length > 0 && (await requestDeleteConfirmation(deleteItems))) {
        for (const d of deleteItems) {
          await hostRpc.invoke('select_page', { page: d.pageId })
          await hostRpc.invoke('delete_layers', { layers: d.layerIds })
        }
      }
    }
  }
  await hostRpc.invoke('refresh_ui').catch(() => undefined)
  el('seam-preview-card').classList.add('hidden')
  state.pendingSeamRepair = null
  setProgress('Seam repairs applied')
}

// --- Translation Target & Proxy Controls ---
let prepareBusy = false

function syncRouteSelects(mode) {
  const normalized = mode || 'local-first'
  const tSel = el('translate-route-select')
  if (tSel) tSel.value = normalized
  const pSel = el('proxy-route-select')
  if (pSel) pSel.value = normalized
  const localRow = el('koharu-local-row')
  if (localRow) localRow.classList.toggle('hidden', normalized !== 'koharu-local')
  const summaryEl = el('proxy-koharu-local-summary')
  if (summaryEl) {
    const isKoharuLocal = normalized === 'koharu-local'
    summaryEl.classList.toggle('hidden', !isKoharuLocal)
    if (isKoharuLocal) {
      const sel = el('koharu-local-model-select')
      const parsed = parseKoharuModelOption(sel?.value)
      const modelName = parsed.model || state.bridgeConfig?.koharuLocalModel || ''
      const quant = parsed.quantization || state.bridgeConfig?.koharuLocalQuantization || ''
      const label = modelName ? (quant ? `${modelName} (${quant})` : modelName) : 'not selected'
      summaryEl.textContent = `Active Koharu Local GGUF: ${label}`
    } else {
      summaryEl.textContent = ''
    }
  }
  const upstreamFields = el('proxy-upstream-fields')
  if (upstreamFields) {
    if (!upstreamFields.style) upstreamFields.style = {}
    upstreamFields.style.opacity = normalized === 'koharu-local' ? '0.55' : ''
  }
}

function parseKoharuModelOption(raw) {
  const str = String(raw || '').trim()
  if (!str) return { model: '', quantization: '' }
  const idx = str.indexOf('::')
  if (idx < 0) return { model: str, quantization: '' }
  return {
    model: str.slice(0, idx),
    quantization: str.slice(idx + 2),
  }
}

function extractDownloadedKoharuLocalEntries(rawModels) {
  const localModels = (Array.isArray(rawModels) ? rawModels : []).filter(
    (m) => m?.provider === 'local' && Array.isArray(m.quantizations) && m.quantizations.some((q) => q?.downloaded === true),
  )
  const entries = []
  for (const m of localModels) {
    const modelId = m.model || m.id || ''
    if (!modelId) continue
    for (const q of m.quantizations) {
      if (q?.downloaded !== true || !q?.id) continue
      entries.push({
        model: modelId,
        quantization: q.id,
        value: `${modelId}::${q.id}`,
        label: `${m.name || modelId} (${q.name || q.id})`,
      })
    }
  }
  return entries
}

async function populateKoharuLocalModels() {
  const sel = el('koharu-local-model-select')
  if (!sel) return
  const rawModels = await hostRpc.invoke('get_translation_models').catch(() => [])
  const entries = extractDownloadedKoharuLocalEntries(rawModels)

  sel.textContent = ''
  for (const entry of entries) {
    const opt = document.createElement('option')
    opt.value = entry.value
    opt.textContent = entry.label
    sel.appendChild(opt)
  }

  if (entries.length === 0) {
    const emptyOpt = document.createElement('option')
    emptyOpt.value = ''
    emptyOpt.textContent = '-- No downloaded Koharu local GGUF --'
    sel.appendChild(emptyOpt)
    sel.value = ''
    return
  }

  const cfgModel = state.bridgeConfig?.koharuLocalModel
  const cfgQuant = state.bridgeConfig?.koharuLocalQuantization
  const preferred = cfgModel && cfgQuant ? `${cfgModel}::${cfgQuant}` : null
  const matched = preferred && entries.some((e) => e.value === preferred)
    ? preferred
    : cfgModel
      ? entries.find((e) => e.model === cfgModel)?.value
      : null
  sel.value = matched || entries[0].value
}

let proxyStatusSeq = 0

async function refreshProxyStatus(options = {}) {
  const seq = ++proxyStatusSeq
  const autoFill = Boolean(options?.autoFill)
  const statusEl = el('proxy-upstream-status')
  const datalist = el('local-model-datalist')
  const chipsEl = el('local-model-chips')
  const hintEl = el('local-detect-hint')
  const detectBtn = el('detect-local-btn')
  const localUrlInput = el('local-url-input')
  const colabUrlInput = el('colab-url-input')
  const localModelInput = el('local-model-input')
  const prevBtnText = detectBtn?.textContent || 'Detect'
  if (detectBtn) {
    detectBtn.disabled = true
    detectBtn.textContent = 'Detecting...'
  }
  try {
    const params = new URLSearchParams()
    const typedLocalUrl = typeof localUrlInput?.value === 'string' ? localUrlInput.value.trim() : ''
    if (typedLocalUrl) {
      params.set('localBaseUrl', typedLocalUrl)
    }
    const typedColabUrl = typeof colabUrlInput?.value === 'string' ? colabUrlInput.value.trim() : ''
    if (typedColabUrl) {
      params.set('colabBaseUrl', typedColabUrl)
    }
    const query = params.toString()
    const res = await bridgeFetch(query ? `/api/proxy/status?${query}` : '/api/proxy/status')
    if (seq !== proxyStatusSeq) return null
    if (!res.ok) {
      if (statusEl) statusEl.textContent = `Upstream status unavailable (HTTP ${res.status})`
      return null
    }
    const status = await res.json()
    if (seq !== proxyStatusSeq) return null
    const models = Array.isArray(status?.local?.models) ? status.local.models : []
    if (datalist) {
      datalist.textContent = ''
      for (const modelName of models) {
        const opt = document.createElement('option')
        opt.value = modelName
        datalist.appendChild(opt)
      }
    }
    if (chipsEl) {
      chipsEl.textContent = ''
      if (models.length > 0) {
        chipsEl.classList.remove('hidden')
        for (const modelName of models.slice(0, 8)) {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'chat-chip'
          btn.textContent = modelName
          btn.addEventListener('click', () => {
            if (localModelInput) localModelInput.value = modelName
            if (hintEl) {
              hintEl.textContent = 'Model selected — click Save Bridge Config to persist.'
              hintEl.classList.remove('hidden')
            }
          })
          chipsEl.appendChild(btn)
        }
      } else {
        chipsEl.classList.add('hidden')
      }
    }
    let autoFilledModel = false
    if (autoFill && localModelInput && models.length > 0) {
      const currentVal = typeof localModelInput.value === 'string' ? localModelInput.value.trim() : ''
      if (!currentVal || !models.includes(currentVal)) {
        localModelInput.value = models[0]
        autoFilledModel = true
      }
    }
    if (hintEl) {
      hintEl.textContent = ''
      if (status?.local?.reachable === false) {
        const rawModels = await hostRpc.invoke('get_translation_models').catch(() => [])
        if (seq !== proxyStatusSeq) return null
        const downloaded = extractDownloadedKoharuLocalEntries(rawModels)
        hintEl.classList.remove('hidden')
        const msg = document.createElement('div')
        if (downloaded.length > 0) {
          msg.textContent = 'Local LLM is offline. Switch to Koharu built-in GGUF:'
          hintEl.appendChild(msg)
          const useBtn = document.createElement('button')
          useBtn.id = 'detect-use-koharu-local-btn'
          useBtn.type = 'button'
          useBtn.className = 'btn sm'
          useBtn.textContent = `Use Koharu Local (${downloaded[0].model})`
          useBtn.addEventListener('click', () => {
            applyTranslationRouteChange('koharu-local')
              .then(() => {
                hintEl.classList.add('hidden')
                hintEl.textContent = ''
              })
              .catch((err) => {
                if (el('proxy-status-text')) el('proxy-status-text').textContent = `Switch failed: ${err.message}`
              })
          })
          hintEl.appendChild(useBtn)
        } else {
          msg.textContent = 'Local LLM is offline. Start Ollama/LM Studio or download a GGUF model in Koharu.'
          hintEl.appendChild(msg)
        }
      } else if (autoFilledModel) {
        hintEl.textContent = 'Model filled — click Save Bridge Config to persist.'
        hintEl.classList.remove('hidden')
      } else {
        hintEl.classList.add('hidden')
      }
    }
    if (statusEl) {
      let localLabel
      if (status?.local?.reachable) {
        localLabel = models.length > 0
          ? `Local online: ${models.slice(0, 3).join(', ')}${models.length > 3 ? ` (+${models.length - 3})` : ''}`
          : 'Local online (0 models loaded)'
      } else {
        const reason = status?.local?.error ? ` (${status.local.error})` : ''
        localLabel = `Local offline${reason} - หากใช้ GGUF ใน Koharu ให้เลือก Koharu Local (GGUF)`
      }
      const colabLabel = status?.colab?.reachable ? 'Colab online' : 'Colab offline'
      statusEl.textContent = `${localLabel} | ${colabLabel}`
    }
    return status
  } catch (err) {
    if (seq !== proxyStatusSeq) return null
    if (statusEl) statusEl.textContent = `Upstream check failed: ${err?.message || err}`
    return null
  } finally {
    if (detectBtn && seq === proxyStatusSeq) {
      detectBtn.disabled = false
      detectBtn.textContent = prevBtnText
    }
  }
}

async function loadConfigAndModels() {
  try {
    const [healthRes, cfgRes] = await Promise.all([bridgeFetch('/health'), bridgeFetch('/api/config')])
    if (healthRes.ok) {
      setStatus('Bridge Online', false)
    }
    if (cfgRes.ok) {
      const cfg = await cfgRes.json()
      state.bridgeConfig = cfg
      const mode = cfg.translationRouteMode || 'local-first'
      syncRouteSelects(mode)
      if (el('local-url-input')) el('local-url-input').value = cfg.localBaseUrl || ''
      if (el('local-model-input')) el('local-model-input').value = cfg.localModelAlias || ''
      if (el('colab-url-input')) el('colab-url-input').value = cfg.colabBaseUrl || ''
      if (el('colab-model-input')) el('colab-model-input').value = cfg.colabModelAlias || ''
      if (el('colab-directive-input')) el('colab-directive-input').value = cfg.colabSystemDirective || ''
      if (cfg.agyDefaultThoughtLevel && el('agy-thought-select')) {
        el('agy-thought-select').value = cfg.agyDefaultThoughtLevel
      }
      if (cfg.agyDefaultModel && el('agy-model-select')) {
        const sel = el('agy-model-select')
        if (![...sel.options].some((o) => o.value === cfg.agyDefaultModel)) {
          const opt = document.createElement('option')
          opt.value = cfg.agyDefaultModel
          opt.textContent = cfg.agyDefaultModel
          sel.appendChild(opt)
        }
        sel.value = cfg.agyDefaultModel
      }
    }
  } catch {
    setStatus('Bridge Offline', true)
  }

  try {
    const modRes = await bridgeFetch('/api/agy/models')
    if (modRes.ok) {
      const data = await modRes.json()
      const sel = el('agy-model-select')
      if (sel) {
        const prevVal = sel.value
        if (Array.isArray(data.models) && data.models.length > 0) {
          sel.textContent = ''
          for (const m of data.models) {
            const opt = document.createElement('option')
            opt.value = m.id
            opt.textContent = m.name || m.id
            sel.appendChild(opt)
          }
          if ([...sel.options].some((o) => o.value === prevVal)) sel.value = prevVal
        }
      }
    }
  } catch {}

  await Promise.all([
    populateKoharuLocalModels().catch(() => undefined),
    refreshProxyStatus().catch(() => undefined),
  ])
}

async function applyTranslationRouteChange(mode) {
  const normalized = mode || 'local-first'
  const prevCfg = state.bridgeConfig ? { ...state.bridgeConfig } : null
  const prevMode = prevCfg?.translationRouteMode || 'local-first'
  const nextCfg = {
    ...(state.bridgeConfig ?? {}),
    translationRouteMode: normalized,
  }
  syncRouteSelects(normalized)

  if (normalized === 'koharu-local') {
    const sel = el('koharu-local-model-select')
    if (sel && !sel.value) {
      await populateKoharuLocalModels().catch(() => undefined)
    }
    const parsed = parseKoharuModelOption(sel?.value)
    if (parsed.model) {
      nextCfg.koharuLocalModel = parsed.model
      nextCfg.koharuLocalQuantization = parsed.quantization
    }
  }

  try {
    await syncTranslationTargetViaHost({
      hostRpc,
      config: nextCfg,
      bridgeOrigin: BRIDGE_ORIGIN,
    })
  } catch (err) {
    state.bridgeConfig = prevCfg
    syncRouteSelects(prevMode)
    throw err
  }

  state.bridgeConfig = nextCfg
  el('proxy-offline-fallback-row')?.classList.add('hidden')

  let res
  try {
    res = await bridgeFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        translationRouteMode: normalized,
        ...(nextCfg.koharuLocalModel ? { koharuLocalModel: nextCfg.koharuLocalModel } : {}),
        ...(nextCfg.koharuLocalQuantization ? { koharuLocalQuantization: nextCfg.koharuLocalQuantization } : {}),
      }),
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      const details = [errData.error, errData.message].filter(Boolean).join(': ')
      throw new Error(details || `Failed to save config (HTTP ${res.status})`)
    }
  } catch (err) {
    state.bridgeConfig = prevCfg
    syncRouteSelects(prevMode)
    if (prevCfg) {
      await syncTranslationTargetViaHost({
        hostRpc,
        config: prevCfg,
        bridgeOrigin: BRIDGE_ORIGIN,
      }).catch(() => undefined)
    }
    throw err
  }
  const saved = await res.json().catch(() => null)
  if (saved && typeof saved === 'object') state.bridgeConfig = saved

  if (el('proxy-status-text')) {
    el('proxy-status-text').textContent = `Translation target: ${normalized}`
  }
}

async function applyKoharuLocalSelection() {
  const prevCfg = state.bridgeConfig ? { ...state.bridgeConfig } : null
  const prevMode = prevCfg?.translationRouteMode || 'local-first'
  const sel = el('koharu-local-model-select')
  const prevModelValue =
    prevCfg?.koharuLocalModel && prevCfg?.koharuLocalQuantization
      ? `${prevCfg.koharuLocalModel}::${prevCfg.koharuLocalQuantization}`
      : prevCfg?.koharuLocalModel || ''
  const parsed = parseKoharuModelOption(sel?.value)
  const nextCfg = {
    ...(state.bridgeConfig ?? {}),
    translationRouteMode: 'koharu-local',
    koharuLocalModel: parsed.model || undefined,
    koharuLocalQuantization: parsed.quantization || undefined,
  }
  const restoreSelectionUi = () => {
    state.bridgeConfig = prevCfg
    syncRouteSelects(prevMode)
    if (sel && prevModelValue && [...(sel.options ?? [])].some((o) => o.value === prevModelValue)) {
      sel.value = prevModelValue
    }
  }

  syncRouteSelects('koharu-local')
  try {
    await syncTranslationTargetViaHost({
      hostRpc,
      config: nextCfg,
      bridgeOrigin: BRIDGE_ORIGIN,
    })
  } catch (err) {
    restoreSelectionUi()
    throw err
  }

  let res
  try {
    res = await bridgeFetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        translationRouteMode: 'koharu-local',
        koharuLocalModel: nextCfg.koharuLocalModel ?? '',
        koharuLocalQuantization: nextCfg.koharuLocalQuantization ?? '',
      }),
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      const details = [errData.error, errData.message].filter(Boolean).join(': ')
      throw new Error(details || `Failed to save config (HTTP ${res.status})`)
    }
  } catch (err) {
    restoreSelectionUi()
    if (prevCfg) {
      await syncTranslationTargetViaHost({
        hostRpc,
        config: prevCfg,
        bridgeOrigin: BRIDGE_ORIGIN,
      }).catch(() => undefined)
    }
    throw err
  }

  state.bridgeConfig = nextCfg
  el('proxy-offline-fallback-row')?.classList.add('hidden')
  const saved = await res.json().catch(() => null)
  if (saved && typeof saved === 'object') state.bridgeConfig = saved
}

async function wireKoharuOpenAiCompatible() {
  await syncTranslationTargetViaHost({
    hostRpc,
    config: state.bridgeConfig ?? {},
    bridgeOrigin: BRIDGE_ORIGIN,
  })
  const mode = state.bridgeConfig?.translationRouteMode || 'local-first'
  if (el('proxy-status-text')) {
    el('proxy-status-text').textContent =
      mode === 'koharu-local'
        ? 'Koharu wired to local GGUF'
        : `Koharu OpenAI-compatible wired to ${BRIDGE_ORIGIN}/v1`
  }
}

function applyLocalPreset(kind) {
  const url = kind === 'lmstudio' ? 'http://127.0.0.1:1234/v1' : 'http://127.0.0.1:11434/v1'
  const input = el('local-url-input')
  if (input) input.value = url
  if (el('proxy-status-text')) {
    el('proxy-status-text').textContent = `Preset applied: ${url}`
  }
}

async function saveProxyAndDirectorConfig() {
  const parsedKoharu = parseKoharuModelOption(el('koharu-local-model-select')?.value)
  const payload = {
    translationRouteMode:
      el('proxy-route-select')?.value ||
      el('translate-route-select')?.value ||
      state.bridgeConfig?.translationRouteMode ||
      'local-first',
    localBaseUrl: el('local-url-input')?.value.trim() || '',
    localModelAlias: el('local-model-input')?.value.trim() || '',
    colabBaseUrl: el('colab-url-input')?.value.trim() || '',
    colabModelAlias: el('colab-model-input')?.value.trim() || '',
    colabSystemDirective: el('colab-directive-input')?.value ?? '',
    koharuLocalModel: parsedKoharu.model || state.bridgeConfig?.koharuLocalModel || '',
    koharuLocalQuantization: parsedKoharu.quantization || state.bridgeConfig?.koharuLocalQuantization || '',
    agyDefaultModel: el('agy-model-select')?.value || '',
    agyDefaultThoughtLevel: el('agy-thought-select')?.value || '',
  }

  const res = await bridgeFetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  const statusEl = el('proxy-status-text')
  if (!res.ok) {
    const details = [data.error, data.message].filter(Boolean).join(': ')
    if (statusEl) statusEl.textContent = details || `Config error: ${res.status}`
    return null
  }
  state.bridgeConfig = data
  syncRouteSelects(data.translationRouteMode || payload.translationRouteMode)
  if (statusEl) statusEl.textContent = 'Config saved'
  try {
    await syncTranslationTargetViaHost({
      hostRpc,
      config: data,
      bridgeOrigin: BRIDGE_ORIGIN,
    })
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Config saved (Koharu host offline: ${err?.message || err})`
    }
  }
  await refreshProxyStatus()
  return data
}

async function runPrepareScope(pageIds, withTranslate = false) {
  if (prepareBusy) {
    throw new Error('Another AGY preparation job is already running')
  }
  prepareBusy = true
  el('proxy-offline-fallback-row')?.classList.add('hidden')
  try {
    const model = el('agy-model-select')?.value || 'gemini-3.8-flash'
    const thoughtLevel = el('agy-thought-select')?.value || 'low'
    setProgress(withTranslate ? 'Preparing & translating...' : 'Preparing pages...')

    if (withTranslate) {
      if (!state.bridgeConfig) {
        let cfgRes
        try {
          cfgRes = await bridgeFetch('/api/config')
        } catch (err) {
          throw new Error(`Failed to load bridge config before translation: ${err?.message || err}`)
        }
        if (!cfgRes?.ok) {
          throw new Error(`Failed to load bridge config before translation (HTTP ${cfgRes?.status ?? 'unknown'})`)
        }
        const loadedCfg = await cfgRes.json().catch(() => null)
        if (!loadedCfg || typeof loadedCfg !== 'object') {
          throw new Error('Failed to parse bridge config before translation')
        }
        state.bridgeConfig = loadedCfg
      }
      const out = await prepareAndTranslateViaHost({
        hostRpc,
        bridgeFetch,
        pageIds,
        model,
        thoughtLevel,
        seriesSlug: state.seriesSlug,
        bridgeConfig: state.bridgeConfig,
        bridgeOrigin: BRIDGE_ORIGIN,
        getPageImagePayload: (pid, page) => buildAnnotatedPagePayload(pid, page),
        cropPortraitFn: (box, ch, realId, targetPageId) =>
          cropPortraitFromPage(targetPageId ?? state.page?.id ?? pageIds[0], box),
        onProgress: (p) => setProgress(`Page ${p.pageId}: ${p.status}${p.visionFallback ? ' (text fallback)' : ''}`),
        onRequireDeleteConfirmation: requestDeleteConfirmation,
      })
      setProgress(`Done: prepared ${out.preparedPageIds.length}, skipped ${out.skippedPageIds.length}, translation started`)
    } else {
      const anchorProj = await hostRpc.invoke('get_project')
      const anchorId = anchorProj?.active_page ?? null
      const fonts = await hostRpc.invoke('get_fonts')
      let prepared = 0
      let skipped = 0
      for (const pid of pageIds) {
        const sel = await hostRpc.invoke('select_page', { page: pid })
        const page = sel?.page ?? (await hostRpc.invoke('get_page'))
        if (!page || shouldSkipAutoPreparePage(page)) {
          skipped += 1
          continue
        }
        const glossary = await hostRpc.invoke('get_glossary')
        const pageImage = await buildAnnotatedPagePayload(pid, page)
        const res = await bridgeFetch('/api/agy/prepare-page', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectName: anchorProj?.name ?? '',
            seriesSlug: state.seriesSlug,
            page,
            pageImage,
            glossary,
            availableFonts: fonts,
            model,
            thoughtLevel,
          }),
        })
        if (!res.ok) throw new Error(`Prepare failed (${res.status})`)
        const data = await res.json()
        state.seriesSlug = data.seriesSlug ?? state.seriesSlug
        await executeAgyResponse({
          hostRpc,
          pageId: pid,
          response: data.response,
          availableFonts: fonts,
          cropPortraitFn: (box) => cropPortraitFromPage(pid, box),
          bridgeFetch,
          seriesSlug: state.seriesSlug,
          page,
          onRequireDeleteConfirmation: requestDeleteConfirmation,
        })
        prepared += 1
        setProgress(`Prepared ${prepared}/${pageIds.length} (skipped ${skipped})`)
      }
      if (anchorId) await hostRpc.invoke('select_page', { page: anchorId }).catch(() => undefined)
      setProgress(`Completed: prepared ${prepared}, skipped ${skipped}`)
    }
    await syncHostSnapshot()
  } catch (err) {
    if (err?.code === 'NO_REACHABLE_UPSTREAM') {
      el('proxy-offline-fallback-row')?.classList.remove('hidden')
      setProgress(err.message)
    }
    throw err
  } finally {
    prepareBusy = false
  }
}
// --- End Translation Target & Proxy Controls ---

// Tab switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn))
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `tab-${target}`))
  })
})

el('theme-toggle-btn').addEventListener('click', () => {
  const root = document.documentElement
  const cur = root.getAttribute('data-theme')
  root.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark')
})

el('refresh-all-btn').addEventListener('click', () => {
  loadConfigAndModels()
  syncHostSnapshot()
})
el('reload-series-btn').addEventListener('click', refreshSeriesBundle)

function getDirectorScope() {
  return el('director-scope-select')?.value === 'page' ? 'page' : 'chapter'
}

function setDirectorScope(scope) {
  const normalized = scope === 'page' ? 'page' : 'chapter'
  const sel = el('director-scope-select')
  if (sel) sel.value = normalized
  document.querySelectorAll('.scope-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scope === normalized)
  })
}

async function getChapterPageIds() {
  const pages = (await hostRpc.invoke('get_pages')) ?? []
  const active = state.page ?? (await hostRpc.invoke('get_page'))
  const chapter = pages.find((p) => p.id === active?.id)?.chapter ?? null
  return (chapter ? pages.filter((p) => p.chapter === chapter) : pages).map((p) => p.id)
}

document.querySelectorAll('.scope-btn').forEach((btn) => {
  btn.addEventListener('click', () => setDirectorScope(btn.dataset.scope))
})

el('director-scope-select')?.addEventListener('change', (e) => {
  setDirectorScope(e.target.value)
})

el('prepare-tag-only-btn')?.addEventListener('click', () => {
  const targetId = getDirectorScope() === 'page' ? 'prepare-page-btn' : 'prepare-chapter-btn'
  el(targetId)?.click()
})

el('prepare-page-btn').addEventListener('click', async () => {
  try {
    const page = state.page ?? (await hostRpc.invoke('get_page'))
    if (!page) return setProgress('No active page open')
    await runPrepareScope([page.id], false)
  } catch (err) {
    setProgress(`Error: ${err.message}`)
  }
})

el('prepare-chapter-btn').addEventListener('click', async () => {
  try {
    const ids = await getChapterPageIds()
    await runPrepareScope(ids, false)
  } catch (err) {
    setProgress(`Error: ${err.message}`)
  }
})

el('prepare-translate-btn').addEventListener('click', async () => {
  try {
    if (getDirectorScope() === 'page') {
      const page = state.page ?? (await hostRpc.invoke('get_page'))
      if (!page) return setProgress('No active page open')
      await runPrepareScope([page.id], true)
      return
    }
    const ids = await getChapterPageIds()
    await runPrepareScope(ids, true)
  } catch (err) {
    setProgress(`Error: ${err.message}`)
  }
})

el('move-layer-select')?.addEventListener('change', (e) => {
  const chosenId = e.target.value || ''
  state.selectedLayerIds = chosenId ? [chosenId] : []
  updateSelectedLayerBanner(state.page, chosenId)
})

document.querySelectorAll('.chat-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const input = el('command-input')
    if (!input) return
    input.value = chip.dataset.prompt || chip.textContent.trim()
    input.focus()
  })
})

el('fix-seam-btn').addEventListener('click', () => runSeamRepair(false).catch((e) => setProgress(`Error: ${e.message}`)))
el('scan-seams-btn').addEventListener('click', () => runSeamRepair(true).catch((e) => setProgress(`Error: ${e.message}`)))
el('apply-seam-btn').addEventListener('click', () => applyPendingSeamRepairs().catch((e) => setProgress(`Error: ${e.message}`)))

function resolveLayerIdsForMove() {
  const textLayerSet = new Set(
    (state.page?.layers ?? []).filter((l) => l.type === 'text').map((l) => l.id),
  )
  const validSelected = (state.selectedLayerIds ?? []).filter((id) =>
    textLayerSet.size > 0 ? textLayerSet.has(id) : Boolean(id),
  )
  if (validSelected.length > 0) return validSelected
  const picked = el('move-layer-select')?.value
  return picked ? [picked] : []
}

el('move-prev-btn').addEventListener('click', () => {
  const layerIds = resolveLayerIdsForMove()
  if (layerIds.length === 0) {
    setProgress('Select a text box first before moving to prev page')
    return
  }
  moveSelectedTextToAdjacentPageViaHost({
    hostRpc,
    direction: 'prev',
    selectedLayerIds: layerIds,
  })
    .then((r) => {
      setProgress(`Moved ${r.createdLayerIds.length} text layer(s) to prev page`)
      return syncHostSnapshot()
    })
    .catch((e) => setProgress(`Move failed: ${e.message}`))
})

el('move-next-btn').addEventListener('click', () => {
  const layerIds = resolveLayerIdsForMove()
  if (layerIds.length === 0) {
    setProgress('Select a text box first before moving to next page')
    return
  }
  moveSelectedTextToAdjacentPageViaHost({
    hostRpc,
    direction: 'next',
    selectedLayerIds: layerIds,
  })
    .then((r) => {
      setProgress(`Moved ${r.createdLayerIds.length} text layer(s) to next page`)
      return syncHostSnapshot()
    })
    .catch((e) => setProgress(`Move failed: ${e.message}`))
})

el('send-command-btn').addEventListener('click', async () => {
  const input = el('command-input')
  const instruction = input.value.trim()
  if (!instruction) return
  input.value = ''
  appendChatMessage('user', instruction)
  try {
    const page = state.page ?? (await hostRpc.invoke('get_page'))
    const fonts = await hostRpc.invoke('get_fonts')
    const glossary = await hostRpc.invoke('get_glossary')
    const pageImage = page ? await buildAnnotatedPagePayload(page.id, page) : null
    const res = await bridgeFetch('/api/agy/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectName: state.project?.name ?? '',
        seriesSlug: state.seriesSlug,
        instruction,
        page,
        pageImage,
        glossary,
        availableFonts: fonts,
        model: el('agy-model-select').value,
        thoughtLevel: el('agy-thought-select').value,
      }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    state.seriesSlug = data.seriesSlug ?? state.seriesSlug
    const summary = await executeAgyResponse({
      hostRpc,
      pageId: page?.id ?? null,
      response: data.response,
      availableFonts: fonts,
      cropPortraitFn: page ? (box) => cropPortraitFromPage(page.id, box) : null,
      bridgeFetch,
      seriesSlug: state.seriesSlug,
      page,
      onRequireDeleteConfirmation: requestDeleteConfirmation,
    })
    appendChatMessage(
      'assistant',
      `${data.response?.reply || 'Done'} (applied ${summary.appliedActions.length} action(s))`,
    )
    await syncHostSnapshot()
  } catch (err) {
    appendChatMessage('assistant', `Error: ${err.message}`)
  }
})

el('save-story-btn').addEventListener('click', async () => {
  if (!state.seriesSlug) return
  try {
    const res = await bridgeFetch(`/api/series/${encodeURIComponent(state.seriesSlug)}/story`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rollingSynopsis: el('story-synopsis-input').value }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    await refreshSeriesBundle()
    setProgress('Story log saved')
  } catch (err) {
    setProgress(`Save story failed: ${err.message}`)
  }
})

el('save-config-btn')?.addEventListener('click', () => {
  saveProxyAndDirectorConfig().catch((e) => {
    if (el('proxy-status-text')) el('proxy-status-text').textContent = `Config error: ${e.message}`
  })
})

el('wire-koharu-btn')?.addEventListener('click', () => {
  wireKoharuOpenAiCompatible().catch((e) => {
    if (el('proxy-status-text')) el('proxy-status-text').textContent = `Wire failed: ${e.message}`
  })
})

el('translate-route-select')?.addEventListener('change', (e) => {
  applyTranslationRouteChange(e.target.value).catch((err) => {
    setProgress(`Target switch failed: ${err.message}`)
  })
})

el('proxy-route-select')?.addEventListener('change', (e) => {
  applyTranslationRouteChange(e.target.value).catch((err) => {
    if (el('proxy-status-text')) el('proxy-status-text').textContent = `Target switch failed: ${err.message}`
  })
})

el('koharu-local-model-select')?.addEventListener('change', () => {
  applyKoharuLocalSelection().catch((err) => {
    setProgress(`Local model switch failed: ${err.message}`)
  })
})

el('switch-koharu-local-btn')?.addEventListener('click', () => {
  applyTranslationRouteChange('koharu-local')
    .then(() => setProgress('Switched to Koharu Local (GGUF)'))
    .catch((err) => setProgress(`Switch failed: ${err.message}`))
})

el('preset-ollama-btn')?.addEventListener('click', () => applyLocalPreset('ollama'))
el('preset-lmstudio-btn')?.addEventListener('click', () => applyLocalPreset('lmstudio'))
el('detect-local-btn')?.addEventListener('click', () => {
  refreshProxyStatus({ autoFill: true }).catch(() => undefined)
})

el('merge-cancel-btn').addEventListener('click', () => el('merge-modal').classList.add('hidden'))
el('merge-confirm-btn').addEventListener('click', async () => {
  if (!state.mergeSourceChar || !state.seriesSlug) return
  try {
    const targetId = el('merge-target-select').value || undefined
    const resolvedDisplayName = el('merge-display-name-input').value.trim() || undefined
    const resolvedSourceName = el('merge-source-name-input').value.trim() || null
    const pages = await hostRpc.invoke('get_pages').catch(() => [])
    await mergeCharacterViaHost({
      hostRpc,
      bridgeFetch,
      seriesSlug: state.seriesSlug,
      pages,
      fromCharacterId: state.mergeSourceChar.id,
      intoCharacterId: targetId,
      resolvedSourceName,
      resolvedDisplayName,
    })
    el('merge-modal').classList.add('hidden')
    await syncHostSnapshot()
    setProgress('Character merged')
  } catch (err) {
    setProgress(`Merge failed: ${err.message}`)
  }
})

let sourcesBusy = false

function buildSourcesSearchPath(query, lang) {
  const params = new URLSearchParams()
  params.set('q', String(query || '').trim())
  if (lang && lang !== 'all') {
    params.set('lang', lang)
  }
  return `/api/sources/search?${params.toString()}`
}

function formatSourceChapterLabel(ch, index) {
  const num = ch?.number !== undefined && ch?.number !== null && String(ch.number).trim() !== ''
    ? `Ch. ${ch.number}`
    : `Chapter ${index + 1}`
  const title = ch?.title ? String(ch.title).trim() : ''
  if (!title) return num
  if (title.toLowerCase().includes(num.toLowerCase())) return title
  return `${num} — ${title}`
}

async function assignChaptersToImportedPages(invokeFn, pages, chapters) {
  if (!Array.isArray(pages) || pages.length === 0 || !Array.isArray(chapters) || chapters.length === 0) {
    return
  }
  let pageOffset = 0
  for (const ch of chapters) {
    const count = Math.max(0, Number(ch?.pageCount) || 0)
    const label = ch?.label || ch?.title || ''
    for (let i = 0; i < count && pageOffset < pages.length; i += 1) {
      const page = pages[pageOffset]
      pageOffset += 1
      if (page?.id && label) {
        await invokeFn('set_page_chapter', { page: page.id, chapter: label }).catch(() => {})
      }
    }
  }
}

function setSourceStatus(text, tone = 'muted') {
  const statusEl = el('source-status-text')
  if (!statusEl) return
  statusEl.textContent = text
  statusEl.classList.remove('source-status-ok', 'source-status-error')
  if (tone === 'ok') statusEl.classList.add('source-status-ok')
  else if (tone === 'error') statusEl.classList.add('source-status-error')
}

function setSourcesBusy(busy, statusText = null, tone = 'muted') {
  sourcesBusy = Boolean(busy)
  const buttonIds = [
    'source-search-btn',
    'source-inspect-btn',
    'source-select-all-btn',
    'source-clear-btn',
    'source-download-import-btn',
  ]
  for (const id of buttonIds) {
    const btn = el(id)
    if (btn) btn.disabled = sourcesBusy
  }
  if (statusText !== null) {
    setSourceStatus(statusText, tone)
  }
}

function getSelectedSourceChapters() {
  const list = el('source-chapter-list')
  if (!list) return []
  const checkboxes = [...list.querySelectorAll('.source-chapter-checkbox')]
  const selected = []
  for (const cb of checkboxes) {
    if (!cb.checked) continue
    const idx = Number(cb.dataset.chapterIndex)
    const ch = Number.isInteger(idx) ? state.sourceChapters[idx] : null
    if (ch) selected.push(ch)
  }
  return selected
}

function renderSourceSearchResults(results) {
  const container = el('source-search-results')
  if (!container) return
  container.textContent = ''
  const items = Array.isArray(results) ? results : []
  if (items.length === 0) {
    container.classList.add('hidden')
    return
  }
  container.classList.remove('hidden')
  for (const item of items) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'source-result-item'

    if (item.coverUrl) {
      const img = document.createElement('img')
      img.className = 'source-result-thumb'
      img.src = item.coverUrl
      img.alt = item.title || 'Cover'
      img.loading = 'lazy'
      img.onerror = () => img.remove()
      btn.appendChild(img)
    }

    const meta = document.createElement('div')
    meta.className = 'source-result-meta'
    const titleEl = document.createElement('div')
    titleEl.className = 'source-result-title'
    titleEl.textContent = item.title || item.url || 'Untitled'
    meta.appendChild(titleEl)

    if (item.description) {
      const descEl = document.createElement('div')
      descEl.className = 'source-result-desc'
      descEl.textContent = item.description
      meta.appendChild(descEl)
    }
    btn.appendChild(meta)

    btn.addEventListener('click', () => {
      if (sourcesBusy) return
      const input = el('source-url-or-query')
      if (input && item.url) input.value = item.url
      if (item.url) {
        inspectSourceUrl(item.url)
      }
    })
    container.appendChild(btn)
  }
}

function renderSourceChapters(chapters, autoCheckSingle = true) {
  const list = el('source-chapter-list')
  if (!list) return
  list.textContent = ''
  const items = Array.isArray(chapters) ? chapters : []
  state.sourceChapters = items

  if (items.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'muted'
    empty.textContent = 'No chapters found on this source (ไม่พบตอนในลิงก์นี้).'
    list.appendChild(empty)
    return
  }

  const shouldAutoCheck = Boolean(autoCheckSingle && items.length === 1)
  items.forEach((ch, idx) => {
    const row = document.createElement('label')
    row.className = 'source-chapter-item'

    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.className = 'source-chapter-checkbox'
    cb.dataset.chapterIndex = String(idx)
    cb.checked = shouldAutoCheck
    cb.addEventListener('change', () => {
      const count = getSelectedSourceChapters().length
      setSourceStatus(`Selected ${count} / ${items.length} chapter(s)`)
    })

    const name = document.createElement('span')
    name.className = 'source-chapter-name'
    name.textContent = formatSourceChapterLabel(ch, idx)

    const metaParts = []
    if (ch.language) metaParts.push(String(ch.language))
    if (Number.isFinite(Number(ch.pageCount)) && Number(ch.pageCount) > 0) {
      metaParts.push(`${Number(ch.pageCount)}p`)
    }
    const meta = document.createElement('span')
    meta.className = 'source-chapter-meta'
    meta.textContent = metaParts.join(' · ')

    row.appendChild(cb)
    row.appendChild(name)
    if (metaParts.length > 0) row.appendChild(meta)
    list.appendChild(row)
  })
}

async function searchSources() {
  if (sourcesBusy) return
  const query = el('source-url-or-query')?.value.trim() || ''
  if (!query) {
    setSourceStatus('Enter a search keyword or paste a URL first', 'error')
    return
  }
  const lang = el('source-lang-select')?.value || 'all'
  setSourcesBusy(true, 'Searching MangaDex...')
  try {
    const res = await bridgeFetch(buildSourcesSearchPath(query, lang))
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Search failed (HTTP ${res.status})`)
    }
    const results = Array.isArray(data.results) ? data.results : []
    renderSourceSearchResults(results)
    if (results.length === 0) {
      setSourceStatus('No MangaDex results found — try another keyword or paste a direct URL')
    } else {
      setSourceStatus(`Found ${results.length} series — click one to load chapters`, 'ok')
    }
  } catch (err) {
    setSourceStatus(`Search error: ${err.message}`, 'error')
  } finally {
    setSourcesBusy(false)
  }
}

async function inspectSourceUrl(explicitUrl) {
  if (sourcesBusy) return
  const url = (typeof explicitUrl === 'string' ? explicitUrl : el('source-url-or-query')?.value || '').trim()
  if (!url) {
    setSourceStatus('Paste a MangaDex, Webtoon, or Manhwa URL first', 'error')
    return
  }
  const lang = el('source-lang-select')?.value || 'all'
  setSourcesBusy(true, 'Loading chapters from source...')
  try {
    const res = await bridgeFetch('/api/sources/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, lang }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Inspect failed (HTTP ${res.status})`)
    }
    state.sourceInspect = data
    const title = data.title || 'Untitled Series'
    const seriesTitleEl = el('source-series-title')
    if (seriesTitleEl) seriesTitleEl.textContent = title
    const projInput = el('source-project-name')
    if (projInput) projInput.value = title
    const chapters = Array.isArray(data.chapters) ? data.chapters : []
    renderSourceChapters(chapters, true)
    if (chapters.length === 1) {
      setSourceStatus(`Loaded 1 chapter (auto-selected) for "${title}"`, 'ok')
    } else if (chapters.length > 1) {
      setSourceStatus(`Loaded ${chapters.length} chapters for "${title}"`, 'ok')
    } else {
      setSourceStatus(`Loaded "${title}" — no chapters detected`, 'error')
    }
  } catch (err) {
    setSourceStatus(`Load URL error: ${err.message}`, 'error')
  } finally {
    setSourcesBusy(false)
  }
}

async function downloadAndImportSources() {
  if (sourcesBusy) return
  const selectedChapters = getSelectedSourceChapters()
  if (selectedChapters.length === 0) {
    setSourceStatus('Select at least 1 chapter to download', 'error')
    return
  }
  const title =
    el('source-project-name')?.value.trim() ||
    state.sourceInspect?.title ||
    'Manga Import'

  setSourcesBusy(true, `Downloading ${selectedChapters.length} chapter(s)...`)
  try {
    const res = await bridgeFetch('/api/sources/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, chapters: selectedChapters }),
    })
    const dl = await res.json().catch(() => ({}))
    if (!res.ok || dl.ok === false || !dl.stagingDir) {
      throw new Error(dl.error || `Download failed (HTTP ${res.status})`)
    }

    setSourceStatus(`Importing ${dl.downloadedPages ?? 0} page(s) into Koharu...`)
    await invokeTauri('import_folder_as_project', { folderPath: dl.stagingDir })
    const pages = (await invokeTauri('get_pages', {})) ?? []
    const dlChapters = Array.isArray(dl.chapters) ? dl.chapters : []
    if (dlChapters.length > 0) {
      await assignChaptersToImportedPages(invokeTauri, pages, dlChapters)
    }
    if (Array.isArray(pages) && pages.length > 0 && pages[0]?.id) {
      await invokeTauri('select_page', { page: pages[0].id }).catch(() => {})
    }
    await invokeTauri('refresh_ui').catch(() => {})
    await syncHostSnapshot()

    const totalPages = dl.downloadedPages ?? pages.length
    const failedNote = dl.failedPages > 0 ? ` (${dl.failedPages} skipped)` : ''
    setSourceStatus(
      `Imported ${totalPages} page(s) into "${dl.projectName || title}"${failedNote}`,
      'ok',
    )
  } catch (err) {
    setSourceStatus(`Download & Import error: ${err.message}`, 'error')
  } finally {
    setSourcesBusy(false)
  }
}

el('source-search-btn')?.addEventListener('click', () => searchSources())
el('source-inspect-btn')?.addEventListener('click', () => inspectSourceUrl())
el('source-url-or-query')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return
  e.preventDefault()
  const val = e.target.value.trim()
  if (/^https?:\/\//i.test(val)) inspectSourceUrl(val)
  else searchSources()
})
el('source-select-all-btn')?.addEventListener('click', () => {
  if (sourcesBusy) return
  const list = el('source-chapter-list')
  if (!list) return
  const boxes = [...list.querySelectorAll('.source-chapter-checkbox')]
  for (const cb of boxes) cb.checked = true
  setSourceStatus(`Selected ${boxes.length} / ${boxes.length} chapter(s)`)
})
el('source-clear-btn')?.addEventListener('click', () => {
  if (sourcesBusy) return
  const list = el('source-chapter-list')
  if (!list) return
  const boxes = [...list.querySelectorAll('.source-chapter-checkbox')]
  for (const cb of boxes) cb.checked = false
  setSourceStatus(`Selected 0 / ${boxes.length} chapter(s)`)
})
el('source-download-import-btn')?.addEventListener('click', () => downloadAndImportSources())

// Incoming messages from Host Relay (strict loopback/tauri origin check)
window.addEventListener('message', (event) => {
  if (!isTrustedParentOrigin(event.origin)) return
  const wasTrustedKnown = Boolean(trustedParentOrigin)
  trustedParentOrigin = event.origin
  if (!wasTrustedKnown) {
    flushWaitingParentRpc()
  }
  const msg = event.data
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'koharu-agy:host-hello') {
    syncHostSnapshot()
    return
  }

  if (msg.type === 'koharu-agy:rpc-response' && msg.id && pendingRpc.has(msg.id)) {
    const entry = pendingRpc.get(msg.id)
    pendingRpc.delete(msg.id)
    if (msg.ok) entry.resolve(msg.result)
    else entry.reject(new Error(msg.error || 'Host RPC error'))
    return
  }

  if (msg.type === 'koharu-agy:theme' && (msg.theme === 'dark' || msg.theme === 'light')) {
    document.documentElement.setAttribute('data-theme', msg.theme)
    return
  }

  if (msg.type === 'koharu-agy:selection' && Array.isArray(msg.layerIds)) {
    state.selectedLayerIds = msg.layerIds
    refreshMoveLayerSelect(state.page)
    return
  }

  if (msg.type === 'koharu-agy:trigger') {
    if (msg.action === 'prepare-page' && msg.pageId) {
      runPrepareScope([msg.pageId], false).catch((e) => setProgress(`Error: ${e.message}`))
    } else if (msg.action === 'prepare-chapter') {
      if (Array.isArray(msg.pageIds) && msg.pageIds.length > 0) {
        runPrepareScope(msg.pageIds, false).catch((e) => setProgress(`Error: ${e.message}`))
      } else if (typeof msg.chapter === 'string' && msg.chapter.length > 0) {
        hostRpc
          .invoke('get_pages')
          .then((pages) => {
            const ids = (pages ?? []).filter((p) => p.chapter === msg.chapter).map((p) => p.id)
            if (ids.length > 0) return runPrepareScope(ids, false)
            setProgress(`No pages found in chapter ${msg.chapter}`)
          })
          .catch((e) => setProgress(`Error: ${e.message}`))
      } else {
        el('prepare-chapter-btn').click()
      }
    } else if (msg.action === 'sync') {
      syncHostSnapshot()
    }
  }
})

loadConfigAndModels()
if (window.parent !== window && trustedParentOrigin) {
  window.parent.postMessage({ type: 'koharu-agy:panel-ready' }, trustedParentOrigin)
}
syncHostSnapshot()
