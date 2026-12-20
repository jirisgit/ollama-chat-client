import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

const dir = await fs.mkdtemp(path.join(tmpdir(), 'agent-http-'))
// Set before config.ts is loaded, so tests never touch the real settings.
process.env.APP_ENV_FILE = path.join(dir, '.env')
delete process.env.OLLAMA_URL
delete process.env.OLLAMA_HOST
const { currentOllama, normalizeUrl, saveOllamaUrl } = await import('./config.ts')
const { handleApi } = await import('./http.ts')

const listen = (handler: http.RequestListener) => new Promise<http.Server>((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server))
})
const port = (s: http.Server) => (s.address() as AddressInfo).port

let seen: { url?: string; headers: http.IncomingHttpHeaders; body: string }[] = []
let closedEarly = false
let pullStopped = false
let ollama: http.Server
let other: http.Server
let app: http.Server
before(async () => {
  ollama = await listen((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body })
      if (req.url === '/api/version') return res.end('{"version":"1.2.3"}')
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [
        { name: 'b', size: 2, capabilities: ['completion', 'tools'] }, { name: 'a', size: 1, capabilities: ['completion', 'vision'] }, { name: 'e', size: 1, capabilities: ['embedding'] },
      ] }))
      if (req.url === '/api/pull') {
        const { model } = JSON.parse(body)
        res.write('{"status":"pulling manifest"}\n')
        if (model === 'missing') return res.end('{"error":"pull model manifest: file does not exist"}\n')
        res.write('{"status":"pulling a","digest":"a","total":100,"completed":100}\n{"status":"pulling b","digest":"b","total":300,"completed":50}\n')
        if (model === 'cut-off') return res.end()
        if (model === 'slow') return void res.on('close', () => (pullStopped = true))
        return res.end('{"status":"pulling b","digest":"b","total":300,"completed":300}\n{"status":"success"}\n')
      }
      res.write('{"message":{"content":"hi"}}\n')
      if (!body.includes('endless')) return res.end('{"done":true}\n')
      res.on('close', () => (closedEarly = true))
    })
  })
  other = await listen((_req, res) => res.end('<html>a router</html>'))
  app = await listen((req, res) => {
    if (!handleApi(req, res)) res.end('page')
  })
})
after(async () => {
  for (const s of [ollama, other, app]) s.close()
  await fs.rm(dir, { recursive: true, force: true })
})
beforeEach(async () => {
  seen = []
  await fs.rm(process.env.APP_ENV_FILE!, { force: true })
})

