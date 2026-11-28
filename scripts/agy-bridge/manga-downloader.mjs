import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MANGADEX_API_BASE = 'https://api.mangadex.org'
const MANGADEX_UPLOADS_BASE = 'https://uploads.mangadex.org'
const MAX_FEED_PAGES = 50
const DEFAULT_RETRY_COUNT = 2

const NON_CHAPTER_IMG_RE =
  /\b(avatar|icon|favicon|logo|banner|ads?|advert|sponsor|badge|emoji|spinner|loader|loading|placeholder|thumbnail|thumb|button|btn|social|discord|patreon|kofi|ko-fi|paypal|gravatar)\b/i

const CHAPTER_LINK_RE = /chapter[-_/]|ch[-_/]|episode_no=|viewer/i

function unbracketIpv6(hostname) {
  const lower = hostname.toLowerCase()
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
}

function parseIpv4(host) {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const octets = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    octets.push(num)
  }
  return octets
}

function isBlockedIpv4(octets) {
  const [a, b] = octets
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

function parseIpv6Hextets(host) {
  if (!host.includes(':') || host.includes('%')) return null
  const halves = host.split('::')
  if (halves.length > 2) return null

  const parseGroups = (segment) => {
    if (!segment) return []
    const tokens = segment.split(':')
    const out = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = parseIpv4(tok)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null
        out.push(Number.parseInt(tok, 16))
      }
    }
    return out
  }

  const left = parseGroups(halves[0])
  if (!left) return null
  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parseGroups(halves[1])
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

function isBlockedIpv6(host) {
  if (host.includes('%')) return true
  const hextets = parseIpv6Hextets(host)
  if (!hextets) return false

  const isAllZeroPrefix = (count) => hextets.slice(0, count).every((h) => h === 0)
  if (isAllZeroPrefix(8)) return true
  if (isAllZeroPrefix(7) && hextets[7] === 1) return true
  if ((hextets[0] & 0xfe00) === 0xfc00) return true
  if ((hextets[0] & 0xffc0) === 0xfe80) return true

  // Check IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses
  if (isAllZeroPrefix(5) && (hextets[5] === 0xffff || hextets[5] === 0)) {
    const octets = [
      (hextets[6] >> 8) & 0xff,
      hextets[6] & 0xff,
      (hextets[7] >> 8) & 0xff,
      hextets[7] & 0xff,
    ]
    if (isBlockedIpv4(octets)) return true
  }

  return false
}

/**
 * Validates that a remote URL uses http/https, has no embedded credentials,
 * and does not target loopback, private, link-local, or internal hosts.
 * @param {string} rawUrl
 * @returns {URL}
 */
export function validateRemoteUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('URL must be a non-empty string.')
  }

  let parsed
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`)
  }

  if (parsed.username || parsed.password) {
    throw new Error('URL must not contain embedded username or password credentials.')
  }

  const host = unbracketIpv6(parsed.hostname)
  if (!host) {
    throw new Error('URL hostname is missing.')
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked local or internal hostname: ${host}`)
  }

  const ipv4 = parseIpv4(host)
  if (ipv4 && isBlockedIpv4(ipv4)) {
    throw new Error(`Blocked private or reserved IPv4 address: ${host}`)
  }

  if (host.includes(':') && isBlockedIpv6(host)) {
    throw new Error(`Blocked loopback, private, or link-local IPv6 address: ${host}`)
  }

  return parsed
}

function normalizeFetch(fetchFn) {
  const fn = fetchFn ?? globalThis.fetch
  if (typeof fn !== 'function') {
    throw new Error('A fetch function is required.')
  }
  return fn
}

