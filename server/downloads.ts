import { currentOllama } from './config.ts'
import { Ollama } from './ollama.ts'
import type { Download } from '../shared/setup-types.ts'

/** Downloads belong to this server and not to a page, so they go on when the page is closed. */
const downloads = new Map<string, { info: Download; stop: AbortController }>()

export const listDownloads = (): Download[] => [...downloads.values()].map((d) => d.info)

export function startDownload(raw: string) {
  // People paste the whole command from the web site.
  const name = raw.trim().replace(/^ollama\s+(pull|run)\s+/i, '')
  if (name.length > 200 || !/^[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)*(:\w[\w.-]*)?$/i.test(name)) throw new Error('This is not a model name. Example: qwen3:4b')
  if (downloads.get(name)?.info.state === 'running') return
  const stop = new AbortController()
  const info: Download = { name, state: 'running', step: 'starting', completed: 0, total: 0 }
  // Deleted first, so a repeated download moves to the end of the list.
  downloads.delete(name)
  downloads.set(name, { info, stop })
  new Ollama(currentOllama().url)
    .pull(name, stop.signal, (step, completed, total) => Object.assign(info, { step, completed, total }))
    .then(
      () => (info.state = 'done'),
      (e: Error) => {
        info.state = stop.signal.aborted ? 'stopped' : 'failed'
        if (info.state === 'failed') info.error = /file does not exist/.test(e.message) ? 'There is no model with this name and version' : e.message
      },
    )
}

/** Stops a running download, or removes a finished one from the list. */
export function dismissDownload(name: string) {
  const download = downloads.get(name)
  if (download?.info.state === 'running') download.stop.abort()
  else downloads.delete(name)
}
