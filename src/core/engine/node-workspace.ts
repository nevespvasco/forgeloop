import { StagingOverlay } from '../acp/overlay'
import { argvOf, TerminalManager } from '../acp/terminals'
import { writeArtifact } from '../artifacts'
import { resolveDevicePaths } from '../devices/device-paths'
import type { WorkspaceKit } from './engine'

/** The app's `host.workspace`: staged files, terminals and artifact writes on this machine (ADR-0054). */
export const nodeWorkspace: WorkspaceKit = {
  overlay: (projectPath) => new StagingOverlay(projectPath),
  terminals: (projectPath, policy) => new TerminalManager(projectPath, policy),
  writeArtifact,
  argvOf,
  resolveDevicePaths
}
