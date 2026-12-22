import { isUnreadableCall, type ChatRequest, type ModelError, type ModelInfo, type Turn, type WireMessage } from './ollama.ts'
import type { ToolResult } from './tools.ts'
import { TOOLS } from './tools.ts'

export type LoopOptions = {
  chat: (request: ChatRequest) => Promise<Turn>
  runTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<ToolResult>
  model: ModelInfo
  options: Record<string, number>
  think?: boolean
  /** Grows as the loop runs. Only added to, so Ollama can reuse what it has already read. */
  messages: WireMessage[]
  /** Shared between several calls, so retries count towards the same limit. */
  steps: { used: number; max: number }
  signal?: AbortSignal
  onText?: ChatRequest['onText']
  onTurn?: (turn: Turn) => void
  /** Before a tool runs, which can take minutes. */
  onCall?: (name: string, args: Record<string, unknown>) => void
  onTool?: (name: string, args: Record<string, unknown>, result: ToolResult, ms: number) => void
  /** Something went wrong that the model is asked to correct. */
  onProblem?: (text: string) => void
}

export type LoopEnd = { reason: 'finished' | 'blocked' | 'answered' | 'steps' | 'repeating'; summary: string; testCommand?: string }

/** Unreadable tool calls in a row before the task ends. */
const MAX_UNREADABLE = 3

/** Ollama silently drops the start of a conversation that doesn't fit, so this stays well below the limit. */
const FULL = 0.75

const sizeOf = (messages: WireMessage[]) =>
  messages.reduce((n, m) => n + m.content.length + (m.thinking?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0)

/**
 * Makes room once the conversation is nearly full: first by dropping old tool results, then whole old steps. Done
 * rarely and thoroughly, because Ollama has to read everything again afterwards.
 */
export function makeRoom(messages: WireMessage[], maxChars: number, changed: Iterable<string> = []) {
  if (sizeOf(messages) <= maxChars) return false
  const results = messages.filter((m) => m.role === 'tool')
  for (const m of results.slice(0, -2))
    if (m.content.length > 200) m.content = `[Result of ${m.tool_name} removed to save space. Call it again if you need it.]`
  for (const m of messages.slice(0, -4)) delete m.thinking
  if (sizeOf(messages) <= maxChars * 0.7) return true

  const files = [...changed]
  const note = `\n\n[Earlier steps were removed to save space.${files.length ? ` Files changed so far: ${files.join(', ')}.` : ''}]`
  const task = messages.findIndex((m) => m.role === 'user')
  while (sizeOf(messages) > maxChars * 0.7) {
    // A step is an answer plus everything up to the next answer. The last two stay.
    const starts = messages.flatMap((m, i) => (m.role === 'assistant' && i > task ? [i] : []))
    if (starts.length <= 2) break
    messages.splice(starts[0], starts[1] - starts[0])
    if (!messages[task].content.endsWith(note)) messages[task].content += note
  }
  for (const m of messages.filter((m) => m.role === 'tool'))
    if (sizeOf(messages) > maxChars && m.content.length > 2000) m.content = `${m.content.slice(0, 2000)}\n[shortened]`
  if (sizeOf(messages) > maxChars) throw new Error('The task does not fit into the model\'s context')
  return true
}

/** Lets the model work until it calls finish_task, answers without a tool, or hits a limit. */
export async function runLoop(o: LoopOptions): Promise<LoopEnd> {
  const { messages, steps } = o
  const seen = new Map<string, number>()
  const changed = new Set<string>()
  const toolChars = JSON.stringify(TOOLS).length
  let charsPerToken = 3
  let nudges = 0
  let unreadable = 0
  const names = TOOLS.map((t) => t.function.name).join(', ')

  while (steps.used < steps.max) {
    o.signal?.throwIfAborted()
    const room = o.options.num_ctx * FULL * charsPerToken - toolChars
    if (makeRoom(messages, room, changed)) seen.clear()
    steps.used++

    let turn: Turn
    try {
      turn = await o.chat({
        model: o.model, messages, tools: TOOLS, options: o.options, think: o.think, signal: o.signal, onText: o.onText,
      })
    } catch (e) {
      // Ollama reports a tool call it can't read as an error of its own, and drops the rest of the answer.
      if (!isUnreadableCall(e)) throw e
      const { message, partial } = e as ModelError
      if (++unreadable >= MAX_UNREADABLE)
        return { reason: 'repeating', summary: `The model kept writing tool calls that Ollama couldn't read (${message})` }
      o.onProblem?.(`Ollama couldn't read the tool call (${message}). The model is asked to send it again.`)
      if (partial.trim()) messages.push({ role: 'assistant', content: partial })
      messages.push({
        role: 'user',
        content: `Your last tool call could not be read: ${message}. Call the tool again. Use one of these exact names: ${names}. Put the arguments in a JSON object.`,
      })
      continue
    }
    unreadable = 0
    if (turn.promptTokens > 500)
      charsPerToken = Math.min(4, Math.max(2, (sizeOf(messages) + toolChars) / turn.promptTokens))
    o.onTurn?.(turn)

    const answer: WireMessage = { role: 'assistant', content: turn.content }
    if (turn.thinking) answer.thinking = turn.thinking
    if (turn.calls.length)
      answer.tool_calls = turn.calls.map(({ id, name, args }) => ({ ...(id && { id }), function: { name, arguments: args } }))
    messages.push(answer)

    if (!turn.calls.length) {
      if (turn.content.trim() && !turn.truncated && nudges > 0) return { reason: 'answered', summary: turn.content.trim() }
      if (nudges++ >= 2) return { reason: 'repeating', summary: 'The model stopped giving usable answers' }
      messages.push({
        role: 'user',
        content: turn.truncated
          ? 'Your answer was cut off because it was too long. Take a smaller step.'
          : 'Continue with a tool call. If the task is done, call finish_task.',
      })
      continue
    }

    let end: LoopEnd | undefined
    for (const call of turn.calls) {
      o.signal?.throwIfAborted()
      const started = performance.now()
      o.onCall?.(call.name, call.args)
      const key = JSON.stringify([call.name, call.args])
      const count = (seen.get(key) ?? 0) + 1
      seen.set(key, count)
      const result: ToolResult = end
        ? { text: 'Not run, because the task was already finished.', error: true }
        : call.problem
          ? { text: call.problem, error: true }
          : count >= 3
            ? { text: 'Not run. This is the third identical call.', error: true }
            : await o.runTool(call.name, call.args, o.signal)
      o.onTool?.(call.name, call.args, result, performance.now() - started)
      if (result.changedFile) {
        changed.add(result.changedFile)
        // Running the same test again after a change is progress, not a loop.
        seen.clear()
      }
      const hint = count === 2 && !result.finish ? '\n[You already made this exact call. Try something else.]' : ''
      messages.push({ role: 'tool', tool_name: call.name, ...(call.id && { tool_call_id: call.id }), content: result.text + hint })
      if (result.finish) end = { reason: result.finish.blocked ? 'blocked' : 'finished', summary: result.finish.summary, testCommand: result.finish.testCommand }
      else if (count >= 3) end ??= { reason: 'repeating', summary: `The model kept repeating the same ${call.name} call` }
    }
    if (end) return end
  }
  return { reason: 'steps', summary: `Stopped after ${steps.max} steps` }
}
