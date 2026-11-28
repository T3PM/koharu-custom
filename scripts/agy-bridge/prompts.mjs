const SYSTEM_SAFETY_RULES = [
  'You are Koharu AGY Director, a manga layout, character identity, speaker-attribution, and typography JSON planner.',
  'Do NOT call any tools (no filesystem, terminal, search, or edit tools). Return ONLY a single valid JSON object matching the requested schema.',
  'Inspect manga page images strictly for visual role/character identification, speaker attribution, balloon shape, OCR cleanup, and typography/layout planning. Never write explicit dialogue prose.',
  'Only choose font families from the provided availableFonts list and balloon_shape from: normal_speech, shout, thought, whisper, narration.',
].join('\n')

function formatCastSummary(cast = []) {
  if (!Array.isArray(cast) || cast.length === 0) return '  (none yet)'
  return cast
    .slice(0, 40)
    .map((c) => {
      const aliases = Array.isArray(c.sourceNames) && c.sourceNames.length > 0 ? ` [${c.sourceNames.join(', ')}]` : ''
      const extras = [
        `id=${c.id}`,
        `gender=${c.gender || 'unspecified'}`,
        c.firstPerson ? `1st=${c.firstPerson}` : null,
        c.tone ? `tone=${c.tone}` : null,
        c.visualTraits ? `visual=${c.visualTraits}` : null,
        c.isUnnamedPlaceholder ? 'placeholder=true' : null,
      ]
        .filter(Boolean)
        .join(', ')
      return `  - ${c.displayName}${aliases}: ${extras}`
    })
    .join('\n')
}

function formatBubbles(bubbles = []) {
  if (!Array.isArray(bubbles) || bubbles.length === 0) return '  (no text bubbles)'
  return bubbles
    .map((b, idx) => {
      const label = b.index ?? idx + 1
      const pos = b.frame ? ` pos=(${Math.round(b.frame.x)},${Math.round(b.frame.y)},${Math.round(b.frame.width)}x${Math.round(b.frame.height)})` : ''
      return `  [${label}] layerId=${b.id}${pos} speaker=${b.speaker ?? 'null'} shape=${b.balloonShape ?? 'null'} ocr=${JSON.stringify(b.sourceText ?? '')}`
    })
    .join('\n')
}

function normalizeBubblesInput(input) {
  if (Array.isArray(input.bubbles)) return input.bubbles
  if (Array.isArray(input.page?.bubbles)) return input.page.bubbles
  if (Array.isArray(input.page?.layers)) {
    return input.page.layers
      .filter((l) => l && l.type === 'text')
      .map((l, idx) => ({
        index: idx + 1,
        id: l.id,
        sourceText: l.content?.source?.text ?? l.sourceText ?? '',
        speaker: l.speaker ?? null,
        balloonShape: l.balloon_shape ?? l.balloonShape ?? null,
        frame: l.frame ?? null,
      }))
  }
  return []
}

function normalizeFontNames(availableFonts = []) {
  if (!Array.isArray(availableFonts)) return []
  return availableFonts
    .map((f) => (typeof f === 'string' ? f : f?.name ?? ''))
    .filter(Boolean)
}

export function buildPreparePagePrompt(input = {}) {
  const projectName = input.projectName ?? ''
  const pageLabel = input.pageLabel ?? input.page?.label ?? input.page?.id ?? ''
  const targetLanguage = input.targetLanguage ?? 'th'
  const bubbles = normalizeBubblesInput(input)
  const cast = input.cast ?? input.series?.cast ?? []
  const storyState = input.storyState ?? input.story ?? input.series?.story ?? {}
  const availableFonts = normalizeFontNames(input.availableFonts)

  const systemInstruction = [
    SYSTEM_SAFETY_RULES,
    '',
    'Output JSON schema:',
    '{',
    '  "reply": "short summary",',
    '  "storyBeat": { "summary": "1-2 sentences", "activeCharacterIds": ["..."], "relationshipNotes": "optional" } | null,',
    '  "newCharacters": [{ "tempId": "$new_1", "sourceNames": ["..."], "displayName": "...", "isUnnamedPlaceholder": false, "gender": "male|female|non_binary|unspecified", "firstPerson": null, "secondPerson": null, "tone": null, "visualTraits": "...", "portraitBoxNormalized": [x,y,w,h] }],',
    '  "mergeSuggestions": [{ "fromCharacterId": "...", "intoCharacterId": "...", "resolvedDisplayName": "..." }],',
    '  "actions": [',
    '    { "type": "set_speaker", "layerId": "...", "speakerId": "..." },',
    '    { "type": "set_balloon_shape", "layerId": "...", "balloonShape": "normal_speech|shout|thought|whisper|narration" },',
    '    { "type": "set_typography", "layerId": "...", "preferredFont": "...", "fontWeight": 400, "size": 24, "alignment": "Center", "autoFit": true },',
    '    { "type": "fix_source_text", "layerId": "...", "sourceText": "..." }',
    '  ]',
    '}',
  ].join('\n')

  const recentBeatsText = Array.isArray(storyState.recentBeats) && storyState.recentBeats.length > 0
    ? storyState.recentBeats.slice(-4).map((b) => `  - [${b.pageLabel || ''}] ${b.summary}`).join('\n')
    : '  (none)'

  const userText = [
    `Task: Prepare page "${pageLabel}" in project "${projectName}" (targetLanguage: ${targetLanguage}).`,
    `Identify speakers (creating newCharacters with tempId "$new_1", "$new_2"... and 0..1000 portraitBoxNormalized when new), assign balloonShape, clean stray OCR symbols (/, |, \\) if clearly OCR noise, and suggest typography only if helpful.`,
    '',
    `Available Fonts: ${Array.isArray(availableFonts) && availableFonts.length > 0 ? availableFonts.slice(0, 30).join(', ') : '(default)'}`,
    '',
    'Known Series Cast:',
    formatCastSummary(cast),
    '',
    'Recent Story Beats:',
    recentBeatsText,
    ...(storyState.rollingSynopsis ? ['', `Rolling Synopsis: ${storyState.rollingSynopsis}`] : []),
    '',
    'Page Bubbles:',
    formatBubbles(bubbles),
  ].join('\n')

  return { systemInstruction, userText }
}

