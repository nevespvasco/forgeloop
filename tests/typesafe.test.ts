import { describe, expect, it } from 'vitest'
import { MAX_JUDGED_TEXT, TypesafeClient } from '../src/core/integrations/typesafe'
import { TYPESAFE_KEY, fakeTypesafe } from './service-harness'

function client(url: string, extra: { key?: string | undefined; model?: string; fetch?: typeof fetch } = {}) {
  return new TypesafeClient({
    settings: async () => ({ enabled: true, apiUrl: url, model: extra.model ?? 'jev-latest', planner: false, ci: false }),
    key: async () => ('key' in extra ? extra.key : TYPESAFE_KEY),
    fetch: extra.fetch,
    retryDelayMs: 0
  })
}

describe('TypeSafe: asking a yes/no question', () => {
  it('sends one noul question about one output, with the key as a bearer token', async () => {
    const ts = await fakeTypesafe({ noul: 0.82 })
    const p = await client(ts.url).noul({ question: 'Did the review find a blocking problem?', text: 'Looks fine to me.' })
    expect(p).toBe(0.82)
    expect(ts.requests).toHaveLength(1)
    expect(ts.requests[0]).toMatchObject({ method: 'POST', path: '/v1/systemone' })
    expect(ts.requests[0]?.headers.authorization).toBe(`Bearer ${TYPESAFE_KEY}`)
    expect(JSON.parse(ts.requests[0]?.body ?? '')).toEqual({
      model: 'jev-latest',
      state: { output: 'Looks fine to me.' },
      questions: { condition: { type: 'noul', instructions: 'Did the review find a blocking problem?' } }
    })
  })

  it('sends the configured model', async () => {
    const ts = await fakeTypesafe()
    await client(ts.url, { model: 'jev-preview' }).noul({ question: 'q', text: 't' })
    expect(ts.asked[0]?.model).toBe('jev-preview')
  })

  it('cuts a very long output to its end', async () => {
    const ts = await fakeTypesafe()
    await client(ts.url).noul({ question: 'q', text: `${'a'.repeat(MAX_JUDGED_TEXT)}THE END` })
    const sent = ts.asked[0]?.text ?? ''
    expect(sent.startsWith('[earlier text cut]')).toBe(true)
    expect(sent.endsWith('THE END')).toBe(true)
    expect(sent.length).toBeLessThan(MAX_JUDGED_TEXT + 40)
  })

  it('refuses an empty question without contacting anyone', async () => {
    const ts = await fakeTypesafe()
    await expect(client(ts.url).noul({ question: '   ', text: 't' })).rejects.toThrow(/empty/)
    expect(ts.requests).toHaveLength(0)
  })

  it('rejects an answer that is not a probability', async () => {
    for (const rawBody of [{ answers: { condition: { type: 'noul', noul: 1.5 } } }, { answers: { condition: { type: 'noul', noul: 'yes' } } }, { answers: {} }, { hello: 'world' }]) {
      const ts = await fakeTypesafe({ rawBody })
      await expect(client(ts.url).noul({ question: 'q', text: 't' })).rejects.toThrow(/does not understand/)
    }
  })

  it('says to replace the key on a 401, and never prints it', async () => {
    const ts = await fakeTypesafe({ key: 'another-key-1234567890' })
    const error = await client(ts.url).noul({ question: 'q', text: 't' }).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/rejected the API key/)
    expect((error as Error).message).not.toContain(TYPESAFE_KEY)
  })

  it('fails clearly when no key is saved', async () => {
    const ts = await fakeTypesafe()
    await expect(client(ts.url, { key: undefined }).noul({ question: 'q', text: 't' })).rejects.toThrow(/No TypeSafe API key/)
    expect(ts.requests).toHaveLength(0)
  })

  it('retries once when the service is busy, then gives up', async () => {
    const once = await fakeTypesafe({ failWith: { status: 529, times: 1 }, noul: 0.4 })
    expect(await client(once.url).noul({ question: 'q', text: 't' })).toBe(0.4)
    expect(once.requests).toHaveLength(2)

    const always = await fakeTypesafe({ failWith: { status: 503, times: 5 } })
    await expect(client(always.url).noul({ question: 'q', text: 't' })).rejects.toThrow(/unavailable/)
    expect(always.requests).toHaveLength(2)
  })

  it('does not retry a request the service refused', async () => {
    const ts = await fakeTypesafe({ failWith: { status: 422, times: 5 } })
    await expect(client(ts.url).noul({ question: 'q', text: 't' })).rejects.toThrow(/did not accept/)
    expect(ts.requests).toHaveLength(1)
  })

  it('stops when the run is cancelled', async () => {
    const ts = await fakeTypesafe()
    const controller = new AbortController()
    controller.abort()
    await expect(client(ts.url).noul({ question: 'q', text: 't', signal: controller.signal })).rejects.toThrow(/cancelled/)
  })

  it('refuses a redirect to another host', async () => {
    const redirecting = (async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })) as unknown as typeof fetch
    await expect(client('https://api.typesafe.ai', { fetch: redirecting }).noul({ question: 'q', text: 't' })).rejects.toThrow(/another host|not followed/)
  })
})

describe('TypeSafe: connection', () => {
  it('counts the models and warns about an unknown one', async () => {
    const ts = await fakeTypesafe({ models: ['jev-latest', 'jev-preview'] })
    expect(await client(ts.url).whoami()).toEqual({ account: 'TypeSafe · 2 models', warnings: [] })
    const who = await client(ts.url, { model: 'nope' }).whoami()
    expect(who.warnings[0]).toMatch(/not in TypeSafe's list/)
  })
})
