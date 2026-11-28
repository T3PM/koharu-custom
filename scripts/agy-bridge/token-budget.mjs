const CJK_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF66-\uFF9F\uAC00-\uD7AF]/
const THAI_RE = /[\u0E00-\u0E7F]/

export function estimateTokens(text) {
  if (!text || typeof text !== 'string') return 0
  let cjk = 0
  let thai = 0
  let other = 0
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjk += 1
    else if (THAI_RE.test(ch)) thai += 1
    else other += 1
  }
  return Math.ceil(cjk * 1.1 + thai * 0.65 + other / 4)
}

export function extractExistingPersonaNames(systemText) {
  const names = new Set()
  if (!systemText || typeof systemText !== 'string') return names

  const lines = systemText.split(/\r?\n/)
  let inPersonasSection = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!inPersonasSection) {
      if (/^character personas\s*&\s*speech styles\s*:/i.test(line)) {
        inPersonasSection = true
      }
      continue
    }

    if (!line) break
    if (!line.startsWith('- ') && !line.startsWith('* ')) {
      if (line.endsWith(':')) break
      continue
    }

    const body = line.slice(2).trim()
    const cutIdx = body.search(/\s*\(|:/)
    const rawName = (cutIdx >= 0 ? body.slice(0, cutIdx) : body).trim()
    if (!rawName) continue
    names.add(rawName)
    if (rawName.includes('/')) {
      for (const alias of rawName.split('/')) {
        const trimmed = alias.trim()
        if (trimmed) names.add(trimmed)
      }
    }
  }

  return names
}

