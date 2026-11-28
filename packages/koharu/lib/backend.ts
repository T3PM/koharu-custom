'use client'

import { commands } from '@koharu/bridge/protocol'
import type {
  PipelineConfig,
  Preferences,
  ProjectSummary,
  ProviderPreferences,
  StartupState,
  TypesettingConfig,
} from '@koharu/bridge/protocol'

import { localProjectBackend } from './sources/local-project'
import { receiveError, receivePreferences, receiveTranslationModels, useKoharuStore } from './store'

type Command<Args extends unknown[], Result> = (...args: Args) => Promise<Result>

let translationModelsRequest: Promise<void> | null = null
let translationModelsGeneration = 0
let preferencesWriteGeneration = 0
let preferencesWriteQueue: Promise<void> = Promise.resolve()
let browserPreferences: Preferences | null = null

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  )
}

export function defaultStartupState(): StartupState {
  return {
    preferences: {
      pipeline: {
        detection: { model: 'koharu-layout-rfdetr-seg-2xl' },
        ocr: { model: 'paddleocr-vl-1.6' },
        translation: {
          model: {
            provider: 'local',
            model: null,
            quantization: null,
            vision: false,
            reasoning: false,
          },
          generation: {
            temperature: null,
            top_k: null,
            top_p: null,
            min_p: null,
            max_tokens: null,
            repeat_penalty: null,
            frequency_penalty: null,
            presence_penalty: null,
            reasoning: null,
            vision: null,
          },
          target_language: 'en-US',
          instructions: null,
          enable_personas: true,
          enable_speaker_tagging: true,
          context_window_pages: 3,
          auto_guess_speakers: true,
        },
        inpainting: { model: 'lama' },
        processor: {},
        ocr_options: {},
        export_options: {},
        hardware_options: {},
      },
      providers: {
        entries: [],
      },
      typesetting: {
        font_families: [],
        font_size: 16,
        font_weight: 400,
      },
      languages: [
        { tag: 'en-US', name: 'English (US)' },
        { tag: 'ja-JP', name: 'Japanese' },
      ],
    },
    jobs: [],
    canvas: {
      page: null,
      revision: null,
      generation: 0,
      size: [0, 0],
      element_frames: [],
    },
  }
}

function getBrowserPreferencesSnapshot(): Preferences {
  return (
    browserPreferences ??
    useKoharuStore.getState().preferences ??
    defaultStartupState().preferences
  )
}

function isMissingTauriInternalsError(error: unknown): boolean {
  if (isTauriRuntime() || !(error instanceof TypeError)) return false
  return /__TAURI_INTERNALS__|invoke|transformCallback/i.test(error.message)
}

function mergeProjectLists(
  nativeProjects: readonly ProjectSummary[],
  localProjects: readonly ProjectSummary[],
): ProjectSummary[] {
  if (localProjects.length === 0) return [...nativeProjects]
  const seen = new Set<string>()
  const merged: ProjectSummary[] = []
  for (const project of [...nativeProjects, ...localProjects]) {
    if (seen.has(project.path)) continue
    seen.add(project.path)
    merged.push(project)
  }
  return merged
}

function invokeBrowserFallback<Args extends unknown[], Result>(
  command: Command<Args, Result>,
  args: Args,
): { handled: true; result: Result } | { handled: false } {
  const cmd: unknown = command
  if (cmd === commands.listProjects) {
    return { handled: true, result: localProjectBackend.listProjects() as Result }
  }
  if (cmd === commands.getProject) {
    return { handled: true, result: localProjectBackend.getProject() as Result }
  }
  if (cmd === commands.getPages) {
    return { handled: true, result: localProjectBackend.getPages() as Result }
  }
  if (cmd === commands.getPage) {
    return { handled: true, result: localProjectBackend.getPage() as Result }
  }
  if (cmd === commands.getPreferences) {
    return { handled: true, result: getBrowserPreferencesSnapshot() as Result }
  }
  if (cmd === commands.savePreferences) {
    const [pipeline, providers, typesetting] = args as unknown as [
      PipelineConfig,
      ProviderPreferences,
      TypesettingConfig,
    ]
    const current = getBrowserPreferencesSnapshot()
    const next: Preferences = {
      ...current,
      pipeline,
      providers,
      typesetting,
    }
    browserPreferences = next
    return { handled: true, result: next as Result }
  }
  if (cmd === commands.getTranslationModels) {
    return { handled: true, result: [] as Result }
  }
  if (cmd === commands.getFonts) {
    return { handled: true, result: [] as Result }
  }
  if (cmd === commands.getFontPreview) {
    return { handled: true, result: [] as Result }
  }
  if (cmd === commands.getTrashItems) {
    return { handled: true, result: [] as Result }
  }
  if (cmd === commands.getGlossary) {
    return { handled: true, result: localProjectBackend.getGlossary() as Result }
  }
  if (cmd === commands.lintGlossary) {
    return { handled: true, result: [] as Result }
  }
  if (cmd === commands.exportGlossary) {
    return {
      handled: true,
      result: JSON.stringify({ format: 'koharu-glossary', version: 1, entries: [] }) as Result,
    }
  }
  if (cmd === commands.getAgentStatus) {
    return {
      handled: true,
      result: {
        account: null,
        models: [],
        config: { model: null, reasoning: 'medium' },
        running: null,
      } as Result,
    }
  }
  return { handled: false }
}

