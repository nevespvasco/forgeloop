import { REPO_PATTERN } from '@shared/ci-helpers'
import { assertMergeAllowed, type MergeConfig, type MergeInput, type TopicVerdict } from '@autopilot/shared/merge-gate'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { z } from 'zod'
import { assertNotProd, isProdBranch } from '@autopilot/shared/branch-guard'
import { isPng, MAX_SHOT_BYTES, MAX_SHOTS, SCREENSHOT_BRANCH, shotFileName, shotFolder, shotLink, stripPngMetadata, withScreenshots, type ShotLink } from '@autopilot/shared/screenshots'
import { withEvidence, type Evidence } from '@autopilot/shared/evidence'
import { hasWritePermission, type SubmittedReview } from '@autopilot/shared/review-fix'
import { AppError } from '../errors'
import type { GithubClient } from './github'

/**
 * What the Autopilot edition does on GitHub besides opening a pull request (ADR-0095, ADR-0097): read a pull request's review state,
 * ask for reviewers, merge when the gate allows it, and read (never write) what reached production. Everything goes through the
 * host-pinned `ApiHttp` of the existing client, so the token, the size caps and the redirect rule are the ones every call has.
 */

const repoPath = (repo: string): string => {
  if (!REPO_PATTERN.test(repo)) throw new AppError('That is not a valid repository name.', 'invalid')
  const [owner, name] = repo.split('/') as [string, string]
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
}

const REVIEW_QUERY = `query Review($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    isDraft mergeable baseRefName headRefOid
    reviewThreads(first: 100) { nodes { id isResolved comments(first: 20) { nodes { id body author { login __typename } } } } }
    latestReviews(first: 50) { nodes { state body id commit { oid } author { login __typename } } }
    comments(first: 50) { nodes { id body author { login __typename } } }
  } }
}`

const Author = z.object({ login: z.string(), __typename: z.string() }).nullish()
const ReviewData = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        isDraft: z.boolean(),
        mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
        baseRefName: z.string(),
        headRefOid: z.string(),
        reviewThreads: z.object({ nodes: z.array(z.object({ id: z.string(), isResolved: z.boolean(), comments: z.object({ nodes: z.array(z.object({ id: z.string(), body: z.string(), author: Author })) }) })) }),
        latestReviews: z.object({ nodes: z.array(z.object({ id: z.string(), state: z.string(), body: z.string(), commit: z.object({ oid: z.string() }).nullish(), author: Author })) }),
        comments: z.object({ nodes: z.array(z.object({ id: z.string(), body: z.string(), author: Author })) })
      })
    }).nullable()
  }),
  errors: z.array(z.object({ message: z.string().optional() })).optional()
})

const SUBMITTED_QUERY = `query Submitted($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviews(last: 30) { nodes { id state body commit { oid } author { login __typename }
      comments(first: 50) { nodes { id databaseId path line body } } } }
  } }
}`

const SubmittedData = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviews: z.object({
          nodes: z.array(z.object({
            id: z.string(), state: z.string(), body: z.string(), commit: z.object({ oid: z.string() }).nullish(), author: Author,
            comments: z.object({ nodes: z.array(z.object({ id: z.string(), databaseId: z.number().int().nullish(), path: z.string().nullish(), line: z.number().int().nullish(), body: z.string() })) })
          }))
        })
      })
    }).nullable()
  })
})

export interface ReviewState {
  baseBranch: string
  headSha: string
  draft: boolean
  mergeable: MergeInput['mergeable']
  humanApproved: boolean
  changesRequested: boolean
  threads: { id: string; resolved: boolean }[]
  /** Every piece of review text a person wrote (hostile text: it goes to a TypeSafe question and nowhere else). */
  texts: { id: string; text: string }[]
}

/** A person, not a bot and not the agent's own comments (the agent signs its text with this marker). */
export const AGENT_MARKER = '<!-- forgeloop-autopilot -->'

