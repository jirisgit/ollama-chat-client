import type { TaskStep } from '../shared/task-types.ts'
import { clean, shorten } from './text.ts'

const MAX_TEXT = 8_000

/** Keeps what happened during a task, for the page and for later. Steps are only added, so a page can ask for new ones. */
export class StepRecord {
  readonly #steps: TaskStep[] = []
  readonly #start = performance.now()
  /** Text arrives word by word. It is joined until something else happens or somebody reads. */
  #open?: { kind: 'thinking' | 'text'; text: string; at: number }

  /** Seconds since the start. */
  get elapsed() {
    return Math.round((performance.now() - this.#start) / 100) / 10
  }

  #flush() {
    if (this.#open) this.#steps.push({ ...this.#open, text: clean(this.#open.text) })
    this.#open = undefined
  }

  text(kind: 'thinking' | 'text', text: string) {
    if (this.#open?.kind !== kind) this.#flush()
    this.#open ??= { kind, text: '', at: this.elapsed }
    this.#open.text += text
  }

  stage(text: string) {
    this.#flush()
    this.#steps.push({ kind: 'stage', text: clean(text), at: this.elapsed })
  }

  call(name: string, args: Record<string, unknown>) {
    this.#flush()
    const shown = Object.entries(args).map(([key, value]) => [key, shorten(clean(typeof value === 'string' ? value : JSON.stringify(value) ?? ''), MAX_TEXT)])
    this.#steps.push({ kind: 'call', name: clean(name), args: Object.fromEntries(shown), at: this.elapsed })
  }

  result(text: string, error: boolean, ms: number) {
    this.#steps.push({ kind: 'result', text: shorten(clean(text), MAX_TEXT), error, seconds: Math.round(ms / 100) / 10, at: this.elapsed })
  }

  since(index = 0) {
    this.#flush()
    return this.#steps.slice(index)
  }
}
