import { describe, expect, it, vi } from 'vitest'
import type { Factory, RunEvent } from '../src/shared/domain'
import { describeEvent, eventTone } from '../src/renderer/src/features/history/auditDetails'
import { describeMissingFolder, folderBlocksRun, missingFolderUses, stepFolderNeeds } from '../src/renderer/src/lib/projectFolder'
import { LEAF_KINDS, changeLeafKind, createStep } from '../src/renderer/src/lib/steps'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

describe('the pull-request step in the editor helpers', () => {
  it('is a leaf kind with a template writer and a draft by default', () => {
    expect(LEAF_KINDS).toContain('pull-request')
    expect(createStep('pull-request')).toMatchObject({ kind: 'pull-request', title: 'Open pull request', pullRequest: { writer: 'template', draft: true }, gate: 'none' })
  })

  it('keeps its settings when only the kind of another step changes, and drops them when switching away', () => {
    const custom = createStep('custom')
    const toPr = changeLeafKind(custom, 'pull-request')
    expect(toPr.pullRequest).toEqual({ writer: 'template', draft: true })
    const configured = { ...toPr, pullRequest: { writer: 'model' as const, draft: false, base: 'develop' } }
    expect(changeLeafKind(configured, 'pull-request')).toBe(configured)
    const away = changeLeafKind(configured, 'review')
    expect(away.kind).toBe('review')
    expect('pullRequest' in away).toBe(false)
  })

  it('needs the project folder, and the run cannot succeed without one', () => {
    const step = createStep('pull-request')
    expect(stepFolderNeeds(step)).toEqual(['pull-request'])
    expect(stepFolderNeeds({ ...step, disabled: true })).toEqual([])
    const uses = missingFolderUses({ context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, steps: [step] })
    expect(folderBlocksRun(uses)).toBe(true)
    expect(describeMissingFolder(uses)).toBe('Pull request steps fail.')
  })
})

describe('the audit trail of a pull request', () => {
  const base = { seq: 1, ts: 1, runId: 'run_1' }
  it('says where the run worked and what was opened', () => {
    const workspace: RunEvent = { ...base, type: 'workspace.created', mode: 'worktree', path: '/work/trees/forgeloop-x', branch: 'forgeloop/x', base: 'main' }
    expect(describeEvent(workspace)).toBe('worktree forgeloop/x from main · /work/trees/forgeloop-x')
    const opened: RunEvent = { ...base, type: 'pr.opened', repo: 'acme/api', number: 77, url: 'https://github.com/acme/api/pull/77', head: 'forgeloop/x', base: 'main', draft: true, existing: false, path: 'pr' }
    expect(describeEvent(opened)).toBe('acme/api#77 · forgeloop/x → main · draft · https://github.com/acme/api/pull/77')
    expect(describeEvent({ ...opened, draft: false, existing: true })).toContain('already open, updated')
    expect(eventTone(workspace)).toBe('success')
    expect(eventTone(opened)).toBe('success')
  })
})

describe('the mock API (dev:ui) opens a pull request like the real one', () => {
  const waitFor = async (check: () => Promise<boolean>, ms = 8000): Promise<void> => {
    const start = Date.now()
    while (!(await check())) {
      if (Date.now() - start > ms) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('works in a worktree, always asks, ignores edited text, then opens it', async () => {
    const api = createMockApi()
    const seeded = (await api.factories.list()).find((f) => f.id === 'fac_ship_pr') as Factory
    expect(seeded.workspace).toMatchObject({ mode: 'worktree' })
    const factory = await api.factories.save({ ...seeded, id: 'fac_only_pr', name: 'Pull request only fac_only_pr', steps: seeded.steps.filter((s) => s.kind === 'pull-request'), trustCommands: true })

    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'Cart crashes when empty' })
    const started = (await api.runs.get(runId))!
    expect(started.workspace).toMatchObject({ mode: 'worktree', sourcePath: '/home/dev/projects/acme-pr', base: 'main' })
    expect(started.workspace!.path).toContain('/home/dev/worktrees/acme-api/')
    expect(started.factory.context.projectPath).toBe(started.workspace!.path)

    await waitFor(async () => (await api.runs.get(runId))!.stepRuns.some((s) => s.status === 'awaiting-approval'))
    const waiting = (await api.runs.get(runId))!.stepRuns.find((s) => s.status === 'awaiting-approval')!
    expect(waiting).toMatchObject({ kind: 'pull-request', gate: 'after' })
    const plan = waiting.pullRequest!.plan
    expect(plan).toMatchObject({ repo: 'acme/api', base: 'main', draft: true, head: started.workspace!.branch, createBranch: false, commit: true })
    expect(plan.title).toBe('Fix: Cart crashes when empty')
    expect(plan.files.length).toBeGreaterThan(0)
    expect((await api.runs.events(runId)).some((e) => e.type === 'pr.opened')).toBe(false) // nothing happened yet

    await api.runs.resolveApproval(runId, 'pr', { action: 'approve', editedOutput: 'EVIL' })
    await waitFor(async () => (await api.runs.get(runId))!.status === 'succeeded')
    const run = (await api.runs.get(runId))!
    const step = run.stepRuns.find((s) => s.stepId === 'pr')!
    expect(step.pullRequest?.result?.url).toMatch(/^https:\/\/github\.com\/acme\/api\/pull\/\d+$/)
    expect(step.output).toBe(step.pullRequest!.result!.url)
    const events = await api.runs.events(runId)
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    expect(events.map((e) => e.type).filter((t) => ['workspace.created', 'approval.requested', 'git.committed', 'git.pushed', 'pr.opened'].includes(t))).toEqual([
      'workspace.created', 'approval.requested', 'git.committed', 'git.pushed', 'pr.opened'
    ])
    expect(JSON.stringify(events)).not.toContain('EVIL')
  })

  it('refuses to start without a folder for the worktree, and makes a new workspace on re-run but keeps it on resume', async () => {
    const api = createMockApi()
    const seeded = (await api.factories.list()).find((f) => f.id === 'fac_ship_pr') as Factory
    const noRootProject = await api.projects.createFromFolder('/home/dev/projects/no-root')
    await api.projects.save({ ...noRootProject, workspace: { mode: 'worktree' } })
    const noRoot = await api.factories.duplicate(seeded.id, noRootProject.id)
    await expect(api.runs.start({ factoryId: noRoot.id, input: 'x' })).rejects.toThrow(/needs a folder for it/)

    const factory = await api.factories.save({ ...seeded, id: 'fac_rerun', name: 'Pull request only fac_rerun', steps: seeded.steps.filter((s) => s.kind === 'pull-request') })
    const { runId } = await api.runs.start({ factoryId: factory.id, input: 'first' })
    await waitFor(async () => (await api.runs.get(runId))!.stepRuns.some((s) => s.status === 'awaiting-approval'))
    await api.runs.resolveApproval(runId, 'pr', { action: 'reject', reason: 'later' })
    await waitFor(async () => (await api.runs.get(runId))!.status === 'cancelled')
    const first = (await api.runs.get(runId))!

    const again = (await api.runs.rerun(runId)).runId
    const second = (await api.runs.get(again))!
    expect(second.workspace!.sourcePath).toBe(first.workspace!.sourcePath)
    expect(second.workspace!.path).not.toBe(first.workspace!.path)
    await api.runs.cancel(again)

    const resumed = (await api.runs.resume(runId)).runId
    expect((await api.runs.get(resumed))!.workspace).toEqual(first.workspace)
    expect((await api.runs.events(resumed)).some((e) => e.type === 'workspace.created')).toBe(false)
    await api.runs.cancel(resumed)
  })
})
