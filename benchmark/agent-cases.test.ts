import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CASES } from './agent-cases.ts'

for (const { name, files, solution, check, allow } of CASES) {
  test(`case "${name}" fails as given and passes when solved`, async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'agent-case-'))
    const write = async (all: Record<string, string>) => {
      for (const [file, content] of Object.entries(all)) {
        await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
        await fs.writeFile(path.join(dir, file), content)
      }
    }
    // Without this, a test run inside a test run reports to the outer one and always exits with 0.
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined }
    const passes = () => spawnSync(check, { cwd: dir, shell: true, env }).status === 0
    await write(files)
    assert.equal(passes(), false)
    await write(solution)
    assert.equal(passes(), true)
    assert.ok(Object.keys(solution).every((file) => allow.some((a) => file === a || file.startsWith(`${a}/`))))
    await fs.rm(dir, { recursive: true, force: true })
  })
}
