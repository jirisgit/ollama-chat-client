// Builds suite-report.html, one file without outside resources, from suite-results.json. A lookup for choosing a
// model: which is best at what, how long it takes, and every answer to read.
//
//   npm run bench:report
import fs from 'node:fs/promises'
import path from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { categoryScore, grade, overallScore, SCORED, timing } from './score.ts'
import { type Category, CATEGORIES, type Test, TESTS } from './tests.ts'
import type { Data, Mode, ModelRecord, Result } from './types.ts'
import { judgeVersion, RATINGS, REPORT, RESULTS, testVersion } from './versions.ts'

type Run = { key: string; model: string; mode: Mode; record?: ModelRecord; results: Result[] }
type AgentScore = { passed: number; total: number; seconds: number }

// --- Formatting --------------------------------------------------------------------------------------------------

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase()
const pct = (n: number | undefined) => (n === undefined ? '–' : String(Math.round(n * 100)))
export function duration(ms: number) {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}
/** Column headings, which have little room. */
const SHORT: Record<Category, string> = { coding: 'Coding', knowledge: 'Knowledge', reasoning: 'Reasoning', writing: 'Writing', instructions: 'Instructions', translation: 'Translation' }
const MODE_NAME: Record<Mode, string> = { none: 'can\'t reason', off: 'reasoning off', on: 'reasoning on' }
const MODE_SHORT: Record<Mode, string> = { none: '–', off: 'off', on: 'on' }
const runLabel = (r: { model: string; mode: Mode }) => (r.mode === 'none' ? r.model : `${r.model} · ${MODE_SHORT[r.mode]}`)
const words = (s: string) => s.split(/\s+/).filter(Boolean).length

// Some models write simple LaTeX. Plain characters are enough for what they use it for.
const SUB = '₀₁₂₃₄₅₆₇₈₉'
const plainMath = (text: string) =>
  text.replace(/\$([^$\n]*\\[^$\n]*)\$/g, (_, math: string) =>
    math
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\(right|long)arrow|\\to\b/g, '→')
      .replace(/_\{?(\d+)\}?/g, (_, n: string) => [...n].map((d) => SUB[Number(d)]).join('')),
  )
type Node = { type: string; value?: string; children?: Node[] }
/** Markdown plugin: turns a literal <br> into a line break. Other HTML stays visible as text. */
const lineBreaks = () => (tree: Node) => {
  const walk = (node: Node) => {
    if (node.type === 'html' && /^<br\s*\/?>$/i.test(node.value ?? '')) node.type = 'break'
    node.children?.forEach(walk)
  }
  walk(tree)
}
const markdown = (text: string) =>
  renderToStaticMarkup(
    h(Markdown, {
      remarkPlugins: [remarkGfm, lineBreaks],
      components: {
        img: ({ alt }) => h('span', null, `[image: ${alt ?? ''}]`),
        table: ({ children }) => h('div', { className: 'scroll' }, h('table', null, children)),
      },
    }, plainMath(text)),
  )

// --- Reading the data ----------------------------------------------------------------------------------------------

/** Results of the tests as they are now, from the model as it is now. One run per model and mode. */
export function collectRuns(data: Data): Run[] {
  const runs = new Map<string, Run>()
  for (const r of data.results) {
    const test = TESTS.find((t) => t.id === r.test)
    const record = data.models[r.model]
    if (!test || r.version !== testVersion(test) || (record && r.digest !== record.digest)) continue
    const key = `${r.model}|${r.mode}`
    if (!runs.has(key)) runs.set(key, { key, model: r.model, mode: r.mode, record, results: [] })
    runs.get(key)!.results.push(r)
  }
  return [...runs.values()]
}

function agentScores(raw: unknown) {
  const scores = new Map<string, AgentScore>()
  const list = (raw as { results?: { model: string; passed: boolean; seconds: number }[] })?.results ?? []
  for (const r of list) {
    const s = scores.get(r.model) ?? { passed: 0, total: 0, seconds: 0 }
    scores.set(r.model, { passed: s.passed + (r.passed ? 1 : 0), total: s.total + 1, seconds: s.seconds + r.seconds })
  }
  return scores
}

// --- The page ----------------------------------------------------------------------------------------------------

