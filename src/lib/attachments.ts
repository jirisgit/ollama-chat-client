export type Attachment = {
  id: string
  name: string
  kind: 'text' | 'image'
  /** MIME type of `data`. */
  mime: string
  /**
   * File text, or base64 image bytes without a data: prefix. Empty when the
   * image had to be left out of browser storage because it was full.
   */
  data: string
}

/** What the file picker offers. Dropped and pasted files can be any text file or image. */
export const ACCEPT = 'image/*,text/*,.md,.markdown,.mdx,.txt,.json,.yaml,.yml,.csv,.xml,.html,.css,.js,.ts,.tsx,.py'

/** Large files still fit, but Ollama silently cuts prompts longer than the model's context. */
const MAX_TEXT_BYTES = 1_000_000
const MAX_IMAGE_BYTES = 30_000_000
/** Vision models downscale anyway, and smaller images keep chats inside browser storage. */
const MAX_IMAGE_SIDE = 1536

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10)

export const imageUrl = (a: Attachment) => `data:${a.mime};base64,${a.data}`

function base64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '')
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'))
    reader.readAsDataURL(file)
  })
}

/** Ollama reads PNG and JPEG. Anything else, or anything large, becomes a JPEG. */
async function readImage(file: File): Promise<Pick<Attachment, 'mime' | 'data'>> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name} is not an image this browser can open`)
  })
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height))
  const keep = scale === 1 && file.size < 500_000 && (file.type === 'image/png' || file.type === 'image/jpeg')
  if (keep) {
    bitmap.close()
    return { mime: file.type, data: await base64(file) }
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')!
  // JPEG has no transparency; white reads better than black behind it.
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const url = canvas.toDataURL('image/jpeg', 0.85)
  return { mime: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) }
}

export async function readAttachment(file: File): Promise<Attachment> {
  if (file.type.startsWith('image/')) {
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name} is larger than 30 MB`)
    return { id: newId(), name: file.name, kind: 'image', ...(await readImage(file)) }
  }
  if (file.size > MAX_TEXT_BYTES) throw new Error(`${file.name} is larger than 1 MB`)
  const text = await file.text()
  if (text.includes('\0')) throw new Error(`${file.name} is not a text file or image`)
  return { id: newId(), name: file.name, kind: 'text', mime: file.type || 'text/plain', data: text }
}

/** Text files go in front of the typed message, so the model reads them as context. */
export function withFiles(content: string, attachments: Attachment[] = []) {
  const files = attachments
    .filter((a) => a.kind === 'text')
    .map((a) => `<file name="${a.name.replace(/"/g, "'")}">\n${a.data.trim()}\n</file>`)
  return [...files, content].filter(Boolean).join('\n\n')
}

export const imagesOf = (attachments: Attachment[] = []) =>
  attachments.filter((a) => a.kind === 'image' && a.data).map((a) => a.data)
