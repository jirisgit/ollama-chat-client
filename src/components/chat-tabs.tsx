import { LoaderCircle, Plus, Undo2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TabsList, TabsTrigger } from '@/components/ui/tabs'
import { chatTitle, isStreaming, type Chat } from '@/lib/chats'

type Props = {
  chats: Chat[]
  canReopen: boolean
  onAdd: () => void
  onClose: (id: string) => void
  onReopen: () => void
}

export function ChatTabs({ chats, canReopen, onAdd, onClose, onReopen }: Props) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="min-w-0 overflow-x-auto [scrollbar-width:none]">
        <TabsList aria-label="Chats">
          {chats.map((chat) => (
            <div
              key={chat.id}
              className="relative h-full"
              onAuxClick={(e) => e.button === 1 && onClose(chat.id)}
            >
              <TabsTrigger value={chat.id} title={chatTitle(chat)} className="h-full max-w-48 pr-7 pl-2.5">
                {isStreaming(chat) ? (
                  <LoaderCircle aria-label="Answering" className="size-3.5 animate-spin" />
                ) : (
                  chat.unread && (
                    <span role="img" aria-label="New answer" className="size-2 shrink-0 rounded-full bg-primary" />
                  )
                )}
                <span className="truncate">{chatTitle(chat)}</span>
              </TabsTrigger>
              <button
                type="button"
                aria-label={`Close ${chatTitle(chat)}`}
                onClick={() => onClose(chat.id)}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </TabsList>
      </div>
      <Button variant="ghost" size="icon" aria-label="New chat" title="New chat" onClick={onAdd}>
        <Plus />
      </Button>
      {canReopen && (
        <Button variant="ghost" size="icon" aria-label="Reopen closed chat" title="Reopen closed chat" onClick={onReopen}>
          <Undo2 />
        </Button>
      )}
    </div>
  )
}
