import { describe, expect, it } from 'vitest'
import { LinearClient } from '../src/core/integrations/linear'

const KEY = 'lin_api_abcdefghijklmnop'

interface Call { url: string; headers: Record<string, string>; body: { query: string; variables: Record<string, unknown> } }

function fakeLinear(answer: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call: Call = { url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) }
    calls.push(call)
    const out = answer(call)
    return new Response(JSON.stringify(out.json), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  const client = (teamKeys: string[] = []) =>
    new LinearClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.linear.app', teamKeys }), token: async () => KEY, fetch })
  return { calls, client }
}

const node = (over: Record<string, unknown> = {}) => ({
  identifier: 'ENG-12',
  title: 'Login logs people out',
  url: 'https://linear.app/acme/issue/ENG-12/login',
  description: 'Sessions end after 20 minutes.',
  updatedAt: '2026-03-02T10:00:00Z',
  state: { name: 'In Progress', type: 'started' },
  labels: { nodes: [{ name: 'auth' }] },
  team: { key: 'ENG', name: 'Engineering' },
  creator: { name: 'Sam' },
  ...over
})

describe('Linear', () => {
  it('sends the key as it is (no Bearer) to /graphql, and passes the team filter as a variable', async () => {
    const linear = fakeLinear(() => ({ json: { data: { viewer: { assignedIssues: { nodes: [] } } } } }))
    await linear.client(['ENG', 'OPS']).listWork()
    const call = linear.calls[0] as Call
    expect(call.url).toBe('https://api.linear.app/graphql')
    expect(call.headers.authorization).toBe(KEY)
    expect(call.body.variables.filter).toMatchObject({ team: { key: { in: ['ENG', 'OPS'] } } })
    expect(call.body.query).not.toContain('ENG')
  })

  it('lists assigned issues, dropping rows with a bad identifier or a non-https link', async () => {
    const linear = fakeLinear(() => ({
      json: { data: { viewer: { assignedIssues: { nodes: [node(), node({ identifier: 'eng; drop' }), node({ identifier: 'ENG-13', url: 'javascript:alert(1)' }), 42] } } } }
    }))
    const items = await linear.client().listWork()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ ref: { source: 'linear', id: 'ENG-12' }, state: 'In Progress', labels: ['auth'], reasons: ['assigned'], container: 'Engineering', author: 'Sam' })
    expect(items[0]?.updatedAt).toBe(Date.parse('2026-03-02T10:00:00Z'))
  })

  it('reads an issue as text with its discussion, flagged as written by other people', async () => {
    const linear = fakeLinear(() => ({
      json: { data: { issue: { ...node(), comments: { nodes: [{ body: 'Seen on Safari too', createdAt: '2026-03-03T09:00:00Z', user: { name: 'Ana' } }] } } } }
    }))
    const detail = await linear.client().getItem({ source: 'linear', id: 'ENG-12' })
    expect(linear.calls[0]?.body.variables).toMatchObject({ id: 'ENG-12' })
    expect(detail.body).toBe('Sessions end after 20 minutes.')
    expect(detail.comments).toEqual([{ author: 'Ana', createdAt: Date.parse('2026-03-03T09:00:00Z'), body: 'Seen on Safari too' }])
    expect(detail.text).toContain('written by other people')
    expect(detail.text).toContain('Linear')
  })

  it('treats an `errors` list in a 200 answer as a failure and keeps the key out of the message', async () => {
    const linear = fakeLinear(() => ({ json: { errors: [{ message: `Authentication required, not authenticated ${KEY}` }] } }))
    const failure = await linear.client().whoami().catch((e: Error) => e)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toMatch(/refused/)
    expect((failure as Error).message).not.toContain(KEY)
  })

  it('maps an HTTP 401 to a message about the key', async () => {
    const linear = fakeLinear(() => ({ status: 401, json: { errors: [{ message: 'bad key' }] } }))
    await expect(linear.client().whoami()).rejects.toThrow(/rejected the API key/)
  })

  it('comments through the issue id Linear returns, and only for a valid identifier', async () => {
    const linear = fakeLinear((call) =>
      call.body.query.includes('commentCreate')
        ? { json: { data: { commentCreate: { success: true, comment: { url: 'https://linear.app/acme/issue/ENG-12#comment-1' } } } } }
        : { json: { data: { issue: { id: 'uuid-1' } } } }
    )
    const url = await linear.client().postComment('ENG-12', 'Done: fixed')
    expect(url).toBe('https://linear.app/acme/issue/ENG-12#comment-1')
    expect(linear.calls[1]?.body.variables).toEqual({ issueId: 'uuid-1', body: 'Done: fixed' })
    await expect(linear.client().postComment('ENG-12"} ) { x', 'hi')).rejects.toThrow(/not a valid Linear issue/)
    expect(linear.calls).toHaveLength(2)
  })
})
