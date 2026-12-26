import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, FolderOpen, Play } from 'lucide-react'
import { FolderPicker } from '@/components/folder-picker'
import { ImageSelect } from '@/components/image-select'
import { ModelSelect } from '@/components/model-select'
import { Busy, Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { Model } from '@/lib/ollama'
import { getDocker } from '@/lib/setup'
import { firstLine, folderName, pathList, previewFolder, startTask, toDraft, type Draft } from '@/lib/tasks'
import type { DockerStatus } from '../../shared/setup-types'
import type { FolderPreview, TaskSummary } from '../../shared/task-types'

const DRAFT = 'ollama-task-draft'
const EMPTY: Draft = { folder: '', task: '', model: '', check: '', setup: '', allow: '', include: '', image: '', minutes: '', think: false, follows: '', packages: '', screen: false, local: false }

const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`)

function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-medium">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function DockerNote({ onSetup, onLocal }: { onSetup: () => void; onLocal: () => void }) {
  const [docker, setDocker] = useState<DockerStatus>()
  const [round, setRound] = useState(0)
  useEffect(() => {
    let current = true
    getDocker().then((d) => current && setDocker(d), () => {})
    return () => {
      current = false
    }
  }, [round])
  if (!docker || docker.state === 'ready') return null
  return (
    <Note>
      <p>{docker.state === 'missing' ? 'This needs Docker, which is not installed on this computer.'
        : docker.state === 'stopped' ? 'This needs Docker, which is not running.'
        : 'This needs Docker with Linux containers. It is set to Windows containers.'}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="xs" onClick={onSetup}>Show me how</Button>
        <Button type="button" variant="outline" size="xs" onClick={() => setRound(round + 1)}>Check again</Button>
        <Button type="button" variant="outline" size="xs" onClick={onLocal}>Work without Docker</Button>
      </div>
    </Note>
  )
}

type Props = {
  /** Newest first. Used to fill in what was used before. */
  tasks: TaskSummary[]
  /** Fills in the form, for running a task again. */
  initial?: Draft
  models: Model[]
  loadingModels: boolean
  onRefreshModels: () => void
  onGetModel: () => void
  onSetup: () => void
  onStarted: (id: string) => void
}

export function TaskForm({ tasks, initial, models, loadingModels, onRefreshModels, onGetModel, onSetup, onStarted }: Props) {
  const [draft, setDraft] = useState<Draft>(() => {
    if (initial) return initial
    const saved = sessionStorage.getItem(DRAFT)
    if (saved) return { ...EMPTY, ...JSON.parse(saved) }
    return tasks[0] ? { ...toDraft(tasks[0].input), task: '', follows: '' } : EMPTY
  })
  // Kept while looking at something else.
  useEffect(() => sessionStorage.setItem(DRAFT, JSON.stringify(draft)), [draft])
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))

  const [picking, setPicking] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const folder = draft.folder.trim()
  const key = JSON.stringify([folder, draft.include])
  const [preview, setPreview] = useState<{ key: string; data?: FolderPreview; error?: string }>()
  useEffect(() => {
    if (!folder) return
    let current = true
    const timer = setTimeout(() => {
      previewFolder(folder, pathList(draft.include)).then(
        (data) => current && setPreview({ key, data }),
        (e: Error) => current && setPreview({ key, error: e.message }),
      )
    }, 400)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [key, folder, draft.include])
  const now = folder && preview?.key === key ? preview : undefined

  /** A folder used before brings back its commands and limits. */
  const pickFolder = (next: string) => {
    const last = tasks.find((t) => t.input.folder === next)
    set(last ? { ...toDraft(last.input), task: draft.task, model: draft.model || last.input.model, follows: '' } : { folder: next, check: '', setup: '', allow: '', include: '', image: '', follows: '', packages: '', screen: false, local: false })
    setPicking(false)
  }
  const recent = [...new Set(tasks.map((t) => t.input.folder))].filter((f) => f !== folder).slice(0, 4)

  /** Only while the folder is still the one of that task. */
  const earlier = tasks.find((t) => t.id === draft.follows && t.input.folder === folder)
  const able = models.filter((m) => m.tools)
  const model = able.some((m) => m.name === draft.model) ? draft.model : ''
  const minutes = draft.minutes.trim() ? Number(draft.minutes) : undefined
  const ready = folder && draft.task.trim() && model && !now?.error && !(minutes !== undefined && !(minutes >= 1 && minutes <= 1440))

  const empty = now?.data?.files === 0

  const submit = async () => {
    if (!ready || starting) return
    setStarting(true)
    setError('')
    try {
      const { id } = await startTask({
        folder, task: draft.task, model, check: draft.check, setup: draft.setup, allow: pathList(draft.allow), include: pathList(draft.include),
        maxMinutes: minutes, think: draft.think, follows: earlier?.id,
        ...(draft.local ? { local: true } : { image: draft.image, packages: pathList(draft.packages), screen: draft.screen }),
      })
      sessionStorage.removeItem(DRAFT)
      onStarted(id)
    } catch (e) {
      setError((e as Error).message)
      setStarting(false)
    }
  }

  const suggestion = (name: 'check' | 'setup') => {
    const command = now?.data?.suggested[name]
    return command && command !== draft[name] ? <Button type="button" variant="outline" size="sm" onClick={() => set({ [name]: command })}>Use {command}</Button> : null
  }

  // In plain sight for a new project, which has no files to go by. Otherwise among the options.
  const imageField = (
    <Field id="task-image" label="Docker image" hint={empty ? 'What the project is written in. An empty folder gives no hint, so automatic means plain Linux.' : 'Automatic goes by the files of the project.'}>
      <ImageSelect key={folder} value={draft.image} guess={now?.data?.image} onChange={(image) => set({ image })} />
    </Field>
  )

  return (
    <form
      className="mx-auto max-w-2xl space-y-5 px-4 py-6 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit()
      }}
    >
      <div className="space-y-1">
        <h2 className="text-base font-medium">New task</h2>
        <p className="text-muted-foreground">
          {draft.local
            ? 'The model works on a copy of your folder, directly on this computer. You decide whether to apply the result.'
            : 'The model works on a copy of your folder in a sealed container. Your files only change when you apply the result.'}
        </p>
      </div>
      <Field id="task-where" label="Commands run">
        <Select value={draft.local ? 'local' : 'docker'} onValueChange={(where) => set({ local: where === 'local' })}>
          <SelectTrigger id="task-where" className="w-full min-w-0 sm:w-80"><SelectValue /></SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectGroup>
              <SelectItem value="docker">In a sealed Docker container</SelectItem>
              <SelectItem value="local">On this computer, without Docker</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {draft.local ? (
        <Note>
          <p>Nothing is isolated. The model's commands run with your rights and without asking you first: they can read, change or delete any of your files and use the network.</p>
          <p className="text-muted-foreground">The model is told to stay in its copy, but nothing enforces that. Your project must run with what is installed here.</p>
        </Note>
      ) : <DockerNote onSetup={onSetup} onLocal={() => set({ local: true })} />}

      <Field id="task-folder" label="Project folder">
        <div className="flex gap-2">
          <Input id="task-folder" value={draft.folder} spellCheck={false} autoComplete="off" placeholder="Full path of the folder" onChange={(e) => set({ folder: e.target.value })} />
          <Button type="button" variant="outline" onClick={() => setPicking(true)}><FolderOpen /> Browse</Button>
        </div>
        {recent.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {recent.map((f) => <Button key={f} type="button" variant="outline" size="xs" title={f} onClick={() => pickFolder(f)}>{folderName(f)}</Button>)}
          </div>
        )}
        {folder && !now && <Busy>Looking at the files…</Busy>}
        {now?.error && <Note>{now.error}</Note>}
        {now?.data && (
          <div className="text-xs text-muted-foreground">
            {empty
              ? 'The folder is empty, so the model starts a new project from scratch.'
              : <>The model gets {now.data.files === 1 ? '1 file' : `${now.data.files.toLocaleString('en')} files`} ({size(now.data.bytes)}), without ignored files.</>}
            {now.data.leftOut.length > 0 && (
              <details>
                <summary className="cursor-pointer">Also left out: {now.data.leftOut.length}{now.data.leftOut.length === 100 && ' or more'}</summary>
                <ul className="mt-1 max-h-40 overflow-y-auto pl-4">
                  {now.data.leftOut.map((f) => <li key={f.path} className="break-all">{f.path}: {f.reason}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}
      </Field>

      {empty && !draft.local && imageField}

      <Field id="task-text" label="Task" hint="One small, clear step works best. Name the files if you know them.">
        <Textarea id="task-text" className="max-h-80 min-h-24" value={draft.task} placeholder="Fix the rounding in src/price.js. Half a cent and more must round up." onChange={(e) => set({ task: e.target.value })} />
        {earlier && (
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">Continues: {firstLine(earlier.input.task)}</span>
            <Button type="button" variant="outline" size="xs" onClick={() => set({ follows: '' })}>Start fresh instead</Button>
          </div>
        )}
      </Field>

      <div className="space-y-1.5">
        <p className="font-medium">Model</p>
        {!loadingModels && able.length === 0 ? (
          <Note>
            <p>None of your models can use tools, which is needed for this.</p>
            <Button type="button" variant="outline" size="xs" onClick={onGetModel}>Find a model</Button>
          </Note>
        ) : <ModelSelect models={able} loading={loadingModels} value={model} onChange={(m) => set({ model: m })} onOpen={onRefreshModels} />}
      </div>

      <Field id="task-check" label="Check" hint="Optional, but recommended. This command decides whether the task passed, not the model. If it fails, the model gets two more tries. Without a check, the model writes its own test, and that is run instead.">
        <div className="flex flex-wrap gap-2">
          <Input id="task-check" className="min-w-48 flex-1 font-mono md:text-xs" value={draft.check} spellCheck={false} autoComplete="off" placeholder="npm test" onChange={(e) => set({ check: e.target.value })} />
          {suggestion('check')}
        </div>
      </Field>

      <Field id="task-setup" label="Preparation" hint={`Optional. Installs what the check needs, before the model starts. ${draft.local ? 'It' : 'Only this step has network access, and it'} runs code from your project and its packages.`}>
        <div className="flex flex-wrap gap-2">
          <Input id="task-setup" className="min-w-48 flex-1 font-mono md:text-xs" value={draft.setup} spellCheck={false} autoComplete="off" placeholder="npm ci" onChange={(e) => set({ setup: e.target.value })} />
          {suggestion('setup')}
        </div>
      </Field>

      {!draft.local && <><Field id="task-packages" label="System packages" hint="Optional. Debian packages the project needs to run, separated by commas. They are built into the Docker image once, with network access, and reused by later tasks.">
        <Input id="task-packages" className="font-mono md:text-xs" value={draft.packages} spellCheck={false} autoComplete="off" placeholder="ffmpeg" onChange={(e) => set({ packages: e.target.value })} />
      </Field>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1 accent-primary" checked={draft.screen} onChange={(e) => set({ screen: e.target.checked })} />
        <span>
          <span className="font-medium">Virtual screen, for programs with a window</span>
          <span className="block text-xs text-muted-foreground">They can then run and be tested. In Python, an error in a Tkinter button handler ends the program, so a test notices it.</span>
        </span>
      </label></>}

      <Collapsible defaultOpen={!!(draft.allow || draft.include || draft.image || draft.minutes || draft.think)}>
        <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" /> Limits and options
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-5 pt-4">
          <Field id="task-allow" label="May only change" hint="Files or folders, separated by commas. Other changes are thrown away. Empty means everything.">
            <Input id="task-allow" value={draft.allow} spellCheck={false} placeholder="src, package.json" onChange={(e) => set({ allow: e.target.value })} />
          </Field>
          <Field id="task-include" label="Gets only" hint="Copies in only these files or folders. Empty means all files listed above.">
            <Input id="task-include" value={draft.include} spellCheck={false} placeholder="src, tests, package.json" onChange={(e) => set({ include: e.target.value })} />
          </Field>
          <div className="grid gap-5 sm:grid-cols-2">
            {!empty && !draft.local && imageField}
            <Field id="task-minutes" label="Time limit in minutes">
              <Input id="task-minutes" type="number" min={1} max={1440} value={draft.minutes} placeholder="45" onChange={(e) => set({ minutes: e.target.value })} />
            </Field>
          </div>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="accent-primary" checked={draft.think} onChange={(e) => set({ think: e.target.checked })} />
            Let the model reason first, which is slower
          </label>
        </CollapsibleContent>
      </Collapsible>

      {error && <Note>{error}</Note>}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!ready || starting}><Play /> {starting ? 'Starting…' : 'Start'}</Button>
      </div>
      {picking && <FolderPicker start={folder} onPick={pickFolder} onClose={() => setPicking(false)} />}
    </form>
  )
}
