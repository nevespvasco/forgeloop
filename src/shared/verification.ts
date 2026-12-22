/**
 * Verification categories for unattended work (ADR-0085). Zod-free and browser-safe: the engine, the renderer and the mock
 * apply the same rules. Everything that arrives as text here (a task, a path, a model's answer) is hostile: it can only
 * *add* checks, never remove one, and a missing or malformed answer is never a pass (it is `unjudged`, ADR-0122).
 */
import { scanFences } from './fences'

/** A fixed list. A model cannot invent a category, and an unknown name is dropped. */
export const VERIFICATION_CATEGORIES = ['baseline', 'acceptance', 'review', 'security', 'ui', 'data', 'api', 'performance', 'dependencies', 'architecture', 'design'] as const
export type VerificationCategory = (typeof VERIFICATION_CATEGORIES)[number]

export const isVerificationCategory = (value: unknown): value is VerificationCategory =>
  typeof value === 'string' && (VERIFICATION_CATEGORIES as readonly string[]).includes(value)

export const VERIFICATION_LABEL: Record<VerificationCategory, string> = {
  baseline: 'Project checks',
  acceptance: 'Task coverage',
  review: 'Code review',
  security: 'Security review',
  ui: 'UI review',
  data: 'Stored data',
  api: 'Public contracts',
  performance: 'Performance',
  dependencies: 'Dependencies',
  architecture: 'Architecture',
  design: 'Design'
}

export const VERIFICATION_ABOUT: Record<VerificationCategory, string> = {
  baseline: 'The project’s own checks pass (typecheck, tests, lint) and new behaviour has tests.',
  acceptance: 'The diff does what the task asks, all of it. Anything it adds that nobody asked for is reported as a warning, not a failure.',
  review: 'A careful read of the diff for bugs, missed cases and tests that prove nothing. Runs only after the task coverage passed, and not for a change that is only documentation.',
  security: 'A security review of the diff: input handling, secrets, injection, auth, file and process access.',
  ui: 'The app is started, screens are captured and checked for layout, states (loading, empty, error), keyboard access and labels.',
  data: 'Stored shapes and migrations: old data still loads, and changes are additive or migrated.',
  api: 'Public contracts (APIs, IPC, CLI flags, file formats) stay compatible, or the break is deliberate and documented.',
  performance: 'Hot paths, loops over large inputs and start-up; a benchmark runs if the factory has one.',
  dependencies: 'Added or upgraded packages: why each is needed, licence, maintenance, known advisories.',
  architecture: 'Structure and boundaries: the change follows the layers and decisions the project records, and does not add coupling that will be hard to undo.',
  design: 'Visual and interaction design: consistency with the existing system, hierarchy, spacing, and states that match the rest of the app.'
}

/** Where a category came from. `always` is `baseline`; the rest are the three sources of ADR-0085. */
export type VerificationSource = 'always' | 'rules' | 'model' | 'diff'

/** What a run decided to verify, frozen on the run. The set only ever grows. */
export interface RunVerification {
  categories: VerificationCategory[]
  /** Every source that asked for each category, in the order they asked. */
  sources: Partial<Record<VerificationCategory, VerificationSource[]>>
}

export const MAX_VERIFICATION_ROUNDS = 10
export const DEFAULT_VERIFICATION_ROUNDS = 3
/** The `{{diff}}` the task coverage review gets, in characters: it has to see every part of a large change, the others see the default. */
export const ACCEPTANCE_DIFF_BUDGET = 120 * 1024
/** A suite skipped because its category already passed says so with these words; the round's result then counts it as a pass. */
export const REMEMBERED_PASS_PREFIX = 'Passed in round'
/** How many rounds in a row without the number of failing checks going down make a loop stop (ADR-0116). */
export const STALL_ROUNDS = 3

/**
 * Whether a verified loop has stopped getting anywhere: over the last `STALL_ROUNDS` rounds no round had fewer failing categories than
 * the first of them, and one category failed in every one. `rounds` holds the failing categories of each round, oldest first.
 * A loop that is getting better (5, 4, 3) is never stalled, and neither is one with fewer than three rounds behind it.
 */
export function verificationStalled(rounds: readonly (readonly VerificationCategory[])[]): VerificationCategory[] | undefined {
  const window = rounds.slice(-STALL_ROUNDS)
  const first = window[0]
  if (window.length < STALL_ROUNDS || !first || first.length === 0) return undefined
  if (window.some((r) => r.length < first.length)) return undefined
  const always = first.filter((category) => window.every((r) => r.includes(category)))
  return always.length > 0 ? always : undefined
}
/** How many rounds in a row, all on documentation only, make a loop stop even when the failing checks keep changing. */
export const DRIFT_ROUNDS = 4

