import { createGenericJsonConnector } from './connectors/generic-json'
import { MANGADEX_BASE_URL, MANGADEX_SOURCE_ID, createMangaDexConnector } from './connectors/mangadex'
import { isLoopbackUrl, validateSourceUrl } from './security'
import {
  SourceError,
  isSourceError,
  type AddCustomSourceInput,
  type CustomSourceConfig,
  type SourceConnector,
  type SourceDescriptor,
  type SourceKind,
  type SourceManga,
} from './types'

export const CUSTOM_SOURCES_STORAGE_KEY = 'koharu_custom_sources_v1'
export const MANGADEX_PROXY_STORAGE_KEY = 'koharu_mangadex_proxy_v1'

interface RegisteredSourceEntry {
  connector: SourceConnector
  descriptor: SourceDescriptor
  normalizedBaseUrl: string
}

function normalizeBaseUrl(rawUrl: string, allowLocalhost?: boolean): string {
  const parsed = validateSourceUrl(rawUrl, { allowLocalhost })
  return parsed.toString().replace(/\/+$/, '')
}

function slugifySourceId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'custom-source'
}

function isValidCustomSourceConfig(candidate: unknown): candidate is CustomSourceConfig {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    !record.id.trim() ||
    typeof record.name !== 'string' ||
    !record.name.trim() ||
    typeof record.baseUrl !== 'string' ||
    !record.baseUrl.trim() ||
    record.kind !== 'generic-json'
  ) {
    return false
  }
  const allowLocalhost = typeof record.allowLocalhost === 'boolean' ? record.allowLocalhost : false
  try {
    validateSourceUrl(record.baseUrl, { allowLocalhost, sourceId: record.id })
    return true
  } catch {
    return false
  }
}

export function loadCustomSourceConfigs(): CustomSourceConfig[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(CUSTOM_SOURCES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidCustomSourceConfig).map((item) => ({
      id: item.id.trim(),
      name: item.name.trim(),
      baseUrl: normalizeBaseUrl(item.baseUrl, item.allowLocalhost),
      kind: 'generic-json' as const,
      allowLocalhost: item.allowLocalhost === true ? true : undefined,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString(),
    }))
  } catch {
    return []
  }
}

