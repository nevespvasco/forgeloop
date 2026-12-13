import { describe, expect, it } from 'vitest'
import { FactorySchema, newId } from '../src/shared/domain'
import { harness, startServer } from './service-harness'
import { testProject } from './helpers'

const DIAGNOSIS = JSON.stringify({
  diagnosis: 'The model refused the request because the answer format was not stated.',
  cause: 'step-prompt',
  action: 'fix-and-retry',
  fixInstructions: 'Answer in at most five bullets and mention Retry-After.'
})

const sse = (text: string): string => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`

/** A model that refuses the step until the manager's words are in the prompt, and answers the diagnosis when asked. */
async function stubbornModel() {
  const seen: { system: string; user: string }[] = []
  const server = await startServer((_req, res, body) => {
    const messages = (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages
    const system = messages.find((m) => m.role === 'system')?.content ?? ''
    const user = messages.at(-1)?.content ?? ''
    seen.push({ system, user })
    if (system.includes('diagnose why one step')) {
      res.writeHead(200)
      return void res.end(sse(DIAGNOSIS))
    }
    if (user.includes('Retry-After')) {
      res.writeHead(200)
      return void res.end(sse('- done'))
    }
    res.writeHead(400)
    res.end(JSON.stringify({ error: { message: 'The model refused this request' } }))
  })
  return { url: `${server.url}/v1`, seen }
}

describe('the manager through the real engine (ADR-0119)', () => {
  it('diagnoses a failed step, and a person’s press resumes it with the fix as feedback, once', async () => {
    const model = await stubbornModel()
    const h = await harness()
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    const projectId = await testProject(h.api)
    const factory = await h.api.factories.save(
      FactorySchema.parse({
        id: newId('fac'), name: 'Stubborn', projectId, providerId: 'ollama', createdAt: 1, updatedAt: 1,
        steps: [{ id: 'work', title: 'Work', kind: 'generate', prompt: 'Do {{input}}', system: '', gate: 'none', remember: false, disabled: false }]
      })
    )

    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'limit the API' })
    expect((await h.finished(runId)).type).toBe('run.finished')
    const [record] = await h.api.failures.list({ factoryId: factory.id })
    expect(record).toMatchObject({ kind: 'step-failed', stepPath: 'work', runId })

    const diagnosed = await h.api.failures.diagnose(record!.id)
    expect(diagnosed.diagnosis).toMatchObject({ cause: 'step-prompt', action: 'fix-and-retry' })
    expect(model.seen.filter((s) => s.system.includes('diagnose why one step'))).toHaveLength(1)
    // The step has not been retried by the diagnosis: nothing starts from a model's answer.
    expect((await h.api.runs.list()).length).toBe(1)

    const started = await h.api.failures.applyFix(record!.id)
    await h.finished(started.runId)
    const resumed = await h.api.runs.get(started.runId)
    expect(resumed?.status).toBe('succeeded')
    expect(resumed?.resumedFrom).toBe(runId)
    const retried = model.seen.filter((s) => !s.system.includes('diagnose why one step')).at(-1)!
    expect(retried.user).toContain('Reviewer feedback on the previous attempt')
    expect(retried.user).toContain('Answer in at most five bullets and mention Retry-After.')

    const after = await h.api.failures.list({ factoryId: factory.id })
    expect(after[0]?.fix).toMatchObject({ resumedRunId: started.runId, by: 'person' })
    // The later run succeeded, so the failure is closed by a fact, not by the model.
    expect(after[0]?.resolution?.by).toBe('later-run')
    await expect(h.api.failures.applyFix(record!.id)).rejects.toThrow(/already tried/)
  })
})
