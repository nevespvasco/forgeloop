/**
 * The Home chat: a conversation that drafts one factory (ADR-0087). Pure, so it is tested without React; relative imports
 * only (the Vitest config has no `@/` alias). Nothing here is stored: the conversation lives as long as the page.
 */
import type { SetupProposal } from '@shared/api'
import type { Factory, Settings } from '@shared/domain'
import { uniqueFactoryName } from '@shared/domain-helpers'
import { applyFactoryDefaults } from '@shared/factory-defaults-helpers'
import { applyPresetTiers, presetKindTiers, presetName } from '@shared/model-presets'
import { blankFactory } from './blankFactory'
import { applySetupChange } from './factoryFlow'

export type ChatTurn =
  | { id: string; role: 'user'; text: string }
  | { id: string; role: 'assistant'; kind: 'proposal'; proposal: SetupProposal }
  | { id: string; role: 'assistant'; kind: 'error'; message: string }

/** Longest brief sent to the planner; the oldest follow-ups are dropped first, the first request never. */
export const MAX_BRIEF_CHARS = 8000

/**
 * What the planner is asked: the first request is the task, and every later message is a change to the draft, in order.
 * The planner takes one text (ADR-0043), so the conversation is folded into it.
 */
export function composeBrief(requests: readonly string[]): string {
  const asked = requests.map((r) => r.trim()).filter(Boolean)
  const [first, ...rest] = asked
  if (first === undefined) return ''
  let changes = rest
  const build = (list: readonly string[]): string =>
    list.length === 0 ? first : `${first}\n\nChanges asked for after the first draft, in order:\n${list.map((c) => `- ${c.replace(/\n+/g, ' ')}`).join('\n')}`
  let brief = build(changes)
  while (brief.length > MAX_BRIEF_CHARS && changes.length > 0) {
    changes = changes.slice(1)
    brief = build(changes)
  }
  return brief.slice(0, MAX_BRIEF_CHARS)
}

/** The user's messages so far, in order. */
export function userRequests(turns: readonly ChatTurn[]): string[] {
  return turns.flatMap((t) => (t.role === 'user' ? [t.text] : []))
}

/** The newest proposal, which is what "Create factory" builds. */
export function latestProposal(turns: readonly ChatTurn[]): SetupProposal | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]
    if (turn?.role === 'assistant' && turn.kind === 'proposal') return turn.proposal
  }
  return undefined
}

/** A name for the proposal: the model's, else the start of the first request, made unique in the project. */
export function proposalName(proposal: SetupProposal, firstRequest: string, factories: readonly Pick<Factory, 'id' | 'name' | 'projectId'>[], projectId: string): string {
  const suggested = (proposal.name ?? '').trim() || firstRequest.trim().split('\n')[0]?.slice(0, 60).trim() || 'New factory'
  return uniqueFactoryName(suggested.slice(0, 80), factories, projectId)
}

interface Build {
  projectId: string
  /** The first request: it becomes the factory's task, so the Task tab is already filled in. */
  task: string
  name: string
  settings: Settings | null | undefined
}

/**
 * The factory the conversation ends in: the project's defaults (not its folder and files, which the project decides), every
 * proposed step with a tier (the model's where it gave one, the preset's otherwise; ADR-0051), the strategy and the skills.
 */
export function factoryFromProposal(proposal: SetupProposal, { projectId, task, name, settings }: Build): Factory {
  const defaults = settings?.factoryDefaults
  const saved = settings?.savedPresets
  const base = applyFactoryDefaults(
    { ...blankFactory({ name, description: proposal.description ?? '' }), projectId, task: task.trim() },
    defaults ? { ...defaults, context: undefined, workspace: undefined } : undefined,
    saved
  )
  const steps = applyPresetTiers(proposal.steps, presetKindTiers(base.modelPreset, saved), presetName(base.modelPreset, saved), { onlyUntiered: true })
  return applySetupChange(base, { modelStrategy: proposal.modelStrategy, steps: { steps, mode: 'replace' }, skills: proposal.skills })
}
