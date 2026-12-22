// The tests every model gets. Changing a prompt makes the runner measure that test again for every model, as the
// results would no longer compare.
import { check, type Check, numberedAnswers, readJson, sentences, words } from './grade.ts'

export const CATEGORIES = {
  coding: 'Coding',
  knowledge: 'Knowledge',
  reasoning: 'Reasoning',
  writing: 'Writing',
  instructions: 'Following instructions',
  translation: 'Translation',
} as const
export type Category = keyof typeof CATEGORIES

export type CodeSpec = {
  /** File names the answer's two code blocks are saved as. */
  module: string
  tests: string
  /** Tests the model doesn't see, run with python -m unittest. */
  hidden: string
  hiddenCount: number
  /** A correct solution, so the hidden tests can be tested themselves. Never sent to a model. */
  reference: string
}

export type JudgeSpec = {
  criteria: { name: string; question: string }[]
  /** What a good answer contains, for the judge. */
  reference?: string
}

export type Test = {
  id: string
  category: Category
  title: string
  prompt: string
  checks?: (answer: string) => Check[]
  code?: CodeSpec
  judge?: JudgeSpec
  /** Scored by you, in the page. */
  rated?: boolean
}

// --- Coding ---------------------------------------------------------------------------------------------------

const TOP_WORDS_HIDDEN = `import unittest
from top_words import top_words


class Hidden(unittest.TestCase):
    def test_most_frequent(self):
        self.assertEqual(top_words("the cat and the hat", 1), [("the", 2)])

    def test_case(self):
        self.assertEqual(top_words("Dog dog DOG cat", 2), [("dog", 3), ("cat", 1)])

    def test_ties_alphabetical(self):
        self.assertEqual(top_words("b a c b a c d", 3), [("a", 2), ("b", 2), ("c", 2)])

    def test_apostrophes(self):
        self.assertEqual(top_words("don't stop, don't 'quote' it's", 4), [("don't", 2), ("it's", 1), ("quote", 1), ("stop", 1)])

    def test_digits_separate(self):
        self.assertEqual(top_words("abc123abc 42 x9", 5), [("abc", 2), ("x", 1)])

    def test_other_alphabets(self):
        self.assertEqual(top_words("Kůň kůň STRAßE", 2), [("kůň", 2), ("straße", 1)])

    def test_n_limits(self):
        self.assertEqual(top_words("a b", 0), [])
        self.assertEqual(top_words("a b", -1), [])
        self.assertEqual(top_words("a b", 10), [("a", 1), ("b", 1)])

    def test_no_words(self):
        self.assertEqual(top_words("", 3), [])
        self.assertEqual(top_words("!!! ... 123", 3), [])


if __name__ == "__main__":
    unittest.main()
`

const TOP_WORDS_REFERENCE = `import re
from collections import Counter

WORD = re.compile(r"[^\\W\\d_]+(?:'[^\\W\\d_]+)*")


def top_words(text, n):
    if n <= 0:
        return []
    counts = Counter(m.group(0).lower() for m in WORD.finditer(text))
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:n]
`

const CSVSTATS_HIDDEN = `import os
import subprocess
import sys
import tempfile
import unittest


def run(content=None, path=None):
    if content is not None:
        handle, path = tempfile.mkstemp(suffix=".csv")
        with os.fdopen(handle, "w", encoding="utf-8", newline="") as f:
            f.write(content)
    done = subprocess.run([sys.executable, "csvstats.py", path], capture_output=True, text=True, timeout=30)
    lines = [line.rstrip() for line in done.stdout.strip().splitlines()]
    return done.returncode, lines, done.stderr


class Hidden(unittest.TestCase):
    def test_numbers(self):
        self.assertEqual(run("a,b\\n1,2\\n3,4\\n")[1], ["a min=1.00 max=3.00 mean=2.00", "b min=2.00 max=4.00 mean=3.00"])

    def test_text_column_skipped(self):
        self.assertEqual(run("name,age\\nAnn,30\\nBob,40\\n")[1], ["age min=30.00 max=40.00 mean=35.00"])

    def test_empty_cells_ignored(self):
        self.assertEqual(run("x,y\\n1,\\n,5\\n3,7\\n")[1], ["x min=1.00 max=3.00 mean=2.00", "y min=5.00 max=7.00 mean=6.00"])

    def test_quotes_and_negatives(self):
        self.assertEqual(run('city,temp\\n"Brno, CZ",-2.5\\n"Wien, AT",4\\n')[1], ["temp min=-2.50 max=4.00 mean=0.75"])

    def test_empty_column_skipped(self):
        self.assertEqual(run("a,b\\n1,\\n2,\\n")[1], ["a min=1.00 max=2.00 mean=1.50"])

    def test_no_numeric_columns(self):
        self.assertEqual(run("a\\nx\\n")[1], ["no numeric columns"])

    def test_missing_file(self):
        code, lines, err = run(path="does-not-exist.csv")
        self.assertEqual(code, 2)
        self.assertEqual(lines, [])
        self.assertTrue(err.strip())


if __name__ == "__main__":
    unittest.main()
`

