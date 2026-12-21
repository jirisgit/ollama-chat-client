// Gives every model that can use tools the same small tasks, each in a sealed container, and saves the results
// to agent-results.json. Models run one after another, as they share one Ollama server.
//
//   npm run agent:check                     all models (skips results that are already saved)
//   npm run agent:check -- --fresh          start over
//   npm run agent:check -- gpt-oss:20b ...  only these models, in this order
import fs from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import type { TaskResult } from '../shared/task-types.ts'
import { CASES } from './agent-cases.ts'

// Kept apart from your own tasks. Set before config.ts is loaded.
process.env.AGENT_DATA_DIR ??= path.join(homedir(), '.ollama-agent', 'model-check')
const { currentOllama } = await import('../server/config.ts')
const { checkDocker } = await import('../server/container.ts')
const { Ollama } = await import('../server/ollama.ts')
const { runTask } = await import('../server/task.ts')

const OUT = path.join(import.meta.dirname, 'agent-results.json')
const MAX_STEPS = 15
const MAX_MINUTES = 8
const TRIES = 3
const RETRY_MS = 30_000
/** An unattended run survives a restart of the Ollama server, but doesn't wait forever. */
const MAX_WAIT_MS = 3 * 3_600_000

type Result = {
  model: string
  digest: string
  case: string
  passed: boolean
  reason?: string
  steps: number
  outputTokens: number
  seconds: number
  measuredAt: string
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { fresh: { type: 'boolean' } } })
await checkDocker()
const ollama = new Ollama(currentOllama().url)
const stop = new AbortController()
process.once('SIGINT', () => stop.abort(new Error('Stopped')))

let results: Result[] = []
if (!values.fresh) results = await fs.readFile(OUT, 'utf8').then((t) => JSON.parse(t).results, () => [])
const save = () => fs.writeFile(OUT, JSON.stringify({ limits: { steps: MAX_STEPS, minutes: MAX_MINUTES }, results }, null, 2) + '\n')

/** Waits until Ollama and Docker answer, as both can be gone for a while during a long run. */
async function whenReady<T>(ask: () => Promise<T>): Promise<T> {
  const giveUp = Date.now() + MAX_WAIT_MS
  for (let told = false; ; told = true) {
    try {
      await checkDocker()
      return await ask()
    } catch (e) {
      if (stop.signal.aborted) throw e
      if (Date.now() > giveUp) {
        console.log('Gave up waiting. Run this again to continue.')
        stop.abort(e)
        throw e
      }
      if (!told) console.log(`  waiting: ${(e as Error).message.split('\n')[0]}`)
      await sleep(RETRY_MS, undefined, { signal: stop.signal })
    }
  }
}

async function runCase(model: string, files: Record<string, string>, task: string, allow: string[] | undefined, check: string) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'model-check-'))
  try {
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true })
      await fs.writeFile(path.join(folder, file), content)
    }
    return await runTask(
      { folder, task, allow, check, model, image: 'node:24-slim', maxSteps: MAX_STEPS, maxMinutes: MAX_MINUTES }, ollama, {}, stop.signal,
    )
  } finally {
    await fs.rm(folder, { recursive: true, force: true })
  }
}

const names = positionals.length ? positionals : await ollama.list()
for (const name of names) {
  if (stop.signal.aborted) break
  let model
  try {
    // A server that can't be reached is worth waiting for, a model that can't be read is not.
    await whenReady(() => ollama.list())
    model = await ollama.info(name)
  } catch (e) {
    if (!stop.signal.aborted) console.log(`${name}: ${(e as Error).message}`)
    continue
  }
  if (!model.tools) {
    if (positionals.length) console.log(`${name}: can't use tools`)
    continue
  }
  const todo = CASES.filter((c) => !results.some((r) => r.model === name && r.digest === model.digest && r.case === c.name))
  if (!todo.length) continue
  console.log(`\n${name}`)
  for (const { name: caseName, files, task, allow, check } of todo) {
    let r: TaskResult | undefined
    for (let attempt = 1; attempt <= TRIES && (!r || r.broken) && !stop.signal.aborted; attempt++) {
      try {
        await whenReady(() => ollama.list())
        r = await runCase(name, files, task, allow, check)
      } catch (e) {
        if (!stop.signal.aborted) console.log(`  ${caseName}: ${(e as Error).message}`)
        continue
      }
      if (stop.signal.aborted) break
      console.log(`  ${caseName.padEnd(13)} ${(r.broken ? 'ERROR' : r.status === 'passed' ? 'passed' : 'FAILED').padEnd(7)} ${String(r.steps).padStart(2)} steps ${String(r.seconds).padStart(4)} s  ${r.reason?.split('\n')[0].slice(0, 150) ?? ''}  [${r.id}]`)
    }
    if (stop.signal.aborted) break
    // Says nothing about the model, so it is tried again next time.
    if (!r || r.broken) continue
    results = results.filter((x) => !(x.model === name && x.case === caseName))
    results.push({
      model: name, digest: model.digest, case: caseName, passed: r.status === 'passed', ...(r.reason && { reason: r.reason }),
      steps: r.steps, outputTokens: r.outputTokens, seconds: r.seconds, measuredAt: new Date().toISOString(),
    })
    await save()
  }
}

console.log(`\n${'Model'.padEnd(26)} Passed  Time for all  ${CASES.map((c) => c.name).join(' | ')}`)
const models = [...new Set(results.map((r) => r.model))].map((name) => {
  const own = results.filter((r) => r.model === name)
  return { name, own, passed: own.filter((r) => r.passed).length, seconds: own.reduce((n, r) => n + r.seconds, 0) }
})
for (const m of models.sort((a, b) => b.passed - a.passed || a.seconds - b.seconds)) {
  const marks = CASES.map((c) => {
    const r = m.own.find((x) => x.case === c.name)
    return (r ? (r.passed ? 'yes' : 'no') : '-').padEnd(c.name.length)
  })
  console.log(`${m.name.padEnd(26)} ${m.passed}/${m.own.length}     ${(m.seconds / 60).toFixed(1).padStart(5)} min     ${marks.join(' | ')}`)
}
