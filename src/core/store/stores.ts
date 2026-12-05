import { appendFile, mkdir, open, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CustomTemplateSchema,
  FactorySchema,
  MemoryEntrySchema,
  ProjectSchema,
  ProviderConfigSchema,
  SettingsSchema,
  newId,
  type CustomTemplate,
  type Factory,
  type MemoryEntry,
  type Project,
  type ProviderConfig,
  type Run,
  type RunEvent,
  type RunSummary,
  type Settings
} from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { PRESET_PROVIDERS } from '../providers/presets'
import { isPng } from '../devices/tools'
import { atomicWrite, readJson, writeJson } from './fs-util'

/** The largest screenshot kept with a run. A phone screen is a few hundred KB; this only stops a runaway tool. */
export const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024

/* ------------------------------ factories -------------------------------- */

export class FactoryStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new AppError('Invalid factory id.', 'invalid')
    return join(this.dir, `${id}.json`)
  }

  async list(): Promise<Factory[]> {
    await mkdir(this.dir, { recursive: true })
    const result: Factory[] = []
    for (const name of await readdir(this.dir)) {
      if (!name.endsWith('.json')) continue
      const parsed = FactorySchema.safeParse(await readJson(join(this.dir, name)).catch(() => undefined))
      if (parsed.success) result.push(parsed.data)
    }
    return result.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
  }

  async get(id: string): Promise<Factory | null> {
    const raw = await readJson(this.file(id))
    if (raw === undefined) return null
    const parsed = FactorySchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  }

  async save(factory: Factory): Promise<Factory> {
    const parsed = FactorySchema.parse(factory)
    await writeJson(this.file(parsed.id), parsed)
    return parsed
  }

  async delete(id: string): Promise<void> {
    await rm(this.file(id), { force: true })
  }
}

/* ------------------------------- templates ------------------------------- */

/** The user's own templates, one file each. A file that no longer parses is skipped, never fatal. */
export class TemplateStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new AppError('Invalid template id.', 'invalid')
    return join(this.dir, `${id}.json`)
  }

  async list(): Promise<CustomTemplate[]> {
    await mkdir(this.dir, { recursive: true })
    const result: CustomTemplate[] = []
    for (const name of await readdir(this.dir)) {
      if (!name.endsWith('.json')) continue
      const parsed = CustomTemplateSchema.safeParse(await readJson(join(this.dir, name)).catch(() => undefined))
      if (parsed.success) result.push(parsed.data)
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async get(id: string): Promise<CustomTemplate | null> {
    const raw = await readJson(this.file(id))
    if (raw === undefined) return null
    const parsed = CustomTemplateSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  }

  async save(template: CustomTemplate): Promise<CustomTemplate> {
    const parsed = CustomTemplateSchema.parse(template)
    await writeJson(this.file(parsed.id), parsed)
    return parsed
  }

  async delete(id: string): Promise<void> {
    await rm(this.file(id), { force: true })
  }
}

/* ------------------------------- projects -------------------------------- */

/** The user's saved projects, one file each (ADR-0043). A file that no longer parses is skipped, never fatal. */
export class ProjectStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new AppError('Invalid project id.', 'invalid')
    return join(this.dir, `${id}.json`)
  }

  async list(): Promise<Project[]> {
    await mkdir(this.dir, { recursive: true })
    const result: Project[] = []
    for (const name of await readdir(this.dir)) {
      if (!name.endsWith('.json')) continue
      const parsed = ProjectSchema.safeParse(await readJson(join(this.dir, name)).catch(() => undefined))
      if (parsed.success) result.push(parsed.data)
    }
    return result.sort((a, b) => a.name.localeCompare(b.name))
  }

  async get(id: string): Promise<Project | null> {
    const raw = await readJson(this.file(id))
    if (raw === undefined) return null
    const parsed = ProjectSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  }

  async save(project: Project): Promise<Project> {
    const parsed = ProjectSchema.parse(project)
    await writeJson(this.file(parsed.id), parsed)
    return parsed
  }

  async delete(id: string): Promise<void> {
    await rm(this.file(id), { force: true })
  }
}

/* ------------------------------- providers ------------------------------- */

const ProviderFileSchema = z.array(ProviderConfigSchema)

/** User edits are stored as a full list; shipped presets are merged in so new ones appear on upgrade. */
export class ProviderStore {
  /** The merged list, kept until this store writes (it is the only writer); callers get copies. */
  private cache: ProviderConfig[] | undefined
  private version = 0

