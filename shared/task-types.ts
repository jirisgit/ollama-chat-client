/** Everything that decides what the model gets and what it may hand back. */
export type TaskInput = {
  folder: string
  task: string
  model: string
  /** Only these files are copied in. Default: all except ignored files and files that may hold secrets. */
  include?: string[]
  /** Only these files may change. Default: all. */
  allow?: string[]
  /** Decides whether the task passed. Run by this program, not by the model. */
  check?: string
  /** Installs what the task needs, with network access and before the model starts. */
  setup?: string
  /**
   * Without Docker: commands run directly on this computer, with the user's rights and network. The model still works on
   * a copy, but nothing isolates it.
   */
  local?: boolean
  /** Docker image. Default: guessed from the files. */
  image?: string
  /** Debian packages built into the image, such as ffmpeg. */
  packages?: string[]
  /** A virtual screen, so programs with a window can run and be tested. */
  screen?: boolean
  maxSteps?: number
  maxMinutes?: number
  think?: boolean
  /**
   * The id of an earlier task this one continues. It starts from that task's result: if it isn't applied, its changes
   * are put into the copy first, so this task's result contains both.
   */
  follows?: string
}

export type Inputs = { files: { path: string; bytes: number }[]; leftOut: { path: string; reason: string }[] }
export type Change = { path: string; kind: 'added' | 'changed' | 'deleted' }
export type Outputs = { changes: Change[]; discarded: { path: string; reason: string }[] }
export type CheckResult = { code: number; output: string }

export type TaskResult = Outputs & {
  id: string
  folder: string
  task: string
  model: string
  /** passed: the check succeeded. unverified: the model says it is done, but there was no check. */
  status: 'passed' | 'unverified' | 'failed'
  reason?: string
  /** Something other than the model went wrong, for example Docker or the connection to Ollama. */
  broken?: boolean
  summary: string
  check?: CheckResult & { command: string; passedBefore: boolean }
  /** Without a check, the model writes a test and names its command. This program runs it. */
  selfCheck?: CheckResult & { command: string }
  /** A model can make a check pass by weakening the test. */
  changedTests: string[]
  steps: number
  outputTokens: number
  seconds: number
  applied?: string
  /** The earlier task whose changes, not yet in your folder, are part of this result. */
  includes?: string
}

/** What happens during a task, in order. `at` is in seconds since its start. */
export type TaskStep = { at: number } & (
  | { kind: 'stage' | 'thinking' | 'text'; text: string }
  | { kind: 'call'; name: string; args: Record<string, string> }
  /** Belongs to the last call. */
  | { kind: 'result'; text: string; error: boolean; seconds: number }
)

/** running: in this app or on the command line. interrupted: its program ended before it was done. */
export type TaskState = TaskResult['status'] | 'running' | 'interrupted'

export type TaskSummary = { id: string; state: TaskState; input: TaskInput; seconds?: number; applied?: string }

export type TaskDetails = {
  summary: TaskSummary
  /** Only the steps after the ones the page already has. */
  steps: TaskStep[]
  /** Present once the task is over. */
  result?: TaskResult
  patch?: string
}

export type FolderPreview = {
  folder: string
  files: number
  bytes: number
  leftOut: Inputs['leftOut']
  /** The Docker image a task gets if none is chosen. */
  image: string
  /** Guessed from the project's files. Never used without being asked for. */
  suggested: { check?: string; setup?: string }
}

export type FolderList = { path: string; parent?: string; folders: { name: string; path: string }[] }
