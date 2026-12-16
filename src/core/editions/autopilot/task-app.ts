import type { AppRunStatus, Run } from '@shared/domain'
import type { TaskAppView } from '@autopilot/shared/api'
import { appIssues } from '@autopilot/shared/task-app'
import type { EditionProjectConfig, TaskRow } from '@autopilot/shared/types'
import { AppError, isAbort } from '../../errors'
import type { AppRunManager } from '../../app-run/manager'

/** The part of the app-run manager this needs (a fake in tests). */
export type TaskAppRuns = Pick<AppRunManager, 'startWeb' | 'stop' | 'status' | 'runningUrl' | 'output'>

export interface TaskAppDeps {
  appRuns: TaskAppRuns
  task(projectId: string, taskId: string): Promise<TaskRow | undefined>
  config(projectId: string): Promise<EditionProjectConfig>
  run(runId: string): Promise<Run | null | undefined>
  /** Whether a folder is there (a worktree is removed once its task is merged). */
  isDir(path: string): Promise<boolean>
  openExternal?(url: string): Promise<void>
}

const OUTPUT_CHARS = 4000
const READY_TIMEOUT_SEC = 120

/**
 * The key the app-run manager keeps a task's server under: one per project, apart from the key a run's own "Run the app" step uses
 * (the project id), so neither ever reuses or replaces the other's server.
 */
export const taskAppKey = (projectId: string): string => `task-app:${projectId}`

const origin = (url: string): string => {
  try {
    const u = new URL(url)
    return `${u.hostname === '127.0.0.1' || u.hostname === '[::1]' ? 'localhost' : u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`
  } catch {
    return url
  }
}

/**
 * Runs a task's app from the task's worktree on a person's press, to see what the task has done so far (ADR-0134).
 *
 * The folder is the worktree of the task's stored run, the command and address are the project's saved setup: the window only names
 * the task. The command is split into a program and its arguments (never a shell), the address is loopback only, and a server that
 * Forgeloop did not start for this task is never taken for it (`refuseReuse`). One task's app per project at a time: starting
 * another task's stops the first. The server stays until the person stops it, the worktree is removed, a run of the project needs
 * the same address, or the app quits.
 */
