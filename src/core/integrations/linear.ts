import type { LinearSettings, WorkItem, WorkItemDetail, WorkItemRef } from '@shared/domain'
import { LINEAR_IDENTIFIER } from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { renderWorkText } from './describe'
import { ApiHttp, validateApiUrl } from './net'

/**
 * Linear over its GraphQL API with a personal API key (ADR-0083). Every answer is untrusted: parsed with schemas, never
 * executed or templated. Values from outside (identifiers, team keys) travel as GraphQL variables, never inside the query text.
 */

type LinearRef = Extract<WorkItemRef, { source: 'linear' }>

const LIST_LIMIT = 50
const COMMENT_LIMIT = 30
const BODY_CAP = 60_000

export interface LinearDeps {
  settings(): Promise<LinearSettings>
  token(): Promise<string | undefined>
  fetch?: typeof fetch
}

const Node = z.object({
  identifier: z.string().regex(LINEAR_IDENTIFIER),
  title: z.string(),
  url: z.string(),
  description: z.string().nullish(),
  updatedAt: z.string(),
  state: z.object({ name: z.string(), type: z.string().optional() }).nullish(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })).default([]) }).nullish(),
  team: z.object({ key: z.string(), name: z.string().optional() }).nullish(),
  creator: z.object({ name: z.string().nullish() }).nullish(),
  comments: z
    .object({ nodes: z.array(z.object({ body: z.string(), createdAt: z.string(), user: z.object({ name: z.string().nullish() }).nullish() })).default([]) })
    .nullish()
})
type IssueNode = z.infer<typeof Node>

const Envelope = z.object({ data: z.unknown().optional(), errors: z.array(z.object({ message: z.string().optional() })).optional() })

const ISSUE_FIELDS = `identifier title url description updatedAt
  state { name type } labels { nodes { name } } team { key name } creator { name }`

const LIST_QUERY = `query Assigned($filter: IssueFilter, $first: Int!) {
  viewer { assignedIssues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }
}`
const ITEM_QUERY = `query Item($id: String!, $comments: Int!) {
  issue(id: $id) { ${ISSUE_FIELDS} comments(first: $comments) { nodes { body createdAt user { name } } } }
}`
const ISSUE_ID_QUERY = `query IssueId($id: String!) { issue(id: $id) { id } }`
const COMMENT_MUTATION = `mutation Comment($issueId: String!, $body: String!) {
  commentCreate(input: { issueId: $issueId, body: $body }) { success comment { url } }
}`

