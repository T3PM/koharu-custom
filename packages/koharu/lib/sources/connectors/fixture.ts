import type { SourceRegistry } from '../registry'
import {
  SourceError,
  type SourceCapabilities,
  type SourceChapter,
  type SourceConnector,
  type SourceManga,
  type SourcePage,
} from '../types'

// Minimal valid 2x2 RGBA PNG (67+ bytes, valid IHDR + zlib stored IDAT + IEND with CRC32)
function buildCrc32Table(): Uint32Array {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
}

const CRC32_TABLE = buildCrc32Table()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff
  target[offset + 1] = (value >>> 16) & 0xff
  target[offset + 2] = (value >>> 8) & 0xff
  target[offset + 3] = value & 0xff
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  writeUint32BE(out, 0, data.length)
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(data, 8)
  const crcInput = out.subarray(4, 8 + data.length)
  writeUint32BE(out, 8 + data.length, crc32(crcInput))
  return out
}

function adler32(data: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < data.length; i += 1) {
    a = (a + data[i]!) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

export function createFixturePngBytes(width = 2, height = 2): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdrData = new Uint8Array(13)
  writeUint32BE(ihdrData, 0, width)
  writeUint32BE(ihdrData, 4, height)
  ihdrData[8] = 8 // bit depth
  ihdrData[9] = 6 // RGBA
  ihdrData[10] = 0
  ihdrData[11] = 0
  ihdrData[12] = 0

  const rowStride = 1 + width * 4
  const rawScanlines = new Uint8Array(rowStride * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowStride
    rawScanlines[rowStart] = 0 // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4
      rawScanlines[px] = 240
      rawScanlines[px + 1] = 240
      rawScanlines[px + 2] = 240
      rawScanlines[px + 3] = 255
    }
  }

  // Zlib stored block (max 65535 bytes raw)
  const zlib = new Uint8Array(2 + 5 + rawScanlines.length + 4)
  zlib[0] = 0x78
  zlib[1] = 0x01
  zlib[2] = 0x01 // BFINAL=1, BTYPE=00 (stored)
  const len = rawScanlines.length
  zlib[3] = len & 0xff
  zlib[4] = (len >>> 8) & 0xff
  const nlen = (~len) & 0xffff
  zlib[5] = nlen & 0xff
  zlib[6] = (nlen >>> 8) & 0xff
  zlib.set(rawScanlines, 7)
  writeUint32BE(zlib, 7 + rawScanlines.length, adler32(rawScanlines))

  const ihdr = makePngChunk('IHDR', ihdrData)
  const idat = makePngChunk('IDAT', zlib)
  const iend = makePngChunk('IEND', new Uint8Array(0))

  const png = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length)
  let offset = 0
  png.set(sig, offset)
  offset += sig.length
  png.set(ihdr, offset)
  offset += ihdr.length
  png.set(idat, offset)
  offset += idat.length
  png.set(iend, offset)
  return png
}

export function createFixtureJpegBytes(width = 2, height = 2): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00, // APP0 JFIF
    0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff,
    width & 0xff, 0x01, 0x01, 0x11, 0x00, // SOF0
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    0x7f, 0x00, // minimal entropy bytes
    0xff, 0xd9, // EOI
  ])
}

export function createFixtureWebpBytes(width = 2, height = 2): Uint8Array {
  // Valid RIFF/WEBP container with VP8L lossless header encoding (width - 1, height - 1)
  const wMinus1 = (width - 1) & 0x3fff
  const hMinus1 = (height - 1) & 0x3fff
  const packed = (wMinus1 | (hMinus1 << 14)) >>> 0
  const vp8lPayload = new Uint8Array([
    0x2f, // VP8L signature byte
    packed & 0xff,
    (packed >>> 8) & 0xff,
    (packed >>> 16) & 0xff,
    (packed >>> 24) & 0xff,
    0x00,
    0x00,
    0x00,
  ])
  const chunkSize = vp8lPayload.length
  const riffSize = 4 + 8 + chunkSize
  const bytes = new Uint8Array(8 + riffSize)
  // "RIFF"
  bytes[0] = 0x52
  bytes[1] = 0x49
  bytes[2] = 0x46
  bytes[3] = 0x46
  bytes[4] = riffSize & 0xff
  bytes[5] = (riffSize >>> 8) & 0xff
  bytes[6] = (riffSize >>> 16) & 0xff
  bytes[7] = (riffSize >>> 24) & 0xff
  // "WEBP"
  bytes[8] = 0x57
  bytes[9] = 0x45
  bytes[10] = 0x42
  bytes[11] = 0x50
  // "VP8L"
  bytes[12] = 0x56
  bytes[13] = 0x50
  bytes[14] = 0x38
  bytes[15] = 0x4c
  bytes[16] = chunkSize & 0xff
  bytes[17] = (chunkSize >>> 8) & 0xff
  bytes[18] = (chunkSize >>> 16) & 0xff
  bytes[19] = (chunkSize >>> 24) & 0xff
  bytes.set(vp8lPayload, 20)
  return bytes
}

