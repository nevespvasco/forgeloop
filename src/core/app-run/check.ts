import type { AppRunConfig } from '@shared/domain'
import { appPlatformsOf, webConfigIssues } from '@shared/domain-helpers'
import { checkDeviceStep } from '../devices/device-step'

/**
 * What can be wrong with a "Run the app" step without touching the disk, the network or a device. The engine asks before
 * the approval gate, so a half-filled step fails at once and nothing waits for a yes first. Same words the editor uses.
 */
export function checkAppRunStep(title: string, app: AppRunConfig | undefined): string | undefined {
  if (!app) return `Device step "${title}" has no settings.`
  if (appPlatformsOf(app).length === 0) return `Choose where "${title}" runs the app: web, Android or iOS.`
  if (app.web) {
    const issue = Object.values(webConfigIssues(app.web))[0]
    if (issue) return `Web step "${title}": ${issue}`
  }
  for (const platform of ['android', 'ios'] as const) {
    const block = app[platform]
    if (!block) continue
    const problem = checkDeviceStep(title, { ...block, platform })
    if (problem) return problem
  }
  return undefined
}
