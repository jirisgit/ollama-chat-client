import { spawn, type ChildProcess } from 'node:child_process'

export type ProcessResult = { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean; cut: boolean }

export type ProcessOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  input?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Output beyond this is dropped from the middle, so endless output can't fill memory. */
  maxBytes?: number
  /**
   * For a shell that starts other programs: ends those too, and doesn't wait for one left running in the background.
   * On Windows, one whose parent has already ended can't be found and goes on.
   */
  tree?: boolean
}

/** How long to wait for remaining output after the program itself has ended. */
const GRACE_MS = 1_000

function endTree(child: ChildProcess) {
  if (!child.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
  else {
    try {
      // The whole process group.
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // It has already ended.
    }
  }
}

/** Collects a stream, keeping its first and last part. */
class Capture {
  #head: Buffer[] = []
  #tail: Buffer[] = []
  #headSize = 0
  #tailSize = 0
  readonly #half: number
  cut = false

  constructor(max: number) {
    this.#half = max / 2
  }

  add(chunk: Buffer) {
    const room = this.#half - this.#headSize
    if (room > 0) {
      const part = chunk.subarray(0, room)
      this.#head.push(part)
      this.#headSize += part.length
      chunk = chunk.subarray(part.length)
    }
    if (!chunk.length) return
    this.#tail.push(chunk)
    this.#tailSize += chunk.length
    while (this.#tailSize - this.#tail[0].length >= this.#half) {
      this.#tailSize -= this.#tail.shift()!.length
      this.cut = true
    }
  }

  get bytes() {
    return Buffer.concat([...this.#head, ...this.#tail])
  }
}

/** Runs a program directly, without a shell of its own. Text from a model only gets here through a container or local.ts. */
export function runProcess(file: string, args: string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  const { cwd, env, input, signal, timeoutMs, maxBytes = 1_000_000, tree = false } = options
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: 'pipe', detached: tree && process.platform !== 'win32' })
    const end = () => (tree ? endTree(child) : child.kill())
    const out = new Capture(maxBytes)
    const err = new Capture(maxBytes)
    let timedOut = false
    const timer = timeoutMs && setTimeout(() => {
      timedOut = true
      end()
    }, timeoutMs)
    const abort = end
    signal?.addEventListener('abort', abort)
    const finish = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    child.stdout.on('data', (d: Buffer) => out.add(d))
    child.stderr.on('data', (d: Buffer) => err.add(d))
    child.on('error', (e) => {
      finish()
      reject(e)
    })
    if (tree) child.on('exit', () => {
      if (process.platform !== 'win32') endTree(child)
      // A program left running may hold the output open, which would delay "close" until it ends.
      setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
      }, GRACE_MS).unref()
    })
    child.on('close', (code) => {
      finish()
      if (signal?.aborted) reject(signal.reason)
      else resolve({ code, stdout: out.bytes, stderr: err.bytes.toString(), timedOut, cut: out.cut || err.cut })
    })
    // The program may end before reading its input.
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

/** Whether the program with this process id still runs. */
export const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
