import { FileText, ImageOff, X } from 'lucide-react'
import { imageUrl, type Attachment } from '@/lib/attachments'
import { cn } from '@/lib/utils'

function formatSize(text: string) {
  const kb = new Blob([text]).size / 1000
  return kb < 1000 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1000).toFixed(1)} MB`
}

/** `onRemove` turns on remove buttons, for the message being written. */
export function AttachmentList({
  attachments, onRemove, className,
}: {
  attachments: Attachment[]
  onRemove?: (id: string) => void
  className?: string
}) {
  return (
    <ul className={cn('flex flex-wrap gap-2', className)}>
      {attachments.map((a) => (
        <li key={a.id} className="group/file relative" title={a.name}>
          {a.kind === 'image' && a.data ? (
            <img src={imageUrl(a)} alt={a.name} className="size-16 rounded-md border object-cover" />
          ) : (
            <div className="flex h-16 max-w-52 items-center gap-2 rounded-md border bg-background px-2.5 text-xs">
              {a.kind === 'image' ? (
                <ImageOff className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <FileText className="size-4 shrink-0 text-muted-foreground" />
              )}
              <div className="min-w-0">
                <div className="truncate font-medium">{a.name}</div>
                <div className="text-muted-foreground">
                  {a.kind === 'image' ? 'Image not saved, storage was full' : formatSize(a.data)}
                </div>
              </div>
            </div>
          )}
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${a.name}`}
              title={`Remove ${a.name}`}
              onClick={() => onRemove(a.id)}
              className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
