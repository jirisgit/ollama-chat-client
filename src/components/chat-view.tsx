import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Paperclip, Square } from 'lucide-react'
import { AttachmentList } from '@/components/attachments'
import { MessageView } from '@/components/message'
import { ModelSelect } from '@/components/model-select'
import { Link } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ACCEPT, readAttachment, type Attachment } from '@/lib/attachments'
import { isStreaming, type Chat } from '@/lib/chats'
import { cn } from '@/lib/utils'
import type { Model } from '@/lib/ollama'

/** The licence asks for a link to the source code of the version that is running. */
const SOURCE_URL = 'https://github.com/jirisgit/ollama-chat-client'

type Props = {
  chat: Chat
  models: Model[]
  loadingModels: boolean
  onOpenModels: () => void
  onModel: (model: string) => void
  onDraft: (draft: string) => void
  onAttach: (files: Attachment[]) => void
  onDetach: (id: string) => void
  onSend: () => void
  onRetry: () => void
  onStop: () => void
}

export function ChatView({
  chat, models, loadingModels, onOpenModels, onModel, onDraft, onAttach, onDetach, onSend, onRetry, onStop,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const atBottom = useRef(true)
  const [fileError, setFileError] = useState('')
  const [dragging, setDragging] = useState(false)
  const streaming = isStreaming(chat)
  // A remembered model may have been removed from the server since.
  const modelInfo = models.find((m) => m.name === chat.model)
  const model = modelInfo ? chat.model : ''
  const attachments = chat.draftAttachments ?? []
  const needsVision = !!modelInfo && !modelInfo.vision && attachments.some((a) => a.kind === 'image')
  const canSend = !!model && !needsVision && (!!chat.draft.trim() || attachments.length > 0)

  useEffect(() => {
    if (!fileError) return
    const id = setTimeout(() => setFileError(''), 6000)
    return () => clearTimeout(id)
  }, [fileError])

  const addFiles = async (files: File[]) => {
    if (!files.length) return
    const results = await Promise.allSettled(files.map(readAttachment))
    const added = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [String(r.reason?.message ?? r.reason)] : []))
    if (added.length) onAttach(added)
    setFileError(errors.join('. '))
  }

  // Follow the answer, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current!
    if (atBottom.current) el.scrollTop = el.scrollHeight
  }, [chat.messages])

  const submit = () => {
    if (!canSend || streaming) return
    atBottom.current = true
    onSend()
  }

  return (
    <div className="flex h-full flex-col">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {chat.messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground">
            <p>{model ? `Ask ${model} something.` : !loadingModels && 'Select a model to start.'}</p>
            <p className="text-xs"><Link href={SOURCE_URL}>Source code</Link></p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
            {chat.messages.map((m, i) => (
              <MessageView
                key={m.id}
                message={m}
                onRetry={model && i === chat.messages.length - 1 ? onRetry : undefined}
              />
            ))}
          </div>
        )}
      </div>

      <form
        className="mx-auto w-full max-w-3xl px-4 pb-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          setDragging(false)
          void addFiles([...e.dataTransfer.files])
        }}
      >
        {(fileError || needsVision) && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {fileError || `${model} can't read images. Pick a vision model or remove the images.`}
          </p>
        )}
        <div
          className={cn(
            'rounded-xl border border-input transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30',
            dragging && 'border-ring bg-accent/50 ring-3 ring-ring/50',
          )}
        >
          {attachments.length > 0 && (
            <AttachmentList attachments={attachments} onRemove={onDetach} className="px-3 pt-3" />
          )}
          <Textarea
            autoFocus
            aria-label="Message"
            placeholder="Message"
            value={chat.draft}
            onChange={(e) => onDraft(e.target.value)}
            onPaste={(e) => {
              // Only take over when files are pasted, so plain text pastes as usual.
              const files = [...e.clipboardData.files]
              if (!files.length) return
              e.preventDefault()
              void addFiles(files)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
            className="max-h-60 resize-none border-0 px-3 py-2.5 focus-visible:ring-0 dark:bg-transparent"
          />
          <div className="flex items-center gap-2 p-2">
            <input
              ref={picker}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              onChange={(e) => {
                void addFiles([...(e.target.files ?? [])])
                // Lets the same file be picked again after removing it.
                e.target.value = ''
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Attach files"
              title="Attach Markdown or text files, or images for vision models"
              onClick={() => picker.current?.click()}
            >
              <Paperclip />
            </Button>
            <ModelSelect
              models={models}
              loading={loadingModels}
              value={model}
              onChange={onModel}
              onOpen={onOpenModels}
            />
            <div className="flex-1" />
            {streaming ? (
              <Button key="stop" type="button" size="icon" variant="secondary" aria-label="Stop" title="Stop" onClick={onStop}>
                <Square className="fill-current" />
              </Button>
            ) : (
              <Button key="send" type="submit" size="icon" aria-label="Send" title="Send" disabled={!canSend}>
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  )
}
