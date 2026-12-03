import { execFile } from 'node:child_process'
import type { GithubSettings, WorkItem, WorkItemDetail, WorkItemRef, WorkReason } from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { childEnv, findExecutable } from '../providers/executable'
import { renderWorkText } from './describe'
import { ApiHttp, validateApiUrl } from './net'

/**
 * GitHub over its REST API. The renderer never sees a token; this module gets one per call, either from the
 * keychain-backed secret store or (auth: 'gh') straight from the GitHub CLI, which keeps its own login.
 * Every payload is untrusted: it is parsed with a schema and malformed entries are dropped, never trusted.
 */

const DIFF_LIMIT = 200 * 1024
const SEARCH_PAGE = 50

type GithubRef = Extract<WorkItemRef, { source: 'github' }>

export interface GithubDeps {
  settings(): Promise<GithubSettings>
  /** The stored token (auth: 'token'). Undefined when none is saved. */
  storedToken(): Promise<string | undefined>
  /** Absolute path of the `gh` executable (tests inject a fake); default: look it up. */
  ghPath?: string
  fetch?: typeof fetch
}

/* ------------------------------- credentials ------------------------------ */

/** The host name `gh` knows the account under: api.github.com → github.com, `https://ghe.corp/api/v3` → ghe.corp. */
export function ghHostFor(apiUrl: string): string {
  const host = new URL(apiUrl).hostname
  return host === 'api.github.com' ? 'github.com' : host
}

/** Ask the GitHub CLI for its current token. Nothing is stored: the token lives only for the duration of the call. */
export async function ghCliToken(apiUrl: string, ghPath?: string): Promise<string> {
  const host = ghHostFor(apiUrl)
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host)) throw new AppError('The GitHub host name is not valid.', 'invalid')
  const exe = ghPath ?? findExecutable('gh')
  if (!exe) throw new AppError('The GitHub CLI (gh) was not found. Install it and run `gh auth login`, or switch to a personal access token.', 'config')
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      ['auth', 'token', '--hostname', host],
      { timeout: 10_000, maxBuffer: 64 * 1024, encoding: 'utf8', env: { ...childEnv(), GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, windowsHide: true },
      (error, stdout) => {
        const token = stdout.trim()
        if (error || !/^\S{8,400}$/.test(token))
          return reject(new AppError(`The GitHub CLI has no login for ${host}. Run \`gh auth login --hostname ${host}\`, or switch to a personal access token.`, 'auth'))
        resolve(token)
      }
    )
  })
}

/* --------------------------------- schemas -------------------------------- */

const User = z.object({ login: z.string() }).nullish()
const Labels = z.array(z.union([z.object({ name: z.string() }), z.string()])).default([])
const labelNames = (labels: z.infer<typeof Labels>): string[] => labels.map((l) => (typeof l === 'string' ? l : l.name))

const SearchItem = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  repository_url: z.string(),
  labels: Labels,
  user: User,
  updated_at: z.string(),
  pull_request: z.object({ merged_at: z.string().nullish() }).optional()
})

const Issue = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  body: z.string().nullish(),
  labels: Labels,
  user: User,
  updated_at: z.string(),
  pull_request: z.unknown().optional()
})

const Pull = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  merged: z.boolean().optional(),
  draft: z.boolean().optional(),
  body: z.string().nullish(),
  labels: Labels,
  user: User,
  updated_at: z.string(),
  changed_files: z.number().int().nonnegative().default(0),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  base: z.object({ ref: z.string() }),
  head: z.object({ ref: z.string(), sha: z.string() })
})

const Comments = z.array(z.object({ user: User, created_at: z.string(), body: z.string().nullish() }))
const CheckRuns = z.object({ check_runs: z.array(z.object({ status: z.string(), conclusion: z.string().nullish() })) })
const CombinedStatus = z.object({ state: z.string(), total_count: z.number().optional() })

/* ---------------------------------- helpers -------------------------------- */

