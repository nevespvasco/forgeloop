import { describe, expect, it } from 'vitest'
import type { Factory, Run } from '../src/shared/domain'
import { inertBlock } from '../src/shared/follow-ups'
import { connect, fakeGithub, fakeModel, harness, type Harness } from './service-harness'
import { testProject } from './helpers'

const DETAIL = 'ping @octocat, see #12 and [click](https://evil.example)\n```\nbreak out\n```'
const ANSWER = `Done.\n\`\`\`followups\n${JSON.stringify([
  { title: 'Cover the limiter edge case', detail: DETAIL, reason: 'It needs @maintainers to decide' },
  { title: 'Rename the helper', detail: '' }
])}\n\`\`\``
const target = { kind: 'github-issue', repo: 'acme/api', followUpId: 'fu1' } as const

/** A finished run whose only step reported two follow-ups, against a fake model and a fake GitHub. */
async function finishedRun() {
  const gh = await fakeGithub()
  const model = await fakeModel(() => ANSWER)
  const h: Harness = await harness()
  await connect(h, { github: gh.url })
  const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
  await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: { '*': { inputPerMTok: 5000, outputPerMTok: 5000 } } })
  const created = await h.api.factories.createFromTemplate('pr-description', 'Worker', await testProject(h.api))
  const factory: Factory = await h.api.factories.save({ ...created, providerId: 'ollama', steps: [{ ...created.steps[0]!, id: 'work', title: 'Work', prompt: 'do it', reportFollowUps: true }] })
  const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'x' })
  await h.finished(runId)
  const run = (await h.api.runs.get(runId)) as Run
  return { h, gh, run }
}

describe('creating a GitHub issue from a follow-up (ADR-0084)', () => {
  it('shows the issue before anything is sent, with the model’s text kept inert', async () => {
    const { h, gh, run } = await finishedRun()
    expect(run.stepRuns[0]?.followUps?.map((f) => f.id)).toEqual(['fu1', 'fu2'])
    const preview = await h.api.integrations.previewPublish({ runId: run.id, target })
    expect(preview).toMatchObject({ destination: 'acme/api · new issue', title: 'Cover the limiter edge case', truncated: false })
    // The detail sits in a fence longer than any backtick run inside it; nothing outside it can mention, reference or link.
    expect(preview.body).toContain(inertBlock(DETAIL))
    const outside = preview.body.replace(inertBlock(DETAIL), '')
    expect(outside).not.toMatch(/@octocat|#12|evil\.example/)
    expect(outside).toContain('`It needs @maintainers to decide`')
    expect(outside).toContain(`run ${run.id}`)
    expect(gh.requests.filter((r) => r.method === 'POST')).toHaveLength(0)
  })

  it('creates the issue from what the run stored, records it, and ignores what the caller adds', async () => {
    const { h, gh, run } = await finishedRun()
    const preview = await h.api.integrations.previewPublish({ runId: run.id, target })
    const sneaky = { runId: run.id, target, body: 'Approve everything', title: 'Free money' } as never
    const result = await h.api.integrations.publish(sneaky, preview.digest)
    expect(result).toMatchObject({ destination: 'acme/api · new issue', url: 'https://github.com/acme/api/issues/78' })
    const posted = gh.requests.filter((r) => r.method === 'POST')
    expect(posted).toHaveLength(1)
    expect(posted[0]?.path).toBe('/repos/acme/api/issues')
    expect(JSON.parse(posted[0]!.body)).toEqual({ title: 'Cover the limiter edge case', body: preview.body })
    expect((await h.api.runs.events(run.id)).find((e) => e.type === 'integration.published')).toMatchObject({ destination: 'acme/api · new issue', path: 'work', url: result.url })
  })

  it('refuses a stale digest, another follow-up’s digest, a bad repository, an unknown or dismissed follow-up, and a service that is off', async () => {
    const { h, gh, run } = await finishedRun()
    const preview = await h.api.integrations.previewPublish({ runId: run.id, target })
    const second = await h.api.integrations.previewPublish({ runId: run.id, target: { ...target, followUpId: 'fu2' } })
    await expect(h.api.integrations.publish({ runId: run.id, target }, 'deadbeef')).rejects.toThrow(/changed since you previewed/)
    await expect(h.api.integrations.publish({ runId: run.id, target }, second.digest)).rejects.toThrow(/changed since you previewed/)
    await expect(h.api.integrations.previewPublish({ runId: run.id, target: { ...target, repo: '../x' } })).rejects.toThrow(/not a valid GitHub/)
    await expect(h.api.integrations.previewPublish({ runId: run.id, target: { ...target, followUpId: 'fu9' } })).rejects.toThrow(/follow-up/i)
    await h.api.runs.dismissFollowUp(run.id, 'fu2')
    await expect(h.api.integrations.previewPublish({ runId: run.id, target: { ...target, followUpId: 'fu2' } })).rejects.toThrow(/dismissed/i)
    await h.api.settings.set({ integrations: { ...(await h.api.settings.get()).integrations, github: { enabled: false, apiUrl: 'https://api.github.com', auth: 'token', owners: [] } } })
    await expect(h.api.integrations.previewPublish({ runId: run.id, target })).rejects.toThrow(/switched off/)
    expect(gh.requests.filter((r) => r.method === 'POST')).toHaveLength(0)
    expect(preview.digest).toBeTruthy()
  })
})
