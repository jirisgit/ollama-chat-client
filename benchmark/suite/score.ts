// Turns raw results into scores from 0 to 1. Kept apart from the runner, so the rules can change without asking the
// models again: the page is simply built anew.
import { type Check, share, withoutThinking } from './grade.ts'
import { type Category, CATEGORIES, type Test, TESTS } from './tests.ts'
import type { Result } from './types.ts'

export type Graded = {
  /** 0 to 1, or undefined when it has no automatic score (translation) or no answer was measured. */
  score?: number
  checks: Check[]
  /** The judge's average, 0 to 1. */
  judged?: number
  /** It has a rubric, but no grade yet. */
  unjudged?: boolean
}

/** The judge's 1 to 5 as 0 to 1. */
const fromJudge = (scores: Record<string, number>) => {
  const list = Object.values(scores)
  return list.length ? (list.reduce((a, b) => a + b, 0) / list.length - 1) / 4 : undefined
}

export function grade(test: Test, result: Result | undefined): Graded {
  if (!result || result.error || !result.answers.length) return { checks: [] }
  const answer = withoutThinking(result.answers[0].content)
  const checks = test.checks?.(answer) ?? []
  if (test.rated) return { checks }
  if (test.code && result.code) {
    const { first, final = first } = result.code
    // Right at once counts fully. Right only after seeing the failing tests counts half.
    return { checks, score: 0.5 * (first.passed / first.total) + 0.5 * (final.passed / final.total) }
  }
  if (test.judge) {
    const judged = result.judge && !result.judge.error ? fromJudge(result.judge.scores) : undefined
    if (judged === undefined) return { checks, score: share(checks), unjudged: true }
    return { checks, judged, score: 0.5 * share(checks) + 0.5 * judged }
  }
  return { checks, score: share(checks) }
}

const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : undefined)

/** A category's score is the mean of its tests, but only once all of them are measured. */
export function categoryScore(category: Category, results: Result[]) {
  const tests = TESTS.filter((t) => t.category === category && !t.rated)
  const scores = tests.map((t) => grade(t, results.find((r) => r.test === t.id)).score)
  return scores.every((s) => s !== undefined) ? mean(scores as number[]) : undefined
}

/** The categories that make up the overall score: all with an automatic score. */
export const SCORED = (Object.keys(CATEGORIES) as Category[]).filter((c) => TESTS.some((t) => t.category === c && !t.rated))

export function overallScore(results: Result[]) {
  const scores = SCORED.map((c) => categoryScore(c, results))
  return scores.every((s) => s !== undefined) ? mean(scores as number[]) : undefined
}

/** Time spent before the answer began (mostly reasoning), and writing it. */
export function timing(results: Result[]) {
  let total = 0
  let before = 0
  let tokens = 0
  let tokenMs = 0
  for (const r of results)
    for (const a of r.answers) {
      total += a.ms
      before += a.firstAnswerMs ?? a.ms
      tokens += a.outputTokens ?? 0
      tokenMs += a.outputMs ?? 0
    }
  return { total, before, writing: total - before, tokensPerSecond: tokenMs ? tokens / (tokenMs / 1000) : undefined }
}
