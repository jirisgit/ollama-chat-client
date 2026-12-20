export type Model = {
  name: string
  size: number
  /** Accepts images. Unknown on Ollama versions that don't report capabilities, so assumed. */
  vision: boolean
  /** Can work on a project folder. */
  tools: boolean
}

/** `images` holds base64 PNG or JPEG bytes. */
export type ChatMessage = { role: 'user' | 'assistant'; content: string; images?: string[] }

/** One line of the /api/chat stream. Durations are in nanoseconds. */
export type ChatChunk = {
  message?: { content?: string; thinking?: string }
  done?: boolean
  done_reason?: string
  load_duration?: number
  eval_count?: number
  eval_duration?: number
  error?: string
}

async function failure(res: Response) {
  const body = await res.text()
  try {
    const { error } = JSON.parse(body)
    if (error) return new Error(error)
  } catch {
    // Not JSON, so neither Ollama nor this app's server wrote it.
  }
  return new Error(`Ollama answered with HTTP ${res.status}`)
}

/** Installed models that can chat. Embedding-only models are left out. */
export async function listModels(): Promise<Model[]> {
  const res = await fetch('/ollama/api/tags', { signal: AbortSignal.timeout(10_000) }).catch(() => {
    throw new Error('No answer from the app\'s server. Is it still running?')
  })
  if (!res.ok) throw await failure(res)
  const { models } = (await res.json()) as { models: (Model & { capabilities?: string[] })[] }
  return models
    .filter((m) => !m.capabilities || m.capabilities.includes('completion'))
    .map(({ name, size, capabilities }) => ({
      name,
      size,
      vision: !capabilities || capabilities.includes('vision'),
      tools: capabilities?.includes('tools') ?? false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export async function* streamChat(model: string, messages: ChatMessage[], signal: AbortSignal) {
  const res = await fetch('/ollama/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages }),
    signal,
  })
  if (!res.ok || !res.body) throw await failure(res)

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line.trim()) continue
      const chunk = JSON.parse(line) as ChatChunk
      if (chunk.error) throw new Error(chunk.error)
      yield chunk
      if (chunk.done) return
    }
  }
  throw new Error('The connection closed before the answer was finished')
}
