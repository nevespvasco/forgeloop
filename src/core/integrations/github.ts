import { execFile } from 'node:child_process'
import type { GithubSettings, WorkItem, WorkItemDetail, WorkItemRef, WorkReason } from '@shared/domain'
import { REPO_PATTERN } from '@shared/ci-helpers'
import { HeadShaSchema, PrRefSchema, summariseChecks, type CheckRun, type PrRef, type PrStatus } from '@shared/ci'
import { parseAiSection } from '@shared/pr-description'
import { z } from 'zod'
import { AppError } from '../errors'
import { childEnv, findExecutable } from '../providers/executable'
import { LOG_DOWNLOAD_BYTES, failedChecks, type FailedCheckLog } from './ci-logs'
import type { StatusFetch } from './ci-watch'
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
  /**
   * Hosts job logs may be downloaded from besides the API host itself. Default: GitHub's log storage
   * (`*.githubusercontent.com`, `*.blob.core.windows.net`). Tests inject their own.
   */
  logHostAllowed?: (target: URL, api: URL) => boolean
}

const defaultLogHost = (target: URL, api: URL): boolean =>
  target.origin === api.origin || /(^|\.)githubusercontent\.com$/i.test(target.hostname) || /(^|\.)blob\.core\.windows\.net$/i.test(target.hostname)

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
const CheckRuns = z.object({
  check_runs: z.array(
    z.object({
      id: z.number().int().nonnegative().optional(),
      name: z.string().optional(),
      status: z.string(),
      conclusion: z.string().nullish(),
      details_url: z.string().nullish()
    })
  )
})
const LegacyStatuses = z.object({ statuses: z.array(z.object({ context: z.string(), state: z.string(), target_url: z.string().nullish() })).default([]) })
const PullState = z.object({
  state: z.string(),
  merged: z.boolean().optional(),
  draft: z.boolean().optional(),
  body: z.string().nullish(),
  html_url: z.string().optional(),
  base: z.object({ ref: z.string() }),
  head: z.object({ ref: z.string(), sha: z.string(), repo: z.object({ full_name: z.string() }).nullish() })
})
const CreatedPull = z.object({ number: z.number().int().positive().max(2_000_000_000), html_url: z.string() })
const OpenPulls = z.array(z.object({ number: z.number().int().positive().max(2_000_000_000), html_url: z.string(), head: z.object({ ref: z.string() }) }))
const RepoInfo = z.object({ default_branch: z.string().min(1).max(200) })
const CheckRunOutput = z.object({ output: z.object({ title: z.string().nullish(), summary: z.string().nullish(), text: z.string().nullish() }).nullish() })
const CombinedStatus = z.object({ state: z.string(), total_count: z.number().optional() })

/* ---------------------------------- helpers -------------------------------- */

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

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

const KNOWN_CONCLUSIONS = new Set(['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure'])

/** GitHub's check run payload → ours. Unknown states become "waiting for a person", never "green". */
export function toCheckRuns(runs: z.infer<typeof CheckRuns>['check_runs']): CheckRun[] {
  return runs.slice(0, 200).map((r) => {
    const status = r.status === 'completed' ? 'completed' : r.status === 'in_progress' ? 'in_progress' : 'queued'
    const conclusion = status !== 'completed' ? null : r.conclusion && KNOWN_CONCLUSIONS.has(r.conclusion) ? (r.conclusion as CheckRun['conclusion']) : 'action_required'
    const details = r.details_url ? safeUrl(r.details_url) : null
    return {
      ...(r.id !== undefined ? { id: r.id } : {}),
      name: (r.name ?? 'check').slice(0, 300),
      status,
      conclusion,
      ...(details ? { detailsUrl: details.slice(0, 2000) } : {})
    }
  })
}

/** Older CI systems report commit statuses instead of check runs. */
function statusesToChecks(raw: z.infer<typeof LegacyStatuses>['statuses']): CheckRun[] {
  return raw.slice(0, 200).map((s) => {
    const details = s.target_url ? safeUrl(s.target_url) : null
    const done = s.state === 'success' || s.state === 'failure' || s.state === 'error'
    return {
      name: s.context.slice(0, 300),
      status: done ? ('completed' as const) : ('in_progress' as const),
      conclusion: s.state === 'success' ? ('success' as const) : s.state === 'failure' || s.state === 'error' ? ('failure' as const) : null,
      ...(details ? { detailsUrl: details.slice(0, 2000) } : {})
    }
  })
}

