import { describe, expect, it } from 'vitest'
import { SlackClient, isSlackWebhookUrl, markdownToMrkdwn } from '../src/core/integrations/slack'

const HOOK = 'https://hooks.slack.com/services/tfakeid/bfakeid/placeholder0'

describe('Slack webhook', () => {
  it('accepts only the shape Slack issues', () => {
    expect(isSlackWebhookUrl(HOOK)).toBe(true)
    expect(isSlackWebhookUrl(` ${HOOK} `)).toBe(true)
    for (const bad of ['http://hooks.slack.com/services/tfakeid/bfakeid/placeholder0', 'https://hooks.slack.com.evil.example/services/tfakeid/bfakeid/placeholder0', 'https://evil.example/services/tfakeid/bfakeid/placeholder0', 'https://hooks.slack.com/services/T0ABCDEF/B0ABCDEF', 'hello'])
      expect(isSlackWebhookUrl(bad)).toBe(false)
  })
})

describe('markdownToMrkdwn', () => {
  it('escapes mentions and links so model output cannot notify anyone', () => {
    const out = markdownToMrkdwn('<!channel> and <@U123> and <https://evil.example|click> & done')
    expect(out).toBe('&lt;!channel&gt; and &lt;@U123&gt; and &lt;https://evil.example|click&gt; &amp; done')
  })
  it('converts headings, bold, links and bullets', () => {
    expect(markdownToMrkdwn('# Title\n**bold** text\n- item\nsee [docs](https://example.com/a)')).toBe('*Title*\n*bold* text\n• item\nsee <https://example.com/a|docs>')
  })
})

describe('SlackClient', () => {
  const recorder = (status = 200, body = 'ok') => {
    const calls: { url: string; body: unknown }[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) })
      return new Response(body, { status })
    }
    return { calls, fetch }
  }

  it('posts escaped text to the webhook and nowhere else', async () => {
    const { calls, fetch } = recorder()
    await new SlackClient({ webhook: async () => HOOK, fetch }).post('Done <!here>')
    expect(calls).toEqual([{ url: HOOK, body: { text: 'Done &lt;!here&gt;', unfurl_links: false, unfurl_media: false } }])
  })

  it('refuses to post when a saved value is not a webhook URL, without any request', async () => {
    const { calls, fetch } = recorder()
    await expect(new SlackClient({ webhook: async () => 'https://evil.example/x', fetch }).post('hi')).rejects.toThrow(/not an incoming-webhook/)
    await expect(new SlackClient({ webhook: async () => undefined, fetch }).post('hi')).rejects.toThrow(/No Slack webhook/)
    expect(calls).toHaveLength(0)
  })

  it('says the webhook is gone on 404 and never repeats the URL', async () => {
    const { fetch } = recorder(404, `no_service ${HOOK}`)
    const failure = await new SlackClient({ webhook: async () => HOOK, fetch }).post('hi').catch((e: Error) => e)
    expect((failure as Error).message).toMatch(/no longer accepts this webhook/)
    expect((failure as Error).message).not.toContain('placeholder0')
  })

  it('checks the format on whoami without a request', async () => {
    const { calls, fetch } = recorder()
    expect((await new SlackClient({ webhook: async () => HOOK, fetch }).whoami()).account).toBe('Incoming webhook')
    expect(calls).toHaveLength(0)
  })
})
