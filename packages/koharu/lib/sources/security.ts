import { sanitizeErrorMessage } from '@/lib/translation'

import { SourceError, isSourceError } from './types'

export interface UrlValidationOptions {
  allowLocalhost?: boolean
  sourceId?: string
}

export interface FetchRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  headers?: Record<string, string>
  allowLocalhost?: boolean
  sourceId?: string
}

const DEFAULT_TIMEOUT_MS = 20_000

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.azure.internal',
  'metadata',
  'instance-data',
  'fd00:ec2::254',
])

export function redactUrl(rawUrl: string): string {
  const withoutCredentials = rawUrl
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1[REDACTED]@')
    .replace(
      /([?&](?:token|api_key|apikey|secret|password|auth|access_token|key)=)[^&\s#]+/gi,
      '$1[REDACTED]',
    )
  return sanitizeErrorMessage(withoutCredentials, 200)
}

function parseIpv4Octets(hostname: string): [number, number, number, number] | null {
  const parts = hostname.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    octets.push(value)
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!]
}

function extractIpv4FromMappedIpv6(normalizedHost: string): [number, number, number, number] | null {
  if (!normalizedHost.includes(':')) return null
  const lower = normalizedHost.toLowerCase()
  const dottedPrefix = '::ffff:'
  if (lower.startsWith(dottedPrefix)) {
    const tail = lower.slice(dottedPrefix.length)
    const dotted = parseIpv4Octets(tail)
    if (dotted) return dotted
    const hexParts = tail.split(':')
    if (hexParts.length === 2) {
      const high = Number.parseInt(hexParts[0]!, 16)
      const low = Number.parseInt(hexParts[1]!, 16)
      if (Number.isFinite(high) && Number.isFinite(low) && high <= 0xffff && low <= 0xffff) {
        return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
      }
    }
  }
  if (lower.startsWith('0:0:0:0:0:ffff:')) {
    const tail = lower.slice('0:0:0:0:0:ffff:'.length)
    const dotted = parseIpv4Octets(tail)
    if (dotted) return dotted
    const hexParts = tail.split(':')
    if (hexParts.length === 2) {
      const high = Number.parseInt(hexParts[0]!, 16)
      const low = Number.parseInt(hexParts[1]!, 16)
      if (Number.isFinite(high) && Number.isFinite(low) && high <= 0xffff && low <= 0xffff) {
        return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
      }
    }
  }
  return null
}

function isLoopbackIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 127
}

function isBlockedPrivateOrMetadataIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets
  if (a === 0) return true // 0.0.0.0/8 unspecified
  if (a === 10) return true // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 0 && octets[2] === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a >= 224) return true // multicast / reserved / broadcast
  return false
}

function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
  if (hostname === '::1' || hostname === '0:0:0:0:0:0:0:1') return true
  const ipv4 = parseIpv4Octets(hostname) ?? extractIpv4FromMappedIpv6(hostname)
  if (ipv4 && isLoopbackIpv4(ipv4)) return true
  return false
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim())
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    return Boolean(hostname) && isLoopbackHostname(hostname)
  } catch {
    return false
  }
}

function isUnconditionallyBlockedHostname(hostname: string): boolean {
  if (BLOCKED_METADATA_HOSTS.has(hostname)) return true
  if (
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localdomain')
  ) {
    return true
  }

  // Numeric/hex single-label IPv4 obfuscation if not normalized by URL parser
  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    return true
  }

  const ipv4 = parseIpv4Octets(hostname) ?? extractIpv4FromMappedIpv6(hostname)
  if (ipv4) {
    return isBlockedPrivateOrMetadataIpv4(ipv4)
  }

  if (hostname.includes(':')) {
    if (hostname === '::' || hostname === '0:0:0:0:0:0:0:0') return true
    const firstSegment = hostname.split(':')[0] ?? ''
    if (/^(?:fc|fd)[0-9a-f]{0,2}$/.test(firstSegment)) return true // fc00::/7 ULA
    if (/^fe[89ab][0-9a-f]?$/.test(firstSegment)) return true // fe80::/10 link-local
    if (hostname.startsWith('ff')) return true // ff00::/8 multicast
  }

  return false
}

