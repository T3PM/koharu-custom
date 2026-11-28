import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createSeriesStore } from '../series-store.mjs'

test('ensureSeriesForProject creates series.json, cast.json, story.json, and story.md', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-series-store-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('My Manga Ch.1', 'th')
    assert.equal(bundle.manifest.name, 'My Manga Ch.1')
    assert.equal(bundle.manifest.targetLanguage, 'th')
    assert.deepEqual(bundle.manifest.linkedProjects, ['My Manga Ch.1'])

    const seriesDir = path.join(tempDir, bundle.manifest.slug)
    await fs.access(path.join(seriesDir, 'series.json'))
    await fs.access(path.join(seriesDir, 'cast.json'))
    await fs.access(path.join(seriesDir, 'story.json'))
    const md = await fs.readFile(path.join(seriesDir, 'story.md'), 'utf8')
    assert.ok(md.includes('My Manga Ch.1'))

    const listed = await store.listSeries()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].slug, bundle.manifest.slug)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('savePortraitBase64 protects manual portrait against later auto-crop overwrites', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-series-portrait-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Portrait Test')
    const slug = bundle.manifest.slug

    await store.upsertCharacter(slug, {
      id: 'char-aoi',
      sourceNames: ['青い'],
      displayName: 'อาโออิ',
      gender: 'female',
      visualTraits: 'blue bob hair',
    })

    const manualBytes = Buffer.from('manual-portrait-bytes').toString('base64')
    const autoBytes = Buffer.from('auto-crop-bytes').toString('base64')

    const manualRes = await store.savePortraitBase64(slug, 'char-aoi', manualBytes, {
      mimeType: 'image/png',
      source: 'manual',
    })
    assert.equal(manualRes.saved, true)
    assert.equal(manualRes.portraitPath, 'portraits/char-aoi.png')

    const autoRes = await store.savePortraitBase64(slug, 'char-aoi', autoBytes, {
      mimeType: 'image/webp',
      source: 'auto-crop',
    })
    assert.equal(autoRes.saved, false)
    assert.equal(autoRes.portraitPath, 'portraits/char-aoi.png')

    const readBack = await store.readPortraitBase64(slug, 'char-aoi')
    assert.ok(readBack)
    assert.equal(readBack.mimeType, 'image/png')
    assert.equal(readBack.base64, manualBytes)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('mergeCharacters merges unnamed placeholder into named character and prefers manual portrait', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-series-merge-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Merge Test')
    const slug = bundle.manifest.slug

    await store.upsertCharacter(slug, {
      id: 'visual-1',
      sourceNames: ['[Visual #1]'],
      displayName: 'Visual Cast #1',
      isUnnamedPlaceholder: true,
      gender: 'female',
      visualTraits: 'silver ponytail',
    })
    await store.upsertCharacter(slug, {
      id: 'char-ren',
      sourceNames: ['レン'],
      displayName: 'เรน',
      isUnnamedPlaceholder: false,
      gender: 'female',
      firstPerson: 'ฉัน',
      visualTraits: 'amber eyes',
    })

    const manualBytes = Buffer.from('manual-silver-ponytail').toString('base64')
    const autoBytes = Buffer.from('auto-ren-crop').toString('base64')
    await store.savePortraitBase64(slug, 'visual-1', manualBytes, {
      mimeType: 'image/webp',
      source: 'manual',
    })
    await store.savePortraitBase64(slug, 'char-ren', autoBytes, {
      mimeType: 'image/webp',
      source: 'auto-crop',
    })

    const result = await store.mergeCharacters(slug, {
      fromCharacterId: 'visual-1',
      intoCharacterId: 'char-ren',
      resolvedSourceName: '蓮',
      resolvedDisplayName: 'เรน (ตัวจริง)',
    })

    assert.equal(result.removedId, 'visual-1')
    assert.equal(result.merged.id, 'char-ren')
    assert.equal(result.merged.displayName, 'เรน (ตัวจริง)')
    assert.equal(result.merged.isUnnamedPlaceholder, false)
    assert.ok(result.merged.sourceNames.includes('レン'))
    assert.ok(result.merged.sourceNames.includes('蓮'))
    assert.ok(result.merged.visualTraits.includes('silver ponytail'))
    assert.equal(result.merged.portraitSource, 'manual')

    const readBack = await store.readPortraitBase64(slug, 'char-ren')
    assert.equal(readBack?.base64, manualBytes)

    const updated = await store.getSeries(slug)
    assert.equal(updated?.cast.length, 1)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('appendTranslatedLines deduplicates adjacent identical pairs and caps at 12; appendStoryBeat caps at 30', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-series-ring-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Ring Test')
    const slug = bundle.manifest.slug

    await store.appendTranslatedLines(slug, [
      { source: 'おはよう', translation: 'อรุณสวัสดิ์', speakerName: 'อาโออิ' },
      { source: 'おはよう', translation: 'อรุณสวัสดิ์', speakerName: 'อาโออิ' },
    ])
    for (let i = 1; i <= 15; i += 1) {
      await store.appendTranslatedLines(slug, [
        { source: `line-${i}`, translation: `แปล-${i}`, pageLabel: `p${i}` },
      ])
    }

    for (let i = 1; i <= 35; i += 1) {
      await store.appendStoryBeat(slug, {
        chapter: 'ch1',
        pageLabel: `p${i}`,
        summary: `Beat ${i}`,
        activeCharacterIds: [],
      })
    }

    const updated = await store.getSeries(slug)
    assert.equal(updated.story.recentTranslatedLines.length, 12)
    assert.equal(updated.story.recentTranslatedLines[0].source, 'line-4')
    assert.equal(updated.story.recentTranslatedLines[11].source, 'line-15')

    assert.equal(updated.story.recentBeats.length, 30)
    assert.equal(updated.story.recentBeats[0].summary, 'Beat 6')
    assert.equal(updated.story.recentBeats[29].summary, 'Beat 35')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('series-store rejects path traversal slug and characterId inputs', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-series-sec-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Safe Series')

    await assert.rejects(() => store.getSeries('../etc'), /invalid/i)
    await assert.rejects(() => store.getSeries('foo/bar'), /invalid/i)
    await assert.rejects(
      () => store.upsertCharacter(bundle.manifest.slug, { id: '../escape', displayName: 'Bad' }),
      /invalid/i,
    )
    await assert.rejects(
      () => store.savePortraitBase64(bundle.manifest.slug, '..\\escape', 'AAAA', { source: 'manual' }),
      /invalid/i,
    )
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})
