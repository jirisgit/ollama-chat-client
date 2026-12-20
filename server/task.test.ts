import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

// Set before config.ts is loaded, so tests never write to the real data folder.
const root = await fs.mkdtemp(path.join(tmpdir(), 'agent-task-'))
process.env.AGENT_DATA_DIR = path.join(root, 'data')
const { Ollama } = await import('./ollama.ts')
const { applyTask, runTask, taskDir } = await import('./task.ts')

/** Each entry is the message of one answer. */
let script: object[] = []
let requests: { messages: { role: string; content: string }[]; options: object }[] = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: JSON.parse(body).model === 'chatty' ? ['completion'] : ['completion', 'tools'], model_info: { 'x.context_length': 8192 } }))
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake', digest: 'abc' }] }))
    requests.push(JSON.parse(body))
    const message = script.shift()
    if (!message) return req.socket.destroy()
    // Split in the middle of a line, as the network does.
    const text = `${JSON.stringify({ message, done: false })}\n${JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop', eval_count: 5 })}\n`
    res.write(text.slice(0, 20))
    setTimeout(() => res.end(text.slice(20)), 5)
  })
})
before(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)))
after(async () => {
  server.close()
  await fs.rm(root, { recursive: true, force: true })
})

const call = (name: string, args: object) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] })
const edit = (from: string, to: string) => call('edit_file', { path: 'a.txt', old_text: from, new_text: to })
const finish = call('finish_task', { summary: 'did it' })

/** The "check" passes when a.txt says good. It also leaves a file behind, as real checks do. */
async function run(answers: object[], extra: object = {}) {
  const folder = await fs.mkdtemp(path.join(root, 'project-'))
  await fs.writeFile(path.join(folder, 'a.txt'), 'bad\n')
  await fs.writeFile(path.join(folder, 'b.txt'), 'b\n')
  script = answers
  requests = []
  const log: string[] = []
  const result = await runTask(
    { folder, task: 'make it good', model: 'fake', check: 'check', ...extra },
    new Ollama(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), {}, undefined,
    async (_id, work) => ({
      seal: async () => void log.push('seal'),
      remove: async () => void log.push('remove'),
      exec: async (command) => {
        log.push(command)
        if (command === 'sneaky') await fs.writeFile(path.join(work, 'b.txt'), 'changed by a command\n')
        if (command !== 'check') return { code: 0, output: '', timedOut: false }
        await fs.writeFile(path.join(work, 'report.txt'), 'x')
        const good = (await fs.readFile(path.join(work, 'a.txt'), 'utf8')).startsWith('good')
        return { code: good ? 0 : 1, output: good ? '' : 'a.txt is not good', timedOut: false }
      },
    }),
  )
  return { result, folder, log, text: () => fs.readFile(path.join(folder, 'a.txt'), 'utf8') }
}

test('a passing task leaves the project alone until it is applied', async () => {
  const { result, log, text, folder } = await run([edit('bad', 'good'), finish])
  assert.deepEqual([result.status, result.check?.passedBefore, result.changes], ['passed', false, [{ kind: 'changed', path: 'a.txt' }]])
  assert.deepEqual(log, ['seal', 'check', 'check', 'remove'])
  assert.equal(await text(), 'bad\n')
  assert.deepEqual((await fs.readdir(folder)).sort(), ['a.txt', 'b.txt'])
  const inputs = JSON.parse(await fs.readFile(path.join(taskDir(result.id), 'inputs.json'), 'utf8'))
  assert.deepEqual([inputs.files.length, inputs.model.digest, inputs.messages.length, inputs.options.seed], [2, 'abc', 2, 42])
  assert.deepEqual(requests[0].options, inputs.options)
  await assert.rejects(fs.access(path.join(taskDir(result.id), 'work')))
  await applyTask(result.id)
  assert.equal(await text(), 'good\n')
  await assert.rejects(applyTask(result.id), /already applied/)
})

test('a failing check goes back to the model, whatever the model claims', async () => {
  const { result } = await run([finish, edit('bad', 'good'), finish])
  assert.equal(result.status, 'passed')
  assert.match(requests[1].messages.at(-1)!.content, /fails with exit code 1:\na\.txt is not good/)
})

test('a task that never passes fails and can\'t be applied', async () => {
  const { result, log, text } = await run([finish, finish, finish, finish])
  assert.deepEqual([result.status, result.reason, result.steps], ['failed', 'The check fails with exit code 1', 3])
  assert.equal(log.at(-1), 'remove')
  await assert.rejects(applyTask(result.id), /failed, so its changes are not applied/)
  assert.equal(await text(), 'bad\n')
})

test('changes made by commands outside the allowed files are thrown away', async () => {
  const { result } = await run([call('run_command', { command: 'sneaky' }), edit('bad', 'good'), finish], { allow: ['a.txt'] })
  assert.equal(result.status, 'passed')
  assert.deepEqual(result.changes.map((c) => c.path), ['a.txt'])
  assert.deepEqual(result.discarded, [{ path: 'b.txt', reason: 'outside the files this task may change' }])
})

test('blocked, unverified and broken runs are reported as such', async () => {
  assert.match((await run([call('finish_task', { summary: 'no', blocked: true })])).result.reason!, /can't be done/)
  assert.equal((await run([edit('bad', 'worse'), finish], { check: undefined })).result.status, 'unverified')
  const lost = await run([])
  assert.match(lost.result.reason!, /Can't reach Ollama/)
  assert.equal(lost.result.broken, true)
  assert.equal(lost.log.at(-1), 'remove')
  await assert.rejects(run([], { model: 'chatty' }), /can't use tools/)
})
