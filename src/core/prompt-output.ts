import { stripAnsi } from './integrations/ci-logs'

/**
 * What a model sees of a command's output. The step itself keeps the whole output (the UI and the history show all of it,
 * up to `COMMAND_OUTPUT_LIMIT`); only the text that goes into the next prompts is shortened, because test runners print
 * hundreds of passing lines around the few that matter.
 *
 * Output that fits is returned untouched, so short logs behave exactly as before. A longer one keeps, in order:
 *   1. its first lines (what ran, how);
 *   2. the lines that look like failures, each with the lines around it (assertion diffs, stack frames), skipping repeats;
 *   3. its END, always: summaries, the last failures and the `exit code:` line are there.
 * Every cut says how many lines it dropped.
 */
export const PROMPT_OUTPUT_CHARS = 24_000

const HEAD_LINES = 12
const MAX_LINE_CHARS = 600
const CONTEXT_BEFORE = 2
const CONTEXT_AFTER = 12
/** Share of the budget the end always gets. */
const TAIL_SHARE = 0.5

const FAILURE =
  /\b(?:fail(?:ed|ure|ures|ing)?|\w*(?:error|exception)s?|panick?ed|panic|assert(?:ion)?\w*|traceback|expected|received|not ok|fatal|ERR!)\b|[✗✖×●]/i
/** pytest marks the lines of a failure with a leading `E`. */
const PYTEST_E = /^E\s{2,}\S/
export const looksLikeFailure = (line: string): boolean => FAILURE.test(line) || PYTEST_E.test(line)

const clip = (line: string): string => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… [${line.length - MAX_LINE_CHARS} more characters]` : line)
const omitted = (n: number): string => `… ${n} line${n === 1 ? '' : 's'} omitted …`

export function commandOutputForPrompt(output: string, max: number = PROMPT_OUTPUT_CHARS): string {
  if (output.length <= max) return output
  const lines = stripAnsi(output).replace(/\r\n?/g, '\n').split('\n').map(clip)
  const size = (from: number, to: number): number => {
    let n = 0
    for (let i = from; i < to; i++) n += (lines[i] as string).length + 1
    return n
  }

  // The end first: it is never given up.
  let tailStart = lines.length
  let used = 0
  const tailBudget = Math.floor(max * TAIL_SHARE)
  while (tailStart > 0 && used + (lines[tailStart - 1] as string).length + 1 <= tailBudget) used += (lines[--tailStart] as string).length + 1
  // A single huge last line would leave nothing: keep at least the final line.
  if (tailStart === lines.length) tailStart = lines.length - 1

  const headEnd = Math.min(HEAD_LINES, tailStart)
  const keep: Array<[number, number]> = [[0, headEnd]]
  let budget = max - used - size(0, headEnd) - 200 // room for the omission notes

  // Failure-looking lines in the middle, each with its context, one per distinct text.
  const seen = new Set<string>()
  const ranges: Array<[number, number]> = []
  let i = headEnd
  while (i < tailStart) {
    const line = lines[i] as string
    const key = line.trim().replace(/\d+/g, '#').slice(0, 160)
    if (!looksLikeFailure(line) || seen.has(key)) {
      i++
      continue
    }
    seen.add(key)
    const range: [number, number] = [Math.max(headEnd, i - CONTEXT_BEFORE), Math.min(tailStart, i + 1 + CONTEXT_AFTER)]
    const last = ranges[ranges.length - 1]
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
    else ranges.push(range)
    i = range[1] // the context lines are kept already, so the next candidate starts after them
  }
  for (const [from, to] of ranges) {
    const cost = size(from, to)
    if (cost > budget) continue
    budget -= cost
    keep.push([from, to])
  }
  keep.push([tailStart, lines.length])

  const out: string[] = []
  let at = 0
  for (const [from, to] of keep.sort((a, b) => a[0] - b[0])) {
    if (from > at) out.push(omitted(from - at))
    out.push(...lines.slice(from, to))
    at = to
  }
  return out.join('\n')
}
