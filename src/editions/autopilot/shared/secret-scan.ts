/**
 * An offline scan of the lines a diff adds, for things that look like credentials (ADR-0107). A hint with a name and a place, never the
 * value: it keeps no match text. Linear in the size of the diff, capped in lines, line length and findings.
 */

export interface SecretHit {
  file: string
  line: number
  kind: string
}

const MAX_LINES = 20_000
const MAX_LINE_CHARS = 2_000
const MAX_HITS = 20

const PATTERNS: readonly [string, RegExp][] = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['an API key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a secret assigned in code', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i]
]

/** Placeholders and examples are not findings. */
const PLACEHOLDER = /(?:example|placeholder|changeme|your[_-]|xxxx|\*{4}|<[^<>\n]{1,80}>|\$\{|process\.env|test|dummy|fake)/i

/** The added lines of a unified diff that look like credentials, in order, with the file and the line in the new file. */
export function scanDiffForSecrets(diff: string): SecretHit[] {
  const hits: SecretHit[] = []
  let file = ''
  let line = 0
  let seen = 0
  for (const raw of diff.split('\n')) {
    if (++seen > MAX_LINES || hits.length >= MAX_HITS) break
    if (raw.startsWith('+++ ')) {
      file = raw.slice(4).replace(/^b\//, '').trim()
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
    const text = raw.slice(1, 1 + MAX_LINE_CHARS)
    for (const [kind, pattern] of PATTERNS) {
      if (pattern.test(text) && !PLACEHOLDER.test(text)) {
        hits.push({ file, line, kind })
        break
      }
    }
  }
  return hits
}

/** One line per finding, for a warning: where and what kind, never the text. */
export function secretWarnings(hits: readonly SecretHit[]): string[] {
  return hits.map((h) => `Possible ${h.kind} at ${h.file}:${h.line}`)
}
