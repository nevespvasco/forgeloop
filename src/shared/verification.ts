/**
 * Verification categories for unattended work (ADR-0085). Zod-free and browser-safe: the engine, the renderer and the mock
 * apply the same rules. Everything that arrives as text here (a task, a path, a model's answer) is hostile: it can only
 * *add* checks, never remove one, and a missing or malformed answer counts as a failure.
 */

/** A fixed list. A model cannot invent a category, and an unknown name is dropped. */
export const VERIFICATION_CATEGORIES = ['baseline', 'security', 'ui', 'data', 'api', 'performance', 'dependencies', 'architecture', 'design'] as const
export type VerificationCategory = (typeof VERIFICATION_CATEGORIES)[number]

export const isVerificationCategory = (value: unknown): value is VerificationCategory =>
  typeof value === 'string' && (VERIFICATION_CATEGORIES as readonly string[]).includes(value)

export const VERIFICATION_LABEL: Record<VerificationCategory, string> = {
  baseline: 'Project checks',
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

/** Word beginnings (so `authentication` matches `auth`). Fixed lists, one alternation each: nothing nested, nothing to backtrack. */
const WORDS: Record<Exclude<VerificationCategory, 'baseline'>, RegExp> = {
  security: /\b(?:auth|login|log in|password|passwd|secret|token|credential|permission|session|cookie|csrf|xss|inject|sanitiz|escap|encrypt|decrypt|crypto|hash|upload|vulnerab|security|oauth|jwt|ssrf|privilege|cors|sandbox|shell|exploit|sensitive|private key|api key)/i,
  ui: /\b(?:ui|ux|button|screen|layout|style|styling|css|theme|dark mode|responsive|modal|dialog|form|component|icon|animation|accessib|a11y|colou?r|font|menu|sidebar|tooltip|toast|tab|dropdown|card|badge|page)\b/i,
  data: /\b(?:schema|migrat|database|sql|persist|backward|serializ|data model|stored|storage|column|table)/i,
  api: /\b(?:api|endpoint|route|contract|public interface|ipc|bridge|cli flag|protocol|breaking change|openapi|graphql|webhook|rest)\b/i,
  performance: /\b(?:performance|slow|speed|latency|optimi[sz]|memory leak|cache|benchmark|start-?up|throughput|n\+1|scal)/i,
  dependencies: /\b(?:dependenc|package|upgrade|bump|library|npm|yarn|pnpm|pip|cargo|gem)/i,
  architecture: /\b(?:architect|refactor|restructur|decoupl|module boundar|layering|monorepo|adr\b)/i,
  design: /\b(?:design system|redesign|visual design|mockup|figma|look and feel|design token)/i
}

/** Path rules: a part of the path, or an extension. Lower-case; the path is lower-cased before it is looked at. */
const PATHS: Record<Exclude<VerificationCategory, 'baseline'>, { parts: readonly string[]; endings: readonly string[] }> = {
  security: {
    parts: ['src/main/', 'src/preload/', 'auth', 'login', 'secret', 'crypto', 'permission', 'credential', '.github/workflows/', 'dockerfile', '.env', 'policy/'],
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
  for (const category of Object.keys(WORDS) as Exclude<VerificationCategory, 'baseline'>[]) {
    const found = WORDS[category].exec(scanned)
    if (found) hits.set(category, `the task mentions "${found[0].trim().slice(0, 30)}"`)
  }
  for (const raw of paths.slice(0, MAX_PATHS)) {
    const path = raw.toLowerCase().replace(/\\/g, '/')
    for (const category of Object.keys(PATHS) as Exclude<VerificationCategory, 'baseline'>[]) {
      if (hits.has(category) && hits.get(category)?.startsWith('the change touches')) continue
      const rule = PATHS[category]
      if (rule.parts.some((p) => path.includes(p)) || rule.endings.some((e) => path.endsWith(e))) hits.set(category, `the change touches ${raw.slice(0, 80)}`)
    }
  }
  return [...hits].map(([category, reason]) => ({ category, reason }))
}

/* -------------------------------------------------------------------------- */
/* Fenced blocks written by a model                                           */
/* -------------------------------------------------------------------------- */

/** The text of the last fenced block whose info string is `info`, or undefined. One pass over the lines. */
export function lastFencedBlock(output: string, info: string): string | undefined {
  let found: string | undefined
  let open: string[] | undefined
  for (const line of output.slice(0, 200_000).split('\n')) {
    const trimmed = line.trim()
    if (open === undefined) {
      if (trimmed.startsWith('```') && trimmed.slice(3).trim().toLowerCase() === info) open = []
    } else if (trimmed.startsWith('```')) {
      found = open.join('\n')
      open = undefined
    } else open.push(line)
  }
  return found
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
  findings: string[]
}

const clip = (text: string): string => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, MAX_FINDING_CHARS)

/**
 * A reviewer's verdict for one category. Only an explicit `"verdict": "pass"` for the right category passes: a missing,
 * malformed or mismatched block is a failure, because nobody is there to read the answer.
 */
export function parseVerificationVerdict(output: string, category: VerificationCategory): VerificationVerdict {
  const block = lastFencedBlock(output, 'verification')
  const fail = (finding: string): VerificationVerdict => ({ verdict: 'fail', findings: [finding] })
  if (block === undefined) return fail('The review did not end with a verification block, so it counts as failed.')
  let parsed: unknown
  try {
    parsed = JSON.parse(block)
  } catch {
    return fail('The verification block is not valid JSON, so the review counts as failed.')
  }
  const body = parsed as { category?: unknown; verdict?: unknown; findings?: unknown } | null
  if (!body || typeof body !== 'object') return fail('The verification block is not an object, so the review counts as failed.')
  const findings = (Array.isArray(body.findings) ? body.findings : [])
    .slice(0, MAX_FINDINGS)
    .map((f) => (typeof f === 'string' ? f : typeof f === 'object' && f ? [(f as { title?: unknown }).title, (f as { detail?: unknown }).detail].filter((x): x is string => typeof x === 'string').join(': ') : ''))
    .map(clip)
    .filter(Boolean)
  if (body.category !== category) return fail(`The verification block is for "${String(body.category).slice(0, 30)}", not "${category}".`)
  if (body.verdict === 'pass') return { verdict: 'pass', findings }
  return { verdict: 'fail', findings: findings.length > 0 ? findings : ['The review did not approve.'] }
}

/** A command suite passes only on exit code 0 (the engine writes `exit code: N` into a command step's output). */
export function commandVerdict(output: string, category: VerificationCategory): VerificationVerdict {
  // The command's own output may say anything, including "exit code: 0": only the last line, written by the engine, counts.
  const code = /^exit code: (-?\d+)$/i.exec(output.trimEnd().split('\n').pop()?.trim() ?? '')
  if (code?.[1] === '0') return { verdict: 'pass', findings: [] }
  return { verdict: 'fail', findings: [`${VERIFICATION_LABEL[category]}: the command ${code ? `exited with code ${code[1]}` : 'did not finish'}.`] }
}
