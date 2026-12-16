import { git } from './git-helpers'
import { createHash } from 'node:crypto'
import { GH_TOKEN, NOTION_TOKEN, TYPESAFE_KEY } from './service-harness'

/**
 * Everything outside the machine that the Autopilot edition talks to, in one stateful fake behind an injected `fetch`:
 * GitHub (REST, GraphQL, git data), Linear (GraphQL) and TypeSafe. Any other URL (the local model server) goes to the real
 * `fetch`. Every request is recorded; the scenario changes the state between ticks (checks, reviews, states).
 */

export const LINEAR_KEY = 'lin_api_scenariokey0123456789'
export const GITHUB_API = 'https://api.github.com'
export const LINEAR_API = 'https://api.linear.app'
export const TYPESAFE_API = 'https://api.typesafe.ai'
export const NOTION_API = 'https://api.notion.com/v1'
export const NOTION_ME = '12345678123412341234123456789abc'

export interface NotionPage { id: string; title: string; status: string; owner: string; appended: string[] }
const dashed = (id: string): string => id.replace(/-/g, '').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')

export interface Check { id: number; name: string; status: 'queued' | 'in_progress' | 'completed'; conclusion: string | null }
export const green = (name = 'test', id = 21): Check => ({ id, name, status: 'completed', conclusion: 'success' })
export const red = (name = 'test', id = 22): Check => ({ id, name, status: 'completed', conclusion: 'failure' })

export interface FakePull {
  number: number
  title: string
  body: string
  head: string
  base: string
  draft: boolean
  merged: boolean
  state: 'open' | 'closed'
  /** Reviews by commit: `approved` on a sha. */
  approvals: { sha: string; by: string }[]
  threads: { id: string; resolved: boolean; body: string }[]
  comments: { id: string; body: string; by: string }[]
  reviewers: string[]
  mergedSha?: string
  /** What the host says about merging with the base; `MERGEABLE` unless a scenario sets it. */
  mergeable?: 'MERGEABLE' | 'CONFLICTING'
}

export interface LinearIssue { identifier: string; title: string; description: string; state: string; priority?: number; comments: string[]; children: { title: string; description: string }[] }

export interface Recorded { method: string; url: string; path: string; body?: any }

