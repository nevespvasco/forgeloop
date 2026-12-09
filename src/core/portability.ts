import { FactoryExportSchema, FactorySchema, SCHEMA_VERSION, WORKFLOW_FORMAT, newId, type Factory, type FactoryExport } from '@shared/domain'
import { scrubStepProviders, stripAfterOpenAutoFix, toImported, toPortable } from '@shared/factory-portability'
import { AppError } from './errors'

/** Serialize a factory for sharing. Project paths are machine-specific and removed; secrets never live here. */
export function exportFactory(factory: Factory): string {
  const portable = toPortable(factory)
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

export { scrubStepProviders, stripAfterOpenAutoFix }

function rekey(factory: Factory, options: ImportOptions): Factory {
  return toImported(factory, { ...options, newId: () => newId('fac') })
}
