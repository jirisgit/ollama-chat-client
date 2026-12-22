import fs from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CommandResult } from './container.ts'
import { EditError, replaceOnce } from './edit.ts'
import type { ToolDefinition } from './ollama.ts'
import { clean, shorten } from './text.ts'
import { isSecret, matches, PathError, type Workspace } from './workspace.ts'

const MAX_LINES = 200
const MAX_RESULT = 8_000
const MAX_FILE_BYTES = 1_000_000
const MAX_WALK = 5_000
const COMMAND_LIMIT_MS = 5 * 60_000
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', 'venv', '__pycache__', 'target', 'coverage'])

export type ToolResult = {
  text: string
  error?: boolean
  changedFile?: string
  finish?: { summary: string; blocked: boolean; testCommand?: string }
}

class ArgumentError extends Error {}

type Property = { type: 'string' | 'integer' | 'boolean'; description: string }

const tool = (name: string, description: string, properties: Record<string, Property>, required: string[]): ToolDefinition => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
})
const text = (description: string): Property => ({ type: 'string', description })
const integer = (description: string): Property => ({ type: 'integer', description })

export const TOOLS: ToolDefinition[] = [
  tool('list_files', 'List files and folders.', { path: text('Folder, default is the project folder') }, []),
  tool('read_file', `Read a text file, up to ${MAX_LINES} lines at a time. Each line starts with its number.`, {
    path: text('File to read'),
    start_line: integer('First line, default 1'),
    end_line: integer('Last line'),
  }, ['path']),
  tool('search', 'Search all files for a regular expression, ignoring case.', {
    pattern: text('Regular expression'),
    path: text('Folder or file to search in'),
  }, ['pattern']),
  tool('edit_file', 'Replace one piece of text in a file. old_text must appear exactly once.', {
    path: text('File to change'),
    old_text: text('Exact text now in the file, without line numbers'),
    new_text: text('Text to put in its place'),
    line: integer('Line where old_text starts. Only needed if old_text appears more than once'),
  }, ['path', 'old_text', 'new_text']),
  tool('write_file', 'Create a new file, or replace a whole file.', {
    path: text('File to write'),
    content: text('Complete content'),
  }, ['path', 'content']),
  tool('run_command', 'Run a shell command in the project folder, for example tests. There is no network.', {
    command: text('Command for sh'),
  }, ['command']),
  tool('finish_task', 'Call this once when the task is done, or when it can\'t be done.', {
    summary: text('What you changed, or why it can\'t be done'),
    blocked: { type: 'boolean', description: 'true if the task can\'t be done' },
    test_command: text('Command that tests what you did, such as python -m unittest. It must fail if something is broken.'),
  }, ['summary']),
]

/** Names other tools use for the same thing. */
const ALIASES: Record<string, string[]> = {
  path: ['file_path', 'filepath', 'filename', 'file', 'directory', 'dir'],
  old_text: ['old_string', 'old', 'search'],
  new_text: ['new_string', 'new', 'replace', 'replacement'],
  content: ['contents', 'text', 'file_text'],
  pattern: ['query', 'regex'],
  command: ['cmd'],
  line: ['line_number', 'lineno', 'start_line'],
}

/** Returns the arguments with the expected names and types, or throws with a message for the model. */
export function checkArguments(definition: ToolDefinition, given: Record<string, unknown>) {
  const { properties, required } = definition.function.parameters as { properties: Record<string, Property>; required: string[] }
  const args: Record<string, string | number | boolean> = {}
  for (const [name, { type }] of Object.entries(properties)) {
    const key = [name, ...(ALIASES[name] ?? [])].find((k) => given[k] !== undefined && given[k] !== null)
    if (key === undefined) {
      if (required.includes(name)) throw new ArgumentError(`${definition.function.name} needs "${name}".`)
      continue
    }
    const value = given[key]
    if (type === 'integer') {
      const number = Number(value)
      if (!Number.isInteger(number)) throw new ArgumentError(`"${name}" must be a whole number.`)
      args[name] = number
    } else if (type === 'boolean') args[name] = value === true || value === 'true'
    else if (typeof value === 'string') args[name] = value
    else throw new ArgumentError(`"${name}" must be text.`)
  }
  return args
}

