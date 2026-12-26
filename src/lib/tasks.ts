import { useCallback, useEffect, useRef, useState } from 'react'
import { ask } from '@/lib/api'
import type { FolderList, FolderPreview, TaskDetails, TaskInput, TaskStep, TaskSummary } from '../../shared/task-types'

export const startTask = (input: TaskInput) => ask<{ id: string }>('/agent/run', input)
export const stopTask = (id: string) => ask('/agent/stop', { id })
/** Writes the changes into the project folder. Those of a failed task only with `anyway`. */
export const applyTask = (id: string, anyway = false) => ask('/agent/apply', { id, anyway })
export const undoTask = (id: string) => ask('/agent/undo', { id })
export const removeTask = (id: string) => ask('/agent/remove', { id })
export const previewFolder = (folder: string, include: string[]) =>
  ask<FolderPreview>(`/agent/preview?${new URLSearchParams([['folder', folder], ...include.map((i) => ['include', i])])}`)
export const listFolders = (path: string) => ask<FolderList>(`/agent/folders?${new URLSearchParams({ path })}`)
export const makeFolder = (parent: string, name: string) => ask<{ path: string }>('/agent/folder', { parent, name })

export const firstLine = (text: string) => text.trim().split('\n')[0]
export const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder

/** The form as typed. Lists of paths are separated by commas. */
export type Draft = {
  folder: string; task: string; model: string; check: string; setup: string; allow: string; include: string; image: string; minutes: string; think: boolean
  /** The id of the task this one continues, or empty. */
  follows: string
  packages: string
  screen: boolean
  /** Without Docker, directly on this computer. */
  local: boolean
}

export const toDraft = (input: TaskInput): Draft => ({
  folder: input.folder, task: input.task, model: input.model, check: input.check ?? '', setup: input.setup ?? '',
  allow: input.allow?.join(', ') ?? '', include: input.include?.join(', ') ?? '', image: input.image ?? '',
  minutes: input.maxMinutes ? String(input.maxMinutes) : '', think: !!input.think, follows: input.follows ?? '',
  packages: input.packages?.join(', ') ?? '', screen: !!input.screen, local: !!input.local,
})

export const pathList = (text: string) => text.split(',').map((p) => p.trim()).filter(Boolean)

/** The list of tasks. Keeps itself up to date while one is running. */
export function useTasks(enabled: boolean) {
  const [list, setList] = useState<TaskSummary[]>()
  /** A task ended and nobody has looked since. */
  const [news, setNews] = useState(false)
  const before = useRef(new Set<string>())
  const running = !!list?.some((t) => t.state === 'running')

  const refresh = useCallback(
    () =>
      ask<TaskSummary[]>('/agent/tasks').then((next) => {
        const now = new Set(next.filter((t) => t.state === 'running').map((t) => t.id))
        if ([...before.current].some((id) => !now.has(id) && next.some((t) => t.id === id))) setNews(true)
        before.current = now
        setList(next)
      }, () => {}),
    [],
  )
  useEffect(() => {
    if (enabled) void refresh()
  }, [enabled, refresh])
  useEffect(() => {
    if (!running) return
    const id = setInterval(refresh, 2000)
    return () => clearInterval(id)
  }, [running, refresh])

  return { list, running, refresh, news, clearNews: useCallback(() => setNews(false), []) }
}

export type Tasks = ReturnType<typeof useTasks>

/** One task with all its steps. Follows it while it runs. `reload` is for after changing it. */
export function useTask(id: string, onEnd: () => void) {
  /** `startedAt` is in this browser's time. */
  const [task, setTask] = useState<TaskDetails & { startedAt: number }>()
  const [error, setError] = useState('')
  const [round, setRound] = useState(0)
  useEffect(() => {
    let timer: number | undefined
    let current = true
    let wasRunning = false
    const steps: TaskStep[] = []
    const poll = async () => {
      try {
        const next = await ask<TaskDetails>(`/agent/task?${new URLSearchParams({ id, after: String(steps.length) })}`)
        if (!current) return
        steps.push(...next.steps)
        setTask({ ...next, steps: [...steps], startedAt: Date.now() - (next.summary.seconds ?? 0) * 1000 })
        setError('')
        if (next.summary.state === 'running') {
          wasRunning = true
          timer = setTimeout(poll, 700)
        } else if (wasRunning) onEnd()
      } catch (e) {
        if (!current) return
        setError((e as Error).message)
        // The server may come back. The task goes on without this page.
        if (wasRunning) timer = setTimeout(poll, 3000)
      }
    }
    void poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [id, round, onEnd])
  return { task, error, reload: () => setRound((n) => n + 1) }
}
