// Builds report.html, a single file with no outside resources, from results.json.
//   node benchmark/report.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const dir = import.meta.dirname
const data = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'))
const ok = data.results.filter((r) => !r.error).sort((a, b) => a.totalMs - b.totalMs)
const failed = data.results.filter((r) => r.error)

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const id = (model) => 'm-' + model.replace(/[^a-z0-9]+/gi, '-')
const int = (n) => Math.round(n).toLocaleString('en-US')
const secs = (ms) => {
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  const whole = Math.round(s)
  return `${Math.floor(whole / 60)} min ${String(whole % 60).padStart(2, '0')} s`
}
const words = (s) => s.split(/\s+/).filter(Boolean).length
const cutOff = (r) => r.doneReason === 'length'
// Time until the answer itself starts. A model that never got that far spent all of it waiting or reasoning.
const before = (r) => r.firstAnswerMs ?? r.totalMs

// Some models write simple LaTeX. Plain characters are enough for what they use it for.
const SUB = '₀₁₂₃₄₅₆₇₈₉'
const plainMath = (text) =>
  text.replace(/\$([^$\n]*\\[^$\n]*)\$/g, (_, math) =>
    math
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\(right|long)arrow|\\to\b/g, '→')
      .replace(/_\{?(\d+)\}?/g, (_, n) => [...n].map((d) => SUB[d]).join('')),
  )
/** Markdown plugin: turns a literal <br> into a line break. Other HTML stays visible as text. */
const lineBreaks = () => (tree) => {
  const walk = (node) => {
    if (node.type === 'html' && /^<br\s*\/?>$/i.test(node.value)) node.type = 'break'
    node.children?.forEach(walk)
  }
  walk(tree)
}

const markdown = (text) =>
  renderToStaticMarkup(
    h(
      Markdown,
      {
        remarkPlugins: [remarkGfm, lineBreaks],
        components: {
          img: ({ alt }) => h('span', null, `[image: ${alt ?? ''}]`),
          table: ({ children }) => h('div', { className: 'scroll' }, h('table', null, children)),
        },
      },
      plainMath(text),
    ),
  )

const maxTotal = Math.max(...ok.map((r) => r.totalMs))
const maxSpeed = Math.max(...ok.map((r) => r.tokensPerSecond))
const pct = (n, max) => `${((n / max) * 100).toFixed(2)}%`

const row = (r) => `
<tr>
  <th scope="row" data-v="${esc(r.model)}"><a href="#${id(r.model)}">${esc(r.model)}</a><small>${esc(r.parameters)} · ${esc(r.quantization)}${cutOff(r) ? ' · <b>cut off</b>' : ''}</small></th>
  <td data-v="${r.totalMs}" title="${secs(before(r))} before the answer, ${secs(r.totalMs - before(r))} writing it">
    <div class="cell"><span class="num">${secs(r.totalMs)}</span><span class="track"><i class="wait" style="width:${pct(before(r), maxTotal)}"></i><i class="write" style="width:${pct(r.totalMs - before(r), maxTotal)}"></i></span></div>
  </td>
  <td data-v="${r.tokensPerSecond}">
    <div class="cell"><span class="num">${r.tokensPerSecond.toFixed(1)}</span><span class="track"><i class="write" style="width:${pct(r.tokensPerSecond, maxSpeed)}"></i></span></div>
  </td>
  <td class="r" data-v="${r.tokens}">${int(r.tokens)}</td>
  <td class="r" data-v="${words(r.answer)}">${int(words(r.answer))}</td>
  <td class="r" data-v="${r.loadMs}">${secs(r.loadMs)}</td>
  <td class="r" data-v="${r.gpuShare ?? -1}">${r.gpuShare == null ? '–' : Math.round(r.gpuShare * 100) + '%'}</td>
</tr>`

const answer = (r) => `
<details class="answer" id="${id(r.model)}">
  <summary><span class="name">${esc(r.model)}</span><span class="facts">${secs(r.totalMs)} · ${r.tokensPerSecond.toFixed(1)} tok/s · ${int(words(r.answer))} words</span></summary>
  <div class="body">
    ${cutOff(r) ? `<p class="note">Stopped at the ${int(data.options.num_predict)}-token limit, so this answer is incomplete.</p>` : ''}
    ${r.thinking ? `<details class="thinking"><summary>Reasoning before the answer (${int(words(r.thinking))} words)</summary><div>${esc(r.thinking.trim())}</div></details>` : ''}
    <div class="md">${r.answer.trim() ? markdown(r.answer) : '<p class="note">The model gave no answer.</p>'}</div>
  </div>
</details>`

