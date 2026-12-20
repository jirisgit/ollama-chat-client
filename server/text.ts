/** Removes terminal control codes, which could otherwise rewrite what you see in the terminal. */
export const clean = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-_][0-?]*[ -/]*[@-~]?/g, '')
    .replace(/\r\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

/** Keeps the start and the end, where commands print what matters. */
export function shorten(text: string, max: number) {
  if (text.length <= max) return text
  const head = Math.floor(max / 3)
  const tail = max - head
  return `${text.slice(0, head)}\n[... ${text.length - max} characters left out ...]\n${text.slice(-tail)}`
}
