import fs from 'node:fs/promises'
import path from 'node:path'
import type { CommandResult } from './container.ts'
import { runProcess } from './process.ts'
import { clean } from './text.ts'

/** On Windows, the sh that comes with git, which this app needs anyway. */
async function findShell() {
  if (process.platform !== 'win32') return '/bin/sh'
  const { stdout } = await runProcess('git', ['--exec-path'], { timeoutMs: 15_000 }).catch(() => ({ stdout: '' }))
  // Such as C:/Program Files/Git/mingw64/libexec/git-core.
  for (let dir = path.resolve(stdout.toString().trim() || '.'); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const shell = path.join(dir, 'bin', 'sh.exe')
    if (await fs.access(shell).then(() => true, () => false)) return shell
  }
  throw new Error('Working without Docker needs the shell that comes with Git for Windows (sh.exe), which was not found.')
}

/** Settings of npm and git that belong to this app and not to the project, and values that look like passwords. */
const PRIVATE = /^(npm_|git_|node_options$|init_cwd$)|token|secret|passw|credential|api_?key|private_?key|access_?key/i

const environment = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !PRIVATE.test(name))),
  CI: '1', NO_COLOR: '1',
})

/**
 * Stands in for the container when a task runs without Docker. Nothing is isolated: commands start in the working copy,
 * but run with the user's rights and network. Only used when the user asked for it.
 */
export class LocalBox {
  readonly #work: string
  readonly #shell: string

  private constructor(work: string, shell: string) {
    this.#work = work
    this.#shell = shell
  }

  static async start(_id: string, work: string) {
    return new LocalBox(work, await findShell())
  }

  async exec(command: string, timeoutMs: number, { signal }: { signal?: AbortSignal } = {}): Promise<CommandResult> {
    const { code, stdout, stderr, timedOut } = await runProcess(
      // stderr joins stdout so the output reads in order.
      this.#shell, ['-c', 'exec 2>&1; eval "$1"', 'sh', command],
      { cwd: this.#work, env: environment(), signal, timeoutMs, maxBytes: 200_000, tree: true },
    )
    return { code: timedOut ? 124 : code ?? 124, output: clean(stdout.toString() + stderr), timedOut }
  }

  /** There is nothing to seal or remove. The working copy is deleted by the task. */
  async seal() {}
  async remove() {}
}

export const checkLocal = async () => void (await findShell())