/**
 * Whether a verified loop is polishing prose: over the last `DRIFT_ROUNDS` rounds something failed every time and the change was only
 * documentation. Reviewers find a new nit in a long document every round, so the failing checks change and `verificationStalled` never
 * fires. `rounds` holds the failing categories of each round, `docsOnly` whether that round's change was only documentation.
 * Returns every category that failed in the window, or undefined.
 */
export function verificationDrifting(rounds: readonly (readonly VerificationCategory[])[], docsOnly: readonly boolean[]): VerificationCategory[] | undefined {
  if (rounds.length < DRIFT_ROUNDS || docsOnly.length < DRIFT_ROUNDS) return undefined
  const window = rounds.slice(-DRIFT_ROUNDS)
  if (window.some((r) => r.length === 0) || !docsOnly.slice(-DRIFT_ROUNDS).every(Boolean)) return undefined
  return [...new Set(window.flat())]
}
/** Never scan more of a task or a model's answer than this: the rules are linear, but the input is hostile. */
const MAX_SCAN_CHARS = 20_000
const MAX_PATHS = 2_000
const MAX_FINDINGS = 20
const MAX_FINDING_CHARS = 600

/** A new plan: `baseline` is always in it. */
export function newVerification(): RunVerification {
  return { categories: ['baseline'], sources: { baseline: ['always'] } }
}

/**
 * Adds categories (never removes). Returns the plan and the categories that were new, so the caller records a change only
 * when there is one.
 */
export function addVerification(plan: RunVerification, categories: Iterable<VerificationCategory>, source: VerificationSource): { plan: RunVerification; added: VerificationCategory[] } {
  const next: RunVerification = { categories: [...plan.categories], sources: Object.fromEntries(Object.entries(plan.sources).map(([k, v]) => [k, [...(v ?? [])]])) as RunVerification['sources'] }
  const added: VerificationCategory[] = []
  for (const category of categories) {
    if (!isVerificationCategory(category)) continue
    if (!next.categories.includes(category)) {
      next.categories.push(category)
      added.push(category)
    }
    const from = (next.sources[category] ??= [])
    if (!from.includes(source)) from.push(source)
  }
  // Keep the canonical order so the plan reads the same however it was reached.
  next.categories.sort((a, b) => VERIFICATION_CATEGORIES.indexOf(a) - VERIFICATION_CATEGORIES.indexOf(b))
  return { plan: next, added }
}

/* -------------------------------------------------------------------------- */
/* Rules in code                                                              */
/* -------------------------------------------------------------------------- */

/** The categories a task's words or a diff's paths pick. `acceptance` and `review` come from `generalChecks` instead. */
export type ThemeCategory = Exclude<VerificationCategory, 'baseline' | 'acceptance' | 'review'>

/** Word beginnings (so `authentication` matches `auth`). Fixed lists, one alternation each: nothing nested, nothing to backtrack. */
const WORDS: Record<ThemeCategory, RegExp> = {
  security: /\b(?:auth|login|log in|password|passwd|secret|token|credential|permission|session|cookie|csrf|xss|inject|sanitiz|escap|encrypt|decrypt|crypto|hash|upload|vulnerab|security|oauth|jwt|ssrf|privilege|cors|sandbox|shell|exploit|sensitive|private key|api key|payment|stripe|billing|checkout|deposit|refund|invoice|credit card|signature|signed|identity|id verification|kyc|passport|personal data|pii|gdpr|bucket|s3\b|ledger|pagament|caução|caucao|assinatura)/i,
  ui: /\b(?:ui|ux|button|screen|layout|style|styling|css|theme|dark mode|responsive|modal|dialog|form|component|icon|animation|accessib|a11y|colou?r|font|menu|sidebar|tooltip|toast|tab|dropdown|card|badge|page)\b/i,
  data: /\b(?:schema|migrat|database|sql|persist|backward|serializ|data model|stored|storage|column|table|postgres)/i,
  api: /\b(?:api|endpoint|route|contract|public interface|ipc|bridge|cli flag|protocol|breaking change|openapi|graphql|webhooks?|rest)\b/i,
  performance: /\b(?:performance|slow|speed|latency|optimi[sz]|memory leak|cache|benchmark|start-?up|throughput|n\+1|scal)/i,
  dependencies: /\b(?:dependenc|package|upgrade|bump|library|npm|yarn|pnpm|pip|cargo|gem)/i,
  architecture: /\b(?:architect|refactor|restructur|decoupl|module boundar|layering|monorepo|adr\b)/i,
  design: /\b(?:design system|redesign|visual design|mockup|figma|look and feel|design token)/i
}