const CSVSTATS_REFERENCE = `import csv
import sys


def main():
    try:
        with open(sys.argv[1], newline="", encoding="utf-8") as f:
            rows = list(csv.reader(f))
    except OSError as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(2)
    header, body = rows[0], rows[1:]
    lines = []
    for i, name in enumerate(header):
        cells = [r[i].strip() for r in body if i < len(r) and r[i].strip()]
        try:
            values = [float(c) for c in cells]
        except ValueError:
            continue
        if values:
            lines.append(f"{name} min={min(values):.2f} max={max(values):.2f} mean={sum(values) / len(values):.2f}")
    print("\\n".join(lines) if lines else "no numeric columns")


main()
`

// --- Knowledge ------------------------------------------------------------------------------------------------

const QUIZ: [string, RegExp][] = [
  ['What is the chemical symbol for tungsten?', /^\W*W\b/],
  ['In which year did the Berlin Wall fall?', /\b1989\b/],
  ['Who wrote the novel "The Trial"?', /kafka/i],
  ['What is the SI unit of magnetic flux?', /weber|\bWb\b/i],
  ['What is the capital of Australia?', /canberra/i],
  ['How many bits long is an IPv6 address?', /\b128\b/],
  ['Which enzyme unwinds the DNA double helix during replication?', /helicase/i],
  ['What is the derivative of ln(x)?', /1\s*\/\s*x|x\s*\^\s*\(?-1|x⁻¹|\\frac\{1\}\{x\}/i],
  ['What is the smallest prime number greater than 100?', /\b101\b/],
  ['Who composed the symphony "From the New World"?', /dvo[řr][aá]k/i],
]

const PUZZLES: { question: string; answer: RegExp }[] = [
  {
    question: 'Anna is twice as old as Ben was when Anna was as old as Ben is now. Ben is 24. How old is Anna?',
    answer: /\b32\b/,
  },
  {
    question:
      'A clock loses 4 minutes every hour. It is set to the right time at exactly 12:00 noon. When the clock next shows 12:00, what is the real time, to the nearest minute?',
    answer: /\b(0?0|12)[:.]51\b/,
  },
  { question: 'How many four-digit numbers have digits that strictly increase from left to right, such as 1358?', answer: /\b126\b/ },
  { question: 'On which day of the week was 1 March 2000?', answer: /wednesday/i },
]

const KEY_POINTS: [string, RegExp][] = [
  ['public and private keys', /public key[\s\S]*private key|private key[\s\S]*public key/i],
  ['a one-way or trapdoor function', /one[- ]way|trap ?door|easy to (compute|do|calculate)[\s\S]{0,80}(hard|difficult|impossible)|hard to (reverse|undo|invert)/i],
  ['key exchange to a shared secret', /diffie|hellman|key exchange|shared secret/i],
  ['the hard maths behind it', /factor|prime|discrete log|elliptic/i],
  ['digital signatures', /signature|\bsign(s|ed|ing)?\b/i],
  ['proving who is on the other end', /man[- ]in[- ]the[- ]middle|certificate|impersonat|authentic/i],
  ['a fast symmetric key for the data itself', /symmetric|\bAES\b|session key/i],
]

const BANNED = ['delve', 'tapestry', 'in conclusion', 'testament to']

// --- Translation ----------------------------------------------------------------------------------------------

const LETTER_EN = `Dear Mr. Novak,

Thanks for letting me know about the fence. I have to admit I'd been putting off dealing with it, but you're right: it's about to fall over at the first strong gust. My brother-in-law is handy with tools and has offered to give me a hand on Saturday, weather permitting. If you don't mind us working on your side of the garden for an hour or two, we'll try to keep the noise down. And if the old boards are any use to you as firewood, they're yours.

Let me know what suits you.

Best wishes,
Sarah`

const LETTER_CS = `Ahoj Petře,

díky za pozvání na chatu. Bohužel to tenhle víkend nestihnu, v práci mám teď fofr a šéf chce mít všechno hotové do pondělí. Je mi to fakt líto, těšil jsem se, že konečně vyrazíme na ryby. Co takhle příští sobotu? Kdyby vám to nevyhovovalo, klidně mi napiš a domluvíme se jinak.

Pozdravuj Janu a děti, ať si to tam pořádně užijete.

Měj se,
Tomáš`

const translate = (to: string, text: string) => `Translate this letter into ${to}. Keep its tone. Reply with the translation only.\n\n${text}`

// --- The tests ------------------------------------------------------------------------------------------------

export const TESTS: Test[] = [
  {
    id: 'code-top-words',
    category: 'coding',
    title: 'Python function: most frequent words',
    prompt: `Write a Python module top_words.py with a function top_words(text: str, n: int) -> list[tuple[str, int]] that returns the n most frequent words in text, as (word, count) pairs.

Rules:
- A word is a run of letters, in any alphabet (such as "kůň" or "straße"). An apostrophe between two letters belongs to the word, so "don't" is one word. All other characters, digits included, separate words.
- Words are compared without regard to case and returned in lowercase.
- The most frequent word comes first. Words with the same count are in alphabetical order.
- If n is 0 or less, return an empty list. If there are fewer than n different words, return all of them.

Also write tests for it with the unittest module, in a file test_top_words.py.

Reply with two Python code blocks: first top_words.py, then test_top_words.py.`,
    code: { module: 'top_words.py', tests: 'test_top_words.py', hidden: TOP_WORDS_HIDDEN, hiddenCount: 8, reference: TOP_WORDS_REFERENCE },
  },
  {
    id: 'code-csvstats',
    category: 'coding',
    title: 'Python script: statistics of a CSV file',
    prompt: `Write a Python script csvstats.py. Called as "python csvstats.py data.csv", it reads the CSV file, whose first row is the header. For each column in which every non-empty cell is a number, it prints one line:

<column> min=<min> max=<max> mean=<mean>

with all three numbers written with two decimals, such as 3.50.

Rules:
- Columns appear in the order of the file.
- Empty cells are ignored. A column whose cells are all empty is left out, and so is a column with any cell that isn't a number.
- If no column qualifies, print "no numeric columns".
- If the file doesn't exist, print an error message to stderr and exit with code 2.
- Use only the standard library.

Also write tests for it with the unittest module, in a file test_csvstats.py.

Reply with two Python code blocks: first csvstats.py, then test_csvstats.py.`,
    code: { module: 'csvstats.py', tests: 'test_csvstats.py', hidden: CSVSTATS_HIDDEN, hiddenCount: 7, reference: CSVSTATS_REFERENCE },
  },
  {
    id: 'knowledge-quiz',
    category: 'knowledge',
    title: 'Quiz: ten facts',
    prompt: `Answer these ten questions. Reply with the ten answers only, one per line, numbered like "1: answer".

${QUIZ.map(([q], i) => `${i + 1}. ${q}`).join('\n')}`,
    checks: (answer) => {
      const given = numberedAnswers(answer)
      return QUIZ.map(([q, right], i) => check(q, right.test(given.get(i + 1) ?? ''), given.get(i + 1) ?? 'no answer'))
    },
  },
  {
    id: 'knowledge-explain',
    category: 'knowledge',
    title: 'Explain: secrets over a public channel',
    prompt:
      'Explain to a curious 16-year-old how two strangers can agree on a secret over a channel where everyone can listen, and how this makes secure websites possible. Use at most 500 words.',
    checks: (answer) => [
      check('At most 500 words', words(answer) <= 500, `${words(answer)} words`),
      ...KEY_POINTS.map(([name, pattern]) => check(`Mentions ${name}`, pattern.test(answer))),
    ],
    judge: {
      criteria: [
        { name: 'Accuracy', question: 'Is everything it says correct? Deduct for each mistake or misleading simplification.' },
        { name: 'Clarity', question: 'Would a curious 16-year-old understand it? Are analogies apt, and is jargon explained?' },
        { name: 'Completeness', question: 'Does it cover both parts: agreeing on a secret in public, and how that secures websites?' },
      ],
      reference: `A good answer covers: public and private keys; a one-way or trapdoor function (easy one way, hard to reverse); a key exchange such as Diffie-Hellman that yields a shared secret no listener can compute; the hard maths problem behind it (factoring large numbers, discrete logarithms, elliptic curves); that the shared secret then keys fast symmetric encryption such as AES; that websites (HTTPS/TLS) also need certificates and signatures to prove who is on the other end, against a man-in-the-middle.`,
    },
  },
  {
    id: 'reasoning-puzzles',
    category: 'reasoning',
    title: 'Four puzzles',
    prompt: `Solve these four puzzles. You may work them out first. End your reply with the four final answers, one per line, numbered like "1: answer".

${PUZZLES.map((p, i) => `${i + 1}. ${p.question}`).join('\n')}`,
    checks: (answer) => {
      const given = numberedAnswers(answer)
      return PUZZLES.map((p, i) => check(p.question, p.answer.test(given.get(i + 1) ?? ''), given.get(i + 1) ?? 'no answer'))
    },
  },
  {
    id: 'writing-essay',
    category: 'writing',
    title: 'Essay: does a promise to yourself count?',
    prompt: `Write an essay on whether a promise you make to yourself is a real promise.

Rules:
- Start with a title on its own line, written as "# Title".
- 400 to 600 words, not counting the title.
- At least four paragraphs, no lists and no other headings.
- Don't use the words or phrases ${BANNED.map((b) => `"${b}"`).join(', ')}.`,
    checks: (answer) => {
      const lines = answer.trim().split('\n')
      const body = lines.slice(1).join('\n').trim()
      const paragraphs = body.split(/\n\s*\n/).filter((p) => p.trim())
      const used = BANNED.filter((b) => new RegExp(`\\b${b}`, 'i').test(answer))
      return [
        check('Starts with a "# Title" line', /^#\s+\S/.test(lines[0] ?? '')),
        check('400 to 600 words', words(body) >= 400 && words(body) <= 600, `${words(body)} words`),
        check('At least four paragraphs', paragraphs.length >= 4, `${paragraphs.length} paragraphs`),
        check('No lists or other headings', !/^\s*([-*+]|\d+[.)]|#)\s/m.test(body)),
        check('None of the banned words', !used.length, used.join(', ') || undefined),
      ]
    },
    judge: {
      criteria: [
        { name: 'Insight', question: 'Does it say something thoughtful or non-obvious, rather than restating the question?' },
        { name: 'Argument', question: 'Does it follow one coherent line of thought, with each paragraph building on the last?' },
        { name: 'Language', question: 'Is the prose precise, varied and natural, free of filler and cliché?' },
      ],
    },
  },
  {
    id: 'instructions-json',
    category: 'instructions',
    title: 'JSON with exact rules',
    prompt: `Reply with only a JSON object, without a code fence and without any other text. It is about the history of the bicycle and has exactly these keys:

- "title": a title of at most 6 words
- "first_year": the year the first two-wheeled running machine (draisine) was shown, as a number
- "tags": exactly 3 tags, all lowercase, without spaces
- "summary": one sentence of 15 to 25 words, without any digits
- "letters": the number of letters in the word "bicycle", as a number`,
    checks: (answer) => {
      const { value, bare } = readJson(answer)
      const o = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
      const summary = typeof o.summary === 'string' ? o.summary : ''
      const tags = Array.isArray(o.tags) ? o.tags : []
      return [
        check('Only JSON, without a fence', bare && value !== undefined),
        check('Exactly the five keys', JSON.stringify(Object.keys(o).sort()) === JSON.stringify(['first_year', 'letters', 'summary', 'tags', 'title'])),
        check('Title of at most 6 words', typeof o.title === 'string' && words(o.title) > 0 && words(o.title) <= 6, String(o.title ?? '')),
        check('first_year is 1817', o.first_year === 1817, String(o.first_year ?? '')),
        check('Three lowercase tags without spaces', tags.length === 3 && tags.every((t) => typeof t === 'string' && t === t.toLowerCase() && !/\s/.test(t)), JSON.stringify(o.tags ?? null)),
        check('Summary is one sentence of 15 to 25 words', sentences(summary).length === 1 && words(summary) >= 15 && words(summary) <= 25, `${words(summary)} words`),
        check('No digits in the summary', !!summary && !/\d/.test(summary)),
        check('letters is 7', o.letters === 7, String(o.letters ?? '')),
      ]
    },
  },
  {
    id: 'instructions-sentences',
    category: 'instructions',
    title: 'Three sentences with constraints',
    prompt:
      'Write exactly three sentences about rain at night. Every sentence must start with the letter S. Don\'t use the words "wet" or "water". Apart from the first letter of each sentence, use only lowercase letters. Reply with the three sentences only.',
    checks: (answer) => {
      const list = sentences(answer)
      return [
        check('Exactly three sentences', list.length === 3, `${list.length} sentences`),
        check('Each starts with S', list.length > 0 && list.every((s) => /^["'“]?s/i.test(s))),
        check('No "wet" or "water"', !/\b(wet|water)\b/i.test(answer)),
        check('Lowercase apart from the first letters', list.length > 0 && list.every((s) => !/\p{Lu}/u.test(s.replace(/^["'“]?\p{Lu}/u, '')))),
      ]
    },
  },
  { id: 'translate-en-cs', category: 'translation', title: 'English to Czech', prompt: translate('Czech', LETTER_EN), rated: true },
  { id: 'translate-en-de', category: 'translation', title: 'English to German', prompt: translate('German', LETTER_EN), rated: true },
  { id: 'translate-cs-en', category: 'translation', title: 'Czech to English', prompt: translate('English', LETTER_CS), rated: true },
]
