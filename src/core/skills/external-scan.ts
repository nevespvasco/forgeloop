import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { printableExcerpt, type SkillFinding, type SkillFindingSeverity } from '@shared/skill-scan'
import { AppError } from '../errors'
import { commandEnv } from '../exec'
import type { BundleFile } from './bundle'

/**
 * Optional second opinion from an installed skill scanner (Cisco's `skill-scanner`), run on a staged copy of a skill's text
 * (ADR-0077). The program is the user's own, named in their settings; it is started with an argument vector, never a shell,
 * with an allow-listed environment and a time limit. Its JSON is hostile input: every field is checked, capped and made
 * printable, and anything unreadable is dropped. It only ever adds hints for a reviewer; it never gates trust.
 */

export const EXTERNAL_SCAN_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const MAX_FINDINGS = 40
const MAX_ANALYZERS = 20

const FindingSchema = z.object({
  rule_id: z.string().max(100).catch('unknown'),
  severity: z.string().max(20).catch('LOW'),
  title: z.string().max(300).optional().catch(undefined),
  description: z.string().max(2000).optional().catch(undefined),
  file_path: z.string().max(300).optional().catch(undefined),
  line_number: z.number().int().min(0).max(10_000_000).optional().catch(undefined),
  snippet: z.string().max(2000).optional().catch(undefined)
})
const OutputSchema = z.object({
  findings: z.array(z.unknown()).max(1000).optional().catch(undefined),
  analyzers_used: z.array(z.string().max(60)).max(MAX_ANALYZERS).optional().catch(undefined)
})

const SEVERITY: Record<string, SkillFindingSeverity> = { CRITICAL: 'high', HIGH: 'high', MEDIUM: 'medium' }
const ORDER: Record<SkillFindingSeverity, number> = { high: 0, medium: 1, low: 2 }

/** The JSON object in the scanner's output: the whole text, or what lies between its first `{` and last `}` (log lines around it). */
function jsonObjectIn(text: string): unknown {
  const attempts = [text.trim(), text.slice(Math.max(0, text.indexOf('{')), text.lastIndexOf('}') + 1)]
  for (const candidate of attempts) {
    try {
      const value: unknown = JSON.parse(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      /* try the next */
    }
  }
  return undefined
}

/** The scanner's report as findings in the app's own shape. Pure; never throws. */
export function parseScannerOutput(stdout: string): { findings: SkillFinding[]; analyzers: string[] } | undefined {
  const raw = jsonObjectIn(stdout)
  const parsed = OutputSchema.safeParse(raw)
  if (!raw || !parsed.success) return undefined
  const findings: SkillFinding[] = []
  for (const item of parsed.data.findings ?? []) {
    const f = FindingSchema.safeParse(item)
    if (!f.success) continue
    const d = f.data
    const message = (d.title ?? d.description ?? d.rule_id).replace(/\s+/g, ' ').trim().slice(0, 200)
    // A path from the report is only ever shown: made relative to the skill folder, no `..` or empty parts, plain characters.
    const file =
      (d.file_path ?? 'SKILL.md')
        .replace(/^.*?\/skill\//, '')
        .replace(/[^\w ./@+-]/g, '_')
        .split('/')
        .filter((part) => part !== '' && part !== '.' && part !== '..')
        .join('/')
        .slice(0, 200) || 'SKILL.md'
    findings.push({
      rule: `scanner:${d.rule_id.replace(/[^\w.-]/g, '_').slice(0, 60)}`,
      severity: SEVERITY[d.severity.toUpperCase()] ?? 'low',
      message: message || 'Reported by the skill scanner.',
      file,
      line: Math.max(1, d.line_number ?? 1),
      excerpt: printableExcerpt(d.snippet ?? d.description ?? '')
    })
  }
  findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line)
  return { findings: findings.slice(0, MAX_FINDINGS), analyzers: [...new Set(parsed.data.analyzers_used ?? [])].slice(0, MAX_ANALYZERS) }
}

const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\\]+$/

/** Writes the skill's text files under a fresh private folder; returns the skill folder. Refuses a path that could leave it. */
async function stage(files: readonly BundleFile[]): Promise<{ root: string; skill: string }> {
  const root = await mkdtemp(join(tmpdir(), 'forgeloop-scan-'))
  await chmod(root, 0o700)
  const skill = join(root, 'skill')
  await mkdir(skill, { recursive: true })
  for (const file of files) {
    if (!SAFE_PATH.test(file.path)) continue
    const target = join(skill, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.text, { mode: 0o600 })
  }
  return { root, skill }
}

export interface ExternalScanOptions {
  /** The program to run: a name on PATH or a path. Never run through a shell. */
  command: string
  files: readonly BundleFile[]
  /** Also use the scanner's cloud analyzer. The skill's text then leaves this computer; the token goes in the environment only. */
  cloud: boolean
  token?: string | undefined
  timeoutMs?: number
}

/** Runs the scanner on a staged copy and returns what it found. Throws an `AppError` the user can read. */
export async function runExternalScan(options: ExternalScanOptions): Promise<{ findings: SkillFinding[]; analyzers: string[] }> {
  const command = options.command.trim()
  if (!command || command.length > 300 || /[\0\r\n]/.test(command)) throw new AppError('The skill scanner command is not valid. Set it in Settings → Skills.', 'invalid')
  if (options.cloud && !options.token) throw new AppError('The cloud analyzer needs its API key. Add it in Settings → Skills.', 'config')
  const { root, skill } = await stage(options.files)
  try {
    const args = ['scan', skill, '--format', 'json', ...(options.cloud ? ['--use-aidefense'] : [])]
    const env = { ...commandEnv(), ...(options.cloud && options.token ? { AI_DEFENSE_API_KEY: options.token } : {}) }
    const { stdout, stderr, code, killed, missing } = await new Promise<{ stdout: string; stderr: string; code: number | undefined; killed: boolean; missing: boolean }>((resolve) => {
      execFile(command, args, { env, cwd: root, timeout: options.timeoutMs ?? EXTERNAL_SCAN_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true }, (error, out, err) => {
        const e = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null
        resolve({ stdout: String(out), stderr: String(err), code: typeof e?.code === 'number' ? e.code : e ? 1 : 0, killed: !!e?.killed, missing: e?.code === 'ENOENT' })
      })
    })
    if (missing) throw new AppError(`Could not start “${command}”. Install it (for example \`pip install cisco-ai-skill-scanner\`) or set its path in Settings → Skills.`, 'config')
    if (killed) throw new AppError('The skill scanner took too long and was stopped.', 'timeout')
    // The scanner may exit non-zero when it has findings; what counts is whether it produced a report.
    const report = parseScannerOutput(stdout)
    if (!report) {
      const why = (options.token ? stderr.split(options.token).join('•••') : stderr).replace(/\s+/g, ' ').trim().slice(0, 300)
      throw new AppError(`The skill scanner did not produce a report${code ? ` (exit ${code})` : ''}.${why ? ` ${why}` : ''}`, 'unknown')
    }
    return report
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

