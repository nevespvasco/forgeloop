/**
 * What leaves this machine with a factory and what an imported one is allowed to keep. Zod-free, so core and the
 * renderer's mock use the same rules.
 *
 * `FACTORY_FIELD_POLICY` is a `Record` over every field of `Factory`: a new field does not compile until someone says
 * whether it travels. The functions below apply the table; the nested parts a table row cannot say (the project
 * folder inside `context`, a worktree folder inside `workspace`, local levels inside steps) live next to it.
 */
import { DEFAULT_ASK_COMMANDS } from './domain-helpers'
import { stripSecretDefaults } from './context-defaults'
import { supervisedPolicy } from './autonomy-helpers'
import { cleanTierModels } from './model-strategy'
import { isBuiltInPreset, stripLocalLevelRows, stripLocalLevels } from './model-presets'
import type { Factory } from './domain'

/**
 * - `travels`: written to an export and a flow file as it is.
 * - `local`: belongs to this machine or its owner: left out of an export, and never taken from an import.
 * - `reset-on-import`: written to an export, but an import starts again (a new id, no trust, no schedule).
 */
export type FieldPolicy = 'travels' | 'local' | 'reset-on-import'

export const FACTORY_FIELD_POLICY = {
  id: 'reset-on-import',
  name: 'travels',
  description: 'travels',
  templateId: 'travels',
  templateVersion: 'travels', // ADR-0149
  providerId: 'travels',
  model: 'travels',
  modelStrategy: 'travels',
  modelPreset: 'travels', // only a built-in one (ADR-0051)
  tierModels: 'travels', // minus the rows of a level the user made (ADR-0060)
  sessions: 'travels',
  attachScreenshots: 'travels',
  context: 'travels', // minus the project folder; secret defaults stay switched on in an import (ADR-0030)
  inputHint: 'travels',
  steps: 'travels', // minus local levels; no automatic fixing of checks after an import (ADR-0039)
  roles: 'travels', // ADR-0146: minus local levels; an unknown provider is cleared on import, like a step's
  scorers: 'reset-on-import', // ADR-0147: exported as they are; an import switches every one off, so no one else's file spends money
  budget: 'travels',
  trustCommands: 'reset-on-import', // ADR-0010
  commandAccess: 'local', // ADR-0034
  unattendedCommandAccess: 'local', // ADR-0034
  forEach: 'reset-on-import', // ADR-0072: an import follows this machine's default again
  autonomy: 'local', // ADR-0052
  schedule: 'reset-on-import', // arrives disabled
  skills: 'travels',
  allowUserSkills: 'local', // ADR-0020
  workspace: 'travels', // minus the worktree folder
  projectId: 'local', // ADR-0043
  task: 'travels',
  archivedAt: 'local', // ADR-0044
  createdAt: 'reset-on-import',
  updatedAt: 'reset-on-import',
  pinned: 'local'
} as const satisfies Record<keyof Factory, FieldPolicy>

const FIELDS = Object.keys(FACTORY_FIELD_POLICY) as (keyof Factory)[]
const policyOf = (key: keyof Factory): FieldPolicy => FACTORY_FIELD_POLICY[key]
/** What a local field is replaced by in a portable copy: nothing, except where the schema wants a value. */
const LOCAL_VALUE: Partial<Record<keyof Factory, unknown>> = { pinned: false }

/** The copy of a factory that is safe to give to someone else or to commit. Does not change its argument. */
export function toPortable(factory: Factory): Factory {
  const portable: Record<string, unknown> = { ...structuredClone(factory) }
  for (const key of FIELDS) if (policyOf(key) === 'local') portable[key] = LOCAL_VALUE[key]
  return {
    ...(portable as Factory),
    context: { ...factory.context, projectPath: undefined },
    // A preset the user saved lives in this machine's Settings (ADR-0051); only the built-in ones travel.
    modelPreset: isBuiltInPreset(factory.modelPreset) ? factory.modelPreset : undefined,
    ...(factory.workspace ? { workspace: { ...factory.workspace, worktreeRoot: undefined } } : {}),
    // A level the user made lives in this machine's Settings (ADR-0060): steps on one go back to Auto and its rows stay home.
    steps: stripLocalLevels(structuredClone(factory.steps)),
    ...(factory.roles ? { roles: stripLocalLevels(structuredClone(factory.roles)) } : {}),
    tierModels: stripLocalLevelRows(factory.tierModels)
  }
}

export interface ImportRules {
  /** A new id for the imported factory. */
  newId: () => string
  /** The time stamped on it. Defaults to now. */
  now?: number
  /** Provider ids that exist locally; references to unknown providers are cleared. */
  knownProviderIds?: ReadonlySet<string>
  /** Keep an autonomy policy found in the file (Settings → acceptImportedAutonomy). Off: an import always starts `supervised`. */
  keepAutonomy?: boolean
}

