import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Factory, Run, RunWorkspace } from '../src/shared/domain'
import { factoryWithPreset, presetExists } from '../src/shared/compare-helpers'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { gitBaseCommit, gitWorktreeAdd } from '../src/core/git'
import { factory, scripted, step } from './engine-helpers'
import { git, hasGit } from './git-helpers'
import { tempDir } from './helpers'

const SHA = 'a'.repeat(40)

/** The run once it has ended: `wait` may say undefined for a run it does not know. */
async function ended(manager: RunManager, runId: string): Promise<Run> {
  const run = await manager.wait(runId)
  if (!run) throw new Error(`run ${runId} unknown`)
  return run
}

async function managerWith(base: { commit: string; dirty: boolean } | undefined, f: Factory = { ...factory([step({ id: 'a', kind: 'review', prompt: 'do {{input}}' })]), context: { include: [], exclude: [], maxBytes: 1000, includeTree: false, projectPath: '/proj' } }) {
  const runs = new RunStore(await tempDir('aif-cmp-'))
  const madeAt: string[] = []
  const presets: string[] = []
  const deps: RunManagerDeps = {
    runs,
    getFactory: async () => f,
    resolveProvider: async (sel) => ({ provider: scripted(() => 'ok'), providerId: 'fake', providerName: 'Fake', model: sel.model }),
    buildFiles: async () => '',
    buildMemory: async () => '',
    buildDiff: async () => '',
    buildItem: async () => '',
    resolveOrigin: async () => {
      throw new Error('not used')
    },
    runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
    remember: async () => 'mem',
    maxRunsKept: async () => 0,
    publish: () => undefined,
    readBase: async () => base,
    prepareWorkspaceAt: async ({ runId, commit }): Promise<RunWorkspace> => {
      madeAt.push(commit)
      return { mode: 'worktree', sourcePath: '/proj', path: `/trees/compare-${runId}`, branch: `compare/${runId}` }
    },
    withPreset: async (factory, preset) => {
      presets.push(preset)
      if (preset === 'nope') throw new Error('That model preset does not exist.')
      return { ...factory, modelPreset: preset }
    }
  }
  return { manager: new RunManager(deps), runs, madeAt, presets }
}

describe('a run records where the code was (ADR-0148)', () => {
  it('keeps the commit and whether the folder had uncommitted changes, and a resumed run keeps its first run’s', async () => {
    const { manager, runs } = await managerWith({ commit: SHA, dirty: true })
    const { runId } = await manager.start({ factoryId: 'f', input: 'x' })
    const run = await ended(manager, runId)
    expect(run).toMatchObject({ baseCommit: SHA, baseDirty: true })
    expect((await runs.get(runId))?.baseCommit).toBe(SHA)
  })

  it('records nothing outside a repository', async () => {
    const { manager } = await managerWith(undefined)
    const run = await ended(manager, (await manager.start({ factoryId: 'f', input: 'x' })).runId)
    expect(run.baseCommit).toBeUndefined()
    expect(run.baseDirty).toBeUndefined()
  })
})

describe('comparing a run with another preset (ADR-0148)', () => {
  it('runs the same task with the preset, in a new worktree at the same commit, and links the two', async () => {
    const { manager, madeAt, presets } = await managerWith({ commit: SHA, dirty: false })
    const first = await ended(manager, (await manager.start({ factoryId: 'f', input: 'the task' })).runId)
    const { runId } = await manager.compare(first.id, { preset: 'quality' })
    const second = await ended(manager, runId)
    expect(second).toMatchObject({ input: 'the task', baseCommit: SHA, comparedWith: { runId: first.id, preset: 'quality' }, trigger: 'manual' })
    expect(second.workspace).toMatchObject({ mode: 'worktree', path: `/trees/compare-${runId}` })
    expect(second.factory.modelPreset).toBe('quality')
    expect(madeAt).toEqual([SHA])
    expect(presets).toEqual(['quality'])
  })

  it('refuses without a recorded commit, asks before a dirty one, and refuses a bad preset name', async () => {
    const none = await managerWith(undefined)
    const r1 = await ended(none.manager, (await none.manager.start({ factoryId: 'f', input: 'x' })).runId)
    await expect(none.manager.compare(r1.id, { preset: 'quality' })).rejects.toThrow(/did not record the commit/)

    const dirty = await managerWith({ commit: SHA, dirty: true })
    const r2 = await ended(dirty.manager, (await dirty.manager.start({ factoryId: 'f', input: 'x' })).runId)
    await expect(dirty.manager.compare(r2.id, { preset: 'quality' })).rejects.toThrow(/Confirm to compare anyway/)
    expect(dirty.madeAt).toEqual([])
    await ended(dirty.manager, (await dirty.manager.compare(r2.id, { preset: 'quality', acceptDirty: true })).runId)
    expect(dirty.madeAt).toEqual([SHA])

    await expect(dirty.manager.compare(r2.id, { preset: '../x' })).rejects.toThrow(/Choose a model preset/)
    await expect(dirty.manager.compare('run_none', { preset: 'quality' })).rejects.toThrow(/not found/)
  })
})

describe('a factory with another preset', () => {
  it('takes the preset’s levels per kind, and refuses one that does not exist', () => {
    const f = factory([step({ id: 'r', kind: 'review', prompt: 'x' }), step({ id: 'p', kind: 'plan', prompt: 'y' })])
    expect(presetExists('quality', [])).toBe(true)
    expect(presetExists('mine', [{ id: 'mine' }])).toBe(true)
    expect(factoryWithPreset(f, 'missing', [])).toBeUndefined()
    const next = factoryWithPreset(f, 'quality', [])
    expect(next?.modelPreset).toBe('quality')
    expect(next?.steps.every((s) => s.tier !== undefined)).toBe(true)
  })
})

describe.skipIf(!hasGit)('the base commit in a real repository', () => {
  it('reads the commit, sees uncommitted changes, and makes a worktree at a commit', async () => {
    const root = await tempDir('aif-base-')
    const work = join(root, 'work')
    await mkdir(work)
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'config', 'core.hooksPath', '/dev/null')
    await writeFile(join(work, 'a.txt'), 'one\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'one')
    const first = git(work, 'rev-parse', 'HEAD')
    expect(await gitBaseCommit(work)).toEqual({ commit: first, dirty: false })
    await writeFile(join(work, 'a.txt'), 'two\n')
    expect(await gitBaseCommit(work)).toEqual({ commit: first, dirty: true })
    git(work, 'commit', '-q', '-am', 'two')

    const made = await gitWorktreeAdd({ projectPath: work, root: join(root, 'trees'), branch: 'compare/run_1', commit: first })
    expect(git(made.path, 'rev-parse', 'HEAD')).toBe(first)
    await expect(gitWorktreeAdd({ projectPath: work, root: join(root, 'trees'), branch: 'compare/run_2', commit: 'HEAD' })).rejects.toThrow(/not a commit/)
    await expect(gitWorktreeAdd({ projectPath: work, root: join(root, 'trees'), branch: 'compare/run_3', commit: 'b'.repeat(40) })).rejects.toThrow(/no longer in this repository/)
    expect(await gitBaseCommit(root)).toBeUndefined()
  })
})
