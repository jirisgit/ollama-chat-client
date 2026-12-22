import { createHash } from 'node:crypto'
import path from 'node:path'
import type { JudgeSpec, Test } from './tests.ts'

/** BENCH_DIR puts the files elsewhere, such as for a trial run. */
const DIR = process.env.BENCH_DIR || path.join(import.meta.dirname, '..')
export const RESULTS = path.join(DIR, 'suite-results.json')
export const REPORT = path.join(DIR, 'suite-report.html')
/** Your translation ratings, exported from the page. Built into the page when it is made again. */
export const RATINGS = path.join(DIR, 'suite-ratings.json')

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
/** Changes when what the model is asked changes, so older answers no longer count. */
export const testVersion = (t: Test) => hash([t.prompt, t.code?.hidden])
export const judgeVersion = (spec: JudgeSpec, judge: string) => hash([spec, judge])
