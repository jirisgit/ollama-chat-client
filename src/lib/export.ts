import { chatTitle, type Chat, type Message } from '@/lib/chats'

function answerToMarkdown(m: Message) {
  const parts = [`## ${m.model ?? 'Assistant'}`]
  if (m.thinking?.trim()) {
    // A blank line after <summary> lets Markdown renderers format the inside.
    parts.push(`<details>\n<summary>Thinking</summary>\n\n${m.thinking.trim()}\n\n</details>`)
  }
  if (m.content.trim()) parts.push(m.content.trim())
  if (m.status === 'error') parts.push(`> **Error:** ${m.error ?? 'unknown'}`)
  if (m.status === 'stopped') parts.push('*Stopped before the answer was finished.*')
  if (m.truncated) parts.push('*Cut off at the token limit.*')
  return parts.join('\n\n')
}

function questionToMarkdown(m: Message) {
  const parts = ['## You']
  for (const a of m.attachments ?? []) {
    parts.push(
      a.kind === 'image'
        ? `*Image: ${a.name}*`
        : `<details>\n<summary>File: ${a.name}</summary>\n\n${a.data.trim()}\n\n</details>`,
    )
  }
  if (m.content.trim()) parts.push(m.content.trim())
  return parts.join('\n\n')
}

export function chatToMarkdown(chat: Chat) {
  const header = `# ${chatTitle(chat)}\n\n*Exported ${new Date().toLocaleString()}*`
  const messages = chat.messages.map((m) =>
    m.role === 'user' ? questionToMarkdown(m) : answerToMarkdown(m),
  )
  return [header, ...messages].join('\n\n---\n\n') + '\n'
}

function fileName(chat: Chat) {
  const slug = chatTitle(chat)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
  const date = new Date(chat.createdAt).toISOString().slice(0, 10)
  return `${slug || 'chat'}-${date}.md`
}

export function downloadChat(chat: Chat) {
  const blob = new Blob([chatToMarkdown(chat)], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName(chat)
  link.click()
  // Revoking right away can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
