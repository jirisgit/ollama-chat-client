import { createHash } from 'node:crypto'
import { ContainerError, docker } from './container.ts'
import { clean } from './text.ts'

const BUILD_LIMIT_MS = 30 * 60_000
const SCREEN_PACKAGES = ['xvfb', 'xauth', 'libtk8.6']
/** Debian package names. Keeps anything else out of the generated Dockerfile. */
const PACKAGE = /^[a-z0-9][a-z0-9+.-]{0,62}$/

/**
 * Loaded by every Python program in the image. An error in a Tkinter event handler is normally printed while the
 * program goes on and ends with exit code 0, so a test that clicks a broken button would still pass.
 */
const HOOK = `import os, sys, traceback
try:
    import tkinter
    def _fail(self, exc, value, tb):
        traceback.print_exception(exc, value, tb)
        print('An error in a Tkinter event handler ended the program (exit code 70).', file=sys.stderr, flush=True)
        os._exit(70)
    tkinter.Tk.report_callback_exception = _fail
    # Nobody can click in the virtual screen, so dialogs would wait forever.
    from tkinter import filedialog, messagebox, simpledialog
    def _answer(name, answer):
        def show(title=None, message=None, *args, **options):
            print(f'[{name}] {title}: {message} -> {answer!r}', flush=True)
            return answer
        return show
    for name, answer in [('showinfo', 'ok'), ('showwarning', 'ok'), ('showerror', 'ok'), ('askquestion', 'yes'),
                         ('askyesno', True), ('askokcancel', True), ('askyesnocancel', True), ('askretrycancel', False)]:
        setattr(messagebox, name, _answer(name, answer))
    for name in ['askopenfilename', 'askopenfilenames', 'asksaveasfilename', 'askdirectory']:
        setattr(filedialog, name, _answer(name, ''))
    for name in ['askopenfile', 'askopenfiles', 'asksaveasfile']:
        setattr(filedialog, name, _answer(name, None))
    for name in ['askstring', 'askinteger', 'askfloat']:
        setattr(simpledialog, name, _answer(name, None))
except Exception:
    pass
`

export type Needs = { image: string; packages?: string[]; screen?: boolean }

export function checkPackages(packages: string[]) {
  const bad = packages.filter((p) => !PACKAGE.test(p))
  if (bad.length) throw new Error(`${bad.join(', ')} ${bad.length === 1 ? 'is not a package name' : 'are not package names'}. Use Debian names such as ffmpeg.`)
  if (packages.length > 30) throw new Error('Add at most 30 packages')
  return packages
}

/** Says in a few words what the container has, for the model and the steps. */
export function describe({ image, packages = [], screen }: Needs) {
  return [image, packages.length && `with ${packages.join(', ')}`, screen && 'and a virtual screen'].filter(Boolean).join(' ')
}

/**
 * Returns an image with the packages and, if asked, a virtual screen. Built once by Docker, with network access, and
 * reused by later tasks. Without either, the image is used as it is.
 */
export async function prepareImage({ image, packages = [], screen }: Needs, signal?: AbortSignal, onBuild?: () => void) {
  const all = [...new Set([...checkPackages(packages), ...(screen ? SCREEN_PACKAGES : [])])].sort()
  if (!all.length) return image
  const lines = [
    `FROM ${image}`,
    'LABEL ollama-agent-env=1',
    `RUN if ! command -v apt-get >/dev/null; then echo "Packages can only be added to images based on Debian or Ubuntu" >&2; exit 1; fi \\
 && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${all.join(' ')} && rm -rf /var/lib/apt/lists/*`,
    ...(screen
      ? [`RUN mkdir -p /opt/ollama-agent && echo ${Buffer.from(HOOK).toString('base64')} | base64 -d > /opt/ollama-agent/sitecustomize.py`,
        'ENV PYTHONPATH=/opt/ollama-agent']
      : []),
  ]
  const dockerfile = lines.join('\n') + '\n'
  const tag = `ollama-agent-env:${createHash('sha256').update(dockerfile).digest('hex').slice(0, 16)}`
  if ((await docker(['image', 'inspect', tag], { signal })).code === 0) return tag
  onBuild?.()
  const { code, stdout, stderr, timedOut } = await docker(['build', '-q', '-t', tag, '-'], { input: dockerfile, signal, timeoutMs: BUILD_LIMIT_MS, maxBytes: 2_000_000 })
  if (timedOut) throw new ContainerError('Preparing the environment took more than 30 minutes')
  if (code !== 0) throw new ContainerError(`Preparing the environment failed:\n${clean(stderr.toString() + stdout.toString()).trim().slice(-2000)}`)
  return tag
}