/**
 * Executes a Koharu command against `localProjectBackend` when active, falling back
 * to Tauri IPC or browser-safe defaults without firing error toast notifications.
 */
export async function invoke<Args extends unknown[], Result>(
  command: Command<Args, Result>,
  ...args: Args
): Promise<Result> {
  const cmd: unknown = command
  if (cmd === commands.listProjects) {
    await localProjectBackend.hydrateFromStorage().catch(() => undefined)
    const localProjects = localProjectBackend.listProjects()
    try {
      const nativeProjects = (await command(...args)) as ProjectSummary[]
      return mergeProjectLists(nativeProjects, localProjects) as Result
    } catch (error) {
      if (isMissingTauriInternalsError(error)) {
        return localProjects as Result
      }
      throw error
    }
  }

  if (localProjectBackend.handlesCommand(command, args)) {
    return await localProjectBackend.invokeCommand<Result>(command, args)
  }

  if (
    cmd === commands.openProject &&
    typeof args[0] === 'string' &&
    !args[0].startsWith('local://')
  ) {
    localProjectBackend.clearActiveProject()
  } else if (
    isTauriRuntime() &&
    (cmd === commands.createProject || cmd === commands.importFolderAsProject)
  ) {
    localProjectBackend.clearActiveProject()
  }

  try {
    return await command(...args)
  } catch (error) {
    if (isMissingTauriInternalsError(error)) {
      const fallback = invokeBrowserFallback(command, args)
      if (fallback.handled) return fallback.result
      if (cmd === commands.process) {
        throw new Error(
          'OCR, detection, and inpainting require the Koharu desktop runtime.',
        )
      }
    }
    throw error
  }
}

export async function call<Args extends unknown[], Result>(
  command: Command<Args, Result>,
  ...args: Args
): Promise<Result> {
  try {
    return await invoke(command, ...args)
  } catch (error) {
    throw report(error)
  }
}

export function dispatch<Args extends unknown[], Result>(
  command: Command<Args, Result>,
  ...args: Args
): void {
  void call(command, ...args).catch(() => undefined)
}

export async function refreshPreferences(): Promise<void> {
  const generation = preferencesWriteGeneration
  await preferencesWriteQueue
  const preferences = await call(commands.getPreferences)
  if (generation === preferencesWriteGeneration) receivePreferences(preferences)
}

export function savePreferences(
  pipeline: PipelineConfig,
  providers: ProviderPreferences,
  typesetting: TypesettingConfig,
): Promise<Preferences> {
  preferencesWriteGeneration += 1
  const pending = preferencesWriteQueue
    .catch(() => undefined)
    .then(() => call(commands.savePreferences, pipeline, providers, typesetting))
  preferencesWriteQueue = pending.then(
    () => undefined,
    () => undefined,
  )
  return pending
}

export function refreshTranslationModels(force = false): Promise<void> {
  if (!force && translationModelsRequest) return translationModelsRequest

  const generation = ++translationModelsGeneration
  const request = call(commands.getTranslationModels)
    .then((models) => {
      if (generation === translationModelsGeneration) receiveTranslationModels(models)
    })
    .finally(() => {
      if (translationModelsRequest === request) translationModelsRequest = null
    })
  translationModelsRequest = request
  return request
}

function report(error: unknown): Error {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'The native application returned an unknown error.'
  receiveError(message)
  return error instanceof Error ? error : new Error(message)
}

export function reportError(error: unknown): Error {
  return report(error)
}

