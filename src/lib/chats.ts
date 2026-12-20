import { useCallback, useEffect, useRef, useState } from 'react'
import { imagesOf, withFiles, type Attachment } from '@/lib/attachments'
import { streamChat } from '@/lib/ollama'

export type Timing = {
  /** Wall clock from pressing send to the last token, as seen by the browser. */
  totalMs?: number
  /** Wall clock from pressing send to the first token (queueing + model load + prompt). */
  firstTokenMs?: number
  /** Wall clock spent on reasoning before the answer began. */
  thinkingMs?: number
  /**
   * Reported by Ollama as load_duration. It covers loading the model and also
   * queueing until other models have finished and made room for it.
   */
  waitMs?: number
  /** Reported by Ollama, generation only. */
  tokensPerSecond?: number
}

export type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** Only on user messages. */
  attachments?: Attachment[]
  // The rest is only set on assistant messages.
  model?: string
  thinking?: string
  status?: 'streaming' | 'done' | 'stopped' | 'error'
  error?: string
  /** The model ran into its token limit. */
  truncated?: boolean
  startedAt?: number
  timing?: Timing
}

export type Chat = {
  id: string
  createdAt: number
  model: string
  draft: string
  /** Files added to the message being written. */
  draftAttachments?: Attachment[]
  messages: Message[]
  /** An answer finished while another tab was in front. */
  unread?: boolean
}

const CHAT_PREFIX = 'ollama-chat:'
const LAST_MODEL = 'ollama-last-model'
const ACTIVE = 'ollama-active-chat'

// crypto.randomUUID only exists on https and localhost.
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

const newChat = (): Chat => ({
  id: newId(),
  createdAt: Date.now(),
  model: localStorage.getItem(LAST_MODEL) ?? '',
  draft: '',
  messages: [],
})

export const chatTitle = (chat: Chat) => {
  const first = chat.messages[0]
  return first?.content.trim().split('\n')[0].slice(0, 60) || first?.attachments?.[0]?.name || 'New chat'
}

export const isStreaming = (chat: Chat) => chat.messages.at(-1)?.status === 'streaming'

/** Image bytes are what fills browser storage; keeps everything else. */
function withoutImages(chat: Chat): Chat {
  const strip = (list?: Attachment[]) => list?.map((a) => (a.kind === 'image' ? { ...a, data: '' } : a))
  return {
    ...chat,
    draftAttachments: undefined,
    messages: chat.messages.map((m) => (m.attachments ? { ...m, attachments: strip(m.attachments) } : m)),
  }
}

function loadChats(): Chat[] {
  const chats: Chat[] = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(CHAT_PREFIX)) continue
    try {
      const chat = JSON.parse(localStorage.getItem(key)!) as Chat
      // A reload cuts off running answers.
      chat.messages = chat.messages.map((m) =>
        m.status === 'streaming' ? { ...m, status: 'stopped' } : m,
      )
      chats.push(chat)
    } catch {
      localStorage.removeItem(key)
    }
  }
  return chats.sort((a, b) => a.createdAt - b.createdAt)
}

/**
 * Each chat has its own storage key and is only written when it changed, so two
 * browser windows don't overwrite each other's chats.
 */
function usePersistence(chats: Chat[]) {
  const latest = useRef(chats)
  const saved = useRef(new Map(chats.map((c) => [c.id, c])))
  const timer = useRef<number | undefined>(undefined)

  const save = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    for (const chat of latest.current) {
      if (chat.messages.length === 0 || saved.current.get(chat.id) === chat) continue
      const key = CHAT_PREFIX + chat.id
      try {
        localStorage.setItem(key, JSON.stringify(chat))
      } catch {
        try {
          localStorage.setItem(key, JSON.stringify(withoutImages(chat)))
          console.warn('Browser storage is full, so this chat was saved without its images')
        } catch (e) {
          console.warn('Could not save chat, browser storage may be full', e)
          continue
        }
      }
      saved.current.set(chat.id, chat)
    }
    for (const id of saved.current.keys()) {
      if (latest.current.some((c) => c.id === id)) continue
      localStorage.removeItem(CHAT_PREFIX + id)
      saved.current.delete(id)
    }
  }, [])

  useEffect(() => {
    latest.current = chats
    timer.current ??= window.setTimeout(save, 500)
  }, [chats, save])

  useEffect(() => {
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  }, [save])
}

