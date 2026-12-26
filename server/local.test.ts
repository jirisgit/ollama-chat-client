import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { LocalBox } from './local.ts'

let dir = ''
let box: LocalBox
before(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'agent-local-'))
  box = await LocalBox.start('test', dir)
})
after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10 }))

const ticks = () => fs.readFile(path.join(dir, 'tick.txt'), 'utf8').catch(() => '')
/** Writes to a file for as long as it runs. */
const TICK = `node -e "setInterval(() => require('fs').appendFileSync('tick.txt', 'x'), 50)"`
async function assertStopped() {
  // Ending a process takes a moment.
  await new Promise((r) => setTimeout(r, 1_000))
  const first = await ticks()
  assert.notEqual(first, '')
  await new Promise((r) => setTimeout(r, 500))
  assert.equal(await ticks(), first)
}

test('commands run in the working copy, and exit codes, output and quotes come back unchanged', async () => {
  const { code, output } = await box.exec('echo "a  \'b\' $((1+1))"; echo err >&2; echo made > out.txt; exit 3', 20_000)
  assert.deepEqual([code, output], [3, "a  'b' 2\nerr\n"])
  assert.equal(await fs.readFile(path.join(dir, 'out.txt'), 'utf8'), 'made\n')
  assert.equal((await box.exec('no-such-program', 20_000)).code, 127)
})

test('values that look like passwords, and npm\'s own settings, are not passed on', async () => {
  Object.assign(process.env, { TEST_API_KEY: 'x', MY_TOKEN: 'x', npm_config_test: 'x', TEST_HARMLESS: 'x' })
  const { output } = await box.exec('env', 20_000)
  assert.match(output, /^TEST_HARMLESS=x$/m)
  assert.match(output, /^CI=1$/m)
  assert.doesNotMatch(output, /TEST_API_KEY|MY_TOKEN|npm_config_test/i)
})

test('a slow command is ended together with the programs it started', async () => {
  await fs.rm(path.join(dir, 'tick.txt'), { force: true })
  const { code, timedOut } = await box.exec(`${TICK}; echo never`, 2_000)
  assert.deepEqual([code, timedOut], [124, true])
  await assertStopped()
})

test('stopping the task ends the command', async () => {
  await fs.rm(path.join(dir, 'tick.txt'), { force: true })
  const stop = new AbortController()
  setTimeout(() => stop.abort(new Error('Stopped')), 2_000)
  await assert.rejects(box.exec(`${TICK}; echo never`, 60_000, { signal: stop.signal }), /Stopped/)
  await assertStopped()
})

test('a program left in the background does not hold up the command', async () => {
  const started = performance.now()
  const { code, output } = await box.exec('sleep 8 & echo done', 60_000)
  assert.deepEqual([code, output], [0, 'done\n'])
  assert.ok(performance.now() - started < 6_000)
})
