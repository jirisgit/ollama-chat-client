import { useCallback, useEffect, useRef, useState } from 'react'
import { dismissDownload, getDownloads, startDownload } from '@/lib/setup'
import type { Download } from '../../shared/setup-types'

export type Downloads = {
  list: Download[]
  running: boolean
  start: (name: string) => Promise<void>
  dismiss: (name: string) => Promise<void>
}

/** Follows the downloads, which run on the server and go on when this page is closed. */
export function useDownloads(enabled: boolean, onDone: () => void): Downloads {
  const [list, setList] = useState<Download[]>([])
  const finished = useRef<Set<string>>(undefined)
  const running = list.some((d) => d.state === 'running')

  const update = useCallback((next: Download[]) => {
    const done = new Set(next.filter((d) => d.state === 'done').map((d) => d.name))
    if (finished.current && [...done].some((name) => !finished.current!.has(name))) onDone()
    finished.current = done
    setList(next)
  }, [onDone])

  useEffect(() => {
    if (enabled) getDownloads().then(update, () => {})
  }, [enabled, update])

  useEffect(() => {
    if (!running) return
    const id = setInterval(() => void getDownloads().then(update, () => {}), 1000)
    return () => clearInterval(id)
  }, [running, update])

  return {
    list,
    running,
    start: (name) => startDownload(name).then(update),
    dismiss: (name) => dismissDownload(name).then(update),
  }
}