async function fetchJson(url, { fetchFn, headers = {} } = {}) {
  const fn = normalizeFetch(fetchFn)
  const response = await fn(url, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json',
      ...headers,
    },
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`)
  }
  return response.json()
}

function pickLocalizedText(map, preferredLang) {
  if (!map || typeof map !== 'object') return ''
  const order = []
  if (preferredLang && preferredLang !== 'all') order.push(preferredLang)
  order.push('en', 'ja-ro', 'ja', 'ko-ro', 'ko')
  for (const key of order) {
    if (typeof map[key] === 'string' && map[key].trim()) {
      return map[key].trim()
    }
  }
  for (const value of Object.values(map)) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return ''
}

function extractMangaDexTitle(attributes, preferredLang) {
  const primary = pickLocalizedText(attributes?.title, preferredLang)
  if (primary) return primary
  if (Array.isArray(attributes?.altTitles)) {
    for (const alt of attributes.altTitles) {
      const text = pickLocalizedText(alt, preferredLang)
      if (text) return text
    }
  }
  return 'Untitled'
}

function extractMangaDexCoverUrl(manga) {
  const rels = Array.isArray(manga?.relationships) ? manga.relationships : []
  const cover = rels.find((rel) => rel?.type === 'cover_art' && rel?.attributes?.fileName)
  if (!cover) return null
  return `${MANGADEX_UPLOADS_BASE}/covers/${manga.id}/${cover.attributes.fileName}.256.jpg`
}

function mapMangaDexChapter(chapter) {
  const attrs = chapter?.attributes || {}
  const id = chapter?.id || ''
  return {
    id,
    number: attrs.chapter ?? null,
    title: typeof attrs.title === 'string' ? attrs.title.trim() : '',
    language: attrs.translatedLanguage || '',
    url: `https://mangadex.org/chapter/${id}`,
    pageCount: Number(attrs.pages ?? 0),
  }
}

/**
 * Searches MangaDex for manga titles matching the query.
 * @param {{ query: string, lang?: string, limit?: number, fetchFn?: typeof fetch }} options
 */
export async function searchMangaDex({ query, lang, limit = 15, fetchFn = globalThis.fetch } = {}) {
  if (typeof query !== 'string' || !query.trim()) {
    throw new Error('Search query must be a non-empty string.')
  }

  const clampedLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 15)))
  const params = new URLSearchParams()
  params.set('title', query.trim())
  params.set('limit', String(clampedLimit))
  params.append('includes[]', 'cover_art')
  params.append('contentRating[]', 'safe')
  params.append('contentRating[]', 'suggestive')
  params.append('contentRating[]', 'erotica')
  if (lang && lang !== 'all') {
    params.append('availableTranslatedLanguage[]', lang)
  }

  const payload = await fetchJson(`${MANGADEX_API_BASE}/manga?${params.toString()}`, { fetchFn })
  const items = Array.isArray(payload?.data) ? payload.data : []

  return items.map((manga) => ({
    id: manga.id,
    source: 'mangadex',
    title: extractMangaDexTitle(manga.attributes, lang),
    description: pickLocalizedText(manga.attributes?.description, lang),
    coverUrl: extractMangaDexCoverUrl(manga),
    url: `https://mangadex.org/title/${manga.id}`,
  }))
}

function parseMangaDexTarget(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase()
  if (host !== 'mangadex.org' && host !== 'www.mangadex.org') return null

  const titleMatch = parsedUrl.pathname.match(/^\/title\/([0-9a-f-]{36})(?:\/|$)/i)
  if (titleMatch) return { kind: 'title', id: titleMatch[1] }

  const chapterMatch = parsedUrl.pathname.match(/^\/chapter\/([0-9a-f-]{36})(?:\/|$)/i)
  if (chapterMatch) return { kind: 'chapter', id: chapterMatch[1] }

  return null
}

