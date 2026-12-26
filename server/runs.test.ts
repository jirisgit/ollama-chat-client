import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { TaskInput } from '../shared/task-types.ts'

// Set before config.ts is loaded, so tests never touch real data.
const root = await fs.mkdtemp(path.join(tmpdir(), 'agent-runs-'))
process.env.AGENT_DATA_DIR = path.join(root, 'data')
process.env.APP_ENV_FILE = path.join(root, '.env')
const { handleApi } = await import('./http.ts')
const { startTask, stopTask, taskDetails, taskInput, listTasks } = await import('./runs.ts')

/** Answers of the model. `undefined` means it never answers. */
let script: (object | undefined)[] = []
const ollama = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: JSON.parse(body).model === 'chatty' ? ['completion'] : ['completion', 'tools'], model_info: { 'x.context_length': 8192 } }))
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake', digest: 'abc' }] }))
    const message = script.shift()
    res.write(`${JSON.stringify({ message: message ?? { content: 'Let me ' }, done: false })}\n`)
    if (message) res.end(`${JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop', eval_count: 5 })}\n`)
  })
})
const app = http.createServer((req, res) => void (handleApi(req, res) || res.end('page')))
const port = (s: http.Server) => (s.address() as AddressInfo).port
before(async () => {
  for (const s of [ollama, app]) await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  process.env.OLLAMA_URL = `http://127.0.0.1:${port(ollama)}`
})
after(async () => {
  for (const s of [ollama, app]) {
    s.closeAllConnections()
    s.close()
  }
  await fs.rm(root, { recursive: true, force: true })
})

/** Every answer has some of these. */
type Answer = { error: string; steps: object[]; folder: string; files: number; image: string; suggested: object; leftOut: { path: string }[]; folders: { path: string }[] }

