import type { DockerStatus, Download, FoundServer, LibraryModel, OllamaStatus, SetupStatus, Variant } from '../../shared/setup-types'

async function ask<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(`/setup/${path}`, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => {
    throw new Error('No answer from the app\'s server. Is it still running?')
  })
  const data = await res.json().catch(() => undefined)
  if (!res.ok || !data) throw new Error(data?.error ?? 'The app\'s server gave no usable answer. Restart the app.')
  return data as T
}

/** Fails when the page is opened from another computer, which can't change the setup. */
export const getSetup = () => ask<SetupStatus>('status')
export const findServers = () => ask<FoundServer[]>('servers')
export const getDocker = () => ask<DockerStatus>('docker')
/** Tests the address and, if it works, saves it. */
export const connect = (url: string) => ask<OllamaStatus>('connect', { url })

/** Searches ollama.com. Without a text, its most popular models. */
export const searchModels = (text: string, ability = '') => ask<LibraryModel[]>(`search?${new URLSearchParams({ q: text, ability })}`)
export const getVariants = (model: string) => ask<Variant[]>(`variants?${new URLSearchParams({ model })}`)
export const getDownloads = () => ask<Download[]>('downloads')
export const startDownload = (name: string) => ask<Download[]>('download', { name })
/** Stops a running download, or clears a finished one. */
export const dismissDownload = (name: string) => ask<Download[]>('dismiss', { name })
