import http from 'node:http'
import https from 'node:https'

export type WireToolCall = { id?: string; function: { name: string; arguments: Record<string, unknown> } }

/** A message as Ollama's /api/chat takes it. */
export type WireMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  thinking?: string
  tool_calls?: WireToolCall[]
  tool_name?: string
  tool_call_id?: string
}

export type ToolDefinition = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type ModelInfo = { name: string; digest: string; tools: boolean; thinking: boolean; context: number }

export type ToolCall = { id?: string; name: string; args: Record<string, unknown>; problem?: string }

export type Turn = {
  content: string
  thinking: string
  calls: ToolCall[]
  /** The model ran into its token limit. */
  truncated: boolean
  promptTokens: number
  outputTokens: number
  outputMs: number
  /** Time Ollama spent reading the prompt. */
  promptMs: number
  loadMs: number
  /** Why Ollama stopped, such as stop, length or load. */
  doneReason: string
}

export type ChatRequest = {
  model: ModelInfo
  messages: WireMessage[]
  tools: ToolDefinition[]
  options: Record<string, number>
  think?: boolean
  signal?: AbortSignal
  onText?: (kind: 'content' | 'thinking', text: string) => void
  /** A JSON schema the answer must follow. */
  format?: Record<string, unknown>
  /** How long Ollama keeps the model loaded afterwards, such as '10m', or 0 to unload it. */
  keepAlive?: string | number
}

/** Ollama could not be reached, as opposed to Ollama answering with an error. */
export class Unreachable extends Error {}

/** Ollama answered with an error while the model was writing, for example about a tool call it couldn't read. */
export class ModelError extends Error {
  /** What the model wrote before the error. */
  readonly partial: string
  constructor(message: string, partial: string) {
    super(message)
    this.partial = partial
  }
}

/** Ollama's own reader failed on a tool call the model wrote, such as bad JSON or a mangled tool name. */
export const isUnreadableCall = (e: unknown) =>
  e instanceof ModelError &&
  /tool call|parsing|tool '[^']*' not found|invalid character|unexpected end of JSON|cannot unmarshal|looking for beginning/i.test(e.message)

/** Loading a large model and reading a full prompt can take minutes without a byte arriving. */
const SILENCE_LIMIT_MS = 20 * 60_000

type Chunk = {
  status?: string
  digest?: string
  total?: number
  completed?: number
  message?: { content?: string; thinking?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] }
  done_reason?: string
  prompt_eval_count?: number
  prompt_eval_duration?: number
  eval_count?: number
  eval_duration?: number
  load_duration?: number
  error?: string
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function toCall(id: string | undefined, name: string, raw: unknown): ToolCall {
  let args = raw ?? {}
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args || '{}')
    } catch {
      return { id, name, args: {}, problem: 'The arguments were not valid JSON.' }
    }
  }
  return isObject(args) ? { id, name, args } : { id, name, args: {}, problem: 'The arguments must be a JSON object.' }
}

/**
 * Some models write a tool call as text. Only accepted when it names a known tool and is clearly meant as a call:
 * inside call tags, or as JSON that makes up the end of the answer.
 */
export function callsFromText(content: string, names: string[]): { calls: ToolCall[]; rest: string } {
  const patterns = [
    /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g,
    /\[TOOL_CALLS\]\s*(\[[\s\S]*\])\s*$/g,
    /```(?:json|tool_call)?\s*([[{][\s\S]*?[\]}])\s*```\s*$/g,
    /^\s*([[{][\s\S]*[\]}])\s*$/g,
  ]
  for (const pattern of patterns) {
    const calls: ToolCall[] = []
    for (const [, json] of content.matchAll(pattern)) {
      let parsed: unknown
      try {
        parsed = JSON.parse(json)
      } catch {
        continue
      }
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        const call = isObject(item) && isObject(item.function) ? item.function : item
        if (!isObject(call)) continue
        const name = call.name ?? call.tool ?? call.function
        const args = call.arguments ?? call.parameters ?? call.args
        if (typeof name === 'string' && names.includes(name) && args !== undefined) calls.push(toCall(undefined, name, args))
      }
    }
    if (calls.length) return { calls, rest: content.replace(pattern, '').trim() }
  }
  return { calls: [], rest: content }
}

export class Ollama {
  readonly base: string

  constructor(base: string) {
    this.base = base
  }

