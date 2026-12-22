import { useEffect, useState } from 'react'
import { ArrowLeft, Plus } from 'lucide-react'
import { TaskForm } from '@/components/task-form'
import { StateMark, TaskView } from '@/components/task-view'
import { Busy } from '@/components/notes'
import { Button } from '@/components/ui/button'
import type { Model } from '@/lib/ollama'
import { firstLine, folderName, toDraft, type Draft, type Tasks } from '@/lib/tasks'
import { cn } from '@/lib/utils'
import type { TaskSummary } from '../../shared/task-types'

type Props = {
  tasks: Tasks
  models: Model[]
  loadingModels: boolean
  onRefreshModels: () => void
  onGetModel: () => void
  onSetup: () => void
}

/** Tasks on project folders: the list on the left, one task or the form for a new one on the right. */
export function ProjectsView(props: Props) {
  const { list, refresh, clearNews } = props.tasks
  // Tasks may also have been started on the command line.
  useEffect(() => void refresh(), [refresh])
  useEffect(clearNews, [clearNews, list])
  return list ? <Projects {...props} list={list} /> : <div className="p-6 text-sm"><Busy>Loading…</Busy></div>
}

function Projects({ tasks: { refresh }, list, ...rest }: Props & { list: TaskSummary[] }) {
  const { models, loadingModels, onRefreshModels } = rest
  // Starts with the running task. On a phone only one side fits: undefined shows the list there, and the form elsewhere.
  const [selected, setSelected] = useState(() => list.find((t) => t.state === 'running')?.id)
  const [again, setAgain] = useState<{ draft: Draft; round: number }>()

  const newTask = () => {
    setAgain(undefined)
    setSelected('new')
  }
  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="Tasks" className={cn('w-full shrink-0 flex-col gap-1 overflow-y-auto p-2 md:flex md:w-64 md:border-r', selected ? 'hidden' : 'flex')}>
        <Button variant="outline" className="mb-1 shrink-0" onClick={newTask}><Plus /> New task</Button>
        {list.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={t.id === selected || undefined}
            onClick={() => setSelected(t.id)}
            className="flex shrink-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-muted"
          >
            <span className="mt-0.5"><StateMark task={t} iconOnly /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{firstLine(t.input.task)}</span>
              <span className="block truncate text-xs text-muted-foreground">{folderName(t.input.folder)}{t.input.follows && ' · follow-up'}{t.applied && ' · applied'}</span>
            </span>
          </button>
        ))}
        {!list.length && <p className="px-2 py-1 text-sm text-muted-foreground">Your tasks will be listed here.</p>}
      </nav>
      <div className={cn('min-w-0 flex-1 flex-col md:flex', selected ? 'flex' : 'hidden')}>
        <Button variant="ghost" size="sm" className="m-1 self-start md:hidden" onClick={() => setSelected(undefined)}><ArrowLeft /> All tasks</Button>
        <div className="min-h-0 flex-1">
          {selected && selected !== 'new' ? (
            <TaskView
              key={selected}
              id={selected}
              list={list}
              models={models}
              loadingModels={loadingModels}
              onRefreshModels={onRefreshModels}
              onOpen={setSelected}
              onChanged={refresh}
              onRemoved={() => setSelected(undefined)}
              onAgain={(input) => {
                setAgain((a) => ({ draft: toDraft(input), round: (a?.round ?? 0) + 1 }))
                setSelected('new')
              }}
            />
          ) : (
            <div className="h-full overflow-y-auto">
              <TaskForm
                key={again?.round ?? 0}
                tasks={list}
                initial={again?.draft}
                {...rest}
                onStarted={(id) => {
                  setAgain(undefined)
                  setSelected(id)
                  void refresh()
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