export function fakeWorld(options: { bare: string; linearStates?: string[]; defaultBranch?: string }) {
  const state = {
    pulls: new Map<number, FakePull>(),
    nextPull: 70,
    /** The checks a commit reports; by default every commit is green. */
    checksFor: (_sha: string, _pr: FakePull): Check[] => [green()],
    logs: {} as Record<number, string>,
    issues: new Map<string, LinearIssue>(),
    /** Linear issues created with no parent (a follow-up of a task from another tool, ADR-0136). */
    created: [] as { teamId: string; title: string; description: string }[],
    linearStates: options.linearStates ?? ['Ready', 'In Progress', 'In Review', 'Testing', 'Blocked', 'Done'],
    /** TypeSafe: the size score of a task (0..3) and the probability that a review text still asks for something. */
    size: 1,
    topicP: 0.1,
    typesafeUp: true,
    /** Git data on GitHub that does not exist in the bare repository (the screenshots branch). */
    objects: new Map<string, { kind: 'blob' | 'tree' | 'commit'; value: any }>(),
    refs: new Map<string, string>(),
    contents: [] as { path: string; branch: string; content: string }[],
    deployments: [] as { id: number; sha: string; environment: string; state: string }[],
    pages: new Map<string, NotionPage>(),
    notionFollowUps: [] as string[]
  }
  const requests: Recorded[] = []
  const realFetch = globalThis.fetch

  const tipOf = (branch: string): string | undefined => {
    const local = state.refs.get(branch)
    if (local) return local
    try {
      return git(options.bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) || undefined
    } catch {
      return undefined
    }
  }
  // Object ids only need to be unique and 40 hex characters, like git's: a counter makes them so.
  let objects = 0
  const objectId = (value: unknown): string => createHash('sha256').update(`${(objects += 1)}:${JSON.stringify(value)}`).digest('hex').slice(0, 40)

  const reply = (status: number, value: unknown, headers: Record<string, string> = {}): Response =>
    new Response(value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value), { status, headers: { 'content-type': typeof value === 'string' ? 'text/plain' : 'application/json', ...headers } })

  const pullJson = (p: FakePull) => ({
    number: p.number, title: p.title, body: p.body, state: p.merged ? 'closed' : p.state, merged: p.merged, draft: p.draft,
    html_url: `https://github.com/acme/api/pull/${p.number}`, user: { login: 'octo' }, labels: [], updated_at: '2026-12-01T10:00:00Z',
    changed_files: 1, additions: 1, deletions: 0, base: { ref: p.base }, head: { ref: p.head, sha: tipOf(p.head) ?? '0'.repeat(40), repo: { full_name: 'acme/api' } }
  })

  const github = (method: string, path: string, body: any, accept: string): Response => {
    if (path === '/user') return reply(200, { login: 'octo' })
    if (path === '/graphql') return graphql(body)
    const pr = /^\/repos\/acme\/api\/pulls\/(\d+)(\/.*)?$/.exec(path)
    if (pr) {
      const p = state.pulls.get(Number(pr[1]))
      if (!p) return reply(404, { message: 'Not Found' })
      const rest = pr[2] ?? ''
      if (rest === '' && method === 'GET') return accept.includes('diff') ? reply(200, 'diff --git a/x b/x\n') : reply(200, pullJson(p))
      if (rest === '' && method === 'PATCH') {
        if (typeof body?.body === 'string') p.body = body.body
        return reply(200, pullJson(p))
      }
      if (rest === '/requested_reviewers' && method === 'POST') {
        p.reviewers.push(...(body?.reviewers ?? []))
        return reply(201, pullJson(p))
      }
      if (rest === '/merge' && method === 'PUT') {
        if (body?.sha !== tipOf(p.head)) return reply(409, { message: 'Head branch was modified' })
        p.merged = true
        p.mergedSha = 'f'.repeat(40)
        return reply(200, { merged: true, sha: p.mergedSha })
      }
    }
    const comments = /^\/repos\/acme\/api\/issues\/(\d+)\/comments$/.exec(path)
    if (comments) {
      const p = state.pulls.get(Number(comments[1]))
      if (method === 'POST' && p) p.comments.push({ id: `c${p.comments.length + 1}`, body: body.body, by: 'octo' })
      return method === 'POST' ? reply(201, { html_url: 'https://github.com/acme/api/pull/1#c' }) : reply(200, [])
    }
    if (path === '/repos/acme/api' && method === 'GET') return reply(200, { default_branch: options.defaultBranch ?? 'main' })
    if (path.startsWith('/repos/acme/api/pulls') && method === 'GET') {
      const head = new URL(`https://x${path}`).searchParams.get('head') ?? ''
      return reply(200, [...state.pulls.values()].filter((p) => `acme:${p.head}` === head && p.state === 'open').map((p) => ({ number: p.number, html_url: `https://github.com/acme/api/pull/${p.number}`, head: { ref: p.head } })))
    }
    if (path === '/repos/acme/api/pulls' && method === 'POST') {
      const number = state.nextPull++
      state.pulls.set(number, { number, title: body.title, body: body.body ?? '', head: body.head, base: body.base, draft: !!body.draft, merged: false, state: 'open', approvals: [], threads: [], comments: [], reviewers: [] })
      return reply(201, { number, html_url: `https://github.com/acme/api/pull/${number}` })
    }
    const checks = /^\/repos\/acme\/api\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path.split('?')[0] as string)
    if (checks) {
      const p = [...state.pulls.values()].find((x) => tipOf(x.head) === checks[1])
      const runs = p ? state.checksFor(checks[1] as string, p) : [green()]
      return reply(200, { total_count: runs.length, check_runs: runs.map((c) => ({ ...c, details_url: `https://github.com/acme/api/actions/runs/1/job/${c.id}` })) })
    }
    if (/^\/repos\/acme\/api\/commits\/[0-9a-f]{40}\/status$/.test(path)) return reply(200, { state: 'success', statuses: [] })
    const log = /^\/repos\/acme\/api\/actions\/jobs\/(\d+)\/logs$/.exec(path)
    if (log) return reply(200, state.logs[Number(log[1])] ?? 'FAIL test/app.test.js\nexpected 2, got 1\n')
    if (/^\/repos\/acme\/api\/check-runs\/\d+$/.test(path)) return reply(200, { output: null })
    // git data (only what GitHub keeps apart from the bare repository: the screenshots branch, learned skills)
    const ref = /^\/repos\/acme\/api\/git\/ref\/heads\/(.+)$/.exec(path)
    if (ref && method === 'GET') {
      const sha = tipOf(decodeURIComponent(ref[1] as string))
      return sha ? reply(200, { object: { sha } }) : reply(404, { message: 'Not Found' })
    }
    const commit = /^\/repos\/acme\/api\/git\/commits\/([0-9a-f]{40})$/.exec(path)
    if (commit && method === 'GET') {
      const o = state.objects.get(commit[1] as string)
      return o ? reply(200, { sha: commit[1], tree: { sha: o.value.tree } }) : reply(404, { message: 'Not Found' })
    }
    for (const kind of ['blobs', 'trees', 'commits'] as const) {
      if (path === `/repos/acme/api/git/${kind}` && method === 'POST') {
        const sha = objectId(body)
        state.objects.set(sha, { kind: kind.slice(0, -1) as 'blob' | 'tree' | 'commit', value: body })
        return reply(201, { sha })
      }
    }
    if (path === '/repos/acme/api/git/refs' && method === 'POST') {
      const name = String(body.ref).replace(/^refs\/heads\//, '')
      if (tipOf(name)) return reply(422, { message: 'Reference already exists' })
      state.refs.set(name, body.sha)
      return reply(201, { ref: body.ref, object: { sha: body.sha } })
    }
    const patchRef = /^\/repos\/acme\/api\/git\/refs\/heads\/(.+)$/.exec(path)
    if (patchRef && method === 'PATCH') {
      state.refs.set(decodeURIComponent(patchRef[1] as string), body.sha)
      return reply(200, { object: { sha: body.sha } })
    }
    const contents = /^\/repos\/acme\/api\/contents\/(.+)$/.exec(path)
    if (contents && method === 'PUT') {
      state.contents.push({ path: decodeURIComponent(contents[1] as string), branch: body.branch, content: Buffer.from(body.content, 'base64').toString('utf8') })
      return reply(201, { content: { path: contents[1] } })
    }
    if (path.startsWith('/repos/acme/api/deployments') && method === 'GET') {
      const st = /^\/repos\/acme\/api\/deployments\/(\d+)\/statuses/.exec(path)
      if (st) return reply(200, [{ state: state.deployments.find((d) => d.id === Number(st[1]))?.state ?? 'success' }])
      const env = new URL(`https://x${path}`).searchParams.get('environment')
      return reply(200, state.deployments.filter((d) => !env || d.environment === env).map((d) => ({ id: d.id, sha: d.sha, environment: d.environment })))
    }
    if (path.startsWith('/repos/acme/api/releases')) return reply(200, [])
    const compare = /^\/repos\/acme\/api\/compare\/(.+)\.\.\.(.+)$/.exec(path)
    if (compare) return reply(200, { status: compare[1] === compare[2] ? 'identical' : 'ahead', commits: [] })
    return reply(404, { message: `Not Found: ${method} ${path}` })
  }

  const graphql = (body: any): Response => {
    const q = String(body?.query ?? '')
    const v = body?.variables ?? {}
    const p = state.pulls.get(Number(v.number))
    if (q.includes('convertPullRequestToDraft')) {
      const target = [...state.pulls.values()].find((x) => `PR_${x.number}` === v.id)
      if (target) target.draft = true
      return reply(200, { data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } } } })
    }
    if (!p) return reply(200, { data: { repository: null } })
    if (q.includes('reviewThreads')) {
      const head = tipOf(p.head) ?? ''
      return reply(200, {
        data: {
          repository: {
            pullRequest: {
              isDraft: p.draft, mergeable: p.mergeable ?? 'MERGEABLE', baseRefName: p.base, headRefOid: head,
              reviewThreads: { nodes: p.threads.map((t) => ({ id: t.id, isResolved: t.resolved, comments: { nodes: [{ id: `${t.id}-1`, body: t.body, author: { login: 'carol', __typename: 'User' } }] } })) },
              latestReviews: { nodes: p.approvals.map((a, n) => ({ id: `r${n}`, state: 'APPROVED', body: '', commit: { oid: a.sha }, author: { login: a.by, __typename: 'User' } })) },
              comments: { nodes: p.comments.map((c) => ({ id: c.id, body: c.body, author: { login: c.by, __typename: 'User' } })) }
            }
          }
        }
      })
    }
    return reply(200, { data: { repository: { pullRequest: { id: `PR_${p.number}`, isDraft: p.draft } } } })
  }

  const linear = (body: any): Response => {
    const q = String(body?.query ?? '')
    const v = body?.variables ?? {}
    const teamStates = { nodes: state.linearStates.map((name, n) => ({ id: `s${n}`, name })) }
    if (q.includes('assignedIssues')) {
      const wanted: string[] = v.filter?.state?.name?.in ?? []
      const teams: string[] | undefined = v.filter?.team?.key?.in
      const nodes = [...state.issues.values()].filter((i) => wanted.includes(i.state) && (!teams || teams.includes(i.identifier.split('-')[0] as string))).map((i) => ({ identifier: i.identifier, title: i.title, url: `https://linear.app/acme/issue/${i.identifier}`, description: i.description, priority: i.priority ?? 0, updatedAt: '2026-12-01T00:00:00Z', state: { name: i.state } }))
      return reply(200, { data: { viewer: { assignedIssues: { nodes } } } })
    }
    const issue = state.issues.get(String(v.id ?? v.issueId ?? ''))
      ?? [...state.issues.values()].find((i) => `id-${i.identifier}` === v.id || `id-${i.identifier}` === v.issueId || `id-${i.identifier}` === v.parentId)
    if (q.includes('issueUpdate')) {
      const name = teamStates.nodes.find((s) => s.id === v.stateId)?.name
      if (issue && name) issue.state = name
      return reply(200, { data: { issueUpdate: { success: !!issue && !!name } } })
    }
    if (q.includes('commentCreate')) {
      issue?.comments.push(String(v.body ?? ''))
      return reply(200, { data: { commentCreate: { success: !!issue } } })
    }
    if (q.includes('query Team')) return reply(200, { data: { teams: { nodes: v.key === 'ENG' || v.key === 'OPS' ? [{ id: `team-${String(v.key)}` }] : [] } } })
    if (q.includes('issueCreate') && !v.parentId) {
      state.created.push({ teamId: String(v.teamId), title: String(v.title), description: String(v.description) })
      return reply(200, { data: { issueCreate: { success: true, issue: { identifier: `ENG-${800 + state.created.length}`, url: `https://linear.app/acme/issue/ENG-${800 + state.created.length}` } } } })
    }
    if (q.includes('issueCreate')) {
      const parent = [...state.issues.values()].find((i) => `id-${i.identifier}` === v.parentId)
      parent?.children.push({ title: v.title, description: v.description })
      return reply(200, { data: { issueCreate: { success: true, issue: { identifier: `ENG-${900 + (parent?.children.length ?? 0)}`, url: 'https://linear.app/acme/issue/ENG-900' } } } })
    }
    if (q.includes('query Item'))
      return reply(200, {
        data: {
          issue: issue
            ? { identifier: issue.identifier, title: issue.title, url: `https://linear.app/acme/issue/${issue.identifier}`, description: issue.description, updatedAt: '2026-12-01T00:00:00Z', state: { name: issue.state, type: 'unstarted' }, labels: { nodes: [] }, team: { key: 'ENG', name: 'Eng' }, creator: { name: 'Pat' }, comments: { nodes: [] } }
            : null
        }
      })
    if (q.includes('issue(id')) return reply(200, { data: { issue: issue ? { id: `id-${issue.identifier}`, state: { name: issue.state }, team: { id: 't1', states: teamStates } } : null } })
    return reply(200, { errors: [{ message: 'unknown query' }] })
  }

  const typesafe = (body: any): Response => {
    if (!state.typesafeUp) return reply(503, { detail: 'down' })
    const answers: Record<string, unknown> = {}
    for (const [id, question] of Object.entries<any>(body?.questions ?? {})) {
      answers[id] = question.type === 'score' ? { type: 'score', score: state.size } : { type: 'noul', noul: state.topicP }
    }
    return reply(200, { model: 'jev-1.0.0', answers, usage: { input_tokens: 1, output_tokens: 1 } })
  }

  const notionPage = (p: NotionPage) => ({
    object: 'page', id: dashed(p.id), url: `https://www.notion.so/${p.id}`, archived: false, last_edited_time: '2026-12-01T00:00:00.000Z',
    properties: { Name: { type: 'title', title: [{ plain_text: p.title }] }, Status: { type: 'status', status: { name: p.status } }, Owner: { type: 'people', people: [{ id: dashed(p.owner) }] } }
  })
  const notion = (method: string, path: string, body: any): Response => {
    const plain = (id: string) => id.replace(/-/g, '').toLowerCase()
    const db = /^\/v1\/databases\/([0-9a-f-]+)(\/query)?$/.exec(path)
    if (db && !db[2]) return reply(200, { title: [{ plain_text: 'Board' }], properties: { Name: { type: 'title' }, Status: { type: 'status' }, Owner: { type: 'people' } } })
    if (db && db[2]) return reply(200, { results: [...state.pages.values()].map(notionPage), has_more: false })
    const page = /^\/v1\/pages\/([0-9a-f-]+)$/.exec(path)
    if (page) {
      const p = state.pages.get(plain(page[1] as string))
      if (!p) return reply(404, { message: 'not found' })
      if (method === 'PATCH' && body?.properties?.Status?.status?.name) p.status = body.properties.Status.status.name
      return reply(200, notionPage(p))
    }
    if (path === '/v1/pages' && method === 'POST') {
      state.notionFollowUps.push(JSON.stringify(body))
      return reply(200, { id: dashed('f'.repeat(32)), url: 'https://www.notion.so/followup' })
    }
    const blocks = /^\/v1\/blocks\/([0-9a-f-]+)\/children/.exec(path)
    if (blocks) {
      const p = state.pages.get(plain(blocks[1] as string))
      if (method === 'PATCH') {
        p?.appended.push(JSON.stringify(body))
        return reply(200, { results: [] })
      }
      return reply(200, { results: [], has_more: false, next_cursor: null })
    }
    return reply(404, { message: `no fake for ${method} ${path}` })
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init)
    const method = (init?.method ?? 'GET').toUpperCase()
    const raw = init?.body ? String(init.body) : undefined
    let body: any
    try {
      body = raw ? JSON.parse(raw) : undefined
    } catch {
      body = raw
    }
    const headers = new Headers(init?.headers)
    requests.push({ method, url: url.href, path: `${url.pathname}${url.search}`, body })
    const auth = headers.get('authorization') ?? ''
    if (url.origin === GITHUB_API) return auth === `Bearer ${GH_TOKEN}` ? github(method, `${url.pathname}${url.search}`, body, headers.get('accept') ?? '') : reply(401, { message: 'Bad credentials' })
    if (url.origin === LINEAR_API) return auth.includes(LINEAR_KEY) ? linear(body) : reply(401, { errors: [{ message: 'auth' }] })
    if (url.origin === new URL(NOTION_API).origin) return auth === `Bearer ${NOTION_TOKEN}` ? notion(method, url.pathname, body) : reply(401, { message: 'unauthorized' })
    if (url.origin === TYPESAFE_API) return auth === `Bearer ${TYPESAFE_KEY}` ? typesafe(body) : reply(401, { detail: 'Invalid API key.' })
    return reply(404, { message: `no fake for ${url.href}` })
  }

  return {
    state,
    requests,
    fetch,
    tipOf,
    issue(identifier: string, title: string, extra: Partial<LinearIssue> = {}): LinearIssue {
      const made: LinearIssue = { identifier, title, description: '', state: 'Ready', comments: [], children: [], ...extra }
      state.issues.set(identifier, made)
      return made
    },
    page(id: string, title: string, extra: Partial<NotionPage> = {}): NotionPage {
      const made: NotionPage = { id, title, status: 'Ready', owner: NOTION_ME, appended: [], ...extra }
      state.pages.set(id, made)
      return made
    },
    pull(number?: number): FakePull {
      const p = number === undefined ? [...state.pulls.values()].at(-1) : state.pulls.get(number)
      if (!p) throw new Error(`no pull request ${number ?? '(none opened)'}`)
      return p
    },
    /** A person approves the pull request on its current head. */
    approve(p: FakePull, by = 'carol'): void {
      p.approvals.push({ sha: tipOf(p.head) as string, by })
    },
    merges: () => requests.filter((r) => r.method === 'PUT' && r.path.endsWith('/merge')),
    pullsOpened: () => requests.filter((r) => r.method === 'POST' && r.path === '/repos/acme/api/pulls')
  }
}

export type FakeWorld = ReturnType<typeof fakeWorld>
