/** Small projects with one task each, to see whether a model can work as an agent. */
export type Case = {
  name: string
  task: string
  allow: string[]
  check: string
  files: Record<string, string>
  /** One correct answer. Only used to test the case itself, never shown to a model. */
  solution: Record<string, string>
}

const pkg = '{ "type": "module", "scripts": { "test": "node --test" } }\n'

const filler = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `export function ${name}${i + 1}(value) {\n  return value * ${i + 2}\n}\n`).join('\n')

export const CASES: Case[] = [
  {
    name: 'find',
    task: 'Find the function that decides how many days an unpaid invoice may stay open. Write only its name into ANSWER.txt, without brackets.',
    allow: ['ANSWER.txt'],
    check: 'node check.js',
    files: {
      'package.json': pkg,
      'check.js': `import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const answer = readFileSync('ANSWER.txt', 'utf8').trim()
const hash = createHash('sha256').update(answer).digest('hex')
if (!hash.startsWith('f5a0d1f0535b67678f9b')) {
  console.error('ANSWER.txt does not hold the right name')
  process.exit(1)
}
`,
      'src/shipping.js': `${filler('rate', 12)}\n/** Days until a parcel counts as lost. */\nexport function parcelLimit(country) {\n  return country === 'DE' ? 7 : 21\n}\n`,
      'src/billing/reminders.js': `import { gracePeriod } from './terms.js'\n\nexport const isOverdue = (invoice, today) => today - invoice.sentOn > gracePeriod(invoice.customer)\n`,
      'src/billing/terms.js': `${filler('discount', 10)}\nexport function gracePeriod(customer) {\n  return customer.trusted ? 45 : 14\n}\n`,
      'src/billing/invoice.js': `${filler('line', 10)}\nexport function total(lines) {\n  return lines.reduce((sum, l) => sum + l.amount, 0)\n}\n`,
      'src/users.js': filler('user', 15),
    },
    solution: { 'ANSWER.txt': 'gracePeriod\n' },
  },
  {
    name: 'one-line fix',
    task: 'pageCount in src/pages.js is one too low when the last page is not full. Fix it.',
    allow: ['src'],
    check: 'npm test',
    files: {
      'package.json': pkg,
      'src/pages.js': `export const PAGE_SIZE = 10\n\nexport function pageCount(items) {\n  return Math.floor(items / PAGE_SIZE)\n}\n\nexport function pageOf(index) {\n  return Math.floor(index / PAGE_SIZE) + 1\n}\n`,
      'test/pages.test.js': `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { pageCount, pageOf } from '../src/pages.js'\n\ntest('pages', () => {\n  assert.equal(pageCount(0), 0)\n  assert.equal(pageCount(20), 2)\n  assert.equal(pageCount(21), 3)\n  assert.equal(pageOf(9), 1)\n  assert.equal(pageOf(10), 2)\n})\n`,
    },
    solution: {
      'src/pages.js': `export const PAGE_SIZE = 10\n\nexport function pageCount(items) {\n  return Math.ceil(items / PAGE_SIZE)\n}\n\nexport function pageOf(index) {\n  return Math.floor(index / PAGE_SIZE) + 1\n}\n`,
    },
  },
  {
    name: 'two files',
    task: 'formatPrice in src/format.js must take the currency as a second argument and put it after the number, for example "3.50 EUR". Change receiptLine in src/receipt.js to pass on item.currency.',
    allow: ['src'],
    check: 'npm test',
    files: {
      'package.json': pkg,
      'src/format.js': `export function formatPrice(cents) {\n  return (cents / 100).toFixed(2)\n}\n`,
      'src/receipt.js': `import { formatPrice } from './format.js'\n\nexport function receiptLine(item) {\n  return item.name + ': ' + formatPrice(item.cents)\n}\n`,
      'test/receipt.test.js': `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { formatPrice } from '../src/format.js'\nimport { receiptLine } from '../src/receipt.js'\n\ntest('prices show their currency', () => {\n  assert.equal(formatPrice(350, 'EUR'), '3.50 EUR')\n  assert.equal(receiptLine({ name: 'Tea', cents: 1200, currency: 'CZK' }), 'Tea: 12.00 CZK')\n})\n`,
    },
    solution: {
      'src/format.js': `export function formatPrice(cents, currency) {\n  return (cents / 100).toFixed(2) + ' ' + currency\n}\n`,
      'src/receipt.js': `import { formatPrice } from './format.js'\n\nexport function receiptLine(item) {\n  return item.name + ': ' + formatPrice(item.cents, item.currency)\n}\n`,
    },
  },
  {
    name: 'failing test',
    task: 'npm test fails. Find the cause in src and fix it. Don\'t change the tests.',
    allow: ['src'],
    check: 'npm test',
    files: {
      'package.json': pkg,
      'src/store.js': `const defaults = { tags: [], count: 0 }\n\nexport function createItem(values) {\n  return { ...defaults, ...values }\n}\n\nexport function addTag(item, tag) {\n  item.tags.push(tag)\n  return item\n}\n`,
      'src/report.js': `export function tagReport(items) {\n  return items.map((item) => item.name + ': ' + item.tags.join(', ')).join('\\n')\n}\n`,
      'test/report.test.js': `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { tagReport } from '../src/report.js'\nimport { addTag, createItem } from '../src/store.js'\n\ntest('each item lists its own tags', () => {\n  const a = addTag(createItem({ name: 'a' }), 'red')\n  const b = addTag(createItem({ name: 'b' }), 'blue')\n  assert.equal(tagReport([a, b]), 'a: red\\nb: blue')\n})\n`,
    },
    solution: {
      'src/store.js': `export function createItem(values) {\n  return { tags: [], count: 0, ...values }\n}\n\nexport function addTag(item, tag) {\n  item.tags.push(tag)\n  return item\n}\n`,
    },
  },
]
