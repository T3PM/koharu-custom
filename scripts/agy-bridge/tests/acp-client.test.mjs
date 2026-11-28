import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { createAcpClient } from '../acp-client.mjs'
import {
  buildCommandChatPrompt,
  buildPreparePagePrompt,
  parseAgyResponse,
} from '../prompts.mjs'

function createFakeAcpProcess(handler) {
  const proc = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  proc.stdin = stdin
  proc.stdout = stdout
  proc.stderr = stderr
  proc.pid = 42424
  proc.killed = false
  proc.kill = () => {
    proc.killed = true
    proc.emit('exit', 0, null)
    return true
  }

  let buffer = ''
  stdin.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      handler(msg, (payload) => {
        stdout.write(`${JSON.stringify(payload)}\n`)
      })
    }
  })

  return proc
}

test('createAcpClient spawns with isolated --gemini-dir, enforces handshake order, and preserves dir on dispose', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-acp-home-'))
  const acpHomeDir = path.join(tempRoot, 'agy-acp-home')
  const spawnCalls = []
  const rpcOrder = []
  let sessionCounter = 0

  const spawnFn = (bin, args) => {
    spawnCalls.push({ bin, args })
    return createFakeAcpProcess((msg, send) => {
      if (msg.method) rpcOrder.push({ method: msg.method, params: msg.params })
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })
      } else if (msg.method === 'authenticate') {
        send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      } else if (msg.method === 'session/new') {
        sessionCounter += 1
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: `sess-${sessionCounter}`,
            models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }],
            configOptions: [
              { id: 'model', currentValue: 'gemini-3.8-flash', options: [{ value: 'gemini-3.8-flash' }] },
              { id: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
            ],
          },
        })
      } else if (msg.method === 'session/set_config_option') {
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
      } else if (msg.method === 'session/prompt') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '{"reply":"ok","actions":[]}' },
            },
          },
        })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 12 } },
        })
      }
    })
  }

  try {
    const client = createAcpClient({ spawnFn, acpHomeDir, maxTurnsPerSession: 4 })
    const res = await client.runPrompt({
      sessionScopeKey: 'proj-1',
      model: 'gemini-3.8-flash',
      thoughtLevel: 'low',
      systemInstruction: 'JSON only',
      text: 'Inspect page 1',
    })

    assert.equal(res.visionFallback, false)
    assert.equal(res.sessionId, 'sess-1')
    assert.equal(res.text, '{"reply":"ok","actions":[]}')

    assert.equal(spawnCalls.length, 1)
    assert.deepEqual(spawnCalls[0].args, [
      'acp',
      '--include-default-customizations=false',
      '--gemini-dir',
      acpHomeDir,
    ])

    const methods = rpcOrder.map((r) => r.method)
    assert.deepEqual(methods.slice(0, 6), [
      'initialize',
      'authenticate',
      'session/new',
      'session/set_config_option',
      'session/set_config_option',
      'session/prompt',
    ])
    assert.equal(rpcOrder[1].params.methodId, 'oauth-personal')

    await client.dispose()
    const stat = await fs.stat(acpHomeDir)
    assert.equal(stat.isDirectory(), true)
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

test('createAcpClient denies incoming tool permission RPCs mid-turn without hanging', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-acp-perm-'))
  const acpHomeDir = path.join(tempRoot, 'home')
  const toolDenials = []
  let pendingPromptId = null

  const spawnFn = () =>
    createFakeAcpProcess((msg, send) => {
      if (msg.id === 99 && msg.error) {
        toolDenials.push(msg)
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'sess-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"reply":"safe","actions":[]}' } },
          },
        })
        send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } })
        return
      }
      if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } })
      else if (msg.method === 'session/set_config_option') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/prompt') {
        pendingPromptId = msg.id
        send({
          jsonrpc: '2.0',
          id: 99,
          method: 'session/request_permission',
          params: { sessionId: 'sess-1', toolCall: { title: 'Run shell' } },
        })
      }
    })

  try {
    const client = createAcpClient({ spawnFn, acpHomeDir })
    const res = await client.runPrompt({
      sessionScopeKey: 'proj-perm',
      model: 'gemini-3.8-flash',
      thoughtLevel: 'low',
      systemInstruction: 'JSON only',
      text: 'Hello',
    })
    assert.equal(toolDenials.length, 1)
    assert.equal(toolDenials[0].id, 99)
    assert.ok(toolDenials[0].error)
    assert.equal(res.text, '{"reply":"safe","actions":[]}')
    await client.dispose()
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

test('createAcpClient rotates sessions every maxTurnsPerSession (4) turns', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-acp-rot-'))
  const acpHomeDir = path.join(tempRoot, 'home')
  let sessionCounter = 0

  const spawnFn = () =>
    createFakeAcpProcess((msg, send) => {
      if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/new') {
        sessionCounter += 1
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `sess-${sessionCounter}` } })
      } else if (msg.method === 'session/set_config_option') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/prompt') {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"reply":"ok","actions":[]}' } },
          },
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })

  try {
    const client = createAcpClient({ spawnFn, acpHomeDir, maxTurnsPerSession: 4 })
    const sessions = []
    for (let i = 0; i < 5; i += 1) {
      const res = await client.runPrompt({
        sessionScopeKey: 'ch1',
        model: 'gemini-3.8-flash',
        thoughtLevel: 'low',
        systemInstruction: 'JSON',
        text: `Page ${i + 1}`,
      })
      sessions.push(res.sessionId)
    }

    assert.deepEqual(sessions, ['sess-1', 'sess-1', 'sess-1', 'sess-1', 'sess-2'])
    await client.dispose()
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

test('createAcpClient retries once without images on safety/image refusal (visionFallback: true)', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-acp-safety-'))
  const acpHomeDir = path.join(tempRoot, 'home')
  const promptCalls = []

  const spawnFn = () =>
    createFakeAcpProcess((msg, send) => {
      if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })
      else if (msg.method === 'authenticate') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } })
      else if (msg.method === 'session/set_config_option') send({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'session/prompt') {
        promptCalls.push(msg.params.prompt)
        const hasImages = msg.params.prompt.some((part) => part.type === 'image')
        if (hasImages) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Response blocked by PROHIBITED_CONTENT safety filter' },
          })
          return
        }
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'sess-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"reply":"text-only ok","actions":[]}' } },
          },
        })
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      }
    })

  try {
    const client = createAcpClient({ spawnFn, acpHomeDir })
    const res = await client.runPrompt({
      sessionScopeKey: 'ch1',
      model: 'gemini-3.8-flash',
      thoughtLevel: 'low',
      systemInstruction: 'JSON',
      text: 'Page 5 OCR lines',
      images: [{ mimeType: 'image/webp', base64: 'AAAA' }],
    })

    assert.equal(promptCalls.length, 2)
    assert.equal(promptCalls[0].some((p) => p.type === 'image'), true)
    assert.equal(promptCalls[1].some((p) => p.type === 'image'), false)
    assert.equal(res.visionFallback, true)
    assert.equal(res.text, '{"reply":"text-only ok","actions":[]}')
    await client.dispose()
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

test('prompts helpers build prompts and parse raw + fenced AgyResponse JSON', () => {
  const prep = buildPreparePagePrompt({
    projectName: 'Demo',
    pageLabel: 'p1',
    targetLanguage: 'th',
    bubbles: [{ index: 1, id: 'layer-1', sourceText: 'おはよう', speaker: null, balloonShape: null }],
    cast: [],
    storyState: { rollingSynopsis: '', recentBeats: [] },
    availableFonts: ['Noto Sans Thai'],
  })
  assert.ok(prep.systemInstruction.includes('Do NOT call any tools'))
  assert.ok(prep.userText.includes('おはよう'))

  const chat = buildCommandChatPrompt({
    projectName: 'Demo',
    pageLabel: 'p1',
    targetLanguage: 'th',
    instruction: 'Make [1] shout',
    bubbles: [],
    cast: [],
    availableFonts: ['Noto Sans Thai'],
  })
  assert.ok(chat.userText.includes('Make [1] shout'))

  const parsedRaw = parseAgyResponse('{"reply":"done","actions":[{"type":"set_speaker","layerId":"l1","speakerId":"c1"}]}')
  assert.equal(parsedRaw.reply, 'done')
  assert.equal(parsedRaw.actions.length, 1)

  const parsedFenced = parseAgyResponse('Here you go:\n```json\n{"reply":"ok","newCharacters":[],"actions":[]}\n```')
  assert.equal(parsedFenced.reply, 'ok')
  assert.deepEqual(parsedFenced.newCharacters, [])

  assert.throws(() => parseAgyResponse('not json at all'), /parse|json/i)
})