async function inspectMangaDexTitle(mangaId, sourceUrl, lang, fetchFn) {
  const mangaUrl = `${MANGADEX_API_BASE}/manga/${mangaId}?includes[]=cover_art`
  const mangaResp = await fetchJson(mangaUrl, { fetchFn })
  const mangaData = mangaResp?.data
  if (!mangaData) {
    throw new Error(`MangaDex title not found: ${mangaId}`)
  }

  const allRawChapters = []
  let offset = 0
  let total = Infinity

  for (let page = 0; page < MAX_FEED_PAGES && offset < total; page += 1) {
    const feedParams = new URLSearchParams()
    feedParams.set('limit', '100')
    feedParams.set('offset', String(offset))
    feedParams.set('order[chapter]', 'asc')
    if (lang && lang !== 'all') {
      feedParams.append('translatedLanguage[]', lang)
    }

    const feedResp = await fetchJson(
      `${MANGADEX_API_BASE}/manga/${mangaId}/feed?${feedParams.toString()}`,
      { fetchFn },
    )
    const batch = Array.isArray(feedResp?.data) ? feedResp.data : []
    if (batch.length === 0) break

    allRawChapters.push(...batch)
    total = Number.isFinite(Number(feedResp?.total)) ? Number(feedResp.total) : allRawChapters.length
    offset += batch.length
  }

  const nonExternalOnly = allRawChapters.filter((ch) => {
    const pages = Number(ch?.attributes?.pages ?? 0)
    const hasExternal = Boolean(ch?.attributes?.externalUrl)
    return !(pages === 0 && hasExternal)
  })
  const selectedChapters = nonExternalOnly.length > 0 ? nonExternalOnly : allRawChapters

  return {
    source: 'mangadex',
    title: extractMangaDexTitle(mangaData.attributes, lang),
    coverUrl: extractMangaDexCoverUrl(mangaData),
    url: sourceUrl,
    chapters: selectedChapters.map(mapMangaDexChapter),
  }
}

async function inspectMangaDexChapter(chapterId, sourceUrl, fetchFn) {
  const resp = await fetchJson(`${MANGADEX_API_BASE}/chapter/${chapterId}`, { fetchFn })
  const ch = resp?.data
  if (!ch) {
    throw new Error(`MangaDex chapter not found: ${chapterId}`)
  }

  const mapped = mapMangaDexChapter(ch)
  const labelParts = []
  if (mapped.number) labelParts.push(`Chapter ${mapped.number}`)
  if (mapped.title) labelParts.push(mapped.title)

  return {
    source: 'mangadex',
    title: labelParts.join(' - ') || `MangaDex Chapter ${chapterId.slice(0, 8)}`,
    coverUrl: null,
    url: sourceUrl,
    chapters: [{ ...mapped, url: sourceUrl }],
  }
}

function decodeHtmlEntities(str) {
  if (!str) return ''
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
}

function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function parseAttributes(tagText) {
  const attrs = {}
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match
  while ((match = attrRe.exec(tagText)) !== null) {
    const key = match[1].toLowerCase()
    const val = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
    attrs[key] = val
  }
  return attrs
}

function extractMetaContent(html, keyName) {
  const metaRe = /<meta\b[^>]*>/gi
  let match
  while ((match = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(match[0])
    const prop = (attrs.property || attrs.name || '').toLowerCase()
    if (prop === keyName.toLowerCase() && attrs.content) {
      return attrs.content.trim()
    }
  }
  return ''
}

function extractHtmlTitle(html) {
  const ogTitle = extractMetaContent(html, 'og:title')
  if (ogTitle) return ogTitle
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch) {
    const cleaned = stripTags(titleMatch[1])
    if (cleaned) return cleaned
  }
  return ''
}

function resolveImageUrl(rawSrc, baseUrl) {
  if (!rawSrc || typeof rawSrc !== 'string') return null
  const trimmed = rawSrc.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed === 'about:blank') return null
  try {
    const resolved = new URL(trimmed, baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    return resolved.toString()
  } catch {
    return null
  }
}

function extractBalancedJsonObject(text, startIndex) {
  const openIdx = text.indexOf('{', startIndex)
  if (openIdx === -1) return null

  let depth = 0
  let inString = false
  let quoteChar = ''
  let escaped = false

  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quoteChar) {
        inString = false
      }
      continue
    }

    if (ch === '"' || ch === "'") {
      inString = true
      quoteChar = ch
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return text.slice(openIdx, i + 1)
      }
    }
  }
  return null
}

