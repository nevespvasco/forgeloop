import type { IntegrationKind, IntegrationStatus } from '@shared/domain'
import type { IconName } from '@/components/Icon'

/** The setup checklist's rows for an integration have the integration's kind as their id. One pattern for the section and the button. */
export const INTEGRATION_CHECK_ID = /^(github|notion|linear|slack|typesafe|obsidian)/i

export type IntegrationFilter = 'all' | 'connected' | 'not-connected'
export type IntegrationCardState = 'connected' | 'needs-token' | 'off' | 'planned'

export type IntegrationGroup = 'sources' | 'publish' | 'judgments' | 'planned'

/** The sections of the Integrations page, in order. A section with no card under the current filter is left out. */
export const INTEGRATION_GROUPS: readonly { id: IntegrationGroup; label: string; hint: string }[] = [
  { id: 'sources', label: 'Work sources', hint: 'Start a factory from an issue, a pull request or a page.' },
  { id: 'publish', label: 'Publish to', hint: 'Send a run’s result somewhere, after you have seen exactly what is sent.' },
  { id: 'judgments', label: 'Judgments', hint: 'Let an AI answer a yes or no question about an output.' },
  { id: 'planned', label: 'Planned', hint: 'Not available yet.' }
]

export interface IntegrationEntry {
  id: string
  name: string
  description: string
  icon: IconName
  group: IntegrationGroup
  /** What the credential is called on its card: a token, an API key or a webhook URL. Default `token`. */
  credential?: 'token' | 'API key' | 'webhook URL' | 'vault folder'
  /** Set for the integrations that work today; the rest are listed as coming. */
  kind?: IntegrationKind
}

/** What the Integrations page lists. The ones without a `kind` are announced only: no switch, no calls. */
export const INTEGRATIONS: readonly IntegrationEntry[] = [
  { id: 'github', kind: 'github', group: 'sources', name: 'GitHub', icon: 'branch', description: 'Assigned issues, review requests and pull requests: start factories from them and post results back.' },
  { id: 'notion', kind: 'notion', group: 'sources', name: 'Notion', icon: 'file', description: 'A Notion task board in the inbox; read pages as input and save results as pages.' },
  { id: 'linear', kind: 'linear', group: 'sources', credential: 'API key', name: 'Linear', icon: 'loop', description: 'Issues assigned to you in the inbox: start factories from them and comment on the issue with the result.' },
  { id: 'obsidian', kind: 'obsidian', group: 'sources', credential: 'vault folder', name: 'Obsidian', icon: 'folder', description: 'Notes in a vault on this computer. No account and nothing leaves your machine; a note is only written after you have seen it.' },
  { id: 'slack', kind: 'slack', group: 'publish', credential: 'webhook URL', name: 'Slack', icon: 'cloud', description: 'Post a run’s result to one channel through an incoming webhook. Nothing is read from Slack.' },
  { id: 'typesafe', kind: 'typesafe', group: 'judgments', credential: 'API key', name: 'TypeSafe', icon: 'diamond', description: 'Conditions written as questions: an AI answers yes or no about an output, so a step or a loop does not depend on a magic word.' },
  { id: 'gitlab', group: 'planned', name: 'GitLab', icon: 'branch', description: 'Issues and merge requests as the start of a run.' },
  { id: 'jira', group: 'planned', name: 'Jira', icon: 'file', description: 'Tickets as the start of a run, with results posted back.' },
]

/** The entries of each section that has any, in page order. */
export function groupIntegrations(entries: readonly IntegrationEntry[]): { id: IntegrationGroup; label: string; hint: string; entries: IntegrationEntry[] }[] {
  return INTEGRATION_GROUPS.map((g) => ({ ...g, entries: entries.filter((e) => e.group === g.id) })).filter((g) => g.entries.length > 0)
}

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