/** Path rules: a part of the path, or an extension. Lower-case; the path is lower-cased before it is looked at. */
const PATHS: Record<ThemeCategory, { parts: readonly string[]; endings: readonly string[] }> = {
  security: {
    parts: ['src/main/', 'src/preload/', 'auth', 'login', 'secret', 'crypto', 'permission', 'credential', 'payment', 'stripe', 'billing', 'deposit', 'checkout', 'invoice', 'signature', 'kyc', 'identity', 's3', 'bucket', 'ledger', '.github/workflows/', 'dockerfile', '.env', 'policy/'],
    endings: ['.pem', '.key', '.p12']
  },
  ui: { parts: ['components/', 'renderer/', 'styles/', 'pages/', 'views/'], endings: ['.tsx', '.jsx', '.css', '.scss', '.less', '.vue', '.svelte', '.html'] },
  data: { parts: ['migrations/', 'migration', 'schema', 'prisma/', 'shared/domain.ts', 'store/'], endings: ['.sql', '.prisma'] },
  api: { parts: ['routes/', 'openapi', 'bridge-methods', 'shared/api.ts', 'preload/', 'graphql'], endings: ['.graphql', '.proto'] },
  performance: { parts: ['bench/', 'benchmark'], endings: [] },
  dependencies: { parts: [], endings: ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'requirements.txt', 'go.mod', 'go.sum', 'cargo.toml', 'cargo.lock', 'gemfile', 'gemfile.lock'] },
  architecture: { parts: ['docs/adr/', 'architecture'], endings: [] },
  design: { parts: ['design-system', 'tokens.css', 'design/'], endings: [] }
}

export interface RuleHit {
  category: VerificationCategory
  reason: string
}

/**
 * The rules of ADR-0085, in code: the task's words and the paths of the diff pick categories. `baseline` is not returned
 * (it is always there). Used before the work (words only) and again after it (the real paths), and it can only add.
 */
export function classifyByRules(text: string, paths: readonly string[] = []): RuleHit[] {
  const hits = new Map<VerificationCategory, string>()
  const scanned = text.slice(0, MAX_SCAN_CHARS)
  for (const category of Object.keys(WORDS) as ThemeCategory[]) {
    const found = WORDS[category].exec(scanned)
    if (found) hits.set(category, `the task mentions "${found[0].trim().slice(0, 30)}"`)
  }
  for (const raw of paths.slice(0, MAX_PATHS)) {
    const path = raw.toLowerCase().replace(/\\/g, '/')
    for (const category of Object.keys(PATHS) as ThemeCategory[]) {
      if (hits.has(category) && hits.get(category)?.startsWith('the change touches')) continue
      const rule = PATHS[category]
      if (rule.parts.some((p) => path.includes(p)) || rule.endings.some((e) => path.endsWith(e))) hits.set(category, `the change touches ${raw.slice(0, 80)}`)
    }
  }
  return [...hits].map(([category, reason]) => ({ category, reason }))
}

const DOC_ENDINGS = ['.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc'] as const
const DOC_IMAGE_ENDINGS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'] as const

/**
 * A file that is only documentation: a prose file, or a picture inside a docs folder. Everything else counts as code, and that includes
 * configuration (`package.json`, workflows, `tsconfig`, build files): a wrong line there breaks the project as surely as one in a source file.
 */
export function isDocsPath(raw: string): boolean {
  const path = raw.toLowerCase().replace(/\\/g, '/')
  if (DOC_ENDINGS.some((e) => path.endsWith(e))) return true
  return (path.startsWith('docs/') || path.includes('/docs/')) && DOC_IMAGE_ENDINGS.some((e) => path.endsWith(e))
}

/**
 * The two checks every change of code gets, by rule and not by topic: does the diff do what the task asked, and is it correct. The task
 * coverage needs a task text; the review needs a diff that is not only documentation. They only add, like every other rule.
 */
export function generalChecks(text: string, paths: readonly string[] = []): RuleHit[] {
  const hits: RuleHit[] = []
  if (text.trim().length > 0) hits.push({ category: 'acceptance', reason: 'the task has a text to check the change against' })
  const code = paths.slice(0, MAX_PATHS).find((p) => !isDocsPath(p))
  if (code !== undefined) hits.push({ category: 'review', reason: `the change touches code or configuration: ${code.slice(0, 80)}` })
  return hits
}

/* -------------------------------------------------------------------------- */
/* Fenced blocks written by a model                                           */
/* -------------------------------------------------------------------------- */

