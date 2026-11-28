import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  PLACEHOLDER_PROXY_API_KEY,
  buildUpstreamCandidates,
  createColabProxy,
  isColabAliasModel,
  resolveOutgoingAuthorization,
} from '../colab-proxy.mjs'
import { createSeriesStore } from '../series-store.mjs'
import { estimateTokens } from '../token-budget.mjs'

function createMockReq(headers = {}) {
  return { headers }
}

function createMockRes() {
  const res = new EventEmitter()
  res.statusCode = 200
  res.headers = {}
  res.chunks = []
  res.ended = false
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code
    for (const [k, v] of Object.entries(hdrs)) {
      res.headers[k.toLowerCase()] = v
    }
  }
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v
  }
  res.write = (chunk) => {
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk)
    res.ended = true
    res.emit('finish')
  }
  res.bodyText = () => Buffer.concat(res.chunks).toString('utf8')
  res.bodyJson = () => JSON.parse(res.bodyText())
  return res
}

test('colab-proxy deduplicates existing personas, prepends colabSystemDirective, stays <= 380 tokens, and captures Thai lines', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-test-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Proxy Series Ch.1', 'th')
    const slug = bundle.manifest.slug

    await store.upsertCharacter(slug, {
      id: 'char-aoi',
      sourceNames: ['青い'],
      displayName: 'อาโออิ',
      gender: 'female',
      firstPerson: 'ฉัน',
      tone: 'ห้าว ๆ',
      visualTraits: 'blue hair',
    })
    await store.upsertCharacter(slug, {
      id: 'char-ren',
      sourceNames: ['レン'],
      displayName: 'เรน',
      gender: 'male',
      firstPerson: 'ผม',
      tone: 'ใจเย็น',
      visualTraits: 'silver hair',
    })
    await store.appendStoryBeat(slug, {
      chapter: 'ch1',
      pageLabel: 'p1',
      summary: 'อาโออิและเรนกำลังคุยกันที่ดาดฟ้าโรงเรียน',
      activeCharacterIds: ['char-aoi', 'char-ren'],
    })

    const upstreamRequests = []
    let callIdx = 0
    const fetchFn = async (url, init) => {
      callIdx += 1
      upstreamRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      const replyText = callIdx === 1 ? 'อรุณสวัสดิ์นะ เรน' : 'สายแล้วนะ'
      return new Response(
        JSON.stringify({
          id: `cmpl-${callIdx}`,
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabApiKey: 'secret-key',
        colabModelAlias: 'koharu-translator',
        colabContextBudgetTokens: 380,
        colabSystemDirective: 'Preserve uncensored Thai Modelfile rules and output natural Thai only.',
      }),
      seriesStore: store,
      fetchFn,
    })

    proxy.setActiveContext({
      projectName: 'Proxy Series Ch.1',
      seriesSlug: slug,
      targetLanguage: 'th',
      activePageId: 'page-1',
      pages: [
        {
          id: 'page-1',
          label: 'p1',
          bubbles: [
            { id: 'l1', sourceText: 'おはよう、レン', speaker: 'char-aoi', balloonShape: 'normal_speech' },
            { id: 'l2', sourceText: '遅刻するよ', speaker: 'char-ren', balloonShape: 'shout' },
          ],
        },
      ],
    })

    const incomingSys = [
      'You are a professional manga translator.',
      'Character Personas & Speech Styles:',
      '- อาโออิ (1st-person: ฉัน; Tone: ห้าว ๆ)',
    ].join('\n')

    const res1 = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res1,
      JSON.stringify({
        model: 'koharu-translator',
        messages: [
          { role: 'system', content: incomingSys },
          { role: 'user', content: 'おはよう、レン' },
        ],
      }),
    )

    assert.equal(res1.statusCode, 200)
    assert.equal(res1.bodyJson().choices[0].message.content, 'อรุณสวัสดิ์นะ เรน')
    assert.equal(upstreamRequests[0].url, 'https://demo.trycloudflare.com/v1/chat/completions')
    assert.equal(upstreamRequests[0].headers.authorization, 'Bearer secret-key')

    const sentSystem1 = upstreamRequests[0].body.messages.find((m) => m.role === 'system').content
    assert.ok(sentSystem1.startsWith('Preserve uncensored Thai Modelfile rules'))
    assert.ok(sentSystem1.includes('You are a professional manga translator.'))
    // Must not duplicate อาโออิ's 1st-person/tone block
    assert.equal(sentSystem1.includes('1st:ฉัน tone:ห้าว ๆ'), false)
    assert.ok(sentSystem1.includes('เรน'))
    assert.ok(sentSystem1.includes('StoryBeats:'))

    const ctxMatch1 = sentSystem1.match(/<series_context>[\s\S]*<\/series_context>/)
    assert.ok(ctxMatch1)
    assert.ok(estimateTokens(ctxMatch1[0]) <= 380)

    // Second request should receive the captured Thai line from the first response
    const res2 = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res2,
      JSON.stringify({
        model: 'koharu-translator',
        messages: [
          { role: 'system', content: incomingSys },
          { role: 'user', content: '遅刻するよ' },
        ],
      }),
    )
    const sentSystem2 = upstreamRequests[1].body.messages.find((m) => m.role === 'system').content
    assert.ok(sentSystem2.includes('อรุณสวัสดิ์นะ เรน'))
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy forwards SSE stream verbatim and captures assembled Thai line on [DONE]', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-sse-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('SSE Series', 'th')
    const slug = bundle.manifest.slug

    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"สวัสดี"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ครับ"}}]}\n\n',
      'data: [DONE]\n\n',
    ]

    const fetchFn = async () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of ssePayload) {
            controller.enqueue(new TextEncoder().encode(chunk))
          }
          controller.close()
        },
      })
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabContextBudgetTokens: 380,
      }),
      seriesStore: store,
      fetchFn,
    })

    proxy.setActiveContext({
      projectName: 'SSE Series',
      seriesSlug: slug,
      activePageId: 'p1',
      pages: [
        {
          id: 'p1',
          label: 'p1',
          bubbles: [{ id: 'b1', sourceText: 'こんにちは', speaker: null, balloonShape: 'normal_speech' }],
        },
      ],
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({ authorization: 'Bearer user-token' }),
      res,
      JSON.stringify({
        stream: true,
        messages: [{ role: 'user', content: 'こんにちは' }],
      }),
    )

    assert.equal(res.statusCode, 200)
    assert.equal(res.bodyText(), ssePayload.join(''))

    const updated = await store.getSeries(slug)
    assert.equal(updated.story.recentTranslatedLines.length, 1)
    assert.equal(updated.story.recentTranslatedLines[0].source, 'こんにちは')
    assert.equal(updated.story.recentTranslatedLines[0].translation, 'สวัสดีครับ')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy returns 400 on missing/invalid colabBaseUrl and 502 on upstream 524/network failure', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-err-'))
  try {
    const store = createSeriesStore(tempDir)
    const badProxy = createColabProxy({
      getConfig: async () => ({ colabBaseUrl: '' }),
      seriesStore: store,
      fetchFn: async () => {
        throw new Error('should not fetch')
      },
    })
    const res400 = createMockRes()
    await badProxy.handleChatCompletions(
      createMockReq({}),
      res400,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res400.statusCode, 400)
    assert.ok(res400.bodyJson().error.message)

    const timeoutProxy = createColabProxy({
      getConfig: async () => ({ colabBaseUrl: 'https://demo.trycloudflare.com/v1' }),
      seriesStore: store,
      fetchFn: async () => new Response('Cloudflare 524 timeout', { status: 524 }),
    })
    const res502 = createMockRes()
    await timeoutProxy.handleChatCompletions(
      createMockReq({}),
      res502,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res502.statusCode, 502)
    assert.ok(res502.bodyJson().error.message.includes('524'))
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy resolves speakers and addressees from Koharu GlossaryView object shape', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-gview-'))
  let forwardedPayload = null
  try {
    const store = createSeriesStore(tempDir)
    const proxy = createColabProxy({
      getConfig: async () => ({
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabContextBudgetTokens: 380,
      }),
      seriesStore: store,
      fetchFn: async (_url, init) => {
        forwardedPayload = JSON.parse(init.body)
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-gview',
            choices: [{ index: 0, message: { role: 'assistant', content: 'สวัสดีค่ะ' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      },
    })

    proxy.setActiveContext({
      projectName: 'GlossaryShapeTest',
      activePageId: 'p2',
      glossary: {
        revision: 3,
        entries: [
          {
            id: 'g_mika',
            kind: 'person',
            source: 'ミカ',
            translation: 'มิกะ',
            character: { gender: 'female', tone: 'cheerful' },
          },
          {
            id: 'g_ren',
            kind: 'person',
            source: 'レン',
            translation: 'เร็น',
            character: { gender: 'male' },
          },
        ],
      },
      pages: [
        {
          id: 'p1',
          label: 'p1',
          bubbles: [{ id: 'b0', sourceText: 'おはよう！', speaker: 'g_ren', balloonShape: 'normal_speech' }],
        },
        {
          id: 'p2',
          label: 'p2',
          bubbles: [
            { id: 'b1', sourceText: 'おはよう！', speaker: 'g_mika', balloonShape: 'normal_speech' },
            { id: 'b2', sourceText: 'レン！', speaker: 'g_ren', balloonShape: 'normal_speech' },
          ],
        },
      ],
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({ messages: [{ role: 'user', content: 'おはよう！' }] }),
    )
    assert.equal(res.statusCode, 200)
    const sysText = forwardedPayload.messages.find((m) => m.role === 'system')?.content || ''
    assert.ok(sysText.includes('มิกะ') && sysText.includes('female'))
    assert.ok(sysText.includes('Addressee: เร็น [male]'))
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('isColabAliasModel normalizes case, whitespace, and optional :latest suffix', () => {
  assert.equal(PLACEHOLDER_PROXY_API_KEY, 'koharu-agy-bridge')
  assert.equal(isColabAliasModel('koharu-translator'), true)
  assert.equal(isColabAliasModel('  KOHARU-TRANSLATOR:latest '), true)
  assert.equal(isColabAliasModel('custom-alias:latest', 'Custom-Alias'), true)
  assert.equal(isColabAliasModel('custom-alias', 'custom-alias:latest'), true)
  assert.equal(isColabAliasModel('qwen2.5:7b', 'koharu-translator'), false)
  assert.equal(isColabAliasModel('', 'koharu-translator'), false)
})

test('buildUpstreamCandidates enforces partial-config rule, route modes, and model resolution', () => {
  // Partial config: localBaseUrl === undefined must NOT auto-default to 127.0.0.1:11434
  const partial = buildUpstreamCandidates(
    { colabBaseUrl: 'https://demo.trycloudflare.com/v1', colabModelAlias: 'koharu-translator' },
    'koharu-translator:latest',
    ['qwen2.5:7b'],
  )
  assert.deepEqual(partial, [
    {
      kind: 'colab',
      baseUrl: 'https://demo.trycloudflare.com/v1',
      apiKey: '',
      model: 'koharu-translator',
    },
  ])

  // local-first with both configured and :latest payload model
  const localFirst = buildUpstreamCandidates(
    {
      translationRouteMode: 'local-first',
      localBaseUrl: 'http://127.0.0.1:11434/v1',
      localApiKey: 'local-key',
      colabBaseUrl: 'https://demo.trycloudflare.com/v1',
      colabApiKey: 'colab-key',
      colabModelAlias: 'koharu-translator',
    },
    'koharu-translator:latest',
    ['qwen2.5:14b'],
  )
  assert.deepEqual(localFirst, [
    {
      kind: 'local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: 'local-key',
      model: 'qwen2.5:14b',
    },
    {
      kind: 'colab',
      baseUrl: 'https://demo.trycloudflare.com/v1',
      apiKey: 'colab-key',
      model: 'koharu-translator',
    },
  ])

  // local-only and colab-only
  const localOnly = buildUpstreamCandidates(
    {
      translationRouteMode: 'local-only',
      localBaseUrl: 'http://127.0.0.1:11434/v1',
      colabBaseUrl: 'https://demo.trycloudflare.com/v1',
    },
    'koharu-translator:latest',
    [],
  )
  assert.deepEqual(localOnly, [
    {
      kind: 'local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      model: '',
    },
  ])

  const colabOnly = buildUpstreamCandidates(
    {
      translationRouteMode: 'colab-only',
      localBaseUrl: 'http://127.0.0.1:11434/v1',
      colabBaseUrl: 'https://demo.trycloudflare.com/v1',
      colabModelAlias: 'my-colab',
    },
    'other-model',
    [],
  )
  assert.deepEqual(colabOnly, [
    {
      kind: 'colab',
      baseUrl: 'https://demo.trycloudflare.com/v1',
      apiKey: '',
      model: 'other-model',
    },
  ])
})

test('resolveOutgoingAuthorization strips placeholder Bearer koharu-agy-bridge and applies precedence', () => {
  assert.equal(resolveOutgoingAuthorization('Bearer koharu-agy-bridge', ''), undefined)
  assert.equal(resolveOutgoingAuthorization('bearer koharu-agy-bridge', ''), undefined)
  assert.equal(resolveOutgoingAuthorization('Bearer koharu-agy-bridge', 'secret-1'), 'Bearer secret-1')
  assert.equal(resolveOutgoingAuthorization('Bearer user-token', ''), 'Bearer user-token')
  assert.equal(resolveOutgoingAuthorization('Bearer user-token', 'secret-1'), 'Bearer secret-1')
  assert.equal(resolveOutgoingAuthorization(undefined, ''), undefined)
})

test('colab-proxy routes local-first to local upstream, emits x-koharu-upstream-kind: local, and captures lines', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-local-first-'))
  try {
    const store = createSeriesStore(tempDir)
    const bundle = await store.ensureSeriesForProject('Local First Series', 'th')
    const slug = bundle.manifest.slug

    const calls = []
    const fetchFn = async (url, init) => {
      calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(init.body) : null })
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response(JSON.stringify({ object: 'list', data: [{ id: 'qwen2.5:7b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return new Response(
          JSON.stringify({
            id: 'local-1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'สวัสดีจากโลคอล' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-first',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabModelAlias: 'koharu-translator',
      }),
      seriesStore: store,
      fetchFn,
    })

    proxy.setActiveContext({
      projectName: 'Local First Series',
      seriesSlug: slug,
      activePageId: 'p1',
      pages: [
        {
          id: 'p1',
          label: 'p1',
          bubbles: [{ id: 'b1', sourceText: 'こんにちは', speaker: null, balloonShape: 'normal_speech' }],
        },
      ],
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({ authorization: 'Bearer koharu-agy-bridge' }),
      res,
      JSON.stringify({
        model: 'koharu-translator:latest',
        messages: [{ role: 'user', content: 'こんにちは' }],
      }),
    )

    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['x-koharu-upstream-kind'], 'local')
    assert.equal(res.headers['x-koharu-upstream-fallback'], undefined)
    assert.equal(res.bodyJson().choices[0].message.content, 'สวัสดีจากโลคอล')
    assert.equal(calls[1].body.model, 'qwen2.5:7b')
    assert.equal(calls[1].headers.authorization, undefined)

    const updated = await store.getSeries(slug)
    assert.equal(updated.story.recentTranslatedLines.length, 1)
    assert.equal(updated.story.recentTranslatedLines[0].translation, 'สวัสดีจากโลคอล')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy falls back from local 5xx to colab, cancels 5xx body, rewrites :latest, and sets fallback header', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-fallback-'))
  try {
    const store = createSeriesStore(tempDir)
    let canceled = false
    const calls = []
    const fetchFn = async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return {
          ok: false,
          status: 503,
          headers: new Headers(),
          body: {
            cancel: async () => {
              canceled = true
            },
          },
          text: async () => 'service unavailable',
        }
      }
      if (url === 'https://demo.trycloudflare.com/v1/chat/completions') {
        return new Response(
          JSON.stringify({
            id: 'colab-1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'จากโคแล็บ' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-first',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabModelAlias: 'koharu-translator',
      }),
      seriesStore: store,
      fetchFn,
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({
        model: 'koharu-translator:latest',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    assert.equal(res.statusCode, 200)
    assert.equal(canceled, true)
    assert.equal(res.headers['x-koharu-upstream-kind'], 'colab')
    assert.ok(res.headers['x-koharu-upstream-fallback'])
    assert.equal(calls[2].body.model, 'koharu-translator')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy does NOT fall back on 4xx from local upstream', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-4xx-'))
  try {
    const store = createSeriesStore(tempDir)
    let colabCalled = false
    const fetchFn = async (url) => {
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return new Response(JSON.stringify({ error: { message: 'bad model' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
      colabCalled = true
      return new Response('{}', { status: 200 })
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-first',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
      }),
      seriesStore: store,
      fetchFn,
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({ model: 'qwen2.5:7b', messages: [{ role: 'user', content: 'hi' }] }),
    )

    assert.equal(res.statusCode, 400)
    assert.equal(colabCalled, false)
    assert.equal(res.bodyJson().error.message, 'bad model')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy handles empty resolved local model: skips local in local-first, returns 400 in local-only', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-empty-local-model-'))
  try {
    const store = createSeriesStore(tempDir)
    let localChatCalled = false
    const fetchFn = async (url) => {
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        localChatCalled = true
        return new Response('{}', { status: 200 })
      }
      if (url === 'https://demo.trycloudflare.com/v1/chat/completions') {
        return new Response(
          JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }),
          { status: 200 },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxyFirst = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-first',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
      }),
      seriesStore: store,
      fetchFn,
    })
    const resFirst = createMockRes()
    await proxyFirst.handleChatCompletions(
      createMockReq({}),
      resFirst,
      JSON.stringify({ model: 'koharu-translator:latest', messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(resFirst.statusCode, 200)
    assert.equal(localChatCalled, false)
    assert.equal(resFirst.headers['x-koharu-upstream-kind'], 'colab')

    const proxyOnly = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
      }),
      seriesStore: store,
      fetchFn,
    })
    const resOnly = createMockRes()
    await proxyOnly.handleChatCompletions(
      createMockReq({}),
      resOnly,
      JSON.stringify({ model: 'koharu-translator:latest', messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(resOnly.statusCode, 400)
    assert.equal(resOnly.bodyJson().error.code, 'no_local_model_configured')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy caches successful /models probes and never caches probe failures', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-probe-cache-'))
  try {
    const store = createSeriesStore(tempDir)
    let modelsCalls = 0
    let shouldFailProbe = true
    const fetchFn = async (url) => {
      if (url === 'http://127.0.0.1:11434/v1/models') {
        modelsCalls += 1
        if (shouldFailProbe) {
          throw new Error('ECONNREFUSED')
        }
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return new Response(
          JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }),
          { status: 200 },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
      }),
      seriesStore: store,
      fetchFn,
    })

    // First call fails probe -> 502, must not be cached
    const res1 = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res1,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res1.statusCode, 502)
    assert.equal(modelsCalls, 1)

    // Now probe succeeds -> should re-probe (not cached failure) and cache success
    shouldFailProbe = false
    const res2 = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res2,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res2.statusCode, 200)
    assert.equal(modelsCalls, 2)

    // Third call should hit cached /models result
    const res3 = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res3,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res3.statusCode, 200)
    assert.equal(modelsCalls, 2)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy clears header timeout after headers resolve so slow SSE streams do not abort mid-generation', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-sse-timeout-'))
  try {
    const store = createSeriesStore(tempDir)
    const fetchFn = async (url, init) => {
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"สวัสดี"}}]}\n\n'))
            await new Promise((r) => setTimeout(r, 80))
            assert.equal(init.signal?.aborted, false)
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
            controller.close()
          },
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        localRequestTimeoutMs: 30,
      }),
      seriesStore: store,
      fetchFn,
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    )

    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['x-koharu-upstream-kind'], 'local')
    assert.ok(res.bodyText().includes('สวัสดี'))
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy validates JSON and messages before probing /models, and validates URLs', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-validate-order-'))
  try {
    const store = createSeriesStore(tempDir)
    let probed = false
    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
      }),
      seriesStore: store,
      fetchFn: async () => {
        probed = true
        return new Response('{}', { status: 200 })
      },
    })

    const badJsonRes = createMockRes()
    await proxy.handleChatCompletions(createMockReq({}), badJsonRes, '{not-json')
    assert.equal(badJsonRes.statusCode, 400)
    assert.equal(badJsonRes.bodyJson().error.code, 'invalid_json')
    assert.equal(probed, false)

    const badMsgsRes = createMockRes()
    await proxy.handleChatCompletions(createMockReq({}), badMsgsRes, JSON.stringify({ model: 'x' }))
    assert.equal(badMsgsRes.statusCode, 400)
    assert.equal(badMsgsRes.bodyJson().error.code, 'invalid_messages')
    assert.equal(probed, false)

    const badLocalUrlProxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://192.168.1.50:11434/v1',
      }),
      seriesStore: store,
      fetchFn: async () => {
        probed = true
        return new Response('{}', { status: 200 })
      },
    })
    const badUrlRes = createMockRes()
    await badLocalUrlProxy.handleChatCompletions(
      createMockReq({}),
      badUrlRes,
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(badUrlRes.statusCode, 400)
    assert.equal(badUrlRes.bodyJson().error.code, 'invalid_local_base_url')
    assert.equal(probed, false)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('handleModelsRequest respects translationRouteMode, strips placeholder auth, and merges aliases', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-models-'))
  try {
    const store = createSeriesStore(tempDir)
    const seenUrls = []
    const seenAuths = []
    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'colab-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabModelAlias: 'koharu-translator',
      }),
      seriesStore: store,
      fetchFn: async (url, init) => {
        seenUrls.push(url)
        seenAuths.push(init?.headers?.authorization)
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'colab-remote-model', object: 'model', owned_by: 'colab' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
    })

    const res = createMockRes()
    await proxy.handleModelsRequest(createMockReq({ authorization: 'Bearer koharu-agy-bridge' }), res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(seenUrls, ['https://demo.trycloudflare.com/v1/models'])
    assert.deepEqual(seenAuths, [undefined])
    const ids = res.bodyJson().data.map((m) => m.id)
    assert.ok(ids.includes('koharu-translator'))
    assert.ok(ids.includes('colab-remote-model'))
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy skips /models probe when localModelAlias is explicitly configured', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-explicit-local-'))
  try {
    const store = createSeriesStore(tempDir)
    const seenUrls = []
    let sentModel = null
    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        localModelAlias: 'gemma4:e4b',
      }),
      seriesStore: store,
      fetchFn: async (url, init) => {
        seenUrls.push(url)
        if (url.endsWith('/models')) {
          return new Response('not found', { status: 404 })
        }
        sentModel = JSON.parse(init.body).model
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'สวัสดี' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({ model: 'koharu-translator:latest', messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(res.statusCode, 200)
    assert.equal(sentModel, 'gemma4:e4b')
    assert.deepEqual(seenUrls, ['http://127.0.0.1:11434/v1/chat/completions'])
    assert.equal(res.headers['x-koharu-upstream-kind'], 'local')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy falls back to Ollama /api/tags when /v1/models returns non-OK or empty list', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-tags-fallback-'))
  try {
    const store = createSeriesStore(tempDir)
    const calls = []
    const fetchFn = async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
      if (url === 'http://127.0.0.1:11434/v1/models') {
        return new Response('not found', { status: 404 })
      }
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return new Response(
          JSON.stringify({ models: [{ name: 'gemma4:e4b' }, { name: 'qwen2.5:7b' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return new Response(
          JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'สวัสดีจากแท็ก' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-only',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
      }),
      seriesStore: store,
      fetchFn,
    })

    const res = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      res,
      JSON.stringify({ model: 'koharu-translator:latest', messages: [{ role: 'user', content: 'hi' }] }),
    )

    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['x-koharu-upstream-kind'], 'local')
    assert.equal(res.bodyJson().choices[0].message.content, 'สวัสดีจากแท็ก')
    assert.equal(calls.some((c) => c.url === 'http://127.0.0.1:11434/api/tags'), true)
    const chatCall = calls.find((c) => c.url === 'http://127.0.0.1:11434/v1/chat/completions')
    assert.equal(chatCall.body.model, 'gemma4:e4b')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('colab-proxy passes redirect: error on all upstream fetches, does not cache empty /models, and emits x-koharu-upstream-kind on 4xx', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-proxy-hardening-'))
  try {
    const store = createSeriesStore(tempDir)
    const fetchInits = []
    let modelsPhase = 'empty'

    const fetchFn = async (url, init) => {
      fetchInits.push({ url, redirect: init?.redirect })
      if (url === 'http://127.0.0.1:11434/v1/models') {
        if (modelsPhase === 'empty') {
          return new Response(JSON.stringify({ data: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ data: [{ id: 'gemma4:e4b' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return new Response(JSON.stringify({ models: [] }), { status: 200 })
      }
      if (url === 'https://demo.trycloudflare.com/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'colab-live' }] }), { status: 200 })
      }
      if (url === 'http://127.0.0.1:11434/v1/chat/completions') {
        return new Response(JSON.stringify({ error: { message: 'bad request' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const proxy = createColabProxy({
      getConfig: async () => ({
        translationRouteMode: 'local-first',
        localBaseUrl: 'http://127.0.0.1:11434/v1',
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
      }),
      seriesStore: store,
      fetchFn,
    })

    // 1. /v1/models with empty local models must NOT cache []
    const modelsRes1 = createMockRes()
    await proxy.handleModelsRequest(createMockReq({}), modelsRes1)
    assert.equal(modelsRes1.statusCode, 200)
    assert.equal(modelsRes1.bodyJson().data.some((m) => m.id === 'gemma4:e4b'), false)

    // 2. After local model loads, second /v1/models re-probes and picks it up
    modelsPhase = 'loaded'
    const modelsRes2 = createMockRes()
    await proxy.handleModelsRequest(createMockReq({}), modelsRes2)
    assert.equal(modelsRes2.statusCode, 200)
    assert.equal(modelsRes2.bodyJson().data.some((m) => m.id === 'gemma4:e4b'), true)

    // 3. 4xx pass-through includes x-koharu-upstream-kind
    const chatRes = createMockRes()
    await proxy.handleChatCompletions(
      createMockReq({}),
      chatRes,
      JSON.stringify({ model: 'gemma4:e4b', messages: [{ role: 'user', content: 'hi' }] }),
    )
    assert.equal(chatRes.statusCode, 400)
    assert.equal(chatRes.headers['x-koharu-upstream-kind'], 'local')

    // 4. Every upstream fetch call passed redirect: 'error'
    assert.ok(fetchInits.length >= 5)
    for (const call of fetchInits) {
      assert.equal(call.redirect, 'error', `Expected redirect: 'error' for ${call.url}`)
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})