export interface FixturePageEntry {
  url: string
  bytes?: Uint8Array
  mimeTypeHint?: string
}

export interface FixtureChapterEntry {
  chapter: SourceChapter
  pages: FixturePageEntry[]
}

export interface FixtureMangaEntry {
  manga: SourceManga
  chapters: FixtureChapterEntry[]
}

export type FixtureFailMode =
  | 'none'
  | 'network'
  | 'http-500'
  | 'rate-limit'
  | 'malformed-json'
  | 'empty-chapters'
  | 'empty-pages'
  | 'corrupted-image'

export interface FixtureConnectorOptions {
  id?: string
  name?: string
  baseUrl?: string
  failMode?: FixtureFailMode
  catalog?: FixtureMangaEntry[]
}

function buildDefaultCatalog(sourceId: string): FixtureMangaEntry[] {
  const pngBytes = createFixturePngBytes(4, 6)
  const jpegBytes = createFixtureJpegBytes(4, 6)
  const webpBytes = createFixtureWebpBytes(4, 6)

  return [
    {
      manga: {
        id: 'fixture-koharu-chronicles',
        sourceId,
        title: 'Koharu Chronicles',
        altTitles: ['小春クロニクル'],
        author: 'Aoi Takahashi',
        description: 'Deterministic offline fixture manga for integration testing.',
        languages: ['ja', 'en'],
      },
      chapters: [
        {
          chapter: {
            id: 'fixture-ch-1',
            mangaId: 'fixture-koharu-chronicles',
            sourceId,
            chapterNumber: '1',
            volume: '1',
            title: 'First Light',
            language: 'ja',
            pageCount: 2,
          },
          pages: [
            { url: 'https://fixture.invalid/koharu/ch1/001.png', bytes: pngBytes, mimeTypeHint: 'image/png' },
            { url: 'https://fixture.invalid/koharu/ch1/002.jpg', bytes: jpegBytes, mimeTypeHint: 'image/jpeg' },
          ],
        },
        {
          chapter: {
            id: 'fixture-ch-2',
            mangaId: 'fixture-koharu-chronicles',
            sourceId,
            chapterNumber: '2',
            volume: '1',
            title: 'Paper Lanterns',
            language: 'ja',
            pageCount: 2,
          },
          pages: [
            { url: 'https://fixture.invalid/koharu/ch2/001.webp', bytes: webpBytes, mimeTypeHint: 'image/webp' },
            { url: 'https://fixture.invalid/koharu/ch2/002.png', bytes: pngBytes, mimeTypeHint: 'image/png' },
          ],
        },
      ],
    },
    {
      manga: {
        id: 'fixture-starlight-express',
        sourceId,
        title: 'Starlight Express',
        altTitles: ['星明りエクスプレス'],
        author: 'Ren Sato',
        description: 'Second deterministic offline fixture title.',
        languages: ['ja'],
      },
      chapters: [
        {
          chapter: {
            id: 'fixture-se-1',
            mangaId: 'fixture-starlight-express',
            sourceId,
            chapterNumber: '1',
            title: 'Departure',
            language: 'ja',
            pageCount: 1,
          },
          pages: [
            { url: 'https://fixture.invalid/starlight/ch1/001.png', bytes: pngBytes, mimeTypeHint: 'image/png' },
          ],
        },
      ],
    },
  ]
}

