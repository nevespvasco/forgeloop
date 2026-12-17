import { describe, expect, it } from 'vitest'
import { parseProjectConfig } from '@core/editions/autopilot/config'
import { buildFixFactory, buildTaskFactory, commandNotice, editionCommandAccess } from '@core/editions/autopilot/factory-builder'
import { detectCommands, isPlainTestScript } from '@core/editions/autopilot/commands'
import { baseFailuresOfRun } from '@core/editions/autopilot/prerequisites'
import { MAX_OPEN_PREREQUISITES, MAX_RESUMES, decideResume, decideWaiting, prerequisiteId, prerequisiteTitle, stateOf } from '@autopilot/shared/prerequisites'
import { defaultProjectConfig, type TaskRow } from '@autopilot/shared/types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const row = (over: Partial<TaskRow> = {}): TaskRow => ({ projectId: 'p', taskId: 'A-1', title: 't', phase: 'working', updatedAt: 1, ...over })
const prereq = (check: 'test' | 'format' | 'build', phase: TaskRow['phase']): TaskRow => row({ taskId: prerequisiteId(check), phase, prerequisite: { check } })

describe('deciding to wait', () => {
  it('makes one task per failing check and reuses one that is already open', () => {
    expect(decideWaiting({ row: row(), checks: ['test', 'format'], rows: [prereq('format', 'working')] })).toEqual({ kind: 'wait', create: ['test'], reuse: ['format'] })
  })
  it('does not reuse one that is done or stuck: the base may have broken again', () => {
    expect(decideWaiting({ row: row(), checks: ['test'], rows: [prereq('test', 'merged')] })).toEqual({ kind: 'wait', create: ['test'], reuse: [] })
  })
  it('never lets a task that fixes the base make another', () => {
    expect(decideWaiting({ row: row({ prerequisite: { check: 'test' } }), checks: ['build'], rows: [] }).kind).toBe('block')
  })
  it('stops after three resumes', () => {
    expect(decideWaiting({ row: row({ resumes: MAX_RESUMES }), checks: ['test'], rows: [] })).toMatchObject({ kind: 'block' })
    expect(decideWaiting({ row: row({ resumes: MAX_RESUMES - 1 }), checks: ['test'], rows: [] }).kind).toBe('wait')
  })
  it('stops at three open tasks to fix the base in a project', () => {
    const open = [prereq('test', 'working'), prereq('build', 'queued')]
    expect(open.length).toBeLessThan(MAX_OPEN_PREREQUISITES)
    expect(decideWaiting({ row: row(), checks: ['format'], rows: open }).kind).toBe('wait')
    expect(decideWaiting({ row: row(), checks: ['format', 'test', 'build'], rows: [prereq('test', 'working'), prereq('build', 'queued'), prereq('format', 'queued')].slice(0, 2) }).kind).toBe('wait')
    expect(decideWaiting({ row: row(), checks: ['format'], rows: [...open, { ...prereq('test', 'queued'), taskId: 'PREREQ-x' }] }).kind).toBe('block')
  })
  it('blocks when it cannot tell which check fails', () => {
    expect(decideWaiting({ row: row(), checks: [], rows: [] }).kind).toBe('block')
  })
})

describe('deciding to resume', () => {
  it('waits while any prerequisite is going on', () => {
    expect(decideResume({ row: row(), prerequisites: [prereq('test', 'merged'), prereq('format', 'working')] })).toEqual({ kind: 'wait' })
    expect(decideResume({ row: row(), prerequisites: [] })).toEqual({ kind: 'wait' })
  })
  it('resumes when all are merged, and takes the failure as inherited when one is stuck', () => {
    expect(decideResume({ row: row(), prerequisites: [prereq('test', 'merged')] })).toEqual({ kind: 'resume', accepted: false })
    expect(decideResume({ row: row(), prerequisites: [prereq('test', 'blocked')] })).toEqual({ kind: 'resume', accepted: true })
    expect(decideResume({ row: row(), prerequisites: [undefined] })).toEqual({ kind: 'resume', accepted: true })
  })
  it('blocks at the limit of resumes', () => {
    expect(decideResume({ row: row({ resumes: MAX_RESUMES }), prerequisites: [prereq('test', 'merged')] }).kind).toBe('block')
  })
  it('reads the phase', () => {
    expect(stateOf(row({ phase: 'promoted' }))).toBe('done')
    expect(stateOf(row({ phase: 'paused' }))).toBe('open')
  })
  it('says the same fixed words for every check', () => {
    expect(prerequisiteTitle('format')).toContain('formatter')
    expect(prerequisiteTitle('test')).toContain('smallest change')
    expect(prerequisiteTitle('format').length).toBeLessThan(400)
  })
})

