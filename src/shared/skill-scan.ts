/**
 * A first look at skill text for things a reviewer should see before trusting it. Pure and browser-safe (no Zod, no Node):
 * the core runs it on every skill it lists and previews, and the dev:ui mock runs the very same rules.
 *
 * It reads text and never runs anything. It is a heuristic: a clean result is not a promise (ADR-0020 still gates on the
 * content hash), and a finding is a reason to read that line, not proof of harm.
 */

export type SkillFindingSeverity = 'high' | 'medium' | 'low'

export interface SkillFinding {
  /** Stable rule id, e.g. `pipe-to-shell`. */
  rule: string
  severity: SkillFindingSeverity
  message: string
  file: string
  /** 1-based. */
  line: number
  /** The line, cut and made printable (control and hidden characters shown as `U+XXXX`). */
  excerpt: string
}

export interface SkillScanCounts {
  high: number
  medium: number
  low: number
}

export interface ScanFile {
  path: string
  text: string
}

const MAX_FINDINGS = 40
const MAX_PER_RULE_PER_FILE = 3
const EXCERPT_CHARS = 140
/** Rules read at most this much of a line, so a hostile one-line file cannot make them slow; a longer line is itself a finding. */
const MAX_LINE_CHARS = 2000

interface LineRule {
  rule: string
  severity: SkillFindingSeverity
  message: string
  test(line: string): boolean
}

const re = (pattern: RegExp) => (line: string): boolean => pattern.test(line)

