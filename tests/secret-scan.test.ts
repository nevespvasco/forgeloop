import { describe, expect, it } from 'vitest'
import { scanDiffForSecrets, secretWarnings } from '../src/editions/autopilot/shared/secret-scan'
import { evidenceFrom } from '../src/editions/autopilot/shared/evidence'
import type { RunEvent } from '../src/shared/domain'

const diff = (added: string[]) => ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,1 +10,0 @@', ...added.map((l) => `+${l}`)].join('\n')

describe('the offline secret scan', () => {
  it('finds credentials in added lines, with file, line and kind, and never the value', () => {
    const hits = scanDiffForSecrets(diff(['const a = 1', 'const k = "AKIAABCDEFGHIJKLMNOP"', '-----BEGIN RSA PRIVATE KEY-----']))
    expect(hits).toEqual([{ file: 'src/a.ts', line: 11, kind: 'an AWS access key' }, { file: 'src/a.ts', line: 12, kind: 'a private key' }])
    expect(secretWarnings(hits).join(' ')).not.toContain('AKIA')
  })
  it('ignores removed lines, placeholders and environment reads', () => {
    const text = ['--- a/x.ts', '+++ b/x.ts', '@@ -1,1 +1,1 @@', '-const k = "AKIAABCDEFGHIJKLMNOP"', '+const k = process.env.API_KEY', '+const password = "your-password-here"'].join('\n')
    expect(scanDiffForSecrets(text)).toEqual([])
  })
  it('treats an angle-bracket example as a placeholder, and a long line of open brackets stays quick', () => {
    expect(scanDiffForSecrets(diff(['const apiKey = "<your-key-goes-here>"']))).toEqual([])
    const started = Date.now()
    scanDiffForSecrets(diff([`const k = "AKIAABCDEFGHIJKLMNOP" ${'<'.repeat(20_000)}`]))
    expect(Date.now() - started).toBeLessThan(500)
  })
  it('is capped', () => {
    const lines = Array.from({ length: 100 }, () => 'const k = "AKIAABCDEFGHIJKLMNOP"')
    expect(scanDiffForSecrets(diff(lines))).toHaveLength(20)
  })
  it('a finding fails the security category of that commit and shows as a warning', () => {
    const round = { type: 'verification.round', path: 'verify', round: 1, results: [{ category: 'security', verdict: 'pass', findings: [] }, { category: 'baseline', verdict: 'pass', findings: [] }] } as unknown as RunEvent
    const made = evidenceFrom([round], { sha: 'a'.repeat(40), at: 1, source: 'work', paths: ['src/a.ts'], secrets: ['Possible a private key at src/a.ts:12'] })
    expect(made?.failed).toEqual(['security'])
    expect(made?.passed).toEqual(['baseline'])
    expect(made?.warnings[0]).toMatch(/Possible a private key/)
  })
})