describe('the factory of a task that fixes the base', () => {
  const commands = { install: ['npm', 'ci'], lint: ['npm', 'run', 'lint'], format: ['npm', 'run', 'format:check'], fixers: [['npm', 'run', 'format']], test: ['npm', 'test'], source: 'package.json' }
  const input = { projectId: 'p1', worktreeRoot: '/tmp/wt', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), integrationBranch: 'develop' }, commands, task: { id: 'PREREQ-format', title: prerequisiteTitle('format') }, size: 'S' as const }
  it('does not measure the base, so every check has to pass, and may run the project’s formatter', () => {
    const f = buildTaskFactory({ ...input, prerequisite: 'format' })
    expect(f.steps.map((s) => s.id)).not.toContain('base-checks')
    expect(f.commandAccess?.allowed).toContain('npm run format')
  })
  it('lets an ordinary task measure the base and never lets it run the formatter', () => {
    const f = buildTaskFactory(input)
    expect(f.steps[0]?.id).toBe('base-checks')
    expect(f.commandAccess?.allowed).not.toContain('npm run format')
    expect(editionCommandAccess(commands).allowed).not.toContain('npm run format')
  })
  it('leaves out the checks taken as failing on the base', () => {
    const f = buildTaskFactory({ ...input, acceptedChecks: ['format'] })
    const baseline = f.steps.find((s) => s.id === 'verify')?.steps?.find((s) => s.id === 'baseline')
    expect(baseline?.command).not.toContain('format:check')
    expect(baseline?.command).toContain('npm test')
  })
  it('replays what the base did in a fix run, as literal text with fixed names only', () => {
    const fix = buildFixFactory({ ...input, baseChecks: { codes: { lint: 0, format: 1, test: 0 }, files: { format: ['a.ts'] } } })
    const step = fix.steps[0]
    expect(step?.id).toBe('base-checks')
    expect(step?.command).toBe("printf '%s\\n' '::file format a.ts' '::listed format' '::check lint 0' '::check format 1' '::check test 0'")
  })
})

