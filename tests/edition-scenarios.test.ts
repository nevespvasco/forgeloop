import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAutopilotServices, type AutopilotServices, type EditionHost } from '@core/editions/autopilot/services'
import { defaultProjectConfig, type EditionProjectConfig, type TaskRow } from '@autopilot/shared/types'
import type { RunEvent } from '@shared/domain'
import { DB_ID, GH_TOKEN, NOTION_TOKEN, TYPESAFE_KEY, fakeModel } from './service-harness'
import { GITHUB_API, LINEAR_API, LINEAR_KEY, NOTION_API, NOTION_ME, TYPESAFE_API, fakeWorld, green, red } from './fake-world'
import { GithubClient } from '@core/integrations/github'
import { GithubEditionApi } from '@core/integrations/github-edition'
import { SCREENSHOT_BRANCH } from '@autopilot/shared/screenshots'
import { git, hasGit } from './git-helpers'
import { tempDir } from './helpers'
import { obsidianTaskId } from '@core/integrations/obsidian-edition'

/**
 * The Autopilot edition from end to end (ADR-0093 to ADR-0101): the real services, the real engine and git, a local bare remote laid out
 * as acme/api, and fakes for GitHub, Linear, TypeSafe and the model. Each scenario drives the loop by hand (one `evaluateNow` is one tick)
 * and checks what reached the outside world.
 */

const open: AutopilotServices[] = []
afterEach(async () => {
  for (const s of open.splice(0)) s.shutdown()
})

const PLAN = (cats: string[]) => `Checks.\n\n\`\`\`verification-plan\n${JSON.stringify(cats)}\n\`\`\``
const PASS = (category: string) => `Looks right.\n\n\`\`\`verification\n${JSON.stringify({ category, verdict: 'pass', findings: [] })}\n\`\`\``

/** The model: chooses no extra checks, writes the feature file, and passes any review it is asked for. */
function defaultModel(prompt: string): string {
  if (prompt.includes('Which of these checks')) return PLAN([])
  if (prompt.includes('Report of the failing checks')) return 'Fixed.\n\n```txt file=check.txt\nok\n```'
  if (prompt.includes('Implement exactly what the task asks')) return 'Done.\n\n```txt file=feature.txt\nhello\n```'
  const review = /"category":\s*"(\w+)"/.exec(prompt) ?? /category (\w+)/.exec(prompt)
  if (review) return PASS(review[1] as string)
  return 'ok'
}

interface Options {
  model?: (prompt: string) => string
  config?: Partial<EditionProjectConfig>
  /** The Makefile's `test` target exits with this unless `check.txt` holds "ok" (0 = always passes). */
  testExit?: number
  install?: string
  env?: string
  ci?: { watch: boolean; autoFix: boolean }
  /** The page capture the Electron host does; returns this PNG for every capture. */
  capture?: Uint8Array
}

async function scenario(options: Options = {}) {
  const root = await tempDir('aif-scn-')
  const bare = join(root, 'acme', 'api.git')
  await mkdir(bare, { recursive: true })
  git(bare, 'init', '-q', '--bare', '-b', 'main')
  const work = join(root, 'work')
  await mkdir(work)
  git(work, 'init', '-q', '-b', 'main')
  git(work, 'config', 'core.hooksPath', '/dev/null')
  git(work, 'config', 'user.name', 'T')
  git(work, 'config', 'user.email', 't@t')
  const exit = options.testExit ?? 0
  await writeFile(join(work, 'Makefile'), `test:\n\t@test "$$(cat check.txt 2>/dev/null)" = ok || exit ${exit}\n${options.install ? `deps:\n\t@${options.install}\n` : ''}`)
  await writeFile(join(work, '.gitignore'), '.env\n')
  if (options.env !== undefined) await writeFile(join(work, '.env.example'), options.env)
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'remote', 'add', 'origin', bare)
  git(work, 'push', '-q', 'origin', 'main')
  git(work, 'branch', 'develop')
  git(work, 'push', '-q', 'origin', 'develop')

  const world = fakeWorld({ bare })
  const model = await fakeModel((p) => (options.model ?? defaultModel)(p))
  const dataDir = await tempDir('aif-scn-data-')
  const events: RunEvent[] = []
  const host: EditionHost = {
    dataDir,
    cipher: { backend: async () => 'os-keychain', encrypt: async (s) => Buffer.from(`enc:${s}`), decrypt: async (b) => b.toString().replace(/^enc:/, '') },
    appVersion: '0.0.0-test',
    platform: 'linux',
    chooseSavePath: async () => null,
    chooseOpenFile: async () => null,
    chooseDirectory: async () => null,
    revealInFileManager: async () => undefined,
    writeTextFile: async () => undefined,
    readTextFile: async () => '',
    publish: (e) => void events.push(e as RunEvent),
    ...(options.capture ? { openExternal: async () => undefined, capturePage: async () => Buffer.from(options.capture as Uint8Array) } : {})
  }
  const api = createAutopilotServices(host, {
    fetch: world.fetch,
    allowLocalRemote: true,
    logHostAllowed: () => true,
    ciTiming: { setInterval: () => ({}) as never, clearInterval: () => undefined } as never
  })
  open.push(api)
  await api.init()

  const settings = await api.settings.get()
  await api.settings.set({
    integrations: {
      ...settings.integrations,
      github: { ...settings.integrations.github, enabled: true, apiUrl: GITHUB_API, auth: 'token', owners: [], ci: options.ci ?? { watch: true, autoFix: true } },
      linear: { enabled: true, apiUrl: LINEAR_API, teamKeys: [] },
      notion: { enabled: true, apiUrl: NOTION_API, databaseId: DB_ID },
      typesafe: { ...settings.integrations.typesafe, enabled: true, apiUrl: TYPESAFE_API, model: 'jev-latest' }
    }
  })
  await api.integrations.setSecret('github', GH_TOKEN)
  await api.integrations.setSecret('linear', LINEAR_KEY)
  await api.integrations.setSecret('typesafe', TYPESAFE_KEY)
  await api.integrations.setSecret('notion', NOTION_TOKEN)
  await api.providers.save({ ...(await api.providers.list()).find((p) => p.id === 'ollama')!, baseUrl: model.url, enabled: true, defaultModel: 'local' })
  await api.settings.set({ defaultProviderId: 'ollama' })

  const card = await api.setup.addProject(work)
  const config: EditionProjectConfig = {
    ...defaultProjectConfig(),
    enabled: true,
    readyStates: ['Ready'],
    stateMap: { taken: 'In Progress', 'pr-opened': 'In Review', 'merged-integration': 'Testing', blocked: 'Blocked', promoted: 'Done' },
    reviewers: { users: ['carol'], teams: [] },
    ...options.config
  }
  const projectId = card.id

  const tasks = async (): Promise<TaskRow[]> => (await api.work.board()).tasks.filter((t) => t.projectId === projectId)
  const task = async (id: string): Promise<TaskRow> => {
    const row = (await tasks()).find((t) => t.taskId === id)
    if (!row) throw new Error(`no row for ${id}`)
    return row
  }
  const runFinished = (runId: string, timeoutMs = 20_000) =>
    new Promise<Extract<RunEvent, { type: 'run.finished' }>>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs
      const poll = setInterval(() => {
        const done = events.find((e) => e.runId === runId && e.type === 'run.finished')
        if (done) (clearInterval(poll), resolve(done as Extract<RunEvent, { type: 'run.finished' }>))
        else if (Date.now() > deadline) (clearInterval(poll), reject(new Error(`run ${runId} did not finish`)))
      }, 10)
    })
  /** Waits until a condition on the board holds (the services react to run events in the background). */
  const until = async (what: string, check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out: ${what}; tasks: ${JSON.stringify(await tasks(), null, 1).slice(0, 2000)}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  const tick = () => api.work.evaluateNow()
  /** Ticks until the task's first run finished and the pull request (if any) is recorded. */
  const workThrough = async (id: string): Promise<TaskRow> => {
    const row = await task(id)
    if (!row.runId) throw new Error(`${id} has no run: ${row.reason ?? row.phase}`)
    const done = await runFinished(row.runId)
    await until(`${id} leaves working`, async () => (await task(id)).phase !== 'working')
    // The record of the checks on the opened commit is written just after the pull request opens; the gate asks for it.
    if ((await task(id)).pullRequest) await until(`${id} has its checks recorded`, async () => ((await task(id)).evidence?.length ?? 0) >= 1)
    return { ...(await task(id)), finished: done } as TaskRow & { finished: typeof done }
  }

  /** The app opened again on the same data. */
  const reopen = async () => {
    api.shutdown()
    const next = createAutopilotServices(host, { fetch: world.fetch, allowLocalRemote: true, logHostAllowed: () => true, ciTiming: { setInterval: () => ({}) as never, clearInterval: () => undefined } as never })
    open.push(next)
    await next.init()
    return next
  }

  return { reopen, root, bare, work, world, model, api, events, dataDir, projectId, config, tasks, task, tick, until, runFinished, workThrough, save: (c: Partial<EditionProjectConfig> = {}) => api.setup.save(projectId, { ...config, ...c }) }
}

