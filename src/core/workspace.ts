import type { Factory, RunWorkspace, WorkOrigin } from '@shared/domain'
import { branchNameFor, itemLabel } from '@shared/workspace-helpers'
import { AppError } from './errors'
import { gitCreateBranch, gitStatus, gitWorktreeAdd } from './git'

/**
 * The folder a run works in, made before its first step when the factory asks for its own branch or worktree
 * (ADR-0033). The branch name comes from the factory's pattern (fixed tokens only) and is validated by git itself.
 * Returns undefined for `folder` mode: the run works in the project folder as it is.
 */
export async function prepareWorkspace(input: {
  factory: Factory
  runId: string
  origin?: WorkOrigin
  /** The remote that was just fetched for this start: the worktree starts from what it has (ADR-0174). */
  fetched?: string
}): Promise<RunWorkspace | undefined> {
  const config = input.factory.workspace
  if (!config || config.mode === 'folder') return undefined
  const sourcePath = input.factory.context.projectPath
  if (!sourcePath) throw new AppError('This factory works on its own branch, so it needs a project folder. Choose one in Setup → Project.', 'config')
  const status = await gitStatus(sourcePath)
  if (!status.isRepo) throw new AppError('This factory works on its own branch, but the project folder is not a git repository.', 'invalid')

  const branch = branchNameFor(config.branchPattern, { factory: input.factory.name, run: input.runId, item: itemLabel(input.origin) })
  // A detached HEAD has no branch to merge back into; the pull request step then asks GitHub for the default branch.
  const base = config.baseBranch?.trim() || (status.branch && status.branch !== 'HEAD' ? status.branch : undefined)

  if (config.mode === 'branch') {
    await gitCreateBranch(sourcePath, branch)
    return { mode: 'branch', sourcePath, path: sourcePath, branch, ...(base ? { base } : {}) }
  }
  if (!config.worktreeRoot?.trim()) throw new AppError('This factory works in a worktree, so it needs a folder for it. Choose one in Setup → Project.', 'config')
  const made = await gitWorktreeAdd({ projectPath: sourcePath, root: config.worktreeRoot, branch, ...(base ? { base } : {}), ...(input.fetched ? { remote: input.fetched, preferRemote: true } : {}) })
  return { mode: 'worktree', sourcePath, path: made.path, branch: made.branch, ...(base ? { base } : {}) }
}
