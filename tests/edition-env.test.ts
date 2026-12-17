import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { classifyEntry, filterEnv, inspectEnv, parseEnv, writeWorktreeEnv } from '@core/editions/autopilot/env'
import { detectCommands, verifyCommands } from '@core/editions/autopilot/commands'
import { configIssues, parseProjectConfig } from '@core/editions/autopilot/config'
import { EditionStore } from '@core/editions/autopilot/store'
import { defaultProjectConfig } from '@autopilot/shared/types'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'edition-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const SECRET_PROD = 'sk_live_abcdef1234567890'

describe('environment classification', () => {
  it('parses the common shapes', () => {
    expect(parseEnv('# c\nA=1\nexport B="two words"\nC=\'x\'\n bad line\nD=')).toEqual([
      { key: 'A', value: '1' },
      { key: 'B', value: 'two words' },
      { key: 'C', value: 'x' },
      { key: 'D', value: '' }
    ])
  })
  it('decides by value, because one key serves both environments', () => {
    const hosts = ['db.example-prod.com']
    expect(classifyEntry({ key: 'DATABASE_URL', value: 'postgres://u:p@db.example-prod.com:5432/app' }, hosts)).toBe('prod')
    expect(classifyEntry({ key: 'DATABASE_URL', value: 'postgres://u:p@localhost:5432/app' }, hosts)).toBe('dev')
    expect(classifyEntry({ key: 'STRIPE_KEY', value: SECRET_PROD }, [])).toBe('prod')
    expect(classifyEntry({ key: 'STRIPE_KEY', value: 'sk_test_abc' }, [])).toBe('dev')
    expect(classifyEntry({ key: 'API_URL', value: 'https://api.prod.acme.io/v1' }, [])).toBe('prod')
    expect(classifyEntry({ key: 'PRODUCT_ID', value: '42' }, [])).toBe('dev')
    expect(classifyEntry({ key: 'DB_PROD_URL', value: 'x://secret-host/a' }, [])).toBe('prod')
    expect(classifyEntry({ key: 'DB_PROD_URL', value: 'postgres://localhost/a' }, [])).toBe('dev')
  })
  it('drops production values, applies the person\'s overrides and exceptions, and reports names only', () => {
    const entries = parseEnv(`A=1\nSTRIPE_KEY=${SECRET_PROD}\nTOKEN=${SECRET_PROD}\nB=2`)
    const out = filterEnv(entries, { prodHosts: [], overrides: { STRIPE_KEY: 'sk_test_x', EXTRA: 'e' }, exceptions: ['TOKEN'], required: ['A', 'B', 'GONE'] })
    expect(out.kept.sort()).toEqual(['A', 'B', 'EXTRA', 'STRIPE_KEY', 'TOKEN'])
    expect(out.overridden.sort()).toEqual(['EXTRA', 'STRIPE_KEY'])
    expect(out.allowedProd).toEqual(['TOKEN'])
    expect(out.missing).toEqual(['GONE'])
    const { text: _t, ...report } = out
    expect(JSON.stringify(report)).not.toContain(SECRET_PROD)
    expect(filterEnv(entries, { prodHosts: [] }).removed.sort()).toEqual(['STRIPE_KEY', 'TOKEN'])
  })
  it('a required key that exists only with a production value counts as missing', () => {
    const out = filterEnv(parseEnv(`KEY=${SECRET_PROD}`), { prodHosts: [], required: ['KEY'] })
    expect(out.missing).toEqual(['KEY'])
  })
})

describe('worktree environment file', () => {
  it('never reads .env.production and writes a filtered, private, ignored copy', async () => {
    const root = join(dir, 'proj')
    const wt = join(dir, 'wt')
    for (const d of [root, wt]) {
      await mkdir(d)
      execFileSync('git', ['init', '-q'], { cwd: d })
    }
    await writeFile(join(root, '.env'), `A=1\nSTRIPE_KEY=${SECRET_PROD}\n`)
    await writeFile(join(root, '.env.production'), 'ONLY_PROD=1\n')
    await writeFile(join(root, '.env.example'), 'A=\nSTRIPE_KEY=\nB=\n')
    const { report } = await inspectEnv(root, { prodHosts: [] })
    expect(report.files).toEqual(['.env'])
    expect(report.present).toEqual(['A', 'STRIPE_KEY'])
    expect(report.missing).toEqual(['STRIPE_KEY', 'B'])
    expect(report.suspectedProd).toEqual(['STRIPE_KEY'])
    expect(JSON.stringify(report)).not.toContain(SECRET_PROD)

    const names = await writeWorktreeEnv(root, wt, { prodHosts: [] })
    expect(names.removed).toEqual(['STRIPE_KEY'])
    const written = await readFile(join(wt, '.env'), 'utf8')
    expect(written).toBe('A=1\n')
    expect(((await stat(join(wt, '.env'))).mode & 0o777).toString(8)).toBe('600')
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' })).not.toContain('.env')
  })
})