function extractBalancedElementBlock(html, openTagRegex) {
  const match = openTagRegex.exec(html)
  if (!match) return ''
  const tagNameMatch = match[0].match(/^<\s*([a-zA-Z0-9]+)/)
  const tagName = tagNameMatch ? tagNameMatch[1].toLowerCase() : 'div'
  const startIdx = match.index + match[0].length
  const tokenRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi')
  tokenRe.lastIndex = startIdx

  let depth = 1
  let token
  while ((token = tokenRe.exec(html)) !== null) {
    if (token[1]) {
      depth -= 1
      if (depth === 0) {
        return html.slice(startIdx, token.index)
      }
    } else if (!token[0].endsWith('/>')) {
      depth += 1
    }
  }
  return html.slice(startIdx)
}

function collectOrderedImageUrls(fragment, baseUrl, attrPriority, filterNoise = true) {
  const imgRe = /<img\b[^>]*>/gi
  const seen = new Set()
  const urls = []
  let match

  while ((match = imgRe.exec(fragment)) !== null) {
    const attrs = parseAttributes(match[0])
    let rawSrc = ''
    for (const attr of attrPriority) {
      if (attrs[attr] && !attrs[attr].trim().startsWith('data:')) {
        rawSrc = attrs[attr]
        break
      }
    }
    const resolved = resolveImageUrl(rawSrc, baseUrl)
    if (!resolved) continue

    if (filterNoise) {
      const parsed = new URL(resolved)
      if (/\.svg(?:$|\?)/i.test(parsed.pathname)) continue
      const contextText = `${resolved} ${attrs.class || ''} ${attrs.id || ''} ${attrs.alt || ''}`
      if (NON_CHAPTER_IMG_RE.test(contextText)) continue

      const width = Number(attrs.width)
      const height = Number(attrs.height)
      if ((Number.isFinite(width) && width > 0 && width <= 48) ||
          (Number.isFinite(height) && height > 0 && height <= 48)) {
        continue
      }
    }

    if (!seen.has(resolved)) {
      seen.add(resolved)
      urls.push(resolved)
    }
  }

  return urls
}

