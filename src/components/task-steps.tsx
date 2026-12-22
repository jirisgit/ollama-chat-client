import { memo, useMemo } from 'react'
import { ChevronRight, CircleAlert, FilePlus, FileText, FlaskConical, FolderOpen, ListChecks, LoaderCircle, Pencil, Search, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'
import { DiffLines } from '@/components/diff-view'
import { AssistantText } from '@/components/message'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { formatMs } from '@/lib/utils'
import type { DiffLine } from '../../shared/diff'
import type { TaskStep } from '../../shared/task-types'

type Call = Extract<TaskStep, { kind: 'call' }>
type Result = Extract<TaskStep, { kind: 'result' }>
type Item = { kind: 'stage' | 'thinking' | 'text'; text: string } | { kind: 'tool'; call: Call; result?: Result }

/** Joins text that arrived in pieces, and calls with their results. */
function toItems(steps: TaskStep[]) {
  const items: Item[] = []
  for (const s of steps) {
    const last = items.at(-1)
    if (s.kind === 'call') items.push({ kind: 'tool', call: s })
    else if (s.kind === 'result') {
      if (last?.kind === 'tool') last.result = s
    } else if (last && s.kind !== 'stage' && last.kind === s.kind) last.text += s.text
    else items.push({ kind: s.kind, text: s.text })
  }
  return items
}

/** Models don't always use the exact names for arguments. */
const pick = (args: Call['args'], ...names: string[]) => names.map((n) => args[n]).find((v) => v !== undefined) ?? ''
const fileOf = (args: Call['args']) => pick(args, 'path', 'file_path', 'filepath', 'filename', 'file', 'directory', 'dir')

const TOOLS: Record<string, { icon: LucideIcon; verb: string; what: (args: Call['args']) => string }> = {
  list_files: { icon: FolderOpen, verb: 'List', what: (a) => fileOf(a) || 'project folder' },
  read_file: { icon: FileText, verb: 'Read', what: (a) => fileOf(a) + (a.start_line ? `, from line ${a.start_line}` : '') },
  search: { icon: Search, verb: 'Search', what: (a) => pick(a, 'pattern', 'query', 'regex') + (fileOf(a) ? ` in ${fileOf(a)}` : '') },
  edit_file: { icon: Pencil, verb: 'Edit', what: fileOf },
  write_file: { icon: FilePlus, verb: 'Write', what: fileOf },
  run_command: { icon: SquareTerminal, verb: 'Run', what: (a) => pick(a, 'command', 'cmd') },
  // Run by this program, not by the model.
  check_before: { icon: ListChecks, verb: 'Check before the task', what: (a) => a.command },
  check: { icon: ListChecks, verb: 'Check', what: (a) => a.command },
  own_test: { icon: FlaskConical, verb: 'The model\'s own test', what: (a) => a.command },
}

const asLines = (text: string, kind: DiffLine['kind']): DiffLine[] => (text ? text.split('\n').map((line) => ({ kind, text: line })) : [])

function changeOf({ name, args }: Call) {
  if (name === 'edit_file') return [...asLines(pick(args, 'old_text', 'old_string', 'old'), 'remove'), ...asLines(pick(args, 'new_text', 'new_string', 'new'), 'add')]
  if (name === 'write_file') return asLines(pick(args, 'content', 'contents', 'text'), 'add')
  return []
}

function Tool({ call, result }: { call: Call; result?: Result }) {
  if (call.name === 'finish_task' && !result?.error) return null
  const { icon: Icon, verb, what } = TOOLS[call.name] ?? { icon: Wrench, verb: call.name, what: () => '' }
  const text = what(call.args)
  const change = changeOf(call)
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
        {!result ? <LoaderCircle aria-label="Running" className="size-4 shrink-0 animate-spin text-muted-foreground" />
          : result.error ? <CircleAlert aria-label="Failed" className="size-4 shrink-0 text-destructive" />
          : <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        <span className="shrink-0">{verb}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={text}>{text}</span>
        {result && result.seconds >= 1 && <span className="text-xs text-muted-foreground tabular-nums">{formatMs(result.seconds * 1000)}</span>}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="my-1 ml-7 overflow-hidden rounded-lg border">
          {change.length > 0 && <div className="max-h-80 overflow-y-auto border-b py-1"><DiffLines lines={change} /></div>}
          {text.includes('\n') && <pre className="max-h-40 overflow-auto border-b px-3 py-2 font-mono text-xs">{text}</pre>}
          <pre className="max-h-80 overflow-auto bg-muted/50 px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">{result ? result.text || 'No output' : 'Running…'}</pre>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Everything that happened, in order. */
export const TaskSteps = memo(function TaskSteps({ steps }: { steps: TaskStep[] }) {
  const items = useMemo(() => toItems(steps), [steps])
  return (
    <div className="space-y-1.5">
      {items.map((item, i) => {
        if (item.kind === 'tool') return <Tool key={i} {...item} />
        if (item.kind === 'stage') return <p key={i} className="px-1 py-0.5 text-xs break-words whitespace-pre-wrap text-muted-foreground">{item.text}</p>
        if (!item.text.trim()) return null
        if (item.kind === 'text') return <div key={i} className="px-1 py-1"><AssistantText content={item.text} /></div>
        return (
          <Collapsible key={i}>
            <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" /> Thoughts
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-1 ml-3 border-l pl-4 text-sm whitespace-pre-wrap text-muted-foreground">{item.text.trim()}</div>
            </CollapsibleContent>
          </Collapsible>
        )
      })}
    </div>
  )
})