export class Toolbox {
  readonly #space: Workspace
  readonly #exec: (command: string, timeoutMs: number, signal?: AbortSignal) => Promise<CommandResult>
  readonly #allow: string[]
  readonly #searchLimitMs: number

  constructor(
    space: Workspace,
    exec: (command: string, timeoutMs: number, signal?: AbortSignal) => Promise<CommandResult>,
    allow: string[] = [],
    searchLimitMs = 20_000,
  ) {
    this.#searchLimitMs = searchLimitMs
    this.#space = space
    this.#exec = exec
    this.#allow = allow
  }

  /** Mistakes by the model come back as a result it can learn from. Anything else is thrown. */
  async run(name: string, given: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const definition = TOOLS.find((t) => t.function.name === name)
    if (!definition) return { error: true, text: `There is no tool "${name}". Use one of: ${TOOLS.map((t) => t.function.name).join(', ')}.` }
    try {
      const args = checkArguments(definition, given)
      const value = (key: string) => (args[key] as string | undefined) ?? ''
      switch (name) {
        case 'list_files': return { text: await this.#listFiles(value('path') || '.') }
        case 'read_file': return { text: await this.#readFile(value('path'), args.start_line as number, args.end_line as number) }
        case 'search': return { text: await this.#search(value('pattern'), value('path') || '.') }
        case 'edit_file': return await this.#editFile(value('path'), value('old_text'), value('new_text'), args.line as number | undefined)
        case 'write_file': return await this.#writeFile(value('path'), value('content'))
        case 'run_command': return await this.#runCommand(value('command'), signal)
        default: return {
          text: 'Noted.',
          finish: { summary: clean(value('summary')).slice(0, 2000), blocked: args.blocked === true, ...(value('test_command').trim() && { testCommand: value('test_command').trim().slice(0, 1000) }) },
        }
      }
    } catch (e) {
      if (e instanceof ArgumentError || e instanceof PathError || e instanceof EditError) return { error: true, text: e.message }
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { error: true, text: `${given.path ?? 'That'} does not exist. Use list_files or search to find the right path.` }
      if (code === 'EISDIR' || code === 'ENOTDIR' || code === 'EPERM' || code === 'EACCES')
        return { error: true, text: `${given.path ?? 'That'} is not a file that can be used this way.` }
      throw e
    }
  }

  /** Nearest files first. */
  async #walk(start: string) {
    if ((await fs.stat(start)).isFile()) return { files: [start], more: false }
    const files: string[] = []
    const queue = [start]
    while (queue.length) {
      const dir = queue.shift()!
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (!SKIP.has(entry.name)) queue.push(full)
        } else if (entry.isFile()) files.push(full)
        if (files.length >= MAX_WALK) return { files, more: true }
      }
    }
    return { files, more: false }
  }

  async #listFiles(folder: string) {
    const { files, more } = await this.#walk(await this.#space.resolve(folder))
    const names = files.slice(0, 200).map((f) => this.#space.relative(f)).sort()
    if (!names.length) return 'No files here.'
    const rest = files.length - names.length
    return names.join('\n') + (rest > 0 || more ? `\n[${more ? 'Many' : rest} more files. List a subfolder to see them.]` : '')
  }

