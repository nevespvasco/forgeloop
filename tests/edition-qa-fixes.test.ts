import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureIgnored } from '@core/editions/autopilot/env'
import { branchMatches, isProdBranch } from '@autopilot/shared/branch-guard'
import { riskBand } from '@autopilot/shared/evidence'
import { estimateFraction, planBatch } from '@autopilot/shared/projection'
import { scanDiff } from '@autopilot/shared/secret-scan'
import { classifyByRules } from '@shared/verification'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edition-qa-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })

const added = (file: string, line: string) => `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,1 @@\n+${line}\n`

describe('production branch guard', () => {
  it('sees through case and the ref spellings', () => {
    expect(branchMatches('main', 'Main')).toBe(true)
    expect(isProdBranch('refs/heads/main', ['main'])).toBe(true)
    expect(isProdBranch('origin/main', ['main'])).toBe(true)
    expect(isProdBranch('release/1.0', ['main', 'release/*'])).toBe(true)
    expect(isProdBranch('develop', ['main', 'release/*'])).toBe(false)
  })
})

describe('environment file in a real linked worktree', () => {
  it('is ignored, so git add -A never stages it', async () => {
    const root = join(dir, 'proj')
    await mkdir(root)
    git(root, 'init', '-q', '-b', 'main')
    await writeFile(join(root, 'a.txt'), 'a')
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'init')
    const wt = join(dir, 'wt')
    git(root, 'worktree', 'add', '-q', '-b', 'task', wt)
    await writeFile(join(wt, '.env'), 'A=1\n')
    await ensureIgnored(wt)
    expect(git(wt, 'status', '--porcelain')).not.toContain('.env')
    git(wt, 'add', '-A')
    expect(git(wt, 'diff', '--cached', '--name-only')).not.toContain('.env')
  })
})

describe('secret scan', () => {
  it.each([
    ['STRIPE_SECRET_KEY=sk_live_ABCDEFGHIJKLMNOPQRST', 'src/pay.ts'],
    ['const k = "whsec_AbCdEfGhIjKlMnOpQrStUvWx"', 'src/hook.ts'],
    ['AWS_SECRET_ACCESS_KEY=ABCDEFGHIJKLMNOPQRSTABCDEFGHIJKLMNOPQRST', 'src/aws.ts'],
    ['DATABASE_URL=postgres://admin:Sup3rS3cretPw@db.acme.io:5432/app', 'config.ts'],
    ['API_TOKEN=abcdef1234567890abcdef', '.env.local']
  ])('finds %s', (line, file) => {
    expect(scanDiff(added(file, line)).hits).toHaveLength(1)
  })
  it('is not switched off by a word like latest, nor does it flag placeholders', () => {
    expect(scanDiff(added('a.ts', 'const k = "AKIAABCDEFGHIJKLMNOP" // latest rotation')).hits).toHaveLength(1)
    expect(scanDiff(added('a.ts', 'const k = "sk_test_AbCdEfGhIjKlMnOpQrSt"')).hits).toHaveLength(0)
    expect(scanDiff(added('.env.example', 'API_TOKEN=your_token_here_please')).hits).toHaveLength(0)
  })
  it('says when it did not see everything', () => {
    const big = `+++ b/a.ts\n@@ -0,0 +1,1 @@\n+${'x'.repeat(3000)}\n`
    expect(scanDiff(big).incomplete).toMatch(/longer than/)
    expect(scanDiff(added('a.ts', 'ok')).incomplete).toBeNull()
  })
})

describe('risk of money, identity and files', () => {
  it('reads payments, deposits, signatures and buckets as security-sensitive', () => {
    expect(classifyByRules('Handle payment webhooks from Stripe').map((h) => h.category)).toEqual(expect.arrayContaining(['security', 'api']))
    expect(classifyByRules('Store signed ID photos in S3 and verify identity').map((h) => h.category)).toContain('security')
    for (const path of ['backend/src/deposits/deposit.service.ts', 'backend/src/payments/webhook.ts', 'infra/s3-bucket-policy.json', 'ui/SignaturePad.vue']) {
      expect(riskBand({ categories: [], paths: [path] }).band).toBe('high')
    }
    expect(riskBand({ categories: [], paths: ['docs/readme.md'] }).band).toBe('low')
  })
})

describe('projection', () => {
  it('refuses a task larger than a whole window, and never trusts a few tiny samples', () => {
    const plan = planBatch({ tasks: [{ id: 'big', size: 'XL' }, { id: 'small', size: 'S' }], remaining: 1, reserveFraction: 0.2, history: { XL: [0.9, 0.9, 0.9] }, slots: null })
    expect(plan.selected).toEqual(['small'])
    expect(plan.deferred).toEqual([{ id: 'big', reason: 'too-big' }])
    expect(estimateFraction('XL', { XL: [1e-9, 1e-9, 1e-9] })).toBeGreaterThanOrEqual(0.1)
  })
})
