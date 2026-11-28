import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, vi } from 'vitest'

import {
  DEFAULT_AGY_BRIDGE_ORIGIN,
  resetAgyHostRelayForTest,
} from '@/lib/agy-host-relay'
import { queryClient } from '@/lib/queries'
import { CUSTOM_SOURCES_STORAGE_KEY, localProjectBackend, resetDefaultSourceRegistry } from '@/lib/sources'
import {
  APPROVED_LAYERS_STORAGE_KEY,
  DEFAULT_ADJACENT_PREVIEW_SETTINGS,
  DEFAULT_TYPOGRAPHY_PRESETS,
  PROOFREAD_AUTOFIT_STORAGE_KEY,
  defaultShortcuts,
  useKoharuStore,
} from '@/lib/store'
import { clearTranslationMemoryCacheForTest } from '@/lib/translation-memory'

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  const { createInstance } = await import('i18next')
  const { default: translations } = await import('@/public/locales/en-US/translation.json')
  const i18n = createInstance()
  await i18n.init({
    resources: { 'en-US': { translation: translations } },
    lng: 'en-US',
    fallbackLng: 'en-US',
    interpolation: { escapeValue: false },
  })
  const boundT = i18n.t.bind(i18n)
  const mockUseTranslation = () => ({ t: boundT, i18n })

  return {
    ...actual,
    useTranslation: mockUseTranslation,
    initReactI18next: { type: '3rdParty', init: () => undefined },
    I18nextProvider: ({ children }: { children: React.ReactNode }) => children,
  }
})

vi.mock('@tauri-apps/api/window', () => {
  const window = {
    close: vi.fn(async () => undefined),
    isMaximized: vi.fn(async () => false),
    minimize: vi.fn(async () => undefined),
    onResized: vi.fn(async () => () => undefined),
    startResizeDragging: vi.fn(async () => undefined),
    toggleMaximize: vi.fn(async () => undefined),
  }
  return { getCurrentWindow: () => window }
})

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

Object.defineProperty(globalThis, 'ResizeObserver', { value: Observer, writable: true })
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  })),
})
Element.prototype.scrollIntoView = vi.fn()
const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function (this: Element) {
  if (this.hasAttribute?.('data-separator')) {
    return new DOMRect(500, 100, 1, 600)
  }
  return originalGetBoundingClientRect.call(this)
}
Element.prototype.setPointerCapture = vi.fn()
Element.prototype.hasPointerCapture = vi.fn(() => true)
Element.prototype.releasePointerCapture = vi.fn()
Element.prototype.getAnimations = vi.fn(() => [])
Object.defineProperty(URL, 'createObjectURL', {
  value: vi.fn(() => 'blob:koharu-thumbnail'),
  writable: true,
})
Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), writable: true })

const nativeTestFetch = globalThis.fetch
if (typeof nativeTestFetch === 'function') {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith(DEFAULT_AGY_BRIDGE_ORIGIN)) {
      return Promise.reject(new TypeError('AGY bridge offline in test'))
    }
    return nativeTestFetch(input, init)
  }) as typeof fetch
}

const initial = useKoharuStore.getState()
beforeEach(() => {
  resetAgyHostRelayForTest()
  localProjectBackend.reset()
  resetDefaultSourceRegistry()
  clearTranslationMemoryCacheForTest()
  try {
    window.localStorage.removeItem(CUSTOM_SOURCES_STORAGE_KEY)
    window.localStorage.removeItem(PROOFREAD_AUTOFIT_STORAGE_KEY)
    window.localStorage.removeItem(APPROVED_LAYERS_STORAGE_KEY)
  } catch {}
  queryClient.clear()
  useKoharuStore.setState({
    ...initial,
    initialized: false,
    preferences: null,
    translationModels: [],
    resources: null,
    jobs: {},
    downloads: {},
    camera: { zoom: 1, translation: [0, 0], fitted: true },
    canvasPage: null,
    canvasRevision: null,
    canvasGeneration: 0,
    canvasSize: [0, 0],
    fitCanvasRequest: 0,
    layerFrames: {},
    selectedLayers: [],
    selectedPages: [],
    tool: 'select',
    brush: { diameter: 48, color: '#FFFFFF' },
    inspector: 'copy',
    processingScope: 'selected-pages',
    processingStages: ['detection', 'ocr', 'translation', 'inpainting'],
    settingsOpen: false,
    addSourceOpen: false,
    shortcuts: defaultShortcuts,
    adjacentPreview: DEFAULT_ADJACENT_PREVIEW_SETTINGS,
    compareOriginal: false,
    copiedTypography: null,
    typographyPresets: DEFAULT_TYPOGRAPHY_PRESETS,
    workspaceMode: 'canvas',
    proofreadAutoFitOnEdit: true,
    tmReusedLayers: {},
    approvedTranslationLayers: {},
    chapterQaIssues: {},
    manualQaIssues: null,
    qaLastUpdatedSource: 'none',
  })
  useKoharuStore.getState().loadApprovedLayersForProject(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})
