import { memo, useEffect, useRef, useState, type ComponentProps } from 'react'
import { ChevronRight, Clock, RotateCcw } from 'lucide-react'
import Markdown, { type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { AttachmentList } from '@/components/attachments'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { Message } from '@/lib/chats'

function formatMs(ms: number) {
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

function LiveTimer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(id)
  }, [])
  return <>{formatMs(Math.max(0, now - startedAt))}</>
}

function Stats({ message }: { message: Message }) {
  const { status, model, startedAt, timing = {}, truncated } = message
  const details = [
    // Under half a second the model was already in memory and nothing was queued.
    timing.waitMs && timing.waitMs >= 500 && `waited ${formatMs(timing.waitMs)} for model`,
    timing.firstTokenMs !== undefined && `first token after ${formatMs(timing.firstTokenMs)}`,
    timing.firstTokenMs !== undefined &&
      timing.totalMs !== undefined &&
      `generated in ${formatMs(timing.totalMs - timing.firstTokenMs)}`,
    timing.tokensPerSecond && `${timing.tokensPerSecond.toFixed(1)} tokens/s`,
    status === 'stopped' && 'stopped',
    truncated && 'cut off at the token limit',
  ].filter(Boolean)

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1 font-medium text-foreground" data-testid="total-time">
        <Clock className="size-3" />
        {status === 'streaming' ? (
          <LiveTimer startedAt={startedAt!} />
        ) : timing.totalMs !== undefined ? (
          formatMs(timing.totalMs)
        ) : (
          'not measured'
        )}
      </span>
      <span>{model}</span>
      {details.map((d) => (
        <span key={String(d)} className="before:mr-2 before:content-['·']">{d}</span>
      ))}
    </div>
  )
}

function Thinking({ message }: { message: Message }) {
  const active = message.status === 'streaming' && !message.content
  const ms = message.timing?.thinkingMs
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
        {active ? <span className="animate-pulse">Thinking…</span> : `Thought for ${formatMs(ms ?? 0)}`}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 ml-2 border-l pl-4 text-sm whitespace-pre-wrap text-muted-foreground">
          {message.thinking!.trim()}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function CodeBlock({ node: _node, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const pre = useRef<HTMLPreElement>(null)
  return (
    <div className="group/code relative">
      <pre ref={pre} {...props} />
      <CopyButton
        getText={() => pre.current?.textContent?.replace(/\n$/, '') ?? ''}
        label="Copy code"
        className="absolute top-2 right-2 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
      />
    </div>
  )
}

const AssistantText = memo(function AssistantText({ content }: { content: string }) {
  return (
    <div className="prose prose-sm prose-neutral max-w-none break-words dark:prose-invert prose-pre:border prose-pre:bg-muted prose-pre:text-foreground prose-code:before:content-none prose-code:after:content-none">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          // `node` is react-markdown's own prop and must not reach the DOM.
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          // Loading an image from an answer would tell its server that you read it.
          img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">{alt || 'Image'}</a>,
          table: ({ node: _node, ...props }) => <div className="overflow-x-auto"><table {...props} /></div>,
          pre: CodeBlock,
        }}
      >
        {content}
      </Markdown>
    </div>
  )
})

/** `onRetry` is only passed for the last message. */
export function MessageView({ message, onRetry }: { message: Message; onRetry?: () => void }) {
  if (message.role === 'user') {
    return (
      <div className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-2">
        {message.attachments && <AttachmentList attachments={message.attachments} className="justify-end" />}
        {message.content && (
          <div className="rounded-lg bg-muted px-3.5 py-2 text-sm break-words whitespace-pre-wrap">
            {message.content}
          </div>
        )}
      </div>
    )
  }

  const { status, content, thinking, error } = message
  return (
    <div className="space-y-3">
      {thinking?.trim() && <Thinking message={message} />}
      {content && <AssistantText content={content} />}
      {status === 'streaming' && !content && !thinking && (
        <p className="animate-pulse text-sm text-muted-foreground">Waiting for the model…</p>
      )}
      {status === 'error' && (
        <p role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Stats message={message} />
        {onRetry && (status === 'error' || status === 'stopped') && (
          <Button variant="ghost" size="xs" onClick={onRetry}>
            <RotateCcw /> Retry
          </Button>
        )}
      </div>
    </div>
  )
}