  async #load(file: string) {
    const full = await this.#space.resolve(file)
    const { size } = await fs.stat(full)
    if (size > MAX_FILE_BYTES) throw new ArgumentError(`${file} is larger than 1 MB. Use search instead.`)
    const bytes = await fs.readFile(full)
    try {
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (content.includes('\0')) throw new TypeError()
      return { full, content }
    } catch {
      throw new ArgumentError(`${file} is not a text file.`)
    }
  }

  async #readFile(file: string, start = 1, end?: number) {
    const { content } = await this.#load(file)
    const lines = content.split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    if (!lines.length) return 'The file is empty.'
    const first = Math.max(1, start)
    if (first > lines.length) throw new ArgumentError(`${file} has only ${lines.length} lines.`)
    let last = Math.min(lines.length, end ?? Infinity, first + MAX_LINES - 1)
    if (last < first) throw new ArgumentError('end_line is before start_line.')
    const shown: string[] = []
    let size = 0
    for (let i = first; i <= last; i++) {
      const line = `${i}: ${lines[i - 1].length > 500 ? `${lines[i - 1].slice(0, 500)} [line shortened]` : lines[i - 1]}`
      size += line.length + 1
      if (size > MAX_RESULT && shown.length) {
        last = i - 1
        break
      }
      shown.push(line)
    }
    const note = last < lines.length || first > 1 ? `\n[Lines ${first}-${last} of ${lines.length}]` : ''
    return shown.join('\n') + note
  }

  async #search(pattern: string, where: string) {
    if (!pattern) throw new ArgumentError('pattern is empty.')
    const { files, more } = await this.#walk(await this.#space.resolve(where))
    const small: string[] = []
    for (const file of files) if ((await fs.stat(file)).size <= MAX_FILE_BYTES) small.push(this.#space.relative(file))
    const worker = new Worker(new URL('./search-worker.ts', import.meta.url), {
      workerData: { root: this.#space.root, files: small, pattern, limit: 50 },
    })
    const found = await new Promise<{ hits: string[]; total: number } | undefined>((resolve, reject) => {
      const timer = setTimeout(() => resolve(undefined), this.#searchLimitMs)
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => clearTimeout(timer))
    }).finally(() => worker.terminate())
    if (!found) throw new ArgumentError('The search took too long. Use a simpler pattern.')
    if (!found.total) return `No matches${more ? ' in the files searched. Try a subfolder' : ''}.`
    const note = found.total > found.hits.length ? `\n[${found.total - found.hits.length} more matches. Use a narrower pattern or path.]` : ''
    return shorten(found.hits.join('\n'), MAX_RESULT) + note
  }

  async #checkWrite(file: string) {
    const full = await this.#space.resolve(file)
    const name = this.#space.relative(full)
    if (!matches(name, this.#allow)) throw new ArgumentError(`This task may only change: ${this.#allow.join(', ')}.`)
    if (isSecret(name)) throw new ArgumentError(`${file} may hold passwords or keys and can't be written.`)
    return { full, name }
  }

  async #editFile(file: string, oldText: string, newText: string, line?: number): Promise<ToolResult> {
    const { name } = await this.#checkWrite(file)
    const { full, content } = await this.#load(file)
    await fs.writeFile(full, replaceOnce(content, oldText, newText, line))
    return { text: `Changed ${name}.`, changedFile: name }
  }

  async #writeFile(file: string, content: string): Promise<ToolResult> {
    if (content.length > MAX_FILE_BYTES) throw new ArgumentError('The content is larger than 1 MB.')
    const { full, name } = await this.#checkWrite(file)
    const before = await fs.readFile(full, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return undefined
      throw e
    })
    if (before === content) throw new ArgumentError('The file already has this content.')
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, content)
    return { text: `${before === undefined ? 'Created' : 'Replaced'} ${name}.`, changedFile: name }
  }

  async #runCommand(command: string, signal?: AbortSignal): Promise<ToolResult> {
    if (!command.trim()) throw new ArgumentError('command is empty.')
    const { code, output, timedOut } = await this.#exec(command, COMMAND_LIMIT_MS, signal)
    const end = timedOut ? 'The command was stopped because it took too long or used too much memory.' : `Exit code ${code}.`
    return { text: `${shorten(output.trim(), MAX_RESULT) || '(no output)'}\n${end}`, error: code !== 0 }
  }
}