function safeUrl(text: string): string | null {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function toItem(node: IssueNode): WorkItem | null {
  const url = safeUrl(node.url)
  if (!url) return null
  return {
    ref: { source: 'linear', id: node.identifier },
    title: node.title.trim() || node.identifier,
    url,
    state: node.state?.name ?? 'open',
    reasons: ['assigned'],
    labels: (node.labels?.nodes ?? []).map((l) => l.name),
    ...(node.creator?.name ? { author: node.creator.name } : {}),
    ...(node.team ? { container: node.team.name ?? node.team.key } : {}),
    updatedAt: Date.parse(node.updatedAt) || 0
  }
}

export class LinearClient {
  constructor(private readonly deps: LinearDeps) {}

  protected async http(): Promise<{ http: ApiHttp; settings: LinearSettings; tokenRef: { value: string } }> {
    const settings = await this.deps.settings()
    const base = validateApiUrl(settings.apiUrl, 'The Linear API URL')
    const tokenRef = { value: '' }
    const http = new ApiHttp({
      base,
      service: 'Linear',
      fetch: this.deps.fetch,
      secrets: () => [tokenRef.value],
      headers: async () => {
        const token = await this.deps.token()
        if (!token) throw new AppError('No Linear API key is saved. Add one in Settings → Integrations.', 'config')
        tokenRef.value = token
        // A personal API key is sent as it is, without "Bearer".
        return { Authorization: token }
      }
    })
    return { http, settings, tokenRef }
  }

  /** One GraphQL call. A 200 with an `errors` list is a failure, with the key scrubbed from what is shown. */
  protected async query(http: ApiHttp, tokenRef: { value: string }, query: string, variables: Record<string, unknown>): Promise<unknown> {
    const parsed = Envelope.safeParse(await http.json({ method: 'POST', path: '/graphql', json: { query, variables } }))
    if (!parsed.success) throw new AppError('Linear answered in a shape Forgeloop does not understand.', 'bad-request')
    if (parsed.data.errors?.length) {
      const raw = (parsed.data.errors[0]?.message ?? 'unknown error').replace(/\s+/g, ' ')
      const message = (tokenRef.value.length >= 8 ? raw.split(tokenRef.value).join('***') : raw).slice(0, 200)
      throw new AppError(
        /not found|entity not found/i.test(message) ? `Linear cannot find that issue: ${message}` : /authentic|forbidden|permission/i.test(message) ? `Linear refused the request: ${message}` : `Linear did not accept the request: ${message}`,
        /not found/i.test(message) ? 'not-found' : /authentic|forbidden|permission/i.test(message) ? 'auth' : 'bad-request'
      )
    }
    return parsed.data.data
  }

  async whoami(): Promise<{ account: string; warnings: string[] }> {
    const { http, tokenRef } = await this.http()
    const data = z.object({ viewer: z.object({ name: z.string().nullish(), email: z.string().nullish() }) }).safeParse(await this.query(http, tokenRef, 'query { viewer { name email } }', {}))
    if (!data.success) throw new AppError('Linear answered in a shape Forgeloop does not understand.', 'bad-request')
    return { account: data.data.viewer.name || data.data.viewer.email || 'Linear user', warnings: [] }
  }

  /** Open issues assigned to the key's owner, newest first, limited to the configured teams. */
  async listWork(): Promise<WorkItem[]> {
    const { http, settings, tokenRef } = await this.http()
    const filter: Record<string, unknown> = { state: { type: { nin: ['completed', 'canceled'] } } }
    if (settings.teamKeys.length > 0) filter.team = { key: { in: settings.teamKeys } }
    const data = z
      .object({ viewer: z.object({ assignedIssues: z.object({ nodes: z.array(z.unknown()).default([]) }) }) })
      .safeParse(await this.query(http, tokenRef, LIST_QUERY, { filter, first: LIST_LIMIT }))
    if (!data.success) throw new AppError('Linear answered in a shape Forgeloop does not understand.', 'bad-request')
    const items: WorkItem[] = []
    for (const raw of data.data.viewer.assignedIssues.nodes) {
      const node = Node.safeParse(raw)
      const item = node.success ? toItem(node.data) : null
      if (item) items.push(item)
    }
    return items
  }

  async getItem(ref: LinearRef): Promise<WorkItemDetail> {
    const { http, tokenRef } = await this.http()
    const data = z.object({ issue: Node.nullable() }).safeParse(await this.query(http, tokenRef, ITEM_QUERY, { id: ref.id, comments: COMMENT_LIMIT }))
    if (!data.success || !data.data.issue) throw new AppError(`Linear cannot find ${ref.id}. Check the key can see its team.`, 'not-found')
    const item = toItem(data.data.issue)
    if (!item) throw new AppError('Linear returned an invalid link for this issue.', 'bad-request')
    const detail = {
      item: { ...item, reasons: [] },
      body: (data.data.issue.description ?? '').slice(0, BODY_CAP),
      comments: (data.data.issue.comments?.nodes ?? []).map((c) => ({ author: c.user?.name || 'Someone', createdAt: Date.parse(c.createdAt) || 0, body: c.body }))
    }
    return { ...detail, ...renderWorkText(detail) }
  }

  /** Comments on an issue and returns the comment's link. The identifier is resolved to Linear's own id first. */
  async postComment(identifier: string, body: string): Promise<string | undefined> {
    if (!LINEAR_IDENTIFIER.test(identifier)) throw new AppError('That is not a valid Linear issue.', 'invalid')
    const { http, tokenRef } = await this.http()
    const found = z.object({ issue: z.object({ id: z.string() }).nullable() }).safeParse(await this.query(http, tokenRef, ISSUE_ID_QUERY, { id: identifier }))
    if (!found.success || !found.data.issue) throw new AppError(`Linear cannot find ${identifier}.`, 'not-found')
    const done = z
      .object({ commentCreate: z.object({ success: z.boolean(), comment: z.object({ url: z.string() }).nullish() }) })
      .safeParse(await this.query(http, tokenRef, COMMENT_MUTATION, { issueId: found.data.issue.id, body }))
    if (!done.success || !done.data.commentCreate.success) throw new AppError('Linear did not save the comment.', 'bad-request')
    return done.data.commentCreate.comment?.url ? (safeUrl(done.data.commentCreate.comment.url) ?? undefined) : undefined
  }
}
