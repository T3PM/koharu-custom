import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  downloadChaptersToStaging,
  inspectSourceUrl,
  searchMangaDex,
  validateRemoteUrl,
} from '../manga-downloader.mjs'

const PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
const JPEG_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
])
const TEXT_BYTES = new TextEncoder().encode('<html>403 Forbidden</html>')

function makeJsonResponse(payload, status = 200, url = '') {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(payload)).buffer,
  }
}

function makeTextResponse(body, status = 200, url = '') {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => body,
    json: async () => JSON.parse(body),
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  }
}

function makeBinaryResponse(bytes, status = 200, url = '') {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  }
}

test('validateRemoteUrl accepts public http/https URLs and blocks SSRF targets', () => {
  const valid = validateRemoteUrl('https://mangadex.org/title/12345678-1234-1234-1234-1234567890ab')
  assert.equal(valid.hostname, 'mangadex.org')
  assert.equal(validateRemoteUrl('http://172.15.255.254/page').hostname, '172.15.255.254')
  assert.equal(validateRemoteUrl('https://172.32.0.1/page').hostname, '172.32.0.1')
  assert.equal(validateRemoteUrl('https://100.63.255.254/page').hostname, '100.63.255.254')

  const blocked = [
    '',
    'not-a-url',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'https://user:pass@example.com/manga',
    'https://token@example.com/manga',
    'http://localhost:8080/api',
    'http://app.localhost/api',
    'http://printer.local/admin',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://service.internal/secret',
    'http://127.0.0.1/admin',
    'http://127.42.0.1/admin',
    'http://2130706433/admin',
    'http://10.0.0.5/internal',
    'http://172.16.0.1/internal',
    'http://172.31.255.254/internal',
    'http://192.168.1.1/router',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/cgnat',
    'http://100.127.255.254/cgnat',
    'http://0.0.0.0/',
    'http://[::1]:17420/health',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
  ]

  for (const target of blocked) {
    assert.throws(() => validateRemoteUrl(target), Error, `Expected rejection for ${target}`)
  }
})

