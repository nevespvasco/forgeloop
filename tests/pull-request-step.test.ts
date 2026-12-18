import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FactorySchema, StepSchema, type Factory, type PullRequestConfig, type RunEvent, type Step, type WorkspaceConfig } from '../src/shared/domain'
import { exportFactory, importFactory, stripAfterOpenAutoFix } from '../src/core/portability'
import { GH_TOKEN, connect, fakeGithub, fakeModel, harness, type FakeGithubOptions, type Harness } from './service-harness'
import { tempDir, testProject } from './helpers'

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  }).trim()

/** Every harness of a test, so a run still waiting at its approval is stopped before its folder goes. */
const tracked: Harness[] = []
afterEach(async () => {
  for (const h of tracked.splice(0)) {
    for (const summary of await h.api.runs.list()) {
      if (summary.status !== 'running' && summary.status !== 'awaiting-approval') continue
      await h.api.runs.cancel(summary.id).catch(() => undefined)
      await h.finished(summary.id)
    }
    h.api.shutdown()
  }
})

const command = (id: string, text: string): Step => StepSchema.parse({ id, title: id, kind: 'command', prompt: '', command: text })
const prStep = (config: Partial<PullRequestConfig> = {}, extra: Partial<Step> = {}): Step =>
  StepSchema.parse({ id: 'pr', title: 'Open pull request', kind: 'pull-request', prompt: '', pullRequest: { writer: 'template', draft: true, title: 'Add feature', body: 'Adds a file.\n\n{{previous}}', ...config }, ...extra })

interface SetupOptions {
  /** App-wide switches under Settings → Integrations → GitHub → Pull request checks. */
  ci?: { watch: boolean; autoFix: boolean }
  gh?: FakeGithubOptions
  github?: boolean
  steps?: Step[]
  workspace?: WorkspaceConfig
  model?: (prompt: string) => string
  trustCommands?: boolean
}

