import type { Run, RunEvent, RunSummary } from '@shared/domain'

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * What the run manager needs from wherever runs are kept. `RunStore` keeps them in folders on disk; `MemoryRunStore` keeps them in
 * memory (the UI preview, tests). Both are held to the same tests.
 */
export interface RunStorePort {
  save(run: Run): Promise<void>
  get(id: string): Promise<Run | null>
  list(): Promise<RunSummary[]>
  /** Appends an event, assigning a gap-free `seq` to persisted events; streaming deltas reuse the last one. */
  append(runId: string, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<RunEvent>
  events(runId: string): Promise<RunEvent[]>
  saveScreenshot(id: string, name: string, png: Uint8Array): Promise<void>
  readScreenshot(id: string, name: string): Promise<Uint8Array | null>
  setArchived(id: string, at: number | undefined): Promise<boolean>
  delete(id: string): Promise<void>
  prune(maxKept: number): Promise<void>
}
