import type { LibraryModel, Variant } from '../shared/setup-types.ts'

// ollama.com has no search API, so this reads the same pages a browser shows. Only when you search, never on its own.
const SITE = process.env.OLLAMA_SITE || 'https://ollama.com'
const KEEP_MS = 5 * 60_000
const MAX_PAGE = 5_000_000

/** The page could be read but not understood. Downloading by name still works then. */
export class LibraryError extends Error {}

const cache = new Map<string, { at: number; page: string }>()

async function getPage(route: string) {
  const known = cache.get(route)
  if (known && Date.now() - known.at < KEEP_MS) return known.page
  const res = await fetch(SITE + route, { signal: AbortSignal.timeout(15_000) }).catch(() => {
    throw new LibraryError('ollama.com can\'t be reached. Is this computer online?')
  })
  if (res.status === 404) throw new LibraryError('ollama.com doesn\'t have this model')
  if (!res.ok) throw new LibraryError(`ollama.com answered with HTTP ${res.status}. Try again later.`)
  const page = await res.text()
  if (page.length > MAX_PAGE) throw new LibraryError('The page from ollama.com is too large')
  if (cache.size >= 50) cache.delete(cache.keys().next().value!)
  cache.set(route, { at: Date.now(), page })
  return page
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', apos: '\'' }

/** The result is only ever shown as text. */
const toText = (html: string) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : undefined
      return code === undefined ? (ENTITIES[name] ?? all) : code <= 0x10ffff ? String.fromCodePoint(code) : all
    })
    .replace(/\s+/g, ' ')
    .trim()

const NAME = /^[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)?$/i

export function parseSearch(page: string): LibraryModel[] {
  const models: LibraryModel[] = []
  for (const item of page.split(/<li\b/).slice(1)) {
    const path = item.match(/href="\/([\w./-]+)"/)?.[1]
    const name = path?.replace(/^library\//, '')
    if (!name || !NAME.test(name) || !/<h2\b/.test(item)) continue
    const badges = [...item.replace(/<svg[\s\S]*?<\/svg>/g, '').matchAll(/<span\b[^>]*>([^<]*)<\/span>/g)].map((m) => toText(m[1]))
    // Sizes are written as 4b, the number of downloads as 9.3M.
    const sizes = badges.filter((b) => /^(\d+x)?e?\d+(\.\d+)?[mbt]$/.test(b))
    const abilities = badges.filter((b) => /^[a-z]{4,12}$/.test(b) && b !== name)
    // These only run on Ollama's own servers.
    if (!sizes.length && abilities.includes('cloud')) continue
    models.push({
      name, sizes, abilities: abilities.filter((a) => a !== 'cloud'),
      description: toText(item.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '').slice(0, 300),
      downloads: badges.find((b) => /^[\d.]+[KMB]?$/.test(b)) ?? '',
    })
  }
  if (!models.length && /<li\b[\s\S]*href="\/library\//.test(page)) throw new LibraryError('The search results of ollama.com could not be read')
  return models
}

export function parseVariants(page: string, model: string): Variant[] {
  const prefix = model.includes('/') ? `/${model}:` : `/library/${model}:`
  const variants = new Map<string, string>()
  // Each version has a link, followed by its size before the next link to another version.
  const parts = page.split(`href="${prefix}`).slice(1)
  for (const part of parts) {
    const tag = part.match(/^([\w.-]+)"/)?.[1]
    const size = toText(part.slice(part.indexOf('>') + 1)).match(/\b(\d+(?:\.\d+)?) ?([KMGT]B)\b/)
    if (tag && size && !variants.has(tag)) variants.set(tag, `${size[1]} ${size[2]}`)
  }
  return [...variants].map(([tag, size]) => ({ name: `${model}:${tag}`, size }))
}

export async function searchLibrary(query: string, ability = '') {
  const params = new URLSearchParams()
  if (query.trim()) params.set('q', query.trim().slice(0, 100))
  if (/^[a-z]+$/.test(ability)) params.set('c', ability)
  return parseSearch(await getPage(`/search?${params}`))
}

export async function listVariants(model: string) {
  if (!NAME.test(model)) throw new LibraryError('This is not a model name')
  return parseVariants(await getPage(`/${model.includes('/') ? model : `library/${model}`}/tags`), model)
}
