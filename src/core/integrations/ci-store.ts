import { CiWatchSchema, prKey, type CiWatch, type PrRef } from '@shared/ci'
import { readJson, writeJson } from '../store/fs-util'

/**
 * The pull requests the user follows (`ci-watches.json`). Small and rarely written; every change is a
 * read-modify-write behind one in-process queue so the poller and the UI cannot overwrite each other.
 */
export class CiWatchStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private async read(): Promise<CiWatch[]> {
    const raw = await readJson<unknown>(this.file).catch(() => undefined)
    if (!Array.isArray(raw)) return []
    // A hand-edited or damaged entry is dropped, not allowed to break the others.
    return raw.flatMap((entry) => {
      const parsed = CiWatchSchema.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(work)
    this.chain = next
    return next
  }

  list(): Promise<CiWatch[]> {
    return this.exclusive(() => this.read())
  }

  get(ref: PrRef): Promise<CiWatch | undefined> {
    return this.exclusive(async () => (await this.read()).find((w) => prKey(w.ref) === prKey(ref)))
  }

  /** Create the watch; an existing one for the same pull request is kept as it is. */
  create(watch: CiWatch): Promise<void> {
    return this.exclusive(async () => {
      const all = await this.read()
      if (all.some((w) => prKey(w.ref) === prKey(watch.ref))) return
      await writeJson(this.file, [...all, watch])
    })
  }

  /** Merge `patch` into the stored watch. The pull request itself cannot be changed. Undefined when it is gone. */
  update(ref: PrRef, patch: Partial<CiWatch>): Promise<CiWatch | undefined> {
    return this.exclusive(async () => {
      const all = await this.read()
      const i = all.findIndex((w) => prKey(w.ref) === prKey(ref))
      const current = all[i]
      if (!current) return undefined
      const parsed = CiWatchSchema.safeParse({ ...current, ...patch, ref: current.ref })
      if (!parsed.success) throw new Error('That change to the watch is not valid.')
      all[i] = parsed.data
      await writeJson(this.file, all)
      return parsed.data
    })
  }

  /** Insert or replace by pull request. */
  save(watch: CiWatch): Promise<void> {
    return this.exclusive(async () => {
      const all = await this.read()
      const i = all.findIndex((w) => prKey(w.ref) === prKey(watch.ref))
      if (i >= 0) all[i] = watch
      else all.push(watch)
      await writeJson(this.file, all)
    })
  }

  remove(ref: PrRef): Promise<void> {
    return this.exclusive(async () => {
      const all = await this.read()
      const next = all.filter((w) => prKey(w.ref) !== prKey(ref))
      if (next.length !== all.length) await writeJson(this.file, next)
    })
  }
}
