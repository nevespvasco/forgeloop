/**
 * Environment files for a task's worktree (ADR-0098). The app reads the file, never the model. It reports KEY NAMES only, writes a
 * copy without anything that looks like production, and keeps values out of every event, log and error.
 */
import { execFile } from 'node:child_process'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { sandboxScratchFor } from '../../providers/command-access'

const run = promisify(execFile)

/** Files the app may copy. `.env.production*` and the like are never read here. */
export const COPYABLE_ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local', '.env.test', '.env.test.local'] as const
const EXAMPLE_FILES = ['.env.example', '.env.sample', '.env.template'] as const

export interface EnvEntry {
  key: string
  value: string
}

/** `KEY=value` lines. Comments, blanks and `export ` are handled; a quoted value loses its quotes. Not a full dotenv: enough to filter. */
export function parseEnv(text: string): EnvEntry[] {
  const entries: EnvEntry[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let value = (m[2] ?? '').trim()
    if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) value = value.slice(1, -1)
    entries.push({ key: m[1] as string, value })
  }
  return entries
}

// Anywhere in the value, not only at its start: `Bearer sk_live_…` and a key inside a longer string are as live as a bare one.
const LIVE_PREFIXES = /(?:^|[^A-Za-z0-9])(?:sk|pk|rk)_live_[A-Za-z0-9]|\bwhsec_[A-Za-z0-9]{8,}|^live_[A-Za-z0-9]{8,}|\bAKIA[0-9A-Z]{16}\b/
/** A name word that means production. Whole words only: `PRODUCT_ID` is not production. */
const PROD_KEY_WORDS = /(?:^|[_.-])(?:PROD|PRODUCTION|LIVE)(?:$|[_.-])/i

function hostsOf(value: string): string[] {
  const hosts: string[] = []
  for (const m of value.matchAll(/(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s/@:]+(?::[^\s/@]*)?@)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,}|[a-z0-9-]+)(?::\d+)?(?:\/|$|\?)/gi)) if (m[1]) hosts.push(m[1].toLowerCase())
  return hosts
}

export type EnvClass = 'prod' | 'dev'

/**
 * Production by VALUE first (the same key often holds a dev or a prod value): a live key prefix, a host the person marked as
 * production, or a host with a `prod` label. A key NAME with PROD/LIVE counts too, unless its value is clearly local.
 */
export function classifyEntry(entry: EnvEntry, prodHosts: readonly string[]): EnvClass {
  const value = entry.value
  if (LIVE_PREFIXES.test(value)) return 'prod'
  const marked = prodHosts.map((h) => h.trim().toLowerCase()).filter(Boolean)
  const hosts = hostsOf(value)
  if (marked.length && hosts.some((h) => marked.some((m) => h === m || h.endsWith(`.${m}`) || h.includes(m)))) return 'prod'
  if (hosts.some((h) => h.split(/[.-]/).includes('prod') || h.split(/[.-]/).includes('production'))) return 'prod'
  const local = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(value.replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?/i, ''))
  if (PROD_KEY_WORDS.test(entry.key) && !local && value !== '') return 'prod'
  return 'dev'
}

export interface FilterOptions {
  prodHosts: readonly string[]
  /** Values the person chose for specific keys on the worktree. Applied to the key whatever the file said. */
  overrides?: Readonly<Record<string, string>>
  /** Keys allowed to keep a production value. */
  exceptions?: readonly string[]
  /** Keys the project needs (from the example file). */
  required?: readonly string[]
}

export interface FilteredEnv {
  /** The text to write on the worktree. Never put it in an event, a log or a message. */
  text: string
  /** Names only. */
  kept: string[]
  removed: string[]
  overridden: string[]
  /** Required names with no usable value once production values are out. */
  missing: string[]
  /** Names that kept a production value because the person allowed it. */
  allowedProd: string[]
}

