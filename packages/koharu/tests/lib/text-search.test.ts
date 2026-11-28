import { describe, expect, it, vi } from 'vitest'

import {
  replaceTextOccurrences,
  scanPagesTextMatches,
  type ProjectTextMatch,
} from '@/lib/text-search'
import type { EntityId, Layer, Page, PageSummary } from '@koharu/bridge/protocol'

function makeSummary(id: EntityId, label: string): PageSummary {
  return {
    id,
    label,
    size: { width: 800, height: 1200 },
    source_asset: null,
    layer_count: 1,
    chapter: 'ch-1',
  }
}

function makeTextLayer(
  id: EntityId,
  sourceText: string | null,
  translationText: string | null,
): Layer {
  return {
    type: 'text',
    id,
    parent: null,
    geometry: null,
    angle_degrees: null,
    visibility: { visible: true, opacity: 1 },
    content: {
      id,
      source: sourceText === null ? null : { text: sourceText, language: 'ja' },
      translation: translationText === null ? null : { text: translationText, language: 'en' },
      role: null,
      source_region: null,
    },
    typography: null,
    layout: 'paragraph',
    automatic_region: null,
    speaker: null,
    balloon_shape: null,
  }
}

function makePage(id: EntityId, label: string, layers: Layer[]): Page {
  return {
    id,
    label,
    size: { width: 800, height: 1200 },
    layers,
    regions: [],
  }
}

describe('replaceTextOccurrences', () => {
  it('returns the input unchanged when needle is empty', () => {
    expect(replaceTextOccurrences('Hello world', '', 'X', false)).toBe('Hello world')
    expect(replaceTextOccurrences('Hello world', '', 'X', true)).toBe('Hello world')
  })

  it('replaces occurrences respecting case sensitivity', () => {
    expect(replaceTextOccurrences('Haruka met haruka and HARUKA', 'Haruka', 'Hana', true)).toBe(
      'Hana met haruka and HARUKA',
    )
    expect(replaceTextOccurrences('Haruka met haruka and HARUKA', 'Haruka', 'Hana', false)).toBe(
      'Hana met Hana and Hana',
    )
  })

  it('treats regex metacharacters in needle and $1/$& tokens in replacement literally', () => {
    expect(
      replaceTextOccurrences('Cost is [A]+ and [a]+', '[A]+', '$1/$&/$$', false),
    ).toBe('Cost is $1/$&/$$ and $1/$&/$$')
    expect(
      replaceTextOccurrences('Price: (100) vs (100)', '(100)', '$1+$&', true),
    ).toBe('Price: $1+$& vs $1+$&')
  })
})

describe('scanPagesTextMatches', () => {
  it('returns an empty list without loading pages when findText is empty', async () => {
    const loadPage = vi.fn<(_pageId: EntityId) => Promise<Page | null>>()
    const matches = await scanPagesTextMatches({
      pages: [makeSummary('p1', 'Page 1')],
      findText: '',
      caseSensitive: false,
      loadPage,
    })

    expect(matches).toEqual([])
    expect(loadPage).not.toHaveBeenCalled()
  })

  it('scans multiple pages in order and skips null pages, non-text layers, and empty translations', async () => {
    const pagesById: Record<string, Page | null> = {
      p1: makePage('p1', 'Page 1', [
        {
          type: 'raster',
          id: 'raster-1',
          parent: null,
          visibility: { visible: true, opacity: 1 },
          image: null,
          name: 'Base',
          kind: 'base',
        },
        makeTextLayer('t1', '春香！', 'Haruka!'),
        makeTextLayer('t2', '無言', ''),
        makeTextLayer('t3', null, 'HARUKA came back'),
      ]),
      p2: null,
      p3: makePage('p3', 'Page 3 Fallback', [
        makeTextLayer('t4', '春香さん', 'Haruka-san'),
        makeTextLayer('t5', '別', null),
      ]),
    }

    const loadPage = vi.fn(async (pageId: EntityId) => pagesById[pageId] ?? null)

    const insensitive = await scanPagesTextMatches({
      pages: [
        makeSummary('p1', 'Page 1'),
        makeSummary('p2', 'Missing Page'),
        makeSummary('p3', ''),
      ],
      findText: 'haruka',
      caseSensitive: false,
      loadPage,
    })

    const expected: ProjectTextMatch[] = [
      {
        pageId: 'p1',
        pageLabel: 'Page 1',
        layerId: 't1',
        sourceText: '春香！',
        translationText: 'Haruka!',
      },
      {
        pageId: 'p1',
        pageLabel: 'Page 1',
        layerId: 't3',
        sourceText: '',
        translationText: 'HARUKA came back',
      },
      {
        pageId: 'p3',
        pageLabel: 'Page 3 Fallback',
        layerId: 't4',
        sourceText: '春香さん',
        translationText: 'Haruka-san',
      },
    ]
    expect(insensitive).toEqual(expected)

    const sensitive = await scanPagesTextMatches({
      pages: [makeSummary('p1', 'Page 1'), makeSummary('p3', 'Page 3')],
      findText: 'HARUKA',
      caseSensitive: true,
      loadPage,
    })
    expect(sensitive).toEqual([
      {
        pageId: 'p1',
        pageLabel: 'Page 1',
        layerId: 't3',
        sourceText: '',
        translationText: 'HARUKA came back',
      },
    ])
  })
})
