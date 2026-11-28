import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  clearTranslationMemoryCacheForTest,
  recordApprovedTranslation,
  resolveSeriesScopeKey,
} from '@/lib/translation-memory'
import { DEFAULT_TRANSLATION_SETTINGS, TranslationError, type TranslationSettings } from '@/lib/translation'
import { translatePageWithEngine } from '@/lib/translation-batch'
import { localProjectBackend } from '@/lib/sources/local-project'
import { commands, type BalloonShape, type Layer, type Page } from '@koharu/bridge/protocol'

function makeTextLayer(
  id: string,
  sourceText: string,
  options?: {
    x?: number
    y?: number
    width?: number
    height?: number
    speaker?: string | null
    balloonShape?: BalloonShape | null
    translation?: string | null
    writingMode?: 'Vertical' | 'Horizontal'
  },
): Extract<Layer, { type: 'text' }> {
  const x = options?.x ?? 100
  const y = options?.y ?? 100
  const width = options?.width ?? 120
  const height = options?.height ?? 80
  return {
    type: 'text',
    angle_degrees: 0,
    id,
    parent: 'page-1',
    geometry: {
      points: [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
    },
    visibility: { visible: true, opacity: 1 },
    content: {
      id: `c-${id}`,
      source: { text: sourceText, language: 'ja' },
      translation: options?.translation ? { text: options.translation, language: 'en' } : null,
      role: null,
      source_region: null,
    },
    typography: {
      preferred_font: null,
      font_weight: 400,
      font_style: 'normal',
      size: null,
      auto_fit: true,
      color: [0, 0, 0, 255],
      stroke_color: [255, 255, 255, 255],
      stroke_width: 0,
      alignment: 'Center',
      writing_mode: options?.writingMode ?? 'Vertical',
    },
    layout: 'paragraph',
    automatic_region: null,
    speaker: options?.speaker ?? null,
    balloon_shape: options?.balloonShape ?? 'normal_speech',
  }
}

function makePage(layers: Layer[], id = 'page-1'): Page {
  return {
    id,
    label: '001.png',
    size: { width: 1000, height: 1500 },
    layers,
    regions: [],
  }
}

function makeOpenAiSettings(overrides?: Partial<TranslationSettings>): TranslationSettings {
  return {
    ...DEFAULT_TRANSLATION_SETTINGS,
    provider: 'openai',
    apiKey: 'sk-test-batch',
    targetLanguage: 'en',
    ...overrides,
  }
}

const VALID_1X1_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

describe('translation-batch engine', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    clearTranslationMemoryCacheForTest()
    localStorage.clear()
    localProjectBackend.reset()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('translates multiple bubbles in 1 structured JSON request with page-scoped __GLOSS_n__ tokens', async () => {
    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      const userPayload = JSON.parse(capturedBody.messages[1].content)
      expect(userPayload.bubbles).toHaveLength(2)
      expect(userPayload.bubbles[0].source).toContain('__GLOSS_0__')
      expect(userPayload.bubbles[1].source).toContain('__GLOSS_1__')
      expect(userPayload.bubbles[0].source).not.toEqual(userPayload.bubbles[1].source)

      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  '```json\n{"translations":[{"id":"b1","translation":"__GLOSS_0__ is ready!"},{"id":"b2","translation":"Where is __GLOSS_1__?"}]}\n```',
              },
            },
          ],
        }),
      } as any
    })

    const page = makePage([
      makeTextLayer('b1', '山田太郎は準備できた！', { x: 700, y: 100 }),
      makeTextLayer('b2', '春香はどこ？', { x: 200, y: 120 }),
    ])

    const result = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings(),
      targetLanguage: 'en',
      glossaryEntries: [
        { source: '山田太郎', translation: 'Taro Yamada', enabled: true },
        { source: '春香', translation: 'Haruka', enabled: true },
      ],
      glossarySettings: {
        enabled: true,
        preSubstitute: true,
        postReplace: true,
        caseSensitive: false,
        wholeWord: false,
        enablePersonas: true,
        enableSpeakerTagging: true,
        autoGuessSpeakers: true,
      },
    })

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(result.translations).toEqual({
      b1: 'Taro Yamada is ready!',
      b2: 'Where is Haruka?',
    })
    expect(result.failedLayers).toEqual([])
    expect(result.visionUsed).toBe(false)
  })

  it('falls back per-missing-bubble to executeTranslation on partial JSON while preserving succeeded bubbles', async () => {
    let callCount = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      callCount += 1
      if (callCount === 1) {
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translations: [{ id: 'b1', translation: 'Wait for me!' }],
                  }),
                },
              },
            ],
          }),
        } as any
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'I am coming!' } }],
        }),
      } as any
    })

    const page = makePage([
      makeTextLayer('b1', '待ってくれ！', { x: 700, y: 100 }),
      makeTextLayer('b2', '今行くよ！', { x: 200, y: 120 }),
    ])

    const result = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings(),
      targetLanguage: 'en',
    })

    expect(callCount).toBe(2)
    expect(result.translations).toEqual({
      b1: 'Wait for me!',
      b2: 'I am coming!',
    })
    expect(result.failedLayers).toEqual([])
  })

  it('falls back per-bubble on malformed JSON without failing valid fallback bubbles', async () => {
    let callCount = 0
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      callCount += 1
      if (callCount === 1) {
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: 'not valid json {{{' } }],
          }),
        } as any
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: callCount === 2 ? 'First line' : 'Second line' } }],
        }),
      } as any
    })

    const page = makePage([
      makeTextLayer('b1', '最初', { x: 700, y: 100 }),
      makeTextLayer('b2', '次', { x: 200, y: 120 }),
    ])

    const result = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings(),
      targetLanguage: 'en',
    })

    expect(callCount).toBe(3)
    expect(result.translations).toEqual({
      b1: 'First line',
      b2: 'Second line',
    })
  })

  it('never falls back on SAFETY_BLOCKED, REFUSAL, or HTTP 401/403 (COR-03)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
      }),
    } as any)

    const page = makePage([makeTextLayer('b1', '危険なセリフ')])

    await expect(
      translatePageWithEngine({
        page,
        settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'gemini', apiKey: 'gem-key' },
        targetLanguage: 'en',
      }),
    ).rejects.toMatchObject({ name: 'TranslationError', code: 'SAFETY_BLOCKED' })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ stop_reason: 'refusal', content: [] }),
    } as any)

    await expect(
      translatePageWithEngine({
        page,
        settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'claude', apiKey: 'cl-key' },
        targetLanguage: 'en',
      }),
    ).rejects.toMatchObject({ name: 'TranslationError', code: 'REFUSAL' })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => 'Invalid API key',
    } as any)

    await expect(
      translatePageWithEngine({
        page,
        settings: makeOpenAiSettings(),
        targetLanguage: 'en',
      }),
    ).rejects.toThrow(TranslationError)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      text: async () => 'Forbidden',
    } as any)

    await expect(
      translatePageWithEngine({
        page,
        settings: makeOpenAiSettings(),
        targetLanguage: 'en',
      }),
    ).rejects.toThrow(TranslationError)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('formats Vision attachments for OpenAI, Gemini, and Claude and retries once without image on HTTP 400/422', async () => {
    vi.spyOn(commands, 'getThumbnail').mockResolvedValue(Array.from(VALID_1X1_PNG))
    const page = makePage([makeTextLayer('b1', 'こんにちは')])

    let openAiBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      openAiBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ translations: [{ id: 'b1', translation: 'Hello' }] }) } }],
        }),
      } as any
    })
    const openAiRes = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings({ visionEnabled: true }),
      targetLanguage: 'en',
    })
    expect(openAiRes.visionUsed).toBe(true)
    expect(openAiBody.max_tokens).toBe(4096)
    expect(Array.isArray(openAiBody.messages[1].content)).toBe(true)
    expect(openAiBody.messages[1].content[1].type).toBe('image_url')
    expect(openAiBody.messages[1].content[1].image_url.url).toContain('data:image/')

    let geminiBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      geminiBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ translations: [{ id: 'b1', translation: 'Hello' }] }) }],
              },
            },
          ],
        }),
      } as any
    })
    const geminiRes = await translatePageWithEngine({
      page,
      settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'gemini', apiKey: 'gem-key', visionEnabled: true },
      targetLanguage: 'en',
    })
    expect(geminiRes.visionUsed).toBe(true)
    expect(geminiBody.generationConfig.maxOutputTokens).toBe(4096)
    expect(geminiBody.contents[0].parts[1].inline_data.mime_type).toBe('image/png')
    expect(geminiBody.contents[0].parts[1].inline_data.data).toBeTruthy()

    let claudeBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      claudeBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          content: [{ type: 'text', text: JSON.stringify({ translations: [{ id: 'b1', translation: 'Hello' }] }) }],
        }),
      } as any
    })
    const claudeRes = await translatePageWithEngine({
      page,
      settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'claude', apiKey: 'cl-key', visionEnabled: true },
      targetLanguage: 'en',
    })
    expect(claudeRes.visionUsed).toBe(true)
    expect(claudeBody.messages[0].content[0].type).toBe('image')
    expect(claudeBody.messages[0].content[0].source.type).toBe('base64')

    // HTTP 422 retry once without image
    const capturedBodies: any[] = []
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}'))
      capturedBodies.push(parsed)
      if (capturedBodies.length === 1) {
        return {
          ok: false,
          status: 422,
          statusText: 'Unprocessable Entity',
          text: async () => 'Image input unsupported for this model',
        } as any
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ translations: [{ id: 'b1', translation: 'Hello fallback' }] }) } }],
        }),
      } as any
    })

    const retryRes = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings({ visionEnabled: true }),
      targetLanguage: 'en',
    })
    expect(capturedBodies).toHaveLength(2)
    expect(Array.isArray(capturedBodies[0].messages[1].content)).toBe(true)
    expect(typeof capturedBodies[1].messages[1].content).toBe('string')
    expect(retryRes.visionUsed).toBe(false)
    expect(retryRes.visionFallbackWarning).toBeTruthy()
    expect(retryRes.translations.b1).toBe('Hello fallback')
  })

  it('auto-reuses approved <= 8 char SFX from Hybrid TM unless bypassTmAutoReuse is true, and injects dialogue hints without blind replacement', async () => {
    const scope = resolveSeriesScopeKey('Manga Project', 'en')
    await recordApprovedTranslation({
      seriesScope: scope,
      source: 'ドンッ',
      translation: 'THUD',
      balloonShape: 'shout',
    })
    await recordApprovedTranslation({
      seriesScope: scope,
      source: 'おはよう',
      translation: 'Morning!',
      balloonShape: 'normal_speech',
    })

    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      const userPayload = JSON.parse(capturedBody.messages[1].content)
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: userPayload.bubbles.map((b: { id: string }) => ({
                    id: b.id,
                    translation: b.id === 'sfx-1' ? 'BOOM' : 'Good morning!',
                  })),
                }),
              },
            },
          ],
        }),
      } as any
    })

    const page = makePage([
      makeTextLayer('sfx-1', 'ドンッ', { x: 800, y: 100, balloonShape: 'shout' }),
      makeTextLayer('dlg-1', 'おはよう', { x: 200, y: 100, balloonShape: 'normal_speech' }),
    ])

    const result = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings({ tmEnabled: true, tmSfxAutoReuse: true }),
      targetLanguage: 'en',
      projectName: 'Manga Project',
    })

    // SFX auto-reused without sending to LLM; dialogue still sent to LLM with TM hint
    expect(result.tmReusedLayerIds).toEqual(['sfx-1'])
    expect(result.translations).toEqual({
      'sfx-1': 'THUD',
      'dlg-1': 'Good morning!',
    })
    const userPayload = JSON.parse(capturedBody.messages[1].content)
    expect(userPayload.bubbles.map((b: { id: string }) => b.id)).toEqual(['dlg-1'])
    expect(capturedBody.messages[0].content).toContain('おはよう')
    expect(capturedBody.messages[0].content).toContain('Morning!')

    // bypassTmAutoReuse forces LLM translation even for approved SFX
    const bypassResult = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings({ tmEnabled: true, tmSfxAutoReuse: true }),
      targetLanguage: 'en',
      projectName: 'Manga Project',
      targetLayerIds: ['sfx-1'],
      bypassTmAutoReuse: true,
    })
    expect(bypassResult.tmReusedLayerIds).toEqual([])
    expect(bypassResult.translations['sfx-1']).toBe('BOOM')
  })

  it('keeps non-target bubbles as surrounding context when targetLayerIds is specified', async () => {
    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: [{ id: 'b2', translation: 'Right behind you!' }],
                }),
              },
            },
          ],
        }),
      } as any
    })

    const page = makePage([
      makeTextLayer('b1', '先に行くぞ', { x: 750, y: 100, translation: 'I am going ahead!' }),
      makeTextLayer('b2', 'すぐ追いかける', { x: 200, y: 120 }),
    ])

    const result = await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings(),
      targetLanguage: 'en',
      targetLayerIds: ['b2'],
    })

    const userPayload = JSON.parse(capturedBody.messages[1].content)
    expect(userPayload.bubbles.map((b: { id: string }) => b.id)).toEqual(['b2'])
    expect(userPayload.bubbles[0].index).toBe(2)
    expect(capturedBody.messages[0].content).toContain('先に行くぞ')
    expect(result.translations).toEqual({ b2: 'Right behind you!' })
  })

  it('forwards maxTokens: 4096 in OpenAI, OpenRouter, and Gemini batch request bodies', async () => {
    const page = makePage([makeTextLayer('b1', 'おはよう')])

    let openAiBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      openAiBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ translations: [{ id: 'b1', translation: 'Good morning' }] }) } }],
        }),
      } as any
    })
    await translatePageWithEngine({
      page,
      settings: makeOpenAiSettings(),
      targetLanguage: 'en',
    })
    expect(openAiBody.max_tokens).toBe(4096)

    let openRouterBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      openRouterBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ translations: [{ id: 'b1', translation: 'Good morning' }] }) } }],
        }),
      } as any
    })
    await translatePageWithEngine({
      page,
      settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'openrouter', apiKey: 'or-key' },
      targetLanguage: 'en',
    })
    expect(openRouterBody.max_tokens).toBe(4096)

    let geminiBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      geminiBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ translations: [{ id: 'b1', translation: 'Good morning' }] }) }],
              },
            },
          ],
        }),
      } as any
    })
    await translatePageWithEngine({
      page,
      settings: { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'gemini', apiKey: 'gem-key' },
      targetLanguage: 'en',
    })
    expect(geminiBody.generationConfig).toEqual({
      temperature: 0.3,
      maxOutputTokens: 4096,
    })
  })
})
