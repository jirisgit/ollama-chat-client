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
const { guessImage } = await import('../shared/images.ts')
const { applyTask, runTask, taskDir, undoTask } = await import('./task.ts')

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
    // A model that takes too long.
    if ('hang' in message) return
    // Ollama reports a tool call it can't read in the middle of an answer.
    if ('error' in message) return res.end(`${JSON.stringify({ message: { content: 'Let me ' }, done: false })}\n${JSON.stringify(message)}\n`)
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
/** For tasks without a check: the model names a test, which this program runs. "true" always passes. */
const tested = call('finish_task', { summary: 'did it', test_command: 'true' })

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
        // The look for common programs at the start.
        if (command.startsWith('for p in')) return { code: 0, output: 'python3\ngit\n', timedOut: false }
        log.push(command)
        if (command === 'sneaky') await fs.writeFile(path.join(work, 'b.txt'), 'changed by a command\n')
        if (command !== 'check' && command !== 'selftest') return { code: 0, output: '', timedOut: false }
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
  assert.match(inputs.messages[1].content, /Of the common programs, it has python3, git\. It doesn't have pip, node, npm, go, cargo, gcc, make, ffmpeg\./)
  await assert.rejects(fs.access(path.join(taskDir(result.id), 'work')))
  await applyTask(result.id)
  assert.equal(await text(), 'good\n')
  await assert.rejects(applyTask(result.id), /already applied/)
})

test('a tool call Ollama can\'t read is sent again, and shows in the steps', async () => {
  const { result } = await run([{ error: 'invalid character \'o\' looking for beginning of object key string' }, edit('bad', 'good'), finish])
  assert.equal(result.status, 'passed')
  assert.match(requests[1].messages.at(-1)!.content, /could not be read: invalid character/)
  const steps = JSON.parse(await fs.readFile(path.join(taskDir(result.id), 'steps.json'), 'utf8'))
  assert.ok(steps.some((s: { text?: string }) => s.text?.startsWith('Ollama couldn\'t read the tool call')))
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
  await assert.rejects(applyTask(result.id), /failed \(The check fails with exit code 1\), so nothing confirms its changes/)
  assert.equal(await text(), 'bad\n')
})

test('changes made by commands outside the allowed files are thrown away', async () => {
  const { result } = await run([call('run_command', { command: 'sneaky' }), edit('bad', 'good'), finish], { allow: ['a.txt'] })
  assert.equal(result.status, 'passed')
  assert.deepEqual(result.changes.map((c) => c.path), ['a.txt'])
  assert.deepEqual(result.discarded, [{ path: 'b.txt', reason: 'outside the files this task may change' }])
})

test('a follow-up starts from the earlier result, and its result contains both', async () => {
  const first = await run([edit('bad', 'nearly'), tested], { check: undefined })
  assert.equal(first.result.status, 'unverified')
  const next = await run([edit('nearly', 'good'), finish], { folder: first.folder, follows: first.result.id, task: 'It is not good yet.' })
  assert.deepEqual([next.result.status, next.result.includes, next.result.changes], ['passed', first.result.id, [{ kind: 'changed', path: 'a.txt' }]])
  const prompt = requests[0].messages[1].content
  assert.match(prompt, /^This continues earlier work[\s\S]*1\. Task: make it good\nOutcome: done, and its own test \(true\) passes\.\nThe model said: did it\nChanged: a\.txt/)
  assert.match(prompt, /What to do now:\n\nIt is not good yet\./)
  assert.match(await fs.readFile(path.join(taskDir(next.result.id), 'changes.patch'), 'utf8'), /-bad\n\+good/)
  assert.equal(await first.text(), 'bad\n')

  // Only one of the two can be in the folder.
  await applyTask(first.result.id)
  await assert.rejects(applyTask(next.result.id), /Take that one out first/)
  await undoTask(first.result.id)
  await applyTask(next.result.id)
  assert.equal(await first.text(), 'good\n')
  await assert.rejects(applyTask(first.result.id), /already in your folder, as part of a follow-up/)
  assert.equal(await first.text(), 'good\n')
})

test('a follow-up of an applied task starts from the folder as it is', async () => {
  const first = await run([edit('bad', 'nearly'), tested], { check: undefined })
  await applyTask(first.result.id)
  const next = await run([edit('nearly', 'good'), finish], { folder: first.folder, follows: first.result.id })
  assert.deepEqual([next.result.status, next.result.includes], ['passed', undefined])
  assert.match(await fs.readFile(path.join(taskDir(next.result.id), 'changes.patch'), 'utf8'), /-nearly\n\+good/)
  await applyTask(next.result.id)
  assert.equal(await first.text(), 'good\n')
  await assert.rejects(run([], { follows: '20990101000000-gone00' }), /no result of the earlier task/)
})