test('searchMangaDex builds expected query params and maps results', async () => {
  const requests = []
  const mockFetch = async (url, init) => {
    requests.push({ url, init })
    return makeJsonResponse({
      data: [
        {
          id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          attributes: {
            title: { en: 'Solo Test', ja: 'テスト' },
            description: { th: 'เรื่องย่อทดสอบ', en: 'Test description' },
          },
          relationships: [
            { type: 'author', id: 'auth-1' },
            { type: 'cover_art', attributes: { fileName: 'cover-abc.jpg' } },
          ],
        },
      ],
    })
  }

  const results = await searchMangaDex({ query: 'Solo Test', lang: 'th', limit: 10, fetchFn: mockFetch })
  assert.equal(requests.length, 1)
  const called = new URL(requests[0].url)
  assert.equal(called.origin + called.pathname, 'https://api.mangadex.org/manga')
  assert.equal(called.searchParams.get('title'), 'Solo Test')
  assert.equal(called.searchParams.get('limit'), '10')
  assert.deepEqual(called.searchParams.getAll('includes[]'), ['cover_art'])
  assert.deepEqual(called.searchParams.getAll('contentRating[]'), ['safe', 'suggestive', 'erotica'])
  assert.deepEqual(called.searchParams.getAll('availableTranslatedLanguage[]'), ['th'])

  assert.deepEqual(results, [
    {
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      source: 'mangadex',
      title: 'Solo Test',
      description: 'เรื่องย่อทดสอบ',
      coverUrl: 'https://uploads.mangadex.org/covers/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/cover-abc.jpg.256.jpg',
      url: 'https://mangadex.org/title/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    },
  ])

  await assert.rejects(() => searchMangaDex({ query: '   ', fetchFn: mockFetch }), /non-empty/)
})

test('inspectSourceUrl handles MangaDex title pagination and externalUrl filtering', async () => {
  const mangaId = '11111111-2222-3333-4444-555555555555'
  const calls = []

  const mockFetch = async (url) => {
    calls.push(url)
    if (url.includes(`/manga/${mangaId}?`)) {
      return makeJsonResponse({
        data: {
          id: mangaId,
          attributes: { title: { en: 'Paginated Manga' } },
          relationships: [{ type: 'cover_art', attributes: { fileName: 'main.png' } }],
        },
      })
    }
    if (url.includes(`/manga/${mangaId}/feed`)) {
      const parsed = new URL(url)
      const offset = Number(parsed.searchParams.get('offset') || 0)
      if (offset === 0) {
        return makeJsonResponse({
          total: 3,
          data: [
            {
              id: 'ch-ext-only',
              attributes: {
                chapter: '1',
                title: 'External',
                translatedLanguage: 'en',
                pages: 0,
                externalUrl: 'https://external.example/ch1',
              },
            },
            {
              id: 'ch-real-1',
              attributes: { chapter: '2', title: 'Start', translatedLanguage: 'en', pages: 12, externalUrl: null },
            },
          ],
        })
      }
      return makeJsonResponse({
        total: 3,
        data: [
          {
            id: 'ch-real-2',
            attributes: { chapter: '3', title: 'Next', translatedLanguage: 'en', pages: 14, externalUrl: null },
          },
        ],
      })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const res = await inspectSourceUrl({
    url: `https://mangadex.org/title/${mangaId}/paginated-manga`,
    lang: 'en',
    fetchFn: mockFetch,
  })

  assert.equal(res.source, 'mangadex')
  assert.equal(res.title, 'Paginated Manga')
  assert.equal(res.coverUrl, `https://uploads.mangadex.org/covers/${mangaId}/main.png.256.jpg`)
  assert.equal(res.chapters.length, 2)
  assert.deepEqual(res.chapters.map((c) => c.id), ['ch-real-1', 'ch-real-2'])
  assert.ok(calls.some((u) => u.includes('offset=2')))
  assert.ok(calls.some((u) => u.includes('translatedLanguage%5B%5D=en')))
})

test('inspectSourceUrl handles MangaDex single chapter URL', async () => {
  const chId = '99999999-8888-7777-6666-555555555555'
  const res = await inspectSourceUrl({
    url: `https://mangadex.org/chapter/${chId}`,
    fetchFn: async () =>
      makeJsonResponse({
        data: {
          id: chId,
          attributes: { chapter: '42', title: 'Answer', translatedLanguage: 'th', pages: 20 },
        },
      }),
  })

  assert.equal(res.source, 'mangadex')
  assert.equal(res.coverUrl, null)
  assert.equal(res.title, 'Chapter 42 - Answer')
  assert.equal(res.chapters.length, 1)
  assert.equal(res.chapters[0].id, chId)
  assert.equal(res.chapters[0].pageCount, 20)
  assert.equal(res.chapters[0].language, 'th')
})

test('inspectSourceUrl rejects SSRF redirect targets', async () => {
  await assert.rejects(
    () =>
      inspectSourceUrl({
        url: 'https://public-manga.example/series',
        fetchFn: async () => makeTextResponse('<html></html>', 200, 'http://169.254.169.254/latest/meta-data/'),
      }),
    /Blocked/,
  )
})

test('inspectSourceUrl extracts Themesia, Webtoon, Madara, and generic HTML patterns', async () => {
  // 1. Themesia ts_reader.run + #chapterlist
  const themesiaHtml = `
    <html>
      <head>
        <meta property="og:title" content="Themesia Series Ch. 5" />
        <meta property="og:image" content="/covers/series.jpg" />
      </head>
      <body>
        <script>
          ts_reader.run({"post_id":10,"sources":[{"source":"CDN","images":["https://cdn.example/p1.jpg","/img/p2.png"]}]});
        </script>
        <div id="chapterlist">
          <ul>
            <li><a href="/chapter-6/">Chapter 6</a></li>
            <li><a href="/chapter-5/">Chapter 5</a></li>
          </ul>
        </div>
      </body>
    </html>
  `
  const headersSeen = []
  const themesia = await inspectSourceUrl({
    url: 'https://themesia.example/chapter-5/',
    fetchFn: async (_url, init) => {
      headersSeen.push(init.headers)
      return makeTextResponse(themesiaHtml, 200, 'https://themesia.example/chapter-5/')
    },
  })
  assert.ok(headersSeen[0]['User-Agent'].includes('Mozilla/5.0'))
  assert.equal(headersSeen[0].Referer, 'https://themesia.example/')
  assert.equal(themesia.source, 'web')
  assert.equal(themesia.title, 'Themesia Series Ch. 5')
  assert.equal(themesia.coverUrl, 'https://themesia.example/covers/series.jpg')
  assert.deepEqual(themesia.chapters[0].pageUrls, [
    'https://cdn.example/p1.jpg',
    'https://themesia.example/img/p2.png',
  ])
  assert.equal(themesia.chapters[1].url, 'https://themesia.example/chapter-6/')

  // 2. Naver / Webtoon #_imageList + #_listUl
  const webtoonHtml = `
    <html>
      <head><title>Webtoon Ep 12</title></head>
      <body>
        <div id="_imageList">
          <img src="data:image/gif;base64,R0lGOD" data-url="https://img.webtoon.example/ep12/01.jpg" />
          <img data-url="https://img.webtoon.example/ep12/02.jpg" />
        </div>
        <ul id="_listUl">
          <li><a href="/series/viewer?episode_no=13">Ep 13</a></li>
        </ul>
      </body>
    </html>
  `
  const webtoon = await inspectSourceUrl({
    url: 'https://webtoon.example/series/viewer?episode_no=12',
    fetchFn: async () => makeTextResponse(webtoonHtml),
  })
  assert.deepEqual(webtoon.chapters[0].pageUrls, [
    'https://img.webtoon.example/ep12/01.jpg',
    'https://img.webtoon.example/ep12/02.jpg',
  ])
  assert.equal(webtoon.chapters[1].number, '13')

  // 3. Madara .reading-content + .wp-manga-chapter
  const madaraHtml = `
    <html>
      <head><title>Madara Title</title></head>
      <body>
        <div class="reading-content">
          <div class="page-break"><img data-src="https://madara.example/01.webp" src="data:image/png;base64,AAA" /></div>
          <div class="page-break"><img data-lazy-src="https://madara.example/02.webp" /></div>
          <div class="page-break"><img src="https://madara.example/03.webp" /></div>
        </div>
        <ul>
          <li class="wp-manga-chapter"><a href="/manga/demo/chapter-2/">Chapter 2</a></li>
        </ul>
      </body>
    </html>
  `
  const madara = await inspectSourceUrl({
    url: 'https://madara.example/manga/demo/chapter-1/',
    fetchFn: async () => makeTextResponse(madaraHtml),
  })
  assert.deepEqual(madara.chapters[0].pageUrls, [
    'https://madara.example/01.webp',
    'https://madara.example/02.webp',
    'https://madara.example/03.webp',
  ])
  assert.equal(madara.chapters[1].number, '2')

  // 4. Generic reader filtering icons/avatars/banners/ads/svg/data-URI
  const genericHtml = `
    <html>
      <head><title>Generic Reader</title></head>
      <body>
        <header><img src="/assets/logo.png" class="site-logo" /></header>
        <div class="chapter-content">
          <img src="data:image/svg+xml;base64,PHN2Zz4=" />
          <img src="/icons/arrow.svg" />
          <img src="/ads/banner-promo.jpg" />
          <img src="/avatars/user1.png" class="avatar" />
          <img src="/tiny.png" width="24" height="24" />
          <img src="/pages/001.jpg" />
          <img src="/pages/002.jpg" />
        </div>
      </body>
    </html>
  `
  const generic = await inspectSourceUrl({
    url: 'https://generic.example/read/1',
    fetchFn: async () => makeTextResponse(genericHtml),
  })
  assert.deepEqual(generic.chapters[0].pageUrls, [
    'https://generic.example/pages/001.jpg',
    'https://generic.example/pages/002.jpg',
  ])
})

test('downloadChaptersToStaging downloads MangaDex at-home and web chapters with retries and magic bytes', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-dl-test-'))
  try {
    const mdChId = 'aaaaaaaa-1111-2222-3333-444444444444'
    let flakyAttempts = 0
    const referersSeen = []

    const mockFetch = async (url, init = {}) => {
      if (url === `https://api.mangadex.org/at-home/server/${mdChId}`) {
        return makeJsonResponse({
          baseUrl: 'https://uploads-node.mangadex.org',
          chapter: {
            hash: 'hash123',
            data: ['page1.png', 'page2.bad'],
            dataSaver: ['saver1.jpg'],
          },
        })
      }
      if (url === 'https://uploads-node.mangadex.org/data/hash123/page1.png') {
        referersSeen.push(init.headers?.Referer)
        return makeBinaryResponse(PNG_BYTES)
      }
      if (url === 'https://uploads-node.mangadex.org/data/hash123/page2.bad') {
        return makeBinaryResponse(TEXT_BYTES)
      }
      if (url === 'https://web.example/ch2/p1') {
        referersSeen.push(init.headers?.Referer)
        flakyAttempts += 1
        if (flakyAttempts < 3) {
          return makeBinaryResponse(TEXT_BYTES, 503)
        }
        return makeBinaryResponse(JPEG_BYTES)
      }
      if (url === 'https://web.example/ch2/p2') {
        referersSeen.push(init.headers?.Referer)
        return makeBinaryResponse(WEBP_BYTES)
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const result = await downloadChaptersToStaging({
      title: 'My Awesome Manga!',
      stagingBaseDir: tmpBase,
      concurrency: 2,
      fetchFn: mockFetch,
      chapters: [
        { id: mdChId, source: 'mangadex', number: '1', title: 'First' },
        {
          id: 'web-ch2',
          number: '2',
          title: 'Second',
          url: 'https://web.example/ch2',
          pageUrls: ['https://web.example/ch2/p1', 'https://web.example/ch2/p2'],
        },
      ],
    })

    assert.equal(result.projectName, 'My Awesome Manga!')
    assert.equal(result.downloadedPages, 3)
    assert.equal(result.failedPages, 1)
    assert.equal(flakyAttempts, 3)
    assert.ok(referersSeen.includes('https://mangadex.org/'))
    assert.ok(referersSeen.includes('https://web.example/ch2'))
    assert.deepEqual(result.chapters, [
      { label: 'Ch. 1 - First', pageCount: 1 },
      { label: 'Ch. 2 - Second', pageCount: 2 },
    ])

    const files = (await fs.readdir(result.stagingDir)).sort()
    assert.deepEqual(files, ['0001_0001.png', '0002_0001.jpg', '0002_0002.webp'])
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true })
  }
})

test('downloadChaptersToStaging cleans up staging dir and throws when zero valid images succeed', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-dl-fail-'))
  try {
    await assert.rejects(
      () =>
        downloadChaptersToStaging({
          title: 'Broken Series',
          stagingBaseDir: tmpBase,
          fetchFn: async () => makeBinaryResponse(TEXT_BYTES, 200),
          chapters: [
            {
              id: 'ch1',
              url: 'https://broken.example/ch1',
              pageUrls: ['https://broken.example/1.jpg', 'https://broken.example/2.jpg'],
            },
          ],
        }),
      /Failed to download any valid image pages/,
    )

    const remaining = await fs.readdir(tmpBase)
    assert.deepEqual(remaining, [])
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true })
  }
})
