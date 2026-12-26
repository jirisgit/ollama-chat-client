import fs from 'node:fs/promises'
import path from 'node:path'
import { guessImage } from '../shared/images.ts'
import type { TaskInput, TaskResult } from '../shared/task-types.ts'
import { DATA_DIR } from './config.ts'
import { Container } from './container.ts'
import { describe, prepareImage } from './environment.ts'
import { LocalBox } from './local.ts'
import { runLoop, type LoopOptions } from './loop.ts'
import type { ModelInfo, Ollama, WireMessage } from './ollama.ts'
import { StepRecord } from './record.ts'
import { Snapshot } from './snapshot.ts'
import { shorten } from './text.ts'
import { Toolbox } from './tools.ts'
import { Workspace } from './workspace.ts'

/** The container, this computer itself, or a stand-in for tests. */
export type Box = Pick<Container, 'exec' | 'seal' | 'remove'>
export type StartBox = (id: string, work: string, image: string, setup: boolean, signal?: AbortSignal, screen?: boolean) => Promise<Box>

export type TaskEvents = Pick<LoopOptions, 'onText' | 'onTurn' | 'onTool'> & {
  onStage?: (text: string) => void
  /** As soon as the task has an id. The record grows while it runs. */
  onStart?: (id: string, record: StepRecord) => void
}

const CHECK_LIMIT_MS = 10 * 60_000
const SETUP_LIMIT_MS = 20 * 60_000
const CHECK_TRIES = 3

/** Looked for in the container, so the model knows at once what it can't run. */
const PROGRAMS = ['python3', 'pip', 'node', 'npm', 'go', 'cargo', 'gcc', 'make', 'git', 'ffmpeg']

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

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const SYSTEM = SYSTEMS[process.platform] ?? process.platform

/** What the model is told when nothing isolates it. This asks for care, it doesn't enforce it. */
const LOCAL_RULES = `Commands run directly on the user's own computer (${SYSTEM}), in ${process.platform === 'win32' ? 'the sh shell of Git for Windows' : 'sh'}. The current folder is a copy of the project. Nothing protects the rest of the computer, so be careful:
- Stay in the current folder. Don't read, change or delete anything outside it.
- Don't install programs, change settings, or stop programs you didn't start.
- Don't leave programs running in the background.`

function systemPrompt(allow: string[], notes: string, local: boolean) {
  return [
    `You are a coding agent. You work alone on one task in a project folder. ${local ? LOCAL_RULES : 'Commands run in a Linux container without network access.'}

- Look first: use search and read_file before changing anything.
- Make small edits with edit_file. Copy old_text exactly from the file.
- Change only what the task needs. Don't weaken tests to make them pass.
- Use relative paths such as src/main.ts.
- When done, call finish_task with a short summary. If the task can't be done, call it with blocked set to true and say why.`,
    allow.length && `You may only change: ${allow.join(', ')}. Other changes are thrown away.`,
    notes && `Project notes:\n${notes}`,
  ].filter(Boolean).join('\n\n')
}

/** Without a check, the model's own test is the only thing that runs what it built. */
const testNote = (screen: boolean, place: string) =>
  `There is no check for this task, so test your work yourself. Write a short test that runs what you built${screen ? ' (for a program with a window: create the window, then use its buttons, for example with widget.invoke())' : ''}, run it, and fix what fails. Test the real work on real input: don't replace the programs or functions that do the work with mocks. Create small sample files if you need them. When you call finish_task, give the test's command as test_command. It is run again to confirm your work. If the ${place} lacks a program that the test needs, don't look for a way around it: call finish_task without test_command, and say in summary what is missing.`

const OUTCOMES = { passed: 'passed its check', unverified: 'done, but there was no check', failed: 'failed' }

