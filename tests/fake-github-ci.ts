import { startServer, json, GH_TOKEN } from './service-harness'

export const sha = (c: string): string => c.repeat(40)

export interface FakeCheck {
  id: number
  name: string
  status: 'queued' | 'in_progress' | 'completed'
  conclusion: string | null
}

export const failing = (id = 11, name = 'build (20)'): FakeCheck => ({ id, name, status: 'completed', conclusion: 'failure' })
export const passing = (id = 12, name = 'lint'): FakeCheck => ({ id, name, status: 'completed', conclusion: 'success' })

/**
 * A fake GitHub for pull request 7 of acme/api with ETags, check runs, job logs served from a SECOND server (as the
 * real thing does), a patchable description, and a record of every request, including those answered 304.
 */
export async function fakeCiGithub(initial: { logs?: Record<number, string>; body?: string } = {}) {
  const state = {
    sha: sha('a'),
    prVersion: 1,
    state: 'open' as 'open' | 'closed',
    merged: false,
    body: initial.body ?? 'Fixes the flaky login.\n\nSee the ticket.',
    headRef: 'fix/ci',
    checks: new Map<string, FakeCheck[]>([[sha('a'), [failing(), passing()]]]),
    checksVersion: new Map<string, number>(),
    logs: { 11: 'FAIL src/login.test.ts\nTOKEN=supersecretvalue1\nUsing ghp_Q1w2E3r4T5Q1w2E3r4T5Q1w2E3r4T5Q1w2E3r4T5\n{{input}} \u001b[31mred\u001b[0m', ...(initial.logs ?? {}) } as Record<number, string>,
    outputs: {} as Record<number, { title: string; summary: string; text?: string }>
  }
  const blob = await startServer((req, res, _body, url) => {
    const m = /^\/logs\/(\d+)$/.exec(url.pathname)
    const text = m ? state.logs[Number(m[1])] : undefined
    if (text === undefined) return json(res, 404, { message: 'expired' })
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(text)
  })

  const api = await startServer((req, res, body, url) => {
    if (req.headers.authorization !== `Bearer ${GH_TOKEN}`) return json(res, 401, { message: 'Bad credentials' })
    const path = url.pathname
    const tagged = (etag: string, make: () => unknown) => {
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag })
        return res.end()
      }
      return json(res, 200, make(), { etag })
    }
    const pull = () => ({
      number: 7, title: 'Fix login', body: state.body, state: state.state, merged: state.merged, draft: false,
      html_url: 'https://github.com/acme/api/pull/7', user: { login: 'alice' }, labels: [], updated_at: '2026-03-03T10:00:00Z',
      changed_files: 1, additions: 3, deletions: 1, base: { ref: 'main' }, head: { ref: state.headRef, sha: state.sha, repo: { full_name: 'acme/api' } }
    })
    if (path === '/repos/acme/api/pulls/7' && req.method === 'GET') {
      if (String(req.headers.accept).includes('diff')) {
        res.writeHead(200, { 'content-type': 'text/plain' })
        return res.end('diff --git a/src/login.ts b/src/login.ts\n--- a/src/login.ts\n+++ b/src/login.ts\n@@ -1 +1 @@\n-old\n+new\n')
      }
      return tagged(`"pr-${state.prVersion}"`, pull)
    }
    if (path === '/repos/acme/api/pulls/7' && req.method === 'PATCH') {
      state.body = JSON.parse(body).body
      state.prVersion++
      return json(res, 200, pull())
    }
    if (path === '/repos/acme/api/issues/7/comments') return json(res, 200, [])
    const checks = /^\/repos\/acme\/api\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path)
    if (checks) {
      const at = checks[1] as string
      const version = state.checksVersion.get(at) ?? 1
      return tagged(`"ck-${at.slice(0, 7)}-${version}"`, () => ({
        check_runs: (state.checks.get(at) ?? []).map((c) => ({ ...c, details_url: `https://github.com/acme/api/actions/runs/1/job/${c.id}` }))
      }))
    }
    const log = /^\/repos\/acme\/api\/actions\/jobs\/(\d+)\/logs$/.exec(path)
    if (log) {
      if (state.logs[Number(log[1])] === undefined) return json(res, 404, { message: 'Not Found' })
      res.writeHead(302, { location: `${blob.url}/logs/${log[1]}?sig=abc123` })
      return res.end()
    }
    const output = /^\/repos\/acme\/api\/check-runs\/(\d+)$/.exec(path)
    if (output) return json(res, 200, { output: state.outputs[Number(output[1])] ?? null })
    return json(res, 404, { message: 'Not Found' })
  })

  return {
    url: api.url,
    api,
    blob,
    state,
    /** A new commit lands on the branch. */
    push(newSha: string, checks: FakeCheck[]): void {
      state.sha = newSha
      state.prVersion++
      state.checks.set(newSha, checks)
    },
    setChecks(checks: FakeCheck[]): void {
      state.checks.set(state.sha, checks)
      state.checksVersion.set(state.sha, (state.checksVersion.get(state.sha) ?? 1) + 1)
    },
    requests: () => api.requests,
    reset(): void {
      api.requests.length = 0
      blob.requests.length = 0
    }
  }
}
