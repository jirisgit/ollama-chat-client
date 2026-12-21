import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskInput, TaskResult } from '../shared/task-types.ts'
import { DATA_DIR } from './config.ts'
import { Container } from './container.ts'
import { runLoop, type LoopOptions } from './loop.ts'
import type { ModelInfo, Ollama, WireMessage } from './ollama.ts'
import { StepRecord } from './record.ts'
import { Snapshot } from './snapshot.ts'
import { shorten } from './text.ts'
import { Toolbox } from './tools.ts'
import { Workspace } from './workspace.ts'

/** The container, or a stand-in for tests. */
export type Box = Pick<Container, 'exec' | 'seal' | 'remove'>
export type StartBox = (id: string, work: string, image: string, setup: boolean, signal?: AbortSignal) => Promise<Box>

export type TaskEvents = Pick<LoopOptions, 'onText' | 'onTurn' | 'onTool'> & {
  onStage?: (text: string) => void
  /** As soon as the task has an id. The record grows while it runs. */
  onStart?: (id: string, record: StepRecord) => void
}

const CHECK_LIMIT_MS = 10 * 60_000
const SETUP_LIMIT_MS = 20 * 60_000
const CHECK_TRIES = 3
const IMAGES = [
  ['package.json', 'node:24-slim'], ['pyproject.toml', 'python:3.13-slim'], ['requirements.txt', 'python:3.13-slim'],
  ['go.mod', 'golang:1'], ['Cargo.toml', 'rust:1-slim'],
]

export const taskDir = (id: string) => {
  if (!/^[a-z0-9-]{6,40}$/.test(id)) throw new Error(`${id} is not a task id`)
  return path.join(DATA_DIR, 'tasks', id)
}

/** Starts with the time, so ids sort by age. */
const newId = () =>
  new Date().toISOString().slice(0, 19).replace(/\D/g, '') + '-' + Math.random().toString(36).slice(2, 8).padEnd(6, '0')

const isTest = (file: string) => /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.|(^|\/)test_/i.test(file)

const save = (dir: string, name: string, data: unknown) => fs.writeFile(path.join(dir, name), JSON.stringify(data, null, 2))

export async function loadResult(id: string) {
  return JSON.parse(await fs.readFile(path.join(taskDir(id), 'result.json'), 'utf8')) as TaskResult
}

export const saveResult = (result: TaskResult) => save(taskDir(result.id), 'result.json', result)

function systemPrompt(allow: string[], notes: string) {
  return [
    `You are a coding agent. You work alone on one task in a project folder. Commands run in a Linux container without network access.

- Look first: use search and read_file before changing anything.
- Make small edits with edit_file. Copy old_text exactly from the file.
- Change only what the task needs. Don't weaken tests to make them pass.
- Use relative paths such as src/main.ts.
- When done, call finish_task with a short summary. If the task can't be done, call it with blocked set to true and say why.`,
    allow.length && `You may only change: ${allow.join(', ')}. Other changes are thrown away.`,
    notes && `Project notes:\n${notes}`,
  ].filter(Boolean).join('\n\n')
}

async function projectNotes(work: string) {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await fs.readFile(path.join(work, name), 'utf8').catch(() => '')
    if (text.trim()) return shorten(text.trim(), 3000)
  }
  return ''
}

