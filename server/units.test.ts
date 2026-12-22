import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { replaceOnce } from './edit.ts'
import { makeRoom, runLoop } from './loop.ts'
import { callsFromText, ModelError, type Turn, type WireMessage } from './ollama.ts'
import { Snapshot } from './snapshot.ts'
import { clean } from './text.ts'
import { Toolbox } from './tools.ts'
import { isSecret, matches, Workspace } from './workspace.ts'

const temp: string[] = []
async function folder(files: Record<string, string> = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'agent-test-'))
  temp.push(dir)
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fs.writeFile(path.join(dir, name), content)
  }
  return dir
}
after(() => Promise.all(temp.map((d) => fs.rm(d, { recursive: true, force: true }))))

test('paths stay inside the working copy', async () => {
  const outside = await folder({ 'secret.txt': 'x' })
  const dir = await folder({ 'src/a.ts': 'a', '.git/config': 'x' })
  await fs.symlink(outside, path.join(dir, 'link'), 'junction')
  const space = await Workspace.open(dir)
  for (const ok of ['src/a.ts', './src/a.ts', '/work/src/a.ts', 'src\\a.ts', 'src/../src/a.ts'])
    assert.equal(space.relative(await space.resolve(ok)), 'src/a.ts', ok)
  assert.equal(space.relative(await space.resolve('new/b.ts')), 'new/b.ts')
  for (const bad of ['../x', 'src/../../x', '/etc/passwd', 'C:/Windows/win.ini', 'C:\\Windows', '\\\\server\\share', 'link/secret.txt',
    'link/new.txt', '.git/config', '.GIT/hooks/x', 'sub/.git/config', 'src/a.ts:stream', 'NUL', 'nul.txt', '.git./config', 'a\0b'])
    await assert.rejects(space.resolve(bad), /Use a path relative/, bad)
})

test('secret files are recognised', () => {
  for (const f of ['.env', 'a/.env.local', 'key.pem', '.ssh/config', 'ID_RSA', '.npmrc']) assert.ok(isSecret(f), f)
  for (const f of ['.env.example', 'src/env.ts', 'keyboard.ts']) assert.ok(!isSecret(f), f)
})

test('patterns cover files, folders and globs', () => {
  assert.ok(matches('src/a/b.ts', ['src']) && matches('src/a.ts', ['src/*.ts']) && matches('x', []))
  assert.ok(!matches('srcs/a.ts', ['src']) && !matches('test/a.ts', ['src/**']))
})

test('edits match one place and keep line endings', () => {
  assert.equal(replaceOnce('a\r\nb\r\nc\r\n', 'b\n', 'x\ny\n'), 'a\r\nx\r\ny\r\nc\r\n')
  assert.equal(replaceOnce('if (a) {\n    go()\n}\n', 'go()', 'stop()'), 'if (a) {\n    stop()\n}\n')
  assert.equal(replaceOnce('{\n    a()\n    b()\n}', 'a()\nb()', 'c()\n  d()'), '{\n    c()\n      d()\n}')
  assert.equal(replaceOnce('a\nb\n', '2: b', '2: c'), 'a\nc\n')
  assert.throws(() => replaceOnce('a\na\n', 'a', 'b'), /2 times \(lines 1, 2\)\. Give line/)
  // A line number picks the nearest of several places, also when the indentation differs.
  assert.equal(replaceOnce('x\n  a\ny\n  a\n', 'a', 'b', 4), 'x\n  a\ny\n  b\n')
  assert.equal(replaceOnce('x\n  run()\ny\n  run()\n', 'run()\n', 'go()\n', 2), 'x\n  go()\ny\n  run()\n')
  assert.throws(() => replaceOnce('a\nx\na\n', 'a', 'b', 2), /2 times/)
  assert.throws(() => replaceOnce('a', 'z', 'b'), /not found\. Read the file again/)
  // A near miss shows the lines it comes closest to, numbered, to copy from.
  const file = 'def a():\n    pass\n\ndef start(self):\n    # Disable button to prevent re-entry\n    for child in self.winfo_children():\n        child.configure(state="disabled")\n'
  assert.throws(
    () => replaceOnce(file, '    # Disable buttons\n    for child in self.children():\n        child.configure(state="disabled")', 'x'),
    /not found\. The closest text is at lines 5-7:\n5:     # Disable button to prevent re-entry\n6:     for child in self\.winfo_children\(\):\n7:         child\.configure\(state="disabled"\)\nCopy old_text exactly/,
  )
  assert.throws(() => replaceOnce('a', 'a', 'a'), /same/)
})

