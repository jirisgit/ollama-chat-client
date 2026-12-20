import { useEffect, useState } from 'react'
import { ChevronRight, Download as DownloadIcon, Eye, Search, Wrench, X } from 'lucide-react'
import { Busy, Link, Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import type { Downloads } from '@/lib/downloads'
import type { Model } from '@/lib/ollama'
import { getVariants, searchModels } from '@/lib/setup'
import type { Download, LibraryModel, Variant } from '../../shared/setup-types'

const formatBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`)

const withTag = (name: string) => (name.split('/').at(-1)!.includes(':') ? name : `${name}:latest`)

function DownloadRow({ download: d, onStart, onDismiss }: { download: Download; onStart: () => void; onDismiss: () => void }) {
  const percent = d.total ? Math.floor((d.completed / d.total) * 100) : 0
  const running = d.state === 'running'
  return (
    <li className="space-y-1.5 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
        {(d.state === 'stopped' || d.state === 'failed') && <Button variant="outline" size="xs" onClick={onStart}>{d.state === 'failed' ? 'Try again' : 'Continue'}</Button>}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={running ? `Stop downloading ${d.name}` : `Remove ${d.name} from this list`}
          title={running ? 'Stop' : 'Remove from this list'}
          onClick={onDismiss}
        >
          <X />
        </Button>
      </div>
      {running && (
        <div
          role="progressbar"
          aria-label={`Download of ${d.name}`}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary transition-[width] duration-500" style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className={d.state === 'failed' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground tabular-nums'}>
        {d.state === 'done' ? 'Downloaded, ready to use'
          : d.state === 'failed' ? d.error
          : d.state === 'stopped' ? 'Stopped. Continuing later picks up from here.'
          : d.total && d.completed < d.total ? `${formatBytes(d.completed)} of ${formatBytes(d.total)}, ${percent}%`
          : d.total ? 'Checking the files…' : 'Starting…'}
      </p>
    </li>
  )
}

type Get = { installed: Set<string>; downloads: Downloads; onStart: (name: string) => void }

function GetButton({ name, installed, downloads, onStart }: Get & { name: string }) {
  const state = downloads.list.find((d) => withTag(d.name) === withTag(name))?.state
  if (state === 'running') return <span className="text-xs text-muted-foreground">Downloading</span>
  if (installed.has(withTag(name))) return <span className="text-xs text-muted-foreground">Installed</span>
  return <Button variant="outline" size="xs" aria-label={`Download ${name}`} onClick={() => onStart(name)}><DownloadIcon /> Download</Button>
}

/** The versions are only looked up once the row is opened. */
function Variants({ model, ...get }: Get & { model: string }) {
  const [variants, setVariants] = useState<Variant[]>()
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  useEffect(() => {
    let current = true
    getVariants(model).then((v) => current && setVariants(v), (e: Error) => current && setError(e.message))
    return () => {
      current = false
    }
  }, [model])

  if (error) return <Note>{error}</Note>
  if (!variants) return <Busy>Looking up the versions…</Busy>
  if (!variants.length) return <p className="text-muted-foreground">No downloadable versions found.</p>
  // Names such as 4b-instruct-q8_0 are for people who look for them.
  const main = variants.filter((v) => !/-(q\d|fp16|bf16|mlx|int\d|mxfp\d)/i.test(v.name))
  const shown = all || !main.length ? variants : main
  return (
    <>
      <ul className="divide-y rounded-lg border">
        {shown.map((v) => (
          <li key={v.name} className="flex items-center gap-2 px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate" title={v.name}>{v.name.slice(model.length + 1)}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{v.size}</span>
            <span className="flex w-24 justify-end"><GetButton name={v.name} {...get} /></span>
          </li>
        ))}
      </ul>
      {shown.length < variants.length && (
        <Button variant="link" size="xs" className="px-0" onClick={() => setAll(true)}>Show all {variants.length} versions</Button>
      )}
    </>
  )
}

/** Shows what is installed, searches ollama.com and downloads to the Ollama server. */
export function ModelBrowser({ models, downloads }: { models: Model[]; downloads: Downloads }) {
  const [text, setText] = useState('')
  const [onlyTools, setOnlyTools] = useState(false)
  /** What was last searched for. Nothing is sent to ollama.com before that. */
  const [search, setSearch] = useState<{ text: string; tools: boolean }>()
  const [found, setFound] = useState<LibraryModel[]>()
  const [error, setError] = useState('')

  const run = (tools: boolean) => {
    setFound(undefined)
    setError('')
    setSearch({ text: text.trim(), tools })
  }
  useEffect(() => {
    if (!search) return
    let current = true
    searchModels(search.text, search.tools ? 'tools' : '').then((m) => current && setFound(m), (e: Error) => current && setError(e.message))
    return () => {
      current = false
    }
  }, [search])

  const [startError, setStartError] = useState('')
  const start = (name: string) => {
    setStartError('')
    downloads.start(name).catch((e: Error) => setStartError(e.message))
  }
  const get: Get = { installed: new Set(models.map((m) => m.name)), downloads, onStart: start }

  return (
    <>
      {downloads.list.length > 0 && (
        <ul aria-label="Downloads" className="shrink-0 divide-y rounded-lg border">
          {downloads.list.map((d) => (
            <DownloadRow key={d.name} download={d} onStart={() => start(d.name)} onDismiss={() => void downloads.dismiss(d.name).catch(() => {})} />
          ))}
        </ul>
      )}
      {startError && <Note>{startError}</Note>}

      {models.length ? (
        <Collapsible>
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
            Installed ({models.length})
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 divide-y rounded-lg border">
              {models.map((m) => (
                <li key={m.name} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="min-w-0 flex-1 truncate">{m.name}</span>
                  {m.vision && <Eye aria-label="Reads images" className="size-3.5 text-muted-foreground" />}
                  {m.tools && <Wrench aria-label="Uses tools" className="size-3.5 text-muted-foreground" />}
                  <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">{(m.size / 1e9).toFixed(1)} GB</span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1">You have no chat models yet. <strong className="font-medium">qwen3:4b</strong> is a small one to start with (2.5 GB).</p>
          <GetButton name="qwen3:4b" {...get} />
        </div>
      )}

      <form
        role="search"
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          run(onlyTools)
        }}
      >
        <label htmlFor="model-search" className="block font-medium">Find a model</label>
        <div className="flex gap-2">
          <Input id="model-search" value={text} spellCheck={false} placeholder="Name or topic, or empty for popular ones" onChange={(e) => setText(e.target.value)} />
          <Button type="submit"><Search /> Search</Button>
        </div>
        <label className="flex items-center gap-2 text-muted-foreground">
          <input
            type="checkbox"
            className="accent-primary"
            checked={onlyTools}
            onChange={(e) => {
              setOnlyTools(e.target.checked)
              if (search) run(e.target.checked)
            }}
          />
          Only models that can use tools, for work on projects
        </label>
      </form>

      {search && (
        <section aria-label="Search results" className="space-y-2">
          {!found && !error && <Busy>Searching ollama.com…</Busy>}
          {error && <Note>{error}</Note>}
          {found?.length === 0 && <p className="text-muted-foreground">Nothing found.</p>}
          {!!found?.length && (
            <ul className="divide-y rounded-lg border">
              {found.map((m) => (
                <li key={m.name}>
                  <Collapsible>
                    <CollapsibleTrigger className="group flex w-full items-start gap-2 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                      <ChevronRight className="mt-0.5 size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          <span className="font-medium break-all">{m.name}</span>
                          <span className="text-xs text-muted-foreground">{[...m.abilities, ...m.sizes].join(' · ')}</span>
                        </span>
                        <span className="line-clamp-2 text-muted-foreground">{m.description}</span>
                      </span>
                      {m.downloads && <span className="shrink-0 text-xs text-muted-foreground tabular-nums" title="Downloads on ollama.com">{m.downloads}</span>}
                    </CollapsibleTrigger>
                    <CollapsibleContent className="space-y-1 px-3 pb-3 pl-9">
                      <Variants model={m.name} {...get} />
                    </CollapsibleContent>
                  </Collapsible>
                </li>
              ))}
            </ul>
          )}
          {search.text && (found || error) && !/\s/.test(search.text) && (
            <div className="flex items-center gap-2 text-muted-foreground">
              <span className="min-w-0 flex-1">Is "{search.text}" the exact name?</span>
              <GetButton name={search.text} {...get} />
            </div>
          )}
        </section>
      )}
      <p className="text-xs text-muted-foreground">
        Searching sends your search words to <Link href="https://ollama.com/search">ollama.com</Link>. A model runs fastest if it fits into
        the graphics memory of the computer with Ollama, so start small.
      </p>
    </>
  )
}
