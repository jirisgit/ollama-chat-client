import fs from 'node:fs/promises'
import path from 'node:path'

/** Where the working copy appears inside the container. */
export const MOUNT = '/work'

/** A path the model may not use. The message goes back to the model. */
export class PathError extends Error {}

/** Files that usually hold passwords or keys. They are never copied in and never come back out. */
export function isSecret(file: string) {
  const parts = file.toLowerCase().split(/[\\/]/)
  const name = parts.at(-1)!
  if (/^\.env(\..+)?$/.test(name)) return !/\.(example|sample|template)$/.test(name)
  return (
    parts.some((p) => ['.ssh', '.aws', '.gnupg', '.azure', '.kube'].includes(p)) ||
    /\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk)$/.test(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) ||
    ['.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials', '.htpasswd', 'credentials.json'].includes(name)
  )
}

/** `src` also covers everything below src. No patterns means everything. */
export function matches(file: string, patterns: string[] = []) {
  if (!patterns.length) return true
  return patterns.some((raw) => {
    const p = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    return p === '.' || file === p || file.startsWith(`${p}/`) || path.posix.matchesGlob(file, p)
  })
}

const inside = (root: string, target: string) => {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/** Turns paths written by the model into real paths, and refuses everything outside the working copy. */
export class Workspace {
  readonly root: string

  private constructor(root: string) {
    this.root = root
  }

  static async open(dir: string) {
    return new Workspace(await fs.realpath(dir))
  }

  relative(file: string) {
    return path.relative(this.root, file).split(path.sep).join('/') || '.'
  }

  async resolve(input: string) {
    let name = input.trim().replace(/\\/g, '/')
    if (name === MOUNT || name.startsWith(`${MOUNT}/`)) name = name.slice(MOUNT.length + 1)
    const refuse = (why: string) => new PathError(`${input}: ${why}. Use a path relative to the project folder, such as src/main.ts.`)
    // Windows gives ":" (streams, drives) and names like NUL a special meaning.
    // eslint-disable-next-line no-control-regex
    if (/[:\x00]/.test(name) || name.startsWith('/')) throw refuse('is not inside the project folder')
    const parts = name.split('/').filter((p) => p && p !== '.')
    for (const part of parts) {
      if (part !== '..' && /[. ]$/.test(part)) throw refuse('has a part ending in a dot or space')
      if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) throw refuse('uses a reserved name')
    }
    const target = path.resolve(this.root, parts.join('/'))
    if (!inside(this.root, target)) throw refuse('is outside the project folder')

    // Links are followed as far as the path exists, so a link can't lead out of the folder.
    let existing = target
    const missing: string[] = []
    let real: string
    while (true) {
      try {
        real = await fs.realpath(existing)
        break
      } catch (e) {
        // A link that leads nowhere exists itself, but its target doesn't. Writing would create the target.
        const link = await fs.lstat(existing).catch(() => undefined)
        if (link || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw refuse('can\'t be opened')
        missing.unshift(path.basename(existing))
        existing = path.dirname(existing)
      }
    }
    const result = path.join(real, ...missing)
    if (!inside(this.root, result)) throw refuse('leads outside the project folder')
    if (this.relative(result).toLowerCase().split('/').includes('.git')) throw refuse('is inside a .git folder')
    return result
  }
}
