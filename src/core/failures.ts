import { newId } from '@shared/domain-helpers'
import { FailureRecordSchema, type FailureCandidate, type FailureRecord, type MemoryEntry, type Run } from '@shared/domain'
import {
  FAILURE_MESSAGE_CHARS,
  failurePatterns,
  failureFromRun,
  failureSignature,
  noteForPattern,
  trimFailures,
  type FailurePattern
} from '@shared/failures-helpers'
import { AppError } from './errors'
import { defuseTemplates, scrubSecrets, stripAnsi } from './integrations/ci-logs'

/**
 * The failure ledger (ADR-0118): one local file of what went wrong and where, grouped by signature. It is built from what the engine
 * recorded when a run finished, with the error scrubbed and capped; no model is called, and nothing here is ever sent anywhere. A
 * repeated failure can be turned into a project note, but only when a person presses the button (ADR-0080, ADR-0084).
 */

/** Where the ledger lives: a file in the app, memory in the browser preview. `update` is one read-change-write under a lock. */
export interface FailureStorePort {
  list(): Promise<FailureRecord[]>
  update(change: (all: FailureRecord[]) => FailureRecord[]): Promise<void>
}

/** The preview's ledger, and a test double. */
export class MemoryFailureStore implements FailureStorePort {
  private all: FailureRecord[] = []
  async list(): Promise<FailureRecord[]> {
    return structuredClone(this.all).sort((a, b) => b.at - a.at)
  }
  async update(change: (all: FailureRecord[]) => FailureRecord[]): Promise<void> {
    this.all = change(structuredClone(this.all))
  }
}

/** The text a record keeps of an error: no colours or control characters, secrets masked, template braces defused, capped. */
export function cleanFailureMessage(raw: string): string {
  const text = defuseTemplates(scrubSecrets(stripAnsi(raw))).replace(/\s+/g, ' ').trim()
  return text.length > FAILURE_MESSAGE_CHARS ? `${text.slice(0, FAILURE_MESSAGE_CHARS - 1)}…` : text
}

export interface FailureService {
  /** Called when a run has finished (after `run.finished` is persisted). Never throws. */
  record(run: Run, projectId: string | undefined): Promise<void>
  /** From the edition: something other than a run's end (a blocked task). */
  recordCandidate(candidate: FailureCandidate): Promise<void>
  list(filter?: { projectId?: string; factoryId?: string }): Promise<FailureRecord[]>
  get(id: string): Promise<FailureRecord | undefined>
  /** Changes one record (the manager's diagnosis, the fix that was tried). Refuses an id that is gone. */
  patch(id: string, change: (record: FailureRecord) => FailureRecord): Promise<FailureRecord>
  resolve(id: string, note: string): Promise<FailureRecord>
  patterns(filter?: { projectId?: string }): Promise<FailurePattern[]>
  /** Saves a project note for a repeating failure and marks its records as resolved by a person. */
  proposeNote(signature: string, projectId: string): Promise<MemoryEntry>
}

export interface FailureServiceDeps {
  store: FailureStorePort
  saveMemory(entry: Omit<MemoryEntry, 'id' | 'createdAt'>): Promise<MemoryEntry>
  now?(): number
}

export function createFailureService(deps: FailureServiceDeps): FailureService {
  const now = deps.now ?? Date.now

  const add = async (candidate: FailureCandidate): Promise<void> => {
    const message = cleanFailureMessage(candidate.message)
    const record: FailureRecord = FailureRecordSchema.parse({
      id: newId('fail'),
      at: candidate.at,
      ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
      factoryId: candidate.factoryId,
      runId: candidate.runId,
      ...(candidate.stepPath ? { stepPath: candidate.stepPath.slice(0, 200) } : {}),
      ...(candidate.stepId ? { stepId: candidate.stepId.slice(0, 100) } : {}),
      ...(candidate.stepTitle ? { stepTitle: cleanFailureMessage(candidate.stepTitle).slice(0, 120) } : {}),
      kind: candidate.kind,
      signature: failureSignature(candidate.kind, candidate.stepId, message),
      message,
      ...(candidate.explanation ? { explanation: cleanFailureMessage(candidate.explanation).slice(0, 700) } : {})
    })
    await deps.store.update((all) => {
      // One record per run and signature: a resume that fails the same way again is the same record, not a second one.
      if (all.some((r) => r.runId === record.runId && r.signature === record.signature)) return all
      const sameProject = all.filter((r) => r.projectId === record.projectId)
      const others = all.filter((r) => r.projectId !== record.projectId)
      return [...others, ...trimFailures([record, ...sameProject])]
    })
  }

  return {
    async record(run, projectId) {
      try {
        const candidate = failureFromRun(run, projectId)
        if (candidate) await add(candidate)
        // A run that succeeded closes the open failures of its factory: the same task went through afterwards.
        else if (run.status === 'succeeded') {
          const at = now()
          await deps.store.update((all) =>
            all.map((r) => (r.factoryId === run.factoryId && !r.resolution && r.runId !== run.id && r.kind !== 'cancelled' ? { ...r, resolution: { at, by: 'later-run' as const, note: '' } } : r))
          )
        }
      } catch {
        // The ledger must never make a run look worse than it was.
      }
    },
    async recordCandidate(candidate) {
      await add(candidate).catch(() => undefined)
    },
    async list(filter) {
      return (await deps.store.list()).filter((r) => (!filter?.projectId || r.projectId === filter.projectId) && (!filter?.factoryId || r.factoryId === filter.factoryId))
    },
    async get(id) {
      return (await deps.store.list()).find((r) => r.id === id)
    },
    async patch(id, change) {
      let found: FailureRecord | undefined
      await deps.store.update((all) =>
        all.map((r) => {
          if (r.id !== id) return r
          found = FailureRecordSchema.parse(change(r))
          return found
        })
      )
      if (!found) throw new AppError('That failure is no longer in the ledger.', 'not-found')
      return found
    },
    async resolve(id, note) {
      let found: FailureRecord | undefined
      await deps.store.update((all) =>
        all.map((r) => {
          if (r.id !== id) return r
          found = { ...r, resolution: { at: now(), by: 'person', note: cleanFailureMessage(note).slice(0, 300) } }
          return found
        })
      )
      if (!found) throw new AppError('That failure is no longer in the ledger.', 'not-found')
      return found
    },
    async patterns(filter) {
      return failurePatterns((await deps.store.list()).filter((r) => !filter?.projectId || r.projectId === filter.projectId))
    },
    async proposeNote(signature, projectId) {
      const records = (await deps.store.list()).filter((r) => r.projectId === projectId && r.signature === signature)
      const pattern = failurePatterns(records)[0]
      if (!pattern) throw new AppError('This failure has not repeated enough to propose a note.', 'invalid')
      const text = noteForPattern(pattern)
      const entry = await deps.saveMemory({ scope: `project:${projectId}`, title: text.title, text: text.text, pinned: false })
      const at = now()
      await deps.store.update((all) => all.map((r) => (r.projectId === projectId && r.signature === signature && !r.resolution ? { ...r, resolution: { at, by: 'person' as const, note: `Saved as a project note (${entry.id}).` } } : r)))
      return entry
    }
  }
}