function call(method: string, route: string, { headers = {}, body }: { headers?: http.OutgoingHttpHeaders; body?: string } = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = http.request({ port: port(app), host: '127.0.0.1', method, path: route, headers }, (res) => {
      let text = ''
      res.on('data', (d) => (text += d))
      res.on('end', () => resolve({ status: res.statusCode!, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
const json = { 'Content-Type': 'application/json' }
const connect = (url: string) => call('POST', '/setup/connect', { headers: json, body: JSON.stringify({ url }) })

test('addresses are understood the way people type them', () => {
  for (const [typed, url] of [
    ['pc', 'http://pc:11434'], [' 192.168.1.20 ', 'http://192.168.1.20:11434'], ['pc:9000', 'http://pc:9000'], ['http://pc:80', 'http://pc'],
    ['http://pc/api/', 'http://pc:11434'], ['https://pc.example.com', 'https://pc.example.com'], ['0.0.0.0', 'http://127.0.0.1:11434'], ['[::1]', 'http://[::1]:11434'],
  ]) assert.equal(normalizeUrl(typed), url, typed)
  for (const bad of ['', 'ftp://pc', 'http://me:pw@pc', 'http://', 'a b']) assert.throws(() => normalizeUrl(bad), bad)
})

test('saving keeps the other lines, and real environment variables win', async () => {
  await fs.writeFile(process.env.APP_ENV_FILE!, '# mine\nOTHER=1\nOLLAMA_URL=http://old\n')
  assert.deepEqual(currentOllama(), { url: 'http://old:11434', source: 'file' })
  saveOllamaUrl('new')
  assert.equal(await fs.readFile(process.env.APP_ENV_FILE!, 'utf8'), '# mine\nOTHER=1\nOLLAMA_URL=http://new:11434\n')
  process.env.OLLAMA_URL = 'http://env'
  assert.equal(currentOllama().source, 'environment')
  assert.equal(JSON.parse((await call('GET', '/setup/status')).text).canChange, false)
  assert.equal((await connect(`127.0.0.1:${port(ollama)}`)).status, 409)
  delete process.env.OLLAMA_URL
})

test('connecting saves only an address that works', async () => {
  const good = `http://127.0.0.1:${port(ollama)}`
  const { text } = await connect(good)
  const { models, ...rest } = JSON.parse(text)
  assert.deepEqual(rest, { ok: true, url: good, version: '1.2.3' })
  assert.deepEqual(models.map((m: { name: string; tools: boolean }) => [m.name, m.tools]), [['a', false], ['b', true]])
  assert.equal(currentOllama().url, good)
  assert.equal(JSON.parse((await connect(`127.0.0.1:${port(other)}`)).text).problem, 'not-ollama')
  const closed = await listen(() => {})
  const closedPort = port(closed)
  await new Promise((resolve) => closed.close(resolve))
  assert.equal(JSON.parse((await connect(`127.0.0.1:${closedPort}`)).text).problem, 'refused')
  assert.equal(JSON.parse((await connect('no-such-host.invalid')).text).problem, 'name')
  assert.equal((await connect('ftp://x')).status, 400)
  assert.equal(currentOllama().url, good)
})

test('chat requests are forwarded, without the headers of the browser', async () => {
  saveOllamaUrl(`127.0.0.1:${port(ollama)}`)
  const host = `localhost:${port(app)}`
  const { status, text } = await call('POST', '/ollama/api/chat', { headers: { ...json, Host: host, Origin: `http://${host}`, Cookie: 'a=b' }, body: '{"x":1}' })
  assert.deepEqual([status, text], [200, '{"message":{"content":"hi"}}\n{"done":true}\n'])
  assert.deepEqual([seen[0].url, seen[0].body, seen[0].headers.origin, seen[0].headers.cookie], ['/api/chat', '{"x":1}', undefined, undefined])
})

test('only the needed parts of Ollama can be reached, and only by this app', async () => {
  saveOllamaUrl(`127.0.0.1:${port(ollama)}`)
  for (const [method, route] of [['DELETE', '/ollama/api/delete'], ['POST', '/ollama/api/pull'], ['GET', '/ollama/api/../api/ps'], ['POST', '/ollama/api/tags']])
    assert.equal((await call(method, route)).status, 404, route)
  for (const headers of [{ Origin: 'http://evil.example' }, { Origin: 'http://localhost:1' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { Origin: 'null' }]) {
    assert.equal((await call('POST', '/ollama/api/chat', { headers, body: '{}' })).status, 403)
    assert.equal((await call('GET', '/setup/status', { headers })).status, 403)
  }
  assert.equal((await call('GET', '/setup/status', { headers: { Host: 'evil.example' } })).status, 403, 'a name pointed at this computer')
  assert.equal((await call('POST', '/setup/connect', { headers: { 'Content-Type': 'text/plain' }, body: '{"url":"x"}' })).status, 400)
  assert.equal(seen.length, 0)
  assert.equal((await call('GET', '/other')).text, 'page')
})

test('an unreachable server gives a readable error', async () => {
  saveOllamaUrl('127.0.0.1:1')
  const { status, text } = await call('GET', '/ollama/api/tags')
  assert.deepEqual([status, JSON.parse(text)], [502, { error: 'Can\'t reach Ollama at http://127.0.0.1:1' }])
})

test('stopping an answer also stops the model', async () => {
  saveOllamaUrl(`127.0.0.1:${port(ollama)}`)
  await new Promise<void>((resolve) => {
    const req = http.request({ port: port(app), host: '127.0.0.1', method: 'POST', path: '/ollama/api/chat', headers: json }, (res) => {
      res.once('data', () => {
        req.destroy()
        resolve()
      })
    })
    req.on('error', () => {})
    req.end('{"endless":true}')
  })
  for (let i = 0; i < 50 && !closedEarly; i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(closedEarly)
})

test('downloads run on the server, can be stopped, and report what went wrong', async () => {
  saveOllamaUrl(`127.0.0.1:${port(ollama)}`)
  const post = (action: string, name: string) => call('POST', `/setup/${action}`, { headers: json, body: JSON.stringify({ name }) })
  const list = async () => JSON.parse((await call('GET', '/setup/downloads')).text) as { name: string; state: string; completed: number; total: number; error?: string }[]
  const until = async (name: string, ok: (d: { state: string; total: number }) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const d = (await list()).find((x) => x.name === name)
      if (d && ok(d)) return d
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error(`${name} did not get there: ${JSON.stringify(await list())}`)
  }
  await post('download', 'ollama pull good:1b')
  assert.deepEqual(await until('good:1b', (d) => d.state === 'done'), { name: 'good:1b', state: 'done', step: 'success', completed: 400, total: 400 })
  await post('download', 'missing')
  assert.match((await until('missing', (d) => d.state === 'failed')).error!, /no model with this name/)
  await post('download', 'cut-off')
  assert.match((await until('cut-off', (d) => d.state === 'failed')).error!, /closed before/)
  await post('download', 'slow')
  assert.equal((await until('slow', (d) => d.total > 0)).completed, 150)
  await post('dismiss', 'slow')
  await until('slow', (d) => d.state === 'stopped')
  for (let i = 0; i < 50 && !pullStopped; i++) await new Promise((r) => setTimeout(r, 20))
  assert.ok(pullStopped, 'Ollama is told to stop')
  for (const { name } of await list()) await post('dismiss', name)
  assert.deepEqual(await list(), [])
  for (const bad of ['', 'a b', '../x', 'a/../../b', 'x?y=1', 'x'.repeat(300)]) assert.equal((await post('download', bad)).status, 400, bad)
  assert.equal((await call('POST', '/setup/download', { headers: { ...json, Origin: 'http://evil.example' }, body: '{"name":"x"}' })).status, 403)
  assert.equal((await call('GET', '/setup/variants?model=../../api')).status, 502)
})
