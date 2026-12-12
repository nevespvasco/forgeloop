import { extractTaskIds } from '@autopilot/shared/promotion'
import { expectedBefore, mayMove, stateFor } from '@autopilot/shared/state-map'
import type { EditionProjectConfig, TaskRow } from '@autopilot/shared/types'
import type { TaskSourcePort, TaskStorePort } from './ports'

/**
 * The promotion check (ADR-0097): one look per project at what reached production, to move merged tasks to their last state.
 * It only reads production: a deployment, a release or a branch. A task that no longer sits where the agent left it is not
 * touched, and a task needs a merge commit or its id in what reached production to count.
 */

export interface PromotionDeps {
  store: TaskStorePort
  source(projectId: string): TaskSourcePort | undefined
  /** The repository of the project, from its folder's remote. */
  repoOf(projectId: string): Promise<string | undefined>
  github: {
    liveDeployment(repo: string, environment: string): Promise<{ sha: string } | undefined>
    latestRelease(repo: string): Promise<{ tag: string } | undefined>
    branchHead(repo: string, branch: string): Promise<string | undefined>
    compare(repo: string, base: string, head: string): Promise<{ status: 'ahead' | 'identical' | 'behind' | 'diverged' | 'unknown'; commits: { sha: string; message: string }[] }>
  }
  now?(): number
}

const MAX_PER_CHECK = 50

/** The ref that stands for "what is in production now", per the signal. */
async function liveRef(deps: PromotionDeps, repo: string, config: EditionProjectConfig): Promise<string | undefined> {
  const signal = config.promotion
  switch (signal.kind) {
    case 'none':
      return undefined
    case 'deployment':
      return (await deps.github.liveDeployment(repo, signal.environment))?.sha
    case 'release':
      return (await deps.github.latestRelease(repo))?.tag
    case 'branch':
      return deps.github.branchHead(repo, signal.branch)
  }
}

export function createPromotionCheck(deps: PromotionDeps): { check(projectId: string): Promise<string[]> } {
  const now = deps.now ?? Date.now
  return {
    /** Returns the ids of the tasks moved to their last state. */
    async check(projectId) {
      const config = await deps.store.getConfig(projectId)
      if (!config.enabled || config.promotion.kind === 'none') return []
      const waiting = (await deps.store.tasks(projectId)).filter((r) => r.phase === 'merged' && r.mergedSha).slice(0, MAX_PER_CHECK)
      if (waiting.length === 0) return []
      const repo = await deps.repoOf(projectId)
      if (!repo) return []
      const head = await liveRef(deps, repo, config)
      if (!head) return []

      // Nothing new to read when production has not moved and nothing was merged since the last look.
      const [cursorHead, cursorAt] = ((await deps.store.cursor(projectId)) ?? '').split('@')
      if (cursorHead === head && waiting.every((r) => (r.mergedAt ?? 0) <= Number(cursorAt ?? 0))) return []

      const promoted: string[] = []
      for (const row of waiting) {
        const result = await deps.github.compare(repo, row.mergedSha as string, head).catch(() => undefined)
        if (!result) continue
        const reached = result.status === 'ahead' || result.status === 'identical' || result.commits.some((c) => extractTaskIds(c.message).includes(row.taskId))
        if (!reached) continue
        await promote(row, config)
        promoted.push(row.taskId)
      }
      await deps.store.setCursor(projectId, `${head}@${now()}`)
      return promoted
    }
  }

  async function promote(row: TaskRow, config: EditionProjectConfig): Promise<void> {
    const target = stateFor('promoted', config.stateMap)
    const source = deps.source(row.projectId)
    if (target && source && row.ref) {
      const task = { id: row.taskId, ref: row.ref }
      const current = await source.currentState(task).catch(() => undefined)
      if (mayMove(current, expectedBefore('promoted', config.stateMap, config.readyStates))) await source.moveTo(task, target).catch(() => undefined)
    }
    await deps.store.upsertTask({ ...row, phase: 'promoted', ...(target ? { agentState: target } : {}) })
  }
}
