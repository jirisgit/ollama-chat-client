import { currentOllama } from './config.ts'
import { runProcess } from './process.ts'
import type { DockerStatus, FoundServer, OllamaStatus } from '../shared/setup-types.ts'

type Answer = { version?: unknown; models?: { name: string; size: number; capabilities?: string[] }[] }

async function getJson(url: string, timeoutMs: number) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
  if (!res.ok) throw new SyntaxError(`HTTP ${res.status}`)
  return (await res.json()) as Answer
}

/** Asks a server for its version and models. Never throws. */
export async function testOllama(url: string, timeoutMs = 8_000): Promise<OllamaStatus> {
  try {
    const { version } = await getJson(`${url}/api/version`, timeoutMs)
    if (typeof version !== 'string') return { ok: false, url, problem: 'not-ollama' }
    const { models = [] } = await getJson(`${url}/api/tags`, timeoutMs)
    return {
      ok: true, url, version,
      models: models
        .filter((m) => !m.capabilities || m.capabilities.includes('completion'))
        .map((m) => ({
          name: m.name, size: m.size, tools: m.capabilities?.includes('tools') ?? false, vision: m.capabilities?.includes('vision') ?? false,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }
  } catch (e) {
    const { name, cause } = e as Error & { cause?: { code?: string; errors?: { code?: string }[] } }
    const code = cause?.code ?? cause?.errors?.[0]?.code ?? ''
    const problem =
      name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code) ? 'timeout'
      : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'name'
      : code === 'ECONNREFUSED' ? 'refused'
      : e instanceof SyntaxError ? 'not-ollama'
      : 'other'
    return { ok: false, url, problem }
  }
}

/** Other devices in your own Tailscale network, if Tailscale is installed. */
async function tailnetHosts(): Promise<{ host: string; label: string }[]> {
  for (const file of ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    try {
      const { code, stdout } = await runProcess(file, ['status', '--json'], { timeoutMs: 4_000, maxBytes: 10_000_000 })
      if (code !== 0) return []
      type Peer = { DNSName?: string; HostName?: string; Online?: boolean }
      const { Peer = {} } = JSON.parse(stdout.toString()) as { Peer?: Record<string, Peer> | null }
      return Object.values(Peer ?? {})
        .filter((p) => p.Online && p.DNSName)
        .slice(0, 50)
        .map((p) => ({ host: p.DNSName!.replace(/\.$/, ''), label: p.HostName ?? p.DNSName! }))
    } catch {
      // Not at this place, or not readable.
    }
  }
  return []
}

/** Looks on this computer and on your own Tailscale devices. Doesn't scan the local network. */
export async function findServers(): Promise<FoundServer[]> {
  const candidates = [
    { url: 'http://127.0.0.1:11434', label: 'This computer' },
    ...(await tailnetHosts()).map(({ host, label }) => ({ url: `http://${host}:11434`, label: `${label} (Tailscale)` })),
  ]
  const { url } = currentOllama()
  if (!candidates.some((c) => c.url === url)) candidates.push({ url, label: 'Current address' })
  const results = await Promise.all(candidates.map(async (c) => ({ ...c, status: await testOllama(c.url, 4_000) })))
  return results.flatMap(({ url, label, status }) => (status.ok ? [{ url, label, models: status.models.length }] : []))
}

export async function dockerStatus(): Promise<DockerStatus> {
  try {
    const { code, stdout, timedOut } = await runProcess('docker', ['version', '--format', '{{.Server.Os}} {{.Server.Version}}'], { timeoutMs: 15_000 })
    const [os, version] = stdout.toString().trim().split(' ')
    if (code !== 0 || timedOut || !version) return { state: 'stopped' }
    return os === 'linux' ? { state: 'ready', version } : { state: 'windows-containers' }
  } catch {
    return { state: 'missing' }
  }
}
