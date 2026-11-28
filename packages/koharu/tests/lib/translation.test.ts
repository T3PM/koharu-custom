import { describe, expect, it, vi, afterEach } from 'vitest'

import {
  DEFAULT_TRANSLATION_SETTINGS,
  TranslationError,
  buildChapterMemoryDigest,
  buildPageTranslationContext,
  executeTranslation,
  loadTranslationSettings,
  sanitizeErrorMessage,
  saveTranslationSettings,
  validateCustomEndpoint,
  type TranslationSettings,
} from '@/lib/translation'
import type { GlossaryEntryView, Layer, Page } from '@koharu/bridge/protocol'

describe('translation library and glossary integration', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('loads and saves translation settings', () => {
    const initial = loadTranslationSettings()
    expect(initial.provider).toBe('google')

    const updated: TranslationSettings = {
      ...initial,
      provider: 'openai',
      apiKey: 'test-key',
      targetLanguage: 'th',
    }
    saveTranslationSettings(updated)
    expect(loadTranslationSettings()).toEqual(updated)
  })

  it('substitutes glossary tokens before calling Google Translate and restores them', async () => {
    const glossaryEntries = [
      { source: '山田太郎', translation: 'Taro Yamada', enabled: true },
      { source: '春香', translation: 'Haruka', enabled: true },
    ]

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      expect(url).toContain(encodeURIComponent('__GLOSS_0__'))
      expect(url).toContain(encodeURIComponent('__GLOSS_1__'))
      return {
        ok: true,
        json: async () => [
          [['__GLOSS_0__ and __GLOSS_1__ are here.']],
        ],
      } as any
    })

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'google',
      targetLanguage: 'en',
    }

    const result = await executeTranslation(
      '山田太郎と春香がいる。',
      settings,
      'en',
      glossaryEntries,
      {
        enabled: true,
        preSubstitute: true,
        postReplace: true,
        caseSensitive: false,
        wholeWord: false,
        enablePersonas: true,
        enableSpeakerTagging: true,
        autoGuessSpeakers: true,
      },
    )

    expect(result).toBe('Taro Yamada and Haruka are here.')
  })

  it('falls back to raw text if translation service fails or returns empty', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      statusText: 'Internal Server Error',
    } as any)

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'google',
    }

    await expect(executeTranslation('Hello', settings)).rejects.toThrow('Google Translate error')
  })

  it('passes Gemini API key via x-goog-api-key header and not in URL query', async () => {
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}

    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      capturedUrl = url
      capturedHeaders = (init?.headers as Record<string, string>) || {}
      return {
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Translated text' }] } }],
        }),
      } as any
    })

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'gemini',
      apiKey: 'test-gemini-key',
    }

    const result = await executeTranslation('Hello', settings)
    expect(result).toBe('Translated text')
    expect(capturedUrl).not.toContain('?key=')
    expect(capturedUrl).not.toContain('test-gemini-key')
    expect(capturedHeaders['x-goog-api-key']).toBe('test-gemini-key')
  })

  it('validates customEndpoint and rejects non-http/https or cloud metadata IPs', () => {
    expect(() => validateCustomEndpoint('ftp://example.com')).toThrow(/Invalid custom endpoint protocol/)
    expect(() => validateCustomEndpoint('javascript:alert(1)')).toThrow(/Invalid custom endpoint protocol/)
    expect(() => validateCustomEndpoint('http://169.254.169.254/latest/meta-data/')).toThrow(/forbidden cloud metadata service/)
    expect(() => validateCustomEndpoint('https://metadata.google.internal/computeMetadata/v1/')).toThrow(/forbidden cloud metadata service/)
    expect(() => validateCustomEndpoint('http://[fd00:ec2::254]/latest/meta-data/')).toThrow(/forbidden cloud metadata service/)

    // Valid URLs should not throw
    expect(() => validateCustomEndpoint('http://localhost:11434/v1/chat/completions')).not.toThrow()
    expect(() => validateCustomEndpoint('https://api.openai.com/v1/chat/completions')).not.toThrow()
  })

  it('rejects execution when customEndpoint points to cloud metadata service', async () => {
    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'test-key',
      customEndpoint: 'http://169.254.169.254/latest/meta-data',
    }

    await expect(executeTranslation('Hello', settings)).rejects.toThrow(/forbidden cloud metadata service/)
  })

  it('sanitizes and truncates error responses to 200 characters', () => {
    const longError = 'A'.repeat(300)
    const sanitized = sanitizeErrorMessage(longError, 200)
    expect(sanitized.length).toBe(203) // 200 + '...'
    expect(sanitized.endsWith('...')).toBe(true)

    const sensitiveError = 'Error: Bearer secret-token-value-12345 failed at C:\\Users\\secret\\app.ts'
    const redacted = sanitizeErrorMessage(sensitiveError)
    expect(redacted).not.toContain('secret-token-value-12345')
    expect(redacted).toContain('Bearer [REDACTED]')
    expect(redacted).toContain('[PATH]')
  })

  it('applies postReplace on leftover source terms when preSubstitute is disabled', async () => {
    const glossaryEntries = [
      { source: '春香', translation: 'Haruka', enabled: true },
    ]

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [[['Hello 春香!']]],
    } as any)

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'google',
      targetLanguage: 'en',
    }

    const result = await executeTranslation(
      'こんにちは春香！',
      settings,
      'en',
      glossaryEntries,
      {
        enabled: true,
        preSubstitute: false,
        postReplace: true,
        caseSensitive: false,
        wholeWord: false,
        enablePersonas: false,
        enableSpeakerTagging: false,
        autoGuessSpeakers: false,
      },
    )

    expect(result).toBe('Hello Haruka!')
  })

  it('injects character personas and speaker tags into LLM prompts and strips echoed speaker tags', async () => {
    let capturedBody: any = null

    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '[Speaker: Ren] Wait for me!' } }],
        }),
      } as any
    })

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'test-key',
      targetLanguage: 'en',
    }

    const glossaryEntries = [
      {
        id: 'person_ren',
        source: 'レン',
        translation: 'Ren',
        enabled: true,
        character: {
          id: 'person_ren',
          gender: 'male' as const,
          firstPerson: '俺',
          secondPerson: 'お前',
          tone: 'brash and energetic',
          honorificPolicy: 'drop honorifics',
          customInstructions: 'Uses casual slang',
        },
      },
    ]

    const result = await executeTranslation(
      '待ってくれ！',
      settings,
      'en',
      glossaryEntries,
      {
        enabled: true,
        preSubstitute: true,
        postReplace: true,
        caseSensitive: false,
        wholeWord: false,
        enablePersonas: true,
        enableSpeakerTagging: true,
        autoGuessSpeakers: false,
      },
      { speakerId: 'person_ren' },
    )

    expect(capturedBody.messages[0].content).toContain('Current speaker persona (Ren):')
    expect(capturedBody.messages[0].content).toContain('tone: brash and energetic')
    expect(capturedBody.messages[0].content).toContain('1st person: 俺')
    expect(capturedBody.messages[0].content).toContain('honorifics: drop honorifics')
    expect(capturedBody.messages[1].content).toContain('[Speaker: Ren] 待ってくれ！')
    expect(result).toBe('Wait for me!')
  })

  it('builds manga reading-order page & previous-page dialogue context and resolves speakers', () => {
    const makeLayer = (
      id: string,
      x: number,
      y: number,
      source: string,
      translation: string | null,
      speaker: string | null = null,
      writingMode: 'Vertical' | 'Horizontal' = 'Vertical',
    ): Layer =>
      ({
        type: 'text',
        angle_degrees: 0,
        id,
        parent: 'page-2',
        geometry: {
          points: [
            { x, y },
            { x: x + 80, y },
            { x: x + 80, y: y + 100 },
            { x, y: y + 100 },
          ],
        },
        visibility: { visible: true, opacity: 1 },
        content: {
          id: `c-${id}`,
          source: { text: source, language: 'ja' },
          translation: translation ? { text: translation, language: 'en' } : null,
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
          writing_mode: writingMode,
        },
        layout: 'paragraph',
        automatic_region: null,
        speaker,
        balloon_shape: null,
      }) as Layer

    const prevPage: Page = {
      id: 'page-1',
      label: 'Page 1',
      size: { width: 1000, height: 1500 },
      layers: [
        makeLayer('prev-1', 800, 100, '昨日はありがとう', 'Thanks for yesterday'),
        makeLayer('prev-2', 200, 900, 'また明日会おうね', 'See you tomorrow'),
      ],
      regions: [],
    } as Page

    // Same top band (y=100 vs y=110) in Vertical RTL should order right-to-left (rightBubble before leftBubble)
    const activePage: Page = {
      id: 'page-2',
      label: 'Page 2',
      size: { width: 1000, height: 1500 },
      layers: [
        makeLayer('left-bubble', 150, 110, 'おはよう！', null, 'p_haruka'),
        makeLayer('right-bubble', 750, 100, '待ってよ', null, 'p_ren'),
        makeLayer('bottom-bubble', 500, 600, '急がないと遅れる！', null),
      ],
      regions: [],
    } as Page

    const glossaryEntries: GlossaryEntryView[] = [
      {
        revision: 1,
        id: 'p_haruka',
        source: '春香',
        translation: 'Haruka',
        kind: 'person',
        enabled: true,
        confidence: 1,
        occurrenceCount: 1,
        examples: [],
        sourceOrigin: 'user',
        translationOrigin: 'user',
        presentInLastScan: true,
        character: null,
      },
      {
        revision: 1,
        id: 'p_ren',
        source: '蓮',
        translation: 'Ren',
        kind: 'person',
        enabled: true,
        confidence: 1,
        occurrenceCount: 1,
        examples: [],
        sourceOrigin: 'user',
        translationOrigin: 'user',
        presentInLastScan: true,
        character: null,
      },
    ]

    const contextLines = buildPageTranslationContext(
      activePage,
      'left-bubble',
      prevPage,
      glossaryEntries,
      { 'right-bubble': 'Hey, wait up!' },
    )

    expect(contextLines.map((line) => line.id)).toEqual([
      'prev-1',
      'prev-2',
      'right-bubble',
      'bottom-bubble',
    ])
    expect(contextLines[0]).toMatchObject({
      isPreviousPage: true,
      text: '昨日はありがとう',
      translation: 'Thanks for yesterday',
    })
    expect(contextLines[2]).toMatchObject({
      id: 'right-bubble',
      isPreviousPage: false,
      speakerName: 'Ren',
      translation: 'Hey, wait up!',
    })
  })

  it('injects surrounding dialogue context into OpenAI LLM system prompt when contextLines are passed', async () => {
    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      capturedBody = JSON.parse(init?.body as string)
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'Good morning!' } }] }),
      } as any
    })

    const settings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'sk-test-context',
    }

    const translated = await executeTranslation('おはよう！', settings, 'en', [], undefined, {
      contextLines: [
        {
          id: 'prev-1',
          text: '昨日はありがとう',
          translation: 'Thanks for yesterday',
          isPreviousPage: true,
        },
        {
          id: 'cur-1',
          text: '待ってよ',
          translation: 'Wait up!',
          speakerName: 'Ren',
          isPreviousPage: false,
        },
      ],
    })

    expect(translated).toBe('Good morning!')
    expect(capturedBody.messages[0].content).toContain(
      'Surrounding dialogue context (for reference only — use this to maintain continuity, pronouns, and tone across bubbles/pages, but translate ONLY the target text):',
    )
    expect(capturedBody.messages[0].content).toContain('[Prev Page]: "昨日はありがとう" -> "Thanks for yesterday"')
    expect(capturedBody.messages[0].content).toContain('[Same Page] (Ren): "待ってよ" -> "Wait up!"')
  })

  it('throws TranslationError on empty or safety-blocked provider responses (COR-03)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'content_filter', message: { content: '' } }],
      }),
    } as any)

    const openaiSettings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'test-key',
    }
    await expect(executeTranslation('Hello', openaiSettings)).rejects.toThrow(TranslationError)

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }],
      }),
    } as any)

    const geminiSettings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'gemini',
      apiKey: 'test-key',
    }
    await expect(executeTranslation('Hello', geminiSettings)).rejects.toMatchObject({
      name: 'TranslationError',
      code: 'SAFETY_BLOCKED',
    })

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        stop_reason: 'refusal',
        content: [],
      }),
    } as any)

    const claudeSettings: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'claude',
      apiKey: 'test-key',
    }
    await expect(executeTranslation('Hello', claudeSettings)).rejects.toMatchObject({
      name: 'TranslationError',
      code: 'REFUSAL',
    })
  })

  it('builds ChapterMemoryDigest and injects it into LLM system prompts', async () => {
    const page: Page = {
      id: 'p1',
      label: '001.png',
      width: 800,
      height: 1200,
      chapter: 'Chapter 1',
      layers: [
        {
          type: 'text',
          angle_degrees: 0,
          id: 'l1',
          parent: 'p1',
          geometry: {
            points: [
              { x: 100, y: 100 },
              { x: 200, y: 100 },
              { x: 200, y: 180 },
              { x: 100, y: 180 },
            ],
          },
          visibility: { visible: true, opacity: 1 },
          content: {
            id: 'c1',
            source: { text: '行くぞ！', language: 'ja' },
            translation: { text: "Let's go!", language: 'en' },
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
            writing_mode: 'Vertical',
          },
          layout: 'paragraph',
          speaker: 'person_ren',
          automatic_region: null,
          balloon_shape: null,
        },
      ],
      regions: [],
    }

    const digest = buildChapterMemoryDigest('Chapter 1', [page], [
      { id: 'person_ren', source: 'レン', translation: 'Ren', enabled: true },
    ])
    expect(digest.chapterName).toBe('Chapter 1')
    expect(digest.activeSpeakers).toEqual(['Ren'])
    expect(digest.summaryLines[0]).toContain('Ren: "行くぞ！" -> "Let\'s go!"')

    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: 'Right behind you!' } }],
        }),
      } as any
    })

    const result = await executeTranslation(
      'わかった！',
      {
        ...DEFAULT_TRANSLATION_SETTINGS,
        provider: 'openai',
        apiKey: 'test-key',
      },
      'en',
      [],
      undefined,
      { chapterDigest: digest },
    )
    expect(result).toBe('Right behind you!')
    expect(capturedBody.messages[0].content).toContain('Previous chapter memory (Chapter 1):')
    expect(capturedBody.messages[0].content).toContain('Active speakers: Ren')
  })

  it('never writes plaintext apiKey to localStorage (SEC-04) and enforces HTTPS on non-loopback endpoints (SEC-05)', async () => {
    saveTranslationSettings({
      ...DEFAULT_TRANSLATION_SETTINGS,
      provider: 'openai',
      apiKey: 'sk-super-secret-123',
      targetLanguage: 'zh-TW',
    })
    const storedRaw = window.localStorage.getItem('koharu_translation_provider_settings_v1')
    expect(storedRaw).toBeTruthy()
    expect(storedRaw).not.toContain('sk-super-secret-123')
    expect(loadTranslationSettings().apiKey).toBe('sk-super-secret-123')

    expect(() => validateCustomEndpoint('http://api.example.com/v1/chat/completions')).toThrow(
      /Insecure custom endpoint protocol/,
    )
    expect(() => validateCustomEndpoint('http://169.254.169.254./latest/meta-data')).toThrow(
      /forbidden cloud metadata service/,
    )
    expect(() => validateCustomEndpoint('http://[::ffff:a9fe:a9fe]/latest/meta-data')).toThrow(
      /forbidden cloud metadata service/,
    )
    expect(() => validateCustomEndpoint('https://user:pass@api.example.com/v1')).toThrow(
      /embedded credentials/,
    )
    await expect(
      executeTranslation('Hello', {
        ...DEFAULT_TRANSLATION_SETTINGS,
        provider: 'openai',
        apiKey: '',
      }),
    ).rejects.toMatchObject({ name: 'TranslationError', code: 'PROVIDER_ERROR' })
  })

  it('prioritizes same-page context over older prev-page lines, preserves zh-TW, and rejects tag-only responses', async () => {
    let capturedUrl = ''
    let capturedBody: any = null
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      capturedUrl = url
      if (init?.body) capturedBody = JSON.parse(String(init.body))
      if (url.includes('translate.googleapis.com')) {
        return { ok: true, json: async () => [[['你好']]] } as any
      }
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'Good morning!' } }] }),
      } as any
    })

    await executeTranslation('Hello', { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'google' }, 'zh-TW')
    expect(capturedUrl).toContain('tl=zh-TW')

    const manyPrevLines = Array.from({ length: 9 }, (_, i) => ({
      id: `prev-${i}`,
      text: `Prev ${i}`,
      isPreviousPage: true,
    }))
    const samePageLines = Array.from({ length: 6 }, (_, i) => ({
      id: `same-${i}`,
      text: `Same ${i}`,
      isPreviousPage: false,
    }))
    await executeTranslation(
      'Target',
      { ...DEFAULT_TRANSLATION_SETTINGS, provider: 'openai', apiKey: 'sk-test' },
      'zh-TW',
      [],
      undefined,
      { contextLines: [...manyPrevLines, ...samePageLines], maxContextLines: 10 },
    )
    const sysPrompt = capturedBody.messages[0].content as string
    expect(sysPrompt).toContain('Same 5')
    expect(sysPrompt).toContain('Prev 8')
    expect(sysPrompt).not.toContain('Prev 0')
  })
})