export function createTaskApps(deps: TaskAppDeps) {
  /** Which task each project's server was started for, and from which folder. */
  const started = new Map<string, { taskId: string; cwd: string; url: string; command: string }>()

  const statusOf = (projectId: string): AppRunStatus | undefined => deps.appRuns.status().find((s) => s.projectId === taskAppKey(projectId) && s.platform === 'web')

  /** The worktree folder of a task, or why there is none. */
  const worktreeOf = async (row: TaskRow): Promise<{ path: string } | { why: string }> => {
    const runIds = [row.fixRunId, row.runId].filter((id): id is string => !!id)
    for (const id of runIds) {
      const run = await deps.run(id)
      if (run?.workspace?.mode !== 'worktree' || !run.workspace.path) continue
      if (await deps.isDir(run.workspace.path)) return { path: run.workspace.path }
      return { why: 'The worktree of this task is gone (it is removed once the task is merged or dropped).' }
    }
    return { why: 'This task has no worktree yet: it gets one when its run starts.' }
  }

  const tail = (projectId: string): string | undefined => {
    const text = deps.appRuns.output(taskAppKey(projectId))
    return text.trim() ? text.slice(-OUTPUT_CHARS) : undefined
  }

  const view = async (projectId: string, taskId: string): Promise<TaskAppView> => {
    const config = await deps.config(projectId)
    const app = config.app
    if (!app?.command.trim()) return { state: 'unavailable', detail: 'Set the command that starts the app in the project setup, under Environment.' }
    const base = { command: app.command, url: app.url }
    const mine = started.get(projectId)
    const status = statusOf(projectId)
    if (mine && mine.taskId === taskId && status) {
      const state = status.state === 'ready' ? 'ready' : status.state === 'starting' ? 'starting' : status.state === 'failed' ? 'failed' : 'stopped'
      const output = tail(projectId)
      return { ...base, url: mine.url, state, ...(status.detail ? { detail: status.detail } : {}), ...(output ? { output } : {}) }
    }
    const row = await deps.task(projectId, taskId)
    if (!row) return { state: 'unavailable', detail: 'This task is no longer on the board.' }
    const where = await worktreeOf(row)
    if ('why' in where) return { ...base, state: 'unavailable', detail: where.why }
    if (mine && mine.taskId !== taskId && status && (status.state === 'ready' || status.state === 'starting'))
      return { ...base, state: 'stopped', detail: `The app of ${mine.taskId} is running. Starting this one stops it.` }
    return { ...base, state: 'stopped' }
  }

  const stopProject = async (projectId: string): Promise<void> => {
    started.delete(projectId)
    await deps.appRuns.stop(taskAppKey(projectId))
  }

  return {
    status: view,

    async start(projectId: string, taskId: string): Promise<TaskAppView> {
      const config = await deps.config(projectId)
      const app = config.app
      if (!app?.command.trim()) throw new AppError('Set the command that starts the app in the project setup, under Environment.', 'config')
      const problems = appIssues(app)
      if (problems.length) throw new AppError(problems.join(' '), 'config')
      const row = await deps.task(projectId, taskId)
      if (!row) throw new AppError('This task is no longer on the board.', 'not-found')
      const where = await worktreeOf(row)
      if ('why' in where) throw new AppError(where.why, 'invalid')

      const mine = started.get(projectId)
      const status = statusOf(projectId)
      const running = status?.state === 'ready' || status?.state === 'starting'
      if (mine && running && mine.taskId === taskId && mine.cwd === where.path && mine.command === app.command && mine.url === app.url) return view(projectId, taskId)
      if (mine || running) await stopProject(projectId)

      started.set(projectId, { taskId, cwd: where.path, url: app.url, command: app.command })
      // The manager records a new status for a start that got as far as the process; a refusal before that (the address already
      // answers, the program cannot be found) leaves the old one, so it must reach the person as an error.
      const before = statusOf(projectId)
      try {
        await deps.appRuns.startWeb({
          projectId: taskAppKey(projectId),
          cwd: where.path,
          config: { command: app.command, url: app.url, readyTimeoutSec: READY_TIMEOUT_SEC, keep: 'until-stopped', open: false, screenshot: false, refuseReuse: true },
          owner: { kind: 'user' },
          signal: new AbortController().signal
        })
      } catch (error) {
        if (isAbort(error)) return view(projectId, taskId)
        // The manager keeps the failed state and the output; the view shows both. Something else on the address is said plainly.
        if (statusOf(projectId) === before) {
          started.delete(projectId)
          throw error instanceof AppError ? error : new AppError(error instanceof Error ? error.message : String(error), 'config')
        }
      }
      return view(projectId, taskId)
    },

    async stop(projectId: string, taskId: string): Promise<TaskAppView> {
      if (started.get(projectId)?.taskId === taskId) await stopProject(projectId)
      return view(projectId, taskId)
    },

    async open(projectId: string, taskId: string): Promise<void> {
      // The address is the one the running server answers on: nothing the window sends reaches the browser.
      const url = started.get(projectId)?.taskId === taskId ? deps.appRuns.runningUrl(taskAppKey(projectId)) : undefined
      if (!url) throw new AppError('The app of this task is not running.', 'invalid')
      if (!deps.openExternal) throw new AppError('This build cannot open the browser.', 'config')
      await deps.openExternal(url)
    },

    /** Before a task's worktree is removed: a server must not keep running in a folder that is going away. */
    async beforeRemove(projectId: string, cwd: string): Promise<void> {
      if (started.get(projectId)?.cwd === cwd) await stopProject(projectId)
    },

    /** Before a run of the project starts: when that run's own app check uses the same address, the task's app gives way to it. */
    async beforeRun(projectId: string, runUrl: string | undefined): Promise<void> {
      const mine = started.get(projectId)
      if (mine && runUrl && origin(mine.url) === origin(runUrl)) await stopProject(projectId)
    }
  }
}

export type TaskApps = ReturnType<typeof createTaskApps>