/** Runs one task from start to finish. The project folder is only read, never written. */
export async function runTask(
  input: TaskInput, ollama: Ollama, events: TaskEvents = {}, stop?: AbortSignal, startBox: StartBox = Container.start,
): Promise<TaskResult> {
  const { folder, task, check, setup, allow = [], include = [], maxSteps = 30, maxMinutes = 45 } = input
  const record = new StepRecord()
  const stage = (text: string) => {
    record.stage(text)
    events.onStage?.(text)
  }
  const model: ModelInfo = await ollama.info(input.model)
  if (!model.tools) throw new Error(`${input.model} can't use tools, so it can't work on files. Pick another model.`)

  const id = newId()
  const dir = taskDir(id)
  const snapshot = new Snapshot(dir)
  const messages: WireMessage[] = []
  const steps = { used: 0, max: maxSteps }
  const started = performance.now()
  let box: Box | undefined
  let outputTokens = 0
  const result: TaskResult = {
    id, folder, task, model: model.name, status: 'failed', summary: '', changes: [], discarded: [], changedTests: [],
    steps: 0, outputTokens: 0, seconds: 0,
  }

  try {
    await fs.mkdir(dir, { recursive: true })
    // Tells other programs that this task is alive, and what it is about.
    await save(dir, 'running.json', { pid: process.pid, input })
    events.onStart?.(id, record)
    stage('Copying the files')
    const files = await snapshot.create(folder, include)
    stage(files.files.length ? `Copied ${files.files.length} files, left out ${files.leftOut.length}` : 'The folder is empty, so this starts a new project')
    const image = input.image ?? IMAGES.find(([name]) => files.files.some((f) => f.path === name))?.[1] ?? 'debian:stable-slim'
    stage(`Starting the container (${image})`)
    box = await startBox(id, snapshot.work, image, !!setup, stop)
    if (setup) {
      stage(`Setup: ${setup}`)
      const done = await box.exec(setup, SETUP_LIMIT_MS, { signal: stop, setup: true })
      if (done.code !== 0) throw new Error(`Setup failed with exit code ${done.code}:\n${shorten(done.output.trim(), 2000)}`)
    }
    await box.seal()
    if (setup) await snapshot.markBase()
    stage('The container is sealed: no network, no access to other files')

    const runCheck = async () => {
      const { code, output } = await box!.exec(check!, CHECK_LIMIT_MS, { signal: stop })
      return { code, output: shorten(output.trim(), 4000) }
    }
    if (check) {
      stage(`Check before the task: ${check}`)
      const before = await runCheck()
      if (before.code === 126 || before.code === 127) throw new Error(`The check can't run: ${before.output}`)
      result.check = { ...before, command: check, passedBefore: before.code === 0 }
      stage(before.code === 0 ? 'It already passes, so it can only show that nothing broke' : `It fails now (exit code ${before.code}), as expected for a fix or a new feature`)
      await snapshot.restore()
    }

    const options = { num_ctx: Math.min(16_384, model.context), num_predict: 4096, temperature: 0.2, seed: 42 }
    messages.push(
      { role: 'system', content: systemPrompt(allow, await projectNotes(snapshot.work)) },
      {
        role: 'user',
        content: [
          task,
          !files.files.length && `The folder is empty: this is a new project. Create its files with write_file. The container has ${image}, without network access, so nothing can be installed.`,
          check && `The task is done when this command succeeds: ${check}`,
        ].filter(Boolean).join('\n\n'),
      },
    )
    // Written before the model starts, so the record can't depend on what it does. Copied, as the messages change later.
    await save(dir, 'inputs.json', { ...input, image, model, options, messages, ...files })

    const limit = AbortSignal.timeout(maxMinutes * 60_000)
    const signal = stop ? AbortSignal.any([stop, limit]) : limit
    const tools = new Toolbox(
      await Workspace.open(snapshot.work),
      (command, timeoutMs, s) => box!.exec(command, timeoutMs, { signal: s }),
      allow,
    )
    stage(`${model.name} is working`)
    try {
      for (let attempt = 1; ; attempt++) {
        const end = await runLoop({
          chat: (request) => ollama.chat(request),
          runTool: (name, args, s) => tools.run(name, args, s),
          model, options, think: input.think, messages, steps, signal,
          onText: (kind, text) => {
            record.text(kind === 'content' ? 'text' : 'thinking', text)
            events.onText?.(kind, text)
          },
          onCall: (name, args) => record.call(name, args),
          onTool: (name, args, done, ms) => {
            record.result(done.text, !!done.error, ms)
            events.onTool?.(name, args, done, ms)
          },
          onTurn: (turn) => {
            outputTokens += turn.outputTokens
            events.onTurn?.(turn)
          },
        })
        result.summary = end.summary
        Object.assign(result, await snapshot.collect(allow))
        result.reason = undefined
        if (end.reason === 'blocked') result.reason = 'The model says the task can\'t be done'
        else if (check) {
          stage(`Check: ${check}`)
          const after = await runCheck()
          result.check = { ...result.check!, ...after }
          if (after.code === 0) result.status = 'passed'
          else result.reason = `The check fails with exit code ${after.code}`
          // Files written by the check are not the model's work.
          await snapshot.restore()
        } else if (end.reason === 'finished' || end.reason === 'answered') result.status = 'unverified'
        else result.reason = end.summary

        const retry = result.status === 'failed' && check && attempt < CHECK_TRIES && (end.reason === 'finished' || end.reason === 'answered')
        if (!retry) break
        stage('The check fails, so the model gets its output and tries again')
        const lost = result.discarded.map((d) => `${d.path} (${d.reason})`).join(', ')
        messages.push({
          role: 'user',
          content: `The task is not done. "${check}" fails with exit code ${result.check!.code}:\n${result.check!.output}${lost ? `\n\nThese changes were thrown away: ${lost}` : ''}\n\nFix the cause, then call finish_task again.`,
        })
      }
    } catch (e) {
      if (!limit.aborted || stop?.aborted) throw e
      result.reason = `Stopped after ${maxMinutes} minutes`
    }
    result.changedTests = result.changes.map((c) => c.path).filter(isTest)
    await fs.writeFile(path.join(dir, 'changes.patch'), await snapshot.patch())
  } catch (e) {
    result.status = 'failed'
    result.broken = true
    result.reason = stop?.aborted ? 'Stopped by you' : e instanceof Error ? e.message : String(e)
  } finally {
    await box?.remove()
    result.steps = steps.used
    result.outputTokens = outputTokens
    result.seconds = Math.round((performance.now() - started) / 1000)
    await fs.mkdir(dir, { recursive: true })
    await save(dir, 'transcript.json', messages)
    await save(dir, 'steps.json', record.since())
    await save(dir, 'input.json', input)
    await saveResult(result)
    await fs.rm(path.join(dir, 'running.json'), { force: true })
    // The private history still has every file.
    await fs.rm(snapshot.work, { recursive: true, force: true, maxRetries: 5 })
  }
  return result
}

/** Copies the recorded changes into the project folder. Only this and undoTask write there. */
export async function applyTask(id: string) {
  const result = await loadResult(id)
  if (result.status === 'failed') throw new Error(`Task ${id} failed, so its changes are not applied. You can read them in ${path.join(taskDir(id), 'changes.patch')}`)
  if (result.applied) throw new Error(`Task ${id} was already applied on ${result.applied}`)
  if (!result.changes.length) throw new Error(`Task ${id} changed no files`)
  await new Snapshot(taskDir(id)).apply(result.folder)
  await saveResult({ ...result, applied: new Date().toISOString() })
  return result
}

/** Takes the changes of an applied task out of the project folder again. */
export async function undoTask(id: string) {
  const result = await loadResult(id)
  if (!result.applied) throw new Error(`Task ${id} is not applied`)
  await new Snapshot(taskDir(id)).apply(result.folder, true)
  await saveResult({ ...result, applied: undefined })
  return result
}
