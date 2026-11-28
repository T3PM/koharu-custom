import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'

import { resolveAcpHomeDir } from './config.mjs'

const SAFETY_REFUSAL_RE = /PROHIBITED_CONTENT|SAFETY|REFUSAL|CONTENT_FILTER|BLOCKED|INVALID_ARGUMENT/i

function isSafetyOrImageRefusal(errOrResult, assembledText, hasImages) {
  if (!hasImages) return false
  if (errOrResult instanceof Error) {
    return SAFETY_REFUSAL_RE.test(errOrResult.message)
  }
  const stopReason = String(errOrResult?.stopReason ?? '')
  if (/refusal|safety|prohibited/i.test(stopReason)) return true
  if (!assembledText && errOrResult?.error) {
    return SAFETY_REFUSAL_RE.test(String(errOrResult.error?.message ?? errOrResult.error))
  }
  return false
}

function extractTextFromUpdate(params) {
  const update = params?.update ?? params
  if (!update || typeof update !== 'object') return ''
  const kind = update.sessionUpdate ?? update.type
  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    if (kind === 'agent_thought_chunk') return ''
    if (typeof update.content === 'string') return update.content
    if (update.content?.type === 'text' && typeof update.content.text === 'string') {
      return update.content.text
    }
    if (typeof update.text === 'string') return update.text
  }
  return ''
}