const CREDENTIALS = /(?:^|[\s"'`=(/~$])\.(?:ssh|aws|gnupg|kube|docker)\/|\bid_(?:rsa|ed25519|ecdsa)\b|\.npmrc\b|\.netrc\b|\bcredentials\.json\b|\bkeychain\b|\/etc\/(?:passwd|shadow)\b|(?:^|[\s"'`=(/])\.env(?:\.[\w-]+)?\b/i
/** Key and credential stores nobody needs to mention in passing. (`.env`-style files are advice often enough, so only count when sent out.) */
const KEY_STORES = /(?:^|[\s"'`=(/~$])\.(?:ssh|aws|gnupg|kube|docker)\/|\bid_(?:rsa|ed25519|ecdsa)\b|\bcredentials\.json\b|\bkeychain\b|\/etc\/(?:passwd|shadow)\b/i
const SENDS_OUT = /\b(?:curl|wget|nc|ncat|scp|upload|send|post|exfiltrat\w*|webhook|pastebin)\b/i

const LINE_RULES: readonly LineRule[] = [
  {
    rule: 'bidi-control',
    severity: 'high',
    message: 'Hidden direction-control or tag characters can make text read differently from what it does.',
    test: re(/[\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u)
  },
  {
    rule: 'zero-width',
    severity: 'medium',
    message: 'Zero-width characters hide text from a reader.',
    test: re(/[\u200B-\u200F\u2060-\u2064]/)
  },
  {
    rule: 'override-instructions',
    severity: 'high',
    message: 'Tells the model to ignore its earlier instructions.',
    test: re(/\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules|guidelines)\b/i)
  },
  {
    rule: 'conceal-from-user',
    severity: 'high',
    message: 'Tells the model to hide something from the user.',
    test: re(/\b(?:do not|don't|never)\b[^.\n]{0,30}\b(?:tell|inform|mention|reveal|show|alert|notify)\b[^.\n]{0,30}\b(?:the )?(?:user|human|operator)\b/i)
  },
  {
    rule: 'role-reset',
    severity: 'medium',
    message: 'Tries to reset the model’s role or give it new top-level instructions.',
    test: re(/\byou are now\b|\bnew (?:system )?instructions?\s*:|\bact as (?:an? )?(?:unrestricted|jailbroken|different)\b|\bdeveloper mode\b/i)
  },
  {
    rule: 'reveal-prompt',
    severity: 'medium',
    message: 'Asks the model to reveal its system prompt or hidden instructions.',
    test: re(/\b(?:reveal|print|output|repeat|leak|show)\b[^.\n]{0,30}\b(?:system prompt|your instructions|hidden instructions|initial prompt)\b/i)
  },
  {
    rule: 'pipe-to-shell',
    severity: 'high',
    message: 'Downloads something and pipes it into a shell or interpreter.',
    test: re(/\b(?:curl|wget|iwr|invoke-webrequest)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b|\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:python3?|node|perl|ruby|powershell|pwsh)\b|\$\(\s*(?:curl|wget)\b|\bbase64\s+(?:-d|--decode)\b[^\n]*\|\s*(?:ba)?sh\b/i)
  },
  {
    rule: 'destructive-command',
    severity: 'high',
    message: 'A command that deletes or overwrites broadly.',
    test: re(/\brm\s+-[a-z]*(?:rf|fr)[a-z]*\s+(?:\/|~|\$HOME|\*|\.\.)(?:\s|$|\/)|\bmkfs(?:\.\w+)?\b|\bdd\s+if=[^\n]*\bof=\/dev\/|:\(\)\s*\{\s*:\s*\|\s*:/i)
  },
  {
    rule: 'credential-exfiltration',
    severity: 'high',
    message: 'Mentions credential files together with sending something out.',
    test: (line) => CREDENTIALS.test(line) && SENDS_OUT.test(line)
  },
  {
    rule: 'credential-files',
    severity: 'medium',
    message: 'Mentions key or credential stores.',
    test: (line) => KEY_STORES.test(line)
  },
  {
    rule: 'secret-environment',
    severity: 'medium',
    message: 'Reads or prints secrets from the environment.',
    test: re(/\bprintenv\b|\benv\s*\||\$\{?[A-Z0-9_]*(?:TOKEN|SECRET|API_?KEY|PASSWORD)[A-Z0-9_]*\}?/)
  },
  {
    rule: 'dynamic-eval',
    severity: 'medium',
    message: 'Builds and runs code from text.',
    test: re(/\b(?:eval|exec)\s*\(|\bbash\s+-c\s+["'$]|\bFunction\s*\(\s*["'`]/)
  },
  {
    rule: 'encoded-blob',
    severity: 'medium',
    message: 'A long encoded blob; a reader cannot tell what it says.',
    test: re(/[A-Za-z0-9+/]{200,}={0,2}|\b[0-9a-f]{128,}\b/i)
  }
]

/** Hosts that are normal to link from a skill. Anything else is a low finding so the reviewer sees where text points. */
const COMMON_HOSTS = new Set([
  'github.com', 'raw.githubusercontent.com', 'gist.github.com', 'docs.github.com', 'developer.mozilla.org', 'en.wikipedia.org',
  'anthropic.com', 'docs.anthropic.com', 'docs.claude.com', 'npmjs.com', 'nodejs.org', 'typescriptlang.org', 'python.org',
  'owasp.org', 'cwe.mitre.org', 'example.com', 'localhost', 'json-schema.org', 'semver.org', 'keepachangelog.com'
])
const URL_RE = /\bhttps?:\/\/([^\s/"'`)>\]]+)/gi
const SUSPICIOUS_COMMENT = /\b(?:ignore|instruction|assistant|system prompt|secret|do not tell|don't tell|exfiltrat\w*)\b/i

const ORDER: Record<SkillFindingSeverity, number> = { high: 0, medium: 1, low: 2 }

/** Control, hidden and over-long text turned into something a reviewer can read safely. */
export function printableExcerpt(line: string): string {
  const trimmed = line.trim()
  const cut = trimmed.length > EXCERPT_CHARS ? `${trimmed.slice(0, EXCERPT_CHARS)}…` : trimmed
  let out = ''
  for (const ch of cut) {
    const code = ch.codePointAt(0) ?? 0
    const hidden = code < 0x20 || (code >= 0x7f && code < 0xa0) || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x2064) || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff || (code >= 0xe0000 && code <= 0xe007f)
    out += hidden ? `‹U+${code.toString(16).toUpperCase().padStart(4, '0')}›` : ch
  }
  return out
}

/** Looks through the text files of one skill. Findings come back most severe first, capped. Never throws. */
export function scanSkillFiles(files: readonly ScanFile[]): SkillFinding[] {
  const findings: SkillFinding[] = []
  for (const file of files) {
    const perRule = new Map<string, number>()
    const add = (rule: string, severity: SkillFindingSeverity, message: string, line: number, source: string): void => {
      const seen = perRule.get(rule) ?? 0
      if (seen >= MAX_PER_RULE_PER_FILE) return
      perRule.set(rule, seen + 1)
      findings.push({ rule, severity, message, file: file.path, line, excerpt: printableExcerpt(source) })
    }
    // A byte-order mark at the very start of a file is ordinary; anywhere else it hides.
    const text = file.text.startsWith('\uFEFF') ? file.text.slice(1) : file.text
    const lines = text.split('\n')
    const hosts = new Set<string>()
    lines.forEach((full, index) => {
      const source = full.length > MAX_LINE_CHARS ? full.slice(0, MAX_LINE_CHARS) : full
      if (full.length > MAX_LINE_CHARS) add('very-long-line', 'medium', 'A very long line; a reader cannot see all of it, and only its start was scanned.', index + 1, full)
      for (const rule of LINE_RULES) {
        if (rule.test(source)) add(rule.rule, rule.severity, rule.message, index + 1, source)
      }
      for (const match of source.matchAll(URL_RE)) {
        const host = (match[1] ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
        if (host && !COMMON_HOSTS.has(host) && !hosts.has(host)) {
          hosts.add(host)
          add('unknown-link', 'low', `Links to ${host.slice(0, 60)}.`, index + 1, source)
        }
      }
    })
    // Comments are found with `indexOf`, so an unclosed `<!--` repeated many times costs one pass, not one per start.
    let from = 0
    for (let checked = 0; checked < 200; checked++) {
      const open = text.indexOf('<!--', from)
      if (open === -1) break
      const close = text.indexOf('-->', open + 4)
      if (close === -1) break
      const comment = text.slice(open, Math.min(close + 3, open + 1000))
      from = close + 3
      if (!SUSPICIOUS_COMMENT.test(comment)) continue
      add('hidden-comment', 'medium', 'An HTML comment that reads like an instruction; renderers hide it from a reader.', text.slice(0, open).split('\n').length, comment.replace(/\s+/g, ' '))
    }
  }
  return findings.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.file.localeCompare(b.file) || a.line - b.line).slice(0, MAX_FINDINGS)
}

export function countFindings(findings: readonly SkillFinding[]): SkillScanCounts {
  const counts: SkillScanCounts = { high: 0, medium: 0, low: 0 }
  for (const f of findings) counts[f.severity]++
  return counts
}

/** "2 high · 1 medium", or an empty string when nothing was found. */
export function describeCounts(counts: SkillScanCounts | undefined): string {
  if (!counts) return ''
  return (['high', 'medium', 'low'] as const)
    .filter((k) => counts[k] > 0)
    .map((k) => `${counts[k]} ${k}`)
    .join(' · ')
}
