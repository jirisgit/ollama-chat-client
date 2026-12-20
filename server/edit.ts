/** The message goes back to the model. */
export class EditError extends Error {}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length
const indentOf = (line: string) => line.match(/^[ \t]*/)![0]

/** Models often copy the "12: " that read_file puts in front of each line. */
function withoutLineNumbers(text: string) {
  const lines = text.split('\n')
  return lines.every((l) => /^\s*\d+: ?/.test(l) || !l.trim()) && lines.some((l) => l.trim())
    ? lines.map((l) => l.replace(/^\s*\d+: ?/, '')).join('\n')
    : undefined
}

function findExact(text: string, part: string) {
  const found: number[] = []
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) found.push(i)
  return found
}

/** Finds lines that are equal apart from the spaces around them. */
function findLoose(text: string, part: string) {
  const lines = text.split('\n')
  const wanted = part.replace(/^\n+|\s+$/g, '').split('\n').map((l) => l.trim())
  const found: { start: number; end: number; first: string }[] = []
  let offset = 0
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (wanted.every((w, j) => lines[i + j].trim() === w)) {
      const length = lines.slice(i, i + wanted.length).join('\n').length
      found.push({ start: offset, end: offset + length, first: lines[i] })
    }
    offset += lines[i].length + 1
  }
  return found
}

/** Moves the new text to the indentation of the place it goes to. */
function reindent(text: string, from: string, to: string) {
  if (from === to) return text
  return text
    .split('\n')
    .map((l) => (!l.trim() ? l : l.startsWith(from) ? to + l.slice(from.length) : to + l.trimStart()))
    .join('\n')
}

function tooMany(text: string, starts: number[]): never {
  throw new EditError(
    `old_text appears ${starts.length} times (lines ${starts.slice(0, 5).map((s) => lineOf(text, s)).join(', ')}). Include more of the lines around it so it matches one place.`,
  )
}

/** Replaces `oldText`, which must be found in exactly one place. Untouched lines keep their line endings. */
export function replaceOnce(raw: string, oldText: string, newText: string) {
  if (!oldText.trim()) throw new EditError('old_text is empty. Give the exact text to replace.')
  const text = raw.replaceAll('\r\n', '\n')
  let part = oldText.replaceAll('\r\n', '\n')
  let next = newText.replaceAll('\r\n', '\n')
  if (part === next) throw new EditError('old_text and new_text are the same, so nothing would change.')

  let exact = findExact(text, part)
  if (!exact.length) {
    const plain = withoutLineNumbers(part)
    if (plain !== undefined) {
      part = plain
      next = withoutLineNumbers(next) ?? next
      exact = findExact(text, part)
    }
  }
  let start: number
  let end: number
  if (exact.length > 1) tooMany(text, exact)
  if (exact.length === 1) {
    start = exact[0]
    end = start + part.length
  } else {
    const loose = findLoose(text, part)
    if (loose.length > 1) tooMany(text, loose.map((l) => l.start))
    if (!loose.length) throw new EditError('old_text was not found. Read the file again and copy the text exactly.')
    start = loose[0].start
    end = loose[0].end
    next = reindent(next.replace(/^\n+|\s+$/g, ''), indentOf(part.replace(/^\n+/, '')), indentOf(loose[0].first))
  }

  // Back to positions in the file as it is, where some line breaks take two characters.
  const rawIndex = (index: number) => {
    let at = 0
    for (let i = 0; i < index; i++) at += raw[at] === '\r' && raw[at + 1] === '\n' ? 2 : 1
    return at
  }
  const crlf = (raw.match(/\r\n/g)?.length ?? 0) * 2 > (raw.match(/\n/g)?.length ?? 0)
  const result = raw.slice(0, rawIndex(start)) + (crlf ? next.replaceAll('\n', '\r\n') : next) + raw.slice(rawIndex(end))
  if (result === raw) throw new EditError('The file already looks like that, so nothing would change.')
  return result
}