/** Clears step-level provider / model choices that name a provider this machine does not have. */
export function scrubStepProviders<T extends { providerId?: string; model?: string; steps?: T[] }>(steps: T[], known: ReadonlySet<string> | undefined): T[] {
  const scrub = (step: T): T => ({
    ...step,
    ...(step.providerId && known && !known.has(step.providerId) ? { providerId: undefined, model: undefined } : {}),
    ...(step.steps ? { steps: step.steps.map(scrub) } : {})
  })
  return steps.map(scrub)
}

/**
 * A pull-request step that came from a file or a template never fixes failing checks by itself: `afterOpen.autoFix`
 * is switched off and the user turns it on here (ADR-0039). Following and the factory choice are kept.
 */
export function stripAfterOpenAutoFix<T extends { pullRequest?: { afterOpen?: { autoFix?: boolean } }; steps?: T[] }>(steps: T[]): T[] {
  const strip = (step: T): T => ({
    ...step,
    ...(step.pullRequest?.afterOpen ? { pullRequest: { ...step.pullRequest, afterOpen: { ...step.pullRequest.afterOpen, autoFix: false } } } : {}),
    ...(step.steps ? { steps: step.steps.map(strip) } : {})
  })
  return steps.map(strip)
}

/** Every field the table does not say `travels`. */
type ResetKey = { [K in keyof typeof FACTORY_FIELD_POLICY]: (typeof FACTORY_FIELD_POLICY)[K] extends 'travels' ? never : K }[keyof typeof FACTORY_FIELD_POLICY]

/**
 * What an import puts in place of what the file said, for each field the table does not let travel. A `Record` over
 * exactly those fields: classify a new field as `local` or `reset-on-import` and this does not build until it says what
 * an import starts with, and `toImported` applies every entry.
 */
const IMPORT_RESETS: Record<ResetKey, (factory: Factory, rules: ImportRules, now: number) => unknown> = {
  id: (_f, rules) => rules.newId(),
  createdAt: (_f, _r, now) => now,
  updatedAt: (_f, _r, now) => now,
  pinned: () => false,
  archivedAt: () => undefined,
  projectId: () => undefined,
  // An imported file is untrusted: its commands must ask first and it must never start running by itself.
  trustCommands: () => false,
  // Likewise the user's own skills are not made available by a file someone else wrote. Skill trust is a local, per-content decision.
  allowUserSkills: () => false,
  // Nor does a file someone else wrote get to run commands: an import starts at "edits only", whatever the provider's default says (ADR-0034).
  commandAccess: () => ({ level: 'edits', allowed: [], ask: [...DEFAULT_ASK_COMMANDS] }),
  unattendedCommandAccess: () => false,
  // Running many copies of a step costs money: whether that is allowed is this machine's choice, not the file's (ADR-0072).
  forEach: () => 'inherit',
  // Nor does it get to decide how much runs by themselves: back to asking, unless the user chose to accept it (ADR-0052).
  autonomy: (factory, rules) => (rules.keepAutonomy === true && factory.autonomy ? factory.autonomy : supervisedPolicy()),
  schedule: (factory) => (factory.schedule ? { ...factory.schedule, enabled: false } : undefined),
  // Scoring calls a model after every sampled run: a file someone else wrote keeps its rubrics but never switches them on (ADR-0147).
  scorers: (factory) => factory.scorers?.map((s) => ({ ...s, sampling: 0 }))
}

/** A parsed factory from a file someone else wrote, made safe to keep: fresh identity, no trust, no schedule, no secrets switched on. */
export function toImported(factory: Factory, rules: ImportRules): Factory {
  const known = rules.knownProviderIds
  // A tier row that names a provider this machine does not have is dropped whole (its model belongs to that provider).
  const knownOnly = <M extends Partial<Record<string, { providerId?: string }>>>(mapping: M | undefined): M | undefined =>
    mapping && known ? (Object.fromEntries(Object.entries(mapping).filter(([, choice]) => !choice?.providerId || known.has(choice.providerId))) as M) : mapping
  const tierModels = cleanTierModels(knownOnly(stripLocalLevelRows(factory.tierModels)))
  const now = rules.now ?? Date.now()
  const providerUnknown = !!factory.providerId && !!known && !known.has(factory.providerId)
  const imported: Record<string, unknown> = {
    ...factory,
    modelPreset: isBuiltInPreset(factory.modelPreset) ? factory.modelPreset : undefined,
    providerId: providerUnknown ? undefined : factory.providerId,
    model: providerUnknown ? undefined : factory.model,
    // A file someone else wrote must not let credential files into the prompt; the user can switch those on here.
    context: {
      ...factory.context,
      projectPath: undefined,
      ...(factory.context.disabledDefaults ? { disabledDefaults: stripSecretDefaults(factory.context.disabledDefaults) } : {})
    },
    ...(factory.workspace ? { workspace: { ...factory.workspace, worktreeRoot: undefined } } : {}),
    steps: stripAfterOpenAutoFix(scrubStepProviders(stripLocalLevels(factory.steps), known)),
    ...(factory.roles ? { roles: scrubStepProviders(stripLocalLevels(factory.roles), known) } : {}),
    tierModels
  }
  for (const key of Object.keys(IMPORT_RESETS) as ResetKey[]) imported[key] = IMPORT_RESETS[key](factory, rules, now)
  return imported as Factory
}