  constructor(private readonly file: string) {}

  async list(): Promise<ProviderConfig[]> {
    if (this.cache) return structuredClone(this.cache)
    const version = this.version
    const merged = await this.read()
    if (version === this.version) this.cache = merged // a write that landed meanwhile makes this read stale
    return structuredClone(merged)
  }

  private async read(): Promise<ProviderConfig[]> {
    const stored = ProviderFileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    const saved = stored.success ? stored.data : []
    const byId = new Map(saved.map((p) => [p.id, p]))
    const merged = PRESET_PROVIDERS.map((preset) => {
      const mine = byId.get(preset.id)
      if (!mine) return preset
      // Files written before `added` existed hold every preset: keep only the ones the user switched on or that ship in the list.
      const added = mine.added ?? (preset.added !== false || mine.enabled)
      return { ...mine, pricing: mine.pricing ?? preset.pricing, editArgs: mine.editArgs ?? preset.editArgs, builtin: true, added }
    })
    const custom = saved.filter((p) => !PRESET_PROVIDERS.some((preset) => preset.id === p.id)).map((p) => ({ ...p, added: true }))
    return [...merged, ...custom]
  }

  async get(id: string): Promise<ProviderConfig | undefined> {
    return (await this.list()).find((p) => p.id === id)
  }

  async save(provider: ProviderConfig): Promise<ProviderConfig> {
    const parsed = ProviderConfigSchema.parse(provider)
    const all = await this.list()
    const next = all.some((p) => p.id === parsed.id)
      ? all.map((p) => (p.id === parsed.id ? { ...parsed, builtin: p.builtin } : p))
      : [...all, { ...parsed, builtin: false }]
    await this.write(next)
    return next.find((p) => p.id === parsed.id) as ProviderConfig
  }

  async delete(id: string): Promise<void> {
    const all = await this.list()
    const target = all.find((p) => p.id === id)
    if (!target) return
    if (target.builtin) throw new AppError('Built-in providers can be disabled but not deleted.', 'invalid')
    await this.write(all.filter((p) => p.id !== id))
  }

  private async write(list: ProviderConfig[]): Promise<void> {
    this.version++
    this.cache = undefined
    try {
      await writeJson(this.file, list)
    } finally {
      this.version++
      this.cache = undefined
    }
  }
}

/* -------------------------------- settings ------------------------------- */

export class SettingsStore {
  /** Parsed settings, kept until this store writes (it is the only writer); callers get copies. */
  private cache: Settings | undefined
  private version = 0

  constructor(private readonly file: string) {}

  async get(): Promise<Settings> {
    if (this.cache) return structuredClone(this.cache)
    const version = this.version
    const parsed = SettingsSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? {})
    const settings = parsed.success ? parsed.data : SettingsSchema.parse({})
    if (version === this.version) this.cache = settings // a write that landed meanwhile makes this read stale
    return structuredClone(settings)
  }

  async set(patch: Partial<Settings>): Promise<Settings> {
    const next = SettingsSchema.parse({ ...(await this.get()), ...patch })
    this.version++
    this.cache = undefined
    try {
      await writeJson(this.file, next)
    } finally {
      this.version++
      this.cache = undefined
    }
    return next
  }
}

/* --------------------------------- memory -------------------------------- */

const MemoryFileSchema = z.array(MemoryEntrySchema)

export class MemoryStore {
  constructor(private readonly file: string) {}

  private async all(): Promise<MemoryEntry[]> {
    const parsed = MemoryFileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    return parsed.success ? parsed.data : []
  }

  async list(scope?: string): Promise<MemoryEntry[]> {
    const entries = await this.all()
    return (scope ? entries.filter((e) => e.scope === scope) : entries).sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt
    )
  }

  async save(input: Omit<MemoryEntry, 'id' | 'createdAt'> & { id?: string }): Promise<MemoryEntry> {
    const entries = await this.all()
    const existing = input.id ? entries.find((e) => e.id === input.id) : undefined
    const entry = MemoryEntrySchema.parse({
      ...input,
      id: existing?.id ?? input.id ?? newId('mem'),
      createdAt: existing?.createdAt ?? Date.now()
    })
    await writeJson(this.file, existing ? entries.map((e) => (e.id === entry.id ? entry : e)) : [...entries, entry])
    return entry
  }

  async delete(id: string): Promise<void> {
    await writeJson(this.file, (await this.all()).filter((e) => e.id !== id))
  }

  async deleteScope(scope: string): Promise<void> {
    await writeJson(this.file, (await this.all()).filter((e) => e.scope !== scope))
  }
}

