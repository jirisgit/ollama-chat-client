import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import https from 'node:https'
import { currentOllama, normalizeUrl, saveOllamaUrl } from './config.ts'
import { dismissDownload, listDownloads, startDownload } from './downloads.ts'
import { LibraryError, listVariants, searchLibrary } from './library.ts'
import { listFolders, listTasks, makeFolder, previewFolder, removeTask, startTask, stopTask, taskDetails, taskInput } from './runs.ts'
import { dockerStatus, findServers, testOllama } from './setup.ts'
import { applyTask, undoTask } from './task.ts'
import type { SetupStatus } from '../shared/setup-types.ts'

/** The parts of Ollama's API that are passed on. Downloads have their own route below, and deleting models has none. */
const FORWARDED = new Set(['GET /api/tags', 'GET /api/version', 'POST /api/chat'])

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

const hostname = (host = '') => host.replace(/:\d+$/, '').toLowerCase()

export const hasLocalName = (req: IncomingMessage) => LOCAL_NAMES.has(hostname(req.headers.host))

/** Opened on this computer, and not through another web site that points its name at this computer. */
const isLocal = (req: IncomingMessage) =>
  /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(req.socket.remoteAddress ?? '') && hasLocalName(req)

/** Other web sites open in the same browser may not use this server. */
function isOwnPage(req: IncomingMessage) {
  const { origin, host } = req.headers
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  return !origin || origin === `http://${host}` || origin === `https://${host}`
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readJson(req: IncomingMessage, max = 10_000) {
  // A page on another site can't send this type without asking first.
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Expected JSON')
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > max) throw new Error('Request too large')
  }
  return JSON.parse(body) as Record<string, unknown>
}

function forward(req: IncomingMessage, res: ServerResponse, route: string) {
  const { url } = currentOllama()
  const target = new URL(route, url)
  const lib = target.protocol === 'https:' ? https : http
  const type = req.headers['content-type']
  const upstream = lib.request(target, { method: req.method, headers: type ? { 'Content-Type': type } : {} }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, { 'Content-Type': answer.headers['content-type'] ?? 'application/json', 'Cache-Control': 'no-store' })
    answer.pipe(res)
    answer.on('error', () => res.destroy())
  })
  upstream.on('error', () => {
    if (res.headersSent) res.destroy()
    else send(res, 502, { error: `Can't reach Ollama at ${url}` })
  })
  // Stopping an answer in the browser must also stop the model.
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}

async function setup(req: IncomingMessage, res: ServerResponse, action: string, query: URLSearchParams) {
  if (!isLocal(req)) return send(res, 403, { error: 'Setup is only available on the computer that runs this app' })
  const call = `${req.method} ${action}`
  if (call === 'GET status') {
    const { url, source } = currentOllama()
    const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
    return send(res, 200, { url, canChange: source !== 'environment', platform } satisfies SetupStatus)
  }
  if (call === 'GET docker') return send(res, 200, await dockerStatus())
  if (call === 'GET servers') return send(res, 200, await findServers())
  if (call === 'GET search' || call === 'GET variants') {
    try {
      return send(res, 200, call === 'GET search'
        ? await searchLibrary(query.get('q') ?? '', query.get('ability') ?? '')
        : await listVariants(query.get('model') ?? ''))
    } catch (e) {
      if (e instanceof LibraryError) return send(res, 502, { error: e.message })
      throw e
    }
  }
  if (call === 'GET downloads') return send(res, 200, listDownloads())
  if (call === 'POST download' || call === 'POST dismiss') {
    try {
      const name = String((await readJson(req)).name ?? '')
      if (call === 'POST download') startDownload(name)
      else dismissDownload(name)
    } catch (e) {
      return send(res, 400, { error: (e as Error).message })
    }
    return send(res, 200, listDownloads())
  }
  if (call === 'POST connect') {
    let url: string
    try {
      url = normalizeUrl(String((await readJson(req)).url ?? ''))
    } catch (e) {
      return send(res, 400, { error: (e as Error).message })
    }
    const status = await testOllama(url)
    if (status.ok) {
      if (currentOllama().source === 'environment' && currentOllama().url !== url)
        return send(res, 409, { error: 'The OLLAMA_URL environment variable sets the address. Remove it to change the address here.' })
      if (currentOllama().url !== url) saveOllamaUrl(url)
    }
    return send(res, 200, status)
  }
  return send(res, 404, { error: 'Not found' })
}

/** Starts and shows tasks. These can read and write project folders, so they are only for this computer, like the setup. */
async function agent(req: IncomingMessage, res: ServerResponse, action: string, query: URLSearchParams) {
  if (!isLocal(req)) return send(res, 403, { error: 'Projects are only available on the computer that runs this app' })
  const call = `${req.method} ${action}`
  const id = async () => String((await readJson(req)).id ?? '')
  const answer = async (): Promise<unknown> => {
    if (call === 'GET tasks') return listTasks()
    if (call === 'GET task') return taskDetails(query.get('id') ?? '', Math.max(0, Number(query.get('after')) || 0))
    if (call === 'GET preview') return previewFolder(query.get('folder') ?? '', query.getAll('include'))
    if (call === 'GET folders') return listFolders(query.get('path') ?? '')
    if (call === 'POST folder') {
      const body = await readJson(req)
      return { path: await makeFolder(String(body.parent ?? ''), String(body.name ?? '')) }
    }
    if (call === 'POST run') return { id: await startTask(taskInput(await readJson(req, 200_000))) }
    if (call === 'POST stop') return stopTask(await id()), {}
    if (call === 'POST apply') {
      const body = await readJson(req)
      return await applyTask(String(body.id ?? ''), body.anyway === true), {}
    }
    if (call === 'POST undo') return await undoTask(await id()), {}
    if (call === 'POST remove') return await removeTask(await id()), {}
  }
  try {
    const data = await answer()
    return data ? send(res, 200, data) : send(res, 404, { error: 'Not found' })
  } catch (e) {
    return send(res, 400, { error: (e as Error).message })
  }
}

const AREAS = { setup, agent }

/** Answers /ollama, /setup and /agent. Returns false for everything else, which is then up to the caller. */
export function handleApi(req: IncomingMessage, res: ServerResponse): boolean {
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost')
  const [, area, ...rest] = pathname.split('/')
  if (area !== 'ollama' && area !== 'setup' && area !== 'agent') return false
  if (!isOwnPage(req)) {
    send(res, 403, { error: 'Requests from other web sites are not allowed' })
    return true
  }
  const route = `/${rest.join('/')}`
  if (area !== 'ollama') AREAS[area](req, res, rest.join('/'), searchParams).catch((e: Error) => (res.headersSent ? res.destroy() : send(res, 500, { error: e.message })))
  else if (FORWARDED.has(`${req.method} ${route}`)) forward(req, res, route)
  else send(res, 404, { error: 'This part of the Ollama API is not available here' })
  return true
}
