/** none: the model can't reason. off and on: it can, and ran with reasoning off or on. */
export type Mode = 'none' | 'off' | 'on'

/** One answer of a model, with its timing. */
export type Answer = {
  content: string
  thinking: string
  /** From sending the question to the last token. */
  ms: number
  firstTokenMs?: number
  /** When the answer itself began, after any reasoning. */
  firstAnswerMs?: number
  promptTokens?: number
  promptMs?: number
  outputTokens?: number
  outputMs?: number
  /** Stopped at the output limit. */
  truncated?: boolean
  /** Stopped at the time limit. */
  timedOut?: boolean
}

export type CodeRun = { passed: number; total: number; output: string; timedOut?: boolean }

export type Judgement = {
  model: string
  version: string
  scores: Record<string, number>
  reasons: string
  ms: number
  error?: string
}

export type Result = {
  model: string
  digest: string
  mode: Mode
  test: string
  /** Of the test as it was asked. Results of an older version are measured again. */
  version: string
  at: string
  /** The answer, and for coding the fixed module after seeing the failing hidden tests. */
  answers: Answer[]
  code?: { first: CodeRun; final?: CodeRun; own?: CodeRun; noTests?: boolean }
  judge?: Judgement
  error?: string
}

export type ModelRecord = {
  digest: string
  sizeBytes: number
  parameters?: string
  quantization?: string
  canThink: boolean
  tools: boolean
  loads: Partial<Record<Mode, { loadMs: number; gpuShare?: number; contextLength?: number }>>
}

export type Data = {
  ollamaVersion?: string
  options: Record<string, number>
  judge?: string
  leftOut?: string[]
  models: Record<string, ModelRecord>
  results: Result[]
}
