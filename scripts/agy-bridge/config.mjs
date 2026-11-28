import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const ALLOWED_ROUTE_MODES = Object.freeze([
  'local-first',
  'local-only',
  'colab-only',
  'koharu-local',
])

export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1'
export const DEFAULT_LOCAL_REQUEST_TIMEOUT_MS = 30000

const ALLOWED_ROUTE_MODE_SET = new Set(ALLOWED_ROUTE_MODES)

export const DEFAULT_BRIDGE_CONFIG = Object.freeze({
  port: 17420,
  colabBaseUrl: '',
  colabApiKey: '',
  colabModelAlias: 'koharu-translator',
  colabContextBudgetTokens: 380,
  colabSystemDirective: '',
  translationRouteMode: 'local-first',
  localBaseUrl: DEFAULT_LOCAL_BASE_URL,
  localApiKey: '',
  localModelAlias: '',
  localRequestTimeoutMs: DEFAULT_LOCAL_REQUEST_TIMEOUT_MS,
  koharuLocalModel: '',
  koharuLocalQuantization: '',
  agyDefaultModel: 'gemini-3.8-flash',
  agyDefaultThoughtLevel: 'low',
  acpMaxTurnsPerSession: 4,
})

const ALLOWED_THOUGHT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh'])

export function resolveAcpHomeDir(overrideDir) {
  const candidate = (overrideDir ?? process.env.KOHARU_AGY_ACP_HOME ?? '').trim()
  return candidate || path.join(os.homedir(), '.koharu', 'agy-acp-home')
}

export function resolveSeriesMemoryDir(overrideDir) {
  const candidate = (overrideDir ?? process.env.KOHARU_SERIES_MEMORY_DIR ?? '').trim()
  return candidate || path.join(os.homedir(), '.koharu', 'series-memory')
}

export function resolveBridgeConfigPath(configPath) {
  const candidate = (configPath ?? process.env.KOHARU_BRIDGE_CONFIG_PATH ?? '').trim()
  return candidate || path.join(os.homedir(), '.koharu', 'agy-bridge-config.json')
}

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

function isBlockedIpv4(octets, allowLoopback) {
  const [a, b] = octets
  if (a === 127) return !allowLoopback
  if (a === 0 || a === 10 || a >= 224) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

function parseMappedIpv4(host) {
  const dottedMatch = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (dottedMatch) {
    return parseIpv4(dottedMatch[1])
  }
  const hexMatch = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16)
    const lo = parseInt(hexMatch[2], 16)
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]
  }
  return null
}

function isLoopbackHost(host) {
  if (host === 'localhost' || host === '::1') return true
  const ipv4 = parseIpv4(host)
  return ipv4 !== null && ipv4[0] === 127
}

export function validateEndpointUrl(rawUrl, fieldName = 'URL') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error(`${fieldName} must be a non-empty URL.`)
  }
  let parsed
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error(`Invalid ${fieldName}: ${rawUrl}`)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported ${fieldName} protocol: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${fieldName} must not contain embedded credentials.`)
  }

  const host = unbracketIpv6(parsed.hostname)
  const normalizedHost = host.replace(/\.+$/, '')
  if (!normalizedHost) {
    throw new Error(`${fieldName} hostname is missing.`)
  }

  const loopback = isLoopbackHost(normalizedHost)
  if (!loopback && parsed.protocol !== 'https:') {
    throw new Error(`Non-loopback ${fieldName} must use https://.`)
  }

  const ipv4 = parseIpv4(normalizedHost)
  if (ipv4 && isBlockedIpv4(ipv4, true)) {
    throw new Error(`Blocked private or link-local IPv4 host for ${fieldName}: ${normalizedHost}`)
  }

  if (normalizedHost.includes(':')) {
    const mapped = parseMappedIpv4(normalizedHost)
    if (mapped) {
      if (isBlockedIpv4(mapped, true)) {
        throw new Error(`Blocked mapped private IPv4 host for ${fieldName}: ${normalizedHost}`)
      }
    } else if (
      normalizedHost !== '::1' &&
      (normalizedHost === '::' ||
        /^f[cd][0-9a-f]{2}:/i.test(normalizedHost) ||
        /^fe[89ab][0-9a-f]:/i.test(normalizedHost) ||
        /^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(normalizedHost) ||
        /^64:ff9b(?::1)?:/i.test(normalizedHost) ||
        /^ff[0-9a-f]{2}:/i.test(normalizedHost))
    ) {
      throw new Error(`Blocked private, link-local, or reserved IPv6 host for ${fieldName}: ${normalizedHost}`)
    }
  }

  if (
    normalizedHost === 'metadata.google.internal' ||
    normalizedHost.endsWith('.internal') ||
    normalizedHost.endsWith('.local')
  ) {
    throw new Error(`Blocked internal hostname for ${fieldName}: ${normalizedHost}`)
  }

  return parsed.toString().replace(/\/+$/, '')
}

export function validateColabBaseUrl(rawUrl) {
  return validateEndpointUrl(rawUrl, 'Colab URL')
}

export function isAllowedLoopbackOrigin(origin) {
  if (origin === undefined) return true
  if (typeof origin !== 'string' || !origin || origin === 'null') return false
  if (origin === 'tauri://localhost') return true

  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const host = unbracketIpv6(parsed.hostname)
  return isLoopbackHost(host) || host === 'tauri.localhost'
}

