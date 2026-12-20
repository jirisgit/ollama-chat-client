import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'

// Runs apart from the main program, so a pattern that takes forever can be stopped.
const { root, files, pattern, limit } = workerData as { root: string; files: string[]; pattern: string; limit: number }

let regex: RegExp
try {
  regex = new RegExp(pattern, 'i')
} catch {
  regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
}

const hits: string[] = []
let total = 0
for (const file of files) {
  let text: string
  try {
    text = fs.readFileSync(path.join(root, file), 'utf8')
  } catch {
    continue
  }
  if (text.includes('\0')) continue
  text.split(/\r?\n/).forEach((line, i) => {
    if (!regex.test(line.slice(0, 2000))) return
    total++
    if (hits.length < limit) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 200)}`)
  })
}
parentPort!.postMessage({ hits, total })
