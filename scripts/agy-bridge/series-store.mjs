import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { resolveSeriesMemoryDir } from './config.mjs'

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/
const VALID_GENDERS = new Set(['male', 'female', 'non_binary', 'unspecified'])
const MIME_TO_EXT = new Map([
  ['image/webp', '.webp'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
])
const EXT_TO_MIME = new Map([
  ['.webp', 'image/webp'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
])

function assertSafeId(value, label) {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    throw new Error(`Invalid ${label}: ${String(value)}`)
  }
  return value
}

function slugifyName(name) {
  const ascii = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (ascii && SAFE_ID_RE.test(ascii)) return ascii
  const hash = crypto.createHash('sha1').update(String(name ?? '')).digest('hex').slice(0, 10)
  return `series-${hash}`
}

function emptyStoryState() {
  return {
    rollingSynopsis: '',
    recentBeats: [],
    recentTranslatedLines: [],
    keyTerms: [],
  }
}

function normalizeCharacter(input, existing = null) {
  const now = new Date().toISOString()
  const id = assertSafeId(input.id ?? existing?.id, 'characterId')
  const sourceNames = Array.from(
    new Set(
      [...(existing?.sourceNames ?? []), ...(input.sourceNames ?? [])]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean),
    ),
  )
  const gender = VALID_GENDERS.has(input.gender)
    ? input.gender
    : existing?.gender ?? 'unspecified'

  return {
    id,
    sourceNames,
    displayName:
      typeof input.displayName === 'string' && input.displayName.trim()
        ? input.displayName.trim()
        : existing?.displayName ?? (sourceNames[0] || id),
    isUnnamedPlaceholder:
      typeof input.isUnnamedPlaceholder === 'boolean'
        ? input.isUnnamedPlaceholder
        : existing?.isUnnamedPlaceholder ?? false,
    gender,
    firstPerson:
      input.firstPerson !== undefined ? input.firstPerson ?? null : existing?.firstPerson ?? null,
    secondPerson:
      input.secondPerson !== undefined ? input.secondPerson ?? null : existing?.secondPerson ?? null,
    tone: input.tone !== undefined ? input.tone ?? null : existing?.tone ?? null,
    honorificPolicy:
      input.honorificPolicy !== undefined
        ? input.honorificPolicy ?? null
        : existing?.honorificPolicy ?? null,
    customInstructions:
      input.customInstructions !== undefined
        ? input.customInstructions ?? null
        : existing?.customInstructions ?? null,
    visualTraits:
      typeof input.visualTraits === 'string'
        ? input.visualTraits.trim()
        : existing?.visualTraits ?? '',
    portraitPath:
      input.portraitPath !== undefined ? input.portraitPath : existing?.portraitPath ?? null,
    portraitSource:
      input.portraitSource !== undefined ? input.portraitSource : existing?.portraitSource ?? null,
    firstSeenChapter:
      input.firstSeenChapter !== undefined
        ? input.firstSeenChapter ?? null
        : existing?.firstSeenChapter ?? null,
    updatedAt: now,
  }
}

