/**
 * An offline scan of the lines a diff adds, for things that look like credentials (ADR-0107). A hint with a name and a place, never the
 * value: it keeps no match text. Linear in the size of the diff, capped in lines, line length and findings.
 */

export interface SecretHit {
  file: string
  line: number
  kind: string
}

const MAX_LINES = 200_000
const MAX_LINE_CHARS = 2_000
const MAX_HITS = 20

/** The match of each pattern is what gets judged as a placeholder, never the rest of the line. */
const PATTERNS: readonly [string, RegExp][] = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['an AWS secret key', /\baws_?secret_?access_?key\b["']?\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/i],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['an API key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['a Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/],
  ['a webhook signing secret', /\bwhsec_[A-Za-z0-9]{16,}\b/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
  ['a password in a connection URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]{4,}@[^\s/]+/i],
  ['a secret assigned in code', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i]
]

/** An environment file adds `KEY=value` without quotes: a long value under a secret-looking name is a finding. */
const ENV_FILE = /(?:^|\/)\.env(?:\.[\w.-]+)?$/
const ENV_SECRET = /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE_?KEY)[A-Z0-9_]*\s*=\s*([^\s#]{12,})/

/** Placeholders and examples are not findings: judged on the matched text, with whole words (`latest` is not `test`). */
const PLACEHOLDER = /(?:example|placeholder|changeme|your[_-]|xxxx|\*{4}|<[^<>\n]{1,80}>|\$\{|process\.env|\b(?:test|dummy|fake)\b|_test_)/i

export interface SecretScan {
  hits: SecretHit[]
  /** Why the scan did not see everything, or null. An incomplete scan is a doubt, never a clean answer. */
  incomplete: string | null
}

/** The added lines of a unified diff that look like credentials, in order, with the file and the line in the new file. */
export function scanDiff(diff: string): SecretScan {
  const hits: SecretHit[] = []
  let incomplete: string | null = null
  let file = ''
  let line = 0
  let seen = 0
  for (const raw of diff.split('\n')) {
    if (++seen > MAX_LINES) {
      incomplete = `the diff has more than ${MAX_LINES} lines`
      break
    }
    if (hits.length >= MAX_HITS) break
    if (raw.startsWith('+++ ')) {
      file = diffPath(raw.slice(4))
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw)
    if (hunk) {
      line = Number(hunk[1]) - 1
      continue
    }
    if (raw.startsWith('-') || raw.startsWith('\\')) continue
    line++
    if (!raw.startsWith('+') || !file || file === '/dev/null') continue
    if (raw.length - 1 > MAX_LINE_CHARS) incomplete ??= `a line is longer than ${MAX_LINE_CHARS} characters`
    const text = raw.slice(1, 1 + MAX_LINE_CHARS)
    let found = false
    for (const [kind, pattern] of PATTERNS) {
      const match = pattern.exec(text)
      if (match && !PLACEHOLDER.test(match[0])) {
        hits.push({ file, line, kind })
        found = true
        break
      }
    }
    if (!found && ENV_FILE.test(file)) {
      const value = ENV_SECRET.exec(text)?.[1]
      if (value && !PLACEHOLDER.test(value)) hits.push({ file, line, kind: 'a secret in an environment file' })
    }
  }
  return { hits, incomplete }
}

export function scanDiffForSecrets(diff: string): SecretHit[] {
  return scanDiff(diff).hits
}

/** A path from a `+++` header: git quotes one with unusual characters and writes bytes as octal escapes, so it is unquoted and decoded. */
export function diffPath(header: string): string {
  let path = header.trim()
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) {
    const bytes: number[] = []
    const inner = path.slice(1, -1)
    for (let i = 0; i < inner.length; i++) {
      const octal = /^\\([0-7]{3})/.exec(inner.slice(i, i + 4))
      if (octal) {
        bytes.push(Number.parseInt(octal[1] as string, 8))
        i += 3
      } else if (inner[i] === '\\' && i + 1 < inner.length) {
        bytes.push(...Buffer.from(({ n: '\n', t: '\t' } as Record<string, string>)[inner[i + 1] as string] ?? (inner[i + 1] as string)))
        i++
      } else bytes.push(...Buffer.from(inner[i] as string))
    }
    path = Buffer.from(bytes).toString('utf8')
  }
  return path.replace(/^[ab]\//, '')
}

/** One line per finding, for a warning: where and what kind, never the text. */
export function secretWarnings(hits: readonly SecretHit[]): string[] {
  return hits.map((h) => `Possible ${h.kind} at ${h.file}:${h.line}`)
}