// Base models continue a text instead of answering it, so they are not compared with the others in the summary.
const isBase = (r) => /-base\b/.test(r.model)
const tuned = ok.some((r) => !isBase(r)) ? ok.filter((r) => !isBase(r)) : ok
const bases = ok.filter((r) => !tuned.includes(r))
const quickest = tuned[0]
const speediest = tuned.reduce((a, b) => (b.tokensPerSecond > a.tokensPerSecond ? b : a))
const date = new Date(Math.max(...data.results.map((r) => Date.parse(r.measuredAt)))).toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ollama model comparison</title>
<style>
:root { color-scheme: light; --bg:#fff; --soft:#f5f5f5; --ink:#191919; --ink2:#666; --line:#e7e7e7; --write:#257de0; --wait:#b4b4b4; }
@media (prefers-color-scheme: dark) { :root { color-scheme: dark; --bg:#191919; --soft:#242424; --ink:#efefef; --ink2:#9c9c9c; --line:#303030; --write:#338ced; --wait:#6b6b6b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1080px; margin: 0 auto; padding: 40px 20px 80px; }
h1 { font-size: 26px; line-height: 1.25; margin: 0 0 8px; }
h2 { font-size: 19px; margin: 0; }
p { margin: 0 0 12px; max-width: 72ch; }
a { color: inherit; text-underline-offset: 3px; text-decoration-color: var(--ink2); }
:focus-visible { outline: 2px solid var(--write); outline-offset: 2px; }
.sub { color: var(--ink2); }
.bar { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; justify-content: space-between; margin: 36px 0 12px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 13px; color: var(--ink2); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; }
.scroll { overflow-x: auto; }
#results { width: 100%; border-collapse: collapse; font-size: 14px; min-width: 900px; }
#results th, #results td { padding: 8px 12px 8px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; }
#results thead th { vertical-align: bottom; }
#results thead button { all: unset; cursor: pointer; font-size: 13px; color: var(--ink2); font-weight: 500; white-space: nowrap; }
#results thead button:hover { color: var(--ink); }
#results thead button:focus-visible { outline: 2px solid var(--write); outline-offset: 2px; }
#results [aria-sort] button { color: var(--ink); }
#results [aria-sort=ascending] button::after { content: " ↑"; }
#results [aria-sort=descending] button::after { content: " ↓"; }
#results tbody th { font-weight: 600; white-space: nowrap; }
#results small { display: block; font-weight: 400; font-size: 12px; color: var(--ink2); }
#results .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.cell { display: flex; align-items: center; gap: 10px; }
.num { width: 84px; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td + td .num { width: 44px; }
.track { display: flex; gap: 2px; width: 150px; height: 12px; }
td + td .track { width: 110px; }
.track i { display: block; height: 100%; min-width: 1px; }
.track i:last-child { border-radius: 0 4px 4px 0; }
.wait { background: var(--wait); } .write { background: var(--write); }
.button { font: inherit; font-size: 13px; color: var(--ink); background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 5px 12px; cursor: pointer; }
.button:hover { background: var(--soft); }
.answer { border: 1px solid var(--line); border-radius: 10px; margin-bottom: 8px; scroll-margin-top: 12px; }
.answer > summary { display: flex; flex-wrap: wrap; gap: 2px 16px; justify-content: space-between; padding: 12px 16px; cursor: pointer; border-radius: 10px; }
.answer > summary::-webkit-details-marker { display: none; }
.answer > summary:hover { background: var(--soft); }
.name { font-weight: 600; } .name::before { content: "▸"; display: inline-block; width: 18px; color: var(--ink2); }
.answer[open] > summary .name::before { content: "▾"; }
.facts { color: var(--ink2); font-size: 13px; font-variant-numeric: tabular-nums; }
.body { padding: 4px 16px 16px 34px; }
.note { background: var(--soft); border-radius: 8px; padding: 8px 12px; }
.thinking { margin-bottom: 16px; color: var(--ink2); font-size: 13px; }
.thinking summary { cursor: pointer; }
.thinking div { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 360px; overflow-y: auto; background: var(--soft); border-radius: 8px; padding: 12px; margin-top: 8px; }
.md { max-width: 78ch; overflow-wrap: anywhere; }
.md h1, .md h2, .md h3, .md h4 { font-size: 16px; line-height: 1.35; margin: 22px 0 6px; } .md h1 { font-size: 19px; } .md h2 { font-size: 17px; }
.md > :first-child { margin-top: 0; }
.md ul, .md ol { padding-left: 22px; margin: 0 0 12px; } .md li { margin: 3px 0; } .md li p { margin-bottom: 4px; }
.md hr { border: 0; border-top: 1px solid var(--line); margin: 20px 0; }
.md table { border-collapse: collapse; font-size: 14px; margin-bottom: 14px; overflow-wrap: normal; }
.md th, .md td { border: 1px solid var(--line); padding: 5px 10px; text-align: left; vertical-align: top; }
.md pre { background: var(--soft); border-radius: 8px; padding: 12px; overflow-x: auto; line-height: 1.35; } .md code { font: 13px ui-monospace, Consolas, monospace; }
.md blockquote { margin: 0 0 12px; padding-left: 14px; border-left: 3px solid var(--line); }
.method { margin-top: 40px; color: var(--ink2); font-size: 14px; } .method h2 { color: var(--ink); margin-bottom: 8px; } .method li { max-width: 72ch; margin: 4px 0; } .method ul { padding-left: 20px; }
@media (max-width: 600px) { .body { padding-left: 16px; } }
</style>
</head>
<body>
<main>
<h1>${ok.length} Ollama models answer “${esc(data.question)}”</h1>
<p class="sub">Measured on ${date}, Ollama ${esc(data.ollamaVersion)}, one model at a time.</p>
<p>${esc(quickest.model)} finished first, in ${secs(quickest.totalMs)}. ${speediest === quickest ? 'It also' : esc(speediest.model)} generated text fastest, at ${speediest.tokensPerSecond.toFixed(1)} tokens per second.${bases.map((r) => ` ${esc(r.model)} took only ${secs(r.totalMs)}, but it is a base model: it continues the question as text rather than answering it like a chat model.`).join('')}</p>
<p>Response time depends on how much a model writes as well as on its speed.</p>

<div class="bar"><h2>Speed</h2>
<div class="legend"><span><i class="wait"></i>Before the answer starts (mostly reasoning)</span><span><i class="write"></i>Writing the answer</span></div></div>
<div class="scroll"><table id="results">
<thead><tr>
<th><button>Model</button></th><th aria-sort="ascending"><button>Response time</button></th><th><button>Tokens/s</button></th><th class="r"><button>Tokens</button></th><th class="r"><button>Words in answer</button></th><th class="r"><button>Load time</button></th><th class="r"><button>On GPU</button></th>
</tr></thead>
<tbody>${ok.map(row).join('')}</tbody>
</table></div>
${failed.length ? `<p class="note" style="margin-top:12px">No result: ${failed.map((r) => `${esc(r.model)} (${esc(r.error)})`).join(', ')}</p>` : ''}

<div class="bar"><h2>Answers</h2><button class="button" id="toggle">Open all</button></div>
${ok.map(answer).join('')}

<section class="method"><h2>How this was measured</h2><ul>
<li>Response time runs from sending the question to the last token. The model was already loaded and had generated a few words to warm up, so loading is listed separately.</li>
<li>Tokens/s is the generation speed Ollama reports. Tokens include reasoning; words count only the answer.</li>
<li>Each model was asked once, with a context of ${int(data.options.num_ctx)} tokens, a limit of ${int(data.options.num_predict)} generated tokens and otherwise its own default settings. Models that can reason did so if that is their default.</li>
<li>“On GPU” is the share of the model held in graphics memory, as Ollama reports it. The rest runs on the processor, which is slower. A larger context leaves less room for the model, so these speeds depend on the context size.</li>
${(data.notes ?? []).map((n) => `<li>${esc(n)}</li>`).join('')}
${data.skipped.length ? `<li>Left out because they only produce embeddings and can't answer: ${data.skipped.map(esc).join(', ')}.</li>` : ''}
</ul></section>
</main>
<script>
const heads = [...document.querySelectorAll('#results thead th')]
const tbody = document.querySelector('#results tbody')
heads.forEach((th, i) => th.querySelector('button').addEventListener('click', () => {
  const was = th.getAttribute('aria-sort')
  const dir = was ? (was === 'ascending' ? -1 : 1) : (i === 2 ? -1 : 1)
  heads.forEach((o) => o.removeAttribute('aria-sort'))
  th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending')
  const val = (tr) => tr.children[i].dataset.v
  const rows = [...tbody.rows].sort((a, b) => dir * (i === 0 ? val(a).localeCompare(val(b)) : val(a) - val(b)))
  tbody.append(...rows)
}))
const answers = [...document.querySelectorAll('.answer')]
const toggle = document.getElementById('toggle')
const label = () => { toggle.textContent = answers.every((d) => d.open) ? 'Close all' : 'Open all' }
toggle.addEventListener('click', () => { const open = !answers.every((d) => d.open); answers.forEach((d) => { d.open = open }) })
answers.forEach((d) => d.addEventListener('toggle', label))
const openTarget = () => { const el = document.getElementById(location.hash.slice(1)); if (el) { el.open = true; el.scrollIntoView() } }
addEventListener('hashchange', openTarget)
document.querySelectorAll('#results a').forEach((a) => a.addEventListener('click', () => setTimeout(openTarget)))
openTarget()
</script>
</body>
</html>
`
const out = path.join(dir, 'report.html')
fs.writeFileSync(out, html)
console.log(`${out} (${ok.length} models, ${Math.round(html.length / 1024)} KB)`)