  /** Calls Ollama and passes each JSON line to onLine. node:http because fetch gives up after 5 silent minutes. */
  #request(method: string, route: string, body: unknown, signal: AbortSignal | undefined, onLine: (line: Chunk) => void) {
    const url = new URL(route, this.base)
    const lost = (e: Error) => new Unreachable(`Can't reach Ollama at ${this.base} (${e.message})`)
    return new Promise<void>((resolve, reject) => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.request(url, { method, signal, headers: { 'Content-Type': 'application/json' } }, (res) => {
        const status = res.statusCode ?? 0
        res.setEncoding('utf8')
        let buffer = ''
        const take = (line: string) => {
          if (!line.trim()) return
          const chunk = JSON.parse(line) as Chunk
          if (chunk.error) throw new Error(chunk.error)
          onLine(chunk)
        }
        const guard = (work: () => void) => {
          try {
            work()
          } catch (e) {
            if ([502, 503, 504].includes(status)) reject(lost(new Error(`HTTP ${status}`)))
            else reject(e instanceof SyntaxError ? new Error(`Ollama sent an unreadable answer (HTTP ${status})`) : e)
            req.destroy()
          }
        }
        res.on('data', (text: string) => {
          buffer += text
          const lines = buffer.split('\n')
          buffer = lines.pop()!
          guard(() => lines.forEach(take))
        })
        res.on('end', () =>
          guard(() => {
            take(buffer)
            if (status >= 400) throw new Error(`Ollama answered with HTTP ${status}`)
            resolve()
          }),
        )
        res.on('error', (e) => reject(signal?.aborted ? signal.reason : lost(e)))
      })
      req.setSocketKeepAlive(true, 30_000)
      req.setTimeout(SILENCE_LIMIT_MS, () => req.destroy(new Error('no answer for 20 minutes')))
      req.on('error', (e) => reject(signal?.aborted ? signal.reason : lost(e)))
      req.end(body === undefined ? undefined : JSON.stringify(body))
    })
  }

  /** Downloads a model to the Ollama server. Ollama keeps what it has when stopped, and continues from there. */
  async pull(name: string, signal: AbortSignal, onProgress: (step: string, completed: number, total: number) => void) {
    const parts = new Map<string, { completed: number; total: number }>()
    let finished = false
    await this.#request('POST', '/api/pull', { model: name }, signal, ({ status = '', digest, total = 0, completed = 0 }) => {
      if (digest && total) parts.set(digest, { total, completed })
      if (status === 'success') finished = true
      const sum = (key: 'completed' | 'total') => [...parts.values()].reduce((n, p) => n + p[key], 0)
      onProgress(status, sum('completed'), sum('total'))
    })
    if (!finished) throw new Unreachable('The connection to Ollama closed before the download was finished')
  }

  /** Names of all installed models, smallest first. */
  async list(): Promise<string[]> {
    let tags: { models?: { name: string; size: number }[] } = {}
    await this.#request('GET', '/api/tags', undefined, undefined, (line) => (tags = line as typeof tags))
    return (tags.models ?? []).sort((a, b) => a.size - b.size).map((m) => m.name)
  }

  async info(name: string): Promise<ModelInfo> {
    type Show = { capabilities?: string[]; model_info?: Record<string, unknown> }
    type Tags = { models?: { name: string; digest: string }[] }
    let show: Show = {}
    let tags: Tags = {}
    await this.#request('POST', '/api/show', { model: name }, undefined, (line) => (show = line as Show))
    await this.#request('GET', '/api/tags', undefined, undefined, (line) => (tags = line as Tags))
    const context = Object.entries(show.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1]
    return {
      name,
      digest: tags.models?.find((m) => m.name === name || m.name === `${name}:latest`)?.digest ?? 'unknown',
      tools: (show.capabilities?.includes('tools') && show.capabilities.includes('completion')) ?? false,
      thinking: show.capabilities?.includes('thinking') ?? false,
      context: typeof context === 'number' ? context : 8192,
    }
  }

  /** The models Ollama has loaded now, and how much of each is in graphics memory. */
  async running() {
    type Ps = { models?: { name: string; size: number; size_vram: number; context_length?: number }[] }
    let ps: Ps = {}
    await this.#request('GET', '/api/ps', undefined, undefined, (line) => (ps = line as Ps))
    return ps.models ?? []
  }

  async chat({ model, messages, tools, options, think = false, signal, onText, format, keepAlive }: ChatRequest): Promise<Turn> {
    const turn: Turn = {
      content: '', thinking: '', calls: [], truncated: false, promptTokens: 0, outputTokens: 0, outputMs: 0, promptMs: 0, loadMs: 0, doneReason: '',
    }
    // gpt-oss can't turn reasoning off, only down.
    const level = /gpt-oss/.test(model.name) ? (think ? 'medium' : 'low') : think
    let finished = false
    await this.#request(
      'POST',
      '/api/chat',
      { model: model.name, messages, tools, options, ...(model.thinking && { think: level }), ...(format && { format }), ...(keepAlive !== undefined && { keep_alive: keepAlive }) },
      signal,
      (chunk) => {
        const { content = '', thinking = '', tool_calls = [] } = chunk.message ?? {}
        turn.content += content
        turn.thinking += thinking
        if (thinking) onText?.('thinking', thinking)
        if (content) onText?.('content', content)
        for (const call of tool_calls) turn.calls.push(toCall(call.id, call.function?.name ?? '', call.function?.arguments))
        if (!('done' in chunk) || !chunk.done) return
        finished = true
        turn.truncated = chunk.done_reason === 'length'
        turn.promptTokens = chunk.prompt_eval_count ?? 0
        turn.outputTokens = chunk.eval_count ?? 0
        turn.outputMs = (chunk.eval_duration ?? 0) / 1e6
        turn.promptMs = (chunk.prompt_eval_duration ?? 0) / 1e6
        turn.doneReason = chunk.done_reason ?? ''
        turn.loadMs = (chunk.load_duration ?? 0) / 1e6
      },
    ).catch((e: unknown) => {
      if (e instanceof Unreachable || signal?.aborted || !(e instanceof Error)) throw e
      throw new ModelError(e.message, turn.content)
    })
    if (!finished) throw new Unreachable('The connection to Ollama closed before the answer was finished')
    if (!turn.calls.length) {
      const { calls, rest } = callsFromText(turn.content, tools.map((t) => t.function.name))
      turn.calls = calls
      turn.content = rest
    }
    return turn
  }
}
