import { DEFAULT_ASK_COMMANDS, FactoryExportSchema, FactorySchema, SCHEMA_VERSION, WORKFLOW_FORMAT, newId, type Factory, type FactoryExport } from '@shared/domain'
import { stripSecretDefaults } from '@shared/context-defaults'
import { supervisedPolicy } from '@shared/autonomy-helpers'
import { cleanTierModels } from '@shared/model-strategy'
import { isBuiltInPreset, stripLocalLevelRows, stripLocalLevels } from '@shared/model-presets'
import { AppError } from './errors'

/** Serialize a factory for sharing. Project paths are machine-specific and removed; secrets never live here. */
export function exportFactory(factory: Factory): string {
  const portable: Factory = {
    ...structuredClone(factory),
    context: { ...factory.context, projectPath: undefined },
    // The saved project lives on this machine only (ADR-0043).
    projectId: undefined,
    // A preset the user saved lives in this machine's Settings (ADR-0051); only the built-in ones travel.
    modelPreset: isBuiltInPreset(factory.modelPreset) ? factory.modelPreset : undefined,
    ...(factory.workspace ? { workspace: { ...factory.workspace, worktreeRoot: undefined } } : {}),
    // A level the user made lives in this machine's Settings (ADR-0060): steps on one go back to Auto and its rows stay home.
    steps: stripLocalLevels(factory.steps),
    tierModels: stripLocalLevelRows(factory.tierModels),
    pinned: false,
    // Archiving is this machine's own tidy-up, so a shared factory is never archived (ADR-0044).
    archivedAt: undefined,
    // Skill references (names) travel with the factory; skill content and the local opt-in to the user's own skills never do.
    allowUserSkills: undefined,
    // What a factory may run on this machine is the owner's local decision (ADR-0034), so it never travels.
    commandAccess: undefined,
    unattendedCommandAccess: undefined,
    // How much a factory may do on its own is the owner's local decision (ADR-0052): never exported.
    autonomy: undefined
  }
  const envelope: FactoryExport = {
    format: WORKFLOW_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    factory: portable
  }
  return JSON.stringify(envelope, null, 2) + '\n'
}

export interface ImportOptions {
  /** Provider ids that exist locally; references to unknown providers are cleared. */
  knownProviderIds?: ReadonlySet<string>
  /** Keep an autonomy policy found in the file (Settings → acceptImportedAutonomy). Off: an import always starts `supervised`. */
  keepAutonomy?: boolean
}

/** Parse and validate an exported workflow. Always assigns a fresh id and timestamps. */
export function importFactory(text: string, options: ImportOptions = {}): Factory {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new AppError('That is not valid JSON.', 'invalid')
  }
  const envelope = FactoryExportSchema.safeParse(raw)
  if (!envelope.success) {
    const looksLikeFactory = FactorySchema.safeParse(raw)
    if (!looksLikeFactory.success)
      throw new AppError('This file is not a Forgeloop workflow export.', 'invalid', { cause: envelope.error })
    return rekey(looksLikeFactory.data, options)
  }
  if (envelope.data.schemaVersion > SCHEMA_VERSION)
    throw new AppError('This workflow was exported by a newer version of Forgeloop. Please update the app.', 'invalid')
  return rekey(envelope.data.factory, options)
}

/** Clears step-level provider / model choices that name a provider this machine does not have. */
export function scrubStepProviders<T extends { providerId?: string; model?: string; steps?: T[] }>(
  steps: T[],
  known: ReadonlySet<string> | undefined
): T[] {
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

function rekey(factory: Factory, options: ImportOptions): Factory {
  const known = options.knownProviderIds
  const keepAutonomy = options.keepAutonomy === true
  // A tier row that names a provider this machine does not have is dropped whole (its model belongs to that provider).
  const knownOnly = <M extends Partial<Record<string, { providerId?: string }>>>(mapping: M | undefined): M | undefined =>
    mapping && known ? (Object.fromEntries(Object.entries(mapping).filter(([, choice]) => !choice?.providerId || known.has(choice.providerId))) as M) : mapping
  const tierModels = cleanTierModels(knownOnly(stripLocalLevelRows(factory.tierModels)))
  const now = Date.now()
  const providerUnknown = !!factory.providerId && !!known && !known.has(factory.providerId)
  return {
    ...factory,
    id: newId('fac'),
    createdAt: now,
    updatedAt: now,
    pinned: false,
    archivedAt: undefined,
    projectId: undefined,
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
    tierModels,
    // An imported file is untrusted: its commands must ask first and it must never start running by itself.
    trustCommands: false,
    // Likewise the user's own skills are not made available by a file someone else wrote. Skill trust is a local, per-content decision.
    allowUserSkills: false,
    // Nor does a file someone else wrote get to run commands: an import starts at "edits only", whatever the provider's default says (ADR-0034).
    commandAccess: { level: 'edits', allowed: [], ask: [...DEFAULT_ASK_COMMANDS] },
    unattendedCommandAccess: false,
    // Nor does it get to decide how much runs by themselves: back to asking, unless the user chose to accept it (ADR-0052).
    autonomy: keepAutonomy && factory.autonomy ? factory.autonomy : supervisedPolicy(),
    ...(factory.schedule ? { schedule: { ...factory.schedule, enabled: false } } : {})
  }
}