async function api(route: string, body?: object, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port(app)}/agent/${route}`, {
    method: body ? 'POST' : 'GET', headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body),
  })
  return { status: res.status, data: (await res.json()) as Answer }
}

const call = (name: string, args: object) => ({ role: 'assistant', content: 'I will.', tool_calls: [{ function: { name, arguments: args } }] })
const good = [call('edit_file', { path: 'a b.txt', old_text: 'bad', new_text: 'good' }), call('finish_task', { summary: 'did it', test_command: 'true' })]

async function project() {
  const folder = await fs.mkdtemp(path.join(root, 'project-'))
  await fs.writeFile(path.join(folder, 'a b.txt'), 'bad\n')
  await fs.writeFile(path.join(folder, '.env'), 'PASSWORD=1\n')
  return { folder, text: () => fs.readFile(path.join(folder, 'a b.txt'), 'utf8') }
}
const start = (input: TaskInput) => startTask(input, async () => {}, async () => ({
  seal: async () => {}, remove: async () => {}, exec: async () => ({ code: 0, output: '', timedOut: false }),
}))
async function finished(id: string) {
  for (let i = 0; i < 200; i++) {
    const details = await taskDetails(id)
    if (details.summary.state !== 'running') return details
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('The task did not end')
}

test('a task can be followed, applied, undone and removed', async () => {
  const { folder, text } = await project()
  script = [...good]
  const id = await start({ folder, task: 'make it good', model: 'fake', allow: ['a b.txt'] })
  const { summary, steps, result, patch } = await finished(id)
  assert.equal(summary.state, 'unverified')
  assert.deepEqual(summary.input.allow, ['a b.txt'])
  assert.match(patch!, /-bad\n\+good/)
  assert.deepEqual(result!.changes, [{ kind: 'changed', path: 'a b.txt' }])
  assert.deepEqual(steps.filter((s) => s.kind !== 'stage').map((s) => s.kind), ['text', 'call', 'result', 'text', 'call', 'result', 'call', 'result'])
  // This program runs the model's test, and shows it as a step of its own.
  assert.deepEqual(steps.at(-2), { ...steps.at(-2), kind: 'call', name: 'own_test', args: { command: 'true' } })
  assert.deepEqual((await api(`task?id=${id}&after=${steps.length - 1}`)).data.steps, steps.slice(-1))

  assert.equal(await text(), 'bad\n')
  assert.equal((await api('apply', { id })).status, 200)
  assert.equal(await text(), 'good\n')
  assert.ok((await listTasks())[0].applied)
  assert.equal((await api('undo', { id })).status, 200)
  assert.equal(await text(), 'bad\n')
  assert.equal((await listTasks())[0].applied, undefined)

  await fs.writeFile(path.join(folder, 'a b.txt'), 'mine\n')
  const refused = await api('apply', { id })
  assert.deepEqual([refused.status, await text()], [400, 'mine\n'])
  assert.match(refused.data.error, /Nothing was written/)

  assert.equal((await api('remove', { id })).status, 200)
  assert.equal((await api(`task?id=${id}`)).status, 400)
  assert.equal(await text(), 'mine\n')
})

test('a new project starts in a new, empty folder', async () => {
  const parent = await fs.mkdtemp(path.join(root, 'parent-'))
  const made = await api('folder', { parent, name: ' my app ' })
  assert.equal(made.status, 200)
  const folder = (made.data as unknown as { path: string }).path
  assert.equal(folder, path.join(parent, 'my app'))
  assert.deepEqual(await fs.readdir(folder), [])
  assert.match((await api('folder', { parent, name: 'my app' })).data.error, /already exists/)
  for (const name of ['', '..', 'a/b', 'a\\b', 'x:', 'CON', 'nul.txt', 'end.', 'a?'])
    assert.equal((await api('folder', { parent, name })).status, 400, name)
  assert.equal((await api('folder', { parent: path.join(parent, 'missing'), name: 'x' })).status, 400)
  assert.deepEqual(await fs.readdir(parent), ['my app'])

  assert.equal((await api(`preview?folder=${encodeURIComponent(folder)}`)).data.files, 0)
  script = [call('write_file', { path: 'main.py', content: 'print("hi")\n' }), call('finish_task', { summary: 'made it', test_command: 'true' })]
  const { summary, result, steps } = await finished(await start({ folder, task: 'make an app', model: 'fake' }))
  assert.equal(summary.state, 'unverified')
  assert.deepEqual(result!.changes, [{ kind: 'added', path: 'main.py' }])
  assert.ok(steps.some((s) => s.kind === 'stage' && s.text === 'The folder is empty, so this starts a new project'))
  const id = summary.id
  assert.equal((await api('apply', { id })).status, 200)
  assert.equal(await fs.readFile(path.join(folder, 'main.py'), 'utf8'), 'print("hi")\n')
  assert.equal((await api('undo', { id })).status, 200)
  assert.deepEqual(await fs.readdir(folder), [])

  // A filter that matches nothing is still a mistake.
  const filtered = await finished(await start({ folder, task: 'make an app', model: 'fake', include: ['src'] }))
  assert.match(filtered.result!.summary || JSON.stringify(filtered), /match src/)
})

test('only one task runs at a time, and it can be stopped', async () => {
  const { folder } = await project()
  script = [undefined]
  const input = { folder, task: 'wait', model: 'fake' }
  const id = await start(input)
  await assert.rejects(start(input), /already running/)
  for (let i = 0; i < 100 && !(await taskDetails(id)).steps.some((s) => s.kind === 'text'); i++) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal((await api('remove', { id })).status, 400)
  stopTask(id)
  const { summary, result, steps } = await finished(id)
  assert.deepEqual([summary.state, result!.reason], ['failed', 'Stopped by you'])
  assert.ok(steps.some((s) => s.kind === 'text' && s.text === 'Let me '))
  // Problems before the start are reported at once, leave no record and don't block the next task.
  await assert.rejects(start({ ...input, model: 'chatty' }), /can't use tools/)
  await assert.rejects(startTask(input, async () => Promise.reject(new Error('Docker is not running'))), /Docker/)
  script = [...good]
  await finished(await start(input))
})

test('without Docker, a task runs on this computer, on a copy and with a warning to the model', async () => {
  const { folder, text } = await project()
  script = [
    call('run_command', { command: 'cat "a b.txt"; ls -a' }), good[0],
    call('finish_task', { summary: 'did it', test_command: 'grep good "a b.txt"' }),
  ]
  const id = await startTask(taskInput({ folder, task: 'make it good', model: 'fake', local: true }))
  const { summary, steps, result } = await finished(id)
  assert.deepEqual([summary.state, summary.input.local, result!.selfCheck?.code], ['unverified', true, 0])
  const listed = steps.find((s) => s.kind === 'result')
  assert.ok(listed?.kind === 'result' && listed.text.startsWith('bad\n') && !listed.text.includes('.env'))
  assert.ok(steps.some((s) => s.kind === 'stage' && s.text.startsWith('Commands are not isolated')))
  assert.ok(steps.some((s) => s.kind === 'stage' && /^On this computer: .*node/.test(s.text)))
  const { messages } = JSON.parse(await fs.readFile(path.join(root, 'data', 'tasks', id, 'inputs.json'), 'utf8'))
  assert.match(messages[0].content, /directly on the user's own computer[\s\S]*Stay in the current folder/)
  assert.doesNotMatch(JSON.stringify(messages), /container/)
  assert.equal(await text(), 'bad\n')
  assert.equal((await api('apply', { id })).status, 200)
  assert.equal(await text(), 'good\n')

  // Only on purpose, and not together with what only a container has.
  assert.equal(taskInput({ folder, task: 't', model: 'fake', local: 'yes' }).local, undefined)
  await assert.rejects(startTask({ folder, task: 't', model: 'fake', local: true, packages: ['ffmpeg'] }), /need Docker/)
})

test('a task whose program ended is shown as interrupted', async () => {
  const dir = path.join(root, 'data', 'tasks', '202001010000-abcdef')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'running.json'), JSON.stringify({ pid: 2 ** 30, input: { folder: '/x', task: 't', model: 'm' } }))
  assert.equal((await taskDetails('202001010000-abcdef')).summary.state, 'interrupted')
})

test('a folder is previewed without secrets and without being changed', async () => {
  const { folder } = await project()
  await fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' }, dependencies: { x: '1' } }))
  const { data } = await api(`preview?folder=${encodeURIComponent(`"${folder}"`)}`)
  assert.deepEqual([data.folder, data.files, data.suggested], [folder, 2, { check: 'npm test', setup: 'npm install' }])
  assert.deepEqual(data.leftOut.map((f) => f.path), ['.env'])
  assert.equal(data.image, 'node:24-slim')
  assert.deepEqual((await fs.readdir(folder)).sort(), ['.env', 'a b.txt', 'package.json'])
  assert.equal((await api('preview?folder=relative')).status, 400)
  const { data: list } = await api(`folders?path=${encodeURIComponent(path.join(root))}`)
  assert.ok(list.folders.some((f) => f.path === folder))
})

test('other web sites and bad input are refused', async () => {
  const { folder } = await project()
  const body = { folder, task: 't', model: 'fake' }
  assert.equal((await api('run', body, { Origin: 'http://evil.example' })).status, 403)
  assert.equal((await api('tasks', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  const named = await new Promise<number>((resolve) => http.get({ port: port(app), host: '127.0.0.1', path: '/agent/tasks', headers: { Host: 'evil.example' } }, (res) => resolve(res.resume().statusCode!)))
  assert.equal(named, 403)
  assert.equal((await fetch(`http://127.0.0.1:${port(app)}/agent/run`, { method: 'POST', body: JSON.stringify(body) })).status, 400)
  for (const id of ['../../x', '..', '', 'a/b']) assert.equal((await api('remove', { id })).status, 400)
  assert.throws(() => taskInput({ ...body, allow: 'src' }), /list of paths/)
  assert.throws(() => taskInput({ ...body, maxMinutes: -1 }), /maxMinutes/)
  assert.throws(() => taskInput({ ...body, folder: 'x' }), /full path/)
  assert.deepEqual(Object.keys(taskInput({ ...body, evil: 1 })).includes('evil'), false)
})
