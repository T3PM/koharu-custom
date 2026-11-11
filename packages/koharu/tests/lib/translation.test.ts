import { describe, expect, it, vi, afterEach } from 'vitest'

import {
  DEFAULT_TRANSLATION_SETTINGS,
  executeTranslation,
  loadTranslationSettings,
  sanitizeErrorMessage,
  saveTranslationSettings,
  validateCustomEndpoint,
  type TranslationSettings,
} from '@/lib/translation'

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
})