/** The text of the last fenced block whose info string is `info`, or undefined. One pass over the lines. */
export function lastFencedBlock(output: string, info: string): string | undefined {
  const blocks = scanFences(output, { maxChars: 200_000 }).filter((block) => block.closed && block.info.toLowerCase() === info)
  return blocks[blocks.length - 1]?.body
}

/** What the model's `verification-plan` block asks for: category names (or `{ category }` objects). Unknown names are dropped. */
export function parseVerificationPlan(output: string): VerificationCategory[] {
  const block = lastFencedBlock(output, 'verification-plan')
  if (block === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(block)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const found: VerificationCategory[] = []
  for (const entry of parsed.slice(0, 40)) {
    const name = typeof entry === 'string' ? entry : (entry as { category?: unknown } | null)?.category
    if (isVerificationCategory(name) && !found.includes(name)) found.push(name)
  }
  return found
}

export interface VerificationVerdict {
  verdict: 'pass' | 'fail'
  /** The reviewer gave no usable answer (ADR-0122): still a `fail` for every gate, but not a finding about the code, so nothing is sent to fix. */
  unjudged?: true
  findings: string[]
  /** Things worth a person's eye that do not fail the round (the task coverage lists what the diff added that nobody asked for). */
  warnings?: string[]
  /** What the reviewer saw and did not count as a finding: shown to the person as a known issue, and never fails the round (ADR-0176). */
  notes?: string[]
}

const clip = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, MAX_FINDING_CHARS)

/**
 * A reviewer's verdict for one category. Only an explicit `"verdict": "pass"` for the right category passes. A missing, malformed or
 * mismatched block is still not a pass, but it is `unjudged` (ADR-0122): the reviewer did not say the code is wrong, so no fix is asked for.
 */
export function parseVerificationVerdict(output: string, category: VerificationCategory): VerificationVerdict {
  const block = lastFencedBlock(output, 'verification')
  const fail = (finding: string): VerificationVerdict => ({ verdict: 'fail', unjudged: true, findings: [finding] })
  if (block === undefined) return fail('The review did not end with a verification block, so it could not judge.')
  let parsed: unknown
  try {
    parsed = JSON.parse(block)
  } catch {
    return fail('The verification block is not valid JSON, so the review could not judge.')
  }
  const body = parsed as { category?: unknown; verdict?: unknown; findings?: unknown; extras?: unknown; notes?: unknown } | null
  if (!body || typeof body !== 'object') return fail('The verification block is not an object, so the review could not judge.')
  const findings = (Array.isArray(body.findings) ? body.findings : [])
    .slice(0, MAX_FINDINGS)
    .map((f) => (typeof f === 'string' ? f : typeof f === 'object' && f ? [(f as { title?: unknown }).title, (f as { detail?: unknown }).detail].filter((x): x is string => typeof x === 'string').join(': ') : ''))
    .map(clip)
    .filter(Boolean)
  const lines = (list: unknown): string[] => (Array.isArray(list) ? list.slice(0, MAX_FINDINGS).filter((x): x is string => typeof x === 'string').map(clip).filter(Boolean) : [])
  const notes = lines(body.notes)
  // Only the task coverage may warn: what the diff added that was not asked for is shown to the person, and never fails the round.
  const warnings = category === 'acceptance' ? lines(body.extras) : []
  if (body.category !== category) return fail(`The verification block is for "${String(body.category).slice(0, 30)}", not "${category}".`)
  if (body.verdict === 'pass') return { verdict: 'pass', findings, ...(warnings.length > 0 ? { warnings } : {}), ...(notes.length > 0 ? { notes } : {}) }
  if (body.verdict !== 'fail') return fail(`The verification block's verdict is not "pass" or "fail", so the review could not judge.`)
  return { verdict: 'fail', findings: findings.length > 0 ? findings : ['The review did not approve.'], ...(warnings.length > 0 ? { warnings } : {}), ...(notes.length > 0 ? { notes } : {}) }
}

/** A command suite passes only on exit code 0 (the engine writes `exit code: N` into a command step's output). */
export function commandVerdict(output: string, category: VerificationCategory): VerificationVerdict {
  // The command's own output may say anything, including "exit code: 0": only the last line, written by the engine, counts.
  const code = /^exit code: (-?\d+)$/i.exec(output.trimEnd().split('\n').pop()?.trim() ?? '')
  if (code?.[1] === '0') return { verdict: 'pass', findings: [] }
  return { verdict: 'fail', findings: [`${VERIFICATION_LABEL[category]}: the command ${code ? `exited with code ${code[1]}` : 'did not finish'}.`] }
}
