import type { DoctorCheck, IntegrationStatus, Settings } from '@shared/domain'
import type { ProjectCard } from '@autopilot/shared/api'
import type { Route } from './route'

/** What a new installation still needs before the first task can run by itself, in order, each with the place that does it. */
export interface StartStep {
  id: 'provider' | 'github' | 'source' | 'project' | 'setup' | 'on'
  label: string
  hint: string
  done: boolean
  action: string
  route: Route
}

export interface StartFacts {
  /** The computer check: a command line tool that is switched on is only a provider when it is installed. */
  checks: readonly Pick<DoctorCheck, 'id' | 'status'>[]
  statuses: readonly Pick<IntegrationStatus, 'kind' | 'enabled' | 'configured'>[]
  settings: Pick<Settings, 'integrations'>
  projects: readonly Pick<ProjectCard, 'id' | 'enabled' | 'ready'>[]
}

export function startSteps({ checks, statuses, settings, projects }: StartFacts): StartStep[] {
  const ready = (kind: string): boolean => statuses.some((s) => s.kind === kind && s.enabled && s.configured)
  const ci = settings.integrations.github.ci
  const vaults = settings.integrations.obsidian.enabled && settings.integrations.obsidian.vaults.length > 0
  const first = projects.find((p) => !p.ready) ?? projects[0]
  const toProject: Route = first ? { view: 'projects', projectId: first.id } : { view: 'projects' }
  return [
    { id: 'provider', label: 'Choose where the models come from', hint: 'An API key, or a command line tool you are signed in to.', done: checks.some((c) => c.id === 'providers' && c.status === 'ok'), action: 'Open providers', route: { view: 'settings', tab: 'providers' } },
    { id: 'github', label: 'Connect GitHub', hint: 'Pull requests are opened there. Following and fixing their checks must be on.', done: ready('github') && ci?.watch === true && ci.autoFix === true, action: 'Set up GitHub', route: { view: 'settings', tab: 'integrations', integration: 'github' } },
    { id: 'source', label: 'Connect the tool your tasks are in', hint: 'Linear, Notion or an Obsidian vault.', done: ready('linear') || ready('notion') || vaults, action: 'Open integrations', route: { view: 'settings', tab: 'integrations' } },
    { id: 'project', label: 'Add a project', hint: 'A folder on this computer with a git repository.', done: projects.length > 0, action: 'Open projects', route: { view: 'projects' } },
    { id: 'setup', label: 'Say which tasks to take and where to merge', hint: 'The states that mean "ready", and the branch the work lands on.', done: projects.some((p) => p.ready), action: 'Set up the project', route: toProject },
    { id: 'on', label: 'Switch the project on', hint: 'From then on it takes ready tasks by itself.', done: projects.some((p) => p.enabled), action: 'Open the project', route: toProject }
  ]
}