test('work done before the time limit is kept, and can be continued', async () => {
  const slow = await run([edit('bad', 'nearly'), { hang: true }], { check: undefined, maxMinutes: 0.03 })
  assert.deepEqual([slow.result.status, slow.result.reason, slow.result.changes.map((c) => c.path)], ['failed', 'Stopped after 0.03 minutes', ['a.txt']])
  const next = await run([edit('nearly', 'good'), finish], { folder: slow.folder, follows: slow.result.id })
  assert.deepEqual([next.result.status, next.result.includes], ['passed', slow.result.id])
  assert.match(requests[0].messages[1].content, /Outcome: failed \(Stopped after 0\.03 minutes\)\./)

  // Its work can also be taken over as it is, but only on purpose.
  const other = await run([edit('bad', 'nearly'), { hang: true }], { check: undefined, maxMinutes: 0.03 })
  await assert.rejects(applyTask(other.result.id), /Apply them anyway/)
  await applyTask(other.result.id, true)
  assert.equal(await other.text(), 'nearly\n')
  await undoTask(other.result.id)
  assert.equal(await other.text(), 'bad\n')
})

test('without a check, the model\'s own test is run, and its failure goes back to the model', async () => {
  const selftest = call('finish_task', { summary: 'did it', test_command: 'selftest' })
  const { result, log } = await run([edit('bad', 'nearly'), selftest, edit('nearly', 'good'), finish], { check: undefined })
  assert.deepEqual([result.status, result.selfCheck?.command, result.selfCheck?.code], ['unverified', 'selftest', 0])
  assert.deepEqual(log, ['seal', 'selftest', 'selftest', 'remove'])
  assert.match(requests[0].messages[1].content, /There is no check for this task, so test your work yourself/)
  assert.match(requests[2].messages.at(-1)!.content, /Your test "selftest" fails with exit code 1:\na\.txt is not good[\s\S]*with test_command\.$/)

  // It is asked once for a test. Without one, the result is not checked.
  const untested = await run([edit('bad', 'good'), finish, finish], { check: undefined })
  assert.deepEqual([untested.result.status, untested.result.selfCheck, requests.length], ['unverified', undefined, 3])
  assert.match(requests[2].messages.at(-1)!.content, /You did not give test_command/)

  // A new test is not flagged as a changed test. Changing an existing one is.
  const added = await run([call('write_file', { path: 'test_a.py', content: 'x' }), edit('bad', 'good'), tested], { check: undefined })
  assert.deepEqual([added.result.changes.length, added.result.changedTests], [2, []])
  await applyTask(added.result.id)
  const weakened = await run([call('write_file', { path: 'test_a.py', content: 'y' }), tested], { check: undefined, folder: added.folder, follows: added.result.id })
  assert.deepEqual(weakened.result.changedTests, ['test_a.py'])

  const failing = await run([edit('bad', 'nearly'), selftest, selftest, selftest], { check: undefined })
  assert.deepEqual([failing.result.status, failing.result.reason], ['failed', 'Its own test fails with exit code 1'])
  assert.match((await run([], { check: undefined, packages: ['ffmpeg; rm -rf /'] })).result.reason!, /is not a package name/)
})

test('blocked, unverified and broken runs are reported as such', async () => {
  assert.match((await run([call('finish_task', { summary: 'no', blocked: true })])).result.reason!, /can't be done/)
  assert.equal((await run([edit('bad', 'worse'), tested], { check: undefined })).result.status, 'unverified')
  const lost = await run([])
  assert.match(lost.result.reason!, /Can't reach Ollama/)
  assert.equal(lost.result.broken, true)
  await assert.rejects(applyTask(lost.result.id, true), /ended with an error/)
  assert.equal(lost.log.at(-1), 'remove')
  await assert.rejects(run([], { model: 'chatty' }), /can't use tools/)
})

test('the image is guessed from the project files, also without a file that names the language', () => {
  assert.equal(guessImage(['package.json', 'tools/x.py']), 'node:24-slim')
  assert.equal(guessImage(['src/main.py', 'src/run.bat']), 'python:3.13-slim')
  assert.equal(guessImage(['web/app.js', 'a.py', 'b.py']), 'python:3.13-slim')
  assert.equal(guessImage(['src/index.tsx', 'README.md']), 'node:24-slim')
  assert.equal(guessImage(['notes.txt']), 'debian:stable-slim')
  assert.equal(guessImage([]), 'debian:stable-slim')
})
