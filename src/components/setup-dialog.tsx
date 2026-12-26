import { useEffect, useState } from 'react'
import { CopyButton } from '@/components/copy-button'
import { ModelBrowser } from '@/components/model-browser'
import { Busy, Link, Note } from '@/components/notes'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { connect, findServers, getDocker, getSetup } from '@/lib/setup'
import type { Downloads } from '@/lib/downloads'
import type { Model } from '@/lib/ollama'
import { cn } from '@/lib/utils'
import type { DockerStatus, FoundServer, OllamaStatus, SetupStatus } from '../../shared/setup-types'

const STEPS = ['Connection', 'Models', 'Docker'] as const

const PROBLEMS: Record<Extract<OllamaStatus, { ok: false }>['problem'], string> = {
  refused: 'The computer answers, but Ollama doesn\'t. Either it isn\'t running, or it only accepts connections from its own computer.',
  name: 'There is no computer with this name. Check the spelling, and your VPN if the server is only reachable through one.',
  timeout: 'No answer. The computer may be off or asleep, on another network, or blocking the connection with its firewall.',
  'not-ollama': 'Something answers at this address, but it isn\'t Ollama. Check the port, which is normally 11434.',
  other: 'The connection failed. Check the address, and that it starts with http:// unless your server uses https.',
}

function Command({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-muted py-1 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 overflow-x-auto text-xs whitespace-nowrap">{children}</code>
      <CopyButton getText={() => children} label="Copy command" />
    </div>
  )
}

/** What to do on another computer, where Ollama only listens to itself until told otherwise. */
function RemoteHelp() {
  return (
    <details className="rounded-lg border px-3 py-2">
      <summary className="cursor-pointer">Ollama runs on another computer</summary>
      <div className="mt-2 space-y-2 text-muted-foreground">
        <p>By default Ollama only accepts connections from its own computer. On the computer that runs Ollama:</p>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Set the environment variable <code>OLLAMA_HOST</code> to <code>0.0.0.0</code>.</li>
          <li>Quit Ollama completely and start it again.</li>
          <li>Allow port 11434 in its firewall, for your private network only.</li>
        </ol>
        <p>Ollama has no password. Never make the port reachable from the internet. A private network such as Tailscale works well from outside your home.</p>
        <p><code>docs/ollama.md</code> in this project has the exact steps for Windows, macOS and Linux.</p>
      </div>
    </details>
  )
}

