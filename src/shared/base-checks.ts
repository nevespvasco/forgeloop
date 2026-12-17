/**
 * The project's checks, run one by one and compared with the branch the task started from (ADR-0150).
 *
 * A project's own checks are shell commands whose output is hostile text. This module is pure and browser-safe: it writes the one script
 * that runs the checks apart from each other, reads the result block that script prints at the very end, and compares two such blocks.
 */

/** The checks, in the order they run. The names are fixed words: nothing the project or a model wrote becomes one. */
export const CHECK_NAMES = ['lint', 'typecheck', 'format', 'test', 'build'] as const
export type CheckName = (typeof CHECK_NAMES)[number]

/** The id of the step that measures the base before the task changes anything. */
export const BASE_CHECKS_ID = 'base-checks'

/** Checks a person would fix by running the project's own formatter or fixer. The others are never touched without a person. */
export const MECHANICAL_CHECKS: readonly CheckName[] = ['format', 'lint']

/** A finding that starts with this says the check already failed on the base: the lifecycle reads it and makes a prerequisite task. */
export const INHERITED_PREFIX = 'Already failing on the base branch'

export type CheckResults = Partial<Record<CheckName, number>>

const MARKER = /^::check (lint|typecheck|format|test|build) (\d{1,3})$/
const FILE_MARKER = /^::file (lint|format) (\S{1,200})$/
const LISTED_MARKER = /^::listed (lint|format)$/
const BEGIN_MARKER = /^::begin (lint|typecheck|format|test|build)$/
const NAME_SET: ReadonlySet<string> = new Set(CHECK_NAMES)
/** Checks whose output names the files that fail. */
export type FileCheckName = 'lint' | 'format'
const MAX_FILES = 200

const RUN_ORDER: readonly CheckName[] = ['typecheck', 'test', 'build', 'lint', 'format']

export interface NamedCheck {
  name: CheckName
  /** A literal command line made of safe tokens, already checked by the caller. */
  line: string
}

/**
 * One script that runs every check on its own (a failing one hides nothing) and ends with a block of `::check <name> <code>` lines.
 * Its exit code is 0 only when every check passed, so everything that only reads the engine's `exit code` line keeps working.
 * A single check is run as it is: there is nothing to tell apart.
 */
export function checksScript(checks: readonly NamedCheck[]): string {
  // The formatter and the linter run last: a command's output is cut from the front when it is long, and a check that prints text can
  // forge a marker, so the two whose sections are read come last, after every check that runs model-written code.
  const safe = checks.filter((c) => NAME_SET.has(c.name) && c.line.trim().length > 0).sort((a, b) => RUN_ORDER.indexOf(a.name) - RUN_ORDER.indexOf(b.name))
  if (safe.length === 0) return 'true'
  if (safe.length === 1) return (safe[0] as NamedCheck).line
  const run = safe.map((c) => `echo; echo "::begin ${c.name}"; ${c.line}; s_${c.name}=$?`)
  const report = safe.map((c) => `echo "::check ${c.name} $s_${c.name}"`)
  const sum = safe.map((c) => `$s_${c.name}`).join(' + ')
  return [...run, 'echo', ...report, `[ $(( ${sum} )) -eq 0 ]`].join('; ')
}

/** What the checks did in one run: the exit code of each, and the files the formatter and the linter named as failing. */
export interface Measure {
  codes: CheckResults
  /** Only for a check whose output could be read: absent means unknown, an empty list means "no file named". */
  files: Partial<Record<FileCheckName, string[]>>
}