export function buildCommandChatPrompt(input = {}) {
  const projectName = input.projectName ?? ''
  const pageLabel = input.pageLabel ?? input.page?.label ?? input.page?.id ?? ''
  const targetLanguage = input.targetLanguage ?? 'th'
  const instruction = input.instruction ?? input.command ?? input.message ?? ''
  const bubbles = normalizeBubblesInput(input)
  const cast = input.cast ?? input.series?.cast ?? []
  const storyState = input.storyState ?? input.story ?? input.series?.story ?? {}
  const availableFonts = normalizeFontNames(input.availableFonts)

  const systemInstruction = [
    SYSTEM_SAFETY_RULES,
    '',
    'Supported action types in "actions":',
    '- set_speaker: { type, layerId, speakerId }',
    '- set_balloon_shape: { type, layerId, balloonShape }',
    '- set_typography: { type, layerId, preferredFont?, fontWeight?, size?, alignment?, autoFit?, color? }',
    '- fix_source_text: { type, layerId, sourceText }',
    '- set_translation: { type, layerId, translation }',
    '- set_visibility: { type, layerIds, visible?, opacity? }',
    '- set_geometry: { type, layerId, frame }',
    '- move_layer: { type, layerId, parentId, index }',
    '- add_text_box: { type, frame, sourceText?, translation? }',
    '- delete_layers: { type, layerIds, reason }',
    'Return ONLY JSON: { "reply": string, "storyBeat"?: object|null, "newCharacters"?: [], "mergeSuggestions"?: [], "actions": [] }.',
  ].join('\n')

  const userText = [
    `Project: "${projectName}" | Page: "${pageLabel}" | Target Language: ${targetLanguage}`,
    `User Command: ${instruction}`,
    '',
    `Available Fonts: ${Array.isArray(availableFonts) && availableFonts.length > 0 ? availableFonts.slice(0, 30).join(', ') : '(default)'}`,
    '',
    'Known Series Cast:',
    formatCastSummary(cast),
    ...(storyState.rollingSynopsis ? ['', `Synopsis: ${storyState.rollingSynopsis}`] : []),
    '',
    'Current Page Bubbles:',
    formatBubbles(bubbles),
  ].join('\n')

  return { systemInstruction, userText }
}

export function extractJsonObject(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('Failed to parse AGY JSON response: empty output')
  }

  const trimmed = rawText.trim()
  try {
    const direct = JSON.parse(trimmed)
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct
  } catch {}

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch) {
    try {
      const fenced = JSON.parse(fenceMatch[1].trim())
      if (fenced && typeof fenced === 'object' && !Array.isArray(fenced)) return fenced
    } catch {}
  }

  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced
    } catch {}
  }

  throw new Error('Failed to parse AGY JSON response: invalid JSON payload')
}

export function parseAgyResponse(rawText) {
  const obj = extractJsonObject(rawText)
  return {
    reply: typeof obj.reply === 'string' ? obj.reply : '',
    storyBeat: obj.storyBeat && typeof obj.storyBeat === 'object' ? obj.storyBeat : null,
    newCharacters: Array.isArray(obj.newCharacters) ? obj.newCharacters : [],
    mergeSuggestions: Array.isArray(obj.mergeSuggestions) ? obj.mergeSuggestions : [],
    actions: Array.isArray(obj.actions) ? obj.actions : [],
  }
}