export class GithubEditionApi {
  constructor(private readonly github: GithubClient) {}

  async reviewState(repo: string, number: number): Promise<ReviewState> {
    repoPath(repo)
    const http = await this.github.apiHttp()
    const [owner, name] = repo.split('/') as [string, string]
    const parsed = ReviewData.safeParse(await http.json({ method: 'POST', path: '/graphql', json: { query: REVIEW_QUERY, variables: { owner, name, number } } }))
    const pr = parsed.success ? parsed.data.data.repository?.pullRequest : undefined
    if (!pr) throw new AppError(`GitHub does not show review data for ${repo}#${number}.`, 'not-found')
    const human = (a: { __typename: string } | null | undefined): boolean => a?.__typename === 'User'
    const reviews = pr.latestReviews.nodes
    const texts: ReviewState['texts'] = []
    for (const t of pr.reviewThreads.nodes) for (const c of t.comments.nodes) if (human(c.author) && !c.body.includes(AGENT_MARKER)) texts.push({ id: c.id, text: c.body.slice(0, 4000) })
    for (const c of pr.comments.nodes) if (human(c.author) && !c.body.includes(AGENT_MARKER)) texts.push({ id: c.id, text: c.body.slice(0, 4000) })
    for (const r of reviews) if (human(r.author) && r.body.trim() && !r.body.includes(AGENT_MARKER)) texts.push({ id: r.id, text: r.body.slice(0, 4000) })
    return {
      baseBranch: pr.baseRefName,
      headSha: pr.headRefOid,
      draft: pr.isDraft,
      mergeable: pr.mergeable === 'MERGEABLE' ? 'clean' : pr.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown',
      // An approval counts only if a person gave it on the commit that would be merged.
      humanApproved: reviews.some((r) => r.state === 'APPROVED' && human(r.author) && r.commit?.oid === pr.headRefOid),
      changesRequested: reviews.some((r) => r.state === 'CHANGES_REQUESTED' && human(r.author)),
      threads: pr.reviewThreads.nodes.map((t) => ({ id: t.id, resolved: t.isResolved })),
      texts: texts.slice(0, 100)
    }
  }

  /** Submitted reviews with the comments they carry, newest 30. Text is hostile: the caller caps and fences it before a model sees it. */
  async submittedReviews(repo: string, number: number): Promise<SubmittedReview[]> {
    repoPath(repo)
    const http = await this.github.apiHttp()
    const [owner, name] = repo.split('/') as [string, string]
    const parsed = SubmittedData.safeParse(await http.json({ method: 'POST', path: '/graphql', json: { query: SUBMITTED_QUERY, variables: { owner, name, number } } }))
    const nodes = parsed.success ? parsed.data.data.repository?.pullRequest.reviews.nodes : undefined
    if (!nodes) return []
    return nodes
      .filter((r) => r.author?.login && !r.body.includes(AGENT_MARKER))
      .map((r) => ({
        id: r.id, state: r.state, body: r.body, login: r.author?.login ?? '', actor: r.author?.__typename ?? '',
        ...(r.commit?.oid ? { commitSha: r.commit.oid } : {}),
        comments: r.comments.nodes.filter((c) => !c.body.includes(AGENT_MARKER)).map((c) => ({ id: c.id, ...(c.databaseId ? { databaseId: c.databaseId } : {}), path: c.path ?? null, line: c.line ?? null, body: c.body }))
      }))
  }

