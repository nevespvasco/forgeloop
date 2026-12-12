import type { Run, RunEvent, RunSummary } from '@shared/domain'
import { summarizeRun } from '@shared/run-summary'
import type { DistributiveOmit, RunStorePort } from './run-store-port'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Runs kept in memory, with the same rules as the folder-based `RunStore` (gap-free `seq`, no persisted deltas, archive flag in the run). */
export class MemoryRunStore implements RunStorePort {
  private readonly runs = new Map<string, Run>()
  private readonly summaries = new Map<string, RunSummary>()
  private readonly trails = new Map<string, RunEvent[]>()
  private readonly sequences = new Map<string, number>()
  private readonly shots = new Map<string, Uint8Array>()

  async save(run: Run): Promise<void> {
    this.runs.set(run.id, structuredClone(run))
    this.summaries.set(run.id, summarizeRun(run))
  }

  async get(id: string): Promise<Run | null> {
    return this.getSync(id)
  }

  /** Everything is in memory, so a caller that cannot wait (the UI preview's own bookkeeping) can read without a promise. */
  getSync(id: string): Run | null {
    const run = this.runs.get(id)
    return run ? structuredClone(run) : null
  }

  async list(): Promise<RunSummary[]> {
    return this.listSync()
  }

  listSync(): RunSummary[] {
    return [...this.summaries.values()].map((s) => structuredClone(s)).sort((a, b) => b.startedAt - a.startedAt)
  }

  async append(runId: string, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<RunEvent> {
    const last = this.sequences.get(runId) ?? 0
    const seq = event.type === 'step.delta' ? last : last + 1
    this.sequences.set(runId, seq)
    const full = { ...event, seq, ts: Date.now(), runId } as RunEvent
    if (full.type !== 'step.delta') this.trails.set(runId, [...(this.trails.get(runId) ?? []), full])
    return full
  }

  async events(runId: string): Promise<RunEvent[]> {
    return this.eventsSync(runId)
  }

  eventsSync(runId: string): RunEvent[] {
    return (this.trails.get(runId) ?? []).map((e) => structuredClone(e))
  }

  async saveScreenshot(id: string, name: string, png: Uint8Array): Promise<void> {
    if (!/^\w[\w.-]{0,150}\.png$/.test(name)) throw new Error('Invalid screenshot name.')
    if (png.length < 8 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) throw new Error('That is not a PNG picture.')
    this.shots.set(`${id}/${name}`, png.slice())
  }

  async readScreenshot(id: string, name: string): Promise<Uint8Array | null> {
    return this.shots.get(`${id}/${name}`) ?? null
  }

  async setArchived(id: string, at: number | undefined): Promise<boolean> {
    return this.setArchivedSync(id, at)
  }

  setArchivedSync(id: string, at: number | undefined): boolean {
    const run = this.runs.get(id)
    if (!run) return false
    const next: Run = { ...run }
    if (at === undefined) delete next.archivedAt
    else next.archivedAt = at
    this.runs.set(id, next)
    this.summaries.set(id, summarizeRun(next))
    return true
  }

  async delete(id: string): Promise<void> {
    this.deleteSync(id)
  }

  deleteSync(id: string): void {
    this.runs.delete(id)
    this.summaries.delete(id)
    this.trails.delete(id)
    this.sequences.delete(id)
    for (const key of [...this.shots.keys()]) if (key.startsWith(`${id}/`)) this.shots.delete(key)
  }

  async prune(maxKept: number): Promise<void> {
    if (maxKept <= 0) return
    for (const old of (await this.list()).slice(maxKept)) if (old.status !== 'running') await this.delete(old.id)
  }
}
