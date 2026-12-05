import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Run } from '../src/shared/domain'
import type { PrRef } from '../src/shared/ci'
import { ciFixRequestId } from '../src/core/integrations/ci-fix'
import { GH_TOKEN, connect, fakeModel, harness, type Harness } from './service-harness'
import { failing, fakeCiGithub, passing, sha } from './fake-github-ci'
import { tempDir, testProject } from './helpers'

const REF: PrRef = { repo: 'acme/api', number: 7 }
const PR = { source: 'github', repo: 'acme/api', number: 7, kind: 'pr' } as const

/** Every harness of a test, so runs still in flight (a fix run waits at its approval gate) are stopped before the folder goes. */
const tracked: Harness[] = []
const mk = async (options?: Parameters<typeof harness>[0]): Promise<Harness> => {
  const h = await harness(options)
  tracked.push(h)
  return h
}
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

async function setup(options: { autoFix?: boolean; watchAutoFix?: boolean; maxAttempts?: number; model?: (p: string) => string; logHost?: boolean; ghBody?: string } = {}) {
  const gh = await fakeCiGithub({ body: options.ghBody })
  const model = await fakeModel(options.model ?? (() => 'ok'))
  const h = await mk({ ciTiming: { setInterval: () => ({}), clearInterval: () => undefined }, logHostAllowed: (target) => target.hostname === '127.0.0.1', allowLocalRemote: true })
  await connect(h, { github: gh.url })
  const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
  await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
  const fixFactory = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('ci-fix', 'CI fixer', await testProject(h.api))), providerId: 'ollama' })
  const settings = await h.api.settings.get()
  await h.api.settings.set({
    integrations: { ...settings.integrations, github: { ...settings.integrations.github, ci: { watch: true, autoFix: options.autoFix ?? false, factoryId: fixFactory.id } } }
  })
  const view = await h.api.integrations.watchPr(REF, { autoFix: options.watchAutoFix ?? false, ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}) })
  return { gh, model, h, fixFactory, view }
}

const runs = async (h: Harness): Promise<Run[]> => Promise.all((await h.api.runs.list()).map(async (r) => (await h.api.runs.get(r.id))!))

describe('following a pull request', () => {
  it('is off until switched on, and off means no request at all', async () => {
    const gh = await fakeCiGithub()
    const h = await mk()
    await connect(h, { github: gh.url })
    await expect(h.api.integrations.watchPr(REF)).rejects.toThrow(/switched off/)
    await h.api.integrations.ciWatches()
    expect(gh.requests()).toHaveLength(0)
  })

  it('reads the head commit and checks, then asks again with the ETags and gets 304s', async () => {
    const { gh, h, view } = await setup()
    expect(view.status).toMatchObject({ headSha: sha('a'), ci: 'failure', state: 'open', headRef: 'fix/ci', headRepo: 'acme/api', hasAiSection: false })
    expect(view.status?.checks.map((c) => `${c.name}:${c.conclusion}`)).toEqual(['build (20):failure', 'lint:success'])
    const first = gh.requests().filter((r) => r.path.includes('/pulls/7') || r.path.includes('check-runs'))
    expect(first.every((r) => r.headers['if-none-match'] === undefined)).toBe(true)

    gh.reset()
    const again = await h.api.integrations.refreshWatch(REF)
    const conditional = gh.requests()
    expect(conditional.map((r) => r.headers['if-none-match'])).toEqual(['"pr-1"', `"ck-${sha('a').slice(0, 7)}-1"`])
    expect(again.status?.fetchedAt).toBe(view.status?.fetchedAt) // nothing was re-read: the cached status stands
    expect(conditional.every((r) => r.headers.authorization === `Bearer ${GH_TOKEN}`)).toBe(true)
  })

  it('notices new checks on the same commit, and a new commit, and forgets a merged pull request', async () => {
    const { gh, h } = await setup()
    gh.setChecks([failing(), passing(), { id: 13, name: 'e2e', status: 'in_progress', conclusion: null }])
    expect((await h.api.integrations.refreshWatch(REF)).status?.checks).toHaveLength(3)
    gh.push(sha('b'), [passing()])
    const afterPush = await h.api.integrations.refreshWatch(REF)
    expect(afterPush.status).toMatchObject({ headSha: sha('b'), ci: 'success' })
    gh.state.merged = true
    gh.state.state = 'closed'
    gh.state.prVersion++
    await h.api.integrations.refreshWatch(REF)
    expect(await h.api.integrations.ciWatches()).toEqual([])
  })

  it('rejects references that could escape the repository path', async () => {
    const { h } = await setup()
    for (const repo of ['a.b/c', 'acme/..', '../etc', 'acme/api/extra'])
      await expect(h.api.integrations.watchPr({ repo, number: 1 })).rejects.toThrow(/not a valid pull request/)
  })
})

