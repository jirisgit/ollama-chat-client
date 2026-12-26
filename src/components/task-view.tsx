import { useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronRight, CircleAlert, CircleDashed, LoaderCircle, RotateCcw, Square, Trash2, Undo2 } from 'lucide-react'
import { PatchView } from '@/components/diff-view'
import { FollowUp } from '@/components/follow-up'
import { LiveTimer } from '@/components/message'
import { Busy, Note } from '@/components/notes'
import { TaskSteps } from '@/components/task-steps'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { Model } from '@/lib/ollama'
import { applyTask, firstLine, folderName, removeTask, stopTask, undoTask, useTask } from '@/lib/tasks'
import { formatMs } from '@/lib/utils'
import type { TaskInput, TaskResult, TaskState, TaskSummary } from '../../shared/task-types'

const STATES: Record<TaskState, { label: string; icon: typeof Check; className: string }> = {
  running: { label: 'Running', icon: LoaderCircle, className: 'animate-spin' },
  passed: { label: 'Passed', icon: Check, className: 'text-green-600 dark:text-green-500' },
  unverified: { label: 'Done, not checked', icon: CircleDashed, className: 'text-muted-foreground' },
  failed: { label: 'Failed', icon: CircleAlert, className: 'text-destructive' },
  interrupted: { label: 'Interrupted', icon: CircleAlert, className: 'text-muted-foreground' },
}

export function StateMark({ task, iconOnly = false }: { task: TaskSummary; iconOnly?: boolean }) {
  const { label, icon: Icon, className } = STATES[task.state]
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Icon aria-hidden={!iconOnly} aria-label={iconOnly ? label : undefined} className={`size-4 ${className}`} />
      {!iconOnly && label}
    </span>
  )
}

function Conditions({ input }: { input: TaskInput }) {
  const list = [
    ['Commands run', input.local ? 'on this computer, without Docker' : undefined],
    ['Check', input.check], ['Preparation', input.setup], ['May only change', input.allow?.join(', ')],
    ['Gets only', input.include?.join(', ')], ['Image', input.image], ['Packages', input.packages?.join(', ')], ['Virtual screen', input.screen ? 'yes' : undefined],
    ['Time limit', input.maxMinutes && `${input.maxMinutes} minutes`],
  ].filter(([, value]) => value)
  if (!list.length) return null
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {list.map(([name, value]) => <div key={name} className="flex gap-1"><dt>{name}:</dt><dd className="font-mono break-all">{value}</dd></div>)}
    </dl>
  )
}

/** What came out, and the decision what to do with it. */
function Outcome({ result, patch, act, busy, error }: {
  result: TaskResult
  patch: string
  act: (action: (id: string) => Promise<unknown>) => void
  busy: boolean
  error: string
}) {
  const { status, check, selfCheck, changes, discarded, changedTests, applied, reason } = result
  const ran = check ?? selfCheck
  return (
    <section aria-label="Result" className="space-y-4">
      <div className="space-y-2 rounded-lg border px-4 py-3">
        <p className="font-medium">
          {status === 'passed' ? 'Passed: the check succeeds with these changes'
            : status === 'unverified' && selfCheck ? 'Done, and the model\'s own test passes. There was no check of yours to confirm it'
            : status === 'unverified' ? 'Done, but not checked: there was no check, and the model gave no test'
            : reason === 'Stopped by you' ? 'Stopped by you'
            : `Failed: ${reason ?? 'unknown reason'}`}
        </p>
        {result.includes && <p className="text-muted-foreground">This result also contains the changes of the earlier task, which were not in your folder. Apply only this one.</p>}
        {result.summary && <p className="break-words whitespace-pre-wrap text-muted-foreground"><span className="text-foreground">The model says:</span> {result.summary}</p>}
        {status === 'passed' && check?.passedBefore && <p className="text-muted-foreground">The check already passed before the task, so it only shows that nothing broke.</p>}
        {ran && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">Last output of {check ? '' : 'the model\'s test '}<code>{ran.command}</code></summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">{ran.output || 'No output'}</pre>
          </details>
        )}
        {discarded.length > 0 && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">Thrown away: {discarded.length} {discarded.length === 1 ? 'change' : 'changes'}</summary>
            <ul className="mt-1 pl-4 text-xs text-muted-foreground">{discarded.map((d) => <li key={d.path} className="break-all">{d.path}: {d.reason}</li>)}</ul>
          </details>
        )}
        <p className="text-xs text-muted-foreground tabular-nums">
          {result.steps} {result.steps === 1 ? 'step' : 'steps'} · {result.outputTokens.toLocaleString('en')} tokens · {formatMs(result.seconds * 1000)}
        </p>
      </div>

      {changedTests.length > 0 && <Note><p>Look closely: the model changed tests, which can make a check pass without solving the task.</p><p className="text-xs break-all text-muted-foreground">{changedTests.join(', ')}</p></Note>}
      {changes.length === 0 ? <p className="text-muted-foreground">No files were changed.</p> : (
        <>
          <h3 className="font-medium">{changes.length === 1 ? '1 changed file' : `${changes.length} changed files`}</h3>
          <PatchView patch={patch} changes={changes} />
          {error && <Note>{error}</Note>}
          {applied ? (
            <div className="flex flex-wrap items-center gap-3">
              <span role="status" className="flex items-center gap-2"><Check className="size-4" /> In your folder since {new Date(applied).toLocaleString()}</span>
              <Button variant="outline" disabled={busy} onClick={() => act(undoTask)}><Undo2 /> Take out again</Button>
            </div>
          ) : status === 'failed' ? (
            <div className="space-y-2">
              <p className="text-muted-foreground">
                The task failed, so nothing confirms that these changes work. You can continue the task below, or take them over as they are and try them yourself.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" disabled={busy} onClick={() => act((id) => applyTask(id, true))}><Check /> Apply anyway</Button>
                <span className="text-xs text-muted-foreground">Your folder stays unchanged until you press this, and you can take them out again.</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button disabled={busy} onClick={() => act(applyTask)}><Check /> Apply to my folder</Button>
              <span className="text-xs text-muted-foreground">Read the changes first. Your folder stays unchanged until you press this.</span>
            </div>
          )}
        </>
      )}
    </section>
  )
}

