import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseEnv } from 'node:util'

/** Everything the agent stores lives here, outside any project. */
export const DATA_DIR = process.env.AGENT_DATA_DIR || path.join(homedir(), '.ollama-agent')

const ENV_FILE = process.env.APP_ENV_FILE || path.join(import.meta.dirname, '..', '.env')
const DEFAULT_URL = 'http://127.0.0.1:11434'

/** Where the address was found. Only `file` and below can be changed in the app. */
export type Source = 'environment' | 'file' | 'OLLAMA_HOST' | 'default'

/** Accepts what people type: a name, an address with or without port, or a full URL. */
export function normalizeUrl(raw: string) {
  const text = raw.trim()
  let url: URL
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `http://${text}`)
  } catch {
    throw new Error('This is not a valid address. Example: http://192.168.1.20:11434')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The address must start with http:// or https://')
  if (url.username || url.password) throw new Error('The address must not contain a user name or password')
  // On the server, OLLAMA_HOST=0.0.0.0 means "listen everywhere". It is not an address to connect to.
  if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = '127.0.0.1'
  const explicitPort = /:\d+\/?$/.test(text.replace(/^[a-z][a-z\d+.-]*:\/\//i, '').split(/[/?#]/)[0])
  if (!url.port && url.protocol === 'http:' && !explicitPort) url.port = '11434'
  return url.origin
}

const readEnvFile = () => {
  try {
    return fs.readFileSync(ENV_FILE, 'utf8')
  } catch {
    return ''
  }
}

/** Read each time, so a change in the app or in .env works without a restart. */
export function currentOllama(): { url: string; source: Source } {
  const candidates: [Source, string | undefined][] = [
    ['environment', process.env.OLLAMA_URL],
    ['file', parseEnv(readEnvFile()).OLLAMA_URL],
    ['OLLAMA_HOST', process.env.OLLAMA_HOST],
  ]
  for (const [source, value] of candidates) {
    if (!value?.trim()) continue
    try {
      return { url: normalizeUrl(value), source }
    } catch {
      // An unusable value is treated as not set, so the app can still start and show the setup.
    }
  }
  return { url: DEFAULT_URL, source: 'default' }
}

/** Saves the address to .env, which git ignores. Other lines stay as they are. */
export function saveOllamaUrl(raw: string) {
  const line = `OLLAMA_URL=${normalizeUrl(raw)}`
  const lines = readEnvFile().split(/\r?\n/).filter((l) => !/^\s*(export\s+)?OLLAMA_URL\s*=/.test(l))
  while (lines.at(-1) === '') lines.pop()
  fs.writeFileSync(ENV_FILE, [...lines, line, ''].join('\n'))
}
