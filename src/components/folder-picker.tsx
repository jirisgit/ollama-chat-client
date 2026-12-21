import { useEffect, useState } from 'react'
import { ArrowUp, Folder, FolderPlus } from 'lucide-react'
import { Busy, Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { listFolders, makeFolder } from '@/lib/tasks'
import type { FolderList } from '../../shared/task-types'

/** A web page can't learn the path of a folder from the browser's own dialog, so the app's server lists them. */
export function FolderPicker({ start, onPick, onClose }: { start: string; onPick: (folder: string) => void; onClose: () => void }) {
  const [path, setPath] = useState(start)
  const [list, setList] = useState<FolderList>()
  const [error, setError] = useState('')
  /** The name of a new folder while it is typed. */
  const [naming, setNaming] = useState<string>()
  const [making, setMaking] = useState(false)
  const [nameError, setNameError] = useState('')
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

  const open = (folder: string) => {
    setNaming(undefined)
    setNameError('')
    setPath(folder)
  }

  const create = async () => {
    if (!list || making) return
    setMaking(true)
    try {
      open((await makeFolder(list.path, naming ?? '')).path)
    } catch (e) {
      setNameError((e as Error).message)
    } finally {
      setMaking(false)
    }
  }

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
              <Button variant="ghost" className="justify-start text-muted-foreground" onClick={() => open(list.parent!)}><ArrowUp /> Up</Button>
            )}
            {list.folders.map((f) => (
              <Button key={f.path} variant="ghost" className="justify-start font-normal" onClick={() => open(f.path)}>
                <Folder className="text-muted-foreground" /> <span className="truncate">{f.name}</span>
              </Button>
            ))}
            {!list.folders.length && <p className="px-2.5 py-2 text-muted-foreground">No folders in here.</p>}
          </DialogBody>
        )}
        {naming !== undefined && list && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault()
              void create()
            }}
          >
            <label htmlFor="new-folder" className="text-sm font-medium">New folder in {list.path}</label>
            <div className="flex gap-2">
              <Input
                id="new-folder" autoFocus value={naming} spellCheck={false} autoComplete="off" placeholder="my-new-project"
                onChange={(e) => {
                  setNaming(e.target.value)
                  setNameError('')
                }}
              />
              <Button type="submit" variant="outline" disabled={!naming.trim() || making}>Create</Button>
              <Button type="button" variant="ghost" onClick={() => setNaming(undefined)}>Cancel</Button>
            </div>
            {nameError && <Note>{nameError}</Note>}
          </form>
        )}
        <div className="flex justify-end gap-2 border-t pt-4">
          {naming === undefined && (
            <Button variant="ghost" className="mr-auto" disabled={!list} onClick={() => setNaming('')}><FolderPlus /> New folder</Button>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!list} onClick={() => onPick(list!.path)}>Use this folder</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
