import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parsePatch } from '../shared/diff.ts'

test('patches are read correctly, including lines that look like headers', () => {
  const files = parsePatch([
    'diff --git a/my file.sql b/my file.sql', 'index 1..2 100644', '--- a/my file.sql', '+++ b/my file.sql', '@@ -3,3 +3,3 @@ x',
    ' same', '--- old comment', '+++ new', ' diff --git a/x b/x',
    'diff --git a/new.txt b/new.txt', 'new file mode 100644', '--- /dev/null', '+++ b/new.txt', '@@ -0,0 +1 @@', '+one', '\\ No newline at end of file',
    'diff --git a/p.png b/p.png', 'index 1..2 100644', 'GIT binary patch', 'literal 3', 'abc', '', '',
  ].join('\n'))
  assert.deepEqual(files.map((f) => [f.path, f.added, f.removed, f.binary]), [['my file.sql', 1, 1, false], ['new.txt', 1, 0, false], ['p.png', 0, 0, true]])
  assert.deepEqual(files[0].lines, [
    { kind: 'gap', text: '' }, { kind: 'same', text: 'same', before: 3, after: 3 }, { kind: 'remove', text: '-- old comment', before: 4 },
    { kind: 'add', text: '++ new', after: 4 }, { kind: 'same', text: 'diff --git a/x b/x', before: 5, after: 5 },
  ])
})

test('hidden characters and changed line ends become visible', () => {
  const [file] = parsePatch('diff --git a/a b/a\n@@ -1 +1 @@\n-x\r\n+x\u202e\n')
  assert.deepEqual(file.lines.map((l) => l.text), ['x␍', 'x⟨U+202E⟩'])
  const [windows] = parsePatch('diff --git a/a b/a\n@@ -1 +1 @@\n-x\r\n+y\r\n')
  assert.deepEqual(windows.lines.map((l) => l.text), ['x', 'y'])
})