/** A work repository on `main` with a local bare `origin` laid out as `acme/api.git`, a fake GitHub and the real services. */
async function setup(options: SetupOptions = {}) {
  const root = await tempDir('aif-pr-')
  const bare = join(root, 'acme', 'api.git')
  await mkdir(bare, { recursive: true })
  git(bare, 'init', '-q', '--bare', '-b', 'main')
  const work = join(root, 'work')
  await mkdir(work)
  git(work, 'init', '-q', '-b', 'main')
  git(work, 'config', 'core.hooksPath', '/dev/null')
  git(work, 'config', 'user.name', 'T')
  git(work, 'config', 'user.email', 't@t')
  await writeFile(join(work, 'a.txt'), 'one\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'remote', 'add', 'origin', bare)
  git(work, 'push', '-q', 'origin', 'main')

  const gh = await fakeGithub(options.gh)
  const model = await fakeModel(options.model ? (p) => options.model!(p) : () => 'ok')
  const h = await harness({ allowLocalRemote: true })
  tracked.push(h)
  if (options.github !== false) await connect(h, { github: gh.url })
  if (options.ci) {
    const current = await h.api.settings.get()
    await h.api.settings.set({ integrations: { ...current.integrations, github: { ...current.integrations.github, ci: options.ci } } })
  }
  await h.api.providers.save({ ...(await h.api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: model.url, enabled: true, defaultModel: 'local' })
  // The folder and where a run works belong to the project (ADR-0046).
  const project = await h.api.projects.createFromFolder(work)
  if (options.workspace) await h.api.projects.save({ ...project, workspace: options.workspace })
  const base = await h.api.factories.createFromTemplate('pr-description', undefined, project.id)
  const factory: Factory = await h.api.factories.save(
    FactorySchema.parse({
      ...base,
      name: 'Test',
      providerId: 'ollama',
      steps: options.steps ?? [command('make', 'echo hello > feature.txt'), prStep()],
      trustCommands: options.trustCommands ?? true,
      projectId: project.id
    })
  )

  const eventsOf = (runId: string): RunEvent[] => h.events.filter((e) => e.runId === runId)
  /** Waits until the step asks for approval, or the run ends first (then it says how). */
  const approval = async (runId: string, path = 'pr'): Promise<Extract<RunEvent, { type: 'approval.requested' }>> => {
    const deadline = Date.now() + 8000
    for (;;) {
      const seen = eventsOf(runId).find((e) => e.type === 'approval.requested' && e.path === path)
      if (seen && seen.type === 'approval.requested') return seen
      const done = eventsOf(runId).find((e) => e.type === 'run.finished')
      if (done && done.type === 'run.finished') throw new Error(`The run ended (${done.status}: ${done.error ?? ''}) before asking for approval`)
      if (Date.now() > deadline) throw new Error('timed out waiting for approval')
      await new Promise((r) => setTimeout(r, 5))
    }
  }
  /** Waits for the plan to be shown again after a retry: a fixed pause is too short on a slow machine. */
  const secondApproval = async (runId: string): Promise<void> => {
    const deadline = Date.now() + 8000
    while (eventsOf(runId).filter((e) => e.type === 'approval.requested' && e.path === 'pr').length < 2) {
      if (Date.now() > deadline) throw new Error('timed out waiting for the second approval')
      await new Promise((r) => setTimeout(r, 5))
    }
  }
  const posts = () => gh.requests.filter((r) => r.method === 'POST' && r.path === '/repos/acme/api/pulls')
  const start = async (extra: { origin?: { source: 'github'; repo: string; number: number; kind: 'issue' | 'pr' } } = {}) =>
    (await h.api.runs.start({ factoryId: factory.id, input: 'build the feature', ...extra })).runId
  return { root, bare, work, gh, model, h, factory, eventsOf, approval, secondApproval, posts, start }
}

const finishedRun = async (t: Awaited<ReturnType<typeof setup>>, runId: string) => {
  await t.h.finished(runId)
  return (await t.h.api.runs.get(runId))!
}

describe.skipIf(!hasGit)('the pull-request step', () => {
  it('shows the plan first, then commits, pushes and opens a draft pull request when approved', async () => {
    const t = await setup()
    const runId = await t.start()
    const asked = await t.approval(runId)

    // Nothing has been written while the user is looking at the plan.
    expect(asked.gate).toBe('after')
    expect(t.posts()).toHaveLength(0)
    expect(git(t.bare, 'branch', '--list')).not.toContain('forgeloop')
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    const plan = asked.step.pullRequest!.plan
    expect(plan).toMatchObject({ repo: 'acme/api', base: 'main', draft: true, commit: true, createBranch: true, title: 'Add feature', files: [{ path: 'feature.txt', code: '??' }] })
    expect(plan.head).toMatch(/^forgeloop\/test-[a-z0-9]{6}$/)
    expect(plan.body).toContain('Adds a file.')
    expect(plan.body).toContain(`_Opened by Forgeloop · run ${runId}_`)
    expect(asked.step.output).toBe(`${plan.title}\n\n${plan.body}`)

    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    const run = await finishedRun(t, runId)
    expect(run.status).toBe('succeeded')
    expect(run.stepRuns.find((s) => s.stepId === 'pr')).toMatchObject({ status: 'succeeded', output: 'https://github.com/acme/api/pull/77' })
    expect(run.stepRuns.find((s) => s.stepId === 'pr')?.pullRequest?.result).toEqual({ number: 77, url: 'https://github.com/acme/api/pull/77', existing: false })

    // What reached the world: one commit on a new branch, pushed, and one pull request.
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(plan.head)
    expect(git(t.work, 'log', '-1', '--format=%s')).toBe('Add feature')
    expect(git(t.bare, 'rev-parse', `refs/heads/${plan.head}`)).toBe(git(t.work, 'rev-parse', 'HEAD'))
    expect(git(t.bare, 'ls-tree', '--name-only', plan.head)).toContain('feature.txt')
    const sent = JSON.parse(t.posts()[0]!.body)
    expect(sent).toEqual({ title: 'Add feature', head: plan.head, base: 'main', body: plan.body, draft: true })
    expect(t.posts()[0]!.headers.authorization).toBe(`Bearer ${GH_TOKEN}`)

    // The audit trail, in order and gap-free.
    const events = await t.h.api.runs.events(runId)
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    const types = events.map((e) => e.type).filter((type) => ['approval.requested', 'approval.resolved', 'git.committed', 'git.pushed', 'pr.opened'].includes(type))
    expect(types).toEqual(['approval.requested', 'approval.resolved', 'git.committed', 'git.pushed', 'pr.opened'])
    expect(events.find((e) => e.type === 'pr.opened')).toMatchObject({ repo: 'acme/api', number: 77, head: plan.head, base: 'main', draft: true, existing: false, path: 'pr' })
    expect(events.find((e) => e.type === 'git.pushed')).toMatchObject({ remote: 'origin', branch: plan.head, repo: 'acme/api' })
    expect(events.find((e) => e.type === 'git.committed')).toMatchObject({ files: ['feature.txt'], message: 'Add feature\n\nAdds a file.' }) // the description's first paragraph says why (ADR-0153)
  })

  it('lists what the run left for later in the description, with the model’s words kept inert (ADR-0084)', async () => {
    const answer = `Wrote the file.\n\`\`\`followups\n${JSON.stringify([{ title: 'Ping @octocat about #12', detail: 'x' }, { title: 'Add a limiter test', detail: '' }])}\n\`\`\``
    const work = StepSchema.parse({ id: 'work', title: 'Work', kind: 'generate', prompt: 'do it', reportFollowUps: true })
    const t = await setup({ steps: [command('make', 'echo hello > feature.txt'), work, prStep()], model: () => answer })
    const runId = await t.start()
    const { body } = (await t.approval(runId)).step.pullRequest!.plan
    expect(body).toContain('Adds a file.\n\nWrote the file.')
    expect(body).toContain('### Left for later\n\n- `Ping @octocat about #12`\n- `Add a limiter test`')
    expect(body).not.toContain('followups')
    expect(body.replace(/`[^`]*`/g, '')).not.toMatch(/@octocat|#12/)
    expect(body.indexOf('Left for later')).toBeLessThan(body.indexOf('Opened by Forgeloop'))
  })

  it('always asks, even when the factory trusts commands and the step says no gate, and ignores text sent back with the approval', async () => {
    const t = await setup({ trustCommands: true, steps: [command('make', 'echo hello > feature.txt'), prStep({}, { gate: 'none' })] })
    const runId = await t.start()
    await t.approval(runId) // the command step ran without asking; the pull request did not
    expect(t.eventsOf(runId).filter((e) => e.type === 'approval.requested')).toHaveLength(1)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve', editedOutput: 'EVIL TITLE\n\nEVIL BODY' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    expect(JSON.parse(t.posts()[0]!.body)).toMatchObject({ title: 'Add feature' })
    expect(t.posts()[0]!.body).not.toContain('EVIL')
  })

  it('writes nothing when it is rejected', async () => {
    const t = await setup()
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'reject', reason: 'not now' })
    const run = await finishedRun(t, runId)
    expect(run.status).toBe('cancelled')
    expect(t.posts()).toHaveLength(0)
    expect(git(t.bare, 'branch', '--list').split('\n').map((b) => b.replace('* ', '').trim())).toEqual(['main']) // only what setup pushed
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git(t.work, 'status', '--porcelain')).toBe('?? feature.txt')
    expect((await t.h.api.runs.events(runId)).some((e) => e.type === 'git.committed' || e.type === 'git.pushed' || e.type === 'pr.opened')).toBe(false)
  })

  it('stops, writing nothing, when the files changed after they were approved', async () => {
    const t = await setup()
    const runId = await t.start()
    await t.approval(runId)
    await writeFile(join(t.work, 'feature.txt'), 'something else entirely\n')
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    const run = await finishedRun(t, runId)
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/changed after the pull request was approved/)
    expect(t.posts()).toHaveLength(0)
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git(t.bare, 'branch', '--list').split('\n').map((b) => b.replace('* ', '').trim())).toEqual(['main']) // only what setup pushed
  })

  it('has a model write the title and description when asked, with the step prompt as its instructions', async () => {
    const t = await setup({
      model: () => 'Tidy the cart\n\nFixes the crash on an empty cart.',
      steps: [command('make', 'echo hello > feature.txt'), prStep({ writer: 'model', draft: false }, { prompt: 'Write the pull request for: {{previous}}' })]
    })
    const runId = await t.start()
    const asked = await t.approval(runId)
    expect(asked.step.pullRequest!.plan).toMatchObject({ title: 'Tidy the cart', draft: false })
    expect(t.model.prompts.at(-1)).toContain('Write the pull request for:')
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    expect(JSON.parse(t.posts()[0]!.body)).toMatchObject({ title: 'Tidy the cart', draft: false })
    expect(JSON.parse(t.posts()[0]!.body).body).toContain('Fixes the crash on an empty cart.')
  })

  it('lets the user ask the model again with feedback when rejecting with a retry', async () => {
    let n = 0
    const t = await setup({
      model: () => (++n === 1 ? 'First title\n\nFirst body' : 'Second title\n\nSecond body'),
      steps: [command('make', 'echo hello > feature.txt'), prStep({ writer: 'model' }, { prompt: 'Write it.' })]
    })
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'reject', reason: 'shorter', retry: true })
    await t.secondApproval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    expect(JSON.parse(t.posts()[0]!.body).title).toBe('Second title')
    expect(t.model.prompts.at(-1)).toContain('shorter')
  })

  it('does not open a second pull request when one is already open for the branch', async () => {
    const t = await setup({ gh: { openPulls: [{ number: 9, head: 'bot/fixed' }] }, workspace: { mode: 'branch', branchPattern: 'bot/fixed' } })
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    const run = await finishedRun(t, runId)
    expect(run.status).toBe('succeeded')
    expect(t.posts()).toHaveLength(0)
    expect(run.stepRuns.find((s) => s.stepId === 'pr')?.pullRequest?.result).toEqual({ number: 9, url: 'https://github.com/acme/api/pull/9', existing: true })
    expect(git(t.bare, 'rev-parse', 'refs/heads/bot/fixed')).toBe(git(t.work, 'rev-parse', 'HEAD')) // the push updated it
  })

  it('pushes an existing branch as it is, committing nothing', async () => {
    const t = await setup({ steps: [prStep({ branch: 'side' })] })
    git(t.work, 'switch', '-q', '-c', 'side')
    await writeFile(join(t.work, 's.txt'), 's\n')
    git(t.work, 'add', '.')
    git(t.work, 'commit', '-q', '-m', 'side work')
    git(t.work, 'switch', '-q', 'main')
    await writeFile(join(t.work, 'unrelated.txt'), 'leave me\n')
    const runId = await t.start()
    const asked = await t.approval(runId)
    expect(asked.step.pullRequest!.plan).toMatchObject({ head: 'side', base: 'main', commit: false, createBranch: false, files: [], commitsAhead: 1 })
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    expect(git(t.bare, 'rev-parse', 'refs/heads/side')).toBe(git(t.work, 'rev-parse', 'side'))
    expect(git(t.work, 'status', '--porcelain')).toBe('?? unrelated.txt') // not committed
    expect(JSON.parse(t.posts()[0]!.body)).toMatchObject({ head: 'side', base: 'main' })
  })

  it('has nothing to open when the run changed no file', async () => {
    const t = await setup({ steps: [prStep()] })
    const run = await finishedRun(t, await t.start())
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/nothing to open a pull request for/)
    expect(t.posts()).toHaveLength(0)
  })

  it('does not run while GitHub is switched off, and says so', async () => {
    const t = await setup({ github: false })
    const run = await finishedRun(t, await t.start())
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/GitHub is switched off/)
    expect(git(t.work, 'status', '--porcelain')).toBe('?? feature.txt')
  })

  it('reports GitHub refusing the pull request, after the branch was pushed', async () => {
    const t = await setup({ gh: { createStatus: 422 } })
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    const run = await finishedRun(t, runId)
    expect(run.status).toBe('failed')
    expect(run.error).toBeTruthy()
    expect(run.stepRuns.find((s) => s.stepId === 'pr')?.pullRequest?.result).toBeUndefined()
    const types = (await t.h.api.runs.events(runId)).map((e) => e.type)
    expect(types).not.toContain('pr.opened')
  })

  it('never lets a token reach the run, its events or the audit trail', async () => {
    const t = await setup()
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    const run = await finishedRun(t, runId)
    expect(JSON.stringify([run, await t.h.api.runs.events(runId)])).not.toContain(GH_TOKEN)
  })

  it('is skipped inside a parallel group, where two steps would fight over one repository', async () => {
    const group = StepSchema.parse({ id: 'group', title: 'group', kind: 'parallel', prompt: '', steps: [prStep()] })
    const t = await setup({ steps: [command('make', 'echo hello > feature.txt'), group] })
    const run = await finishedRun(t, await t.start())
    expect(run.stepRuns.find((s) => s.stepId === 'pr')).toMatchObject({ status: 'skipped' })
    expect(t.posts()).toHaveLength(0)
  })
})

describe.skipIf(!hasGit)('a workspace made when the run starts', () => {
  it('works on a new branch in the project folder', async () => {
    const t = await setup({ workspace: { mode: 'branch', branchPattern: 'forge/{factory}-{run}' } })
    const runId = await t.start()
    const asked = await t.approval(runId)
    const run = (await t.h.api.runs.get(runId))!
    expect(run.workspace).toMatchObject({ mode: 'branch', sourcePath: t.work, path: t.work, base: 'main' })
    expect(run.workspace!.branch).toMatch(/^forge\/test-[a-z0-9]{6}$/)
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(run.workspace!.branch)
    expect(asked.step.pullRequest!.plan).toMatchObject({ head: run.workspace!.branch, base: 'main', createBranch: false, commit: true })
    const created = t.eventsOf(runId).find((e) => e.type === 'workspace.created')
    expect(created).toMatchObject({ mode: 'branch', branch: run.workspace!.branch, base: 'main' })
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
  })

  it('works in its own worktree and leaves the checkout alone', async () => {
    const trees = await tempDir('aif-trees-')
    const t = await setup({ workspace: { mode: 'worktree', worktreeRoot: trees } })
    const runId = await t.start()
    const asked = await t.approval(runId)
    const run = (await t.h.api.runs.get(runId))!
    expect(run.workspace).toMatchObject({ mode: 'worktree', sourcePath: t.work, base: 'main' })
    expect(run.workspace!.path.startsWith(await realpath(trees))).toBe(true)
    expect(run.factory.context.projectPath).toBe(run.workspace!.path) // the steps worked there
    expect(existsSync(join(run.workspace!.path, 'feature.txt'))).toBe(true)
    // The user's own folder: same branch, clean, no stray file.
    expect(git(t.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git(t.work, 'status', '--porcelain')).toBe('')
    expect(existsSync(join(t.work, 'feature.txt'))).toBe(false)
    expect(asked.step.pullRequest!.plan).toMatchObject({ head: run.workspace!.branch, base: 'main', commit: true, createBranch: false })

    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    expect(git(t.bare, 'ls-tree', '--name-only', run.workspace!.branch)).toContain('feature.txt')
    expect(git(t.work, 'status', '--porcelain')).toBe('')
    expect((await t.h.api.runs.get(runId))!.factory.workspace).toMatchObject({ mode: 'worktree' })
  })

  it('refuses to start, leaving no run behind, when the workspace cannot be made', async () => {
    const t = await setup({ workspace: { mode: 'worktree' } })
    await expect(t.start()).rejects.toThrow(/needs a folder for it/)
    expect(await t.h.api.runs.list()).toEqual([])
    const plain = await tempDir('aif-notgit-')
    const other = await t.h.api.projects.createFromFolder(plain)
    await t.h.api.projects.save({ ...other, workspace: { mode: 'branch' } })
    const f = await t.h.api.factories.duplicate(t.factory.id, other.id)
    await expect(t.h.api.runs.start({ factoryId: f.id, input: 'x' })).rejects.toThrow(/not a git repository/)
    expect(await t.h.api.runs.list()).toEqual([])
  })

  it('makes a fresh worktree on re-run and reuses the same one on resume', async () => {
    const trees = await tempDir('aif-trees-')
    const t = await setup({ workspace: { mode: 'worktree', worktreeRoot: trees }, steps: [command('make', 'echo hello > feature.txt'), prStep({ branch: 'ghost' })] })
    const first = await t.start()
    const failed = await finishedRun(t, first)
    expect(failed.status).toBe('failed')

    const resumed = (await t.h.api.runs.resume(first)).runId
    const again = await finishedRun(t, resumed)
    expect(again.workspace).toEqual(failed.workspace)
    expect(t.eventsOf(resumed).some((e) => e.type === 'workspace.created')).toBe(false)

    const rerun = (await t.h.api.runs.rerun(first)).runId
    const fresh = await finishedRun(t, rerun)
    expect(fresh.workspace!.path).not.toBe(failed.workspace!.path)
    expect(fresh.workspace!.sourcePath).toBe(t.work)
    expect(existsSync(fresh.workspace!.path)).toBe(true)
    expect(t.eventsOf(rerun).filter((e) => e.type === 'workspace.created')).toHaveLength(1)

    await rm(failed.workspace!.path, { recursive: true, force: true })
    await expect(t.h.api.runs.resume(first)).rejects.toThrow(/no longer exists/)
  })
})

describe.skipIf(!hasGit)('following checks after opening (ADR-0039)', () => {
  const open = async (t: Awaited<ReturnType<typeof setup>>) => {
    const runId = await t.start()
    await t.approval(runId)
    await t.h.api.runs.resolveApproval(runId, 'pr', { action: 'approve' })
    expect((await finishedRun(t, runId)).status).toBe('succeeded')
    return runId
  }
  const watches = async (t: Awaited<ReturnType<typeof setup>>) => (await t.h.api.integrations.ciWatches()).map((w) => w.watch)

  it('follows the pull request it opened, fixing with the chosen factory only when both switches are on', async () => {
    const t = await setup({ ci: { watch: true, autoFix: true }, steps: [command('make', 'echo hello > feature.txt'), prStep({ afterOpen: { follow: true, autoFix: true, fixFactoryId: 'fac_fixer' } })] })
    const runId = await open(t)
    expect(await watches(t)).toMatchObject([{ ref: { repo: 'acme/api', number: 77 }, autoFix: true, factoryId: 'fac_fixer' }])
    expect(t.eventsOf(runId).find((e) => e.type === 'ci.watch.added')).toMatchObject({ repo: 'acme/api', number: 77, autoFix: true, factoryId: 'fac_fixer', path: 'pr' })
  })

  it('fixes with this factory when none is chosen, and proposes nothing when the app-wide auto-fix is off', async () => {
    const t = await setup({ ci: { watch: true, autoFix: false }, steps: [command('make', 'echo hello > feature.txt'), prStep({ afterOpen: { follow: true, autoFix: true } })] })
    await open(t)
    expect(await watches(t)).toMatchObject([{ autoFix: false, factoryId: t.factory.id }])
  })

  it('follows without fixing when the step asks only to follow', async () => {
    const t = await setup({ ci: { watch: true, autoFix: true }, steps: [command('make', 'echo hello > feature.txt'), prStep({ afterOpen: { follow: true, autoFix: false } })] })
    await open(t)
    expect(await watches(t)).toMatchObject([{ autoFix: false }])
  })

  it('adds nothing when following checks is switched off app-wide, and still opens the pull request', async () => {
    const t = await setup({ ci: { watch: false, autoFix: true }, steps: [command('make', 'echo hello > feature.txt'), prStep({ afterOpen: { follow: true, autoFix: true } })] })
    const runId = await open(t)
    expect(await watches(t)).toEqual([])
    expect(t.eventsOf(runId).some((e) => e.type === 'ci.watch.added')).toBe(false)
    expect(t.eventsOf(runId).some((e) => e.type === 'pr.opened')).toBe(true)
  })

  it('adds nothing when the step does not ask to follow', async () => {
    const t = await setup({ ci: { watch: true, autoFix: true } })
    await open(t)
    expect(await watches(t)).toEqual([])
  })

  it('parses a factory saved before afterOpen existed', () => {
    const step = StepSchema.parse({ id: 'pr', title: 'PR', kind: 'pull-request', prompt: '', pullRequest: { writer: 'template', draft: true } })
    expect(step.pullRequest?.afterOpen).toBeUndefined()
  })

  it('resets autoFix on import, in templates and in nested steps, but keeps following and the factory choice', () => {
    const afterOpen = { follow: true, autoFix: true, fixFactoryId: 'fac_x' }
    const group = StepSchema.parse({ id: 'g', title: 'g', kind: 'loop', prompt: '', steps: [prStep({ afterOpen })] })
    const factory = FactorySchema.parse({ id: 'f', name: 'x', createdAt: 1, updatedAt: 1, steps: [prStep({ afterOpen }), group] })
    const imported = importFactory(exportFactory(factory))
    expect(imported.steps[0]!.pullRequest?.afterOpen).toEqual({ follow: true, autoFix: false, fixFactoryId: 'fac_x' })
    expect(imported.steps[1]!.steps?.[0]?.pullRequest?.afterOpen?.autoFix).toBe(false)
    expect(stripAfterOpenAutoFix(factory.steps)[0]!.pullRequest?.afterOpen?.autoFix).toBe(false)
    expect(factory.steps[0]!.pullRequest?.afterOpen?.autoFix).toBe(true) // the original is not touched
  })
})

describe('exporting and importing a factory with a workspace', () => {
  it('keeps the mode and the pattern but never the worktree folder', () => {
    const factory = FactorySchema.parse({
      id: 'f', name: 'x', createdAt: 1, updatedAt: 1,
      workspace: { mode: 'worktree', branchPattern: 'bot/{run}', worktreeRoot: '/home/me/trees' },
      steps: [prStep()]
    })
    const text = exportFactory(factory)
    expect(text).not.toContain('/home/me/trees')
    const imported = importFactory(text)
    expect(imported.workspace).toEqual({ mode: 'worktree', branchPattern: 'bot/{run}' })
    expect(imported.steps[0]!.pullRequest).toMatchObject({ writer: 'template', draft: true })
  })
})
