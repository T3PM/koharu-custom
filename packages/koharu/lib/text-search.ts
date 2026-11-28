import type { EntityId, Page, PageSummary } from '@koharu/bridge/protocol'

import { isTextLayer } from '@/lib/document'

export type ProjectTextMatch = {
  pageId: EntityId
  pageLabel: string
  layerId: EntityId
  sourceText: string
  translationText: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function replaceTextOccurrences(
  input: string,
  needle: string,
  replacement: string,
  caseSensitive: boolean,
): string {
  if (!needle) return input
  if (caseSensitive) {
    return input.split(needle).join(replacement)
  }
  // Function replacer prevents `$1`/`$&` patterns in `replacement` from expanding.
  return input.replace(new RegExp(escapeRegExp(needle), 'gi'), () => replacement)
}

export async function scanPagesTextMatches(input: {
  pages: readonly PageSummary[]
  findText: string
  caseSensitive: boolean
  loadPage: (pageId: EntityId) => Promise<Page | null>
}): Promise<ProjectTextMatch[]> {
  const { pages, findText, caseSensitive, loadPage } = input
  if (!findText) return []

  const needle = caseSensitive ? findText : findText.toLowerCase()
  const found: ProjectTextMatch[] = []

  for (const entry of pages) {
    const resolvedPage = await loadPage(entry.id)
    if (!resolvedPage) continue

    for (const layer of resolvedPage.layers) {
      if (!isTextLayer(layer)) continue
      const translationText = layer.content.translation?.text ?? ''
      if (!translationText) continue

      const haystack = caseSensitive ? translationText : translationText.toLowerCase()
      if (haystack.includes(needle)) {
        found.push({
          pageId: resolvedPage.id,
          pageLabel: entry.label || resolvedPage.label,
          layerId: layer.id,
          sourceText: layer.content.source?.text ?? '',
          translationText,
        })
      }
    }
  }

  return found
}