/* ---------------------------------- runs --------------------------------- */

/**
 * One folder per run: `run.json` (latest state), `summary.json` (the small history-list row) and `events.jsonl`
 * (append-only audit trail). The in-memory index is built from the summaries, so launching the app never has to
 * parse every run's full step output; runs written before `summary.json` existed are read once and backfilled.
 */
export class RunStore {
  private indexPromise: Promise<Map<string, RunSummary>> | undefined
  private readonly sequences = new Map<string, number>()
  private readonly appendChains = new Map<string, Promise<void>>()

  constructor(private readonly dir: string) {}

  private runDir(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new AppError('Invalid run id.', 'invalid')
    return join(this.dir, id)
  }

  static summarize(run: Run): RunSummary {
    const failed = run.stepRuns.find((s) => s.status === 'failed')
    const models: string[] = []
    for (const step of run.stepRuns) {
      if (!step.providerName) continue
      const label = step.model ? `${step.providerName} · ${step.model}` : step.providerName
      if (!models.includes(label)) models.push(label)
    }
    return {
      id: run.id,
      factoryId: run.factoryId,
      factoryName: run.factoryName,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      usage: run.usage,
      input: run.input.slice(0, 280),
      stepCount: run.stepRuns.length,
      failedStep: failed?.title,
      models,
      ...(run.trigger ? { trigger: run.trigger } : {}),
      ...(run.origin ? { origin: run.origin } : {}),
      ...(run.requestId ? { requestId: run.requestId } : {}),
      ...(run.factory?.projectId ? { projectId: run.factory.projectId } : {}),
      ...(run.archivedAt ? { archivedAt: run.archivedAt } : {})
    }
  }

  /** One scan, however many callers ask while it is running; a failed scan is retried by the next caller. */
  private loadIndex(): Promise<Map<string, RunSummary>> {
    this.indexPromise ??= this.buildIndex().catch((error: unknown) => {
      this.indexPromise = undefined
      throw error
    })
    return this.indexPromise
  }

  private async buildIndex(): Promise<Map<string, RunSummary>> {
    const index = new Map<string, RunSummary>()
    await mkdir(this.dir, { recursive: true })
    await forEachLimited(await readdir(this.dir), INDEX_READ_CONCURRENCY, async (name) => {
      const summary = await this.readSummary(name)
      if (summary) index.set(summary.id, summary)
    })
    return index
  }

  private async readSummary(name: string): Promise<RunSummary | null> {
    try {
      const file = join(this.runDir(name), 'summary.json')
      const stored = await readJson<RunSummary>(file).catch(() => undefined)
      if (stored && stored.id === name && typeof stored.status === 'string') return stored
      const run = await this.get(name)
      if (!run) return null
      const summary = RunStore.summarize(run)
      await writeJson(file, summary).catch(() => undefined) // backfill: best effort
      return summary
    } catch {
      return null // a stray file or a corrupt run never blocks the list
    }
  }

  async save(run: Run): Promise<void> {
    const dir = this.runDir(run.id)
    await writeJson(join(dir, 'run.json'), run)
    const summary = RunStore.summarize(run)
    await writeJson(join(dir, 'summary.json'), summary)
    ;(await this.loadIndex()).set(run.id, summary)
  }

  private screenshotFile(id: string, name: string): string {
    if (!/^\w[\w.-]{0,150}\.png$/.test(name)) throw new AppError('Invalid screenshot name.', 'invalid')
    return join(this.runDir(id), 'screenshots', name)
  }

  /** Keeps a screenshot a Device step took, inside the run's own folder (so deleting or pruning the run removes it). */
  async saveScreenshot(id: string, name: string, png: Uint8Array): Promise<void> {
    if (!isPng(png)) throw new AppError('That is not a PNG picture.', 'invalid')
    if (png.length > MAX_SCREENSHOT_BYTES) throw new AppError('The screenshot is too large to keep.', 'invalid')
    await atomicWrite(this.screenshotFile(id, name), png)
  }