/** The tasks a follow-up continues, oldest first, and what came of them. A fresh start keeps the context small. */
async function history(id: string) {
  const chain: { input: TaskInput; result: TaskResult }[] = []
  for (let next: string | undefined = id; next && chain.length < 5;) {
    const result = await loadResult(next)
    const input = JSON.parse(await fs.readFile(path.join(taskDir(next), 'input.json'), 'utf8')) as TaskInput
    chain.unshift({ input, result })
    next = input.follows
  }
  const last = chain.at(-1)!.result
  return [
    'This continues earlier work in this folder. Earlier tasks, oldest first:',
    ...chain.map(({ input, result }, i) => [
      `${i + 1}. Task: ${shorten(input.task.trim(), 1500)}`,
      `Outcome: ${result.status === 'unverified' && result.selfCheck ? `done, and its own test (${result.selfCheck.command}) passes` : OUTCOMES[result.status]}${result.status === 'failed' && result.reason ? ` (${result.reason})` : ''}.`,
      result.summary && `The model said: ${shorten(result.summary.trim(), 800)}`,
      result.changes.length && `Changed: ${result.changes.map((c) => c.path).join(', ')}`,
    ].filter(Boolean).join('\n')),
    'These changes are already in the files. Read them before you change anything.',
    ...[last.check, last.selfCheck].map((c) => last.status === 'failed' && c && c.code !== 0 && `Last output of ${c.command}:\n${shorten(c.output, 1500)}`),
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
  input: TaskInput, ollama: Ollama, events: TaskEvents = {}, stop?: AbortSignal, startBox: StartBox = input.local ? LocalBox.start : Container.start,
): Promise<TaskResult> {
  const { folder, task, check, setup, allow = [], include = [], maxSteps = 30, maxMinutes = 45 } = input
  const local = !!input.local
  const place = local ? 'computer' : 'container'
  if (local && (input.image || input.packages?.length || input.screen))
    throw new Error('A Docker image, system packages and the virtual screen need Docker. Leave them out to work without it.')
  const record = new StepRecord()
  const stage = (text: string) => {
    record.stage(text)
    events.onStage?.(text)
  }
  const earlier = input.follows ? await loadResult(input.follows).catch(() => {
    throw new Error('There is no result of the earlier task to build on. It may have been deleted, or it was interrupted.')
  }) : undefined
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
    const needs = {
      image: input.image ?? guessImage(files.files.map((f) => f.path)),
      packages: input.packages, screen: input.screen,
    }
    const image = local ? '' : await prepareImage(needs, stop, () => stage(`Preparing the environment: ${describe(needs)}. Only the first time, and it can take a few minutes.`))
    stage(local ? 'Working on this computer, without a container' : `Starting the container (${describe(needs)})`)
    box = await startBox(id, snapshot.work, image, !!setup, stop, !!input.screen)
    if (setup) {
      stage(`Setup: ${setup}`)
      const done = await box.exec(setup, SETUP_LIMIT_MS, { signal: stop, setup: true })
      if (done.code !== 0) throw new Error(`Setup failed with exit code ${done.code}:\n${shorten(done.output.trim(), 2000)}`)
    }
    await box.seal()
    if (setup) await snapshot.markBase()
    stage(local ? 'Commands are not isolated: they run with your rights and have network access' : 'The container is sealed: no network, no access to other files')
    // On Windows, "python" may be a stand-in that only opens the Microsoft Store.
    const looked = local ? ['python', ...PROGRAMS] : PROGRAMS
    const probe = await box.exec(`for p in ${looked.join(' ')}; do f=$(command -v $p 2>/dev/null) || continue; case "$f" in */WindowsApps/*) $p --version >/dev/null 2>&1 || continue;; esac; echo $p; done; true`, 30_000, { signal: stop })
    const present = probe.code === 0 ? looked.filter((p) => probe.output.split(/\s+/).includes(p)) : undefined
    const programs = present && `Of the common programs, it has ${present.join(', ') || 'none'}. It doesn't have ${looked.filter((p) => !present.includes(p)).join(', ') || 'any others'}.`
    if (programs) stage(`${local ? 'On this computer' : 'In the container'}: ${present!.join(', ') || 'none of the common programs'}`)
    const earlierPatch = earlier && path.join(taskDir(earlier.id), 'changes.patch')
    if (earlier && !earlier.applied && earlier.changes.length && (await fs.stat(earlierPatch!).catch(() => undefined))?.size) {
      await snapshot.addEarlier(earlierPatch!)
      result.includes = earlier.id
      stage('Added the changes of the earlier task, which are not in your folder yet')
    }

    /** Shown among the steps like a command, under its own name, as this program runs it and not the model. */
    const runCheck = async (command: string, kind: 'check_before' | 'check' | 'own_test') => {
      const started = performance.now()
      record.call(kind, { command })
      const { code, output } = await box!.exec(command, CHECK_LIMIT_MS, { signal: stop })
      const shown = shorten(output.trim(), 4000)
      record.result(`${shown}${shown ? '\n' : ''}Exit code ${code}.`, code !== 0, performance.now() - started)
      // The command line shows stages only. The page has the step above.
      events.onStage?.(`${{ check_before: 'Check before the task', check: 'Check', own_test: 'The model\'s own test' }[kind]}: ${command} (exit code ${code})`)
      return { code, output: shown }
    }
    if (check) {
      const before = await runCheck(check, 'check_before')
      if (before.code === 126 || before.code === 127) throw new Error(`The check can't run: ${before.output}`)
      result.check = { ...before, command: check, passedBefore: before.code === 0 }
      stage(before.code === 0 ? 'It already passes, so it can only show that nothing broke' : `It fails now (exit code ${before.code}), as expected for a fix or a new feature`)
      await snapshot.restore()
    }

    const options = { num_ctx: Math.min(16_384, model.context), num_predict: 4096, temperature: 0.2, seed: 42 }
    messages.push(
      { role: 'system', content: systemPrompt(allow, await projectNotes(snapshot.work), local) },
      {
        role: 'user',
        content: [
          earlier && `${await history(earlier.id)}\n\nWhat to do now:`,
          task,
          !files.files.length && 'The folder is empty: this is a new project. Create its files with write_file.',
          local ? 'Commands run directly on this computer. Use what is installed.' : `The container has ${describe(needs)}, without network access, so nothing can be installed.${input.screen ? ' Commands run with a virtual screen, so programs with a window can run. An error in a Tkinter event handler ends the program with exit code 70. Message boxes print their text and answer OK or yes at once, and file dialogs return nothing, so set paths in the program directly.' : ''}`,
          programs,
          check ? `The task is done when this command succeeds: ${check}` : testNote(!!input.screen, place),
        ].filter(Boolean).join('\n\n'),
      },
    )
    // Written before the model starts, so the record can't depend on what it does. Copied, as the messages change later.
    await save(dir, 'inputs.json', { ...input, image: image || undefined, model, options, messages, ...files })

    const limit = AbortSignal.timeout(maxMinutes * 60_000)
    const signal = stop ? AbortSignal.any([stop, limit]) : limit
    const tools = new Toolbox(
      await Workspace.open(snapshot.work),
      (command, timeoutMs, s) => box!.exec(command, timeoutMs, { signal: s }),
      allow,
    )
    stage(`${model.name} is working`)
    try {
      let askedForTest = false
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
          onProblem: stage,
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
        result.status = 'failed'
        result.reason = undefined
        const done = end.reason === 'finished' || end.reason === 'answered'
        // A test named in an earlier try still counts.
        const own = check ? undefined : end.testCommand ?? result.selfCheck?.command
        let next: { stage: string; message: string } | undefined
        if (end.reason === 'blocked') result.reason = 'The model says the task can\'t be done'
        else if (check) {
          const after = await runCheck(check, 'check')
          result.check = { ...result.check!, ...after }
          if (after.code === 0) result.status = 'passed'
          else {
            result.reason = `The check fails with exit code ${after.code}`
            next = { stage: 'The check fails, so the model gets its output and tries again', message: `The task is not done. "${check}" fails with exit code ${after.code}:\n${after.output}` }
          }
          // Files written by the check are not the model's work.
          await snapshot.restore()
        } else if (done && own) {
          const after = await runCheck(own, 'own_test')
          result.selfCheck = { command: own, ...after }
          if (after.code === 0) result.status = 'unverified'
          else {
            result.reason = `Its own test fails with exit code ${after.code}`
            next = { stage: 'Its own test fails, so the model gets the output and tries again', message: `Your test "${own}" fails with exit code ${after.code}:\n${after.output}` }
          }
          await snapshot.restore()
        } else if (done) {
          result.status = 'unverified'
          if (!askedForTest) {
            askedForTest = true
            next = { stage: 'The model gave no test, so it is asked for one', message: `You did not give test_command. Write a test that runs what you built, run it, and fix what fails. If the ${place} lacks a program that the test needs, say in summary what is missing.` }
          }
        } else result.reason = end.summary

        if (!next || !done || attempt >= CHECK_TRIES) break
        stage(next.stage)
        const lost = result.discarded.map((d) => `${d.path} (${d.reason})`).join(', ')
        messages.push({
          role: 'user',
          content: `${next.message}${lost ? `\n\nThese changes were thrown away: ${lost}` : ''}\n\nFix the cause, then call finish_task again${check ? '' : ' with test_command'}.`,
        })
      }
    } catch (e) {
      if (!limit.aborted || stop?.aborted) throw e
      result.reason = `Stopped after ${maxMinutes} minutes`
      // Kept, so a follow-up can go on from here.
      Object.assign(result, await snapshot.collect(allow))
    }
    // New tests can't weaken existing ones.
    result.changedTests = result.changes.filter((c) => c.kind !== 'added').map((c) => c.path).filter(isTest)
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
    await fs.rm(snapshot.work, { recursive: true, force: true, maxRetries: 5 }).catch((e) => {
      // A program the model left running can keep a file open. The rest goes when the record is deleted.
      if (!local) throw e
    })
  }
  return result
}