export function normalizeConfig(raw = {}, options = {}) {
  const strictUrls = Boolean(options?.strictUrls)
  const envPort = Number(process.env.KOHARU_AGY_BRIDGE_PORT)
  const portCandidate = Number(raw.port)
  const port =
    Number.isInteger(portCandidate) && portCandidate > 0 && portCandidate <= 65535
      ? portCandidate
      : Number.isInteger(envPort) && envPort > 0 && envPort <= 65535
        ? envPort
        : DEFAULT_BRIDGE_CONFIG.port

  let colabBaseUrl = ''
  if (raw?.colabBaseUrl !== undefined) {
    if (typeof raw.colabBaseUrl === 'string' && raw.colabBaseUrl.trim() === '') {
      colabBaseUrl = ''
    } else if (strictUrls) {
      colabBaseUrl = validateColabBaseUrl(raw.colabBaseUrl)
    } else {
      try {
        colabBaseUrl =
          typeof raw.colabBaseUrl === 'string' && raw.colabBaseUrl.trim()
            ? validateColabBaseUrl(raw.colabBaseUrl)
            : ''
      } catch {
        colabBaseUrl = ''
      }
    }
  }

  const translationRouteMode = ALLOWED_ROUTE_MODE_SET.has(raw?.translationRouteMode)
    ? raw.translationRouteMode
    : DEFAULT_BRIDGE_CONFIG.translationRouteMode

  let localBaseUrl = DEFAULT_LOCAL_BASE_URL
  if (raw?.localBaseUrl !== undefined) {
    if (typeof raw.localBaseUrl === 'string' && raw.localBaseUrl.trim() === '') {
      localBaseUrl = ''
    } else if (strictUrls) {
      localBaseUrl = validateEndpointUrl(raw.localBaseUrl, 'Local URL')
    } else {
      try {
        localBaseUrl = validateEndpointUrl(raw.localBaseUrl, 'Local URL')
      } catch {
        localBaseUrl = DEFAULT_LOCAL_BASE_URL
      }
    }
  }

  const timeoutCandidate = Number(raw?.localRequestTimeoutMs)
  const localRequestTimeoutMs =
    Number.isInteger(timeoutCandidate) && timeoutCandidate >= 1000 && timeoutCandidate <= 600000
      ? timeoutCandidate
      : DEFAULT_LOCAL_REQUEST_TIMEOUT_MS

  const colabContextBudgetTokens = Number.isFinite(Number(raw.colabContextBudgetTokens))
    ? Math.max(64, Math.min(2048, Math.floor(Number(raw.colabContextBudgetTokens))))
    : DEFAULT_BRIDGE_CONFIG.colabContextBudgetTokens

  const acpMaxTurnsPerSession = Number.isFinite(Number(raw.acpMaxTurnsPerSession))
    ? Math.max(1, Math.min(20, Math.floor(Number(raw.acpMaxTurnsPerSession))))
    : DEFAULT_BRIDGE_CONFIG.acpMaxTurnsPerSession

  const agyDefaultThoughtLevel = ALLOWED_THOUGHT_LEVELS.has(raw.agyDefaultThoughtLevel)
    ? raw.agyDefaultThoughtLevel
    : DEFAULT_BRIDGE_CONFIG.agyDefaultThoughtLevel

  return {
    port,
    colabBaseUrl,
    colabApiKey: typeof raw.colabApiKey === 'string' ? raw.colabApiKey : '',
    colabModelAlias:
      typeof raw.colabModelAlias === 'string' && raw.colabModelAlias.trim()
        ? raw.colabModelAlias.trim()
        : DEFAULT_BRIDGE_CONFIG.colabModelAlias,
    colabContextBudgetTokens,
    colabSystemDirective:
      typeof raw.colabSystemDirective === 'string' ? raw.colabSystemDirective : '',
    translationRouteMode,
    localBaseUrl,
    localApiKey: typeof raw?.localApiKey === 'string' ? raw.localApiKey.trim() : '',
    localModelAlias: typeof raw?.localModelAlias === 'string' ? raw.localModelAlias.trim() : '',
    localRequestTimeoutMs,
    koharuLocalModel:
      typeof raw?.koharuLocalModel === 'string' ? raw.koharuLocalModel.trim() : '',
    koharuLocalQuantization:
      typeof raw?.koharuLocalQuantization === 'string' ? raw.koharuLocalQuantization.trim() : '',
    agyDefaultModel:
      typeof raw.agyDefaultModel === 'string' && raw.agyDefaultModel.trim()
        ? raw.agyDefaultModel.trim()
        : DEFAULT_BRIDGE_CONFIG.agyDefaultModel,
    agyDefaultThoughtLevel,
    acpMaxTurnsPerSession,
  }
}

export async function loadBridgeConfig(configPath) {
  const targetPath = resolveBridgeConfigPath(configPath)
  try {
    const rawText = await fs.readFile(targetPath, 'utf8')
    const parsed = JSON.parse(rawText)
    return normalizeConfig(parsed && typeof parsed === 'object' ? parsed : {}, { strictUrls: false })
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return normalizeConfig({}, { strictUrls: false })
    }
    throw err
  }
}

export async function saveBridgeConfig(patch, configPath) {
  const targetPath = resolveBridgeConfigPath(configPath)
  let current
  try {
    current = await loadBridgeConfig(targetPath)
  } catch {
    current = normalizeConfig({}, { strictUrls: false })
  }
  const merged = normalizeConfig({ ...current, ...(patch ?? {}) }, { strictUrls: true })
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  await fs.writeFile(targetPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  return merged
}