/** A path that is safe to print inside single quotes and to compare: relative, no `..`, plain characters. */
export function safeRelPath(path: string): string | undefined {
  const p = path.replace(/^\.\//, '')
  if (p.length === 0 || p.length > 200 || p.startsWith('/') || !/^[A-Za-z0-9_@%+=:,./-]+$/.test(p)) return undefined
  return p.split('/').some((seg) => seg === '..' || seg === '') ? undefined : p
}

function tailBlock(output: string): string[] | undefined {
  const lines = output.trimEnd().split('\n')
  if (!/^exit code: -?\d+$/i.test((lines.pop() ?? '').trim())) return undefined
  const found: string[] = []
  for (let i = lines.length - 1; i >= 0 && found.length < 400; i--) {
    const line = (lines[i] ?? '').trim()
    if (!MARKER.test(line) && !FILE_MARKER.test(line) && !LISTED_MARKER.test(line)) break
    found.unshift(line)
  }
  return found.length > 0 ? found : undefined
}

/**
 * The exit codes in the result block at the end of a command step's output, or undefined when there is none (a single check, a timeout,
 * an old run). The engine writes the last line; the block sits just above it. A command can print marker lines too, so only the
 * contiguous run right above the engine's line counts and, for a name seen twice, the later line wins: the real block is the last.
 */
export function parseCheckResults(output: string): CheckResults | undefined {
  const found = tailBlock(output)
  if (!found) return undefined
  const results: CheckResults = {}
  for (const line of found) {
    const m = MARKER.exec(line)
    if (m) results[m[1] as CheckName] = Number(m[2])
  }
  return Object.keys(results).length > 0 ? results : undefined
}

/** The text one check printed: from its `::begin` line to the next one, or to the result block. */
function section(output: string, name: CheckName): string {
  const lines = output.split('\n')
  let at = -1
  for (let i = lines.length - 1; i >= 0; i--) if ((lines[i] ?? '').trim() === `::begin ${name}`) { at = i; break }
  if (at < 0) return ''
  const body: string[] = []
  for (let i = at + 1; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim()
    if (BEGIN_MARKER.test(line) || line.startsWith('::check ') ) break
    body.push(lines[i] ?? '')
  }
  return body.join('\n')
}

const STRIP = /\u001b\[[0-9;]*m/g

/** The files a formatter check named: Prettier writes one `[warn] path` line per file and a summary line. */
function formatFiles(text: string, root: string | undefined): string[] {
  const files: string[] = []
  for (const raw of text.replace(STRIP, '').split('\n')) {
    const m = /^\[warn\] (\S.*)$/.exec(raw.trim())
    if (!m || /^(Code style issues|Run Prettier|Error occurred)/i.test(m[1] as string)) continue
    files.push(m[1] as string)
  }
  return normalise(files, root)
}

/** The files a linter named: the default stylish report has the path alone on a line, and the problems indented under it. */
function lintFiles(text: string, root: string | undefined): string[] {
  const lines = text.replace(STRIP, '').split('\n')
  const files: string[] = []
  for (let i = 0; i + 1 < lines.length; i++) {
    const line = lines[i] ?? ''
    if (/^\s/.test(line) || !/\.[A-Za-z0-9]{1,8}$/.test(line.trim()) || /\s/.test(line.trim())) continue
    if (/^\s+\d+:\d+\s/.test(lines[i + 1] ?? '')) files.push(line.trim())
  }
  return normalise(files, root)
}

function normalise(files: string[], root: string | undefined): string[] {
  const out = new Set<string>()
  const prefix = root ? `${root.replace(/\/+$/, '')}/` : undefined
  for (const f of files) {
    const rel = prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f
    const safe = safeRelPath(rel)
    if (safe) out.add(safe)
    if (out.size >= MAX_FILES) break
  }
  return [...out].sort((a, b) => a.localeCompare(b))
}

/** Codes and failing files from a command step's output. `root` is the folder the checks ran in, to read absolute paths as relative. */
export function parseMeasure(output: string, root?: string): Measure | undefined {
  const codes = parseCheckResults(output)
  if (!codes) return undefined
  const files: Measure['files'] = {}
  const block = tailBlock(output) ?? []
  // A replayed measurement (a step that only prints a stored one) carries its lists in the block; a live run has the checks' own output,
  // and then nothing in the block is believed but the codes.
  const live = /^::begin /m.test(output)
  for (const name of ['format', 'lint'] as const) {
    if (codes[name] === undefined) continue
    if (!live) {
      if (block.includes(`::listed ${name}`))
        files[name] = block.map((l) => FILE_MARKER.exec(l)).filter((m): m is RegExpExecArray => !!m && m[1] === name).map((m) => m[2] as string)
    } else {
      const text = section(output, name)
      const list = name === 'format' ? formatFiles(text, root) : lintFiles(text, root)
      // A failing check that named no file we could read is unknown, not "no file".
      if (list.length > 0) files[name] = list
    }
  }
  return { codes, files }
}

/**
 * The same measurement as literal lines, to replay it in a step that only prints it. Only fixed names, whole numbers and safe relative
 * paths go in; a list with any path that cannot be written safely is dropped whole (unknown, never a shorter list).
 */
export function measureLines(m: Measure): string[] {
  const lines = CHECK_NAMES.filter((n) => typeof m.codes[n] === 'number' && Number.isInteger(m.codes[n]) && (m.codes[n] as number) >= 0 && (m.codes[n] as number) < 1000).map((n) => `::check ${n} ${m.codes[n]}`)
  for (const name of ['format', 'lint'] as const) {
    const list = m.files[name]
    if (!list || m.codes[name] === undefined) continue
    const safe = list.map(safeRelPath)
    if (safe.some((p) => p === undefined) || list.length > MAX_FILES) continue
    lines.unshift(...safe.map((p) => `::file ${name} ${p}`), `::listed ${name}`)
  }
  return lines
}

export interface CheckComparison {
  /** Failing and not the base's doing: the task has to fix these. */
  failing: { name: CheckName; code: number; files?: string[] }[]
  /** Failing on the base too, and a check a formatter or fixer settles: not counted against the task, but said. */
  inherited: { name: CheckName; code: number }[]
  /** Failing on the base too, and not a mechanical check: the task cannot make it pass, so a prerequisite is needed. */
  blockedByBase: { name: CheckName; code: number }[]
}

/**
 * What each failing check is, given what the same checks did on the base. Without a measurement every failure is the task's. A
 * formatter or linter that failed on the base too only counts for the files it names now and did not name there; with no readable
 * list it is the base's doing.
 */
export function compareChecks(now: Measure | CheckResults, base: Measure | CheckResults | undefined): CheckComparison {
  const n = asMeasure(now)
  const b = base ? asMeasure(base) : undefined
  const out: CheckComparison = { failing: [], inherited: [], blockedByBase: [] }
  for (const name of CHECK_NAMES) {
    const code = n.codes[name]
    if (code === undefined || code === 0) continue
    const before = b?.codes[name]
    if (before === undefined || before === 0) out.failing.push({ name, code })
    else if (MECHANICAL_CHECKS.includes(name)) {
      const nowFiles = n.files[name as FileCheckName]
      const baseFiles = b?.files[name as FileCheckName]
      // One list readable and the other not (output cut from the front, say) cannot be compared: that is the task's to answer for. Neither
      // readable is a tool we do not know, and then the base's doing.
      const fresh = nowFiles && baseFiles ? nowFiles.filter((f) => !baseFiles.includes(f)) : []
      if (fresh.length > 0) out.failing.push({ name, code, files: fresh.slice(0, 20) })
      else if (!nowFiles !== !baseFiles) out.failing.push({ name, code })
      else out.inherited.push({ name, code })
    } else out.blockedByBase.push({ name, code })
  }
  return out
}

function asMeasure(m: Measure | CheckResults): Measure {
  return 'codes' in m && 'files' in m ? (m as Measure) : { codes: m as CheckResults, files: {} }
}

/** Finding lines for a comparison, in fixed words. */
export function comparisonFindings(c: CheckComparison): { findings: string[]; warnings: string[] } {
  return {
    findings: [
      ...c.failing.map((f) => `Project checks: ${f.name} failed with exit code ${f.code}${f.files?.length ? `, in files it did not fail on before: ${f.files.join(', ')}` : ''}.`),
      ...c.blockedByBase.map((f) => `${INHERITED_PREFIX}: ${f.name} (exit code ${f.code}). The task cannot make it pass; a task to fix the base comes first.`)
    ],
    warnings: c.inherited.map((f) => `${f.name} already failed on the base branch before this task (exit code ${f.code}); it is not counted against the task.`)
  }
}

/** Whether a finding says the base itself is what fails. */
export function isInheritedFinding(finding: string): boolean {
  return finding.startsWith(INHERITED_PREFIX)
}
