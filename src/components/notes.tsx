import type { ReactNode } from 'react'
import { Check, CircleAlert, LoaderCircle } from 'lucide-react'

export const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-4">{children}</a>
)

export const Note = ({ ok = false, children }: { ok?: boolean; children: ReactNode }) => (
  <div role={ok ? 'status' : 'alert'} className="flex gap-2 rounded-lg border px-3 py-2">
    {ok ? <Check className="mt-0.5 size-4 shrink-0" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />}
    <div className="min-w-0 space-y-1">{children}</div>
  </div>
)

export const Busy = ({ children }: { children: ReactNode }) => (
  <p role="status" className="flex items-center gap-2 text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />{children}</p>
)
