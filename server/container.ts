import fs from 'node:fs/promises'
import path from 'node:path'
import { isRunning, runProcess, type ProcessOptions } from './process.ts'
import { clean } from './text.ts'
import { MOUNT } from './workspace.ts'

/** Docker itself failed, as opposed to a command inside the container. */
export class ContainerError extends Error {}

export type CommandResult = { code: number; output: string; timedOut: boolean }

export async function docker(args: string[], options: ProcessOptions = {}) {
  try {
    return await runProcess('docker', args, options)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new ContainerError('Docker is not installed')
    throw e
  }
}

async function must(args: string[], options?: ProcessOptions) {
  const { code, stdout, stderr } = await docker(args, options)
  if (code !== 0) throw new ContainerError(`docker ${args[0]} failed: ${clean(stderr).trim().slice(0, 500)}`)
  return stdout.toString().trim()
}

export async function checkDocker() {
  // Much faster than "docker info", which can take very long on a busy computer.
  const { code, stdout, timedOut } = await docker(['version', '--format', '{{.Server.Os}}'], { timeoutMs: 30_000 })
  if (timedOut) throw new ContainerError('Docker did not answer within 30 seconds. It may still be starting, or the computer is very busy. Try again.')
  if (code !== 0) throw new ContainerError('Docker is not running. Start Docker Desktop and try again.')
  if (stdout.toString().trim() !== 'linux') throw new ContainerError('Docker must be set to Linux containers')
}

/** Removes containers whose program was ended before it could clean up. */
async function removeLeftovers() {
  const list = await must(['ps', '-a', '--filter', 'label=ollama-agent', '--format', '{{.Names}} {{.Label "ollama-agent"}}'])
  for (const line of list.split('\n').filter(Boolean)) {
    const [name, pid] = line.split(' ')
    if (!/^ollama-agent-[\w-]+$/.test(name) || isRunning(Number(pid) || 0)) continue
    await docker(['rm', '-f', name])
    await docker(['volume', 'rm', '-f', `${name}-modules`])
  }
}

/**
 * Where everything the model asks for is run. It sees the working copy and nothing else of this computer, has no
 * network once setup is done, and is frozen except while a command runs.
 */
export class Container {
  readonly name: string
  readonly #volume: string
  readonly #work: string
  #paused = false
  /** On Linux, files made in the container would belong to root. Docker Desktop and rootless Docker avoid that themselves. */
  #user?: string
  /** Commands run with a virtual screen, so programs with a window can be tested. */
  #screen = false

  private constructor(id: string, work: string) {
    this.name = `ollama-agent-${id}`
    this.#volume = `ollama-agent-${id}-modules`
    this.#work = work
  }

  static async start(id: string, work: string, image: string, setup: boolean, signal?: AbortSignal, screen = false) {
    if (!/^[a-z0-9][\w./:@-]*$/i.test(image)) throw new ContainerError(`${image} is not a Docker image name`)
    const box = new Container(id, work)
    box.#screen = screen
    if (process.platform === 'linux' && process.getuid?.()) {
      const security = await must(['info', '--format', '{{.OperatingSystem}} {{.SecurityOptions}}'])
      if (!/rootless|Docker Desktop/.test(security)) box.#user = `${process.getuid()}:${process.getgid!()}`
    }
    // Otherwise Docker creates it, as root.
    await fs.mkdir(path.join(work, 'node_modules'), { recursive: true })
    await removeLeftovers()
    if ((await docker(['image', 'inspect', image], { signal })).code !== 0) await must(['pull', '-q', image], { signal })
    try {
      await must([
        'run', '-d', '--init', '--name', box.name, '--label', `ollama-agent=${process.pid}`, '--hostname', 'sandbox',
        '--network', setup ? 'bridge' : 'none',
        '--cap-drop', 'ALL', ...['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID'].flatMap((c) => ['--cap-add', c]),
        '--security-opt', 'no-new-privileges',
        '--memory', '4g', '--memory-swap', '4g', '--cpus', '4', '--pids-limit', '512',
        '--mount', `type=bind,"source=${work}",target=${MOUNT}`,
        // Packages are kept out of the working copy: they are Linux builds, and many small files are slow there.
        '--mount', `type=volume,source=${box.#volume},target=${MOUNT}/node_modules`,
        '--workdir', MOUNT, '--env', 'CI=1', '--env', 'NO_COLOR=1',
        '--entrypoint', 'tail', image, '-f', '/dev/null',
      ], { signal })
      return box
    } catch (e) {
      await box.remove()
      throw e
    }
  }

  /** Cuts the network and then asks Docker what the container can really reach. */
  async seal() {
    if (this.#user) await must(['exec', this.name, 'chown', '-R', this.#user, MOUNT])
    const inspect = async () => JSON.parse(await must(['inspect', this.name]))[0]
    for (const network of Object.keys((await inspect()).NetworkSettings.Networks))
      if (network !== 'none') await must(['network', 'disconnect', '-f', network, this.name])
    const { HostConfig, NetworkSettings, Mounts } = await inspect()
    const problems = [
      Object.keys(NetworkSettings.Networks).some((n) => n !== 'none') && 'it still has a network',
      HostConfig.Privileged && 'it is privileged',
      !HostConfig.CapDrop?.includes('ALL') && 'it has extra rights',
      Mounts.some((m: { Type: string; Destination: string }) =>
        !(m.Type === 'bind' && m.Destination === MOUNT) && m.Type !== 'volume') && 'it can see other folders',
      Mounts.filter((m: { Type: string }) => m.Type === 'bind').length !== 1 && 'it can see other folders',
    ].filter(Boolean)
    if (problems.length) throw new ContainerError(`The container is not isolated: ${problems.join(', ')}`)
    // Also ends anything setup left running.
    await must(['restart', '-t', '0', this.name])
    await this.#pause()
  }

  async #pause() {
    if (!this.#paused) await must(['pause', this.name])
    this.#paused = true
  }

  async #resume() {
    if (this.#paused) await must(['unpause', this.name])
    this.#paused = false
  }

  /** Runs one command. Outside of setup the container is frozen again before this returns. */
  async exec(command: string, timeoutMs: number, { signal, setup = false }: { signal?: AbortSignal; setup?: boolean } = {}): Promise<CommandResult> {
    await this.#resume()
    const seconds = Math.ceil(timeoutMs / 1000)
    const { code, stdout, stderr, timedOut } = await docker(
      // stderr joins stdout so the output reads in order.
      ['exec', ...(this.#user && !setup ? ['--user', this.#user, '--env', 'HOME=/tmp'] : []), this.name, 'timeout', '-k', '5', String(seconds),
        ...(this.#screen && !setup ? ['xvfb-run', '-a', '-s', '-screen 0 1280x800x24'] : []), 'sh', '-c', 'exec 2>&1; eval "$1"', 'sh', command],
      { signal, timeoutMs: timeoutMs + 20_000, maxBytes: 200_000 },
    )
    if (timedOut) await must(['restart', '-t', '0', this.name])
    if (code !== 0 && (await docker(['inspect', '-f', '{{.State.Running}}', this.name])).stdout.toString().trim() !== 'true')
      throw new ContainerError(`The container stopped: ${clean(stderr).trim().slice(0, 300)}`)
    if (!setup) await this.#pause()
    const late = timedOut || code === 124 || code === 137
    return { code: code ?? 124, output: clean(stdout.toString() + stderr), timedOut: late }
  }

  async remove() {
    await docker(['rm', '-f', this.name])
    await docker(['volume', 'rm', '-f', this.#volume])
  }

  get work() {
    return this.#work
  }
}
