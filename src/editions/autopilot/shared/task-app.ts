import { isLoopbackHttpUrl, splitCommandLine } from '@shared/domain-helpers'
import type { EditionProjectConfig } from './types'

/**
 * The rules for the command that runs a task's app (ADR-0134), shared by the setup form and the core. A blank command means "not set".
 * The command is never a shell line: it is split into a program and its arguments, so it must parse; the address is this computer only.
 */
export function appIssues(app: EditionProjectConfig['app']): string[] {
  if (!app?.command.trim()) return []
  const issues: string[] = []
  if (!splitCommandLine(app.command.trim())?.length) issues.push('The command to start the app could not be read. Close the quotes in it.')
  if (!isLoopbackHttpUrl(app.url.trim())) issues.push('The app address must be on this computer, like http://localhost:5173.')
  return issues
}

/** The config with a blank app command dropped, so "not set" is stored one way. */
export function normalizeApp(config: EditionProjectConfig): EditionProjectConfig {
  const { app, ...rest } = config
  return app?.command.trim() ? { ...rest, app: { command: app.command.trim(), url: app.url.trim() } } : rest
}
