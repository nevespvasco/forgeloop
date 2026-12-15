import { FILE_NOTES_ID } from '@shared/artifacts'

export interface TemplateVariable {
  name: string
  description: string
  loopOnly?: boolean
  /** Only set inside a for-each step's body. */
  eachOnly?: boolean
  /** Only meaningful in a step's prompt (not its system prompt), and only when the step is re-run after a rejection. */
  retryOnly?: boolean
}

export const BASE_VARIABLES: readonly TemplateVariable[] = [
  { name: 'input', description: 'The task text entered when the factory is run' },
  { name: 'memory', description: 'Saved memory entries (global and for this factory)' },
  { name: 'files', description: 'The project context block (set on the project)' },
  { name: 'vault', description: 'Notes from the project’s Obsidian vault that the factory lists (read-only)' },
  { name: 'previous', description: 'Output of the previous step; in loops, of the previous body step or iteration' },
  { name: 'iteration', description: 'Current loop iteration, starting at 1', loopOnly: true },
  { name: 'each', description: 'The item this copy works on, inside a “For each item” step', eachOnly: true },
  { name: 'each.index', description: 'The number of the item, starting at 1', eachOnly: true },
  { name: 'each.total', description: 'How many items the list had', eachOnly: true },
  { name: 'each.done', description: 'In a slice loop: the slices already built, one title per line', eachOnly: true },
  { name: 'each.todo', description: 'In a slice loop: the slices still to come, one title per line', eachOnly: true },
  { name: 'item', description: 'The GitHub or Linear issue, pull request, Notion page or Obsidian note this run was started from: title, description, comments and, for pull requests, the diff. Empty when the run did not start from one' },
  { name: 'diff', description: 'git diff of the project working tree (empty outside a git repository)' },
  { name: 'feedback', description: 'The reviewer\'s reason when this step is re-run with "Reject & retry"; empty on the first attempt', retryOnly: true },
  { name: 'rejected', description: 'The output the reviewer rejected, when this step is re-run with "Reject & retry"; empty on the first attempt', retryOnly: true }
]

const ALWAYS_AVAILABLE = ['input', 'memory', 'files', 'vault', 'previous', 'diff', 'item']
const RETRY_VARIABLES = ['feedback', 'rejected']

export interface LintContext {
  currentId: string
  /** Ids of steps that run before this one. */
  earlierStepIds: ReadonlySet<string>
  allStepIds: ReadonlySet<string>
  inLoop: boolean
  /** Inside the body of a for-each step or of a loop with a slice ledger (`itemsFrom`), where `{{each}}` is set. */
  inEach?: boolean
  /** Ids of the steps in the same loop body as this one (when `inLoop`). Their outputs are the previous round's. */
  loopBodyIds?: ReadonlySet<string>
  /** Which field is being linted. Defaults to the step prompt. */
  field?: 'prompt' | 'system'
  /** The step has an `after` gate, so a reviewer can reject it and trigger a retry. Undefined skips that check. */
  retryable?: boolean
}

export interface TemplateIssue {
  start: number
  end: number
  /** The offending `{{...}}` text. */
  token: string
  line: number
  message: string
}

const VARIABLE = /\{\{\s*([^{}]*?)\s*\}\}/g
const UNCLOSED = /\{\{(?![^{}]*\}\})/g
const STEP_OUTPUT = /^steps\.([^.\s]+)\.(?:output|notes)$/

function lineOf(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++
  return line
}

export function lintTemplate(text: string, ctx: LintContext): TemplateIssue[] {
  const issues: TemplateIssue[] = []
  const report = (start: number, token: string, message: string): void => {
    issues.push({ start, end: start + token.length, token, line: lineOf(text, start), message })
  }

  for (const match of text.matchAll(VARIABLE)) {
    const token = match[0]
    const name = match[1] ?? ''
    const start = match.index ?? 0
    if (ALWAYS_AVAILABLE.includes(name)) continue
    if (RETRY_VARIABLES.includes(name)) {
      if (ctx.field === 'system') report(start, token, `${token} is only set in the step prompt, so it renders empty in the system prompt.`)
      else if (ctx.retryable === false) {
        report(start, token, `${token} is only filled when a reviewer chooses "Reject & retry" on this step, which needs gate "After". It renders empty otherwise.`)
      }
      continue
    }
    if (name === 'each' || name === 'each.index' || name === 'each.total' || name === 'each.done' || name === 'each.todo') {
      if (!ctx.inEach) report(start, token, `${token} is only set inside a “For each item” step or a slice loop and renders empty here.`)
      continue
    }
    if (name === 'iteration') {
      if (!ctx.inLoop) report(start, token, '{{iteration}} is only set inside a loop and renders empty here.')
      continue
    }
    const ref = STEP_OUTPUT.exec(name)
    if (!ref) {
      report(start, token, `Unknown variable ${token}.`)
      continue
    }
    const id = ref[1] ?? ''
    // Not a step: the note a fix step reads about files that were proposed but not written (ADR-0114). Empty when there is none.
    if (id === FILE_NOTES_ID) continue
    if (!ctx.allStepIds.has(id)) report(start, token, `No step with id "${id}".`)
    else if (ctx.earlierStepIds.has(id)) continue
    // Inside a loop, outputs persist across iterations: a body step reading itself or a later step of the same body gets
    // the previous round's output (empty in the first round). That is how refine-and-retest loops build on themselves.
    else if (ctx.inLoop && (id === ctx.currentId || ctx.loopBodyIds?.has(id))) continue
    else if (id === ctx.currentId) report(start, token, 'A step cannot read its own output (only inside a loop, where it is the previous round\'s).')
    else report(start, token, `Step "${id}" runs later, so its output is not available yet.`)
  }

  for (const match of text.matchAll(UNCLOSED)) {
    report(match.index ?? 0, '{{', 'Unclosed {{ — add the closing }}.')
  }
  return issues.sort((a, b) => a.start - b.start)
}
