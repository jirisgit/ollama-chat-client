// Gives every model that can use tools the same small tasks, each in a sealed container, and saves the results
// to agent-results.json. Models run one after another, as they share one Ollama server.
//
//   npm run agent:check                     all models (skips results that are already saved)
//   npm run agent:check -- --fresh          start over
//   npm run agent:check -- gpt-oss:20b ...  only these models, in this order
import fs from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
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

const names = positionals.length ? positionals : await ollama.list()
for (const name of names) {
  if (stop.signal.aborted) break
  const model = await ollama.info(name)
  if (!model.tools) {
    if (positionals.length) console.log(`${name}: can't use tools`)
    continue
  }
  const todo = CASES.filter((c) => !results.some((r) => r.model === name && r.digest === model.digest && r.case === c.name))
  if (!todo.length) continue
  console.log(`\n${name}`)
  for (const { name: caseName, files, task, allow, check } of todo) {
    const folder = await fs.mkdtemp(path.join(tmpdir(), 'model-check-'))
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true })
      await fs.writeFile(path.join(folder, file), content)
    }
    const r = await runTask(
      { folder, task, allow, check, model: name, image: 'node:24-slim', maxSteps: MAX_STEPS, maxMinutes: MAX_MINUTES }, ollama, {}, stop.signal,
    )
    await fs.rm(folder, { recursive: true, force: true })
    if (stop.signal.aborted) break
    console.log(`  ${caseName.padEnd(13)} ${(r.broken ? 'ERROR' : r.status === 'passed' ? 'passed' : 'FAILED').padEnd(7)} ${String(r.steps).padStart(2)} steps ${String(r.seconds).padStart(4)} s  ${r.reason?.split('\n')[0].slice(0, 150) ?? ''}  [${r.id}]`)
    // Says nothing about the model, so it is tried again next time.
    if (r.broken) continue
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
