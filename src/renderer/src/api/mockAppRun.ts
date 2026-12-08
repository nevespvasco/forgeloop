import type { AppRunConfig, AppRunStatus, Project } from '@shared/domain'
import { appPlatformsOf, appRunIssues } from '@shared/domain-helpers'

/**
 * The in-memory stand-in for the app's "Run app" service in the browser preview (`dev:ui`). It keeps the same states the real
 * one reports (starting, ready, stopped, failed) so the buttons can be tried without a dev server.
 */
const statuses = new Map<string, AppRunStatus>()
const listeners = new Set<(status: AppRunStatus) => void>()
const key = (projectId: string, platform: string) => `${projectId}:${platform}`
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function set(status: AppRunStatus): void {
  statuses.set(key(status.projectId, status.platform), status)
  for (const listener of listeners) listener(status)
}

export const mockAppRun = {
  list: (): AppRunStatus[] => [...statuses.values()].map((status) => ({ ...status })),
  subscribe(listener: (status: AppRunStatus) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  /** A "Run the app" step left a server running (keep: until stopped). */
  leaveRunning(projectId: string, url: string, runId: string): void {
    set({ projectId, platform: 'web', state: 'ready', url, startedBy: 'user', runId, startedAt: Date.now() })
  },
  async start(project: Project): Promise<AppRunStatus[]> {
    const config: AppRunConfig | undefined = project.runApp
    if (!config) throw new Error('Choose where to run the app first (web, Android or iOS).')
    const issue = Object.values(appRunIssues(config))[0]
    if (issue) throw new Error(issue)
    const platforms = appPlatformsOf(config)
    for (const platform of platforms) set({ projectId: project.id, platform, state: 'starting', startedBy: 'user', startedAt: Date.now() })
    await wait(900)
    for (const platform of platforms) {
      const url = platform === 'web' ? config.web?.url : undefined
      set({ projectId: project.id, platform, state: 'ready', startedBy: 'user', startedAt: Date.now(), ...(url ? { url } : {}), ...(platform !== 'web' ? { detail: platform === 'ios' ? 'iPhone 16 (iOS 18.2)' : 'Pixel_8_API_35' } : {}) })
    }
    return mockAppRun.list().filter((status) => status.projectId === project.id)
  },
  async stop(projectId: string): Promise<void> {
    for (const status of [...statuses.values()]) if (status.projectId === projectId && (status.state === 'ready' || status.state === 'starting')) set({ ...status, state: 'stopped' })
  },
  suggest(): AppRunConfig {
    return { web: { command: 'npm run dev', url: 'http://localhost:5173', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false } }
  }
}