function truncateText(text, maxChars) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`
}

function isSpeakerCovered(speaker, lowerExistingNames) {
  const candidates = [speaker.displayName, ...(speaker.sourceNames ?? [])]
  return candidates.some((name) => typeof name === 'string' && lowerExistingNames.has(name.trim().toLowerCase()))
}

function hasGenderInExistingText(systemText, speaker) {
  if (!systemText || !speaker?.gender || speaker.gender === 'unspecified') return true
  const lines = systemText.split(/\r?\n/)
  const targets = [speaker.displayName, ...(speaker.sourceNames ?? [])]
    .filter(Boolean)
    .map((n) => n.trim().toLowerCase())
  const matchingLine = lines.find((line) => {
    const lower = line.toLowerCase()
    return targets.some((t) => lower.includes(t))
  })
  if (!matchingLine) return false
  return /\b(male|female|non_binary|non-binary)\b|ชาย|หญิง/i.test(matchingLine)
}

export function buildBudgetedSeriesContext({
  existingSystemText = '',
  activeSpeakers = [],
  addresseeName = null,
  addresseeGender = null,
  balloonShape = null,
  storyState = {},
  maxTokens = 380,
}) {
  const budget = Number.isFinite(maxTokens) ? Math.max(0, maxTokens) : 380
  if (budget < 16) return ''

  const existingNames = extractExistingPersonaNames(existingSystemText)
  const lowerExistingNames = new Set(Array.from(existingNames, (n) => n.toLowerCase()))
  const lines = []

  const tryPush = (line) => {
    if (!line) return false
    const candidate = `<series_context>\n${[...lines, line].join('\n')}\n</series_context>`
    if (estimateTokens(candidate) <= budget) {
      lines.push(line)
      return true
    }
    return false
  }

  // Priority 1: addressee, balloon shape, and active speakers (deduped against existing personas)
  if (addresseeName) {
    const genderSuffix = addresseeGender && addresseeGender !== 'unspecified' ? ` [${addresseeGender}]` : ''
    tryPush(`Addressee: ${addresseeName}${genderSuffix}`)
  }
  if (balloonShape) {
    tryPush(`Balloon: ${balloonShape}`)
  }

  // Reserve room for RecentThai + StoryBeats when many characters are passed.
  const speakerBudgetCap = Math.floor(budget * 0.5)
  let addedNewSpeakers = 0
  for (const speaker of activeSpeakers) {
    if (!speaker?.displayName) continue
    if (isSpeakerCovered(speaker, lowerExistingNames)) {
      if (speaker.gender && speaker.gender !== 'unspecified' && !hasGenderInExistingText(existingSystemText, speaker)) {
        tryPush(`SpeakerGender: ${speaker.displayName} [${speaker.gender}]`)
      }
      continue
    }
    if (addedNewSpeakers >= 6) continue
    const parts = [`- ${speaker.displayName} [${speaker.gender || 'unspecified'}]`]
    if (speaker.firstPerson) parts.push(`1st:${speaker.firstPerson}`)
    if (speaker.secondPerson) parts.push(`2nd:${speaker.secondPerson}`)
    if (speaker.tone) parts.push(`tone:${truncateText(speaker.tone, 40)}`)
    if (speaker.honorificPolicy) parts.push(`hon:${truncateText(speaker.honorificPolicy, 24)}`)
    const line = parts.join(' ')
    const candidate = `<series_context>\n${[...lines, line].join('\n')}\n</series_context>`
    if (estimateTokens(candidate) <= speakerBudgetCap && tryPush(line)) {
      addedNewSpeakers += 1
    }
  }

  // Priority 2: last 4-6 recent translated Thai lines (preferring newest if budget is tight)
  const recentLines = Array.isArray(storyState.recentTranslatedLines)
    ? storyState.recentTranslatedLines.slice(-6)
    : []
  if (recentLines.length > 0) {
    const fittedRecent = []
    const headerCostTest = [...lines, 'RecentThai:']
    if (estimateTokens(`<series_context>\n${headerCostTest.join('\n')}\n</series_context>`) <= budget) {
      for (let i = recentLines.length - 1; i >= 0; i -= 1) {
        const entry = recentLines[i]
        if (!entry?.source || !entry?.translation) continue
        const speakerTag = entry.speakerName ? ` (${entry.speakerName})` : ''
        const formatted = `- "${truncateText(entry.source, 56)}" -> "${truncateText(entry.translation, 72)}"${speakerTag}`
        const probe = [...lines, 'RecentThai:', formatted, ...fittedRecent]
        if (estimateTokens(`<series_context>\n${probe.join('\n')}\n</series_context>`) <= budget) {
          fittedRecent.unshift(formatted)
        } else {
          break
        }
      }
      if (fittedRecent.length > 0) {
        lines.push('RecentThai:', ...fittedRecent)
      }
    }
  }

  // Priority 3: key terms, recent 3-5 story beats, and truncated rolling synopsis
  const keyTerms = Array.isArray(storyState.keyTerms) ? storyState.keyTerms.slice(0, 8) : []
  if (keyTerms.length > 0) {
    const termPairs = keyTerms
      .filter((t) => t?.source && t?.translation)
      .map((t) => `${truncateText(t.source, 24)}=${truncateText(t.translation, 24)}`)
    if (termPairs.length > 0) {
      tryPush(`Terms: ${termPairs.join(', ')}`)
    }
  }

  const beats = Array.isArray(storyState.recentBeats) ? storyState.recentBeats.slice(-4) : []
  if (beats.length > 0) {
    const fittedBeats = []
    if (estimateTokens(`<series_context>\n${[...lines, 'StoryBeats:'].join('\n')}\n</series_context>`) <= budget) {
      for (let i = beats.length - 1; i >= 0; i -= 1) {
        const beat = beats[i]
        if (!beat?.summary) continue
        const label = beat.pageLabel ? `[${beat.pageLabel}] ` : ''
        const formatted = `- ${label}${truncateText(beat.summary, 90)}`
        const probe = [...lines, 'StoryBeats:', formatted, ...fittedBeats]
        if (estimateTokens(`<series_context>\n${probe.join('\n')}\n</series_context>`) <= budget) {
          fittedBeats.unshift(formatted)
        } else {
          break
        }
      }
      if (fittedBeats.length > 0) {
        lines.push('StoryBeats:', ...fittedBeats)
      }
    }
  }

  if (typeof storyState.rollingSynopsis === 'string' && storyState.rollingSynopsis.trim()) {
    const cleanSynopsis = storyState.rollingSynopsis.replace(/\s+/g, ' ').trim()
    for (let maxLen = Math.min(cleanSynopsis.length, 240); maxLen >= 32; maxLen -= 32) {
      const candidateLine = `Synopsis: ${truncateText(cleanSynopsis, maxLen)}`
      if (tryPush(candidateLine)) break
    }
  }

  if (lines.length === 0) return ''
  return `<series_context>\n${lines.join('\n')}\n</series_context>`
}