export function filterEnv(entries: readonly EnvEntry[], options: FilterOptions): FilteredEnv {
  const overrides = options.overrides ?? {}
  const exceptions = new Set(options.exceptions ?? [])
  const out: EnvEntry[] = []
  const removed: string[] = []
  const overridden: string[] = []
  const allowedProd: string[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    seen.add(entry.key)
    if (Object.hasOwn(overrides, entry.key)) {
      out.push({ key: entry.key, value: overrides[entry.key] as string })
      overridden.push(entry.key)
      continue
    }
    if (classifyEntry(entry, options.prodHosts) === 'prod') {
      if (exceptions.has(entry.key)) {
        out.push(entry)
        allowedProd.push(entry.key)
      } else removed.push(entry.key)
      continue
    }
    out.push(entry)
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!seen.has(key)) {
      out.push({ key, value })
      overridden.push(key)
    }
  }
  const have = new Set(out.map((e) => e.key))
  const missing = (options.required ?? []).filter((k) => !have.has(k))
  return { text: out.map((e) => `${e.key}=${quote(e.value)}`).join('\n') + (out.length ? '\n' : ''), kept: out.map((e) => e.key), removed, overridden, missing, allowedProd }
}

function quote(value: string): string {
  return /^[A-Za-z0-9_./:@+-]*$/.test(value) ? value : JSON.stringify(value)
}

export interface EnvReport {
  files: string[]
  /** Names present in the files the app may copy. */
  present: string[]
  /** Names the example file lists. */
  required: string[]
  /** Required and not present. */
  missing: string[]
  /** Present, but the value looks like production and nothing allows it. */
  suspectedProd: string[]
}

async function readIfThere(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').catch(() => undefined)
}

/** Reads the project's environment files for names and classification only. The result carries no value. */
export async function inspectEnv(projectRoot: string, options: Omit<FilterOptions, 'required'>): Promise<{ report: EnvReport; entries: EnvEntry[] }> {
  const files: string[] = []
  const merged = new Map<string, EnvEntry>()
  for (const name of COPYABLE_ENV_FILES) {
    const text = await readIfThere(join(projectRoot, name))
    if (text === undefined) continue
    files.push(name)
    for (const e of parseEnv(text)) merged.set(e.key, e)
  }
  const required: string[] = []
  for (const name of EXAMPLE_FILES) {
    const text = await readIfThere(join(projectRoot, name))
    if (text === undefined) continue
    for (const e of parseEnv(text)) if (!required.includes(e.key)) required.push(e.key)
    break
  }
  const entries = [...merged.values()]
  const filtered = filterEnv(entries, { ...options, required })
  return {
    entries,
    report: { files, present: entries.map((e) => e.key), required, missing: filtered.missing, suspectedProd: filtered.removed }
  }
}

/** The worktree must never be able to commit its `.env`: git is told to ignore it in the repository's own exclude file. */
export async function ensureIgnored(worktree: string, file = '.env'): Promise<void> {
  const ignored = await run('git', ['check-ignore', '-q', '--', file], { cwd: worktree }).then(() => true, () => false)
  if (ignored) return
  const { stdout } = await run('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: worktree })
  // In a linked worktree git answers with an ABSOLUTE path; `resolve` keeps it, and still joins a relative one to the worktree.
  const target = resolve(worktree, stdout.trim())
  await mkdir(dirname(target), { recursive: true })
  await appendFile(target, `\n${file}\n`)
}

/**
 * Deletes the agent's scratch folder of a worktree (ADR-0158): the folder next to it that `sandboxScratchFor` names, never the worktree. A
 * link in its place is removed, never followed; `rm` does not follow the links inside it either.
 */
export async function removeScratch(worktree: string): Promise<void> {
  await rm(sandboxScratchFor(worktree), { recursive: true, force: true })
}

/**
 * Writes the filtered `.env` into a worktree (mode 0600, ignored by git). Returns names only. A required key that only exists with
 * a production value is reported as missing, so the task is blocked instead of started without it.
 */
export async function writeWorktreeEnv(projectRoot: string, worktree: string, options: FilterOptions): Promise<Omit<FilteredEnv, 'text'>> {
  const { entries, report } = await inspectEnv(projectRoot, options)
  const filtered = filterEnv(entries, { ...options, required: report.required })
  if (filtered.kept.length) {
    await ensureIgnored(worktree)
    await writeFile(join(worktree, '.env'), filtered.text, { mode: 0o600 })
  }
  const { text: _text, ...names } = filtered
  return names
}
