import { describe, expect, it } from 'vitest'
import { SettingsSchema, type Run } from '../src/shared/domain'
import { createIntegrationService } from '../src/core/integrations/service'
import type { SecretStore } from '../src/core/store/secrets'

const HOOK = 'https://hooks.slack.com/services/tfakeid/bfakeid/placeholder0'

function memorySecrets(): SecretStore {
  const map = new Map<string, string>()
  return { has: async (k) => map.has(k), get: async (k) => map.get(k), set: async (k, v) => void map.set(k, v), delete: async (k) => void map.delete(k) } as SecretStore
}

const run = {
  id: 'run_1',
  factoryName: 'Triage',
  input: 'x',
  stepRuns: [{ path: 's1', status: 'succeeded', output: '# Result\n**All good** <!channel>' }]
} as unknown as Run

function setup(enabled: { linear?: boolean; slack?: boolean }) {
  const posted: { url: string; body: unknown }[] = []
  const events: unknown[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    posted.push({ url: String(input), body })
    if (String(input).includes('linear')) {
      return new Response(
        JSON.stringify(String(body?.query).includes('commentCreate') ? { data: { commentCreate: { success: true, comment: { url: 'https://linear.app/a/issue/ENG-1#c' } } } } : { data: { issue: { id: 'u1' } } }),
        { status: 200 }
      )
    }
    return new Response('ok', { status: 200 })
  }
  const settings = SettingsSchema.parse({ integrations: { linear: { enabled: !!enabled.linear }, slack: { enabled: !!enabled.slack } } })
  const secrets = memorySecrets()
  const service = createIntegrationService({
    settings: async () => settings,
    secrets,
    getRun: async () => run,
    appendEvent: async (_id, event) => void events.push(event),
    fetch
  })
  return { service, posted, events }
}

describe('Slack and Linear through the integration service', () => {
  it('refuses a Slack secret that is not a webhook URL, and reports each status without a network call', async () => {
    const { service, posted } = setup({ slack: true })
    await expect(service.api.setSecret('slack', 'https://evil.example/x')).rejects.toThrow(/not a Slack incoming-webhook/)
    const saved = await service.api.setSecret('slack', HOOK)
    expect(saved).toMatchObject({ kind: 'slack', hasSecret: true, configured: true })
    expect(saved.detail).toMatch(/webhook URL is saved/)
    expect(posted).toHaveLength(0)
  })

  it('previews a Slack message with mentions neutralised, and sends it only with the matching digest', async () => {
    const { service, posted, events } = setup({ slack: true })
    await service.api.setSecret('slack', HOOK)
    const request = { runId: 'run_1', target: { kind: 'slack-message' } as const }
    const preview = await service.api.previewPublish(request)
    expect(preview).toMatchObject({ destination: expect.stringMatching(/^Slack/), truncated: false })
    expect(posted).toHaveLength(0)

    await expect(service.api.publish(request, 'wrong-digest')).rejects.toThrow(/changed since you previewed/)
    expect(posted).toHaveLength(0)

    await service.api.publish(request, preview.digest)
    expect(posted).toHaveLength(1)
    expect(posted[0]?.url).toBe(HOOK)
    const text = (posted[0]?.body as { text: string }).text
    expect(text).toContain('*Result*')
    expect(text).toContain('&lt;!channel&gt;')
    expect(text).not.toContain('<!channel>')
    expect(events).toHaveLength(1)
  })

  it('does not preview or send to Slack when it is switched off', async () => {
    const { service, posted } = setup({})
    await expect(service.api.previewPublish({ runId: 'run_1', target: { kind: 'slack-message' } })).rejects.toThrow(/Slack is switched off/)
    expect(posted).toHaveLength(0)
  })

  it('comments on a Linear issue only for a valid identifier and when Linear is on', async () => {
    const on = setup({ linear: true })
    await on.service.api.setSecret('linear', 'lin_api_abcdefghijklmnop')
    await expect(on.service.api.previewPublish({ runId: 'run_1', target: { kind: 'linear-comment', issue: 'not an id' } })).rejects.toThrow(/not a valid Linear issue/)
    const request = { runId: 'run_1', target: { kind: 'linear-comment', issue: 'ENG-1' } as const }
    const preview = await on.service.api.previewPublish(request)
    expect(preview.destination).toBe('Linear · ENG-1')
    const result = await on.service.api.publish(request, preview.digest)
    expect(result.url).toBe('https://linear.app/a/issue/ENG-1#c')

    const off = setup({})
    await expect(off.service.api.previewPublish(request)).rejects.toThrow(/Linear is switched off/)
  })

  it('lists no work from Linear when it is off, and never lists Slack as a source', async () => {
    const { service } = setup({ slack: true })
    expect(await service.api.listWork()).toMatchObject({ items: [], errors: [] })
  })
})
