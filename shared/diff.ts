export type DiffLine = { kind: 'add' | 'remove' | 'same' | 'gap'; text: string; before?: number; after?: number }
export type FileDiff = { path: string; binary: boolean; added: number; removed: number; lines: DiffLine[] }

/** Characters that change how text looks without being seen. Code could use them to look harmless. */
const visible = (text: string) =>
  text.replace(/[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`)

/** Both names in the header are the same, as renames are recorded as delete and add. */
function pathOf(header: string) {
  const name = header.slice((header.length + 1) / 2)
  return /^"b\/.*"$/.test(name) ? name.slice(3, -1) : name.slice(2)
}

/** Reads a patch written by git. */
export function parsePatch(patch: string): FileDiff[] {
  const files: FileDiff[] = []
  // What the current part of the file still has to show. Until that is used up, every line is content, whatever it looks like.
  let left = { before: 0, after: 0 }
  let at = { before: 0, after: 0 }
  for (const line of patch.split('\n')) {
    const file = files.at(-1)
    if (file && (left.before > 0 || left.after > 0)) {
      const text = line.slice(1)
      if (line[0] === '+') {
        file.lines.push({ kind: 'add', text, after: at.after++ })
        file.added++
        left.after--
      } else if (line[0] === '-') {
        file.lines.push({ kind: 'remove', text, before: at.before++ })
        file.removed++
        left.before--
      } else if (line[0] !== '\\') {
        file.lines.push({ kind: 'same', text, before: at.before++, after: at.after++ })
        left.before--
        left.after--
      }
      continue
    }
    if (line.startsWith('diff --git ')) files.push({ path: visible(pathOf(line.slice(11))), binary: false, added: 0, removed: 0, lines: [] })
    else if (line === 'GIT binary patch' && file) file.binary = true
    const part = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (part && file) {
      at = { before: Number(part[1]), after: Number(part[3]) }
      left = { before: Number(part[2] ?? 1), after: Number(part[4] ?? 1) }
      if (file.lines.length || at.before > 1) file.lines.push({ kind: 'gap', text: '' })
    }
  }
  for (const file of files) {
    // Windows line ends are only worth showing where they changed.
    const ends = (kind: DiffLine['kind']) => file.lines.some((l) => l.kind === kind && l.text.endsWith('\r'))
    const changed = file.added > 0 && file.removed > 0 && ends('add') !== ends('remove')
    for (const l of file.lines) l.text = visible(l.text.replace(/\r$/, changed && l.kind !== 'same' ? '␍' : ''))
  }
  return files
}