/**
 * Copies the recorded changes into the project folder. Only this and undoTask write there. The work of a failed task
 * only with `anyway`, as nothing confirmed it.
 */
export async function applyTask(id: string, anyway = false) {
  const result = await loadResult(id)
  if (result.status === 'failed' && result.broken) throw new Error(`Task ${id} ended with an error, so it has no changes to apply`)
  if (result.status === 'failed' && !anyway)
    throw new Error(`Task ${id} failed (${result.reason ?? 'unknown reason'}), so nothing confirms its changes. Apply them anyway if you want to try them yourself.`)
  if (result.applied) throw new Error(`Task ${id} was already applied on ${result.applied}`)
  if (!result.changes.length) throw new Error(`Task ${id} changed no files`)
  if (result.includes && (await loadResult(result.includes).catch(() => undefined))?.applied)
    throw new Error('This result already contains the changes of the earlier task, which is applied. Take that one out first, then apply this one.')
  const ids = await fs.readdir(path.join(DATA_DIR, 'tasks')).catch(() => [] as string[])
  for (const other of ids) {
    const later = other === id ? undefined : await loadResult(other).catch(() => undefined)
    if (later?.includes === id && later.applied)
      throw new Error('Nothing was written: these changes are already in your folder, as part of a follow-up task that contains them.')
  }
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
