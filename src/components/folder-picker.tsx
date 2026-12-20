import { useEffect, useState } from 'react'
import { ArrowUp, Folder } from 'lucide-react'
import { Busy, Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { listFolders } from '@/lib/tasks'
import type { FolderList } from '../../shared/task-types'

/** A web page can't learn the path of a folder from the browser's own dialog, so the app's server lists them. */
export function FolderPicker({ start, onPick, onClose }: { start: string; onPick: (folder: string) => void; onClose: () => void }) {
  const [path, setPath] = useState(start)
  const [list, setList] = useState<FolderList>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    listFolders(path).then(
      (l) => {
        if (!current) return
        setList(l)
        setError('')
      },
      (e: Error) => {
        if (!current) return
        // What was typed may not exist. The home folder always does.
        if (path === start && start) setPath('')
        else setError(e.message)
      },
    )
    return () => {
      current = false
    }
  }, [path, start])

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <div className="space-y-1 pr-8">
          <DialogTitle>Choose a project folder</DialogTitle>
          <DialogDescription className="break-all">{list?.path ?? ' '}</DialogDescription>
        </div>
        {error && <Note>{error}</Note>}
        {!list && !error && <Busy>Looking…</Busy>}
        {list && (
          <DialogBody key={list.path} className="h-80 gap-0.5">
            {list.parent && (
              <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => setPath(list.parent!)}><ArrowUp /> Up</Button>
            )}
            {list.folders.map((f) => (
              <Button key={f.path} variant="ghost" className="justify-start font-normal" onClick={() => setPath(f.path)}>
                <Folder className="text-muted-foreground" /> <span className="truncate">{f.name}</span>
              </Button>
            ))}
            {!list.folders.length && <p className="px-2.5 py-2 text-muted-foreground">No folders in here.</p>}
          </DialogBody>
        )}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!list} onClick={() => onPick(list!.path)}>Use this folder</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