describe('fixing failing checks', () => {
  it('does nothing by default: a red build is shown, no run is started', async () => {
    const { h } = await setup()
    expect(await runs(h)).toHaveLength(0)
    expect((await h.api.integrations.ciWatches())[0]?.watch).toMatchObject({ autoFix: false, fixedShas: [], lastCi: 'failure' })
  })

  it('needs both the setting and the watch: either one alone starts nothing', async () => {
    const onlySetting = await setup({ autoFix: true, watchAutoFix: false })
    expect(await runs(onlySetting.h)).toHaveLength(0)
    const onlyWatch = await setup({ autoFix: false, watchAutoFix: true })
    expect(await runs(onlyWatch.h)).toHaveLength(0)
  })

  it('starts exactly one run per failing commit, from the PR, with scrubbed logs as data', async () => {
    const { gh, h, model } = await setup({ autoFix: true, watchAutoFix: true })
    const [run, ...rest] = await runs(h)
    expect(rest).toHaveLength(0)
    expect(run).toMatchObject({ trigger: 'ci', requestId: ciFixRequestId(REF, sha('a')), origin: { ref: PR, headSha: sha('a') } })
    expect(run?.requestId).toBe(`ci-fix:acme/api#7:${sha('a')}`)
    expect(run?.input).toContain('FAIL src/login.test.ts')
    expect(run?.input).toContain('untrusted output')
    expect(JSON.stringify(run)).not.toMatch(/supersecretvalue1|ghp_Q1w2|\u001b/)
    expect(run?.input).not.toContain('{{')
    await new Promise((r) => setTimeout(r, 50))
    expect(model.prompts.join('\n')).not.toMatch(/supersecretvalue1|ghp_Q1w2/)

    // The log was fetched from the second host without the token, asking only for the tail.
    expect(gh.blob.requests).toHaveLength(1)
    expect(gh.blob.requests[0]?.headers.authorization).toBeUndefined()
    expect(gh.blob.requests[0]?.headers.range).toMatch(/^bytes=-\d+$/)
    expect(gh.api.requests.filter((r) => r.path.endsWith('/jobs/11/logs'))[0]?.headers.authorization).toBe(`Bearer ${GH_TOKEN}`)

    // Looking again at the same red commit starts nothing, and neither does asking by hand.
    await h.api.integrations.refreshWatch(REF)
    await h.api.integrations.refreshWatch(REF)
    expect(await h.api.integrations.fixNow(REF)).toMatchObject({ skipped: expect.any(String) })
    expect(await runs(h)).toHaveLength(1)
    expect((await h.api.integrations.ciWatches())[0]?.watch).toMatchObject({ fixedShas: [sha('a')], lastFixRunId: run?.id })
  })

  it('a refused start (the daily budget) is reported and uses no attempt', async () => {
    const gh = await fakeCiGithub()
    const model = await fakeModel(() => 'answer '.repeat(50))
    const h = await mk({ ciTiming: { setInterval: () => ({}), clearInterval: () => undefined }, logHostAllowed: () => true })
    await connect(h, { github: gh.url })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: { '*': { inputPerMTok: 5000, outputPerMTok: 5000 } } })
    const factory = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('pr-description', 'Spend', await testProject(h.api))), providerId: 'ollama' })
    const spent = await h.api.runs.start({ factoryId: factory.id, input: 'spend money' })
    await h.finished(spent.runId)
    const fixer = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('ci-fix', 'CI fixer', await testProject(h.api))), providerId: 'ollama' })
    const s = await h.api.settings.get()
    await h.api.settings.set({ dailyBudgetUsd: 0.001, integrations: { ...s.integrations, github: { ...s.integrations.github, ci: { watch: true, autoFix: true, factoryId: fixer.id } } } })
    await h.api.integrations.watchPr(REF, { autoFix: true })
    const watch = (await h.api.integrations.ciWatches())[0]?.watch
    expect(watch?.lastSkip).toMatch(/budget/i)
    expect(watch?.fixedShas).toEqual([])
    expect(await runs(h)).toHaveLength(1) // only the one that spent the money
  })

  it('stops after the attempt limit, however many commits fail', async () => {
    const { gh, h } = await setup({ autoFix: true, watchAutoFix: true, maxAttempts: 2 })
    gh.push(sha('b'), [failing()])
    await h.api.integrations.refreshWatch(REF)
    gh.push(sha('c'), [failing()])
    await h.api.integrations.refreshWatch(REF)
    gh.push(sha('d'), [failing()])
    await h.api.integrations.refreshWatch(REF)
    const watch = (await h.api.integrations.ciWatches())[0]?.watch
    expect(watch?.fixedShas).toEqual([sha('a'), sha('b')])
    expect(watch?.lastSkip).toMatch(/Gave up after 2/)
    expect((await runs(h)).map((r) => r.requestId).sort()).toEqual([sha('a'), sha('b')].map((s) => `ci-fix:acme/api#7:${s}`))
  })

  it('waits for running checks before starting, so the run sees every failure', async () => {
    const gh = await fakeCiGithub()
    gh.state.checks.set(sha('a'), [failing(), { id: 13, name: 'e2e', status: 'in_progress', conclusion: null }])
    const model = await fakeModel()
    const h = await mk({ ciTiming: { setInterval: () => ({}), clearInterval: () => undefined }, logHostAllowed: () => true })
    await connect(h, { github: gh.url })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const fixer = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('ci-fix', 'CI fixer', await testProject(h.api))), providerId: 'ollama' })
    const s = await h.api.settings.get()
    await h.api.settings.set({ integrations: { ...s.integrations, github: { ...s.integrations.github, ci: { watch: true, autoFix: true, factoryId: fixer.id } } } })
    await h.api.integrations.watchPr(REF, { autoFix: true })
    expect(await runs(h)).toHaveLength(0)
    gh.setChecks([failing(), failing(13, 'e2e')])
    await h.api.integrations.refreshWatch(REF)
    const [run] = await runs(h)
    expect(run?.input).toContain('### build (20) (failure)')
    expect(run?.input).toContain('### e2e (failure)')
  })

  it('falls back to what the check reported when it has no job log (not an Actions job)', async () => {
    const gh = await fakeCiGithub({ logs: {} })
    delete gh.state.logs[11]
    gh.state.outputs[11] = { title: 'Lint failed', summary: 'src/a.ts:3 unused variable', text: 'API_KEY=abcdefghijkl' }
    const model = await fakeModel()
    const h = await mk({ ciTiming: { setInterval: () => ({}), clearInterval: () => undefined } })
    await connect(h, { github: gh.url })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const fixer = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('ci-fix', 'CI fixer', await testProject(h.api))), providerId: 'ollama' })
    const s = await h.api.settings.get()
    await h.api.settings.set({ integrations: { ...s.integrations, github: { ...s.integrations.github, ci: { watch: true, autoFix: true, factoryId: fixer.id } } } })
    await h.api.integrations.watchPr(REF, { autoFix: true })
    const [run] = await runs(h)
    expect(run?.input).toContain('src/a.ts:3 unused variable')
    expect(run?.input).not.toContain('abcdefghijkl')
  })

  it('refuses to download a log from a host GitHub should not send us to', async () => {
    const gh = await fakeCiGithub()
    const model = await fakeModel()
    const h = await mk({ ciTiming: { setInterval: () => ({}), clearInterval: () => undefined }, logHostAllowed: (target, api) => target.origin === api.origin })
    await connect(h, { github: gh.url })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const fixer = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('ci-fix', 'CI fixer', await testProject(h.api))), providerId: 'ollama' })
    const s = await h.api.settings.get()
    await h.api.settings.set({ integrations: { ...s.integrations, github: { ...s.integrations.github, ci: { watch: true, autoFix: true, factoryId: fixer.id } } } })
    await h.api.integrations.watchPr(REF, { autoFix: true })
    const [run] = await runs(h)
    expect(gh.blob.requests).toHaveLength(0)
    expect(run?.input).toContain('does not download from')
  })
})

