import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '../errors'
import { readJson, writeJson } from './fs-util'

/** What a store needs from a schema: Zod's own `safeParse` and `parse` fit. */
export interface StoreSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false }
  parse(value: unknown): T
}

export interface JsonDirStoreOptions<T> {
  schema: StoreSchema<T>
  /** Used in the error for a bad id: "Invalid factory id." */
  label: string
  /** The order `list` returns. */
  compare: (a: T, b: T) => number
}

/**
 * One JSON file per record in a folder, named by id. A file that no longer parses is skipped when listing and reads as
 * missing, never fatal; an id that could leave the folder is refused. Writes go through the atomic, serialised helpers.
 */
export class JsonDirStore<T extends { id: string }> {
  constructor(
    private readonly dir: string,
    private readonly options: JsonDirStoreOptions<T>
  ) {}

  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new AppError(`Invalid ${this.options.label} id.`, 'invalid')
    return join(this.dir, `${id}.json`)
  }

  async list(): Promise<T[]> {
    await mkdir(this.dir, { recursive: true })
    const result: T[] = []
    for (const name of await readdir(this.dir)) {
      if (!name.endsWith('.json')) continue
      const parsed = this.options.schema.safeParse(await readJson(join(this.dir, name)).catch(() => undefined))
      if (parsed.success) result.push(parsed.data)
    }
    return result.sort(this.options.compare)
  }

  async get(id: string): Promise<T | null> {
    const raw = await readJson(this.file(id))
    if (raw === undefined) return null
    const parsed = this.options.schema.safeParse(raw)
    return parsed.success ? parsed.data : null
  }

  async save(record: T): Promise<T> {
    const parsed = this.options.schema.parse(record)
    await writeJson(this.file(parsed.id), parsed)
    return parsed
  }

  async delete(id: string): Promise<void> {
    await rm(this.file(id), { force: true })
  }
}
