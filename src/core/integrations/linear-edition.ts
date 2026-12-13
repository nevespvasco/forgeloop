import type { WorkItemRef } from '@shared/domain'
import { LINEAR_IDENTIFIER } from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { LinearClient } from './linear'

/**
 * What the Autopilot edition adds on top of the Linear client (ADR-0096): ready tasks by state, a task's current state, moving it,
 * and creating a follow-up linked to it. Values travel as GraphQL variables; every answer is parsed.
 */

export interface ReadyTask {
  ref: Extract<WorkItemRef, { source: 'linear' }>
  title: string
  url: string
  state: string
  /** Linear's own scale: 1 urgent, 2 high, 3 medium, 4 low, 0 none. */
  priority: number
  description: string
  updatedAt: number
  /** The names of the issue's labels, as Linear sent them (hostile text: only compared, never rendered into a prompt). */
  labels: string[]
}

const READY_QUERY = `query Ready($filter: IssueFilter, $first: Int!) {
  viewer { assignedIssues(filter: $filter, first: $first) { nodes { identifier title url description priority updatedAt state { name } labels { nodes { name } } } } }
}`
const STATES_QUERY = `query States($id: String!) { issue(id: $id) { id state { name } team { id states { nodes { id name } } } } }`
const MOVE_MUTATION = `mutation Move($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }`
const CREATE_MUTATION = `mutation Create($teamId: String!, $title: String!, $description: String!, $parentId: String) {
  issueCreate(input: { teamId: $teamId, title: $title, description: $description, parentId: $parentId }) { success issue { identifier url } }
}`

const ReadyNode = z.object({
  identifier: z.string().regex(LINEAR_IDENTIFIER),
  title: z.string(),
  url: z.string(),
  description: z.string().nullish(),
  priority: z.number().int().min(0).max(4).default(0),
  updatedAt: z.string(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })).default([]) }).nullish(),
  state: z.object({ name: z.string() }).nullish()
})

/** Linear ranks urgent (1) before low (4); "no priority" (0) is last. */
export function priorityRank(priority: number): number {
  return priority === 0 ? 5 : priority
}

export class LinearEditionClient extends LinearClient {
  /** Issues assigned to the key's owner whose state is one of `states`, most urgent first (then oldest first). */
  async listReady(states: readonly string[], teamKeys: readonly string[]): Promise<ReadyTask[]> {
    const wanted = [...new Set(states.map((s) => s.trim()).filter(Boolean))]
    if (wanted.length === 0) throw new AppError('Say which Linear states mean "ready" in the project setup.', 'config')
    const { http, tokenRef } = await this.http()
    const filter: Record<string, unknown> = { state: { name: { in: wanted } } }
    if (teamKeys.length > 0) filter.team = { key: { in: [...teamKeys] } }
    const data = z
      .object({ viewer: z.object({ assignedIssues: z.object({ nodes: z.array(z.unknown()).default([]) }) }) })
      .safeParse(await this.query(http, tokenRef, READY_QUERY, { filter, first: 50 }))
    if (!data.success) throw new AppError('Linear answered in a shape Forgeloop does not understand.', 'bad-request')
    const out: ReadyTask[] = []
    for (const raw of data.data.viewer.assignedIssues.nodes) {
      const node = ReadyNode.safeParse(raw)
      if (!node.success) continue
      let url: string
      try {
        const u = new URL(node.data.url)
        if (u.protocol !== 'https:') continue
        url = u.toString()
      } catch {
        continue
      }
      const state = node.data.state?.name ?? ''
      // Checked again here: the filter is the request, this is the answer, and the answer steers an unattended run.
      if (!wanted.includes(state)) continue
      out.push({ ref: { source: 'linear', id: node.data.identifier }, title: node.data.title.trim() || node.data.identifier, url, state, priority: node.data.priority, description: (node.data.description ?? '').slice(0, 60_000), updatedAt: Date.parse(node.data.updatedAt) || 0, labels: (node.data.labels?.nodes ?? []).map((l) => l.name.slice(0, 100)).slice(0, 50) })
    }
    return out.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.updatedAt - b.updatedAt)
  }

  private async statesOf(identifier: string): Promise<{ id: string; current: string; teamId: string; states: Map<string, string> }> {
    if (!LINEAR_IDENTIFIER.test(identifier)) throw new AppError('That is not a valid Linear issue.', 'invalid')
    const { http, tokenRef } = await this.http()
    const data = z
      .object({ issue: z.object({ id: z.string(), state: z.object({ name: z.string() }).nullish(), team: z.object({ id: z.string(), states: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) }) }) }).nullable() })
      .safeParse(await this.query(http, tokenRef, STATES_QUERY, { id: identifier }))
    if (!data.success || !data.data.issue) throw new AppError(`Linear cannot find ${identifier}.`, 'not-found')
    const issue = data.data.issue
    return { id: issue.id, current: issue.state?.name ?? '', teamId: issue.team.id, states: new Map(issue.team.states.nodes.map((s) => [s.name.trim().toLowerCase(), s.id])) }
  }

  /** The state the issue is in now. */
  async currentState(identifier: string): Promise<string> {
    return (await this.statesOf(identifier)).current
  }

  /** Moves the issue to the team's state of that name. A name the team does not have is an error the person can read. */
  async moveTo(identifier: string, stateName: string): Promise<void> {
    const found = await this.statesOf(identifier)
    const stateId = found.states.get(stateName.trim().toLowerCase())
    if (!stateId) throw new AppError(`The team of ${identifier} has no state called "${stateName}".`, 'config')
    const { http, tokenRef } = await this.http()
    const done = z.object({ issueUpdate: z.object({ success: z.boolean() }) }).safeParse(await this.query(http, tokenRef, MOVE_MUTATION, { id: found.id, stateId }))
    if (!done.success || !done.data.issueUpdate.success) throw new AppError(`Linear did not move ${identifier}.`, 'bad-request')
  }

  /** A new issue in the same team, linked to `parent` as a sub-issue. The text carries a footer saying who made it. */
  async createFollowUp(parent: string, title: string, description: string): Promise<{ identifier: string; url?: string }> {
    const found = await this.statesOf(parent)
    const { http, tokenRef } = await this.http()
    const done = z
      .object({ issueCreate: z.object({ success: z.boolean(), issue: z.object({ identifier: z.string().regex(LINEAR_IDENTIFIER), url: z.string().optional() }).nullish() }) })
      .safeParse(await this.query(http, tokenRef, CREATE_MUTATION, { teamId: found.teamId, title: title.slice(0, 250), description: description.slice(0, 60_000), parentId: found.id }))
    if (!done.success || !done.data.issueCreate.success || !done.data.issueCreate.issue) throw new AppError('Linear did not create the issue.', 'bad-request')
    return { identifier: done.data.issueCreate.issue.identifier, ...(done.data.issueCreate.issue.url ? { url: done.data.issueCreate.issue.url } : {}) }
  }
}