  /** What the repository lets this person do, asked of the API (never read from the association printed on a comment). Any failure is "no". */
  async canWrite(repo: string, login: string): Promise<boolean> {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login)) return false
    const http = await this.github.apiHttp()
    const answer = z.object({ permission: z.string().optional(), role_name: z.string().optional() }).safeParse(await http.json({ path: `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission` }).catch(() => null))
    return answer.success && (hasWritePermission(answer.data.role_name) || hasWritePermission(answer.data.permission))
  }

  /** Puts the evidence section into the pull request's description: exactly one section, the rest untouched. */
  async publishEvidence(repo: string, number: number, evidence: readonly Evidence[]): Promise<void> {
    const pr = await this.github.getPrBody({ repo, number })
    const next = withEvidence(pr.body, evidence)
    if (next !== pr.body) await this.github.setPrBody({ repo, number }, next)
  }

  /** Answers inside a review thread, or on the pull request when there is no comment to answer. The text is built by the app and signed. */
  async reply(repo: string, number: number, body: string, inReplyTo?: number): Promise<void> {
    const http = await this.github.apiHttp()
    const text = `${body.slice(0, 9_000)}\n\n${AGENT_MARKER}`
    if (inReplyTo !== undefined && Number.isInteger(inReplyTo) && inReplyTo > 0) {
      await http.json({ method: 'POST', path: `${repoPath(repo)}/pulls/${number}/comments/${inReplyTo}/replies`, json: { body: text } })
      return
    }
    await http.json({ method: 'POST', path: `${repoPath(repo)}/issues/${number}/comments`, json: { body: text } })
  }

  async requestReviewers(repo: string, number: number, reviewers: { users: readonly string[]; teams: readonly string[] }): Promise<void> {
    const users = reviewers.users.filter((u) => /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(u))
    const teams = reviewers.teams.filter((t) => /^[\w.-]{1,80}$/.test(t))
    if (users.length === 0 && teams.length === 0) return
    const http = await this.github.apiHttp()
    await http.json({ method: 'POST', path: `${repoPath(repo)}/pulls/${number}/requested_reviewers`, json: { reviewers: users, team_reviewers: teams } })
  }

  /**
   * Commits a run's screenshots to the pictures-only branch and puts links to them in the pull request's description (ADR-0094).
   * The branch starts as an orphan commit (no history shared with the code) and is never a pull request base or merged. Returns the
   * links, or none when there was nothing valid to publish.
   */
  async publishScreenshots(input: { repo: string; number: number; webHost: string; taskId: string; runId: string; shots: readonly { name: string; png: Uint8Array }[]; prodBranches: readonly string[] }): Promise<ShotLink[]> {
    assertNotProd(SCREENSHOT_BRANCH, { prodBranches: [...input.prodBranches], integrationBranch: '' }, 'write')
    const folder = shotFolder(input.taskId, input.runId)
    if (!folder) throw new AppError('The task or run id cannot name a folder.', 'invalid')
    const files = input.shots
      .filter((s) => isPng(s.png) && s.png.length <= MAX_SHOT_BYTES)
      .map((s) => ({ file: shotFileName(s.name), png: stripPngMetadata(s.png) }))
      .filter((s): s is { file: string; png: Uint8Array } => !!s.file && !!s.png)
      .slice(0, MAX_SHOTS)
    if (files.length === 0) return []
    const http = await this.github.apiHttp()
    const root = repoPath(input.repo)
    const Sha = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })
    const refPath = `${root}/git/refs/heads/${SCREENSHOT_BRANCH}`
    const existing = z.object({ object: Sha }).safeParse(await http.json({ path: `${root}/git/ref/heads/${SCREENSHOT_BRANCH}` }).catch(() => null))
    const parent = existing.success ? existing.data.object.sha : undefined
    const baseTree = parent ? z.object({ tree: Sha }).safeParse(await http.json({ path: `${root}/git/commits/${parent}` })) : undefined
    const tree: { path: string; mode: '100644'; type: 'blob'; sha: string }[] = []
    for (const f of files) {
      const blob = Sha.safeParse(await http.json({ method: 'POST', path: `${root}/git/blobs`, json: { content: Buffer.from(f.png).toString('base64'), encoding: 'base64' } }))
      if (!blob.success) throw new AppError('GitHub did not keep a screenshot.', 'unknown')
      tree.push({ path: `${folder}/${f.file}`, mode: '100644', type: 'blob', sha: blob.data.sha })
    }
    const madeTree = Sha.safeParse(await http.json({ method: 'POST', path: `${root}/git/trees`, json: { ...(baseTree?.success ? { base_tree: baseTree.data.tree.sha } : {}), tree } }))
    if (!madeTree.success) throw new AppError('GitHub did not make the screenshots tree.', 'unknown')
    const commit = Sha.safeParse(await http.json({ method: 'POST', path: `${root}/git/commits`, json: { message: `Screenshots of ${input.taskId} (${input.runId})`, tree: madeTree.data.sha, parents: parent ? [parent] : [] } }))
    if (!commit.success) throw new AppError('GitHub did not make the screenshots commit.', 'unknown')
    if (parent) await http.json({ method: 'PATCH', path: refPath, json: { sha: commit.data.sha, force: false } })
    else await http.json({ method: 'POST', path: `${root}/git/refs`, json: { ref: `refs/heads/${SCREENSHOT_BRANCH}`, sha: commit.data.sha } })
    const links = tree.map((t) => ({ name: t.path.split('/').pop() as string, url: shotLink(input.webHost, input.repo, commit.data.sha, t.path) })).filter((l): l is ShotLink => !!l.url)
    const pr = await this.github.getPrBody({ repo: input.repo, number: input.number })
    await this.github.setPrBody({ repo: input.repo, number: input.number }, withScreenshots(pr.body, links, input.runId))
    return links
  }

  /**
   * Opens a pull request that adds ONE new file on a new branch cut from `base`, without touching any checkout (ADR-0101: a learned skill
   * reaches the project only by a pull request a person reads). Refuses a production base, an existing path and an unsafe path.
   */
  async proposeNewFile(input: { repo: string; base: string; prodBranches: readonly string[]; branch: string; path: string; content: string; title: string; body: string }): Promise<{ number: number; url: string }> {
    if (isProdBranch(input.base, input.prodBranches)) throw new AppError('Nothing is proposed against a production branch.', 'invalid')
    if (!/^[A-Za-z0-9._/-]{1,120}$/.test(input.branch) || input.branch.includes('..')) throw new AppError('Invalid branch name.', 'invalid')
    if (!/^\.claude\/skills\/[a-z0-9][a-z0-9-]{0,60}\/SKILL\.md$/.test(input.path)) throw new AppError('A learned skill goes only to .claude/skills/<name>/SKILL.md.', 'invalid')
    const http = await this.github.apiHttp()
    const root = repoPath(input.repo)
    const head = z.object({ object: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }) }).safeParse(await http.json({ path: `${root}/git/ref/heads/${input.base.split('/').map(encodeURIComponent).join('/')}` }))
    if (!head.success) throw new AppError(`Could not read the branch "${input.base}".`, 'unknown')
    await http.json({ method: 'POST', path: `${root}/git/refs`, json: { ref: `refs/heads/${input.branch}`, sha: head.data.object.sha } })
    await http.json({ method: 'PUT', path: `${root}/contents/${input.path.split('/').map(encodeURIComponent).join('/')}`, json: { message: input.title.slice(0, 200), content: Buffer.from(input.content, 'utf8').toString('base64'), branch: input.branch } })
    const pr = z.object({ number: z.number().int(), html_url: z.string() }).safeParse(await http.json({ method: 'POST', path: `${root}/pulls`, json: { title: input.title.slice(0, 200), head: input.branch, base: input.base, body: `${input.body}\n\n${AGENT_MARKER}` } }))
    if (!pr.success) throw new AppError('GitHub did not return the pull request.', 'unknown')
    return { number: pr.data.number, url: pr.data.html_url }
  }

  /**
   * Merges into the integration branch, only if the gate says yes right now. The head commit is sent with the request, so GitHub
   * refuses if anything was pushed after the gate looked. There is no other function that merges.
   */
  async mergeIfAllowed(repo: string, number: number, input: MergeInput, config: MergeConfig, headSha: string): Promise<{ merged: boolean; sha?: string }> {
    assertMergeAllowed(input, config)
    if (!/^[0-9a-f]{40}$/.test(headSha)) throw new AppError('The merge needs the commit the checks ran on.', 'invalid')
    const http = await this.github.apiHttp()
    const done = z.object({ merged: z.boolean().optional(), sha: z.string().optional() }).safeParse(await http.json({ method: 'PUT', path: `${repoPath(repo)}/pulls/${number}/merge`, json: { sha: headSha, merge_method: 'squash' } }))
    return done.success ? { merged: done.data.merged === true, ...(done.data.sha ? { sha: done.data.sha } : {}) } : { merged: false }
  }

  /** Branch names of the repository (first 100). */
  async branches(repo: string): Promise<string[]> {
    const http = await this.github.apiHttp()
    const list = z.array(z.object({ name: z.string() })).safeParse(await http.json({ path: `${repoPath(repo)}/branches?per_page=100` }))
    return list.success ? list.data.map((b) => b.name) : []
  }

  /** Creates the integration branch from a production branch. Only ever called from the person's own press in the setup. */
  async createBranch(repo: string, name: string, fromBranch: string): Promise<void> {
    if (!/^[\w./-]{1,200}$/.test(name) || name.includes('..')) throw new AppError('That is not a valid branch name.', 'invalid')
    const http = await this.github.apiHttp()
    const from = z.object({ object: z.object({ sha: z.string() }) }).safeParse(await http.json({ path: `${repoPath(repo)}/git/ref/heads/${fromBranch.split('/').map(encodeURIComponent).join('/')}` }))
    if (!from.success) throw new AppError(`GitHub has no branch "${fromBranch}".`, 'not-found')
    await http.json({ method: 'POST', path: `${repoPath(repo)}/git/refs`, json: { ref: `refs/heads/${name}`, sha: from.data.object.sha } })
  }

  /** Deployment environments, whether releases exist: what the setup needs to suggest a promotion signal. */
  async promotionOptions(repo: string): Promise<{ deploymentEnvironments: string[]; hasReleases: boolean }> {
    const http = await this.github.apiHttp()
    const deployments = z.array(z.object({ environment: z.string() })).safeParse(await http.json({ path: `${repoPath(repo)}/deployments?per_page=30` }))
    const releases = z.array(z.unknown()).safeParse(await http.json({ path: `${repoPath(repo)}/releases?per_page=1` }))
    return { deploymentEnvironments: deployments.success ? [...new Set(deployments.data.map((d) => d.environment))] : [], hasReleases: releases.success && releases.data.length > 0 }
  }

  /** The newest successful deployment to an environment: the commit that is live there. Read only. */
  async liveDeployment(repo: string, environment: string): Promise<{ sha: string } | undefined> {
    const http = await this.github.apiHttp()
    const list = z.array(z.object({ id: z.number(), sha: z.string() })).safeParse(await http.json({ path: `${repoPath(repo)}/deployments?environment=${encodeURIComponent(environment)}&per_page=10` }))
    if (!list.success) return undefined
    for (const d of list.data) {
      const statuses = z.array(z.object({ state: z.string() })).safeParse(await http.json({ path: `${repoPath(repo)}/deployments/${d.id}/statuses?per_page=1` }))
      if (statuses.success && statuses.data[0]?.state === 'success') return { sha: d.sha }
    }
    return undefined
  }

  async latestRelease(repo: string): Promise<{ tag: string } | undefined> {
    const http = await this.github.apiHttp()
    const rel = z.array(z.object({ tag_name: z.string() })).safeParse(await http.json({ path: `${repoPath(repo)}/releases?per_page=1` }))
    return rel.success && rel.data[0] ? { tag: rel.data[0].tag_name } : undefined
  }

  /** The tip commit of a branch. Read only. */
  async branchHead(repo: string, branch: string): Promise<string | undefined> {
    const http = await this.github.apiHttp()
    const ref = z.object({ object: z.object({ sha: z.string() }) }).safeParse(await http.json({ path: `${repoPath(repo)}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}` }))
    return ref.success ? ref.data.object.sha : undefined
  }

  /** How `head` relates to `base`, and the commit messages `head` has that `base` lacks (at most 250). Both are refs, branches, tags or commits. */
  async compare(repo: string, base: string, head: string): Promise<{ status: 'ahead' | 'identical' | 'behind' | 'diverged' | 'unknown'; commits: { sha: string; message: string }[] }> {
    const http = await this.github.apiHttp()
    const cmp = z
      .object({ status: z.enum(['ahead', 'identical', 'behind', 'diverged']), commits: z.array(z.object({ sha: z.string(), commit: z.object({ message: z.string() }) })).default([]) })
      .safeParse(await http.json({ path: `${repoPath(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, maxBytes: 4 * 1024 * 1024 }))
    return cmp.success ? { status: cmp.data.status, commits: cmp.data.commits.slice(0, 250).map((c) => ({ sha: c.sha, message: c.commit.message.slice(0, 600) })) } : { status: 'unknown', commits: [] }
  }

  /** The pull request's node id and whether it is a draft, or nothing when it cannot be read. */
  private async draftState(repo: string, number: number): Promise<{ id: string; isDraft: boolean } | undefined> {
    repoPath(repo)
    const http = await this.github.apiHttp()
    const [owner, name] = repo.split('/') as [string, string]
    const found = z
      .object({ data: z.object({ repository: z.object({ pullRequest: z.object({ id: z.string(), isDraft: z.boolean() }) }).nullable() }) })
      .safeParse(await http.json({ method: 'POST', path: '/graphql', json: { query: 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isDraft } } }', variables: { owner, name, number } } }))
    return found.success ? (found.data.data.repository?.pullRequest ?? undefined) : undefined
  }

  /** Turns the agent's own pull request back into a draft (a blocked task). It never touches anyone else's pull request: the caller passes the one it opened. */
  async markDraft(repo: string, number: number): Promise<void> {
    const pr = await this.draftState(repo, number)
    if (!pr || pr.isDraft) return
    const http = await this.github.apiHttp()
    await http.json({ method: 'POST', path: '/graphql', json: { query: 'mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }', variables: { id: pr.id } } })
  }

  /**
   * Moves a stacked pull request onto the integration branch once the branch below it has landed there (ADR-0138). The branch guard
   * refuses a production base whatever asked; the answer is read back, and a base that did not change is an error.
   */
  async retarget(repo: string, number: number, config: { integrationBranch: string; prodBranches: readonly string[] }): Promise<void> {
    assertNotProd(config.integrationBranch, { integrationBranch: config.integrationBranch, prodBranches: [...config.prodBranches] }, 'pull-request')
    const http = await this.github.apiHttp()
    const answer = z.object({ base: z.object({ ref: z.string() }) }).safeParse(await http.json({ method: 'PATCH', path: `${repoPath(repo)}/pulls/${number}`, json: { base: config.integrationBranch } }))
    if (!answer.success || answer.data.base.ref !== config.integrationBranch) throw new AppError('GitHub did not move the pull request to the integration branch.', 'unknown')
  }

  /** The other way: the draft that blocking made is made ready again when a person resumes the task, or the merge gate would refuse it for ever. */
  async markReady(repo: string, number: number): Promise<void> {
    const pr = await this.draftState(repo, number)
    if (!pr || !pr.isDraft) return
    const http = await this.github.apiHttp()
    await http.json({ method: 'POST', path: '/graphql', json: { query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }', variables: { id: pr.id } } })
  }
}

export type { TopicVerdict }