function renderStoryMarkdown(manifest, cast, story) {
  const lines = [`# ${manifest.name}`, '']
  lines.push(`- Slug: \`${manifest.slug}\``)
  lines.push(`- Target Language: \`${manifest.targetLanguage || 'th'}\``)
  lines.push(`- Linked Projects: ${manifest.linkedProjects.join(', ') || '(none)'}`)
  lines.push('')

  lines.push('## Cast')
  if (cast.length === 0) {
    lines.push('_No characters recorded yet._')
  } else {
    for (const char of cast) {
      const aliases = char.sourceNames.length > 0 ? ` (${char.sourceNames.join(', ')})` : ''
      const extras = [
        `gender: ${char.gender}`,
        char.firstPerson ? `1st: ${char.firstPerson}` : null,
        char.tone ? `tone: ${char.tone}` : null,
        char.visualTraits ? `visual: ${char.visualTraits}` : null,
      ]
        .filter(Boolean)
        .join('; ')
      lines.push(`- **${char.displayName}**${aliases} — ${extras}`)
    }
  }
  lines.push('')

  lines.push('## Rolling Synopsis')
  lines.push(story.rollingSynopsis || '_No synopsis yet._')
  lines.push('')

  lines.push('## Recent Story Beats')
  if (story.recentBeats.length === 0) {
    lines.push('_No beats recorded yet._')
  } else {
    for (const beat of story.recentBeats) {
      lines.push(`- [${beat.chapter || 'ch'} ${beat.pageLabel || ''}] ${beat.summary}`.trim())
    }
  }
  lines.push('')

  lines.push('## Recent Translated Lines')
  if (story.recentTranslatedLines.length === 0) {
    lines.push('_No translated lines captured yet._')
  } else {
    for (const item of story.recentTranslatedLines) {
      const spk = item.speakerName ? ` (${item.speakerName})` : ''
      lines.push(`- "${item.source}" -> "${item.translation}"${spk}`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

async function readJsonOrNull(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    return JSON.parse(raw)
  } catch (err) {
    if (err && err.code === 'ENOENT') return null
    throw err
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function createSeriesStore(rootDir) {
  const baseDir = resolveSeriesMemoryDir(rootDir)
  const queues = new Map()

  const withSlugLock = (slug, task) => {
    const safeSlug = assertSafeId(slug, 'slug')
    const prev = queues.get(safeSlug) ?? Promise.resolve()
    const next = prev.then(task, task)
    queues.set(safeSlug, next.catch(() => {}))
    return next
  }

  const seriesDirFor = (slug) => {
    const safeSlug = assertSafeId(slug, 'slug')
    const resolved = path.resolve(baseDir, safeSlug)
    const rootResolved = path.resolve(baseDir)
    if (!resolved.startsWith(rootResolved + path.sep)) {
      throw new Error(`Invalid series path: ${slug}`)
    }
    return resolved
  }

  const readBundleUnlocked = async (slug) => {
    const dir = seriesDirFor(slug)
    const manifest = await readJsonOrNull(path.join(dir, 'series.json'))
    if (!manifest) return null
    const castRaw = await readJsonOrNull(path.join(dir, 'cast.json'))
    const storyRaw = await readJsonOrNull(path.join(dir, 'story.json'))
    const cast = Array.isArray(castRaw) ? castRaw : Array.isArray(castRaw?.characters) ? castRaw.characters : []
    const story = {
      ...emptyStoryState(),
      ...(storyRaw && typeof storyRaw === 'object' ? storyRaw : {}),
    }
    return { series: manifest, manifest, cast, story }
  }

  const writeMarkdownUnlocked = async (dir, manifest, cast, story) => {
    await fs.writeFile(path.join(dir, 'story.md'), renderStoryMarkdown(manifest, cast, story), 'utf8')
  }

  async function listSeries() {
    let entries
    try {
      entries = await fs.readdir(baseDir, { withFileTypes: true })
    } catch (err) {
      if (err && err.code === 'ENOENT') return []
      throw err
    }
    const manifests = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !SAFE_ID_RE.test(entry.name)) continue
      const manifest = await readJsonOrNull(path.join(baseDir, entry.name, 'series.json'))
      if (manifest) manifests.push(manifest)
    }
    return manifests.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  }

  async function getSeries(slugOrId) {
    assertSafeId(slugOrId, 'slug')
    const direct = await readBundleUnlocked(slugOrId)
    if (direct) return direct
    const all = await listSeries()
    const match = all.find((m) => m.id === slugOrId || m.slug === slugOrId)
    return match ? readBundleUnlocked(match.slug) : null
  }

  async function ensureSeriesForProject(projectName, targetLanguage = 'th') {
    const trimmed = String(projectName ?? '').trim()
    if (!trimmed) throw new Error('projectName must be non-empty.')

    const existingList = await listSeries()
    const matched = existingList.find(
      (m) =>
        (Array.isArray(m.linkedProjects) && m.linkedProjects.includes(trimmed)) ||
        String(m.name ?? '').trim().toLowerCase() === trimmed.toLowerCase(),
    )

    if (matched) {
      return withSlugLock(matched.slug, async () => {
        const bundle = await readBundleUnlocked(matched.slug)
        if (!bundle) throw new Error(`Missing series bundle: ${matched.slug}`)
        const linked = Array.from(new Set([...(bundle.manifest.linkedProjects ?? []), trimmed]))
        const nextLang = targetLanguage || bundle.manifest.targetLanguage || 'th'
        if (
          linked.length !== (bundle.manifest.linkedProjects ?? []).length ||
          nextLang !== bundle.manifest.targetLanguage
        ) {
          bundle.manifest = {
            ...bundle.manifest,
            linkedProjects: linked,
            targetLanguage: nextLang,
            updatedAt: new Date().toISOString(),
          }
          const dir = seriesDirFor(matched.slug)
          await writeJson(path.join(dir, 'series.json'), bundle.manifest)
          await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
        }
        return bundle
      })
    }

    const baseSlug = slugifyName(trimmed)
    const takenSlugs = new Set(existingList.map((m) => m.slug))
    let slug = baseSlug
    let idx = 2
    while (takenSlugs.has(slug)) {
      slug = `${baseSlug}-${idx}`
      idx += 1
    }

    return withSlugLock(slug, async () => {
      const dir = seriesDirFor(slug)
      const existing = await readBundleUnlocked(slug)
      if (existing) return existing

      const now = new Date().toISOString()
      const manifest = {
        id: `series-${slug}`,
        name: trimmed,
        slug,
        linkedProjects: [trimmed],
        targetLanguage: targetLanguage || 'th',
        defaultFontRoleMap: {},
        updatedAt: now,
      }
      const cast = []
      const story = emptyStoryState()

      await fs.mkdir(path.join(dir, 'portraits'), { recursive: true })
      await writeJson(path.join(dir, 'series.json'), manifest)
      await writeJson(path.join(dir, 'cast.json'), cast)
      await writeJson(path.join(dir, 'story.json'), story)
      await writeMarkdownUnlocked(dir, manifest, cast, story)
      return { series: manifest, manifest, cast, story }
    })
  }

  async function upsertCharacter(slug, input) {
    assertSafeId(slug, 'slug')
    assertSafeId(input?.id, 'characterId')
    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const dir = seriesDirFor(slug)

      const idx = bundle.cast.findIndex((c) => c.id === input.id)
      const updated = normalizeCharacter(input, idx >= 0 ? bundle.cast[idx] : null)
      if (idx >= 0) bundle.cast[idx] = updated
      else bundle.cast.push(updated)

      bundle.manifest.updatedAt = new Date().toISOString()
      await writeJson(path.join(dir, 'cast.json'), bundle.cast)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
      return updated
    })
  }

  async function savePortraitBase64(slug, characterId, base64, options = {}) {
    assertSafeId(slug, 'slug')
    assertSafeId(characterId, 'characterId')
    const source = options.source === 'manual' ? 'manual' : 'auto-crop'

    let cleanBase64 = String(base64 ?? '').trim()
    let mimeType = options.mimeType || 'image/webp'
    const dataUrlMatch = cleanBase64.match(/^data:([^;]+);base64,(.+)$/i)
    if (dataUrlMatch) {
      mimeType = options.mimeType || dataUrlMatch[1].toLowerCase()
      cleanBase64 = dataUrlMatch[2]
    }
    const ext = MIME_TO_EXT.get(mimeType.toLowerCase()) ?? '.webp'

    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const idx = bundle.cast.findIndex((c) => c.id === characterId)
      if (idx < 0) throw new Error(`Character not found: ${characterId}`)

      const existing = bundle.cast[idx]
      if (existing.portraitSource === 'manual' && source === 'auto-crop') {
        return { saved: false, portraitPath: existing.portraitPath ?? null }
      }

      const dir = seriesDirFor(slug)
      const relPath = `portraits/${characterId}${ext}`
      const absPath = path.join(dir, relPath)
      await fs.mkdir(path.dirname(absPath), { recursive: true })

      if (existing.portraitPath && existing.portraitPath !== relPath) {
        await fs.rm(path.join(dir, existing.portraitPath), { force: true }).catch(() => {})
      }

      const bytes = Buffer.from(cleanBase64, 'base64')
      await fs.writeFile(absPath, bytes)

      bundle.cast[idx] = {
        ...existing,
        portraitPath: relPath,
        portraitSource: source,
        updatedAt: new Date().toISOString(),
      }
      bundle.manifest.updatedAt = new Date().toISOString()
      await writeJson(path.join(dir, 'cast.json'), bundle.cast)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      return { saved: true, portraitPath: relPath }
    })
  }

  async function readPortraitBase64(slug, characterId) {
    assertSafeId(slug, 'slug')
    assertSafeId(characterId, 'characterId')
    const bundle = await readBundleUnlocked(slug)
    if (!bundle) return null
    const dir = seriesDirFor(slug)
    const char = bundle.cast.find((c) => c.id === characterId)

    const candidates = char?.portraitPath
      ? [char.portraitPath]
      : ['.webp', '.png', '.jpg'].map((ext) => `portraits/${characterId}${ext}`)

    for (const rel of candidates) {
      const normalizedRel = rel.replace(/\\/g, '/')
      const absPath = path.resolve(dir, normalizedRel)
      if (!absPath.startsWith(path.resolve(dir, 'portraits') + path.sep)) continue
      try {
        const bytes = await fs.readFile(absPath)
        const ext = path.extname(absPath).toLowerCase()
        return {
          mimeType: EXT_TO_MIME.get(ext) ?? 'image/webp',
          base64: bytes.toString('base64'),
        }
      } catch (err) {
        if (!err || err.code !== 'ENOENT') throw err
      }
    }
    return null
  }

  async function mergeCharacters(slug, input) {
    assertSafeId(slug, 'slug')
    const fromId = assertSafeId(input?.fromCharacterId, 'fromCharacterId')
    const intoId = input?.intoCharacterId ? assertSafeId(input.intoCharacterId, 'intoCharacterId') : null

    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const dir = seriesDirFor(slug)

      const fromIdx = bundle.cast.findIndex((c) => c.id === fromId)
      if (fromIdx < 0) throw new Error(`Character not found: ${fromId}`)
      const fromChar = bundle.cast[fromIdx]

      if (!intoId || intoId === fromId) {
        const merged = normalizeCharacter(
          {
            id: fromChar.id,
            sourceNames: input?.resolvedSourceName ? [input.resolvedSourceName] : [],
            displayName: input?.resolvedDisplayName || fromChar.displayName,
            isUnnamedPlaceholder: false,
          },
          fromChar,
        )
        bundle.cast[fromIdx] = merged
        bundle.manifest.updatedAt = new Date().toISOString()
        await writeJson(path.join(dir, 'cast.json'), bundle.cast)
        await writeJson(path.join(dir, 'series.json'), bundle.manifest)
        await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
        return { merged, removedId: null }
      }

      const intoIdx = bundle.cast.findIndex((c) => c.id === intoId)
      if (intoIdx < 0) throw new Error(`Target character not found: ${intoId}`)
      const intoChar = bundle.cast[intoIdx]

      const combinedTraits = [intoChar.visualTraits, fromChar.visualTraits]
        .map((t) => String(t ?? '').trim())
        .filter(Boolean)
      const uniqueTraits = Array.from(new Set(combinedTraits)).join('; ')

      let portraitPath = intoChar.portraitPath
      let portraitSource = intoChar.portraitSource

      const shouldTakeFromPortrait =
        fromChar.portraitPath &&
        ((fromChar.portraitSource === 'manual' && intoChar.portraitSource !== 'manual') ||
          !intoChar.portraitPath)

      if (shouldTakeFromPortrait) {
        const srcAbs = path.join(dir, fromChar.portraitPath)
        const ext = path.extname(fromChar.portraitPath) || '.webp'
        const destRel = `portraits/${intoChar.id}${ext}`
        const destAbs = path.join(dir, destRel)
        if (intoChar.portraitPath && intoChar.portraitPath !== destRel) {
          await fs.rm(path.join(dir, intoChar.portraitPath), { force: true }).catch(() => {})
        }
        await fs.mkdir(path.dirname(destAbs), { recursive: true })
        await fs.copyFile(srcAbs, destAbs)
        portraitPath = destRel
        portraitSource = fromChar.portraitSource ?? 'auto-crop'
      }

      if (fromChar.portraitPath) {
        await fs.rm(path.join(dir, fromChar.portraitPath), { force: true }).catch(() => {})
      }

      const merged = normalizeCharacter(
        {
          id: intoChar.id,
          sourceNames: [
            ...(intoChar.sourceNames ?? []),
            ...(fromChar.sourceNames ?? []),
            ...(input?.resolvedSourceName ? [input.resolvedSourceName] : []),
          ],
          displayName: input?.resolvedDisplayName || intoChar.displayName,
          isUnnamedPlaceholder: false,
          gender: intoChar.gender !== 'unspecified' ? intoChar.gender : fromChar.gender,
          firstPerson: intoChar.firstPerson ?? fromChar.firstPerson,
          secondPerson: intoChar.secondPerson ?? fromChar.secondPerson,
          tone: intoChar.tone ?? fromChar.tone,
          honorificPolicy: intoChar.honorificPolicy ?? fromChar.honorificPolicy,
          customInstructions: intoChar.customInstructions ?? fromChar.customInstructions,
          visualTraits: uniqueTraits,
          portraitPath,
          portraitSource,
        },
        intoChar,
      )

      bundle.cast[intoIdx] = merged
      bundle.cast = bundle.cast.filter((c) => c.id !== fromId)
      bundle.manifest.updatedAt = new Date().toISOString()

      await writeJson(path.join(dir, 'cast.json'), bundle.cast)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
      return { merged, removedId: fromId }
    })
  }

  async function appendStoryBeat(slug, beat) {
    assertSafeId(slug, 'slug')
    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const dir = seriesDirFor(slug)

      const entry = {
        id: beat?.id ? String(beat.id) : `beat-${crypto.randomUUID()}`,
        chapter: String(beat?.chapter ?? ''),
        pageLabel: String(beat?.pageLabel ?? ''),
        summary: String(beat?.summary ?? '').trim(),
        activeCharacterIds: Array.isArray(beat?.activeCharacterIds) ? beat.activeCharacterIds : [],
        ...(beat?.relationshipNotes ? { relationshipNotes: String(beat.relationshipNotes) } : {}),
        updatedAt: new Date().toISOString(),
      }
      if (!entry.summary) return bundle.story

      bundle.story.recentBeats = [...(bundle.story.recentBeats ?? []), entry].slice(-30)
      bundle.manifest.updatedAt = new Date().toISOString()
      await writeJson(path.join(dir, 'story.json'), bundle.story)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
      return bundle.story
    })
  }

  async function appendTranslatedLines(slug, lines) {
    assertSafeId(slug, 'slug')
    if (!Array.isArray(lines) || lines.length === 0) {
      const bundle = await getSeries(slug)
      return bundle ? bundle.story : emptyStoryState()
    }
    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const dir = seriesDirFor(slug)

      const current = [...(bundle.story.recentTranslatedLines ?? [])]
      const now = new Date().toISOString()

      for (const raw of lines) {
        const source = String(raw?.source ?? '').trim()
        const translation = String(raw?.translation ?? '').trim()
        if (!source || !translation) continue

        const prev = current[current.length - 1]
        if (prev && prev.source === source && prev.translation === translation) {
          continue
        }
        current.push({
          source,
          translation,
          speakerName: raw?.speakerName ?? null,
          pageLabel: raw?.pageLabel ?? null,
          updatedAt: raw?.updatedAt || now,
        })
      }

      bundle.story.recentTranslatedLines = current.slice(-12)
      bundle.manifest.updatedAt = now
      await writeJson(path.join(dir, 'story.json'), bundle.story)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
      return bundle.story
    })
  }

  async function updateStoryState(slug, patch) {
    assertSafeId(slug, 'slug')
    return withSlugLock(slug, async () => {
      const bundle = await readBundleUnlocked(slug)
      if (!bundle) throw new Error(`Series not found: ${slug}`)
      const dir = seriesDirFor(slug)

      bundle.story = {
        ...bundle.story,
        ...(typeof patch?.rollingSynopsis === 'string'
          ? { rollingSynopsis: patch.rollingSynopsis.slice(0, 1200) }
          : {}),
        ...(Array.isArray(patch?.recentBeats) ? { recentBeats: patch.recentBeats.slice(-30) } : {}),
        ...(Array.isArray(patch?.recentTranslatedLines)
          ? { recentTranslatedLines: patch.recentTranslatedLines.slice(-12) }
          : {}),
        ...(Array.isArray(patch?.keyTerms) ? { keyTerms: patch.keyTerms } : {}),
      }
      bundle.manifest.updatedAt = new Date().toISOString()
      await writeJson(path.join(dir, 'story.json'), bundle.story)
      await writeJson(path.join(dir, 'series.json'), bundle.manifest)
      await writeMarkdownUnlocked(dir, bundle.manifest, bundle.cast, bundle.story)
      return bundle.story
    })
  }

  return {
    listSeries,
    ensureSeriesForProject,
    getSeries,
    upsertCharacter,
    savePortraitBase64,
    readPortraitBase64,
    mergeCharacters,
    appendStoryBeat,
    appendTranslatedLines,
    updateStoryState,
  }
}
