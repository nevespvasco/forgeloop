import { useMemo } from 'react'
import type { AppRunStatus, Project } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotSingleton, hotStore } from './hot'
import { useCatalog } from './catalog'
import { toast } from './toasts'

interface AppRunState {
  /** What each project's app is doing, by `projectId:platform`. */
  statuses: Record<string, AppRunStatus>
  put(status: AppRunStatus): void
  replace(all: readonly AppRunStatus[]): void
}

const keyOf = (status: Pick<AppRunStatus, 'projectId' | 'platform'>) => `${status.projectId}:${status.platform}`

export const useAppRun = hotStore<AppRunState>(import.meta.hot, 'appRun.store', (set) => ({
  statuses: {},
  put: (status) => set((state) => ({ statuses: { ...state.statuses, [keyOf(status)]: status } })),
  replace: (all) => set({ statuses: Object.fromEntries(all.map((status) => [keyOf(status), status])) })
}))

const sync = hotSingleton(import.meta.hot, 'appRun.sync', () => ({ handler: undefined as ((s: AppRunStatus) => void) | undefined }))
sync.handler = (status) => useAppRun.getState().put(status)

/** Subscribes to state changes of the apps projects run and loads the current ones. Returns unsubscribe. */
export function startAppRunSync(): () => void {
  const unsubscribe = api.onAppRunStatus((status) => sync.handler?.(status))
  api.appRun
    .status()
    .then((all) => {
      // A push that arrived meanwhile is newer than this answer.
      const known = useAppRun.getState().statuses
      useAppRun.getState().replace(all.filter((status) => !known[keyOf(status)]))
      for (const status of Object.values(known)) useAppRun.getState().put(status)
    })
    .catch(() => undefined)
  return unsubscribe
}

/** The statuses of one project, in platform order. */
export function useProjectApp(projectId: string | undefined): AppRunStatus[] {
  const statuses = useAppRun((state) => state.statuses)
  return useMemo(() => (['web', 'android', 'ios'] as const).flatMap((platform) => (projectId ? (statuses[`${projectId}:${platform}`] ?? []) : [])), [statuses, projectId])
}

export const isLive = (status: AppRunStatus): boolean => status.state === 'starting' || status.state === 'ready'

/** Starts what the project's Run app settings say. Failures show on the button; this adds a toast for the first one. */
export async function runProjectApp(project: Project): Promise<void> {
  try {
    const result = await api.appRun.start(project.id)
    for (const status of result) useAppRun.getState().put(status)
    const failed = result.find((status) => status.state === 'failed')
    if (failed) toast.error(`Could not start the ${failed.platform === 'ios' ? 'iOS' : failed.platform === 'web' ? 'web' : 'Android'} app`, failed.detail ?? undefined)
  } catch (error) {
    toast.error('Could not run the app', errorMessage(error))
  }
}

export async function stopProjectApp(projectId: string): Promise<void> {
  try {
    await api.appRun.stop(projectId)
  } catch (error) {
    toast.error('Could not stop the app', errorMessage(error))
  }
}

export async function openProjectApp(projectId: string): Promise<void> {
  try {
    await api.appRun.open(projectId)
  } catch (error) {
    toast.error('Could not open the app', errorMessage(error))
  }
}

/** Saves the project's Run app settings (`undefined` clears them). */
export async function saveRunApp(project: Project, runApp: Project['runApp']): Promise<Project> {
  const { runApp: _old, ...rest } = project
  const saved = await api.projects.save(runApp ? { ...rest, runApp } : rest)
  useCatalog.getState().upsertProject(saved)
  return saved
}
