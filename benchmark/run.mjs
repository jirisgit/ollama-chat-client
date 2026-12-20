// Asks every chat model on the Ollama server the same question, one model at a time,
// and saves timings and answers to results.json. Then run report.mjs to build the page.
//
//   node benchmark/run.mjs                 all chat models (skips ones already in results.json)
//   node benchmark/run.mjs --fresh         start over
//   node benchmark/run.mjs gemma3:4b ...   only these models (re-measures them)
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { currentOllama } from '../server/config.ts'

const QUESTION = 'explain the biology of an organic cell'
// Same for every model. A larger context pushes models off the GPU and slows them down; Ollama's default of 4096
// can cut off models that reason first. The token limit stops models that never end their answer.
const OPTIONS = { num_ctx: 8192, num_predict: 8000, seed: 42 }
const TIME_LIMIT_MS = 30 * 60_000

const dir = import.meta.dirname
const OUT = path.join(dir, 'results.json')

const base = new URL(currentOllama().url)

/** Calls Ollama and passes each JSON line to onLine. node:http because fetch gives up after 5 silent minutes. */
function call(method, route, body, onLine = () => {}) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(TIME_LIMIT_MS)
    const lib = base.protocol === 'https:' ? https : http
    const req = lib.request(new URL(route, base), { method, signal, headers: { 'Content-Type': 'application/json' } }, (res) => {
      res.setEncoding('utf8')
      let buffer = ''
      let last
      const take = (line) => {
        if (!line.trim()) return
        last = JSON.parse(line)
        if (last.error) throw new Error(last.error)
        onLine(last)
      }
      res.on('data', (text) => {
        buffer += text
        const lines = buffer.split('\n')
        buffer = lines.pop()
        try {
          lines.forEach(take)
        } catch (e) {
          req.destroy(e)
        }
      })
      res.on('end', () => {
        try {
          take(buffer)
          if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`)
          resolve(last)
        } catch (e) {
          reject(e)
        }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
  })
}

const unload = (model) => call('POST', '/api/generate', { model, keep_alive: 0 }).catch(() => {})

async function measure(model) {
  // Load first, without a question, so that loading doesn't count as answering.
  const loadStart = performance.now()
  await call('POST', '/api/chat', { model, messages: [], options: OPTIONS, stream: false, keep_alive: '10m' })
  const loadMs = performance.now() - loadStart
  // The first words after loading can be several times slower, so generate a few before measuring.
  await call('POST', '/api/chat', {
    model,
    messages: [{ role: 'user', content: 'Count from one to fifty in words.' }],
    options: { ...OPTIONS, num_predict: 48 },
    stream: false,
    keep_alive: '10m',
  })
  const { models: running } = await call('GET', '/api/ps')
  const self = running.find((m) => m.name === model)

  let answer = ''
  let thinking = ''
  let firstTokenMs = null
  let firstAnswerMs = null
  const start = performance.now()
  const end = await call(
    'POST',
    '/api/chat',
    { model, messages: [{ role: 'user', content: QUESTION }], options: OPTIONS, stream: true, keep_alive: '10m' },
    ({ message }) => {
      if (!message) return
      if (message.content || message.thinking) firstTokenMs ??= performance.now() - start
      if (message.content) firstAnswerMs ??= performance.now() - start
      answer += message.content ?? ''
      thinking += message.thinking ?? ''
    },
  )
  const totalMs = performance.now() - start
  if (!end?.done) throw new Error('The connection closed before the answer was finished')

  return {
    loadMs,
    totalMs,
    firstTokenMs,
    firstAnswerMs,
    tokens: end.eval_count,
    evalMs: end.eval_duration / 1e6,
    tokensPerSecond: end.eval_count / (end.eval_duration / 1e9),
    promptTokens: end.prompt_eval_count,
    promptMs: (end.prompt_eval_duration ?? 0) / 1e6,
    reloadMs: (end.load_duration ?? 0) / 1e6,
    doneReason: end.done_reason,
    contextLength: self?.context_length ?? null,
    gpuShare: self?.size ? self.size_vram / self.size : null,
    otherModelsLoaded: running.filter((m) => m.name !== model).map((m) => m.name),
    answer,
    thinking,
  }
}

const args = process.argv.slice(2)
const only = args.filter((a) => !a.startsWith('--'))
const { models } = await call('GET', '/api/tags')
const { version } = await call('GET', '/api/version')
const isChat = (m) => !m.capabilities || m.capabilities.includes('completion')
const skipped = models.filter((m) => !isChat(m)).map((m) => m.name)
const chat = models.filter(isChat).sort((a, b) => a.size - b.size)
const unknown = only.filter((name) => !chat.some((m) => m.name === name))
if (unknown.length) throw new Error(`Not a chat model on this server: ${unknown.join(', ')}`)

let data = { results: [] }
if (!args.includes('--fresh') && fs.existsSync(OUT)) data = JSON.parse(fs.readFileSync(OUT, 'utf8'))
const changed =
  data.results.length && (data.question !== QUESTION || JSON.stringify(data.options) !== JSON.stringify(OPTIONS))
if (changed) throw new Error('results.json was made with another question or other options. Use --fresh to start over.')
Object.assign(data, { question: QUESTION, options: OPTIONS, ollamaVersion: version, skipped })

const todo = chat.filter((m) =>
  only.length ? only.includes(m.name) : !data.results.some((r) => r.model === m.name && !r.error),
)
console.log(`${todo.length} models to measure on ${base.origin}`)

for (const [i, m] of todo.entries()) {
  process.stdout.write(`[${i + 1}/${todo.length}] ${m.name} ... `)
  const info = {
    model: m.name,
    sizeBytes: m.size,
    parameters: m.details?.parameter_size,
    quantization: m.details?.quantization_level,
    canThink: !!m.capabilities?.includes('thinking'),
    measuredAt: new Date().toISOString(),
  }
  let result
  try {
    result = { ...info, ...(await measure(m.name)) }
    console.log(
      `${(result.totalMs / 1000).toFixed(1)} s, ${result.tokensPerSecond.toFixed(1)} tok/s, ${result.tokens} tokens, ` +
        `load ${(result.loadMs / 1000).toFixed(1)} s, GPU ${Math.round(result.gpuShare * 100)}%, ${result.doneReason}`,
    )
  } catch (e) {
    result = { ...info, error: e.message }
    console.log(`FAILED: ${e.message}`)
  }
  await unload(m.name)
  data.results = [...data.results.filter((r) => r.model !== m.name), result]
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2))
}
console.log('Done. Build the page with: node benchmark/report.mjs')