function safeUrl(text: string): string | null {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

const time = (iso: string): number => {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

const REPO_FROM_URL = /\/repos\/([A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+)$/

/** Roll check runs (and the older combined status) into one word. */
export function rollupChecks(runs: { status: string; conclusion?: string | null }[], combined?: string): 'success' | 'failure' | 'pending' | 'none' {
  const BAD = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])
  if (runs.some((r) => r.status === 'completed' && r.conclusion && BAD.has(r.conclusion))) return 'failure'
  if (runs.some((r) => r.status !== 'completed')) return 'pending'
  if (runs.length > 0) return 'success'
  if (combined === 'failure' || combined === 'error') return 'failure'
  if (combined === 'pending') return 'pending'
  if (combined === 'success') return 'success'
  return 'none'
}

const SEARCHES: { reason: WorkReason; q: string; perPage: number }[] = [
  { reason: 'review-requested', q: 'is:open is:pr review-requested:@me archived:false', perPage: SEARCH_PAGE },
  { reason: 'assigned', q: 'is:open assignee:@me archived:false', perPage: SEARCH_PAGE },
  { reason: 'authored', q: 'is:open is:pr author:@me archived:false', perPage: SEARCH_PAGE },
  { reason: 'mentioned', q: 'is:open mentions:@me -author:@me -assignee:@me archived:false', perPage: 20 }
]

export class GithubClient {
  constructor(private readonly deps: GithubDeps) {}

  private async http(): Promise<{ http: ApiHttp; settings: GithubSettings; tokenRef: { value: string } }> {
    const settings = await this.deps.settings()
    const base = validateApiUrl(settings.apiUrl, 'The GitHub API URL')
    const tokenRef = { value: '' }
    // One lookup per operation, so `gh` is not spawned for every request of a multi-request call.
    let lookup: Promise<string | undefined> | undefined
    const http = new ApiHttp({
      base,
      service: 'GitHub',
      fetch: this.deps.fetch,
      secrets: () => [tokenRef.value],
      headers: async () => {
        lookup ??= settings.auth === 'gh' ? ghCliToken(base, this.deps.ghPath) : this.deps.storedToken()
        const token = await lookup
        if (!token) throw new AppError('No GitHub token is saved. Add one in Settings → Integrations.', 'config')
        tokenRef.value = token
        return {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        }
      }
    })
    return { http, settings, tokenRef }
  }

  /** The host-pinned HTTP layer (one configured host, size caps, token scrubbing) for features that read repository contents, such as skill import. */
  async apiHttp(): Promise<ApiHttp> {
    return (await this.http()).http
  }

  /** Who the credential belongs to, plus warnings about how broad it is. */
  async whoami(): Promise<{ account: string; warnings: string[] }> {
    const { http, settings } = await this.http()
    const response = await http.ok({ path: '/user' })
    let login = ''
    try {
      login = z.object({ login: z.string() }).parse(JSON.parse(response.text)).login
    } catch {
      throw new AppError('GitHub answered, but not like the GitHub API. Check the API URL in Settings → Integrations.', 'bad-request')
    }
    const scopesHeader = response.headers.get('x-oauth-scopes')
    const warnings: string[] = []
    if (scopesHeader !== null) {
      const scopes = scopesHeader.split(',').map((s) => s.trim()).filter(Boolean)
      const broad = scopes.filter((s) => /^(repo|admin:.*|delete_repo|workflow|write:packages|site_admin)$/.test(s))
      if (settings.auth === 'gh')
        warnings.push(`The GitHub CLI login is used as is (scopes: ${scopes.join(', ') || 'none'}). A fine-grained token limited to Issues and Pull requests is safer.`)
      else
        warnings.push(
          `This is a classic token${broad.length ? ` with broad scopes (${broad.join(', ')})` : ''}. Classic tokens cannot be limited to chosen repositories; prefer a fine-grained token with only Issues and Pull requests.`
        )
    }
    return { account: login, warnings }
  }

  async listWork(): Promise<WorkItem[]> {
    const { http, settings } = await this.http()
    const owners = new Set(settings.owners.map((o) => o.toLowerCase()))
    const results = await Promise.all(
      SEARCHES.map(async ({ reason, q, perPage }) => {
        const json = (await http.json({ path: `/search/issues?q=${encodeURIComponent(q)}&per_page=${perPage}&sort=updated&order=desc` })) as { items?: unknown }
        return { reason, items: Array.isArray(json.items) ? json.items : [] }
      })
    )
    const byKey = new Map<string, WorkItem>()
    for (const { reason, items } of results) {
      for (const raw of items) {
        const parsed = SearchItem.safeParse(raw)
        if (!parsed.success) continue
        const item = parsed.data
        const repo = REPO_FROM_URL.exec(new URL(item.repository_url, 'https://x').pathname)?.[1]
        const url = safeUrl(item.html_url)
        if (!repo || !url) continue
        if (owners.size > 0 && !owners.has((repo.split('/')[0] as string).toLowerCase())) continue
        const kind = item.pull_request ? 'pr' : 'issue'
        const key = `${repo}#${item.number}`
        const existing = byKey.get(key)
        if (existing) {
          if (!existing.reasons.includes(reason)) existing.reasons.push(reason)
          continue
        }
        byKey.set(key, {
          ref: { source: 'github', repo, number: item.number, kind },
          title: item.title,
          url,
          state: item.pull_request?.merged_at ? 'merged' : item.state,
          reasons: [reason],
          labels: labelNames(item.labels),
          ...(item.user?.login ? { author: item.user.login } : {}),
          container: repo,
          ...(item.draft !== undefined ? { draft: item.draft } : {}),
          updatedAt: time(item.updated_at)
        })
      }
    }
    return [...byKey.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getItem(ref: GithubRef): Promise<WorkItemDetail> {
    const { http } = await this.http()
    const [owner, name] = ref.repo.split('/') as [string, string]
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`

    const fetchComments = async () => {
      const raw = await http.json({ path: `${repoPath}/issues/${ref.number}/comments?per_page=${30}` }).catch(() => [])
      const parsed = Comments.safeParse(raw)
      return parsed.success
        ? parsed.data.map((c) => ({ author: c.user?.login ?? 'unknown', createdAt: time(c.created_at), body: c.body ?? '' }))
        : []
    }

    let pullRaw: unknown
    let issueRaw: unknown
    if (ref.kind === 'pr') {
      pullRaw = await http.json({ path: `${repoPath}/pulls/${ref.number}` })
    } else {
      issueRaw = await http.json({ path: `${repoPath}/issues/${ref.number}` })
      // A link that says "issues" can point at a pull request; GitHub serves both under /issues.
      if ((issueRaw as { pull_request?: unknown }).pull_request) pullRaw = await http.json({ path: `${repoPath}/pulls/${ref.number}` })
    }

    if (pullRaw !== undefined) {
      const pull = Pull.safeParse(pullRaw)
      if (!pull.success) throw new AppError('GitHub returned a pull request in a shape AI Factory does not understand.', 'bad-request')
      const p = pull.data
      const url = safeUrl(p.html_url)
      if (!url) throw new AppError('GitHub returned an invalid link for this pull request.', 'bad-request')
      const [diffResponse, comments, ci] = await Promise.all([
        http.send({ path: `${repoPath}/pulls/${ref.number}`, headers: { Accept: 'application/vnd.github.v3.diff' }, maxBytes: DIFF_LIMIT }),
        fetchComments(),
        this.ci(http, repoPath, p.head.sha)
      ])
      const diff = diffResponse.ok ? diffResponse.text : ''
      const item: WorkItem = {
        ref: { source: 'github', repo: ref.repo, number: ref.number, kind: 'pr' },
        title: p.title,
        url,
        state: p.merged ? 'merged' : p.state,
        reasons: [],
        labels: labelNames(p.labels),
        ...(p.user?.login ? { author: p.user.login } : {}),
        container: ref.repo,
        ...(p.draft !== undefined ? { draft: p.draft } : {}),
        updatedAt: time(p.updated_at)
      }
      const detail = {
        item,
        body: p.body ?? '',
        comments,
        pr: {
          base: p.base.ref,
          head: p.head.ref,
          changedFiles: p.changed_files,
          additions: p.additions,
          deletions: p.deletions,
          ci,
          diff,
          diffTruncated: diffResponse.truncated
        }
      }
      return { ...detail, ...renderWorkText(detail) }
    }

    const issue = Issue.safeParse(issueRaw)
    if (!issue.success) throw new AppError('GitHub returned an issue in a shape AI Factory does not understand.', 'bad-request')
    const i = issue.data
    const url = safeUrl(i.html_url)
    if (!url) throw new AppError('GitHub returned an invalid link for this issue.', 'bad-request')
    const detail = {
      item: {
        ref: { source: 'github' as const, repo: ref.repo, number: ref.number, kind: 'issue' as const },
        title: i.title,
        url,
        state: i.state,
        reasons: [],
        labels: labelNames(i.labels),
        ...(i.user?.login ? { author: i.user.login } : {}),
        container: ref.repo,
        updatedAt: time(i.updated_at)
      },
      body: i.body ?? '',
      comments: await fetchComments()
    }
    return { ...detail, ...renderWorkText(detail) }
  }

  private async ci(http: ApiHttp, repoPath: string, sha: string): Promise<'success' | 'failure' | 'pending' | 'none'> {
    if (!/^[0-9a-fA-F]{7,64}$/.test(sha)) return 'none'
    try {
      const runs = CheckRuns.safeParse(await http.json({ path: `${repoPath}/commits/${sha}/check-runs?per_page=100` }))
      const rolled = rollupChecks(runs.success ? runs.data.check_runs : [])
      if (rolled !== 'none') return rolled
      const status = CombinedStatus.safeParse(await http.json({ path: `${repoPath}/commits/${sha}/status` }))
      return status.success && (status.data.total_count ?? 1) > 0 ? rollupChecks([], status.data.state) : 'none'
    } catch {
      return 'none' // checks are a nicety; never fail the whole item over them
    }
  }

  /** Posts a comment on an issue or pull request (GitHub serves both under /issues). Returns the comment's link. */
  async postComment(repo: string, number: number, body: string): Promise<string | undefined> {
    const { http } = await this.http()
    const [owner, name] = repo.split('/') as [string, string]
    const json = (await http.json({
      method: 'POST',
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments`,
      json: { body }
    })) as { html_url?: unknown }
    return typeof json.html_url === 'string' ? (safeUrl(json.html_url) ?? undefined) : undefined
  }
}
