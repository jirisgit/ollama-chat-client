export type SetupModel = { name: string; size: number; tools: boolean; vision: boolean }

export type OllamaStatus =
  | { ok: true; url: string; version: string; models: SetupModel[] }
  | { ok: false; url: string; problem: 'refused' | 'name' | 'timeout' | 'not-ollama' | 'other' }

export type FoundServer = { url: string; label: string; models: number }

export type DockerStatus = { state: 'missing' | 'stopped' | 'windows-containers' } | { state: 'ready'; version: string }

export type SetupStatus = {
  url: string
  /** False when the OLLAMA_URL environment variable decides, which the app can't change. */
  canChange: boolean
  platform: 'windows' | 'mac' | 'linux'
}

/** A model on ollama.com. */
export type LibraryModel = {
  name: string
  description: string
  /** Such as tools, vision or thinking. */
  abilities: string[]
  sizes: string[]
  downloads: string
}

/** One downloadable version of a model. */
export type Variant = { name: string; size: string }

export type Download = {
  name: string
  state: 'running' | 'done' | 'stopped' | 'failed'
  /** What Ollama is doing, in its own words. */
  step: string
  completed: number
  total: number
  error?: string
}