/** The opaque ETag handed to the poller: what the last two answers were tagged with, and for which commit. */
interface StatusTags {
  pr?: string
  sha?: string
  checks?: string
}
const readTags = (etag: string | undefined): StatusTags => {
  try {
    const parsed = etag ? (JSON.parse(etag) as StatusTags) : {}
    return { pr: typeof parsed.pr === 'string' ? parsed.pr : undefined, sha: typeof parsed.sha === 'string' ? parsed.sha : undefined, checks: typeof parsed.checks === 'string' ? parsed.checks : undefined }
  } catch {
    return {}
  }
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
      if (!pull.success) throw new AppError('GitHub returned a pull request in a shape Forgeloop does not understand.', 'bad-request')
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
          ci: ci.ci,
          ...(HeadShaSchema.safeParse(p.head.sha).success ? { headSha: p.head.sha } : {}),
          ...(ci.checks ? { checks: ci.checks } : {}),
          diff,
          diffTruncated: diffResponse.truncated
        }
      }
      return { ...detail, ...renderWorkText(detail) }
    }

    const issue = Issue.safeParse(issueRaw)
    if (!issue.success) throw new AppError('GitHub returned an issue in a shape Forgeloop does not understand.', 'bad-request')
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

  private async ci(http: ApiHttp, repoPath: string, sha: string): Promise<{ ci: 'success' | 'failure' | 'pending' | 'none'; checks?: CheckRun[] }> {
    if (!/^[0-9a-fA-F]{7,64}$/.test(sha)) return { ci: 'none' }
    try {
      const runs = CheckRuns.safeParse(await http.json({ path: `${repoPath}/commits/${sha}/check-runs?per_page=100` }))
      const rolled = rollupChecks(runs.success ? runs.data.check_runs : [])
      const checks = runs.success ? toCheckRuns(runs.data.check_runs) : undefined
      if (rolled !== 'none') return { ci: rolled, ...(checks ? { checks } : {}) }
      const status = CombinedStatus.safeParse(await http.json({ path: `${repoPath}/commits/${sha}/status` }))
      return { ci: status.success && (status.data.total_count ?? 1) > 0 ? rollupChecks([], status.data.state) : 'none' }
    } catch {
      return { ci: 'none' } // checks are a nicety; never fail the whole item over them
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

  /** Opens a new issue and returns its link (ADR-0084). The title and body are whatever the caller already previewed. */
  async createIssue(repo: string, issue: { title: string; body: string }): Promise<string | undefined> {
    const { http } = await this.http()
    const [owner, name] = repo.split('/') as [string, string]
    const json = (await http.json({
      method: 'POST',
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`,
      json: { title: issue.title, body: issue.body }
    })) as { html_url?: unknown }
    return typeof json.html_url === 'string' ? (safeUrl(json.html_url) ?? undefined) : undefined
  }

  /* ------------------------- pull request checks (CI) ------------------------ */

  private repoPath(repo: string): string {
    const [owner, name] = repo.split('/') as [string, string]
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  }

  /**
   * One poll: the pull request, then the check runs of its head commit, both as conditional requests. A 304 on both
   * (the common case) costs no rate limit and returns `notModified`. `previous` is what the poller remembers.
   */
  async getPrStatus(rawRef: PrRef, previous?: { etag?: string; status?: PrStatus }): Promise<StatusFetch> {
    const parsed = PrRefSchema.safeParse(rawRef)
    if (!parsed.success) throw new AppError('That is not a valid pull request.', 'invalid')
    const ref = parsed.data
    const { http } = await this.http()
    const repoPath = this.repoPath(ref.repo)
    const tags = readTags(previous?.etag)
    const cached = previous?.status && tags.pr && tags.sha === previous.status.headSha ? previous.status : undefined

    const prRes = await http.send({ path: `${repoPath}/pulls/${ref.number}`, ...(cached ? { headers: { 'If-None-Match': tags.pr as string } } : {}) })
    let pull: z.infer<typeof PullState> | undefined
    if (prRes.status !== 304 || !cached) {
      if (!prRes.ok) throw http.failure(prRes)
      const body = PullState.safeParse(safeJson(prRes.text))
      if (!body.success || !HeadShaSchema.safeParse(body.data.head.sha).success)
        throw new AppError('GitHub returned a pull request in a shape Forgeloop does not understand.', 'bad-request')
      pull = body.data
    }
    const sha = pull?.head.sha ?? (cached as PrStatus).headSha
    const sameCommit = tags.sha === sha
    const prTag = prRes.headers.get('etag') ?? (prRes.status === 304 ? tags.pr : undefined)

    const checksRes = await http.send({
      path: `${repoPath}/commits/${sha}/check-runs?per_page=100`,
      ...(sameCommit && tags.checks ? { headers: { 'If-None-Match': tags.checks } } : {})
    })
    let checks: CheckRun[]
    if (checksRes.status === 304 && cached && sameCommit) {
      if (!pull) return { notModified: true }
      checks = cached.checks
    } else {
      if (!checksRes.ok) throw http.failure(checksRes)
      const runs = CheckRuns.safeParse(safeJson(checksRes.text))
      checks = runs.success ? toCheckRuns(runs.data.check_runs) : []
      if (checks.length === 0) {
        // Not every CI reports check runs: fall back to commit statuses.
        const legacy = await http.send({ path: `${repoPath}/commits/${sha}/status` })
        const parsedLegacy = legacy.ok ? LegacyStatuses.safeParse(safeJson(legacy.text)) : undefined
        if (parsedLegacy?.success) checks = statusesToChecks(parsedLegacy.data.statuses)
      }
    }

    const base = pull
      ? (() => {
          const section = parseAiSection(pull.body ?? '')
          return {
            state: pull.merged ? ('merged' as const) : pull.state === 'closed' ? ('closed' as const) : ('open' as const),
            draft: pull.draft ?? false,
            headRef: pull.head.ref.slice(0, 250),
            headRepo: pull.head.repo?.full_name && /^[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/.test(pull.head.repo.full_name) ? pull.head.repo.full_name : ref.repo,
            baseRef: pull.base.ref.slice(0, 250),
            hasAiSection: section.kind === 'ok',
            ...(section.kind === 'ok' && section.sha && HeadShaSchema.safeParse(section.sha).success ? { descriptionSha: section.sha } : {})
          }
        })()
      : (() => {
          const c = cached as PrStatus
          return { state: c.state, draft: c.draft, headRef: c.headRef, headRepo: c.headRepo, baseRef: c.baseRef, hasAiSection: c.hasAiSection, ...(c.descriptionSha ? { descriptionSha: c.descriptionSha } : {}) }
        })()

    const status: PrStatus = { ref, ...base, headSha: sha, ci: summariseChecks(checks), checks, fetchedAt: Date.now() }
    const etag = JSON.stringify({ pr: prTag, sha, checks: checksRes.headers.get('etag') ?? undefined } satisfies StatusTags)
    return { notModified: false, status, etag }
  }

  /** The description as it is now, and the commit it sits on. Fetched fresh for every preview and every write. */
  async getPrBody(rawRef: PrRef): Promise<{ body: string; headSha: string; state: PrStatus['state'] }> {
    const ref = PrRefSchema.parse(rawRef)
    const { http } = await this.http()
    const parsed = PullState.safeParse(await http.json({ path: `${this.repoPath(ref.repo)}/pulls/${ref.number}` }))
    if (!parsed.success || !HeadShaSchema.safeParse(parsed.data.head.sha).success)
      throw new AppError('GitHub returned a pull request in a shape Forgeloop does not understand.', 'bad-request')
    const p = parsed.data
    return { body: p.body ?? '', headSha: p.head.sha, state: p.merged ? 'merged' : p.state === 'closed' ? 'closed' : 'open' }
  }

  /** Replaces the description. Returns the pull request's link. Callers have already merged only the AI section into it. */
  async setPrBody(rawRef: PrRef, body: string): Promise<string | undefined> {
    const ref = PrRefSchema.parse(rawRef)
    const { http } = await this.http()
    const json = (await http.json({ method: 'PATCH', path: `${this.repoPath(ref.repo)}/pulls/${ref.number}`, json: { body } })) as { html_url?: unknown }
    return typeof json.html_url === 'string' ? (safeUrl(json.html_url) ?? undefined) : undefined
  }

  /* ------------------------- opening a pull request (ADR-0033) ------------------------ */

  private checkedRepoPath(repo: string): string {
    if (!REPO_PATTERN.test(repo)) throw new AppError('That is not a valid repository name.', 'invalid')
    return this.repoPath(repo)
  }

  /** The branch pull requests target when nothing else was chosen. */
  async defaultBranch(repo: string): Promise<string> {
    const { http } = await this.http()
    const parsed = RepoInfo.safeParse(await http.json({ path: this.checkedRepoPath(repo) }))
    if (!parsed.success) throw new AppError('GitHub returned a repository in a shape Forgeloop does not understand.', 'bad-request')
    return parsed.data.default_branch
  }

  /** The open pull request whose head is `branch` in the same repository, if there is one. */
  async findOpenPr(repo: string, branch: string): Promise<{ number: number; url: string } | undefined> {
    const { http } = await this.http()
    const owner = repo.split('/')[0] as string
    const path = `${this.checkedRepoPath(repo)}/pulls?state=open&per_page=5&head=${encodeURIComponent(`${owner}:${branch}`)}`
    const parsed = OpenPulls.safeParse(await http.json({ path }))
    if (!parsed.success) throw new AppError('GitHub returned pull requests in a shape Forgeloop does not understand.', 'bad-request')
    const found = parsed.data.find((p) => p.head.ref === branch)
    const url = found ? safeUrl(found.html_url) : null
    return found && url ? { number: found.number, url } : undefined
  }

  /** Opens a pull request. The branch must already be pushed. Callers have previewed and confirmed everything in `input`. */
  async createPullRequest(repo: string, input: { title: string; head: string; base: string; body: string; draft: boolean }): Promise<{ number: number; url: string }> {
    const { http } = await this.http()
    const parsed = CreatedPull.safeParse(
      await http.json({
        method: 'POST',
        path: `${this.checkedRepoPath(repo)}/pulls`,
        json: { title: input.title, head: input.head, base: input.base, body: input.body, draft: input.draft }
      })
    )
    const url = parsed.success ? safeUrl(parsed.data.html_url) : null
    if (!parsed.success || !url) throw new AppError('GitHub opened the pull request but answered in a shape Forgeloop does not understand.', 'bad-request')
    return { number: parsed.data.number, url }
  }

  /**
   * Logs of the failed checks (at most six), raw. GitHub answers the job-log request with a redirect to its log
   * storage; that second request goes out through its own `ApiHttp` without the token, and only to an allowed host.
   * A check that is not a GitHub Actions job falls back to the text the check itself reported.
   */
  async failureLogs(status: PrStatus): Promise<FailedCheckLog[]> {
    const { http, settings } = await this.http()
    const apiOrigin = new URL(validateApiUrl(settings.apiUrl, 'The GitHub API URL'))
    const allowed = this.deps.logHostAllowed ?? defaultLogHost
    const repoPath = this.repoPath(status.ref.repo)
    const out: FailedCheckLog[] = []
    for (const check of failedChecks(status)) {
      if (check.id === undefined) {
        out.push({ check, log: '', unavailable: 'the check has no job id' })
        continue
      }
      try {
        const first = await http.send({ path: `${repoPath}/actions/jobs/${check.id}/logs`, followRedirects: false, maxBytes: 64 * 1024 })
        let text = ''
        if (first.status >= 300 && first.status < 400) {
          const location = first.headers.get('location')
          const target = location ? new URL(location, apiOrigin) : null
          if (!target || !allowed(target, apiOrigin) || (target.protocol !== 'https:' && apiOrigin.protocol !== 'http:'))
            throw new AppError('GitHub sent the log to a host Forgeloop does not download from.', 'invalid')
          const storage = new ApiHttp({ base: target.origin, service: 'GitHub', fetch: this.deps.fetch, headers: async () => ({}) })
          const blob = await storage.send({
            path: `${target.pathname}${target.search}`,
            headers: { Range: `bytes=-${LOG_DOWNLOAD_BYTES}` },
            maxBytes: 4 * 1024 * 1024,
            followRedirects: false
          })
          if (!blob.ok) throw new AppError(`The log could not be downloaded (HTTP ${blob.status}).`, 'not-found')
          text = blob.text
        } else if (first.ok) {
          text = first.text
        } else if (first.status !== 404 && first.status !== 410) {
          throw http.failure(first)
        }
        if (!text.trim()) {
          // Not an Actions job (or its log expired): use what the check itself reported.
          const reported = CheckRunOutput.safeParse(safeJson((await http.send({ path: `${repoPath}/check-runs/${check.id}` })).text))
          const o = reported.success ? reported.data.output : undefined
          text = [o?.title, o?.summary, o?.text].filter((part): part is string => !!part).join('\n\n')
        }
        out.push(text.trim() ? { check, log: text } : { check, log: '', unavailable: 'the log has expired or the check reported no text' })
      } catch (error) {
        // Rate limits and outages are worth another try later; the caller decides.
        if (error instanceof AppError && error.retryable) throw error
        out.push({ check, log: '', unavailable: error instanceof Error ? error.message : 'unknown error' })
      }
    }
    return out
  }
}
