import fs from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Change, Inputs, Outputs } from '../shared/task-types.ts'
import { runProcess, type ProcessOptions } from './process.ts'
import { isSecret, matches } from './workspace.ts'

const MAX_FILES = 20_000
const MAX_TOTAL_BYTES = 500_000_000
const MAX_FILE_BYTES = 20_000_000
const MAX_NEW_FILES = 2_000
const MAX_PATCH_BYTES = 5_000_000

const SKIP = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.git', '.DS_Store']

/**
 * A private git history that records what went in and what came out. It is stored apart from the working copy, so
 * nothing in the container can reach it, and it ignores your own git settings.
 */
export class Snapshot {
  readonly repo: string
  readonly work: string

  constructor(dir: string) {
    this.repo = path.join(dir, 'repo.git')
    this.work = path.join(dir, 'work')
  }

  async git(args: string[], tree = this.work, options: ProcessOptions = {}) {
    const env: NodeJS.ProcessEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(this.repo, 'no-config'), GIT_LITERAL_PATHSPECS: '1' }
    for (const [key, value] of Object.entries(process.env)) if (!key.toUpperCase().startsWith('GIT_')) env[key] = value
    const settings = ['core.autocrlf=false', 'core.longpaths=true', 'core.fsmonitor=false', 'core.quotepath=false',
      `core.hooksPath=${path.join(this.repo, 'no-hooks')}`, 'commit.gpgsign=false', 'gc.auto=0',
      'user.name=ollama-agent', 'user.email=agent@localhost']
    const result = await runProcess(
      'git',
      [`--git-dir=${this.repo}`, `--work-tree=${tree}`, ...settings.flatMap((s) => ['-c', s]), ...args],
      { cwd: tree, maxBytes: 100_000_000, ...options, env },
    )
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim().slice(0, 500)}`)
    return result.stdout
  }

  async #list(args: string[], tree = this.work) {
    return (await this.git([...args, '-z'], tree)).toString().split('\0').filter(Boolean)
  }

  /** Lists what `create` would copy. Only reads from `folder`. */
  async preview(folder: string, include: string[] = []): Promise<Inputs> {
    await checkFolder(folder)
    await fs.mkdir(this.work, { recursive: true })
    await this.git(['init', '-q'])
    await fs.mkdir(path.join(this.repo, 'info'), { recursive: true })
    await fs.writeFile(path.join(this.repo, 'info', 'exclude'), SKIP.join('\n') + '\n')
    // Outranks the project's own .gitattributes: keep every byte, and never start a filter program.
    await fs.writeFile(path.join(this.repo, 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n')

    return await this.#inputs(folder, include)
  }

  /**
   * Copies the allowed files of `folder` into the working copy. Only reads from `folder`. An empty folder is a new
   * project, but a filter that matches nothing is a mistake.
   */
  async create(folder: string, include: string[] = []): Promise<Inputs> {
    const inputs = await this.preview(folder, include)
    if (!inputs.files.length && include.length) throw new Error(`No files in ${folder} match ${include.join(', ')}`)
    if (inputs.files.length) {
      await this.git(['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], folder, {
        input: inputs.files.map((f) => f.path).join('\0'),
      })
    }
    await this.git(['commit', '-q', '--allow-empty', '-m', 'input'], folder)
    await this.git(['reset', '-q', '--hard'])
    await this.git(['tag', 'input'])
    await this.git(['tag', 'base'])
    return inputs
  }

  async #inputs(folder: string, include: string[]): Promise<Inputs> {
    const inputs: Inputs = { files: [], leftOut: [] }
    let total = 0
    for (const file of await this.#list(['ls-files', '--others', '--exclude-standard'], folder)) {
      const skip = (reason: string) => inputs.leftOut.push({ path: file, reason })
      if (!matches(file, include)) continue
      if (file.endsWith('/')) {
        skip('a git repository of its own')
        continue
      }
      if (isSecret(file)) {
        skip('may hold passwords or keys')
        continue
      }
      const stat = await fs.lstat(path.join(folder, file))
      if (!stat.isFile()) {
        skip('a link or special file')
        continue
      }
      if (stat.size > MAX_FILE_BYTES) {
        skip('larger than 20 MB')
        continue
      }
      total += stat.size
      inputs.files.push({ path: file, bytes: stat.size })
      if (inputs.files.length > MAX_FILES || total > MAX_TOTAL_BYTES)
        throw new Error('The folder has more than 20,000 files or 500 MB. Narrow it down with --include or a .gitignore.')
    }
    return inputs
  }

  /** A .git folder made in the container would be read by git here, along with any programs it names. */
  async #removeGitFolders(dir = this.work) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.name.toLowerCase().replace(/[. ]+$/, '') === '.git') await fs.rm(full, { recursive: true, force: true })
      else if (entry.isDirectory() && entry.name !== 'node_modules') await this.#removeGitFolders(full)
    }
  }

  /** Setup may touch files, for example a lock file. Those changes are not the model's and stay out of the patch. */
  async markBase() {
    await this.#removeGitFolders()
    await this.git(['add', '-A'])
    await this.git(['commit', '-q', '--allow-empty', '-m', 'setup'])
    await this.git(['tag', '-f', 'base'])
  }

  /**
   * Adds the changes of an earlier task on top, as one step of their own, so they are part of the result but are not
   * held against this task's allowed files.
   */
  async addEarlier(patch: string) {
    try {
      await this.git(['apply', '--check', patch])
    } catch (e) {
      throw new Error(`The changes of the earlier task no longer fit your folder. Its files were probably edited since. ${(e as Error).message}`)
    }
    await this.git(['apply', patch])
    await this.git(['add', '-A'])
    await this.git(['commit', '-q', '--allow-empty', '-m', 'earlier'])
  }

  /**
   * Records the allowed changes and puts everything else back, so a check that runs afterwards tests exactly what
   * will be handed over. Call only while nothing runs in the container.
   */
  async collect(allow: string[] = []): Promise<Outputs> {
    await this.#removeGitFolders()
    const fresh = await this.#list(['ls-files', '--others', '--exclude-standard'])
    if (fresh.length > MAX_NEW_FILES) throw new Error(`The task created ${fresh.length} files, more than the limit of ${MAX_NEW_FILES}`)
    await this.git(['add', '-A'])
    const discarded: Outputs['discarded'] = []
    // Each record is ":oldmode newmode oldhash newhash status", then the path.
    const raw = await this.#list(['diff-index', '--cached', '--no-renames', 'HEAD'])
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const mode = raw[i].split(' ')[1]
      const file = raw[i + 1]
      const size = mode === '000000' ? 0 : ((await fs.lstat(path.join(this.work, file)).catch(() => undefined))?.size ?? 0)
      const reason = !matches(file, allow)
        ? 'outside the files this task may change'
        : isSecret(file)
          ? 'may hold passwords or keys'
          : mode === '120000' || mode === '160000'
            ? 'a link'
            : size > MAX_FILE_BYTES
              ? 'larger than 20 MB'
              : undefined
      if (reason) discarded.push({ path: file, reason })
    }
    if (discarded.length) {
      await this.git(['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul', 'HEAD'], this.work, {
        input: discarded.map((d) => d.path).join('\0'),
      })
    }
    await this.git(['commit', '-q', '--allow-empty', '-m', 'work'])
    await this.restore()
    return { changes: await this.changes(), discarded }
  }

  /** Puts the working copy back to what was last recorded. Ignored files such as build caches stay. */
  async restore() {
    await this.#removeGitFolders()
    await this.git(['reset', '-q', '--hard'])
    await this.git(['clean', '-q', '-f', '-d'])
  }

  async changes(): Promise<Change[]> {
    const list = await this.#list(['diff', '--no-renames', '--name-status', 'base', 'HEAD'])
    const kinds: Record<string, Change['kind']> = { A: 'added', D: 'deleted' }
    return Array.from({ length: list.length / 2 }, (_, i) => ({ kind: kinds[list[2 * i]] ?? 'changed', path: list[2 * i + 1] }))
  }

  async patch() {
    const patch = await this.git(['diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', 'base', 'HEAD'])
    if (patch.length > MAX_PATCH_BYTES) throw new Error('The changes are larger than the limit of 5 MB')
    return patch
  }

  /**
   * Writes the recorded changes into `folder`, or takes them out again, all or nothing. Uses the private git, so your
   * repository's index stays as it is.
   */
  async apply(folder: string, undo = false) {
    const args = ['apply', ...(undo ? ['-R'] : []), path.join(path.dirname(this.repo), 'changes.patch')]
    try {
      await this.git([...args, '--check'], folder)
    } catch (e) {
      throw new Error(`Nothing was written, because the changes no longer fit your folder. Its files were probably edited since. ${(e as Error).message}`)
    }
    await this.git(args, folder)
  }
}

async function checkFolder(folder: string) {
  if (!(await fs.stat(folder).catch(() => undefined))?.isDirectory()) throw new Error(`${folder} is not a folder`)
  const real = await fs.realpath(folder)
  const home = await fs.realpath(homedir())
  const toHome = path.relative(real, home)
  if (path.parse(real).root === real || (!toHome.startsWith('..') && !path.isAbsolute(toHome)))
    throw new Error(`${folder} is too broad: it contains your whole user folder or drive. Pick a project folder.`)
}
