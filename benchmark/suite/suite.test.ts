import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Container } from '../../server/container.ts'
import { numberedAnswers, sentences, splitCode, unittestCounts, withoutThinking, words } from './grade.ts'
import { buildReport, duration } from './report.ts'
import { categoryScore, grade, overallScore } from './score.ts'
import { TESTS } from './tests.ts'
import type { Answer, Data, Result } from './types.ts'
import { testVersion } from './versions.ts'

const byId = (id: string) => TESTS.find((t) => t.id === id)!
const passed = (id: string, answer: string) => byId(id).checks!(answer).filter((c) => !c.pass).map((c) => c.name)
const answer = (content: string, extra: Partial<Answer> = {}): Answer => ({ content, thinking: '', ms: 60_000, firstAnswerMs: 20_000, outputTokens: 300, outputMs: 30_000, ...extra })
const result = (id: string, content: string, extra: Partial<Result> = {}): Result => ({
  model: 'm', digest: 'd', mode: 'none', test: id, version: testVersion(byId(id)), at: '2026-12-21T22:00:00Z', answers: [answer(content)], ...extra,
})

test('numbered answers are read in the forms models write them, the last one counting', () => {
  const found = numberedAnswers('Working...\n1. thirty\n\nFinal answers:\n**1:** 32\n2) 00:51\n- 3: **126**\nAnswer 4: Wednesday')
  assert.deepEqual([...found], [[1, '32'], [2, '00:51'], [3, '126'], [4, 'Wednesday']])
})

test('code blocks are split into the module and its tests', () => {
  const text = 'Here:\n```python\ndef f():\n    return 1\n```\nTests:\n```python\nimport unittest\nfrom m import f\n```\n'
  assert.deepEqual(splitCode(text), { module: 'def f():\n    return 1\n', tests: 'import unittest\nfrom m import f\n' })
  assert.deepEqual(splitCode('```\nimport sys\n```'), { module: 'import sys\n', tests: undefined })
  assert.deepEqual(splitCode('no code'), { module: undefined, tests: undefined })
  assert.equal(withoutThinking('<think>hmm</think>\n42'), '42')
})

test('unittest output gives the counts, and nothing passes when the module does not load', () => {
  assert.deepEqual(unittestCounts('....\n------\nRan 4 tests in 0.1s\n\nOK\n'), { ran: 4, passed: 4 })
  assert.deepEqual(unittestCounts('Ran 8 tests in 0.1s\n\nFAILED (failures=2, errors=1)\n'), { ran: 8, passed: 5 })
  assert.deepEqual(unittestCounts('ImportError: cannot import name\nRan 1 test in 0.0s\nFAILED (errors=1)'), { ran: 1, passed: 0 })
  assert.deepEqual(unittestCounts('SyntaxError: invalid syntax'), { ran: 0, passed: 0 })
})

test('the quiz and the puzzles take right answers and refuse wrong ones', () => {
  const quiz = '1: W\n2: 1989\n3: Franz Kafka\n4: weber (Wb)\n5: Canberra\n6: 128 bits\n7: Helicase\n8: 1/x\n9: 101\n10: Antonín Dvořák'
  assert.deepEqual(passed('knowledge-quiz', quiz), [])
  assert.equal(passed('knowledge-quiz', quiz.replace('Canberra', 'Sydney').replace('1989', '1991')).length, 2)
  assert.deepEqual(passed('reasoning-puzzles', 'Long thought.\n1: 32\n2: 12:51 am\n3: 126\n4: Wednesday'), [])
  assert.deepEqual(passed('reasoning-puzzles', '1: 32\n2: 00:51\n3: 126\n4: wednesday'), [])
  assert.equal(passed('reasoning-puzzles', '1: 36\n2: 1:00\n3: 210\n4: Tuesday').length, 4)
})

test('the JSON test wants bare JSON that keeps every rule', () => {
  const good = { title: 'Two wheels through time', first_year: 1817, tags: ['history', 'bicycle', 'transport'], summary: 'The bicycle grew from a wooden running machine into the efficient, chain driven vehicle that millions now ride every day.', letters: 7 }
  assert.deepEqual(passed('instructions-json', JSON.stringify(good)), [])
  assert.deepEqual(passed('instructions-json', '```json\n' + JSON.stringify(good) + '\n```'), ['Only JSON, without a fence'])
  assert.equal(passed('instructions-json', JSON.stringify({ ...good, letters: '7', extra: 1, tags: ['A b'] })).length, 3)
  assert.equal(passed('instructions-json', 'Sorry, I cannot.').length, 8)
})

test('the three sentences are checked one rule at a time', () => {
  assert.deepEqual(passed('instructions-sentences', 'Soft rain taps the roof. Streetlights blur in the dark. Sleep comes slowly to the city.'), [])
  assert.deepEqual(passed('instructions-sentences', 'Soft rain falls. Streets are wet. Sleep comes to Paris.'), ['No "wet" or "water"', 'Lowercase apart from the first letters'])
  assert.deepEqual(passed('instructions-sentences', 'Here you go:\n\nSoft rain falls. Sleep comes.'), ['Each starts with S'])
  // A lowercase s is still the letter S, and a line break can end a sentence.
  assert.deepEqual(passed('instructions-sentences', 'silent drops fall. shadows stretch. stillness settles.'), [])
  assert.deepEqual(passed('instructions-sentences', 'sudden drops fall softly\nsky darkens slowly\nsoft rain sighs'), [])
  assert.equal(sentences('One. Two! "Three?" Four').length, 4)
})

