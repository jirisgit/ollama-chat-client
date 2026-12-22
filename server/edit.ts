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

/** The letter pairs of a line, to tell how alike two lines are. */
function pairsOf(line: string) {
  const t = line.trim()
  const pairs = new Map<string, number>()
  for (let i = 0; i < t.length - 1; i++) pairs.set(t.slice(i, i + 2), (pairs.get(t.slice(i, i + 2)) ?? 0) + 1)
  return { text: t, pairs, size: Math.max(0, t.length - 1), blank: !t }
}

/** 1 for lines that are equal apart from the spaces around them, 0 for lines with nothing in common. */
function likeness(a: ReturnType<typeof pairsOf>, b: ReturnType<typeof pairsOf>) {
  if (a.blank || b.blank) return a.blank && b.blank ? 1 : 0
  // A line of one character has no pairs.
  if (!a.size || !b.size) return a.text === b.text ? 1 : 0
  let shared = 0
  for (const [pair, n] of a.pairs) shared += Math.min(n, b.pairs.get(pair) ?? 0)
  return (2 * shared) / (a.size + b.size)
}

const MOST_SHOWN = 40

/**
 * The lines of the file that come closest to `part`, numbered like read_file shows them, so the model can copy them
 * without reading the file again. Nothing when no place is at least half alike.
 */
function closest(text: string, part: string) {
  const lines = text.split('\n')
  const wanted = part.replace(/^\n+|\s+$/g, '').split('\n')
  const size = Math.min(wanted.length, lines.length)
  // A long file and a long old_text would take a while, and the hint is only a help.
  if (!size || lines.length * size > 400_000) return undefined
  const have = lines.map(pairsOf)
  const want = wanted.map(pairsOf)
  let best = { score: 0, at: 0 }
  for (let i = 0; i + size <= lines.length; i++) {
    let sum = 0
    for (let j = 0; j < size; j++) sum += likeness(have[i + j], want[j])
    const score = sum / wanted.length
    if (score > best.score) best = { score, at: i }
  }
  if (best.score < 0.5) return undefined
  const shown = lines.slice(best.at, best.at + Math.min(size, MOST_SHOWN)).map((l, j) => `${best.at + j + 1}: ${l}`)
  const last = best.at + size
  return `The closest text is at lines ${best.at + 1}-${last}:\n${shown.join('\n')}${size > MOST_SHOWN ? `\n(${size - MOST_SHOWN} more lines up to line ${last})` : ''}`
}

function tooMany(text: string, starts: number[]): never {
  throw new EditError(
    `old_text appears ${starts.length} times (lines ${starts.slice(0, 5).map((s) => lineOf(text, s)).join(', ')}). Give line, the number of the line where it starts, or include more of the lines around it.`,
  )
}

/** Of several matches, the one that starts nearest to `line`. Two equally near ones are still too many. */
function pick<T>(text: string, found: T[], startOf: (f: T) => number, line?: number): T {
  if (found.length < 2) return found[0]
  if (line === undefined) tooMany(text, found.map(startOf))
  const distance = (f: T) => Math.abs(lineOf(text, startOf(f)) - line)
  const best = Math.min(...found.map(distance))
  const nearest = found.filter((f) => distance(f) === best)
  if (nearest.length > 1) tooMany(text, found.map(startOf))
  return nearest[0]
}

/**
 * Replaces `oldText`, which must be found in exactly one place, or the one nearest to `line`. Untouched lines keep their
 * line endings.
 */
export function replaceOnce(raw: string, oldText: string, newText: string, line?: number) {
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
  if (exact.length) {
    start = pick(text, exact, (s) => s, line)
    end = start + part.length
  } else {
    const loose = findLoose(text, part)
    if (!loose.length) {
      const near = closest(text, part)
      throw new EditError(near
        ? `old_text was not found. ${near}\nCopy old_text exactly from these lines, without the numbers in front.`
        : 'old_text was not found. Read the file again and copy the text exactly.')
    }
    const found = pick(text, loose, (l) => l.start, line)
    start = found.start
    end = found.end
    next = reindent(next.replace(/^\n+|\s+$/g, ''), indentOf(part.replace(/^\n+/, '')), indentOf(found.first))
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