export function buildReport(data: Data, { agent, ratings = {} }: { agent?: unknown; ratings?: Record<string, number> } = {}) {
  const runs = collectRuns(data)
  const agents = agentScores(agent)
  // The agent check runs with reasoning as low as the model allows, so it belongs to those rows.
  const agentOf = (run: Run) => (run.mode === 'on' ? undefined : agents.get(run.model))
  const of = (run: Run, test: Test) => run.results.find((r) => r.test === test.id)
  const resultsIn = (run: Run, category: Category) => run.results.filter((r) => TESTS.find((t) => t.id === r.test)?.category === category)
  const facts = runs.map((run) => ({
    run,
    overall: overallScore(run.results),
    categories: Object.fromEntries(SCORED.map((c) => [c, categoryScore(c, run.results)])) as Record<Category, number | undefined>,
    time: timing(run.results),
    complete: TESTS.every((t) => run.results.some((r) => r.test === t.id && !r.error)),
  }))
  facts.sort((a, b) => (b.overall ?? -1) - (a.overall ?? -1) || a.time.total - b.time.total)

  const dates = data.results.map((r) => Date.parse(r.at)).filter(Boolean)
  const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  const when = dates.length ? (day(Math.min(...dates)) === day(Math.max(...dates)) ? day(Math.min(...dates)) : `${day(Math.min(...dates))} to ${day(Math.max(...dates))}`) : 'not yet'
  const modelCount = new Set(runs.map((r) => r.model)).size

  // Which model for which job: the best, and the quickest that comes close to it.
  const pick = (label: string, list: { name: string; score: number; ms: number; mode: Mode; model: string; note?: string }[]) => {
    if (!list.length) return ''
    const best = [...list].sort((a, b) => b.score - a.score || a.ms - b.ms)[0]
    const quick = [...list].filter((x) => x.score >= best.score - 0.1).sort((a, b) => a.ms - b.ms)[0]
    const line = (what: string, x: typeof best) =>
      `<p><span class="what">${what}</span> <a href="#run-${slug(x.name)}">${esc(x.name)}</a><span class="facts">${x.note ?? pct(x.score)} · ${duration(x.ms)}</span></p>`
    return `<div class="pick"><h3>${esc(label)}</h3>${line('Best', best)}${quick !== best ? line('Quick and close', quick) : ''}</div>`
  }
  const picks = [
    pick('Overall', facts.filter((f) => f.overall !== undefined).map((f) => ({ name: runLabel(f.run), model: f.run.model, mode: f.run.mode, score: f.overall!, ms: f.time.total }))),
    ...SCORED.map((c) =>
      pick(CATEGORIES[c], facts.filter((f) => f.categories[c] !== undefined).map((f) => ({ name: runLabel(f.run), model: f.run.model, mode: f.run.mode, score: f.categories[c]!, ms: timing(resultsIn(f.run, c)).total })))),
    pick('Agent work in a project', [...agents].map(([model, a]) => ({ name: model, model, mode: 'off' as Mode, score: a.passed / a.total, ms: a.seconds * 1000, note: `${a.passed} of ${a.total} tasks` }))),
  ].join('')

  // --- Overview table ---
  const scoreCell = (s: number | undefined) =>
    `<td data-v="${s ?? -1}"><div class="cell"><span class="num">${pct(s)}</span>${s === undefined ? '' : `<span class="meter"><i style="width:${(s * 100).toFixed(1)}%"></i></span>`}</div></td>`
  const overviewRows = facts.map(({ run, overall, categories, time, complete }) => {
    const rec = run.record
    const load = rec?.loads[run.mode]
    const a = agentOf(run)
    return `<tr class="mode-${run.mode}" data-model="${esc(run.model)}" id="run-${slug(runLabel(run))}">
  <th scope="row" data-v="${esc(run.model)}">${esc(run.model)}<small>${esc(rec?.parameters ?? '')}${rec?.quantization ? ` · ${esc(rec.quantization)}` : ''}${complete ? '' : ' · <b>not all tests yet</b>'}</small></th>
  <td data-v="${run.mode}">${MODE_SHORT[run.mode]}</td>
  ${scoreCell(overall)}${SCORED.map((c) => scoreCell(categories[c])).join('')}
  <td class="r" data-v="-1" data-rating-run="${esc(run.key)}">–</td>
  <td class="r" data-v="${a ? a.passed / a.total : -1}">${a ? `${a.passed}/${a.total}` : '–'}</td>
  <td class="r" data-v="${time.total}">${duration(time.total)}</td>
  <td class="r" data-v="${time.tokensPerSecond ?? -1}">${time.tokensPerSecond?.toFixed(1) ?? '–'}</td>
  <td class="r" data-v="${rec?.sizeBytes ?? -1}">${rec ? `${(rec.sizeBytes / 1e9).toFixed(1)} GB` : '–'}<small>${load?.gpuShare === undefined ? '' : `${Math.round(load.gpuShare * 100)}% on GPU`}</small></td>
</tr>`
  })

  // --- Chart: overall score against time for the whole suite ---
  const plotted = facts.filter((f) => f.overall !== undefined && f.time.total > 0)
  let scatter = '<p class="note">The chart appears once a model has done every test.</p>'
  if (plotted.length) {
    const W = 760, H = 400, L = 48, R = 170, T = 16, B = 44
    const minutes = plotted.map((f) => f.time.total / 60_000)
    const lo = Math.max(0.5, Math.min(...minutes) / 1.3), hi = Math.max(...minutes) * 1.3
    const x = (m: number) => L + ((Math.log(m) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (W - L - R)
    const y = (s: number) => T + (1 - s) * (H - T - B)
    const ticks = [1, 2, 5, 10, 20, 30, 60, 120, 240, 480, 960].filter((t) => t >= lo && t <= hi)
    // Labelled: the runs no quicker run beats, the ones worth choosing between.
    const frontier = new Set<string>()
    let bestSoFar = -1
    for (const f of [...plotted].sort((a, b) => a.time.total - b.time.total))
      if (f.overall! > bestSoFar) {
        bestSoFar = f.overall!
        frontier.add(f.run.key)
      }
    const dots = plotted.map((f) => {
      const cx = x(f.time.total / 60_000), cy = y(f.overall!)
      const tip = `${runLabel(f.run)}: ${pct(f.overall)} overall, ${duration(f.time.total)} for all tests`
      return `<circle class="dot mode-${f.run.mode}" data-model="${esc(f.run.model)}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}"/>`
    })
    // A label goes right of its dot, else left, above or below, wherever it covers no other label. Else the tooltip has it.
    const placed = plotted.map((f) => {
      const cx = x(f.time.total / 60_000), cy = y(f.overall!)
      return { x1: cx - 6, x2: cx + 6, y1: cy - 6, y2: cy + 6 }
    })
    const labels: string[] = []
    for (const f of plotted.filter((p) => frontier.has(p.run.key)).sort((a, b) => b.overall! - a.overall!)) {
      const text = runLabel(f.run)
      const w = text.length * 6.6
      const cx = x(f.time.total / 60_000), cy = y(f.overall!)
      const spots = [
        { x: cx + 9, y: cy + 4, anchor: 'start' }, { x: cx - 9, y: cy + 4, anchor: 'end' },
        { x: cx - w / 2, y: cy - 11, anchor: 'start' }, { x: cx - w / 2, y: cy + 19, anchor: 'start' },
      ]
      const own = placed.findIndex((p) => p.x1 === cx - 6 && p.y1 === cy - 6)
      const others = placed.filter((_, i) => i !== own)
      const spot = spots.find((s) => {
        const box = { x1: s.anchor === 'end' ? s.x - w : s.x, x2: s.anchor === 'end' ? s.x : s.x + w, y1: s.y - 11, y2: s.y + 3 }
        const free = box.x1 >= 0 && box.x2 <= W && others.every((p) => box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2)
        if (free) {
          placed.push(box)
          others.push(box)
        }
        return free
      })
      if (spot) labels.push(`<text class="dlabel mode-${f.run.mode}" data-model="${esc(f.run.model)}" x="${spot.x.toFixed(1)}" y="${spot.y.toFixed(1)}" text-anchor="${spot.anchor}">${esc(text)}</text>`)
    }
    scatter = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Overall score against the time each model took for all tests">
${[0, 0.2, 0.4, 0.6, 0.8, 1].map((s) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(s)}" y2="${y(s)}"/><text class="tick" x="${L - 8}" y="${y(s) + 4}" text-anchor="end">${s * 100}</text>`).join('')}
${ticks.map((t) => `<text class="tick" x="${x(t)}" y="${H - B + 18}" text-anchor="middle">${t < 60 ? `${t} min` : `${t / 60} h`}</text>`).join('')}
<line class="axis" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>
<text class="tick" x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle">Time for all tests (log scale)</text>
<text class="tick" x="12" y="${(T + H - B) / 2}" text-anchor="middle" transform="rotate(-90 12 ${(T + H - B) / 2})">Overall score</text>
${dots.join('\n')}
${labels.join('\n')}
</svg>`
  }

  // --- Chart: where the time goes ---
  const byTime = [...facts].filter((f) => f.time.total > 0).sort((a, b) => a.time.total - b.time.total)
  const maxTime = Math.max(1, ...byTime.map((f) => f.time.total))
  const timeRows = byTime.map(({ run, time }) => {
    const tip = `${runLabel(run)}: ${duration(time.total)} in all, ${duration(time.before)} before answers began, ${duration(time.writing)} writing`
    return `<div class="trow mode-${run.mode}" data-model="${esc(run.model)}"><span class="tname">${esc(runLabel(run))}</span><span class="track" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}">${time.before / maxTime > 0.004 ? `<i class="before" style="width:${((time.before / maxTime) * 100).toFixed(2)}%"></i>` : ''}<i class="writing" style="width:${((time.writing / maxTime) * 100).toFixed(2)}%"></i></span><span class="tval">${duration(time.total)}</span></div>`
  })

  const answerId = (test: Test, run: Run) => `a-${test.id}-${slug(runLabel(run))}`
  const ratingKey = (test: Test, run: Run) => `${test.id}|${testVersion(test)}|${run.key}`
  const translationKeys = Object.fromEntries(runs.map((run) => [run.key, TESTS.filter((t) => t.rated).map((t) => ratingKey(t, run))]))

  // --- One section per test ---
  const sections = (Object.keys(CATEGORIES) as Category[]).map((category) => {
    const tests = TESTS.filter((t) => t.category === category)
    return `<section class="category" id="cat-${category}"><h2>${CATEGORIES[category]}</h2>${tests.map((test) => testSection(test)).join('')}</section>`
  })

  function testSection(test: Test) {
    const entries = facts.map((f) => ({ run: f.run, result: of(f.run, test) })).filter((e) => e.result)
    if (!entries.length) return `<h3 id="test-${test.id}">${esc(test.title)}</h3><p class="note">Not measured yet.</p>`
    const graded = new Map(entries.map((e) => [e.run.key, grade(test, e.result)]))
    entries.sort((a, b) => (graded.get(b.run.key)!.score ?? -1) - (graded.get(a.run.key)!.score ?? -1) || a.result!.answers.reduce((n, x) => n + x.ms, 0) - b.result!.answers.reduce((n, x) => n + x.ms, 0))
    const rows = entries.map(({ run, result }) => {
      const g = graded.get(run.key)!
      const t = timing([result!])
      const a = result!.answers[0]
      const flags = [result!.error && 'error', a?.timedOut && 'time limit', a?.truncated && 'cut off', g.unjudged && 'not judged yet'].filter(Boolean).join(', ')
      return `<tr class="mode-${run.mode}" data-model="${esc(run.model)}"><th scope="row" data-v="${esc(runLabel(run))}"><a href="#${answerId(test, run)}">${esc(runLabel(run))}</a>${flags ? `<small>${flags}</small>` : ''}</th>
${test.rated ? `<td class="r" data-v="-1" data-rating="${esc(ratingKey(test, run))}">–</td>` : scoreCell(g.score)}
<td class="r" data-v="${t.total}">${duration(t.total)}</td><td class="r" data-v="${t.before}">${duration(t.before)}</td>
<td class="r" data-v="${a?.outputTokens ?? -1}">${a?.outputTokens?.toLocaleString('en-US') ?? '–'}</td><td class="r" data-v="${t.tokensPerSecond ?? -1}">${t.tokensPerSecond?.toFixed(1) ?? '–'}</td></tr>`
    })
    return `<h3 id="test-${test.id}">${esc(test.title)}</h3>
<details class="prompt"><summary>The prompt</summary><pre>${esc(test.prompt)}</pre></details>
<div class="scroll"><table class="sortable compact"><thead><tr><th><button>Model</button></th><th${test.rated ? ' class="r"' : ''}><button>${test.rated ? 'Your rating' : 'Score'}</button></th><th class="r" aria-sort="ascending"><button>Time</button></th><th class="r"><button>Before answer</button></th><th class="r"><button>Tokens</button></th><th class="r"><button>Tokens/s</button></th></tr></thead>
<tbody>${rows.join('')}</tbody></table></div>
${entries.map(({ run, result }) => answerCard(test, run, result!, graded.get(run.key)!)).join('')}`
  }

  function answerCard(test: Test, run: Run, result: Result, g: ReturnType<typeof grade>) {
    const [first, ...more] = result.answers
    const t = timing([result])
    const parts: string[] = []
    if (result.error) parts.push(`<p class="note">The test could not run: ${esc(result.error)}</p>`)
    if (first?.timedOut) parts.push('<p class="note">Stopped at the time limit, so this answer is incomplete.</p>')
    if (first?.truncated) parts.push(`<p class="note">Stopped at the limit of ${data.options.num_predict?.toLocaleString('en-US')} tokens, reasoning included, so this answer is incomplete.</p>`)
    if (g.checks.length)
      parts.push(`<ul class="checks">${g.checks.map((c) => `<li class="${c.pass ? 'pass' : 'fail'}"><span class="mark" aria-hidden="true">${c.pass ? '✓' : '✗'}</span><span class="sr">${c.pass ? 'Passed:' : 'Failed:'}</span> ${esc(c.name)}${c.detail ? ` <span class="detail">(${esc(c.detail)})</span>` : ''}</li>`).join('')}</ul>`)
    if (result.code) {
      const { first: f, final, own, noTests } = result.code
      parts.push(`<p>Hidden tests: <b>${f.passed} of ${f.total}</b> pass on the first try${final ? `, <b>${final.passed} of ${final.total}</b> after it saw the failures` : ''}. ${noTests ? 'It wrote no tests of its own.' : own ? (own.total ? `Its own tests: ${own.passed} of ${own.total} pass.` : 'Its own tests could not run.') : ''}</p>
<details class="out"><summary>Output of the hidden tests${final ? ', first try' : ''}</summary><pre>${esc(f.output)}</pre></details>
${final ? `<details class="out"><summary>Output of the hidden tests, after the fix</summary><pre>${esc(final.output)}</pre></details>` : ''}
${own ? `<details class="out"><summary>Output of its own tests</summary><pre>${esc(own.output)}</pre></details>` : ''}`)
    }
    if (result.judge && test.judge) {
      const j = result.judge
      const stale = j.version !== judgeVersion(test.judge, j.model)
      parts.push(j.error ? `<p class="note">${esc(j.error)}</p>` : `<div class="judge"><p><b>Judge (${esc(j.model)}${j.model === run.model ? ', grading itself' : ''}):</b> ${Object.entries(j.scores).map(([k, v]) => `${esc(k)} ${v}/5`).join(' · ')}${stale ? ' <span class="detail">(judged with an older rubric)</span>' : ''}</p><p>${esc(j.reasons)}</p></div>`)
    }
    if (test.rated)
      parts.push(`<div class="rate" data-rating="${esc(ratingKey(test, run))}" role="group" aria-label="Your rating of this translation">Your rating: ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-pressed="false">${n}</button>`).join('')}<button type="button" class="clear" data-n="0">Clear</button></div>`)
    if (first?.thinking.trim()) parts.push(`<details class="thinking"><summary>Reasoning before the answer (${words(first.thinking).toLocaleString('en-US')} words)</summary><div>${esc(first.thinking.trim())}</div></details>`)
    parts.push(`<div class="md">${first?.content.trim() ? markdown(first.content) : '<p class="note">No answer.</p>'}</div>`)
    for (const next of more)
      parts.push(`<details class="fix"><summary>Its fix after seeing the failing tests (${duration(next.ms)})</summary>${next.thinking.trim() ? `<details class="thinking"><summary>Reasoning (${words(next.thinking).toLocaleString('en-US')} words)</summary><div>${esc(next.thinking.trim())}</div></details>` : ''}<div class="md">${next.content.trim() ? markdown(next.content) : '<p class="note">No answer.</p>'}</div></details>`)
    const scoreText = test.rated ? '' : g.score === undefined ? '' : `${pct(g.score)} · `
    return `<details class="answer mode-${run.mode}" data-model="${esc(run.model)}" id="${answerId(test, run)}">
<summary><span class="name">${esc(runLabel(run))}</span><span class="facts">${scoreText}${duration(t.total)}${t.tokensPerSecond ? ` · ${t.tokensPerSecond.toFixed(1)} tok/s` : ''}</span></summary>
<div class="body">${parts.join('\n')}</div></details>`
  }

  const modesPresent = (['none', 'off', 'on'] as Mode[]).filter((m) => runs.some((r) => r.mode === m))

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Which Ollama model for which job</title>
<style>
.viz-root { color-scheme: light; --bg:#fff; --plane:#f9f9f9; --soft:#f3f3f3; --ink:#191919; --ink2:#666; --line:#e7e7e7; --axis:#c2c2c2;
  --s1:#257de0; --s2:#f47230; --s3:#00b894; --meter:#257de0; --track:#cce3fd; --good:#006c10; --bad:#dc3c3d; }
@media (prefers-color-scheme: dark) { .viz-root { color-scheme: dark; --bg:#191919; --plane:#0b0b0b; --soft:#242424; --ink:#efefef; --ink2:#9c9c9c; --line:#303030; --axis:#474747;
  --s1:#338ced; --s2:#e76624; --s3:#00a888; --meter:#338ced; --track:#0e3d7e; --good:#53c556; --bad:#eb6263; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1240px; margin: 0 auto; padding: 40px 20px 80px; }
h1 { font-size: 26px; line-height: 1.25; margin: 0 0 8px; }
h2 { font-size: 20px; margin: 48px 0 12px; }
h3 { font-size: 16px; margin: 32px 0 8px; }
p { margin: 0 0 12px; max-width: 76ch; }
a { color: inherit; text-underline-offset: 3px; text-decoration-color: var(--ink2); }
:focus-visible { outline: 2px solid var(--s1); outline-offset: 2px; }
.sub, .detail, small { color: var(--ink2); }
.note { background: var(--soft); border-radius: 8px; padding: 8px 12px; }
.scroll { overflow-x: auto; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.filters { position: sticky; top: 0; z-index: 5; background: var(--bg); display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.filters label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.filters input[type=search] { font: inherit; padding: 4px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--ink); min-width: 220px; }
.key { display: inline-block; width: 10px; height: 10px; border-radius: 50%; }
.key-none { background: var(--s1); } .key-off { background: var(--s2); } .key-on { background: var(--s3); }
.button { font: inherit; font-size: 13px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 4px 12px; cursor: pointer; }
.button:hover { background: var(--soft); }
.picks { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.pick { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
.pick h3 { margin: 0 0 6px; font-size: 14px; color: var(--ink2); font-weight: 500; }
.pick p { margin: 2px 0; display: flex; flex-wrap: wrap; gap: 0 8px; align-items: baseline; }
.pick .what { font-size: 12px; color: var(--ink2); min-width: 100%; }
.pick a { font-weight: 600; }
.facts { color: var(--ink2); font-size: 13px; font-variant-numeric: tabular-nums; }
table { border-collapse: collapse; font-size: 14px; }
.sortable { width: 100%; }
.sortable th, .sortable td { padding: 7px 12px 7px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; }
.sortable thead th { vertical-align: bottom; }
.sortable thead button { all: unset; cursor: pointer; font-size: 13px; color: var(--ink2); font-weight: 500; white-space: nowrap; }
.sortable thead button:hover, .sortable [aria-sort] button { color: var(--ink); }
.sortable thead button:focus-visible { outline: 2px solid var(--s1); outline-offset: 2px; }
.sortable [aria-sort=ascending] button::after { content: " ↑"; } .sortable [aria-sort=descending] button::after { content: " ↓"; }
.sortable tbody th { font-weight: 600; white-space: nowrap; }
.sortable small { display: block; font-weight: 400; font-size: 12px; }
.sortable .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
#overview { min-width: 980px; }
#overview th, #overview td { padding-right: 10px; }
.compact { max-width: 760px; }
.cell { display: flex; align-items: center; gap: 8px; }
.num { width: 26px; text-align: right; font-variant-numeric: tabular-nums; }
.meter { display: block; width: 36px; height: 6px; border-radius: 3px; background: var(--track); overflow: hidden; }
.meter i { display: block; height: 100%; background: var(--meter); border-radius: 3px; }
.chart { width: 100%; max-width: 760px; height: auto; display: block; }
.chart .grid { stroke: var(--line); stroke-width: 1; } .chart .axis { stroke: var(--axis); stroke-width: 1; }
.chart .tick { fill: var(--ink2); font-size: 12px; font-variant-numeric: tabular-nums; }
.chart .dot { stroke: var(--bg); stroke-width: 2; cursor: default; }
.chart .dot.mode-none { fill: var(--s1); } .chart .dot.mode-off { fill: var(--s2); } .chart .dot.mode-on { fill: var(--s3); }
.chart .dot:hover, .chart .dot:focus { r: 7; }
.chart .dlabel { fill: var(--ink); font-size: 12px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 13px; color: var(--ink2); margin: 4px 0 10px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; }
.legend i.key { border-radius: 50%; }
.times { max-width: 900px; }
.trow { display: grid; grid-template-columns: minmax(160px, 260px) 1fr 80px; gap: 12px; align-items: center; height: 26px; font-size: 13px; }
.tname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.track { display: flex; gap: 2px; height: 14px; }
.track i { display: block; height: 100%; min-width: 1px; }
.track i:last-child { border-radius: 0 4px 4px 0; }
.before { background: var(--s2); } .writing { background: var(--s1); }
.tval { font-variant-numeric: tabular-nums; color: var(--ink2); }
.prompt pre, .out pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--soft); border-radius: 8px; padding: 12px; font: 13px/1.45 ui-monospace, Consolas, monospace; max-height: 420px; overflow-y: auto; }
.prompt summary, .out summary, .thinking summary, .fix > summary { cursor: pointer; color: var(--ink2); font-size: 14px; }
.prompt { margin-bottom: 10px; }
.answer { border: 1px solid var(--line); border-radius: 10px; margin: 8px 0; scroll-margin-top: 60px; }
.answer > summary { display: flex; flex-wrap: wrap; gap: 2px 16px; justify-content: space-between; padding: 10px 16px; cursor: pointer; border-radius: 10px; list-style: none; }
.answer > summary::-webkit-details-marker { display: none; }
.answer > summary:hover { background: var(--soft); }
.name { font-weight: 600; } .name::before { content: "▸"; display: inline-block; width: 18px; color: var(--ink2); }
.answer[open] > summary .name::before { content: "▾"; }
.body { padding: 4px 16px 16px 34px; }
.checks { list-style: none; padding: 0; margin: 0 0 12px; font-size: 14px; }
.checks li { margin: 2px 0; }
.checks .mark { display: inline-block; width: 18px; font-weight: 700; }
.checks .pass .mark { color: var(--good); } .checks .fail .mark { color: var(--bad); }
.judge { border-left: 3px solid var(--line); padding-left: 12px; margin-bottom: 12px; font-size: 14px; }
.judge p { margin-bottom: 4px; }
.rate { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 12px; font-size: 14px; }
.rate button { font: inherit; min-width: 32px; padding: 2px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); cursor: pointer; }
.rate button[aria-pressed=true] { background: var(--s1); border-color: var(--s1); color: #fff; }
.rate .clear { color: var(--ink2); }
.thinking { margin-bottom: 14px; }
.thinking div { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow-y: auto; background: var(--soft); border-radius: 8px; padding: 12px; margin-top: 8px; color: var(--ink2); font-size: 13px; }
.fix { margin-top: 14px; border-top: 1px solid var(--line); padding-top: 10px; }
.md { max-width: 80ch; overflow-wrap: anywhere; }
.md h1, .md h2, .md h3, .md h4 { font-size: 16px; line-height: 1.35; margin: 20px 0 6px; }
.md > :first-child { margin-top: 0; }
.md ul, .md ol { padding-left: 22px; margin: 0 0 12px; } .md li { margin: 3px 0; }
.md table th, .md table td { border: 1px solid var(--line); padding: 5px 10px; text-align: left; vertical-align: top; }
.md pre { background: var(--soft); border-radius: 8px; padding: 12px; overflow-x: auto; line-height: 1.4; } .md code { font: 13px ui-monospace, Consolas, monospace; }
.md blockquote { margin: 0 0 12px; padding-left: 14px; border-left: 3px solid var(--line); }
.method { margin-top: 48px; color: var(--ink2); font-size: 14px; } .method h2 { color: var(--ink); } .method li { max-width: 80ch; margin: 4px 0; }
#tip { position: fixed; pointer-events: none; background: var(--ink); color: var(--bg); font-size: 13px; padding: 6px 10px; border-radius: 6px; max-width: 320px; display: none; z-index: 10; }
.hide-none .mode-none, .hide-off .mode-off, .hide-on .mode-on, .filtered { display: none !important; }
@media (max-width: 600px) { .body { padding-left: 16px; } .trow { grid-template-columns: 120px 1fr 64px; } }
</style>
</head>
<body class="viz-root">
<main>
<h1>Which Ollama model for which job</h1>
<p class="sub">${modelCount} models, ${TESTS.length} tests. Measured ${esc(when)}${data.ollamaVersion ? `, Ollama ${esc(data.ollamaVersion)}` : ''}, one model at a time${data.judge ? `. Open answers judged by ${esc(data.judge)}` : ''}.</p>
<p>Scores run from 0 to 100. Models that can reason ran twice, with reasoning off and on. Translations have no automatic score: rate them yourself below, and the table shows your average.</p>

<div class="filters" role="group" aria-label="Filter">
${modesPresent.map((m) => `<label><input type="checkbox" checked data-mode="${m}"><span class="key key-${m}"></span>${MODE_NAME[m]}</label>`).join('')}
<input type="search" id="search" placeholder="Filter by model name" aria-label="Filter by model name">
</div>

<h2>Which model for which job</h2>
<p>For each kind of work: the best result, and the quickest one within 10 points of it. Times are for that kind of work only.</p>
<div class="picks">${picks || '<p class="note">Nothing measured yet.</p>'}</div>

<h2>All models</h2>
<div class="scroll"><table id="overview" class="sortable">
<thead><tr><th><button>Model</button></th><th><button>Reasoning</button></th><th aria-sort="descending"><button>Overall</button></th>${SCORED.map((c) => `<th><button>${SHORT[c]}</button></th>`).join('')}<th class="r"><button>Translation</button><small>your rating</small></th><th class="r"><button>Agent</button><small>tasks</small></th><th class="r"><button>Time</button><small>all tests</small></th><th class="r"><button>Tokens/s</button></th><th class="r"><button>Size</button></th></tr></thead>
<tbody>${overviewRows.join('')}</tbody>
</table></div>
${data.leftOut?.length ? `<p class="sub" style="margin-top:10px">Left out, as they can't chat: ${data.leftOut.map(esc).join(', ')}.</p>` : ''}

<h2>Score against time</h2>
<p>Up is better, left is quicker. Labelled are the runs that no quicker run beats.</p>
<div class="legend">${modesPresent.map((m) => `<span><i class="key key-${m}"></i>${MODE_NAME[m]}</span>`).join('')}</div>
${scatter}

<h2>Where the time goes</h2>
<p>Time for all tests. Most models that reason spend much of it before the answer begins.</p>
<div class="legend"><span><i class="before"></i>Before the answer began, mostly reasoning</span><span><i class="writing"></i>Writing the answer</span></div>
<div class="times">${timeRows.join('')}</div>

${sections.join('\n')}

<section class="method"><h2>How this was measured</h2><ul>
<li>Every model got the same prompts, one model at a time, with a context of ${data.options.num_ctx?.toLocaleString('en-US')} tokens, at most ${data.options.num_predict?.toLocaleString('en-US')} tokens per answer (reasoning included), at most 12 minutes per answer, and otherwise its own settings. Before the tests it was loaded and wrote a few words, so loading isn't counted.</li>
<li>Reasoning off means Ollama's think switch was off. gpt-oss can't turn reasoning off, so there it means low, and on means medium.</li>
<li>Coding: the code ran in a sealed container without network, against hidden tests. A model that failed some saw their output once and could fix its code. Score: half for the first try, half after the fix, so right at once counts fully. Its own tests are shown, but don't count.</li>
<li>Quiz, puzzles and instructions are scored by code: the share of answers or rules it got right.</li>
<li>The explanation and the essay: half the share of rules met (length, format, key points), half the judge's grade. The judge saw the task, a rubric and the answer, not which model wrote it, and gave 1 to 5 per criterion. A local model as judge can be biased, especially towards its own answers, which are marked.</li>
<li>Overall is the mean of ${SCORED.map((c) => CATEGORIES[c].toLowerCase()).join(', ')}, once all are measured. Agent tasks come from npm run agent:check, which ran with reasoning low or off.</li>
<li>Time is from sending the prompt to the last token, for all answers of a test. Tokens/s is the speed Ollama reports while writing. "On GPU" is the share of the model in graphics memory; the rest runs on the processor, which is slower.</li>
</ul></section>
</main>
<div id="tip" role="tooltip"></div>
<script>
const builtInRatings = ${JSON.stringify(ratings).replace(/</g, '\\u003c')}
const translationKeys = ${JSON.stringify(translationKeys).replace(/</g, '\\u003c')}
const STORE = 'ollama-bench-ratings'
const ratings = { ...builtInRatings, ...JSON.parse(localStorage.getItem(STORE) || '{}') }
const saveRatings = () => localStorage.setItem(STORE, JSON.stringify(ratings))

function showRatings() {
  document.querySelectorAll('.rate').forEach((group) => group.querySelectorAll('button[data-n]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === ratings[group.dataset.rating]))))
  document.querySelectorAll('td[data-rating]').forEach((td) => { const n = ratings[td.dataset.rating]; td.textContent = n ? n + ' of 5' : '–'; td.dataset.v = n || -1 })
  document.querySelectorAll('td[data-rating-run]').forEach((td) => {
    const given = (translationKeys[td.dataset.ratingRun] || []).map((k) => ratings[k]).filter(Boolean)
    const avg = given.length ? given.reduce((a, b) => a + b, 0) / given.length : 0
    td.textContent = given.length ? avg.toFixed(1) + (given.length < 3 ? ' (' + given.length + ' of 3)' : '') : '–'
    td.dataset.v = avg || -1
  })
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.rate button')
  if (!b) return
  const key = b.closest('.rate').dataset.rating
  if (b.dataset.n === '0') delete ratings[key]; else ratings[key] = Number(b.dataset.n)
  saveRatings(); showRatings()
})
const exportButton = document.createElement('button')
exportButton.className = 'button'; exportButton.textContent = 'Save my ratings to a file'
exportButton.addEventListener('click', () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(ratings, null, 1)], { type: 'application/json' }))
  a.download = 'suite-ratings.json'; a.click()
})
document.querySelector('.filters').append(exportButton)
showRatings()

