import { describe, expect, it } from 'vitest'
import { GithubClient } from '../src/core/integrations/github'
import { LinearEditionClient, priorityRank } from '../src/core/integrations/linear-edition'
import { NotionEditionClient } from '../src/core/integrations/notion-edition'
import { AGENT_MARKER, GithubEditionApi } from '../src/core/integrations/github-edition'
import type { MergeInput } from '@autopilot/shared/merge-gate'

interface Call { method: string; url: string; body?: any }
function fake(answer: (call: Call) => unknown) {
  const calls: Call[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const call: Call = { method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(call)
    return new Response(JSON.stringify(answer(call)), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetch }
}

const KEY = 'lin_api_abcdefghijklmnop'
const linear = (fetch: typeof globalThis.fetch) => new LinearEditionClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.linear.app', teamKeys: [] }), token: async () => KEY, fetch })

describe('Linear edition client', () => {
  const issue = (over: Record<string, unknown>) => ({ identifier: 'ENG-1', title: 't', url: 'https://linear.app/x', description: 'd', priority: 0, updatedAt: '2026-01-01T00:00:00Z', state: { name: 'Ready' }, ...over })
  it('lists ready issues by state, most urgent first, and drops what does not match', async () => {
    const f = fake(() => ({ data: { viewer: { assignedIssues: { nodes: [issue({ identifier: 'ENG-1', priority: 0 }), issue({ identifier: 'ENG-2', priority: 2 }), issue({ identifier: 'ENG-3', priority: 1, updatedAt: '2026-02-01T00:00:00Z' }), issue({ identifier: 'ENG-4', state: { name: 'Backlog' } }), issue({ identifier: 'bad id' }), issue({ identifier: 'ENG-5', url: 'http://insecure' })] } } } }))
    const out = await linear(f.fetch).listReady(['Ready'], ['ENG'])
    expect(out.map((t) => t.ref.id)).toEqual(['ENG-3', 'ENG-2', 'ENG-1'])
    expect(f.calls[0]?.body.variables.filter).toEqual({ state: { name: { in: ['Ready'] } }, team: { key: { in: ['ENG'] } } })
    expect(f.calls[0]?.body.query).not.toContain('ENG')
    expect(priorityRank(0)).toBeGreaterThan(priorityRank(4))
  })
  it('refuses to list with no ready state', async () => {
    await expect(linear(fake(() => ({})).fetch).listReady([], [])).rejects.toThrow(/ready/)
  })
  it('moves an issue to the team state of that name, and says when there is none', async () => {
    const f = fake((call) => (call.body.query.includes('issueUpdate') ? { data: { issueUpdate: { success: true } } } : { data: { issue: { id: 'i1', state: { name: 'In Progress' }, team: { id: 't1', states: { nodes: [{ id: 's1', name: 'In Review' }] } } } } }))
    const l = linear(f.fetch)
    expect(await l.currentState('ENG-1')).toBe('In Progress')
    await l.moveTo('ENG-1', 'in review')
    expect(f.calls.at(-1)?.body.variables).toEqual({ id: 'i1', stateId: 's1' })
    await expect(l.moveTo('ENG-1', 'Shipped')).rejects.toThrow(/no state called/)
    await expect(l.moveTo('nope', 'x')).rejects.toThrow(/valid Linear/)
  })
  it('creates a follow-up in a team by its key, with no parent, for a task from another tool (ADR-0136)', async () => {
    const f = fake((call) => (call.body.query.includes('issueCreate') ? { data: { issueCreate: { success: true, issue: { identifier: 'ENG-9', url: 'https://linear.app/x/9' } } } } : { data: { teams: { nodes: [{ id: 't7' }] } } }))
    expect(await linear(f.fetch).createInTeam('eng', 'Cover the edge case', 'body')).toEqual({ identifier: 'ENG-9', url: 'https://linear.app/x/9' })
    expect(f.calls[0]?.body.variables).toEqual({ key: 'ENG' })
    expect(f.calls.at(-1)?.body.variables).toEqual({ teamId: 't7', title: 'Cover the edge case', description: 'body' })
    await expect(linear(fake(() => ({ data: { teams: { nodes: [] } } })).fetch).createInTeam('OPS', 't', 'b')).rejects.toThrow(/no team/)
    await expect(linear(f.fetch).createInTeam('a b"', 't', 'b')).rejects.toThrow(/team key/)
    const scoped = new LinearEditionClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.linear.app', teamKeys: ['OPS'] }), token: async () => KEY, fetch: f.fetch })
    await expect(scoped.createInTeam('ENG', 't', 'b')).rejects.toThrow(/not one of the Linear teams/)
  })
  it('creates a follow-up as a sub-issue of the original', async () => {
    const f = fake((call) => (call.body.query.includes('issueCreate') ? { data: { issueCreate: { success: true, issue: { identifier: 'ENG-9', url: 'https://linear.app/x/9' } } } } : { data: { issue: { id: 'i1', state: { name: 'x' }, team: { id: 't1', states: { nodes: [] } } } } }))
    const out = await linear(f.fetch).createFollowUp('ENG-1', 'Cover the edge case', 'body')
    expect(out).toEqual({ identifier: 'ENG-9', url: 'https://linear.app/x/9' })
    expect(f.calls.at(-1)?.body.variables).toMatchObject({ teamId: 't1', parentId: 'i1', title: 'Cover the edge case' })
  })
})

const NOTION_TOKEN = 'secret_abcdefghijklmnop'
const PAGE = 'a'.repeat(32)
const notion = (fetch: typeof globalThis.fetch) => new NotionEditionClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.notion.com/v1', databaseId: 'b'.repeat(32), parentPageId: undefined }), token: async () => NOTION_TOKEN, fetch })

describe('Notion edition client', () => {
  it('reads and sets a status property, refusing a property that is not one', async () => {
    const f = fake(() => ({ properties: { Status: { type: 'status', status: { name: 'Ready' } }, Name: { type: 'title' } } }))
    const n = notion(f.fetch)
    expect(await n.currentStatus(PAGE, 'Status')).toBe('Ready')
    await expect(n.currentStatus(PAGE, 'Name')).rejects.toThrow(/status or select/)
    await n.setStatus(PAGE, 'Status', 'In progress')
    const patch = f.calls.at(-1)
    expect(patch?.method).toBe('PATCH')
    expect(patch?.body).toEqual({ properties: { Status: { status: { name: 'In progress' } } } })
  })
  it('creates a follow-up in the board using its title property', async () => {
    const f = fake((call) => (call.method === 'POST' ? { url: 'https://www.notion.so/x' } : { properties: { Task: { type: 'title' }, Status: { type: 'status' } } }))
    expect(await notion(f.fetch).createFollowUp('More work', 'details')).toBe('https://www.notion.so/x')
    const post = f.calls.at(-1)
    expect(post?.body.parent).toHaveProperty('database_id')
    expect(Object.keys(post?.body.properties)).toEqual(['Task'])
  })
})

const github = (fetch: typeof globalThis.fetch) => new GithubEditionApi(new GithubClient({ settings: async () => ({ enabled: true, apiUrl: 'https://api.github.com', auth: 'token', owners: [] }), storedToken: async () => 'ghp_abcdefghijklmnopqrstuvwxyz', fetch }))
const HEAD = 'c'.repeat(40)
const person = { login: 'dana', __typename: 'User' }
const prData = (over: Record<string, unknown> = {}) => ({ data: { repository: { pullRequest: { isDraft: false, mergeable: 'MERGEABLE', baseRefName: 'develop', headRefOid: HEAD, reviewThreads: { nodes: [{ id: 'T1', isResolved: true, comments: { nodes: [{ id: 'C1', body: 'rename this', author: person }] } }] }, latestReviews: { nodes: [{ id: 'R1', state: 'APPROVED', body: '', commit: { oid: HEAD }, author: person }] }, comments: { nodes: [{ id: 'C2', body: `${AGENT_MARKER} status`, author: person }, { id: 'C3', body: 'thanks bot', author: { login: 'ci', __typename: 'Bot' } }] }, ...over } } } })

describe('GitHub edition API', () => {
  it('reads review state: a person approving the head commit, threads, and only human text', async () => {
    const f = fake(() => prData())
    const state = await github(f.fetch).reviewState('acme/api', 5)
    expect(state).toMatchObject({ baseBranch: 'develop', headSha: HEAD, draft: false, mergeable: 'clean', humanApproved: true, changesRequested: false, threads: [{ id: 'T1', resolved: true }] })
    expect(state.texts).toEqual([{ id: 'C1', text: 'rename this' }])
    expect(f.calls[0]?.url).toBe('https://api.github.com/graphql')
    expect(f.calls[0]?.body.variables).toEqual({ owner: 'acme', name: 'api', number: 5 })
  })
  it('does not count an approval of an older commit, a bot, or a change request', async () => {
    const old = await github(fake(() => prData({ latestReviews: { nodes: [{ id: 'R', state: 'APPROVED', body: '', commit: { oid: 'd'.repeat(40) }, author: person }] } })).fetch).reviewState('acme/api', 5)
    expect(old.humanApproved).toBe(false)
    const bot = await github(fake(() => prData({ latestReviews: { nodes: [{ id: 'R', state: 'APPROVED', body: '', commit: { oid: HEAD }, author: { login: 'bot', __typename: 'Bot' } }] } })).fetch).reviewState('acme/api', 5)
    expect(bot.humanApproved).toBe(false)
    const changes = await github(fake(() => prData({ latestReviews: { nodes: [{ id: 'R', state: 'CHANGES_REQUESTED', body: 'no', commit: { oid: HEAD }, author: person }] } })).fetch).reviewState('acme/api', 5)
    expect(changes.changesRequested).toBe(true)
  })
  const cfg = { integrationBranch: 'develop', prodBranches: ['main'] }
  const ok: MergeInput = { baseBranch: 'develop', draft: false, checks: 'success', humanApproved: true, changesRequested: false, mergeable: 'clean', threads: [], comments: [] }
  it('merges only through the gate, sending the head commit', async () => {
    const f = fake(() => ({ merged: true, sha: 'e'.repeat(40) }))
    const api = github(f.fetch)
    expect(await api.mergeIfAllowed('acme/api', 5, ok, cfg, HEAD)).toEqual({ merged: true, sha: 'e'.repeat(40) })
    expect(f.calls[0]).toMatchObject({ method: 'PUT', url: 'https://api.github.com/repos/acme/api/pulls/5/merge', body: { sha: HEAD, merge_method: 'squash' } })
  })
  it('never calls GitHub when the gate says no, or the target is production', async () => {
    const f = fake(() => ({ merged: true }))
    const api = github(f.fetch)
    await expect(api.mergeIfAllowed('acme/api', 5, { ...ok, humanApproved: false }, cfg, HEAD)).rejects.toThrow(/Not merging/)
    await expect(api.mergeIfAllowed('acme/api', 5, { ...ok, baseBranch: 'main' }, cfg, HEAD)).rejects.toThrow(/production/)
    await expect(api.mergeIfAllowed('acme/api', 5, ok, cfg, 'not-a-sha')).rejects.toThrow(/commit/)
    expect(f.calls).toHaveLength(0)
  })
  it('asks for reviewers with validated names, and reads deployments and releases', async () => {
    const f = fake((call) => (call.url.includes('/statuses') ? [{ state: 'success' }] : call.url.includes('/deployments') ? [{ id: 1, sha: HEAD, environment: 'Production' }] : call.url.includes('/releases') ? [{ tag_name: 'v1.2.0' }] : {}))
    const api = github(f.fetch)
    await api.requestReviewers('acme/api', 5, { users: ['dana', 'bad name!'], teams: ['core'] })
    expect(f.calls[0]?.body).toEqual({ reviewers: ['dana'], team_reviewers: ['core'] })
    expect(await api.liveDeployment('acme/api', 'Production')).toEqual({ sha: HEAD })
    expect(await api.latestRelease('acme/api')).toEqual({ tag: 'v1.2.0' })
    expect(await api.promotionOptions('acme/api')).toEqual({ deploymentEnvironments: ['Production'], hasReleases: true })
    await expect(api.reviewState('not a repo', 1)).rejects.toThrow(/repository name/)
  })
})
