/**
 * The end-to-end specs a run's change adds or changes, for a `changedSpecs` command step (ADR-0156): git's changed paths since the run
 * left its base, filtered by `shared/changed-specs.ts`, then each one checked on disk through `resolveProjectPath` (a plain relative
 * path, its real folder inside the project, the file itself not a link). A spec that is gone, a link or outside the folder is left out;
 * a git failure is thrown, so the step fails instead of passing with nothing run.
 */
import { changedSpecArgs } from '@shared/changed-specs'
import { gitChangedSince } from './git'
import { resolveProjectPath } from './project-files'

/**
 * `planned` are the specs the plan named (ADR-0159): model text, so they go through the same filter and the same check on disk as git's
 * paths, and only existing end-to-end specs are kept. They add to the changed ones and never replace them.
 */
export async function listChangedSpecs(folder: string, base: string | undefined, planned: readonly string[] = []): Promise<string[]> {
  const kept: string[] = []
  for (const spec of changedSpecArgs([...(await gitChangedSince(folder, base)), ...planned]))
    if (await resolveProjectPath(folder, spec, 'file').then(() => true, () => false)) kept.push(spec)
  return kept
}
