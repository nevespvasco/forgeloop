import type { IntegrationKind, IntegrationStatus } from '@shared/domain'
import type { IconName } from '@/components/Icon'

export type IntegrationFilter = 'all' | 'connected' | 'not-connected'
export type IntegrationCardState = 'connected' | 'needs-token' | 'off' | 'planned'

export interface IntegrationEntry {
  id: string
  name: string
  description: string
  icon: IconName
  /** Set for the integrations that work today; the rest are listed as coming. */
  kind?: IntegrationKind
}

/** What the Integrations page lists. The ones without a `kind` are announced only: no switch, no calls. */
export const INTEGRATIONS: readonly IntegrationEntry[] = [
  { id: 'github', kind: 'github', name: 'GitHub', icon: 'branch', description: 'Assigned issues, review requests and pull requests: start factories from them and post results back.' },
  { id: 'notion', kind: 'notion', name: 'Notion', icon: 'file', description: 'A Notion task board in the inbox; read pages as input and save results as pages.' },
  { id: 'typesafe', kind: 'typesafe', name: 'TypeSafe', icon: 'diamond', description: 'Conditions written as questions: an AI answers yes or no about an output, so a step or a loop does not depend on a magic word.' },
  { id: 'gitlab', name: 'GitLab', icon: 'branch', description: 'Issues and merge requests as the start of a run.' },
  { id: 'jira', name: 'Jira', icon: 'file', description: 'Tickets as the start of a run, with results posted back.' },
  { id: 'linear', name: 'Linear', icon: 'loop', description: 'Issues as the start of a run.' },
  { id: 'slack', name: 'Slack', icon: 'cloud', description: 'Post a run’s result to a channel.' }
]

export function cardState(entry: IntegrationEntry, status: IntegrationStatus | undefined): IntegrationCardState {
  if (!entry.kind) return 'planned'
  if (!status?.enabled) return 'off'
  return status.configured ? 'connected' : 'needs-token'
}

/** The cards to show for a filter and a search text (name or description, any case). */
export function filterIntegrations(
  entries: readonly IntegrationEntry[],
  statuses: readonly IntegrationStatus[],
  filter: IntegrationFilter,
  query: string
): IntegrationEntry[] {
  const needle = query.trim().toLowerCase()
  return entries.filter((entry) => {
    const connected = cardState(entry, statuses.find((s) => s.kind === entry.kind)) === 'connected'
    if (filter === 'connected' && !connected) return false
    if (filter === 'not-connected' && connected) return false
    return !needle || `${entry.name} ${entry.description}`.toLowerCase().includes(needle)
  })
}

export interface TokenPermission {
  name: string
  access: 'Read' | 'Read and write'
  why: string
}

/** The fine-grained token permissions Forgeloop needs; the checks rows only matter once following checks is on. */
export function githubPermissions(followingChecks: boolean): TokenPermission[] {
  return [
    { name: 'Issues', access: 'Read and write', why: 'List your issues and post comments.' },
    { name: 'Pull requests', access: 'Read and write', why: 'Read diffs, post comments, update a description.' },
    ...(followingChecks
      ? ([
          { name: 'Checks', access: 'Read', why: 'See the check runs and statuses of a pull request.' },
          { name: 'Actions', access: 'Read', why: 'Read the logs of failed jobs.' }
        ] satisfies TokenPermission[])
      : [])
  ]
}

/** GitHub's "new fine-grained token" page, with the name and the permissions filled in when GitHub accepts them. */
export function githubTokenUrl(followingChecks: boolean): string {
  const params = new URLSearchParams({ name: 'Forgeloop', description: 'Forgeloop: issues, pull requests and checks', issues: 'write', pull_requests: 'write' })
  if (followingChecks) {
    params.set('checks', 'read')
    params.set('actions', 'read')
  }
  return `https://github.com/settings/personal-access-tokens/new?${params.toString()}`
}