type Scenario = Awaited<ReturnType<typeof scenario>>

const merged = (s: Scenario) => s.world.merges().length

describe.skipIf(!hasGit)('Autopilot scenarios', () => {
  it('A. takes a ready Linear task, works in a worktree off develop, opens a PR into develop, and merges after a human approval', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file', { description: 'Create feature.txt with hello.' })
    s.world.issue('ENG-2', 'Not mine yet', { state: 'Backlog' })

    await s.tick()
    const started = await s.task('ENG-1')
    expect(started.phase, started.reason).toBe('working')
    expect(s.world.state.issues.get('ENG-1')?.state).toBe('In Progress')
    expect((await s.tasks()).some((t) => t.taskId === 'ENG-2')).toBe(false)
    // The project's checkout is never where work happens.
    expect(git(s.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')

    const afterRun = await s.workThrough('ENG-1')
    expect(afterRun.phase, afterRun.reason).toBe('waiting-checks')
    const pr = s.world.pull()
    expect(pr.base).toBe('develop')
    expect(pr.head).toMatch(/^autopilot\//)
    expect(git(s.bare, 'show', `${pr.head}:feature.txt`)).toBe('hello')
    expect(s.world.state.issues.get('ENG-1')?.comments.join('\n')).toMatch(/pull request/i)
    expect(s.world.state.issues.get('ENG-1')?.state).toBe('In Review')

    // Green checks: reviewers are asked, and nothing merges without a person.
    await s.tick()
    expect(pr.reviewers).toEqual(['carol'])
    expect(merged(s)).toBe(0)
    expect((await s.task('ENG-1')).reason).toMatch(/approv/i)

    s.world.approve(pr)
    await s.tick()
    expect(merged(s)).toBe(1)
    const done = await s.task('ENG-1')
    expect(done.phase).toBe('merged')
    expect(s.world.state.issues.get('ENG-1')?.state).toBe('Testing')
    // The worktree is gone, the project folder untouched.
    expect(done.worktreeRemoved).toBe(true)
    expect(existsSync(join(s.work, 'feature.txt'))).toBe(false)
  })

  it('S. opens a pull request held for a person when a last review disagrees after everything had passed, and never merges it (ADR-0176)', async () => {
    const calls: Record<string, number> = {}
    const said = (category: string, verdict: 'pass' | 'fail', extra: object = {}) =>
      `Read it.\n\n\`\`\`verification\n${JSON.stringify({ category, verdict, findings: verdict === 'fail' ? ['the old greeting is gone, says @octocat'] : [], ...extra })}\n\`\`\``
    const s = await scenario({
      model: (prompt) => {
        if (prompt.includes('Which of these checks')) return PLAN(['api'])
        const category = (/"category":\s*"(\w+)"/.exec(prompt) ?? /category (\w+)/.exec(prompt))?.[1]
        if (category !== 'acceptance' && category !== 'api') return defaultModel(prompt)
        const n = (calls[category] = (calls[category] ?? 0) + 1)
        // The contract review fails once, so the coverage is only remembered in the round where everything passes, and then disagrees.
        if (category === 'api') return said('api', n === 1 ? 'fail' : 'pass', { notes: ['no version bump'] })
        return said('acceptance', n === 1 ? 'pass' : 'fail', { criteria: [{ n: 1, status: 'met', evidence: 'feature.txt' }] })
      }
    })
    await s.save({ mergeWithoutApproval: true })
    s.world.issue('ENG-1', 'Add a greeting file', { description: 'Create feature.txt with hello.\n\n## Acceptance criteria\n\n- feature.txt holds hello\n' })
    await s.tick()
    const row = await s.workThrough('ENG-1')
    expect(row.phase, row.reason).toBe('waiting-checks')
    expect(row.needsPerson).toContain('acceptance')
    expect(row.evidence?.at(-1)?.failed).toContain('acceptance')
    const pr = s.world.pull()
    expect(pr.body.startsWith('### Needs a person before it merges')).toBe(true)
    expect(pr.body).toContain('`the old greeting is gone, says @octocat`')
    expect(pr.body).toMatch(/### Known issues[\s\S]*`no version bump`/)

    s.world.approve(pr)
    await s.tick()
    await s.tick()
    expect(merged(s)).toBe(0)
    expect(await s.task('ENG-1')).toMatchObject({ phase: 'waiting-review', reason: expect.stringMatching(/waits for you to decide/) })
  })

  it('B. fixes red checks with the fix factory in the same worktree and branch, then merges after the approval', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    let firstHead: string | undefined
    s.world.state.checksFor = (sha) => ((firstHead ??= sha) === sha ? [red('test')] : [green('test')])
    await s.tick()
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    const opened = git(s.bare, 'rev-parse', `refs/heads/${pr.head}`)

    await s.tick()
    const fixing = await s.task('ENG-1')
    expect(fixing).toMatchObject({ phase: 'waiting-checks', fixAttempts: 1 })
    expect(fixing.fixRunId).toBeTruthy()
    await s.runFinished(fixing.fixRunId as string)
    const fixRun = await s.api.runs.get(fixing.fixRunId as string)
    expect(fixRun?.factory.name).toBe('ENG-1 fix')
    expect(fixRun?.factory.steps.some((st) => st.kind === 'pull-request')).toBe(false)
    expect(fixRun?.workspace?.path).toBe((await s.api.runs.get(fixing.runId as string))?.workspace?.path)
    await s.until('the fix is pushed', async () => git(s.bare, 'rev-parse', `refs/heads/${pr.head}`) !== opened)
    expect(git(s.bare, 'show', `${pr.head}:check.txt`)).toBe('ok')
    // The Usage screen tells the fix from the task's own run.
    const usage = await s.api.work.usage()
    expect([usage.tasks.runs.at(-1), usage.fixes.runs.at(-1)]).toEqual([1, 1])
    // The fix run's prompt got the scrubbed report of the failing check, never a second pull request.
    expect(s.model.prompts.some((p) => p.includes('Report of the failing checks') && p.includes('expected 2, got 1'))).toBe(true)
    expect(s.world.pullsOpened()).toHaveLength(1)
    // The record of the checks on the new commit is written just after the push; the gate asks for it.
    await s.until('the checks of the fix are recorded', async () => ((await s.task('ENG-1')).evidence?.length ?? 0) >= 2)

    s.world.approve(pr)
    await s.tick()
    expect(merged(s)).toBe(1)
    expect((await s.task('ENG-1')).phase).toBe('merged')
  })

  it('B3. brings the integration branch into a conflicting pull request and checks the change again with the fix factory', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    s.world.state.checksFor = () => [green('test')]
    await s.tick()
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    // The integration branch moved on with a file the pull request does not touch.
    git(s.work, 'checkout', '-q', 'develop')
    await writeFile(join(s.work, 'other.txt'), 'new\n')
    git(s.work, 'add', '.')
    git(s.work, 'commit', '-q', '-m', 'other')
    git(s.work, 'push', '-q', 'origin', 'develop')
    pr.mergeable = 'CONFLICTING'

    await s.tick()
    const checking = await s.task('ENG-1')
    expect(checking.fixAttempts).toBe(1)
    expect(checking.fixRunId).toBeTruthy()
    await s.runFinished(checking.fixRunId as string)
    const fixRun = await s.api.runs.get(checking.fixRunId as string)
    expect(fixRun?.factory.name).toBe('ENG-1 fix')
    expect(s.model.prompts.some((p) => p.includes('The integration branch was merged into this pull request branch'))).toBe(true)
    // The merge is made in the task's own worktree, which the fix run goes on in.
    expect(await readFile(join(fixRun?.workspace?.path as string, 'other.txt'), 'utf8')).toBe('new\n')
  })

  it('B2. never writes a file whose block the answer left open, and tells the next step what was not applied', async () => {
    const cut = (prompt: string) => (prompt.includes('Implement exactly what the task asks') ? 'Done.\n\n```txt file=feature.txt\nhel' : defaultModel(prompt))
    const s = await scenario({ model: cut })
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    const started = await s.task('ENG-1')
    await s.runFinished(started.runId as string)
    const run = await s.api.runs.get(started.runId as string)
    const mine = s.events.filter((e) => e.runId === started.runId)
    expect(mine).toContainEqual(expect.objectContaining({ type: 'artifact.refused', file: 'feature.txt', reason: 'unclosed' }))
    expect(mine.some((e) => e.type === 'artifact.applied' && e.file === 'feature.txt')).toBe(false)
    expect(existsSync(join(run?.workspace?.path as string, 'feature.txt'))).toBe(false)
    expect(s.model.prompts.some((p) => p.includes('did not apply feature.txt'))).toBe(true)
  })

  it('C. blocks after the last fix attempt: draft PR, comment and Blocked state; Resume checks it again', async () => {
    const s = await scenario()
    await s.save({ maxFixAttempts: 1 })
    s.world.issue('ENG-1', 'Add a greeting file')
    s.world.issue('ENG-2', 'Second task')
    s.world.state.checksFor = () => [red('test')]
    await s.tick()
    await s.workThrough('ENG-1')
    await s.tick()
    await s.runFinished((await s.task('ENG-1')).fixRunId as string)
    await s.until('the fix is pushed and the app is done with it', async () => s.world.requests.length > 0 && (await s.task('ENG-1')).fixFinished === true)
    await s.tick()
    const row = await s.task('ENG-1')
    expect(row.phase, row.reason).toBe('blocked')
    expect(row.reason).toMatch(/still failing/i)
    expect(s.world.pull().draft).toBe(true)
    expect(s.world.state.issues.get('ENG-1')?.state).toBe('Blocked')
    expect(s.world.state.issues.get('ENG-1')?.comments.some((c) => c.startsWith('Blocked:'))).toBe(true)
    expect(merged(s)).toBe(0)
    // The queue moves on: the slot is free again.
    expect((await s.task('ENG-2')).phase).not.toBe('queued')

    s.world.state.checksFor = () => [green('test')]
    await s.api.work.resumeTask(s.projectId, 'ENG-1')
    expect((await s.task('ENG-1'))).toMatchObject({ phase: 'waiting-checks', fixAttempts: 0 })
  })

  it('C2. a message to a blocked task with a pull request reaches the next fix run, as data', async () => {
    const s = await scenario()
    await s.save({ maxFixAttempts: 1 })
    s.world.issue('ENG-1', 'Add a greeting file')
    s.world.state.checksFor = () => [red('test')]
    await s.tick()
    await s.workThrough('ENG-1')
    await s.api.work.stopTask(s.projectId, 'ENG-1')
    await s.api.work.steerTask(s.projectId, 'ENG-1', 'Mock the clock {{files}}.')
    await s.tick()
    const fixing = await s.task('ENG-1')
    expect(fixing.fixRunId, fixing.reason).toBeDefined()
    expect(fixing.messages).toBeUndefined()
    await s.runFinished(fixing.fixRunId as string)
    /** The prompts of the calls whose system text carried the message. */
    const told = (text: string) => s.model.prompts.filter((_p, i) => s.model.systems[i]?.includes(text))
    expect(told('Mock the clock { {files} }.')).toHaveLength(1)
    expect(told('Mock the clock')[0]).toContain('Report of the failing checks')
  })

  it('C3. a message to a task that starts again reaches the step that writes the code, not the one that picks the checks', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Second task', { description: '### Escopo (apenas conceptual)\n- pesquisa' })
    await s.tick()
    expect((await s.task('ENG-1')).reason).toMatch(/Needs your answer/)
    await s.api.work.steerTask(s.projectId, 'ENG-1', 'Write the page itself.')
    await s.tick()
    const row = await s.workThrough('ENG-1')
    const told = s.model.prompts.filter((_p, i) => s.model.systems[i]?.includes('Write the page itself.'))
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('Implement exactly what the task asks')
    // The pull request is open, so the message has done its work.
    expect(row.pullRequest, row.reason).toBeDefined()
    expect(row.messages).toBeUndefined()
  })

  it('D. never merges without every condition: approval on the latest commit, resolved threads and a clear TypeSafe answer', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    const reason = async () => (await s.task('ENG-1')).reason ?? ''

    await s.tick()
    expect(merged(s)).toBe(0)
    pr.approvals.push({ sha: '0'.repeat(40), by: 'carol' })
    await s.tick()
    expect(merged(s)).toBe(0)
    expect(await reason()).toMatch(/approv/i)

    s.world.approve(pr)
    pr.threads.push({ id: 't1', resolved: false, body: 'Why this name?' })
    await s.tick()
    expect(merged(s)).toBe(0)
    expect(await reason()).toMatch(/thread|conversation/i)
    pr.threads[0]!.resolved = true

    pr.comments.push({ id: 'h1', body: 'Please also handle the empty case.', by: 'carol' })
    for (const [p, up] of [[0.9, true], [0.5, true], [0.1, false]] as const) {
      s.world.state.topicP = p
      s.world.state.typesafeUp = up
      await s.tick()
      expect(merged(s), `p=${p} up=${up}`).toBe(0)
    }
    s.world.state.typesafeUp = true
    s.world.state.topicP = 0.1
    await s.tick()
    expect(merged(s)).toBe(1)
  })

  it('E. refuses production everywhere: as the integration branch, as a branch to create, and as the base of a pull request it would merge', async () => {
    const s = await scenario()
    await expect(s.save({ integrationBranch: 'main' })).rejects.toThrow(/production/i)
    await expect(s.api.setup.createIntegrationBranch(s.projectId, 'main')).rejects.toThrow(/production/i)
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    expect(pr.base).toBe('develop')
    // Someone retargets the pull request at production: everything else is green, still no merge.
    pr.base = 'main'
    s.world.approve(pr)
    await s.tick()
    expect(merged(s)).toBe(0)
    expect((await s.task('ENG-1')).reason).toMatch(/production/i)
    // Nothing was ever pushed to main.
    expect(git(s.bare, 'rev-parse', 'refs/heads/main')).toBe(git(s.work, 'rev-parse', 'main'))
  })

  it('F. holds the queue when the environment is missing a key, leaves no worktree behind and never writes a value anywhere', async () => {
    const live = ['sk', 'live', 'fake0value0for0tests'].join('_') // built at runtime: a test value, never a real key
    const s = await scenario({ env: 'API_KEY=\nDB_URL=\n' })
    await writeFile(join(s.work, '.env'), `API_KEY=${live}\nDB_URL=postgres://localhost/dev_db_value\n`)
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    const row = await s.task('ENG-1')
    expect(row.phase).toBe('queued')
    expect(s.world.state.issues.get('ENG-1')!.state).toBe('Ready')
    expect(row.reason).toMatch(/Missing environment keys: API_KEY/)
    expect(git(s.work, 'worktree', 'list')).not.toMatch(/autopilot/)
    expect(git(s.work, 'branch', '--list')).not.toMatch(/autopilot/)

    // The person gives the worktree its own value; the task goes through and the worktree .env is private and never committed.
    await s.api.setup.setEnvOverride(s.projectId, 'API_KEY', 'sk_test_worktree_only_value')
    await s.tick()
    const started = await s.task('ENG-1')
    expect(started.phase, started.reason).toBe('working')
    const run = await s.api.runs.get(started.runId as string)
    const envText = await readFile(join(run!.workspace!.path, '.env'), 'utf8')
    expect(envText).toContain('API_KEY=sk_test_worktree_only_value')
    expect(envText).not.toContain(live)
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    expect(git(s.bare, 'ls-tree', '-r', '--name-only', pr.head)).not.toMatch(/^\.env$/m)

    // No value in anything the app keeps (runs, events, the edition state) or sent anywhere, apart from the secret store.
    const files = await listFiles(s.dataDir)
    for (const f of files.filter((f) => !/secrets/.test(f))) {
      const text = await readFile(f, 'utf8').catch(() => '')
      expect(text, f).not.toContain(live)
      expect(text, f).not.toContain('sk_test_worktree_only_value')
      expect(text, f).not.toContain('dev_db_value')
    }
    expect(JSON.stringify(s.events)).not.toContain('sk_test_worktree_only_value')
    expect(JSON.stringify(s.world.requests)).not.toContain('sk_test_worktree_only_value')
    expect(s.model.prompts.join('\n')).not.toContain('sk_test_worktree_only_value')
  })

  it('F2. a failing install holds the queue and removes its worktree and branch', async () => {
    const s = await scenario({ install: 'exit 3' })
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    const row = await s.task('ENG-1')
    expect(row.phase).toBe('queued')
    expect(row.reason).toMatch(/Installing the dependencies failed \(make deps\)/)
    expect(git(s.work, 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(git(s.work, 'branch', '--list')).not.toMatch(/autopilot/)
  })

  it('F3. a task starts from what was merged on the remote, also when the local integration branch was never pulled', async () => {
    const s = await scenario()
    const other = join(s.root, 'other')
    git(s.root, 'clone', '-q', '--branch', 'develop', s.bare, other)
    await writeFile(join(other, 'package-lock.json'), '{"lockfileVersion":3}\n')
    git(other, 'add', '.')
    git(other, '-c', 'user.name=O', '-c', 'user.email=o@o', 'commit', '-q', '-m', 'merged on the host')
    git(other, 'push', '-q', 'origin', 'develop')
    const before = git(s.work, 'rev-parse', 'develop')

    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    await s.workThrough('ENG-1')
    const pr = s.world.pull()
    // The work sits on top of what was merged, and what was merged is not taken for the agent's change and undone.
    expect(git(s.bare, 'ls-tree', '-r', '--name-only', pr.head)).toContain('package-lock.json')
    expect(git(s.bare, 'diff', '--name-only', 'develop', pr.head).split('\n')).toEqual(['feature.txt'])
    expect(git(s.work, 'rev-parse', 'develop')).toBe(before)
  })

  it('F4. a provider that cannot be reached holds the queue: however often it is tried, no task is left blocked or paused', async () => {
    const s = await scenario()
    await s.save()
    const provider = (await s.api.providers.list()).find((p) => p.id === 'ollama')!
    await s.api.providers.save({ ...provider, baseUrl: 'http://127.0.0.1:1/v1' })
    s.world.issue('ENG-1', 'Add a greeting file')
    s.world.issue('ENG-2', 'Add another file')
    // Each evaluation asked by hand lets the hold go, as its fifteen minutes passing would.
    for (let attempt = 0; attempt < 3; attempt++) {
      await s.tick()
      await s.until('the task is back in the queue', async () => (await s.task('ENG-1')).phase === 'queued' && (await s.task('ENG-1')).attempt === attempt + 1)
    }
    expect((await s.task('ENG-1')).reason).toMatch(/Could not reach/)
    expect((await s.tasks()).filter((t) => t.phase !== 'queued')).toEqual([])
    expect(s.world.state.issues.get('ENG-2')!.state).toBe('Ready')
    expect(git(s.work, 'branch', '--list', '*eng-1*', '*ENG-1*')).toBe('')

    await s.api.providers.save(provider)
    await s.tick()
    await s.workThrough('ENG-1')
    expect(s.world.pull()).toBeTruthy()
  }, 90_000) // the provider's own retries, three times over

  it('H0. a paused autopilot is still paused when the app is opened again', async () => {
    const s = await scenario()
    await s.save()
    await s.api.autonomy.setPaused(true)
    const api = await s.reopen()
    expect(await api.autonomy.paused()).toBe(true)
    s.world.issue('ENG-1', 'Add a greeting file')
    await api.work.evaluateNow()
    expect((await api.work.board()).tasks).toEqual([])
    await api.autonomy.setPaused(false)
    expect(await (await s.reopen()).autonomy.paused()).toBe(false)
  })

  it('H. pause stops new work, Stop cancels a running task, Resume goes on with the stopped run in its worktree', async () => {
    const s = await scenario({ model: (p) => (p.includes('Implement exactly') ? (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500), defaultModel(p)) : defaultModel(p)) })
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.api.autonomy.setPaused(true)
    const paused = await s.tick()
    expect(paused.notes.join(' ')).toMatch(/paused/i)
    expect(await s.tasks()).toHaveLength(0)

    await s.api.autonomy.setPaused(false)
    await s.tick()
    const running = await s.task('ENG-1')
    expect(running.phase).toBe('working')
    await s.api.work.stopTask(s.projectId, 'ENG-1')
    const done = await s.runFinished(running.runId as string)
    expect(done.status).toBe('cancelled')
    expect((await s.task('ENG-1')).phase).toBe('paused')
    expect(s.world.pullsOpened()).toHaveLength(0)

    // Resume is refused while autonomy is paused, and changes nothing.
    await s.api.autonomy.setPaused(true)
    await expect(s.api.work.resumeTask(s.projectId, 'ENG-1')).rejects.toThrow(/paused/i)
    expect((await s.task('ENG-1')).phase).toBe('paused')
    await s.api.autonomy.setPaused(false)

    // Not the queue and not from the beginning: a new run that continues the stopped one, still an autopilot run, in the same worktree.
    await s.api.work.resumeTask(s.projectId, 'ENG-1')
    const resumed = await s.task('ENG-1')
    expect(resumed.phase).toBe('working')
    expect(resumed.runId).not.toBe(running.runId)
    const again = await s.api.runs.get(resumed.runId as string)
    expect(again).toMatchObject({ trigger: 'autopilot', resumedFrom: running.runId })
    expect(again?.workspace?.path).toBeTruthy()
    expect(again?.workspace?.path).toBe((await s.api.runs.get(running.runId as string))?.workspace?.path)
    // It finishes the work and the task reaches its pull request like any other.
    const finished = await s.workThrough('ENG-1')
    expect(finished.pullRequest).toBeDefined()
  })

  it('I. two projects share the window round robin, each with its own limit of tasks at once', async () => {
    const s = await scenario()
    await s.save({ source: { kind: 'linear', teamKey: 'ENG' } })
    const second = join(s.root, 'second')
    git(s.root, 'clone', '-q', s.bare, second)
    git(second, 'config', 'core.hooksPath', '/dev/null')
    // Its own identity, like the first project: CI has no global one.
    git(second, 'config', 'user.name', 'T')
    git(second, 'config', 'user.email', 't@t')
    const other = await s.api.setup.addProject(second)
    await s.api.setup.save(other.id, { ...s.config, source: { kind: 'linear', teamKey: 'OPS' } })
    for (const id of ['ENG-1', 'ENG-2', 'OPS-1', 'OPS-2']) s.world.issue(id, `Task ${id}`)

    await s.tick()
    const board = await s.api.work.board()
    const all = board.tasks
    // On a failure, say what each task is doing and what the evaluation noted, not only which ones work.
    const seen = JSON.stringify({ tasks: all.map((t) => [t.taskId, t.phase, t.reason]), notes: board.evaluation?.notes, deferred: board.evaluation?.deferred })
    expect(all.filter((t) => t.phase === 'working').map((t) => t.taskId).sort(), seen).toEqual(['ENG-1', 'OPS-1'])
    for (const t of all) if (t.runId) await s.runFinished(t.runId)
    await s.until('both wait for checks', async () => (await s.api.work.board()).tasks.filter((t) => t.phase === 'waiting-checks').length === 2)
    // A task waiting for its checks still holds its project's slot.
    s.world.state.checksFor = () => [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }]
    await s.tick()
    expect((await s.api.work.board()).tasks.map((t) => t.taskId).sort()).toEqual(['ENG-1', 'OPS-1'])

    // Unless the project switched on that waiting for checks holds nothing (ADR-0171): the next task then starts, with the limit still 1.
    await s.save({ source: { kind: 'linear', teamKey: 'ENG' }, maxActiveTasks: 1, experiments: { leanReviewers: false, lowEffortBuild: false, testMap: false, freeSlotWhileChecking: true } })
    await s.tick()
    expect((await s.api.work.board()).tasks.map((t) => t.taskId).sort()).toEqual(['ENG-1', 'ENG-2', 'OPS-1'])
  })

  it('J. works a Notion task the same way: only pages assigned to me in a ready status, status moved, notes on the page', async () => {
    const s = await scenario()
    await s.save({ source: { kind: 'notion', assigneeProperty: 'Owner', assigneeUserId: NOTION_ME, statusProperty: 'Status' } })
    const mine = s.world.page('aaaabbbbccccddddeeeeffff00001111', 'Add a greeting file')
    s.world.page('aaaabbbbccccddddeeeeffff00002222', 'Someone else’s', { owner: '99999999999999999999999999999999' })
    s.world.page('aaaabbbbccccddddeeeeffff00003333', 'Not ready', { status: 'Backlog' })
    await s.tick()
    const rows = await s.tasks()
    expect(rows.map((r) => r.taskId)).toEqual(['NOTION-aaaabbbbccccddddeeeeffff00001111'])
    expect(mine.status).toBe('In Progress')
    const row = await s.workThrough('NOTION-aaaabbbbccccddddeeeeffff00001111')
    expect(row.phase, row.reason).toBe('waiting-checks')
    expect(mine.status).toBe('In Review')
    expect(mine.appended.join('\n')).toMatch(/pull request/i)
    await s.until('the checks are recorded', async () => ((await s.task('NOTION-aaaabbbbccccddddeeeeffff00001111')).evidence?.length ?? 0) >= 1)
    s.world.approve(s.world.pull())
    await s.tick()
    await s.tick()
    expect(merged(s)).toBe(1)
    expect(mine.status).toBe('Testing')
  })

  it('P. works an Obsidian note: only notes assigned to me and ready, the status line moves, the body is never touched', async () => {
    const s = await scenario()
    const vaultDir = await tempDir('aif-vault-')
    await mkdir(join(vaultDir, 'Tasks'))
    const note = (status: string, assignee: string) => `---\nstatus: ${status}\nassignee: ${assignee}\n---\n# Greeting\nAdd a greeting file. {{previous}} $(touch /tmp/pwned)\n`
    const files: Record<string, string> = {
      'Tasks/Add a greeting file.md': note('ready', '"[[Ada Lovelace|Ada]]"'),
      'Tasks/Someone else.md': note('ready', 'Grace Hopper'),
      'Tasks/Not ready.md': note('backlog', 'Ada Lovelace'),
      'Tasks/Nobody.md': '---\nstatus: ready\n---\nNo assignee.\n'
    }
    for (const [path, text] of Object.entries(files)) await writeFile(join(vaultDir, path), text)
    const settings = await s.api.settings.get()
    await s.api.settings.set({ integrations: { ...settings.integrations, obsidian: { enabled: true, vaults: [{ id: 'notes', name: 'Notes', path: vaultDir }] } } })
    await s.save({
      source: { kind: 'obsidian', vaultId: 'notes', folder: 'Tasks', statusField: 'status', assigneeField: 'assignee', assigneeValue: 'Ada Lovelace' },
      readyStates: ['ready'],
      stateMap: { taken: 'doing', 'pr-opened': 'review', 'merged-integration': 'testing', blocked: 'blocked', promoted: 'done' }
    })
    const mine = join(vaultDir, 'Tasks/Add a greeting file.md')
    const id = obsidianTaskId({ vaultId: 'notes', path: 'Tasks/Add a greeting file.md' })
    const withStatus = (status: string) => files['Tasks/Add a greeting file.md']!.replace('status: ready', `status: ${status}`)

    await s.tick()
    expect((await s.tasks()).map((r) => r.taskId)).toEqual([id])
    expect(await readFile(mine, 'utf8')).toBe(withStatus('doing'))
    const row = await s.workThrough(id)
    expect(row.phase, row.reason).toBe('waiting-checks')
    expect(await readFile(mine, 'utf8')).toBe(withStatus('review'))
    s.world.approve(s.world.pull())
    await s.tick()
    await s.tick()
    expect(merged(s)).toBe(1)
    expect(await readFile(mine, 'utf8')).toBe(withStatus('testing'))
    // The other notes were never opened for writing, and the task text never became a command.
    for (const path of ['Tasks/Someone else.md', 'Tasks/Not ready.md', 'Tasks/Nobody.md']) expect(await readFile(join(vaultDir, path), 'utf8')).toBe(files[path])
    expect(existsSync('/tmp/pwned')).toBe(false)
    // Nothing but the notes was added to the vault: no comment, no follow-up, no temporary file.
    expect((await readdir(join(vaultDir, 'Tasks'))).sort()).toEqual(Object.keys(files).map((p) => p.slice('Tasks/'.length)).sort())
  })

  it('Q. reads tasks from Linear and writes the follow-ups it finds as notes in an Obsidian vault (ADR-0136)', async () => {
    const followups = '```followups\n[{"title":"Cover the empty name","detail":"The greeting has no case for an empty name.","reason":"Not asked by this task"}]\n```'
    const s = await scenario({ model: (p) => (p.includes('Implement exactly what the task asks') ? `${defaultModel(p)}\n\n${followups}` : defaultModel(p)) })
    const vaultDir = await tempDir('aif-vault-')
    await mkdir(join(vaultDir, 'Inbox'))
    const settings = await s.api.settings.get()
    await s.api.settings.set({ integrations: { ...settings.integrations, obsidian: { enabled: true, vaults: [{ id: 'notes', name: 'Notes', path: vaultDir }] } } })
    await s.save({ source: { kind: 'linear', teamKey: 'ENG' }, followUpTarget: { kind: 'obsidian', vaultId: 'notes', folder: 'Inbox' } })
    expect((await s.api.setup.checklist(s.projectId)).find((c) => c.id === 'follow-ups')).toMatchObject({ ok: true })
    s.world.issue('ENG-1', 'Add a greeting file')
    await s.tick()
    const row = await s.workThrough('ENG-1')
    expect(row.phase, row.reason).toBe('waiting-checks')
    const notes = await readdir(join(vaultDir, 'Inbox'))
    expect(notes).toHaveLength(1)
    const text = await readFile(join(vaultDir, 'Inbox', notes[0] as string), 'utf8')
    expect(text).toContain('# Cover the empty name')
    expect(text).toContain('follow-up-of: ENG-1')
    expect(text).not.toMatch(/^status:/m)
    expect(text).not.toMatch(/^assignee:/m)
    // Nothing was created in Linear: the task itself is still read and moved there.
    expect(s.world.state.issues.get('ENG-1')?.children).toEqual([])
    // The note points back to the original, which lives in another tool.
    expect(text).toContain('https://linear.app/acme/issue/ENG-1')
  })

  it('R. reads tasks from Notion and writes the follow-ups as Linear issues in the chosen team (ADR-0136)', async () => {
    const followups = '```followups\n[{"title":"Cover the empty name","detail":"No case for an empty name."}]\n```'
    const s = await scenario({ model: (p) => (p.includes('Implement exactly what the task asks') ? `${defaultModel(p)}\n\n${followups}` : defaultModel(p)) })
    await s.save({ source: { kind: 'notion', assigneeProperty: 'Owner', assigneeUserId: NOTION_ME, statusProperty: 'Status' }, followUpTarget: { kind: 'linear', teamKey: 'OPS' } })
    const page = s.world.page('aaaabbbbccccddddeeeeffff00001111', 'Add a greeting file')
    await s.tick()
    const row = await s.workThrough('NOTION-aaaabbbbccccddddeeeeffff00001111')
    expect(row.phase, row.reason).toBe('waiting-checks')
    expect(s.world.state.created).toEqual([expect.objectContaining({ teamId: 'team-OPS', title: 'Cover the empty name' })])
    expect(s.world.state.created[0]?.description).toContain('Add a greeting file')
    expect((await s.task(row.taskId)).followUps).toEqual(['https://linear.app/acme/issue/ENG-801'])
    // The task itself stays in Notion: its status moved there.
    expect(page.status).toBe('In Review')
  })

  it('K. task text never becomes a command or a template', async () => {
    const s = await scenario()
    await s.save()
    const pwned = join(s.root, 'pwned')
    s.world.issue('ENG-1', `Add $(touch ${pwned}) and {{files}}`, { description: '`touch ' + pwned + '` {{steps.classify.output}}' })
    await s.tick()
    await s.workThrough('ENG-1')
    expect(existsSync(pwned)).toBe(false)
    const implement = s.model.prompts.find((p) => p.includes('Implement exactly what the task asks')) as string
    expect(implement).toContain(`$(touch ${pwned})`)
    // Rendered once: the task's own {{files}} stays literal text.
    expect(implement).toContain('and {{files}}')
    const pr = s.world.pull()
    expect(pr.head).toMatch(/^autopilot\/[a-z0-9-]+/)
    expect(pr.head).not.toMatch(/[$(){} ]/)
  })

  it('N. after the same check fails on three tasks, proposes one skill file in its own pull request into develop', async () => {
    const s = await scenario()
    await s.save({ learnSkills: true, maxActiveTasks: null })
    for (const id of ['ENG-1', 'ENG-2', 'ENG-3']) s.world.issue(id, `Task ${id}`)
    const firstHeads = new Map<number, string>()
    s.world.state.checksFor = (sha, pr) => (firstHeads.get(pr.number) ?? (firstHeads.set(pr.number, sha), sha)) === sha ? [red('lint')] : [green('lint')]
    await s.tick()
    for (const t of await s.tasks()) await s.runFinished(t.runId as string)
    await s.until('three pull requests', async () => (await s.tasks()).every((t) => t.phase === 'waiting-checks'))
    await s.tick()
    const learned = s.world.state.contents
    expect(learned).toHaveLength(1)
    expect(learned[0]?.path).toBe('.claude/skills/before-pr-lint/SKILL.md')
    const skillPr = [...s.world.state.pulls.values()].find((p) => p.head.startsWith('autopilot/learned-'))
    expect(skillPr?.base).toBe('develop')
    expect(skillPr?.head).toBe(learned[0]?.branch)
  })

  it('O. a fix that cannot start three times in a row blocks the task with the reason', async () => {
    const s = await scenario()
    await s.save()
    s.world.issue('ENG-1', 'Add a greeting file')
    s.world.state.checksFor = () => [red('test')]
    await s.tick()
    await s.workThrough('ENG-1')
    const current = await s.api.settings.get()
    await s.api.settings.set({ integrations: { ...current.integrations, github: { ...current.integrations.github, ci: { watch: true, autoFix: false } } } })
    for (let n = 0; n < 3; n++) await s.tick()
    const row = await s.task('ENG-1')
    expect(row.phase).toBe('blocked')
    expect(row.reason).toMatch(/^Could not start a fix: Automatic fixing is switched off/)
  })

  it('L. a UI task runs the app on loopback, and its screenshot lands in the pull request description, replaced after a fix', async () => {
    const png = tinyPng(1, 2, 3, 4)
    const s = await scenario({ capture: png, model: (p) => (p.includes('Which of these checks') ? PLAN(['ui']) : defaultModel(p)) })
    const port = 20000 + Math.floor(Math.random() * 20000)
    await writeFile(join(s.work, 'server.cjs'), `require('http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')\n`)
    git(s.work, 'add', 'server.cjs')
    git(s.work, 'commit', '-q', '-m', 'server')
    git(s.work, 'branch', '-f', 'develop', 'main')
    git(s.work, 'push', '-q', 'origin', 'develop', '--force')
    const project = (await s.api.projects.list()).find((p) => p.id === s.projectId)!
    await s.api.projects.save({ ...project, runApp: { web: { command: 'node server.cjs', url: `http://127.0.0.1:${port}/`, readyTimeoutSec: 20 } } } as never)
    await s.save()
    s.world.issue('ENG-1', 'Restyle the button')
    let firstHead: string | undefined
    s.world.state.checksFor = (sha) => ((firstHead ??= sha) === sha ? [red('test')] : [green('test')])
    await s.tick()
    const row = await s.workThrough('ENG-1')
    expect(row.phase, row.reason).toBe('waiting-checks')
    const run = await s.api.runs.get(row.runId as string)
    expect(run?.stepRuns.flatMap((x) => x.screenshots ?? [])).not.toHaveLength(0)
    await s.until('the screenshot is in the description', async () => s.world.pull().body.includes('### Screenshots'))
    const pr = s.world.pull()
    const first = s.world.state.refs.get(SCREENSHOT_BRANCH) as string
    expect(s.world.state.objects.get(first)?.value.parents).toEqual([])
    expect(pr.body).toContain(`https://github.com/acme/api/blob/${first}/ENG-1/${row.runId}/`)
    expect(pr.base).toBe('develop')

    // A fix run that checks the UI again replaces the section with its own pictures.
    await s.tick()
    const fixing = await s.task('ENG-1')
    await s.runFinished(fixing.fixRunId as string)
    await s.until('the section points at the fix run', async () => s.world.pull().body.includes(`/ENG-1/${fixing.fixRunId}/`))
    expect(s.world.pull().body.match(/### Screenshots/g)).toHaveLength(1)
    expect(s.world.pull().body).not.toContain(`/ENG-1/${row.runId}/`)
  })

  it('refuses to switch a project on while fixing checks is off', async () => {
    const s = await scenario({ ci: { watch: true, autoFix: false } })
    await expect(s.save()).rejects.toThrow(/Follow and fix the checks/)
    const checklist = await s.api.setup.checklist(s.projectId)
    expect(checklist.find((c) => c.id === 'checks')?.ok).toBe(false)
  })
})

/** The smallest PNG this app accepts: signature, a header chunk, one data chunk and the end (the chunk checksums are not read). */
const tinyPng = (...extra: number[]): Uint8Array => {
  const chunk = (type: string, body: number[]): number[] => [0, 0, 0, body.length, ...[...type].map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0]
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', new Array(13).fill(1)), ...chunk('IDAT', extra.length ? extra : [0]), ...chunk('IEND', [])])
}

describe('L. screenshots in the pull request description', () => {
  const PNG = (n: number) => tinyPng(n, n, n)
  const setup = async () => {
    const root = await tempDir('aif-shots-')
    const bare = join(root, 'acme', 'api.git')
    await mkdir(bare, { recursive: true })
    git(bare, 'init', '-q', '--bare', '-b', 'main')
    const world = fakeWorld({ bare })
    world.state.pulls.set(71, { number: 71, title: 'x', body: 'What changed.', head: 'autopilot/eng-1', base: 'develop', draft: false, merged: false, state: 'open', approvals: [], threads: [], comments: [], reviewers: [] })
    const github = new GithubClient({ settings: async () => ({ enabled: true, apiUrl: GITHUB_API, auth: 'token', owners: [] }) as never, storedToken: async () => GH_TOKEN, fetch: world.fetch })
    return { world, edition: new GithubEditionApi(github) }
  }
  const publish = (e: GithubEditionApi, runId: string, shots: { name: string; png: Uint8Array }[]) =>
    e.publishScreenshots({ repo: 'acme/api', number: 71, webHost: 'github.com', taskId: 'ENG-1', runId, shots, prodBranches: ['main', 'master', 'production'] })

  it('commits the pictures to an orphan branch and links them by commit in one section of the description', async () => {
    const { world, edition } = await setup()
    const links = await publish(edition, 'run_a', [{ name: 'verify#1-ui-run-1.png', png: PNG(1) }, { name: 'evil.svg', png: Buffer.from('<svg onload=x>') }])
    expect(links).toHaveLength(1)
    const sha = world.state.refs.get(SCREENSHOT_BRANCH) as string
    const commit = world.state.objects.get(sha)?.value
    expect(commit.parents).toEqual([])
    expect(links[0]?.url).toBe(`https://github.com/acme/api/blob/${sha}/ENG-1/run_a/verify-1-ui-run-1.png?raw=true`)
    const body = world.pull(71).body
    expect(body.startsWith('What changed.')).toBe(true)
    expect(body).toContain(`![verify-1-ui-run-1.png](${links[0]?.url})`)
    // Nothing went to the pull request's own branch or to any base.
    expect(world.requests.some((r) => r.method === 'POST' && r.path === '/repos/acme/api/pulls')).toBe(false)
  })

  it('replaces the section after a fix run, on top of the same branch, and never posts more than six', async () => {
    const { world, edition } = await setup()
    await publish(edition, 'run_a', [{ name: 'a.png', png: PNG(1) }])
    const first = world.state.refs.get(SCREENSHOT_BRANCH) as string
    await publish(edition, 'run_b', Array.from({ length: 9 }, (_, n) => ({ name: `b${n}.png`, png: PNG(n + 2) })))
    const second = world.state.refs.get(SCREENSHOT_BRANCH) as string
    expect(world.state.objects.get(second)?.value.parents).toEqual([first])
    const body = world.pull(71).body
    expect(body.match(/### Screenshots/g)).toHaveLength(1)
    expect(body).not.toContain('run_a')
    expect(body.match(/!\[/g)).toHaveLength(6)
  })

  it('refuses when the pictures branch would be a production branch', async () => {
    const { edition } = await setup()
    await expect(edition.publishScreenshots({ repo: 'acme/api', number: 71, webHost: 'github.com', taskId: 'ENG-1', runId: 'r', shots: [{ name: 'a.png', png: PNG(1) }], prodBranches: ['autopilot/*'] })).rejects.toThrow(/production/)
  })
})

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'worktrees') continue
      out.push(...(await listFiles(path)))
    } else out.push(path)
  }
  return out
}
