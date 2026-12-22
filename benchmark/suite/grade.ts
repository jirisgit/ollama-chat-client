// Reads answers the way a strict but fair teacher would: the format asked for counts, small slips around it don't.

export type Check = { name: string; pass: boolean; detail?: string }

export const check = (name: string, pass: boolean, detail?: string): Check => ({ name, pass, ...(detail && { detail }) })

/** Reasoning that some models write into the answer itself, between think tags. */
export const withoutThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim()

export const words = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Fenced code blocks, in order, with the language named after the fence. */
export function codeBlocks(text: string) {
  return [...text.matchAll(/^[ \t]*(`{3,}|~{3,})[ \t]*([\w+-]*)[^\n]*\n([\s\S]*?)^[ \t]*\1[ \t]*$/gm)].map(([, , lang, code]) => ({
    lang: lang.toLowerCase(),
    code,
  }))
}

const isTestCode = (code: string) => /\bimport unittest\b|\bfrom unittest\b|\bdef test_|\bimport pytest\b/.test(code)

/** The module and the tests a coding answer asked for, as separate code blocks. */
export function splitCode(text: string) {
  const blocks = codeBlocks(text).filter((b) => !b.lang || /^(python|py|python3)$/.test(b.lang))
  const tests = blocks.find((b) => isTestCode(b.code))
  const module = blocks.find((b) => b !== tests && /\b(def|import)\b/.test(b.code)) ?? (tests && blocks.length === 1 ? undefined : blocks[0])
  return { module: module?.code, tests: tests?.code }
}

/** What python -m unittest printed: how many ran and how many of those passed. Nothing ran when the file can't load. */
export function unittestCounts(output: string) {
  const ran = Number(output.match(/^Ran (\d+) tests?/m)?.[1] ?? 0)
  const failed = output.match(/^FAILED \(([^)]*)\)/m)?.[1] ?? ''
  const bad = [...failed.matchAll(/(?:failures|errors)=(\d+)/g)].reduce((n, [, c]) => n + Number(c), 0)
  const loadError = /ImportError|ModuleNotFoundError|SyntaxError|Failed to import test module/.test(output) && !ran
  return { ran, passed: loadError ? 0 : Math.max(0, ran - bad) }
}

/**
 * The numbered answers at the end of an answer, as in "3: 126". A number can be written as "3.", "3)", "**3:**" or
 * "Answer 3:". A later line with the same number wins, as models often give their final answers last.
 */
export function numberedAnswers(text: string) {
  const found = new Map<number, string>()
  for (const [, n, value] of text.matchAll(/^[ \t>*_-]*(?:answer|question|q)?[ \t]*\**[ \t]*(\d{1,2})[ \t]*\**[ \t]*[:.)][ \t]*\**[ \t]*(.+?)[ \t]*$/gim))
    found.set(Number(n), value.replace(/\*\*|__|`/g, '').trim())
  return found
}

/** Sentences of a plain text: split after ., ! or ? and a space, and at line breaks, as some models end sentences there. */
export const sentences = (text: string) =>
  text.split(/\n+/).flatMap((line) => line.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])["'”’)]*\s+(?=\S)/)).map((s) => s.trim()).filter(Boolean)

/** JSON alone, as asked, or else JSON in a code fence, which only partly follows the instruction. */
export function readJson(text: string): { value?: unknown; bare: boolean } {
  try {
    return { value: JSON.parse(text.trim()), bare: true }
  } catch {
    const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/)?.[1] ?? text.match(/\{[\s\S]*\}/)?.[0]
    try {
      return fenced ? { value: JSON.parse(fenced), bare: false } : { bare: false }
    } catch {
      return { bare: false }
    }
  }
}

export const share = (checks: Check[]) => (checks.length ? checks.filter((c) => c.pass).length / checks.length : 0)