test('the essay rules and the key points of the explanation are found', () => {
  const paragraph = Array(120).fill('word').join(' ')
  const essay = `# A promise to myself\n\n${[paragraph, paragraph, paragraph, paragraph].join('\n\n')}`
  assert.deepEqual(passed('writing-essay', essay), [])
  assert.deepEqual(passed('writing-essay', `Title\n\n${paragraph}\n\n- a list\n\nIn conclusion, it is a tapestry.`), ['Starts with a "# Title" line', '400 to 600 words', 'At least four paragraphs', 'No lists or other headings', 'None of the banned words'])
  const explanation = 'Each side has a public key and a private key. A one-way function is easy to compute but hard to reverse. With Diffie-Hellman they reach a shared secret, safe because of the discrete log problem with large primes. Certificates and signatures stop a man-in-the-middle, and then a symmetric AES key encrypts the data.'
  assert.deepEqual(passed('knowledge-explain', explanation), [])
  assert.equal(words('a b, c — d'), 4)
})

test('scores: code counts the first try and the fix equally, judged answers are half checks and half judge', () => {
  const code = byId('code-top-words')
  const fixed = result(code.id, 'x', { code: { first: { passed: 4, total: 8, output: '' }, final: { passed: 8, total: 8, output: '' } } })
  assert.equal(grade(code, fixed).score, 0.75)
  const explain = byId('knowledge-explain')
  const judged = result(explain.id, 'Short.', { judge: { model: 'j', version: 'v', scores: { Accuracy: 5, Clarity: 5, Completeness: 3 }, reasons: '', ms: 1 } })
  const g = grade(explain, judged)
  assert.equal(g.judged!.toFixed(3), '0.833')
  assert.equal(g.score!.toFixed(3), (0.5 * (1 / 8) + 0.5 * (10 / 12)).toFixed(3))
  assert.equal(grade(explain, { ...judged, judge: undefined }).unjudged, true)
  assert.equal(grade(byId('translate-en-cs'), result('translate-en-cs', 'Vážený pane')).score, undefined)
  // Categories and the overall score wait for all of their tests.
  assert.equal(categoryScore('coding', [fixed]), undefined)
  assert.equal(overallScore([fixed]), undefined)
})

test('the page compares the runs and shows answers as text, never as markup', () => {
  const data: Data = {
    ollamaVersion: '0.40.3', options: { num_ctx: 8192, num_predict: 6144 }, judge: 'judge:1',
    models: { 'small:1b': { digest: 'd', sizeBytes: 1e9, parameters: '1B', quantization: 'Q4', canThink: true, tools: true, loads: { off: { loadMs: 1000, gpuShare: 1 } } } },
    results: TESTS.map((t) => ({
      ...result(t.id, t.id === 'knowledge-quiz' ? '1: W\n2: <script>alert(1)</script>' : 'Answer'),
      model: 'small:1b', mode: 'off' as const, ...(t.code && { code: { first: { passed: 8, total: 8, output: 'OK' } } }),
    })),
  }
  data.results.push({ ...result('knowledge-quiz', 'old'), model: 'small:1b', version: 'older' })
  const html = buildReport(data, { agent: { results: [{ model: 'small:1b', passed: true, seconds: 60 }, { model: 'small:1b', passed: false, seconds: 60 }] } })
  assert.match(html, /Which model for which job/)
  assert.match(html, /small:1b · off/)
  assert.match(html, /<td class="r" data-v="0.5">1\/2<\/td>/)
  assert.ok(!html.includes('<script>alert(1)'))
  assert.match(html, /&lt;script&gt;alert\(1\)/)
  assert.match(html, /<circle class="dot mode-off"/)
  assert.equal(duration(3_900_000), '1 h 05 min')
})

test('the hidden tests pass with the reference solutions and fail with a wrong one, in the container', { timeout: 180_000 }, async () => {
  for (const t of TESTS.filter((x) => x.code)) {
    for (const [module, expected] of [[t.code!.reference, t.code!.hiddenCount], ['def nothing():\n    pass\n', 0]] as const) {
      const work = await fs.mkdtemp(path.join(tmpdir(), 'bench-test-'))
      await fs.writeFile(path.join(work, t.code!.module), module)
      await fs.writeFile(path.join(work, 'hidden_test.py'), t.code!.hidden)
      const box = await Container.start(`bench-test-${Date.now().toString(36)}`, work, 'python:3.13-slim', false)
      try {
        await box.seal()
        const { output } = await box.exec('python -m unittest hidden_test', 60_000)
        assert.equal(unittestCounts(output).passed, expected, `${t.id}: ${output.slice(-600)}`)
      } finally {
        await box.remove()
        await fs.rm(work, { recursive: true, force: true })
      }
    }
  }
})