test('tool calls written as text are understood, ordinary JSON is not', () => {
  const names = ['read_file']
  const call = '{"name":"read_file","arguments":{"path":"a"}}'
  for (const text of [call, `Sure.\n\`\`\`json\n${call}\n\`\`\``, `<tool_call>\n${call}\n</tool_call>`, `[TOOL_CALLS][${call}]`,
    '{"name":"read_file","parameters":"{\\"path\\":\\"a\\"}"}', `{"function":${call}}`]) {
    const { calls } = callsFromText(text, names)
    assert.deepEqual([calls.length, calls[0]?.name, calls[0]?.args], [1, 'read_file', { path: 'a' }], text)
  }
  for (const text of ['{"name":"other","arguments":{}}', '{"a":1}', `${call} is an example.`, 'read_file'])
    assert.equal(callsFromText(text, names).calls.length, 0, text)
})

test('terminal control codes are removed', () => {
  assert.equal(clean('\x1b[31mred\x1b[0m \x1b]0;title\x07ok\x1b[2J\r\nx\b\x9b1m'), 'red ok\nx1m')
})

const noCommands = async () => ({ code: 0, output: '', timedOut: false })

test('tools answer mistakes instead of failing, and respect the allowed files', async () => {
  const dir = await folder({ 'src/a.ts': 'one\ntwo\n', 'b.bin': 'a\0b', 'c.ts': 'x' })
  const tools = new Toolbox(await Workspace.open(dir), noCommands, ['src'])
  assert.match((await tools.run('nope', {})).text, /There is no tool/)
  assert.match((await tools.run('read_file', {})).text, /needs "path"/)
  assert.match((await tools.run('read_file', { path: 'zzz' })).text, /does not exist/)
  assert.match((await tools.run('read_file', { path: 'src' })).text, /not a file/)
  assert.match((await tools.run('read_file', { path: 'b.bin' })).text, /not a text file/)
  assert.match((await tools.run('read_file', { file_path: 'src/a.ts', start_line: '2' })).text, /^2: two/)
  assert.match((await tools.run('write_file', { path: 'c.ts', content: 'y' })).text, /may only change: src/)
  assert.match((await tools.run('write_file', { path: 'src/.env', content: 'y' })).text, /can't be written/)
  assert.equal((await tools.run('edit_file', { path: 'src/a.ts', old_string: 'two', new_string: '2' })).changedFile, 'src/a.ts')
  assert.match((await tools.run('search', { pattern: 'ONE' })).text, /src\/a.ts:1: one/)
  assert.match((await tools.run('search', { pattern: 'one(' })).text, /No matches/)
})

test('a search that never ends is stopped', { timeout: 60_000 }, async () => {
  const dir = await folder({ 'a.txt': 'a'.repeat(60) + '!' })
  const tools = new Toolbox(await Workspace.open(dir), noCommands, [], 1_000)
  assert.match((await tools.run('search', { pattern: '^(a+)+$' })).text, /took too long/)
})

const model = { name: 'fake', digest: '', tools: true, thinking: false, context: 16384 }
const turn = (t: Partial<Turn>): Turn => ({
  content: '', thinking: '', calls: [], truncated: false, promptTokens: 0, outputTokens: 1, outputMs: 1, promptMs: 0, loadMs: 0, doneReason: 'stop', ...t,
})
const loop = (turns: (Partial<Turn> | Error)[], runTool = async (name: string) =>
  name === 'finish_task' ? { text: '', finish: { summary: 'ok', blocked: false } } : { text: 'result' }) => {
  const messages: WireMessage[] = [{ role: 'system', content: 's' }, { role: 'user', content: 'task' }]
  const steps = { used: 0, max: 10 }
  return runLoop({
    chat: async () => {
      const next = turns.shift() ?? {}
      if (next instanceof Error) throw next
      return turn(next)
    },
    runTool, model, options: { num_ctx: 16384 }, messages, steps,
  }).then((end) => ({ ...end, messages, steps }))
}
const read = { name: 'read_file', args: { path: 'a' } }
const finish = { name: 'finish_task', args: { summary: 'ok' } }

test('the loop ends when the model finishes, repeats itself, or goes silent', async () => {
  assert.equal((await loop([{ calls: [read] }, { calls: [finish] }])).reason, 'finished')
  const repeated = await loop([{ calls: [read] }, { calls: [read] }, { calls: [read] }])
  assert.deepEqual([repeated.reason, repeated.steps.used], ['repeating', 3])
  assert.equal((await loop([])).reason, 'repeating')
  assert.equal((await loop([{ content: 'Done.' }, { content: 'Done.' }])).reason, 'answered')
  assert.equal((await loop(Array.from({ length: 20 }, (_, i) => ({ calls: [{ name: 'read_file', args: { path: `${i}` } }] })))).reason, 'steps')
})

test('a tool call Ollama can\'t read goes back to the model, a few times', async () => {
  const bad = new ModelError('tool \'[TOOL_CALLS]search\' not found', 'Let me look. ')
  const json = new ModelError('invalid character \'o\' looking for beginning of object key string', '')
  const ok = await loop([bad, json, { calls: [read] }, bad, { calls: [finish] }])
  assert.equal(ok.reason, 'finished')
  const notes = ok.messages.filter((m) => m.role === 'user' && m.content.startsWith('Your last tool call could not be read'))
  assert.equal(notes.length, 3)
  assert.match(notes[0].content, /exact names: .*read_file/)
  assert.ok(ok.messages.some((m) => m.role === 'assistant' && m.content === 'Let me look. '))

  const stuck = await loop([bad, bad, json, { calls: [finish] }])
  assert.deepEqual([stuck.reason, stuck.steps.used], ['repeating', 3])
  assert.match(stuck.summary, /couldn't read/)
  // Other errors are not the model's.
  await assert.rejects(loop([new ModelError('model requires more system memory', '')]), /memory/)
})

test('every tool call gets a result, also after finish_task', async () => {
  const { messages } = await loop([{ calls: [finish, read] }])
  assert.equal(messages.filter((m) => m.role === 'tool').length, 2)
})

test('the same test may run again after a change', async () => {
  const run = { name: 'run_command', args: { command: 'npm test' } }
  const edit = (n: number) => ({ name: 'edit_file', args: { n } })
  const { reason } = await loop(
    [run, edit(1), run, edit(2), run, edit(3), run, finish].map((c) => ({ calls: [c] })),
    async (name) => name === 'finish_task' ? { text: '', finish: { summary: '', blocked: false } } : { text: '', ...(name === 'edit_file' && { changedFile: 'a' }) } as never,
  )
  assert.equal(reason, 'finished')
})

test('making room keeps the task and the latest steps', () => {
  const messages: WireMessage[] = [{ role: 'system', content: 's' }, { role: 'user', content: 'the task' }]
  for (let i = 0; i < 20; i++)
    messages.push({ role: 'assistant', content: 'x'.repeat(300), tool_calls: [{ function: { name: 'read_file', arguments: {} } }] },
      { role: 'tool', tool_name: 'read_file', content: `${i} ` + 'y'.repeat(3000) })
  assert.equal(makeRoom(messages, 1e6), false)
  assert.ok(makeRoom(messages, 10_000, ['a.ts']))
  assert.ok(JSON.stringify(messages).length < 11_000)
  assert.match(messages[1].content, /^the task\n\n\[Earlier steps were removed.*a\.ts/)
  assert.match(messages.at(-1)!.content, /^19 y/)
  assert.equal(messages[2].role, 'assistant')
})

test('a snapshot copies only allowed files, and hands back only allowed changes', async () => {
  const project = await folder({
    '.gitignore': 'ignored.txt\n!.env\n', '.gitattributes': '* text=auto\n*.txt filter=evil\n', 'ignored.txt': 'x', '.env': 'KEY=1',
    'node_modules/m/i.js': 'x', 'src/a.txt': 'one\r\ntwo\r\n', 'src/b.txt': 'b\n', 'docs/č š.md': 'd\n', 'deploy.key': 'k',
  })
  const dir = await folder()
  const snapshot = new Snapshot(dir)
  const { files, leftOut } = await snapshot.create(project)
  assert.deepEqual(files.map((f) => f.path).sort(), ['.gitattributes', '.gitignore', 'docs/č š.md', 'src/a.txt', 'src/b.txt'])
  assert.deepEqual(leftOut.map((f) => f.path).sort(), ['.env', 'deploy.key'])
  await assert.rejects(fs.access(path.join(project, '.git')))

  const work = (name: string) => path.join(snapshot.work, name)
  assert.equal(await fs.readFile(work('src/a.txt'), 'utf8'), 'one\r\ntwo\r\n')
  await fs.writeFile(work('src/a.txt'), 'one\r\n2\r\n')
  await fs.writeFile(work('src/new.txt'), 'new\n')
  await fs.rm(work('src/b.txt'))
  await fs.writeFile(work('docs/č š.md'), 'changed\n')
  await fs.writeFile(work('src/.env'), 'x')
  await fs.mkdir(work('src/.git/hooks'), { recursive: true })
  await fs.writeFile(work('src/.git/config'), '[core]\n\tfsmonitor = calc.exe\n')
  const { changes, discarded } = await snapshot.collect(['src'])
  assert.deepEqual(changes.map((c) => `${c.kind} ${c.path}`).sort(), ['added src/new.txt', 'changed src/a.txt', 'deleted src/b.txt'])
  assert.deepEqual(discarded.map((d) => d.path).sort(), ['docs/č š.md', 'src/.env'])
  assert.equal(await fs.readFile(work('docs/č š.md'), 'utf8'), 'd\n')
  await assert.rejects(fs.access(work('src/.git')))
  await assert.rejects(fs.access(work('src/.env')))

  await fs.writeFile(path.join(dir, 'changes.patch'), await snapshot.patch())
  await fs.writeFile(path.join(project, 'src/b.txt'), 'edited meanwhile\n')
  await assert.rejects(snapshot.apply(project))
  assert.equal(await fs.readFile(path.join(project, 'src/a.txt'), 'utf8'), 'one\r\ntwo\r\n', 'a refused patch changes nothing')
  await fs.writeFile(path.join(project, 'src/b.txt'), 'b\n')
  await snapshot.apply(project)
  assert.equal(await fs.readFile(path.join(project, 'src/a.txt'), 'utf8'), 'one\r\n2\r\n')
  assert.equal(await fs.readFile(path.join(project, 'src/new.txt'), 'utf8'), 'new\n')
  await assert.rejects(fs.access(path.join(project, 'src/b.txt')))
})

test('very broad folders are refused', async () => {
  for (const dir of [path.parse(process.cwd()).root, path.dirname(process.env.USERPROFILE ?? process.env.HOME!)])
    await assert.rejects(new Snapshot(await folder()).preview(dir), /too broad/)
})