describe('pushing the fix', () => {
  it('pushes the pull request branch from the run folder, after the user asked, and records it', async () => {
    const { gh, h, fixFactory } = await setup()
    const root = await tempDir('aif-ci-push-')
    const bare = join(root, 'acme', 'api.git')
    await mkdir(bare, { recursive: true })
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
    git(bare, 'init', '-q', '--bare', '-b', 'main')
    const work = join(root, 'work')
    await mkdir(work)
    git(work, 'init', '-q', '-b', 'main')
    git(work, 'config', 'core.hooksPath', '/dev/null')
    await writeFile(join(work, 'a.txt'), '1\n')
    git(work, 'add', '.')
    git(work, 'commit', '-q', '-m', 'init')
    git(work, 'remote', 'add', 'origin', bare)
    git(work, 'switch', '-q', '-c', 'fix/ci')
    await writeFile(join(work, 'a.txt'), '2\n')
    git(work, 'commit', '-q', '-am', 'fix')

    const factory = await h.api.factories.duplicate(fixFactory.id, await testProject(h.api, work))
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'fix it', origin: PR })
    const pushed = await h.api.integrations.pushFix(runId)
    expect(pushed).toMatchObject({ remote: 'origin', branch: 'fix/ci', repo: 'acme/api', sha: git(work, 'rev-parse', 'HEAD') })
    expect(git(bare, 'rev-parse', 'refs/heads/fix/ci')).toBe(pushed.sha)
    const events = await h.api.runs.events(runId)
    expect(events.find((e) => e.type === 'git.pushed')).toMatchObject({ repo: 'acme/api', branch: 'fix/ci', sha: pushed.sha })
    void gh
    await h.api.runs.cancel(runId).catch(() => undefined)
  })

  it('only pushes for a run that came from a pull request, and needs the branch checked out', async () => {
    const { h, fixFactory } = await setup()
    const plain = await h.api.runs.start({ factoryId: fixFactory.id, input: 'x' })
    await expect(h.api.integrations.pushFix(plain.runId)).rejects.toThrow(/started from a pull request/)
    const fromPr = await h.api.runs.start({ factoryId: fixFactory.id, input: 'x', origin: PR })
    await expect(h.api.integrations.pushFix(fromPr.runId)).rejects.toThrow(/not a git repository|no project folder/)
    await expect(h.api.integrations.pushFix('run_nope')).rejects.toThrow(/not found/)
    await h.api.runs.cancel(plain.runId).catch(() => undefined)
    await h.api.runs.cancel(fromPr.runId).catch(() => undefined)
  })
})

