import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { currentOllama, DATA_DIR } from './config.ts'
import { checkDocker } from './container.ts'
import { checkLocal } from './local.ts'
import { Ollama } from './ollama.ts'
import { Snapshot } from './snapshot.ts'
import type { TaskResult } from '../shared/task-types.ts'
import { applyTask, loadResult, runTask, taskDir, undoTask } from './task.ts'
import { clean, shorten } from './text.ts'

const HELP = `Runs a model on a copy of a project folder, inside a sealed container
or, with --local, directly on this computer.

  npm run agent -- run <folder> --model <name> --task "<text>" [options]
  npm run agent -- inputs <folder> [--include <path>]   show which files the model would get
  npm run agent -- list                                 earlier tasks
  npm run agent -- show <id>                            result and changes of a task
  npm run agent -- apply <id> [--anyway]                copy the changes into the project folder, with --anyway
                                                        also those of a failed task
  npm run agent -- undo <id>                            take applied changes out again

Options for run:
  --task-file <file>   read the task from a file
  --include <path>     copy in only these files or folders (repeatable, globs allowed)
  --allow <path>       let the task change only these files or folders (repeatable, globs allowed)
  --check "<command>"  command that must succeed for the task to pass
  --setup "<command>"  prepares the container, for example "npm ci". Only this step has network access
  --local              work without Docker. Commands of the model then run directly on this computer, with your rights
                       and network access: nothing keeps them from reading or changing your other files
  --image <name>       Docker image, chosen from the project if left out
  --steps <n>          limit for model answers, default 30
  --minutes <n>        time limit, default 45
  --think              let the model reason first, which is slower
  --package <name>     Debian package to build into the image, such as ffmpeg (repeatable)
  --screen             a virtual screen, so programs with a window can run and be tested
  --follows <id>       continue an earlier task: start from its result and tell the model what it did
`

const out = (text: string) => process.stdout.write(text)
const fail = (message: string): never => {
  throw new Error(message)
}

/** Text from the model or the project could hold codes that change what the terminal shows. */
const safe = (text: string) => clean(text)