function extractThemesiaImages(html, baseUrl) {
  const callRe = /ts_reader\.run\s*\(/gi
  let match
  while ((match = callRe.exec(html)) !== null) {
    const jsonSlice = extractBalancedJsonObject(html, match.index + match[0].length)
    if (!jsonSlice) continue
    try {
      const data = JSON.parse(jsonSlice)
      const sources = Array.isArray(data?.sources) ? data.sources : []
      for (const src of sources) {
        if (!Array.isArray(src?.images) || src.images.length === 0) continue
        const resolved = src.images
          .map((item) => resolveImageUrl(item, baseUrl))
          .filter(Boolean)
        if (resolved.length > 0) return resolved
      }
    } catch {
      // Ignore malformed script blocks and continue scanning
    }
  }
  return []
}

function extractWebtoonImages(html, baseUrl) {
  const block = extractBalancedElementBlock(
    html,
    /<[a-zA-Z0-9]+\b[^>]*\bid\s*=\s*["']_imageList["'][^>]*>/i,
  )
  if (!block) return []
  return collectOrderedImageUrls(block, baseUrl, ['data-url', 'src'], true)
}

function extractMadaraImages(html, baseUrl) {
  const block = extractBalancedElementBlock(
    html,
    /<[a-zA-Z0-9]+\b[^>]*\bclass\s*=\s*["'][^"']*\breading-content\b[^"']*["'][^>]*>/i,
  )
  if (!block) return []
  return collectOrderedImageUrls(
    block,
    baseUrl,
    ['data-src', 'data-lazy-src', 'data-original', 'src'],
    true,
  )
}

function extractGenericReaderImages(html, baseUrl) {
  const containerPatterns = [
    /<[a-zA-Z0-9]+\b[^>]*\bid\s*=\s*["'](?:readerarea|chapter-content|chapter_content|viewer-cnt|manga-reader)["'][^>]*>/i,
    /<[a-zA-Z0-9]+\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:readerarea|reader-area|chapter-content|chapter_content|viewer-cnt|comic-pages|manga-reader|read-content|images-container)\b[^"']*["'][^>]*>/i,
  ]

  for (const pattern of containerPatterns) {
    const block = extractBalancedElementBlock(html, pattern)
    if (!block) continue
    const urls = collectOrderedImageUrls(
      block,
      baseUrl,
      ['data-src', 'data-lazy-src', 'data-url', 'data-original', 'src'],
      true,
    )
    if (urls.length > 0) return urls
  }

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const scope = bodyMatch ? bodyMatch[1] : html
  return collectOrderedImageUrls(
    scope,
    baseUrl,
    ['data-src', 'data-lazy-src', 'data-url', 'data-original', 'src'],
    true,
  )
}

function extractChapterImagesFromHtml(html, baseUrl) {
  const themesia = extractThemesiaImages(html, baseUrl)
  if (themesia.length > 0) return themesia

  const webtoon = extractWebtoonImages(html, baseUrl)
  if (webtoon.length > 0) return webtoon

  const madara = extractMadaraImages(html, baseUrl)
  if (madara.length > 0) return madara

  return extractGenericReaderImages(html, baseUrl)
}

function inferChapterNumber(text, href) {
  const fromText = text.match(/(?:chapter|ch\.?|episode|ep\.?)\s*(\d+(?:\.\d+)?)/i)
  if (fromText) return fromText[1]
  const fromUrl = href.match(/(?:chapter[-_/]|ch[-_/]|episode_no=)(\d+(?:\.\d+)?)/i)
  if (fromUrl) return fromUrl[1]
  return null
}

function extractAnchorsFromHtml(fragment, baseUrl, lang, seenUrls, out, requireChapterHref) {
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match
  while ((match = anchorRe.exec(fragment)) !== null) {
    const attrs = parseAttributes(`<a ${match[1]}>`)
    const href = attrs.href?.trim()
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue

    let resolved
    try {
      resolved = new URL(href, baseUrl)
    } catch {
      continue
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue

    const finalUrl = resolved.toString()
    if (requireChapterHref && !CHAPTER_LINK_RE.test(finalUrl)) continue
    if (seenUrls.has(finalUrl)) continue

    seenUrls.add(finalUrl)
    const label = stripTags(match[2]) || attrs.title || finalUrl
    out.push({
      id: finalUrl,
      number: inferChapterNumber(label, finalUrl),
      title: label,
      language: lang && lang !== 'all' ? lang : '',
      url: finalUrl,
      pageCount: null,
    })
  }
}

function extractChapterListFromHtml(html, baseUrl, lang) {
  const chapters = []
  const seenUrls = new Set()

  const containerPatterns = [
    /<[a-zA-Z0-9]+\b[^>]*\bclass\s*=\s*["'][^"']*\bwp-manga-chapter\b[^"']*["'][^>]*>/gi,
    /<[a-zA-Z0-9]+\b[^>]*\bid\s*=\s*["'](?:chapterlist|_listUl)["'][^>]*>/gi,
  ]

  for (const pattern of containerPatterns) {
    let match
    while ((match = pattern.exec(html)) !== null) {
      const subHtml = html.slice(match.index)
      const block = extractBalancedElementBlock(subHtml, /^<[a-zA-Z0-9]+\b[^>]*>/i)
      if (block) {
        extractAnchorsFromHtml(block, baseUrl, lang, seenUrls, chapters, false)
      }
    }
  }

  if (chapters.length === 0) {
    extractAnchorsFromHtml(html, baseUrl, lang, seenUrls, chapters, true)
  }

  return chapters
}

async function inspectGenericWebPage(parsedUrl, lang, fetchFn) {
  const fn = normalizeFetch(fetchFn)
  const response = await fn(parsedUrl.toString(), {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Referer: `${parsedUrl.origin}/`,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  })

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${parsedUrl.toString()}`)
  }

  const finalUrl = response.url
    ? validateRemoteUrl(response.url).toString()
    : parsedUrl.toString()

  const html = await response.text()
  const title = extractHtmlTitle(html) || new URL(finalUrl).hostname
  const coverRaw = extractMetaContent(html, 'og:image')
  const coverUrl = resolveImageUrl(coverRaw, finalUrl)

  const pageUrls = extractChapterImagesFromHtml(html, finalUrl)
  const extractedLinks = extractChapterListFromHtml(html, finalUrl, lang)

  const chapters = []
  if (pageUrls.length > 0) {
    chapters.push({
      id: finalUrl,
      number: inferChapterNumber(title, finalUrl) || '1',
      title,
      language: lang && lang !== 'all' ? lang : '',
      url: finalUrl,
      pageCount: pageUrls.length,
      pageUrls,
      referer: finalUrl,
    })
  }

  for (const link of extractedLinks) {
    if (link.url !== finalUrl) {
      chapters.push(link)
    }
  }

  return {
    source: 'web',
    title,
    coverUrl,
    url: finalUrl,
    chapters,
  }
}

/**
 * Inspects a MangaDex title/chapter URL or a generic manga/webtoon HTML page.
 * @param {{ url: string, lang?: string, fetchFn?: typeof fetch }} options
 */
export async function inspectSourceUrl({ url, lang, fetchFn = globalThis.fetch } = {}) {
  const parsedUrl = validateRemoteUrl(url)
  const mdTarget = parseMangaDexTarget(parsedUrl)

  if (mdTarget?.kind === 'title') {
    return inspectMangaDexTitle(mdTarget.id, parsedUrl.toString(), lang, fetchFn)
  }
  if (mdTarget?.kind === 'chapter') {
    return inspectMangaDexChapter(mdTarget.id, parsedUrl.toString(), fetchFn)
  }
  return inspectGenericWebPage(parsedUrl, lang, fetchFn)
}

function detectImageExtension(bytes) {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a) {
    return '.png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return '.jpg'
  }
  if (bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50) {
    return '.webp'
  }
  return null
}

function buildSafeSlug(title) {
  const raw = typeof title === 'string' ? title.trim().toLowerCase() : ''
  const slug = raw
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug || 'manga'
}

function formatChapterLabel(chapter, index) {
  const num = chapter?.number ? String(chapter.number).trim() : ''
  const title = typeof chapter?.title === 'string' ? chapter.title.trim() : ''
  if (num && title && !title.toLowerCase().includes(`chapter ${num.toLowerCase()}`)) {
    return `Ch. ${num} - ${title}`
  }
  if (num) return `Ch. ${num}`
  if (title) return title
  return `Chapter ${index + 1}`
}

function extractMangaDexChapterId(chapter) {
  if (typeof chapter?.url === 'string') {
    const m = chapter.url.match(/mangadex\.org\/chapter\/([0-9a-f-]{36})/i)
    if (m) return m[1]
  }
  if (typeof chapter?.id === 'string' && /^[0-9a-f-]{36}$/i.test(chapter.id)) {
    return chapter.id
  }
  return null
}

async function resolveChapterPageJobs(chapter, fetchFn) {
  if (Array.isArray(chapter?.pageUrls) && chapter.pageUrls.length > 0) {
    return chapter.pageUrls.map((pageUrl) => ({
      url: pageUrl,
      referer: chapter.referer || chapter.url || `${new URL(pageUrl).origin}/`,
    }))
  }

  const mdChapterId = extractMangaDexChapterId(chapter)
  if (mdChapterId && (chapter?.source === 'mangadex' || !chapter?.url || /mangadex\.org/i.test(chapter.url))) {
    const atHome = await fetchJson(`${MANGADEX_API_BASE}/at-home/server/${mdChapterId}`, { fetchFn })
    const baseUrl = typeof atHome?.baseUrl === 'string' ? atHome.baseUrl.replace(/\/+$/, '') : ''
    const hash = atHome?.chapter?.hash
    const dataFiles = Array.isArray(atHome?.chapter?.data) ? atHome.chapter.data : []
    const saverFiles = Array.isArray(atHome?.chapter?.dataSaver) ? atHome.chapter.dataSaver : []
    const useData = dataFiles.length > 0
    const files = useData ? dataFiles : saverFiles
    const quality = useData ? 'data' : 'dataSaver'

    if (!baseUrl || !hash || files.length === 0) return []
    return files.map((fileName) => ({
      url: `${baseUrl}/${quality}/${hash}/${fileName}`,
      referer: 'https://mangadex.org/',
    }))
  }

  if (typeof chapter?.url === 'string' && chapter.url.trim()) {
    const inspected = await inspectSourceUrl({
      url: chapter.url,
      lang: chapter.language,
      fetchFn,
    })
    const withPages = inspected.chapters.find(
      (entry) => Array.isArray(entry.pageUrls) && entry.pageUrls.length > 0,
    )
    if (withPages) {
      return withPages.pageUrls.map((pageUrl) => ({
        url: pageUrl,
        referer: withPages.referer || inspected.url,
      }))
    }
  }

  return []
}

async function fetchImageWithRetries(url, referer, fetchFn, maxRetries = DEFAULT_RETRY_COUNT) {
  const validated = validateRemoteUrl(url)
  const fn = normalizeFetch(fetchFn)

  let lastError = null
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fn(validated.toString(), {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: referer || `${validated.origin}/`,
          Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
        },
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      if (response.url) {
        validateRemoteUrl(response.url)
      }
      const buffer = new Uint8Array(await response.arrayBuffer())
      const ext = detectImageExtension(buffer)
      if (!ext) {
        return null
      }
      return { buffer, ext }
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || new Error(`Failed to fetch image: ${url}`)
}

async function runWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1))
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      await worker(items[current], current)
    }
  })
  await Promise.all(workers)
}

/**
 * Downloads selected chapters into an ordered Koharu-compatible staging folder.
 * @param {{ title?: string, chapters: Array<object>, stagingBaseDir?: string, concurrency?: number, fetchFn?: typeof fetch }} options
 */
export async function downloadChaptersToStaging({
  title,
  chapters,
  stagingBaseDir = path.join(os.tmpdir(), 'koharu-downloads'),
  concurrency = 3,
  fetchFn = globalThis.fetch,
} = {}) {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new Error('At least one chapter is required to download.')
  }

  const projectName = typeof title === 'string' && title.trim() ? title.trim() : 'Downloaded Manga'
  const safeSlug = buildSafeSlug(projectName)
  const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`
  const stagingDir = path.join(stagingBaseDir, `${safeSlug}-${uniqueSuffix}`)
  await fs.mkdir(stagingDir, { recursive: true })

  let downloadedPages = 0
  let failedPages = 0
  const chapterSummaries = []

  try {
    for (let chIdx = 0; chIdx < chapters.length; chIdx += 1) {
      const chapter = chapters[chIdx]
      const chPad = String(chIdx + 1).padStart(4, '0')
      const label = formatChapterLabel(chapter, chIdx)

      let jobs = []
      try {
        jobs = await resolveChapterPageJobs(chapter, fetchFn)
      } catch {
        chapterSummaries.push({ label, pageCount: 0 })
        continue
      }

      let chapterPages = 0
      await runWithConcurrency(jobs, concurrency, async (job, pageIdx) => {
        try {
          const result = await fetchImageWithRetries(job.url, job.referer, fetchFn)
          if (!result) {
            failedPages += 1
            return
          }
          const pagePad = String(pageIdx + 1).padStart(4, '0')
          const filePath = path.join(stagingDir, `${chPad}_${pagePad}${result.ext}`)
          await fs.writeFile(filePath, result.buffer)
          downloadedPages += 1
          chapterPages += 1
        } catch {
          failedPages += 1
        }
      })

      chapterSummaries.push({ label, pageCount: chapterPages })
    }

    if (downloadedPages === 0) {
      await fs.rm(stagingDir, { recursive: true, force: true })
      throw new Error(`Failed to download any valid image pages for "${projectName}".`)
    }

    return {
      stagingDir,
      projectName,
      downloadedPages,
      failedPages,
      chapters: chapterSummaries,
    }
  } catch (err) {
    if (downloadedPages === 0) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
    }
    throw err
  }
}