describe('finding the formatter scripts', () => {
  it('finds them only when the project has a check beside them, and keeps them out of the checks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cmds-'))
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'x', format: 'prettier --write .', 'format:check': 'prettier --check .', 'lint:fix': 'eslint --fix .' } }))
      const found = await detectCommands(dir)
      expect(found.format).toEqual(['npm', 'run', 'format:check'])
      expect(found.fixers).toEqual([['npm', 'run', 'format'], ['npm', 'run', 'lint:fix']])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('the project’s other test scripts', () => {
  it('lets a task run an end-to-end script, and never one that writes, updates, watches or opens a window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cmds-'))
    try {
      const scripts = { test: 'x', e2e: 'playwright test', 'test:unit': 'vitest run', 'test:watch': 'vitest', 'test:update': 'vitest -u', 'e2e:ui': 'playwright test --ui', 'test:e2e:headed': 'x', dev: 'vite', 'format:write': 'prettier -w .' }
      await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts }))
      const found = await detectCommands(dir)
      expect(found.extraTests).toEqual([['npm', 'run', 'e2e'], ['npm', 'run', 'test:unit']])
      const access = editionCommandAccess(found)
      expect(access.allowed).toEqual(expect.arrayContaining(['npm test', 'npm run e2e', 'npm run test:unit']))
      expect(access.allowed).not.toContain('npm run test:watch')
      expect(access.allowed).not.toContain('npm run format:write')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('test scripts found by what they are, not by one spelling (ADR-0151)', () => {
  // The scripts of a real project whose end-to-end suite has a script per device group, one that rewrites snapshots and one that opens a report.
  const moviesRequest = {
    build: 'npm run build:server && npm run build:web',
    'build:web': 'vite build --config web/vite.config.ts',
    dev: 'tsx watch src/index.ts',
    lint: 'eslint .',
    format: 'prettier --write .',
    'format:check': 'prettier --check .',
    test: 'vitest run',
    'test:watch': 'vitest',
    'e2e:install': 'playwright install --with-deps',
    'test:e2e': 'npm run build:web && playwright test',
    'test:e2e:ui': 'npm run build:web && playwright test --ui',
    'test:e2e:mobile': 'npm run build:web && playwright test --project=iphone --project=pixel --project=ipad',
    'test:e2e:desktop': 'npm run build:web && playwright test --project=laptop-chromium --project=desktop-webkit',
    'test:e2e:update-snapshots': 'npm run build:web && playwright test visual.spec.ts --update-snapshots',
    'test:e2e:report': 'playwright show-report'
  }

  it('lets a task run every plain end-to-end variant, and none that writes, opens a window or a report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cmds-'))
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: moviesRequest }))
      const found = await detectCommands(dir)
      expect(found.extraTests).toEqual([['npm', 'run', 'test:e2e'], ['npm', 'run', 'test:e2e:mobile'], ['npm', 'run', 'test:e2e:desktop']])
      const access = editionCommandAccess(found)
      expect(access.allowed).toEqual(expect.arrayContaining(['npm run test:e2e', 'npm run test:e2e:mobile', 'npm run test:e2e:desktop']))
      for (const never of ['npm run test:e2e:update-snapshots', 'npm run test:e2e:ui', 'npm run test:e2e:report', 'npm run e2e:install', 'npm run test:watch', 'npm run build:web', 'npm run format'])
        expect(access.allowed).not.toContain(never)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('finds a test script by what it runs when its name says nothing', () => {
    expect(isPlainTestScript('check:browser', 'playwright test --project=pixel')).toBe(true)
    expect(isPlainTestScript('verify', 'vitest run --coverage')).toBe(true)
    expect(isPlainTestScript('unit-tests', 'node --test')).toBe(true)
    expect(isPlainTestScript('verify', 'vitest')).toBe(false)
    expect(isPlainTestScript('check', 'tsc --noEmit')).toBe(false)
    expect(isPlainTestScript('check', 'jest -u')).toBe(false)
    expect(isPlainTestScript('test:visual', 'playwright test --update-snapshots')).toBe(false)
  })

  it('matches whole words in a name, so `build`, `suite` and `device` are not read as `ui` or `dev`', () => {
    expect(isPlainTestScript('test:suite', 'vitest run')).toBe(true)
    expect(isPlainTestScript('test:device-matrix', 'playwright test')).toBe(true)
    expect(isPlainTestScript('test:fixtures-load', 'vitest run')).toBe(true)
    expect(isPlainTestScript('test:dev', 'vitest run')).toBe(false)
    expect(isPlainTestScript('test:ui', 'vitest run')).toBe(false)
  })

  it('puts the list in every step that writes or fixes code, and only there', () => {
    const commands = { install: ['npm', 'ci'], lint: ['npm', 'run', 'lint'], test: ['npm', 'test'], extraTests: [['npm', 'run', 'test:e2e']], source: 'package.json' }
    const f = buildTaskFactory({ projectId: 'p1', worktreeRoot: '/tmp/wt', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), integrationBranch: 'develop' }, commands, task: { id: 'A-1', title: 'A task' }, size: 'S' })
    const withList = (steps: typeof f.steps): string[] => steps.flatMap((st) => [...(st.prompt.includes('Commands you may run') ? [st.id] : []), ...withList(st.steps ?? [])])
    const ids = withList(f.steps)
    expect(ids).toContain('implement')
    expect(ids).toContain('fixes')
    for (const st of f.steps) if (st.kind !== 'generate' && st.kind !== 'refine' && !st.steps) expect(st.prompt).not.toContain('Commands you may run')
  })

  it('lets a person take a found script away and add one the words missed, per project', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cmds-'))
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { ...moviesRequest, 'test:smoke': 'node scripts/smoke.js', 'test:e2e:prod': 'playwright test --project=prod' } }))
      const names = async (choice?: { allow: string[]; block: string[] }) => (await detectCommands(dir, choice)).extraTests?.map((argv) => argv[2])
      expect(await names()).toEqual(['test:e2e', 'test:e2e:mobile', 'test:e2e:desktop', 'test:smoke', 'test:e2e:prod'])
      expect(await names({ allow: [], block: ['test:e2e:prod', 'test:smoke'] })).toEqual(['test:e2e', 'test:e2e:mobile', 'test:e2e:desktop'])
      // An allowed name that is not in package.json adds nothing, and `test` is never an extra.
      expect(await names({ allow: ['deploy', 'test', 'build:web'], block: [] })).toEqual(['build:web', 'test:e2e', 'test:e2e:mobile', 'test:e2e:desktop', 'test:smoke', 'test:e2e:prod'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reads a project saved before the choice existed as "no choice", and refuses a name the shell would split', () => {
    const old = parseProjectConfig({ enabled: true, source: { kind: 'linear' } })
    expect(old.testScripts).toEqual({ allow: [], block: [] })
    expect(parseProjectConfig({ ...old, testScripts: { allow: ['test:smoke'], block: [] } }).testScripts.allow).toEqual(['test:smoke'])
    // A damaged config becomes the default, switched off, so a bad name never reaches a command pattern.
    expect(parseProjectConfig({ ...old, testScripts: { allow: ['x; rm -rf /'], block: [] } }).enabled).toBe(false)
  })

  it('tells the model what it may run, with only safe lines and never a pipeline', () => {
    const notice = commandNotice({ level: 'allowed', allowed: ['npm run lint', 'npm run test:e2e', 'true'], ask: [] })
    expect(notice).toContain('- npm run test:e2e')
    expect(notice).not.toContain('- true')
    expect(notice).not.toMatch(/\{\{/)
    expect(commandNotice({ level: 'edits', allowed: [], ask: [] })).toBe('')
    expect(commandNotice({ level: 'allowed', allowed: ['true'], ask: [] })).toBe('')
  })
})

