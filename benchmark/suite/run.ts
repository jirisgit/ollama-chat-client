// Gives every chat model the same tests, one model at a time, and saves answers, timings and grades to
// suite-results.json after each test. Models that can reason run twice: with reasoning off, then on. The page is
// built at the end, and any time with: npm run bench:report
//
//   npm run bench                          everything that isn't measured yet
//   npm run bench -- --until 07:30         start no test after 7:30, then build the page. Run again to go on
//   npm run bench -- gemma3:4b qwen3:4b    only these models
//   npm run bench -- --test code-csvstats  only this test (repeatable)
//   npm run bench -- --mode off            only reasoning off (or on)
//   npm run bench -- --judge qwen3.5:9b    another judge for open answers. --no-judge leaves them unjudged
//   npm run bench -- --fresh               start over
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { currentOllama } from '../../server/config.ts'
import { checkDocker, Container, ContainerError } from '../../server/container.ts'
import { Ollama, Unreachable, type ModelInfo, type WireMessage } from '../../server/ollama.ts'
import { splitCode, unittestCounts, withoutThinking } from './grade.ts'
import { writeReport } from './report.ts'
import { type Test, TESTS } from './tests.ts'
import type { Answer, CodeRun, Data, Mode, Result } from './types.ts'
import { judgeVersion, RESULTS, testVersion } from './versions.ts'

/** Same for every model. A larger context pushes models off the GPU; the output limit leaves room for reasoning. */
const OPTIONS = { num_ctx: 8192, num_predict: 6144, seed: 42 }
const ANSWER_LIMIT_MS = 12 * 60_000
const CODE_LIMIT_MS = 60_000
const IMAGE = 'python:3.13-slim'
const JUDGE_OPTIONS = { num_ctx: 8192, num_predict: 3072, temperature: 0, seed: 42 }
const RETRY_MS = 30_000
/** An unattended run survives a restart of Ollama or Docker, but doesn't wait forever. */
const MAX_WAIT_MS = 3 * 3_600_000

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    fresh: { type: 'boolean' }, until: { type: 'string' }, judge: { type: 'string', default: 'gpt-oss:20b' },
    'no-judge': { type: 'boolean' }, test: { type: 'string', multiple: true }, mode: { type: 'string' }, help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log((await fs.readFile(import.meta.filename, 'utf8')).split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'))
  process.exit(0)
}
if (values.mode && !['on', 'off'].includes(values.mode)) throw new Error('--mode is on or off')
const tests = values.test?.length ? TESTS.filter((t) => values.test!.includes(t.id)) : TESTS
const unknownTests = (values.test ?? []).filter((id) => !TESTS.some((t) => t.id === id))
if (unknownTests.length) throw new Error(`No such test: ${unknownTests.join(', ')}. There are: ${TESTS.map((t) => t.id).join(', ')}`)

/** "07:30" as the next time the clock shows it. */
function deadline(text: string | undefined) {
  if (!text) return Infinity
  const [h, m] = text.split(':').map(Number)
  if (!(h >= 0 && h < 24 && m >= 0 && m < 60)) throw new Error('--until takes a time such as 07:30')
  const at = new Date()
  at.setHours(h, m, 0, 0)
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
  return at.getTime()
}
const until = deadline(values.until)

const ollama = new Ollama(currentOllama().url)
const stop = new AbortController()
process.once('SIGINT', () => {
  console.log('\nStopping after saving what is done. Press Ctrl+C again to quit at once.')
  stop.abort(new Error('Stopped'))
  process.once('SIGINT', () => process.exit(130))
})

let data: Data = { options: OPTIONS, models: {}, results: [] }
if (!values.fresh) data = await fs.readFile(RESULTS, 'utf8').then((t) => JSON.parse(t) as Data, () => data)
const save = () => fs.writeFile(RESULTS, JSON.stringify(data, null, 1) + '\n')

