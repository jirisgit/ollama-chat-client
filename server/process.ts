import { spawn } from 'node:child_process'

export type ProcessResult = { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean; cut: boolean }

export type ProcessOptions = {
  cwd?: string
  env?: NodeJS.ProcessEnv
  input?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Output beyond this is dropped from the middle, so endless output can't fill memory. */
  maxBytes?: number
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

/** Runs a program directly, without a shell. Only used for git and docker, never for text from a model. */
export function runProcess(file: string, args: string[], options: ProcessOptions = {}): Promise<ProcessResult> {
  const { cwd, env, input, signal, timeoutMs, maxBytes = 1_000_000 } = options
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(file, args, { cwd, env, windowsHide: true, stdio: 'pipe' })
    const out = new Capture(maxBytes)
    const err = new Capture(maxBytes)
    let timedOut = false
    const timer = timeoutMs && setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    const abort = () => child.kill()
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
