import { useState } from 'react'
import { CornerDownRight } from 'lucide-react'
import { ModelSelect } from '@/components/model-select'
import { Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { Model } from '@/lib/ollama'
import { startTask } from '@/lib/tasks'
import type { TaskInput, TaskResult } from '../../shared/task-types'

type Props = {
  result: TaskResult
  input: TaskInput
  /** The changes of the task, empty if there are none. */
  patch: string
  models: Model[]
  loadingModels: boolean
  onRefreshModels: () => void
  onStarted: (id: string) => void
}

/** Starts a task that goes on from this one, with what the user found missing or wrong. */
export function FollowUp({ result, input, patch, models, loadingModels, onRefreshModels, onStarted }: Props) {
  const [text, setText] = useState('')
  const [model, setModel] = useState(input.model)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const able = models.filter((m) => m.tools)
  const ready = text.trim() && able.some((m) => m.name === model)

  const submit = async () => {
    if (!ready || starting) return
    setStarting(true)
    setError('')
    try {
      onStarted((await startTask({ ...input, task: text, model, follows: result.id })).id)
    } catch (e) {
      setError((e as Error).message)
      setStarting(false)
    }
  }

  return (
    <section aria-label="Continue this task" className="space-y-2.5 rounded-lg border px-4 py-3">
      <div className="space-y-1">
        <label htmlFor="follow-up" className="block font-medium">Continue this task</label>
        <p className="text-xs text-muted-foreground">
          {result.applied ? 'Starts from your folder, which has these changes.'
            : patch ? 'Starts from this result. The new result contains these changes too, so you only apply that one.'
            : 'Starts from your folder as it is.'}
          {' '}The model gets a short summary of this task and what you write here.
        </p>
      </div>
      <Textarea
        id="follow-up"
        className="max-h-60 min-h-20"
        value={text}
        placeholder="What is missing or wrong? For example: Videos convert, but audio files in subfolders are skipped."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit()
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ModelSelect models={able} loading={loadingModels} value={able.some((m) => m.name === model) ? model : ''} onChange={setModel} onOpen={onRefreshModels} />
        <Button size="sm" disabled={!ready || starting} onClick={() => void submit()}><CornerDownRight /> {starting ? 'Starting…' : 'Continue'}</Button>
      </div>
      {error && <Note>{error}</Note>}
    </section>
  )
}
