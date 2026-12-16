import type { EditionProjectConfig, FollowUpTarget } from './types'

/**
 * Where a project's new tasks go (ADR-0136), in one place for the app and the setup form. Plain code, no Zod: the renderer imports it.
 * Reading, moving and commenting always stay with the source; only the follow-ups a run notes can be written to another tool.
 */

export type FollowUpKind = 'notion' | 'linear' | 'obsidian'

/** The target with "same" spelled out: the tool that receives the follow-ups, and what it was given in the setup. */
export type ResolvedFollowUpTarget =
  | { kind: 'same'; tool: FollowUpKind }
  | Exclude<FollowUpTarget, { kind: 'same' }>

export function resolveFollowUpTarget(config: Pick<EditionProjectConfig, 'source' | 'followUpTarget'>): ResolvedFollowUpTarget {
  const target = config.followUpTarget
  // A target of the same tool as the source is the source itself: a sub-issue in Linear, a note next to the original in Obsidian.
  if (!target || target.kind === 'same' || target.kind === config.source.kind) return { kind: 'same', tool: config.source.kind }
  return target
}

/** The tool that receives the follow-ups. */
export const followUpTool = (config: Pick<EditionProjectConfig, 'source' | 'followUpTarget'>): FollowUpKind => {
  const target = resolveFollowUpTarget(config)
  return target.kind === 'same' ? target.tool : target.kind
}

/** What a target in another tool still needs, in words for the person. A target that is the source needs nothing more. */
export function followUpTargetIssues(config: Pick<EditionProjectConfig, 'source' | 'followUpTarget'>): string[] {
  const target = resolveFollowUpTarget(config)
  if (target.kind === 'linear' && !target.teamKey?.trim()) return ['Say which Linear team the new tasks go to.']
  if (target.kind === 'obsidian') {
    const issues: string[] = []
    if (!target.vaultId) issues.push('Choose the Obsidian vault the new tasks go to.')
    if (!target.folder?.trim()) issues.push('Choose the folder the new task notes go to.')
    return issues
  }
  return []
}
