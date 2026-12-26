type Image = {
  name: string
  label: string
  /** Files in the top folder that name the language. */
  markers: string[]
  /** Its source files. */
  source?: RegExp
}

/**
 * The images offered in the form, and the ones picked automatically. All are based on Debian, as system packages are
 * installed with apt-get.
 */
export const IMAGES: Image[] = [
  { name: 'node:24-slim', label: 'Node 24', markers: ['package.json'], source: /\.[cm]?[jt]sx?$/i },
  { name: 'python:3.13-slim', label: 'Python 3.13', markers: ['pyproject.toml', 'requirements.txt'], source: /\.pyw?$/i },
  { name: 'golang:1', label: 'Go', markers: ['go.mod'], source: /\.go$/i },
  { name: 'rust:1-slim', label: 'Rust', markers: ['Cargo.toml'], source: /\.rs$/i },
  { name: 'debian:stable-slim', label: 'Plain Linux (Debian)', markers: [] },
]
const PLAIN = 'debian:stable-slim'

export const imageLabel = (name: string) => IMAGES.find((i) => i.name === name)?.label ?? name

/** From a file in the top folder that names the language, or else from the kind of source file there are most of. */
export function guessImage(paths: string[]) {
  const marked = IMAGES.find((i) => i.markers.some((m) => paths.includes(m)))
  if (marked) return marked.name
  const counts = new Map<string, number>()
  for (const file of paths) {
    const image = IMAGES.find((i) => i.source?.test(file))?.name
    if (image) counts.set(image, (counts.get(image) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? PLAIN
}