/** Links to the task this one continues, and to the tasks that continue it. */
function Related({ id, input, list, onOpen }: { id: string; input: TaskInput; list: TaskSummary[]; onOpen: (id: string) => void }) {
  const link = (t: TaskSummary) => (
    <Button key={t.id} variant="link" size="xs" className="h-auto max-w-full p-0 text-xs" onClick={() => onOpen(t.id)}>
      <span className="truncate">{firstLine(t.input.task)}</span>
    </Button>
  )
  const earlier = input.follows && list.find((t) => t.id === input.follows)
  const later = list.filter((t) => t.input.follows === id).reverse()
  if (!input.follows && !later.length) return null
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {input.follows && <p className="flex min-w-0 items-center gap-1">Continues: {earlier ? link(earlier) : 'an earlier task whose record was deleted'}</p>}
      {later.length > 0 && <p className="flex min-w-0 flex-wrap items-center gap-x-2">Continued in: {later.map(link)}</p>}
    </div>
  )
}

export function TaskView({ id, list, models, loadingModels, onRefreshModels, onChanged, onAgain, onRemoved, onOpen }: {
  id: string
  /** All tasks, to find the ones this one belongs with. */
  list: TaskSummary[]
  models: Model[]
  loadingModels: boolean
  onRefreshModels: () => void
  onChanged: () => void
  onAgain: (input: TaskInput) => void
  onRemoved: () => void
  /** Shows another task, such as one that was just started. */
  onOpen: (id: string) => void
}) {
  const { task, error, reload } = useTask(id, onChanged)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const running = task?.summary.state === 'running'

  // Follow the work, unless the user scrolled up to read. The result is read from its start.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && running && atBottom.current) el.scrollTop = el.scrollHeight
  }, [task?.steps, running])
  const wasRunning = useRef(false)
  useLayoutEffect(() => {
    if (wasRunning.current && !running && scroller.current) scroller.current.scrollTop = 0
    wasRunning.current = running
  }, [running])

  const act = async (action: (id: string) => Promise<unknown>, then = reload) => {
    setBusy(true)
    setActionError('')
    try {
      await action(id)
      then()
      onChanged()
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!task) return <div className="p-6 text-sm">{error ? <Note>{error}</Note> : <Busy>Loading…</Busy>}</div>
  const { summary, steps, result, patch } = task
  const { input, state } = summary
  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
      className="h-full overflow-y-auto"
    >
      <div className="sticky top-0 z-10 border-b bg-background">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
          <StateMark task={summary} />
          {running && <span className="text-xs text-muted-foreground tabular-nums"><LiveTimer startedAt={task.startedAt} /></span>}
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={input.folder}>{folderName(input.folder)} · {input.model}</span>
          {running ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(stopTask, () => {})}><Square /> Stop</Button>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={() => onAgain(input)}><RotateCcw /> Run again…</Button>
              {confirming ? (
                <span className="flex items-center gap-1.5 text-xs">
                  Delete this record?{result?.applied && ' You can\'t take out its changes after that.'}
                  <Button variant="destructive" size="sm" disabled={busy} onClick={() => void act(removeTask, onRemoved)}>Delete</Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Keep</Button>
                </span>
              ) : (
                <Button variant="ghost" size="icon-sm" aria-label="Delete the record of this task" title="Delete the record of this task" onClick={() => setConfirming(true)}><Trash2 /></Button>
              )}
            </>
          )}
        </div>
      </div>
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-5 text-sm">
        <div className="space-y-2">
          <div className="w-fit max-w-full rounded-lg bg-muted px-3.5 py-2 break-words whitespace-pre-wrap">{input.task}</div>
          <Conditions input={input} />
          <Related id={id} input={input} list={list} onOpen={onOpen} />
        </div>
        {error && <Note>{error}</Note>}
        {state === 'interrupted' && <Note>The app was closed before this task was done. Your folder is unchanged. You can run the task again.</Note>}
        {result && <Outcome result={result} patch={patch ?? ''} act={(a) => void act(a)} busy={busy} error={actionError} />}
        {!result && actionError && <Note>{actionError}</Note>}
        {result && (
          <FollowUp
            key={id} result={result} input={input} patch={patch ?? ''} models={models} loadingModels={loadingModels} onRefreshModels={onRefreshModels}
            onStarted={(next) => {
              onChanged()
              onOpen(next)
            }}
          />
        )}
        {running ? (
          <>
            <TaskSteps steps={steps} />
            {!steps.length && <Busy>This task was started on the command line. Its steps appear here when it is done.</Busy>}
          </>
        ) : steps.length > 0 && (
          <Collapsible defaultOpen={!result?.changes.length}>
            <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" /> What happened, step by step
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3"><TaskSteps steps={steps} /></CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  )
}
