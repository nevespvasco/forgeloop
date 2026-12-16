import type { DeviceStepConfig, Factory, Step } from '@shared/domain'
import { appRunOf, deviceStepNeedsProject } from '@shared/domain-helpers'
import { flattenSteps, isContainer } from './steps'

/** Why a step is worse off, or fails, without a project folder. */
export type FolderNeed = 'files' | 'diff' | 'artifacts' | 'command' | 'device' | 'quality' | 'pull-request'

export interface FolderUse {
  stepId: string
  title: string
  needs: FolderNeed[]
}

const FILES = /\{\{\s*files\s*\}\}/
const DIFF = /\{\{\s*diff\s*\}\}/
/** The fenced-block convention artifacts are parsed from (see shared/artifacts.ts): ```ts file=src/a.ts */
const ARTIFACT_BLOCK = /```[^\n`]*\b(?:file|path|filename)=/

/** What a single step reads from or writes to the project folder. Disabled steps and containers need nothing. */
export function stepFolderNeeds(step: Step): FolderNeed[] {
  if (step.disabled || isContainer(step)) return []
  if (step.kind === 'command') return ['command']
  if (step.kind === 'quality') return ['quality']
  if (step.kind === 'pull-request') return ['pull-request']
  // A device step only needs the folder for the actions that use project files (install, tests).
  if (step.kind === 'device') {
    const app = appRunOf(step)
    // The web part starts the dev server in the folder; the mobile parts only need it for an install or tests.
    const needs = Boolean(app?.web) || (['android', 'ios'] as const).some((platform) => app?.[platform] && deviceStepNeedsProject({ ...(app[platform] as DeviceStepConfig), platform }))
    return needs ? ['device'] : []
  }
  const text = `${step.system}\n${step.prompt}`
  const needs: FolderNeed[] = []
  if (FILES.test(text)) needs.push('files')
  if (DIFF.test(text)) needs.push('diff')
  if (ARTIFACT_BLOCK.test(text)) needs.push('artifacts')
  return needs
}

/** Steps (loop and parallel bodies included) that use the project folder, in run order. */
export function stepsUsingFolder(steps: readonly Step[]): FolderUse[] {
  const flat = flattenSteps(steps)
  const disabledContainers = new Set(flat.filter((f) => f.step.disabled && isContainer(f.step)).map((f) => f.step.id))
  return flat
    .filter((f) => !disabledContainers.has(f.loopId ?? f.groupId ?? ''))
    .map(({ step }) => ({ stepId: step.id, title: step.title, needs: stepFolderNeeds(step) }))
    .filter((use) => use.needs.length > 0)
}

/** Steps that would run with an empty context, or fail, because the factory has no folder. Empty when it has one. */
export function missingFolderUses(factory: Pick<Factory, 'context' | 'steps'>): FolderUse[] {
  return factory.context.projectPath ? [] : stepsUsingFolder(factory.steps)
}

/** Matches the engine: building {{files}} without a folder stops the run, {{diff}} renders empty, commands cannot run. */
const CONSEQUENCE: Record<FolderNeed, string> = {
  files: 'steps that read {{files}} fail',
  diff: '{{diff}} is empty',
  artifacts: 'proposed files cannot be applied',
  command: 'command steps fail',
  quality: 'code quality steps fail',
  device: 'device steps that install an app or run tests fail',
  'pull-request': 'pull request steps fail'
}

/** One plain sentence about what goes wrong without a folder, e.g. "Steps that read {{files}} fail and command steps fail." */
export function describeMissingFolder(uses: readonly FolderUse[]): string {
  const needs = (Object.keys(CONSEQUENCE) as FolderNeed[]).filter((need) => uses.some((use) => use.needs.includes(need)))
  const parts = needs.map((need) => CONSEQUENCE[need])
  if (parts.length === 0) return ''
  const sentence = parts.length === 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`
}

/** True when the run cannot succeed without a folder (it stops at a {{files}} or command step), not just runs worse. */
export function folderBlocksRun(uses: readonly FolderUse[]): boolean {
  return uses.some((use) => use.needs.includes('files') || use.needs.includes('command') || use.needs.includes('device') || use.needs.includes('pull-request'))
}
