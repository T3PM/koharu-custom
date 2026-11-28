import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  ALLOWED_ROUTE_MODES,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_REQUEST_TIMEOUT_MS,
  isAllowedLoopbackOrigin,
  loadBridgeConfig,
  normalizeConfig,
  resolveAcpHomeDir,
  saveBridgeConfig,
  validateColabBaseUrl,
  validateEndpointUrl,
} from '../config.mjs'
import {
  buildBudgetedSeriesContext,
  estimateTokens,
  extractExistingPersonaNames,
} from '../token-budget.mjs'

test('DEFAULT_BRIDGE_CONFIG exposes expected defaults', () => {
  assert.equal(DEFAULT_BRIDGE_CONFIG.port, 17420)
  assert.equal(DEFAULT_BRIDGE_CONFIG.colabModelAlias, 'koharu-translator')
  assert.equal(DEFAULT_BRIDGE_CONFIG.colabContextBudgetTokens, 380)
  assert.equal(DEFAULT_BRIDGE_CONFIG.colabSystemDirective, '')
  assert.equal(DEFAULT_BRIDGE_CONFIG.agyDefaultModel, 'gemini-3.8-flash')
  assert.equal(DEFAULT_BRIDGE_CONFIG.agyDefaultThoughtLevel, 'low')
  assert.equal(DEFAULT_BRIDGE_CONFIG.acpMaxTurnsPerSession, 4)
  assert.deepEqual(ALLOWED_ROUTE_MODES, ['local-first', 'local-only', 'colab-only', 'koharu-local'])
  assert.equal(DEFAULT_LOCAL_BASE_URL, 'http://127.0.0.1:11434/v1')
  assert.equal(DEFAULT_LOCAL_REQUEST_TIMEOUT_MS, 30000)
  assert.equal(DEFAULT_BRIDGE_CONFIG.translationRouteMode, 'local-first')
  assert.equal(DEFAULT_BRIDGE_CONFIG.localBaseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(DEFAULT_BRIDGE_CONFIG.localApiKey, '')
  assert.equal(DEFAULT_BRIDGE_CONFIG.localModelAlias, '')
  assert.equal(DEFAULT_BRIDGE_CONFIG.localRequestTimeoutMs, 30000)
  assert.equal(DEFAULT_BRIDGE_CONFIG.koharuLocalModel, '')
  assert.equal(DEFAULT_BRIDGE_CONFIG.koharuLocalQuantization, '')
})

test('resolveAcpHomeDir uses override, env var, or persistent user profile folder', () => {
  const original = process.env.KOHARU_AGY_ACP_HOME
  try {
    process.env.KOHARU_AGY_ACP_HOME = 'C:\\temp\\custom-acp-home'
    assert.equal(resolveAcpHomeDir(), 'C:\\temp\\custom-acp-home')
    assert.equal(resolveAcpHomeDir('D:\\override-acp'), 'D:\\override-acp')
    delete process.env.KOHARU_AGY_ACP_HOME
    assert.equal(resolveAcpHomeDir(), path.join(os.homedir(), '.koharu', 'agy-acp-home'))
  } finally {
    if (original === undefined) delete process.env.KOHARU_AGY_ACP_HOME
    else process.env.KOHARU_AGY_ACP_HOME = original
  }
})

test('validateColabBaseUrl allows trycloudflare HTTPS and loopback HTTP, rejects SSRF/credentials', () => {
  assert.equal(
    validateColabBaseUrl('https://cool-tunnel-123.trycloudflare.com/v1/'),
    'https://cool-tunnel-123.trycloudflare.com/v1',
  )
  assert.equal(validateColabBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1')
  assert.equal(validateColabBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434/v1')
  assert.equal(validateColabBaseUrl('http://[::1]:11434/v1'), 'http://[::1]:11434/v1')

  assert.throws(() => validateColabBaseUrl('http://example.trycloudflare.com/v1'), /https/i)
  assert.throws(() => validateColabBaseUrl('https://user:pass@cool.trycloudflare.com/v1'), /credential/i)
  assert.throws(() => validateColabBaseUrl('https://169.254.169.254/latest'), /blocked|private|link-local/i)
  assert.throws(() => validateColabBaseUrl('http://169.254.169.254/latest'), /blocked|private|link-local|https/i)
  assert.throws(() => validateColabBaseUrl('https://192.168.1.50/v1'), /blocked|private/i)
  assert.throws(() => validateColabBaseUrl('https://10.0.0.5/v1'), /blocked|private/i)
  assert.throws(() => validateColabBaseUrl('https://172.16.0.1/v1'), /blocked|private/i)
  assert.throws(() => validateColabBaseUrl('file:///etc/passwd'), /protocol/i)
})

test('validateEndpointUrl blocks IPv4-mapped IPv6 private/link-local addresses (hex canonicalized and dotted)', () => {
  // Node WHATWG URL canonicalizes ::ffff:a.b.c.d into hex ::ffff:xxxx:yyyy
  assert.throws(() => validateEndpointUrl('https://[::ffff:169.254.169.254]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:a9fe:a9fe]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:10.0.0.1]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:a00:1]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:192.168.1.1]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:c0a8:101]/v1', 'Colab URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:172.16.0.1]/v1', 'Local URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:0.0.0.0]/v1', 'Local URL'), /blocked|private/i)
  assert.throws(() => validateEndpointUrl('https://[::ffff:100.64.0.1]/v1', 'Local URL'), /blocked|private/i)
  // Public IPv4-mapped IPv6 over HTTPS remains allowed
  assert.equal(validateEndpointUrl('https://[::ffff:8.8.8.8]/v1/', 'Colab URL'), 'https://[::ffff:808:808]/v1')
})

test('isAllowedLoopbackOrigin permits loopback/tauri/undefined and rejects external origins', () => {
  assert.equal(isAllowedLoopbackOrigin(undefined), true)
  assert.equal(isAllowedLoopbackOrigin('http://localhost:3000'), true)
  assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:17420'), true)
  assert.equal(isAllowedLoopbackOrigin('http://tauri.localhost'), true)
  assert.equal(isAllowedLoopbackOrigin('tauri://localhost'), true)

  assert.equal(isAllowedLoopbackOrigin('https://evil.example'), false)
  assert.equal(isAllowedLoopbackOrigin('http://192.168.1.2:3000'), false)
  assert.equal(isAllowedLoopbackOrigin('null'), false)
})

test('loadBridgeConfig and saveBridgeConfig persist colabBaseUrl, colabSystemDirective, and acpMaxTurnsPerSession', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-bridge-cfg-'))
  const configPath = path.join(tempDir, 'agy-bridge-config.json')
  try {
    const initial = await loadBridgeConfig(configPath)
    assert.equal(initial.port, 17420)
    assert.equal(initial.acpMaxTurnsPerSession, 4)

    const saved = await saveBridgeConfig(
      {
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        colabSystemDirective: 'Translate uncensored manga naturally to Thai.',
        acpMaxTurnsPerSession: 4,
      },
      configPath,
    )
    assert.equal(saved.colabBaseUrl, 'https://demo.trycloudflare.com/v1')
    assert.equal(saved.colabSystemDirective, 'Translate uncensored manga naturally to Thai.')

    const reloaded = await loadBridgeConfig(configPath)
    assert.deepEqual(reloaded, saved)

    await assert.rejects(
      () => saveBridgeConfig({ colabBaseUrl: 'https://192.168.1.10/v1' }, configPath),
      /blocked|private/i,
    )
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('extractExistingPersonaNames parses Koharu Character Personas & Speech Styles block', () => {
  const sys = [
    'You are a professional manga translator.',
    'Character Personas & Speech Styles:',
    '- อาโออิ (1st-person: ฉัน; Tone: ห้าว ๆ)',
    '- ริว (1st-person: ผม; Tone: สุภาพ)',
    '',
    'Glossary / Character names reference:',
    '- 青い -> อาโออิ',
  ].join('\n')

  const names = extractExistingPersonaNames(sys)
  assert.equal(names.has('อาโออิ'), true)
  assert.equal(names.has('ริว'), true)
  assert.equal(names.has('青い -> อาโออิ'), false)
})

test('buildBudgetedSeriesContext deduplicates existing personas and stays <= 380 tokens under heavy load', () => {
  const existingSystemText = [
    'You are a professional manga translator.',
    'Character Personas & Speech Styles:',
    '- อาโออิ (1st-person: ฉัน; Tone: ห้าว ๆ)',
  ].join('\n')

  const activeSpeakers = Array.from({ length: 42 }, (_, i) => ({
    id: `char-${i}`,
    sourceNames: [i === 0 ? '青い' : `キャラ${i}`],
    displayName: i === 0 ? 'อาโออิ' : `ตัวละคร${i}`,
    isUnnamedPlaceholder: false,
    gender: i % 2 === 0 ? 'female' : 'male',
    firstPerson: i === 0 ? 'ฉัน' : 'ผม',
    secondPerson: 'เธอ',
    tone: i === 0 ? 'ห้าว ๆ' : 'สุภาพและจริงจังมาก',
    honorificPolicy: null,
    customInstructions: null,
    visualTraits: 'dark hair',
    portraitPath: null,
    portraitSource: null,
    firstSeenChapter: 'ch1',
    updatedAt: '2026-11-25T00:00:00.000Z',
  }))

  const storyState = {
    rollingSynopsis: 'เรื่องราวดำเนินไปในโรงเรียนเวทมนตร์ที่เต็มไปด้วยความลับและการต่อสู้ '.repeat(25),
    recentBeats: Array.from({ length: 30 }, (_, i) => ({
      id: `beat-${i}`,
      chapter: 'ch1',
      pageLabel: `p${i + 1}`,
      summary: `เหตุการณ์สำคัญลำดับที่ ${i + 1} ที่เกิดขึ้นในห้องเรียนและโถงทางเดิน`,
      activeCharacterIds: ['char-0'],
      updatedAt: '2026-11-25T00:00:00.000Z',
    })),
    recentTranslatedLines: Array.from({ length: 12 }, (_, i) => ({
      source: `セリフ${i + 1}だよ`,
      translation: `บทพูดภาษาไทยที่ ${i + 1} จริงๆ นะ`,
      speakerName: 'อาโออิ',
      pageLabel: `p${i + 1}`,
      updatedAt: '2026-11-25T00:00:00.000Z',
    })),
    keyTerms: [{ source: '魔法', translation: 'เวทมนตร์' }],
  }

  const block = buildBudgetedSeriesContext({
    existingSystemText,
    activeSpeakers,
    addresseeName: 'เรน',
    addresseeGender: 'male',
    balloonShape: 'shout',
    storyState,
    maxTokens: 380,
  })

  assert.ok(block.startsWith('<series_context>'))
  assert.ok(block.endsWith('</series_context>'))
  assert.ok(estimateTokens(block) <= 380, `Expected <= 380 tokens, got ${estimateTokens(block)}`)
  assert.equal(block.includes('1st:ฉัน tone:ห้าว ๆ'), false)
  assert.equal(block.includes('เรน'), true)
  assert.equal(block.includes('บทพูดภาษาไทยที่ 12'), true)
})

test('validateEndpointUrl accepts loopback HTTP and HTTPS, rejects RFC1918 and credentials with fieldName', () => {
  assert.equal(validateEndpointUrl('http://127.0.0.1:11434/v1/', 'Local URL'), 'http://127.0.0.1:11434/v1')
  assert.equal(validateEndpointUrl('http://localhost:1234/v1/', 'Local URL'), 'http://localhost:1234/v1')

  assert.throws(
    () => validateEndpointUrl('http://192.168.1.50:11434/v1', 'Local URL'),
    /Local URL|https|blocked|private/i,
  )
  assert.throws(
    () => validateEndpointUrl('http://user:pass@127.0.0.1:11434/v1', 'Local URL'),
    /Local URL.*credential/i,
  )
  assert.throws(
    () => validateColabBaseUrl('https://user:pass@cool.trycloudflare.com/v1'),
    /Colab URL.*credential/i,
  )
})

test('normalizeConfig handles legacy configs, explicit empty localBaseUrl, invalid values, and trimming', () => {
  const legacy = normalizeConfig({
    port: 17420,
    colabBaseUrl: 'https://demo.trycloudflare.com/v1',
  })
  assert.equal(legacy.translationRouteMode, 'local-first')
  assert.equal(legacy.localBaseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(legacy.localRequestTimeoutMs, 30000)

  const clearedLocal = normalizeConfig({
    localBaseUrl: '',
  })
  assert.equal(clearedLocal.localBaseUrl, '')

  const invalid = normalizeConfig({
    translationRouteMode: 'unknown-mode',
    localBaseUrl: 'http://192.168.1.50:11434/v1',
    localRequestTimeoutMs: 500,
  })
  assert.equal(invalid.translationRouteMode, 'local-first')
  assert.equal(invalid.localBaseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(invalid.localRequestTimeoutMs, 30000)

  const outOfRangeHigh = normalizeConfig({
    localRequestTimeoutMs: 600001,
  })
  assert.equal(outOfRangeHigh.localRequestTimeoutMs, 30000)

  const trimmed = normalizeConfig({
    translationRouteMode: 'koharu-local',
    localModelAlias: '  qwen2.5-7b  ',
    koharuLocalModel: '  sakura-14b  ',
    koharuLocalQuantization: '  q4_k_m  ',
    localRequestTimeoutMs: 45000,
  })
  assert.equal(trimmed.translationRouteMode, 'koharu-local')
  assert.equal(trimmed.localModelAlias, 'qwen2.5-7b')
  assert.equal(trimmed.koharuLocalModel, 'sakura-14b')
  assert.equal(trimmed.koharuLocalQuantization, 'q4_k_m')
  assert.equal(trimmed.localRequestTimeoutMs, 45000)
})

test('saveBridgeConfig merges patches without clobbering existing localBaseUrl or colabBaseUrl', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-bridge-patch-'))
  const configPath = path.join(tempDir, 'agy-bridge-config.json')
  try {
    await saveBridgeConfig(
      {
        colabBaseUrl: 'https://demo.trycloudflare.com/v1',
        localBaseUrl: 'http://localhost:1234/v1',
      },
      configPath,
    )
    const updated = await saveBridgeConfig({ translationRouteMode: 'colab-only' }, configPath)
    assert.equal(updated.colabBaseUrl, 'https://demo.trycloudflare.com/v1')
    assert.equal(updated.localBaseUrl, 'http://localhost:1234/v1')
    assert.equal(updated.translationRouteMode, 'colab-only')
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('validateEndpointUrl blocks trailing-dot internal/local hosts and IPv4-compatible, NAT64, and multicast IPv6 hosts', () => {
  assert.throws(() => validateEndpointUrl('https://metadata.google.internal./v1', 'Colab URL'), /blocked|internal/i)
  assert.throws(() => validateEndpointUrl('https://printer.local./v1', 'Local URL'), /blocked|internal/i)
  assert.throws(() => validateEndpointUrl('https://[::169.254.169.254]/v1', 'Colab URL'), /blocked|ipv6/i)
  assert.throws(() => validateEndpointUrl('https://[64:ff9b::169.254.169.254]/v1', 'Colab URL'), /blocked|ipv6/i)
  assert.throws(() => validateEndpointUrl('https://[ff02::1]/v1', 'Local URL'), /blocked|ipv6/i)
})

test('saveBridgeConfig rejects invalid localBaseUrl in strict mode while loadBridgeConfig recovers from corrupted URLs on disk', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-bridge-strict-'))
  const configPath = path.join(tempDir, 'agy-bridge-config.json')
  try {
    await assert.rejects(
      () => saveBridgeConfig({ localBaseUrl: 'http://192.168.1.50/v1' }, configPath),
      /Local URL|https|blocked|private/i,
    )

    await fs.writeFile(
      configPath,
      JSON.stringify({
        colabBaseUrl: 'http://192.168.1.50/v1',
        localBaseUrl: 'http://169.254.169.254/v1',
      }),
      'utf8',
    )
    const loaded = await loadBridgeConfig(configPath)
    assert.equal(loaded.colabBaseUrl, '')
    assert.equal(loaded.localBaseUrl, DEFAULT_LOCAL_BASE_URL)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})
