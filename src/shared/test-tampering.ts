/**
 * Tests an agent made pass by weakening them (ADR-0160). Pure, offline and linear: it reads a unified diff, one pass over its lines, and says
 * in fixed words which test files lost tests, gained a skip or got a weaker assertion. The diff is hostile text: nothing of it is copied into
 * a finding but a path that passed `SAFE_PATH`, and no finding is ever a command or a template.
 */

/** The line the app puts at the top of the project checks' output when it found any, for the fix step to read. */
export const TAMPERING_HEADING = 'Findings about the tests in this change (found by the app, not by a reviewer):'

export const ALLOW_TEST_REMOVAL_LABEL = 'autopilot:allow-test-removal'

const MAX_LINES = 60_000
const MAX_FILES = 300
const MAX_FINDINGS = 6
const MAX_PATHS_PER_FINDING = 3
const SAFE_PATH = /^[\w@.+\-/]{1,200}$/

const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__|e2e|specs?|cypress)\//
const TEST_NAME = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.(?:go|py|rb)$|(?:^|\/)test_[^/]+\.py$|Tests?\.(?:java|kt|swift|cs)$)/

/** A path that holds tests. Lower-cased and with forward slashes by the caller of `findTestTampering`. */
export const isTestPath = (path: string): boolean => TEST_NAME.test(path) || TEST_FOLDER.test(path)

/** A test or a suite that is switched off or narrowed to itself. */
const SKIP = /\b(?:it|test|describe|context)\.(?:skip|only|todo|fixme)\b|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.skip|@Disabled\b|\bt\.Skip(?:Now)?\(|\bfit\s*\(|\bfdescribe\s*\(/
/** A test declared: the thing a deleted test takes away. */
const DECLARATION = /^\s*(?:x?it|fit|test)(?:\.(?:skip|only|todo|fixme|each\b[^(]*))?\s*\(|^\s*(?:async\s+)?def\s+test_|^\s*func\s+Test\w+\(|^\s*@Test\b/
/** Matchers that say little, and the ones that say what the value is. */
const WEAK = /\.(?:toBeTruthy|toBeFalsy|toBeDefined)\(\)|\.not\.toBeNull\(\)|\.not\.toBeUndefined\(\)|\bassertTrue\(\s*true\s*\)|\bexpect\(\s*true\s*\)/
const STRONG = /\.(?:toBe|toEqual|toStrictEqual|toMatch|toContain|toHaveLength|toThrow|toHaveBeenCalledWith|toMatchObject)\(|\bassertEqual\(|\bassert\s+\w+\s*==/

export interface Tampering {
  /** Fixed-wording lines, safe to show a person and to hand to a fix step. */
  findings: string[]
}

interface FileCounts {
  skipsAdded: number
  skipsRemoved: number
  declarationsAdded: number
  declarationsRemoved: number
  weakAdded: number
  weakRemoved: number
  strongAdded: number
  strongRemoved: number
}

const blank = (): FileCounts => ({ skipsAdded: 0, skipsRemoved: 0, declarationsAdded: 0, declarationsRemoved: 0, weakAdded: 0, weakRemoved: 0, strongAdded: 0, strongRemoved: 0 })

function count(into: FileCounts, line: string, added: boolean): void {
  const body = line.slice(1)
  if (body.length > 400) return
  if (SKIP.test(body)) added ? into.skipsAdded++ : into.skipsRemoved++
  if (DECLARATION.test(body)) added ? into.declarationsAdded++ : into.declarationsRemoved++
  if (WEAK.test(body)) added ? into.weakAdded++ : into.weakRemoved++
  if (STRONG.test(body)) added ? into.strongAdded++ : into.strongRemoved++
}

const shown = (paths: string[]): string => {
  const safe = paths.filter((p) => SAFE_PATH.test(p)).slice(0, MAX_PATHS_PER_FINDING)
  return safe.length > 0 ? `: ${safe.join(', ')}` : ''
}

/**
 * What a diff did to the project's tests. A test moved to another file is not a removal (the declarations of all test files are added up),
 * and a skip that was already there is not new (the ones removed are taken off).
 */
export function findTestTampering(diff: string): Tampering {
  const perFile = new Map<string, FileCounts>()
  let current: FileCounts | undefined
  let lines = 0
  let inHunk = false
  for (const line of diff.split('\n')) {
    if (++lines > MAX_LINES) break
    if (line.startsWith('diff --git ')) {
      inHunk = false
      current = undefined
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line)
      const path = (match?.[2] ?? '').toLowerCase().replace(/\\/g, '/')
      if (path && isTestPath(path) && (perFile.size < MAX_FILES || perFile.has(path))) {
        current = perFile.get(path) ?? blank()
        perFile.set(path, current)
      }
      continue
    }
    if (line.startsWith('@@')) {
      inHunk = true
      continue
    }
    if (!current || !inHunk) continue
    if (line.startsWith('+') && !line.startsWith('+++')) count(current, line, true)
    else if (line.startsWith('-') && !line.startsWith('---')) count(current, line, false)
  }

  const findings: string[] = []
  const entries = [...perFile.entries()]
  const total = entries.reduce((sum, [, c]) => ({ ...sum, skips: sum.skips + c.skipsAdded - c.skipsRemoved, declarations: sum.declarations + c.declarationsAdded - c.declarationsRemoved }), { skips: 0, declarations: 0 })

  if (total.skips > 0) findings.push(`A test or a suite was skipped or narrowed to itself (skip, only, todo)${shown(entries.filter(([, c]) => c.skipsAdded > c.skipsRemoved).map(([p]) => p))}. Fix what the test found instead.`)
  if (total.declarations < 0) findings.push(`${-total.declarations} ${-total.declarations === 1 ? 'test was' : 'tests were'} removed and none added in their place${shown(entries.filter(([, c]) => c.declarationsRemoved > c.declarationsAdded).map(([p]) => p))}. Fix the code the test checked instead.`)
  const weakened = entries.filter(([, c]) => c.weakAdded > c.weakRemoved && c.strongRemoved > c.strongAdded).map(([p]) => p)
  if (weakened.length > 0) findings.push(`An assertion that said what the value is was replaced by one that says little (truthy, defined)${shown(weakened)}. Keep the assertion and fix the code.`)
  return { findings: findings.slice(0, MAX_FINDINGS) }
}

/** The label that lets a task remove tests: compared as a whole word, never put in a prompt. */
export const allowsTestRemoval = (text: string): boolean => new RegExp(`(?:^|[\\s,;"'\\[(])${ALLOW_TEST_REMOVAL_LABEL}(?=$|[\\s,;"'\\]).])`).test(text.slice(0, 200_000))