function ConnectionStep({ setup, status, onStatus }: {
  setup: SetupStatus
  status?: OllamaStatus
  onStatus: (status?: OllamaStatus) => void
}) {
  const [address, setAddress] = useState(setup.url)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [found, setFound] = useState<FoundServer[]>()

  useEffect(() => {
    let current = true
    findServers().then((list) => current && setFound(list), () => current && setFound([]))
    return () => {
      current = false
    }
  }, [])

  const tryConnect = async (url: string) => {
    setAddress(url)
    setBusy(true)
    setError('')
    onStatus(undefined)
    try {
      const result = await connect(url)
      setAddress(result.url)
      onStatus(result)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="text-muted-foreground">
        Ollama is the program that runs the models. It can be on this computer or on another one. If you don't have it yet,
        get it from <Link href="https://ollama.com/download">ollama.com/download</Link>.
      </p>
      <form
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void tryConnect(address)
        }}
      >
        <label htmlFor="ollama-address" className="block font-medium">Address of Ollama</label>
        <div className="flex gap-2">
          <Input
            id="ollama-address"
            value={address}
            disabled={!setup.canChange}
            spellCheck={false}
            placeholder="http://127.0.0.1:11434"
            onChange={(e) => {
              setAddress(e.target.value)
              setError('')
              onStatus(undefined)
            }}
          />
          <Button type="submit" disabled={busy || !address.trim()}>{busy ? 'Connecting…' : 'Connect'}</Button>
        </div>
        {!setup.canChange && (
          <p className="text-xs text-muted-foreground">
            Set by the environment variable <code>OLLAMA_URL</code>. Remove it to change the address here.
          </p>
        )}
      </form>
      {setup.canChange && (
        <div className="space-y-1.5">
          <p className="font-medium">Found for you</p>
          {!found && <Busy>Looking on this computer and your Tailscale network…</Busy>}
          {found?.length === 0 && <p className="text-muted-foreground">No running Ollama found. Type the address above.</p>}
          <div className="flex flex-wrap gap-2">
            {found?.map((s) => (
              <Button key={s.url} variant="outline" size="sm" title={s.url} disabled={busy} onClick={() => void tryConnect(s.url)}>
                {s.label} <span className="text-muted-foreground">{s.models} {s.models === 1 ? 'model' : 'models'}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
      {error && <Note>{error}</Note>}
      {status && !status.ok && <Note>{PROBLEMS[status.problem]}</Note>}
      {status?.ok && <Note ok>Connected to Ollama {status.version}.</Note>}
      <RemoteHelp />
    </>
  )
}

const DOCKER_INSTALL = {
  windows: { href: 'https://docs.docker.com/desktop/setup/install/windows-install/', command: 'winget install Docker.DockerDesktop' },
  mac: { href: 'https://docs.docker.com/desktop/setup/install/mac-install/', command: 'brew install --cask docker-desktop' },
  linux: { href: 'https://docs.docker.com/engine/install/', command: '' },
}

function DockerStep({ platform }: { platform: SetupStatus['platform'] }) {
  const [docker, setDocker] = useState<DockerStatus>()
  const [error, setError] = useState('')
  const [round, setRound] = useState(0)
  useEffect(() => {
    getDocker().then(setDocker, (e: Error) => setError(e.message))
  }, [round])
  const checkAgain = () => {
    setDocker(undefined)
    setError('')
    setRound(round + 1)
  }
  const { href, command } = DOCKER_INSTALL[platform]

  return (
    <>
      <p className="text-muted-foreground">
        Optional. Docker lets a model work on a project folder safely: on a copy, inside a sealed container. That also works
        without Docker, but then nothing isolates the model's commands from this computer. Chatting doesn't need it.
      </p>
      {!docker && !error && <Busy>Looking for Docker…</Busy>}
      {error && <Note>{error}</Note>}
      {docker?.state === 'ready' && <Note ok>Docker {docker.version} is running.</Note>}
      {docker?.state === 'missing' && (
        <>
          <Note>Docker is not installed on this computer.</Note>
          <p>Follow the <Link href={href}>official installation guide</Link>{command ? ', or run:' : '.'}</p>
          {command && <Command>{command}</Command>}
          <p className="text-muted-foreground">Restart this app after installing, so it can find Docker.</p>
        </>
      )}
      {docker?.state === 'stopped' && (
        <Note>
          <p>Docker is installed but not running, or this app isn't allowed to use it.</p>
          <p className="text-muted-foreground">
            {platform === 'linux'
              ? 'Start it with "sudo systemctl start docker". Your user must be allowed to use Docker.'
              : 'Start Docker Desktop and wait until it says it is running.'}
          </p>
        </Note>
      )}
      {docker?.state === 'windows-containers' && (
        <Note>Docker is set to Windows containers. Right-click its icon in the taskbar and choose "Switch to Linux containers".</Note>
      )}
      {(docker || error) && <Button variant="outline" size="sm" className="self-start" onClick={checkAgain}>Check again</Button>}
      <p className="text-muted-foreground">Help with problems is in <code>docs/docker.md</code> in this project.</p>
    </>
  )
}

/** Leads through connecting to Ollama, getting a model and, optionally, Docker. */
export function SetupDialog({ startAt = 0, models, downloads, onClose, onConnected }: {
  /** Opens at this step. */
  startAt?: number
  models: Model[]
  downloads: Downloads
  onClose: () => void
  onConnected: () => void
}) {
  const [step, setStep] = useState(startAt)
  const [setup, setSetup] = useState<SetupStatus>()
  const [status, setStatus] = useState<OllamaStatus>()
  const [error, setError] = useState('')

  useEffect(() => {
    getSetup().then(
      (s) => {
        setSetup(s)
        // Saves a click when the address already works. A failure is only shown after pressing Connect.
        connect(s.url).then((result) => result.ok && setStatus((now) => now ?? result), () => {})
      },
      (e: Error) => setError(e.message),
    )
  }, [])

  const update = (next?: OllamaStatus) => {
    setStatus(next)
    if (next?.ok) onConnected()
  }

  const connected = status?.ok ? status : undefined
  const last = step === STEPS.length - 1
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <div className="space-y-1 pr-8">
          <DialogTitle>Setup</DialogTitle>
          <DialogDescription>Step {step + 1} of {STEPS.length}: {STEPS[step]}</DialogDescription>
        </div>
        <div className="flex gap-1.5" aria-hidden>
          {STEPS.map((name, i) => (
            <div key={name} className={cn('h-1 flex-1 rounded-full', i <= step ? 'bg-primary' : 'bg-muted')} />
          ))}
        </div>
        {/* The key makes each step start at the top. */}
        <DialogBody key={step}>
          {error && <Note>{error}</Note>}
          {!setup && !error && <Busy>Loading…</Busy>}
          {setup && step === 0 && (
            <ConnectionStep
              setup={connected ? { ...setup, url: connected.url } : setup}
              status={status}
              onStatus={update}
            />
          )}
          {step === 1 && connected && <ModelBrowser models={models} downloads={downloads} />}
          {setup && step === 2 && <DockerStep platform={setup.platform} />}
        </DialogBody>
        <div className="flex items-center justify-end gap-2 border-t pt-4">
          {step > 0 && <Button variant="ghost" className="mr-auto" onClick={() => setStep(step - 1)}>Back</Button>}
          {step === 0 && !connected && <span className="text-xs text-muted-foreground">Connect first to continue</span>}
          <Button disabled={!connected && step < 2} onClick={() => (last ? onClose() : setStep(step + 1))}>
            {last ? 'Finish' : 'Next'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
