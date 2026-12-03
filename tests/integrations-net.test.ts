import { describe, expect, it } from 'vitest'
import { ApiHttp, validateApiUrl } from '../src/core/integrations/net'
import { json, startServer } from './service-harness'

describe('validateApiUrl', () => {
  it('accepts https, enterprise paths and loopback http, and drops trailing slashes', () => {
    expect(validateApiUrl('https://api.github.com/', 'x')).toBe('https://api.github.com')
    expect(validateApiUrl(' https://ghe.corp.example/api/v3// ', 'x')).toBe('https://ghe.corp.example/api/v3')
    expect(validateApiUrl('http://127.0.0.1:8080', 'x')).toBe('http://127.0.0.1:8080')
    expect(validateApiUrl('http://localhost:3000/v1', 'x')).toBe('http://localhost:3000/v1')
  })

  it('rejects anything that could leak a token or point somewhere unexpected', () => {
    const bad = ['http://api.github.com', 'ftp://x.test', 'https://user:pw@api.github.com', 'https://api.github.com/?a=1', 'https://api.github.com/#x', 'not a url', '', 'file:///etc/passwd']
    for (const url of bad) expect(() => validateApiUrl(url, 'The URL'), url).toThrow(/URL/)
  })
})

function client(base: string, overrides: Partial<ConstructorParameters<typeof ApiHttp>[0]> = {}) {
  return new ApiHttp({ base, service: 'GitHub', headers: async () => ({ Authorization: 'Bearer secret-token-123' }), secrets: () => ['secret-token-123'], ...overrides })
}

describe('ApiHttp', () => {
  it('follows redirects inside the same origin and sends the token only there', async () => {
    const server = await startServer((req, res) => {
      if (req.url === '/old') {
        res.writeHead(301, { location: '/new' })
        return res.end()
      }
      json(res, 200, { ok: true })
    })
    expect(await client(server.url).json({ path: '/old' })).toEqual({ ok: true })
    expect(server.requests.map((r) => r.path)).toEqual(['/old', '/new'])
    expect(server.requests.every((r) => r.headers.authorization === 'Bearer secret-token-123')).toBe(true)
  })

  it('refuses a redirect to another host, so the token is never forwarded', async () => {
    const other = await startServer((_req, res) => json(res, 200, {}))
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: `${other.url}/steal` })
      res.end()
    })
    await expect(client(server.url).json({ path: '/x' })).rejects.toThrow(/another host/)
    expect(other.requests).toHaveLength(0)
  })

  it('does not follow redirects for writes, and gives up on redirect loops', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(307, { location: '/again' })
      res.end()
    })
    await expect(client(server.url).send({ method: 'POST', path: '/p', json: {} })).rejects.toThrow(/not followed/)
    await expect(client(server.url).send({ path: '/loop' })).rejects.toThrow(/not followed/)
  })

  it('cuts oversized responses instead of buffering them', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200)
      res.end('a'.repeat(50_000))
    })
    const response = await client(server.url).send({ path: '/big', maxBytes: 1_000 })
    expect(response.truncated).toBe(true)
    expect(response.text).toHaveLength(1_000)
    await expect(client(server.url).json({ path: '/big', maxBytes: 1_000 })).rejects.toThrow(/too large/)
  })

  it('times out slow servers with a readable message', async () => {
    const server = await startServer(() => undefined) // never answers
    await expect(client(server.url, { timeoutMs: 60 }).send({ path: '/slow' })).rejects.toThrow(/did not answer/)
  })

  it('times out a server that sends headers and then stalls mid-body', async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"partial":')
    })
    await expect(client(server.url, { timeoutMs: 80 }).send({ path: '/stall' })).rejects.toThrow(/stopped answering/)
  })

  it('reports an unreachable host without leaking the token', async () => {
    const server = await startServer((_req, res) => json(res, 200, {}))
    const url = server.url
    server.server.close()
    const error = await client(url).send({ path: '/x' }).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/Could not reach GitHub/)
    expect((error as Error).message).not.toContain('secret-token-123')
  })

  it('maps HTTP failures to messages a person can act on', async () => {
    const cases: [number, Record<string, string>, unknown, RegExp][] = [
      [401, {}, { message: 'Bad credentials' }, /rejected the token/],
      [403, { 'x-ratelimit-remaining': '0' }, { message: 'API rate limit exceeded' }, /rate limit/],
      [403, { 'x-github-sso': 'required; url=https://github.com/orgs/x/sso' }, { message: 'Resource protected by organization SAML enforcement' }, /single sign-on/],
      [403, {}, { message: 'Resource not accessible by personal access token' }, /lacks permission/],
      [404, {}, { message: 'Not Found' }, /cannot see it/],
      [422, {}, { message: 'Validation Failed' }, /did not accept/],
      [429, {}, { message: 'slow down' }, /rate limit/],
      [502, {}, { message: 'bad gateway' }, /unavailable/]
    ]
    for (const [status, headers, body, expected] of cases) {
      const server = await startServer((_req, res) => json(res, status, body, headers))
      await expect(client(server.url).json({ path: '/x' }), `HTTP ${status}`).rejects.toThrow(expected)
    }
  })

  it('scrubs the token out of server error text', async () => {
    const server = await startServer((_req, res) => json(res, 400, { message: 'invalid header Authorization: Bearer secret-token-123' }))
    const error = await client(server.url).json({ path: '/x' }).catch((e: Error) => e)
    expect((error as Error).message).toContain('***')
    expect((error as Error).message).not.toContain('secret-token-123')
  })

  it('rejects a path that does not start with a slash', async () => {
    await expect(client('http://127.0.0.1:1').send({ path: 'x' })).rejects.toThrow(/start with/)
  })
})
