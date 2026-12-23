import { ClipboardList, GitBranch, GitMerge, GitPullRequest, Lock, ShieldCheck, UserCheck } from 'lucide-react'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import type { ProjectTab } from '../lib/route'
import { projectRoute, type RouteStop } from '../lib/setup'

const ICON: Record<RouteStop['id'], typeof Lock> = { source: ClipboardList, branch: GitBranch, checks: ShieldCheck, 'pull-request': GitPullRequest, approval: UserCheck, merge: GitMerge, production: Lock }

/** The kind of step each place is, so it has the colour it has in a task's drawing. */
const KIND: Record<RouteStop['id'], string> = { source: 'task', branch: 'implement', checks: 'check', 'pull-request': 'pull-request', approval: 'approval', merge: 'merge', production: 'none' }

/** The way a task goes through this project, drawn from its settings. Each place opens the part of the setup that decides it. */
export function ProjectRoute({ config, onOpen }: { config: EditionProjectConfig; onOpen(tab: ProjectTab): void }) {
  return (
    <ol className="ap-route" aria-label="The way of a task through this project">
      {projectRoute(config).map((stop) => {
        const Icon = ICON[stop.id]
        return (
          <li key={stop.id}>
            <button type="button" onClick={() => onOpen(stop.tab)}>
              <span className="ap-tile" data-kind={KIND[stop.id]} aria-hidden="true"><Icon /></span>
              <strong>{stop.title}</strong>
              <small>{stop.text}</small>
            </button>
          </li>
        )
      })}
    </ol>
  )
}