describe('commands', () => {
  it('detects npm scripts and the lockfile, as argument vectors', async () => {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .', build: 'tsc', other: 'rm -rf /' } }))
    await writeFile(join(dir, 'package-lock.json'), '{}')
    const found = await detectCommands(dir)
    expect(found).toMatchObject({ install: ['npm', 'ci'], test: ['npm', 'test'], lint: ['npm', 'run', 'lint'], build: ['npm', 'run', 'build'] })
    expect(verifyCommands(found)).toHaveLength(3)
    expect(JSON.stringify(found)).not.toContain('rm -rf')
  })
  it('takes the read-only format check, never the script that rewrites files (ADR-0141)', async () => {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest', format: 'prettier --write .', 'format:check': 'prettier --check .' } }))
    await writeFile(join(dir, 'package-lock.json'), '{}')
    const found = await detectCommands(dir)
    expect(found.format).toEqual(['npm', 'run', 'format:check'])
    expect(verifyCommands(found)).toEqual([['npm', 'run', 'format:check'], ['npm', 'test']])
    expect(JSON.stringify(found)).not.toContain('--write')
  })
  it('falls back to a Makefile, other toolchains and nothing', async () => {
    await writeFile(join(dir, 'Makefile'), 'test:\n\techo\nbuild: x\n')
    expect(await detectCommands(dir)).toMatchObject({ test: ['make', 'test'], build: ['make', 'build'] })
    const empty = await mkdtemp(join(tmpdir(), 'edition-empty-'))
    expect((await detectCommands(empty)).source).toBe('none found')
    await rm(empty, { recursive: true })
  })
  it('never runs `make install` (it copies the build into PREFIX); only a target named for dependencies is an install', async () => {
    await writeFile(join(dir, 'Makefile'), 'test:\n\techo\ninstall:\n\tcp app /usr/local/bin\n')
    expect((await detectCommands(dir)).install).toBeUndefined()
    await writeFile(join(dir, 'Makefile'), 'test:\n\techo\ninstall:\n\tcp app /usr/local/bin\ndeps:\n\techo\n')
    expect((await detectCommands(dir)).install).toEqual(['make', 'deps'])
  })
})

describe('config and store', () => {
  it('defaults a damaged config and says what is missing', () => {
    expect(parseProjectConfig({ integrationBranch: 12 })).toEqual(defaultProjectConfig())
    const issues = configIssues({ ...defaultProjectConfig(), skillRepos: ['acme/skills@main'] })
    expect(issues.join(' ')).toMatch(/ready/)
    expect(issues.join(' ')).toMatch(/pinned/)
    expect(configIssues({ ...defaultProjectConfig(), readyStates: ['Ready'], stateMap: { taken: 'In progress' } })).toEqual([])
  })
  it('keeps config, history, rows and cursors between instances', async () => {
    const file = join(dir, 'edition.json')
    const store = new EditionStore(file, () => 5)
    await store.setConfig('p1', { ...defaultProjectConfig(), enabled: true, readyStates: ['Ready'] })
    await store.setHistory({ M: [0.1, 0.2] })
    await store.upsertTask({ projectId: 'p1', taskId: 'LIN-1', title: 't', phase: 'working' })
    await store.upsertTask({ projectId: 'p1', taskId: 'LIN-1', title: 't', phase: 'blocked', reason: 'why' })
    await store.setCursor('p1', 'abc')
    const again = new EditionStore(file)
    expect((await again.getConfig('p1')).readyStates).toEqual(['Ready'])
    expect(await again.history()).toEqual({ M: [0.1, 0.2] })
    expect(await again.tasks('p1')).toEqual([{ projectId: 'p1', taskId: 'LIN-1', title: 't', phase: 'blocked', reason: 'why', updatedAt: 5 }])
    expect(await again.cursor('p1')).toBe('abc')
    await again.removeProject('p1')
    expect(await again.tasks()).toEqual([])
    expect(await again.getConfig('p1')).toEqual(defaultProjectConfig())
  })
  it('refuses a config with a bad branch', async () => {
    const store = new EditionStore(join(dir, 'e.json'))
    await expect(store.setConfig('p', { ...defaultProjectConfig(), integrationBranch: 'a b; rm' })).rejects.toThrow()
  })
})