export function useChats() {
  const [chats, setChats] = useState<Chat[]>(() => {
    const stored = loadChats()
    return stored.length ? stored : [newChat()]
  })
  const [activeId, setActiveId] = useState(() => {
    const stored = sessionStorage.getItem(ACTIVE)
    return chats.some((c) => c.id === stored) ? stored! : chats.at(-1)!.id
  })
  const [closed, setClosed] = useState<{ chat: Chat; index: number }[]>([])
  const running = useRef(new Map<string, AbortController>())
  const activeRef = useRef(activeId)

  usePersistence(chats)

  const update = useCallback((id: string, change: (chat: Chat) => Partial<Chat>) => {
    setChats((all) => all.map((c) => (c.id === id ? { ...c, ...change(c) } : c)))
  }, [])

  const select = (id: string) => {
    activeRef.current = id
    sessionStorage.setItem(ACTIVE, id)
    setActiveId(id)
    update(id, (c) => (c.unread ? { unread: false } : {}))
  }

  const add = () => {
    const chat = newChat()
    setChats((all) => [...all, chat])
    select(chat.id)
  }

  const close = (id: string) => {
    running.current.get(id)?.abort()
    const index = chats.findIndex((c) => c.id === id)
    const chat = chats[index]
    let rest = chats.filter((c) => c.id !== id)
    if (rest.length === 0) rest = [newChat()]
    setChats(rest)
    if (chat.messages.length > 0) {
      const messages = chat.messages.map((m): Message =>
        m.status === 'streaming' ? { ...m, status: 'stopped' } : m,
      )
      setClosed((all) => [...all, { chat: { ...chat, messages }, index }])
    }
    if (id === activeId) select(rest[Math.min(index, rest.length - 1)].id)
  }

  const reopen = () => {
    const last = closed.at(-1)
    if (!last) return
    setClosed((all) => all.slice(0, -1))
    setChats((all) => all.toSpliced(last.index, 0, last.chat))
    select(last.chat.id)
  }

  const setModel = (id: string, model: string) => {
    localStorage.setItem(LAST_MODEL, model)
    update(id, () => ({ model }))
  }

  const setDraft = (id: string, draft: string) => update(id, () => ({ draft }))

  const attach = (id: string, files: Attachment[]) =>
    update(id, (c) => ({ draftAttachments: [...(c.draftAttachments ?? []), ...files] }))

  const detach = (id: string, attachmentId: string) =>
    update(id, (c) => ({ draftAttachments: c.draftAttachments?.filter((a) => a.id !== attachmentId) }))

  /** Streams an answer to `history`. Every chat has its own run, so they work in parallel. */
  const run = async (chat: Chat, history: Message[]) => {
    if (running.current.has(chat.id)) return
    const controller = new AbortController()
    running.current.set(chat.id, controller)

    const answer: Message = {
      id: newId(),
      role: 'assistant',
      content: '',
      model: chat.model,
      status: 'streaming',
      startedAt: Date.now(),
    }
    update(chat.id, () => ({ messages: [...history, answer] }))

    const start = performance.now()
    const elapsed = () => performance.now() - start
    const timing: Timing = {}
    const patch = (change: (m: Message) => Partial<Message>) =>
      update(chat.id, (c) => ({
        messages: c.messages.map((m) => (m.id === answer.id ? { ...m, ...change(m) } : m)),
      }))

    let end: Partial<Message>
    try {
      const context = history
        .map(({ role, content, attachments }) => {
          const images = imagesOf(attachments)
          return { role, content: withFiles(content, attachments), ...(images.length > 0 && { images }) }
        })
        .filter((m) => m.content || m.images)
      let truncated = false
      for await (const chunk of streamChat(chat.model, context, controller.signal)) {
        const { content = '', thinking = '' } = chunk.message ?? {}
        if (content || thinking) {
          timing.firstTokenMs ??= elapsed()
          if (thinking) timing.thinkingMs = elapsed() - timing.firstTokenMs
          const snapshot = { ...timing }
          patch((m) => ({
            content: m.content + content,
            thinking: (m.thinking ?? '') + thinking,
            timing: snapshot,
          }))
        }
        if (chunk.done) {
          truncated = chunk.done_reason === 'length'
          if (chunk.load_duration) timing.waitMs = chunk.load_duration / 1e6
          if (chunk.eval_count && chunk.eval_duration)
            timing.tokensPerSecond = chunk.eval_count / (chunk.eval_duration / 1e9)
        }
      }
      end = { status: 'done', truncated }
    } catch (e) {
      end = controller.signal.aborted
        ? { status: 'stopped' }
        : { status: 'error', error: e instanceof Error ? e.message : String(e) }
    }
    timing.totalMs = elapsed()
    running.current.delete(chat.id)
    patch(() => ({ ...end, timing }))
    if (activeRef.current !== chat.id) update(chat.id, () => ({ unread: true }))
  }

  const send = (chat: Chat) => {
    const content = chat.draft.trim()
    const attachments = chat.draftAttachments ?? []
    if ((!content && !attachments.length) || !chat.model || isStreaming(chat)) return
    update(chat.id, () => ({ draft: '', draftAttachments: undefined }))
    const message: Message = { id: newId(), role: 'user', content }
    if (attachments.length) message.attachments = attachments
    void run(chat, [...chat.messages, message])
  }

  /** Drops the last answer and asks again, with whatever model is selected now. */
  const retry = (chat: Chat) => void run(chat, chat.messages.slice(0, -1))

  const stop = (id: string) => running.current.get(id)?.abort()

  return {
    chats, activeId, canReopen: closed.length > 0,
    select, add, close, reopen, setModel, setDraft, attach, detach, send, retry, stop,
  }
}