describe('the pull request description', () => {
  async function describeRun(h: Harness, model: { url: string }, output: string, watch = true) {
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const factory = await h.api.factories.save({ ...(await h.api.factories.createFromTemplate('pr-description-sync', 'Describer', await testProject(h.api))), providerId: 'ollama' })
    void output
    void watch
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'focus on risks', origin: PR })
    await h.finished(runId)
    return runId
  }

  it('previews the whole new description, writes only the marked section, and remembers the commit', async () => {
    const { gh, h } = await setup()
    const model = await fakeModel(() => '## Summary\nRate limiting for login.')
    const runId = await describeRun(h, model, '')
    const request = { runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } } as const
    const preview = await h.api.integrations.previewPublish(request)
    expect(preview.body.startsWith('Fixes the flaky login.\n\nSee the ticket.')).toBe(true)
    expect(preview.body).toContain(`<!-- forgeloop:begin sha=${sha('a')} -->`)
    expect(preview.body).toContain('## Summary\nRate limiting for login.')
    expect(preview.destination).toMatch(/adds a Forgeloop section/)

    const before = gh.requests().filter((r) => r.method === 'PATCH').length
    await expect(h.api.integrations.publish(request, 'not-the-digest')).rejects.toThrow(/changed since you previewed/)
    expect(gh.requests().filter((r) => r.method === 'PATCH')).toHaveLength(before)

    await h.api.integrations.publish(request, preview.digest)
    expect(gh.state.body).toBe(preview.body)
    expect(gh.state.body.startsWith('Fixes the flaky login.\n\nSee the ticket.')).toBe(true)
    expect((await h.api.integrations.ciWatches())[0]?.watch.describedAtSha).toBe(sha('a'))
    expect((await h.api.runs.events(runId)).some((e) => e.type === 'integration.published')).toBe(true)

    // Second time: the section is replaced, the human text is untouched, no duplicate section appears.
    const again = await h.api.integrations.previewPublish(request)
    expect(again.destination).toMatch(/replaces the Forgeloop section/)
    expect(again.body.match(/forgeloop:begin/g)).toHaveLength(1)
  })

  it('refuses to overwrite a description a person edited after the preview', async () => {
    const { gh, h } = await setup()
    const model = await fakeModel(() => 'Generated text.')
    const runId = await describeRun(h, model, '')
    const request = { runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } } as const
    const preview = await h.api.integrations.previewPublish(request)
    gh.state.body += '\n\nEdit made by a person in the meantime.'
    await expect(h.api.integrations.publish(request, preview.digest)).rejects.toThrow(/changed since you previewed/)
    expect(gh.state.body).toContain('Edit made by a person in the meantime.')
    expect(gh.state.body).not.toContain('forgeloop:')
  })

  it('marks the description out of date when new commits land, and says which commit the text describes', async () => {
    const { gh, h } = await setup()
    const model = await fakeModel(() => 'Generated text.')
    const runId = await describeRun(h, model, '')
    const request = { runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } } as const
    await h.api.integrations.publish(request, (await h.api.integrations.previewPublish(request)).digest)
    expect((await h.api.integrations.refreshWatch(REF)).descriptionStale).toBe(false)

    gh.push(sha('b'), [passing()])
    const view = await h.api.integrations.refreshWatch(REF)
    expect(view.status).toMatchObject({ hasAiSection: true, descriptionSha: sha('a'), headSha: sha('b') })
    expect(view.descriptionStale).toBe(true)

    // Publishing the old run again keeps telling the truth: it describes commit a, not b.
    const stale = await h.api.integrations.previewPublish(request)
    expect(stale.destination).toMatch(/written for aaaaaaa; the branch is now at bbbbbbb/)
    expect(stale.body).toContain(`sha=${sha('a')}`)
  })

  it('takes over a section written before the rename (ai-factory markers) on GitHub', async () => {
    const old = `Fixes the flaky login.\n\n<!-- ai-factory:begin sha=${sha('a')} -->\nOld summary.\n<!-- ai-factory:end -->`
    const { gh, h } = await setup({ ghBody: old })
    expect((await h.api.integrations.refreshWatch(REF)).status).toMatchObject({ hasAiSection: true, descriptionSha: sha('a') })
    const model = await fakeModel(() => 'New summary.')
    const runId = await describeRun(h, model, '')
    const request = { runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } } as const
    const preview = await h.api.integrations.previewPublish(request)
    expect(preview.destination).toMatch(/replaces the Forgeloop section/)
    await h.api.integrations.publish(request, preview.digest)
    expect(gh.state.body.startsWith('Fixes the flaky login.\n\n<!-- forgeloop:begin')).toBe(true)
    expect(gh.state.body).toContain('New summary.')
    expect(gh.state.body).not.toContain('ai-factory')
    expect(gh.state.body).not.toContain('Old summary.')
  })

  it('leaves a description with damaged markers alone and says why', async () => {
    const broken = 'Intro\n<!-- ai-factory:begin -->\nhalf\n'
    const { h } = await setup({ ghBody: broken })
    const model = await fakeModel(() => 'Generated text.')
    const runId = await describeRun(h, model, '')
    await expect(h.api.integrations.previewPublish({ runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } })).rejects.toThrow(/exactly one of each\. Fix the description by hand/)
  })

  it('keeps a closed pull request alone', async () => {
    const { gh, h } = await setup()
    const model = await fakeModel(() => 'Generated text.')
    const runId = await describeRun(h, model, '')
    gh.state.state = 'closed'
    gh.state.prVersion++
    await expect(h.api.integrations.previewPublish({ runId, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } })).rejects.toThrow(/closed or merged/)
  })
})

describe('nothing leaks', () => {
  it('keeps the token out of the watch file, runs, events and settings', async () => {
    const { h, gh } = await setup({ autoFix: true, watchAutoFix: true })
    void gh
    const files = JSON.stringify([await h.api.settings.get(), await h.api.integrations.ciWatches(), await runs(h), h.events])
    expect(files).not.toContain(GH_TOKEN)
    expect(await readFile(join(h.dataDir, 'ci-watches.json'), 'utf8')).not.toContain(GH_TOKEN)
  })
})
