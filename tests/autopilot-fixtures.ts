import { autonomousPolicy } from '../src/shared/autonomy-helpers'
import { FactorySchema, type Factory, type Project, type Step } from '../src/shared/domain'

export const NOTION_USER = 'dddddddd111122223333444444444444'

export function pullRequestStep(over: Partial<Step> = {}): Step {
  return {
    id: 'pr', title: 'Open the pull request', kind: 'pull-request', prompt: '', system: '', gate: 'none', remember: false, disabled: false,
    pullRequest: { afterOpen: { follow: true, autoFix: true, fixFactoryId: 'fix' } },
    ...over
  } as Step
}

/** A factory that passes every unattended-work check, for the role asked. */
export function readyFactory(id: string, projectId: string, role: 'work' | 'fix', over: Record<string, unknown> = {}): Factory {
  const policy = autonomousPolicy()
  policy.gates.checks = ['npm test']
  if (role === 'fix') policy.gates.push = 'auto'
  return FactorySchema.parse({
    id, name: id === 'work' ? 'Autopilot work' : 'Autopilot fix', createdAt: 1, updatedAt: 1, projectId,
    steps: role === 'work' ? [{ id: 'impl', title: 'Implement', kind: 'generate', prompt: 'do {{item}}' }, pullRequestStep()] : [{ id: 'fix', title: 'Fix', kind: 'generate', prompt: 'fix' }],
    autonomy: policy,
    unattendedCommandAccess: true,
    workspace: { mode: 'worktree' },
    ...over
  })
}

export function projectWith(over: Partial<Project> = {}): Project {
  return { id: 'proj', name: 'Proj', path: '/work/proj', context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true }, templateIds: [], createdAt: 1, updatedAt: 1, ...over } as Project
}

export const intake = { assigneeProperty: 'Owner', assigneeUserId: NOTION_USER, statusProperty: 'Status', readyValues: ['Ready'] }
