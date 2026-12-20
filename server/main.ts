// Serves the built app and forwards its requests to Ollama. Started by `npm start`.
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { handleApi, hasLocalName } from './http.ts'
import { stopAll } from './runs.ts'

const PORT = Number(process.env.PORT) || 4620
const DIST = path.join(import.meta.dirname, '..', 'dist')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hasLocalName(req)) return void res.writeHead(403).end('Open this app through localhost')
    if (handleApi(req, res)) return
    const name = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    let file = path.join(DIST, name)
    if (!file.startsWith(DIST + path.sep) || !(await fs.stat(file).catch(() => undefined))?.isFile()) file = path.join(DIST, 'index.html')
    await fs.access(file)
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      // Other sites may not show this app in a frame.
      'Content-Security-Policy': "img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff',
    })
    createReadStream(file).pipe(res)
  } catch {
    res.writeHead(500).end('The app is not built yet. Run: npm start')
  }
})

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the app already running? To use another port, set PORT.` : e.message)
  process.exitCode = 1
})
// A running task first removes its container. Pressing Ctrl+C again doesn't wait.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stopAll().finally(() => process.exit()))
// Only reachable from this computer.
server.listen(PORT, '127.0.0.1', () => console.log(`\n  Ollama Chat Client is running: http://localhost:${PORT}\n  Press Ctrl+C to stop it.\n`))