export function createFixtureConnector(options?: FixtureConnectorOptions): SourceConnector {
  const id = options?.id ?? 'fixture'
  const name = options?.name ?? 'Fixture Source'
  const baseUrl = options?.baseUrl ?? 'https://fixture.invalid'
  const failMode = options?.failMode ?? 'none'
  const catalog = options?.catalog ?? buildDefaultCatalog(id)

  const capabilities: SourceCapabilities = {
    supportsSearch: true,
    supportsPopular: true,
    supportsCustomBaseUrl: false,
  }

  function throwIfFailMode(stage: 'catalog' | 'chapters' | 'pages' | 'image', signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new SourceError('CANCELLED', 'Fixture request cancelled.', { sourceId: id })
    }
    if (stage !== 'image' && failMode === 'network') {
      throw new SourceError('SOURCE_UNREACHABLE', 'Fixture network failure.', { sourceId: id })
    }
    if (stage !== 'image' && failMode === 'http-500') {
      throw new SourceError('HTTP_ERROR', 'Fixture HTTP 500 error.', { status: 500, sourceId: id })
    }
    if (stage !== 'image' && failMode === 'rate-limit') {
      throw new SourceError('RATE_LIMITED', 'Fixture rate limit exceeded.', {
        status: 429,
        retryAfterMs: 500,
        sourceId: id,
      })
    }
    if (stage !== 'image' && failMode === 'malformed-json') {
      throw new SourceError('MALFORMED_RESPONSE', 'Fixture malformed JSON payload.', {
        sourceId: id,
      })
    }
  }

  async function listPopular(signal?: AbortSignal): Promise<SourceManga[]> {
    throwIfFailMode('catalog', signal)
    return catalog.map((entry) => entry.manga)
  }

  async function searchManga(query: string, signal?: AbortSignal): Promise<SourceManga[]> {
    throwIfFailMode('catalog', signal)
    const q = query.trim().toLowerCase()
    if (!q) return catalog.map((entry) => entry.manga)
    return catalog
      .map((entry) => entry.manga)
      .filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          (m.author?.toLowerCase().includes(q) ?? false) ||
          (m.altTitles?.some((alt) => alt.toLowerCase().includes(q)) ?? false),
      )
  }

  async function listChapters(mangaId: string, signal?: AbortSignal): Promise<SourceChapter[]> {
    throwIfFailMode('chapters', signal)
    if (failMode === 'empty-chapters') return []
    const entry = catalog.find((item) => item.manga.id === mangaId)
    return entry ? entry.chapters.map((c) => c.chapter) : []
  }

  async function fetchChapterPages(chapterId: string, signal?: AbortSignal): Promise<SourcePage[]> {
    throwIfFailMode('pages', signal)
    if (failMode === 'empty-pages') return []
    for (const entry of catalog) {
      const ch = entry.chapters.find((c) => c.chapter.id === chapterId)
      if (ch) {
        return ch.pages.map((p, index) => ({
          index,
          url: p.url,
          mimeTypeHint: p.mimeTypeHint,
        }))
      }
    }
    return []
  }

  async function fetchImageBytes(page: SourcePage, signal?: AbortSignal): Promise<Uint8Array> {
    throwIfFailMode('image', signal)
    if (failMode === 'corrupted-image') {
      return new TextEncoder().encode('<html>502 Bad Gateway</html>')
    }
    for (const entry of catalog) {
      for (const ch of entry.chapters) {
        const matched = ch.pages.find((p) => p.url === page.url)
        if (matched) {
          return matched.bytes ?? createFixturePngBytes()
        }
      }
    }
    return createFixturePngBytes()
  }

  return {
    id,
    name,
    baseUrl,
    capabilities,
    listPopular,
    searchManga,
    listChapters,
    fetchChapterPages,
    fetchImageBytes,
  }
}

export function registerFixtureSources(
  registry: SourceRegistry,
  options?: FixtureConnectorOptions,
): SourceConnector {
  const connector = createFixtureConnector(options)
  registry.registerConnector(connector, {
    builtIn: false,
    kind: 'fixture',
  })
  return connector
}