const get = async <T>(route: string, body?: unknown): Promise<T> => {
  const res = await fetch(new URL(route, ollama.base), body ? { method: 'POST', body: JSON.stringify(body) } : {})
  if (!res.ok) throw new Error(`Ollama answered ${route} with HTTP ${res.status}`)
  return (await res.json()) as T
}

/** Ollama or Docker is gone for now, as opposed to an error that says something about the model. */
const isAway = (e: unknown) =>
  e instanceof Unreachable || e instanceof ContainerError || (e instanceof TypeError && /fetch failed/i.test(e.message))

/** Waits until Ollama (and Docker, for the coding tests) answer, as either can be gone for a while overnight. */
async function whenReady<T>(ask: () => Promise<T>): Promise<T> {
  const giveUp = Date.now() + MAX_WAIT_MS
  for (let told = false; ; told = true) {
    try {
      return await ask()
    } catch (e) {
      if (stop.signal.aborted || Date.now() > giveUp || !isAway(e)) throw e
      if (!told) console.log(`  waiting: ${(e as Error).message.split('\n')[0]}`)
      await sleep(RETRY_MS, undefined, { signal: stop.signal })
    }
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`.padStart(8)

/** Asks once and times it. A time limit keeps what was written so far. */
async function ask(model: ModelInfo, mode: Mode, messages: WireMessage[]): Promise<Answer> {
  let content = ''
  let thinking = ''
  let firstTokenMs: number | undefined
  let firstAnswerMs: number | undefined
  const started = performance.now()
  const limit = AbortSignal.timeout(ANSWER_LIMIT_MS)
  try {
    const turn = await ollama.chat({
      model, messages, tools: [], options: OPTIONS, think: mode === 'on', keepAlive: '15m',
      signal: AbortSignal.any([limit, stop.signal]),
      onText: (kind, text) => {
        firstTokenMs ??= performance.now() - started
        if (kind === 'content') firstAnswerMs ??= performance.now() - started
        if (kind === 'content') content += text
        else thinking += text
      },
    })
    return {
      content: turn.content, thinking: turn.thinking, ms: performance.now() - started, firstTokenMs, firstAnswerMs,
      promptTokens: turn.promptTokens, promptMs: turn.promptMs, outputTokens: turn.outputTokens, outputMs: turn.outputMs,
      truncated: turn.truncated,
    }
  } catch (e) {
    if (!limit.aborted || stop.signal.aborted) throw e
    return { content, thinking, ms: performance.now() - started, firstTokenMs, firstAnswerMs, timedOut: true }
  }
}

/** Runs the answer's code and its tests, and the hidden tests, in a sealed container without network. */
async function runCode(test: Test, module: string | undefined, tests: string | undefined): Promise<{ hidden: CodeRun; own?: CodeRun }> {
  const spec = test.code!
  if (!module) return { hidden: { passed: 0, total: spec.hiddenCount, output: 'The answer has no code block for the module.' } }
  const work = await fs.mkdtemp(path.join(tmpdir(), 'bench-code-'))
  let box: Container | undefined
  try {
    await fs.writeFile(path.join(work, spec.module), module)
    await fs.writeFile(path.join(work, 'hidden_test.py'), spec.hidden)
    if (tests) await fs.writeFile(path.join(work, spec.tests), tests)
    box = await whenReady(async () => {
      await checkDocker()
      return Container.start(`bench-${Date.now().toString(36)}`, work, IMAGE, false, stop.signal)
    })
    await box.seal()
    const hidden = await box.exec('python -m unittest hidden_test', CODE_LIMIT_MS, { signal: stop.signal })
    const h = unittestCounts(hidden.output)
    const result: { hidden: CodeRun; own?: CodeRun } = {
      hidden: { passed: Math.min(h.passed, spec.hiddenCount), total: spec.hiddenCount, output: hidden.output.slice(-4000), ...(hidden.timedOut && { timedOut: true }) },
    }
    if (tests) {
      const own = await box.exec(`python -m unittest ${spec.tests.replace(/\.py$/, '')}`, CODE_LIMIT_MS, { signal: stop.signal })
      const o = unittestCounts(own.output)
      result.own = { passed: o.passed, total: o.ran, output: own.output.slice(-4000), ...(own.timedOut && { timedOut: true }) }
    }
    return result
  } finally {
    await box?.remove()
    await fs.rm(work, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** One test: the question, and for code the hidden tests, with one chance to fix what fails. */
async function runTest(model: ModelInfo, mode: Mode, test: Test): Promise<Result> {
  const messages: WireMessage[] = [{ role: 'user', content: test.prompt }]
  const first = await ask(model, mode, messages)
  const result: Result = {
    model: model.name, digest: model.digest, mode, test: test.id, version: testVersion(test), at: new Date().toISOString(), answers: [first],
  }
  if (!test.code) return result
  const { module, tests } = splitCode(withoutThinking(first.content))
  const firstRun = await runCode(test, module, tests)
  result.code = { first: firstRun.hidden, ...(firstRun.own && { own: firstRun.own }), ...(!tests && { noTests: true }) }
  const { passed, total, output } = firstRun.hidden
  if (passed === total || first.timedOut || stop.signal.aborted) return result
  messages.push(
    { role: 'assistant', content: first.content },
    {
      role: 'user',
      content: `I ran hidden tests against your ${test.code.module}. ${passed} of ${total} pass. The output:\n\n\`\`\`\n${output.slice(-3000)}\n\`\`\`\n\nFix ${test.code.module}. Reply with the complete corrected ${test.code.module} in one Python code block.`,
    },
  )
  const second = await ask(model, mode, messages)
  result.answers.push(second)
  const fixed = splitCode(withoutThinking(second.content))
  result.code.final = (await runCode(test, fixed.module ?? fixed.tests, undefined)).hidden
  return result
}

