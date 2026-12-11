import { AutopilotRecordSchema, autopilotKey, type AutopilotRecord } from '@shared/autopilot'
import { isActiveAutopilotState } from '@shared/autopilot-helpers'
import { readJson, writeJson } from '../store/fs-util'

/**
 * What autopilot has taken (`autopilot.json`, ADR-0085). One record per project and task. Every change is a
 * read-modify-write behind one in-process queue, so the intake timer and the UI cannot overwrite each other, and the
 * claim below is atomic: two ticks cannot both start the same task, or two tasks at once in one project.
 */

/** Finished records beyond this many are dropped, oldest first. Active ones are never dropped. */
export const MAX_AUTOPILOT_RECORDS = 1000

export type ClaimOutcome = 'claimed' | 'exists' | 'busy'

export interface ClaimInput {
  projectId: string
  ref: AutopilotRecord['ref']
  title: string
}

export class AutopilotStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {}

  private async read(): Promise<AutopilotRecord[]> {
    const raw = await readJson<unknown>(this.file).catch(() => undefined)
    if (!Array.isArray(raw)) return []
    // A hand-edited or damaged entry is dropped, not allowed to break the others.
    return raw.flatMap((entry) => {
      const parsed = AutopilotRecordSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(work)
    this.chain = next
    return next
  }

  list(projectId?: string): Promise<AutopilotRecord[]> {
    return this.exclusive(async () => (await this.read()).filter((r) => projectId === undefined || r.projectId === projectId))
  }

  get(projectId: string, ref: AutopilotRecord['ref']): Promise<AutopilotRecord | undefined> {
    const key = autopilotKey(projectId, ref)
    return this.exclusive(async () => (await this.read()).find((r) => autopilotKey(r.projectId, r.ref) === key))
  }

  /**
   * Take a task: `claimed` when it had no record and the project has no task in progress, `exists` when it was taken
   * before (whatever happened to it), `busy` when another task of the project still holds the slot. Only `claimed` writes.
   */
  claim(input: ClaimInput): Promise<{ outcome: ClaimOutcome; record: AutopilotRecord | undefined }> {
    const key = autopilotKey(input.projectId, input.ref)
    return this.exclusive(async () => {
      const all = await this.read()
      const existing = all.find((r) => autopilotKey(r.projectId, r.ref) === key)
      if (existing) return { outcome: 'exists' as const, record: existing }
      const holder = all.find((r) => r.projectId === input.projectId && isActiveAutopilotState(r.state))
      if (holder) return { outcome: 'busy' as const, record: holder }
      const at = this.now()
      const record = AutopilotRecordSchema.parse({ projectId: input.projectId, ref: input.ref, title: input.title.slice(0, 200), state: 'running', categories: [], createdAt: at, updatedAt: at })
      await writeJson(this.file, prune([...all, record]))
      return { outcome: 'claimed' as const, record }
    })
  }

  /** Merge `patch` into the record. The project, the task and the creation time cannot change. Undefined when it is gone. */
  update(projectId: string, ref: AutopilotRecord['ref'], patch: Partial<Omit<AutopilotRecord, 'projectId' | 'ref' | 'createdAt'>>): Promise<AutopilotRecord | undefined> {
    const key = autopilotKey(projectId, ref)
    return this.exclusive(async () => {
      const all = await this.read()
      const i = all.findIndex((r) => autopilotKey(r.projectId, r.ref) === key)
      const current = all[i]
      if (!current) return undefined
      const parsed = AutopilotRecordSchema.safeParse({ ...current, ...patch, projectId: current.projectId, ref: current.ref, createdAt: current.createdAt, updatedAt: this.now() })
      if (!parsed.success) throw new Error('That change to the autopilot record is not valid.')
      all[i] = parsed.data
      await writeJson(this.file, all)
      return parsed.data
    })
  }

  /** The project is gone: so are its records. */
  removeProject(projectId: string): Promise<void> {
    return this.exclusive(async () => {
      const all = await this.read()
      const kept = all.filter((r) => r.projectId !== projectId)
      if (kept.length !== all.length) await writeJson(this.file, kept)
    })
  }

  /**
   * Forget a finished task so it can be taken again (the person pressed *Retry*). A task still in progress is refused:
   * forgetting it would let a second run start for the same work.
   */
  clear(projectId: string, ref: AutopilotRecord['ref']): Promise<'cleared' | 'active' | 'missing'> {
    const key = autopilotKey(projectId, ref)
    return this.exclusive(async () => {
      const all = await this.read()
      const found = all.find((r) => autopilotKey(r.projectId, r.ref) === key)
      if (!found) return 'missing' as const
      if (isActiveAutopilotState(found.state)) return 'active' as const
      await writeJson(this.file, all.filter((r) => r !== found))
      return 'cleared' as const
    })
  }
}

function prune(records: AutopilotRecord[]): AutopilotRecord[] {
  if (records.length <= MAX_AUTOPILOT_RECORDS) return records
  const finished = records.filter((r) => !isActiveAutopilotState(r.state)).sort((a, b) => a.updatedAt - b.updatedAt)
  const drop = new Set(finished.slice(0, records.length - MAX_AUTOPILOT_RECORDS))
  return records.filter((r) => !drop.has(r))
}
