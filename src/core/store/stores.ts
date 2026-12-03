import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CustomTemplateSchema,
  FactorySchema,
  MemoryEntrySchema,
  ProviderConfigSchema,
  SettingsSchema,
  newId,
  type CustomTemplate,
  type Factory,
  type MemoryEntry,
  type ProviderConfig,
  type Run,
  type RunEvent,
  type RunSummary,
  type Settings
} from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { PRESET_PROVIDERS } from '../providers/presets'
import { atomicWrite, readJson, writeJson } from './fs-util'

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

/* ------------------------------- providers ------------------------------- */

const ProviderFileSchema = z.array(ProviderConfigSchema)

/** User edits are stored as a full list; shipped presets are merged in so new ones appear on upgrade. */
export class ProviderStore {
  constructor(private readonly file: string) {}

  async list(): Promise<ProviderConfig[]> {
    const stored = ProviderFileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    const saved = stored.success ? stored.data : []
    const byId = new Map(saved.map((p) => [p.id, p]))
    const merged = PRESET_PROVIDERS.map((preset) => {
      const mine = byId.get(preset.id)
      if (!mine) return preset
      // Files written before `added` existed hold every preset: keep only the ones the user switched on or that ship in the list.
      const added = mine.added ?? (preset.added !== false || mine.enabled)
      return { ...mine, pricing: mine.pricing ?? preset.pricing, builtin: true, added }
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
    await writeJson(this.file, next)
    return next.find((p) => p.id === parsed.id) as ProviderConfig
  }

  async delete(id: string): Promise<void> {
    const all = await this.list()
    const target = all.find((p) => p.id === id)
    if (!target) return
    if (target.builtin) throw new AppError('Built-in providers can be disabled but not deleted.', 'invalid')
    await writeJson(this.file, all.filter((p) => p.id !== id))
  }
}

/* -------------------------------- settings ------------------------------- */

export class SettingsStore {
  constructor(private readonly file: string) {}

  async get(): Promise<Settings> {
    const parsed = SettingsSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? {})
    return parsed.success ? parsed.data : SettingsSchema.parse({})
  }

  async set(patch: Partial<Settings>): Promise<Settings> {
    const next = SettingsSchema.parse({ ...(await this.get()), ...patch })
    await writeJson(this.file, next)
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
 * One folder per run: `run.json` (latest state) and `events.jsonl` (append-only audit trail).
 * An in-memory summary index avoids re-reading every run for the history list.
 */
export class RunStore {
  private index: Map<string, RunSummary> | undefined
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
      ...(run.requestId ? { requestId: run.requestId } : {})
    }
  }

  private async loadIndex(): Promise<Map<string, RunSummary>> {
    if (this.index) return this.index
    const index = new Map<string, RunSummary>()
    await mkdir(this.dir, { recursive: true })
    for (const name of await readdir(this.dir)) {
      const run = await this.get(name).catch(() => null)
      if (run) index.set(run.id, RunStore.summarize(run))
    }
    this.index = index
    return index
  }

  async save(run: Run): Promise<void> {
    await writeJson(join(this.runDir(run.id), 'run.json'), run)
    ;(await this.loadIndex()).set(run.id, RunStore.summarize(run))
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
      this.appendChains.set(runId, next.catch(() => undefined))
      await next
    }
    return full
  }

  private async lastSeq(runId: string): Promise<number> {
    const events = await this.events(runId)
    return events.reduce((max, e) => Math.max(max, e.seq), 0)
  }

  async events(runId: string): Promise<RunEvent[]> {
    const text = await readFile(join(this.runDir(runId), 'events.jsonl'), 'utf8').catch(() => '')
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunEvent)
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

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