/** Scores an open answer against its rubric, with a model that sees neither the name of the model nor the others. */
async function judgeOne(judge: ModelInfo, test: Test, result: Result) {
  const spec = test.judge!
  const answer = withoutThinking(result.answers[0].content)
  const names = spec.criteria.map((c) => c.name)
  const version = judgeVersion(spec, judge.name)
  if (!answer.trim()) {
    result.judge = { model: judge.name, version, scores: Object.fromEntries(names.map((n) => [n, 1])), reasons: 'No answer.', ms: 0 }
    return
  }
  const prompt = `You grade an answer to a task. Be strict and fair, and judge only what is written.

# The task
${test.prompt}
${spec.reference ? `\n# What a good answer contains\n${spec.reference}\n` : ''}
# The answer
${answer}

# How to grade
Score each criterion from 1 (poor) to 5 (excellent):
${spec.criteria.map((c) => `- ${c.name}: ${c.question}`).join('\n')}

Give the scores and, in two or three sentences, the main reasons.`
  const format = {
    type: 'object',
    properties: {
      scores: { type: 'object', properties: Object.fromEntries(names.map((n) => [n, { type: 'integer', minimum: 1, maximum: 5 }])), required: names },
      reasons: { type: 'string' },
    },
    required: ['scores', 'reasons'],
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const started = performance.now()
    const turn = await ollama.chat({
      model: judge, messages: [{ role: 'user', content: prompt }], tools: [], options: JUDGE_OPTIONS, think: true, format, keepAlive: '15m',
      signal: AbortSignal.any([AbortSignal.timeout(ANSWER_LIMIT_MS), stop.signal]),
    })
    try {
      const parsed = JSON.parse(turn.content) as { scores: Record<string, number>; reasons: string }
      const scores = Object.fromEntries(names.map((n) => [n, Math.round(Number(parsed.scores?.[n]))]))
      if (Object.values(scores).every((s) => s >= 1 && s <= 5)) {
        result.judge = { model: judge.name, version, scores, reasons: String(parsed.reasons ?? ''), ms: performance.now() - started }
        return
      }
    } catch {
      // Tried once more below.
    }
  }
  result.judge = { model: judge.name, version, scores: {}, reasons: '', ms: 0, error: 'The judge gave no readable scores' }
}

async function judgeAll(judge: ModelInfo | undefined) {
  if (!judge) return
  const todo = data.results.filter((r) => {
    const test = TESTS.find((t) => t.id === r.test)
    return test?.judge && r.version === testVersion(test) && r.judge?.version !== judgeVersion(test.judge, judge.name)
  })
  if (!todo.length) return
  console.log(`  judging ${todo.length} ${todo.length === 1 ? 'answer' : 'answers'} with ${judge.name}`)
  for (const result of todo) {
    if (stop.signal.aborted) return
    await whenReady(() => judgeOne(judge, TESTS.find((t) => t.id === result.test)!, result))
    const j = result.judge!
    console.log(`    ${result.model} (${result.mode}) ${result.test}: ${j.error ?? Object.entries(j.scores).map(([k, v]) => `${k} ${v}`).join(', ')}${j.ms ? `, ${seconds(j.ms).trim()}` : ''}`)
    await save()
  }
}

const unloadAll = async () => {
  for (const m of await ollama.running().catch(() => [])) {
    const info = await ollama.info(m.name).catch(() => undefined)
    if (info) await ollama.chat({ model: info, messages: [], tools: [], options: {}, keepAlive: 0 }).catch(() => {})
  }
}

// --- Which models, and in which order ----------------------------------------------------------------------------

type Tag = { name: string; size: number; digest: string; details?: { parameter_size?: string; quantization_level?: string } }
const { models: tags } = await whenReady(() => get<{ models: Tag[] }>('/api/tags'))
const { version: ollamaVersion } = await get<{ version: string }>('/api/version')
const chosen = positionals.length ? positionals : tags.sort((a, b) => a.size - b.size).map((t) => t.name)
const missing = positionals.filter((name) => !tags.some((t) => t.name === name || t.name === `${name}:latest`))
if (missing.length) throw new Error(`Not on the Ollama server: ${missing.join(', ')}`)

const models: { info: ModelInfo; tag: Tag }[] = []
const leftOut: string[] = []
for (const name of chosen) {
  const tag = tags.find((t) => t.name === name || t.name === `${name}:latest`)!
  const { capabilities = [] } = await get<{ capabilities?: string[] }>('/api/show', { model: tag.name })
  // Base models continue text instead of answering it, and embedding models can't write at all.
  if (!capabilities.includes('completion') || /-base\b/.test(tag.name)) {
    leftOut.push(tag.name)
    continue
  }
  models.push({ info: await ollama.info(tag.name), tag })
}
data.leftOut = [...new Set([...(positionals.length ? data.leftOut ?? [] : []), ...leftOut])]
data.ollamaVersion = ollamaVersion
data.options = OPTIONS

const judge = values['no-judge'] ? undefined : await ollama.info(values.judge!).catch(() => undefined)
if (!values['no-judge'] && !judge) throw new Error(`The judge ${values.judge} is not on the Ollama server. Pick another with --judge, or use --no-judge.`)
if (judge) data.judge = judge.name
if (tests.some((t) => t.code)) await checkDocker()

// Reasoning off first, for every model, so a short night still compares all of them.
const runs = [
  ...models.map((m) => ({ ...m, mode: (m.info.thinking ? 'off' : 'none') as Mode })),
  ...models.filter((m) => m.info.thinking).map((m) => ({ ...m, mode: 'on' as Mode })),
].filter((r) => !values.mode || r.mode === values.mode || (values.mode === 'off' && r.mode === 'none'))

const done = (r: { info: ModelInfo; mode: Mode }, t: Test) =>
  data.results.some((x) => x.model === r.info.name && x.digest === r.info.digest && x.mode === r.mode && x.test === t.id && x.version === testVersion(t) && !x.error)
const pending = runs.map((r) => ({ ...r, todo: tests.filter((t) => !done(r, t)) })).filter((r) => r.todo.length)
const label = (mode: Mode) => ({ on: 'reasoning on', off: 'reasoning off', none: 'no reasoning' })[mode]

console.log(`Ollama ${ollamaVersion} at ${new URL(ollama.base).origin}. ${pending.length} model runs with ${pending.reduce((n, r) => n + r.todo.length, 0)} tests to go.`)
if (judge) console.log(`Open answers are judged by ${judge.name}.`)
if (leftOut.length) console.log(`Left out, as they can't chat: ${leftOut.join(', ')}`)

let stoppedByClock = false
for (const [i, run] of pending.entries()) {
  if (stop.signal.aborted) break
  if (Date.now() > until) {
    stoppedByClock = true
    break
  }
  const { info, tag, mode } = run
  console.log(`\n[${i + 1}/${pending.length}] ${info.name}, ${label(mode)}`)
  try {
    await whenReady(unloadAll)
    // Loading first, without a question, so loading doesn't count as answering. Then a few words to warm up.
    const loadStarted = performance.now()
    await whenReady(() => ollama.chat({ model: info, messages: [], tools: [], options: OPTIONS, keepAlive: '15m' }))
    const loadMs = performance.now() - loadStarted
    await ollama.chat({ model: info, messages: [{ role: 'user', content: 'Count from one to twenty in words.' }], tools: [], options: { ...OPTIONS, num_predict: 32 }, think: false, keepAlive: '15m' })
    const self = (await ollama.running()).find((m) => m.name === info.name)
    data.models[info.name] = {
      ...data.models[info.name],
      digest: info.digest, sizeBytes: tag.size, parameters: tag.details?.parameter_size, quantization: tag.details?.quantization_level,
      canThink: info.thinking, tools: info.tools,
      loads: { ...data.models[info.name]?.loads, [mode]: { loadMs, gpuShare: self?.size ? self.size_vram / self.size : undefined, contextLength: self?.context_length } },
    }
    console.log(`  loaded in ${seconds(loadMs).trim()}, ${self?.size ? Math.round((self.size_vram / self.size) * 100) : '?'}% on the GPU`)
  } catch (e) {
    if (stop.signal.aborted) break
    console.log(`  can't load it: ${(e as Error).message.split('\n')[0]}`)
    continue
  }

  for (const test of run.todo) {
    if (stop.signal.aborted) break
    if (Date.now() > until) {
      stoppedByClock = true
      break
    }
    let result: Result
    try {
      result = await whenReady(() => runTest(info, mode, test))
    } catch (e) {
      if (stop.signal.aborted) break
      result = { model: info.name, digest: info.digest, mode, test: test.id, version: testVersion(test), at: new Date().toISOString(), answers: [], error: (e as Error).message }
    }
    data.results = [...data.results.filter((r) => !(r.model === info.name && r.mode === mode && r.test === test.id)), result]
    await save()
    const a = result.answers[0]
    const code = result.code && `hidden tests ${result.code.first.passed}/${result.code.first.total}${result.code.final ? `, after the fix ${result.code.final.passed}/${result.code.final.total}` : ''}${result.code.own ? `, own tests ${result.code.own.passed}/${result.code.own.total}` : ''}`
    console.log(`  ${test.id.padEnd(24)} ${result.error ? `ERROR ${result.error.split('\n')[0]}` : `${seconds(result.answers.reduce((n, x) => n + x.ms, 0))} ${String(a.outputTokens ?? '?').padStart(5)} tokens${a.timedOut ? ' TIME LIMIT' : a.truncated ? ' CUT OFF' : ''}${code ? `  ${code}` : ''}`}`)
  }
  if (stop.signal.aborted) break
  // The judge is loaded in its place, so the page can show grades even if the night ends early.
  try {
    if (judge) await whenReady(unloadAll)
    await judgeAll(judge)
  } catch (e) {
    if (!stop.signal.aborted) console.log(`  judging failed: ${(e as Error).message.split('\n')[0]}`)
  }
}
if (!stop.signal.aborted) await judgeAll(judge).catch((e) => console.log(`Judging failed: ${(e as Error).message}`))
await save()
if (stoppedByClock) console.log(`\nIt is past ${values.until}, so no more tests were started. Run the same command again to go on.`)
console.log(`\nThe page: ${await writeReport()}`)