document.querySelectorAll('table.sortable').forEach((table) => {
  const heads = [...table.querySelectorAll('thead th')]
  const tbody = table.querySelector('tbody')
  heads.forEach((th, i) => th.querySelector('button').addEventListener('click', () => {
    const was = th.getAttribute('aria-sort')
    const text = i === 0 || (table.id === 'overview' && i === 1)
    const dir = was ? (was === 'ascending' ? -1 : 1) : text ? 1 : -1
    heads.forEach((o) => o.removeAttribute('aria-sort'))
    th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending')
    const val = (tr) => tr.children[i].dataset.v
    tbody.append(...[...tbody.rows].sort((a, b) => dir * (text ? val(a).localeCompare(val(b)) : val(a) - val(b))))
  }))
})

document.querySelectorAll('.filters input[data-mode]').forEach((box) => box.addEventListener('change', () => document.body.classList.toggle('hide-' + box.dataset.mode, !box.checked)))
document.getElementById('search').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase()
  document.querySelectorAll('[data-model]').forEach((el) => el.classList.toggle('filtered', !!q && !el.dataset.model.toLowerCase().includes(q)))
})

const tip = document.getElementById('tip')
const showTip = (el, x, y) => { tip.textContent = el.dataset.tip; tip.style.display = 'block'; tip.style.left = Math.min(x + 14, innerWidth - tip.offsetWidth - 8) + 'px'; tip.style.top = (y + 14) + 'px' }
document.addEventListener('pointermove', (e) => { const el = e.target.closest('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); else tip.style.display = 'none' })
document.addEventListener('focusin', (e) => { const el = e.target.closest('[data-tip]'); if (el) { const r = el.getBoundingClientRect(); showTip(el, r.left, r.bottom) } })
document.addEventListener('focusout', () => { tip.style.display = 'none' })

const openTarget = () => { const el = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (el && el.tagName === 'DETAILS') { el.open = true; el.scrollIntoView() } }
addEventListener('hashchange', openTarget)
openTarget()
</script>
</body>
</html>
`
}

export async function writeReport(from = RESULTS, to = REPORT) {
  const data = JSON.parse(await fs.readFile(from, 'utf8')) as Data
  const agent = await fs.readFile(path.join(import.meta.dirname, '..', 'agent-results.json'), 'utf8').then(JSON.parse, () => undefined)
  const ratings = await fs.readFile(RATINGS, 'utf8').then(JSON.parse, () => ({}))
  await fs.writeFile(to, buildReport(data, { agent, ratings }))
  return to
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) console.log(await writeReport())