  /** A stored screenshot, or null when there is none (never taken, or the run was pruned). */
  async readScreenshot(id: string, name: string): Promise<Buffer | null> {
    const data = await readFile(this.screenshotFile(id, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    return data && isPng(data) ? data : null
  }

  async get(id: string): Promise<Run | null> {
    const raw = await readJson<Run>(join(this.runDir(id), 'run.json'))
    return raw ?? null
  }

  async list(): Promise<RunSummary[]> {
    return [...(await this.loadIndex()).values()].sort((a, b) => b.startedAt - a.startedAt)
  }

  /** Appends an event, assigning a gap-free `seq` to persisted events. Streaming deltas are not persisted. */
  async append(runId: string, event: DistributiveOmit<RunEvent, 'seq' | 'ts' | 'runId'>): Promise<RunEvent> {
    // Streaming deltas are ephemeral: they reuse the previous seq so persisted `seq` stays gap-free.
    const last = this.sequences.get(runId) ?? (await this.lastSeq(runId))
    const seq = event.type === 'step.delta' ? last : last + 1
    this.sequences.set(runId, seq)
    const full = { ...event, seq, ts: Date.now(), runId } as RunEvent
    if (full.type !== 'step.delta') {
      const file = join(this.runDir(runId), 'events.jsonl')
      const previous = this.appendChains.get(runId) ?? Promise.resolve()
      const next = previous.then(async () => {
        await mkdir(this.runDir(runId), { recursive: true })
        await appendFile(file, JSON.stringify(full) + '\n', { encoding: 'utf8', mode: 0o600 })
      })
      const tail = next.catch(() => undefined)
      this.appendChains.set(runId, tail)
      try {
        await next
      } finally {
        if (this.appendChains.get(runId) === tail) this.appendChains.delete(runId) // nothing queued behind it
      }
    }
    return full
  }

  /**
   * The highest persisted `seq` of a run. Persisted events are gap-free and appended in order, so it is the last
   * line's: read from the end of the file instead of parsing a whole audit trail (step outputs make it large) just to
   * add one event to an older run. Anything unusual falls back to reading everything, as before.
   */
  private async lastSeq(runId: string): Promise<number> {
    const tail = await this.lastLine(join(this.runDir(runId), 'events.jsonl')).catch(() => undefined)
    if (tail === null) return 0 // no events yet
    if (tail !== undefined) {
      try {
        const seq = (JSON.parse(tail) as { seq?: unknown }).seq
        if (typeof seq === 'number' && Number.isFinite(seq)) return seq
      } catch {
        // a damaged last line: let the full read decide
      }
    }
    const events = await this.events(runId)
    return events.reduce((max, e) => Math.max(max, e.seq), 0)
  }

  /** The last non-empty line of a text file, `null` for a missing or empty file, `undefined` if it could not be found. */
  private async lastLine(file: string): Promise<string | null | undefined> {
    let handle
    try {
      handle = await open(file, 'r')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    try {
      const { size } = await handle.stat()
      if (size === 0) return null
      for (let want = 16 * 1024; ; want *= 4) {
        const length = Math.min(want, size)
        const buffer = Buffer.alloc(length)
        await handle.read(buffer, 0, length, size - length)
        const text = buffer.toString('utf8').replace(/\n+$/, '')
        const start = text.lastIndexOf('\n')
        if (start >= 0) return text.slice(start + 1) // a whole line is in view
        if (length === size) return text === '' ? null : text // the file is one line
        if (want > 256 * 1024 * 1024) return undefined
      }
    } finally {
      await handle.close()
    }
  }

  async events(runId: string): Promise<RunEvent[]> {
    const text = await readFile(join(this.runDir(runId), 'events.jsonl'), 'utf8').catch(() => '')
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunEvent)
  }

  /**
   * Archives (`at` set) or restores (`at` undefined) a finished run. The flag lives in `run.json`, so a later `save` keeps it,
   * and in the summary the list reads. Returns false when the run does not exist.
   */
  async setArchived(id: string, at: number | undefined): Promise<boolean> {
    const run = await this.get(id)
    if (!run) return false
    const next: Run = { ...run }
    if (at === undefined) delete next.archivedAt
    else next.archivedAt = at
    await this.save(next)
    return true
  }

  async delete(id: string): Promise<void> {
    await rm(this.runDir(id), { recursive: true, force: true })
    ;(await this.loadIndex()).delete(id)
    this.sequences.delete(id)
  }

  async prune(maxKept: number): Promise<void> {
    if (maxKept <= 0) return
    const runs = await this.list()
    for (const old of runs.slice(maxKept)) if (old.status !== 'running') await this.delete(old.id)
  }
}

/** How many run folders are read at once while building the index: enough to hide disk latency, few enough to be polite. */
const INDEX_READ_CONCURRENCY = 16

async function forEachLimited<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++] as T)
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