export function validateSourceUrl(rawUrl: string, options?: UrlValidationOptions): URL {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new SourceError('INVALID_URL', 'Source URL must not be empty.', {
      sourceId: options?.sourceId,
    })
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (error) {
    throw new SourceError('INVALID_URL', `Invalid source URL: ${redactUrl(trimmed)}`, {
      sourceId: options?.sourceId,
      cause: error,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SourceError(
      'INVALID_URL',
      `Unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`,
      { sourceId: options?.sourceId },
    )
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new SourceError('INVALID_URL', 'Source URLs must not contain embedded credentials.', {
      sourceId: options?.sourceId,
    })
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!hostname) {
    throw new SourceError('INVALID_URL', 'Source URL is missing a hostname.', {
      sourceId: options?.sourceId,
    })
  }

  if (isUnconditionallyBlockedHostname(hostname)) {
    throw new SourceError(
      'SSRF_BLOCKED',
      `Blocked unsafe or private source host: ${hostname}`,
      { sourceId: options?.sourceId },
    )
  }

  if (isLoopbackHostname(hostname) && !options?.allowLocalhost) {
    throw new SourceError(
      'SSRF_BLOCKED',
      `Blocked loopback source host: ${hostname}`,
      { sourceId: options?.sourceId },
    )
  }

  return parsed
}

export function resolveAndValidateUrl(
  baseUrl: string,
  candidate: string,
  options?: UrlValidationOptions,
): string {
  const trimmed = candidate.trim()
  if (!trimmed) {
    throw new SourceError('INVALID_URL', 'URL must not be empty.', {
      sourceId: options?.sourceId,
    })
  }
  let resolved: URL
  try {
    resolved = new URL(trimmed, baseUrl)
  } catch (error) {
    throw new SourceError('INVALID_URL', `Invalid URL reference: ${redactUrl(trimmed)}`, {
      sourceId: options?.sourceId,
      cause: error,
    })
  }
  return validateSourceUrl(resolved.toString(), options).toString()
}

export function combineAbortSignals(
  external?: AbortSignal,
  timeoutMs?: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const onExternalAbort = () => {
    controller.abort()
  }

  if (external?.aborted) {
    controller.abort()
  } else if (external) {
    external.addEventListener('abort', onExternalAbort, { once: true })
  }

  if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
  }

  const cleanup = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (external) {
      external.removeEventListener('abort', onExternalAbort)
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup,
  }
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000)
  }
  const timestamp = Date.parse(trimmed)
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now())
  }
  return undefined
}

async function fetchChecked(url: string, options: FetchRequestOptions = {}): Promise<Response> {
  const validated = validateSourceUrl(url, {
    allowLocalhost: options.allowLocalhost,
    sourceId: options.sourceId,
  })

  if (options.signal?.aborted) {
    throw new SourceError('CANCELLED', 'Source request was cancelled.', {
      sourceId: options.sourceId,
    })
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const combined = combineAbortSignals(options.signal, timeoutMs)

  let response: Response
  try {
    response = await fetch(validated.toString(), {
      method: 'GET',
      headers: options.headers,
      signal: combined.signal,
    })
  } catch (error) {
    combined.cleanup()
    if (options.signal?.aborted) {
      throw new SourceError('CANCELLED', 'Source request was cancelled.', {
        sourceId: options.sourceId,
        cause: error,
      })
    }
    if (combined.didTimeout()) {
      throw new SourceError('TIMEOUT', `Source request timed out after ${timeoutMs}ms.`, {
        sourceId: options.sourceId,
        cause: error,
      })
    }
    const detail = error instanceof Error ? error.message : String(error)
    throw new SourceError(
      'SOURCE_UNREACHABLE',
      `Failed to reach source (${redactUrl(validated.toString())}): ${detail}`,
      { sourceId: options.sourceId, cause: error },
    )
  }

  combined.cleanup()

  if (response.url) {
    validateSourceUrl(response.url, {
      allowLocalhost: options.allowLocalhost,
      sourceId: options.sourceId,
    })
  }

  if (response.status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null)
    throw new SourceError('RATE_LIMITED', 'Source rate limit exceeded (HTTP 429).', {
      status: 429,
      sourceId: options.sourceId,
      retryAfterMs,
    })
  }

  if (!response.ok) {
    let body = ''
    try {
      body = await response.text()
    } catch {
      body = ''
    }
    const detail = body ? `: ${sanitizeErrorMessage(body, 160)}` : ''
    throw new SourceError(
      'HTTP_ERROR',
      `Source returned HTTP ${response.status}${detail}`,
      {
        status: response.status,
        sourceId: options.sourceId,
      },
    )
  }

  return response
}

export async function fetchJson<T>(url: string, options: FetchRequestOptions = {}): Promise<T> {
  const response = await fetchChecked(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...options.headers,
    },
  })

  try {
    return (await response.json()) as T
  } catch (error) {
    if (isSourceError(error)) throw error
    throw new SourceError('MALFORMED_RESPONSE', 'Source returned malformed JSON.', {
      sourceId: options.sourceId,
      cause: error,
    })
  }
}

export async function fetchBytes(
  url: string,
  options: FetchRequestOptions = {},
): Promise<Uint8Array> {
  const response = await fetchChecked(url, options)
  try {
    const buffer = await response.arrayBuffer()
    return new Uint8Array(buffer)
  } catch (error) {
    if (isSourceError(error)) throw error
    throw new SourceError('MALFORMED_RESPONSE', 'Failed to read image response bytes.', {
      sourceId: options.sourceId,
      cause: error,
    })
  }
}

export async function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new SourceError('CANCELLED', 'Operation was cancelled.')
  }
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new SourceError('CANCELLED', 'Operation was cancelled.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
