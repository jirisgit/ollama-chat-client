import fs from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { guessImage } from '../shared/images.ts'
import type { FolderList, FolderPreview, TaskDetails, TaskInput, TaskResult, TaskStep, TaskSummary } from '../shared/task-types.ts'
import { currentOllama, DATA_DIR } from './config.ts'
import { checkDocker, Container } from './container.ts'
import { checkPackages } from './environment.ts'
import { checkLocal, LocalBox } from './local.ts'
import { Ollama } from './ollama.ts'
import { isRunning } from './process.ts'
import type { StepRecord } from './record.ts'
import { Snapshot } from './snapshot.ts'
import { runTask, taskDir, type StartBox } from './task.ts'

type Run = { stop: AbortController; end?: Promise<unknown>; id?: string; record?: StepRecord }

/**
 * The task started from the page. It belongs to this server and not to a page, so it goes on when the page is closed.
 * One at a time, because models share one graphics card.
 */
let active: Run | undefined

/** Resolves as soon as the task has an id. Problems before that, such as Docker not running, leave no record. */
export async function startTask(
  input: TaskInput, ready = input.local ? checkLocal : checkDocker, startBox: StartBox = input.local ? LocalBox.start : Container.start,
) {
  if (active) throw new Error('A task is already running. Wait until it is done, or stop it.')
  const run: Run = { stop: new AbortController() }
  active = run
  try {
    await ready()
    return await new Promise<string>((resolve, reject) => {
      const onStart = (id: string, record: StepRecord) => {
        Object.assign(run, { id, record })
        resolve(id)
      }
      run.end = runTask(input, new Ollama(currentOllama().url), { onStart }, run.stop.signal, startBox).catch(reject).finally(() => (active = undefined))
    })
  } catch (e) {
    active = undefined
    throw e
  }
}

export function stopTask(id: string) {
  if (active?.id === id) active.stop.abort(new Error('Stopped'))
}

/** Stops the running task and waits until its container is gone. */
export async function stopAll() {
  active?.stop.abort(new Error('Stopped'))
  await active?.end
}

const read = async <T>(id: string, name: string) => {
  try {
    return JSON.parse(await fs.readFile(path.join(taskDir(id), name), 'utf8')) as T
  } catch {
    return undefined
  }
}

async function summary(id: string): Promise<{ summary: TaskSummary; result?: TaskResult } | undefined> {
  const running = await read<{ pid: number; input: TaskInput }>(id, 'running.json')
  if (running) {
    // Tasks of this program are known. Others may have been started on the command line.
    const alive = running.pid === process.pid ? active?.id === id : isRunning(running.pid)
    return { summary: { id, state: alive ? 'running' : 'interrupted', input: running.input } }
  }
  const result = await read<TaskResult>(id, 'result.json')
  if (!result) return undefined
  const { folder, task, model, status, seconds, applied } = result
  const input = (await read<TaskInput>(id, 'input.json')) ?? { folder, task, model }
  return { summary: { id, state: status, input, seconds, ...(applied && { applied }) }, result }
}

/** Newest first. */
export async function listTasks(): Promise<TaskSummary[]> {
  const ids = (await fs.readdir(path.join(DATA_DIR, 'tasks')).catch(() => [] as string[])).sort().reverse().slice(0, 200)
  const all = await Promise.all(ids.map((id) => summary(id).catch(() => undefined)))
  return all.flatMap((t) => (t ? [t.summary] : []))
}

export async function taskDetails(id: string, after = 0): Promise<TaskDetails> {
  // Read first: if the task ends in between, the page asks once more and gets the rest from the files.
  const live = active?.id === id ? active.record?.since(after) : undefined
  const found = await summary(id)
  if (!found) throw new Error('There is no record of this task')
  if (found.summary.state === 'running') return { summary: { ...found.summary, seconds: active?.record?.elapsed }, steps: live ?? [] }
  return {
    ...found,
    steps: ((await read<TaskStep[]>(id, 'steps.json')) ?? []).slice(after),
    patch: await fs.readFile(path.join(taskDir(id), 'changes.patch'), 'utf8').catch(() => ''),
  }
}

/** Deletes the record, which includes the copy of the project. Your project itself is not touched. */
export async function removeTask(id: string) {
  if ((await summary(id))?.summary.state === 'running') throw new Error('The task is still running')
  await fs.rm(taskDir(id), { recursive: true, force: true, maxRetries: 5 })
}

