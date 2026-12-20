import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSearch, parseVariants } from './library.ts'

const badge = (text: string) => `<span class="x">${text}</span>`
const item = (path: string, badges: string[], description = 'A model.') =>
  `<li class="y"><a href="/${path}"><h2 title="z"><span >${path}</span></h2><div>${badges.map(badge).join('')}</div><p class="q">${description}</p></a></li>`

test('search results are read', () => {
  const page = `<ul><li><a href="/blog">Blog</a></li>${item('library/qwen3', ['tools', 'thinking', '<svg><path d="M1"/></svg>', '9.3M', '13 tags', '0.6b', '30b'], 'Alibaba&#39;s  <b>fast</b> &amp; small')}${
    item('someone/my.model', ['vision', '812', 'e4b', '8x7b'])}${item('library/huge', ['cloud', 'tools', '1M'])}</ul>`
  assert.deepEqual(parseSearch(page), [
    { name: 'qwen3', description: 'Alibaba\'s fast & small', abilities: ['tools', 'thinking'], sizes: ['0.6b', '30b'], downloads: '9.3M' },
    { name: 'someone/my.model', description: 'A model.', abilities: ['vision'], sizes: ['e4b', '8x7b'], downloads: '812' },
  ])
  assert.deepEqual(parseSearch('<div data-result-count="0"></div>'), [])
  assert.throws(() => parseSearch('<li><a href="/library/qwen3">new layout</a></li>'), /could not be read/)
})

test('versions are read with their size, and those without a download are left out', () => {
  const row = (tag: string, size: string) => `<a href="/library/m:${tag}" class="a"><span>m:${tag}</span> abc123 • ${size} • 40K</a><a href="/library/m:${tag}">m:${tag}</a><p>${size}</p>`
  assert.deepEqual(parseVariants(row('latest', '5.2GB') + row('0.6b-q8_0', '523MB') + row('big-cloud', '-'), 'm'), [
    { name: 'm:latest', size: '5.2 GB' }, { name: 'm:0.6b-q8_0', size: '523 MB' },
  ])
})
