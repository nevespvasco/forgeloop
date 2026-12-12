import type { AutopilotRecord, AutopilotStatus, NotionBoardInfo, NotionUser } from '@shared/autopilot'
import { autopilotIssues, fixFactoryIdOf, isActiveAutopilotState } from '@shared/autopilot-helpers'
import { AutopilotConfigSchema, type Factory, type GithubSettings, type Project, type WorkItemRef } from '@shared/domain'
import { resolveFactory } from '@shared/project-helpers'
import { workItemKey } from '@shared/work'
import type { FactoryApi } from '@shared/api'

/**
 * The in-memory stand-in for project autopilot in the browser preview (`dev:ui`). It applies the same rules as the core
 * (`autopilotIssues`: what stops it from being switched on) so the panel can be tried, but it never starts a run.
 */
const USERS: NotionUser[] = [
  { id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', name: 'Ana Costa', email: 'ana@example.com' },
  { id: 'b1b2c3d4e5f60718293a4b5c6d7e8f91', name: 'Rui Alves', email: 'rui@example.com' }
]
const BOARD: NotionBoardInfo = {
  title: 'Sprint board',
  people: ['Owner', 'Reviewer'],
  statuses: [
    { name: 'Status', type: 'status', options: ['Backlog', 'Ready', 'In progress', 'Done'] },
    { name: 'Phase', type: 'select', options: ['Discovery', 'Build', 'Ship'] }
  ]
}

export interface MockAutopilotDeps {
  projects: Map<string, Project>
  factories: Map<string, Factory>
  /** The app-wide GitHub settings as they are now (read on every call: the mock's settings object is replaced on save). */
  github(): GithubSettings
  paused(): boolean
  latency<T>(value: T): Promise<T>
  clone<T>(value: T): T
}

export function createMockAutopilot(deps: MockAutopilotDeps): FactoryApi['autopilot'] {
  const records = new Map<string, AutopilotRecord>()
  const checks = new Map<string, number>()
  const recordKey = (projectId: string, ref: WorkItemRef) => `${projectId}|${workItemKey(ref)}`

  const project = (id: string): Project => {
    const found = deps.projects.get(id)
    if (!found) throw new Error('Project not found.')
    return found
  }

  /** A factory as it runs: a project's factory takes the project's workspace, as in the core (ADR-0043, ADR-0046). */
  const effectiveFactory = (id: string): Factory | undefined => {
    const stored = deps.factories.get(id)
    return stored?.projectId ? resolveFactory(stored, deps.projects.get(stored.projectId)) : stored
  }

  const issuesFor = (p: Project): string[] => {
    const config = AutopilotConfigSchema.parse(p.autopilot ?? {})
    const workFactory = config.factoryId ? effectiveFactory(config.factoryId) : undefined
    const fixFactoryId = workFactory ? fixFactoryIdOf(workFactory) : undefined
    return autopilotIssues({ intake: config.notion, workFactory, fixFactoryId, fixFactory: fixFactoryId ? effectiveFactory(fixFactoryId) : undefined, projectId: p.id, github: deps.github() })
  }

  const statusOf = (p: Project): AutopilotStatus => {
    const config = AutopilotConfigSchema.parse(p.autopilot ?? {})
    const last = checks.get(p.id)
    return deps.clone({
      config: { enabled: config.enabled, source: config.source, ...(config.notion ? { notion: config.notion } : {}), ...(config.factoryId ? { factoryId: config.factoryId } : {}), intervalMinutes: config.intervalMinutes },
      issues: config.enabled || config.factoryId || config.notion ? issuesFor(p) : [],
      records: [...records.values()].filter((r) => r.projectId === p.id),
      paused: deps.paused(),
      ...(last ? { lastCheckAt: last } : {}),
      ...(config.enabled && last ? { nextCheckAt: last + config.intervalMinutes * 60_000 } : {})
    })
  }

  return {
    users: () => deps.latency(deps.clone(USERS)),
    board: () => deps.latency(deps.clone(BOARD)),
    records: () => deps.latency(deps.clone([...records.values()])),
    status: (projectId) => deps.latency(statusOf(project(projectId))),
    async configure(projectId, input) {
      const p = project(projectId)
      const parsed = AutopilotConfigSchema.safeParse(input)
      if (!parsed.success) throw new Error('Those autopilot settings are not valid.')
      const next: Project = { ...p, autopilot: parsed.data, updatedAt: Date.now() }
      if (parsed.data.enabled) {
        const issues = issuesFor(next)
        if (issues.length > 0) throw new Error(`Autopilot cannot be switched on yet. ${issues.join(' ')}`)
      }
      deps.projects.set(p.id, next)
      return deps.latency(statusOf(next))
    },
    async checkNow(projectId) {
      const p = project(projectId)
      if (p.autopilot?.enabled && !deps.paused()) checks.set(p.id, Date.now())
      return deps.latency(statusOf(p))
    },
    async retry(projectId, ref) {
      const key = recordKey(projectId, ref)
      const record = records.get(key)
      if (record && isActiveAutopilotState(record.state)) throw new Error('That task is still in progress.')
      records.delete(key)
      return deps.latency(statusOf(project(projectId)))
    }
  }
}