export function saveCustomSourceConfigs(configs: readonly CustomSourceConfig[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CUSTOM_SOURCES_STORAGE_KEY, JSON.stringify(configs))
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function loadMangaDexProxyUrl(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(MANGADEX_PROXY_STORAGE_KEY)?.trim()
    if (!raw) return null
    const allowLocalhost = isLoopbackUrl(raw)
    return validateSourceUrl(raw, { allowLocalhost, sourceId: MANGADEX_SOURCE_ID })
      .toString()
      .replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function saveMangaDexProxyUrl(proxyUrl: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!proxyUrl) {
      window.localStorage.removeItem(MANGADEX_PROXY_STORAGE_KEY)
    } else {
      window.localStorage.setItem(MANGADEX_PROXY_STORAGE_KEY, proxyUrl)
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export interface SourceRegistryOptions {
  persist?: boolean
}

export class SourceRegistry {
  private readonly entries = new Map<string, RegisteredSourceEntry>()
  private readonly listeners = new Set<() => void>()
  private readonly persist: boolean
  private mangaDexProxyUrl: string | null = null

  constructor(options?: SourceRegistryOptions) {
    this.persist = options?.persist !== false

    const savedProxy = this.persist ? loadMangaDexProxyUrl() : null
    this.mangaDexProxyUrl = savedProxy
    const mangaDex = createMangaDexConnector(
      savedProxy
        ? { baseUrl: savedProxy, allowLocalhost: isLoopbackUrl(savedProxy) }
        : undefined,
    )
    this.registerConnector(mangaDex, {
      builtIn: true,
      kind: 'mangadex',
      allowLocalhost: savedProxy ? isLoopbackUrl(savedProxy) : undefined,
    })

    if (this.persist) {
      for (const config of loadCustomSourceConfigs()) {
        if (this.entries.has(config.id)) continue
        try {
          const connector = createGenericJsonConnector({
            id: config.id,
            name: config.name,
            baseUrl: config.baseUrl,
            allowLocalhost: config.allowLocalhost,
          })
          this.entries.set(config.id, {
            connector,
            descriptor: {
              id: config.id,
              name: config.name,
              baseUrl: connector.baseUrl,
              capabilities: connector.capabilities,
              builtIn: false,
              kind: 'generic-json',
              allowLocalhost: config.allowLocalhost,
            },
            normalizedBaseUrl: normalizeBaseUrl(connector.baseUrl, config.allowLocalhost),
          })
        } catch {
          // Skip invalid persisted source entries
        }
      }
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  private persistCustomConfigs(): void {
    if (!this.persist) return
    const configs: CustomSourceConfig[] = []
    for (const entry of this.entries.values()) {
      if (!entry.descriptor.builtIn && entry.descriptor.kind === 'generic-json') {
        configs.push({
          id: entry.descriptor.id,
          name: entry.descriptor.name,
          baseUrl: entry.descriptor.baseUrl,
          kind: 'generic-json',
          allowLocalhost: entry.descriptor.allowLocalhost,
          createdAt: new Date().toISOString(),
        })
      }
    }
    saveCustomSourceConfigs(configs)
  }

  listConnectors(): SourceConnector[] {
    return Array.from(this.entries.values(), (entry) => entry.connector)
  }

  listDescriptors(): SourceDescriptor[] {
    return Array.from(this.entries.values(), (entry) => entry.descriptor)
  }

  findConnector(id: string): SourceConnector | undefined {
    return this.entries.get(id)?.connector
  }

  getConnector(id: string): SourceConnector {
    const connector = this.entries.get(id)?.connector
    if (!connector) {
      throw new SourceError('SOURCE_NOT_FOUND', `Source "${id}" is not registered.`, {
        sourceId: id,
      })
    }
    return connector
  }

  registerConnector(
    connector: SourceConnector,
    meta?: { builtIn?: boolean; kind?: SourceKind; allowLocalhost?: boolean },
  ): void {
    if (this.entries.has(connector.id)) {
      throw new SourceError('DUPLICATE_SOURCE', `Source ID "${connector.id}" is already registered.`, {
        sourceId: connector.id,
      })
    }
    const normalizedBaseUrl = connector.baseUrl.trim().replace(/\/+$/, '')
    this.entries.set(connector.id, {
      connector,
      descriptor: {
        id: connector.id,
        name: connector.name,
        baseUrl: normalizedBaseUrl,
        capabilities: connector.capabilities,
        builtIn: meta?.builtIn ?? false,
        kind: meta?.kind ?? 'generic-json',
        allowLocalhost: meta?.allowLocalhost,
      },
      normalizedBaseUrl,
    })
    this.notify()
  }

  getMangaDexProxyUrl(): string | null {
    return this.mangaDexProxyUrl
  }

  setMangaDexProxyUrl(proxyUrl: string | null): SourceConnector {
    const trimmed = proxyUrl?.trim() ?? ''
    if (!trimmed) {
      this.mangaDexProxyUrl = null
      if (this.persist) saveMangaDexProxyUrl(null)
      const defaultConnector = createMangaDexConnector()
      this.entries.set(MANGADEX_SOURCE_ID, {
        connector: defaultConnector,
        descriptor: {
          id: defaultConnector.id,
          name: defaultConnector.name,
          baseUrl: defaultConnector.baseUrl,
          capabilities: defaultConnector.capabilities,
          builtIn: true,
          kind: 'mangadex',
        },
        normalizedBaseUrl: MANGADEX_BASE_URL,
      })
      this.notify()
      return defaultConnector
    }

    const allowLocalhost = isLoopbackUrl(trimmed)
    const normalized = normalizeBaseUrl(trimmed, allowLocalhost)
    const connector = createMangaDexConnector({
      baseUrl: normalized,
      allowLocalhost,
    })
    this.mangaDexProxyUrl = normalized
    if (this.persist) saveMangaDexProxyUrl(normalized)
    this.entries.set(MANGADEX_SOURCE_ID, {
      connector,
      descriptor: {
        id: connector.id,
        name: connector.name,
        baseUrl: connector.baseUrl,
        capabilities: connector.capabilities,
        builtIn: true,
        kind: 'mangadex',
        allowLocalhost: allowLocalhost ? true : undefined,
      },
      normalizedBaseUrl: normalized,
    })
    this.notify()
    return connector
  }

  async addCustomSource(input: AddCustomSourceInput): Promise<SourceConnector> {
    const trimmedName = input.name.trim()
    if (!trimmedName) {
      throw new SourceError('INVALID_URL', 'Source name must not be empty.')
    }

    const explicitId = input.id?.trim().toLowerCase()
    let derivedId = explicitId || slugifySourceId(trimmedName)
    if (!derivedId) {
      throw new SourceError('INVALID_URL', 'Source ID must not be empty.')
    }

    if (explicitId && this.entries.has(explicitId)) {
      throw new SourceError('DUPLICATE_SOURCE', `Source "${explicitId}" is already registered.`, {
        sourceId: explicitId,
      })
    }

    const allowLocalhost = input.allowLocalhost === true
    const normalizedBaseUrl = normalizeBaseUrl(input.baseUrl, allowLocalhost)

    for (const existing of this.entries.values()) {
      if (existing.normalizedBaseUrl.toLowerCase() === normalizedBaseUrl.toLowerCase()) {
        throw new SourceError(
          'DUPLICATE_SOURCE',
          `A source with base URL "${normalizedBaseUrl}" is already registered.`,
          { sourceId: derivedId },
        )
      }
    }

    if (!explicitId && this.entries.has(derivedId)) {
      const baseSlug = derivedId
      let suffix = 2
      while (this.entries.has(`${baseSlug}-${suffix}`)) {
        suffix += 1
      }
      derivedId = `${baseSlug}-${suffix}`
    }

    const connector = createGenericJsonConnector({
      id: derivedId,
      name: trimmedName,
      baseUrl: normalizedBaseUrl,
      allowLocalhost,
    })

    if (input.verifyReachable !== false) {
      let initialCatalog: SourceManga[]
      try {
        initialCatalog = await connector.listPopular(input.signal)
      } catch (error) {
        if (isSourceError(error)) {
          throw error
        }
        const detail = error instanceof Error ? error.message : String(error)
        throw new SourceError(
          'SOURCE_UNREACHABLE',
          `Custom source "${trimmedName}" is unreachable: ${detail}`,
          { sourceId: derivedId, cause: error },
        )
      }
      input.onCatalogLoaded?.(initialCatalog)
    }

    this.entries.set(derivedId, {
      connector,
      descriptor: {
        id: derivedId,
        name: trimmedName,
        baseUrl: connector.baseUrl,
        capabilities: connector.capabilities,
        builtIn: false,
        kind: 'generic-json',
        allowLocalhost: allowLocalhost ? true : undefined,
      },
      normalizedBaseUrl,
    })

    this.persistCustomConfigs()
    this.notify()
    return connector
  }

  removeCustomSource(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry || entry.descriptor.builtIn) {
      return false
    }
    this.entries.delete(id)
    this.persistCustomConfigs()
    this.notify()
    return true
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

let defaultRegistry: SourceRegistry | null = null

export function resetDefaultSourceRegistry(): void {
  defaultRegistry = null
}

export function createSourceRegistry(options?: SourceRegistryOptions): SourceRegistry {
  return new SourceRegistry(options)
}

export function getDefaultSourceRegistry(): SourceRegistry {
  if (!defaultRegistry) {
    defaultRegistry = new SourceRegistry({ persist: true })
  }
  return defaultRegistry
}