/** Accepts what people paste, such as a path in quotes. */
export function folderPath(raw: string) {
  const text = raw.trim().replace(/^(["'])(.*)\1$/, '$2').replace(/^~(?=$|[\\/])/, homedir())
  if (!path.isAbsolute(text)) throw new Error(`Enter the full path of the folder, for example ${path.join(homedir(), 'my-project')}`)
  return path.resolve(text)
}

async function suggest(folder: string, files: Set<string>): Promise<FolderPreview['suggested']> {
  const text = (name: string) => (files.has(name) ? fs.readFile(path.join(folder, name), 'utf8').catch(() => '') : '')
  try {
    if (files.has('package.json')) {
      const { scripts, dependencies, devDependencies } = JSON.parse(await text('package.json'))
      return {
        ...(scripts?.test && !/no test specified/.test(scripts.test) && { check: 'npm test' }),
        ...((dependencies || devDependencies) && { setup: files.has('package-lock.json') ? 'npm ci' : 'npm install' }),
      }
    }
    if (files.has('requirements.txt'))
      return { setup: 'pip install -r requirements.txt', ...(/^pytest\b/im.test(await text('requirements.txt')) && { check: 'python -m pytest' }) }
  } catch {
    // An unreadable package.json only means there is nothing to suggest.
  }
  return {}
}

/** Shows what the model would get, without starting anything. */
export async function previewFolder(raw: string, include: string[] = []): Promise<FolderPreview> {
  const folder = folderPath(raw)
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'ollama-agent-'))
  try {
    const { files, leftOut } = await new Snapshot(dir).preview(folder, include)
    return {
      folder, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), leftOut: leftOut.slice(0, 100),
      image: guessImage(files.map((f) => f.path)),
      suggested: await suggest(folder, new Set(files.map((f) => f.path))),
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** For picking a folder: a page can't see the paths of files on this computer by itself. */
export async function listFolders(raw: string): Promise<FolderList> {
  const here = raw ? folderPath(raw) : homedir()
  const entries = await fs.readdir(here, { withFileTypes: true }).catch(() => {
    throw new Error(`${here} can't be opened`)
  })
  const parent = path.dirname(here)
  return {
    path: here,
    ...(parent !== here && { parent }),
    folders: entries
      .filter((e) => e.isDirectory() && !/^[.$]/.test(e.name) && e.name !== 'node_modules')
      .map((e) => ({ name: e.name, path: path.join(here, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

/** Characters and names Windows doesn't allow, which also keeps the name from reaching into another folder. */
const BAD_NAME = /[<>:"/\\|?*\x00-\x1f]|[. ]$|^\.{1,2}$|^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** Makes one new, empty folder for a new project, inside a folder that exists. Returns its path. */
export async function makeFolder(rawParent: string, rawName: string) {
  const parent = folderPath(rawParent)
  const name = rawName.trim()
  if (!name) throw new Error('Enter a name for the folder')
  if (name.length > 120 || BAD_NAME.test(name))
    throw new Error('A folder name can\'t contain < > : " / \\ | ? *, end in a dot or space, or be a name Windows reserves such as CON')
  if (!(await fs.stat(parent).catch(() => undefined))?.isDirectory()) throw new Error(`${parent} is not a folder`)
  const folder = path.join(parent, name)
  await fs.mkdir(folder).catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === 'EEXIST' ? `${name} already exists here` : `${folder} can't be made: ${e.code ?? e.message}`)
  })
  return folder
}

/** Takes over only what is known, with the expected types. */
export function taskInput(body: Record<string, unknown>): TaskInput {
  const text = (name: string) => {
    const value = body[name]
    if (value !== undefined && typeof value !== 'string') throw new Error(`${name} must be text`)
    return value?.trim() || undefined
  }
  const list = (name: string) => {
    const value = body[name] ?? []
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new Error(`${name} must be a list of paths`)
    const paths = value.map((v: string) => v.trim()).filter(Boolean)
    return paths.length ? paths : undefined
  }
  const number = (name: string, max: number) => {
    const value = body[name]
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !(value >= 1 && value <= max)) throw new Error(`${name} must be a number from 1 to ${max}`)
    return value
  }
  const [folder, task, model, follows] = [text('folder'), text('task'), text('model'), text('follows')]
  const packages = list('packages')
  if (!folder || !task || !model) throw new Error('A task needs a folder, a description and a model')
  // Checks the id, as it becomes part of a path.
  if (follows) taskDir(follows)
  return {
    folder: folderPath(folder), task, model, include: list('include'), allow: list('allow'), check: text('check'), setup: text('setup'),
    local: body.local === true || undefined, image: text('image'), packages: packages && checkPackages(packages), screen: body.screen === true || undefined, maxSteps: number('maxSteps', 500), maxMinutes: number('maxMinutes', 1440), think: body.think === true || undefined,
    follows,
  }
}
