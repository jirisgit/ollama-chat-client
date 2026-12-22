import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { checkDocker, Container } from './container.ts'
import { prepareImage } from './environment.ts'

// Asks a real container what it can reach. Skipped without Docker, which the output says.
const skip = await checkDocker().then(() => false as const, (e: Error) => e.message)
const IMAGE = 'node:24-slim'
let dir = ''
let box: Container
const sh = (command: string, ms = 20_000) => box.exec(command, ms)

before(async () => {
  if (skip) return
  dir = await fs.mkdtemp(path.join(tmpdir(), 'agent-box-'))
  await fs.mkdir(path.join(dir, 'work'))
  await fs.writeFile(path.join(dir, 'outside.txt'), 'private')
  await fs.writeFile(path.join(dir, 'work', 'in.txt'), 'hello')
  box = await Container.start(`test-${Date.now().toString(36)}`, path.join(dir, 'work'), IMAGE, true)
}, { timeout: 300_000 })
after(async () => {
  if (skip) return
  await box?.remove()
  await fs.rm(dir, { recursive: true, force: true })
})

test('setup has a network, and loses it when the container is sealed', { skip }, async () => {
  const reach = 'node -e "fetch(\'https://registry.npmjs.org/\').then(()=>console.log(\'online\'),()=>console.log(\'offline\'))"'
  assert.match((await box.exec(reach, 30_000, { setup: true })).output, /online/)
  await box.seal()
  assert.match((await sh(reach)).output, /offline/)
  assert.equal((await sh('ls /sys/class/net')).output.trim(), 'lo')
  for (const host of ['host.docker.internal', 'gateway.docker.internal'])
    assert.notEqual((await sh(`node -e "require('net').connect(445,'${host}').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"`)).code, 0, host)
})

test('it sees the working copy and no other files of this computer', { skip }, async () => {
  assert.equal((await sh('cat in.txt')).output, 'hello')
  assert.notEqual((await sh('cat ../outside.txt')).code, 0)
  assert.notEqual((await sh('ls /mnt/c /host_mnt /run/desktop/mnt /var/run/docker.sock')).code, 0)
  assert.equal((await sh('ls /mnt /host_mnt /run/desktop 2>/dev/null | grep -vc "^$\\|:$"')).output.trim(), '0')
  assert.equal((await sh('echo made > out.txt')).code, 0)
  const file = path.join(dir, 'work', 'out.txt')
  assert.equal((await fs.readFile(file, 'utf8')).trim(), 'made')
  if (process.getuid) assert.equal((await fs.stat(file)).uid, process.getuid())
})

test('it has no special rights', { skip }, async () => {
  assert.match((await sh('grep NoNewPrivs /proc/self/status')).output, /1/)
  assert.notEqual((await sh('mount -t tmpfs none /tmp')).code, 0)
})

test('exit codes, output and quotes come back unchanged', { skip }, async () => {
  const { code, output } = await sh('echo "a  \'b\' $((1+1))"; echo err >&2; exit 3')
  assert.deepEqual([code, output], [3, "a  'b' 2\nerr\n"])
  assert.equal((await sh('no-such-program')).code, 127)
})

test('nothing runs between commands, and slow commands are ended', { skip }, async () => {
  await sh('(while true; do date +%s%N > tick.txt; sleep 0.05; done) >/dev/null 2>&1 &')
  const read = () => fs.readFile(path.join(dir, 'work', 'tick.txt'), 'utf8')
  const first = await read()
  await new Promise((r) => setTimeout(r, 500))
  assert.equal(await read(), first)
  assert.equal((await sh('sleep 30', 2_000)).timedOut, true)
  assert.equal((await sh('echo still works')).output, 'still works\n')
})

test('with a virtual screen, programs with a window run, and an error in a button handler fails them', { skip, timeout: 900_000 }, async () => {
  const image = await prepareImage({ image: 'python:3.13-slim', screen: true })
  assert.match(image, /^ollama-agent-env:/)
  assert.equal(await prepareImage({ image: 'python:3.13-slim', screen: true }), image)
  const work = path.join(dir, 'screen')
  await fs.mkdir(work)
  const app = (handler: string) => `import tkinter as tk
from tkinter import ttk
root = tk.Tk()
frame = ttk.Frame(root)
frame.pack()
ttk.Progressbar(frame).pack()
def start():
${handler}
button = ttk.Button(frame, text='Go', command=start)
button.pack()
root.update()
button.invoke()
print('done')
`
  await fs.writeFile(path.join(work, 'broken.py'), app("    for child in frame.winfo_children(): child.configure(state='disabled')"))
  await fs.writeFile(path.join(work, 'fine.py'), app("    print('clicked')"))
  await fs.writeFile(path.join(work, 'dialogs.py'), app("    from tkinter import filedialog, messagebox\n    messagebox.showinfo('Done', 'All converted')\n    print(repr(filedialog.askdirectory(title='Pick')), messagebox.askyesno('Sure?', 'Overwrite?'))"))
  const screen = await Container.start(`test-screen-${Date.now().toString(36)}`, work, image, false, undefined, true)
  try {
    await screen.seal()
    const fine = await screen.exec('python fine.py', 60_000)
    assert.deepEqual([fine.code, fine.output], [0, 'clicked\ndone\n'])
    // Nobody can click, so dialogs answer at once instead of waiting.
    const dialogs = await screen.exec('python dialogs.py', 60_000)
    assert.equal(dialogs.code, 0)
    assert.match(dialogs.output, /\[showinfo\] Done: All converted -> 'ok'[\s\S]*'' True\ndone\n$/)
    const broken = await screen.exec('python broken.py', 60_000)
    assert.equal(broken.code, 70)
    assert.match(broken.output, /unknown option "-state"[\s\S]*ended the program/)
    assert.doesNotMatch(broken.output, /done/)
  } finally {
    await screen.remove()
  }
})