export function createAcpClient(options = {}) {
  const spawnFn = options.spawnFn ?? spawn
  const acpHomeDir = resolveAcpHomeDir(options.acpHomeDir)
  const authMethodId = options.authMethodId ?? 'oauth-personal'
  const maxTurnsPerSession = Math.max(1, Number(options.maxTurnsPerSession ?? 4) || 4)
  const agyExecutable = options.agyExecutable ?? (process.env.KOHARU_AGY_BIN || 'agy')
  const requestTimeoutMs = Number(options.requestTimeoutMs ?? 120_000)

  let child = null
  let initialized = false
  let nextRpcId = 1
  let stdoutBuffer = ''
  let queue = Promise.resolve()
  let cachedModels = []
  let cachedConfigOptions = []
  let cachedTier = null

  const pendingRpc = new Map()
  const sessionsByScope = new Map()
  const activePromptStreams = new Map()

  const serialize = (fn) => {
    const next = queue.then(fn, fn)
    queue = next.catch(() => {})
    return next
  }

  const sendMessage = (payload) => {
    if (!child || !child.stdin || child.killed) {
      throw new Error('ACP process is not running.')
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const rejectAllPending = (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason))
    for (const [, entry] of pendingRpc) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    pendingRpc.clear()
    activePromptStreams.clear()
  }

  const handleIncomingLine = (line) => {
    const trimmed = line.trim()
    if (!trimmed || !trimmed.startsWith('{')) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      return
    }

    // Incoming JSON-RPC request from agy (e.g. session/request_permission, fs/*, terminal/*):
    // deny immediately so session/prompt never hangs waiting for interactive permission.
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      try {
        sendMessage({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32601,
            message: 'Tool execution disabled in AGY Director JSON planner mode',
          },
        })
      } catch {}
      return
    }

    if (msg.id !== undefined && msg.id !== null && !msg.method) {
      const pending = pendingRpc.get(msg.id)
      if (!pending) return
      pendingRpc.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) {
        const errMsg = msg.error.message || JSON.stringify(msg.error)
        const err = new Error(`ACP RPC ${pending.method} failed: ${errMsg}`)
        err.rpcError = msg.error
        pending.reject(err)
      } else {
        pending.resolve(msg.result ?? {})
      }
      return
    }

    if (msg.method === 'session/update' && msg.params) {
      const sid = msg.params.sessionId
      const chunk = extractTextFromUpdate(msg.params)
      if (sid && chunk && activePromptStreams.has(sid)) {
        activePromptStreams.get(sid).chunks.push(chunk)
      }
    }
  }

  const sendRequest = (method, params) => {
    const id = nextRpcId
    nextRpcId += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id)
        reject(new Error(`ACP RPC ${method} timed out after ${requestTimeoutMs}ms`))
      }, requestTimeoutMs)
      pendingRpc.set(id, { method, resolve, reject, timer })
      try {
        sendMessage({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        clearTimeout(timer)
        pendingRpc.delete(id)
        reject(err)
      }
    })
  }

  const resetClientState = () => {
    initialized = false
    sessionsByScope.clear()
    child = null
  }

  const ensureInitialized = async () => {
    if (child && !child.killed && initialized) return

    await fs.mkdir(acpHomeDir, { recursive: true })
    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyExecutable)
    const spawned = spawnFn(
      agyExecutable,
      ['acp', '--include-default-customizations=false', '--gemini-dir', acpHomeDir],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(useShell ? { shell: true } : {}),
      },
    )

    child = spawned
    stdoutBuffer = ''
    let stderrTail = ''
    initialized = false

    spawned.stderr?.on('data', (chunk) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-8192)
    })

    spawned.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8')
      let idx
      while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, idx)
        stdoutBuffer = stdoutBuffer.slice(idx + 1)
        handleIncomingLine(line)
      }
    })

    spawned.on('error', (err) => {
      rejectAllPending(err)
      resetClientState()
    })
    spawned.on('exit', (code, signal) => {
      const stderrNote = stderrTail.trim() ? ` | stderr: ${stderrTail.trim()}` : ''
      rejectAllPending(new Error(`ACP process exited (code=${code}, signal=${signal})${stderrNote}`))
      resetClientState()
    })

    try {
      const initResult = await sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'koharu-agy-bridge', version: '1.0.0' },
      })

      if (Array.isArray(initResult?.models)) cachedModels = initResult.models
      if (typeof initResult?.tier === 'string') cachedTier = initResult.tier

      const authResult = await sendRequest('authenticate', { methodId: authMethodId })
      if (typeof authResult?.tier === 'string') cachedTier = authResult.tier

      initialized = true
    } catch (err) {
      rejectAllPending(err)
      try {
        spawned.kill()
      } catch {}
      resetClientState()
      throw err
    }
  }

  const openSession = async (scopeKey, model, thoughtLevel) => {
    const newRes = await sendRequest('session/new', {
      cwd: acpHomeDir,
      mcpServers: [],
    })
    const sessionId = newRes?.sessionId
    if (!sessionId) throw new Error('ACP session/new returned no sessionId')

    if (Array.isArray(newRes.models)) cachedModels = newRes.models
    if (Array.isArray(newRes.configOptions)) {
      cachedConfigOptions = newRes.configOptions
      const modelOpt = newRes.configOptions.find((o) => o.id === 'model')
      if (cachedModels.length === 0 && Array.isArray(modelOpt?.options)) {
        cachedModels = modelOpt.options.map((opt) => ({
          id: opt.value ?? opt.id ?? String(opt),
          name: opt.name ?? opt.label ?? opt.value ?? String(opt),
        }))
      }
    }
    if (typeof newRes.tier === 'string') cachedTier = newRes.tier

    if (model) {
      await sendRequest('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: model,
      })
    }
    if (thoughtLevel) {
      await sendRequest('session/set_config_option', {
        sessionId,
        configId: 'thought_level',
        value: thoughtLevel,
      })
    }

    const sessionState = {
      sessionId,
      turns: 0,
      model: model ?? null,
      thoughtLevel: thoughtLevel ?? null,
    }
    sessionsByScope.set(scopeKey, sessionState)
    return sessionState
  }

  const ensureSession = async (scopeKey, model, thoughtLevel) => {
    let session = sessionsByScope.get(scopeKey)
    if (!session || session.turns >= maxTurnsPerSession) {
      session = await openSession(scopeKey, model, thoughtLevel)
      return session
    }
    if (model && session.model !== model) {
      await sendRequest('session/set_config_option', {
        sessionId: session.sessionId,
        configId: 'model',
        value: model,
      })
      session.model = model
    }
    if (thoughtLevel && session.thoughtLevel !== thoughtLevel) {
      await sendRequest('session/set_config_option', {
        sessionId: session.sessionId,
        configId: 'thought_level',
        value: thoughtLevel,
      })
      session.thoughtLevel = thoughtLevel
    }
    return session
  }

  const executePromptAttempt = async ({ session, systemInstruction, text, images }) => {
    const combinedText = systemInstruction ? `${systemInstruction}\n\n${text}` : text
    const promptBlocks = [{ type: 'text', text: combinedText }]
    for (const img of images) {
      if (!img?.base64) continue
      promptBlocks.push({
        type: 'image',
        mimeType: img.mimeType || 'image/webp',
        data: img.base64,
      })
    }

    activePromptStreams.set(session.sessionId, { chunks: [] })
    try {
      const result = await sendRequest('session/prompt', {
        sessionId: session.sessionId,
        prompt: promptBlocks,
      })
      const streamed = activePromptStreams.get(session.sessionId)?.chunks.join('') ?? ''
      const fallbackText =
        typeof result?.text === 'string'
          ? result.text
          : typeof result?.content === 'string'
            ? result.content
            : ''
      const assembledText = streamed || fallbackText
      return { result, text: assembledText }
    } finally {
      activePromptStreams.delete(session.sessionId)
    }
  }

  async function getModels() {
    return serialize(async () => {
      await ensureInitialized()
      if (cachedConfigOptions.length === 0 && cachedModels.length === 0) {
        await ensureSession('__discovery__', null, null)
      }
      return {
        models: cachedModels,
        configOptions: cachedConfigOptions,
        tier: cachedTier,
      }
    })
  }

  async function runPrompt(input) {
    const scopeKey = input?.sessionScopeKey || 'default'
    const model = input?.model || 'gemini-3.8-flash'
    const thoughtLevel = input?.thoughtLevel || 'low'
    const systemInstruction = input?.systemInstruction || ''
    const text = input?.text || ''
    const images = Array.isArray(input?.images) ? input.images : []

    return serialize(async () => {
      await ensureInitialized()
      let session = await ensureSession(scopeKey, model, thoughtLevel)

      try {
        session.turns += 1
        const { result, text: responseText } = await executePromptAttempt({
          session,
          systemInstruction,
          text,
          images,
        })
        if (isSafetyOrImageRefusal(result, responseText, images.length > 0)) {
          throw new Error(`Safety refusal: ${result?.stopReason || 'refusal'}`)
        }
        return {
          text: responseText,
          usage: result?.usage,
          visionFallback: false,
          sessionId: session.sessionId,
        }
      } catch (err) {
        if (images.length > 0 && isSafetyOrImageRefusal(err, '', true)) {
          try {
            if (!sessionsByScope.has(scopeKey) || session.turns >= maxTurnsPerSession) {
              session = await openSession(scopeKey, model, thoughtLevel)
            }
            session.turns += 1
            const fallbackPrompt = `${text}\n\n[Note: Page image omitted due to vision/safety filter. Infer strictly from OCR text and Series Memory.]`
            const retry = await executePromptAttempt({
              session,
              systemInstruction,
              text: fallbackPrompt,
              images: [],
            })
            return {
              text: retry.text,
              usage: retry.result?.usage,
              visionFallback: true,
              sessionId: session.sessionId,
            }
          } catch (retryErr) {
            sessionsByScope.delete(scopeKey)
            throw retryErr
          }
        }
        sessionsByScope.delete(scopeKey)
        throw err
      }
    })
  }

  async function resetSession(sessionScopeKey) {
    return serialize(async () => {
      if (sessionScopeKey) {
        sessionsByScope.delete(sessionScopeKey)
      } else {
        sessionsByScope.clear()
      }
    })
  }

  async function dispose() {
    rejectAllPending(new Error('ACP client disposed'))
    if (child && !child.killed) {
      try {
        child.kill()
      } catch {}
    }
    resetClientState()
  }

  return {
    getModels,
    runPrompt,
    resetSession,
    dispose,
  }
}