describe('reading the base failures of a run', () => {
  const stepRun = (stepId: string, output: string) => ({ path: stepId, stepId, title: stepId, kind: 'command', status: 'succeeded', output })
  const run = (steps: ReturnType<typeof stepRun>[]) => ({ stepRuns: steps, factory: { context: { projectPath: '/p' } } }) as never
  it('says which checks the task cannot make pass and which failed before it started', () => {
    const base = stepRun('base-checks', '::check format 1\n::check test 1\n::check build 0\nexit code: 1')
    const last = stepRun('baseline', '::check format 1\n::check test 1\n::check build 0\nexit code: 1')
    expect(baseFailuresOfRun(run([base, last]))).toEqual({ blocking: ['test'], measured: ['format', 'test'], failing: [] })
  })
  it('names the checks the task itself fails', () => {
    const base = stepRun('base-checks', '::check test 0\n::check build 0\nexit code: 0')
    const last = stepRun('baseline', '::check test 1\n::check build 0\nexit code: 1')
    expect(baseFailuresOfRun(run([base, last])).failing).toEqual(['test'])
  })
  it('says nothing without a measurement', () => {
    expect(baseFailuresOfRun(run([stepRun('baseline', '::check test 1\nexit code: 1')]))).toEqual({ blocking: [], measured: [], failing: [] })
  })
})