function printResult(r: TaskResult) {
  const word = { passed: 'PASSED', unverified: 'DONE, NOT VERIFIED (no check)', failed: 'FAILED' }[r.status]
  out(`\n${word}${r.reason ? `: ${safe(r.reason)}` : ''}\n`)
  if (r.summary) out(`Model's summary: ${safe(r.summary)}\n`)
  if (r.check?.passedBefore && r.status === 'passed') out('Note: the check already passed before the task, so it only shows that nothing broke.\n')
  out(r.changes.length ? `Changes:\n${r.changes.map((c) => `  ${c.kind.padEnd(7)}  ${safe(c.path)}\n`).join('')}` : 'No files changed.\n')
  if (r.discarded.length) out(`Thrown away:\n${r.discarded.map((d) => `  ${safe(d.path)}: ${d.reason}\n`).join('')}`)
  if (r.changedTests.length) out(`Look closely, tests were changed: ${safe(r.changedTests.join(', '))}\n`)
  out(`${r.steps} steps, ${r.outputTokens} tokens, ${Math.floor(r.seconds / 60)} min ${r.seconds % 60} s\n`)
  out(`Record: ${taskDir(r.id)}\n`)
  if (r.applied) out(`Applied on ${r.applied}\n`)
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: 'string' }, task: { type: 'string' }, 'task-file': { type: 'string' },
      include: { type: 'string', multiple: true }, allow: { type: 'string', multiple: true },
      check: { type: 'string' }, setup: { type: 'string' }, image: { type: 'string' },
      steps: { type: 'string' }, minutes: { type: 'string' }, think: { type: 'boolean' }, follows: { type: 'string' },
      package: { type: 'string', multiple: true }, screen: { type: 'boolean' }, local: { type: 'boolean' }, anyway: { type: 'boolean' }, help: { type: 'boolean' },
    },
  })
  const [command, target] = positionals
  if (values.help || !command) return out(HELP)
  // npm changes to this app's folder first. INIT_CWD is where the command was typed.
  const from = process.env.INIT_CWD ?? process.cwd()
  const number = (name: 'steps' | 'minutes') => {
    if (values[name] === undefined) return undefined
    const n = Number(values[name])
    return n > 0 && Number.isFinite(n) ? n : fail(`--${name} must be a positive number`)
  }

  if (command === 'run') {
    const task = values['task-file'] ? await fs.readFile(path.resolve(from, values['task-file']), 'utf8') : values.task
    if (!target || !values.model || !task?.trim()) return fail('run needs a folder, --model and --task')
    await (values.local ? checkLocal() : checkDocker())
    const stop = new AbortController()
    process.once('SIGINT', () => {
      out(values.local ? '\nStopping...\n' : '\nStopping and removing the container...\n')
      stop.abort(new Error('Stopped'))
    })
    // Checks the id, as it becomes part of a path.
    if (values.follows) taskDir(values.follows)
    const result = await runTask(
      {
        folder: path.resolve(from, target), task: task.trim(), model: values.model, include: values.include, allow: values.allow,
        check: values.check, setup: values.setup, local: values.local, image: values.image, think: values.think, packages: values.package, screen: values.screen,
        maxSteps: number('steps'), maxMinutes: number('minutes'), follows: values.follows,
      },
      new Ollama(currentOllama().url),
      {
        onStage: (text) => out(`\n== ${safe(text)}\n`),
        onText: (kind, text) => kind === 'content' && out(safe(text)),
        onTurn: () => out('\n'),
        onTool: (name, args, r, ms) => {
          const { path: file, command: cmd, pattern, summary } = args as Record<string, string | undefined>
          out(`-> ${name} ${safe(shorten(String(cmd ?? pattern ?? file ?? summary ?? ''), 300))} (${(ms / 1000).toFixed(1)} s)${r.error ? `\n   ${safe(shorten(r.text, 400)).replaceAll('\n', '\n   ')}` : ''}\n`)
        },
      },
      stop.signal,
    )
    printResult(result)
    if (result.status !== 'failed' && result.changes.length)
      out(`\nYour folder is unchanged. See the changes: npm run agent -- show ${result.id}\nTake them over:                     npm run agent -- apply ${result.id}\n`)
    process.exitCode = result.status === 'failed' ? 1 : 0
    return
  }

  if (command === 'inputs') {
    if (!target) return fail('inputs needs a folder')
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'ollama-agent-'))
    try {
      const { files, leftOut } = await new Snapshot(dir).preview(path.resolve(from, target), values.include)
      for (const f of files) out(`${String(f.bytes).padStart(9)}  ${safe(f.path)}\n`)
      out(`\n${files.length} files, ${Math.ceil(files.reduce((n, f) => n + f.bytes, 0) / 1000)} KB. Ignored files and dependencies are not listed.\n`)
      if (leftOut.length) out(`Left out:\n${leftOut.map((f) => `  ${safe(f.path)}: ${f.reason}\n`).join('')}`)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
    return
  }

  if (command === 'list') {
    const ids = await fs.readdir(path.join(DATA_DIR, 'tasks')).catch(() => [] as string[])
    for (const id of ids.sort()) {
      const r = await loadResult(id).catch(() => undefined)
      out(r ? `${id}  ${(r.applied ? 'applied' : r.status).padEnd(10)}  ${r.model}  ${safe(r.task.split('\n')[0].slice(0, 70))}\n` : `${id}  unfinished\n`)
    }
    if (!ids.length) out('No tasks yet.\n')
    return
  }

  if (!target) return fail(`${command} needs a task id`)
  if (command === 'show') {
    printResult(await loadResult(target))
    out(`\n${safe(await fs.readFile(path.join(taskDir(target), 'changes.patch'), 'utf8').catch(() => ''))}`)
  } else if (command === 'apply') {
    const { folder, changes } = await applyTask(target, values.anyway)
    out(`Changed ${changes.length} ${changes.length === 1 ? 'file' : 'files'} in ${folder}\n`)
  } else if (command === 'undo') {
    out(`Took the changes out of ${(await undoTask(target)).folder}\n`)
  } else fail(`Unknown command ${command}. Try --help.`)
}

main().catch((e: Error) => {
  process.stderr.write(`${safe(e.message)}\n`)
  process.exitCode = 1
})
