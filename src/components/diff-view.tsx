import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import { parsePatch, type DiffLine, type FileDiff } from '../../shared/diff'
import type { Change } from '../../shared/task-types'

const SHOWN = 400
const SIGN = { add: '+', remove: '-', same: ' ', gap: '' }

export function DiffLines({ lines }: { lines: DiffLine[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, SHOWN)
  return (
    <>
      <div className="overflow-x-auto font-mono text-xs leading-5">
        <div className="w-fit min-w-full">
          {shown.map((l, i) =>
            l.kind === 'gap' ? (
              <div key={i} className="bg-muted px-3 text-muted-foreground select-none">⋯</div>
            ) : (
              <div key={i} className={cn('flex whitespace-pre', l.kind === 'add' && 'bg-green-500/15', l.kind === 'remove' && 'bg-red-500/15')}>
                {(l.before ?? l.after) !== undefined && (
                  <span className="w-11 shrink-0 pr-2 text-right text-muted-foreground tabular-nums select-none">{l.after ?? l.before}</span>
                )}
                <span className="w-5 shrink-0 text-center text-muted-foreground select-none">{SIGN[l.kind]}</span>
                <span className="pr-3">{l.text || ' '}</span>
              </div>
            ),
          )}
        </div>
      </div>
      {shown.length < lines.length && (
        <Button variant="link" size="sm" onClick={() => setAll(true)}>Show all {lines.length} lines</Button>
      )}
    </>
  )
}

function FileView({ file, kind, open }: { file: FileDiff; kind?: Change['kind']; open: boolean }) {
  return (
    <Collapsible defaultOpen={open} className="overflow-hidden rounded-lg border">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <ChevronRight className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path}</span>
        {kind && kind !== 'changed' && <span className="text-xs text-muted-foreground">{kind === 'added' ? 'new file' : 'deleted'}</span>}
        {!file.binary && (
          <span className="text-xs text-muted-foreground tabular-nums" aria-label={`${file.added} lines added, ${file.removed} removed`}>
            +{file.added} −{file.removed}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t">
        {file.lines.length ? <DiffLines lines={file.lines} /> : (
          <p className="px-3 py-2 text-sm text-muted-foreground">{file.binary ? 'Not a text file, so its content can\'t be shown.' : 'Empty file.'}</p>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The changes of a task, file by file. */
export function PatchView({ patch, changes }: { patch: string; changes: Change[] }) {
  const files = useMemo(() => parsePatch(patch), [patch])
  return (
    <div className="space-y-2">
      {files.map((f, i) => (
        // git and the list of changes use the same order.
        <FileView key={f.path} file={f} kind={changes[i]?.kind} open={files.length <= 5} />
      ))}
    </div>
  )
}
