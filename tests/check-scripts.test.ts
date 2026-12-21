import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lockfileFollowsManifest, restoreCheckScripts, usedScripts } from '@autopilot/shared/review-fix'
import { gitShowAtBase } from '@core/git'

const pkg = (scripts: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'x', scripts, ...extra }, null, 2) + '\n'

describe('lockfiles that follow their manifest (ADR-0164)', () => {
  it('keeps a lockfile that changed with the manifest beside it, and only that one', () => {
    expect(lockfileFollowsManifest('package-lock.json', new Set(['package.json', 'package-lock.json']))).toBe(true)
    expect(lockfileFollowsManifest('package-lock.json', new Set(['package-lock.json']))).toBe(false)
    expect(lockfileFollowsManifest('web/yarn.lock', new Set(['web/package.json']))).toBe(true)
    expect(lockfileFollowsManifest('web/yarn.lock', new Set(['package.json']))).toBe(false)
    expect(lockfileFollowsManifest('go.sum', new Set(['go.mod']))).toBe(true)
    expect(lockfileFollowsManifest('README.md', new Set(['package.json']))).toBe(false)
  })
})

describe('the scripts the checks use (ADR-0164)', () => {
  it('follows a check to the scripts it calls', () => {
    const used = usedScripts({ test: 'npm run unit && pnpm e2e', unit: 'vitest', e2e: 'playwright test', dev: 'vite', 'lint': 'eslint .' })
    expect(used.sort()).toEqual(['e2e', 'lint', 'test', 'unit'])
  })
  it('puts back a check script the task rewrote and leaves the rest', () => {
    const base = pkg({ test: 'vitest run', dev: 'vite' }, { dependencies: { a: '1' } })
    const current = pkg({ test: 'true', dev: 'vite --host', start: 'node .' }, { dependencies: { a: '1', b: '2' } })
    const fixed = restoreCheckScripts(current, base)
    expect(fixed?.restored).toEqual(['test'])
    const out = JSON.parse(fixed?.text ?? '{}') as { scripts: Record<string, string>; dependencies: Record<string, string> }
    expect(out.scripts).toEqual({ test: 'vitest run', dev: 'vite --host', start: 'node .' })
    expect(out.dependencies).toEqual({ a: '1', b: '2' })
  })
  it('removes a check script the task added and restores one it deleted', () => {
    expect(JSON.parse(restoreCheckScripts(pkg({ lint: 'x' }), pkg({}))?.text ?? '{}').scripts).toEqual({})
    expect(JSON.parse(restoreCheckScripts(pkg({}), pkg({ build: 'tsc' }))?.text ?? '{}').scripts).toEqual({ build: 'tsc' })
  })
  it('does nothing when the checks are the same, or a text cannot be read', () => {
    expect(restoreCheckScripts(pkg({ test: 'a', dev: 'b' }), pkg({ test: 'a', dev: 'c' }))).toBeUndefined()
    expect(restoreCheckScripts('not json', pkg({ test: 'a' }))).toBeUndefined()
  })
})

describe('a file at the base', () => {
  let dir: string
  beforeEach(async () => (dir = await mkdtemp(join(tmpdir(), 'check-scripts-'))))
  afterEach(() => rm(dir, { recursive: true, force: true }))
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env })
  it('reads package.json as the integration branch had it when the task branch left it', async () => {
    await mkdir(dir, { recursive: true })
    git('init', '-q', '-b', 'develop')
    await writeFile(join(dir, 'package.json'), pkg({ test: 'vitest' }))
    git('add', '.')
    git('commit', '-q', '-m', 'one')
    git('checkout', '-q', '-b', 'autopilot/x')
    await writeFile(join(dir, 'package.json'), pkg({ test: 'true' }))
    expect(JSON.parse((await gitShowAtBase(dir, 'develop', 'package.json')) ?? '{}').scripts.test).toBe('vitest')
    expect(await gitShowAtBase(dir, 'develop', '../x')).toBeUndefined()
    expect(await gitShowAtBase(dir, 'develop', 'missing.json')).toBeUndefined()
  })
})
